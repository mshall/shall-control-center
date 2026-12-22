// Shall Control Center — prompt queue repository (V7.1 P0-02 extraction).
//
// The ONLY module for the prompt-queue boundary that executes SQL against the
// local SQLite database. It is an explicit adapter over the same statements
// that used to live in promptQueueUseCases.js and promptQueueRoutes.js
// (V7.1 P0-01 extraction, verbatim SQL and parameter order), so behaviour is
// unchanged. No HTTP, no response shaping, no domain policy: callers decide
// what to do with rows and change counts.
//
// Contract: createPromptQueueRepository({ db }) -> named methods. `db` is
// exposed only so injected execution-context helpers that predate this layer
// can keep receiving the same handle.
export function createPromptQueueRepository({ db }) {
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const changes = (result) => Number(result?.changes ?? 0);

  const immediateTransaction = (work) => {
    db.exec('BEGIN IMMEDIATE');
    try { const out = work(); db.exec('COMMIT'); return out; }
    catch (error) { try { db.exec('ROLLBACK'); } catch { /* no transaction active */ } throw error; }
  };

  return {
    db,
    immediateTransaction,
    // Prompt creation joins a transaction its caller already opened (the
    // scheduler/goal services can share a BEGIN) instead of nesting one.
    joinableTransaction: (work) => (db.isTransaction === true ? work() : immediateTransaction(work)),

    // --- prompt_runs reads ---------------------------------------------------
    promptById: (id) => get('SELECT * FROM prompt_runs WHERE id = ?', id),
    promptByIdInProject: (id, projectId) => get('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?', id, projectId),
    promptScopeById: (id) => get('SELECT id, project_id FROM prompt_runs WHERE id = ?', id),
    promptProgressHeader: (id) => get('SELECT id, project_id, title, prompt_text FROM prompt_runs WHERE id = ?', id),
    promptStatus: (id) => get('SELECT status FROM prompt_runs WHERE id = ?', id),
    promptDependency: (id) => get('SELECT id, status FROM prompt_runs WHERE id = ?', id),
    promptByCommandId: (projectId, commandId) => get(
      "SELECT * FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?",
      projectId, commandId,
    ),

    // --- surrounding rows ----------------------------------------------------
    projectScope: (id) => get('SELECT id, workspace_id FROM projects WHERE id = ?', id),
    projectExists: (id) => get('SELECT id FROM projects WHERE id = ?', id),
    conversationById: (id) => get('SELECT id, project_id FROM conversations WHERE id = ?', id),
    backlogById: (id) => get('SELECT id, archived_at FROM backlogs WHERE id = ?', id),
    modelById: (id) => get('SELECT id, identifier, source, lifecycle FROM models WHERE id = ?', id),
    attachmentScopeById: (id) => get('SELECT id, project_id FROM attachments WHERE id = ?', id),
    attachmentsForPrompt: (promptId, projectId) => all(
      'SELECT id, filename, mime, size_bytes, sha256, initiative_id FROM attachments WHERE prompt_run_id = ? AND project_id = ? ORDER BY created_at',
      promptId, projectId,
    ),
    permissionProposalById: (id) => get('SELECT id, state, consumed_at, expires_at FROM permission_proposals WHERE id = ?', id),

    maxPromptPosition: (projectId) => get('SELECT COALESCE(MAX(position), 0) p FROM prompt_runs WHERE project_id = ?', projectId).p ?? 0,

    // Queue summary used by the use cases (same visibility rule as before).
    promptCounts: (projectId) => {
      const visible = "json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NULL";
      const count = (where) => get(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND ${where}`, projectId).c;
      return {
        queued: count(`status = 'queued' AND ${visible}`),
        waiting: count(`status = 'waiting' AND ${visible}`),
        running: count(`status = 'running'`),
        deleted: count(`json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NOT NULL`),
        total: count(visible),
      };
    },

    // Paginated queue listing plus the three status counts, with the optional
    // authz-accessible prompt ids applied inside SQL before COUNT/LIMIT/OFFSET.
    listPromptRuns: ({ projectId, includeDeleted = false, accessiblePromptIds = null, limit, offset }) => {
      const visibility = includeDeleted ? '' : "AND json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NULL";
      const promptAccess = accessiblePromptIds != null ? 'AND id IN (SELECT value FROM json_each(?))' : '';
      const accessArgs = accessiblePromptIds != null ? [JSON.stringify(accessiblePromptIds)] : [];
      const total = get(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? ${visibility} ${promptAccess}`, projectId, ...accessArgs).c;
      const rows = all(
        `SELECT * FROM prompt_runs WHERE project_id = ? ${visibility} ${promptAccess}
      ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
        projectId, ...accessArgs, limit, offset,
      );
      const queued = get(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'queued' ${promptAccess}`, projectId, ...accessArgs).c;
      const waiting = get(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'waiting' ${promptAccess}`, projectId, ...accessArgs).c;
      const running = get(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'running' ${promptAccess}`, projectId, ...accessArgs).c;
      return { total, rows, queued, waiting, running };
    },

    goalAttachmentRowsForPrompt: (promptRunId, conversationId) => all(
      `SELECT ga.id AS attachment_id, ga.goal_id, ga.prompt_run_id, ga.conversation_id
        FROM goal_attachments ga
        WHERE ga.detached_at IS NULL AND (ga.prompt_run_id = ? OR (? IS NOT NULL AND ga.conversation_id = ?))
        ORDER BY CASE WHEN ga.prompt_run_id = ? THEN 0 ELSE 1 END, ga.rowid ASC`,
      promptRunId, conversationId, conversationId, promptRunId,
    ),
    goalIdsAttachedToPrompt: (promptId) => all(
      'SELECT goal_id FROM goal_attachments WHERE detached_at IS NULL AND prompt_run_id = ? ORDER BY rowid ASC', promptId,
    ),

    queuedPromptsForGoal: (goalId) => all(
      `SELECT DISTINCT pr.* FROM goal_attachments ga JOIN prompt_runs pr
        ON (pr.id = ga.prompt_run_id OR (ga.prompt_run_id IS NULL AND ga.conversation_id IS NOT NULL AND pr.conversation_id = ga.conversation_id))
      WHERE ga.goal_id = ? AND ga.detached_at IS NULL AND pr.status = 'queued' AND pr.lease_owner IS NULL
      ORDER BY pr.rowid ASC`,
      goalId,
    ),
    waitingPromptRows: () => all("SELECT * FROM prompt_runs WHERE status = 'waiting' ORDER BY rowid ASC"),
    queuedPromptIdsByConversation: (conversationId) => all(
      'SELECT * FROM prompt_runs WHERE conversation_id = ? AND status = ?', conversationId, 'queued',
    ),
    waitingPromptIdsByConversation: (conversationId) => all(
      'SELECT id FROM prompt_runs WHERE conversation_id = ? AND status = ?', conversationId, 'waiting',
    ),

    projectQueueDispatchedAt: (projectId) => get('SELECT queue_last_dispatched_at FROM projects WHERE id = ?', projectId)?.queue_last_dispatched_at ?? null,
    runningPromptIds: (projectId, isoNow) => all(
      `SELECT id FROM prompt_runs WHERE project_id = ? AND status = 'running'
        AND lease_expires_at IS NOT NULL AND lease_expires_at > ? ORDER BY COALESCE(started_at, '') ASC, rowid ASC`,
      projectId, isoNow,
    ),
    queuedPromptIdsInOrder: (projectId) => all(
      `SELECT id FROM prompt_runs
      WHERE project_id = ? AND status = 'queued' AND cancel_requested = 0
      ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
        created_at ASC, rowid ASC`,
      projectId,
    ),

    // --- prompt_runs / related writes ---------------------------------------
    insertPromptRun: (row) => run(
      `INSERT INTO prompt_runs
            (id, project_id, prompt_text, title, priority, position, mode, requested_role, context_json, capacity_json,
             conversation_id, backlog_id, parent_prompt_id, scheduled_for, dependencies_json, updated_at, status, metadata_json,
             permission_mode, permission_grant_id, requested_model_id, manual_proposal_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      row.id, row.projectId, row.promptText, row.title, row.priority, row.position, row.mode, row.requestedRole,
      row.contextJson, row.capacityJson, row.conversationId, row.backlogId, row.parentPromptId, row.scheduledFor,
      row.dependenciesJson, row.updatedAt, row.status, row.metadataJson, row.permissionMode, row.permissionGrantId,
      row.requestedModelId, row.manualProposalId,
    ),
    insertForkPromptRun: (row) => run(
      `INSERT INTO prompt_runs
        (id, project_id, prompt_text, title, priority, position, mode, requested_role, role, context_json, capacity_json,
         conversation_id, backlog_id, parent_prompt_id, scheduled_for, dependencies_json, updated_at, status, metadata_json,
         permission_mode, permission_grant_id, requested_model_id, manual_proposal_id, version)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,'[]',?,'queued',?,?,?,?,?,1)`,
      row.id, row.projectId, row.promptText, row.title, row.priority, row.position, row.mode, row.requestedRole, row.role,
      row.contextJson, row.capacityJson, row.conversationId, row.backlogId, row.updatedAt, row.metadataJson,
      row.permissionMode, row.permissionGrantId, row.requestedModelId, row.manualProposalId,
    ),
    setPromptMetadata: (id, metadataJson, at) => changes(run(
      'UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?', metadataJson, at, id,
    )),
    setPromptMetadataOnly: (id, metadataJson) => changes(run(
      'UPDATE prompt_runs SET metadata_json = ? WHERE id = ?', metadataJson, id,
    )),
    holdQueuedPrompt: (id, metadataJson, at) => changes(run(
      `UPDATE prompt_runs SET status = 'waiting', metadata_json = ?, version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND status = 'queued' AND lease_owner IS NULL`,
      metadataJson, at, id,
    )),
    releaseWaitingPromptToQueued: (id, metadataJson, at) => changes(run(
      `UPDATE prompt_runs SET status = 'queued', metadata_json = ?, version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND status = 'waiting'`,
      metadataJson, at, id,
    )),
    promoteWaitingPromptToQueued: (id, metadataJson, at) => changes(run(
      `UPDATE prompt_runs SET status = 'queued', metadata_json = ?, updated_at = ?
        WHERE id = ? AND status = 'waiting' AND lease_owner IS NULL`,
      metadataJson, at, id,
    )),
    groomPrompt: (id, metadataJson, at) => changes(run(
      'UPDATE prompt_runs SET priority = ?, created_at = ?, scheduled_for = NULL, metadata_json = ?, updated_at = ? WHERE id = ?',
      'critical', '0000-01-01T00:00:00.000Z', metadataJson, at, id,
    )),
    restoreGroomedPrompt: (id, { createdAt, priority, metadataJson, scheduledFor }) => changes(run(
      'UPDATE prompt_runs SET created_at = ?, priority = ?, metadata_json = ?, scheduled_for = ? WHERE id = ?',
      createdAt, priority, metadataJson, scheduledFor, id,
    )),
    setProjectQueueDispatchedAt: (projectId, value) => changes(run(
      'UPDATE projects SET queue_last_dispatched_at = ? WHERE id = ?', value, projectId,
    )),
    setPromptPriority: (id, priority, at) => changes(run(
      'UPDATE prompt_runs SET priority = ?, updated_at = ? WHERE id = ?', priority, at, id,
    )),
    releasePrompt: (id, at) => changes(run(
      "UPDATE prompt_runs SET status = 'queued', error = NULL, updated_at = ? WHERE id = ?", at, id,
    )),
    pausePrompt: (id, at) => changes(run(
      "UPDATE prompt_runs SET status = 'waiting', updated_at = ? WHERE id = ?", at, id,
    )),
    retryPrompt: (id, at) => changes(run(
      "UPDATE prompt_runs SET status = 'queued', cancel_requested = 0, cancel_reason = NULL, error = NULL, completed_at = NULL, updated_at = ? WHERE id = ?",
      at, id,
    )),
    insertPromptRevision: (row) => run(
      'INSERT INTO prompt_revisions (id, prompt_id, version, title, prompt_text, changed_by, created_at) VALUES (?,?,?,?,?,?,?)',
      row.id, row.promptId, row.version, row.title, row.promptText, row.changedBy, row.createdAt,
    ),
    updatePromptQueueEdit: (id, promptText, title, at, expectedRevision) => changes(run(
      `UPDATE prompt_runs SET prompt_text = ?, title = ?, version = COALESCE(version, 1) + 1, updated_at = ?
              WHERE id = ? AND version = ? AND status IN ('queued', 'waiting') AND lease_owner IS NULL AND cancel_requested = 0`,
      promptText, title, at, id, expectedRevision,
    )),
    tombstonePrompt: (id, metadataJson, at, expectedRevision) => changes(run(
      `UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = 'queue_deleted',
            completed_at = ?, updated_at = ?, version = COALESCE(version, 1) + 1, metadata_json = ?
          WHERE id = ? AND version = ? AND status IN ('queued', 'waiting') AND lease_owner IS NULL AND cancel_requested = 0`,
      at, at, metadataJson, id, expectedRevision,
    )),
    restoreTombstonedPrompt: (id, status, metadataJson, at, expectedRevision) => changes(run(
      `UPDATE prompt_runs SET status = ?, cancel_requested = 0, cancel_reason = NULL, completed_at = NULL,
            lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, metadata_json = ?,
            version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND version = ? AND status = 'cancelled'`,
      status, metadataJson, at, id, expectedRevision,
    )),
    setPromptManualProposal: (id, proposalId, at) => changes(run(
      'UPDATE prompt_runs SET manual_proposal_id = ?, updated_at = ? WHERE id = ?', proposalId, at, id,
    )),
    linkAttachmentToPrompt: (id, attachmentId, projectId) => changes(run(
      'UPDATE attachments SET prompt_run_id = ? WHERE id = ? AND project_id = ?', id, attachmentId, projectId,
    )),
    cancelQueuedPrompt: (id, reason, at) => changes(run(
      `UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = ?,
            completed_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'`,
      reason, at, at, id,
    )),
    attributeReplacedCancelReason: (replacedPromptId, winnerPromptId, at) => changes(run(
      `UPDATE prompt_runs SET cancel_reason = ?, updated_at = ?
          WHERE id = ? AND status = 'cancelled' AND cancel_requested = 1
            AND cancel_reason LIKE 'replaced by send-now of %'`,
      `replaced by send-now of ${winnerPromptId}`, at, replacedPromptId,
    )),

    // --- queue command idempotency ledger (existing workforce_settings KV) ---
    queueCommandValue: (key) => get('SELECT value_json FROM workforce_settings WHERE key = ?', key)?.value_json ?? null,
    writeQueueCommand: (key, valueJson, at) => {
      run(
        `INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        key, valueJson, at,
      );
      try {
        const count = get("SELECT COUNT(*) c FROM workforce_settings WHERE key LIKE 'v65q:%'").c;
        if (Number(count) > 4000) {
          run("DELETE FROM workforce_settings WHERE key IN (SELECT key FROM workforce_settings WHERE key LIKE 'v65q:%' ORDER BY updated_at ASC LIMIT 1000)");
        }
      } catch { /* best-effort ledger pruning must never break a completed queue operation */ }
    },
  };
}
