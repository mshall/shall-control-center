// shall-providers — the formal provider adapter contract (REQ-015, spec
// §38–§46). Every execution provider — commercial CLI or local inference —
// is described by ONE adapter shape so the router, the executor and the UI
// all read the same truth:
//
//   capabilities  — what the provider can actually do (verified, not marketing)
//   compliance    — spec §40 rules: never bypass rate limits, never spoof
//                   client identity, never disguise automation; where
//                   unattended execution is not permitted, work becomes a
//                   durable QUEUED HANDOFF, not a trick.
//   costClass     — 'free-local' | 'subscription' | 'paid-api' (paid-api is
//                   never used without a scoped expiring authorization, ADR-004)
//
// `evaluateAdapter` combines the static contract with the LIVE providers row
// and returns an honest status: ready | handoff | blocked | unauthenticated.

/**
 * @typedef {Object} ProviderAdapter
 * @property {string} kind
 * @property {string} vendor
 * @property {'cli'|'local-engine'} transport
 * @property {'free-local'|'subscription'|'paid-api'} costClass
 * @property {{unattendedExec:boolean, interactive:boolean, codeExecution:boolean, modelSelection:boolean, streaming:boolean}} capabilities
 * @property {{unattended:'verified'|'unverified'|'forbidden', rateLimitRespect:string, identitySpoofing:false, automationDisguised:false, tosNotes:string}} compliance
 */

/** @type {ProviderAdapter[]} */
export const PROVIDER_ADAPTERS = [
  {
    kind: 'ollama-local', vendor: 'Ollama (this machine)', transport: 'local-engine', costClass: 'free-local',
    capabilities: { unattendedExec: true, interactive: true, codeExecution: false, modelSelection: true, streaming: true },
    compliance: {
      unattended: 'verified',
      rateLimitRespect: 'local engine — no external quota exists',
      identitySpoofing: false, automationDisguised: false,
      tosNotes: 'Models run fully on-device; licenses are per-model and recorded in the catalog.',
    },
  },
  {
    kind: 'codex', vendor: 'OpenAI', transport: 'cli', costClass: 'subscription',
    capabilities: { unattendedExec: true, interactive: true, codeExecution: true, modelSelection: false, streaming: false },
    compliance: {
      unattended: 'verified', // codex exec verified end-to-end in the §153 pilot
      rateLimitRespect: 'subscription quota enforced by OpenAI; CLI surfaces it and the Control Center backs off',
      identitySpoofing: false, automationDisguised: false,
      tosNotes: 'ChatGPT subscription; unattended exec uses the official CLI path only.',
    },
  },
  {
    kind: 'claude', vendor: 'Anthropic', transport: 'cli', costClass: 'subscription',
    capabilities: { unattendedExec: true, interactive: true, codeExecution: true, modelSelection: true, streaming: false },
    compliance: {
      unattended: 'verified',
      rateLimitRespect: 'subscription quota enforced by Anthropic; OAuth expiry tracked (re-login surfaced in UI)',
      identitySpoofing: false, automationDisguised: false,
      tosNotes: 'claude.ai OAuth via the official Claude Code CLI.',
    },
  },
  {
    kind: 'cursor-agent', vendor: 'Cursor', transport: 'cli', costClass: 'subscription',
    capabilities: { unattendedExec: true, interactive: true, codeExecution: true, modelSelection: true, streaming: true },
    compliance: {
      unattended: 'unverified', // authenticated, but unattended path not yet proven end-to-end
      rateLimitRespect: 'Cursor plan quota enforced by vendor',
      identitySpoofing: false, automationDisguised: false,
      tosNotes: 'Cursor subscription; unattended use stays queued until verified.',
    },
  },
  {
    kind: 'kimi-cli', vendor: 'Moonshot AI', transport: 'cli', costClass: 'subscription',
    capabilities: { unattendedExec: true, interactive: true, codeExecution: true, modelSelection: true, streaming: false },
    compliance: {
      unattended: 'unverified',
      rateLimitRespect: 'Kimi plan quota enforced by vendor',
      identitySpoofing: false, automationDisguised: false,
      tosNotes: 'Kimi Code CLI 2.8.1; READY probe verified, unattended execution not yet.',
    },
  },
  {
    kind: 'copilot', vendor: 'GitHub', transport: 'cli', costClass: 'subscription',
    capabilities: { unattendedExec: false, interactive: true, codeExecution: false, modelSelection: false, streaming: false },
    compliance: {
      unattended: 'forbidden', // gh copilot is interactive-suggest only; no unattended exec path
      rateLimitRespect: 'Copilot subscription quota enforced by GitHub',
      identitySpoofing: false, automationDisguised: false,
      tosNotes: 'Interactive suggestion CLI only — work routed here becomes a queued handoff for the owner.',
    },
  },
  {
    kind: 'deepseek-harness', vendor: 'DeepSeek', transport: 'desktop-app', costClass: 'subscription',
    capabilities: { unattendedExec: false, interactive: true, codeExecution: true, modelSelection: true, streaming: true },
    compliance: {
      unattended: 'forbidden',
      rateLimitRespect: 'DeepSeek Harness controls its own model access and subscription limits; Vanthor does not extract credentials or call a paid API',
      identitySpoofing: false, automationDisguised: false,
      tosNotes: 'Installed DeepSeek Harness is used through an owner-initiated structured handoff until an authorized programmatic interface is configured.',
    },
  },
];

