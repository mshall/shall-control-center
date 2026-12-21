// V5 Operational Trust — single owner-facing diagnosis built from live facts.
// No arbitrary health score: checks are explicit and repairs are suggestions.
//
// Optional owner-enabled repairs (allowRepairs: true) are a separate, explicit
// layer on top of the same facts: plan -> preview/confirm -> apply -> audit,
// with a best-effort, conflict-checked rollback for lease requeues. There is
// no background trigger, no implicit default action and no destructive SQL.

import { createHash, randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const safeCount = (db, sql, args = []) => { try { return db.prepare(sql).get(...args)?.c ?? 0; } catch { return 0; } };

export const REPAIR_ACTIONS = Object.freeze(['requeue_stale_leases', 'refresh_backup']);
const PLAN_ACTION = 'health.repair_plan';
const APPLY_ACTION = 'health.repair_apply';
const RESULT_ACTION = 'health.repair_result';
const ROLLBACK_ACTION = 'health.repair_rollback';
const REPAIR_EVENT_ACTIONS = Object.freeze([PLAN_ACTION, APPLY_ACTION, RESULT_ACTION, ROLLBACK_ACTION]);
const ACTION_BY_KIND = Object.freeze({ requeue_stale_lease: 'requeue_stale_leases', refresh_backup: 'refresh_backup' });
const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000;
const MIN_TTL_MS = 10_000;
const MAX_TTL_MS = 86_400_000;
const PLAN_VERSION = 1;

// Stable, key-sorted serialization so a plan fingerprint survives the JSON
// round trip through audit_events. This detects drift/tampering of the stored
// plan before execution; it is not a substitute for database access control.
const stableStringify = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort().filter((key) => value[key] !== undefined);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
};
const fingerprintOf = (value) => createHash('sha256').update(stableStringify(value)).digest('hex');

const clockMs = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('clock returned an invalid date');
  return date.getTime();
};
const resultJson = (value) => {
  if (value === undefined) return null;
  try {
    const json = JSON.stringify(value);
    if (json === undefined) return null;
    if (json.length > 4000) return { truncated: true, bytes: json.length, preview: json.slice(0, 1000) };
    return JSON.parse(json);
  } catch { return { truncated: true, note: 'runner result was not JSON-serializable' }; }
};
const errorText = (error) => String(error?.message ?? error ?? 'unknown error').slice(0, 500);
const countOutcomes = (outcomes) => {
  const counts = { planned: outcomes.length, executed: 0, skipped: 0, failed: 0, pending: 0 };
  for (const o of outcomes) {
    if (o.outcome === 'executed') counts.executed += 1;
    else if (o.outcome === 'failed') counts.failed += 1;
    else if (o.outcome === 'pending') counts.pending += 1;
    else counts.skipped += 1;
  }
  return counts;
};
const terminalStatus = (counts) => {
  if (counts.pending > 0) return 'in_progress';
  if (counts.failed > 0) return counts.executed > 0 ? 'partial' : 'failed';
  if (counts.skipped > 0) return counts.executed > 0 ? 'partial' : 'no_changes';
  return counts.executed > 0 ? 'completed' : 'no_changes';
};

export class HealthService {
  constructor(db, { allowRepairs = false, backupRunner = null, now: clock = null, planTtlMs = DEFAULT_PLAN_TTL_MS } = {}) {
    if (typeof allowRepairs !== 'boolean') throw new Error('allowRepairs must be a boolean');
    if (backupRunner !== null && typeof backupRunner !== 'function') throw new Error('backupRunner must be a function or null');
    if (clock !== null && typeof clock !== 'function') throw new Error('now must be a clock function or null');
    if (!Number.isInteger(planTtlMs) || planTtlMs < MIN_TTL_MS || planTtlMs > MAX_TTL_MS) throw new Error('planTtlMs must be an integer between 10000 and 86400000');
    this.db = db; this.startedAt = now();
    this.allowRepairs = allowRepairs;
    this.backupRunner = backupRunner;
    this.planTtlMs = planTtlMs;
    this.clock = clock ?? (() => new Date());
  }

  #nowMs() { return clockMs(this.clock()); }
  #nowIso() { return new Date(this.#nowMs()).toISOString(); }

