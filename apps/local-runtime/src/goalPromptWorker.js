// Shall Control Center — goal-aware prompt worker admission/outcome gate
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
      return { status: 'blocked', error: `lifecycle admission blocked: ${v7LifecycleAdmission.reason ?? v7LifecycleAdmission.code}`, code: v7LifecycleAdmission.code };
    }
    // V7 B4 (opt-in): a watchdog escalation blocks ONLY admission — never a
    // kill, cancel or reassignment. The owner can acknowledge it explicitly.
    let v7WatchdogGate = null;
    try { v7WatchdogGate = v7Runtime?.watchdogAdmissionDecision?.(restored.id) ?? null; } catch { v7WatchdogGate = null; }
    if (v7WatchdogGate && v7WatchdogGate.blocked === true) {
      pushStep(run.id, 'Watchdog admission', `blocked: ${v7WatchdogGate.code} · ${v7WatchdogGate.reason ?? 'escalated'}`.slice(0, 1000));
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
    } else if (!(v7BoundaryFacadeOn && v7Boundary)) {
      try { v7BudgetGate = v7Runtime?.reservePromptBudget?.(restored) ?? null; } catch (error) {
        v7BudgetGate = { allowed: false, code: 'budget_gate_error', reason: error?.message ?? String(error) };
      }
      if (v7BudgetGate && v7BudgetGate.allowed === false) {
        holdPromptForBudget(restored, v7BudgetGate);
        return { status: 'waiting', error: `budget hold: ${v7BudgetGate.code ?? 'budget_blocked'} — ${v7BudgetGate.reason ?? ''}`.slice(0, 1000) };
      }
    }
    for (const attachment of goalAttachmentRowsForPrompt(restored)) {
      try {
        const kind = Number(restored.attempts ?? 0) > 1 ? 'retry' : (restored.scheduled_for ? 'scheduled' : 'dispatch');
        const claim = goals.claimDispatch({ goalId: attachment.goal_id, actorId: runActorId(restored), kind, promptRunId: restored.id });
        pushStep(run.id, 'Goal dispatch claimed', `goal ${attachment.goal_id} · round ${claim.round}/${claim.maxRounds}`);
      } catch (error) {
        if (!(error instanceof GoalError) && error?.name !== 'GoalError') throw error;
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
        pushStep(run.id, 'Execution policy', `blocked before dispatch: ${code} · ${message}`.slice(0, 1000));
        return { status: 'blocked', error: `execution policy blocked dispatch (${code}): ${message}`.slice(0, 1000), code };
      }
    }
    let outcome;
    try {
      outcome = await innerWorker({ ...restored }, ctx);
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
    return outcome;

  };
}
