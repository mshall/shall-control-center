// Vanthor — Mission Control / approvals SQL repository
// (V7.1 P0-02 extraction).
//
// ALL SQL for the Mission Control + actionable approvals family lives here:
// approval.context audit rows, exact criterion-target lookup, approval row
// reads and status transitions. No HTTP handling, no response shaping and no
// domain policy. Callers are the use-case module (missionControlUseCases.js);
// app.js never prepares these statements itself.
export function createMissionControlRepository(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('createMissionControlRepository requires the canonical SQLite store');
  }

  return {
    // Approval display context rows, oldest first (later rows win in the map).
    approvalContextAuditRows: () => db.prepare(
      "SELECT payload_json FROM audit_events WHERE action = 'approval.context' ORDER BY rowid ASC"
    ).all(),
    // Audit write; the caller supplies the id (`ae_<random>`) and JSON text.
    insertAuditEvent: (id, action, payloadJson) => db.prepare(
      'INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)'
    ).run(id, action, payloadJson),

    // Every goal's CURRENT revision — used to resolve a criterion id to the one
    // goal that currently defines it (ambiguous/unknown ids fail closed).
    criterionTargetRows: () => db.prepare(`SELECT g.id AS goal_id, g.current_revision, g.title AS goal_title, g.state,
        g.archived_at, g.deleted_at, r.content_json
      FROM goals g JOIN goal_revisions r ON r.goal_id = g.id AND r.version = g.current_revision`).all(),

    // Creation-time summary row after ApprovalService.request().
    approvalSummaryById: (id) => db.prepare(
      'SELECT id, kind, scope, scope_id, payload_hash, expires_at FROM approvals WHERE id = ?'
    ).get(id),
    // Status-bearing row read by the Mission Control / morning report decorators.
    approvalMissionById: (id) => db.prepare(
      'SELECT id, kind, scope, scope_id, payload_hash, status, requested_by, expires_at FROM approvals WHERE id = ?'
    ).get(id),
    approvalById: (id) => db.prepare('SELECT * FROM approvals WHERE id = ?').get(id),
    // W892: read-only status counts for the Operations Center overview read
    // model. Deliberately a plain SELECT (no ApprovalService.list sweep): a
    // global overview GET must never mutate an expired-pending approval row.
    approvalStatusCounts: () => db.prepare(
      'SELECT status, COUNT(*) AS count FROM approvals GROUP BY status ORDER BY status ASC'
    ).all(),
    markApprovalExpired: (id) => db.prepare(
      "UPDATE approvals SET status = 'expired' WHERE id = ?"
    ).run(id),
    markApprovalInvalidated: (id) => db.prepare(
      "UPDATE approvals SET status = 'invalidated' WHERE id = ? AND status = 'pending'"
    ).run(id),
  };
}
