// V7.1 P1-02 — read-only SQLite -> authorized Universal Search adapter.
//
// The pure Universal Search core (packages/shall-product/src/universalSearch.js)
// searches an in-memory list of caller-supplied records. This adapter is the
// read-only bridge from the real local runtime schema to that core: it derives
// the principal's authority from persisted account/membership/role rows,
// authorizes each source row BEFORE selecting any content column, maps the
// authorized rows to the core record shape, and returns content-free
// provenance for categories this slice does not cover.
//
// Hard boundaries:
//   - read-only: SELECT statements only, never exec/run; no writes, routes,
//     UI, network, timers, environment reads or background work;
//   - authority: an active users row + active shall_accounts row + active
//     shall_account_memberships row for the workspace's organization whose
//     revoked_at is empty + at least one shall_account_membership_roles role
//     that roleCan(role, 'read'). A caller-supplied role/owner/tenant/ACL is
//     never consulted; unknown option keys are rejected;
//   - content: rows outside the principal's workspace/scope, deleted,
//     revoked, archived, expired, unpinned/unknown-ownership rows are removed
//     from the id set before any title/body/content column is selected;
//   - unknowns: projects/prompt_runs/goals/memory/attachments are the only
//     sources. chats, templates and instance-global plugins have no authorized
//     workspace source here and are reported as missing with a reason;
//   - time: `now` or `clock` must be injected; no wall-clock read.
//
// Directive anchors:
//   packages/shall-product/src/universalSearch.js
//   docs/implementation/workstreams/v10-p102-universal-search.md
//   packages/shall-product/src/principalAuthorization.js
//   packages/shall-product/src/workspaceLifecycle.js
//   docs/implementation/workstreams/v71-p108-universal-search-adapter.md

import { DatabaseSync } from 'node:sqlite';
import {
  UNIVERSAL_SEARCH_CATEGORIES,
  buildUniversalSearchIndex,
  redactSecrets,
  searchUniversalSearch,
} from '../../../packages/shall-product/src/universalSearch.js';
import { roleCan } from '../../../packages/shall-product/src/principalAuthorization.js';
import { WORKSPACE_LIFECYCLE_STATE_KEY } from '../../../packages/shall-product/src/workspaceLifecycle.js';

export const UNIVERSAL_SEARCH_ADAPTER_VERSION = 1;
export const UNIVERSAL_SEARCH_ADAPTER_SCHEMA = 'shall.universalSearchAdapter.v1';
export const UNIVERSAL_SEARCH_ADAPTER_ACCESS_SCHEMA = 'shall.universalSearchAdapter.access.v1';
export const UNIVERSAL_SEARCH_ADAPTER_PROVENANCE_SCHEMA = 'shall.universalSearchAdapter.provenance.v1';
export const UNIVERSAL_SEARCH_ADAPTER_SOURCES_SCHEMA = 'shall.universalSearchAdapter.sources.v1';
export const UNIVERSAL_SEARCH_ADAPTER_INDEX_SCHEMA = 'shall.universalSearchAdapter.index.v1';
export const UNIVERSAL_SEARCH_ADAPTER_SEARCH_SCHEMA = 'shall.universalSearchAdapter.search.v1';

/**
 * Static, content-free description of every Universal Search category. A
 * category with `available: true` is authoritatively sourced in this slice;
 * an unavailable category states exactly why nothing was indexed.
 */
export const UNIVERSAL_SEARCH_ADAPTER_CATEGORY_SOURCES = {
  projects: {
    available: true,
    source: 'projects',
    fields: ['title', 'description'],
    note: 'workspace projects; status archived/deleted/revoked is excluded',
  },
  chats: {
    available: false,
    source: null,
    fields: [],
    reason: 'no-persisted-message-source',
  },
  tasks: {
    available: true,
    source: 'goals',
    fields: ['title', 'body'],
    note: 'goals are indexed as type=goal using title and the current revision objective; requiredCredentials and other revision fields are dropped; work_items are not indexed in this slice',
  },
  prompts: {
    available: true,
    source: 'prompt_runs',
    fields: ['title', 'body', 'model'],
    note: 'prompt_text is redacted and bounded by the pure core; output_text/error/steps_json/context_json are never selected',
  },
  templates: {
    available: false,
    source: null,
    fields: [],
    reason: 'legacy-template-ownership-unverified',
  },
  files: {
    available: true,
    source: 'attachments',
    metadataOnly: true,
    fields: ['title', 'mimeType', 'extension'],
    note: 'filename/mime/extension only; bytes, sha256, size and local filesystem path are never selected',
  },
  memory: {
    available: true,
    source: 'memory_entries',
    fields: ['title', 'body', 'scope'],
    note: 'approved, unexpired entries whose persisted scope resolves to the verified principal; global_engineering is creator-owned in this slice',
  },
  plugins: {
    available: false,
    source: null,
    fields: [],
    reason: 'instance-global-owner-only',
  },
};

