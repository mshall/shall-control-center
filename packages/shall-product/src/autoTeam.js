// V7 B3 — Auto Team: pure, deterministic planning, assignment, handoff and
// independent-review core for the product layer.
//
// This module deliberately owns NO runtime state and performs NO I/O:
//   * it never reads a clock, a database, the environment, the filesystem or the
//     network, and never generates random identifiers;
//   * every timestamp is the caller-supplied `at` value (may be null);
//   * every identifier and ownership token is derived deterministically from the
//     supplied inputs, so the same input always yields the same output;
//   * every exported transition returns a NEW object and leaves its inputs
//     untouched (JSON-serialisable throughout).
//
// Scope: planning templates by workspace, dependency-graph validation and
// level calculation, capability-based assignment, deterministic wave
// scheduling with exclusive write-path claims and caps, context handoffs with
// ownership-epoch invalidation and secret redaction, and an independent review
// workflow with reproducible findings and a bounded repair-cycle budget.
//
// Non-goals (documented in docs/implementation/workstreams/v66-auto-team.md):
//   * it does not execute agents, spend money, grant runtime permissions or
//     call providers. The `envelope` is a PLANNING ceiling only; actual spend
//     and tool authority still need the existing permission/spend gates.
//   * it does not run Autonomous CTO / AI Council / Night Shift. It validates
//     and carries opaque workflow references only.
//   * the caller (coordinator) remains the authority for ownership: it must
//     pass the LATEST ownership state to assertWriteAuthority, never a stale
//     snapshot cached by a worker.

import { createHash } from 'node:crypto';
import { posix } from 'node:path';

export const AUTO_TEAM_SCHEMA = 'shall.autoteam.v1';
export const PLAN_SCHEMA = 'shall.autoteam.plan.v1';
export const WORKSPACE_TEMPLATE_SCHEMA = 'shall.autoteam.workspace.v1';
export const SCHEDULE_SCHEMA = 'shall.autoteam.schedule.v1';
export const HANDOFF_SCHEMA = 'shall.autoteam.handoff.v1';
export const OWNERSHIP_SCHEMA = 'shall.autoteam.ownership.v1';
export const REVIEW_SCHEMA = 'shall.autoteam.review.v1';

export class AutoTeamError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'AutoTeamError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details = {}) => { throw new AutoTeamError(code, message, details); };
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isPositiveInt = (value) => Number.isInteger(value) && value >= 1;
const isNonNegativeInt = (value) => Number.isInteger(value) && value >= 0;
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const digest = (...parts) => createHash('sha256').update(parts.join('|'), 'utf8').digest('hex');
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const summarizeErrors = (errors) => errors.map((e) => `${e.code}: ${e.message}`).join('; ');

function throwErrors(errors) {
  if (!errors.length) return;
  const first = errors[0];
  throw new AutoTeamError(first.code, first.message, { errors });
}

// ---------------------------------------------------------------------------
// Roles, templates and workflows
// ---------------------------------------------------------------------------

/** Canonical role slugs. QA is `qa`, Challenger is `challenger`. */
export const AUTO_TEAM_ROLES = Object.freeze([
  'planner', 'implementer', 'researcher', 'qa', 'reviewer', 'challenger', 'integrator',
]);

export const ROLE_LABELS = Object.freeze({
  planner: 'Planner',
  implementer: 'Implementer',
  researcher: 'Researcher',
  qa: 'QA',
  reviewer: 'Reviewer',
  challenger: 'Challenger',
  integrator: 'Integrator',
});

/** Each role implies one capability tag; tasks may demand more. */
export const ROLE_CAPABILITIES = Object.freeze({
  planner: 'planning',
  implementer: 'implementation',
  researcher: 'research',
  qa: 'testing',
  reviewer: 'review',
  challenger: 'challenge',
  integrator: 'integration',
});

export const ROLE_DEFINITIONS = Object.freeze({
  planner: Object.freeze({ capability: 'planning', writes: false, summary: 'Breaks the goal into a validated dependency graph and acceptance criteria.' }),
  implementer: Object.freeze({ capability: 'implementation', writes: true, summary: 'Writes the deliverable inside the allowed file scope.' }),
  researcher: Object.freeze({ capability: 'research', writes: false, summary: 'Gathers and cites the evidence needed by the plan.' }),
  qa: Object.freeze({ capability: 'testing', writes: true, summary: 'Executes the named test and records the evidence.' }),
  reviewer: Object.freeze({ capability: 'review', writes: false, summary: 'Independently checks the actual output against acceptance criteria.' }),
  challenger: Object.freeze({ capability: 'challenge', writes: false, summary: 'Argues the strongest counter-case to the proposed decision.' }),
  integrator: Object.freeze({ capability: 'integration', writes: true, summary: 'Integrates verified work and re-runs the relevant checks.' }),
});

/** Tasks that may omit `role` in an automatic template derive it from `kind`. */
export const TASK_KIND_ROLE = Object.freeze({
  planning: 'planner', plan: 'planner', design: 'planner',
  implementation: 'implementer', implement: 'implementer', code: 'implementer',
  research: 'researcher', investigate: 'researcher',
  qa: 'qa', test: 'qa', testing: 'qa', verify: 'qa',
  review: 'reviewer',
  challenge: 'challenger',
  integration: 'integrator', integrate: 'integrator',
});

export const TEMPLATE_MODES = Object.freeze(['manual', 'automatic']);
export const WORKFLOW_KINDS = Object.freeze(['autonomous_cto', 'ai_council', 'night_shift']);
export const COMPLEXITIES = Object.freeze(['simple', 'standard', 'complex']);

/** Tools that can modify their allowedFiles scope. Anything else is read-only. */
export const WRITE_TOOLS = Object.freeze(['write', 'edit', 'apply_patch', 'delete', 'move']);

/**
 * Safe default planning envelope: read-only, zero spend, no delegation.
 * It is NOT an execution authorization. Callers that plan write tasks must
 * supply an explicit, owner-approved envelope.
 */
export const DEFAULT_TEAM_ENVELOPE = Object.freeze({
  maxParallel: 2,
  maxParallelPerRole: null,
  maxParallelPerOwner: null,
  maxEstimatedCost: 0,
  allowedTools: Object.freeze(['read', 'search']),
  maxDelegationDepth: 0,
  maxRepairCycles: 2,
});

export const DEFAULT_MAX_REPAIR_CYCLES = 2;

function normalizeTemplate(mode, input = {}) {
  if (!TEMPLATE_MODES.includes(mode)) fail('template/unknown-mode', `unknown template mode: ${String(mode)}`);
  if (input != null && !isRecord(input)) fail('template/invalid', 'template must be an object');
  const spec = input ?? {};
  const roles = spec.roles === undefined ? [...AUTO_TEAM_ROLES] : spec.roles;
  if (!Array.isArray(roles) || roles.length === 0) fail('template/roles-required', 'template roles must be a non-empty array');
  const clean = [];
  for (const role of roles) {
    if (!AUTO_TEAM_ROLES.includes(role)) fail('template/unknown-role', `unknown template role: ${String(role)}`);
    if (clean.includes(role)) fail('template/duplicate-role', `duplicate template role: ${role}`);
    clean.push(role);
  }
  return {
    id: mode,
    mode,
    name: isNonEmptyString(spec.name) ? spec.name : (mode === 'manual' ? 'Manual team' : 'Automatic team'),
    description: typeof spec.description === 'string' ? spec.description : '',
    roles: clean,
  };
}

function normalizeWorkflows(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) fail('workflow/invalid', 'workflows must be an array of workflow references');
  const seen = new Set();
  return list.map((w) => {
    if (!isRecord(w)) fail('workflow/invalid', 'each workflow reference must be an object');
    if (!WORKFLOW_KINDS.includes(w.id)) fail('workflow/unknown', `unknown workflow: ${String(w.id)} (expected one of ${WORKFLOW_KINDS.join(', ')})`);
    if (seen.has(w.id)) fail('workflow/duplicate', `duplicate workflow reference: ${w.id}`);
    seen.add(w.id);
    if (!isNonEmptyString(w.ref)) fail('workflow/ref-required', `workflow ${w.id} needs a non-empty ref`);
    return { id: w.id, ref: w.ref, enabled: w.enabled === undefined ? true : Boolean(w.enabled) };
  });
}

/**
 * Manual and automatic team templates for one workspace, plus optional
 * workflow references (Autonomous CTO / AI Council / Night Shift).
 * Per-workspace roles are independent from every other workspace.
 */
export function createWorkspaceTeamConfig({ workspaceId, manual, automatic, workflows, templates } = {}) {
  if (!isNonEmptyString(workspaceId)) fail('workspace/id-required', 'workspaceId is required');
  const manualSpec = templates?.manual ?? manual ?? {};
  const automaticSpec = templates?.automatic ?? automatic ?? {};
  return {
    schema: WORKSPACE_TEMPLATE_SCHEMA,
    workspaceId,
    templates: {
      manual: normalizeTemplate('manual', manualSpec),
      automatic: normalizeTemplate('automatic', automaticSpec),
    },
    workflows: normalizeWorkflows(workflows ?? []),
  };
}

/** Owner edits a workspace template config. Returns a new config; inputs untouched. */
export function updateWorkspaceTeamConfig(config, patch = {}) {
  const errors = validateWorkspaceTeamConfig(config);
  throwErrors(errors);
  if (!isRecord(patch)) fail('workspace/invalid-patch', 'patch must be an object');
  if (patch.workspaceId !== undefined && patch.workspaceId !== config.workspaceId) fail('workspace/id-immutable', 'workspaceId cannot be changed');
  const nextManual = { ...config.templates.manual, ...(patch.manual ?? {}) };
  const nextAutomatic = { ...config.templates.automatic, ...(patch.automatic ?? {}) };
  return createWorkspaceTeamConfig({
    workspaceId: config.workspaceId,
    manual: nextManual,
    automatic: nextAutomatic,
    workflows: patch.workflows === undefined ? config.workflows : patch.workflows,
  });
}

export function validateWorkspaceTeamConfig(config) {
  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  if (!isRecord(config)) { add('workspace/invalid', '$', 'workspace config must be an object'); return errors; }
  if (config.schema !== WORKSPACE_TEMPLATE_SCHEMA) add('workspace/schema', 'schema', `schema must be ${WORKSPACE_TEMPLATE_SCHEMA}`);
  if (!isNonEmptyString(config.workspaceId)) add('workspace/id-required', 'workspaceId', 'workspaceId is required');
  for (const mode of TEMPLATE_MODES) {
    const template = config.templates?.[mode];
    if (!isRecord(template)) { add('template/missing', `templates.${mode}`, `missing ${mode} template`); continue; }
    if (template.mode !== mode || template.id !== mode) add('template/invalid-mode', `templates.${mode}.mode`, `template id/mode must be ${mode}`);
    if (!Array.isArray(template.roles) || template.roles.length === 0) add('template/roles-required', `templates.${mode}.roles`, 'roles must be a non-empty array');
    else for (const role of template.roles) if (!AUTO_TEAM_ROLES.includes(role)) add('template/unknown-role', `templates.${mode}.roles`, `unknown role: ${String(role)}`);
  }
  try { normalizeWorkflows(config.workflows ?? []); } catch (error) { add(error.code ?? 'workflow/invalid', 'workflows', error.message); }
  return errors;
}

