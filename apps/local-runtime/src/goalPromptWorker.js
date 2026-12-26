// Vanthor — goal-aware prompt worker admission/outcome gate
// (V7.1 P0-02 extraction; preserves the existing P0-09 stop/pause error
// semantics without widening them).
//
// This is the single place where a claimed prompt is checked against its
// attached Goals and consumes Goal dispatch rounds. It was moved out of app.js
// with only dependency names substituted: the queue blockers, Goal round claim, policy/boundary claim and
// pre-dispatch gates, budget/spending reservation and settlement, lifecycle
// admission/outcome bookkeeping and every audit step keep their original
// order. app.js remains the composition root and injects all dependencies; no
// SQL handle, HTTP context, clock or import of app.js/local runtime modules
// lives here.
//
// Contract: createGoalPromptWorker(env) -> async (run, ctx, innerWorker) => outcome
//   env.readPromptRun(id)       fresh prompt row lookup (composition-owned;
//                               promptQueueRepository.promptById in app.js)
//   env.queue                   { restoreGroomedPrompt, promptDispatchBlockers,
//                                 holdMetadataForBlockers,
//                                 goalAttachmentRowsForPrompt, runActorId }
//   env.goals, env.GoalError    GoalService dispatch-round authority
//   env.pushStep                durable step/audit writer
//   env.live                    getters for app.js bindings assigned after the
//                               scheduler is built and before it starts:
//                               runtime, spending, unifiedSpendingOn, boundary,
//                               boundaryFacadeOn, policy, lifecycle
//   env.budget                  { legacyBudgetGuard, holdPromptForSpending,
//                                 holdPromptForBudget, clearPromptSpendingHold,
//                                 spendingMutated } — late-bound closures
//
// The claim snapshot (queue blockers -> lifecycle admission -> watchdog ->
// policy/boundary claim -> spending/budget reservation -> Goal round claim ->
// pre-dispatch policy -> innerWorker -> outcome settlement) is unchanged;
// innerWorker receives the restored row and the original ctx so pause/stop
// signals and context injection are exactly as before.
//
// V10 R05 / SW-608 — a GoalService dispatch-block writes a durable
// `dispatch_blocked` goal/audit event and then throws GoalError. Executed
// inside the fenced receipt transaction that throw would roll the audit back
// (W572-O2), so the blocked result is returned to commitFencedEffect as a
// serializable sentinel: the event + an idempotent receipt commit together,
// while the worker re-throws the block after the transaction. Replaying the
// same effect returns the stored sentinel without writing a second event or
// re-claiming a round. Only `goals/dispatch-blocked` is treated this way;
// every other GoalError/effect failure still rolls the receipt back.
const GOAL_DISPATCH_BLOCKED_RECEIPT = 'shall.goalPromptWorker.goalDispatchBlocked.v1';

function isGoalDispatchBlockedError(error, GoalErrorCtor) {
  return Boolean(error) && error.code === 'goals/dispatch-blocked'
    && (error.name === 'GoalError' || (typeof GoalErrorCtor === 'function' && error instanceof GoalErrorCtor));
}

function goalDispatchBlockedReceipt(error) {
  return {
    schema: GOAL_DISPATCH_BLOCKED_RECEIPT,
    code: error.code,
    message: typeof error.message === 'string' ? error.message : 'goal dispatch is blocked',
    details: error.details && typeof error.details === 'object' ? error.details : {},
  };
}

function goalDispatchBlockedError(receipt) {
  const error = new Error(typeof receipt.message === 'string' ? receipt.message : 'goal dispatch is blocked');
  error.name = 'GoalError';
  error.code = typeof receipt.code === 'string' ? receipt.code : 'goals/dispatch-blocked';
  error.details = receipt.details && typeof receipt.details === 'object' ? receipt.details : {};
  return error;
}

