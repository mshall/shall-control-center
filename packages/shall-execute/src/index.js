// shall-execute — dispatch work items to eligible providers (spec §40–§47).
//
// Every dispatch passes these gates in code before any provider is invoked:
//   1. classification guard (§135) — RESTRICTED content never leaves;
//   2. provider eligibility + policy engine (§40, §45–§46);
//   3. an explicit, immutable execution context tied to the item's project;
//   4. an authorized repository/worktree directory (never process.cwd()).
//
// A zero exit code is recorded as an *unverified provider run*. It is not a
// completion claim and never advances the work item to done.

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DECISION } from '@shall/shall-policy';
import { guardAiRequest, classifyContent } from '@shall/shall-classification';
import {
  createExecutionContext, persistExecutionContext, resolveExecutionDirectory,
  ExecutionContextError,
} from './context.js';
import { buildExecutionEnvironment, ensureExecutionEnvironment } from './executionEnvironment.js';

export * from './context.js';
export * from './executionEnvironment.js';
export * from './worktrees.js';
export * from './resources.js';
export * from './cezarBridge.js';
export * from './toolPolicy.js';
export { DurablePromptScheduler } from './scheduler.js';
export {
  LocalCodingAgent, CodingAgentError, ollamaCodingModel, defaultVerificationCommand,
  validateAllowedArgv, runAllowedCommand, captureWorkspaceSnapshot, validateToolCall, resolveInsideRoot,
} from './codingAgent.js';