// ---------------------------------------------------------------------------
// Path claims
// ---------------------------------------------------------------------------

function normalizeClaimPath(value) {
  if (!isNonEmptyString(value)) return null;
  const raw = value.trim().replace(/\\/g, '/');
  if (raw.includes('\0')) return null;
  let out = posix.normalize(raw);
  if (out === '.' || out === './') return null;
  out = out.replace(/^\.\//, '');
  if (out.length > 1) out = out.replace(/\/+$/, '');
  return out;
}

function normalizePathList(list, path) {
  if (!Array.isArray(list)) return { error: `${path} must be an array of path strings`, paths: [] };
  const paths = [];
  for (const item of list) {
    const normalized = normalizeClaimPath(item);
    if (normalized === null) return { error: `${path} contains an invalid path`, paths: [] };
    if (!paths.includes(normalized)) paths.push(normalized);
  }
  return { paths };
}

function pathsOverlap(a, b) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function overlappingPaths(aList, bList) {
  const found = [];
  for (const a of aList) {
    for (const b of bList) {
      if (pathsOverlap(a, b) && !found.includes(a)) found.push(a);
    }
  }
  return found.sort(compareText);
}

function isPathWithin(path, allowed) {
  return path === allowed || path.startsWith(`${allowed}/`);
}

function writeFilesOf(task) {
  const list = Array.isArray(task?.writeFiles) ? task.writeFiles : (Array.isArray(task?.allowedFiles) ? task.allowedFiles : []);
  const out = [];
  for (const p of list) { const n = normalizeClaimPath(p); if (n !== null && !out.includes(n)) out.push(n); }
  return out;
}

function hasWriteTool(task) {
  return Array.isArray(task?.allowedTools) && task.allowedTools.some((tool) => WRITE_TOOLS.includes(tool));
}

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

function validateEnvelope(envelope) {
  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  if (!isRecord(envelope)) { add('envelope/invalid', 'envelope', 'envelope must be an object'); return errors; }
  if (!isPositiveInt(envelope.maxParallel)) add('envelope/max-parallel', 'envelope.maxParallel', 'maxParallel must be a positive integer');
  if (!isFiniteNumber(envelope.maxEstimatedCost) || envelope.maxEstimatedCost < 0) add('envelope/max-cost', 'envelope.maxEstimatedCost', 'maxEstimatedCost must be a finite non-negative number');
  if (!isNonNegativeInt(envelope.maxDelegationDepth)) add('envelope/max-delegation-depth', 'envelope.maxDelegationDepth', 'maxDelegationDepth must be a non-negative integer');
  if (!isNonNegativeInt(envelope.maxRepairCycles)) add('envelope/max-repair-cycles', 'envelope.maxRepairCycles', 'maxRepairCycles must be a non-negative integer');
  if (!Array.isArray(envelope.allowedTools) || envelope.allowedTools.some((tool) => !isNonEmptyString(tool))) {
    add('envelope/allowed-tools', 'envelope.allowedTools', 'allowedTools must be an array of non-empty strings');
  }
  const checkParallelMap = (value, path, roleKeys) => {
    if (value === null || value === undefined) return;
    if (isPositiveInt(value)) return;
    if (!isRecord(value)) { add('envelope/invalid-cap', path, `${path} must be null, a positive integer or an object of positive integers`); return; }
    for (const [key, cap] of Object.entries(value)) {
      if (roleKeys && !AUTO_TEAM_ROLES.includes(key)) add('envelope/unknown-role-cap', `${path}.${key}`, `unknown role in per-role cap: ${key}`);
      if (!isPositiveInt(cap)) add('envelope/invalid-cap', `${path}.${key}`, 'cap must be a positive integer');
    }
  };
  checkParallelMap(envelope.maxParallelPerRole, 'envelope.maxParallelPerRole', true);
  checkParallelMap(envelope.maxParallelPerOwner, 'envelope.maxParallelPerOwner', false);
  return errors;
}

function normalizeEnvelope(input) {
  if (input !== undefined && input !== null && !isRecord(input)) fail('envelope/invalid', 'envelope must be an object');
  const record = isRecord(input) ? input : {};
  const merged = { ...DEFAULT_TEAM_ENVELOPE, ...(isRecord(input) ? clone(input) : {}) };
  // Array defaults must not be shared references across envelopes.
  if (!('allowedTools' in record)) merged.allowedTools = [...DEFAULT_TEAM_ENVELOPE.allowedTools];
  const errors = validateEnvelope(merged);
  throwErrors(errors);
  return merged;
}

// ---------------------------------------------------------------------------
// Task normalisation and dependency graph
// ---------------------------------------------------------------------------

function normalizeTask(raw, { mode, template, envelope, index }) {
  const where = `tasks[${index}]`;
  if (!isRecord(raw)) fail('plan/task-invalid', `${where} must be an object`);
  if (!isNonEmptyString(raw.id)) fail('plan/task-id-required', `${where}.id is required`);
  const id = raw.id;
  const at = (suffix) => `${where}(${id}).${suffix}`;

  let role = raw.role;
  if (mode === 'automatic' && (role === undefined || role === null)) {
    role = TASK_KIND_ROLE[raw.kind] ?? 'implementer';
  }
  if (!isNonEmptyString(role)) fail('plan/task-role-required', `${at('role')} is required in a manual template`);
  if (!AUTO_TEAM_ROLES.includes(role)) fail('plan/unknown-role', `${at('role')} has unknown role: ${String(role)}`);
  if (!template.roles.includes(role)) fail('plan/role-not-in-template', `${at('role')} "${role}" is not enabled by the ${template.mode} template`);

  if (!isNonEmptyString(raw.deliverable)) fail('plan/task-deliverable-required', `${at('deliverable')} must be non-empty text`);
  if (raw.deadline === undefined || raw.deadline === null || !(isNonEmptyString(raw.deadline) || isFiniteNumber(raw.deadline))) {
    fail('plan/task-deadline-required', `${at('deadline')} must be a non-empty string or finite timestamp`);
  }
  if (!isNonEmptyString(raw.test)) fail('plan/task-test-required', `${at('test')} must name the test or check that proves the deliverable`);
  if (!isNonEmptyString(raw.stopCondition)) fail('plan/task-stop-condition-required', `${at('stopCondition')} must be non-empty text`);
  if (raw.owner !== undefined && raw.owner !== null && !isNonEmptyString(raw.owner)) fail('plan/task-owner-invalid', `${at('owner')} must be a non-empty string or null`);
  if (!isFiniteNumber(raw.estimatedCost) || raw.estimatedCost < 0) fail('plan/task-estimated-cost-required', `${at('estimatedCost')} must be a finite non-negative number`);

  const allowed = normalizePathList(raw.allowedFiles, `${where}.allowedFiles`);
  if (allowed.error) fail('plan/task-allowed-files-required', `${at('allowedFiles')}: ${allowed.error}`);
  const writeSpecified = raw.writeFiles !== undefined && raw.writeFiles !== null;
  const writes = writeSpecified ? normalizePathList(raw.writeFiles, `${where}.writeFiles`) : { paths: [...allowed.paths] };
  if (writes.error) fail('plan/task-write-files-invalid', `${at('writeFiles')}: ${writes.error}`);
  for (const file of writes.paths) {
    if (!allowed.paths.some((a) => isPathWithin(file, a))) fail('plan/write-outside-allowed-files', `${at('writeFiles')} "${file}" is outside allowedFiles`);
  }
  if (!Array.isArray(raw.allowedTools) || raw.allowedTools.some((tool) => !isNonEmptyString(tool))) {
    fail('plan/task-allowed-tools-required', `${at('allowedTools')} must be an array of tool names`);
  }
  const allowedTools = [...new Set(raw.allowedTools)];
  if (Array.isArray(envelope.allowedTools)) {
    for (const tool of allowedTools) {
      if (!envelope.allowedTools.includes(tool)) fail('plan/tool-not-allowed', `${at('allowedTools')} tool "${tool}" is outside the approved envelope`);
    }
  }
  if (hasWriteTool({ allowedTools }) && writes.paths.length === 0) {
    fail('plan/write-scope-required', `${at('writeFiles')} is empty but the task has write tools; a write task needs an explicit file scope`);
  }
  const dependsOn = raw.dependsOn === undefined || raw.dependsOn === null ? [] : raw.dependsOn;
  if (!Array.isArray(dependsOn) || dependsOn.some((d) => !isNonEmptyString(d))) fail('plan/invalid-depends-on', `${at('dependsOn')} must be an array of task ids`);
  const requiredCapabilities = raw.requiredCapabilities === undefined || raw.requiredCapabilities === null ? [] : raw.requiredCapabilities;
  if (!Array.isArray(requiredCapabilities) || requiredCapabilities.some((c) => !isNonEmptyString(c))) fail('plan/invalid-required-capabilities', `${at('requiredCapabilities')} must be an array of capability names`);
  const delegationDepth = raw.delegationDepth === undefined ? 0 : raw.delegationDepth;
  if (!isNonNegativeInt(delegationDepth)) fail('plan/invalid-delegation-depth', `${at('delegationDepth')} must be a non-negative integer`);
  if (delegationDepth > envelope.maxDelegationDepth) fail('plan/delegation-depth-exceeded', `${at('delegationDepth')} ${delegationDepth} exceeds envelope.maxDelegationDepth ${envelope.maxDelegationDepth}`);

  return {
    id,
    title: isNonEmptyString(raw.title) ? raw.title : raw.deliverable.trim().slice(0, 80),
    role,
    deliverable: raw.deliverable,
    allowedFiles: allowed.paths,
    writeFiles: writes.paths,
    allowedTools,
    estimatedCost: raw.estimatedCost,
    deadline: raw.deadline,
    test: raw.test,
    owner: raw.owner ?? null,
    assignment: raw.assignment ?? null,
    stopCondition: raw.stopCondition,
    dependsOn: [...new Set(dependsOn)],
    requiredCapabilities: [...new Set(requiredCapabilities)],
    consequential: raw.consequential === true,
    delegationDepth,
  };
}

/**
 * Validate a task dependency graph. Returns deterministic errors, the
 * topological levels (index 0 = no dependencies) and informational write
 * conflicts (pairs sharing a write path; the scheduler serialises them).
 */
export function validateDependencyGraph(tasks) {
  const errors = [];
  const add = (code, message, extra = {}) => errors.push({ code, message, ...extra });
  if (!Array.isArray(tasks)) return { ok: false, errors: [{ code: 'dependency/invalid', message: 'tasks must be an array' }], levels: [], order: [], writeConflicts: [] };

  const index = new Map();
  const ids = [];
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (!isRecord(t) || !isNonEmptyString(t.id)) { add('dependency/invalid-task', `tasks[${i}] has no valid id`); continue; }
    if (index.has(t.id)) { add('dependency/duplicate-id', `duplicate task id: ${t.id}`, { taskId: t.id }); continue; }
    index.set(t.id, i);
    ids.push(t.id);
  }
  const byId = new Map();
  for (const t of tasks) if (isRecord(t) && isNonEmptyString(t.id) && !byId.has(t.id)) byId.set(t.id, t);

  const deps = new Map();
  for (const id of ids) {
    const t = byId.get(id);
    const raw = t.dependsOn === undefined || t.dependsOn === null ? [] : t.dependsOn;
    if (!Array.isArray(raw)) { add('dependency/invalid-depends-on', `dependsOn of ${id} must be an array`, { taskId: id }); deps.set(id, []); continue; }
    const clean = [];
    for (const d of raw) {
      if (!isNonEmptyString(d)) { add('dependency/invalid-depends-on', `dependsOn of ${id} contains an invalid id`, { taskId: id }); continue; }
      if (d === id) { add('dependency/self-dependency', `task ${id} depends on itself`, { taskId: id, dependencyId: d }); continue; }
      if (!byId.has(d)) { add('dependency/unknown-dependency', `task ${id} depends on unknown task ${d}`, { taskId: id, dependencyId: d }); continue; }
      if (!clean.includes(d)) clean.push(d);
    }
    deps.set(id, clean);
  }

  // Deterministic topological ordering (Kahn, lowest input index first) + longest-path levels.
  const indegree = new Map(ids.map((id) => [id, deps.get(id).length]));
  const dependents = new Map(ids.map((id) => [id, []]));
  for (const id of ids) for (const d of deps.get(id)) dependents.get(d).push(id);
  const ready = ids.filter((id) => indegree.get(id) === 0);
  const order = [];
  const levelOf = new Map();
  while (ready.length) {
    ready.sort((a, b) => index.get(a) - index.get(b));
    const id = ready.shift();
    order.push(id);
    let level = 0;
    for (const d of deps.get(id)) level = Math.max(level, (levelOf.get(d) ?? 0) + 1);
    levelOf.set(id, level);
    for (const dependent of dependents.get(id)) {
      indegree.set(dependent, indegree.get(dependent) - 1);
      if (indegree.get(dependent) === 0) ready.push(dependent);
    }
  }

  let cycle = null;
  if (order.length !== ids.length) {
    const remaining = new Set(ids.filter((id) => !order.includes(id)));
    const state = new Map(); // 1 = on stack, 2 = done
    const stack = [];
    const visit = (id) => {
      state.set(id, 1); stack.push(id);
      const next = [...deps.get(id)].filter((d) => remaining.has(d)).sort((a, b) => index.get(a) - index.get(b));
      for (const d of next) {
        if (state.get(d) === 1) { cycle = [...stack.slice(stack.indexOf(d)), d]; return true; }
        if (!state.get(d) && visit(d)) return true;
      }
      stack.pop(); state.set(id, 2);
      return false;
    };
    for (const id of [...remaining].sort((a, b) => index.get(a) - index.get(b))) {
      if (!state.get(id) && visit(id)) break;
    }
    add('dependency/cycle', `dependency cycle detected: ${(cycle ?? []).join(' -> ')}`, { cycle: cycle ?? [] });
  }

  const levels = [];
  for (const id of order) {
    const level = levelOf.get(id) ?? 0;
    (levels[level] ??= []).push(id);
  }
  for (const level of levels) if (level) level.sort((a, b) => index.get(a) - index.get(b));

  const writeConflicts = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const shared = overlappingPaths(writeFilesOf(byId.get(ids[i])), writeFilesOf(byId.get(ids[j])));
      if (shared.length) writeConflicts.push({ tasks: [ids[i], ids[j]], paths: shared });
    }
  }

  return { ok: errors.length === 0, errors, levels, order, writeConflicts };
}

