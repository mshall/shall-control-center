// V6.5 local tools — pure per-prompt tool selection + policy gate.
//
// The composer Tools picker produces plugin adapter tool names (for example
// "git.status"). A prompt may carry an explicit allow-list plus workspace /
// project / agent restrictions. This module owns the *pure* half:
//   - normalize the untrusted request / metadata shape
//   - validate a selection against the enabled plugin tool registry + scope
//   - turn it into a JSON-serializable policy object for the worker context
//   - decide whether one tool attempt is allowed
//
// It does no I/O and imports nothing. `app.js` supplies the live enabled tool
// registry and project/workspace facts; the scheduler supplies the persisted
// selection from prompt_runs.metadata_json to the worker context.
//
// Legacy prompts (no `toolSelection` metadata) stay unrestricted: their policy
// is `{ enforced:false, allowedTools:null }`. An explicit empty allow-list is
// `{ enforced:true, allowedTools:[] }` and denies every tool — absence and
// "deny all" are deliberately different states.

export const TOOL_SELECTION_VERSION = 1;
export const TOOL_SELECTION_METADATA_KEY = 'toolSelection';
export const MAX_ALLOWED_TOOLS = 64;
export const TOOL_RESTRICTION_SLOTS = Object.freeze(['workspace', 'project', 'agent']);
// Plugin tool names are `${adapterId}.${actionId}` (action ids may contain
// dots, e.g. "github.repos.list"). The exact enabled-registry membership test
// is the real gate; this pattern only rejects obviously malformed input.
export const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;

function scalarText(value, max) {
  if (typeof value === 'string') return value.trim().slice(0, max);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max);
  return '';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalize `{workspace,project,agent}` restriction slots. Each slot becomes
 * `{id,label}` or null; unknown keys, non-scalar ids and over-long text are
 * dropped/bounded. Flat `workspaceId`/`workspaceName` aliases are accepted.
 */
export function normalizeToolRestrictions(input = {}) {
  const src = isPlainObject(input) ? input : {};
  const out = { workspace: null, project: null, agent: null };
  for (const key of TOOL_RESTRICTION_SLOTS) {
    let raw = src[key];
    if (raw === undefined) {
      const id = scalarText(src[`${key}Id`], 200);
      const label = scalarText(src[`${key}Label`] ?? src[`${key}Name`], 200);
      raw = id || label ? { id: id || null, label: label || null } : null;
    }
    if (raw == null || raw === '') continue;
    let id = '';
    let label = '';
    if (typeof raw === 'string' || typeof raw === 'number') {
      id = scalarText(raw, 200);
      label = id;
    } else if (isPlainObject(raw)) {
      id = scalarText(raw.id, 200);
      label = scalarText(raw.label, 200);
    }
    if (!id && !label) continue;
    out[key] = { id: id || label, label: label || id };
  }
  return out;
}

function selectionError(code, error) {
  return { ok: false, code, error };
}

/**
 * Parse an untrusted request / stored selection.
 * Accepts `{allowedTools, restrictions?}` or a bare allowedTools array.
 * Returns `{ok:true, selection}` with the canonical persisted shape, or
 * `{ok:false, code, error}`.
 */
export function parseToolSelectionInput(input) {
  let raw = input;
  if (Array.isArray(raw)) raw = { allowedTools: raw };
  if (!isPlainObject(raw)) {
    return selectionError('tools/invalid-selection', 'toolSelection must be an object with an allowedTools array');
  }
  if (!Array.isArray(raw.allowedTools)) {
    return selectionError('tools/invalid-selection', 'toolSelection.allowedTools must be an array of enabled plugin tool names');
  }
  if (raw.allowedTools.length > MAX_ALLOWED_TOOLS) {
    return selectionError('tools/invalid-selection', `toolSelection.allowedTools may list at most ${MAX_ALLOWED_TOOLS} tools`);
  }
  const allowedTools = [];
  const seen = new Set();
  for (const value of raw.allowedTools) {
    if (typeof value !== 'string') {
      return selectionError('tools/invalid-selection', 'toolSelection.allowedTools must contain only tool name strings');
    }
    const name = value.trim();
    if (!name || name.length > 160 || !TOOL_NAME_PATTERN.test(name)) {
      return selectionError('tools/invalid-selection', 'toolSelection.allowedTools contains an invalid tool name (expected a discovered plugin tool such as "git.status")');
    }
    if (seen.has(name)) continue;
    seen.add(name);
    allowedTools.push(name);
  }
  const restrictions = normalizeToolRestrictions(
    raw.restrictions !== undefined ? raw.restrictions : (raw.toolRestrictions !== undefined ? raw.toolRestrictions : {}),
  );
  return {
    ok: true,
    selection: { version: TOOL_SELECTION_VERSION, mode: 'allow-list', allowedTools, restrictions },
  };
}

