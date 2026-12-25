// B3 Auto Team — stateless owner-only read-only plan/eligibility explanation.
//
// Route wired in app.js: GET /api/v1/v7/team/explain
//
// The existing Auto Team core (packages/shall-product/src/autoTeam.js) is
// already pure and deterministic. This module exposes a planning PREVIEW over
// a single, strictly bounded, owner-supplied `requirements` JSON query value:
// it builds a draft plan (template roles, task contracts, dependency graph,
// explicit write claims), assigns agents by capability, computes deterministic
// waves with exclusive write claims, evaluates independent-reviewer
// eligibility for consequential tasks, and reports per-task/per-agent and
// per-reviewer exclusions plus advisory activation/review readiness.
//
// It is not an execution surface. It never persists a plan, workspace, agent
// registry, ownership state, review or history row; never activates a plan;
// never opens a review; never calls a provider, model, agent or tool; never
// reads the database, filesystem, environment, clock or randomness; and never
// spends or grants authority. `gates` is an informational projection of the
// pure validatePlan(requireOwners) result plus reviewer eligibility; it is not
// an authorization to activate or dispatch anything.
//
// Transport contract:
//   - only query parameter: `requirements` (URL-encoded JSON object);
//   - unknown/repeated parameters, malformed/over-bound JSON, unknown fields,
//     wrong types and out-of-bound values throw a 400 AutoTeamExplainError with
//     fixed, content-free messages (rejected values are never echoed);
//   - pure AutoTeam validation errors are mapped to HTTP 400 carrying only the
//     module's fixed error codes and fixed index-based paths (never messages
//     that could embed caller-supplied ids or text);
//   - every returned view is deep-frozen and byte-identical for identical
//     requirements. No timestamps are generated or echoed.

import {
  AUTO_TEAM_ROLES, ROLE_CAPABILITIES, COMPLEXITIES, TEMPLATE_MODES,
  AutoTeamError, createWorkspaceTeamConfig, buildTeamPlan, assignPlan,
  schedulePlan, validatePlan, openReview,
} from '../../../packages/shall-product/src/autoTeam.js';

export const AUTO_TEAM_EXPLANATION_SCHEMA = 'shall.autoTeam.planExplanation.v1';
export const AUTO_TEAM_EXPLAIN_PATH = '/api/v1/v7/team/explain';
export const AUTO_TEAM_EXPLAIN_QUERY_FIELDS = Object.freeze(['requirements']);

/** Tight transport bounds for the owner-supplied GET query (not the pure maxima). */
export const AUTO_TEAM_EXPLAIN_LIMITS = Object.freeze({
  maxQueryLength: 32_768,
  maxQueryPairs: 4,
  maxJsonFieldLength: 24_576,
  maxJsonDepth: 10,
  maxJsonNodes: 4_096,
  maxTasks: 16,
  maxAgents: 16,
  maxReviewers: 8,
  maxRoles: 8,
  maxTextLength: 300,
  maxIdLength: 64,
  maxPathLength: 180,
  maxPathList: 24,
  maxTools: 16,
  maxToolLength: 48,
  maxCapabilities: 12,
  maxCapabilityLength: 48,
  maxDependsOn: 16,
  maxDeadlineLength: 64,
  maxEstimatedCost: 1_000_000_000,
  maxParallel: 16,
  maxDelegationDepth: 4,
  maxRepairCycles: 8,
  maxPerOwnerCaps: 16,
  maxReasonList: 32,
});