/** Convenience: { levels, order } for a valid dependency graph; throws otherwise. */
export function topologicalLevels(tasks) {
  const graph = validateDependencyGraph(tasks);
  if (!graph.ok) throwErrors(graph.errors);
  return { levels: graph.levels, order: graph.order };
}

// ---------------------------------------------------------------------------
// Plan validation, building and editing
// ---------------------------------------------------------------------------

function validateTask(task, index, envelope, requireOwners, errors) {
  const path = `tasks[${index}]`;
  const add = (code, message) => errors.push({ code, path, message });
  if (!isRecord(task)) { add('plan/task-invalid', `${path} must be an object`); return; }
  if (!isNonEmptyString(task.id)) { add('plan/task-id-required', `${path}.id is required`); return; }
  if (!AUTO_TEAM_ROLES.includes(task.role)) add('plan/unknown-role', `${path}.role has unknown role: ${String(task.role)}`);
  if (!isNonEmptyString(task.title)) add('plan/task-title-required', `${path}.title must be non-empty`);
  if (!isNonEmptyString(task.deliverable)) add('plan/task-deliverable-required', `${path}.deliverable must be non-empty text`);
  if (!isNonEmptyString(task.test)) add('plan/task-test-required', `${path}.test must be non-empty text`);
  if (!isNonEmptyString(task.stopCondition)) add('plan/task-stop-condition-required', `${path}.stopCondition must be non-empty text`);
  if (!isFiniteNumber(task.estimatedCost) || task.estimatedCost < 0) add('plan/task-estimated-cost-required', `${path}.estimatedCost must be a finite non-negative number`);
  if (!(isNonEmptyString(task.deadline) || isFiniteNumber(task.deadline))) add('plan/task-deadline-required', `${path}.deadline must be a non-empty string or finite timestamp`);
  if (!isNonNegativeInt(task.delegationDepth)) add('plan/invalid-delegation-depth', `${path}.delegationDepth must be a non-negative integer`);
  else if (task.delegationDepth > envelope.maxDelegationDepth) add('plan/delegation-depth-exceeded', `${path}.delegationDepth ${task.delegationDepth} exceeds envelope.maxDelegationDepth ${envelope.maxDelegationDepth}`);
  if (task.owner !== null && task.owner !== undefined && !isNonEmptyString(task.owner)) add('plan/task-owner-invalid', `${path}.owner must be a non-empty string or null`);
  if (requireOwners && !isNonEmptyString(task.owner)) add('plan/task-owner-required', `${path}.owner is required before activation`);
  if (!Array.isArray(task.allowedFiles) || task.allowedFiles.some((f) => !isNonEmptyString(f))) add('plan/task-allowed-files-required', `${path}.allowedFiles must be an array of paths`);
  if (!Array.isArray(task.writeFiles) || task.writeFiles.some((f) => !isNonEmptyString(f))) add('plan/task-write-files-invalid', `${path}.writeFiles must be an array of paths`);
  if (!Array.isArray(task.allowedTools) || task.allowedTools.some((t) => !isNonEmptyString(t))) add('plan/task-allowed-tools-required', `${path}.allowedTools must be an array of tools`);
  else if (Array.isArray(envelope.allowedTools)) for (const tool of task.allowedTools) if (!envelope.allowedTools.includes(tool)) add('plan/tool-not-allowed', `${path}.allowedTools tool "${tool}" is outside the approved envelope`);
  if (Array.isArray(task.allowedFiles) && Array.isArray(task.writeFiles)) {
    for (const file of task.writeFiles) if (!task.allowedFiles.some((a) => isPathWithin(file, a))) add('plan/write-outside-allowed-files', `${path}.writeFiles "${file}" is outside allowedFiles`);
    if (hasWriteTool(task) && task.writeFiles.length === 0) add('plan/write-scope-required', `${path}.writeFiles is empty but the task has write tools`);
  }
  if (!Array.isArray(task.dependsOn) || task.dependsOn.some((d) => !isNonEmptyString(d))) add('plan/invalid-depends-on', `${path}.dependsOn must be an array of task ids`);
  if (!Array.isArray(task.requiredCapabilities) || task.requiredCapabilities.some((c) => !isNonEmptyString(c))) add('plan/invalid-required-capabilities', `${path}.requiredCapabilities must be an array of capability names`);
  if (typeof task.consequential !== 'boolean') add('plan/invalid-consequential', `${path}.consequential must be a boolean`);
}

/** Validate a plan; returns { ok, errors, graph } and never throws. */
export function validatePlan(plan, { requireOwners = false } = {}) {
  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  if (!isRecord(plan)) { return { ok: false, errors: [{ code: 'plan/invalid', path: '$', message: 'plan must be an object' }], graph: null }; }
  if (plan.schema !== PLAN_SCHEMA) add('plan/schema', 'schema', `schema must be ${PLAN_SCHEMA}`);
  if (!isNonEmptyString(plan.id)) add('plan/id-required', 'id', 'plan id is required');
  if (!isNonEmptyString(plan.workspaceId)) add('plan/workspace-required', 'workspaceId', 'workspaceId is required');
  if (!isNonEmptyString(plan.goal)) add('plan/goal-required', 'goal', 'goal is required');
  if (!isPositiveInt(plan.revision)) add('plan/revision-invalid', 'revision', 'revision must be a positive integer');
  if (!['draft', 'active'].includes(plan.status)) add('plan/status-invalid', 'status', 'status must be draft or active');
  if (!COMPLEXITIES.includes(plan.complexity)) add('plan/complexity-invalid', 'complexity', `complexity must be one of ${COMPLEXITIES.join(', ')}`);
  if (!isRecord(plan.template) || plan.template.mode !== plan.template.id || !TEMPLATE_MODES.includes(plan.template.mode)) add('plan/template-invalid', 'template', 'template must have id === mode (manual|automatic)');
  else if (!Array.isArray(plan.template.roles) || plan.template.roles.length === 0) add('plan/template-roles-required', 'template.roles', 'template.roles must be a non-empty array');
  const envelopeErrors = validateEnvelope(plan.envelope);
  for (const e of envelopeErrors) errors.push({ ...e, path: e.path });
  try { normalizeWorkflows(plan.workflows ?? []); } catch (error) { add(error.code ?? 'workflow/invalid', 'workflows', error.message); }
  if (!Array.isArray(plan.tasks) || plan.tasks.length === 0) { add('plan/tasks-required', 'tasks', 'a plan needs at least one task'); }

  let graph = null;
  if (Array.isArray(plan.tasks)) {
    const seen = new Set();
    for (let i = 0; i < plan.tasks.length; i++) {
      const task = plan.tasks[i];
      validateTask(task, i, isRecord(plan.envelope) ? plan.envelope : {}, requireOwners, errors);
      if (isRecord(task) && isNonEmptyString(task.id)) {
        if (seen.has(task.id)) add('plan/duplicate-task-id', `tasks[${i}].id`, `duplicate task id: ${task.id}`);
        seen.add(task.id);
        if (isRecord(plan.template) && Array.isArray(plan.template.roles) && !plan.template.roles.includes(task.role)) add('plan/role-not-in-template', `tasks[${i}].role`, `role "${task.role}" is not enabled by the ${plan.template.mode} template`);
      }
    }
    const known = plan.tasks.filter((t) => isRecord(t) && isFiniteNumber(t.estimatedCost));
    const total = known.reduce((sum, t) => sum + t.estimatedCost, 0);
    if (isRecord(plan.envelope) && isFiniteNumber(plan.envelope.maxEstimatedCost) && total > plan.envelope.maxEstimatedCost + 1e-9) {
      add('plan/cost-exceeds-envelope', 'envelope.maxEstimatedCost', `estimated cost ${total} exceeds approved envelope ${plan.envelope.maxEstimatedCost}`);
    }
    graph = validateDependencyGraph(plan.tasks);
    for (const e of graph.errors) errors.push(e);
  }
  return { ok: errors.length === 0, errors, graph };
}

