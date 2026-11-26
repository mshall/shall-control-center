// shall-outcomes — outcomes center, DORA-style flow metrics, notifications
// (REQ-029/031). Every number is computed from REAL rows in the canonical
// store (stage_transitions, work_items) — a metric with no data is reported
// as null with its reason, never as zero-by-assumption.

import { randomUUID } from 'node:crypto';

const DAY_MS = 86_400_000;
const parse = (ts) => new Date(String(ts).replace(' ', 'T') + (String(ts).endsWith('Z') ? '' : 'Z')).getTime();

/**
 * DORA-style flow metrics for a project over a trailing window.
 * deploymentFrequency: 'done' transitions per day (personal platform —
 *   completing work IS the delivery event; documented as such).
 * leadTimeHours: created_at → first 'done' transition, per item.
 * changeFailRate: reopened or failed transitions after first done, per item.
 * mttrHours: first done → return to done after a reopen/failure, per item.
 */
export function doraMetrics(db, projectId, { windowDays = 30, now = Date.now() } = {}) {
  const since = new Date(now - windowDays * DAY_MS).toISOString();
  // projectId null → whole-platform view across all projects.
  const where = projectId ? 'WHERE project_id = ? AND deleted_at IS NULL' : 'WHERE deleted_at IS NULL';
  const args = projectId ? [projectId] : [];
  const items = db.prepare(`SELECT id, title, project_id, created_at, completed_at FROM work_items ${where}`).all(...args);
  const transitions = projectId
    ? db.prepare('SELECT * FROM stage_transitions WHERE work_item_id IN (SELECT id FROM work_items WHERE project_id = ?) ORDER BY ts').all(projectId)
    : db.prepare('SELECT * FROM stage_transitions ORDER BY ts').all();
  const byItem = new Map();
  for (const t of transitions) {
    if (!byItem.has(t.work_item_id)) byItem.set(t.work_item_id, []);
    byItem.get(t.work_item_id).push(t);
  }

  const dones = transitions.filter((t) => t.to_stage === 'done' && parse(t.ts) >= parse(since));
  const deploymentFrequency = windowDays > 0 ? Math.round((dones.length / windowDays) * 100) / 100 : null;

  const leadTimes = [];
  const failFlags = [];
  const recoveryTimes = [];
  for (const item of items) {
    const ts = byItem.get(item.id) ?? [];
    const firstDone = ts.find((t) => t.to_stage === 'done');
    if (!firstDone) continue;
    const created = item.created_at ? parse(item.created_at) : null;
    if (created) leadTimes.push((parse(firstDone.ts) - created) / 3_600_000);
    const after = ts.filter((t) => parse(t.ts) > parse(firstDone.ts));
    const fail = after.find((t) => t.to_stage === 'reopened' || t.to_stage === 'failed');
    failFlags.push(Boolean(fail));
    if (fail) {
      const recovered = after.find((t) => parse(t.ts) > parse(fail.ts) && t.to_stage === 'done');
      if (recovered) recoveryTimes.push((parse(recovered.ts) - parse(fail.ts)) / 3_600_000);
    }
  }

  const mean = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null);
  return {
    windowDays,
    completedInWindow: dones.length,
    deploymentFrequency,
    leadTimeHours: { mean: mean(leadTimes), samples: leadTimes.length },
    changeFailRate: failFlags.length ? Math.round((failFlags.filter(Boolean).length / failFlags.length) * 1000) / 10 : null,
    changeFailSamples: failFlags.length,
    mttrHours: recoveryTimes.length ? { mean: mean(recoveryTimes), samples: recoveryTimes.length } : { mean: null, samples: 0, reason: 'no recovered failures in history yet' },
    basis: 'computed from stage_transitions + work_items; completing work is the delivery event on this personal platform',
  };
}

/** Completed-work report: items done in the window with cycle evidence. */
export function outcomesReport(db, projectId, { windowDays = 30, now = Date.now() } = {}) {
  const sinceIso = new Date(now - windowDays * DAY_MS).toISOString().slice(0, 19);
  const projFilter = projectId ? 'AND w.project_id = ?' : '';
  const args = projectId ? [sinceIso, projectId] : [sinceIso];
  const doneItems = db.prepare(`
    SELECT w.id, w.title, w.kind, w.priority, MAX(t.ts) AS done_at
    FROM work_items w JOIN stage_transitions t ON t.work_item_id = w.id AND t.to_stage = 'done'
    WHERE w.deleted_at IS NULL AND t.ts >= ? ${projFilter}
    GROUP BY w.id ORDER BY done_at DESC`).all(...args);
  const byStage = db.prepare(`
    SELECT stage, COUNT(*) c FROM work_items WHERE deleted_at IS NULL ${projFilter.replace('w.', '')} GROUP BY stage ORDER BY c DESC`).all(...(projectId ? [projectId] : []));
  return { windowDays, doneItems, stageDistribution: byStage };
}

// ---------------------------------------------------------------------------
// Notifications (in-app only — never email/webhook without owner consent).
// ---------------------------------------------------------------------------
export class NotificationCenter {
  constructor(db) { this.db = db; }

  notify({ type, title, body = null, refId = null, severity = 'info' }) {
    const id = `nt_${randomUUID().slice(0, 8)}`;
    this.db.prepare('INSERT INTO notifications (id, type, severity, title, body, ref_id) VALUES (?,?,?,?,?,?)')
      .run(id, type, severity, title, body, refId);
    return { id };
  }

  list({ unreadOnly = false, limit = 50 } = {}) {
    return this.db.prepare(
      `SELECT * FROM notifications ${unreadOnly ? 'WHERE read_at IS NULL' : ''} ORDER BY created_at DESC LIMIT ?`
    ).all(limit);
  }

  unreadCount() {
    return this.db.prepare('SELECT COUNT(*) c FROM notifications WHERE read_at IS NULL').get().c;
  }

  markRead(id) {
    this.db.prepare("UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(id);
    return { id, read: true };
  }

  markAllRead() {
    this.db.prepare("UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE read_at IS NULL").run();
    return { read: 'all' };
  }
}
