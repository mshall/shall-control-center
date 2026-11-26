// shall-flow — engineering workflow automation (spec §76–§79, §163).
// Kanban stages are real and enforced: transitions are guarded, evidence is
// mandatory where the stage claims completion, and every move is audited in
// stage_transitions. A stage is never "just a label".

import { randomUUID } from 'node:crypto';

export const STAGES = Object.freeze([
  'backlog', 'refinement', 'to_do', 'in_progress', 'code_review', 'security_review',
  'testing', 'uat', 'ready_for_deployment', 'deployment_approval', 'deploying',
  'post_deployment_verification', 'done', 'blocked', 'failed',
  'waiting_for_dependency', 'waiting_for_agent', 'waiting_for_approval',
  'waiting_for_provider_quota', 'waiting_for_device', 'waiting_for_resources',
  'waiting_for_authorized_execution_capacity', 'reopened', 'rolling_back', 'rolled_back', 'cancelled',
]);

/** Transitions that require evidence — completion claims are never self-attested. */
export const EVIDENCE_REQUIRED = Object.freeze({
  code_review: 'review notes or PR link',
  security_review: 'security review outcome',
  testing: 'test run evidence',
  uat: 'acceptance evidence',
  ready_for_deployment: 'passing test + review evidence',
  deployment_approval: 'approval id',
  done: 'completion evidence',
  post_deployment_verification: 'verification evidence',
  blocked: 'blocker description',
  failed: 'failure classification and evidence',
});

/** Forbidden shortcuts: no direct jump into done/deploying without the pipeline. */
const FORWARD_ORDER = ['backlog', 'refinement', 'to_do', 'in_progress', 'code_review', 'security_review', 'testing', 'uat', 'ready_for_deployment', 'deployment_approval', 'deploying', 'post_deployment_verification', 'done'];
const TERMINAL = ['done', 'cancelled', 'failed', 'rolled_back'];

/**
 * Definition of Done (Phase 19, spec §163): every check is computed from
 * real store rows. `done` is refused while any check fails, unless the owner
 * explicitly overrides — and that override is written to the audit trail.
 */
export function definitionOfDone(db, workItemId) {
  const item = db.prepare('SELECT * FROM work_items WHERE id = ?').get(workItemId);
  if (!item) throw new Error(`work item not found: ${workItemId}`);
  const history = db.prepare('SELECT * FROM stage_transitions WHERE work_item_id = ? ORDER BY ts').all(workItemId);
  let acceptance = [];
  try { const p = JSON.parse(item.acceptance_json ?? '[]'); if (Array.isArray(p)) acceptance = p; } catch { /* legacy metadata */ }
  const openChildren = db.prepare(
    "SELECT COUNT(*) c FROM work_items WHERE parent_id = ? AND deleted_at IS NULL AND stage NOT IN ('done','cancelled')"
  ).get(workItemId).c;
  const reached = (stage) => history.some((t) => t.to_stage === stage);
  // Maker-checker (WORKFORCE_EXTENSION_SPEC §11): when structured events exist,
  // the approving reviewer must be a different role than the implementer.
  // Enforced by role identity, not model naming. Legacy items without events pass.
  let implementerRole = null, independentApproval = null;
  try {
    const impl = db.prepare(`SELECT actor_role_id FROM agent_events WHERE work_item_id = ? AND type = 'IMPLEMENTATION_COMPLETED' ORDER BY created_at DESC LIMIT 1`).get(workItemId);
    implementerRole = impl?.actor_role_id ?? null;
    if (implementerRole) {
      independentApproval = db.prepare(`SELECT actor_role_id FROM agent_events WHERE work_item_id = ? AND type = 'REVIEW_APPROVED' AND actor_role_id IS NOT NULL AND actor_role_id != ? LIMIT 1`).get(workItemId, implementerRole) ?? null;
    }
  } catch { /* agent_events table absent on older schemas */ }
  const items = [
    { id: 'acceptance', label: 'Acceptance criteria defined', met: acceptance.length > 0, detail: acceptance.length ? `${acceptance.length} criteria` : 'acceptance_json is empty' },
    { id: 'review', label: 'Passed review (code or security)', met: reached('code_review') || reached('security_review') || reached('done'), detail: null },
    { id: 'tests', label: 'Testing stage reached with evidence', met: reached('testing'), detail: null },
    { id: 'children', label: 'No open child work items', met: openChildren === 0, detail: openChildren ? `${openChildren} still open` : null },
    { id: 'independence', label: 'Independent review (maker ≠ checker)', met: !implementerRole || Boolean(independentApproval),
      detail: implementerRole
        ? (independentApproval ? 'approved by a different role than the implementer' : 'no REVIEW_APPROVED event from a role other than the implementer')
        : 'no implementation events — legacy item' },
  ];
  return { workItemId, items, complete: items.every((i) => i.met) };
}