const LIMITS = AUTO_TEAM_EXPLAIN_LIMITS;
const ROLE_SET = new Set(AUTO_TEAM_ROLES);
const QUERY_FIELD_SET = new Set(AUTO_TEAM_EXPLAIN_QUERY_FIELDS);
const REQUIREMENTS_KEYS = new Set([
  'workspaceId', 'goal', 'template', 'roles', 'complexity', 'envelope',
  'tasks', 'agents', 'reviewers',
]);
const ENVELOPE_KEYS = new Set([
  'maxParallel', 'maxParallelPerRole', 'maxParallelPerOwner',
  'maxEstimatedCost', 'allowedTools', 'maxDelegationDepth', 'maxRepairCycles',
]);
const TASK_KEYS = new Set([
  'id', 'title', 'role', 'kind', 'deliverable', 'allowedFiles', 'writeFiles',
  'allowedTools', 'estimatedCost', 'deadline', 'test', 'stopCondition',
  'dependsOn', 'requiredCapabilities', 'consequential', 'delegationDepth',
]);
const AGENT_KEYS = new Set([
  'id', 'name', 'provider', 'capabilities', 'roles', 'tools', 'available',
  'enabled', 'costLimit', 'maxDelegationDepth',
]);
const REVIEWER_KEYS = new Set(['id', 'independent', 'available', 'provider']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export class AutoTeamExplainError extends Error {
  constructor(code, message, reasons = []) {
    super(`${code}: ${message}`);
    this.name = 'AutoTeamExplainError';
    this.code = code;
    this.status = 400;
    this.reasons = reasons;
  }
}

function fail(code, message) {
  throw new AutoTeamExplainError(code, message);
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function entriesFromQuery(query) {
  let entries;
  if (typeof query === 'string') {
    if (query.length > LIMITS.maxQueryLength) {
      fail('auto_team_explain/query_too_large', `query exceeds ${LIMITS.maxQueryLength} characters`);
    }
    const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
    entries = [...params.entries()];
  } else if (query instanceof URLSearchParams) {
    if (query.toString().length > LIMITS.maxQueryLength) {
      fail('auto_team_explain/query_too_large', `query exceeds ${LIMITS.maxQueryLength} characters`);
    }
    entries = [...query.entries()];
  } else {
    fail('auto_team_explain/invalid_query', 'query must be a URLSearchParams or a query string');
  }
  if (entries.length > LIMITS.maxQueryPairs) {
    fail('auto_team_explain/query_too_large',
      `query has more than ${LIMITS.maxQueryPairs} parameters`);
  }
  return entries;
}

function assertJsonBounds(value) {
  let nodes = 0;
  const stack = [[value, 1]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop();
    nodes += 1;
    if (nodes > LIMITS.maxJsonNodes) {
      fail('auto_team_explain/json_too_large', 'requirements contains too many JSON values');
    }
    if (depth > LIMITS.maxJsonDepth) {
      fail('auto_team_explain/json_too_deep', 'requirements exceeds the JSON nesting bound');
    }
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) {
        stack.push([current[index], depth + 1]);
      }
    } else if (isRecord(current)) {
      for (const child of Object.values(current)) stack.push([child, depth + 1]);
    }
  }
}

function parseRequirementsValue(value) {
  if (typeof value !== 'string') {
    fail('auto_team_explain/invalid_requirements', 'requirements must be a JSON string');
  }
  if (value.length > LIMITS.maxJsonFieldLength) {
    fail('auto_team_explain/value_too_long',
      `requirements exceeds ${LIMITS.maxJsonFieldLength} characters`);
  }
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return fail('auto_team_explain/invalid_json', 'requirements must be valid JSON');
  }
  assertJsonBounds(parsed);
  return parsed;
}

/**
 * Parse and validate the explain GET query into owner-supplied requirements.
 * Only `requirements` is accepted; repeated or unknown fields are refused with
 * fixed messages. Never echoes the raw rejected value.
 */
export function parseAutoTeamExplainQuery(query) {
  const entries = entriesFromQuery(query);
  let requirements;
  let seenRequirements = false;
  for (const [field, raw] of entries) {
    if (!QUERY_FIELD_SET.has(field)) {
      fail('auto_team_explain/unknown_query_field', 'unsupported query parameter');
    }
    if (field === 'requirements') {
      if (seenRequirements) {
        fail('auto_team_explain/duplicate_query_field', 'requirements must not be repeated');
      }
      seenRequirements = true;
      requirements = parseRequirementsValue(raw);
    }
  }
  if (!seenRequirements) {
    fail('auto_team_explain/missing_requirements', 'requirements is required');
  }
  return { requirements };
}

// ---------------------------------------------------------------------------
// Strict shape/type/bound validation. Messages are fixed; field names are
// module-authored constants, never caller-supplied text.
// ---------------------------------------------------------------------------

function assertOnlyKeys(record, allowed, what) {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      fail('auto_team_explain/unknown_field', `${what} contains an unsupported field`);
    }
  }
}

function validateText(value, field, max) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('auto_team_explain/invalid_text', `${field} must be a non-empty string`);
  }
  if (value.length > max) {
    fail('auto_team_explain/value_too_long', `${field} exceeds ${max} characters`);
  }
  if (CONTROL_CHARS.test(value)) {
    fail('auto_team_explain/invalid_text', `${field} must not contain control characters`);
  }
}

function validateOptionalText(value, field, max) {
  if (value === undefined) return;
  validateText(value, field, max);
}