function assertValidPlan(plan, options = {}) {
  const result = validatePlan(plan, options);
  if (!result.ok) throwErrors(result.errors);
  return result;
}

/**
 * Build a proposed (draft) plan. The caller supplies the goal, template mode,
 * tasks and — for write tasks — an explicit planning envelope. Nothing is
 * activated until activatePlan().
 */
export function buildTeamPlan(input = {}) {
  if (!isRecord(input)) fail('plan/invalid-input', 'buildTeamPlan expects an object');
  if (!isNonEmptyString(input.workspaceId)) fail('plan/workspace-required', 'workspaceId is required');
  if (!isNonEmptyString(input.goal)) fail('plan/goal-required', 'goal is required');
  const templateMode = input.template ?? 'automatic';
  if (!TEMPLATE_MODES.includes(templateMode)) fail('template/unknown-mode', `template must be one of ${TEMPLATE_MODES.join(', ')}`);

  let template;
  let workflows;
  if (input.workspaceConfig !== undefined) {
    const configErrors = validateWorkspaceTeamConfig(input.workspaceConfig);
    throwErrors(configErrors);
    if (input.workspaceConfig.workspaceId !== input.workspaceId) fail('workspace/mismatch', `workspaceConfig is for ${input.workspaceConfig.workspaceId}, not ${input.workspaceId}`);
    template = clone(input.workspaceConfig.templates[templateMode]);
    workflows = input.workflows === undefined ? clone(input.workspaceConfig.workflows) : normalizeWorkflows(input.workflows);
  } else {
    template = normalizeTemplate(templateMode);
    workflows = normalizeWorkflows(input.workflows ?? []);
  }

  const complexity = input.complexity ?? 'standard';
  if (!COMPLEXITIES.includes(complexity)) fail('plan/complexity-invalid', `complexity must be one of ${COMPLEXITIES.join(', ')}`);
  const envelope = normalizeEnvelope(input.envelope);
  if (!Array.isArray(input.tasks) || input.tasks.length === 0) fail('plan/tasks-required', 'a plan needs at least one task');

  const tasks = input.tasks.map((raw, index) => normalizeTask(raw, { mode: templateMode, template, envelope, index }));
  const planId = isNonEmptyString(input.planId) ? input.planId : `plan_${digest('plan', input.workspaceId, input.goal).slice(0, 12)}`;
  const createdBy = isNonEmptyString(input.createdBy) ? input.createdBy : 'owner';
  const at = input.at ?? null;
  const plan = {
    schema: PLAN_SCHEMA,
    id: planId,
    workspaceId: input.workspaceId,
    goal: input.goal,
    revision: 1,
    status: 'draft',
    template,
    workflows,
    complexity,
    envelope,
    tasks,
    createdAt: at,
    updatedAt: at,
    createdBy,
    history: [{ revision: 1, at, by: createdBy, actorKind: 'owner', action: 'created' }],
  };
  assertValidPlan(plan, { requireOwners: false });
  return plan;
}

function normalizeActor(actor) {
  if (typeof actor === 'string' && actor.trim()) {
    return { id: actor.trim(), kind: actor.trim() === 'owner' ? 'owner' : 'agent' };
  }
  if (isRecord(actor) && isNonEmptyString(actor.id)) {
    const kind = actor.kind === undefined ? 'agent' : actor.kind;
    if (!['owner', 'agent'].includes(kind)) fail('plan/invalid-actor', 'actor.kind must be owner or agent');
    return { id: actor.id, kind };
  }
  fail('plan/actor-required', 'an actor { id, kind: "owner" | "agent" } is required');
}

/**
 * Edit a proposed plan before activation. Any actor may edit tasks/goal/
 * complexity within the approved envelope, but ONLY the owner may change the
 * envelope or workflow refs — an agent can never raise its own tool
 * permissions, spend ceiling, parallelism or delegation depth.
 */
export function editPlan(plan, patch = {}, { actor, at = null } = {}) {
  assertValidPlan(plan, { requireOwners: false });
  if (plan.status !== 'draft') fail('plan/not-draft', 'only a draft plan can be edited; activatePlan already ran');
  const who = normalizeActor(actor);
  if (!isRecord(patch)) fail('plan/invalid-edit', 'patch must be an object');
  const allowedKeys = new Set(['goal', 'complexity', 'tasks', 'workflows', 'envelope']);
  for (const key of Object.keys(patch)) if (!allowedKeys.has(key)) fail('plan/invalid-edit', `unsupported plan edit field: ${key}`);
  if (who.kind !== 'owner') {
    if ('envelope' in patch) fail('plan/permission-escalation', 'only the owner may change the approved envelope (tools, spend, parallelism, repair and delegation caps)');
    if ('workflows' in patch) fail('plan/permission-escalation', 'only the owner may attach or detach workflow references');
  }

  const next = clone(plan);
  if ('goal' in patch) next.goal = patch.goal;
  if ('complexity' in patch) next.complexity = patch.complexity;
  if ('workflows' in patch) next.workflows = normalizeWorkflows(patch.workflows);
  if ('envelope' in patch) next.envelope = normalizeEnvelope(patch.envelope);
  if ('tasks' in patch) {
    if (!Array.isArray(patch.tasks) || patch.tasks.length === 0) fail('plan/tasks-required', 'patch.tasks must be a non-empty array');
    next.tasks = patch.tasks.map((raw, index) => normalizeTask(raw, { mode: plan.template.mode, template: plan.template, envelope: next.envelope, index }));
  }
  assertValidPlan(next, { requireOwners: false });
  next.revision = plan.revision + 1;
  next.updatedAt = at;
  next.updatedBy = who.id;
  next.history = [
    ...(Array.isArray(plan.history) ? plan.history : []),
    { revision: next.revision, at, by: who.id, actorKind: who.kind, action: 'edited', fields: Object.keys(patch).sort() },
  ];
  return next;
}

/** Convenience wrapper: planner edits one task's fields before activation. */
export function updatePlanTask(plan, taskId, taskPatch, { actor, at = null } = {}) {
  if (!isRecord(taskPatch)) fail('plan/invalid-edit', 'taskPatch must be an object');
  if (!plan.tasks.some((t) => t.id === taskId)) fail('plan/task-not-found', `task not found: ${taskId}`);
  if (taskPatch.id !== undefined && taskPatch.id !== taskId) fail('plan/task-id-immutable', 'a task id cannot be changed in place');
  const tasks = plan.tasks.map((t) => (t.id === taskId ? { ...t, ...taskPatch } : t));
  return editPlan(plan, { tasks }, { actor, at });
}

// ---------------------------------------------------------------------------
// Assignment
// ---------------------------------------------------------------------------

const isDeepSeek = (provider) => typeof provider === 'string' && provider.toLowerCase().includes('deepseek');

function normalizeAgent(raw, index) {
  if (!isRecord(raw)) fail('assignment/invalid-agent', `agents[${index}] must be an object`);
  if (!isNonEmptyString(raw.id)) fail('assignment/agent-id-required', `agents[${index}].id is required`);
  const capabilities = raw.capabilities ?? [];
  if (!Array.isArray(capabilities) || capabilities.some((c) => !isNonEmptyString(c))) fail('assignment/invalid-capabilities', `agents[${index}].capabilities must be an array of capability names`);
  const roles = raw.roles ?? null;
  if (roles !== null && (!Array.isArray(roles) || roles.some((r) => !AUTO_TEAM_ROLES.includes(r)))) fail('assignment/invalid-roles', `agents[${index}].roles must be an array of known roles`);
  const tools = raw.tools ?? null;
  if (tools !== null && (!Array.isArray(tools) || tools.some((t) => !isNonEmptyString(t)))) fail('assignment/invalid-tools', `agents[${index}].tools must be an array of tool names`);
  if (raw.costLimit !== undefined && (!isFiniteNumber(raw.costLimit) || raw.costLimit < 0)) fail('assignment/invalid-cost-limit', `agents[${index}].costLimit must be a finite non-negative number`);
  if (raw.maxDelegationDepth !== undefined && !isNonNegativeInt(raw.maxDelegationDepth)) fail('assignment/invalid-delegation-depth', `agents[${index}].maxDelegationDepth must be a non-negative integer`);
  return {
    id: raw.id,
    name: isNonEmptyString(raw.name) ? raw.name : raw.id,
    provider: isNonEmptyString(raw.provider) ? raw.provider : null,
    capabilities: [...new Set(capabilities)],
    roles: roles === null ? null : [...new Set(roles)],
    tools: tools === null ? null : [...new Set(tools)],
    available: raw.available !== false && raw.enabled !== false,
    costLimit: raw.costLimit ?? null,
    maxDelegationDepth: raw.maxDelegationDepth ?? null,
  };
}

/**
 * Assign every task an owner from live-capable agents, based on required
 * capabilities (the task's role capability plus any requiredCapabilities).
 * For implementer tasks an eligible DeepSeek agent is preferred. Eligibility
 * never expands an agent's tools/cost limit/delegation depth: an agent is
 * skipped when the task would exceed what the agent already has.
 *
 * Returns { plan, assignments, unassigned } — the plan is only revised when
 * at least one owner changed; unassigned tasks stay null and block activation.
 */