export function createGoalPromptWorker(env) {
  const { readPromptRun, queue, goals, GoalError, pushStep, live, budget } = env;
  const {
    restoreGroomedPrompt, promptDispatchBlockers, holdMetadataForBlockers,
    goalAttachmentRowsForPrompt, runActorId,
  } = queue;
  const {
    legacyBudgetGuard, holdPromptForSpending, holdPromptForBudget,
    clearPromptSpendingHold, spendingMutated,
  } = budget;

  return async function goalAwarePromptWorker(run, ctx, innerWorker) {
    // Resolve the app's live V7 bindings once per claim admission. They are
    // assigned once in app.js after the scheduler is constructed and before
    // scheduler.start(), exactly as the old closure read them.
    const v7Runtime = live.runtime();
    const v7Spending = live.spending();
    const v7UnifiedSpendingOn = live.unifiedSpendingOn();
    const v7Boundary = live.boundary();
    const v7BoundaryFacadeOn = live.boundaryFacadeOn();
    const v7Policy = live.policy();
    const v7Lifecycle = live.lifecycle();
    const fresh = readPromptRun(run.id) ?? run;
    const restored = restoreGroomedPrompt(fresh, { restoreSchedule: false, clearNext: true }).row;
    // Same identity the checkpoint fence records below. A stale/other-owner
    // attempt must never abandon a checkpoint it cannot prove it owns.
    const recoveryWorkerId = `${ctx?.ownerId ?? 'prompt-worker'}#${Number(restored.attempts ?? 0) || 0}`;
    // V10 R05 / SW-568: a terminal admission block must not leave an earlier
    // attempt's open checkpoint silently unacknowledged. W572-O1: the abandon
    // is ownership-guarded (own attempt + owner); any other open checkpoint
    // belongs to a possibly still-live worker and is left untouched. No-op
    // when the runtime has no recovery wiring or no checkpoint is open.
    const abandonOpenRecovery = (reason) => {
      try {
        v7Runtime?.watchdogRecovery?.abandonPromptRecovery?.(restored.id, {
          reason: String(reason ?? 'admission_blocked').slice(0, 200),
          expectedAttempt: Number(restored.attempts ?? 0) || 0,
          expectedWorkerId: recoveryWorkerId,
        });
      } catch { /* recovery bookkeeping never changes a gate */ }
    };
    // V7 B4: observe the claim from the durable row (real heartbeat_at +
    // real-progress steps, never prompt text). Advisory only.
    try { v7Runtime?.observePromptRun?.(run.id); } catch { /* observation must never block a claim */ }
    const blockers = promptDispatchBlockers(restored, { inFlight: true });
    if (blockers.length) {
      holdMetadataForBlockers(restored, blockers);
      pushStep(run.id, 'Goal gate', `dispatch held: ${blockers.map((blocker) => blocker.code).join(', ')}`.slice(0, 1000));
      return { status: 'waiting', error: `dispatch blocked: ${blockers.map((blocker) => blocker.code).join(', ')}` };
    }
    // V7.1 P0-01 lifecycle admission: a claimed lifecycle prompt must still
    // match the persisted authorization/attempt/lease (and current owner
    // account/workspace scope) immediately before any worker side effect.
    // Non-lifecycle prompts are untouched ({linked:false}); a lifecycle state
    // fault fails closed (blocked) rather than silently running.
    let v7LifecycleAdmission = null;
    if (v7Lifecycle) {
      try { v7LifecycleAdmission = v7Lifecycle.admitPromptClaim(restored, ctx); }
      catch (error) { v7LifecycleAdmission = { linked: true, allowed: false, code: 'lifecycle/admission-error', reason: error?.message ?? 'lifecycle admission failed' }; }
    }
    if (v7LifecycleAdmission && v7LifecycleAdmission.allowed === false) {
      pushStep(run.id, 'Lifecycle admission', `blocked: ${v7LifecycleAdmission.code} · ${v7LifecycleAdmission.reason ?? ''}`.slice(0, 1000));
      abandonOpenRecovery(`lifecycle admission blocked: ${v7LifecycleAdmission.code}`);
      return { status: 'blocked', error: `lifecycle admission blocked: ${v7LifecycleAdmission.reason ?? v7LifecycleAdmission.code}`, code: v7LifecycleAdmission.code };
    }
    // V7 B4 (opt-in): a watchdog escalation blocks ONLY admission — never a
    // kill, cancel or reassignment. The owner can acknowledge it explicitly.
    let v7WatchdogGate = null;
    try { v7WatchdogGate = v7Runtime?.watchdogAdmissionDecision?.(restored.id) ?? null; } catch { v7WatchdogGate = null; }
    if (v7WatchdogGate && v7WatchdogGate.blocked === true) {
      pushStep(run.id, 'Watchdog admission', `blocked: ${v7WatchdogGate.code} · ${v7WatchdogGate.reason ?? 'escalated'}`.slice(0, 1000));
      abandonOpenRecovery(`watchdog admission blocked: ${v7WatchdogGate.code}`);
      return { status: 'blocked', error: `watchdog admission blocked: ${v7WatchdogGate.reason ?? v7WatchdogGate.code}`, code: 'v7/watchdog-escalation' };
    }
    // V7.1 P0-03 execution policy — claim admission with fresh DB facts. The
    // same pure decision is evaluated again immediately before dispatch below.
    // No approval is consumed here (only the final pre-side-effect gate does).
    let v7PolicyClaim = null;
    let v7BudgetGate = null;
    if (v7BoundaryFacadeOn && v7Boundary) {
      // V7.1 P0-02: ONE claim decision through the facade: policy claim decision
      // first, then ONE spending reservation. No approval is consumed here.
      try { v7PolicyClaim = v7Boundary.claimPrompt(restored); }
      catch (error) {
        v7PolicyClaim = { allowed: false, decision: 'deny', code: error?.code ?? 'execution_boundary/claim_error',
          reasons: [{ code: error?.code ?? 'execution_boundary/claim_error', message: error?.message ?? 'execution boundary claim failed' }], disposition: 'blocked' };
      }
      if (v7PolicyClaim.disposition === 'waiting') {
        try { holdPromptForSpending(restored, v7PolicyClaim.spending ?? v7PolicyClaim); } catch { /* the hold marker is best effort */ }
        return { status: 'waiting', error: `spending hold: ${v7PolicyClaim.code ?? 'spending_blocked'} — ${v7PolicyClaim.reasons?.[0]?.message ?? ''}`.slice(0, 1000) };
      }
      if (!v7PolicyClaim || v7PolicyClaim.allowed !== true) {
        const code = v7PolicyClaim?.code ?? 'execution_policy/denied';
        const message = v7PolicyClaim?.reasons?.[0]?.message ?? 'blocked by execution policy';
        pushStep(run.id, 'Execution policy', `blocked at claim: ${code} · ${message}`.slice(0, 1000));
        abandonOpenRecovery(`execution policy blocked at claim: ${code}`);
        return { status: 'blocked', error: `execution policy blocked dispatch (${code}): ${message}`.slice(0, 1000), code };
      }
      v7BudgetGate = v7PolicyClaim.spending ?? null;
      if (v7BudgetGate && v7BudgetGate.allowed === true) {
        try { clearPromptSpendingHold(restored); } catch { /* metadata cleanup only */ }
      }
    } else if (v7Policy.isEnforced()) {
      try { v7PolicyClaim = v7Policy.evaluatePromptDispatch(restored, { phase: 'claim' }); }
      catch (error) {
        v7PolicyClaim = { allowed: false, decision: 'deny', code: error?.code ?? 'execution_policy/evaluation_failed',
          reasons: [{ code: error?.code ?? 'execution_policy/evaluation_failed', message: error?.message ?? 'execution policy evaluation failed' }] };
      }
      if (!v7PolicyClaim || v7PolicyClaim.allowed !== true) {
        const code = v7PolicyClaim?.code ?? 'execution_policy/denied';
        const message = v7PolicyClaim?.reasons?.[0]?.message ?? 'blocked by execution policy';
        pushStep(run.id, 'Execution policy', `blocked at claim: ${code} · ${message}`.slice(0, 1000));
        abandonOpenRecovery(`execution policy blocked at claim: ${code}`);
        return { status: 'blocked', error: `execution policy blocked dispatch (${code}): ${message}`.slice(0, 1000), code };
      }
    }
    // V7 C1 (opt-in): reserve a bounded cost estimate atomically before a goal
    // dispatch round is consumed or any prompt/model dispatch starts. A denial
    // returns the prompt to waiting with a durable budget hold marker.
    if (!(v7BoundaryFacadeOn && v7Boundary) && v7UnifiedSpendingOn && v7Spending) {
      // V7.1 P0-04: ONE SpendingAuthority (never both gates) atomically
      // reserves the maximum for this prompt attempt before dispatch. A
      // denial holds the prompt in waiting with a durable spending-hold
      // marker; headroom/permission changes promote it through preflight.
      // Pre-existing legacy-ledger limits are NOT silently bypassed: if any
      // remain in v7.runtime.state.v1 the unified claim fails closed until the
      // owner removes them (see the injected legacyBudgetGuard above).
      const legacyGuard = legacyBudgetGuard();
      if (legacyGuard) {
        v7BudgetGate = legacyGuard;
      } else {
        try { v7BudgetGate = v7Spending.reservePromptDispatch(restored); } catch (error) {
          v7BudgetGate = { allowed: false, code: error?.code ?? 'spending_gate_error', reason: error?.message ?? String(error) };
        }
      }
      if (v7BudgetGate && v7BudgetGate.allowed === false) {
        holdPromptForSpending(restored, v7BudgetGate);
        return { status: 'waiting', error: `spending hold: ${v7BudgetGate.code ?? 'spending_blocked'} — ${v7BudgetGate.reason ?? ''}`.slice(0, 1000) };
      }
      if (v7BudgetGate && v7BudgetGate.allowed === true) {
        try { clearPromptSpendingHold(restored); } catch { /* metadata cleanup only */ }
      }
    } else if (!v7UnifiedSpendingOn) {
      // IMM-03: the default-on facade composes the policy layer only; the
      // optional unified spending authority is still OFF unless explicitly
      // enabled. Keep the legacy v7 budget gate active in that case.
      try { v7BudgetGate = v7Runtime?.reservePromptBudget?.(restored) ?? null; } catch (error) {
        v7BudgetGate = { allowed: false, code: 'budget_gate_error', reason: error?.message ?? String(error) };
      }
      if (v7BudgetGate && v7BudgetGate.allowed === false) {
        holdPromptForBudget(restored, v7BudgetGate);
        return { status: 'waiting', error: `budget hold: ${v7BudgetGate.code ?? 'budget_blocked'} — ${v7BudgetGate.reason ?? ''}`.slice(0, 1000) };
      }
    }
    const releaseSwarmReservation = (reason) => {
      if (v7BoundaryFacadeOn && v7Boundary) {
        try { v7Boundary.releasePromptClaim(restored.id, { reason }); spendingMutated(); } catch { /* best effort */ }
      } else if (v7UnifiedSpendingOn && v7Spending) {
        try { v7Spending.releasePromptDispatch(restored.id, { reason }); spendingMutated(); } catch { /* best effort */ }
      } else {
        try { v7Runtime?.releasePromptBudget?.(restored.id, { reason }); } catch { /* best effort */ }
      }
    };
    // -----------------------------------------------------------------------
    // P0 WAVE A G1 — LOCAL-AI RUNTIME ADMISSION (W873). Optional injected gate:
    // env.localAIAdmission = { mode: 'governed', admission, requestForRun(run),
    // retryDelayMs(attempts), deferRetry(run, delayMs) }. When the composition
    // root injects it in governed mode and requestForRun classifies this
    // prompt as a local-model run, a fenced local-model slot/resource/quality
    // lease is acquired after the budget reservation and BEFORE the global
    // swarm lease, Goal claim or any innerWorker / model side effect. Absent
    // gate, non-local run or mode 'off' leaves the existing path unchanged.
    // A 'blocked' decision (e.g. model_qualification_unknown) is terminal and
    // visible; 'queued'/'deferred' release the reservation and use the existing
    // scheduled_for retry mechanism without calling innerWorker. No new timer
    // is created: local lease renewal piggybacks on the existing global-swarm
    // renewal interval below, and the per-call model seam must renew/enforce
    // for long calls.
    // -----------------------------------------------------------------------
    const localGate = env.localAIAdmission ?? null;
    let localRequest = null;
    let localRequestError = null;
    if (localGate && localGate.mode === 'governed' && typeof localGate.requestForRun === 'function') {
      try {
        localRequest = localGate.requestForRun(restored) ?? null;
        if (localRequest !== null && (typeof localRequest !== 'object' || Array.isArray(localRequest))) {
          localRequest = null;
          localRequestError = 'invalid_classification';
        }
      } catch (error) {
        localRequestError = String(error?.code ?? error?.message ?? 'classifier_error').slice(0, 120);
      }
    }
    let localLease = null;
    let localRunId = null;
    const releaseLocalLease = (outcome = 'failed', reason = 'prompt-dispatch-finished') => {
      if (!localLease || !localGate || !localGate.admission) return null;
      const held = localLease;
      const heldRunId = localRunId;
      localLease = null;
      try {
        const released = localGate.admission.release({
          runId: heldRunId, leaseId: held.leaseId, fencingToken: held.fencingToken, attempt: held.attempt,
          outcome, reason,
        });
        if (released && released.decision !== 'allowed') {
          try { pushStep(run.id, 'Local AI admission', `lease release refused: ${String(released.reasonCode ?? 'not-released')}`.slice(0, 1000)); } catch { /* audit is best effort */ }
        }
        return released;
      } catch (error) {
        try { pushStep(run.id, 'Local AI admission', `lease release error: ${String(error?.code ?? error?.message ?? 'release-error')}`.slice(0, 1000)); } catch { /* audit is best effort */ }
        return null;
      }
    };
    if (localRequestError !== null) {
      releaseSwarmReservation('local AI admission classifier error before dispatch');
      abandonOpenRecovery('local AI admission blocked: local_ai_admission_error');
      try { pushStep(run.id, 'Local AI admission', `blocked: local_ai_admission_error · ${localRequestError}`.slice(0, 1000)); } catch { /* audit is best effort */ }
      return {
        status: 'blocked',
        error: `local AI admission blocked: local_ai_admission_error (${localRequestError})`.slice(0, 1000),
        code: 'local_ai_admission_error',
        localAIAdmission: { decision: 'blocked', reasonCode: 'local_ai_admission_error', detail: localRequestError },
      };
    }
    if (localRequest !== null) {
      let localDecision = null;
      try {
        localDecision = localGate.admission.acquire(localRequest);
      } catch (error) {
        localDecision = { decision: 'blocked', reasonCode: 'local_ai_admission_error', detail: `gate_error:${String(error?.code ?? error?.message ?? 'error').slice(0, 120)}` };
      }
      if (!localDecision || localDecision.decision !== 'allowed' || !localDecision.lease) {
        const decisionName = localDecision?.decision === 'queued' || localDecision?.decision === 'deferred' ? localDecision.decision : 'blocked';
        const reasonCode = String(localDecision?.reasonCode ?? 'local_ai_admission_error').slice(0, 80);
        const detail = typeof localDecision?.detail === 'string' ? localDecision.detail.slice(0, 300) : null;
        releaseSwarmReservation(`local AI admission ${decisionName} before dispatch`);
        if (decisionName === 'blocked') {
          abandonOpenRecovery(`local AI admission blocked: ${reasonCode}`);
          try { pushStep(run.id, 'Local AI admission', `blocked: ${reasonCode}${detail ? ` · ${detail}` : ''}`.slice(0, 1000)); } catch { /* audit is best effort */ }
          return {
            status: 'blocked',
            error: `local AI admission blocked: ${reasonCode}${detail ? ` (${detail})` : ''}`.slice(0, 1000),
            code: reasonCode,
            localAIAdmission: { decision: 'blocked', reasonCode, detail },
          };
        }
        const attempts = Number(restored.attempts ?? 0) || 0;
        let delayMs = 1000;
        try { if (typeof localGate.retryDelayMs === 'function') delayMs = Number(localGate.retryDelayMs(attempts)); } catch { delayMs = 1000; }
        if (!Number.isFinite(delayMs) || delayMs < 1) delayMs = 1000;
        delayMs = Math.min(300000, Math.max(1, Math.floor(delayMs)));
        if (typeof localGate.deferRetry === 'function') {
          try { localGate.deferRetry(restored, delayMs); } catch { /* the scheduler poll still retries the queued row */ }
        }
        try { pushStep(run.id, 'Local AI admission', `${decisionName}: ${reasonCode}${detail ? ` · ${detail}` : ''} · retry in ${delayMs}ms`.slice(0, 1000)); } catch { /* audit is best effort */ }
        return {
          status: 'queued',
          error: `local AI admission ${decisionName}: ${reasonCode}`.slice(0, 1000),
          code: `local_ai_admission/${decisionName}`,
          retryAfterMs: delayMs,
          localAIAdmission: { decision: decisionName, reasonCode, detail },
        };
      }
      localLease = localDecision.lease;
      localRunId = localDecision.requestId ?? localRequest.runId ?? null;
      try { pushStep(run.id, 'Local AI admission', `admitted: slot ${localLease.slotId ?? 'n/a'} · attempt ${localLease.attempt ?? 'n/a'} · expiresAt ${localLease.expiresAt ?? 'n/a'}`.slice(0, 1000)); } catch { /* audit is best effort */ }
    }
    // -----------------------------------------------------------------------
    // P0-GLOBAL-SWARM-ADMISSION (W794). Acquire the authoritative global lease
    // after the claim-time pause/stop/lifecycle/watchdog/policy/budget gates
    // and BEFORE the watchdog checkpoint, the Goal dispatch claim and any
    // innerWorker / model / network / tool side effect. A denial never calls
    // innerWorker and never fails the prompt: it returns a retryable (queued)
    // outcome and the composition root records a bounded scheduled_for delay.
    // Identity is server-owned: the prompt run id, its persisted work_item_id
    // and the configured device id; role is always 'worker', priority 'normal'
    // (run.priority/role/requested_role and metadata_json are never trusted).
    // -----------------------------------------------------------------------
    const swarmGate = env.swarmAdmission ?? null;
    let swarmLease = null;
    let swarmRenewTimer = null;
    const stopSwarmRenewal = () => {
      if (swarmRenewTimer) { clearInterval(swarmRenewTimer); swarmRenewTimer = null; }
    };
    const releaseSwarmLease = () => {
      stopSwarmRenewal();
      if (!swarmLease) return;
      const held = swarmLease;
      swarmLease = null;
      try {
        const released = swarmGate.admission.release({
          leaseId: held.leaseId, fencingToken: held.fencingToken, agentId: held.agentId,
          reason: 'prompt-dispatch-finished',
        });
        if (released && released.released !== true) {
          try { pushStep(run.id, 'Swarm admission', `lease release refused: ${released.reasonCode ?? released.decision ?? 'not-released'}`.slice(0, 1000)); } catch { /* audit is best effort */ }
        }
      } catch { /* a release failure must never mask the worker outcome */ }
    };
    if (swarmGate && swarmGate.admission && typeof swarmGate.admission.acquire === 'function') {
      let swarmDecision = null;
      try {
        const swarmRequest = typeof swarmGate.requestForRun === 'function'
          ? swarmGate.requestForRun(restored)
          : {
            agentId: `prompt-run:${restored.id}`,
            deviceId: swarmGate.deviceId,
            role: 'worker',
            priority: 'normal',
            taskId: restored.work_item_id ?? null,
            idempotencyKey: `prompt-dispatch:${restored.id}:${Number(restored.attempts ?? 0) || 0}`,
          };
        swarmDecision = swarmGate.admission.acquire(swarmRequest);
        // W799 crash-restart: if the scheduler has re-claimed this run for a
        // new attempt (attempts > 1) and the crashed attempt's admission lease
        // is still active, acquire answers `duplicate`. Reclaim that orphaned
        // same-run lease via the gate (revoke + fresh fenced acquire); without
        // this the recovered run would stay deferred until the old TTL lapses.
        // Attempt 1 / any other denial is never displaced (no lease stealing).
        if ((!swarmDecision || swarmDecision.admitted !== true)
            && typeof swarmGate.reclaimOrphanedLease === 'function') {
          try {
            const reclaimed = swarmGate.reclaimOrphanedLease(restored, swarmRequest, swarmDecision);
            if (reclaimed && reclaimed.decision) {
              swarmDecision = reclaimed.decision;
              if (swarmDecision.admitted === true && swarmDecision.lease) {
                try {
                  pushStep(run.id, 'Swarm admission', `reclaimed orphaned lease ${reclaimed.revokedLeaseId ?? 'unknown'} for attempt ${Number(restored.attempts ?? 0) || 0}; fresh fenced lease acquired`.slice(0, 1000));
                } catch { /* audit is best effort */ }
              }
            }
          } catch { /* reconciliation is best effort; the original denial still defers */ }
        }
      } catch (error) {
        swarmDecision = {
          admitted: false, decision: 'denied', reasonCode: 'admission-error', lease: null,
          details: { error: String(error?.code ?? 'swarm-admission/error').slice(0, 100) },
        };
      }
      if (!swarmDecision || swarmDecision.admitted !== true || !swarmDecision.lease) {
        const reasonCode = String(swarmDecision?.reasonCode ?? 'admission-error').slice(0, 80);
        const attempts = Number(restored.attempts ?? 0) || 0;
        let delayMs = 1000;
        try {
          if (typeof swarmGate.retryDelayMs === 'function') delayMs = Number(swarmGate.retryDelayMs(attempts));
        } catch { delayMs = 1000; }
        if (!Number.isFinite(delayMs) || delayMs < 1) delayMs = 1000;
        delayMs = Math.min(300000, Math.max(1, Math.floor(delayMs)));
        releaseSwarmReservation('swarm admission deferred before dispatch');
        releaseLocalLease('failed', 'swarm-admission-deferred');
        if (typeof swarmGate.deferRetry === 'function') {
          try { swarmGate.deferRetry(restored, delayMs); } catch { /* the scheduler poll still retries the queued row */ }
        }
        try { pushStep(run.id, 'Swarm admission', `deferred: ${reasonCode} · retry in ${delayMs}ms`.slice(0, 1000)); } catch { /* audit is best effort */ }
        return {
          status: 'queued',
          error: `swarm admission deferred: ${reasonCode}`.slice(0, 1000),
          code: 'swarm_admission/deferred',
          retryAfterMs: delayMs,
          swarmAdmission: { admitted: false, reasonCode },
        };
      }
      swarmLease = swarmDecision.lease;
      if (Number.isFinite(Number(swarmGate.renewEveryMs)) && Number(swarmGate.renewEveryMs) > 0
          && typeof swarmGate.admission.renew === 'function') {
        const held = swarmLease;
        swarmRenewTimer = setInterval(() => {
          try {
            const renewRequest = { leaseId: held.leaseId, fencingToken: held.fencingToken, agentId: held.agentId };
            if (swarmGate.ttlMs !== undefined && swarmGate.ttlMs !== null) renewRequest.ttlMs = swarmGate.ttlMs;
            const renewed = swarmGate.admission.renew(renewRequest);
            if (!renewed || renewed.renewed !== true) {
              stopSwarmRenewal();
              try { pushStep(run.id, 'Swarm admission', `lease renewal refused: ${String(renewed?.reasonCode ?? 'renew-refused')}`.slice(0, 1000)); } catch { /* audit is best effort */ }
            }
          } catch (error) {
            stopSwarmRenewal();
            try { pushStep(run.id, 'Swarm admission', `lease renewal error: ${String(error?.code ?? 'renew-error')}`.slice(0, 1000)); } catch { /* audit is best effort */ }
          }
          // W873: renew the local-model lease on the SAME existing interval
          // (no new timer). A refused renewal invalidates the local lease; the
          // per-call seam must stop further model calls for this run.
          if (localLease && localGate && localGate.admission && typeof localGate.admission.renew === 'function') {
            try {
              const localRenewed = localGate.admission.renew({
                runId: localRunId, leaseId: localLease.leaseId, fencingToken: localLease.fencingToken, attempt: localLease.attempt,
              });
              if (localRenewed && localRenewed.decision === 'allowed' && localRenewed.lease) {
                localLease = localRenewed.lease;
              } else {
                localLease = null;
                try { pushStep(run.id, 'Local AI admission', `lease renewal refused: ${String(localRenewed?.reasonCode ?? 'renew-refused')}`.slice(0, 1000)); } catch { /* audit is best effort */ }
              }
            } catch (error) {
              localLease = null;
              try { pushStep(run.id, 'Local AI admission', `lease renewal error: ${String(error?.code ?? error?.message ?? 'renew-error')}`.slice(0, 1000)); } catch { /* audit is best effort */ }
            }
          }
        }, Math.max(1, Math.floor(Number(swarmGate.renewEveryMs))));
        swarmRenewTimer.unref?.();
      }
    }
    let localLeaseOutcome = 'failed';
    try {
    // V10 R05 / SW-568 — durable watchdog-recovery boundary. Acquire a
    // verified checkpoint + monotonic fence epoch BEFORE the first durable
    // dispatch effect (Goal round claim) and the unsafe innerWorker call.
    // Optional: runtime doubles without the wiring are untouched.
    const v7RecoveryApi = v7Runtime?.watchdogRecovery ?? null;
    let v7Recovery = null;
    const v7RecoveryOutcome = (rawOutcome) => {
      const aborted = Boolean(ctx?.signal?.aborted);
      if (aborted) {
        const reason = String(ctx?.signal?.reason ?? '');
        return reason === 'shutdown'
          ? { ...(rawOutcome ?? {}), status: 'paused' }
          : { ...(rawOutcome ?? {}), status: 'cancelled' };
      }
      return rawOutcome ?? { status: 'failed' };
    };
    const settleWatchdogRecovery = (rawOutcome) => {
      if (!v7Recovery || typeof v7RecoveryApi?.settlePromptDispatch !== 'function') return null;
      try {
        return v7RecoveryApi.settlePromptDispatch(restored.id, v7Recovery.fence, v7RecoveryOutcome(rawOutcome));
      } catch (error) {
        try { pushStep(run.id, 'Watchdog recovery', `terminal outcome not recorded: ${error?.code ?? 'watchdog-recovery/error'} · ${String(error?.message ?? error)}`.slice(0, 1000)); } catch { /* never mask the outcome */ }
        return null;
      }
    };
    const failWatchdogRecovery = (error, phase) => {
      const code = error?.code ?? 'watchdog-recovery/checkpoint-failed';
      const message = error?.message ?? String(error);
      // Fail closed: never take the unsafe step without a verified checkpoint.
      // Release the reservation made above exactly as a pre-dispatch denial.
      if (v7BoundaryFacadeOn && v7Boundary) {
        try { v7Boundary.releasePromptClaim(restored.id, { reason: 'watchdog recovery checkpoint failed before dispatch' }); spendingMutated(); } catch { /* best effort */ }
      } else if (v7UnifiedSpendingOn && v7Spending) {
        try { v7Spending.releasePromptDispatch(restored.id, { reason: 'watchdog recovery checkpoint failed before dispatch' }); spendingMutated(); } catch { /* best effort */ }
      } else {
        try { v7Runtime?.releasePromptBudget?.(restored.id, { reason: 'watchdog recovery checkpoint failed before dispatch' }); } catch { /* best effort */ }
      }
      settleWatchdogRecovery({ status: 'blocked', error: message, code });
      pushStep(run.id, 'Watchdog recovery', `${phase}: ${code} · ${message}`.slice(0, 1000));
      return { status: 'blocked', error: `watchdog recovery ${phase} (${code}): ${message}`.slice(0, 1000), code };
    };
    if (v7RecoveryApi && typeof v7RecoveryApi.beginPromptDispatch === 'function') {
      try {
        v7Recovery = v7RecoveryApi.beginPromptDispatch(restored, {
          workerId: recoveryWorkerId,
        });
      } catch (error) {
        return failWatchdogRecovery(error, 'checkpoint failed before dispatch');
      }
    }
    for (const attachment of goalAttachmentRowsForPrompt(restored)) {
      try {
        const kind = Number(restored.attempts ?? 0) > 1 ? 'retry' : (restored.scheduled_for ? 'scheduled' : 'dispatch');
        const claimInput = { goalId: attachment.goal_id, actorId: runActorId(restored), kind, promptRunId: restored.id };
        let claim;
        if (v7Recovery && typeof v7RecoveryApi.commitPromptEffect === 'function') {
          // Fence-checked, idempotent durable write: replaying this same
          // (run, attempt, goal) receipt returns the stored claim instead of
          // consuming another Goal round.
          const committed = v7RecoveryApi.commitPromptEffect(restored.id, v7Recovery.fence, {
            effectId: `goal-dispatch:${restored.id}:${attachment.goal_id}:${Number(restored.attempts ?? 0) || 0}`,
            apply: () => {
              try { return goals.claimDispatch(claimInput); }
              catch (error) {
                // W572-O2: GoalService wrote its durable dispatch_blocked
                // event BEFORE throwing. Return a serializable blocked
                // sentinel so commitFencedEffect commits the audit event and
                // an idempotent receipt together instead of rolling the
                // event back; the rethrow below maps it to the normal
                // Goal-gate blocked outcome (no round was consumed).
                if (isGoalDispatchBlockedError(error, GoalError)) return goalDispatchBlockedReceipt(error);
                throw error;
              }
            },
          });
          const result = committed?.receipt?.result ?? {};
          if (result && result.schema === GOAL_DISPATCH_BLOCKED_RECEIPT) {
            // First run or receipt replay: record the block exactly once and
            // take the existing Goal-gate path without re-running the claim.
            throw goalDispatchBlockedError(result);
          }
          claim = result;
        } else {
          claim = goals.claimDispatch(claimInput);
        }
        pushStep(run.id, 'Goal dispatch claimed', `goal ${attachment.goal_id} · round ${claim.round}/${claim.maxRounds}`);
      } catch (error) {
        if (!(error instanceof GoalError) && error?.name !== 'GoalError') {
          settleWatchdogRecovery({ status: 'failed', error: error?.message ?? String(error), code: error?.code });
          throw error;
        }
        const reasons = (Array.isArray(error.details?.reasons) ? error.details.reasons : [{ code: error.code, message: error.message }])
          .map((reason) => ({ ...reason, goalId: attachment.goal_id }));
        try { v7Runtime?.releasePromptBudget?.(restored.id, { reason: 'goal dispatch gate blocked after the budget reservation' }); } catch { /* the outcome path also settles */ }
        if (v7UnifiedSpendingOn && v7Spending) {
          try {
            v7Spending.releasePromptDispatch(restored.id, { reason: 'goal dispatch gate blocked after the spending reservation' });
            spendingMutated();
          } catch { /* the outcome path also settles */ }
        }
        holdMetadataForBlockers(restored, reasons);
        pushStep(run.id, 'Goal gate', `dispatch blocked: ${reasons.map((reason) => reason.code).join(', ')}`.slice(0, 1000));
        return { status: 'waiting', error: `goal dispatch blocked: ${error.message}` };
      }
    }
    // V7.1 P0-03 execution policy — re-evaluate immediately before dispatch
    // with fresh facts (grant expiry/revocation, account switch, policy edits,
    // approval revocation all take effect; a queued retry cannot bypass them).
    let v7PolicyPreDispatch = null;
    if (v7BoundaryFacadeOn && v7Boundary) {
      // V7.1 P0-02: facade re-evaluates policy with fresh facts immediately
      // before dispatch. No second reservation is made (the claim-time one is
      // reused); a deny releases it exactly once.
      try { v7PolicyPreDispatch = v7Boundary.authorizePromptDispatch(restored); }
      catch (error) {
        v7PolicyPreDispatch = { allowed: false, decision: 'deny', code: error?.code ?? 'execution_policy/evaluation_failed',
          reasons: [{ code: error?.code ?? 'execution_policy/evaluation_failed', message: error?.message ?? 'execution policy evaluation failed' }] };
      }
      if (!v7PolicyPreDispatch || v7PolicyPreDispatch.allowed !== true) {
        const code = v7PolicyPreDispatch?.code ?? 'execution_policy/denied';
        const message = v7PolicyPreDispatch?.reasons?.[0]?.message ?? 'blocked by execution policy';
        try { v7Boundary.releasePromptClaim(restored.id, { reason: 'facade denied dispatch' }); spendingMutated(); } catch { /* best effort */ }
        settleWatchdogRecovery({ status: 'blocked', code, error: message });
        pushStep(run.id, 'Execution policy', `blocked before dispatch: ${code} · ${message}`.slice(0, 1000));
        return { status: 'blocked', error: `execution policy blocked dispatch (${code}): ${message}`.slice(0, 1000), code };
      }
    } else if (v7Policy.isEnforced()) {
      try { v7PolicyPreDispatch = v7Policy.evaluatePromptDispatch(restored, { phase: 'dispatch' }); }
      catch (error) {
        v7PolicyPreDispatch = { allowed: false, decision: 'deny', code: error?.code ?? 'execution_policy/evaluation_failed',
          reasons: [{ code: error?.code ?? 'execution_policy/evaluation_failed', message: error?.message ?? 'execution policy evaluation failed' }] };
      }
      if (!v7PolicyPreDispatch || v7PolicyPreDispatch.allowed !== true) {
        const code = v7PolicyPreDispatch?.code ?? 'execution_policy/denied';
        const message = v7PolicyPreDispatch?.reasons?.[0]?.message ?? 'blocked by execution policy';
        // Release any reservation made above: no dispatch happens.
        try { v7Runtime?.releasePromptBudget?.(restored.id, { reason: 'execution policy blocked before dispatch' }); } catch { /* best effort */ }
        if (v7UnifiedSpendingOn && v7Spending) {
          try { v7Spending.releasePromptDispatch(restored.id, { reason: 'execution policy blocked before dispatch' }); spendingMutated(); } catch { /* best effort */ }
        }
        settleWatchdogRecovery({ status: 'blocked', code, error: message });
        pushStep(run.id, 'Execution policy', `blocked before dispatch: ${code} · ${message}`.slice(0, 1000));
        return { status: 'blocked', error: `execution policy blocked dispatch (${code}): ${message}`.slice(0, 1000), code };
      }
    }
    // V10 R05 / SW-568 — fence-checked, idempotent dispatch-admission receipt.
    // The durable effect is the step write; replaying the same (run, attempt)
    // effect returns the stored receipt without writing twice, and a stale
    // fence can never admit a dispatch.
    if (v7Recovery && typeof v7RecoveryApi.commitPromptEffect === 'function') {
      let admissionFailure = null;
      try {
        v7RecoveryApi.commitPromptEffect(restored.id, v7Recovery.fence, {
          effectId: `prompt-dispatch:${restored.id}:${Number(restored.attempts ?? 0) || 0}`,
          apply: () => {
            pushStep(run.id, 'Watchdog recovery', `checkpoint cursor ${v7Recovery.cursor} · fence epoch ${v7Recovery.fence.epoch} · dispatch admitted`);
            return { admitted: true, cursor: v7Recovery.cursor, epoch: v7Recovery.fence.epoch };
          },
        });
      } catch (error) { admissionFailure = error; }
      if (admissionFailure) return failWatchdogRecovery(admissionFailure, 'dispatch admission refused');
    }
    let outcome;
    try {
      outcome = await innerWorker({ ...restored }, ctx);
      // W873: a verified/completed local run completes the lease; an aborted or
      // cancelled run releases it as cancelled; anything else is a failure
      // release. Terminal either way — the scheduler's next attempt uses a new
      // attempt-scoped local request id.
      localLeaseOutcome = outcome && ['succeeded', 'completed', 'verified', 'done', 'passed'].includes(outcome.status) && !ctx?.signal?.aborted
        ? 'succeeded'
        : ((ctx?.signal?.aborted || outcome?.status === 'cancelled') ? 'cancelled' : 'failed');
    } catch (error) {
      // A thrown worker is a failed dispatch: release the hold (no invented
      // usage) before the scheduler records its failed outcome.
      try {
        v7Runtime?.finalizePromptBudget?.(restored.id, {
          status: 'failed', error: error?.message ?? String(error), code: error?.code,
        }, { aborted: Boolean(ctx?.signal?.aborted), shutdown: ctx?.signal?.reason === 'shutdown' });
      } catch { /* never mask the worker error */ }
      if (v7UnifiedSpendingOn && v7Spending) {
        try {
          v7Spending.finalizePromptDispatch(restored.id, {
            status: 'failed', error: error?.message ?? String(error), code: error?.code,
          }, { aborted: Boolean(ctx?.signal?.aborted), shutdown: ctx?.signal?.reason === 'shutdown' });
          spendingMutated();
        } catch { /* never mask the worker error */ }
      }
      // V7.1 P0-01: record the failed real worker outcome for a lifecycle task
      // (only from the actual worker result path; never invents artifacts).
      try { v7Lifecycle?.recordPromptOutcome?.(restored, ctx, { status: 'failed', error: error?.message ?? String(error), code: error?.code }); } catch { /* bookkeeping must not mask the worker error */ }
      // V10 R05 / SW-568: close the durable checkpoint from the real failure
      // (reportLost on a terminal outcome; deferred while paused/shutdown).
      settleWatchdogRecovery({ status: 'failed', error: error?.message ?? String(error), code: error?.code });
      throw error;
    }
    // V7 C1: settle the reservation (reconcile or release) from the real outcome.
    try { v7Runtime?.finalizePromptBudget?.(restored.id, outcome, {
      aborted: Boolean(ctx?.signal?.aborted), shutdown: ctx?.signal?.reason === 'shutdown',
    }); } catch { /* bookkeeping must never change the outcome */ }
    if (v7UnifiedSpendingOn && v7Spending) {
      try {
        v7Spending.finalizePromptDispatch(restored.id, outcome, {
          aborted: Boolean(ctx?.signal?.aborted), shutdown: ctx?.signal?.reason === 'shutdown',
        });
        spendingMutated();
      } catch { /* bookkeeping must never change the outcome */ }
    }
    // V7 B4: record the terminal outcome (success or bounded failure signature)
    // with a truthful side-effect state. Nothing here acts on the decision.
    try { v7Runtime?.observePromptOutcome?.(restored.id, outcome); } catch { /* observation must never change the outcome */ }
    // V7.1 P0-01: record attempt/event/artifact/receipt only from the actual
    // scheduler worker result, validating the persisted attempt and lease.
    // Only lifecycle-linked prompt rows are affected; all others are no-ops.
    if (v7Lifecycle) {
      try { v7Lifecycle.recordPromptOutcome(restored, ctx, outcome); }
      catch (error) { pushStep(run.id, 'Lifecycle outcome', `bookkeeping error: ${error?.message ?? error}`.slice(0, 1000)); }
    }
    // V10 R05 / SW-568: fence-checked terminal record from the real outcome
    // (completeCheckpoint on success, reportLost on failure/blocked/cancelled,
    // left open for a later claim while paused/queued/waiting).
    settleWatchdogRecovery(outcome);
    return outcome;
    } finally {
      // Every exit after a successful acquire (return, policy/goal block, throw,
      // or a thrown innerWorker) releases the fenced lease. Release failures
      // are swallowed so they can never mask the real worker outcome.
      releaseSwarmLease();
      // W873: every exit after a successful local-model lease acquire releases
      // it (success completion, cancel or failure). Release failures are
      // swallowed so they never mask the real worker outcome.
      releaseLocalLease(localLeaseOutcome, 'prompt-dispatch-finished');
    }

  };
}
