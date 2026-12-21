// Durable prompt scheduler backed by the canonical store.
//
// This replaces the previous process-local array + single worker. Claims are
// atomic rows in prompt_runs, protected by owner leases and heartbeats. It
// supports bounded concurrency, per-project limits, least-recently-served
// project fairness inside a priority band, cancellation, and crash recovery.
//
// Cezar remains the authoritative upstream engineering/task engine. Prompt
// runs are the chat-to-execution bridge and share the same work_items and
// checkpoints; this scheduler never creates a second task store.

import { randomUUID } from 'node:crypto';

const PRIORITY = { critical: 0, high: 1, medium: 2, low: 3 };
const TERMINAL = new Set(['completed', 'failed', 'blocked', 'waiting', 'cancelled']);
const PAUSED_REASONS = new Set(['shutdown']);

function iso(ts) { return new Date(ts).toISOString(); }
function addMs(now, ms) { return new Date(now + ms).toISOString(); }

export class DurablePromptScheduler {
  constructor({
    db, worker, concurrency = 2, perProjectConcurrency = 1, pollMs = 500,
    leaseMs = 15_000, heartbeatMs = Math.min(5_000, Math.max(500, Math.floor(leaseMs / 3))),
    monitorMs = 250, ownerId = `worker_${process.pid}_${randomUUID().slice(0, 8)}`, now = () => Date.now(),
  }) {
    if (!db || typeof worker !== 'function') throw new Error('DurablePromptScheduler requires db and worker');
    this.db = db;
    this.worker = worker;
    this.concurrency = Math.max(1, concurrency);
    this.perProjectConcurrency = Math.max(1, perProjectConcurrency);
    this.pollMs = pollMs;
    this.leaseMs = leaseMs;
    this.heartbeatMs = heartbeatMs;
    this.monitorMs = monitorMs;
    this.ownerId = ownerId;
    this.now = now;
    this.active = new Map();
    this.started = false;
    this.stopping = false;
    this.timer = null;
    this.idleWaiters = [];
  }

  start() {
    if (this.started) return this;
    this.started = true;
    this.stopping = false;
    this.recoverExpired();
    this.kick();
    return this;
  }

  /** Requeue expired running leases and cancel queued rows already marked cancelled. */
  recoverExpired() {
    const nowIso = iso(this.now());
    this.db.prepare(`UPDATE prompt_runs
      SET status = 'cancelled', completed_at = COALESCE(completed_at, ?), updated_at = ?,
          lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
      WHERE status = 'queued' AND cancel_requested = 1`).run(nowIso, nowIso);
    const recovered = this.db.prepare(`UPDATE prompt_runs
      SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
      WHERE status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`).run(nowIso, nowIso);
    return Number(recovered.changes ?? 0);
  }

  kick() {
    if (!this.started || this.stopping || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, 0);
    this.timer.unref?.();
  }

  tick() {
    if (!this.started || this.stopping) return;
    try {
      while (this.active.size < this.concurrency) {
        const run = this.#claimNext();
        if (!run) break;
        this.#launch(run);
      }
    } catch (error) {
      // A scheduler fault must not crash the HTTP process. It is left visible
      // in the audit log and retried on the next poll.
      this.#audit('scheduler.tick_failed', { error: error instanceof Error ? error.message : String(error) });
    }
    this.#settleIdleWaiters();
    if (!this.stopping && this.active.size < this.concurrency) this.#scheduleNextPoll();
  }