function validateStringList(value, field, { min = 0, max, itemMax }) {
  if (!Array.isArray(value)) {
    fail('auto_team_explain/invalid_list', `${field} must be an array of strings`);
  }
  if (value.length < min || value.length > max) {
    fail('auto_team_explain/list_size', `${field} must contain between ${min} and ${max} entries`);
  }
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      fail('auto_team_explain/invalid_text', `${field} entries must be non-empty strings`);
    }
    if (item.length > itemMax) {
      fail('auto_team_explain/value_too_long', `${field} entries exceed ${itemMax} characters`);
    }
    if (CONTROL_CHARS.test(item)) {
      fail('auto_team_explain/invalid_text', `${field} entries must not contain control characters`);
    }
  }
}

function validateRoleList(value, field, { min = 1 } = {}) {
  validateStringList(value, field, { min, max: LIMITS.maxRoles, itemMax: LIMITS.maxIdLength });
  const seen = new Set();
  for (const role of value) {
    if (!ROLE_SET.has(role)) {
      fail('auto_team_explain/invalid_role', `${field} contains an unknown role`);
    }
    if (seen.has(role)) {
      fail('auto_team_explain/duplicate_role', `${field} contains a duplicate role`);
    }
    seen.add(role);
  }
}

function validatePositiveInt(value, field, max) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    fail('auto_team_explain/out_of_bounds', `${field} must be an integer from 1 to ${max}`);
  }
}

function validateEnvelope(envelope) {
  if (!isRecord(envelope)) {
    fail('auto_team_explain/invalid_envelope', 'envelope must be a JSON object');
  }
  assertOnlyKeys(envelope, ENVELOPE_KEYS, 'envelope');
  if ('maxParallel' in envelope) validatePositiveInt(envelope.maxParallel, 'envelope.maxParallel', LIMITS.maxParallel);
  if ('maxEstimatedCost' in envelope) {
    const value = envelope.maxEstimatedCost;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > LIMITS.maxEstimatedCost) {
      fail('auto_team_explain/out_of_bounds', `envelope.maxEstimatedCost must be between 0 and ${LIMITS.maxEstimatedCost}`);
    }
  }
  if ('allowedTools' in envelope) {
    validateStringList(envelope.allowedTools, 'envelope.allowedTools', {
      max: LIMITS.maxTools, itemMax: LIMITS.maxToolLength,
    });
  }
  if ('maxDelegationDepth' in envelope) {
    const value = envelope.maxDelegationDepth;
    if (!Number.isInteger(value) || value < 0 || value > LIMITS.maxDelegationDepth) {
      fail('auto_team_explain/out_of_bounds',
        `envelope.maxDelegationDepth must be an integer from 0 to ${LIMITS.maxDelegationDepth}`);
    }
  }
  if ('maxRepairCycles' in envelope) {
    const value = envelope.maxRepairCycles;
    if (!Number.isInteger(value) || value < 0 || value > LIMITS.maxRepairCycles) {
      fail('auto_team_explain/out_of_bounds',
        `envelope.maxRepairCycles must be an integer from 0 to ${LIMITS.maxRepairCycles}`);
    }
  }
  if ('maxParallelPerRole' in envelope && envelope.maxParallelPerRole !== null) {
    const value = envelope.maxParallelPerRole;
    if (Number.isInteger(value)) {
      validatePositiveInt(value, 'envelope.maxParallelPerRole', LIMITS.maxParallel);
    } else if (isRecord(value)) {
      const keys = Object.keys(value);
      if (keys.length === 0 || keys.length > AUTO_TEAM_ROLES.length) {
        fail('auto_team_explain/out_of_bounds', 'envelope.maxParallelPerRole has an invalid number of role caps');
      }
      for (const key of keys) {
        if (!ROLE_SET.has(key)) {
          fail('auto_team_explain/invalid_envelope', 'envelope.maxParallelPerRole contains an unknown role');
        }
        validatePositiveInt(value[key], 'envelope.maxParallelPerRole cap', LIMITS.maxParallel);
      }
    } else {
      fail('auto_team_explain/invalid_envelope', 'envelope.maxParallelPerRole must be null, an integer or an object');
    }
  }
  if ('maxParallelPerOwner' in envelope && envelope.maxParallelPerOwner !== null) {
    const value = envelope.maxParallelPerOwner;
    if (Number.isInteger(value)) {
      validatePositiveInt(value, 'envelope.maxParallelPerOwner', LIMITS.maxParallel);
    } else if (isRecord(value)) {
      const keys = Object.keys(value);
      if (keys.length === 0 || keys.length > LIMITS.maxPerOwnerCaps) {
        fail('auto_team_explain/out_of_bounds', 'envelope.maxParallelPerOwner has an invalid number of owner caps');
      }
      for (const key of keys) {
        if (key.length > LIMITS.maxIdLength || CONTROL_CHARS.test(key)) {
          fail('auto_team_explain/invalid_envelope', 'envelope.maxParallelPerOwner contains an invalid owner key');
        }
        validatePositiveInt(value[key], 'envelope.maxParallelPerOwner cap', LIMITS.maxParallel);
      }
    } else {
      fail('auto_team_explain/invalid_envelope', 'envelope.maxParallelPerOwner must be null, an integer or an object');
    }
  }
}