export function assignPlan(plan, { agents, at = null, actor } = {}) {
  assertValidPlan(plan, { requireOwners: false });
  if (plan.status !== 'draft') fail('plan/not-draft', 'only a draft plan can be assigned; it is already active');
  if (!Array.isArray(agents) || agents.length === 0) fail('assignment/agents-required', 'agents must be a non-empty array');
  const registry = new Map();
  agents.forEach((raw, index) => {
    const agent = normalizeAgent(raw, index);
    if (registry.has(agent.id)) fail('assignment/duplicate-agent', `duplicate agent id: ${agent.id}`);
    registry.set(agent.id, agent);
  });
  const who = actor === undefined ? { id: 'coordinator', kind: 'agent' } : normalizeActor(actor);
  const next = clone(plan);
  const assignments = [];
  const unassigned = [];
  let changed = false;

  for (let i = 0; i < next.tasks.length; i++) {
    const task = next.tasks[i];
    const required = [...new Set([ROLE_CAPABILITIES[task.role], ...task.requiredCapabilities])].filter(Boolean);
    const eligible = [];
    for (const agent of registry.values()) {
      if (!agent.available) continue;
      if (!required.every((cap) => agent.capabilities.includes(cap))) continue;
      if (agent.roles !== null && !agent.roles.includes(task.role)) continue;
      if (agent.tools !== null && !task.allowedTools.every((tool) => agent.tools.includes(tool))) continue;
      if (agent.costLimit !== null && task.estimatedCost > agent.costLimit) continue;
      if (agent.maxDelegationDepth !== null && task.delegationDepth > agent.maxDelegationDepth) continue;
      eligible.push(agent);
    }
    if (eligible.length === 0) {
      unassigned.push({ taskId: task.id, role: task.role, requiredCapabilities: required, reason: 'no_eligible_agent' });
      if (task.owner !== null || task.assignment !== null) { task.owner = null; task.assignment = null; changed = true; }
      continue;
    }
    eligible.sort((a, b) => {
      if (task.role === 'implementer') {
        const pref = Number(isDeepSeek(b.provider)) - Number(isDeepSeek(a.provider));
        if (pref !== 0) return pref;
      }
      if (b.capabilities.length !== a.capabilities.length) return b.capabilities.length - a.capabilities.length;
      return compareText(a.id, b.id);
    });
    const chosen = eligible[0];
    const deepseekPreferred = task.role === 'implementer' && isDeepSeek(chosen.provider);
    const reason = `capability match: ${required.join(', ')}${deepseekPreferred ? ' · DeepSeek preferred for implementer' : ''}`;
    const assignment = {
      agentId: chosen.id,
      provider: chosen.provider,
      role: task.role,
      requiredCapabilities: required,
      matchedCapabilities: chosen.capabilities.filter((c) => required.includes(c)),
      reason,
    };
    const previous = plan.tasks[i]?.owner ?? null;
    const previousAgent = plan.tasks[i]?.assignment?.agentId ?? null;
    if (previous !== chosen.id || previousAgent !== chosen.id) changed = true;
    task.owner = chosen.id;
    task.assignment = assignment;
    assignments.push({ taskId: task.id, agentId: chosen.id, provider: chosen.provider, reason });
  }

  if (changed) {
    next.revision = plan.revision + 1;
    next.updatedAt = at;
    next.updatedBy = who.id;
    next.history = [
      ...(Array.isArray(plan.history) ? plan.history : []),
      { revision: next.revision, at, by: who.id, actorKind: who.kind, action: 'assigned', fields: ['tasks.owner'] },
    ];
  }
  return { plan: next, assignments, unassigned };
}

/**
 * Activate a fully assigned draft plan. Only the owner may activate; after
 * this the task list, envelope and owners are frozen (no editPlan).
 */
export function activatePlan(plan, { actor, at = null } = {}) {
  assertValidPlan(plan, { requireOwners: false });
  if (plan.status !== 'draft') fail('plan/not-draft', 'the plan is already active');
  const who = normalizeActor(actor);
  if (who.kind !== 'owner') fail('plan/activation-requires-owner', 'only the owner may activate a proposed plan');
  assertValidPlan(plan, { requireOwners: true });
  const next = clone(plan);
  next.status = 'active';
  next.revision = plan.revision + 1;
  next.activation = { at, by: who.id, revision: next.revision };
  next.updatedAt = at;
  next.updatedBy = who.id;
  next.history = [
    ...(Array.isArray(plan.history) ? plan.history : []),
    { revision: next.revision, at, by: who.id, actorKind: who.kind, action: 'activated' },
  ];
  return next;
}

// ---------------------------------------------------------------------------
// Deterministic wave scheduling
// ---------------------------------------------------------------------------

/**
 * Schedule tasks into deterministic waves. A task enters a wave only when all
 * dependencies were scheduled in EARLIER waves, the global/per-role/per-owner
 * caps allow it, and none of its write files overlap an exclusive claim already
 * held by a task in this wave. Simple plans always use one call at a time.
 *
 * Returns { schema, planId, planRevision, maxParallel, configuredMaxParallel,
 *           simple, waves, order, deferred }.
 */
export function schedulePlan(plan, { tasks } = {}) {
  assertValidPlan(plan, { requireOwners: false });
  const list = tasks ?? plan.tasks;
  const graph = validateDependencyGraph(list);
  if (!graph.ok) throwErrors(graph.errors);
  const envelope = plan.envelope;
  const simple = plan.complexity === 'simple';
  const configuredMaxParallel = envelope.maxParallel;
  const maxParallel = simple ? 1 : configuredMaxParallel;
  const byId = new Map(list.map((t) => [t.id, t]));

  const roleCap = (role) => {
    const value = envelope.maxParallelPerRole;
    if (value === null || value === undefined) return maxParallel;
    if (isPositiveInt(value)) return Math.min(value, maxParallel);
    const cap = value[role];
    return cap === undefined ? maxParallel : Math.min(cap, maxParallel);
  };
  const ownerCap = (owner) => {
    const value = envelope.maxParallelPerOwner;
    if (value === null || value === undefined) return maxParallel;
    if (isPositiveInt(value)) return Math.min(value, maxParallel);
    const cap = value[owner ?? ''];
    return cap === undefined ? maxParallel : Math.min(cap, maxParallel);
  };

  const scheduled = new Set();
  const waves = [];
  const deferred = [];
  const order = [];
  let guard = 0;
  while (scheduled.size < list.length) {
    if (guard++ > list.length + 1) fail('schedule/deadlock', 'scheduler could not make progress');
    const waveIndex = waves.length;
    const ready = list.filter((t) => !scheduled.has(t.id) && (Array.isArray(t.dependsOn) ? t.dependsOn : []).every((d) => scheduled.has(d)));
    const wave = [];
    const roleCounts = new Map();
    const ownerCounts = new Map();
    for (const task of ready) {
      if (wave.length >= maxParallel) {
        deferred.push({ taskId: task.id, wave: waveIndex, reason: 'max_parallel', blockedBy: [], paths: [] });
        continue;
      }
      if ((roleCounts.get(task.role) ?? 0) >= roleCap(task.role)) {
        deferred.push({ taskId: task.id, wave: waveIndex, reason: 'role_cap', blockedBy: [], paths: [] });
        continue;
      }
      const ownerKey = task.owner ?? '';
      if ((ownerCounts.get(ownerKey) ?? 0) >= ownerCap(task.owner)) {
        deferred.push({ taskId: task.id, wave: waveIndex, reason: 'owner_cap', blockedBy: [], paths: [] });
        continue;
      }
      const files = writeFilesOf(task);
      const blockers = [];
      const paths = [];
      for (const other of wave) {
        const shared = overlappingPaths(files, writeFilesOf(other));
        if (shared.length) {
          blockers.push(other.id);
          for (const p of shared) if (!paths.includes(p)) paths.push(p);
        }
      }
      if (blockers.length) {
        deferred.push({ taskId: task.id, wave: waveIndex, reason: 'shared_write', blockedBy: blockers, paths: paths.sort(compareText) });
        continue;
      }
      wave.push(task);
      roleCounts.set(task.role, (roleCounts.get(task.role) ?? 0) + 1);
      ownerCounts.set(ownerKey, (ownerCounts.get(ownerKey) ?? 0) + 1);
    }
    if (wave.length === 0) {
      const remaining = list.filter((t) => !scheduled.has(t.id)).map((t) => t.id);
      fail('schedule/deadlock', `no task could be scheduled in wave ${waveIndex}; remaining: ${remaining.join(', ')}`, { remaining });
    }
    waves.push({
      index: waveIndex,
      tasks: wave.map((t) => t.id),
      claims: wave.map((t) => ({ taskId: t.id, paths: writeFilesOf(t) })),
    });
    for (const task of wave) { scheduled.add(task.id); order.push(task.id); }
  }

  return {
    schema: SCHEDULE_SCHEMA,
    planId: plan.id,
    planRevision: plan.revision,
    complexity: plan.complexity,
    maxParallel,
    configuredMaxParallel,
    simple,
    waves,
    order,
    deferred,
  };
}

// ---------------------------------------------------------------------------
// Secret redaction (shared by handoff)
// ---------------------------------------------------------------------------

const SECRET_KEY_RE = /^(?:(?:[A-Za-z0-9]+[_\-.])*)?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?|authorization|cookie)$|^(?:accessToken|refreshToken|authToken|apiKey|clientSecret|privateKey|secretKey|sessionToken|idToken)$/i;