  #assertRepairsEnabled() {
    if (!this.allowRepairs) throw new Error('repairs are disabled; HealthService is diagnose-only unless constructed with { allowRepairs: true }');
  }

  #assertIntegrity() {
    let integrity = 'unavailable';
    try { integrity = this.db.prepare('PRAGMA integrity_check').get().integrity_check; } catch { integrity = 'unavailable'; }
    if (integrity !== 'ok') throw new Error(`database integrity check is ${integrity}; repairs are refused until the database is investigated`);
  }

  #project(rawProjectId) {
    const projectId = rawProjectId === undefined || rawProjectId === null || rawProjectId === '' ? null : rawProjectId;
    if (projectId !== null) {
      if (typeof projectId !== 'string') throw new Error('projectId must be a string or null');
      if (!this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    }
    return projectId;
  }

  #actor(value) {
    const text = value ?? 'owner';
    if (typeof text !== 'string') throw new Error('actor must be a string');
    const trimmed = text.trim();
    if (!trimmed) throw new Error('actor is required');
    if (trimmed.length > 120) throw new Error('actor must be at most 120 characters');
    return trimmed;
  }

  #reason(value) {
    const text = value ?? '';
    if (typeof text !== 'string') throw new Error('reason must be a string');
    const trimmed = text.trim();
    if (trimmed.length > 1000) throw new Error('reason must be at most 1000 characters');
    return trimmed;
  }

  #event(id, action) {
    const row = this.db.prepare('SELECT id, ts, project_id, action, payload_json FROM audit_events WHERE id = ? AND action = ?').get(id, action);
    if (!row) return null;
    let payload;
    try { payload = JSON.parse(row.payload_json); } catch { throw new Error('repair audit record is corrupt'); }
    return { id: row.id, ts: row.ts, projectId: row.project_id ?? null, action: row.action, payload };
  }

  #loadPlan(planId) {
    if (typeof planId !== 'string' || !planId.startsWith('hrp_')) throw new Error('planId must be a repair plan id');
    const event = this.#event(planId, PLAN_ACTION);
    if (!event) throw new Error('repair plan not found');
    const { fingerprint, ...body } = event.payload;
    if (typeof fingerprint !== 'string' || fingerprintOf(body) !== fingerprint) throw new Error('repair plan integrity check failed; create a new plan');
    return event.payload;
  }

  #assertAllowlistedPlan(plan) {
    if (!Array.isArray(plan.actions) || plan.actions.length === 0) throw new Error('repair plan has no authorized actions');
    if (new Set(plan.actions).size !== plan.actions.length) throw new Error('repair plan actions are invalid');
    for (const action of plan.actions) if (!REPAIR_ACTIONS.includes(action)) throw new Error(`repair plan contains an unauthorized action: ${String(action)}`);
    if (!Array.isArray(plan.items)) throw new Error('repair plan items are invalid');
    for (const item of plan.items) {
      const action = ACTION_BY_KIND[item?.kind];
      if (!action) throw new Error(`repair plan contains an unsupported item: ${String(item?.kind)}`);
      if (!plan.actions.includes(action)) throw new Error(`repair plan item ${item.kind} is not authorized by the plan actions`);
      if (item.kind === 'requeue_stale_lease' && (typeof item.runId !== 'string' || !item.runId || typeof item.projectId !== 'string' || !item.projectId)) throw new Error('repair plan lease item is invalid');
    }
  }

  #staleLeaseCandidates(projectId, at) {
    const scope = projectId ? ' AND project_id = ?' : '';
    const args = projectId ? [projectId] : [];
    let rows;
    try {
      rows = this.db.prepare(`SELECT id, project_id, status, lease_owner, lease_expires_at, heartbeat_at, attempts, cancel_requested, updated_at
        FROM prompt_runs WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?${scope}
        ORDER BY lease_expires_at ASC, id ASC`).all(at, ...args);
    } catch { throw new Error('prompt_runs table is unavailable; cannot plan lease repair'); }
    const items = []; const skipped = [];
    for (const row of rows) {
      if (Number(row.cancel_requested) !== 0) {
        skipped.push({ kind: 'requeue_stale_lease', runId: row.id, projectId: row.project_id, outcome: 'skipped', reasonCode: 'cancel_requested', reason: 'The run is flagged for cancellation; leave it for the scheduler/owner cancellation path.' });
        continue;
      }
      items.push({
        kind: 'requeue_stale_lease', runId: row.id, projectId: row.project_id,
        leaseOwner: row.lease_owner ?? null, leaseExpiresAt: row.lease_expires_at,
        heartbeatAt: row.heartbeat_at ?? null, attempts: Number(row.attempts ?? 0), updatedAt: row.updated_at ?? null,
      });
    }
    return { items, skipped, candidates: rows.length };
  }

  #latestCompletedBackup() {
    try { return this.db.prepare("SELECT id, ts, destination, size_bytes, status FROM backups WHERE status = 'completed' ORDER BY ts DESC LIMIT 1").get() ?? null; } catch { return null; }
  }

  #backupAssessment(nowMs) {
    const latest = this.#latestCompletedBackup();
    const rawAge = latest?.ts ? Math.floor((nowMs - Date.parse(latest.ts)) / 86_400_000) : null;
    const ageDays = Number.isFinite(rawAge) ? rawAge : null;
    // Keep the same freshness boundary as diagnose(): warning only when no
    // completed backup exists or its recorded age is more than 7 days.
    const stale = !latest || (Number.isFinite(rawAge) && rawAge > 7);
    const fact = { latestBackupId: latest?.id ?? null, latestBackupAt: latest?.ts ?? null, backupAgeDays: ageDays, stale };
    if (!stale) return { item: null, skipped: { kind: 'refresh_backup', outcome: 'skipped', reasonCode: 'backup_fresh', reason: `Latest completed backup is ${ageDays ?? 'unknown'} day(s) old.` }, fact };
    if (typeof this.backupRunner !== 'function') return { item: null, skipped: { kind: 'refresh_backup', outcome: 'skipped', reasonCode: 'backup_runner_not_configured', reason: 'No safe backup runner is configured; create and verify an encrypted backup through the owner backup procedure.' }, fact };
    return {
      item: { kind: 'refresh_backup', previousBackupId: latest?.id ?? null, previousBackupAt: latest?.ts ?? null, backupAgeDays: ageDays, reasonCode: latest ? 'backup_stale' : 'backup_missing' },
      skipped: null, fact,
    };
  }

  /** Read-only capability description for API/UI wiring. */
  repairCapabilities() {
    return {
      ownerEnabled: this.allowRepairs,
      allowedActions: [...REPAIR_ACTIONS],
      backupRunnerConfigured: typeof this.backupRunner === 'function',
      confirmRequired: true,
      automaticRepairs: false,
      planTtlMs: this.planTtlMs,
    };
  }

  diagnose({ projectId = null, runtime = {} } = {}) {
    if (projectId && !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const at = this.#nowIso(); const checks = []; const repairs = [];
    const add = (id, label, status, detail, extra = {}) => { checks.push({ id, label, status, detail, ...extra }); };
    const repair = (id, title, detail) => { if (!repairs.some((r) => r.id === id)) repairs.push({ id, title, detail, execution: 'manual_or_explicit_action' }); };

    // Database facts
    let integrity = 'unknown'; let pageCount = null; let pageSize = null; let journalMode = 'unknown';
    try { integrity = this.db.prepare('PRAGMA integrity_check').get().integrity_check; } catch { integrity = 'unavailable'; }
    try { pageCount = this.db.prepare('PRAGMA page_count').get().page_count; pageSize = this.db.prepare('PRAGMA page_size').get().page_size; } catch { /* optional */ }
    try { journalMode = this.db.prepare('PRAGMA journal_mode').get().journal_mode; } catch { /* optional */ }
    const dbSize = Number(pageCount) && Number(pageSize) ? Number(pageCount) * Number(pageSize) : null;
    add('database_integrity', 'Database integrity', integrity === 'ok' ? 'ok' : 'critical', `SQLite integrity_check: ${integrity}`, { value: integrity });
    if (integrity !== 'ok') repair('database_integrity', 'Investigate the database before continuing', 'Stop unsafe execution and restore from a verified backup; do not run destructive repair commands automatically.');
    let migrations = []; try { migrations = this.db.prepare('SELECT version AS id, applied_at FROM schema_migrations ORDER BY version ASC').all(); } catch { /* optional */ }
    add('migrations', 'Schema migrations', migrations.length ? 'ok' : 'warning', `${migrations.length} migration(s) applied; latest ${migrations.at(-1)?.id ?? 'unknown'}`, { value: { count: migrations.length, latest: migrations.at(-1)?.id ?? null } });
    add('journal_mode', 'Journal mode', journalMode === 'wal' ? 'ok' : 'info', `SQLite journal_mode: ${journalMode}`, { value: journalMode });
    add('storage', 'Database size', 'info', dbSize == null ? 'Size unavailable' : `${(dbSize / 1_048_576).toFixed(2)} MiB (${dbSize} bytes)`, { value: { bytes: dbSize } });

    // Backup freshness
    let latestBackup = null; try { latestBackup = this.db.prepare("SELECT id, ts, destination, size_bytes, status FROM backups WHERE status = 'completed' ORDER BY ts DESC LIMIT 1").get() ?? null; } catch { /* optional */ }
    const backupAgeDays = latestBackup?.ts ? Math.floor((Date.parse(at) - Date.parse(latestBackup.ts)) / 86_400_000) : null;
    if (!latestBackup) { add('backup', 'Backup freshness', 'warning', 'No completed backup is recorded.', { value: null }); repair('backup', 'Create and verify a backup', 'Run an encrypted backup, then record its recovery evidence before significant operations.'); }
    else if (Number.isFinite(backupAgeDays) && backupAgeDays > 7) { add('backup', 'Backup freshness', 'warning', `Latest completed backup is ${backupAgeDays} day(s) old (${latestBackup.ts}).`, { value: latestBackup }); repair('backup', 'Refresh the backup', 'Create a new backup; verify the recovery point objective with a synthetic/isolated recovery test.'); }
    else add('backup', 'Backup freshness', 'ok', `Latest completed backup ${latestBackup.ts} (${backupAgeDays ?? 'unknown'} day(s) old).`, { value: latestBackup });
    const recoveryTests = safeCount(this.db, 'SELECT COUNT(*) c FROM recovery_tests WHERE finished_at IS NOT NULL');
    add('recovery_tests', 'Recovery verification', recoveryTests > 0 ? 'ok' : 'info', `${recoveryTests} completed recovery test(s) recorded.`);

    // Work queue and execution facts (optionally scoped to a project)
    const scope = projectId ? ' AND project_id = ?' : ''; const args = projectId ? [projectId] : [];
    const promptStatuses = {}; try { for (const r of this.db.prepare(`SELECT status, COUNT(*) c FROM prompt_runs WHERE 1=1${scope} GROUP BY status`).all(...args)) promptStatuses[r.status] = r.c; } catch { /* optional */ }
    const failed = promptStatuses.failed ?? 0; const blocked = promptStatuses.blocked ?? 0; const running = promptStatuses.running ?? 0; const queued = promptStatuses.queued ?? 0; const waiting = promptStatuses.waiting ?? 0;
    add('work_failures', 'Failed/blocked prompts', failed + blocked > 0 ? 'warning' : 'ok', `${failed} failed, ${blocked} blocked; ${running} running, ${queued} queued, ${waiting} waiting.`, { value: promptStatuses });
    if (failed + blocked > 0) repair('work_failures', 'Review failed/blocked execution', 'Open Progress or Backlog, inspect the latest error/blocker, then retry, reassign or add an owner decision. No automatic retry is performed.');
    const staleRunning = safeCount(this.db, `SELECT COUNT(*) c FROM prompt_runs WHERE status='running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?${scope}`, [at, ...args]);
    add('stale_leases', 'Stale running leases', staleRunning > 0 ? 'critical' : 'ok', `${staleRunning} running lease(s) expired at diagnosis time.`, { value: staleRunning });
    if (staleRunning > 0) repair('stale_leases', 'Recover expired execution leases', 'Inspect the durable scheduler/worker; do not duplicate execution. Restart cleanly only after checking the run evidence and ownership.');
    if (runtime.scheduler) add('scheduler', 'Scheduler', runtime.scheduler.started ? 'ok' : 'warning', `Scheduler ${runtime.scheduler.started ? 'started' : 'not started'}${runtime.scheduler.active != null ? ` · ${runtime.scheduler.active} active` : ''}.`, { value: runtime.scheduler });

    // Owner decisions and quality facts
    const openActions = safeCount(this.db, `SELECT COUNT(*) c FROM action_items WHERE status='open'${scope}`, args);
    add('owner_actions', 'Owner decisions waiting', openActions > 0 ? 'info' : 'ok', `${openActions} open action item(s).`, { value: openActions });
    if (openActions > 0) repair('owner_actions', 'Resolve owner decisions', 'Open Action Required / Universal Inbox; routine work should not block on decisions that are within approved policy.');
    const openFindings = safeCount(this.db, projectId ? "SELECT COUNT(*) c FROM verification_findings f JOIN verification_runs r ON r.id=f.run_id WHERE f.status IN ('open','fixed') AND r.project_id = ?" : "SELECT COUNT(*) c FROM verification_findings WHERE status IN ('open','fixed')", args);
    add('verification_findings', 'Open/unverified QA findings', openFindings > 0 ? 'warning' : 'ok', `${openFindings} finding(s) still open or awaiting independent verification.`, { value: openFindings });
    if (openFindings > 0) repair('verification_findings', 'Resolve QA findings', 'Open Verify Everything and complete corrective work plus independent verification; do not mark the instance healthy by suppressing the finding.');
    const highProactive = safeCount(this.db, `SELECT COUNT(*) c FROM proactive_findings WHERE status IN ('open','acknowledged','snoozed') AND severity IN ('high','critical')${scope}`, args);
    add('proactive_findings', 'High-severity proactive findings', highProactive > 0 ? 'warning' : 'ok', `${highProactive} active high/critical proactive finding(s).`, { value: highProactive });
    if (highProactive > 0) repair('proactive_findings', 'Review high-severity proactive findings', 'Open Proactive, inspect evidence and apply an explicit response policy; do not auto-remediate unless authorized.');

    // Local capacity visibility (informational)
    const activeLocalModels = safeCount(this.db, "SELECT COUNT(*) c FROM models WHERE source='ollama' AND lifecycle IN ('active','qualified')");
    add('local_models', 'Local model availability', activeLocalModels > 0 ? 'ok' : 'info', `${activeLocalModels} active/qualified local model(s) registered.`, { value: activeLocalModels });

    if (runtime.uptimeSeconds != null || runtime.memoryBytes != null) add('process', 'Runtime process', 'info', `Uptime ${runtime.uptimeSeconds ?? 'unknown'}s · RSS ${runtime.memoryBytes != null ? (runtime.memoryBytes / 1_048_576).toFixed(1) + ' MiB' : 'unknown'}.`, { value: { uptimeSeconds: runtime.uptimeSeconds ?? null, memoryBytes: runtime.memoryBytes ?? null } });

    const critical = checks.filter((c) => c.status === 'critical').length;
    const warnings = checks.filter((c) => c.status === 'warning').length;
    const status = critical > 0 ? 'critical' : warnings > 0 ? 'attention' : 'healthy';
    return {
      diagnosedAt: at, projectId, status, facts: { databaseIntegrity: integrity, migrations: migrations.length, latestMigration: migrations.at(-1)?.id ?? null, journalMode, dbSizeBytes: dbSize, lastBackupAt: latestBackup?.ts ?? null, promptStatuses, openActions, openVerificationFindings: openFindings, highProactiveFindings: highProactive, activeLocalModels, staleRunningLeases: staleRunning, recoveryTests },
      checks, repairs,
      policy: 'Status is derived from explicit live checks (critical > attention > healthy); no arbitrary score. Repairs are suggestions requiring explicit action, not silent fixes.',
      repairPolicy: this.repairCapabilities(),
    };
  }

  /**
   * Build a repair plan. With dryRun:true this is a pure preview (no writes).
   * Otherwise an executable plan is persisted to audit_events and must be
   * applied by id with confirm:true before its TTL expires.
   * actions is mandatory and is the explicit per-plan owner allowlist.
   */
  planRepair({ projectId: rawProjectId = null, actions, actor = 'owner', reason = '', dryRun = false } = {}) {
    this.#assertRepairsEnabled();
    if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
    const projectId = this.#project(rawProjectId);
    const act = this.#actor(actor);
    const why = this.#reason(reason);
    if (!Array.isArray(actions) || actions.length === 0) throw new Error(`actions must be a non-empty array drawn from: ${REPAIR_ACTIONS.join(', ')}`);
    for (const action of actions) {
      if (typeof action !== 'string' || !REPAIR_ACTIONS.includes(action)) throw new Error(`unsupported repair action: ${String(action)}; allowed: ${REPAIR_ACTIONS.join(', ')}`);
    }
    if (new Set(actions).size !== actions.length) throw new Error('actions must not contain duplicates');
    const orderedActions = REPAIR_ACTIONS.filter((a) => actions.includes(a));
    this.#assertIntegrity();
    const nowMs = this.#nowMs();
    const at = new Date(nowMs).toISOString();
    const items = []; const skipped = []; let staleCandidates = 0; let backupFact = null;
    if (orderedActions.includes('requeue_stale_leases')) {
      const lease = this.#staleLeaseCandidates(projectId, at);
      items.push(...lease.items); skipped.push(...lease.skipped); staleCandidates = lease.candidates;
    }
    if (orderedActions.includes('refresh_backup')) {
      const backup = this.#backupAssessment(nowMs);
      backupFact = backup.fact;
      if (backup.item) items.push(backup.item);
      if (backup.skipped) skipped.push(backup.skipped);
    }
    const base = {
      version: PLAN_VERSION, projectId, actions: orderedActions, actor: act, reason: why,
      createdAt: at, diagnosedAt: at,
      summary: { staleRunningLeases: staleCandidates, backup: backupFact },
      items, skipped,
    };
    if (dryRun || items.length === 0) {
      return { planId: null, status: dryRun ? 'preview' : 'no_op', persisted: false, dryRun, executable: items.length > 0, createdAt: at, expiresAt: null, ...base };
    }
    const planId = `hrp_${randomUUID()}`;
    const expiresAt = new Date(nowMs + this.planTtlMs).toISOString();
    const body = { planId, ...base, expiresAt };
    const payload = { ...body, fingerprint: fingerprintOf(body) };
    this.db.prepare('INSERT INTO audit_events (id, ts, project_id, action, payload_json) VALUES (?,?,?,?,?)')
      .run(planId, at, projectId, PLAN_ACTION, JSON.stringify(payload));
    return { ...payload, persisted: true, dryRun: false, executable: true, status: 'planned' };
  }

  /**
   * Apply a persisted plan exactly once. Requires confirm:true. Rows are only
   * touched when they still match the planned pre-image (compare-and-swap).
   * refresh_backup delegates to the injected safe backupRunner and then checks
   * that a fresh completed backup row is recorded.
   */
  async applyRepair(planId, { confirm = false, actor = null, reason = null } = {}) {
    this.#assertRepairsEnabled();
    if (confirm !== true) throw new Error('explicit confirm: true is required to apply a repair plan');
    const plan = this.#loadPlan(planId);
    this.#assertAllowlistedPlan(plan);
    const applyId = `hra_${planId}`; const resultId = `hrx_${planId}`;
    const existingApply = this.#event(applyId, APPLY_ACTION);
    if (existingApply) {
      if (existingApply.payload.complete !== true && !this.#event(resultId, RESULT_ACTION)) throw new Error('repair plan was already claimed and is incomplete; inspect the audit record before acting');
      throw new Error('repair plan has already been applied; create a new plan');
    }
    const nowMs = this.#nowMs();
    if (nowMs > Date.parse(plan.expiresAt)) throw new Error('repair plan has expired; create a new plan');
    if (plan.items.some((i) => i.kind === 'refresh_backup') && typeof this.backupRunner !== 'function') throw new Error('backup runner is not configured; no repair was applied');
    this.#assertIntegrity();
    const act = this.#actor(actor ?? plan.actor);
    const why = this.#reason(reason ?? plan.reason);
    const startedAt = new Date(nowMs).toISOString();
    const pendingBackupOutcomes = plan.items.filter((i) => i.kind === 'refresh_backup').map((item) => ({ ...item, outcome: 'pending' }));
    const outcomes = [];
    let applyPayload;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Re-check inside the write transaction to close duplicate-apply races.
      if (this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(applyId)) throw new Error('repair plan has already been applied; create a new plan');
      for (const item of plan.items) {
        if (item.kind !== 'requeue_stale_lease') continue;
        const base = { kind: item.kind, runId: item.runId, projectId: item.projectId };
        const row = this.db.prepare('SELECT id, project_id, status, lease_owner, lease_expires_at, heartbeat_at, attempts, cancel_requested, updated_at FROM prompt_runs WHERE id = ?').get(item.runId);
        if (!row) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'run_not_found', reason: 'The prompt run no longer exists.' }); continue; }
        if (row.project_id !== item.projectId) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'project_changed', reason: 'The prompt run no longer belongs to the planned project.' }); continue; }
        if (row.status !== 'running') { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'status_changed', reason: `The run is now ${row.status}; it was not overwritten.` }); continue; }
        if (Number(row.cancel_requested) !== 0) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'cancel_requested', reason: 'The run is now flagged for cancellation; it was left for the cancellation path.' }); continue; }
        if (row.lease_expires_at == null || row.lease_expires_at > startedAt) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'lease_not_expired', reason: 'The lease is missing or no longer expired at apply time.' }); continue; }
        const unchanged = (row.lease_owner ?? null) === (item.leaseOwner ?? null)
          && (row.heartbeat_at ?? null) === (item.heartbeatAt ?? null)
          && row.lease_expires_at === item.leaseExpiresAt
          && Number(row.attempts ?? 0) === Number(item.attempts)
          && (row.updated_at ?? null) === (item.updatedAt ?? null);
        if (!unchanged) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'row_changed_since_plan', reason: 'The run changed after planning; it was not overwritten.' }); continue; }
        const updated = this.db.prepare(`UPDATE prompt_runs SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
          WHERE id = ? AND project_id = ? AND status = 'running' AND cancel_requested = 0
            AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?
            AND lease_owner IS ? AND heartbeat_at IS ? AND attempts = ? AND updated_at IS ?`)
          .run(startedAt, item.runId, item.projectId, startedAt, item.leaseOwner ?? null, item.heartbeatAt ?? null, Number(item.attempts), item.updatedAt ?? null);
        if (Number(updated.changes ?? 0) !== 1) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'concurrent_change', reason: 'The run changed during apply; no overwrite was performed.' }); continue; }
        outcomes.push({
          ...base, outcome: 'executed',
          before: { status: row.status, leaseOwner: row.lease_owner ?? null, leaseExpiresAt: row.lease_expires_at, heartbeatAt: row.heartbeat_at ?? null, attempts: Number(row.attempts ?? 0), updatedAt: row.updated_at ?? null },
          after: { status: 'queued', leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, attempts: Number(row.attempts ?? 0), updatedAt: startedAt },
        });
      }
      const combined = [...outcomes, ...pendingBackupOutcomes];
      const leaseOnly = pendingBackupOutcomes.length === 0;
      const counts = countOutcomes(combined);
      const finishedAt = leaseOnly ? new Date(this.#nowMs()).toISOString() : null;
      applyPayload = {
        planId, applyId, status: leaseOnly ? terminalStatus(counts) : 'in_progress', complete: leaseOnly,
        startedAt, finishedAt, actor: act, reason: why, projectId: plan.projectId ?? null,
        counts, outcomes: combined,
        rollbackAvailable: outcomes.some((o) => o.outcome === 'executed' && o.kind === 'requeue_stale_lease'),
        backupFreshAfter: null, latestBackupAfter: null,
      };
      this.db.prepare('INSERT INTO audit_events (id, ts, project_id, action, payload_json) VALUES (?,?,?,?,?)')
        .run(applyId, startedAt, plan.projectId ?? null, APPLY_ACTION, JSON.stringify(applyPayload));
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
    if (pendingBackupOutcomes.length === 0) return applyPayload;

    const runner = this.backupRunner;
    let lastBackupAfter = null;
    for (const pending of pendingBackupOutcomes) {
      const context = Object.freeze({
        planId, applyId, actor: act, reason: why, projectId: plan.projectId ?? null,
        previousBackupId: pending.previousBackupId ?? null, previousBackupAt: pending.previousBackupAt ?? null,
        backupAgeDays: pending.backupAgeDays ?? null, reasonCode: pending.reasonCode ?? null,
        trigger: 'owner_explicit_repair',
      });
      let runnerResult;
      try { runnerResult = await runner(context); }
      catch (error) {
        Object.assign(pending, { outcome: 'failed', reasonCode: 'backup_runner_failed', error: errorText(error), result: null });
        continue;
      }
      let latestAfter = null; let freshAfter = false;
      try {
        latestAfter = this.#latestCompletedBackup();
        const ageRaw = latestAfter?.ts ? Math.floor((this.#nowMs() - Date.parse(latestAfter.ts)) / 86_400_000) : null;
        freshAfter = Boolean(latestAfter) && !(Number.isFinite(ageRaw) && ageRaw > 7);
      } catch { freshAfter = false; }
      lastBackupAfter = latestAfter;
      if (freshAfter) {
        Object.assign(pending, { outcome: 'executed', result: resultJson(runnerResult), backupAfter: { id: latestAfter.id, ts: latestAfter.ts } });
      } else {
        Object.assign(pending, {
          outcome: 'failed', reasonCode: 'backup_not_fresh_after_runner',
          error: 'The backup runner completed but no fresh completed backup is recorded; verify the backup integration before treating freshness as repaired.',
          result: resultJson(runnerResult),
        });
      }
    }
    const finishedAt = new Date(this.#nowMs()).toISOString();
    const counts = countOutcomes(applyPayload.outcomes);
    const resultPayload = {
      planId, applyId, status: terminalStatus(counts), complete: true,
      startedAt, finishedAt, actor: act, reason: why, projectId: plan.projectId ?? null,
      counts, outcomes: applyPayload.outcomes,
      rollbackAvailable: applyPayload.outcomes.some((o) => o.outcome === 'executed' && o.kind === 'requeue_stale_lease'),
      backupFreshAfter: pendingBackupOutcomes.every((o) => o.outcome === 'executed'),
      latestBackupAfter: lastBackupAfter ? { id: lastBackupAfter.id, ts: lastBackupAfter.ts } : null,
    };
    this.db.prepare('INSERT INTO audit_events (id, ts, project_id, action, payload_json) VALUES (?,?,?,?,?)')
      .run(resultId, finishedAt, plan.projectId ?? null, RESULT_ACTION, JSON.stringify(resultPayload));
    return resultPayload;
  }

  /**
   * Best-effort, explicit rollback of executed lease requeues. Only touches a
   * run that still matches the post-apply pre-image (queued, lease cleared,
   * same attempts/updated_at). Backup artifacts are append-only and are never
   * deleted or overwritten; they are reported as not reverted.
   */
  rollbackRepair(planId, { confirm = false, actor = null, reason = null } = {}) {
    this.#assertRepairsEnabled();
    if (confirm !== true) throw new Error('explicit confirm: true is required to roll back a repair');
    const plan = this.#loadPlan(planId);
    this.#assertAllowlistedPlan(plan);
    const applyId = `hra_${planId}`; const resultId = `hrx_${planId}`; const rollbackId = `hrb_${planId}`;
    const applyEvent = this.#event(applyId, APPLY_ACTION);
    if (!applyEvent) throw new Error('repair plan has not been applied');
    const resultEvent = this.#event(resultId, RESULT_ACTION);
    const finalPayload = resultEvent?.payload ?? applyEvent.payload;
    if (!resultEvent && applyEvent.payload.complete !== true) throw new Error('repair application is incomplete or interrupted; inspect the audit record before acting');
    if (this.#event(rollbackId, ROLLBACK_ACTION)) throw new Error('repair plan has already been rolled back');
    const act = this.#actor(actor ?? plan.actor);
    const why = this.#reason(reason ?? '');
    const at = new Date(this.#nowMs()).toISOString();
    const outcomes = [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(rollbackId)) throw new Error('repair plan has already been rolled back');
      for (const prior of Array.isArray(finalPayload.outcomes) ? finalPayload.outcomes : []) {
        if (prior.kind === 'refresh_backup') {
          if (prior.outcome === 'executed') outcomes.push({ kind: 'refresh_backup', outcome: 'skipped', reasonCode: 'backup_rollback_not_supported', reason: 'Backup artifacts are append-only; rollback never deletes or overwrites them.' });
          continue;
        }
        if (prior.kind !== 'requeue_stale_lease' || prior.outcome !== 'executed') continue;
        const base = { kind: prior.kind, runId: prior.runId, projectId: prior.projectId };
        const row = this.db.prepare('SELECT id, project_id, status, lease_owner, lease_expires_at, heartbeat_at, attempts, cancel_requested, updated_at FROM prompt_runs WHERE id = ?').get(prior.runId);
        if (!row) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'run_not_found', reason: 'The prompt run no longer exists.' }); continue; }
        const after = prior.after; const before = prior.before;
        const unchanged = row.project_id === prior.projectId
          && row.status === 'queued' && Number(row.cancel_requested) === 0
          && row.lease_owner == null && row.lease_expires_at == null && row.heartbeat_at == null
          && Number(row.attempts ?? 0) === Number(after.attempts)
          && (row.updated_at ?? null) === (after.updatedAt ?? null);
        if (!unchanged) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'row_changed_since_apply', reason: 'The run changed after the repair (for example the scheduler claimed it); rollback will not overwrite newer state.' }); continue; }
        const updated = this.db.prepare(`UPDATE prompt_runs SET status = 'running', lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?, updated_at = ?
          WHERE id = ? AND project_id = ? AND status = 'queued' AND cancel_requested = 0
            AND lease_owner IS NULL AND lease_expires_at IS NULL AND heartbeat_at IS NULL
            AND attempts = ? AND updated_at IS ?`)
          .run(before.leaseOwner ?? null, before.leaseExpiresAt, before.heartbeatAt ?? null, at, prior.runId, prior.projectId, Number(after.attempts), after.updatedAt ?? null);
        if (Number(updated.changes ?? 0) !== 1) { outcomes.push({ ...base, outcome: 'skipped', reasonCode: 'concurrent_change', reason: 'The run changed during rollback; no overwrite was performed.' }); continue; }
        outcomes.push({
          ...base, outcome: 'rolled_back',
          restored: { status: 'running', leaseOwner: before.leaseOwner ?? null, leaseExpiresAt: before.leaseExpiresAt, heartbeatAt: before.heartbeatAt ?? null, attempts: Number(before.attempts ?? 0), updatedAt: at },
        });
      }
      const counts = { planned: outcomes.length, rolledBack: outcomes.filter((o) => o.outcome === 'rolled_back').length, skipped: outcomes.filter((o) => o.outcome === 'skipped').length, failed: outcomes.filter((o) => o.outcome === 'failed').length };
      const status = counts.rolledBack > 0 ? (counts.skipped + counts.failed > 0 ? 'partial' : 'completed') : 'no_changes';
      const payload = { planId, rollbackId, actor: act, reason: why, rolledBackAt: at, status, counts, outcomes };
      this.db.prepare('INSERT INTO audit_events (id, ts, project_id, action, payload_json) VALUES (?,?,?,?,?)')
        .run(rollbackId, at, plan.projectId ?? null, ROLLBACK_ACTION, JSON.stringify(payload));
      this.db.exec('COMMIT');
      return payload;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
  }

  /** Read a plan and its apply/result/rollback audit records. */
  getRepairStatus(planId) {
    const plan = this.#loadPlan(planId);
    const applyEvent = this.#event(`hra_${planId}`, APPLY_ACTION);
    const resultEvent = this.#event(`hrx_${planId}`, RESULT_ACTION);
    const rollbackEvent = this.#event(`hrb_${planId}`, ROLLBACK_ACTION);
    const apply = applyEvent?.payload ?? null; const result = resultEvent?.payload ?? null; const rollback = rollbackEvent?.payload ?? null;
    const expired = !apply && this.#nowMs() > Date.parse(plan.expiresAt);
    let state;
    if (rollback) state = rollback.status === 'completed' ? 'rolled_back' : rollback.status === 'partial' ? 'rolled_back_partial' : 'rollback_no_changes';
    else if (result) state = result.status;
    else if (apply) state = apply.complete === true ? apply.status : 'in_progress';
    else state = expired ? 'expired' : 'planned';
    return {
      planId, state, expired, plan, apply, result, rollback,
      outcome: result ?? apply,
      audit: { planEventId: planId, applyEventId: apply ? `hra_${planId}` : null, resultEventId: result ? `hrx_${planId}` : null, rollbackEventId: rollback ? `hrb_${planId}` : null },
    };
  }

  /** Newest-first repair audit records (local audit_events, no new table). */
  listRepairAudit({ projectId = null, limit = 50 } = {}) {
    if (projectId !== null && typeof projectId !== 'string') throw new Error('projectId must be a string or null');
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('limit must be an integer between 1 and 200');
    const scope = projectId ? ' AND project_id = ?' : '';
    const rows = this.db.prepare(`SELECT id, ts, project_id, action, payload_json FROM audit_events WHERE action IN (?,?,?,?)${scope} ORDER BY ts DESC, rowid DESC LIMIT ?`)
      .all(...REPAIR_EVENT_ACTIONS, ...(projectId ? [projectId] : []), limit);
    return rows.map((row) => {
      let payload; try { payload = JSON.parse(row.payload_json); } catch { throw new Error('repair audit record is corrupt'); }
      return { auditId: row.id, ts: row.ts, projectId: row.project_id ?? null, action: row.action, payload };
    });
  }
}