function validateTask(task, index) {
  const field = `tasks[${index}]`;
  if (!isRecord(task)) fail('auto_team_explain/invalid_task', 'each task must be a JSON object');
  assertOnlyKeys(task, TASK_KEYS, 'task');
  validateText(task.id, `${field}.id`, LIMITS.maxIdLength);
  validateOptionalText(task.title, `${field}.title`, LIMITS.maxTextLength);
  if (task.role !== undefined && !ROLE_SET.has(task.role)) {
    fail('auto_team_explain/invalid_role', `${field}.role is not a known Auto Team role`);
  }
  validateOptionalText(task.kind, `${field}.kind`, LIMITS.maxIdLength);
  validateText(task.deliverable, `${field}.deliverable`, LIMITS.maxTextLength);
  validateStringList(task.allowedFiles, `${field}.allowedFiles`, {
    max: LIMITS.maxPathList, itemMax: LIMITS.maxPathLength,
  });
  if (task.writeFiles !== undefined) {
    validateStringList(task.writeFiles, `${field}.writeFiles`, {
      max: LIMITS.maxPathList, itemMax: LIMITS.maxPathLength,
    });
  }
  validateStringList(task.allowedTools, `${field}.allowedTools`, {
    max: LIMITS.maxTools, itemMax: LIMITS.maxToolLength,
  });
  if (typeof task.estimatedCost !== 'number' || !Number.isFinite(task.estimatedCost)
    || task.estimatedCost < 0 || task.estimatedCost > LIMITS.maxEstimatedCost) {
    fail('auto_team_explain/out_of_bounds',
      `${field}.estimatedCost must be between 0 and ${LIMITS.maxEstimatedCost}`);
  }
  if (typeof task.deadline === 'string') {
    validateText(task.deadline, `${field}.deadline`, LIMITS.maxDeadlineLength);
  } else if (typeof task.deadline !== 'number' || !Number.isFinite(task.deadline) || task.deadline < 0) {
    fail('auto_team_explain/invalid_deadline', `${field}.deadline must be a non-empty string or non-negative number`);
  }
  validateText(task.test, `${field}.test`, LIMITS.maxTextLength);
  validateText(task.stopCondition, `${field}.stopCondition`, LIMITS.maxTextLength);
  if (task.dependsOn !== undefined) {
    validateStringList(task.dependsOn, `${field}.dependsOn`, {
      max: LIMITS.maxDependsOn, itemMax: LIMITS.maxIdLength,
    });
  }
  if (task.requiredCapabilities !== undefined) {
    validateStringList(task.requiredCapabilities, `${field}.requiredCapabilities`, {
      max: LIMITS.maxCapabilities, itemMax: LIMITS.maxCapabilityLength,
    });
  }
  if (task.consequential !== undefined && typeof task.consequential !== 'boolean') {
    fail('auto_team_explain/invalid_boolean', `${field}.consequential must be a boolean`);
  }
  if (task.delegationDepth !== undefined) {
    const value = task.delegationDepth;
    if (!Number.isInteger(value) || value < 0 || value > LIMITS.maxDelegationDepth) {
      fail('auto_team_explain/out_of_bounds',
        `${field}.delegationDepth must be an integer from 0 to ${LIMITS.maxDelegationDepth}`);
    }
  }
}

