// Shall Control Center — Goals use cases (V7.1 P0-01 extraction).
//
// Owns the Goal HTTP use-case orchestration that used to live inline in
// app.js: project/workspace target derivation for create, list authz filtering,
// the GoalService calls plus the queue hold/release side effects every
// lifecycle change performs. GoalService stays the authority for validation,
// transitions, revisions, evidence and audit; this module sequences it.
//
// Contract:
//   createGoalUseCases(env) -> plain use cases; inputs carry actorId explicitly
//   (derived by the HTTP transport from the verified session principal).
//   env.goals                  GoalService instance
//   env.queueFail             queue error factory (QueueError, explicit port)
//   env.workspaceLifecycle    WorkspaceLifecycleService for legacy owner lookup
//   env.getProject(id)        composition-owned project row lookup
//   env.getWorkspace(id)      composition-owned workspace row lookup
//   env.queue                 explicit QueueForGoals port:
//       holdQueuedPromptsForGoal / releaseGoalHeldPrompts
//       holdPromptsForGoalAttach / releasePromptsForGoalDetach
// This module imports no Hono/HTTP code, app.js, route module, or database
// handle; all SQL and transaction ownership stay behind the injected ports.
export function createGoalUseCases(env) {
  const { goals, queueFail, workspaceLifecycle, getProject, getWorkspace, queue } = env;

  const goalCreateTarget = (body, actorId, authConfigured = false) => {
    const projectId = body.projectId;
    const requestedWorkspaceId = body.workspaceId;
    if (projectId != null && projectId !== '') {
      if (typeof projectId !== 'string' || !projectId.trim()) queueFail(400, 'goals/invalid-input', 'projectId must be a non-empty string');
      const project = getProject(projectId);
      if (!project) queueFail(404, 'goals/project-not-found', 'project not found');
      if (requestedWorkspaceId != null && requestedWorkspaceId !== '' && requestedWorkspaceId !== project.workspace_id) {
        queueFail(409, 'goals/workspace-project-mismatch', 'workspaceId does not match the workspace of the named project');
      }
      return { projectId: project.id, workspaceId: project.workspace_id };
    }
    if (requestedWorkspaceId == null || typeof requestedWorkspaceId !== 'string' || !requestedWorkspaceId.trim()) {
      queueFail(400, 'goals/workspace-required', 'projectId or workspaceId is required; no workspace is selected automatically');
    }
    let workspaceId = null;
    if (!authConfigured) {
      try { workspaceId = workspaceLifecycle.get({ ownerId: actorId, workspaceId: requestedWorkspaceId }).id; } catch { workspaceId = null; }
    }
    if (!workspaceId) {
      // In auth mode the w67 gate already authorized this workspace id for the
      // session principal (including an explicit share). The row must exist.
      const workspaceRow = getWorkspace(requestedWorkspaceId);
      workspaceId = workspaceRow?.id ?? null;
    }
    if (!workspaceId) queueFail(404, 'goals/workspace-not-found', 'workspace not found for the bootstrap owner');
    return { projectId: null, workspaceId };
  };

  const listGoals = ({ actorId, workspaceId, projectId, state, ownerUserId, includeArchived, includeDeleted, accessibleGoalIds = null }) => {
    const listed = goals.list({ actorId, workspaceId, projectId, state, ownerUserId, includeArchived, includeDeleted });
    // V6.4 §5: report only goals the session principal may read; total is the
    // filtered count (never the unfiltered service total).
    if (!accessibleGoalIds) return listed;
    const allowedGoalIds = new Set(accessibleGoalIds);
    const items = listed.items.filter((goal) => allowedGoalIds.has(goal.id));
    return { ...listed, items, total: items.length };
  };

  const createGoal = ({ actorId, body, authConfigured = false }) => {
    const target = goalCreateTarget(body, actorId, authConfigured);
    return {
      goal: goals.create({
        actorId, workspaceId: target.workspaceId, projectId: target.projectId ?? undefined,
        missionId: body.missionId, title: body.title, objective: body.objective,
        acceptanceCriteria: body.acceptanceCriteria, scope: body.scope, exclusions: body.exclusions,
        priority: body.priority, deadlineAt: body.deadlineAt, budget: body.budget,
        modelPolicy: body.modelPolicy, approvalPolicy: body.approvalPolicy, dependencies: body.dependencies,
        checkpoints: body.checkpoints, requiredCredentials: body.requiredCredentials, maxRounds: body.maxRounds,
        changeSummary: body.changeSummary,
      }),
    };
  };

  const getGoal = ({ goalId, actorId }) => goals.get({ goalId, actorId });

  const reviseGoal = ({ goalId, actorId, body }) => ({
    goal: goals.revise({
      goalId, actorId, expectedRevision: body.expectedRevision,
      changes: body.changes ?? {}, summary: body.summary ?? body.changeSummary,
    }),
  });

  const activateGoal = ({ goalId, actorId }) => {
    const goal = goals.activate({ goalId, actorId });
    const releasedPromptCount = queue.releaseGoalHeldPrompts(goal.id);
    return { goal, releasedPromptCount };
  };

  const pauseGoal = ({ goalId, actorId, reason = null }) => {
    const goal = goals.pause({ goalId, actorId, reason: reason ?? null });
    const heldPromptCount = queue.holdQueuedPromptsForGoal(goal.id, 'goal_paused');
    return { goal, heldPromptCount };
  };

  const resumeGoal = ({ goalId, actorId }) => {
    const goal = goals.resume({ goalId, actorId });
    const releasedPromptCount = queue.releaseGoalHeldPrompts(goal.id);
    return { goal, releasedPromptCount };
  };

  const deleteGoal = ({ goalId, actorId, reason = null, hard = false, mode = undefined }) => ({
    goal: goals.delete({ goalId, actorId, reason, hard: hard === true, mode }),
  });

  const restoreGoal = ({ goalId, actorId }) => ({
    goal: goals.restore({ goalId, actorId }),
  });

  const attachGoal = ({ goalId, actorId, promptRunId = null, conversationId = null }) => {
    const attachment = goals.attach({ goalId, actorId, promptRunId, conversationId });
    // A newly attached, already-queued prompt is held immediately when the
    // goal cannot dispatch yet (paused/draft/approval/model policy).
    const heldPromptIds = queue.holdPromptsForGoalAttach({ promptRunId, conversationId });
    return {
      attachment, duplicate: Boolean(attachment.duplicate), heldPromptIds,
      goal: goals.get({ goalId, actorId }),
    };
  };

  const detachGoal = ({ goalId, actorId, body }) => {
    const detached = goals.detach({
      goalId, actorId, attachmentId: body.attachmentId ?? null,
      promptRunId: body.promptRunId ?? null, conversationId: body.conversationId ?? null,
      reason: body.reason ?? null,
    });
    const releasedPromptCount = queue.releasePromptsForGoalDetach({
      goalId, detached, conversationId: body.conversationId ?? null,
    });
    return { detached, releasedPromptCount, goal: goals.get({ goalId, actorId }) };
  };

  const addEvidence = ({ goalId, actorId, body }) => {
    const evidence = goals.addEvidence({
      goalId, actorId, criterionId: body.criterionId ?? null, kind: body.kind,
      title: body.title, locator: body.locator, summary: body.summary, digest: body.digest,
    });
    return { evidence, goal: goals.get({ goalId, actorId }) };
  };

  const verifyCriterion = ({ goalId, actorId, body }) => ({
    goal: goals.verifyCriterion({
      goalId, actorId, criterionId: body.criterionId,
      evidenceId: body.evidenceId, verdict: body.verdict ?? 'verified', note: body.note ?? null,
    }),
  });

  const goalProgress = ({ goalId, actorId }) => {
    const view = goals.get({ goalId, actorId });
    const proof = goals.proof({ goalId, actorId });
    return {
      goalId: view.id, state: view.state, isDone: view.isDone, progress: view.progress,
      acceptanceCriteria: view.acceptanceCriteria, checkpoints: view.checkpoints,
      roundGuard: view.roundGuard, dispatch: view.dispatch, revision: view.revision, proof,
    };
  };

  // Like pause/resume: every state that can no longer dispatch immediately moves
  // attached queued prompts to waiting (goalHold), and returning to Active
  // releases prompts whose hold is now clean again. GoalService stays the
  // authority: these side effects never bypass its preflight or audit trail.
  const goalAfterStateChange = (goal) => {
    if (goal.state === 'active') return { releasedPromptCount: queue.releaseGoalHeldPrompts(goal.id) };
    return { heldPromptCount: queue.holdQueuedPromptsForGoal(goal.id, `goal_${goal.state}`) };
  };

  const transitionGoal = ({ goalId, actorId, body }) => {
    const goal = goals.transition({ goalId, actorId, to: body.to, reason: body.reason ?? null });
    return { goal, ...goalAfterStateChange(goal) };
  };

  const completeGoal = ({ goalId, actorId, body }) => {
    // `note` is the owner's explicit completion rationale: GoalService stores
    // it as the state reason and in the append-only completed event.
    const goal = goals.complete({ goalId, actorId, note: body.note ?? body.rationale ?? null });
    return { goal, ...goalAfterStateChange(goal) };
  };

  const archiveGoal = ({ goalId, actorId, body }) => {
    const goal = goals.archive({ goalId, actorId, reason: body.reason ?? null });
    return { goal, ...goalAfterStateChange(goal) };
  };

  const historyGoal = ({ goalId, actorId }) => goals.history({ goalId, actorId });

  const integrityGoal = ({ goalId, actorId }) => goals.verifyIntegrity({ goalId, actorId });

  const meetCheckpoint = ({ goalId, actorId, body }) => ({
    goal: goals.meetCheckpoint({
      goalId, actorId, checkpointId: body.checkpointId,
      evidenceId: body.evidenceId ?? null, note: body.note ?? null,
    }),
  });

  const approveGoal = ({ goalId, actorId, body }) => ({
    goal: goals.approve({
      goalId, actorId, scope: body.scope,
      decision: body.decision ?? 'approved', note: body.note ?? null,
    }),
  });

  return {
    goalCreateTarget, listGoals, createGoal, getGoal, reviseGoal, activateGoal, pauseGoal,
    resumeGoal, deleteGoal, restoreGoal, attachGoal, detachGoal, addEvidence, verifyCriterion,
    goalProgress, goalAfterStateChange, transitionGoal, completeGoal, archiveGoal,
    historyGoal, integrityGoal, meetCheckpoint, approveGoal,
  };
}
