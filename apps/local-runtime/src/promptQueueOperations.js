// Shall Control Center — prompt queue operations (V7.1 P0-02 extraction).
//
// Application/use-case layer for the 21 prompt routes: the route bodies that
// used to live in promptQueueRoutes.js (request-shaped validation, queue
// state transitions, idempotency, prompt creation and read projections). This
// module is HTTP-free and SQL-free: all statements go through the injected
// promptQueueRepository.js adapter, all guards through promptQueueUseCases.js
// and the pre-existing product services. It never touches a Hono context or a
// HTTP response helper; every operation returns a plain { status, body } (or { replay }
// when the command ledger has a matching record) or throws a domain error for
// the presenter to map.
import { randomUUID, randomBytes } from 'node:crypto';
import {
  promptDestinationArchiveState, promptInitiatingUserId,
} from '../../../packages/shall-product/src/promptDestinationArchive.js';

export function createPromptQueueOperations(env) {
  const {
    repository, queue, scheduler, goals, bootstrap, permissions, conversations, traceability,
    progress, promptRevisions, backlogs, moveWorkItem, v7Policy, v7Boundary, v7BoundaryFacadeOn,
    authIsInstanceOwner, principalAuthz, authzAccessibleIds, parseToolSelectionInput,
    readToolSelection, validateToolSelection, toolSelectionsEqual, pickConversationModel,
    createExecutionContext, persistExecutionContext, pushStep, renderMarkdownSafe,
  } = env;
  const db = repository.db;
  const enabledPluginTools = () => env.enabledPluginTools();
  const {
    QUEUE_UNDO_WINDOW_MS, QUEUE_CANCEL_ACK_TIMEOUT_MS, queueNowIso, queueSleep, promptMeta, promptMetaJson,
    promptGoalFields, queueFail, immediateTransaction, queueTombstonePresent, queueCounts,
    promptHoldBlockers, withHoldMetadata, holdMetadataForBlockers, holdQueuedPromptForBlockers,
    queueCommandWrite, queueCommandFingerprint, queueCommandReplay, attemptImmediateClaim,
    queueLaneStatus, laneBusyReasons, promptQueuePositions, promoteWaitingPromptToQueued,
    createAndClaimParallelFork, armRunNextWatcher, attributeReplacementWinner, claimNotAcquiredConflict,
  } = queue;

  const ok = (body, status = 200) => ({ status, body });
  const isStorageFull = (error) => error?.errcode === 13
    || /SQLITE_FULL|database or disk is full/i.test(String(error?.message ?? error));
  // Disk-pressure retry policy for the atomic prompt-create transaction. The
  // whole transaction is rolled back on SQLITE_FULL, so re-running it is safe:
  // the ids and position were computed once outside the transaction, and a
  // replay of the same request still dedupes on commandId/idempotencyKey.
  // env.diskPressureRetry is an optional test seam; production uses the
  // bounded default schedule below.
  const diskPressureRetryEnv = env.diskPressureRetry && typeof env.diskPressureRetry === 'object'
    && !Array.isArray(env.diskPressureRetry) ? env.diskPressureRetry : {};
  const diskPressureDelaysMs = Array.isArray(diskPressureRetryEnv.delaysMs)
    && diskPressureRetryEnv.delaysMs.length <= 10
    && diskPressureRetryEnv.delaysMs.every((ms, index) => Number.isInteger(ms) && ms >= 1 && ms <= 3_600_000
      && (index === 0 || ms >= diskPressureRetryEnv.delaysMs[index - 1]))
    ? [...diskPressureRetryEnv.delaysMs] : [1000, 2000];
  const diskPressureSleep = typeof diskPressureRetryEnv.sleep === 'function'
    ? diskPressureRetryEnv.sleep
    : (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  // V7.1 P0 archive boundary: a prompt destination whose canonical project,
  // conversation, workspace or owner-scoped overlay ancestor folder is archived
  // must fail closed before any write. Reads/admin routes stay untouched.
  const archivedDestinationResult = (row) => {
    const state = promptDestinationArchiveState(db, {
      projectId: row.project_id,
      conversationId: row.conversation_id ?? null,
      actorId: promptInitiatingUserId(row.context_json) ?? bootstrap.owner.id,
    });
    if (!state.archived) return null;
    return ok({
      error: state.message, code: state.code, archived: true, reason: state.reason,
      destination: state.destination,
    }, 409);
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts — create a prompt run (moved verbatim from the route
  // except SQL -> repository and HTTP response -> { status, body }).
  // -------------------------------------------------------------------------
  const createPrompt = async ({ body, authContext, actorUserId, idempotencyKey, boundaryHeader: rawBoundaryHeader }) => {
    if (!body.promptText?.trim()) return ok({ error: 'a prompt is required' }, 400);
    if (!body.projectId) return ok({ error: 'projectId is required; the UI active project is not an execution target' }, 400);
    // V7.1 P0 archive boundary: refuse before idempotency replay, validation
    // writes or admission bookkeeping. A direct API POST into an archived
    // destination always fails closed with 409 and zero prompt_runs changes.
    const requestedDestinationConversation = typeof body.conversationId === 'string' && body.conversationId
      ? body.conversationId : null;
    const destinationArchive = promptDestinationArchiveState(db, {
      projectId: body.projectId,
      conversationId: requestedDestinationConversation,
      actorId: actorUserId,
    });
    if (destinationArchive.archived) {
      return ok({
        error: destinationArchive.message, code: destinationArchive.code, archived: true,
        reason: destinationArchive.reason, destination: destinationArchive.destination,
      }, 409);
    }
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
      if (!parsedToolSelection.ok) return ok({ error: parsedToolSelection.error, code: parsedToolSelection.code }, 400);
      toolSelection = parsedToolSelection.selection;
    }
    const commandId = body.commandId ?? idempotencyKey ?? null;
    if (commandId != null && (typeof commandId !== 'string' || !commandId.trim() || commandId.length > 160)) {
      return ok({ error: 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters' }, 400);
    }
    if (commandId) {
      const existing = repository.promptByCommandId(body.projectId, commandId);
      if (existing) {
        if (existing.prompt_text !== body.promptText) {
          return ok({
            error: 'idempotency key was already used with a different prompt',
            code: 'queue/command-conflict',
          }, 409);
        }
        const existingTools = readToolSelection(promptMeta(existing));
        const existingSelection = existingTools.present ? existingTools.selection : null;
        if ((existingTools.present && !existingTools.selection) || !toolSelectionsEqual(existingSelection, toolSelection)) {
          return ok({ error: 'idempotency key was already used with a different tool selection', code: 'tools/idempotency-conflict' }, 409);
        }
        return ok({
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
      if (typeof body.goalId !== 'string' || !body.goalId.trim()) return ok({ error: 'goalId must be a non-empty string', code: 'goals/invalid-input' }, 400);
      try { requestedGoal = goals.get({ goalId: body.goalId.trim(), actorId: actorUserId }); }
      catch (error) {
        // The old route caught every goals.get failure as a queue/Goal error
        // response (unknown errors fell through to productError's 404/400 map).
        if (error?.name === 'GoalError') throw error;
        return ok({ error: error.message }, /not found/i.test(error.message) ? 404 : 400);
      }
      const projectRow = repository.projectScope(body.projectId);
      if (!projectRow) return ok({ error: 'project not found' }, 404);
      if (requestedGoal.workspaceId !== projectRow.workspace_id) return ok({ error: 'goal and prompt project must be in the same workspace', code: 'goals/workspace-mismatch' }, 409);
    }
    const title = body.title == null ? null : String(body.title).trim().slice(0, 240) || null;
    // V7 E3 fix (disk-full): resolve the intended conversation with READS only
    // here. Creating/updating the conversation row now happens inside the
    // same atomic write transaction as the prompt_runs insert below, so a
    // failed prompt never leaves an orphan conversation row behind.
    const conversationTitle = title ?? (body.promptText.trim().split('\n')[0].slice(0, 80) || 'New chat');
    let conversationId;
    try {
      if (!repository.projectExists(body.projectId)) throw new Error('project not found');
      if (body.conversationId != null && typeof body.conversationId !== 'string') throw new Error('conversationId must be text');
      const requestedConversationId = typeof body.conversationId === 'string' && body.conversationId ? body.conversationId : null;
      if (requestedConversationId) {
        const existingConversation = repository.conversationById(requestedConversationId);
        if (existingConversation && existingConversation.project_id !== body.projectId) throw new Error('conversation belongs to another project');
        conversationId = requestedConversationId;
      } else {
        // Same format as ConversationService.create()'s newId('conv').
        conversationId = `conv_${randomUUID().slice(0, 12)}`;
      }
    } catch (error) { return ok({ error: error.message }, 400); }
    const backlogId = body.backlogId ?? 'bl_general';
    const backlogRow = repository.backlogById(backlogId);
    if (!backlogRow) return ok({ error: 'backlog not found' }, 400);
    if (backlogRow.archived_at) return ok({ error: 'cannot submit into an archived backlog' }, 400);
    let scheduledFor = null;
    if (body.scheduledFor != null && body.scheduledFor !== '') {
      const when = new Date(body.scheduledFor);
      if (Number.isNaN(when.getTime())) return ok({ error: 'scheduledFor must be an ISO date/time' }, 400);
      scheduledFor = when.toISOString();
    }
    let dependencies = [];
    if (body.dependencies !== undefined) {
      if (!Array.isArray(body.dependencies)) return ok({ error: 'dependencies must be an array of prompt ids' }, 400);
      dependencies = [...new Set(body.dependencies.filter((v) => typeof v === 'string' && v.trim()))];
      if (dependencies.length > 50) return ok({ error: 'at most 50 dependencies are allowed' }, 400);
    }
    const permissionMode = body.permissionMode ?? 'auto';
    let promptPermission;
    try { promptPermission = permissions.resolvePromptPermission({ projectId: body.projectId, userId: actorUserId, permissionMode, permissionGrantId: body.permissionGrantId ?? null }); }
    catch (error) { return ok({ error: error.message, code: error.code ?? 'permission/invalid' }, 400); }
    const requestedMode = body.mode ?? 'ask';
    // A shared principal may create an execute/autonomous prompt only when the
    // explicit execute action still covers the project's workspace + project.
    // A write-only share can still create conversational prompts (w98) but can
    // never schedule engineering execution by escalating mode through the body.
    if (authContext && ['execute', 'autonomous'].includes(requestedMode)) {
      const projectRow = repository.projectScope(body.projectId);
      if (!projectRow) return ok({ error: 'project not found' }, 404);
      // Throws PrincipalAuthorizationError; mark it so the transport presenter
      // maps it through authzErrorResponse exactly like the old in-route catch
      // did (other unexpected errors still propagate unchanged).
      try {
        principalAuthz.assertExecutionTarget(authContext, {
          workspaceId: projectRow.workspace_id, projectId: projectRow.id, action: 'execute',
        });
      } catch (error) {
        if (error?.name === 'PrincipalAuthorizationError') error.queueAuthzHandled = true;
        throw error;
      }
    }
    // A non-owner authenticated principal cannot request owner-only policy
    // escalation through the prompt body either (same clamp as execute route).
    if (authContext && !authIsInstanceOwner(authContext)) {
      if (body.permissionProfile === 'owner-authorized') {
        return ok({
          error: 'the owner-authorized permission profile is reserved to the instance owner',
          code: 'execution/permission-escalation',
        }, 403);
      }
      const requestedPolicy = body.executionPolicy && typeof body.executionPolicy === 'object' && !Array.isArray(body.executionPolicy)
        ? body.executionPolicy : {};
      if (requestedPolicy.network === 'allow-explicit' || requestedPolicy.selfModification === true || requestedPolicy.allowFallback === true) {
        return ok({
          error: 'network, self-modification and fallback execution policy escalation cannot be requested by a non-owner principal',
          code: 'execution/policy-escalation',
        }, 403);
      }
    }
    const manualApprovalRequired = permissionMode === 'manual' && ['execute', 'autonomous'].includes(requestedMode);
    const effectivePermissionProfile = permissionMode === 'full_admin' ? (['execute', 'autonomous'].includes(requestedMode) ? 'owner-authorized' : undefined) : permissionMode === 'manual' ? (manualApprovalRequired ? 'workspace-write' : 'read-only') : (['ask-only', 'read-only', 'project-default'].includes(body.permissionProfile) ? body.permissionProfile : undefined);
    const requestedModelId = body.modelId == null || body.modelId === '' || body.modelId === 'auto' ? null : String(body.modelId);
    let selectedModel = null;
    if (requestedModelId) {
      selectedModel = repository.modelById(requestedModelId) ?? null;
      if (!selectedModel) return ok({ error: 'The selected model is no longer available. Choose AUTO or refresh the model catalog.', code: 'model/not-found' }, 400);
      if (selectedModel.source !== 'ollama' || !['qualified', 'active'].includes(selectedModel.lifecycle)) return ok({ error: 'The selected model cannot be invoked by this runtime yet (only installed local Ollama models with active or qualified lifecycle are supported). Choose AUTO or a local model; no automatic substitution was made.', code: 'model/unsupported' }, 400);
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
      return ok({ error: error.message, code: error.code ?? 'context/invalid' }, 400);
    }
    for (const dependencyId of dependencies) {
      const dep = repository.promptScopeById(dependencyId);
      if (!dep || dep.project_id !== ctx.projectId) return ok({ error: `dependency '${dependencyId}' not found in the explicit project` }, 400);
    }
    const requestedRole = body.role ?? body.requestedRole ?? null;
    if (requestedRole != null && (typeof requestedRole !== 'string' || !/^[a-z0-9-]{1,80}$/.test(requestedRole))) {
      return ok({ error: 'role must be a valid workforce role slug' }, 400);
    }
    const attachmentIds = Array.isArray(body.attachmentIds) ? body.attachmentIds.filter((x) => typeof x === 'string') : [];
    for (const attachmentId of attachmentIds) {
      const attachment = repository.attachmentScopeById(attachmentId);
      if (!attachment || attachment.project_id !== ctx.projectId) {
        return ok({ error: `attachment '${attachmentId}' does not belong to the explicitly selected project` }, 400);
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
        return ok({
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
    const position = repository.maxPromptPosition(ctx.projectId) + 1;
    let initialStatus = (body.queueOnly === true || manualApprovalRequired) ? 'waiting' : 'queued';
    // Conversational modes bind a local model at enqueue; if none exists they
    // honestly wait instead of creating a work item or calling a paid API.
    const capacity = (ctx.mode === 'execute' || ctx.mode === 'autonomous') ? null : (() => {
      const m = selectedModel ?? pickConversationModel();
      return m ? { type: 'local_model', identifier: m.identifier, modelId: m.id, modelIdentifier: m.identifier, ...(selectedModel ? { explicit: true } : {}) } : null;
    })();
    const parentPromptId = body.parentPromptId ?? null;
    if (parentPromptId) {
      const parent = repository.promptScopeById(parentPromptId);
      if (!parent || parent.project_id !== ctx.projectId) return ok({ error: 'parent prompt not found in the explicit project' }, 400);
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
      const boundaryHeader = String(rawBoundaryHeader ?? '').toLowerCase();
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
        return ok({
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
    let proposal = null;
    let created;
    const transactionStatus = initialStatus;
    let diskRetries = 0;
    try {
      for (;;) {
        proposal = null;
        initialStatus = transactionStatus;
        try {
          created = repository.joinableTransaction(() => {
            conversations.ensure({ id: conversationId, projectId: body.projectId, title: conversationTitle });
            repository.insertPromptRun({
              id, projectId: ctx.projectId, promptText: body.promptText, title, priority, position, mode: ctx.mode,
              requestedRole, contextJson: JSON.stringify(ctx), capacityJson: capacity ? JSON.stringify(capacity) : null,
              conversationId, backlogId, parentPromptId, scheduledFor, dependenciesJson: JSON.stringify(dependencies),
              updatedAt: new Date().toISOString(), status: initialStatus, metadataJson: promptMetaJson(storedPromptMetadata),
              permissionMode, permissionGrantId: promptPermission.grant?.id ?? null, requestedModelId, manualProposalId: null,
            });
            persistExecutionContext(db, ctx, { promptRunId: id });
            if (requestedGoal) {
              goals.attach({ goalId: requestedGoal.id, actorId: actorUserId, promptRunId: id });
              const inserted = repository.promptById(id);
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
              repository.setPromptManualProposal(id, proposal.id, new Date().toISOString());
              pushStep(id, 'Manual approval required', `proposal ${proposal.id} · scope project ${ctx.projectId} · expires ${proposal.expiresAt}`);
            }
            for (const attachmentId of attachmentIds) repository.linkAttachmentToPrompt(id, attachmentId, ctx.projectId);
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
              createdRow: repository.promptById(id),
            };
          });
          break;
        } catch (error) {
          if (isStorageFull(error) && db.isTransaction !== true && diskRetries < diskPressureDelaysMs.length) {
            await diskPressureSleep(diskPressureDelaysMs[diskRetries]);
            diskRetries += 1;
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      if (isStorageFull(error)) {
        const retryInfo = db.isTransaction === true ? null : {
          attempts: diskRetries + 1,
          retries: diskRetries,
          delaysMs: diskPressureDelaysMs.slice(0, diskRetries),
          maxRetries: diskPressureDelaysMs.length,
          exhausted: true,
          escalated: true,
        };
        return ok({
          error: 'the local database is full; free disk space and retry this prompt',
          code: 'storage/full',
          ...(retryInfo ? { retry: retryInfo } : {}),
        }, 507);
      }
      // A concurrent commandId winner is detected by the UNIQUE index; the
      // transaction rollout above already discarded this request's rows.
      if (commandId && /UNIQUE constraint failed/i.test(String(error.message))) {
        const existing = repository.promptByCommandId(body.projectId, commandId);
        if (existing && existing.prompt_text !== body.promptText) {
          return ok({
            error: 'idempotency key was already used with a different prompt',
            code: 'queue/command-conflict',
          }, 409);
        }
        if (existing && existing.prompt_text === body.promptText) {
          const existingTools = readToolSelection(promptMeta(existing));
          const existingSelection = existingTools.present ? existingTools.selection : null;
          if ((existingTools.present && !existingTools.selection) || !toolSelectionsEqual(existingSelection, toolSelection)) {
            return ok({ error: 'idempotency key was already used with a different tool selection', code: 'tools/idempotency-conflict' }, 409);
          }
          return ok({ id: existing.id, position: existing.position, projectId: existing.project_id, conversationId: existing.conversation_id, backlogId: existing.backlog_id, mode: existing.mode, idempotent: true, queuePosition: promptQueuePositions(existing.project_id).get(existing.id) ?? null, toolSelection: existingSelection, ...promptGoalFields(existing) }, 200);
        }
      }
      throw error;
    }
    scheduler.kick();
    return ok({ id, position, queuePosition: created.queuePosition, status: created.createdRow?.status ?? initialStatus, projectId: ctx.projectId, conversationId, backlogId, executionId: ctx.executionId, contextHash: ctx.contextHash, mode: ctx.mode, permissionMode, requestedModelId, approvalRequired: Boolean(manualApprovalRequired), proposalId: proposal?.id ?? null, toolSelection: toolSelection ?? null,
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
  };

  // -------------------------------------------------------------------------
  // GET /api/v1/prompts — paginated prompt list with authz-filtered counts.
  // -------------------------------------------------------------------------
  const listPrompts = ({ projectId, rawLimit, rawOffset, rawOrder, includeDeleted, authContext }) => {
    if (!projectId) return ok({ error: 'projectId query parameter is required' }, 400);
    if (!repository.projectExists(projectId)) return ok({ error: 'project not found' }, 404);
    const limit = rawLimit === undefined || rawLimit === '' ? 200 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return ok({ error: 'limit must be an integer between 1 and 500' }, 400);
    const offset = rawOffset === undefined || rawOffset === '' ? 0 : Number(rawOffset);
    if (!Number.isSafeInteger(offset) || offset < 0) return ok({ error: 'offset must be a non-negative integer' }, 400);
    const order = rawOrder === undefined || rawOrder === '' ? 'asc' : String(rawOrder).toLowerCase();
    if (order !== 'asc' && order !== 'desc') return ok({ error: 'order must be asc or desc' }, 400);
    const includeDeletedFlag = ['1', 'true'].includes(String(includeDeleted ?? '').toLowerCase());
    const accessiblePromptIds = authContext ? authzAccessibleIds(authContext, 'prompt', 'read') : null;
    const listing = repository.listPromptRuns({
      projectId, includeDeleted: includeDeletedFlag, accessiblePromptIds, limit, offset,
    });
    const rows = listing.rows;
    if (order === 'asc') rows.reverse();
    const queuePositions = promptQueuePositions(projectId);
    const hasMore = offset + rows.length < listing.total;
    const goalCache = new Map();
    const runs = rows.map((r) => {
      const meta = promptMeta(r);
      const waitingForDispatch = ['queued', 'waiting'].includes(r.status) && !meta.tombstone;
      return {
        ...r, steps: JSON.parse(r.steps_json || '[]'),
        output_html: r.output_text
          ? (() => { try { return renderMarkdownSafe(r.output_text); } catch { return null; } })()
          : null,
        attachments: repository.attachmentsForPrompt(r.id, projectId),
        queuePosition: queuePositions.get(r.id) ?? null,
        ...promptGoalFields(r, goalCache),
        toolSelection: queue.promptToolSelectionView(r),
        blockedReasons: waitingForDispatch ? queue.promptDispatchBlockers(r) : [],
        tombstoned: Boolean(meta.tombstone),
        tombstone: meta.tombstone ?? null,
      };
    });
    return ok({
      projectId, runs, queued: listing.queued, waiting: listing.waiting, running: listing.running,
      total: listing.total, limit, offset, order, hasMore,
      nextOffset: hasMore ? offset + rows.length : null, includeDeleted: includeDeletedFlag,
    });
  };

  // -------------------------------------------------------------------------
  // GET /api/v1/prompts/:id — single decorated run.
  // -------------------------------------------------------------------------
  const getPrompt = ({ promptId, projectId }) => {
    const row = repository.promptById(promptId);
    if (!row || (projectId && row.project_id !== projectId)) return ok({ error: 'prompt not found in the explicit project' }, 404);
    const meta = promptMeta(row);
    return ok({
      ...row, steps: JSON.parse(row.steps_json || '[]'),
      attachments: repository.attachmentsForPrompt(row.id, row.project_id),
      queuePosition: promptQueuePositions(row.project_id).get(row.id) ?? null,
      ...promptGoalFields(row),
      toolSelection: queue.promptToolSelectionView(row),
      blockedReasons: ['queued', 'waiting'].includes(row.status) && !meta.tombstone ? queue.promptDispatchBlockers(row) : [],
      tombstoned: Boolean(meta.tombstone), tombstone: meta.tombstone ?? null,
    });
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts/:id/cancel
  // -------------------------------------------------------------------------
  const cancelPrompt = ({ promptId, body }) => {
    const run = repository.promptById(promptId);
    if (!run) return ok({ error: 'not found' }, 404);
    if (body.projectId && run.project_id !== body.projectId) return ok({ error: 'not found' }, 404);
    const result = scheduler.cancel(run.id, body.reason ?? 'cancelled by owner');
    if (!result.changed) return ok({ error: `cannot cancel a run in status ${result.status}`, status: result.status }, 409);
    pushStep(run.id, 'Cancellation', result.cancelling ? 'cancellation requested; stopping in-flight work' : 'cancelled');
    if (result.cancelling) return ok({ cancelling: run.id, status: 'cancelling' }, 202);
    if (run.work_item_id) moveWorkItem(run.id, run.work_item_id, 'cancelled', result.status === 'waiting' ? 'Cancelled while waiting' : 'Cancelled while queued');
    return ok({ cancelled: run.id, status: 'cancelled' });
  };

  // -------------------------------------------------------------------------
  // PATCH /api/v1/prompts/:id — prompt revision edit (existing service).
  // -------------------------------------------------------------------------
  const editPrompt = ({ promptId, projectId, body }) => {
    const result = promptRevisions.edit(promptId, {
      projectId, promptText: body.promptText, title: body.title,
      changedBy: body.changedBy ?? bootstrap.owner.id, conversationId: body.conversationId ?? null,
    });
    if (result.followUp) scheduler.kick();
    return ok(result, result.followUp ? 201 : 200);
  };
  const listPromptRevisions = ({ promptId, projectId }) => ok({
    revisions: promptRevisions.revisions(promptId, { projectId }),
  });

  // -------------------------------------------------------------------------
  // PATCH /api/v1/prompts/:id/backlog — move a prompt to another backlog.
  // -------------------------------------------------------------------------
  const movePromptToBacklog = ({ promptId, projectId, body }) => {
    const prompt = repository.promptScopeById(promptId);
    if (!prompt || prompt.project_id !== projectId) return ok({ error: 'prompt not found in the explicit project' }, 404);
    return ok(backlogs.movePrompt(prompt.id, body.backlogId));
  };

  // -------------------------------------------------------------------------
  // PATCH /api/v1/prompts/:id/priority
  // -------------------------------------------------------------------------
  const setPromptPriority = ({ promptId, projectId, priority }) => {
    if (!['low', 'medium', 'high', 'critical'].includes(priority)) return ok({ error: 'priority must be low, medium, high or critical' }, 400);
    const row = repository.promptScopeById(promptId);
    if (!row || row.project_id !== projectId) return ok({ error: 'prompt not found in the explicit project' }, 404);
    repository.setPromptPriority(row.id, priority, new Date().toISOString());
    return ok({ id: row.id, priority });
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts/:id/release — backlog-waiting/blocked -> queued.
  // -------------------------------------------------------------------------
  const releasePrompt = ({ promptId, projectId, force }) => {
    const row = repository.promptByIdInProject(promptId, projectId);
    if (!row) return ok({ error: 'prompt not found in the explicit project' }, 404);
    if (!['waiting', 'blocked'].includes(row.status) && !(row.status === 'queued' && force === true)) {
      return ok({ error: `prompt in status ${row.status} cannot be released; only backlog-waiting/blocked work can be released` }, 409);
    }
    if (queueTombstonePresent(row)) return ok({ error: 'a tombstoned prompt cannot be released; restore it first', code: 'queue/deleted' }, 409);
    const releaseBlockers = promptHoldBlockers({ ...row, status: 'queued' });
    if (releaseBlockers.length) return ok({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: releaseBlockers }, 409);
    const at = new Date().toISOString();
    repository.releasePrompt(row.id, at);
    pushStep(row.id, 'Released', 'backlog entry released to the authoritative scheduler');
    scheduler.kick();
    return ok({ id: row.id, status: 'queued' });
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts/:id/pause — queued -> waiting (held outside claim).
  // -------------------------------------------------------------------------
  const pausePrompt = ({ promptId, projectId }) => {
    const row = repository.promptByIdInProject(promptId, projectId);
    if (!row) return ok({ error: 'prompt not found in the explicit project' }, 404);
    if (row.status !== 'queued') return ok({ error: `pause is currently supported for queued work only (status ${row.status}); running work can be stopped cooperatively` }, 409);
    repository.pausePrompt(row.id, new Date().toISOString());
    pushStep(row.id, 'Paused', 'queued prompt paused (held outside scheduler claim)');
    return ok({ id: row.id, status: 'waiting' });
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts/:id/retry
  // -------------------------------------------------------------------------
  const retryPrompt = ({ promptId, projectId }) => {
    const row = repository.promptByIdInProject(promptId, projectId);
    if (!row) return ok({ error: 'prompt not found in the explicit project' }, 404);
    if (!['failed', 'blocked', 'cancelled', 'waiting'].includes(row.status)) return ok({ error: `prompt in status ${row.status} cannot be retried` }, 409);
    if (queueTombstonePresent(row)) return ok({ error: 'a tombstoned prompt cannot be retried; restore it first', code: 'queue/deleted' }, 409);
    const archivedRetry = archivedDestinationResult(row);
    if (archivedRetry) return archivedRetry;
    const retryBlockers = promptHoldBlockers({ ...row, status: 'queued', cancel_requested: 0 });
    if (retryBlockers.length) return ok({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: retryBlockers }, 409);
    repository.retryPrompt(row.id, new Date().toISOString());
    pushStep(row.id, 'Retry', 'owner requested a retry through the authoritative queue');
    scheduler.kick();
    return ok({ id: row.id, status: 'queued' });
  };

  // -------------------------------------------------------------------------
  // PATCH /api/v1/prompts/:id/queue — in-place edit with expectedRevision.
  // -------------------------------------------------------------------------
  const editQueuePrompt = ({ promptId, projectId, body, commandId, ownerId }) => {
    if (body.expectedRevision === undefined || body.expectedRevision === null) {
      return ok({ error: 'expectedRevision is required for a queue edit', code: 'queue/revision-required' }, 400);
    }
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      return ok({ error: 'expectedRevision must be a positive integer', code: 'queue/revision-invalid' }, 400);
    }
    const hasText = body.promptText !== undefined;
    const hasTitle = body.title !== undefined;
    if (!hasText && !hasTitle) return ok({ error: 'promptText or title is required', code: 'queue/no-changes' }, 400);
    if (hasText && (typeof body.promptText !== 'string' || !body.promptText.trim() || body.promptText.length > 20000)) {
      return ok({ error: 'promptText must be a non-empty string of at most 20000 characters' }, 400);
    }
    if (hasTitle && body.title !== null && (typeof body.title !== 'string' || body.title.length > 240)) {
      return ok({ error: 'title must be a string of at most 240 characters or null' }, 400);
    }
    const nextTitleInput = hasTitle ? (body.title === null ? null : (String(body.title).trim() || null)) : undefined;
    const fingerprint = queueCommandFingerprint('queue.edit', promptId, projectId, {
      expectedRevision, promptText: hasText ? body.promptText : null, titleProvided: hasTitle, title: hasTitle ? nextTitleInput : null,
    });
    const expectedCommand = { kind: 'queue.edit', promptId, projectId, fingerprint };
    const replay = queueCommandReplay(commandId, expectedCommand);
    if (replay) return { replay };
    const result = immediateTransaction(() => {
      const row = repository.promptByIdInProject(promptId, projectId);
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
        repository.insertPromptRevision({
          id: `prr_${randomUUID().slice(0, 12)}`, promptId: row.id, version: currentRevision,
          title: row.title ?? null, promptText: row.prompt_text, changedBy: ownerId, createdAt: queueNowIso(),
        });
        const changed = repository.updatePromptQueueEdit(row.id, nextText, nextTitle, queueNowIso(), currentRevision);
        if (changed !== 1) queueFail(409, 'queue/revision-conflict', 'prompt changed while it was being edited', { currentRevision });
        pushStep(row.id, 'Queue edit', `edited in place at revision ${currentRevision} → ${currentRevision + 1}`);
      }
      const fresh = repository.promptById(row.id);
      const out = {
        changed: !unchanged, promptId, version: Number(fresh.version), expectedRevision, status: fresh.status,
        prompt: { id: fresh.id, promptText: fresh.prompt_text, title: fresh.title, status: fresh.status, version: Number(fresh.version), updatedAt: fresh.updated_at },
        queuePosition: promptQueuePositions(projectId).get(promptId) ?? null, counts: queueCounts(projectId),
      };
      if (commandId) queueCommandWrite(commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
      return out;
    });
    return ok(result, 200);
  };

  // -------------------------------------------------------------------------
  // DELETE /api/v1/prompts/:id/queue (+ POST …/queue/delete alias) — tombstone.
  // -------------------------------------------------------------------------
  const deleteQueuePrompt = ({ promptId, projectId, body, commandId, ownerId, queryReason }) => {
    if (body.expectedRevision === undefined || body.expectedRevision === null) {
      return ok({ error: 'expectedRevision is required for a queue delete', code: 'queue/revision-required' }, 400);
    }
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      return ok({ error: 'expectedRevision must be a positive integer', code: 'queue/revision-invalid' }, 400);
    }
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : (typeof queryReason === 'string' ? queryReason.slice(0, 500) : null);
    const fingerprint = queueCommandFingerprint('queue.delete', promptId, projectId, { expectedRevision, reason });
    const expectedCommand = { kind: 'queue.delete', promptId, projectId, fingerprint };
    const replay = queueCommandReplay(commandId, expectedCommand);
    if (replay) return { replay };
    const result = immediateTransaction(() => {
      const row = repository.promptByIdInProject(promptId, projectId);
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
        id: `qt_${randomBytes(9).toString('hex')}`, deletedAt: at, deletedBy: ownerId,
        priorStatus: row.status, priorPriority: row.priority, priorPosition: row.position,
        priorScheduledFor: row.scheduled_for ?? null, priorVersion: currentRevision,
        // Derive the Undo deadline from the same timestamp as deletedAt so the
        // window is exactly QUEUE_UNDO_WINDOW_MS (a second clock read can tick
        // over by 1 ms and make expiresAt - deletedAt 60001/59999).
        expiresAt: new Date(Date.parse(at) + QUEUE_UNDO_WINDOW_MS).toISOString(), reason,
      };
      meta.tombstone = tombstone;
      const changed = repository.tombstonePrompt(row.id, promptMetaJson(meta), at, currentRevision);
      if (changed !== 1) queueFail(409, 'queue/revision-conflict', 'prompt changed while it was being deleted', { currentRevision });
      pushStep(row.id, 'Removed from queue', `tombstone ${tombstone.id} · undo before ${tombstone.expiresAt}`);
      const fresh = repository.promptById(row.id);
      const out = {
        deleted: true, promptId, version: Number(fresh.version), expectedRevision,
        tombstone: { id: tombstone.id, expiresAt: tombstone.expiresAt, deletedAt: tombstone.deletedAt, priorStatus: tombstone.priorStatus, priorPriority: tombstone.priorPriority, priorPosition: tombstone.priorPosition },
        undoToken: tombstone.id, undoWindowMs: QUEUE_UNDO_WINDOW_MS,
        counts: queueCounts(projectId), remainingOrder: [...promptQueuePositions(projectId).keys()],
      };
      if (commandId) queueCommandWrite(commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
      return out;
    });
    return ok(result, 200);
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts/:id/queue/restore — short-window Undo.
  // -------------------------------------------------------------------------
  const restoreQueuePrompt = ({ promptId, projectId, body, commandId, queryUndoToken }) => {
    const undoToken = body.undoToken ?? body.tombstoneId ?? queryUndoToken ?? null;
    const fingerprint = queueCommandFingerprint('queue.restore', promptId, projectId, { undoToken: undoToken ?? null });
    const expectedCommand = { kind: 'queue.restore', promptId, projectId, fingerprint };
    const replay = queueCommandReplay(commandId, expectedCommand);
    if (replay) return { replay };
    const result = immediateTransaction(() => {
      const row = repository.promptByIdInProject(promptId, projectId);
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
      const changed = repository.restoreTombstonedPrompt(row.id, restoredStatus, promptMetaJson(meta), at, Number(row.version ?? 1));
      if (changed !== 1) queueFail(409, 'queue/undo-invalid', 'prompt changed while it was being restored');
      pushStep(row.id, 'Queue delete undone', restoredStatus === 'waiting' ? `restored to waiting (held: ${blockers.map((blocker) => blocker.code).join(', ')})` : 'restored to the scheduler queue');
      const fresh = repository.promptById(row.id);
      const out = {
        restored: true, promptId, status: restoredStatus, priorStatus, version: Number(fresh.version),
        held: restoredStatus === 'waiting' && priorStatus === 'queued', blockedReasons: blockers,
        queuePosition: promptQueuePositions(projectId).get(promptId) ?? null,
        counts: queueCounts(projectId), remainingOrder: [...promptQueuePositions(projectId).keys()],
      };
      if (commandId) queueCommandWrite(commandId, { ...expectedCommand, status: 200, result: out, createdAt: queueNowIso() });
      return out;
    });
    if (result.status === 'queued') scheduler.kick();
    return ok(result, 200);
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts/:id/send-now — real claim ahead of waiting work.
  // onBusy chooses block | next | parallel | replace.
  // -------------------------------------------------------------------------
  const sendNowPrompt = async ({ promptId, projectId, body, commandId }) => {
    const onBusy = body.onBusy ?? 'block';
    if (!['block', 'next', 'parallel', 'replace'].includes(onBusy)) {
      return ok({ error: 'onBusy must be block, next, parallel or replace', code: 'queue/invalid-on-busy' }, 400);
    }
    let expectedRevision = null;
    if (body.expectedRevision !== undefined && body.expectedRevision !== null) {
      expectedRevision = Number(body.expectedRevision);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) return ok({ error: 'expectedRevision must be a positive integer' }, 400);
    }
    const fingerprint = queueCommandFingerprint('queue.send-now', promptId, projectId, { onBusy, expectedRevision });
    const expectedCommand = { kind: 'queue.send-now', promptId, projectId, fingerprint };
    const finish = (status, result) => {
      if (commandId) queueCommandWrite(commandId, { ...expectedCommand, status, result, createdAt: queueNowIso() });
      return ok(result, status);
    };
    const replay = queueCommandReplay(commandId, expectedCommand);
    if (replay) return { replay };
    const readRow = () => repository.promptByIdInProject(promptId, projectId);
    let row = readRow();
    if (!row) return ok({ error: 'prompt not found in the explicit project' }, 404);
    if (row.status === 'running' || row.lease_owner) {
      return ok({ error: 'prompt is claimed/running; send-now never mutates a running prompt', code: 'queue/claimed', status: row.status }, 409);
    }
    if (promptMeta(row).tombstone) return ok({ error: 'prompt was deleted from the queue; Undo it before sending', code: 'queue/deleted' }, 409);
    if (!['queued', 'waiting'].includes(row.status)) {
      return ok({ error: `prompt in status ${row.status} cannot be sent now`, code: 'queue/invalid-state', status: row.status }, 409);
    }
    const archivedSendNow = archivedDestinationResult(row);
    if (archivedSendNow) return archivedSendNow;
    if (expectedRevision != null && Number(row.version ?? 1) !== expectedRevision) {
      return ok({ error: `prompt revision changed to ${Number(row.version ?? 1)}`, code: 'queue/revision-conflict', currentRevision: Number(row.version ?? 1), expectedRevision }, 409);
    }
    if (!(scheduler.started && !scheduler.stopping)) {
      return ok({ error: 'the durable prompt scheduler is not running; send-now cannot claim work', code: 'queue/scheduler-not-running', reasons: [{ code: 'scheduler_not_running', message: 'the scheduler is stopped' }] }, 409);
    }
    const blockers = queue.promptDispatchBlockers(row);
    if (blockers.length) return ok({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: blockers }, 409);
    const lane = queueLaneStatus(projectId);
    if (!lane.globalBusy && !lane.projectBusy) {
      const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
      const attempt = attemptImmediateClaim(target);
      if (attempt.claimed) {
        return finish(200, {
          action: 'claimed', sent: true, promptId, status: 'running', leaseOwner: scheduler.ownerId,
          queuePosition: null, counts: queueCounts(projectId),
          remainingOrder: [...promptQueuePositions(projectId).keys()],
        });
      }
      return ok(claimNotAcquiredConflict(readRow() ?? row, { status: attempt.reason ?? null }), 409);
    }
    if (onBusy === 'block') {
      return ok({
        error: 'the execution lane is busy', code: 'queue/lane-busy', reasons: laneBusyReasons(lane),
        options: ['next', 'parallel', 'replace'],
        lane: { effectiveConcurrency: lane.effectiveConcurrency, perProjectConcurrency: lane.perProjectConcurrency, globalActive: lane.globalActive, projectRunningIds: lane.projectRunningIds },
      }, 409);
    }
    if (onBusy === 'next') {
      const meta = promptMeta(row);
      meta.sendNowNext = { commandId: commandId ?? null, at: queueNowIso(), projectId, waitingFor: lane.projectRunningIds };
      repository.setPromptMetadata(row.id, promptMetaJson(meta), queueNowIso());
      pushStep(row.id, 'Send now queued', `will be claimed next when the lane frees${lane.projectRunningIds.length ? ` (waiting for ${lane.projectRunningIds.join(', ')})` : ''}`);
      armRunNextWatcher(promptId, projectId);
      return finish(202, {
        action: 'run_next_pending', accepted: true, promptId, status: row.status,
        queuePosition: promptQueuePositions(projectId).get(promptId) ?? null,
        waitingFor: lane.projectRunningIds, counts: queueCounts(projectId),
      });
    }
    if (onBusy === 'parallel') {
      if (lane.globalBusy) {
        return ok({ error: 'no global scheduler slot is free for a parallel fork', code: 'queue/lane-busy', reasons: laneBusyReasons(lane), options: ['next', 'replace'] }, 409);
      }
      if (row.permission_mode === 'manual' && ['execute', 'autonomous'].includes(row.mode)) {
        return ok({ error: 'one-shot manual approval cannot be forked in parallel; use replace or next', code: 'queue/manual-approval-single-use', reasons: [{ code: 'manual_approval_single_use', message: 'manual approval is one-shot and cannot be shared by two runs' }] }, 409);
      }
      const fork = createAndClaimParallelFork(row, { commandId });
      if (!fork.ok) return ok({ error: fork.error, code: fork.code, forkPromptId: fork.forkPromptId, reasons: fork.reasons ?? [] }, 409);
      return finish(200, {
        action: 'parallel_fork', sent: true, promptId, status: 'running',
        forkPromptId: fork.forkPromptId, fork: fork.fork,
        originalPromptId: promptId, originalPromptStatus: readRow()?.status ?? null,
        counts: queueCounts(projectId), remainingOrder: [...promptQueuePositions(projectId).keys()],
      });
    }
    if (onBusy === 'replace') {
      if (!lane.projectRunningIds.length) {
        return ok({ error: 'no running prompt in this project to replace; the global lane is busy with other projects', code: 'queue/lane-busy', reasons: laneBusyReasons(lane), options: ['next', 'block'] }, 409);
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
              const current = repository.promptStatus(currentId);
              if (!current || current.status !== 'running') { acknowledged = true; break; }
              await queueSleep(10);
            }
          }
          if (acknowledged) {
            const afterCancel = repository.promptStatus(currentId);
            acknowledged = !afterCancel || afterCancel.status !== 'running';
          }
        }
      } else if (cancelResult.found) {
        const current = repository.promptStatus(currentId);
        acknowledged = !current || current.status !== 'running';
      }
      if (!acknowledged) {
        return ok({
          error: 'the current run did not acknowledge cancellation in time; the selected prompt was not sent',
          code: 'queue/cancel-not-acknowledged', currentPromptId: currentId,
          currentStatus: repository.promptStatus(currentId)?.status ?? null,
          timeoutMs: QUEUE_CANCEL_ACK_TIMEOUT_MS,
        }, 409);
      }
      row = readRow();
      if (!row) return ok({ error: 'prompt not found after cancelling the current run' }, 404);
      if (row.status === 'running') {
        if (row.lease_owner === scheduler.ownerId) {
          attributeReplacementWinner(currentId, promptId);
          return finish(200, {
            action: 'claimed', replacedPromptId: currentId, sent: true, promptId, status: 'running',
            counts: queueCounts(projectId), remainingOrder: [...promptQueuePositions(projectId).keys()],
          });
        }
        return ok({ error: 'prompt is already running', code: 'queue/claimed' }, 409);
      }
      if (!['queued', 'waiting'].includes(row.status)) {
        return ok({ error: `prompt in status ${row.status} cannot be sent now`, code: 'queue/invalid-state' }, 409);
      }
      const postCancelBlockers = queue.promptDispatchBlockers(row);
      if (postCancelBlockers.length) return ok({ error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: postCancelBlockers, replacedPromptId: currentId }, 409);
      const afterLane = queueLaneStatus(projectId);
      if (afterLane.globalBusy || afterLane.projectBusy) {
        return ok({ error: 'the lane became busy again before the selected prompt could be claimed', code: 'queue/lane-busy', reasons: [...laneBusyReasons(afterLane), { code: 'cancel_acknowledged', message: `prompt ${currentId} was cancelled` }], replacedPromptId: currentId }, 409);
      }
      const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
      const attempt = attemptImmediateClaim(target);
      if (attempt.claimed) {
        attributeReplacementWinner(currentId, promptId);
        return finish(200, {
          action: 'replaced_and_claimed', replacedPromptId: currentId, sent: true, promptId, status: 'running',
          counts: queueCounts(projectId), remainingOrder: [...promptQueuePositions(projectId).keys()],
        });
      }
      return ok(claimNotAcquiredConflict(readRow() ?? row, {
        replacedPromptId: currentId,
        status: attempt.reason ?? null,
        error: 'the scheduler did not claim the selected prompt after cancellation',
      }), 409);
    }
    return ok({ error: 'unsupported onBusy mode', code: 'queue/invalid-on-busy' }, 400);
  };

  // -------------------------------------------------------------------------
  // GET /api/v1/prompts/:id/progress, …/events — existing ProgressService.
  // -------------------------------------------------------------------------
  const promptProgress = ({ promptId, projectId }) => {
    const prompt = repository.promptProgressHeader(promptId);
    if (!prompt || (projectId && prompt.project_id !== projectId)) return ok({ error: 'prompt not found in the explicit project' }, 404);
    return ok({ title: prompt.title?.trim() || prompt.prompt_text.trim().slice(0, 100), promptText: prompt.prompt_text, ...progress.summary(prompt.id, { projectId: prompt.project_id }) });
  };
  const promptEvents = ({ promptId, projectId }) => {
    const prompt = repository.promptScopeById(promptId);
    if (!prompt || (projectId && prompt.project_id !== projectId)) return ok({ error: 'prompt not found in the explicit project' }, 404);
    return ok({ events: progress.events(prompt.id, { projectId: prompt.project_id }) });
  };

  // -------------------------------------------------------------------------
  // POST /api/v1/prompts/:id/criteria and …/requirements — existing services.
  // -------------------------------------------------------------------------
  const addPromptCriteria = ({ promptId, body }) => {
    if (!body.projectId) return ok({ error: 'projectId is required' }, 400);
    return ok({ criteria: progress.addCriteria(promptId, { projectId: body.projectId, criteria: body.criteria }) }, 201);
  };
  const addPromptRequirements = ({ promptId, body }) => {
    if (!body.projectId) return ok({ error: 'projectId is required' }, 400);
    return ok({ requirements: traceability.addRequirements(promptId, { projectId: body.projectId, requirements: body.requirements }) }, 201);
  };
  const promptTraceability = ({ promptId, projectId }) => {
    if (projectId && !repository.projectExists(projectId)) return ok({ error: 'project not found' }, 404);
    return ok({ promptId, ...traceability.matrix({ projectId, promptId }) });
  };

  return {
    createPrompt, listPrompts, getPrompt, cancelPrompt, editPrompt, listPromptRevisions, movePromptToBacklog,
    setPromptPriority, releasePrompt, pausePrompt, retryPrompt, editQueuePrompt, deleteQueuePrompt,
    restoreQueuePrompt, sendNowPrompt, promptProgress, addPromptCriteria, promptEvents,
    addPromptRequirements, promptTraceability,
  };
}
