// shall-collab — structured cross-agent communication (WORKFORCE_EXTENSION_SPEC §9).
// Durable, versioned, deduplicated events with delegation-depth and volume
// guardrails so agent coordination can never become an uncontrolled loop.
import { randomUUID } from 'node:crypto';

export const EVENT_TYPES = [
  'TASK_CREATED', 'TASK_ASSIGNED', 'TASK_STARTED', 'DEPENDENCY_DISCOVERED',
  'CONTRACT_PUBLISHED', 'CONTRACT_UPDATED', 'ARCHITECTURE_DECISION_CREATED',
  'IMPLEMENTATION_COMPLETED', 'REVIEW_REQUESTED', 'REVIEW_FAILED', 'REVIEW_APPROVED',
  'SECURITY_ISSUE_FOUND', 'TEST_FAILED', 'TEST_PASSED', 'AGENT_BLOCKED',
  'AGENT_UNAVAILABLE', 'HANDOVER_CREATED', 'TASK_REASSIGNED',
  'DEPLOYMENT_APPROVAL_REQUESTED', 'DEPLOYMENT_COMPLETED', 'POST_DEPLOYMENT_VERIFIED',
  'TASK_COMPLETED',
];

const id = (p) => `${p}_${randomUUID().slice(0, 8)}`;

export class CollabError extends Error {
  constructor(reason, detail) { super(`${reason}${detail ? `: ${detail}` : ''}`); this.reason = reason; }
}

export class CollabService {
  constructor(db) { this.db = db; }

  limits() {
    return this.db.prepare("SELECT * FROM collab_limits WHERE id = 'default'").get();
  }

  /**
   * Publish a structured event. Enforces §9 guardrails:
   * known type, delegation depth cap, per-item volume cap, dedup by dedup_key.
   * Returns { event, duplicated } — a duplicate returns the original, never a second row.
   */
  publish({ type, projectId = null, workItemId = null, actorRoleId = null, actorKind = 'system',
            correlationId = null, causationId = null, payload = {}, artifacts = [], dedupKey = null }) {
    if (!EVENT_TYPES.includes(type)) throw new CollabError('unknown_event_type', type);
    if (!['system', 'agent', 'human'].includes(actorKind)) throw new CollabError('unknown_actor_kind', actorKind);
    const lim = this.limits();

    if (dedupKey) {
      const dup = this.db.prepare('SELECT * FROM agent_events WHERE dedup_key = ?').get(dedupKey);
      if (dup) return { event: this.#shape(dup), duplicated: true };
    }

    // Delegation depth: child events inherit depth+1 from their cause.
    let depth = 0;
    if (causationId) {
      const cause = this.db.prepare('SELECT * FROM agent_events WHERE id = ?').get(causationId);
      if (!cause) throw new CollabError('causation_not_found', causationId);
      depth = cause.delegation_depth + 1;
      if (depth > lim.max_delegation_depth) {
        throw new CollabError('delegation_depth_exceeded', `depth ${depth} > limit ${lim.max_delegation_depth}`);
      }
    }

    if (workItemId) {
      const n = this.db.prepare('SELECT COUNT(*) c FROM agent_events WHERE work_item_id = ?').get(workItemId).c;
      if (n >= lim.max_events_per_item) {
        throw new CollabError('event_volume_exceeded', `item ${workItemId} already has ${n} events`);
      }
    }

    const eid = id('ev');
    const corr = correlationId ?? eid; // root events correlate to themselves
    this.db.prepare(`INSERT INTO agent_events
      (id, type, version, project_id, work_item_id, actor_role_id, actor_kind, correlation_id, causation_id, delegation_depth, payload_json, artifacts_json, dedup_key)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(eid, type, 1, projectId, workItemId, actorRoleId, actorKind, corr, causationId, depth,
        JSON.stringify(payload), JSON.stringify(artifacts), dedupKey);
    return { event: this.get(eid), duplicated: false };
  }

  markDelivered(eventId) {
    this.db.prepare("UPDATE agent_events SET delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(eventId);
    return this.get(eventId);
  }

  get(eventId) {
    const r = this.db.prepare('SELECT * FROM agent_events WHERE id = ?').get(eventId);
    if (!r) throw new CollabError('event_not_found', eventId);
    return this.#shape(r);
  }

  #shape(r) {
    return { ...r, payload: JSON.parse(r.payload_json), artifacts: JSON.parse(r.artifacts_json) };
  }

  /** Human-readable timeline for a work item (chronological, with actor names). */
  timeline(workItemId) {
    const rows = this.db.prepare(`SELECT e.*, r.name actor_name, r.icon actor_icon FROM agent_events e
      LEFT JOIN agent_roles r ON r.id = e.actor_role_id
      WHERE e.work_item_id = ? ORDER BY e.created_at, e.rowid`).all(workItemId);
    return rows.map((r) => ({ ...this.#shape(r), actor_name: r.actor_name ?? r.actor_kind, actor_icon: r.actor_icon ?? '⚙️' }));
  }

  /** Full collaboration center feed: recent events with unresolved blockers and reviews. */
  feed({ projectId = null, limit = 100 } = {}) {
    let sql = `SELECT e.*, r.name actor_name, r.icon actor_icon, w.title work_item_title FROM agent_events e
      LEFT JOIN agent_roles r ON r.id = e.actor_role_id
      LEFT JOIN work_items w ON w.id = e.work_item_id`;
    const args = [];
    if (projectId) { sql += ' WHERE e.project_id = ?'; args.push(projectId); }
    sql += ' ORDER BY e.created_at DESC LIMIT ?';
    args.push(limit);
    const events = this.db.prepare(sql).all(...args).map((r) => ({ ...this.#shape(r), actor_name: r.actor_name ?? r.actor_kind, actor_icon: r.actor_icon ?? '⚙️', work_item_title: r.work_item_title ?? null }));
    const blockers = events.filter((e) => ['AGENT_BLOCKED', 'SECURITY_ISSUE_FOUND', 'TEST_FAILED', 'REVIEW_FAILED'].includes(e.type));
    const reviewRequests = events.filter((e) => e.type === 'REVIEW_REQUESTED');
    return { events, blockers, reviewRequests };
  }
}