export const UNIVERSAL_SEARCH_ADAPTER_MISSING_CATEGORIES = Object.freeze([
  'chats', 'templates', 'plugins',
]);

export const UNIVERSAL_SEARCH_ADAPTER_OWNERSHIP_POLICY = Object.freeze({
  verifiedMembership: 'active shall_account_memberships row for the workspace organization with revoked_at NULL and a shall_account_membership_roles role where roleCan(role, read) is true',
  workspaceRecords: 'projects, prompt_runs, goals and attachment metadata are authorized by that membership',
  memory: 'persisted scope decides: workspace/organization/project/repository/conversation must resolve to the authorized workspace; personal/agent/role/temporary_session/global_engineering require created_by === verified userId',
  unknownOwnership: 'excluded; never attributed to the caller or guessed from free text',
  legacyCreatedByOwner: 'excluded',
  unresolvedScopeReferences: 'excluded',
  explicitShares: 'not consulted in this slice',
  instanceGlobalPlugins: 'excluded',
});

export const UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS = Object.freeze([
  'read-only: SELECT statements only; no writes, persistence, HTTP route, UI, network or background job',
  'access needs an active users row, an active shall_accounts row, an active shall_account_memberships row for the workspace organization with revoked_at NULL, and at least one shall_account_membership_roles role that permits read (roleCan)',
  'caller-supplied roles, owners, tenants, ACLs or records are rejected as unknown options; membership is reloaded from SQLite on every call and never cached',
  'userId must come from the already-authenticated session at the integration boundary; the adapter re-verifies account and membership, it does not authenticate a request',
  'explicit shall_resource_shares grants are not consulted in this slice: a share-only principal is denied',
  'workspace_lifecycle_v1 archive markers are honoured; corrupt lifecycle state fails closed for every request',
  'only workspace projects, prompt_runs, goals (as tasks), approved memory_entries and attachment metadata are indexed',
  'chats, work_items/tasks beyond goals, templates and plugins are not indexed; provenance.categories explains each gap',
  'prompt output_text/error/steps_json/context_json, plugin config and attachment bytes/paths/sha256/sizes are never selected; goal requiredCredentials and other revision fields are parsed away and never copied into the index',
  'memory entries are indexed only when status is approved, expires_at is absent or strictly after the injected now, and the scope resolves to the caller; proposed/rejected/expired/deleted entries are excluded',
  'global_engineering memory is treated as creator-owned (created_by === verified userId), matching principalAuthorization, rather than as an unscoped project-wide set',
  'unknown or unpinned ownership (for example legacy created_by=owner, NULL or dangling scope_ref) is excluded and never attributed to the caller',
  'pinned is not used for ranking; recency comes from persisted updated_at/created_at (projects fall back to created_at because the table has no updated_at)',
  'all time-relative checks use the injected now/clock; the adapter never reads the wall clock',
  'membership and record state are evaluated fresh on each call; there is no in-memory cache',
]);

deepFreeze(UNIVERSAL_SEARCH_ADAPTER_CATEGORY_SOURCES);
deepFreeze(UNIVERSAL_SEARCH_ADAPTER_OWNERSHIP_POLICY);
deepFreeze(UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS);

