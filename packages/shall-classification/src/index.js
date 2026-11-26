// shall-classification — data classes and flow enforcement (spec §135–§136).
// Enforcement lives in code, never in prompts. Ordinary AI workflows must not
// access RESTRICTED data; classification applies to prompts, files, repos,
// attachments, context, indexes, embeddings, messages, checkpoints, artifacts,
// docs, exports, backups and provider fallback (§135).

export const DATA_CLASSES = Object.freeze([
  'PUBLIC',
  'INTERNAL',
  'CONFIDENTIAL',
  'HIGHLY_CONFIDENTIAL',
  'RESTRICTED',
]);

// Where classified data may flow. Channels are ordered by trust boundary.
export const FLOW_CHANNELS = Object.freeze([
  'local_model',            // on-device inference (Ollama etc.)
  'subscription_provider',  // existing subscription coding clients (claude, codex, …)
  'paid_api',               // separately billed AI APIs (category C — disabled by default)
  'export',                 // files leaving the machine (reports, artifacts)
  'backup',                 // backup/DR payloads
]);

/**
 * Default flow matrix (§135 + ADR-004):
 * - PUBLIC/INTERNAL may flow anywhere the spending policy allows.
 * - CONFIDENTIAL: local + subscription providers only, never paid APIs by default.
 * - HIGHLY_CONFIDENTIAL: local inference only; export/backup require approval.
 * - RESTRICTED: never flows to any AI channel — ordinary AI workflows must not
 *   access it (§135). Backup allowed only encrypted with approval (out of scope here).
 */
export const DEFAULT_FLOW_MATRIX = Object.freeze({
  PUBLIC:               { local_model: true,  subscription_provider: true,  paid_api: true,  export: true,  backup: true  },
  INTERNAL:             { local_model: true,  subscription_provider: true,  paid_api: true,  export: true,  backup: true  },
  CONFIDENTIAL:         { local_model: true,  subscription_provider: true,  paid_api: false, export: true,  backup: true  },
  HIGHLY_CONFIDENTIAL:  { local_model: true,  subscription_provider: false, paid_api: false, export: 'approval_required', backup: 'approval_required' },
  RESTRICTED:           { local_model: false, subscription_provider: false, paid_api: false, export: false, backup: 'approval_required' },
});

/**
 * Check whether data of `dataClass` may flow through `channel`.
 * Returns { decision: 'allow'|'deny'|'approval_required', reason }.
 */
export function checkFlow({ dataClass, channel, matrix = DEFAULT_FLOW_MATRIX }) {
  if (!DATA_CLASSES.includes(dataClass)) return { decision: 'deny', reason: `unknown data class: ${dataClass}` };
  if (!FLOW_CHANNELS.includes(channel)) return { decision: 'deny', reason: `unknown channel: ${channel}` };
  const rule = matrix[dataClass][channel];
  if (rule === true) return { decision: 'allow', reason: `${dataClass} → ${channel} permitted by default matrix` };
  if (rule === 'approval_required') return { decision: 'approval_required', reason: `${dataClass} → ${channel} requires explicit human approval` };
  return { decision: 'deny', reason: `${dataClass} must not flow to ${channel} (spec §135)` };
}

/**
 * Guard an AI request: classify the payload first, then enforce the flow.
 * `contentClassifier` is an optional caller-supplied function returning a
 * DATA_CLASS for the payload; without it the caller must pass `dataClass`.
 * Returns { decision, dataClass, reason }.
 */
export function guardAiRequest({ payload, dataClass, channel, contentClassifier, matrix }) {
  const cls = dataClass ?? (contentClassifier ? contentClassifier(payload) : null);
  if (!cls) return { decision: 'deny', dataClass: null, reason: 'unclassified content is denied by default — classify before sending (§135)' };
  const flow = checkFlow({ dataClass: cls, channel, matrix });
  return { ...flow, dataClass: cls };
}

/** Simple deterministic classifier for the most dangerous case: credentials & secrets → RESTRICTED. */
const RESTRICTED_PATTERNS = [
  /\b(api[_-]?key|secret|password|passwd|private[_-]?key)\b/i,
  /-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,                       // AWS access key id
  /\b(ghp|gho|github_pat)_[A-Za-z0-9]{20,}\b/,  // GitHub tokens
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, // JWT
  /\bBearer [A-Za-z0-9._-]{20,}\b/i,
];

export function classifyContent(text) {
  if (typeof text !== 'string' || text.length === 0) return 'INTERNAL';
  for (const re of RESTRICTED_PATTERNS) {
    if (re.test(text)) return 'RESTRICTED';
  }
  return 'INTERNAL';
}