function git(directory, args, env) {
  const r = spawnSync('git', ['-C', directory, ...args], {
    encoding: 'utf8', timeout: 5000, ...(env ? { env } : {}),
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function collectGitEvidence(directory, { env } = {}) {
  const porcelain = git(directory, ['status', '--porcelain=v1'], env);
  const changed = porcelain ? porcelain.split('\n').filter(Boolean).map((line) => line.slice(3)) : [];
  const diff = git(directory, ['diff', '--no-ext-diff', '--binary'], env);
  return {
    gitRev: git(directory, ['rev-parse', 'HEAD'], env),
    branch: git(directory, ['branch', '--show-current'], env),
    changedFiles: changed,
    dirty: changed.length > 0,
    diffExcerpt: (diff ?? '').slice(0, 20_000),
    diffHash: createHash('sha256').update(diff ?? '').digest('hex'),
  };
}

export class ExecutionService {
  /**
   * @param db canonical store
   * @param policy PolicyEngine
   * @param runner injectable: async ({provider, prompt, cwd, timeoutMs, signal, context}) => { output, exitCode, durationMs, cancelled? }
   * @param {{environmentTempRoot?:string, spending?:object}} [options] root for per-execution HOME/TMPDIR
   *   and an optional unified-spending holder ({current:null|{spending,legacyBudgetGuard}})
   */
  constructor(db, policy, runner = defaultRunner, options = {}) {
    this.db = db;
    this.policy = policy;
    this.runner = runner;
    this.environmentTempRoot = typeof options.environmentTempRoot === 'string' && options.environmentTempRoot
      ? options.environmentTempRoot : null;
    this.spending = options.spending ?? null;
    this.activeExecutions = new Set();
  }

  /** Is a provider usable right now? Evidence-based, from the providers table. */
  providerEligibility(kind) {
    const row = this.db.prepare('SELECT * FROM providers WHERE kind = ?').get(kind);
    if (!row) return { eligible: false, reason: `provider '${kind}' is not registered` };
    if (row.auth_status !== 'authenticated') return { eligible: false, reason: `provider '${kind}' is not authenticated (see BLOCKERS)` };
    const e = JSON.parse(row.eligibility_json || '{}');
    if (!e.unattendedEligible) return { eligible: false, reason: `provider '${kind}' has no verified unattended-execution eligibility (spec §40)` };
    return { eligible: true, provider: row };
  }

  #defaultContext(item) {
    const owner = this.db.prepare(`
      SELECT u.id FROM users u
      JOIN org_members m ON m.user_id = u.id
      JOIN organizations o ON o.id = m.org_id
      JOIN workspaces w ON w.org_id = o.id
      JOIN projects p ON p.workspace_id = w.id
      WHERE p.id = ? AND u.status = 'active'
      ORDER BY CASE u.role WHEN 'org_owner' THEN 0 ELSE 1 END, u.created_at
      LIMIT 1`).get(item.project_id);
    if (!owner) throw new ExecutionContextError('context/owner-missing', 'no active organization member can initiate this execution');
    return createExecutionContext(this.db, { projectId: item.project_id, mode: 'execute' }, { ownerId: owner.id });
  }

  /**
   * The optional holder passed by the composition root stays null while the
   * unified flag is OFF, so the legacy direct-execute flow is unchanged. When
   * present it must expose a synchronous reserve/finalize direct-execution gate.
   */
  #spendingGate() {
    const holder = this.spending && typeof this.spending === 'object' && 'current' in this.spending
      ? this.spending.current : this.spending;
    if (!holder) return null;
    const spending = holder.spending && holder.spending.enabled === true
      ? holder.spending : (holder.enabled === true ? holder : null);
    if (!spending || typeof spending.reserveDirectExecute !== 'function'
      || typeof spending.finalizeDirectExecute !== 'function') return null;
    return {
      spending,
      legacyBudgetGuard: typeof holder.legacyBudgetGuard === 'function' ? holder.legacyBudgetGuard : null,
    };
  }

  /**
   * Dispatch a work item to a provider. Returns a durable execution record.
   * `completed` here means only that the provider process exited zero; the
   * `verified` field is always false because no task-specific verification
   * has been performed by this service.
   */
  async dispatch({
    workItemId, provider = 'codex', category = 'B', channel = 'subscription_provider', timeoutMs, context, signal, progress,
    environmentMode = 'isolated', directExecute = false,
  }) {
    const item = this.db.prepare('SELECT * FROM work_items WHERE id = ?').get(workItemId);
    if (!item) throw new Error(`work item not found: ${workItemId}`);

    // Gate 1: classification (§135)
    const guard = guardAiRequest({ payload: item.description ?? item.title, channel, contentClassifier: classifyContent });
    if (guard.decision === 'deny') {
      this.#audit('execution.blocked_classification', { workItemId, dataClass: guard.dataClass });
      return { status: 'blocked', reason: guard.reason, dataClass: guard.dataClass };
    }

    // Gate 2: provider eligibility (§40)
    const elig = this.providerEligibility(provider);
    if (!elig.eligible) {
      this.#audit('execution.blocked_provider', { workItemId, provider, reason: elig.reason });
      return { status: 'blocked', reason: elig.reason };
    }

    // Gate 3: spending policy (§45–§46)
    const check = this.policy.checkExecution({ category, scope: 'tenant', scopeId: 'personal' });
    if (check.decision !== DECISION.ALLOW) {
      this.#audit('execution.blocked_policy', { workItemId, decision: check.decision, reason: check.reason });
      return { status: check.decision === DECISION.WAITING ? 'waiting_for_authorized_execution_capacity' : 'blocked', reason: check.reason };
    }

    // Gate 4: explicit, immutable context. A caller-supplied context cannot
    // name another project: it must match the work item's own project.
    let ctx;
    try {
      ctx = context ?? this.#defaultContext(item);
      if (ctx.projectId !== item.project_id) {
        throw new ExecutionContextError('context/project-mismatch', 'work item does not belong to the execution context project');
      }
      // The immutable context must carry the item project's own DB-derived
      // hierarchy and an active initiating user from that tenant. A context
      // copied or edited from another project/workspace/user is refused — the
      // initiator is the execution's attribution and must be re-validated here.
      const hierarchy = this.db.prepare(`
        SELECT p.id, p.workspace_id, w.org_id, o.tenant_id
        FROM projects p
        JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id
        WHERE p.id = ?`).get(item.project_id);
      if (!hierarchy
        || ctx.workspaceId !== hierarchy.workspace_id
        || ctx.organizationId !== hierarchy.org_id
        || ctx.tenantId !== hierarchy.tenant_id) {
        throw new ExecutionContextError('context/scope-mismatch', 'execution context does not match the work item project workspace/organization/tenant');
      }
      const initiator = typeof ctx.initiatingUserId === 'string' && ctx.initiatingUserId
        ? this.db.prepare('SELECT id, tenant_id, status FROM users WHERE id = ?').get(ctx.initiatingUserId)
        : null;
      if (!initiator || initiator.status !== 'active' || initiator.tenant_id !== hierarchy.tenant_id) {
        throw new ExecutionContextError('context/initiator-invalid', 'execution context initiating user is not active in the project tenant');
      }
      const initiatorAccount = this.db.prepare('SELECT id, status FROM shall_accounts WHERE user_id = ?').get(initiator.id);
      if (initiatorAccount && initiatorAccount.status !== 'active') {
        throw new ExecutionContextError('context/initiator-inactive', 'execution context initiating account is not active');
      }
      if (ctx.mode !== 'execute' && ctx.mode !== 'plan') {
        throw new ExecutionContextError('context/mode-not-executable', `mode '${ctx.mode}' may not execute engineering operations`);
      }
      if (ctx.permissionProfile === 'ask-only' || ctx.permissionProfile === 'read-only') {
        throw new ExecutionContextError('context/permission-denied', `permission profile '${ctx.permissionProfile}' does not permit provider execution`);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#audit('execution.blocked_context', { workItemId, reason });
      return { status: 'blocked', reason };
    }

    // Gate 4b (V7.1 P0-04 / SW-377): when the ONE unified SpendingAuthority is
    // active, direct work-item execution reserves its bounded maximum BEFORE
    // any context/checkpoint row, environment or provider side effect. The
    // identity is execution:<ctx.executionId>, shared with the facade claim so
    // the reservation is made exactly once, and a settled replay is refused.
    const spend = this.#spendingGate();
    let spending = null;
    let settleSpending = null;
    if (spend && directExecute === true) {
      if (this.activeExecutions.has(ctx.executionId)) {
        return { status: 'blocked', blocked: true, code: 'spending_already_in_flight',
          reason: 'this execution is already in flight; refusing a second dispatch',
          spending: { allowed: false, code: 'spending_already_in_flight' } };
      }
      let gate = null;
      if (spend.legacyBudgetGuard) {
        try { gate = spend.legacyBudgetGuard(); }
        catch (error) { gate = { allowed: false, code: 'legacy_budget_guard_error', reason: error instanceof Error ? error.message : String(error) }; }
      }
      if (!gate) {
        try { gate = spend.spending.reserveDirectExecute({ workItemId, executionId: ctx.executionId, provider }); }
        catch (error) { gate = { allowed: false, code: error?.code ?? 'spending_gate_error', reason: error instanceof Error ? error.message : String(error) }; }
      }
      if (!gate || gate.allowed !== true) {
        if (gate && typeof spend.spending.recordAdmissionBlock === 'function'
          && typeof gate.code === 'string' && gate.code.startsWith('legacy_')) {
          try {
            spend.spending.recordAdmissionBlock({
              code: gate.code, reason: gate.reason, executionId: ctx.executionId,
              workItemId, projectId: ctx.projectId, amountMinor: null,
            });
          } catch { /* best effort audit */ }
        }
        return { status: 'blocked', blocked: true, code: gate?.code ?? 'spending_blocked',
          reason: gate?.reason ?? gate?.message ?? 'the unified SpendingAuthority refused the reservation',
          spending: gate ?? { allowed: false, code: 'spending_blocked' } };
      }
      spending = gate;
      this.activeExecutions.add(ctx.executionId);
      settleSpending = (outcome) => {
        try {
          return spend.spending.finalizeDirectExecute(ctx.executionId, outcome);
        } catch (error) {
          return { ok: false, code: error?.code ?? 'spending_settle_failed', reason: error instanceof Error ? error.message : String(error) };
        } finally {
          this.activeExecutions.delete(ctx.executionId);
        }
      };
    }

    // Gate 5: authorized repository/worktree. No process.cwd() fallback.
    let target;
    try {
      target = resolveExecutionDirectory(this.db, ctx);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#audit('execution.blocked_directory', { workItemId, executionId: ctx.executionId, reason });
      settleSpending?.({ status: 'blocked', code: error.code ?? 'directory/invalid' });
      return { status: 'blocked', reason, code: error.code ?? 'directory/invalid' };
    }

    let contextRowId;
    // Gate 6: per-execution OS environment. 'isolated' (default) never inherits
    // owner credentials or host secrets; only the runtime's verified instance
    // owner / auth-unconfigured legacy path passes environmentMode:'legacy'.
    let executionEnvironment;
    try {
      executionEnvironment = buildExecutionEnvironment(ctx, {
        mode: environmentMode,
        tempRoot: this.environmentTempRoot ?? undefined,
      });
      ensureExecutionEnvironment(executionEnvironment);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#audit('execution.blocked_environment', { workItemId, executionId: ctx.executionId, reason });
      settleSpending?.({ status: 'blocked', code: error.code ?? 'environment/invalid' });
      return { status: 'blocked', reason, code: error.code ?? 'environment/invalid' };
    }

    try {
      contextRowId = persistExecutionContext(this.db, ctx, { workItemId });
    } catch (error) {
      const reason = `could not persist execution context: ${error.message}`;
      this.#audit('execution.blocked_context', { workItemId, reason });
      settleSpending?.({ status: 'blocked', code: 'context/persist-failed' });
      return { status: 'blocked', reason };
    }

    const execId = `ex_${randomUUID().slice(0, 8)}`;
    const effectiveTimeout = Math.min(timeoutMs ?? ctx.executionPolicy.timeoutMs, ctx.executionPolicy.timeoutMs);
    const prompt = [
      `You are working on Shall Control Center work item ${item.id} in project ${ctx.projectId}.`,
      `Repository: ${target.repository.name}; worktree: ${target.directory}; branch: ${target.branch ?? 'unknown'}.`,
      `Title: ${item.title}`, '', item.description ?? '', '',
      'Produce the implementation in the authorized working directory. Run the relevant tests and report the exact commands and results.',
      'Only change files inside the authorized working directory. Do not modify credentials, deployment policy or files outside the project.',
    ].join('\n');
    this.#audit('execution.dispatched', {
      execId, executionId: ctx.executionId, workItemId, provider, category,
      projectId: ctx.projectId, repositoryId: ctx.repositoryId, worktreeId: ctx.worktreeId,
      contextId: contextRowId,
    });
    try { progress?.('dispatch', `provider ${provider} in ${target.directory}`); } catch { /* progress must not break dispatch */ }

    let result;
    try {
      result = await this.runner({
        provider, prompt, cwd: target.directory, timeoutMs: effectiveTimeout, signal, context: ctx,
        environment: executionEnvironment,
      });
    } catch (error) {
      result = { output: error instanceof Error ? error.message : String(error), exitCode: 1, durationMs: 0 };
    }
    const outputHash = createHash('sha256').update(result.output ?? '').digest('hex');
    const cancelled = Boolean(result.cancelled || signal?.aborted);
    const cpStatus = cancelled ? 'cancelled' : result.exitCode === 0 ? 'unverified' : 'failed';
    const gitEvidence = collectGitEvidence(target.directory, { env: executionEnvironment.env });
    const summary = {
      execId, executionId: ctx.executionId, contextId: contextRowId, contextHash: ctx.contextHash,
      projectId: ctx.projectId, repositoryId: ctx.repositoryId, worktreeId: ctx.worktreeId,
      directory: target.directory, durationMs: result.durationMs, exitCode: result.exitCode,
      outputHash, outputExcerpt: (result.output ?? '').slice(0, 2000),
      verification: 'unverified', git: gitEvidence,
    };
    this.db.prepare(
      `INSERT INTO checkpoints (id, work_item_id, agent_id, provider_id, model_id, device_id, context_version, status, milestone,
         git_rev, branch, worktree, changed_files_json, summary_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      `cp_${randomUUID().slice(0, 8)}`, workItemId, ctx.agentId, elig.provider.id, null, null, ctx.contextHash, cpStatus,
      cancelled ? `cancelled dispatch to ${provider}` : result.exitCode === 0 ? `provider exited zero — awaiting task-specific verification` : `dispatch to ${provider} failed`,
      gitEvidence.gitRev, gitEvidence.branch, target.directory, JSON.stringify(gitEvidence.changedFiles), JSON.stringify(summary),
    );
    this.#audit(cancelled ? 'execution.cancelled' : 'execution.completed', {
      execId, executionId: ctx.executionId, workItemId, exitCode: result.exitCode,
      durationMs: result.durationMs, outputHash, verified: false,
    });
    const spendingResult = settleSpending
      ? settleSpending({ status: cancelled ? 'cancelled' : result.exitCode === 0 ? 'completed' : 'failed', exitCode: result.exitCode, durationMs: result.durationMs })
      : null;
    if (cancelled) return { status: 'cancelled', execId, executionId: ctx.executionId, durationMs: result.durationMs ?? 0, ...(spendingResult ? { spending: spendingResult } : {}) };
    return {
      status: result.exitCode === 0 ? 'completed' : 'failed',
      verified: false, verification: 'unverified',
      execId, executionId: ctx.executionId, contextId: contextRowId, contextHash: ctx.contextHash,
      directory: target.directory, projectId: ctx.projectId, repositoryId: ctx.repositoryId, worktreeId: ctx.worktreeId,
      durationMs: result.durationMs, exitCode: result.exitCode, outputHash,
      outputExcerpt: (result.output ?? '').slice(0, 2000), git: gitEvidence,
      ...(spendingResult ? { spending: spendingResult } : {}),
    };
  }
  #audit(action, payload) {
    this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
      .run(`ae_${randomUUID().slice(0, 8)}`, action, JSON.stringify(payload));
  }
}

/** Real provider invocation — provider CLIs in unattended exec mode. */
const PROVIDER_BIN = { 'kimi-cli': 'kimi', 'cursor-agent': 'cursor-agent', claude: 'claude', codex: 'codex' };
const EXTRA_PATH = `${process.env.HOME}/.local/bin:${process.env.HOME}/.kimi-code/bin:${process.env.HOME}/Library/Application Support/shall-control-center/tools/bin`;

export function defaultRunner({ provider, prompt, cwd, timeoutMs, signal, context, environment }) {
  return new Promise((resolve) => {
    if (!cwd || !existsSync(cwd)) {
      resolve({ output: 'runner refused: authorized working directory is missing', exitCode: 126, durationMs: 0 });
      return;
    }
    const started = Date.now();
    const bin = PROVIDER_BIN[provider] ?? provider;
    const args = provider === 'codex' ? ['exec', '--skip-git-repo-check', prompt] : ['-p', prompt];
    // Per-execution environment (V6.4 A09). A caller that handed us a context
    // but no environment still gets the safe isolated policy, never host env.
    let childEnv;
    let isolatedEnvironment = null;
    try {
      if (environment && typeof environment === 'object' && environment.env && typeof environment.env === 'object') {
        childEnv = { ...environment.env };
        if (environment.mode === 'isolated') isolatedEnvironment = environment;
        if (environment.mode === 'legacy') childEnv.PATH = `${EXTRA_PATH}:${childEnv.PATH}`;
      } else if (context) {
        isolatedEnvironment = buildExecutionEnvironment(context, { mode: 'isolated' });
        childEnv = { ...isolatedEnvironment.env };
      } else {
        // No context: non-execution internal caller; preserve the pre-existing
        // owner-PATH behaviour of this exported helper.
        childEnv = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH}` };
      }
      if (isolatedEnvironment) ensureExecutionEnvironment(isolatedEnvironment);
    } catch (error) {
      resolve({ output: `runner refused: could not build execution environment: ${error.message}`, exitCode: 126, durationMs: 0 });
      return;
    }
    let child;
    try {
      child = spawn(bin, args, {
        cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
        env: childEnv,
      });
    } catch (error) {
      resolve({ output: `spawn failed: ${error.message}`, exitCode: 127, durationMs: 0 });
      return;
    }
    let out = '', err = '', settled = false;
    const killTree = (sig) => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        try { child.kill(sig); } catch { /* already gone */ }
      }
    };
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const onAbort = () => {
      killTree('SIGTERM');
      setTimeout(() => killTree('SIGKILL'), 1500).unref?.();
      done({ output: out + err, exitCode: 130, durationMs: Date.now() - started, cancelled: true });
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      killTree('SIGKILL');
      done({ output: out + err, exitCode: 124, durationMs: Date.now() - started });
    }, timeoutMs);
    child.on('error', (e) => done({ output: `spawn failed: ${e.message}`, exitCode: 127, durationMs: Date.now() - started }));
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      done({ output: (out || err).slice(0, 100_000), exitCode: code ?? 1, durationMs: Date.now() - started });
    });
  });
}