/**
 * Read the persisted tool selection from prompt metadata (object or raw
 * metadata_json string). `present:false` is the legacy, unrestricted state.
 * A present-but-malformed value yields `{present:true, selection:null, error}`
 * so callers can fail closed instead of silently treating it as legacy.
 */
export function readToolSelection(metadata) {
  let meta = metadata;
  if (typeof meta === 'string') {
    try { meta = JSON.parse(meta); } catch { meta = null; }
  }
  if (!isPlainObject(meta) || !Object.prototype.hasOwnProperty.call(meta, TOOL_SELECTION_METADATA_KEY) || meta[TOOL_SELECTION_METADATA_KEY] == null) {
    return { present: false, selection: null, error: null };
  }
  const parsed = parseToolSelectionInput(meta[TOOL_SELECTION_METADATA_KEY]);
  if (!parsed.ok) return { present: true, selection: null, error: parsed };
  return { present: true, selection: parsed.selection, error: null };
}

/** Canonical comparison used for idempotency keys (order-insensitive). */
export function toolSelectionsEqual(a, b) {
  const canonical = (selection) => {
    if (selection == null) return null;
    const allowed = Array.isArray(selection.allowedTools) ? [...new Set(selection.allowedTools)].sort() : [];
    const restrictions = normalizeToolRestrictions(selection.restrictions);
    return JSON.stringify({
      allowedTools: allowed,
      restrictions: TOOL_RESTRICTION_SLOTS.map((key) => (restrictions[key] ? [restrictions[key].id, restrictions[key].label] : null)),
    });
  };
  return canonical(a) === canonical(b);
}

/**
 * Validate a parsed selection against the enabled plugin tool registry and
 * the prompt's own scope. `enabledTools` accepts tool objects (with `.name`) or
 * plain tool-name strings. An id match is required for any restriction slot.
 */
export function validateToolSelection(selection, { enabledTools = [], workspaceId = null, projectId = null, agentId = null } = {}) {
  if (!isPlainObject(selection) || !Array.isArray(selection.allowedTools)) {
    return selectionError('tools/invalid-selection', 'toolSelection is not a valid selection object');
  }
  const names = new Set();
  for (const tool of Array.isArray(enabledTools) ? enabledTools : []) {
    if (typeof tool === 'string') names.add(tool);
    else if (isPlainObject(tool) && typeof tool.name === 'string') names.add(tool.name);
  }
  const notEnabled = selection.allowedTools.filter((name) => !names.has(name));
  if (notEnabled.length) {
    return {
      ok: false,
      code: 'tools/not-enabled',
      field: 'allowedTools',
      tools: notEnabled.slice(0, 20),
      error: `allowedTools must name tools from the enabled plugin tool registry; not enabled: ${notEnabled.slice(0, 5).join(', ')}${notEnabled.length > 5 ? ` (+${notEnabled.length - 5} more)` : ''}`,
    };
  }
  const restrictions = normalizeToolRestrictions(selection.restrictions);
  if (restrictions.workspace && (!workspaceId || restrictions.workspace.id !== String(workspaceId))) {
    return { ok: false, code: 'tools/restriction-mismatch', field: 'workspace', error: 'the tool selection is restricted to another workspace' };
  }
  if (restrictions.project && (!projectId || restrictions.project.id !== String(projectId))) {
    return { ok: false, code: 'tools/restriction-mismatch', field: 'project', error: 'the tool selection is restricted to another project' };
  }
  if (restrictions.agent && (!agentId || restrictions.agent.id !== String(agentId))) {
    return { ok: false, code: 'tools/restriction-mismatch', field: 'agent', error: 'the tool selection is restricted to another agent' };
  }
  return { ok: true };
}

/**
 * Turn a validated selection (or null for legacy) into the plain,
 * JSON-serializable policy passed through the scheduler → worker context.
 */
export function createToolPolicy(selection = null) {
  if (selection == null) {
    return {
      version: TOOL_SELECTION_VERSION, enforced: false, valid: true, mode: 'unrestricted',
      allowedTools: null, restrictions: normalizeToolRestrictions({}),
    };
  }
  const allowedTools = Array.isArray(selection.allowedTools) ? [...new Set(selection.allowedTools)] : [];
  return {
    version: TOOL_SELECTION_VERSION, enforced: true, valid: true, mode: 'allow-list',
    allowedTools, restrictions: normalizeToolRestrictions(selection.restrictions),
  };
}

