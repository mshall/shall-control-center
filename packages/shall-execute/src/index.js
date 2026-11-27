// shall-execute — dispatch work items to eligible providers (spec §40–§47).
// Every dispatch passes BOTH gates in code before any provider is invoked:
//   1. classification guard (§135) — RESTRICTED content never leaves;
//   2. policy engine checkExecution (§45–§46) — category B providers must be
//      eligible AND authenticated; paid categories wait for authorization.
// The result is captured as a checkpoint with real evidence (§163).

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { DECISION } from '@shall/shall-policy';
import { guardAiRequest, classifyContent } from '@shall/shall-classification';

function now() { return new Date().toISOString(); }

export class ExecutionService {
  /**
   * @param db canonical store
   * @param policy PolicyEngine
   * @param runner injectable: async ({provider, prompt, cwd, timeoutMs}) => { output, exitCode, durationMs }
   */
  constructor(db, policy, runner = defaultRunner) {
    this.db = db;
    this.policy = policy;
    this.runner = runner;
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

  /**
   * Dispatch a work item to a provider. Returns a durable execution record.
   * Never throws away evidence: output hash + truncated excerpt are stored.
   */
  async dispatch({ workItemId, provider = 'codex', category = 'B', channel = 'subscription_provider', timeoutMs = 600_000, cwd }) {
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

    const execId = `ex_${randomUUID().slice(0, 8)}`;
    const prompt = [
      `You are working on Shall Control Center work item ${item.id}.`,
      `Title: ${item.title}`, '', item.description ?? '', '',
      'Produce the implementation plan and, where safe, the code. Be concise.',
    ].join('\n');
    this.#audit('execution.dispatched', { execId, workItemId, provider, category });
    const result = await this.runner({ provider, prompt, cwd: cwd ?? process.cwd(), timeoutMs });
    const outputHash = createHash('sha256').update(result.output ?? '').digest('hex');
    this.db.prepare(
      `INSERT INTO checkpoints (id, work_item_id, provider_id, context_version, status, milestone, summary_json)
       VALUES (?,?,?,?,?,?,?)`
    ).run(`cp_${randomUUID().slice(0, 8)}`, workItemId, elig.provider.id, 'v1',
      result.exitCode === 0 ? 'completed' : 'failed',
      `dispatch to ${provider}`,
      JSON.stringify({ execId, durationMs: result.durationMs, exitCode: result.exitCode, outputHash, outputExcerpt: (result.output ?? '').slice(0, 2000) }));
    this.#audit('execution.completed', { execId, workItemId, exitCode: result.exitCode, durationMs: result.durationMs, outputHash });
    return {
      status: result.exitCode === 0 ? 'completed' : 'failed',
      execId, durationMs: result.durationMs, exitCode: result.exitCode,
      outputHash, outputExcerpt: (result.output ?? '').slice(0, 2000),
    };
  }
  #audit(action, payload) {
    this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
      .run(`ae_${randomUUID().slice(0, 8)}`, action, JSON.stringify(payload));
  }
}

/** Real provider invocation — provider CLIs in unattended exec mode (verified eligible).
 * Binary names differ from provider kinds (kimi-cli → kimi); PATH includes the
 * user-space install locations so the runner works outside an interactive shell. */
const PROVIDER_BIN = { 'kimi-cli': 'kimi', 'cursor-agent': 'cursor-agent', claude: 'claude', codex: 'codex' };
const EXTRA_PATH = `${process.env.HOME}/.local/bin:${process.env.HOME}/.kimi-code/bin:${process.env.HOME}/Library/Application Support/shall-control-center/tools/bin`;

export function defaultRunner({ provider, prompt, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const bin = PROVIDER_BIN[provider] ?? provider;
    const args = provider === 'codex' ? ['exec', '--skip-git-repo-check', prompt] : ['-p', prompt];
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH}` } });
    let out = '', err = '', settled = false;
    const done = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} done({ output: out + err, exitCode: 124, durationMs: Date.now() - started }); }, timeoutMs);
    // Binary missing (ENOENT) or spawn failure must resolve, never throw uncaught (CI runners lack CLIs).
    child.on('error', (e) => done({ output: `spawn failed: ${e.message}`, exitCode: 127, durationMs: Date.now() - started }));
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      done({ output: (out || err).slice(0, 100_000), exitCode: code ?? 1, durationMs: Date.now() - started });
    });
  });
}