  #scheduleNextPoll() {
    if (!this.started || this.stopping || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, this.pollMs);
    this.timer.unref?.();
  }

  #claimNext() {
    const now = this.now();
    const nowIso = iso(now);
    const leaseIso = addMs(now, this.leaseMs);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Least-recently-served project first inside each priority band. The
      // per-project running count gate prevents one project monopolizing slots.
      const candidate = this.db.prepare(`
        SELECT r.id, r.project_id FROM prompt_runs r
        JOIN projects p ON p.id = r.project_id
        WHERE r.status = 'queued' AND r.cancel_requested = 0
          AND (SELECT COUNT(*) FROM prompt_runs a
               WHERE a.project_id = r.project_id AND a.status = 'running'
                 AND a.lease_expires_at IS NOT NULL AND a.lease_expires_at > ?) < ?
        ORDER BY
          CASE r.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
          COALESCE(p.queue_last_dispatched_at, '') ASC,
          r.created_at ASC, r.rowid ASC
        LIMIT 1`).get(nowIso, this.perProjectConcurrency);
      if (!candidate) {
        this.db.exec('COMMIT');
        return null;
      }
      const claimed = this.db.prepare(`UPDATE prompt_runs SET
          status = 'running', lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
          started_at = COALESCE(started_at, ?), attempts = attempts + 1, updated_at = ?
        WHERE id = ? AND status = 'queued' AND cancel_requested = 0`).run(
        this.ownerId, leaseIso, nowIso, nowIso, nowIso, candidate.id,
      );
      if (Number(claimed.changes ?? 0) !== 1) { this.db.exec('ROLLBACK'); return null; }
      this.db.prepare('UPDATE projects SET queue_last_dispatched_at = ? WHERE id = ?').run(nowIso, candidate.project_id);
      this.db.exec('COMMIT');
      return this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(candidate.id);
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
  }

  #audit(action, payload) {
    try {
      this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
        .run(`ae_${randomUUID().slice(0, 8)}`, action, JSON.stringify(payload));
    } catch { /* audit must not break scheduling */ }
  }

  #launch(run) {
    const controller = new AbortController();
    const entry = { run, controller, promise: null, cancelObserved: false, lostLease: false };
    this.active.set(run.id, entry);
    const hb = setInterval(() => this.#heartbeat(run.id, entry), this.heartbeatMs);
    const monitor = setInterval(() => this.#monitor(run.id, entry), this.monitorMs);
    hb.unref?.(); monitor.unref?.();
    entry.heartbeatTimer = hb;
    entry.monitorTimer = monitor;
    entry.promise = (async () => {
      let outcome;
      try {
        const result = await this.worker(run, { signal: controller.signal, scheduler: this, ownerId: this.ownerId });
        if (controller.signal.aborted) {
          const reason = String(controller.signal.reason ?? '');
          outcome = { status: PAUSED_REASONS.has(reason) ? 'paused' : 'cancelled', error: PAUSED_REASONS.has(reason) ? null : (reason || 'cancelled') };
        } else if (result && typeof result === 'object') {
          outcome = result;
        } else {
          outcome = { status: 'completed' };
        }
      } catch (error) {
        if (controller.signal.aborted) {
          const reason = String(controller.signal.reason ?? '');
          outcome = { status: PAUSED_REASONS.has(reason) ? 'paused' : 'cancelled', error: PAUSED_REASONS.has(reason) ? null : (reason || 'cancelled') };
        } else {
          outcome = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
        }
      } finally {
        clearInterval(hb); clearInterval(monitor);
      }
      this.#finalize(run.id, outcome, entry);
      this.active.delete(run.id);
      this.#settleIdleWaiters();
      this.kick();
    })();
  }

  #heartbeat(runId, entry) {
    if (entry.controller.signal.aborted) return;
    const now = this.now();
    try {
      const r = this.db.prepare(`UPDATE prompt_runs SET lease_expires_at = ?, heartbeat_at = ?, updated_at = ?
        WHERE id = ? AND status = 'running' AND lease_owner = ?`).run(
        addMs(now, this.leaseMs), iso(now), iso(now), runId, this.ownerId,
      );
      if (Number(r.changes ?? 0) !== 1) {
        entry.lostLease = true;
        entry.controller.abort('lease-lost');
      }
    } catch { /* next monitor tick will try again */ }
  }

  #monitor(runId, entry) {
    if (entry.controller.signal.aborted) return;
    try {
      const row = this.db.prepare('SELECT status, cancel_requested, lease_owner FROM prompt_runs WHERE id = ?').get(runId);
      if (!row || row.status !== 'running' || row.lease_owner !== this.ownerId) {
        entry.lostLease = true;
        entry.controller.abort('lease-lost');
      } else if (row.cancel_requested) {
        entry.cancelObserved = true;
        entry.controller.abort('cancelled');
      }
    } catch { /* database busy; retry next tick */ }
  }

  #finalize(runId, outcome, entry) {
    const current = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(runId);
    if (!current) return;
    // A cancelled token must not be overwritten by a late success. Only the
    // lease owner that still holds a running row may finalize it.
    if (current.status !== 'running' || current.lease_owner !== this.ownerId) return;
    if (current.cancel_requested) outcome = { ...outcome, status: 'cancelled', error: outcome.error ?? current.cancel_reason ?? 'cancelled by owner' };
    if (entry.lostLease && !current.cancel_requested) return;
    const nowIso = iso(this.now());
    const status = PAUSED_REASONS.has(outcome.status) ? 'queued' : outcome.status;
    if (!['completed', 'failed', 'blocked', 'waiting', 'cancelled', 'queued'].includes(status)) {
      outcome = { ...outcome, status: 'failed', error: `invalid worker outcome: ${String(outcome.status)}` };
    }
    const finalStatus = status === 'queued' ? 'queued' : outcome.status;
    this.db.prepare(`UPDATE prompt_runs SET
        status = ?, output_text = COALESCE(?, output_text), provider = COALESCE(?, provider),
        model = COALESCE(?, model), error = ?, capacity_json = COALESCE(?, capacity_json),
        completed_at = CASE WHEN ? IN ('queued','waiting') THEN NULL ELSE COALESCE(completed_at, ?) END,
        lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'running' AND lease_owner = ?`).run(
      finalStatus, outcome.output ?? null, outcome.provider ?? null, outcome.model ?? null,
      outcome.error ?? null, outcome.capacity ? JSON.stringify(outcome.capacity) : null,
      finalStatus, nowIso, nowIso, runId, this.ownerId,
    );
  }

  /**
   * Request cancellation. Queued and waiting rows become cancelled immediately;
   * a running/starting row is flagged and its in-flight worker is aborted.
   */
  cancel(id, reason = 'cancelled by owner') {
    const row = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
    if (!row) return { found: false };
    const nowIso = iso(this.now());
    if (['cancelled', 'completed', 'failed', 'blocked'].includes(row.status)) {
      return { found: true, changed: false, status: row.status };
    }
    if (row.status === 'queued' || row.status === 'waiting') {
      const r = this.db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = ?,
          completed_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
        WHERE id = ? AND status = ?`).run(reason, nowIso, nowIso, id, row.status);
      return { found: true, changed: Number(r.changes ?? 0) > 0, status: 'cancelled' };
    }
    if (row.status === 'running') {
      this.db.prepare('UPDATE prompt_runs SET cancel_requested = 1, cancel_reason = ?, updated_at = ? WHERE id = ?').run(reason, nowIso, id);
      const entry = this.active.get(id);
      if (entry) {
        entry.cancelObserved = true;
        entry.controller.abort('cancelled');
      }
      return { found: true, changed: true, status: 'running', cancelling: true };
    }
    return { found: true, changed: false, status: row.status };
  }

  settle() {
    return Promise.allSettled([...this.active.values()].map((entry) => entry.promise));
  }

  async whenIdle({ timeoutMs = 10_000 } = {}) {
    const started = Date.now();
    while (true) {
      const pending = this.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status IN ('queued','running')").get().c;
      if (pending === 0 && this.active.size === 0) return true;
      if (Date.now() - started > timeoutMs) return false;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  #settleIdleWaiters() {
    if (this.active.size !== 0) return;
    for (const waiter of this.idleWaiters.splice(0)) waiter();
  }

  /** Graceful shutdown: abort active work with the "shutdown" reason so the
   * scheduler can return it to queued for recovery, then wait for settlement. */
  async stop({ timeoutMs = 5_000 } = {}) {
    this.stopping = true;
    this.started = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    for (const entry of this.active.values()) entry.controller.abort('shutdown');
    const settled = await Promise.race([
      this.settle().then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    return { settled, active: this.active.size };
  }
}

export { PRIORITY, TERMINAL };