export class UniversalSearchAdapterError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'UniversalSearchAdapterError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function fail(code, message) {
  throw new UniversalSearchAdapterError(code, message);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function zeroCategoryCounts() {
  const counts = {};
  for (const category of UNIVERSAL_SEARCH_CATEGORIES) counts[category] = 0;
  return counts;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isArchivedStatus(value) {
  if (typeof value !== 'string') return false;
  const status = value.trim().toLowerCase();
  return status === 'archived' || status === 'deleted' || status === 'revoked';
}

function isBlank(value) {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function optionalText(value) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function derivedPromptTitle(promptText) {
  if (typeof promptText !== 'string') return undefined;
  const compact = redactSecrets(promptText).replace(/\s+/g, ' ').trim();
  if (!compact) return undefined;
  return compact.length > 120 ? `${compact.slice(0, 119)}…` : compact;
}

function fileExtension(filename) {
  if (typeof filename !== 'string') return undefined;
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return undefined;
  const extension = filename.slice(dot + 1).toLowerCase();
  return extension ? extension.slice(0, 32) : undefined;
}

function instantMs(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

function resolveInjectedNow(input) {
  const hasNow = input.now !== undefined;
  const hasClock = input.clock !== undefined;
  if (hasNow && hasClock) {
    fail('universalSearchAdapter/invalid-clock', 'supply either now or clock, not both');
  }
  if (!hasNow && !hasClock) {
    fail('universalSearchAdapter/invalid-clock', 'now or clock is required; the adapter never reads the wall clock');
  }
  let raw;
  if (hasClock) {
    if (typeof input.clock !== 'function') {
      fail('universalSearchAdapter/invalid-clock', 'clock must be a function');
    }
    try {
      raw = input.clock();
    } catch {
      fail('universalSearchAdapter/invalid-clock', 'clock threw while resolving the injected now');
    }
  } else {
    raw = input.now;
  }
  const ms = instantMs(raw);
  if (ms === null) fail('universalSearchAdapter/invalid-clock', 'now/clock did not resolve to a valid instant');
  return { ms, iso: new Date(ms).toISOString() };
}

// ---------------------------------------------------------------------------
// Option and identity validation
// ---------------------------------------------------------------------------

const PRINCIPAL_OPTION_KEYS = new Set(['userId', 'workspaceId', 'accountId']);
const LOAD_OPTION_KEYS = new Set([...PRINCIPAL_OPTION_KEYS, 'now', 'clock']);
const SEARCH_FILTER_KEYS = Object.freeze([
  'categories', 'category', 'types', 'type', 'projectIds', 'projectId', 'tags', 'tag',
  'updatedWithinDays', 'recentDays', 'filters', 'limit', 'offset', 'sort',
]);
const SEARCH_OPTION_KEYS = new Set([...LOAD_OPTION_KEYS, 'query', ...SEARCH_FILTER_KEYS]);

function assertOptionsObject(options, label) {
  if (!isRecord(options)) fail('universalSearchAdapter/invalid-options', `${label} options must be an object`);
}

function assertKnownOptions(options, allowed) {
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) {
      fail('universalSearchAdapter/invalid-options', `unsupported option: ${key}`);
    }
  }
}

function readPrincipalOptions(options) {
  if (!nonEmptyString(options.userId)) {
    fail('universalSearchAdapter/invalid-user', 'userId must be a non-empty string');
  }
  if (!nonEmptyString(options.workspaceId)) {
    fail('universalSearchAdapter/invalid-workspace', 'workspaceId must be a non-empty string');
  }
  let accountId;
  if (options.accountId !== undefined) {
    if (!nonEmptyString(options.accountId)) {
      fail('universalSearchAdapter/invalid-account', 'accountId must be a non-empty string when supplied');
    }
    accountId = options.accountId.trim();
  }
  return {
    userId: options.userId.trim(),
    workspaceId: options.workspaceId.trim(),
    accountId,
  };
}

function assertDatabaseHandle(db) {
  if (!db || typeof db.prepare !== 'function') {
    fail('universalSearchAdapter/invalid-store', 'an open node:sqlite DatabaseSync handle is required');
  }
}

function withReadOnlyDatabase(dbPath, run) {
  if (!nonEmptyString(dbPath)) {
    fail('universalSearchAdapter/invalid-store', 'databasePath must be a non-empty string');
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    const wrapped = new UniversalSearchAdapterError(
      'universalSearchAdapter/sqlite-open-failed',
      'could not open the SQLite database read-only',
    );
    wrapped.cause = error;
    throw wrapped;
  }
  try {
    return run(db);
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// SELECT-only SQLite helpers
// ---------------------------------------------------------------------------

function sqliteReadError(error) {
  const wrapped = new UniversalSearchAdapterError(
    'universalSearchAdapter/store-error',
    'SQLite read failed while loading authorized universal search sources',
  );
  wrapped.cause = error;
  return wrapped;
}

function selectAll(db, sql, ...params) {
  try {
    return db.prepare(sql).all(...params);
  } catch (error) {
    throw sqliteReadError(error);
  }
}

function selectOne(db, sql, ...params) {
  try {
    return db.prepare(sql).get(...params);
  } catch (error) {
    throw sqliteReadError(error);
  }
}

// ---------------------------------------------------------------------------
// Authority: derived from persisted rows, never from caller-asserted roles
// ---------------------------------------------------------------------------

function readWorkspaceLifecycle(db, workspaceId) {
  const row = selectOne(
    db,
    'SELECT value_json FROM workforce_settings WHERE key = ?',
    WORKSPACE_LIFECYCLE_STATE_KEY,
  );
  if (!row) return { state: 'active', archived: false };
  let parsed;
  try {
    parsed = JSON.parse(row.value_json);
  } catch {
    return { state: 'invalid', archived: false };
  }
  if (!isRecord(parsed)) return { state: 'invalid', archived: false };
  const archived = parsed.archived;
  if (archived === undefined || archived === null) return { state: 'active', archived: false };
  if (!isRecord(archived)) return { state: 'invalid', archived: false };
  return hasOwn(archived, workspaceId)
    ? { state: 'archived', archived: true }
    : { state: 'active', archived: false };
}

function resolveAccessInternal(db, { userId, workspaceId, accountId }) {
  const access = {
    schema: UNIVERSAL_SEARCH_ADAPTER_ACCESS_SCHEMA,
    version: UNIVERSAL_SEARCH_ADAPTER_VERSION,
    userId,
    workspaceId,
    accountId: null,
    organizationId: null,
    tenantId: null,
    membershipId: null,
    roles: [],
    verifiedMembership: false,
    readAllowed: false,
    workspaceLifecycle: null,
    allowed: false,
    reason: null,
    basis: null,
  };
  const deny = (reason) => deepFreeze({ ...access, allowed: false, reason, basis: null });

  const user = selectOne(
    db,
    'SELECT id, tenant_id, status FROM users WHERE id = ?',
    userId,
  );
  if (!user) return deny('user-not-found');
  if (user.status !== 'active') return deny('user-inactive');

  const account = selectOne(
    db,
    'SELECT id, user_id, status FROM shall_accounts WHERE user_id = ?',
    userId,
  );
  if (!account) return deny('account-missing');
  access.accountId = account.id;
  if (accountId !== undefined && accountId !== account.id) return deny('account-mismatch');
  if (account.status !== 'active') return deny('account-inactive');

  const workspace = selectOne(
    db,
    `SELECT w.id AS id, w.org_id AS org_id, o.tenant_id AS tenant_id
       FROM workspaces w
       JOIN organizations o ON o.id = w.org_id
      WHERE w.id = ?`,
    workspaceId,
  );
  if (!workspace) return deny('workspace-not-found');
  access.organizationId = workspace.org_id;
  access.tenantId = workspace.tenant_id;
  if (workspace.tenant_id !== user.tenant_id) return deny('tenant-mismatch');

  const membership = selectOne(
    db,
    `SELECT id, status, revoked_at
       FROM shall_account_memberships
      WHERE account_id = ? AND organization_id = ?`,
    account.id,
    workspace.org_id,
  );
  if (!membership) return deny('membership-missing');
  access.membershipId = membership.id;

  const roleRows = selectAll(
    db,
    'SELECT role FROM shall_account_membership_roles WHERE membership_id = ?',
    membership.id,
  );
  access.roles = roleRows
    .map((row) => row.role)
    .filter((role) => typeof role === 'string' && role.trim())
    .map((role) => role.trim())
    .sort(compareStrings);
  access.readAllowed = access.roles.some((role) => roleCan(role, 'read'));

  if (membership.status !== 'active') return deny('membership-inactive');
  if (!isBlank(membership.revoked_at)) return deny('membership-revoked');
  if (!access.readAllowed) return deny('role-not-allowed');
  access.verifiedMembership = true;

  const lifecycle = readWorkspaceLifecycle(db, workspaceId);
  access.workspaceLifecycle = lifecycle.state;
  if (lifecycle.state === 'invalid') return deny('workspace-lifecycle-invalid');
  if (lifecycle.state === 'archived') return deny('workspace-archived');

  access.allowed = true;
  access.reason = 'allowed';
  access.basis = 'verified-membership';
  return deepFreeze(access);
}

/**
 * Resolve the read-only authority basis for one user in one workspace from the
 * persisted normalized account tables. Returns a frozen, content-free access
 * descriptor; it never returns record content.
 */
export function resolveUniversalSearchAccess(db, input = {}) {
  assertDatabaseHandle(db);
  assertOptionsObject(input, 'access');
  assertKnownOptions(input, PRINCIPAL_OPTION_KEYS);
  const principal = readPrincipalOptions(input);
  return resolveAccessInternal(db, principal);
}

// ---------------------------------------------------------------------------
// Authorized record loading (authorization before content)
// ---------------------------------------------------------------------------

function authorizeMemoryRow(row, context) {
  const { userId, workspaceId, organizationId, activeProjectIds, repositoryProjectIds, conversationProjectIds } = context;
  if (!row || row.status !== 'approved') return null;
  if (!isBlank(row.expires_at)) {
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= context.nowMs) return null;
  }
  const projectId = typeof row.project_id === 'string' && row.project_id ? row.project_id : null;
  if (projectId !== null && !activeProjectIds.has(projectId)) return null;
  const scope = typeof row.scope === 'string' ? row.scope.trim() : '';
  let resolvedProjectId = null;
  switch (scope) {
    case 'workspace':
      if (row.scope_ref !== workspaceId) return null;
      resolvedProjectId = projectId;
      break;
    case 'organization':
      if (row.scope_ref !== organizationId) return null;
      resolvedProjectId = projectId;
      break;
    case 'project': {
      const target = typeof row.scope_ref === 'string' && row.scope_ref ? row.scope_ref : projectId;
      if (!target || !activeProjectIds.has(target)) return null;
      if (projectId !== null && projectId !== target) return null;
      resolvedProjectId = target;
      break;
    }
    case 'repository': {
      const project = typeof row.scope_ref === 'string' ? repositoryProjectIds.get(row.scope_ref) : null;
      if (!project || !activeProjectIds.has(project)) return null;
      if (projectId !== null && projectId !== project) return null;
      resolvedProjectId = project;
      break;
    }
    case 'conversation': {
      const project = typeof row.scope_ref === 'string' ? conversationProjectIds.get(row.scope_ref) : null;
      if (!project || !activeProjectIds.has(project)) return null;
      if (projectId !== null && projectId !== project) return null;
      resolvedProjectId = project;
      break;
    }
    case 'personal':
    case 'agent':
    case 'role':
    case 'temporary_session':
    case 'global_engineering':
      // Creator-owned scopes: created_by must be the verified user id itself.
      // Legacy 'owner', NULL or arbitrary free text is unpinned -> excluded.
      if (typeof row.created_by !== 'string' || row.created_by !== userId) return null;
      resolvedProjectId = projectId;
      break;
    default:
      return null;
  }
  return {
    visibility: scope === 'workspace' || scope === 'organization' || scope === 'project'
      || scope === 'repository' || scope === 'conversation' ? 'workspace' : 'private',
    projectId: resolvedProjectId,
  };
}

function loadAuthorizedRecords(db, access, nowMs) {
  const { userId, workspaceId, organizationId } = access;
  const records = [];
  const counts = zeroCategoryCounts();

  // ---- projects: first metadata only, then content for active rows only ----
  const projectMeta = selectAll(
    db,
    'SELECT id, status FROM projects WHERE workspace_id = ?',
    workspaceId,
  );
  const activeProjectIds = projectMeta
    .filter((row) => !isArchivedStatus(row.status))
    .map((row) => row.id);
  const activeProjectSet = new Set(activeProjectIds);
  if (activeProjectIds.length > 0) {
    const projectContent = selectAll(
      db,
      `SELECT id, name, product_name, description, created_at
         FROM projects
        WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(activeProjectIds),
    );
    for (const row of projectContent) {
      if (!activeProjectSet.has(row.id)) continue;
      records.push({
        id: row.id,
        category: 'projects',
        type: 'project',
        title: row.name,
        description: optionalText(row.description) ?? optionalText(row.product_name) ?? '',
        projectId: row.id,
        workspaceId,
        createdAt: row.created_at,
        visibility: 'workspace',
      });
      counts.projects += 1;
    }
  }

  // ---- conversations + repositories: metadata only, for memory/prompt parent checks
  let activeConversationIds = new Set();
  const conversationProjectIds = new Map();
  if (activeProjectIds.length > 0) {
    const conversations = selectAll(
      db,
      `SELECT id, project_id, archived, deleted_at
         FROM conversations
        WHERE project_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(activeProjectIds),
    );
    for (const row of conversations) {
      if (Number(row.archived) === 1 || !isBlank(row.deleted_at)) continue;
      if (!activeProjectSet.has(row.project_id)) continue;
      activeConversationIds.add(row.id);
      conversationProjectIds.set(row.id, row.project_id);
    }
  }
  const repositoryProjectIds = new Map();
  if (activeProjectIds.length > 0) {
    const repositories = selectAll(
      db,
      `SELECT id, project_id FROM repositories
        WHERE project_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(activeProjectIds),
    );
    for (const row of repositories) {
      if (activeProjectSet.has(row.project_id)) repositoryProjectIds.set(row.id, row.project_id);
    }
  }

  // ---- prompt_runs: metadata first; prompts in archived/deleted conversations excluded
  if (activeProjectIds.length > 0) {
    const promptMeta = selectAll(
      db,
      `SELECT id, project_id, conversation_id, created_at, updated_at
         FROM prompt_runs
        WHERE project_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(activeProjectIds),
    );
    const promptMetaById = new Map(promptMeta.map((row) => [row.id, row]));
    const authorizedPromptIds = promptMeta
      .filter((row) => activeProjectSet.has(row.project_id)
        && (isBlank(row.conversation_id) || activeConversationIds.has(row.conversation_id)))
      .map((row) => row.id);
    if (authorizedPromptIds.length > 0) {
      const promptContent = selectAll(
        db,
        `SELECT id, title, prompt_text, model
           FROM prompt_runs
          WHERE id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(authorizedPromptIds),
      );
      for (const row of promptContent) {
        const meta = promptMetaById.get(row.id);
        if (!meta) continue;
        records.push({
          id: row.id,
          category: 'prompts',
          type: 'prompt',
          title: optionalText(row.title) ?? derivedPromptTitle(row.prompt_text) ?? row.id,
          body: optionalText(row.prompt_text) ?? '',
          model: optionalText(row.model),
          projectId: meta.project_id,
          workspaceId,
          createdAt: meta.created_at,
          updatedAt: meta.updated_at ?? undefined,
          visibility: 'workspace',
        });
        counts.prompts += 1;
      }
    }
  }

  // ---- goals (mapped to the tasks category, type=goal), with objective as body
  const goalMeta = selectAll(
    db,
    `SELECT id, project_id, state, current_revision, created_at, updated_at, archived_at, deleted_at
       FROM goals
      WHERE workspace_id = ?`,
    workspaceId,
  );
  const goalMetaById = new Map(goalMeta.map((row) => [row.id, row]));
  const authorizedGoalIds = goalMeta
    .filter((row) => !isArchivedStatus(row.state)
      && isBlank(row.archived_at)
      && isBlank(row.deleted_at)
      && (row.project_id === null || row.project_id === undefined || activeProjectSet.has(row.project_id)))
    .map((row) => row.id);
  if (authorizedGoalIds.length > 0) {
    const goalContent = selectAll(
      db,
      `SELECT id, title FROM goals
        WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(authorizedGoalIds),
    );
    const objectiveByGoalId = new Map();
    const revisions = selectAll(
      db,
      `SELECT g.id AS goal_id, r.content_json AS content_json
         FROM goals g
         JOIN goal_revisions r ON r.goal_id = g.id AND r.version = g.current_revision
        WHERE g.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(authorizedGoalIds),
    );
    for (const revision of revisions) {
      try {
        const content = JSON.parse(revision.content_json);
        if (isRecord(content) && typeof content.objective === 'string') {
          // Only objective is read. requiredCredentials, checkpoints and every
          // other revision field stay out of the index.
          objectiveByGoalId.set(revision.goal_id, content.objective);
        }
      } catch {
        // A corrupt revision does not hide the authorized goal title.
      }
    }
    for (const row of goalContent) {
      const meta = goalMetaById.get(row.id);
      if (!meta) continue;
      records.push({
        id: row.id,
        category: 'tasks',
        type: 'goal',
        title: row.title,
        body: optionalText(objectiveByGoalId.get(row.id)) ?? '',
        projectId: meta.project_id ?? null,
        workspaceId,
        createdAt: meta.created_at,
        updatedAt: meta.updated_at,
        visibility: 'workspace',
      });
      counts.tasks += 1;
    }
  }

  // ---- memory_entries: metadata decides authorization; content only for the
  //      authorized-approved id set
  const memoryContext = {
    userId,
    workspaceId,
    organizationId,
    activeProjectIds: activeProjectSet,
    repositoryProjectIds,
    conversationProjectIds,
    nowMs,
  };
  const memoryMeta = selectAll(
    db,
    `SELECT id, project_id, scope, scope_ref, status, expires_at, created_by,
            created_at, updated_at
       FROM memory_entries`,
  );
  const memoryMetaById = new Map(memoryMeta.map((row) => [row.id, row]));
  const authorizedMemory = new Map();
  for (const row of memoryMeta) {
    const decision = authorizeMemoryRow(row, memoryContext);
    if (decision) authorizedMemory.set(row.id, decision);
  }
  if (authorizedMemory.size > 0) {
    const memoryIds = [...authorizedMemory.keys()].sort(compareStrings);
    const memoryContent = selectAll(
      db,
      `SELECT id, title, content FROM memory_entries
        WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(memoryIds),
    );
    for (const row of memoryContent) {
      const decision = authorizedMemory.get(row.id);
      const meta = memoryMetaById.get(row.id);
      if (!decision || !meta) continue;
      const record = {
        id: row.id,
        category: 'memory',
        type: 'memory',
        title: row.title,
        body: row.content,
        scope: meta.scope,
        projectId: decision.projectId ?? null,
        workspaceId,
        createdAt: meta.created_at,
        updatedAt: meta.updated_at,
        visibility: decision.visibility,
      };
      if (decision.visibility === 'private') record.ownerUserId = meta.created_by;
      records.push(record);
      counts.memory += 1;
    }
  }

  // ---- attachments: metadata-only files; path, sha256, size, bytes never selected
  if (activeProjectIds.length > 0) {
    const attachmentMeta = selectAll(
      db,
      `SELECT id, project_id, created_at
         FROM attachments
        WHERE project_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(activeProjectIds),
    );
    const attachmentMetaById = new Map(attachmentMeta.map((row) => [row.id, row]));
    const authorizedAttachmentIds = attachmentMeta
      .filter((row) => activeProjectSet.has(row.project_id))
      .map((row) => row.id);
    if (authorizedAttachmentIds.length > 0) {
      const attachmentContent = selectAll(
        db,
        `SELECT id, filename, mime FROM attachments
          WHERE id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(authorizedAttachmentIds),
      );
      for (const row of attachmentContent) {
        const meta = attachmentMetaById.get(row.id);
        if (!meta) continue;
        records.push({
          id: row.id,
          category: 'files',
          type: 'file',
          title: row.filename,
          mimeType: row.mime,
          extension: fileExtension(row.filename),
          projectId: meta.project_id,
          workspaceId,
          createdAt: meta.created_at,
          visibility: 'workspace',
        });
        counts.files += 1;
      }
    }
  }

  return { records, counts };
}

// ---------------------------------------------------------------------------
// Content-free provenance
// ---------------------------------------------------------------------------

function buildProvenance(access, generatedAt, counts) {
  const categories = {};
  let indexed = 0;
  for (const category of UNIVERSAL_SEARCH_CATEGORIES) {
    const descriptor = UNIVERSAL_SEARCH_ADAPTER_CATEGORY_SOURCES[category];
    const count = Number.isInteger(counts[category]) ? counts[category] : 0;
    categories[category] = { ...descriptor, count };
    indexed += count;
  }
  return {
    schema: UNIVERSAL_SEARCH_ADAPTER_PROVENANCE_SCHEMA,
    version: UNIVERSAL_SEARCH_ADAPTER_VERSION,
    generatedAt,
    readOnly: true,
    contentFree: true,
    access: {
      allowed: access.allowed,
      reason: access.reason,
      basis: access.basis,
      verifiedMembership: access.verifiedMembership,
    },
    indexed,
    categories,
    missingCategories: [...UNIVERSAL_SEARCH_ADAPTER_MISSING_CATEGORIES],
    ownershipPolicy: { ...UNIVERSAL_SEARCH_ADAPTER_OWNERSHIP_POLICY },
    limitations: [...UNIVERSAL_SEARCH_ADAPTER_LIMITATIONS],
  };
}

function loadSourcesInternal(db, principal, nowInfo) {
  const access = resolveAccessInternal(db, principal);
  if (!access.allowed) {
    const counts = zeroCategoryCounts();
    return {
      access,
      records: [],
      counts,
      provenance: buildProvenance(access, nowInfo.iso, counts),
    };
  }
  const { records, counts } = loadAuthorizedRecords(db, access, nowInfo.ms);
  records.sort(
    (a, b) => UNIVERSAL_SEARCH_CATEGORIES.indexOf(a.category) - UNIVERSAL_SEARCH_CATEGORIES.indexOf(b.category)
      || compareStrings(a.id, b.id),
  );
  return {
    access,
    records,
    counts,
    provenance: buildProvenance(access, nowInfo.iso, counts),
  };
}

/**
 * Load only the records the verified membership may index. Authorization
 * metadata is read first; content-bearing SELECTs receive only the authorized
 * id set (or do not run at all when access is denied).
 */
export function loadUniversalSearchSources(db, input = {}) {
  assertDatabaseHandle(db);
  assertOptionsObject(input, 'source-loader');
  assertKnownOptions(input, LOAD_OPTION_KEYS);
  const principal = readPrincipalOptions(input);
  const nowInfo = resolveInjectedNow(input);
  const loaded = loadSourcesInternal(db, principal, nowInfo);
  return deepFreeze({
    schema: UNIVERSAL_SEARCH_ADAPTER_SOURCES_SCHEMA,
    version: UNIVERSAL_SEARCH_ADAPTER_VERSION,
    generatedAt: nowInfo.iso,
    readOnly: true,
    access: loaded.access,
    records: loaded.records,
    provenance: loaded.provenance,
  });
}

// ---------------------------------------------------------------------------
// Core index / search conveniences (open the SQLite file read-only)
// ---------------------------------------------------------------------------

function buildIndexFromLoaded(loaded, principal, nowInfo) {
  return buildUniversalSearchIndex({
    records: loaded.records,
    workspaceId: principal.workspaceId,
    user: principal.userId,
    workspaceMembers: loaded.access.allowed ? [principal.userId] : [],
    now: nowInfo.iso,
  });
}

function provenanceForIndex(access, nowInfo, index) {
  return buildProvenance(access, nowInfo.iso, index.counts);
}

/**
 * Build the pure Universal Search index from persisted, authorized SQLite data.
 * The SQLite file is opened with `{ readOnly: true }` and closed in `finally`.
 */
export function buildUniversalSearchIndexFromSqlite(dbPath, input = {}) {
  assertOptionsObject(input, 'index-build');
  assertKnownOptions(input, LOAD_OPTION_KEYS);
  const principal = readPrincipalOptions(input);
  const nowInfo = resolveInjectedNow(input);
  return withReadOnlyDatabase(dbPath, (db) => {
    const loaded = loadSourcesInternal(db, principal, nowInfo);
    const index = buildIndexFromLoaded(loaded, principal, nowInfo);
    return deepFreeze({
      schema: UNIVERSAL_SEARCH_ADAPTER_INDEX_SCHEMA,
      version: UNIVERSAL_SEARCH_ADAPTER_VERSION,
      generatedAt: nowInfo.iso,
      readOnly: true,
      allowed: loaded.access.allowed,
      access: loaded.access,
      provenance: provenanceForIndex(loaded.access, nowInfo, index),
      index,
    });
  });
}

/**
 * Load -> authorize -> index -> search in one read-only call. The returned
 * `result` is the pure `shall.universalSearch.result.v1` object; `allowed`
 * and `access` carry the adapter-level authority decision. A denied caller
 * receives an empty index/result built from zero records.
 */
export function searchUniversalSearchFromSqlite(dbPath, input = {}) {
  assertOptionsObject(input, 'search');
  assertKnownOptions(input, SEARCH_OPTION_KEYS);
  const principal = readPrincipalOptions(input);
  const nowInfo = resolveInjectedNow(input);
  const searchOptions = {};
  for (const key of SEARCH_FILTER_KEYS) {
    if (hasOwn(input, key)) searchOptions[key] = input[key];
  }
  return withReadOnlyDatabase(dbPath, (db) => {
    const loaded = loadSourcesInternal(db, principal, nowInfo);
    const index = buildIndexFromLoaded(loaded, principal, nowInfo);
    const result = searchUniversalSearch(index, input.query, {
      ...searchOptions,
      now: nowInfo.iso,
      userId: principal.userId,
      workspaceId: principal.workspaceId,
    });
    return deepFreeze({
      schema: UNIVERSAL_SEARCH_ADAPTER_SEARCH_SCHEMA,
      version: UNIVERSAL_SEARCH_ADAPTER_VERSION,
      generatedAt: nowInfo.iso,
      readOnly: true,
      allowed: loaded.access.allowed,
      access: loaded.access,
      provenance: provenanceForIndex(loaded.access, nowInfo, index),
      index,
      result,
    });
  });
}

export const universalSearchFromSqlite = searchUniversalSearchFromSqlite;