function validateAgent(agent, index) {
  const field = `agents[${index}]`;
  if (!isRecord(agent)) fail('auto_team_explain/invalid_agent', 'each agent must be a JSON object');
  assertOnlyKeys(agent, AGENT_KEYS, 'agent');
  validateText(agent.id, `${field}.id`, LIMITS.maxIdLength);
  validateOptionalText(agent.name, `${field}.name`, LIMITS.maxIdLength + 16);
  validateOptionalText(agent.provider, `${field}.provider`, LIMITS.maxToolLength);
  validateStringList(agent.capabilities, `${field}.capabilities`, {
    max: LIMITS.maxCapabilities, itemMax: LIMITS.maxCapabilityLength,
  });
  if (agent.roles !== undefined && agent.roles !== null) validateRoleList(agent.roles, `${field}.roles`, { min: 0 });
  if (agent.tools !== undefined && agent.tools !== null) {
    validateStringList(agent.tools, `${field}.tools`, {
      max: LIMITS.maxTools, itemMax: LIMITS.maxToolLength,
    });
  }
  if (agent.available !== undefined && typeof agent.available !== 'boolean') {
    fail('auto_team_explain/invalid_boolean', `${field}.available must be a boolean`);
  }
  if (agent.enabled !== undefined && typeof agent.enabled !== 'boolean') {
    fail('auto_team_explain/invalid_boolean', `${field}.enabled must be a boolean`);
  }
  if (agent.costLimit !== undefined) {
    const value = agent.costLimit;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > LIMITS.maxEstimatedCost) {
      fail('auto_team_explain/out_of_bounds', `${field}.costLimit must be between 0 and ${LIMITS.maxEstimatedCost}`);
    }
  }
  if (agent.maxDelegationDepth !== undefined) {
    const value = agent.maxDelegationDepth;
    if (!Number.isInteger(value) || value < 0 || value > LIMITS.maxDelegationDepth) {
      fail('auto_team_explain/out_of_bounds',
        `${field}.maxDelegationDepth must be an integer from 0 to ${LIMITS.maxDelegationDepth}`);
    }
  }
}

function validateReviewer(reviewer, index) {
  const field = `reviewers[${index}]`;
  if (!isRecord(reviewer)) fail('auto_team_explain/invalid_reviewer', 'each reviewer must be a JSON object');
  assertOnlyKeys(reviewer, REVIEWER_KEYS, 'reviewer');
  validateText(reviewer.id, `${field}.id`, LIMITS.maxIdLength);
  validateOptionalText(reviewer.provider, `${field}.provider`, LIMITS.maxToolLength);
  if (reviewer.independent !== undefined && typeof reviewer.independent !== 'boolean') {
    fail('auto_team_explain/invalid_boolean', `${field}.independent must be a boolean`);
  }
  if (reviewer.available !== undefined && typeof reviewer.available !== 'boolean') {
    fail('auto_team_explain/invalid_boolean', `${field}.available must be a boolean`);
  }
}

function assertUniqueIds(list, field) {
  const seen = new Set();
  for (const item of list) {
    if (seen.has(item.id)) {
      fail('auto_team_explain/duplicate_id', `${field} contains a duplicate id`);
    }
    seen.add(item.id);
  }
}

function validateRequirements(requirements) {
  if (!isRecord(requirements)) {
    fail('auto_team_explain/invalid_requirements', 'requirements must be a JSON object');
  }
  assertOnlyKeys(requirements, REQUIREMENTS_KEYS, 'requirements');
  validateText(requirements.workspaceId, 'workspaceId', LIMITS.maxIdLength);
  validateText(requirements.goal, 'goal', LIMITS.maxTextLength);
  if (requirements.template !== undefined && !TEMPLATE_MODES.includes(requirements.template)) {
    fail('auto_team_explain/invalid_template', 'template must be manual or automatic');
  }
  if (requirements.roles !== undefined) validateRoleList(requirements.roles, 'roles');
  if (requirements.complexity !== undefined && !COMPLEXITIES.includes(requirements.complexity)) {
    fail('auto_team_explain/invalid_complexity', 'complexity must be simple, standard or complex');
  }
  if (requirements.envelope !== undefined) validateEnvelope(requirements.envelope);

  if (!Array.isArray(requirements.tasks)
    || requirements.tasks.length < 1 || requirements.tasks.length > LIMITS.maxTasks) {
    fail('auto_team_explain/list_size', `tasks must contain between 1 and ${LIMITS.maxTasks} entries`);
  }
  requirements.tasks.forEach(validateTask);
  assertUniqueIds(requirements.tasks, 'tasks');

  if (!Array.isArray(requirements.agents)
    || requirements.agents.length < 1 || requirements.agents.length > LIMITS.maxAgents) {
    fail('auto_team_explain/list_size', `agents must contain between 1 and ${LIMITS.maxAgents} entries`);
  }
  requirements.agents.forEach(validateAgent);
  assertUniqueIds(requirements.agents, 'agents');

  if (requirements.reviewers !== undefined) {
    if (!Array.isArray(requirements.reviewers) || requirements.reviewers.length > LIMITS.maxReviewers) {
      fail('auto_team_explain/list_size', `reviewers must contain at most ${LIMITS.maxReviewers} entries`);
    }
    requirements.reviewers.forEach(validateReviewer);
    assertUniqueIds(requirements.reviewers, 'reviewers');
  }
}