/** Explicitly invalid persisted selection: enforced, fail-closed. */
export function createInvalidToolPolicy() {
  return {
    version: TOOL_SELECTION_VERSION, enforced: true, valid: false, mode: 'invalid',
    allowedTools: [], restrictions: normalizeToolRestrictions({}),
  };
}

/** Build the policy straight from `prompt_runs.metadata_json` (string or object). */
export function toolPolicyFromMetadata(metadata) {
  const read = readToolSelection(metadata);
  if (!read.present) return createToolPolicy(null);
  return read.selection ? createToolPolicy(read.selection) : createInvalidToolPolicy();
}

export class ToolPolicyError extends Error {
  constructor(result) {
    super(result && result.error ? result.error : 'tool access denied');
    this.name = 'ToolPolicyError';
    this.code = result && result.code ? result.code : 'tools/not-allowed';
    this.tool = result && result.tool ? result.tool : '';
  }
}

/**
 * Pure decision for ONE tool attempt.
 * - legacy policy (`enforced:false`): allowed (unchanged behaviour)
 * - enforced policy: only names in allowedTools survive; an empty list denies all
 * - invalid policy: denied
 * - optional `enabledTools` (objects or names) re-checks the live registry
 */
export function evaluateToolAccess(policy, toolName, { enabledTools = null } = {}) {
  const name = typeof toolName === 'string' ? toolName.trim().slice(0, 160) : '';
  if (!name) return { allowed: false, code: 'tools/invalid-tool', decision: 'deny', tool: '', error: 'a tool name is required' };
  if (!isPlainObject(policy) || typeof policy.enforced !== 'boolean') {
    return { allowed: false, code: 'tools/invalid-policy', decision: 'deny', tool: name, error: 'the worker tool policy is missing or invalid' };
  }
  if (policy.enforced !== true) {
    return { allowed: true, code: 'tools/unrestricted', decision: 'legacy', tool: name };
  }
  if (policy.valid === false) {
    return { allowed: false, code: 'tools/invalid-selection', decision: 'deny', tool: name, error: 'this prompt has an invalid tool selection' };
  }
  const allowed = Array.isArray(policy.allowedTools) ? policy.allowedTools : [];
  if (!allowed.includes(name)) {
    return {
      allowed: false, code: 'tools/not-allowed', decision: 'deny', tool: name,
      error: `Tool '${name}' is not in this prompt's allowed tool list.`,
    };
  }
  if (enabledTools != null) {
    const names = new Set();
    for (const tool of Array.isArray(enabledTools) ? enabledTools : []) {
      if (typeof tool === 'string') names.add(tool);
      else if (isPlainObject(tool) && typeof tool.name === 'string') names.add(tool.name);
    }
    if (!names.has(name)) {
      return {
        allowed: false, code: 'tools/not-enabled', decision: 'deny', tool: name,
        error: `Tool '${name}' is not in the enabled plugin tool registry.`,
      };
    }
  }
  return { allowed: true, code: 'tools/allowed', decision: 'allow', tool: name };
}

/** Throwing form for worker/tool-callback seams. */
export function assertToolAllowed(policy, toolName, options = {}) {
  const result = evaluateToolAccess(policy, toolName, options);
  if (!result.allowed) throw new ToolPolicyError(result);
  return result;
}

/** Short human-readable restriction summary for worker steps / logs. */
export function describeToolRestrictions(restrictions = {}) {
  const r = normalizeToolRestrictions(restrictions);
  const parts = TOOL_RESTRICTION_SLOTS
    .filter((key) => r[key])
    .map((key) => `${key} ${r[key].label || r[key].id}`);
  return parts.length ? `restricted to ${parts.join(' · ')}` : 'no workspace/project/agent restriction';
}

/** Short human-readable policy summary (never claims a tool was used). */
export function describeToolPolicy(policy) {
  if (!isPlainObject(policy) || typeof policy.enforced !== 'boolean') return 'invalid tool policy';
  if (!policy.enforced) return 'legacy — no per-prompt tool selection';
  if (policy.valid === false) return 'invalid tool selection — fail-closed';
  const list = Array.isArray(policy.allowedTools) ? policy.allowedTools : [];
  const names = list.length ? list.slice(0, 8).join(', ') + (list.length > 8 ? ` (+${list.length - 8} more)` : '') : 'none (all plugin tools denied)';
  return `${list.length} allowed plugin tool(s): ${names} · ${describeToolRestrictions(policy.restrictions)}`;
}
