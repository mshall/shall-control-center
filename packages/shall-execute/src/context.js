// Explicit, immutable execution context and execution-directory resolution.
//
// Navigation state (the UI's active project) is deliberately not an input to
// anything in this file. Every call names its project. The project's workspace,
// organization and tenant are derived from the canonical store and checked for
// consistency; the caller cannot supply a different hierarchy.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export class ExecutionContextError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExecutionContextError';
    this.code = code;
  }
}

const DEFAULT_POLICY = Object.freeze({
  timeoutMs: 600_000,
  maxIterations: 8,
  maxToolCalls: 24,
  maxOutputBytes: 200_000,
  network: 'none',
  selfModification: false,
  allowFallback: false,
});

const PERMISSION_PROFILES = new Set(['ask-only', 'read-only', 'project-default', 'workspace-write', 'owner-authorized']);
const MODES = new Set(['ask', 'think', 'plan', 'execute', 'review', 'research', 'discuss', 'autonomous']);

function requiredString(value, field, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new ExecutionContextError('context/invalid', `${field} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
}

function optionalString(value, field, max = 256) {
  if (value == null || value === '') return null;
  return requiredString(value, field, max);
}

function positiveInt(value, fallback, field, max) {
  if (value == null) return fallback;
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new ExecutionContextError('context/invalid-policy', `${field} must be an integer between 1 and ${max}`);
  }
  return value;
}

export function executionMode(value) {
  const mode = value == null ? 'ask' : String(value).toLowerCase();
  if (!MODES.has(mode)) {
    throw new ExecutionContextError('context/invalid-mode', `mode must be one of ${[...MODES].join(', ')}`);
  }
  return mode;
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function contextHash(context) {
  return createHash('sha256').update(canonicalJson(context)).digest('hex');
}

/**
 * Resolve and validate an execution context from an explicit project target.
 *
 * @param {import('node:sqlite').DatabaseSync} db canonical store
 * @param {object} input explicit target and safe policy hints
 * @param {{ownerId:string, initiatorAuthorizer?:Function}} options
 *   ownerId is the authenticated user id for this execution. The legacy check
 *   requires that user to be an active org member of the project organization.
 *   A caller that verified an explicit shared-account grant (for example the
 *   runtime's w58 authorization core) may pass `initiatorAuthorizer`, which is
 *   consulted ONLY when the legacy membership check fails. It receives the
 *   immutable project hierarchy of the initiator candidate and must return
 *   `true` only for an explicitly authorized shared principal. Anything else
 *   (missing/throwing/non-true) keeps the fail-closed initiator error. This
 *   option never adds organization membership and never resurrects a legacy
 *   fallback to a different owner.
 */
export function createExecutionContext(db, input = {}, { ownerId, initiatorAuthorizer } = {}) {
  const projectId = requiredString(input.projectId, 'projectId', 120);
  const project = db.prepare(`
    SELECT p.id, p.name, p.workspace_id, p.repo_url, p.repo_path,
           w.org_id, o.tenant_id
    FROM projects p
    JOIN workspaces w ON w.id = p.workspace_id
    JOIN organizations o ON o.id = w.org_id
    WHERE p.id = ?`).get(projectId);
  if (!project) throw new ExecutionContextError('context/project-not-found', `project '${projectId}' does not exist or is outside the authorized hierarchy`);

  const initiatingUserId = requiredString(input.initiatingUserId ?? ownerId, 'initiatingUserId', 120);
  const initiator = db.prepare('SELECT id, tenant_id, status FROM users WHERE id = ?').get(initiatingUserId);
  if (!initiator || initiator.status !== 'active' || initiator.tenant_id !== project.tenant_id) {
    throw new ExecutionContextError('context/initiator-invalid', 'initiating user is not an active member of the project tenant');
  }
  // Normalized accounts (0062) are authoritative when present: a suspended
  // account cannot initiate an execution even if its user row is active.
  const initiatorAccount = db.prepare('SELECT id, status FROM shall_accounts WHERE user_id = ?').get(initiator.id);
  if (initiatorAccount && initiatorAccount.status !== 'active') {
    throw new ExecutionContextError('context/initiator-inactive', 'initiating account is not active');
  }
  const membership = db.prepare('SELECT 1 AS ok FROM org_members WHERE org_id = ? AND user_id = ?').get(project.org_id, initiator.id);
  let initiatorAllowed = Boolean(membership);
  if (!initiatorAllowed && typeof initiatorAuthorizer === 'function') {
    // Shared-account path: the caller has already derived the explicit grant
    // from the authenticated principal (never a request body field). The
    // authorizer gets only the DB-derived hierarchy so it can re-check that
    // the grant covers THIS project/workspace before approving.
    try {
      initiatorAllowed = initiatorAuthorizer(Object.freeze({
        userId: initiator.id,
        projectId: project.id,
        workspaceId: project.workspace_id,
        organizationId: project.org_id,
        tenantId: project.tenant_id,
      })) === true;
    } catch {
      initiatorAllowed = false;
    }
  }
  if (!initiatorAllowed) throw new ExecutionContextError('context/initiator-invalid', 'initiating user is not a member of the project organization');

  const mode = executionMode(input.mode);
  let repositoryId = optionalString(input.repositoryId, 'repositoryId', 120);
  let repository = null;
  if (repositoryId) {
    repository = db.prepare('SELECT * FROM repositories WHERE id = ?').get(repositoryId);
    if (!repository || repository.project_id !== project.id) {
      throw new ExecutionContextError('context/repository-outside-project', 'repository does not belong to the explicitly selected project');
    }
  } else {
    // A repository is resolved only when the project itself owns one. Never
    // borrow a repository, cwd or project from the active navigation state.
    const owned = db.prepare('SELECT * FROM repositories WHERE project_id = ? ORDER BY created_at ASC LIMIT 2').all(project.id);
    if (owned.length === 1) {
      repository = owned[0];
      repositoryId = repository.id;
    } else if (mode === 'execute' && owned.length > 1 && !input.allowRepositoryChoice) {
      throw new ExecutionContextError('context/repository-required', 'project has multiple repositories; an explicit repositoryId is required');
    } else if (owned.length > 0 && mode !== 'execute') {
      repository = owned[0];
      repositoryId = repository.id;
    }
  }

  let worktreeId = optionalString(input.worktreeId, 'worktreeId', 120);
  let worktree = null;
  if (worktreeId) {
    if (!repositoryId) throw new ExecutionContextError('context/worktree-without-repository', 'worktreeId requires repositoryId');
    worktree = db.prepare('SELECT * FROM worktrees WHERE id = ?').get(worktreeId);
    if (!worktree || worktree.repository_id !== repositoryId || worktree.state !== 'active') {
      throw new ExecutionContextError('context/worktree-invalid', 'worktree is missing, released or belongs to another repository');
    }
  }

  const agentId = optionalString(input.agentId, 'agentId', 120);
  if (agentId) {
    const agent = db.prepare('SELECT id, org_id FROM agent_definitions WHERE id = ?').get(agentId);
    if (!agent || agent.org_id !== project.org_id) {
      throw new ExecutionContextError('context/agent-outside-organization', 'agent does not belong to the project organization');
    }
  }

  const branch = worktree?.branch ?? optionalString(input.branch, 'branch', 160) ?? repository?.default_branch ?? null;
  if (branch != null && !/^[A-Za-z0-9._/@{}:+-]+$/.test(branch)) {
    throw new ExecutionContextError('context/invalid-branch', 'branch contains unsupported characters');
  }

  const defaultProfile = mode === 'ask' || mode === 'think' || mode === 'discuss' || mode === 'research' ? 'ask-only'
    : mode === 'plan' || mode === 'review' ? 'read-only'
      : 'workspace-write';
  const permissionProfile = input.permissionProfile == null ? defaultProfile : String(input.permissionProfile);
  if (!PERMISSION_PROFILES.has(permissionProfile)) {
    throw new ExecutionContextError('context/invalid-permission-profile', `unknown permission profile '${permissionProfile}'`);
  }
  if ((permissionProfile === 'owner-authorized' || permissionProfile === 'workspace-write') &&
      !['execute', 'autonomous'].includes(mode) && mode !== 'plan') {
    throw new ExecutionContextError('context/permission-mismatch', `permission profile '${permissionProfile}' is not valid for mode '${mode}'`);
  }

  const requestedPolicy = input.executionPolicy && typeof input.executionPolicy === 'object' ? input.executionPolicy : {};
  const executionPolicy = Object.freeze({
    ...DEFAULT_POLICY,
    timeoutMs: positiveInt(requestedPolicy.timeoutMs, DEFAULT_POLICY.timeoutMs, 'executionPolicy.timeoutMs', 3_600_000),
    maxIterations: positiveInt(requestedPolicy.maxIterations, DEFAULT_POLICY.maxIterations, 'executionPolicy.maxIterations', 64),
    maxToolCalls: positiveInt(requestedPolicy.maxToolCalls, DEFAULT_POLICY.maxToolCalls, 'executionPolicy.maxToolCalls', 200),
    maxOutputBytes: positiveInt(requestedPolicy.maxOutputBytes, DEFAULT_POLICY.maxOutputBytes, 'executionPolicy.maxOutputBytes', 5_000_000),
    network: requestedPolicy.network === 'allow-explicit' ? 'allow-explicit' : 'none',
    selfModification: requestedPolicy.selfModification === true,
    allowFallback: requestedPolicy.allowFallback === true,
  });

  const sessionId = optionalString(input.sessionId, 'sessionId', 160) ?? `sess_${randomUUID()}`;
  const context = {
    tenantId: project.tenant_id,
    organizationId: project.org_id,
    workspaceId: project.workspace_id,
    projectId: project.id,
    repositoryId: repositoryId ?? null,
    worktreeId: worktreeId ?? null,
    branch,
    sessionId,
    conversationId: optionalString(input.conversationId, 'conversationId', 160) ?? sessionId,
    agentId: agentId ?? null,
    executionId: optionalString(input.executionId, 'executionId', 120) ?? `ex_${randomUUID()}`,
    initiatingUserId: initiator.id,
    permissionProfile,
    environment: optionalString(input.environment, 'environment', 80) ?? (worktree ? 'isolated-worktree' : 'repository'),
    executionPolicy,
    mode,
  };
  return Object.freeze({ ...context, contextHash: contextHash(context) });
}

/** Persist the context so every dispatch is traceable to immutable inputs. */
export function persistExecutionContext(db, context, { promptRunId = null, workItemId = null } = {}) {
  const existing = db.prepare('SELECT id, context_hash FROM execution_contexts WHERE execution_id = ?').get(context.executionId);
  if (existing) {
    if (existing.context_hash !== context.contextHash) {
      throw new ExecutionContextError('context/integrity', 'execution id was reused with different immutable context');
    }
    return existing.id;
  }
  const id = `ctx_${randomUUID().slice(0, 12)}`;
  db.prepare(`
    INSERT INTO execution_contexts (
      id, prompt_run_id, work_item_id, tenant_id, organization_id, workspace_id,
      project_id, repository_id, worktree_id, branch, session_id, conversation_id,
      agent_id, execution_id, initiating_user_id, permission_profile, environment,
      execution_policy_json, context_hash
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, promptRunId, workItemId, context.tenantId, context.organizationId, context.workspaceId,
    context.projectId, context.repositoryId, context.worktreeId, context.branch, context.sessionId,
    context.conversationId, context.agentId, context.executionId, context.initiatingUserId,
    context.permissionProfile, context.environment, JSON.stringify(context.executionPolicy),
    context.contextHash,
  );
  return id;
}

export function readExecutionContext(db, executionId) {
  const row = db.prepare('SELECT * FROM execution_contexts WHERE execution_id = ?').get(executionId);
  if (!row) throw new ExecutionContextError('context/not-found', `execution context not found: ${executionId}`);
  const context = {
    tenantId: row.tenant_id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    repositoryId: row.repository_id,
    worktreeId: row.worktree_id,
    branch: row.branch,
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    agentId: row.agent_id,
    executionId: row.execution_id,
    initiatingUserId: row.initiating_user_id,
    permissionProfile: row.permission_profile,
    environment: row.environment,
    executionPolicy: JSON.parse(row.execution_policy_json || '{}'),
    mode: 'execute',
  };
  if (contextHash(context) !== row.context_hash) {
    throw new ExecutionContextError('context/integrity', 'stored execution context failed its integrity check');
  }
  return Object.freeze({ ...context, contextHash: row.context_hash });
}

export function assertContextProject(context, projectId) {
  if (!context || !projectId || context.projectId !== projectId) {
    throw new ExecutionContextError('context/project-mismatch', 'resource belongs to a different project than the execution context');
  }
  return true;
}

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

function realDirectory(path, code, label) {
  if (typeof path !== 'string' || !path || !isAbsolute(path)) {
    throw new ExecutionContextError(code, `${label} must be an absolute path`);
  }
  let real;
  try {
    if (!existsSync(path)) throw new Error('missing');
    real = realpathSync(path);
    if (!statSync(real).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new ExecutionContextError(code, `${label} is missing, inaccessible or not a directory`);
  }
  return real;
}

export function runningSourceRoot() {
  const configured = process.env.SHALL_SOURCE_ROOT;
  try {
    return realpathSync(configured || resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));
  } catch {
    return null;
  }
}

/**
 * Resolve the authorized working directory. There is intentionally no
 * process.cwd() fallback: absent or invalid repository/worktree data fails
 * closed. The running source checkout is rejected unless the task targets a
 * registered, non-checkout worktree belonging to that repository.
 */
export function resolveExecutionDirectory(db, context, { sourceRoot = runningSourceRoot() } = {}) {
  if (!context?.repositoryId) {
    throw new ExecutionContextError('context/repository-required', 'no repository is authorized for this execution — refusing to guess a working directory');
  }
  const repository = db.prepare('SELECT * FROM repositories WHERE id = ?').get(context.repositoryId);
  if (!repository) throw new ExecutionContextError('directory/repository-missing', 'authorized repository record is missing');
  if (repository.project_id !== context.projectId) {
    throw new ExecutionContextError('directory/project-mismatch', 'repository does not belong to the execution context project');
  }
  const repoRoot = realDirectory(repository.local_path, 'directory/repository-missing', 'repository local_path');

  let directory = repoRoot;
  let worktree = null;
  if (context.worktreeId) {
    worktree = db.prepare('SELECT * FROM worktrees WHERE id = ?').get(context.worktreeId);
    if (!worktree || worktree.repository_id !== repository.id || worktree.state !== 'active') {
      throw new ExecutionContextError('directory/worktree-invalid', 'authorized worktree is missing or not active');
    }
    directory = realDirectory(worktree.path, 'directory/worktree-missing', 'worktree path');
    // A registered worktree may live outside the checkout. It is authorized by
    // the repository relationship and its explicit registry row, never by a
    // lexical path prefix alone.
  }

  const selfDevelopment = Boolean(sourceRoot && repoRoot === sourceRoot);
  if (selfDevelopment) {
    const isolated = Boolean(worktree) && directory !== sourceRoot && context.branch && context.branch !== 'main' && context.branch !== 'master';
    if (!isolated) {
      throw new ExecutionContextError('directory/self-modification-blocked', 'self-development must run in a registered isolated worktree on a non-main branch; the running source checkout is protected');
    }
  }

  if (directory !== repoRoot && !isInside(repoRoot, directory) && !worktree) {
    throw new ExecutionContextError('directory/outside-repository', 'resolved directory is outside the authorized repository boundary');
  }

  return Object.freeze({
    directory,
    repositoryRoot: repoRoot,
    repositoryId: repository.id,
    worktreeId: worktree?.id ?? null,
    branch: worktree?.branch ?? context.branch ?? repository.default_branch ?? null,
    selfDevelopment,
    repository,
    worktree,
  });
}
