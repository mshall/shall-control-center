// Shall Control Center — prompt queue HTTP routes (V7.1 P0-01 extraction).
//
// The 21 prompt route registrations moved verbatim from app.js. This file is
// the transport/adaptation layer: it parses the Hono request, calls the queue
// use-case helpers (promptQueueUseCases.js) / existing services (prompt
// revisions, backlog move-prompt, progress, traceability) and maps results to
// HTTP. Domain validation/transitions live in promptQueueUseCases.js (helpers)
// and the existing services; app.js only performs composition + central auth.
//
// deps are the live composition-root bindings (see registerPromptQueueRoutes
// call in app.js). No app.js import exists; no cycle is introduced.
import { randomUUID, randomBytes } from 'node:crypto';
import { GoalError } from '@shall/shall-product';

export function registerPromptQueueRoutes(app, deps) {
  const {
    db,
    scheduler,
    goals,
    promptQueue,
    goalActorFor,
    pushStep,
    scopedProject,
    explicitProject,
    ownerIdForRequest,
    createExecutionContext,
    persistExecutionContext,
    renderMarkdownSafe,
    parseToolSelectionInput,
    readToolSelection,
    validateToolSelection,
    toolSelectionsEqual,
    pickConversationModel,
    permissions,
    conversations,
    traceability,
    progress,
    v7Policy,
    v7Boundary,
    v7BoundaryFacadeOn,
    authIsInstanceOwner,
    principalAuthz,
    authzErrorResponse,
    principalExecutionBasis,
    bootstrap,
    authzAccessibleIds,
    promptRevisions,
    backlogs,
    moveWorkItem,
  } = deps;
  const {
    GOAL_ACTOR,
    QUEUE_UNDO_WINDOW_MS,
    QUEUE_CANCEL_ACK_TIMEOUT_MS,
    queueNowIso,
    queueSleep,
    parseJsonLoose,
    promptMeta,
    promptMetaJson,
    promptToolSelectionView,
    QueueError,
    queueFail,
    queueErrorResponse,
    immediateTransaction,
    queueTombstonePresent,
    queueCounts,
    promptGoalFields,
    promptDispatchBlockers,
    promptHoldBlockers,
    withHoldMetadata,
    holdMetadataForBlockers,
    holdQueuedPromptForBlockers,
    queueCommandWrite,
    queueCommandFingerprint,
    queueCommandReplay,
    queueReplayResponse,
    attemptImmediateClaim,
    queueLaneStatus,
    laneBusyReasons,
    promptQueuePositions,
    promoteWaitingPromptToQueued, createAndClaimParallelFork, armRunNextWatcher, attributeReplacementWinner, claimNotAcquiredConflict,
  } = promptQueue;
  // Transport-only: derive the command id from the body or the Idempotency-Key
  // header. The use-case module only ever sees the validated value.
  const queueCommandIdOf = (body, c) => {
    const raw = body?.commandId ?? c.req.header('idempotency-key') ?? null;
    if (raw == null) return { commandId: null };
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 160) {
      return { error: 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters' };
    }
    return { commandId: raw };
  };
  // app.js defines productError/enabledPluginTools later in createApp; the
  // composition root passes live getters, so resolve them lazily at call time.
  const productError = (...args) => deps.productError(...args);
  const enabledPluginTools = (...args) => deps.enabledPluginTools(...args);

  app.post('/api/v1/prompts', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    // V6.4 A09: attribute the prompt context and all child records to the
    // verified session principal (legacy unconfigured mode keeps the owner).
    const authContext = c.get('authContext') ?? null;
    const actorUserId = authContext?.principal?.userId ?? bootstrap.owner.id;
    if (!body.promptText?.trim()) return c.json({ error: 'a prompt is required' }, 400);
    if (!body.projectId) return c.json({ error: 'projectId is required; the UI active project is not an execution target' }, 400);
    // V6.5 local tools: optional per-prompt tool selection. Absent = legacy
    // (no restriction recorded). Canonical body is `toolSelection:
    // {allowedTools:[...], restrictions?:{workspace,project,agent}}`; the flat
    // `allowedTools` + `toolRestrictions` form is accepted as a convenience.
    // The shape is parsed here and validated against the enabled plugin tool
    // registry + the prompt's own scope BEFORE anything is inserted.
    let toolSelection = null;
    const hasNestedToolSelection = body.toolSelection !== undefined && body.toolSelection !== null;
    const hasFlatToolSelection = (body.allowedTools !== undefined && body.allowedTools !== null)
      || (body.toolRestrictions !== undefined && body.toolRestrictions !== null);
    if (hasNestedToolSelection || hasFlatToolSelection) {
      const rawSelection = hasNestedToolSelection
        ? body.toolSelection
        : { allowedTools: body.allowedTools, restrictions: body.toolRestrictions ?? {} };
      const parsedToolSelection = parseToolSelectionInput(rawSelection);
      if (!parsedToolSelection.ok) return c.json({ error: parsedToolSelection.error, code: parsedToolSelection.code }, 400);
      toolSelection = parsedToolSelection.selection;
    }
    const commandId = body.commandId ?? c.req.header('idempotency-key') ?? null;
    if (commandId != null && (typeof commandId !== 'string' || !commandId.trim() || commandId.length > 160)) {
      return c.json({ error: 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters' }, 400);
    }
    if (commandId) {
      const existing = db.prepare("SELECT * FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").get(body.projectId, commandId);
      if (existing) {
        if (existing.prompt_text !== body.promptText) {
          return c.json({
            error: 'idempotency key was already used with a different prompt',
            code: 'queue/command-conflict',
          }, 409);
        }
        const existingTools = readToolSelection(promptMeta(existing));
        const existingSelection = existingTools.present ? existingTools.selection : null;
        if ((existingTools.present && !existingTools.selection) || !toolSelectionsEqual(existingSelection, toolSelection)) {
          return c.json({ error: 'idempotency key was already used with a different tool selection', code: 'tools/idempotency-conflict' }, 409);
        }
        return c.json({
          id: existing.id, position: existing.position, projectId: existing.project_id, conversationId: existing.conversation_id,
          backlogId: existing.backlog_id, mode: existing.mode, idempotent: true,
          queuePosition: promptQueuePositions(existing.project_id).get(existing.id) ?? null,
          toolSelection: existingSelection,
          ...promptGoalFields(existing),
        }, 200);
      }
    }
    // V6.5: an optional goalId attaches the new prompt to an existing Goal in
    // the same workspace. The Goal is read with the server-bound owner and the
    // workspace comes from the validated project row (never from the body).
    let requestedGoal = null;
    if (body.goalId != null) {
      if (typeof body.goalId !== 'string' || !body.goalId.trim()) return c.json({ error: 'goalId must be a non-empty string', code: 'goals/invalid-input' }, 400);
      try { requestedGoal = goals.get({ goalId: body.goalId.trim(), actorId: actorUserId }); }
      catch (error) { return queueErrorResponse(c, error); }
      const projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(body.projectId);
      if (!projectRow) return c.json({ error: 'project not found' }, 404);
      if (requestedGoal.workspaceId !== projectRow.workspace_id) return c.json({ error: 'goal and prompt project must be in the same workspace', code: 'goals/workspace-mismatch' }, 409);
    }
    const title = body.title == null ? null : String(body.title).trim().slice(0, 240) || null;
    // V7 E3 fix (disk-full): resolve the intended conversation with READS only
    // here. Creating/updating the conversation row now happens inside the
    // same atomic write transaction as the prompt_runs insert below, so a
    // failed prompt never leaves an orphan conversation row behind.
    const conversationTitle = title ?? (body.promptText.trim().split('\n')[0].slice(0, 80) || 'New chat');
    let conversationId;
    try {
      if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(body.projectId)) throw new Error('project not found');
      if (body.conversationId != null && typeof body.conversationId !== 'string') throw new Error('conversationId must be text');
      const requestedConversationId = typeof body.conversationId === 'string' && body.conversationId ? body.conversationId : null;
      if (requestedConversationId) {
        const existingConversation = db.prepare('SELECT id, project_id FROM conversations WHERE id = ?').get(requestedConversationId);
        if (existingConversation && existingConversation.project_id !== body.projectId) throw new Error('conversation belongs to another project');
        conversationId = requestedConversationId;
      } else {
        // Same format as ConversationService.create()'s newId('conv').
        conversationId = `conv_${randomUUID().slice(0, 12)}`;
      }
    } catch (error) { return c.json({ error: error.message }, 400); }
    const backlogId = body.backlogId ?? 'bl_general';
    const backlogRow = db.prepare('SELECT id, archived_at FROM backlogs WHERE id = ?').get(backlogId);
    if (!backlogRow) return c.json({ error: 'backlog not found' }, 400);
    if (backlogRow.archived_at) return c.json({ error: 'cannot submit into an archived backlog' }, 400);
    let scheduledFor = null;
    if (body.scheduledFor != null && body.scheduledFor !== '') {
      const when = new Date(body.scheduledFor);
      if (Number.isNaN(when.getTime())) return c.json({ error: 'scheduledFor must be an ISO date/time' }, 400);
      scheduledFor = when.toISOString();
    }
    let dependencies = [];
    if (body.dependencies !== undefined) {
      if (!Array.isArray(body.dependencies)) return c.json({ error: 'dependencies must be an array of prompt ids' }, 400);
      dependencies = [...new Set(body.dependencies.filter((v) => typeof v === 'string' && v.trim()))];
      if (dependencies.length > 50) return c.json({ error: 'at most 50 dependencies are allowed' }, 400);
    }
    const permissionMode = body.permissionMode ?? 'auto';
    let promptPermission;
    try { promptPermission = permissions.resolvePromptPermission({ projectId: body.projectId, userId: actorUserId, permissionMode, permissionGrantId: body.permissionGrantId ?? null }); }
    catch (error) { return c.json({ error: error.message, code: error.code ?? 'permission/invalid' }, 400); }
    const requestedMode = body.mode ?? 'ask';
    // A shared principal may create an execute/autonomous prompt only when the
    // explicit execute action still covers the project's workspace + project.
    // A write-only share can still create conversational prompts (w98) but can
    // never schedule engineering execution by escalating mode through the body.
    if (authContext && ['execute', 'autonomous'].includes(requestedMode)) {
      const projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(body.projectId);
      if (!projectRow) return c.json({ error: 'project not found' }, 404);
      try {
        principalAuthz.assertExecutionTarget(authContext, {
          workspaceId: projectRow.workspace_id, projectId: projectRow.id, action: 'execute',
        });
      } catch (error) { return authzErrorResponse(c, error); }
    }
    // A non-owner authenticated principal cannot request owner-only policy
    // escalation through the prompt body either (same clamp as execute route).
    if (authContext && !authIsInstanceOwner(authContext)) {
      if (body.permissionProfile === 'owner-authorized') {
        return c.json({
          error: 'the owner-authorized permission profile is reserved to the instance owner',
          code: 'execution/permission-escalation',
        }, 403);
      }
      const requestedPolicy = body.executionPolicy && typeof body.executionPolicy === 'object' && !Array.isArray(body.executionPolicy)
        ? body.executionPolicy : {};
      if (requestedPolicy.network === 'allow-explicit' || requestedPolicy.selfModification === true || requestedPolicy.allowFallback === true) {
        return c.json({
          error: 'network, self-modification and fallback execution policy escalation cannot be requested by a non-owner principal',
          code: 'execution/policy-escalation',
        }, 403);
      }
    }
    const manualApprovalRequired = permissionMode === 'manual' && ['execute','autonomous'].includes(requestedMode);
    const effectivePermissionProfile = permissionMode === 'full_admin' ? (['execute','autonomous'].includes(requestedMode) ? 'owner-authorized' : undefined) : permissionMode === 'manual' ? (manualApprovalRequired ? 'workspace-write' : 'read-only') : (['ask-only','read-only','project-default'].includes(body.permissionProfile) ? body.permissionProfile : undefined);
    const requestedModelId = body.modelId == null || body.modelId === '' || body.modelId === 'auto' ? null : String(body.modelId);
    let selectedModel = null;
    if (requestedModelId) {
      selectedModel = db.prepare('SELECT id, source, identifier, lifecycle FROM models WHERE id = ?').get(requestedModelId) ?? null;
      if (!selectedModel) return c.json({ error: 'The selected model is no longer available. Choose AUTO or refresh the model catalog.', code: 'model/not-found' }, 400);
      if (selectedModel.source !== 'ollama' || !['qualified','active'].includes(selectedModel.lifecycle)) return c.json({ error: 'The selected model cannot be invoked by this runtime yet (only installed local Ollama models with active or qualified lifecycle are supported). Choose AUTO or a local model; no automatic substitution was made.', code: 'model/unsupported' }, 400);
    }
    let ctx;
    try {
      ctx = createExecutionContext(db, {
        projectId: body.projectId,
        repositoryId: body.repositoryId,
        worktreeId: body.worktreeId,
        branch: body.branch,
        agentId: body.agentId,
        sessionId: body.sessionId,
        conversationId,
        permissionProfile: effectivePermissionProfile,
        environment: body.environment,
        executionPolicy: body.executionPolicy,
        mode: requestedMode,
      }, {
        ownerId: actorUserId,
        initiatorAuthorizer: authContext
          ? () => principalAuthz.check(authContext, {
            type: 'project', id: body.projectId,
            action: ['execute', 'autonomous'].includes(requestedMode) ? 'execute' : 'write',
          }).allowed === true
          : undefined,
      });
    } catch (error) {
      return c.json({ error: error.message, code: error.code ?? 'context/invalid' }, 400);
    }
    for (const dependencyId of dependencies) {
      const dep = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(dependencyId);
      if (!dep || dep.project_id !== ctx.projectId) return c.json({ error: `dependency '${dependencyId}' not found in the explicit project` }, 400);
    }
    const requestedRole = body.role ?? body.requestedRole ?? null;
    if (requestedRole != null && (typeof requestedRole !== 'string' || !/^[a-z0-9-]{1,80}$/.test(requestedRole))) {
      return c.json({ error: 'role must be a valid workforce role slug' }, 400);
    }
    const attachmentIds = Array.isArray(body.attachmentIds) ? body.attachmentIds.filter((x) => typeof x === 'string') : [];
    for (const attachmentId of attachmentIds) {
      const attachment = db.prepare('SELECT id, project_id FROM attachments WHERE id = ?').get(attachmentId);
      if (!attachment || attachment.project_id !== ctx.projectId) {
        return c.json({ error: `attachment '${attachmentId}' does not belong to the explicitly selected project` }, 400);
      }
    }
    // V6.5 local tools — validate the explicit tool selection against the
    // CURRENT enabled plugin tool registry and the prompt's own scope. A
    // disabled plugin, an arbitrary command name (shell or otherwise), or a
    // selection restricted to another workspace/project/agent is refused
    // before any prompt row is written.
    if (toolSelection) {
      const toolVerdict = validateToolSelection(toolSelection, {
        enabledTools: enabledPluginTools(),
        workspaceId: ctx.workspaceId ?? null,
        projectId: ctx.projectId,
        agentId: requestedRole ?? null,
      });
      if (!toolVerdict.ok) {
        return c.json({
          error: toolVerdict.error,
          code: toolVerdict.code,
          ...(toolVerdict.field ? { field: toolVerdict.field } : {}),
          ...(toolVerdict.tools ? { tools: toolVerdict.tools } : {}),
        }, 403);
      }
    }
    const id = `pr_${randomUUID().slice(0, 8)}`;
    const priority = ['low', 'medium', 'high', 'critical'].includes(body.priority) ? body.priority : 'medium';
    // `position` is a durable per-project insertion ordinal (also used by the
    // backlog list ordering). Counting only currently queued rows restarts at 1
    // after the queue drains and collides with historical positions; every
    // other prompt-creation path already uses MAX(position) + 1.
    const position = (db.prepare('SELECT COALESCE(MAX(position), 0) p FROM prompt_runs WHERE project_id = ?').get(ctx.projectId).p ?? 0) + 1;
    let initialStatus = (body.queueOnly === true || manualApprovalRequired) ? 'waiting' : 'queued';
    // Conversational modes bind a local model at enqueue; if none exists they
    // honestly wait instead of creating a work item or calling a paid API.
    const capacity = (ctx.mode === 'execute' || ctx.mode === 'autonomous') ? null : (() => {
      const m = selectedModel ?? pickConversationModel();
      return m ? { type: 'local_model', identifier: m.identifier, modelId: m.id, modelIdentifier: m.identifier, ...(selectedModel ? { explicit: true } : {}) } : null;
    })();
    const parentPromptId = body.parentPromptId ?? null;
    if (parentPromptId) {
      const parent = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(parentPromptId);
      if (!parent || parent.project_id !== ctx.projectId) return c.json({ error: 'parent prompt not found in the explicit project' }, 400);
    }
    // V6.5 local tools — persist the validated selection in metadata_json
    // (no schema migration needed). Keep the legacy commandId/metadata
    // behaviour; an unvalidated body.metadata.toolSelection is never written.
    // V7.1 P0-01: keep caller metadata (e.g. the lifecycle link) alongside the
    // commandId idempotency marker. contextInjection is still stripped below.
    const suppliedPromptMetadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata) ? body.metadata : null;
    const storedPromptMetadata = commandId
      ? { ...(suppliedPromptMetadata ?? {}), commandId }
      : (suppliedPromptMetadata ? { ...suppliedPromptMetadata } : {});
    // V7 C3: only the prompt worker may record a Context Manager injection.
    // A caller-supplied value is never trusted as injection provenance.
    delete storedPromptMetadata.contextInjection;
    if (toolSelection) storedPromptMetadata.toolSelection = toolSelection;
    else delete storedPromptMetadata.toolSelection;
    // V7.1 P0-03 execution policy — admission boundary (after all request
    // validation, before any prompt row is written). Facts are derived from
    // the live DB by the runtime; the operation identity is the prompt id.
    let v7PolicyAdmission = null;
    if (v7Policy.isEnforced()) {
      const boundaryHeader = String(c.req.header('x-shall-execution-boundary') ?? '').toLowerCase();
      const admissionBoundary = ['mobile', 'night_shift'].includes(boundaryHeader) ? boundaryHeader : 'api';
      try {
        const admissionInput = {
          prompt: { id, projectId: ctx.projectId, promptText: body.promptText, mode: requestedMode, permissionMode, metadata: suppliedPromptMetadata ?? {} },
          actor: { userId: actorUserId, sessionId: authContext?.session?.id ?? null },
          boundary: admissionBoundary,
        };
        // V7.1 P0-02: when the facade is ON it is the ONE admission decision
        // (one classification snapshot); otherwise the existing policy gate.
        v7PolicyAdmission = v7BoundaryFacadeOn && v7Boundary
          ? v7Boundary.admitPrompt(admissionInput)
          : v7Policy.evaluatePromptAdmission(admissionInput);
      } catch (error) {
        v7PolicyAdmission = { active: true, allowed: false, decision: 'deny', code: error?.code ?? 'execution_policy/admission_error',
          reasons: [{ code: error?.code ?? 'execution_policy/admission_error', message: error?.message ?? 'execution policy admission failed' }] };
      }
      if (!v7PolicyAdmission || (v7PolicyAdmission.decision !== 'allow' && v7PolicyAdmission.decision !== 'requires_approval')) {
        const code = v7PolicyAdmission?.code ?? 'execution_policy/denied';
        const reason = v7PolicyAdmission?.reasons?.[0]?.message ?? 'blocked by execution policy';
        return c.json({
          error: `Execution policy blocked prompt admission (${code}): ${reason}`.slice(0, 1000),
          code,
          executionPolicy: v7PolicyAdmission?.publicDecision ?? null,
          promptCreated: false,
        }, 403);
      }
      if (v7PolicyAdmission.marker) storedPromptMetadata.v7ExecutionPolicy = v7PolicyAdmission.marker;
      if (v7PolicyAdmission.decision === 'requires_approval') initialStatus = 'waiting';
    }
    // V7 E3 fix (disk-full): the conversation row, prompt_runs row, execution
    // context, goal attachment, approval proposal, attachment links, message
    // marker, requirements and initial steps are now written in ONE atomic
    // transaction. SQLite writes before this block are reads only. Product
    // services that start their own BEGIN participate via the db.isTransaction
    // guard they already check, so goals.attach joins instead of nesting.
    const isStorageFull = (error) => error?.errcode === 13
      || /SQLITE_FULL|database or disk is full/i.test(String(error?.message ?? error));
    const promptCreateTransaction = (work) => {
      if (db.isTransaction === true) return work();
      db.exec('BEGIN IMMEDIATE');
      try { const out = work(); db.exec('COMMIT'); return out; }
      catch (error) { try { db.exec('ROLLBACK'); } catch { /* no transaction active */ } throw error; }
    };
    let proposal = null;
    let created;
    try {
      created = promptCreateTransaction(() => {
        conversations.ensure({ id: conversationId, projectId: body.projectId, title: conversationTitle });
        db.prepare(`INSERT INTO prompt_runs
            (id, project_id, prompt_text, title, priority, position, mode, requested_role, context_json, capacity_json,
             conversation_id, backlog_id, parent_prompt_id, scheduled_for, dependencies_json, updated_at, status, metadata_json,
             permission_mode, permission_grant_id, requested_model_id, manual_proposal_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          id, ctx.projectId, body.promptText, title, priority, position, ctx.mode, requestedRole, JSON.stringify(ctx), capacity ? JSON.stringify(capacity) : null,
          conversationId, backlogId, parentPromptId, scheduledFor, JSON.stringify(dependencies), new Date().toISOString(),
          initialStatus, promptMetaJson(storedPromptMetadata),
          permissionMode, promptPermission.grant?.id ?? null, requestedModelId, null,
        );
        persistExecutionContext(db, ctx, { promptRunId: id });
        if (requestedGoal) {
          goals.attach({ goalId: requestedGoal.id, actorId: actorUserId, promptRunId: id });
          const inserted = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
          const goalBlockers = promptHoldBlockers(inserted);
          if (goalBlockers.length) {
            if (initialStatus === 'queued') {
              if (holdQueuedPromptForBlockers(inserted, goalBlockers)) initialStatus = 'waiting';
            } else {
              holdMetadataForBlockers(inserted, goalBlockers);
            }
          }
        }
        if (manualApprovalRequired) {
          proposal = permissions.createProposal({ userId: actorUserId, projectId: ctx.projectId, promptId: id, requestedMode, payload: { promptText: body.promptText, title, requestedMode, requestedRole, conversationId, backlogId, attachmentIds }, ttlSeconds: 3600 });
          db.prepare('UPDATE prompt_runs SET manual_proposal_id = ?, updated_at = ? WHERE id = ?').run(proposal.id, new Date().toISOString(), id);
          pushStep(id, 'Manual approval required', `proposal ${proposal.id} · scope project ${ctx.projectId} · expires ${proposal.expiresAt}`);
        }
        const linkAttachment = db.prepare('UPDATE attachments SET prompt_run_id = ? WHERE id = ? AND project_id = ?');
        for (const attachmentId of attachmentIds) linkAttachment.run(id, attachmentId, ctx.projectId);
        conversations.markMessage(conversationId, ctx.projectId, { titleHint: title });
        if (body.requirements !== undefined) {
          try { traceability.addRequirements(id, { projectId: ctx.projectId, requirements: body.requirements }); }
          catch (error) { pushStep(id, 'Requirements', `traceability link failed: ${error.message}`); }
        }
        pushStep(id, initialStatus === 'waiting' ? 'Saved to backlog' : 'Queued', `explicit project ${ctx.projectId} · mode ${ctx.mode} · permission ${permissionMode} · model ${requestedModelId ? 'explicit' : 'AUTO'} · priority ${priority}`);
        if (v7PolicyAdmission) {
          const pd = v7PolicyAdmission.publicDecision ?? {};
          pushStep(id, 'Execution policy', v7PolicyAdmission.decision === 'allow'
            ? `allowed at admission · ${v7PolicyAdmission.code} · action ${pd.action ?? v7PolicyAdmission.operation?.action ?? '?'} · ${v7PolicyAdmission.boundary}`
            : `approval required · ${v7PolicyAdmission.code} · operation ${pd.operationId ?? ''} rev ${pd.operationRevision ?? ''} digest ${String(pd.operationDigest ?? '').slice(0, 24)} · no dispatch until an exact approval is issued`);
        }
        return {
          queuePosition: initialStatus === 'queued' ? (promptQueuePositions(ctx.projectId).get(id) ?? null) : null,
          createdRow: db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id),
        };
      });
    } catch (error) {
      if (isStorageFull(error)) {
        return c.json({
          error: 'the local database is full; free disk space and retry this prompt',
          code: 'storage/full',
        }, 507);
      }
      // A concurrent commandId winner is detected by the UNIQUE index; the
      // transaction rollout above already discarded this request's rows.
      if (commandId && /UNIQUE constraint failed/i.test(String(error.message))) {
        const existing = db.prepare("SELECT * FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").get(body.projectId, commandId);
        if (existing && existing.prompt_text !== body.promptText) {
          return c.json({
            error: 'idempotency key was already used with a different prompt',
            code: 'queue/command-conflict',
          }, 409);
        }
        if (existing && existing.prompt_text === body.promptText) {
          const existingTools = readToolSelection(promptMeta(existing));
          const existingSelection = existingTools.present ? existingTools.selection : null;
          if ((existingTools.present && !existingTools.selection) || !toolSelectionsEqual(existingSelection, toolSelection)) {
            return c.json({ error: 'idempotency key was already used with a different tool selection', code: 'tools/idempotency-conflict' }, 409);
          }
          return c.json({ id: existing.id, position: existing.position, projectId: existing.project_id, conversationId: existing.conversation_id, backlogId: existing.backlog_id, mode: existing.mode, idempotent: true, queuePosition: promptQueuePositions(existing.project_id).get(existing.id) ?? null, toolSelection: existingSelection, ...promptGoalFields(existing) }, 200);
        }
      }
      if (error instanceof QueueError || error instanceof GoalError || error?.name === 'GoalError') return queueErrorResponse(c, error);
      throw error;
    }
    scheduler.kick();
    return c.json({ id, position, queuePosition: created.queuePosition, status: created.createdRow?.status ?? initialStatus, projectId: ctx.projectId, conversationId, backlogId, executionId: ctx.executionId, contextHash: ctx.contextHash, mode: ctx.mode, permissionMode, requestedModelId, approvalRequired: Boolean(manualApprovalRequired), proposalId: proposal?.id ?? null, toolSelection: toolSelection ?? null,
      ...(v7PolicyAdmission ? { executionPolicy: {
        decision: v7PolicyAdmission.decision,
        code: v7PolicyAdmission.code,
        reasons: v7PolicyAdmission.reasons ?? [],
        action: v7PolicyAdmission.operation?.action ?? null,
        operationId: v7PolicyAdmission.operation?.id ?? null,
        operationRevision: v7PolicyAdmission.operation?.revision ?? null,
        operationDigest: v7PolicyAdmission.operation?.digest ?? null,
        classification: v7PolicyAdmission.classification ?? null,
        approvalRequired: v7PolicyAdmission.decision === 'requires_approval',
        ...(v7PolicyAdmission.decision === 'requires_approval' ? { approvalBinding: (v7PolicyAdmission.publicDecision?.obligations ?? []).find((item) => item.type === 'obtain_approval')?.approvalBinding ?? null } : {}),
      } } : {}),
      ...promptGoalFields(created.createdRow) }, 201);
  });

  app.get('/api/v1/prompts', (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'projectId query parameter is required' }, 400);
    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
    if (!project) return c.json({ error: 'project not found' }, 404);
    // Pages are always anchored at the newest runs (`created_at DESC, rowid
    // DESC`) so a long history can never push recent or active work out of the
    // fixed window. Ascending order (the legacy shell reverses the array to
    // render newest-first) remains the default presentation order within a
    // page; `order=desc` is available for consumers that want newest-first.
    const rawLimit = c.req.query('limit');
    const rawOffset = c.req.query('offset');
    const rawOrder = c.req.query('order');
    const limit = rawLimit === undefined || rawLimit === '' ? 200 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return c.json({ error: 'limit must be an integer between 1 and 500' }, 400);
    const offset = rawOffset === undefined || rawOffset === '' ? 0 : Number(rawOffset);
    if (!Number.isSafeInteger(offset) || offset < 0) return c.json({ error: 'offset must be a non-negative integer' }, 400);
    const order = rawOrder === undefined || rawOrder === '' ? 'asc' : String(rawOrder).toLowerCase();
    if (order !== 'asc' && order !== 'desc') return c.json({ error: 'order must be asc or desc' }, 400);
    // V6.5 inline queue delete tombstones a prompt (status cancelled + a
    // metadata tombstone) instead of removing its history. Tombstoned rows are
    // hidden by default; ?includeDeleted=1 exposes them for Undo / audit.
    const includeDeleted = ['1', 'true'].includes(String(c.req.query('includeDeleted') ?? '').toLowerCase());
    const visibility = includeDeleted ? '' : "AND json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NULL";
    // V6.4 §5: for a session principal, constrain the prompt collection by the
    // w58-accessible prompt ids inside SQL BEFORE COUNT / LIMIT / OFFSET.
    const authContext = c.get('authContext') ?? null;
    const promptAccess = authContext ? 'AND id IN (SELECT value FROM json_each(?))' : '';
    const promptAccessArgs = authContext
      ? [JSON.stringify(authzAccessibleIds(authContext, 'prompt', 'read'))]
      : [];
    const total = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? ${visibility} ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const rows = db.prepare(`SELECT * FROM prompt_runs WHERE project_id = ? ${visibility} ${promptAccess}
      ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`).all(projectId, ...promptAccessArgs, limit, offset);
    if (order === 'asc') rows.reverse();
    const queued = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'queued' ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const waiting = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'waiting' ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const running = db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'running' ${promptAccess}`).get(projectId, ...promptAccessArgs).c;
    const queuePositions = promptQueuePositions(projectId);
    const hasMore = offset + rows.length < total;
    const goalCache = new Map();
    const runs = rows.map((r) => {
      const meta = promptMeta(r);
      const waitingForDispatch = ['queued', 'waiting'].includes(r.status) && !meta.tombstone;
      return {
        ...r, steps: JSON.parse(r.steps_json || '[]'),
        output_html: r.output_text
          ? (() => { try { return renderMarkdownSafe(r.output_text); } catch { return null; } })()
          : null,
        attachments: db.prepare('SELECT id, filename, mime, size_bytes, sha256, initiative_id FROM attachments WHERE prompt_run_id = ? AND project_id = ? ORDER BY created_at').all(r.id, projectId),
        queuePosition: queuePositions.get(r.id) ?? null,
        ...promptGoalFields(r, goalCache),
        toolSelection: promptToolSelectionView(r),
        blockedReasons: waitingForDispatch ? promptDispatchBlockers(r) : [],
        tombstoned: Boolean(meta.tombstone),
        tombstone: meta.tombstone ?? null,
      };
    });
    return c.json({
      projectId, runs, queued, waiting, running,
      total, limit, offset, order, hasMore, nextOffset: hasMore ? offset + rows.length : null, includeDeleted,
    });
  });

  app.post('/api/v1/prompts/:id/cancel', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const run = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
    if (!run) return c.json({ error: 'not found' }, 404);
    if (body.projectId && run.project_id !== body.projectId) return c.json({ error: 'not found' }, 404);
    const result = scheduler.cancel(run.id, body.reason ?? 'cancelled by owner');
    if (!result.changed) return c.json({ error: `cannot cancel a run in status ${result.status}`, status: result.status }, 409);
    pushStep(run.id, 'Cancellation', result.cancelling ? 'cancellation requested; stopping in-flight work' : 'cancelled');
    if (result.cancelling) return c.json({ cancelling: run.id, status: 'cancelling' }, 202);
    if (run.work_item_id) moveWorkItem(run.id, run.work_item_id, 'cancelled', result.status === 'waiting' ? 'Cancelled while waiting' : 'Cancelled while queued');
    return c.json({ cancelled: run.id, status: 'cancelled' });
  });

  app.patch('/api/v1/prompts/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try {
      const result = promptRevisions.edit(c.req.param('id'), {
        projectId: scope.projectId, promptText: body.promptText, title: body.title,
        changedBy: body.changedBy ?? bootstrap.owner.id, conversationId: body.conversationId ?? null,
      });
      if (result.followUp) scheduler.kick();
      return c.json(result, result.followUp ? 201 : 200);
    } catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/prompts/:id/revisions', (c) => {
    const scope = explicitProject(c.req.query('projectId'));
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    try { return c.json({ revisions: promptRevisions.revisions(c.req.param('id'), { projectId: scope.projectId }) }); }
    catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/prompts/:id/backlog', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const prompt = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
    if (!prompt || prompt.project_id !== scope.projectId) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    try { return c.json(backlogs.movePrompt(prompt.id, body.backlogId)); } catch (error) { return productError(c, error); }
  });
  app.patch('/api/v1/prompts/:id/priority', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    if (!['low','medium','high','critical'].includes(body.priority)) return c.json({ error: 'priority must be low, medium, high or critical' }, 400);
    const row = db.prepare('SELECT id FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    db.prepare('UPDATE prompt_runs SET priority = ?, updated_at = ? WHERE id = ?').run(body.priority, new Date().toISOString(), row.id);
    return c.json({ id: row.id, priority: body.priority });
  });
  app.post('/api/v1/prompts/:id/release', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    if (!['waiting', 'blocked'].includes(row.status) && !(row.status === 'queued' && c.req.query('force') === '1')) {
      return c.json({ error: `prompt in status ${row.status} cannot be released; only backlog-waiting/blocked work can be released` }, 409);
    }
    // V6.5: releasing must not bypass a paused Goal, goal model policy or a
    // pending manual approval. The authoritative scheduler worker re-checks
    // the same guard at claim time as a second line of defence.
    if (queueTombstonePresent(row)) return c.json({ error: 'a tombstoned prompt cannot be released; restore it first', code: 'queue/deleted' }, 409);
    const releaseBlockers = promptHoldBlockers({ ...row, status: 'queued' });
    if (releaseBlockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: releaseBlockers }, 409);
    const at = new Date().toISOString();
    db.prepare("UPDATE prompt_runs SET status = 'queued', error = NULL, updated_at = ? WHERE id = ?").run(at, row.id);
    pushStep(row.id, 'Released', 'backlog entry released to the authoritative scheduler');
    scheduler.kick();
    return c.json({ id: row.id, status: 'queued' });
  });
  app.post('/api/v1/prompts/:id/pause', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const row = db.prepare('SELECT id, status FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    if (row.status !== 'queued') return c.json({ error: `pause is currently supported for queued work only (status ${row.status}); running work can be stopped cooperatively` }, 409);
    db.prepare("UPDATE prompt_runs SET status = 'waiting', updated_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    pushStep(row.id, 'Paused', 'queued prompt paused (held outside scheduler claim)');
    return c.json({ id: row.id, status: 'waiting' });
  });
  app.post('/api/v1/prompts/:id/retry', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(c.req.param('id'), scope.projectId);
    if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    if (!['failed', 'blocked', 'cancelled', 'waiting'].includes(row.status)) return c.json({ error: `prompt in status ${row.status} cannot be retried` }, 409);
    if (queueTombstonePresent(row)) return c.json({ error: 'a tombstoned prompt cannot be retried; restore it first', code: 'queue/deleted' }, 409);
    const retryBlockers = promptHoldBlockers({ ...row, status: 'queued', cancel_requested: 0 });
    if (retryBlockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: retryBlockers }, 409);
    db.prepare("UPDATE prompt_runs SET status = 'queued', cancel_requested = 0, cancel_reason = NULL, error = NULL, completed_at = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    pushStep(row.id, 'Retry', 'owner requested a retry through the authoritative queue');
    scheduler.kick();
    return c.json({ id: row.id, status: 'queued' });
  });

  // =========================================================================
  // V6.5 §3/§4 — inline queue atomic operations (additive).
  //   GET    /api/v1/prompts/:id?projectId=           single decorated run
  //   PATCH  /api/v1/prompts/:id/queue                in-place edit with expectedRevision
  //   DELETE /api/v1/prompts/:id/queue                atomic tombstone (POST …/queue/delete alias)
  //   POST   /api/v1/prompts/:id/queue/restore        short-window Undo (revalidates eligibility/order)
  //   POST   /api/v1/prompts/:id/send-now             real claim ahead of waiting work; onBusy chooses
  //                                                   block | next | parallel | replace
  // All accept commandId (or Idempotency-Key) for retry safety; the record is
  // stored in the existing workforce_settings KV table, never a new migration.
  // =========================================================================
  app.get('/api/v1/prompts/:id', (c) => {
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
    const projectId = c.req.query('projectId') ?? null;
    if (!row || (projectId && row.project_id !== projectId)) return c.json({ error: 'prompt not found in the explicit project' }, 404);
    const meta = promptMeta(row);
    return c.json({
      ...row, steps: JSON.parse(row.steps_json || '[]'),
      attachments: db.prepare('SELECT id, filename, mime, size_bytes, sha256, initiative_id FROM attachments WHERE prompt_run_id = ? AND project_id = ? ORDER BY created_at').all(row.id, row.project_id),
      queuePosition: promptQueuePositions(row.project_id).get(row.id) ?? null,
      ...promptGoalFields(row),
      toolSelection: promptToolSelectionView(row),
      blockedReasons: ['queued', 'waiting'].includes(row.status) && !meta.tombstone ? promptDispatchBlockers(row) : [],
      tombstoned: Boolean(meta.tombstone), tombstone: meta.tombstone ?? null,
    });
  });
  app.patch('/api/v1/prompts/:id/queue', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    if (body.expectedRevision === undefined || body.expectedRevision === null) {
      return c.json({ error: 'expectedRevision is required for a queue edit', code: 'queue/revision-required' }, 400);
    }
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      return c.json({ error: 'expectedRevision must be a positive integer', code: 'queue/revision-invalid' }, 400);
    }
    const hasText = body.promptText !== undefined;
    const hasTitle = body.title !== undefined;
    if (!hasText && !hasTitle) return c.json({ error: 'promptText or title is required', code: 'queue/no-changes' }, 400);
    if (hasText && (typeof body.promptText !== 'string' || !body.promptText.trim() || body.promptText.length > 20000)) {
      return c.json({ error: 'promptText must be a non-empty string of at most 20000 characters' }, 400);
    }
    if (hasTitle && body.title !== null && (typeof body.title !== 'string' || body.title.length > 240)) {
      return c.json({ error: 'title must be a string of at most 240 characters or null' }, 400);
    }
    const nextTitleInput = hasTitle ? (body.title === null ? null : (String(body.title).trim() || null)) : undefined;
    const fingerprint = queueCommandFingerprint('queue.edit', promptId, scope.projectId, {
      expectedRevision, promptText: hasText ? body.promptText : null, titleProvided: hasTitle, title: hasTitle ? nextTitleInput : null,
    });
    const expectedCommand = { kind: 'queue.edit', promptId, projectId: scope.projectId, fingerprint };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const result = immediateTransaction(() => {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
        if (!row) queueFail(404, 'queue/not-found', 'prompt not found in the explicit project');
        const meta = promptMeta(row);
        if (meta.tombstone) queueFail(409, 'queue/deleted', 'a tombstoned prompt cannot be edited; restore it first');
        if (row.status === 'running' || row.lease_owner) queueFail(409, 'queue/claimed', 'prompt was claimed/running; a running prompt is never mutated', { status: row.status });
        if (!['queued', 'waiting'].includes(row.status)) queueFail(409, 'queue/invalid-state', `prompt in status ${row.status} cannot be edited in the queue`, { status: row.status });
        if (row.cancel_requested) queueFail(409, 'queue/cancelled', 'prompt is flagged for cancellation and cannot be edited');
        const currentRevision = Number(row.version ?? 1);
        if (currentRevision !== expectedRevision) {
          queueFail(409, 'queue/revision-conflict', `prompt changed to revision ${currentRevision}`, { currentRevision, expectedRevision, status: row.status });
        }
        const nextText = hasText ? body.promptText : row.prompt_text;
        const nextTitle = hasTitle ? nextTitleInput : (row.title ?? null);
        const unchanged = nextText === row.prompt_text && nextTitle === (row.title ?? null);
        if (!unchanged) {
          db.prepare('INSERT INTO prompt_revisions (id, prompt_id, version, title, prompt_text, changed_by, created_at) VALUES (?,?,?,?,?,?,?)')
            .run(`prr_${randomUUID().slice(0, 12)}`, row.id, currentRevision, row.title ?? null, row.prompt_text, ownerIdForRequest(c), queueNowIso());
          const changed = db.prepare(`UPDATE prompt_runs SET prompt_text = ?, title = ?, version = COALESCE(version, 1) + 1, updated_at = ?
              WHERE id = ? AND version = ? AND status IN ('queued', 'waiting') AND lease_owner IS NULL AND cancel_requested = 0`)
            .run(nextText, nextTitle, queueNowIso(), row.id, currentRevision);
          if (Number(changed.changes ?? 0) !== 1) queueFail(409, 'queue/revision-conflict', 'prompt changed while it was being edited', { currentRevision });
          pushStep(row.id, 'Queue edit', `edited in place at revision ${currentRevision} → ${currentRevision + 1}`);
        }
        const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
        const out = {
          changed: !unchanged, promptId, version: Number(fresh.version), expectedRevision, status: fresh.status,
          prompt: { id: fresh.id, promptText: fresh.prompt_text, title: fresh.title, status: fresh.status, version: Number(fresh.version), updatedAt: fresh.updated_at },
          queuePosition: promptQueuePositions(scope.projectId).get(promptId) ?? null, counts: queueCounts(scope.projectId),
        };
        if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
        return out;
      });
      return c.json(result, 200);
    } catch (error) { return queueErrorResponse(c, error); }
  });
  const queueDeleteHandler = async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    if (body.expectedRevision === undefined || body.expectedRevision === null) {
      return c.json({ error: 'expectedRevision is required for a queue delete', code: 'queue/revision-required' }, 400);
    }
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      return c.json({ error: 'expectedRevision must be a positive integer', code: 'queue/revision-invalid' }, 400);
    }
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : (typeof c.req.query('reason') === 'string' ? c.req.query('reason').slice(0, 500) : null);
    const fingerprint = queueCommandFingerprint('queue.delete', promptId, scope.projectId, { expectedRevision, reason });
    const expectedCommand = { kind: 'queue.delete', promptId, projectId: scope.projectId, fingerprint };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const result = immediateTransaction(() => {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
        if (!row) queueFail(404, 'queue/not-found', 'prompt not found in the explicit project');
        const meta = promptMeta(row);
        if (meta.tombstone) queueFail(409, 'queue/deleted', 'prompt is already tombstoned; Undo it to restore');
        if (row.status === 'running' || row.lease_owner) queueFail(409, 'queue/claimed', 'prompt was claimed/running; a running prompt is never mutated', { status: row.status });
        if (!['queued', 'waiting'].includes(row.status)) queueFail(409, 'queue/invalid-state', `prompt in status ${row.status} cannot be deleted from the queue`, { status: row.status });
        if (row.cancel_requested) queueFail(409, 'queue/cancelled', 'prompt is already flagged for cancellation');
        const currentRevision = Number(row.version ?? 1);
        if (currentRevision !== expectedRevision) {
          queueFail(409, 'queue/revision-conflict', `prompt changed to revision ${currentRevision}`, { currentRevision, expectedRevision, status: row.status });
        }
        const at = queueNowIso();
        const tombstone = {
          id: `qt_${randomBytes(9).toString('hex')}`, deletedAt: at, deletedBy: ownerIdForRequest(c),
          priorStatus: row.status, priorPriority: row.priority, priorPosition: row.position,
          priorScheduledFor: row.scheduled_for ?? null, priorVersion: currentRevision,
          // Derive the Undo deadline from the same timestamp as deletedAt so the
          // window is exactly QUEUE_UNDO_WINDOW_MS (a second clock read can tick
          // over by 1 ms and make expiresAt - deletedAt 60001/59999).
          expiresAt: new Date(Date.parse(at) + QUEUE_UNDO_WINDOW_MS).toISOString(), reason,
        };
        meta.tombstone = tombstone;
        const changed = db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = 'queue_deleted',
            completed_at = ?, updated_at = ?, version = COALESCE(version, 1) + 1, metadata_json = ?
          WHERE id = ? AND version = ? AND status IN ('queued', 'waiting') AND lease_owner IS NULL AND cancel_requested = 0`)
          .run(at, at, promptMetaJson(meta), row.id, currentRevision);
        if (Number(changed.changes ?? 0) !== 1) queueFail(409, 'queue/revision-conflict', 'prompt changed while it was being deleted', { currentRevision });
        pushStep(row.id, 'Removed from queue', `tombstone ${tombstone.id} · undo before ${tombstone.expiresAt}`);
        const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
        const out = {
          deleted: true, promptId, version: Number(fresh.version), expectedRevision,
          tombstone: { id: tombstone.id, expiresAt: tombstone.expiresAt, deletedAt: tombstone.deletedAt, priorStatus: tombstone.priorStatus, priorPriority: tombstone.priorPriority, priorPosition: tombstone.priorPosition },
          undoToken: tombstone.id, undoWindowMs: QUEUE_UNDO_WINDOW_MS,
          counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
        };
        if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
        return out;
      });
      return c.json(result, 200);
    } catch (error) { return queueErrorResponse(c, error); }
  };
  app.delete('/api/v1/prompts/:id/queue', queueDeleteHandler);
  app.post('/api/v1/prompts/:id/queue/delete', queueDeleteHandler);
  app.post('/api/v1/prompts/:id/queue/restore', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    const undoToken = body.undoToken ?? body.tombstoneId ?? c.req.query('undoToken') ?? null;
    const fingerprint = queueCommandFingerprint('queue.restore', promptId, scope.projectId, { undoToken: undoToken ?? null });
    const expectedCommand = { kind: 'queue.restore', promptId, projectId: scope.projectId, fingerprint };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const result = immediateTransaction(() => {
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
        if (!row) queueFail(404, 'queue/not-found', 'prompt not found in the explicit project');
        let meta = promptMeta(row);
        const tombstone = meta.tombstone;
        if (!tombstone) queueFail(409, 'queue/not-tombstoned', 'prompt has no queue tombstone to restore');
        if (row.status !== 'cancelled' || row.cancel_reason !== 'queue_deleted') queueFail(409, 'queue/undo-invalid', 'prompt changed after it was removed from the queue; Undo is no longer available');
        if (undoToken != null && undoToken !== tombstone.id) queueFail(409, 'queue/undo-token-mismatch', 'undoToken does not match this prompt tombstone');
        const expiresMs = Date.parse(tombstone.expiresAt);
        if (!Number.isFinite(expiresMs) || Date.now() > expiresMs) queueFail(410, 'queue/undo-expired', `the Undo window expired at ${tombstone.expiresAt}`);
        const priorStatus = tombstone.priorStatus === 'waiting' ? 'waiting' : 'queued';
        delete meta.tombstone;
        let blockers = [];
        let restoredStatus = priorStatus;
        if (priorStatus === 'queued') {
          const trial = { ...row, status: 'queued', cancel_requested: 0, metadata_json: promptMetaJson(meta) };
          blockers = promptHoldBlockers(trial);
          if (blockers.length) {
            restoredStatus = 'waiting';
            meta = withHoldMetadata(meta, blockers);
          }
        }
        const at = queueNowIso();
        const changed = db.prepare(`UPDATE prompt_runs SET status = ?, cancel_requested = 0, cancel_reason = NULL, completed_at = NULL,
            lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, metadata_json = ?,
            version = COALESCE(version, 1) + 1, updated_at = ?
          WHERE id = ? AND version = ? AND status = 'cancelled'`)
          .run(restoredStatus, promptMetaJson(meta), at, row.id, Number(row.version ?? 1));
        if (Number(changed.changes ?? 0) !== 1) queueFail(409, 'queue/undo-invalid', 'prompt changed while it was being restored');
        pushStep(row.id, 'Queue delete undone', restoredStatus === 'waiting' ? `restored to waiting (held: ${blockers.map((blocker) => blocker.code).join(', ')})` : 'restored to the scheduler queue');
        const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
        const out = {
          restored: true, promptId, status: restoredStatus, priorStatus, version: Number(fresh.version),
          held: restoredStatus === 'waiting' && priorStatus === 'queued', blockedReasons: blockers,
          queuePosition: promptQueuePositions(scope.projectId).get(promptId) ?? null,
          counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
        };
        if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
        return out;
      });
      if (result.status === 'queued') scheduler.kick();
      return c.json(result, 200);
    } catch (error) { return queueErrorResponse(c, error); }
  });
  app.post('/api/v1/prompts/:id/send-now', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const scope = scopedProject(c, body);
    if (scope.error) return c.json({ error: scope.error }, scope.status);
    const promptId = c.req.param('id');
    const cmd = queueCommandIdOf(body, c);
    if (cmd.error) return c.json({ error: cmd.error }, 400);
    const onBusy = body.onBusy ?? 'block';
    if (!['block', 'next', 'parallel', 'replace'].includes(onBusy)) {
      return c.json({ error: 'onBusy must be block, next, parallel or replace', code: 'queue/invalid-on-busy' }, 400);
    }
    let expectedRevision = null;
    if (body.expectedRevision !== undefined && body.expectedRevision !== null) {
      expectedRevision = Number(body.expectedRevision);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) return c.json({ error: 'expectedRevision must be a positive integer' }, 400);
    }
    const fingerprint = queueCommandFingerprint('queue.send-now', promptId, scope.projectId, { onBusy, expectedRevision });
    const expectedCommand = { kind: 'queue.send-now', promptId, projectId: scope.projectId, fingerprint };
    const finish = (status, result) => {
      if (cmd.commandId) queueCommandWrite(cmd.commandId, { ...expectedCommand, status, result, createdAt: queueNowIso() });
      return c.json(result, status);
    };
    try {
      const replay = queueCommandReplay(cmd.commandId, expectedCommand);
      if (replay) return queueReplayResponse(c, replay);
      const readRow = () => db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, scope.projectId);
      let row = readRow();
      if (!row) return c.json({ error: 'prompt not found in the explicit project' }, 404);
      if (row.status === 'running' || row.lease_owner) {
        return c.json({ error: 'prompt is claimed/running; send-now never mutates a running prompt', code: 'queue/claimed', status: row.status }, 409);
      }
      if (promptMeta(row).tombstone) return c.json({ error: 'prompt was deleted from the queue; Undo it before sending', code: 'queue/deleted' }, 409);
      if (!['queued', 'waiting'].includes(row.status)) {
        return c.json({ error: `prompt in status ${row.status} cannot be sent now`, code: 'queue/invalid-state', status: row.status }, 409);
      }
      if (expectedRevision != null && Number(row.version ?? 1) !== expectedRevision) {
        return c.json({ error: `prompt revision changed to ${Number(row.version ?? 1)}`, code: 'queue/revision-conflict', currentRevision: Number(row.version ?? 1), expectedRevision }, 409);
      }
      if (!(scheduler.started && !scheduler.stopping)) {
        return c.json({ error: 'the durable prompt scheduler is not running; send-now cannot claim work', code: 'queue/scheduler-not-running', reasons: [{ code: 'scheduler_not_running', message: 'the scheduler is stopped' }] }, 409);
      }
      const blockers = promptDispatchBlockers(row);
      if (blockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: blockers }, 409);
      const lane = queueLaneStatus(scope.projectId);
      if (!lane.globalBusy && !lane.projectBusy) {
        const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
        const attempt = attemptImmediateClaim(target);
        if (attempt.claimed) {
          return finish(200, {
            action: 'claimed', sent: true, promptId, status: 'running', leaseOwner: scheduler.ownerId,
            queuePosition: null, counts: queueCounts(scope.projectId),
            remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
          });
        }
        return c.json(claimNotAcquiredConflict(readRow() ?? row, { status: attempt.reason ?? null }), 409);
      }
      if (onBusy === 'block') {
        return c.json({
          error: 'the execution lane is busy', code: 'queue/lane-busy', reasons: laneBusyReasons(lane),
          options: ['next', 'parallel', 'replace'],
          lane: { effectiveConcurrency: lane.effectiveConcurrency, perProjectConcurrency: lane.perProjectConcurrency, globalActive: lane.globalActive, projectRunningIds: lane.projectRunningIds },
        }, 409);
      }
      if (onBusy === 'next') {
        const meta = promptMeta(row);
        meta.sendNowNext = { commandId: cmd.commandId ?? null, at: queueNowIso(), projectId: scope.projectId, waitingFor: lane.projectRunningIds };
        db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?').run(promptMetaJson(meta), queueNowIso(), row.id);
        pushStep(row.id, 'Send now queued', `will be claimed next when the lane frees${lane.projectRunningIds.length ? ` (waiting for ${lane.projectRunningIds.join(', ')})` : ''}`);
        armRunNextWatcher(promptId, scope.projectId);
        return finish(202, {
          action: 'run_next_pending', accepted: true, promptId, status: row.status,
          queuePosition: promptQueuePositions(scope.projectId).get(promptId) ?? null,
          waitingFor: lane.projectRunningIds, counts: queueCounts(scope.projectId),
        });
      }
      if (onBusy === 'parallel') {
        if (lane.globalBusy) {
          return c.json({ error: 'no global scheduler slot is free for a parallel fork', code: 'queue/lane-busy', reasons: laneBusyReasons(lane), options: ['next', 'replace'] }, 409);
        }
        if (row.permission_mode === 'manual' && ['execute', 'autonomous'].includes(row.mode)) {
          return c.json({ error: 'one-shot manual approval cannot be forked in parallel; use replace or next', code: 'queue/manual-approval-single-use', reasons: [{ code: 'manual_approval_single_use', message: 'manual approval is one-shot and cannot be shared by two runs' }] }, 409);
        }
        const fork = createAndClaimParallelFork(row, { commandId: cmd.commandId });
        if (!fork.ok) return c.json({ error: fork.error, code: fork.code, forkPromptId: fork.forkPromptId, reasons: fork.reasons ?? [] }, 409);
        return finish(200, {
          action: 'parallel_fork', sent: true, promptId, status: 'running',
          forkPromptId: fork.forkPromptId, fork: fork.fork,
          originalPromptId: promptId, originalPromptStatus: readRow()?.status ?? null,
          counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
        });
      }
      if (onBusy === 'replace') {
        if (!lane.projectRunningIds.length) {
          return c.json({ error: 'no running prompt in this project to replace; the global lane is busy with other projects', code: 'queue/lane-busy', reasons: laneBusyReasons(lane), options: ['next', 'block'] }, 409);
        }
        const currentId = lane.projectRunningIds[0];
        const cancelResult = scheduler.cancel(currentId, `replaced by send-now of ${promptId}`);
        let acknowledged = false;
        if (cancelResult.found && cancelResult.changed !== false) {
          if (!cancelResult.cancelling) acknowledged = true;
          else {
            const entry = scheduler.active.get(currentId);
            if (entry?.promise) {
              acknowledged = await Promise.race([entry.promise.then(() => true, () => true), queueSleep(QUEUE_CANCEL_ACK_TIMEOUT_MS).then(() => false)]);
            } else {
              const deadline = Date.now() + QUEUE_CANCEL_ACK_TIMEOUT_MS;
              while (Date.now() < deadline) {
                const current = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId);
                if (!current || current.status !== 'running') { acknowledged = true; break; }
                await queueSleep(10);
              }
            }
            if (acknowledged) {
              const afterCancel = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId);
              acknowledged = !afterCancel || afterCancel.status !== 'running';
            }
          }
        } else if (cancelResult.found) {
          const current = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId);
          acknowledged = !current || current.status !== 'running';
        }
        if (!acknowledged) {
          return c.json({
            error: 'the current run did not acknowledge cancellation in time; the selected prompt was not sent',
            code: 'queue/cancel-not-acknowledged', currentPromptId: currentId,
            currentStatus: db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(currentId)?.status ?? null,
            timeoutMs: QUEUE_CANCEL_ACK_TIMEOUT_MS,
          }, 409);
        }
        row = readRow();
        if (!row) return c.json({ error: 'prompt not found after cancelling the current run' }, 404);
        if (row.status === 'running') {
          if (row.lease_owner === scheduler.ownerId) {
            attributeReplacementWinner(currentId, promptId);
            return finish(200, {
              action: 'claimed', replacedPromptId: currentId, sent: true, promptId, status: 'running',
              counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
            });
          }
          return c.json({ error: 'prompt is already running', code: 'queue/claimed' }, 409);
        }
        if (!['queued', 'waiting'].includes(row.status)) {
          return c.json({ error: `prompt in status ${row.status} cannot be sent now`, code: 'queue/invalid-state' }, 409);
        }
        const postCancelBlockers = promptDispatchBlockers(row);
        if (postCancelBlockers.length) return c.json({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: postCancelBlockers, replacedPromptId: currentId }, 409);
        const afterLane = queueLaneStatus(scope.projectId);
        if (afterLane.globalBusy || afterLane.projectBusy) {
          return c.json({ error: 'the lane became busy again before the selected prompt could be claimed', code: 'queue/lane-busy', reasons: [...laneBusyReasons(afterLane), { code: 'cancel_acknowledged', message: `prompt ${currentId} was cancelled` }], replacedPromptId: currentId }, 409);
        }
        const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
        const attempt = attemptImmediateClaim(target);
        if (attempt.claimed) {
          attributeReplacementWinner(currentId, promptId);
          return finish(200, {
            action: 'replaced_and_claimed', replacedPromptId: currentId, sent: true, promptId, status: 'running',
            counts: queueCounts(scope.projectId), remainingOrder: [...promptQueuePositions(scope.projectId).keys()],
          });
        }
        return c.json(claimNotAcquiredConflict(readRow() ?? row, {
          replacedPromptId: currentId,
          status: attempt.reason ?? null,
          error: 'the scheduler did not claim the selected prompt after cancellation',
        }), 409);
      }
      return c.json({ error: 'unsupported onBusy mode', code: 'queue/invalid-on-busy' }, 400);
    } catch (error) { return queueErrorResponse(c, error); }
  });

  app.get('/api/v1/prompts/:id/progress', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    try {
      const prompt = db.prepare('SELECT id, project_id, title, prompt_text FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
      if (!prompt || (projectId && prompt.project_id !== projectId)) return c.json({ error: 'prompt not found in the explicit project' }, 404);
      return c.json({ title: prompt.title?.trim() || prompt.prompt_text.trim().slice(0, 100), promptText: prompt.prompt_text, ...progress.summary(prompt.id, { projectId: prompt.project_id }) });
    } catch (error) { return productError(c, error); }
  });
  app.post('/api/v1/prompts/:id/criteria', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json({ criteria: progress.addCriteria(c.req.param('id'), { projectId: body.projectId, criteria: body.criteria }) }, 201); }
    catch (error) { return productError(c, error); }
  });

  app.get('/api/v1/prompts/:id/events', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    try {
      const prompt = db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(c.req.param('id'));
      if (!prompt || (projectId && prompt.project_id !== projectId)) return c.json({ error: 'prompt not found in the explicit project' }, 404);
      return c.json({ events: progress.events(prompt.id, { projectId: prompt.project_id }) });
    } catch (error) { return productError(c, error); }
  });

  app.post('/api/v1/prompts/:id/requirements', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.projectId) return c.json({ error: 'projectId is required' }, 400);
    try { return c.json({ requirements: traceability.addRequirements(c.req.param('id'), { projectId: body.projectId, requirements: body.requirements }) }, 201); }
    catch (error) { return productError(c, error); }
  });
  app.get('/api/v1/prompts/:id/traceability', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    try {
      if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
      return c.json({ promptId: c.req.param('id'), ...traceability.matrix({ projectId, promptId: c.req.param('id') }) });
    } catch (error) { return productError(c, error); }
  });

}