// ---------------------------------------------------------------------------
// Pure-core error mapping (fixed codes/paths only, never messages)
// ---------------------------------------------------------------------------

function pureCall(run) {
  try {
    return run();
  } catch (error) {
    if (error instanceof AutoTeamError || error?.name === 'AutoTeamError') {
      const raw = Array.isArray(error?.details?.errors) ? error.details.errors : [];
      const reasons = raw.slice(0, LIMITS.maxReasonList).map((entry) => {
        const reason = { code: typeof entry?.code === 'string' ? entry.code : 'auto_team_explain/rejected' };
        if (typeof entry?.path === 'string' && /^[A-Za-z0-9_.[\]$]{1,80}$/.test(entry.path)) {
          reason.path = entry.path;
        }
        return reason;
      });
      const code = typeof error.code === 'string' && error.code ? error.code : 'auto_team_explain/rejected';
      throw new AutoTeamExplainError(code,
        'the supplied Auto Team requirements were rejected by plan validation', reasons);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Eligibility projections
// ---------------------------------------------------------------------------

/** Mirror of pure normalizeAgent for the fields assignPlan uses (no mutation). */
function normalizeAgentForEligibility(raw) {
  return {
    id: raw.id,
    capabilities: [...new Set(raw.capabilities ?? [])],
    roles: raw.roles === undefined || raw.roles === null ? null : [...new Set(raw.roles)],
    tools: raw.tools === undefined || raw.tools === null ? null : [...new Set(raw.tools)],
    available: raw.available !== false && raw.enabled !== false,
    costLimit: raw.costLimit ?? null,
    maxDelegationDepth: raw.maxDelegationDepth ?? null,
  };
}

/** First applicable exclusion code in the same order as pure assignPlan. */
function agentExclusion(task, agent, required) {
  if (!agent.available) return 'agent_unavailable';
  if (!required.every((capability) => agent.capabilities.includes(capability))) return 'missing_capability';
  if (agent.roles !== null && !agent.roles.includes(task.role)) return 'role_not_allowed';
  if (agent.tools !== null && !task.allowedTools.every((tool) => agent.tools.includes(tool))) return 'missing_tool';
  if (agent.costLimit !== null && task.estimatedCost > agent.costLimit) return 'cost_limit';
  if (agent.maxDelegationDepth !== null && task.delegationDepth > agent.maxDelegationDepth) return 'delegation_depth';
  return null;
}

function reviewerObject(raw) {
  return {
    id: raw.id,
    independent: raw.independent !== false,
    available: raw.available !== false,
    provider: raw.provider ?? null,
  };
}

function evaluateReviewer(change, raw) {
  const reviewer = reviewerObject(raw);
  try {
    const review = openReview({ change, reviewer });
    const independent = review.reviewerMeta?.independent === true;
    const available = review.reviewerMeta?.available === true;
    if (review.status === 'in_review') {
      return { reviewerId: reviewer.id, independent, available, eligible: true, code: 'eligible' };
    }
    return {
      reviewerId: reviewer.id, independent, available, eligible: false,
      code: review.holdReason ?? 'independence_unavailable',
    };
  } catch (error) {
    if (error?.name === 'AutoTeamError' && typeof error.code === 'string') {
      return {
        reviewerId: reviewer.id, independent: reviewer.independent, available: reviewer.available,
        eligible: false, code: error.code,
      };
    }
    throw error;
  }
}

function evaluateReviewersForTask(task, reviewers) {
  const base = {
    taskId: task.id,
    author: task.owner ?? null,
    independenceRequired: true,
    selectedReviewerId: null,
    holdReason: null,
    candidates: [],
  };
  if (task.owner === null || task.owner === undefined) {
    return { ...base, holdReason: 'author_unassigned' };
  }
  if (reviewers.length === 0) {
    return { ...base, holdReason: 'independence_unavailable' };
  }
  const change = {
    id: `task:${task.id}`,
    revision: 1,
    title: task.title,
    author: task.owner,
    consequential: true,
    acceptanceCriteria: [{ id: 'acceptance', statement: task.test }],
  };
  const candidates = reviewers.map((raw) => evaluateReviewer(change, raw));
  const firstEligible = candidates.find((candidate) => candidate.eligible);
  if (firstEligible) {
    return { ...base, selectedReviewerId: firstEligible.reviewerId, candidates };
  }
  return { ...base, holdReason: 'no_eligible_reviewer', candidates };
}

// ---------------------------------------------------------------------------
// Explanation
// ---------------------------------------------------------------------------

/**
 * Build a deterministic, side-effect-free Auto Team plan/eligibility preview
 * from owner-supplied requirements. Returns a deep-frozen object; the caller's
 * requirements object is never mutated. Throws AutoTeamExplainError (400) for
 * invalid/over-bound input and for pure AutoTeam plan validation rejections.
 */
export function explainAutoTeam(requirements) {
  validateRequirements(requirements);

  const templateMode = requirements.template ?? 'automatic';
  const roles = requirements.roles === undefined ? [...AUTO_TEAM_ROLES] : [...requirements.roles];
  const workspaceConfig = pureCall(() => createWorkspaceTeamConfig({
    workspaceId: requirements.workspaceId,
    templates: { [templateMode]: { roles } },
  }));
  const built = pureCall(() => buildTeamPlan({
    workspaceId: requirements.workspaceId,
    goal: requirements.goal,
    template: templateMode,
    workspaceConfig,
    complexity: requirements.complexity ?? 'standard',
    ...(requirements.envelope === undefined ? {} : { envelope: requirements.envelope }),
    tasks: requirements.tasks,
  }));
  const assignmentResult = pureCall(() => assignPlan(built, { agents: requirements.agents }));
  const assigned = assignmentResult.plan;
  const schedule = pureCall(() => schedulePlan(assigned));

  const agents = requirements.agents.map(normalizeAgentForEligibility);
  const eligibilityTasks = assigned.tasks.map((task) => {
    const requiredCapabilities = [...new Set([
      ROLE_CAPABILITIES[task.role], ...task.requiredCapabilities,
    ])].filter(Boolean);
    const eligibleAgentIds = [];
    const excludedAgents = [];
    for (const agent of agents) {
      const code = agentExclusion(task, agent, requiredCapabilities);
      if (code === null) eligibleAgentIds.push(agent.id);
      else excludedAgents.push({ agentId: agent.id, code });
    }
    return { taskId: task.id, role: task.role, requiredCapabilities, eligibleAgentIds, excludedAgents };
  });

  const reviewers = requirements.reviewers ?? [];
  const reviewEvaluations = assigned.tasks
    .filter((task) => task.consequential === true)
    .map((task) => evaluateReviewersForTask(task, reviewers));
  const reviewReady = reviewEvaluations.every((evaluation) => evaluation.selectedReviewerId !== null);

  const exclusions = [];
  for (const task of eligibilityTasks) {
    for (const exclusion of task.excludedAgents) {
      exclusions.push({
        scope: 'assignment', taskId: task.taskId, agentId: exclusion.agentId, code: exclusion.code,
      });
    }
  }
  for (const evaluation of reviewEvaluations) {
    for (const candidate of evaluation.candidates) {
      if (!candidate.eligible) {
        exclusions.push({
          scope: 'review', taskId: evaluation.taskId,
          reviewerId: candidate.reviewerId, code: candidate.code,
        });
      }
    }
  }
  for (const unassigned of assignmentResult.unassigned) {
    exclusions.push({ scope: 'task', taskId: unassigned.taskId, code: 'unassigned' });
  }

  const validation = validatePlan(assigned, { requireOwners: true });
  const blockers = validation.errors.slice(0, LIMITS.maxReasonList).map((error) => ({
    code: error.code,
    path: typeof error.path === 'string' ? error.path : null,
  }));
  const reviewBlockers = reviewEvaluations
    .filter((evaluation) => evaluation.selectedReviewerId === null)
    .map((evaluation) => ({ taskId: evaluation.taskId, code: evaluation.holdReason }));
  const activationReady = validation.ok && assignmentResult.unassigned.length === 0;

  const plan = {
    schema: assigned.schema,
    id: assigned.id,
    workspaceId: assigned.workspaceId,
    goal: assigned.goal,
    revision: assigned.revision,
    status: assigned.status,
    template: { mode: assigned.template.mode, roles: [...assigned.template.roles] },
    complexity: assigned.complexity,
    workflows: assigned.workflows.map((workflow) => ({
      id: workflow.id, ref: workflow.ref, enabled: workflow.enabled,
    })),
    envelope: assigned.envelope,
    tasks: assigned.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      role: task.role,
      deliverable: task.deliverable,
      allowedFiles: [...task.allowedFiles],
      writeFiles: [...task.writeFiles],
      allowedTools: [...task.allowedTools],
      estimatedCost: task.estimatedCost,
      deadline: task.deadline,
      test: task.test,
      owner: task.owner,
      stopCondition: task.stopCondition,
      dependsOn: [...task.dependsOn],
      requiredCapabilities: [...task.requiredCapabilities],
      consequential: task.consequential,
      delegationDepth: task.delegationDepth,
    })),
  };

  const counts = {
    tasks: assigned.tasks.length,
    agents: requirements.agents.length,
    reviewers: reviewers.length,
    assigned: assignmentResult.assignments.length,
    unassigned: assignmentResult.unassigned.length,
    waves: schedule.waves.length,
    deferred: schedule.deferred.length,
    reviewRequired: reviewEvaluations.length,
    reviewReady: reviewEvaluations.filter((entry) => entry.selectedReviewerId !== null).length,
    reviewBlocked: reviewBlockers.length,
    exclusions: exclusions.length,
    assignmentExclusions: exclusions.filter((entry) => entry.scope === 'assignment').length,
    reviewExclusions: exclusions.filter((entry) => entry.scope === 'review').length,
    taskExclusions: exclusions.filter((entry) => entry.scope === 'task').length,
  };

  return deepFreeze({
    schema: AUTO_TEAM_EXPLANATION_SCHEMA,
    observationSource: 'owner_supplied_query',
    readOnly: true,
    advisoryOnly: true,
    persisted: false,
    dispatchPerformed: false,
    executionAuthorized: false,
    plan,
    waves: schedule.waves.map((wave) => ({
      index: wave.index,
      tasks: [...wave.tasks],
      claims: wave.claims.map((claim) => ({ taskId: claim.taskId, paths: [...claim.paths] })),
    })),
    order: [...schedule.order],
    deferred: schedule.deferred.map((entry) => ({
      taskId: entry.taskId,
      wave: entry.wave,
      reason: entry.reason,
      blockedBy: [...(entry.blockedBy ?? [])],
      paths: [...(entry.paths ?? [])],
    })),
    scheduling: {
      maxParallel: schedule.maxParallel,
      configuredMaxParallel: schedule.configuredMaxParallel,
      simple: schedule.simple,
    },
    assignment: {
      assignments: assignmentResult.assignments.map((entry) => ({
        taskId: entry.taskId, agentId: entry.agentId, provider: entry.provider, reason: entry.reason,
      })),
      unassigned: assignmentResult.unassigned.map((entry) => ({
        taskId: entry.taskId,
        role: entry.role,
        requiredCapabilities: [...entry.requiredCapabilities],
        reason: entry.reason,
      })),
    },
    eligibility: { tasks: eligibilityTasks },
    reviewerIndependence: {
      requiredTaskIds: reviewEvaluations.map((evaluation) => evaluation.taskId),
      ready: reviewReady,
      evaluations: reviewEvaluations,
    },
    exclusions,
    gates: {
      advisoryOnly: true,
      activationReady,
      reviewReady,
      blockers,
      reviewBlockers,
    },
    counts,
  });
}