const SECRET_VALUE_PATTERNS = Object.freeze([
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*[^\s,;'"]{3,}/gi, '$1=[REDACTED]'],
  [/(https?:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1[REDACTED]@'],
]);

function redactString(value) {
  let out = value;
  for (const [re, replacement] of SECRET_VALUE_PATTERNS) out = out.replace(re, replacement);
  return out;
}

function containsSecretString(value) {
  // A value still needs redaction exactly when redactString would change it.
  // Redaction is idempotent, so an already-redacted placeholder never matches.
  return redactString(value) !== value;
}

/**
 * Recursively replace secret-looking object values and string patterns.
 * Returns { value, redactedFields } where redactedFields are JSON paths (never
 * the secret values themselves). Idempotent: redacting twice is stable.
 */
export function redactSecrets(input, { path = '$' } = {}) {
  const redacted = [];
  const walk = (value, at) => {
    if (typeof value === 'string') {
      const clean = redactString(value);
      if (clean !== value) redacted.push(at);
      return clean;
    }
    if (Array.isArray(value)) return value.map((item, i) => walk(item, `${at}[${i}]`));
    if (isRecord(value)) {
      const out = {};
      for (const [key, child] of Object.entries(value)) {
        const childPath = `${at}.${key}`;
        if (SECRET_KEY_RE.test(key)) {
          out[key] = '[REDACTED]';
          if (child !== '[REDACTED]') redacted.push(childPath);
        } else {
          out[key] = walk(child, childPath);
        }
      }
      return out;
    }
    return value;
  };
  return { value: walk(input, path), redactedFields: redacted };
}

/** Return JSON paths of secret-looking values/keys without revealing values. */
export function findSecretPaths(input, { path = '$', skipKeys = [] } = {}) {
  const found = [];
  const skip = new Set(skipKeys);
  const walk = (value, at) => {
    if (typeof value === 'string') { if (containsSecretString(value)) found.push(at); return; }
    if (Array.isArray(value)) { value.forEach((item, i) => walk(item, `${at}[${i}]`)); return; }
    if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (skip.has(key)) continue;
        const childPath = `${at}.${key}`;
        if (SECRET_KEY_RE.test(key)) {
          if (child !== '[REDACTED]') found.push(childPath);
        } else walk(child, childPath);
      }
    }
  };
  walk(input, path);
  return found;
}

// ---------------------------------------------------------------------------
// Ownership epochs, write-authority tokens and handoffs
// ---------------------------------------------------------------------------

/** Deterministic write-authority token for one (plan, resource, epoch, owner). */
export function ownershipToken(planId, resource, epoch, owner) {
  return `ot_${digest('ownership', planId ?? '', normalizeClaimPath(resource) ?? '', String(epoch), String(owner ?? '')).slice(0, 32)}`;
}

export function createOwnershipState({ planId } = {}) {
  if (!isNonEmptyString(planId)) fail('ownership/plan-required', 'planId is required');
  return { schema: OWNERSHIP_SCHEMA, planId, epoch: 0, grants: {}, history: [] };
}

function ownershipErrors(state) {
  const errors = [];
  if (!isRecord(state) || state.schema !== OWNERSHIP_SCHEMA) return [{ code: 'ownership/invalid-state', message: 'ownership state is missing or has the wrong schema' }];
  if (!isNonEmptyString(state.planId)) errors.push({ code: 'ownership/invalid-state', message: 'ownership state has no planId' });
  if (!isNonNegativeInt(state.epoch)) errors.push({ code: 'ownership/invalid-state', message: 'ownership epoch must be a non-negative integer' });
  if (!isRecord(state.grants)) errors.push({ code: 'ownership/invalid-state', message: 'ownership grants must be an object' });
  return errors;
}

function assertOwnership(state) {
  const errors = ownershipErrors(state);
  if (errors.length) throwErrors(errors);
}

export function hasWriteAuthority(state, { owner, resource, token, epoch } = {}) {
  if (ownershipErrors(state).length) return false;
  const key = normalizeClaimPath(resource);
  if (key === null || !isNonEmptyString(owner) || !isNonEmptyString(token)) return false;
  const grant = state.grants[key];
  if (!grant || grant.owner !== owner || grant.token !== token) return false;
  if (epoch !== undefined && grant.epoch !== epoch) return false;
  return true;
}

/**
 * FAIL CLOSED. The caller must pass the latest authoritative ownership state
 * (not a worker-cached copy). Throws on a stale/foreign token.
 */
export function assertWriteAuthority(state, credential = {}) {
  if (!hasWriteAuthority(state, credential)) {
    fail('ownership/stale-token', `write authority is invalid for owner ${String(credential?.owner)} on ${String(credential?.resource)} (stale epoch or token)`);
  }
  return true;
}

/** Give `owner` current grants for the listed resources; bumps the global epoch. */
export function grantOwnership(state, { owner, resources, at = null } = {}) {
  assertOwnership(state);
  if (!isNonEmptyString(owner)) fail('ownership/owner-required', 'owner is required');
  if (!Array.isArray(resources) || resources.length === 0) fail('ownership/resources-required', 'resources must be a non-empty array');
  const next = clone(state);
  const epoch = state.epoch + 1;
  const grants = [];
  const skipped = [];
  for (const raw of resources) {
    const resource = normalizeClaimPath(raw);
    if (resource === null) fail('ownership/invalid-resource', `invalid resource path: ${String(raw)}`);
    const existing = next.grants[resource];
    // Granting the same resource again rotates the token; a different owner displaces the previous grant.
    next.grants[resource] = { resource, owner, epoch, token: ownershipToken(next.planId, resource, epoch, owner) };
    grants.push(next.grants[resource]);
    if (existing && existing.owner !== owner) skipped.push({ resource, previousOwner: existing.owner, previousEpoch: existing.epoch, previousToken: existing.token });
  }
  next.epoch = epoch;
  next.history = [
    ...(Array.isArray(state.history) ? state.history : []),
    { epoch, at, action: 'granted', owner, resources: grants.map((g) => g.resource), displaced: skipped },
  ];
  return { state: next, grants, displaced: skipped };
}

/** Revoke grants (all when resources is omitted); invalidates their tokens. */
export function revokeOwnership(state, { resources, at = null } = {}) {
  assertOwnership(state);
  const next = clone(state);
  const names = resources === undefined ? Object.keys(next.grants) : resources.map((r) => normalizeClaimPath(r));
  const revoked = [];
  for (const resource of names) {
    if (resource !== null && next.grants[resource]) {
      revoked.push(next.grants[resource]);
      delete next.grants[resource];
    }
  }
  if (revoked.length) {
    next.epoch = state.epoch + 1;
    next.history = [
      ...(Array.isArray(state.history) ? state.history : []),
      { epoch: next.epoch, at, action: 'revoked', resources: revoked.map((g) => g.resource) },
    ];
  }
  return { state: next, revoked };
}

/**
 * Transfer write authority for resources from one worker to another. The
 * global epoch increases and every transferred resource gets a new token, so
 * the previous owner's token is stale immediately. Throws if `from` does not
 * currently own every transferred resource.
 */
export function transferOwnership(state, { from, to, resources, at = null } = {}) {
  assertOwnership(state);
  if (!isNonEmptyString(from)) fail('ownership/from-required', 'from owner is required');
  if (!isNonEmptyString(to)) fail('ownership/to-required', 'to owner is required');
  if (from === to) fail('ownership/same-owner', 'transfer requires a different receiving owner');
  if (!Array.isArray(resources) || resources.length === 0) fail('ownership/resources-required', 'resources must be a non-empty array');
  const keys = [];
  for (const raw of resources) {
    const key = normalizeClaimPath(raw);
    if (key === null) fail('ownership/invalid-resource', `invalid resource path: ${String(raw)}`);
    if (!keys.includes(key)) keys.push(key);
  }
  for (const key of keys) {
    const grant = state.grants[key];
    if (!grant) fail('ownership/not-owner', `${from} does not hold write authority for ${key}`);
    if (grant.owner !== from) fail('ownership/not-owner', `${from} does not hold write authority for ${key} (owner is ${grant.owner})`);
  }
  const next = clone(state);
  const epoch = state.epoch + 1;
  const grants = [];
  const invalidated = [];
  for (const key of keys) {
    const old = state.grants[key];
    invalidated.push({ resource: key, owner: old.owner, epoch: old.epoch, token: old.token });
    const grant = { resource: key, owner: to, epoch, token: ownershipToken(next.planId, key, epoch, to) };
    next.grants[key] = grant;
    grants.push(grant);
  }
  next.epoch = epoch;
  next.history = [
    ...(Array.isArray(state.history) ? state.history : []),
    { epoch, at, action: 'transferred', from, to, resources: keys },
  ];
  return { state: next, grants, invalidated };
}

export const HANDOFF_REQUIRED_FIELDS = Object.freeze([
  'goal', 'goalRevision', 'baseCommit', 'changedFiles', 'acceptedDecisions',
  'evidence', 'outstandingQuestions', 'resourceOwnership', 'nextStep',
]);

/** Fields never copied into a handoff, even if the caller supplies them. */
export const HANDOFF_EXCLUDED_FIELDS = Object.freeze([
  'credentials', 'secrets', 'rawTranscript', 'messages', 'environment', 'permissions',
  'allowedTools', 'envelope', 'apiKey', 'password', 'token',
]);

const HANDOFF_INPUT_KEYS = new Set([
  'plan', 'taskId', 'from', 'to', 'ownership', 'handoffId', 'at', 'goal', 'goalRevision',
  'baseCommit', 'changedFiles', 'acceptedDecisions', 'evidence', 'outstandingQuestions',
  'nextStep', 'resources',
]);

/**
 * Issue a handoff from `from` to `to` for an active plan task.
 *
 * Guarantees, in one deterministic call:
 *   * required context is validated (goal + revision, base commit, changed
 *     files inside the task's allowedFiles, decisions, evidence, questions,
 *     exact next step, resource ownership);
 *   * unknown/unnecessary input fields are omitted (names only are recorded);
 *   * secrets are redacted from every copied text and object field;
 *   * the previous worker's write authority is invalidated: the ownership
 *     epoch advances and the returned `ownership` state is the only one that
 *     recognises the new owner's token (the handoff lists the invalidated
 *     tokens for audit).
 *
 * Returns { handoff, ownership }.
 */
export function issueHandoff(input = {}) {
  if (!isRecord(input)) fail('handoff/invalid-input', 'issueHandoff expects an object');
  const { plan, taskId, from, to, ownership, at = null } = input;
  if (!isRecord(plan)) fail('handoff/plan-required', 'plan is required');
  assertValidPlan(plan, { requireOwners: false });
  if (plan.status !== 'active') fail('handoff/plan-not-active', 'handoff requires an activated plan');
  assertValidPlan(plan, { requireOwners: true });
  const task = plan.tasks.find((t) => t.id === taskId);
  if (!task) fail('handoff/task-not-found', `task not found: ${String(taskId)}`);
  if (!isNonEmptyString(from)) fail('handoff/from-required', 'from worker is required');
  if (!isNonEmptyString(to)) fail('handoff/to-required', 'to worker is required');
  if (from === to) fail('handoff/same-worker', 'a handoff must go to a different worker');
  assertOwnership(ownership);
  if (ownership.planId !== plan.id) fail('ownership/plan-mismatch', `ownership state is for ${ownership.planId}, not ${plan.id}`);

  if (input.goal !== undefined && input.goal !== plan.goal) fail('handoff/goal-mismatch', 'handoff goal does not match the plan goal');
  if (input.goalRevision !== undefined && input.goalRevision !== plan.revision) fail('handoff/revision-mismatch', `handoff goalRevision ${input.goalRevision} does not match plan revision ${plan.revision}`);
  const goal = input.goal ?? plan.goal;
  const goalRevision = input.goalRevision ?? plan.revision;

  if (!isNonEmptyString(input.baseCommit)) fail('handoff/base-commit-required', 'baseCommit is required');
  if (!Array.isArray(input.changedFiles) || input.changedFiles.some((f) => !isNonEmptyString(f))) fail('handoff/changed-files-invalid', 'changedFiles must be an array of paths');
  if (!Array.isArray(input.acceptedDecisions)) fail('handoff/accepted-decisions-required', 'acceptedDecisions must be an array');
  if (!Array.isArray(input.evidence) || input.evidence.length === 0) fail('handoff/evidence-required', 'evidence must be a non-empty array');
  if (!Array.isArray(input.outstandingQuestions)) fail('handoff/outstanding-questions-required', 'outstandingQuestions must be an array');
  if (!isNonEmptyString(input.nextStep)) fail('handoff/next-step-required', 'nextStep must be an exact, non-empty instruction');

  for (const raw of input.changedFiles) {
    const changed = normalizeClaimPath(raw);
    if (changed === null) fail('handoff/changed-files-invalid', `invalid changed file: ${String(raw)}`);
    if (!task.allowedFiles.some((allowed) => isPathWithin(changed, allowed))) {
      fail('handoff/changed-file-outside-scope', `changed file "${changed}" is outside task ${task.id} allowedFiles`);
    }
  }

  const resources = input.resources === undefined ? writeFilesOf(task) : input.resources;
  if (!Array.isArray(resources)) fail('handoff/resources-invalid', 'resources must be an array');
  let nextOwnership = clone(ownership);
  let grants = [];
  let invalidated = [];
  if (resources.length > 0) {
    const transfer = transferOwnership(nextOwnership, { from, to, resources, at });
    nextOwnership = transfer.state;
    grants = transfer.grants;
    invalidated = transfer.invalidated;
  }

  const content = {
    goal,
    goalRevision,
    baseCommit: input.baseCommit,
    changedFiles: [...input.changedFiles],
    acceptedDecisions: clone(input.acceptedDecisions),
    evidence: clone(input.evidence),
    outstandingQuestions: clone(input.outstandingQuestions),
    nextStep: input.nextStep,
  };
  const safe = redactSecrets(content);
  const omittedFields = Object.keys(input).filter((k) => !HANDOFF_INPUT_KEYS.has(k)).sort(compareText);
  const handoffId = isNonEmptyString(input.handoffId)
    ? input.handoffId
    : `ho_${digest('handoff', plan.id, task.id, from, to, String(nextOwnership.epoch), String(goalRevision)).slice(0, 12)}`;
  const handoff = {
    schema: HANDOFF_SCHEMA,
    id: handoffId,
    planId: plan.id,
    taskId: task.id,
    workspaceId: plan.workspaceId,
    from,
    to,
    ...safe.value,
    goalDigest: digest('goal', plan.goal),
    resourceOwnership: grants.map((g) => ({ resource: g.resource, owner: g.owner, epoch: g.epoch, token: g.token })),
    ownershipEpoch: nextOwnership.epoch,
    invalidated,
    redactedFields: safe.redactedFields,
    omittedFields,
    createdAt: at,
  };
  const result = validateHandoff(handoff, { plan });
  if (!result.ok) throwErrors(result.errors);
  return { handoff, ownership: nextOwnership };
}

/**
 * Validate a handoff object. With { plan } it also enforces goal/revision match
 * (goal digest covers a redacted goal), changed files inside the task scope,
 * and resource ownership tokens consistent with the handoff ownership epoch.
 * Returns { ok, errors } and never throws.
 */
export function validateHandoff(handoff, { plan } = {}) {
  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  if (!isRecord(handoff)) return { ok: false, errors: [{ code: 'handoff/invalid', path: '$', message: 'handoff must be an object' }] };
  if (handoff.schema !== HANDOFF_SCHEMA) add('handoff/schema', 'schema', `schema must be ${HANDOFF_SCHEMA}`);
  if (!isNonEmptyString(handoff.planId)) add('handoff/plan-id-required', 'planId', 'planId is required');
  if (!isNonEmptyString(handoff.taskId)) add('handoff/task-id-required', 'taskId', 'taskId is required');
  if (!isNonEmptyString(handoff.from)) add('handoff/from-required', 'from', 'from worker is required');
  if (!isNonEmptyString(handoff.to)) add('handoff/to-required', 'to', 'to worker is required');
  if (!isNonEmptyString(handoff.goal)) add('handoff/goal-required', 'goal', 'goal must be non-empty text');
  if (!isPositiveInt(handoff.goalRevision)) add('handoff/goal-revision-required', 'goalRevision', 'goalRevision must be a positive integer');
  if (!isNonEmptyString(handoff.baseCommit)) add('handoff/base-commit-required', 'baseCommit', 'baseCommit is required');
  if (!Array.isArray(handoff.changedFiles) || handoff.changedFiles.some((f) => !isNonEmptyString(f))) add('handoff/changed-files-invalid', 'changedFiles', 'changedFiles must be an array of paths');
  if (!Array.isArray(handoff.acceptedDecisions)) add('handoff/accepted-decisions-required', 'acceptedDecisions', 'acceptedDecisions must be an array');
  if (!Array.isArray(handoff.evidence) || handoff.evidence.length === 0) add('handoff/evidence-required', 'evidence', 'evidence must be a non-empty array');
  if (!Array.isArray(handoff.outstandingQuestions)) add('handoff/outstanding-questions-required', 'outstandingQuestions', 'outstandingQuestions must be an array');
  if (!Array.isArray(handoff.resourceOwnership)) add('handoff/resource-ownership-required', 'resourceOwnership', 'resourceOwnership must be an array');
  else {
    handoff.resourceOwnership.forEach((grant, i) => {
      if (!isRecord(grant) || !isNonEmptyString(grant.resource) || !isNonEmptyString(grant.owner) || !isNonNegativeInt(grant.epoch) || !isNonEmptyString(grant.token)) {
        add('handoff/resource-ownership-invalid', `resourceOwnership[${i}]`, 'resourceOwnership entries need resource, owner, epoch and token');
      } else if (!isNonNegativeInt(handoff.ownershipEpoch) || grant.epoch !== handoff.ownershipEpoch) {
        add('handoff/ownership-epoch-mismatch', `resourceOwnership[${i}].epoch`, 'resource ownership epoch must equal handoff ownershipEpoch');
      } else if (isNonEmptyString(handoff.planId) && ownershipToken(handoff.planId, grant.resource, grant.epoch, grant.owner) !== grant.token) {
        add('handoff/resource-ownership-invalid', `resourceOwnership[${i}].token`, 'write-authority token does not match the handoff plan, resource, epoch and owner');
      }
    });
  }
  if (!isNonEmptyString(handoff.nextStep)) add('handoff/next-step-required', 'nextStep', 'nextStep must be an exact, non-empty instruction');

  // Secrets: ignore ownership/token bookkeeping fields, scan everything else.
  const scanCopy = clone(handoff);
  delete scanCopy.resourceOwnership;
  delete scanCopy.invalidated;
  delete scanCopy.redactedFields;
  for (const p of findSecretPaths(scanCopy)) add('handoff/secret-detected', p, `handoff contains a secret-looking value at ${p}`);

  if (plan) {
    if (!isRecord(plan)) add('handoff/invalid-plan', 'plan', 'plan option must be an object');
    else {
      const redactedGoal = redactSecrets(plan.goal).value;
      if (handoff.goal !== plan.goal && handoff.goal !== redactedGoal) add('handoff/goal-mismatch', 'goal', 'handoff goal does not match the plan goal');
      if (handoff.goalDigest !== undefined && handoff.goalDigest !== digest('goal', plan.goal)) add('handoff/goal-digest-mismatch', 'goalDigest', 'handoff goalDigest does not match the plan goal');
      if (handoff.goalRevision !== plan.revision) add('handoff/revision-mismatch', 'goalRevision', `handoff goalRevision must equal plan revision ${plan.revision}`);
      if (handoff.planId !== plan.id) add('handoff/plan-mismatch', 'planId', 'handoff planId does not match the plan');
      const task = Array.isArray(plan.tasks) ? plan.tasks.find((t) => t.id === handoff.taskId) : undefined;
      if (!task) add('handoff/task-not-found', 'taskId', 'handoff task is not in the plan');
      else if (Array.isArray(handoff.changedFiles)) {
        for (const raw of handoff.changedFiles) {
          if (!isNonEmptyString(raw)) continue;
          const changed = normalizeClaimPath(raw);
          if (changed === null || !task.allowedFiles.some((a) => isPathWithin(changed, a))) add('handoff/changed-file-outside-scope', 'changedFiles', `changed file "${String(raw)}" is outside task ${task.id} allowedFiles`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function assertValidHandoff(handoff, options = {}) {
  const result = validateHandoff(handoff, options);
  if (!result.ok) throwErrors(result.errors);
  return handoff;
}

// ---------------------------------------------------------------------------
// Independent review
// ---------------------------------------------------------------------------

export const REVIEW_STATUSES = Object.freeze(['in_review', 'changes_requested', 'approved', 'held']);

function normalizeId(value, label) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (isRecord(value) && isNonEmptyString(value.id)) return value.id;
  fail('review/invalid-id', `${label} must be a non-empty id string or { id }`);
}

/** Consequential or privileged changes require an independent reviewer. */
export function requiresIndependentReview(change) {
  if (!isRecord(change)) return true;
  return change.consequential !== false || change.privileged === true;
}

function normalizeCriteria(list) {
  if (!Array.isArray(list) || list.length === 0) fail('review/acceptance-criteria-required', 'acceptanceCriteria must be a non-empty array');
  const out = [];
  const seen = new Set();
  for (const item of list) {
    let id;
    let statement;
    if (typeof item === 'string') { id = item; statement = item; }
    else if (isRecord(item)) { id = item.id; statement = item.statement ?? item.wording ?? item.text ?? item.id; }
    if (!isNonEmptyString(id)) fail('review/invalid-criterion', 'each acceptance criterion needs an id');
    if (seen.has(id)) fail('review/duplicate-criterion', `duplicate acceptance criterion: ${id}`);
    seen.add(id);
    out.push({ id, statement: isNonEmptyString(statement) ? statement : id });
  }
  return out;
}

function normalizeReviewer(reviewer) {
  if (reviewer === undefined || reviewer === null) return null;
  if (typeof reviewer === 'string' && reviewer.trim()) return { id: reviewer.trim(), independent: true, available: true };
  if (isRecord(reviewer) && isNonEmptyString(reviewer.id)) {
    return {
      id: reviewer.id,
      independent: reviewer.independent !== false,
      available: reviewer.available !== false,
      provider: isNonEmptyString(reviewer.provider) ? reviewer.provider : null,
    };
  }
  fail('review/invalid-reviewer', 'reviewer must be an id string, { id, independent?, available? } or null');
}

function validateReviewShape(review) {
  if (!isRecord(review) || review.schema !== REVIEW_SCHEMA) fail('review/invalid', 'review object is missing or has the wrong schema');
}

/**
 * Open an independent review of a change revision against acceptance criteria.
 *   * same-agent self review is rejected (`review/self-review-blocked`);
 *   * a consequential/privileged change with no independent or available
 *     reviewer is HELD (`independence_unavailable` / `reviewer_unavailable`);
 *   * non-consequential changes (explicit `consequential: false`) still need
 *     a different reviewer; they do not require a declared-independent one.
 */
export function openReview({ change, reviewer, at = null, reviewId, maxRepairCycles } = {}) {
  if (!isRecord(change)) fail('review/change-required', 'change must be an object');
  if (!isNonEmptyString(change.id)) fail('review/change-id-required', 'change.id is required');
  const revision = change.revision === undefined ? 1 : change.revision;
  if (!isPositiveInt(revision)) fail('review/change-revision-invalid', 'change.revision must be a positive integer');
  const author = normalizeId(change.author, 'change.author');
  const consequential = change.consequential !== false;
  const privileged = change.privileged === true;
  const independenceRequired = consequential || privileged;
  const criteria = normalizeCriteria(change.acceptanceCriteria);
  const rv = normalizeReviewer(reviewer);
  const reviewerId = rv?.id ?? null;
  if (reviewerId !== null && reviewerId === author) {
    fail('review/self-review-blocked', 'a reviewer cannot review or approve their own change');
  }
  const cycleBudget = maxRepairCycles === undefined
    ? (change.maxRepairCycles === undefined ? DEFAULT_MAX_REPAIR_CYCLES : change.maxRepairCycles)
    : maxRepairCycles;
  if (!isNonNegativeInt(cycleBudget)) fail('review/invalid-repair-budget', 'maxRepairCycles must be a non-negative integer');

  let status = 'in_review';
  let holdReason = null;
  if (rv === null) { status = 'held'; holdReason = independenceRequired ? 'independence_unavailable' : 'reviewer_unavailable'; }
  else if (!rv.available) { status = 'held'; holdReason = 'reviewer_unavailable'; }
  else if (independenceRequired && !rv.independent) { status = 'held'; holdReason = 'independence_unavailable'; }

  const id = isNonEmptyString(reviewId)
    ? reviewId
    : `rv_${digest('review', change.id, String(revision), author, reviewerId ?? 'none').slice(0, 12)}`;
  const title = isNonEmptyString(change.title) ? change.title : null;
  return {
    schema: REVIEW_SCHEMA,
    id,
    changeId: change.id,
    changeRevision: revision,
    changeTitle: title,
    author,
    reviewer: reviewerId,
    reviewerMeta: rv === null ? null : { independent: rv.independent, available: rv.available, provider: rv.provider ?? null },
    consequential,
    privileged,
    independenceRequired,
    status,
    holdReason,
    acceptanceCriteria: criteria,
    findings: [],
    nextFindingSeq: 1,
    repairCycles: 0,
    maxRepairCycles: cycleBudget,
    decisions: [],
    events: [{ at, type: 'review_opened', by: reviewerId ?? author }],
    approvedBy: null,
    approvedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

function validateReproduction(reproduction) {
  if (!isRecord(reproduction)) fail('review/reproduction-required', 'a finding needs a reproducible reproduction { steps, expected, actual }');
  const stepsOk = (Array.isArray(reproduction.steps) && reproduction.steps.length > 0 && reproduction.steps.every((s) => isNonEmptyString(s)))
    || isNonEmptyString(reproduction.steps);
  if (!stepsOk) fail('review/reproduction-required', 'reproduction.steps must be a non-empty string or array of steps');
  if (!isNonEmptyString(reproduction.expected)) fail('review/reproduction-required', 'reproduction.expected must be non-empty text');
  if (!isNonEmptyString(reproduction.actual)) fail('review/reproduction-required', 'reproduction.actual must be non-empty text');
  if (reproduction.command !== undefined && !isNonEmptyString(reproduction.command)) fail('review/reproduction-required', 'reproduction.command must be non-empty text when supplied');
  return clone(reproduction);
}

function requireReviewStatus(review, allowed, operation) {
  if (!allowed.includes(review.status)) fail('review/invalid-state', `${operation} is not allowed while review status is ${review.status}`);
}

/**
 * Record a reproducible finding against one acceptance criterion of the
 * change under review. `reproduction` must carry steps, expected and actual.
 */
export function addFinding(review, finding, { at = null } = {}) {
  validateReviewShape(review);
  requireReviewStatus(review, ['in_review'], 'addFinding');
  if (!isRecord(finding)) fail('review/invalid-finding', 'finding must be an object');
  if (!isNonEmptyString(finding.criterionId)) fail('review/criterion-required', 'finding.criterionId is required');
  const criterion = review.acceptanceCriteria.find((c) => c.id === finding.criterionId);
  if (!criterion) fail('review/unknown-criterion', `finding references unknown acceptance criterion: ${finding.criterionId}`);
  if (!isNonEmptyString(finding.summary)) fail('review/finding-summary-required', 'finding.summary is required');
  const reproduction = validateReproduction(finding.reproduction);
  const next = clone(review);
  const id = isNonEmptyString(finding.id) ? finding.id : `fd_${review.id}_${review.nextFindingSeq}`;
  if (next.findings.some((f) => f.id === id)) fail('review/duplicate-finding-id', `duplicate finding id: ${id}`);
  const status = finding.severity ?? 'major';
  if (!['blocker', 'major', 'minor'].includes(status)) fail('review/invalid-severity', 'finding.severity must be blocker, major or minor');
  next.findings.push({
    id,
    criterionId: criterion.id,
    criterionStatement: criterion.statement,
    summary: finding.summary,
    reproduction,
    severity: status,
    status: 'open',
    recordedAt: at,
    resolution: null,
  });
  next.nextFindingSeq = review.nextFindingSeq + 1;
  next.updatedAt = at;
  next.events = [...(review.events ?? []), { at, type: 'finding_recorded', by: review.reviewer ?? review.author, findingId: id }];
  return next;
}

/** Resolve one open finding with the evidence that shows the repair. */
export function resolveFinding(review, findingId, { evidence, at = null } = {}) {
  validateReviewShape(review);
  requireReviewStatus(review, ['in_review', 'changes_requested'], 'resolveFinding');
  const next = clone(review);
  const finding = next.findings.find((f) => f.id === findingId);
  if (!finding) fail('review/finding-not-found', `finding not found: ${String(findingId)}`);
  if (finding.status !== 'open') fail('review/finding-not-open', `finding ${findingId} is not open`);
  const okEvidence = isNonEmptyString(evidence)
    || (Array.isArray(evidence) && evidence.length > 0)
    || (isRecord(evidence) && Object.keys(evidence).length > 0);
  if (!okEvidence) fail('review/resolution-evidence-required', 'resolving a finding needs evidence');
  finding.status = 'resolved';
  finding.resolution = { evidence: clone(evidence), resolvedAt: at };
  next.updatedAt = at;
  next.events = [...(review.events ?? []), { at, type: 'finding_resolved', by: review.author, findingId }];
  return next;
}

/** After a repair, resubmit the revised change for the next review round. */
export function resubmitReview(review, { at = null, changeRevision } = {}) {
  validateReviewShape(review);
  if (review.status !== 'changes_requested') fail('review/invalid-state', `resubmitReview requires status changes_requested (currently ${review.status})`);
  const open = review.findings.filter((f) => f.status === 'open');
  if (open.length) fail('review/open-findings', `${open.length} finding(s) must be resolved before resubmission`);
  const nextRevision = changeRevision === undefined ? review.changeRevision + 1 : changeRevision;
  if (!isPositiveInt(nextRevision) || nextRevision <= review.changeRevision) {
    fail('review/change-revision-invalid', `changeRevision must be greater than ${review.changeRevision}`);
  }
  const next = clone(review);
  next.changeRevision = nextRevision;
  next.status = 'in_review';
  next.updatedAt = at;
  next.events = [...(review.events ?? []), { at, type: 'resubmitted', by: review.author, changeRevision: nextRevision }];
  return next;
}

/**
 * Reviewer decision on a resubmitted/current change.
 *   * only the assigned reviewer may decide;
 *   * approval by the author is always rejected, and approval of a held /
 *     not-independent consequential review is rejected;
 *   * approval is refused while any finding is open;
 *   * request_changes consumes one repair cycle; when the budget is spent the
 *     review becomes HELD with holdReason `repair_cycle_limit` instead of
 *     allowing another cycle.
 */
export function decideReview(review, { decision, reviewer, rationale = null, at = null } = {}) {
  validateReviewShape(review);
  const by = normalizeId(reviewer, 'reviewer');
  if (by !== review.reviewer) fail('review/not-assigned-reviewer', `only the assigned reviewer (${String(review.reviewer)}) may decide this review`);
  if (by === review.author) fail('review/self-approval-forbidden', 'an agent cannot approve its own change or privileged operation');
  if (review.status === 'held') {
    const code = review.holdReason === 'independence_unavailable' ? 'review/independence-unavailable' : 'review/held';
    fail(code, `review is held: ${review.holdReason}`);
  }
  if (review.status !== 'in_review') fail('review/not-in-review', `review is ${review.status}; it cannot be decided now`);
  if (review.independenceRequired && review.reviewerMeta && review.reviewerMeta.independent !== true) {
    fail('review/independence-unavailable', 'independent review is unavailable for a consequential change');
  }
  if (!['approve', 'request_changes'].includes(decision)) fail('review/invalid-decision', 'decision must be approve or request_changes');

  const open = review.findings.filter((f) => f.status === 'open');
  const next = clone(review);
  if (decision === 'approve') {
    if (open.length) fail('review/open-findings', `cannot approve while ${open.length} finding(s) are open`, { openFindings: open.map((f) => f.id) });
    next.status = 'approved';
    next.approvedBy = by;
    next.approvedAt = at;
    next.decisions = [...review.decisions, { decision: 'approve', by, at, rationale, openFindings: 0, repairCycles: review.repairCycles }];
    next.events = [...(review.events ?? []), { at, type: 'approved', by }];
    next.updatedAt = at;
    return next;
  }

  if (open.length === 0) fail('review/no-open-findings', 'request_changes needs at least one open, reproducible finding against an acceptance criterion');
  const held = review.repairCycles >= review.maxRepairCycles;
  if (held) {
    next.status = 'held';
    next.holdReason = 'repair_cycle_limit';
    next.decisions = [...review.decisions, { decision: 'request_changes', by, at, rationale, outcome: 'held', openFindings: open.length, repairCycles: review.repairCycles }];
    next.events = [...(review.events ?? []), { at, type: 'repair_cycle_limit_reached', by }];
  } else {
    next.status = 'changes_requested';
    next.repairCycles = review.repairCycles + 1;
    next.decisions = [...review.decisions, { decision: 'request_changes', by, at, rationale, outcome: 'repair_requested', openFindings: open.length, repairCycles: next.repairCycles }];
    next.events = [...(review.events ?? []), { at, type: 'changes_requested', by, repairCycle: next.repairCycles }];
  }
  next.updatedAt = at;
  return next;
}

export { normalizeClaimPath, summarizeErrors };