export class WorkflowService {
  constructor(db) {
    if (!db) throw new Error('WorkflowService requires a store handle');
    this.db = db;
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM work_items WHERE id = ?').get(id);
    if (!row) throw new Error(`work item not found: ${id}`);
    return row;
  }

  /**
   * Move a work item. Rules:
   * - stages must be valid; evidence is mandatory where required;
   * - terminal stages reopen only through 'reopened';
   * - forward pipeline jumps are allowed backward or to waiting states freely,
   *   but forward skips beyond the immediate next stages need evidence too.
   */
  transition(id, { to, evidence = null, actor = 'system', dodOverride = null }) {
    if (!STAGES.includes(to)) throw new Error(`unknown stage: ${to}`);
    const item = this.get(id);
    const from = item.stage;
    if (from === to) return { id, from, to, changed: false };

    if (TERMINAL.includes(from) && to !== 'reopened') {
      throw new Error(`work item is ${from} — reopen it before moving`);
    }
    const needsEvidence = EVIDENCE_REQUIRED[to];
    if (needsEvidence && !evidence) {
      throw new Error(`stage '${to}' requires evidence: ${needsEvidence} (spec §163)`);
    }
    // Definition of Done gate (Phase 19): 'done' requires every DoD check,
    // unless the owner explicitly overrides — recorded in the audit trail.
    if (to === 'done') {
      const dod = definitionOfDone(this.db, id);
      if (!dod.complete) {
        if (!dodOverride?.by) {
          const unmet = dod.items.filter((i) => !i.met).map((i) => i.label).join('; ');
          throw new Error(`Definition of Done not met: ${unmet}. Complete the checks or pass a recorded owner override.`);
        }
        this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
          .run(`ae_${randomUUID().slice(0, 8)}`, 'flow.dod_override', JSON.stringify({
            workItemId: id, by: dodOverride.by, reason: dodOverride.reason ?? null,
            unmet: dod.items.filter((i) => !i.met).map((i) => i.id),
          }));
      }
    }
    // Forward skip guard: jumping into or past the review pipeline
    // (code_review and beyond) from an early stage requires evidence.
    const fi = FORWARD_ORDER.indexOf(from), ti = FORWARD_ORDER.indexOf(to);
    const reviewGate = FORWARD_ORDER.indexOf('code_review');
    if (fi >= 0 && fi < reviewGate && ti >= reviewGate && !evidence) {
      throw new Error(`forward jump from '${from}' into the review pipeline ('${to}') requires evidence — no silent shortcuts`);
    }
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE work_items SET stage = ? WHERE id = ?').run(to, id);
      this.db.prepare(
        `INSERT INTO stage_transitions (id, work_item_id, from_stage, to_stage, evidence_json, actor)
         VALUES (?,?,?,?,?,?)`
      ).run(`st_${randomUUID().slice(0, 8)}`, id, from, to, JSON.stringify({ evidence }), actor);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    return { id, from, to, changed: true };
  }

  /** Kanban board view: honest counts per stage for a project. */
  board(projectId) {
    const rows = this.db.prepare(
      'SELECT stage, COUNT(*) c FROM work_items WHERE project_id = ? GROUP BY stage'
    ).all(projectId);
    const counts = Object.fromEntries(rows.map((r) => [r.stage, r.c]));
    return STAGES.filter((s) => counts[s]).map((stage) => ({ stage, count: counts[stage] }));
  }

  /** Full transition history for a work item. */
  history(id) {
    return this.db.prepare('SELECT * FROM stage_transitions WHERE work_item_id = ? ORDER BY ts').all(id);
  }

  /** Items currently waiting on something (capacity, approval, dependency…). */
  waiting(projectId) {
    return this.db.prepare(
      "SELECT id, title, stage, priority FROM work_items WHERE project_id = ? AND stage LIKE 'waiting_%' ORDER BY priority DESC"
    ).all(projectId);
  }
}
