// Shall Control Center — prompt queue use cases (V7.1 P0-01 extraction, V7.1
// P0-02 SQL split).
//
// Domain orchestration for the prompt queue boundary: queue/Goal dispatch
// blockers, goal-driven hold/release, the command-idempotency ledger, send-now
// ordering groom and live queue positions. The module has NO Hono/HTTP imports,
// never sees a request context and contains NO SQL: every entry point receives
// plain rows/ids/values, and all statements live in promptQueueRepository.js.
//
// Contract:
//   createPromptQueueUseCases(env) -> plain functions bound to the composition
//   root's live dependencies. env: repository (promptQueueRepository.js), db
//   (only forwarded to injected execution-context helpers), goals, GoalError,
//   scheduler, bootstrap, readToolSelection, pickConversationModel,
//   emergencyControl, pushStep, queueUndoWindowMs, queueCancelAckTimeoutMs,
//   createExecutionContext, persistExecutionContext, principalExecutionBasis.
// Dependencies are explicit; this module never imports app.js, a route module,
// a repository module or Hono, and it never reads a request context.
import { createHash, randomUUID } from 'node:crypto';

export function createPromptQueueUseCases(env) {
  const {
    repository, db, goals, GoalError, scheduler, bootstrap, readToolSelection,
    pickConversationModel, emergencyControl, pushStep,
    queueUndoWindowMs, queueCancelAckTimeoutMs,
    createExecutionContext, persistExecutionContext, principalExecutionBasis,
  } = env;

  // V6.5 §3/§4 — inline queue + Goal dispatch guard helpers.
  // V6.4 A09: the actor is the verified session principal when auth is
  // configured, else the legacy server-bound bootstrap owner. Workspace/project
  // come from validated DB rows. No request body field is trusted as identity,
  // ownership, workspace or project scope.
  // -------------------------------------------------------------------------
  const GOAL_ACTOR = bootstrap.owner.id;
  const runActorId = (run) => {
    try {
      const parsed = JSON.parse(run?.context_json ?? 'null');
      if (parsed && typeof parsed.initiatingUserId === 'string' && parsed.initiatingUserId) return parsed.initiatingUserId;
    } catch { /* legacy context */ }
    return GOAL_ACTOR;
  };
  const QUEUE_UNDO_WINDOW_MS = Number.isFinite(queueUndoWindowMs) && queueUndoWindowMs >= 0 ? Math.floor(queueUndoWindowMs) : 60_000;
  const QUEUE_CANCEL_ACK_TIMEOUT_MS = Number.isFinite(queueCancelAckTimeoutMs) && queueCancelAckTimeoutMs > 0 ? Math.floor(queueCancelAckTimeoutMs) : 5_000;
  const QUEUE_COMMAND_PREFIX = 'v65q:';
  const QUEUE_GROOM_TS = '0000-01-01T00:00:00.000Z';
  const queueNowIso = () => new Date().toISOString();
  const queueSleep = (ms) => new Promise((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });
  const parseJsonLoose = (raw, fallback) => { try { const value = JSON.parse(raw == null ? 'null' : raw); return value == null ? fallback : value; } catch { return fallback; } };
  const promptMeta = (row) => { const value = parseJsonLoose(row?.metadata_json, {}); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; };
  const promptMetaJson = (meta) => JSON.stringify(meta);
  // V6.5 local tools — truthful additive view of the persisted per-prompt tool
  // selection. null = legacy prompt with no recorded selection; `invalid:true`
  // = metadata is present but malformed (the worker claim blocks it).
  const promptToolSelectionView = (row) => {
    const read = readToolSelection(promptMeta(row));
    if (!read.present) return null;
    if (!read.selection) return { invalid: true, version: 1, mode: 'invalid', allowedTools: [], restrictions: null };
    return read.selection;
  };
  class QueueError extends Error {
    constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
  }
  const queueFail = (status, code, message, extra = {}) => { throw new QueueError(status, code, message, extra); };
  // Atomic multi-statement queue operation. Never wrap a GoalService call in
  // this helper: the service opens its own BEGIN IMMEDIATE transaction.
  const immediateTransaction = (work) => repository.immediateTransaction(work);
  const queueTombstonePresent = (row) => Boolean(promptMeta(row).tombstone);
  const queueCounts = (projectId) => repository.promptCounts(projectId);
  const dedupeBlockers = (list) => {
    const seen = new Set(); const out = [];
    for (const blocker of list) {
      const key = `${blocker.code}|${blocker.goalId ?? ''}|${blocker.stopId ?? ''}|${JSON.stringify(blocker.dependencyIds ?? blocker.scope ?? '')}`;
      if (seen.has(key)) continue;
      seen.add(key); out.push(blocker);
    }
    return out;
  };
  // A goal attached directly to a prompt, or to the prompt's conversation,
  // governs that prompt. One active attachment per goal is considered.
  const goalAttachmentRowsForPrompt = (run) => {
    if (!run) return [];
    const conversationId = run.conversation_id ?? null;
    const rows = repository.goalAttachmentRowsForPrompt(run.id, conversationId);
    const seen = new Set(); const out = [];
    for (const row of rows) { if (seen.has(row.goal_id)) continue; seen.add(row.goal_id); out.push(row); }
    return out;
  };
  const goalSummariesForRun = (run, cache = new Map()) => {
    const out = [];
    for (const attachment of goalAttachmentRowsForPrompt(run)) {
      let view = cache.get(attachment.goal_id);
      if (view === undefined) {
        try { view = goals.get({ goalId: attachment.goal_id, actorId: runActorId(run) }); } catch { view = null; }
        cache.set(attachment.goal_id, view);
      }
      if (!view) continue;
      out.push({
        id: view.id, title: view.title, state: view.state, stateLabel: view.stateLabel, isDone: view.isDone,
        priority: view.priority, dispatchFrozen: view.dispatchFrozen, progress: view.progress,
        dispatch: view.dispatch, roundGuard: view.roundGuard, attachmentId: attachment.attachment_id,
      });
    }
    return out;
  };
  // Additive Goal fields exposed on every prompt run view.
  const promptGoalFields = (run, cache = new Map()) => {
    const list = goalSummariesForRun(run, cache);
    const primary = list.find((goal) => goal.state !== 'archived' && goal.state !== 'deleted') ?? list[0] ?? null;
    return {
      goals: list,
      goalId: primary?.id ?? null,
      goalTitle: primary?.title ?? null,
      goalState: primary?.state ?? null,
      goalProgress: primary?.progress ?? null,
    };
  };
  const promptModelBinding = (run) => {
    if (run.requested_model_id) {
      const row = repository.modelById(run.requested_model_id);
      if (!row) return { modelId: run.requested_model_id, identifier: null, local: false, usable: false, reason: 'model_not_found' };
      const usable = row.source === 'ollama' && ['qualified', 'active'].includes(row.lifecycle);
      return { modelId: row.id, identifier: row.identifier, local: row.source === 'ollama', usable, reason: usable ? null : 'model_not_active' };
    }
    const capacity = parseJsonLoose(run.capacity_json, null);
    if (capacity && typeof capacity === 'object' && !Array.isArray(capacity)) {
      const identifier = typeof capacity.modelIdentifier === 'string' && capacity.modelIdentifier
        ? capacity.modelIdentifier
        : (typeof capacity.identifier === 'string' && capacity.identifier ? capacity.identifier : null);
      if (identifier) {
        const row = capacity.modelId ? repository.modelById(capacity.modelId) : null;
        const usable = !capacity.modelId || Boolean(row && row.source === 'ollama' && ['qualified', 'active'].includes(row.lifecycle));
        return {
          modelId: capacity.modelId ?? row?.id ?? null, identifier: row?.identifier ?? identifier,
          local: (row?.source ?? 'ollama') === 'ollama', usable, reason: usable ? null : 'model_not_active',
        };
      }
    }
    if (!['execute', 'autonomous'].includes(run.mode)) {
      const pick = pickConversationModel();
      if (pick?.identifier) return { modelId: pick.id, identifier: pick.identifier, local: true, usable: true, reason: null };
    }
    return { modelId: null, identifier: null, local: false, usable: false, reason: 'model_unresolved' };
  };
  const manualApprovalBlockers = (run) => {
    if (run.permission_mode !== 'manual' || !['execute', 'autonomous'].includes(run.mode)) return [];
    if (!run.manual_proposal_id) return [{ code: 'manual_approval_required', message: 'manual approval is required before this run can execute' }];
    const proposal = repository.permissionProposalById(run.manual_proposal_id);
    if (!proposal) return [{ code: 'manual_approval_missing', message: 'the manual approval proposal is missing', proposalId: run.manual_proposal_id }];
    if (proposal.consumed_at) return [{ code: 'manual_approval_consumed', message: 'the one-shot manual approval was already consumed', proposalId: proposal.id }];
    if (proposal.state === 'pending') {
      if (proposal.expires_at && proposal.expires_at <= queueNowIso()) return [{ code: 'manual_approval_expired', message: 'the manual approval proposal expired', proposalId: proposal.id, expiresAt: proposal.expires_at }];
      return [{ code: 'manual_approval_pending', message: 'manual approval is pending owner review', proposalId: proposal.id }];
    }
    if (proposal.state === 'rejected') return [{ code: 'manual_approval_rejected', message: 'the manual approval was rejected', proposalId: proposal.id }];
    if (proposal.state !== 'approved') return [{ code: 'manual_approval_required', message: `manual approval is ${proposal.state}`, proposalId: proposal.id }];
    return [];
  };
  const promptDependencyBlockers = (run) => {
    const list = parseJsonLoose(run.dependencies_json, []);
    if (!Array.isArray(list) || list.length === 0) return [];
    const pending = [];
    for (const dependencyId of list) {
      if (typeof dependencyId !== 'string') { pending.push({ id: String(dependencyId), status: 'invalid' }); continue; }
      const dependency = repository.promptDependency(dependencyId);
      if (!dependency) { pending.push({ id: dependencyId, status: 'missing' }); continue; }
      if (!['completed', 'cancelled'].includes(dependency.status)) pending.push({ id: dependency.id, status: dependency.status });
    }
    if (!pending.length) return [];
    return [{
      code: 'dependency_incomplete',
      message: `waiting on dependent prompts: ${pending.map((p) => `${p.id} (${p.status})`).join(', ')}`,
      dependencies: pending, dependencyIds: pending.map((p) => p.id),
    }];
  };
  // Goal dispatch + model policy only (no prompt-state/dependency checks).
  const goalGateBlockersForRun = (run) => {
    const attachments = goalAttachmentRowsForPrompt(run);
    if (!attachments.length) return [];
    const reasons = [];
    const actorId = runActorId(run);
    const binding = promptModelBinding(run);
    for (const attachment of attachments) {
      let view;
      try { view = goals.get({ goalId: attachment.goal_id, actorId }); }
      catch (error) { reasons.push({ code: 'goal_not_found', goalId: attachment.goal_id, message: error?.message ?? 'goal not found' }); continue; }
      if (!view.dispatch.allowed) {
        for (const reason of view.dispatch.reasons) reasons.push({ ...reason, goalId: view.id, goalTitle: view.title });
      }
      const policy = view.modelPolicy ?? {};
      const restrictsModelName = (policy.allowed?.length ?? 0) > 0 || (policy.denied?.length ?? 0) > 0;
      if (binding.identifier) {
        try {
          const checked = goals.checkModelPolicy({ goalId: view.id, actorId, model: binding.identifier, local: binding.local });
          for (const violation of checked.violations ?? []) reasons.push({ ...violation, goalId: view.id, goalTitle: view.title, model: binding.identifier });
        } catch (error) {
          if (error instanceof GoalError) reasons.push({ code: error.code ?? 'goals/model-policy-error', goalId: view.id, goalTitle: view.title, message: error.message });
          else throw error;
        }
      } else if (restrictsModelName) {
        reasons.push({
          code: 'model_policy_unresolved', goalId: view.id, goalTitle: view.title,
          message: 'the goal model policy constrains the model but this prompt has no bound model; choose an explicit local model',
        });
      }
    }
    return dedupeBlockers(reasons);
  };
  // An active emergency stop's DB trigger rejects a claim with a SQLite error.
  // Report the same freeze up-front as a deterministic dispatch blocker so
  // send-now / run-next / queue reads explain WHY dispatch is frozen instead of
  // surfacing a generic claim-not-acquired result.
  const emergencyDispatchBlockers = (run) => {
    if (!run?.id) return [];
    let check;
    try { check = emergencyControl.checkDispatch({ promptRunId: run.id }); }
    catch { return []; }
    if (check.allowed) return [];
    return check.blockers.map((blocker) => ({
      ...blocker,
      code: 'dispatch_frozen',
      message: `dispatch is frozen by emergency stop ${blocker.stopId} (${blocker.control})`,
    }));
  };
  const promptDispatchBlockers = (run, { inFlight = false } = {}) => {
    if (!run) return [];
    const reasons = [];
    if (!inFlight) {
      if (run.status === 'running' || run.lease_owner) {
        return [{ code: 'prompt_claimed', message: 'prompt is claimed/running; a running prompt is never mutated' }];
      }
      if (queueTombstonePresent(run)) return [{ code: 'prompt_deleted', message: 'prompt was deleted from the queue (tombstoned)' }];
      if (run.cancel_requested) reasons.push({ code: 'cancel_requested', message: 'prompt is flagged for cancellation' });
      const budgetHold = promptMeta(run).v7BudgetHold;
      if (budgetHold && typeof budgetHold === 'object') {
        reasons.push({
          code: typeof budgetHold.code === 'string' ? budgetHold.code : 'budget_blocked',
          message: typeof budgetHold.message === 'string' ? budgetHold.message : 'budget enforcement holds this prompt',
          budgetHold: true, since: budgetHold.at ?? null,
        });
      }
      if (!['queued', 'waiting'].includes(run.status)) {
        reasons.push({ code: 'prompt_not_queued', message: `prompt status ${run.status} cannot be dispatched`, status: run.status });
        return dedupeBlockers(reasons);
      }
    }
    reasons.push(...promptDependencyBlockers(run));
    reasons.push(...manualApprovalBlockers(run));
    const binding = promptModelBinding(run);
    if (run.requested_model_id && !binding.usable) {
      reasons.push({ code: 'model_unavailable', message: `the selected model ${run.requested_model_id} is no longer available or eligible`, modelId: run.requested_model_id });
    }
    reasons.push(...goalGateBlockersForRun(run));
    reasons.push(...emergencyDispatchBlockers(run));
    return dedupeBlockers(reasons);
  };
  // Only goal-driven holding (goal paused / not active / approval / model) and
  // pending manual approval move an already-queued prompt into waiting.
  const promptHoldBlockers = (run) => dedupeBlockers([...manualApprovalBlockers(run), ...goalGateBlockersForRun(run)]);
  const withHoldMetadata = (meta, blockers) => {
    const next = { ...meta };
    const holds = next.goalHold && typeof next.goalHold === 'object' && !Array.isArray(next.goalHold) ? { ...next.goalHold } : {};
    for (const blocker of blockers) {
      if (!blocker.goalId) continue;
      holds[blocker.goalId] = { at: queueNowIso(), code: blocker.code };
    }
    if (Object.keys(holds).length) next.goalHold = holds; else delete next.goalHold;
    next.holdReasons = blockers.map((blocker) => ({ code: blocker.code, message: blocker.message ?? '', goalId: blocker.goalId ?? null }));
    return next;
  };
  const holdMetadataForBlockers = (run, blockers) => {
    const meta = withHoldMetadata(promptMeta(run), blockers);
    repository.setPromptMetadata(run.id, promptMetaJson(meta), queueNowIso());
    return meta;
  };
  const holdQueuedPromptForBlockers = (run, blockers) => {
    if (!run || run.status !== 'queued' || run.lease_owner) return false;
    const meta = holdMetadataForBlockers(run, blockers);
    const changed = repository.holdQueuedPrompt(run.id, promptMetaJson(meta), queueNowIso());
    if (changed !== 1) return false;
    pushStep(run.id, 'Goal hold', blockers.map((blocker) => blocker.code).join(', '));
    return true;
  };
  const holdQueuedPromptsForGoal = (goalId, reasonCode = 'goal_paused') => {
    const rows = repository.queuedPromptsForGoal(goalId);
    let held = 0;
    for (const row of rows) {
      const meta = promptMeta(row);
      const holds = meta.goalHold && typeof meta.goalHold === 'object' && !Array.isArray(meta.goalHold) ? { ...meta.goalHold } : {};
      holds[goalId] = { at: queueNowIso(), code: reasonCode };
      meta.goalHold = holds;
      meta.holdReasons = [{ code: reasonCode, message: `goal ${goalId} is not dispatching`, goalId }];
      const changed = repository.holdQueuedPrompt(row.id, promptMetaJson(meta), queueNowIso());
      if (changed === 1) { held++; pushStep(row.id, 'Goal hold', `${reasonCode} · goal ${goalId}`); }
    }
    return held;
  };
  const releaseGoalHeldPrompts = (goalId) => {
    const candidates = repository.waitingPromptRows()
      .filter((row) => { const holds = promptMeta(row).goalHold; return holds && typeof holds === 'object' && Object.prototype.hasOwnProperty.call(holds, goalId); });
    let released = 0;
    for (const row of candidates) {
      const meta = promptMeta(row);
      const holds = { ...meta.goalHold };
      delete holds[goalId];
      if (Object.keys(holds).length) meta.goalHold = holds; else delete meta.goalHold;
      delete meta.holdReasons;
      const trial = { ...row, status: 'queued', metadata_json: promptMetaJson(meta) };
      const blockers = promptHoldBlockers(trial);
      if (blockers.length) {
        // Another paused goal / pending approval still governs it: stay waiting.
        holdMetadataForBlockers(trial, blockers);
        continue;
      }
      const changed = repository.releaseWaitingPromptToQueued(row.id, promptMetaJson(meta), queueNowIso());
      if (changed === 1) { released++; pushStep(row.id, 'Goal resumed', `goal ${goalId} resumed; prompt returned to the scheduler queue`); }
    }
    if (released) scheduler.kick();
    return released;
  };
  // Delivery-only idempotency ledger for inline queue commands. It lives in the
  // existing workforce_settings KV table (no migration): one row per command.
  const queueCommandRead = (commandId) => {
    const raw = repository.queueCommandValue(QUEUE_COMMAND_PREFIX + commandId);
    if (raw === null || raw === undefined) return null;
    return parseJsonLoose(raw, null);
  };
  const queueCommandWrite = (commandId, record) => {
    repository.writeQueueCommand(QUEUE_COMMAND_PREFIX + commandId, promptMetaJson(record), queueNowIso());
  };
  const queueStableString = (value) => {
    if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value ?? null);
    if (Array.isArray(value)) return `[${value.map(queueStableString).join(',')}]`;
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${queueStableString(value[key])}`).join(',')}}`;
  };
  const queueCommandFingerprint = (kind, promptId, projectId, payload) => createHash('sha256')
    .update(queueStableString({ kind, promptId, projectId, payload })).digest('hex');
  // Returns the stored record for a matching replay or throws a 409 when the
  // same command id was already used for a different request.
  const queueCommandReplay = (commandId, expected) => {
    if (!commandId) return null;
    const record = queueCommandRead(commandId);
    if (!record) return null;
    if (record.kind !== expected.kind || record.promptId !== expected.promptId || record.projectId !== expected.projectId || record.fingerprint !== expected.fingerprint) {
      queueFail(409, 'queue/command-conflict', 'commandId was already used for a different queue operation');
    }
    return record;
  };
  // ---- send-now ordering groom -------------------------------------------------
  // The shared scheduler owns claiming; it exposes no per-id claim API. To make
  // "send now" dispatch THIS run ahead of other waiting work we temporarily
  // groom only the ordering fields the scheduler reads (priority band +
  // created_at sentinel + project fairness epoch), call the real scheduler.tick()
  // synchronously, verify the real claim (status running + this lease owner),
  // and restore the display fields as soon as the claim is observed. A run that
  // was never claimed is restored immediately. This is never priority-only: the
  // response reports only an actually claimed row.
  const restoreGroomedPrompt = (row, { restoreSchedule = false, clearNext = true } = {}) => {
    const meta = promptMeta(row);
    let changed = false;
    if (clearNext && meta.sendNowNext) { delete meta.sendNowNext; changed = true; }
    if (meta.sendNowGroom) {
      const groom = meta.sendNowGroom;
      delete meta.sendNowGroom;
      repository.restoreGroomedPrompt(row.id, {
        createdAt: groom.createdAt ?? row.created_at,
        priority: groom.priority ?? row.priority,
        metadataJson: promptMetaJson(meta),
        scheduledFor: restoreSchedule ? (groom.scheduledFor ?? null) : (row.scheduled_for ?? null),
      });
      return { row: repository.promptById(row.id), changed: true };
    }
    if (changed) repository.setPromptMetadataOnly(row.id, promptMetaJson(meta));
    return { row: changed ? repository.promptById(row.id) : row, changed };
  };
  const groomPromptRow = (row) => {
    const meta = promptMeta(row);
    meta.sendNowGroom = { createdAt: row.created_at, priority: row.priority, scheduledFor: row.scheduled_for ?? null, at: queueNowIso() };
    repository.groomPrompt(row.id, promptMetaJson(meta), queueNowIso());
  };
  const attemptImmediateClaim = (row) => {
    const freshBefore = repository.promptById(row.id);
    if (!freshBefore) return { claimed: false, reason: 'prompt_not_found' };
    if (freshBefore.status !== 'queued') return { claimed: false, reason: `status_${freshBefore.status}`, row: freshBefore };
    const previousFairness = repository.projectQueueDispatchedAt(freshBefore.project_id);
    groomPromptRow(freshBefore);
    repository.setProjectQueueDispatchedAt(freshBefore.project_id, null);
    let thrown = null;
    try { scheduler.tick(); } catch (error) { thrown = error; }
    let after = repository.promptById(freshBefore.id);
    const claimed = Boolean(after && after.status === 'running' && after.lease_owner === scheduler.ownerId);
    if (!claimed) {
      after = after ? restoreGroomedPrompt(after, { restoreSchedule: true, clearNext: false }).row : after;
      repository.setProjectQueueDispatchedAt(freshBefore.project_id, previousFairness);
    }
    return { claimed, row: after, thrown, reason: claimed ? null : (after?.status ?? 'missing') };
  };
  const queueLaneStatus = (projectId) => {
    const isoNow = queueNowIso();
    let effectiveConcurrency = scheduler.concurrency;
    try { const snap = scheduler.snapshot(); if (Number.isFinite(snap?.effectiveConcurrency)) effectiveConcurrency = snap.effectiveConcurrency; } catch { /* use configured concurrency */ }
    const projectRunning = repository.runningPromptIds(projectId, isoNow);
    const globalActive = scheduler.active.size;
    return {
      effectiveConcurrency, perProjectConcurrency: scheduler.perProjectConcurrency,
      globalActive, projectRunningIds: projectRunning.map((row) => row.id),
      globalBusy: !(globalActive < effectiveConcurrency),
      projectBusy: !(projectRunning.length < scheduler.perProjectConcurrency),
    };
  };
  const laneBusyReasons = (lane) => {
    const reasons = [];
    if (lane.projectBusy) reasons.push({ code: 'project_lane_busy', message: `project already has ${lane.projectRunningIds.length} running prompt${lane.projectRunningIds.length === 1 ? '' : 's'} (per-project concurrency ${lane.perProjectConcurrency})`, runningPromptIds: lane.projectRunningIds });
    if (lane.globalBusy) reasons.push({ code: 'global_lane_busy', message: `scheduler is at its global concurrency ${lane.effectiveConcurrency}`, active: lane.globalActive });
    return reasons;
  };

    // Live, project-relative queue ranks in the scheduler's within-project claim
    // order: priority band, then created_at, then rowid. Cross-project fairness,
    // dependencies, scheduled_for and per-project concurrency can still change
    // when a queued run actually starts, so this is a transparent queue ordinal,
    // not a start-time promise. `position` stays the durable insertion ordinal.
  const promptQueuePositions = (projectId) => new Map(
    repository.queuedPromptIdsInOrder(projectId).map((r, index) => [r.id, index + 1]),
  );

  const promoteWaitingPromptToQueued = (row) => {
    if (!row || row.status !== 'waiting') return row;
    const meta = promptMeta(row);
    delete meta.goalHold; delete meta.holdReasons;
    repository.promoteWaitingPromptToQueued(row.id, promptMetaJson(meta), queueNowIso());
    return repository.promptById(row.id) ?? row;
  };
  const createAndClaimParallelFork = (source, { commandId = null } = {}) => {
    const sourceContext = parseJsonLoose(source.context_json, null);
    // V6.4 A09: a fork is attributed to the source run's initiating principal,
    // never unconditionally to the instance owner; it must still be able to
    // execute in that project (re-derived from DB, no snapshot).
    const sourceInitiator = typeof sourceContext?.initiatingUserId === 'string' && sourceContext.initiatingUserId
      ? sourceContext.initiatingUserId : GOAL_ACTOR;
    let newContext;
    try {
      // Independent snapshot: new executionId/contextHash and a fresh session;
      // no source worktree is borrowed (the fork never shares mutable state).
      newContext = createExecutionContext(db, {
        projectId: source.project_id, repositoryId: sourceContext?.repositoryId ?? undefined,
        branch: sourceContext?.branch ?? undefined, agentId: sourceContext?.agentId ?? undefined,
        conversationId: source.conversation_id ?? sourceContext?.conversationId ?? undefined,
        permissionProfile: sourceContext?.permissionProfile ?? undefined,
        environment: sourceContext?.environment ?? undefined, executionPolicy: sourceContext?.executionPolicy ?? undefined,
        mode: source.mode, allowRepositoryChoice: true,
      }, {
        ownerId: sourceInitiator,
        initiatorAuthorizer: () => principalExecutionBasis(sourceInitiator, source.project_id, source.mode).allowed === true,
      });
    } catch (error) {
      return { ok: false, code: 'queue/fork-context-failed', error: error?.message ?? 'could not create an independent fork context', reasons: [{ code: 'fork_context_failed', message: error?.message ?? '' }] };
    }
    const forkId = `pr_${randomUUID().slice(0, 8)}`;
    const at = queueNowIso();
    const position = repository.maxPromptPosition(source.project_id) + 1;
    const meta = { forkOf: source.id, forkReason: 'send-now parallel', forkedBy: sourceInitiator, createdAt: at };
    if (commandId) meta.forkCommandId = commandId;
    // V6.5 local tools — a parallel fork re-runs the same prompt, so it keeps
    // the source prompt's persisted tool selection instead of silently
    // widening it to legacy/unrestricted.
    const forkSourceMeta = promptMeta(source);
    if (forkSourceMeta.toolSelection !== undefined && forkSourceMeta.toolSelection !== null) meta.toolSelection = forkSourceMeta.toolSelection;
    repository.insertForkPromptRun({
      id: forkId, projectId: source.project_id, promptText: source.prompt_text, title: source.title ?? null,
      priority: source.priority, position, mode: source.mode, requestedRole: source.requested_role ?? null,
      role: source.role ?? null, contextJson: JSON.stringify(newContext), capacityJson: source.capacity_json ?? null,
      conversationId: source.conversation_id ?? null, backlogId: source.backlog_id ?? 'bl_general', updatedAt: at,
      metadataJson: JSON.stringify(meta), permissionMode: source.permission_mode ?? 'auto',
      permissionGrantId: source.permission_grant_id ?? null, requestedModelId: source.requested_model_id ?? null,
      manualProposalId: source.manual_proposal_id ?? null,
    });
    try {
      persistExecutionContext(db, newContext, { promptRunId: forkId });
      for (const attachment of repository.goalIdsAttachedToPrompt(source.id)) {
        try { goals.attach({ goalId: attachment.goal_id, actorId: sourceInitiator, promptRunId: forkId }); }
        catch { /* the same-conversation attachment still governs the fork; never fail the claim for a duplicate attach */ }
      }
      pushStep(forkId, 'Parallel fork', `independent fork of ${source.id}; the original queue item is unchanged`);
    } catch (error) {
      try {
        repository.cancelQueuedPrompt(forkId, 'send_now_fork_failed', queueNowIso());
      } catch { /* best-effort orphan cleanup; never mask the original error */ }
      return { ok: false, code: 'queue/fork-failed', error: error?.message ?? 'parallel fork setup failed', forkPromptId: forkId, reasons: [{ code: 'fork_failed', message: error?.message ?? '' }] };
    }
    const previousPerProject = scheduler.perProjectConcurrency;
    let attempt;
    try {
      scheduler.perProjectConcurrency = previousPerProject + 1;
      attempt = attemptImmediateClaim(repository.promptById(forkId));
    } finally { scheduler.perProjectConcurrency = previousPerProject; }
    if (!attempt.claimed) {
      repository.cancelQueuedPrompt(forkId, 'send_now_fork_not_claimed', queueNowIso());
      pushStep(forkId, 'Parallel fork failed', 'the scheduler did not claim the fork; cancelled so it cannot duplicate later');
      return { ok: false, code: 'queue/fork-not-claimed', error: 'the scheduler did not claim the parallel fork', forkPromptId: forkId, reasons: [{ code: 'fork_not_claimed' }] };
    }
    const forkRow = repository.promptById(forkId);
    return {
      ok: true, forkPromptId: forkId,
      fork: {
        id: forkRow.id, status: forkRow.status, version: forkRow.version, forkOf: source.id,
        parentPromptId: null, contextHash: newContext.contextHash, executionId: newContext.executionId,
        conversationId: forkRow.conversation_id, independentContext: true,
      },
    };
  };
  const sendNextWatchers = new Map();
  const armRunNextWatcher = (promptId, projectId) => {
    if (sendNextWatchers.has(promptId)) return;
    const token = { stopped: false };
    sendNextWatchers.set(promptId, token);
    const stop = () => { token.stopped = true; sendNextWatchers.delete(promptId); };
    (async () => {
      while (!token.stopped) {
        const row = repository.promptById(promptId);
        if (!row) { stop(); return; }
        const meta = promptMeta(row);
        if (!meta.sendNowNext) { stop(); return; }
        if (row.status === 'running' || !['queued', 'waiting'].includes(row.status)) { stop(); return; }
        if (!(scheduler.started && !scheduler.stopping)) { stop(); return; }
        const lane = queueLaneStatus(projectId);
        if (!lane.globalBusy && !lane.projectBusy) {
          const blockers = promptDispatchBlockers(row);
          if (blockers.length) {
            const nextMeta = promptMeta(row); delete nextMeta.sendNowNext;
            repository.setPromptMetadata(row.id, promptMetaJson(nextMeta), queueNowIso());
            pushStep(row.id, 'Send now blocked', blockers.map((blocker) => blocker.code).join(', '));
            stop(); return;
          }
          const target = row.status === 'waiting' ? promoteWaitingPromptToQueued(row) : row;
          if (target.status === 'queued') {
            const attempt = attemptImmediateClaim(target);
            if (attempt.claimed) { stop(); return; }
          }
          await queueSleep(20);
          continue;
        }
        // Await the in-process run(s) holding this project's lane; the promise
        // continuation runs as a microtask before the scheduler's kick timer,
        // so the next claim is ours instead of another queued item.
        const entries = lane.projectRunningIds.map((id) => scheduler.active.get(id)?.promise).filter(Boolean);
        await Promise.race([
          ...(entries.length ? [Promise.allSettled(entries)] : []),
          queueSleep(entries.length ? 50 : 25),
        ]);
      }
    })().catch(() => { stop(); });
  };
  // Concurrent onBusy:'replace' requests each call scheduler.cancel(current, …)
  // before awaiting the same acknowledgement, so the last cancel reason text
  // can name a contender that then loses the claim race. Once the winning
  // replacement actually owns the lease, make the cancelled row's audit text
  // name that winner. Only a replace-authored reason is ever rewritten, and a
  // failed attribution never fails the already-successful claim.
  const attributeReplacementWinner = (replacedPromptId, winnerPromptId) => {
    try {
      repository.attributeReplacedCancelReason(replacedPromptId, winnerPromptId, queueNowIso());
    } catch { /* audit attribution only; the claim already succeeded */ }
  };
  // A freeze committed between the pre-check and the synchronous scheduler
  // tick makes the DB trigger reject the claim. Re-read the freeze state so the
  // caller still gets the precise dispatch_frozen blocker instead of the
  // generic claim-not-acquired error.
  const claimNotAcquiredConflict = (row, { replacedPromptId = null, status = null, error = null } = {}) => {
    const frozen = promptDispatchBlockers(row).filter((blocker) => blocker.code === 'dispatch_frozen');
    const extra = replacedPromptId ? { replacedPromptId } : {};
    if (frozen.length) {
      return { error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: frozen, ...extra };
    }
    return {
      error: error ?? 'the scheduler did not claim the selected prompt',
      code: 'queue/claim-not-acquired',
      ...extra,
      reasons: [{ code: 'claim_not_acquired', message: 'the scheduler did not claim the selected prompt', status }],
    };
  };

  // Queue-side ports for Goal attach/detach (Goals never write prompt tables).
  // A newly attached, already-queued prompt is held immediately when the Goal
  // cannot dispatch yet (paused/draft/approval/model policy).
  const holdPromptsForGoalAttach = ({ promptRunId = null, conversationId = null }) => {
    const heldPromptIds = [];
    const affected = [];
    if (promptRunId) affected.push(promptRunId);
    else if (conversationId) {
      for (const row of repository.queuedPromptIdsByConversation(conversationId)) affected.push(row.id);
    }
    for (const promptId of new Set(affected)) {
      const run = repository.promptById(promptId);
      if (!run || run.status !== 'queued') continue;
      const blockers = promptHoldBlockers(run);
      if (blockers.length && holdQueuedPromptForBlockers(run, blockers)) heldPromptIds.push(run.id);
    }
    return heldPromptIds;
  };
  // Remove this goal's hold from the affected waiting prompts; re-queue those
  // that have no other blocker left.
  const releasePromptsForGoalDetach = ({ goalId, detached = [], conversationId = null }) => {
    const affectedPromptIds = new Set();
    for (const attachment of detached) if (attachment.promptRunId) affectedPromptIds.add(attachment.promptRunId);
    if (conversationId) {
      for (const row of repository.waitingPromptIdsByConversation(conversationId)) affectedPromptIds.add(row.id);
    }
    let releasedPromptCount = 0;
    for (const promptId of affectedPromptIds) {
      const row = repository.promptById(promptId);
      if (!row || row.status !== 'waiting') continue;
      const meta = promptMeta(row);
      if (!meta.goalHold || !Object.prototype.hasOwnProperty.call(meta.goalHold, goalId)) continue;
      const holds = { ...meta.goalHold }; delete holds[goalId];
      if (Object.keys(holds).length) meta.goalHold = holds; else delete meta.goalHold;
      delete meta.holdReasons;
      const trial = { ...row, status: 'queued', metadata_json: promptMetaJson(meta) };
      const blockers = promptHoldBlockers(trial);
      if (blockers.length) { holdMetadataForBlockers(trial, blockers); continue; }
      const changed = repository.releaseWaitingPromptToQueued(row.id, promptMetaJson(meta), queueNowIso());
      if (changed === 1) { releasedPromptCount++; pushStep(row.id, 'Goal detached', `goal ${goalId} detached; prompt returned to the queue`); }
    }
    if (releasedPromptCount) scheduler.kick();
    return releasedPromptCount;
  };

  return {
    promoteWaitingPromptToQueued, createAndClaimParallelFork, armRunNextWatcher, attributeReplacementWinner, claimNotAcquiredConflict,
    holdPromptsForGoalAttach,
    releasePromptsForGoalDetach,
    GOAL_ACTOR,
    runActorId,
    QUEUE_UNDO_WINDOW_MS,
    QUEUE_CANCEL_ACK_TIMEOUT_MS,
    QUEUE_COMMAND_PREFIX,
    QUEUE_GROOM_TS,
    queueNowIso,
    queueSleep,
    parseJsonLoose,
    promptMeta,
    promptMetaJson,
    promptToolSelectionView,
    QueueError,
    queueFail,
    immediateTransaction,
    queueTombstonePresent,
    queueCounts,
    dedupeBlockers,
    goalAttachmentRowsForPrompt,
    goalSummariesForRun,
    promptGoalFields,
    promptModelBinding,
    manualApprovalBlockers,
    promptDependencyBlockers,
    goalGateBlockersForRun,
    emergencyDispatchBlockers,
    promptDispatchBlockers,
    promptHoldBlockers,
    withHoldMetadata,
    holdMetadataForBlockers,
    holdQueuedPromptForBlockers,
    holdQueuedPromptsForGoal,
    releaseGoalHeldPrompts,
    queueCommandRead,
    queueCommandWrite,
    queueStableString,
    queueCommandFingerprint,
    queueCommandReplay,
    restoreGroomedPrompt,
    groomPromptRow,
    attemptImmediateClaim,
    queueLaneStatus,
    laneBusyReasons,
    promptQueuePositions,
  };
}