/**
 * Parse the raw request URL's query and explain the supplied requirements.
 * URL parsing is the only web-standard global used here; it performs no I/O.
 */
export function explainAutoTeamFromUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    fail('auto_team_explain/invalid_url', 'a valid absolute request URL is required');
  }
  const { requirements } = parseAutoTeamExplainQuery(url.search);
  return explainAutoTeam(requirements);
}

/**
 * Register the GET-only owner route. The route sits under the central owner
 * auth gate (signed-out 401, signed-in non-owner 403); a non-GET request has
 * no route. Errors are content-free; unexpected failures never leak detail.
 */
export function registerAutoTeamExplainRoute(app) {
  if (!app || typeof app.get !== 'function') throw new TypeError('app.get is required');
  app.get(AUTO_TEAM_EXPLAIN_PATH, (c) => {
    c.header('cache-control', 'no-store');
    try {
      return c.json(explainAutoTeamFromUrl(c.req.url));
    } catch (error) {
      if (error instanceof AutoTeamExplainError || error?.name === 'AutoTeamExplainError') {
        const body = { error: error.message, code: error.code };
        if (Array.isArray(error.reasons) && error.reasons.length > 0) body.reasons = error.reasons;
        return c.json(body, 400);
      }
      return c.json({
        error: 'auto team explanation unavailable',
        code: 'auto_team_explain/unavailable',
      }, 500);
    }
  });
}