export function getAdapter(kind) {
  return PROVIDER_ADAPTERS.find((a) => a.kind === kind) ?? null;
}

/**
 * Evaluate an adapter against the live providers-table row.
 * @param {ProviderAdapter} adapter
 * @param {{auth_status?:string, eligibility_json?:string}|null|undefined} row
 * @returns {{status:'ready'|'handoff'|'blocked'|'unauthenticated'|'unregistered', reasons:string[]}}
 */
export function evaluateAdapter(adapter, row) {
  const reasons = [];
  if (adapter.transport === 'local-engine') {
    reasons.push('local engine — runs on this machine with no external account');
    return { status: 'ready', reasons };
  }
  if (!row) return { status: 'unregistered', reasons: [`${adapter.kind} is not registered in the providers table`] };
  if (row.auth_status !== 'authenticated') {
    return { status: 'unauthenticated', reasons: [`${adapter.kind} is not authenticated — owner login required (interactive)`] };
  }
  const e = (() => { try { return JSON.parse(row.eligibility_json || '{}'); } catch { return {}; } })();

  if (adapter.compliance.unattended === 'forbidden') {
    reasons.push(`${adapter.kind} forbids unattended execution — work becomes a durable queued handoff (§40)`);
    return { status: 'handoff', reasons };
  }
  if (adapter.compliance.unattended !== 'verified' || !e.unattendedEligible) {
    reasons.push(`${adapter.kind} is authenticated but unattended execution is ${adapter.compliance.unattended} — queued handoff until verified (§40)`);
    return { status: 'handoff', reasons };
  }
  reasons.push(`${adapter.kind} authenticated${e.method ? ` via ${e.method}` : ''}; unattended execution verified`);
  return { status: 'ready', reasons };
}

/** Contract self-check used by tests: every adapter must be §40-clean. */
export function contractViolations() {
  const out = [];
  for (const a of PROVIDER_ADAPTERS) {
    if (a.compliance.identitySpoofing !== false) out.push(`${a.kind}: identity spoofing flag must be false`);
    if (a.compliance.automationDisguised !== false) out.push(`${a.kind}: automation disguise flag must be false`);
    if (!['verified', 'unverified', 'forbidden'].includes(a.compliance.unattended)) out.push(`${a.kind}: invalid unattended value`);
    if (!['free-local', 'subscription', 'paid-api'].includes(a.costClass)) out.push(`${a.kind}: invalid cost class`);
    if (a.costClass === 'paid-api') out.push(`${a.kind}: paid-api adapters must not be registered without ADR-004 authorization`);
  }
  return out;
}
