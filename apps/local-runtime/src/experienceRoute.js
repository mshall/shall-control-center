// V6.2 unified route / experience model.
//
// Pure, framework-free and DOM-free: no storage, network, clock or renderer is
// touched here. `navigationReducer` is the single place where user navigation
// (sidebar, header, search, history, workspace switches) changes the route.
//
// One authoritative route:
//   { workspaceId, experience, projectId, view, conversationId, folderId }
//
// `experience` is always exactly one of chat | code | game. Every other flag
// (active tab, active panel, selected conversation) is derived from this route
// or from retained per-experience local state. There is no second source of
// truth for "active".

export const EXPERIENCES = Object.freeze(['chat', 'code', 'game', 'marketplace']);

export const EXPERIENCE_META = Object.freeze({
  chat: Object.freeze({
    id: 'chat', label: 'Chat', accessibleLabel: 'Chat experience',
    description: 'Think, delegate and verify in one calm workspace',
  }),
  code: Object.freeze({
    id: 'code', label: 'Code', accessibleLabel: 'Code experience',
    description: 'Engineering workspace with projects, execution and evidence',
  }),
  game: Object.freeze({
    id: 'game', label: 'Game Studio', accessibleLabel: 'Game Studio experience',
    description: 'Original games from concept to playable builds',
  }),
  marketplace: Object.freeze({
    id: 'marketplace', label: 'Marketplace', accessibleLabel: 'Shall Marketplace experience',
    description: 'Discover and reuse approved assets, templates and skills',
  }),
});

export const EXPERIENCE_HOME_VIEW = Object.freeze({ chat: 'chat', code: 'code', game: 'game', marketplace: 'marketplace' });
export const SNAPSHOT_VERSION = 1;
export const DEFAULT_HISTORY_LIMIT = 200;
export const ACCESSIBILITY_LABELS = Object.freeze({
  experienceLandmark: 'Primary experiences',
  sidebarLandmark: 'Workspace sidebar',
  headerLandmark: 'Workspace header',
  workspaceSwitcher: 'Switch workspace',
  projectSwitcher: 'Switch project',
  search: 'Search workspace',
  historyLandmark: 'Navigation history',
  historyBack: 'Go back',
  historyForward: 'Go forward',
});

const MAX_IDENTIFIER_LENGTH = 200;
const VIEW_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
const ROUTE_FIELDS = Object.freeze(['workspaceId', 'experience', 'projectId', 'view', 'conversationId', 'folderId']);
const OPTIONAL_FIELDS = Object.freeze(['projectId', 'conversationId', 'folderId']);
const FIELD_ALIASES = Object.freeze({
  workspaceId: Object.freeze(['workspaceId', 'workspace']),
  experience: Object.freeze(['experience']),
  projectId: Object.freeze(['projectId', 'project']),
  view: Object.freeze(['view', 'panel']),
  conversationId: Object.freeze(['conversationId', 'conversation']),
  folderId: Object.freeze(['folderId', 'folder']),
});
const ALIAS_TO_FIELD = new Map();
for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
  for (const alias of aliases) ALIAS_TO_FIELD.set(alias, field);
}

/** Structured, deterministic error thrown by parsing, validation and restore helpers. */
export class RouteError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RouteError';
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

function fail(code, message, details = {}) {
  throw new RouteError(code, message, details);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function errorInfo(error) {
  if (!(error instanceof RouteError)) throw error;
  return { code: error.code, message: error.message, details: { ...error.details } };
}

// ---------------------------------------------------------------------------
// Identifier and route shape normalization
// ---------------------------------------------------------------------------

function normalizeRawValue(field, value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') fail('route/invalid', `${field} must be a string.`, { field });
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) fail('route/invalid', `${field} contains control characters.`, { field });
  if (trimmed.length > MAX_IDENTIFIER_LENGTH) fail('route/invalid', `${field} is longer than ${MAX_IDENTIFIER_LENGTH} characters.`, { field });
  return field === 'experience' || field === 'view' ? trimmed.toLowerCase() : trimmed;
}

function emptyCollected() {
  return { workspaceId: [], experience: [], projectId: [], view: [], conversationId: [], folderId: [] };
}

function addFieldValue(collected, key, value) {
  const field = ALIAS_TO_FIELD.get(key);
  if (!field) return;
  collected[field].push(value);
}

function collectSearchParams(params, collected) {
  for (const key of new Set(params.keys())) {
    if (!ALIAS_TO_FIELD.has(key)) continue;
    for (const value of params.getAll(key)) addFieldValue(collected, key, value);
  }
}

function collectObjectValues(input, collected) {
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || !ALIAS_TO_FIELD.has(key)) continue;
    addFieldValue(collected, key, value);
  }
}

function resolveCollected(collected) {
  const out = {};
  for (const field of ROUTE_FIELDS) {
    const raw = collected[field] || [];
    if (!raw.length) continue;
    const normalized = raw.map((value) => normalizeRawValue(field, value));
    const distinct = new Set(normalized.map((value) => JSON.stringify(value)));
    if (distinct.size > 1) {
      fail('route/conflict', `Conflicting values were supplied for ${field}.`, { field, values: [...new Set(normalized)] });
    }
    const value = normalized[0];
    if (value !== null) out[field] = value;
  }
  return out;
}

function buildRoute(values) {
  const workspaceId = values.workspaceId || null;
  if (!workspaceId) {
    fail('workspace/required', 'An explicit workspaceId is required; no workspace is selected automatically.', {});
  }

  let experience = values.experience || null;
  let view = values.view || null;
  if (experience && !EXPERIENCES.includes(experience)) {
    fail('experience/invalid', `Unknown experience "${experience}".`, { experience });
  }
  if (view && !VIEW_PATTERN.test(view)) {
    fail('view/invalid', `Invalid view identifier "${view}".`, { view });
  }
  if (!experience) {
    experience = view && EXPERIENCES.includes(view) ? view : 'chat';
  }
  if (!view) view = EXPERIENCE_HOME_VIEW[experience];
  if (EXPERIENCES.includes(view) && view !== experience) {
    fail('view/experience-mismatch', `View "${view}" belongs to the "${view}" experience, not "${experience}".`, { view, experience });
  }

  const projectId = values.projectId || null;
  const conversationId = values.conversationId || null;
  const folderId = values.folderId || null;
  if (conversationId && !projectId) {
    fail('conversation/project-required', 'A conversationId requires an explicit projectId.', { conversationId });
  }
  if (folderId && !projectId) {
    fail('folder/project-required', 'A folderId requires an explicit projectId.', { folderId });
  }

  return Object.freeze({ workspaceId, experience, projectId, view, conversationId, folderId });
}

/**
 * Normalize the shape of a route. This does not make authorization decisions:
 * pass the result through validateRoute() with an authorization context.
 */
export function normalizeRouteShape(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('route/invalid', 'A route must be an object.');
  }
  const collected = emptyCollected();
  collectObjectValues(input, collected);
  return buildRoute(resolveCollected(collected));
}

/** Compare two routes after shape normalization. Invalid routes are never equal. */
export function routesEqual(left, right) {
  try {
    const a = normalizeRouteShape(left);
    const b = normalizeRouteShape(right);
    return ROUTE_FIELDS.every((field) => a[field] === b[field]);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Deep-link parsing
// ---------------------------------------------------------------------------

function collectHash(hash, collected) {
  if (!hash) return;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return;
  const queryAt = raw.indexOf('?');
  const head = queryAt >= 0 ? raw.slice(0, queryAt) : raw;
  const tail = queryAt >= 0 ? raw.slice(queryAt + 1) : '';
  if (tail) collectSearchParams(new URLSearchParams(tail), collected);
  if (!head) return;

  let path = null;
  if (head.startsWith('/')) path = head.slice(1);
  else if (head.includes('/')) path = head;
  if (path !== null) {
    let segments;
    try {
      segments = path.split('/').filter(Boolean).map((segment) => decodeURIComponent(segment));
    } catch {
      fail('route/invalid', 'The hash route contains invalid percent-encoding.');
    }
    if (segments.length === 1) {
      collected.view.push(segments[0]);
    } else if (segments.length === 2) {
      collected.experience.push(segments[0]);
      collected.view.push(segments[1]);
    } else if (segments.length === 3) {
      collected.workspaceId.push(segments[0]);
      collected.experience.push(segments[1]);
      collected.view.push(segments[2]);
    } else {
      fail('route/invalid', 'Hash routes use #/<experience>/<view>, #/<experience>/<view>?workspaceId=... or #/<workspaceId>/<experience>/<view>.');
    }
    return;
  }
  if (head.includes('=')) {
    collectSearchParams(new URLSearchParams(head), collected);
    return;
  }
  let decoded;
  try { decoded = decodeURIComponent(head); } catch { fail('route/invalid', 'The hash route contains invalid percent-encoding.'); }
  collected.view.push(decoded); // Legacy `#<view>` compatibility; it still needs an explicit workspace.
}

/**
 * Parse a deep link, path?query, query string, hash route or plain object.
 *
 * Canonical query form:
 *   /?workspaceId=w1&experience=code&view=backlog&projectId=p1&conversationId=c1&folderId=f1
 * Hash form:
 *   /#/code/backlog?workspaceId=w1&projectId=p1&conversationId=c1&folderId=f1
 * Also accepted: #/<workspaceId>/<experience>/<view>, #workspaceId=...&..., aliases
 * (workspace, project, conversation, folder, panel) and the legacy `#<view>`.
 *
 * Duplicate/aliased values must agree; otherwise route/conflict is thrown.
 * Supplying options.context validates the parsed route without any fallback.
 */
export function parseRoute(input, options = {}) {
  const collected = emptyCollected();
  if (input instanceof URLSearchParams) {
    collectSearchParams(input, collected);
  } else if (typeof input === 'string') {
    let text = input.trim();
    if (text) {
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) && !text.startsWith('/') && !text.startsWith('?') && !text.startsWith('#') && text.includes('=')) {
        text = `?${text}`;
      }
      let url;
      try { url = new URL(text, 'http://route.invalid/'); } catch { fail('route/invalid', 'The route URL could not be parsed.'); }
      collectSearchParams(url.searchParams, collected);
      collectHash(url.hash, collected);
    }
  } else if (input && typeof input === 'object' && typeof input.href === 'string') {
    return parseRoute(input.href, options);
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    collectObjectValues(input, collected);
  } else {
    fail('route/invalid', 'A route must be a URL string, query/hash string, URLSearchParams or object.');
  }

  const route = buildRoute(resolveCollected(collected));
  return options.context === undefined || options.context === null ? route : validateRoute(route, options.context);
}

/**
 * Serialize a route into a shareable link. Relative by design so the existing
 * server entry points (`/`, `/v3`, `/classic`) remain the only path routes.
 *
 * options.pathname defaults to '/'; options.style is 'query' (default) or 'hash'.
 * If options.context is supplied the route is validated first.
 */
export function serializeRoute(route, options = {}) {
  const source = options.context ? validateRoute(route, options.context) : normalizeRouteShape(route);
  const pathname = options.pathname === undefined ? '/' : options.pathname;
  if (typeof pathname !== 'string' || /[?#]/.test(pathname)) {
    fail('route/invalid', 'serializeRoute pathname must be a string without a query string or hash.');
  }
  const style = options.style || 'query';

  if (style === 'query') {
    const params = new URLSearchParams();
    params.set('workspaceId', source.workspaceId);
    params.set('experience', source.experience);
    params.set('view', source.view);
    for (const field of OPTIONAL_FIELDS) if (source[field] !== null) params.set(field, source[field]);
    return `${pathname}?${params.toString()}`;
  }

  if (style === 'hash') {
    const params = new URLSearchParams();
    params.set('workspaceId', source.workspaceId);
    for (const field of OPTIONAL_FIELDS) if (source[field] !== null) params.set(field, source[field]);
    const query = params.toString();
    return `${pathname}#/${encodeURIComponent(source.experience)}/${encodeURIComponent(source.view)}${query ? `?${query}` : ''}`;
  }

  fail('route/invalid', 'serializeRoute style must be "query" or "hash".', { style });
}

// ---------------------------------------------------------------------------
// Explicit authorization context
// ---------------------------------------------------------------------------

const CONTEXTS = new WeakSet();

function contextFail(message, details = {}) {
  fail('context/invalid', message, details);
}

function contextId(value, field) {
  if (typeof value !== 'string') contextFail(`${field} must be a non-empty string.`, { field });
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.length > MAX_IDENTIFIER_LENGTH) {
    contextFail(`${field} is not a valid identifier.`, { field });
  }
  return trimmed;
}

function contextList(input, key) {
  const value = input[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) contextFail(`${key} must be an array.`, { field: key });
  return value;
}

function contextOptionalString(value, field, maxLength = MAX_IDENTIFIER_LENGTH) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') contextFail(`${field} must be a string.`, { field });
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.length > maxLength) {
    contextFail(`${field} is not a valid identifier.`, { field });
  }
  return trimmed;
}

function contextViewSet(list, key) {
  if (!Array.isArray(list)) contextFail(`${key} must be an array of view ids.`, { field: key });
  const set = new Set();
  for (const raw of list) {
    if (typeof raw !== 'string') contextFail(`${key} contains a non-string view id.`, { field: key });
    const view = raw.trim().toLowerCase();
    if (!VIEW_PATTERN.test(view)) contextFail(`${key} contains an invalid view id.`, { field: key });
    set.add(view);
  }
  return set;
}

/**
 * Build the explicit authorization context used by validateRoute and the
 * reducer. There is no ambient "current user" here: the caller supplies exactly
 * the workspaces, projects, conversations and folders the actor may use.
 *
 *   workspaces:    [id | { id, name? }]
 *   projects:      [{ id, workspaceId, name? }]
 *   conversations: [{ id, projectId, folder? / folderId?, name? }]
 *   folders:       [{ id, projectId }]  (conversation folders are also derived)
 *   views:         [viewId] | { chat: [...], code: [...], game: [...] }
 *
 * A project without workspaceId is rejected as context/invalid; ownership is
 * never guessed. Per-experience view lists always allow that experience's home
 * view so a tab can never become unreachable.
 */
export function createAuthorizationContext(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) contextFail('The authorization context must be an object.');
  const workspaces = new Map();
  const projects = new Map();
  const conversations = new Map();
  const folders = new Map();
  const folderKey = (projectId, folderId) => `${projectId}\u0000${folderId}`;
  const addFolder = (projectId, folderId) => {
    const key = folderKey(projectId, folderId);
    if (!folders.has(key)) folders.set(key, Object.freeze({ id: folderId, projectId }));
  };

  for (const raw of contextList(input, 'workspaces')) {
    let id;
    let name = null;
    if (typeof raw === 'string') id = raw;
    else if (raw && typeof raw === 'object') {
      id = raw.id ?? raw.workspaceId;
      name = contextOptionalString(raw.name, 'workspaces.name', 4096);
    } else contextFail('Each workspace must be an id or an object with an id.');
    id = contextId(id, 'workspaces.id');
    workspaces.set(id, Object.freeze({ id, name }));
  }

  for (const raw of contextList(input, 'projects')) {
    if (!raw || typeof raw !== 'object') contextFail('Each project must be an object with id and workspaceId.');
    const id = contextId(raw.id ?? raw.projectId, 'projects.id');
    const workspaceId = contextId(raw.workspaceId ?? raw.workspace_id ?? (raw.workspace && typeof raw.workspace === 'object' ? raw.workspace.id : raw.workspace), 'projects.workspaceId');
    const name = contextOptionalString(raw.name, 'projects.name', 4096);
    projects.set(id, Object.freeze({ id, workspaceId, name }));
  }

  for (const raw of contextList(input, 'conversations')) {
    if (!raw || typeof raw !== 'object') contextFail('Each conversation must be an object with id and projectId.');
    const id = contextId(raw.id ?? raw.conversationId, 'conversations.id');
    const projectId = contextId(raw.projectId ?? raw.project_id, 'conversations.projectId');
    const folderId = contextOptionalString(raw.folderId ?? raw.folder_id ?? raw.folder, 'conversations.folder');
    conversations.set(id, Object.freeze({ id, projectId, folderId }));
    if (folderId) addFolder(projectId, folderId);
  }

  for (const raw of contextList(input, 'folders')) {
    if (!raw || typeof raw !== 'object') contextFail('Each folder must be an object with id and projectId (folders are project-scoped).');
    const id = contextId(raw.id ?? raw.folderId ?? raw.folder ?? raw.name, 'folders.id');
    const projectId = contextId(raw.projectId ?? raw.project_id, 'folders.projectId');
    addFolder(projectId, id);
  }

  let views = null;
  if (input.views !== undefined && input.views !== null) {
    if (Array.isArray(input.views)) {
      const all = contextViewSet(input.views, 'views');
      for (const experience of EXPERIENCES) all.add(EXPERIENCE_HOME_VIEW[experience]);
      views = Object.freeze({ all, byExperience: null });
    } else if (typeof input.views === 'object') {
      const byExperience = {};
      for (const experience of EXPERIENCES) {
        const set = contextViewSet(input.views[experience] ?? [], `views.${experience}`);
        set.add(EXPERIENCE_HOME_VIEW[experience]);
        byExperience[experience] = set;
      }
      views = Object.freeze({ all: null, byExperience: Object.freeze(byExperience) });
    } else contextFail('views must be an array or an object of per-experience arrays.');
  }

  const context = { workspaces, projects, conversations, folders, views };
  CONTEXTS.add(context);
  return Object.freeze(context);
}

function toAuthorizationContext(context) {
  if (context && typeof context === 'object' && CONTEXTS.has(context)) return context;
  if (context === undefined || context === null) {
    fail('context/required', 'An explicit authorization context is required; routes are never authorized implicitly.');
  }
  if (typeof context !== 'object' || Array.isArray(context)) contextFail('The authorization context must be an object.');
  return createAuthorizationContext(context);
}

function folderKey(projectId, folderId) {
  return `${projectId}\u0000${folderId}`;
}

/**
 * Authorize a route against an explicit context. Returns the normalized route
 * or throws RouteError. Missing workspace, an unauthorized workspace, a project
 * in another workspace, a conversation/folder from another project and a
 * conversation/folder mismatch are all rejected; nothing is auto-selected.
 */
export function validateRoute(route, context) {
  const auth = toAuthorizationContext(context);
  const normalized = normalizeRouteShape(route);
  const { workspaceId, experience, projectId, view, conversationId, folderId } = normalized;

  if (!auth.workspaces.has(workspaceId)) {
    fail('workspace/unauthorized', `Workspace "${workspaceId}" is not authorized for this route.`, { workspaceId });
  }
  if (auth.views) {
    const allowed = auth.views.byExperience ? auth.views.byExperience[experience] : auth.views.all;
    if (!allowed || !allowed.has(view)) {
      fail('view/unauthorized', `View "${view}" is not available in the "${experience}" experience.`, { view, experience });
    }
  }

  if (projectId) {
    const project = auth.projects.get(projectId);
    if (!project) fail('project/unauthorized', `Project "${projectId}" is not authorized.`, { projectId });
    if (project.workspaceId !== workspaceId) {
      fail('project/workspace-mismatch', `Project "${projectId}" does not belong to workspace "${workspaceId}".`, { projectId, workspaceId });
    }
  }

  let conversation = null;
  if (conversationId) {
    conversation = auth.conversations.get(conversationId);
    if (!conversation) fail('conversation/unauthorized', `Conversation "${conversationId}" is not authorized.`, { conversationId });
    if (conversation.projectId !== projectId) {
      fail('conversation/project-mismatch', `Conversation "${conversationId}" does not belong to project "${projectId}".`, { conversationId, projectId });
    }
  }
  if (folderId) {
    if (!auth.folders.has(folderKey(projectId, folderId))) {
      fail('folder/unauthorized', `Folder "${folderId}" is not authorized in project "${projectId}".`, { folderId, projectId });
    }
    if (conversation && conversation.folderId !== folderId) {
      fail('conversation/folder-mismatch', `Conversation "${conversationId}" is not in folder "${folderId}".`, {
        conversationId, folderId, conversationFolderId: conversation.folderId,
      });
    }
  }

  return normalized;
}

// ---------------------------------------------------------------------------
// Navigation state, retained per-experience state and history
// ---------------------------------------------------------------------------

function normalizeHistoryLimit(value) {
  const limit = value === undefined || value === null ? DEFAULT_HISTORY_LIMIT : value;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    fail('route/invalid', 'historyLimit must be an integer from 1 to 1000.', { historyLimit: value });
  }
  return limit;
}

function defaultLocal(experience) {
  return Object.freeze({ view: EXPERIENCE_HOME_VIEW[experience], conversationId: null, folderId: null });
}

function localFromRoute(route) {
  return Object.freeze({ view: route.view, conversationId: route.conversationId, folderId: route.folderId });
}

function withExperienceLocal(experiences, experience, local) {
  return Object.freeze({ ...experiences, [experience]: Object.freeze({ view: local.view, conversationId: local.conversationId, folderId: local.folderId }) });
}

function clearProjectBoundLocals(experiences) {
  const next = {};
  for (const experience of EXPERIENCES) {
    const local = experiences[experience];
    next[experience] = Object.freeze({ view: local.view, conversationId: null, folderId: null });
  }
  return Object.freeze(next);
}

function normalizeStoredLocal(raw, experience) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('state/invalid', `Retained state for "${experience}" must be an object.`, { experience });
  }
  let view = EXPERIENCE_HOME_VIEW[experience];
  if (raw.view !== undefined && raw.view !== null && raw.view !== '') {
    if (typeof raw.view !== 'string') fail('state/invalid', `Retained view for "${experience}" must be a string.`, { experience });
    view = raw.view.trim().toLowerCase();
    if (!VIEW_PATTERN.test(view)) fail('state/invalid', `Retained view for "${experience}" is invalid.`, { experience });
  }
  let conversationId;
  let folderId;
  try {
    conversationId = normalizeRawValue('conversationId', raw.conversationId);
    folderId = normalizeRawValue('folderId', raw.folderId);
  } catch (error) {
    if (error instanceof RouteError) fail('state/invalid', `Retained target for "${experience}" is invalid.`, { experience });
    throw error;
  }
  return Object.freeze({ view, conversationId, folderId });
}

function repairableRetainedError(code) {
  return code === 'view/unauthorized' || code === 'view/experience-mismatch' || code === 'view/invalid'
    || code.startsWith('conversation/') || code.startsWith('folder/');
}

/**
 * Validate a route candidate whose view / conversation / folder may have come
 * from retained local state. Only fields flagged as retained are relaxed (in a
 * deterministic order: drop folder, drop conversation, then fall back to the
 * experience home view). Explicit targets and workspace/project mismatches are
 * never relaxed.
 */
function repairRetainedCandidate(base, flags, auth) {
  const { allowViewRepair = false, repairableConversation = false, repairableFolder = false } = flags;
  const home = EXPERIENCE_HOME_VIEW[base.experience];
  const viewCandidates = [base.view];
  if (allowViewRepair && base.view !== home) viewCandidates.push(home);
  const conversationCandidates = [base.conversationId];
  if (repairableConversation && base.conversationId !== null) conversationCandidates.push(null);
  const folderCandidates = [base.folderId];
  if (repairableFolder && base.folderId !== null) folderCandidates.push(null);

  let lastError = null;
  for (const view of viewCandidates) {
    for (const conversationId of conversationCandidates) {
      for (const folderId of folderCandidates) {
        try {
          return validateRoute({ ...base, view, conversationId, folderId }, auth);
        } catch (error) {
          if (!(error instanceof RouteError)) throw error;
          lastError = error;
          if (!repairableRetainedError(error.code)) throw error;
        }
      }
    }
  }
  throw lastError;
}

function freezeExperiences(experiences) {
  return Object.freeze(Object.fromEntries(EXPERIENCES.map((experience) => [experience, experiences[experience]])));
}

function buildNavigationState(route, experiences, history, historyLimit) {
  return deepFreeze({
    version: SNAPSHOT_VERSION,
    route,
    experiences: freezeExperiences(experiences),
    history,
    historyLimit,
    lastError: null,
  });
}

function isNavigationStateShape(state) {
  return Boolean(
    state && typeof state === 'object' && state.version === SNAPSHOT_VERSION
    && state.route && typeof state.route === 'object'
    && state.experiences && typeof state.experiences === 'object'
    && EXPERIENCES.every((experience) => state.experiences[experience] && typeof state.experiences[experience] === 'object')
    && state.history && typeof state.history === 'object'
    && Array.isArray(state.history.entries) && state.history.entries.length > 0
    && Number.isInteger(state.history.index) && state.history.index >= 0 && state.history.index < state.history.entries.length
    && Number.isInteger(state.historyLimit),
  );
}

/**
 * Create the single navigation state from an explicit initial route.
 * Throws RouteError when the workspace/project/conversation/folder is missing
 * or unauthorized; there is no fallback to the first workspace or project.
 */
export function createNavigationState(initial, { context, historyLimit = DEFAULT_HISTORY_LIMIT } = {}) {
  const input = typeof initial === 'string' || initial instanceof URLSearchParams ? parseRoute(initial) : initial;
  const route = validateRoute(input, context);
  const limit = normalizeHistoryLimit(historyLimit);
  const experiences = {};
  for (const experience of EXPERIENCES) {
    experiences[experience] = experience === route.experience ? localFromRoute(route) : defaultLocal(experience);
  }
  const history = Object.freeze({ entries: Object.freeze([route]), index: 0 });
  return buildNavigationState(route, experiences, history, limit);
}

function makeRejected(state, error) {
  return deepFreeze({ ...state, lastError: errorInfo(error) });
}

function clearError(state) {
  return state.lastError === null ? state : deepFreeze({ ...state, lastError: null });
}

function pushHistory(history, route, mode, limit) {
  if (mode === 'none') return history;
  if (mode === 'replace') {
    const entries = history.entries.slice();
    entries[history.index] = route;
    return Object.freeze({ entries: Object.freeze(entries), index: history.index });
  }
  if (routesEqual(history.entries[history.index], route)) return history;
  let entries = history.entries.slice(0, history.index + 1);
  entries.push(route);
  if (entries.length > limit) entries = entries.slice(entries.length - limit);
  return Object.freeze({ entries: Object.freeze(entries), index: entries.length - 1 });
}

function commitRoute(state, route, experiences, historyMode) {
  const history = pushHistory(state.history, route, historyMode, state.historyLimit);
  return buildNavigationState(route, experiences, history, state.historyLimit);
}

function present(action, field) {
  return Object.prototype.hasOwnProperty.call(action, field) && action[field] !== undefined;
}

function requireHistoryMode(action) {
  const mode = action.history === undefined ? 'push' : action.history;
  if (!['push', 'replace', 'none'].includes(mode)) {
    fail('action/invalid', 'history must be "push", "replace" or "none".', { history: action.history });
  }
  return mode;
}

function navigate(state, action, auth) {
  const historyMode = requireHistoryMode(action);
  const current = state.route;

  let targetWorkspaceId = current.workspaceId;
  if (present(action, 'workspaceId')) {
    targetWorkspaceId = normalizeRawValue('workspaceId', action.workspaceId);
    if (!targetWorkspaceId) fail('workspace/required', 'An explicit workspaceId is required; no workspace is selected automatically.', {});
    if (!auth.workspaces.has(targetWorkspaceId)) {
      fail('workspace/unauthorized', `Workspace "${targetWorkspaceId}" is not authorized for this route.`, { workspaceId: targetWorkspaceId });
    }
  }
  const workspaceChanged = targetWorkspaceId !== current.workspaceId;

  let targetProjectId;
  if (present(action, 'projectId')) {
    targetProjectId = normalizeRawValue('projectId', action.projectId);
  } else if (workspaceChanged) {
    const carried = current.projectId ? auth.projects.get(current.projectId) : null;
    targetProjectId = carried && carried.workspaceId === targetWorkspaceId ? current.projectId : null;
  } else {
    targetProjectId = current.projectId;
  }
  const clearsProjectBound = workspaceChanged || targetProjectId !== current.projectId;

  let requestedExperience = null;
  if (present(action, 'experience')) {
    requestedExperience = normalizeRawValue('experience', action.experience);
    if (!requestedExperience) fail('experience/invalid', 'An explicit experience must be chat, code or game.', {});
  }
  let requestedView = null;
  if (present(action, 'view')) {
    requestedView = normalizeRawValue('view', action.view);
    if (!requestedView) fail('view/invalid', 'An explicit view must be a non-empty view id.', {});
  }

  let targetExperience;
  if (requestedExperience) targetExperience = requestedExperience;
  else if (requestedView && EXPERIENCES.includes(requestedView)) targetExperience = requestedView;
  else targetExperience = current.experience;
  if (!EXPERIENCES.includes(targetExperience)) {
    fail('experience/invalid', `Unknown experience "${targetExperience}".`, { experience: targetExperience });
  }
  const experienceChanged = targetExperience !== current.experience;
  const targetLocal = state.experiences[targetExperience];

  let targetView;
  let viewFromRetained = false;
  if (requestedView) targetView = requestedView;
  else if (experienceChanged) {
    targetView = targetLocal.view;
    viewFromRetained = true;
  } else targetView = current.view;

  let targetConversationId;
  let conversationFromRetained = false;
  if (present(action, 'conversationId')) targetConversationId = normalizeRawValue('conversationId', action.conversationId);
  else if (clearsProjectBound) targetConversationId = null;
  else if (experienceChanged) {
    targetConversationId = targetLocal.conversationId;
    conversationFromRetained = true;
  } else targetConversationId = current.conversationId;

  let targetFolderId;
  let folderFromRetained = false;
  if (present(action, 'folderId')) targetFolderId = normalizeRawValue('folderId', action.folderId);
  else if (clearsProjectBound) targetFolderId = null;
  else if (experienceChanged) {
    targetFolderId = targetLocal.folderId;
    folderFromRetained = true;
  } else targetFolderId = current.folderId;

  const candidate = {
    workspaceId: targetWorkspaceId,
    experience: targetExperience,
    projectId: targetProjectId,
    view: targetView,
    conversationId: targetConversationId,
    folderId: targetFolderId,
  };

  let validated;
  try {
    validated = validateRoute(candidate, auth);
  } catch (error) {
    if (!(error instanceof RouteError)) throw error;
    if (!experienceChanged || !(viewFromRetained || conversationFromRetained || folderFromRetained)) throw error;
    validated = repairRetainedCandidate(candidate, {
      allowViewRepair: viewFromRetained,
      repairableConversation: conversationFromRetained,
      repairableFolder: folderFromRetained,
    }, auth);
  }

  let experiences = state.experiences;
  if (clearsProjectBound) experiences = clearProjectBoundLocals(experiences);
  experiences = withExperienceLocal(experiences, validated.experience, localFromRoute(validated));
  return commitRoute(state, validated, experiences, historyMode);
}

function switchExperience(state, action, auth) {
  if (!present(action, 'experience')) fail('action/invalid', 'switchExperience requires an experience.');
  const experience = normalizeRawValue('experience', action.experience);
  if (!experience || !EXPERIENCES.includes(experience)) {
    fail('experience/invalid', `Unknown experience "${String(action.experience)}".`, { experience: action.experience });
  }
  const historyMode = requireHistoryMode(action);
  if (experience === state.route.experience) return clearError(state);

  const local = state.experiences[experience];
  const candidate = {
    workspaceId: state.route.workspaceId,
    experience,
    projectId: state.route.projectId,
    view: local.view,
    conversationId: local.conversationId,
    folderId: local.folderId,
  };
  const validated = repairRetainedCandidate(candidate, {
    allowViewRepair: true,
    repairableConversation: true,
    repairableFolder: true,
  }, auth);
  const experiences = withExperienceLocal(state.experiences, experience, localFromRoute(validated));
  return commitRoute(state, validated, experiences, historyMode);
}

function switchWorkspace(state, action, auth) {
  if (!present(action, 'workspaceId')) fail('workspace/required', 'switchWorkspace requires an explicit workspaceId.');
  const workspaceId = normalizeRawValue('workspaceId', action.workspaceId);
  if (!workspaceId) fail('workspace/required', 'An explicit workspaceId is required; no workspace is selected automatically.', {});
  if (!auth.workspaces.has(workspaceId)) {
    fail('workspace/unauthorized', `Workspace "${workspaceId}" is not authorized for this route.`, { workspaceId });
  }
  const historyMode = requireHistoryMode(action);
  const current = state.route;
  const hasProject = present(action, 'projectId');

  let projectId;
  if (hasProject) projectId = normalizeRawValue('projectId', action.projectId);
  else {
    const carried = current.projectId ? auth.projects.get(current.projectId) : null;
    projectId = carried && carried.workspaceId === workspaceId ? current.projectId : null;
  }

  if (workspaceId === current.workspaceId) {
    if (!hasProject || projectId === current.projectId) return clearError(state);
    const candidate = { ...current, projectId, conversationId: null, folderId: null };
    const validated = validateRoute(candidate, auth);
    let experiences = clearProjectBoundLocals(state.experiences);
    experiences = withExperienceLocal(experiences, validated.experience, localFromRoute(validated));
    return commitRoute(state, validated, experiences, historyMode);
  }

  const candidate = {
    workspaceId,
    experience: current.experience,
    projectId,
    view: current.view,
    conversationId: null,
    folderId: null,
  };
  const validated = validateRoute(candidate, auth);
  let experiences = clearProjectBoundLocals(state.experiences);
  experiences = withExperienceLocal(experiences, validated.experience, localFromRoute(validated));
  return commitRoute(state, validated, experiences, historyMode);
}

function switchProject(state, action, auth) {
  if (!present(action, 'projectId')) {
    fail('action/invalid', 'switchProject requires an explicit projectId (a string or null).');
  }
  const historyMode = requireHistoryMode(action);
  const projectId = normalizeRawValue('projectId', action.projectId);
  if (projectId === state.route.projectId) return clearError(state);
  const candidate = { ...state.route, projectId, conversationId: null, folderId: null };
  const validated = validateRoute(candidate, auth);
  let experiences = clearProjectBoundLocals(state.experiences);
  experiences = withExperienceLocal(experiences, validated.experience, localFromRoute(validated));
  return commitRoute(state, validated, experiences, historyMode);
}

function moveHistory(state, action, auth) {
  const { entries, index: currentIndex } = state.history;
  let index;
  if (action.index !== undefined) {
    if (!Number.isInteger(action.index)) fail('action/invalid', 'history.index must be an integer.');
    index = action.index;
  } else if (action.direction === 'back') {
    index = currentIndex - 1;
  } else if (action.direction === 'forward') {
    index = currentIndex + 1;
  } else {
    fail('action/invalid', 'history requires direction "back" | "forward" or an index.');
  }
  if (index < 0 || index >= entries.length || index === currentIndex) return state;
  const route = validateRoute(entries[index], auth);
  const experiences = withExperienceLocal(state.experiences, route.experience, localFromRoute(route));
  return deepFreeze({
    ...state,
    route,
    experiences,
    history: Object.freeze({ entries: state.history.entries, index }),
    lastError: null,
  });
}

function syncFromUrl(state, action, auth) {
  const raw = typeof action.route === 'string' ? parseRoute(action.route) : action.route;
  const route = validateRoute(raw, auth);
  const { entries, index } = state.history;
  let match = -1;
  let distance = Infinity;
  for (let i = 0; i < entries.length; i++) {
    if (routesEqual(entries[i], route) && Math.abs(i - index) < distance) {
      match = i;
      distance = Math.abs(i - index);
    }
  }
  let nextHistory;
  if (match >= 0) {
    nextHistory = Object.freeze({ entries, index: match });
  } else {
    const replaced = entries.slice();
    replaced[index] = route;
    nextHistory = Object.freeze({ entries: Object.freeze(replaced), index });
  }
  const experiences = withExperienceLocal(state.experiences, route.experience, localFromRoute(route));
  return deepFreeze({ ...state, route, experiences, history: nextHistory, lastError: null });
}

/**
 * Pure navigation reducer. `context` is the current authorization context (or
 * the context returned by createAuthorizationContext). Rejected navigation
 * leaves route/experiences/history untouched and records `lastError`; it never
 * redirects to another workspace or project.
 *
 * Actions:
 *   { type: 'navigate', source?, workspaceId?, experience?, projectId?, view?,
 *     conversationId?, folderId?, history? }  (undefined keeps, null clears optional ids)
 *   { type: 'switchExperience', experience, history? }
 *   { type: 'switchWorkspace', workspaceId, projectId?, history? }
 *   { type: 'switchProject', projectId, history? }
 *   { type: 'history', direction: 'back' | 'forward' } | { type: 'history', index }
 *   { type: 'sync', route }     (popstate / external URL adoption; matches history when possible)
 *   { type: 'clearError' }
 *
 * `source` is metadata for callers (sidebar/header/search/palette/keyboard) and
 * does not create a second navigation path: every entry point uses this reducer.
 */
export function navigationReducer(state, action, context) {
  if (!isNavigationStateShape(state)) {
    throw new RouteError('state/invalid', 'navigationReducer requires a navigation state created by createNavigationState or restoreNavigationState.');
  }
  if (!action || typeof action !== 'object') return state;
  try {
    switch (action.type) {
      case 'navigate': return navigate(state, action, toAuthorizationContext(context));
      case 'switchExperience': return switchExperience(state, action, toAuthorizationContext(context));
      case 'switchWorkspace': return switchWorkspace(state, action, toAuthorizationContext(context));
      case 'switchProject': return switchProject(state, action, toAuthorizationContext(context));
      case 'history': return moveHistory(state, action, toAuthorizationContext(context));
      case 'sync': return syncFromUrl(state, action, toAuthorizationContext(context));
      case 'clearError': return clearError(state);
      default: return state;
    }
  } catch (error) {
    if (error instanceof RouteError) return makeRejected(state, error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Snapshot / restore
// ---------------------------------------------------------------------------

/** Return the JSON-safe persistence snapshot (without transient lastError). */
export function snapshotNavigationState(state) {
  if (!isNavigationStateShape(state)) {
    throw new RouteError('state/invalid', 'A version 1 navigation state is required.');
  }
  return {
    version: SNAPSHOT_VERSION,
    route: state.route,
    experiences: state.experiences,
    history: { entries: state.history.entries, index: state.history.index },
    historyLimit: state.historyLimit,
  };
}

/** JSON string form of snapshotNavigationState(state). */
export function serializeNavigationState(state) {
  return JSON.stringify(snapshotNavigationState(state));
}

/**
 * Restore a persisted navigation snapshot against a fresh authorization
 * context. The active route is validated strictly: if its workspace, project,
 * conversation or folder is now missing or unauthorized, the original
 * RouteError is thrown (no fallback). Stale retained per-experience local
 * targets and stale history entries are pruned so they can never be navigated
 * to; the restored active route is never rewritten.
 */
export function restoreNavigationState(snapshot, { context, historyLimit } = {}) {
  const auth = toAuthorizationContext(context);
  let data = snapshot;
  if (typeof snapshot === 'string') {
    try { data = JSON.parse(snapshot); } catch { fail('state/invalid', 'The navigation snapshot is not valid JSON.'); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('state/invalid', 'The navigation snapshot must be an object.');
  if (data.version !== SNAPSHOT_VERSION) {
    fail('state/version-unsupported', `Unsupported navigation snapshot version ${String(data.version)}.`, { version: data.version });
  }

  let route;
  try {
    route = validateRoute(data.route, auth);
  } catch (error) {
    if (error instanceof RouteError && error.code === 'route/invalid') {
      fail('state/invalid', 'The snapshot route is malformed.');
    }
    throw error;
  }

  const rawExperiences = data.experiences === undefined ? {} : data.experiences;
  if (!rawExperiences || typeof rawExperiences !== 'object' || Array.isArray(rawExperiences)) {
    fail('state/invalid', 'snapshot.experiences must be an object.');
  }
  const experiences = {};
  for (const experience of EXPERIENCES) {
    if (experience === route.experience) {
      experiences[experience] = localFromRoute(route);
      continue;
    }
    const local = rawExperiences[experience] === undefined ? defaultLocal(experience) : normalizeStoredLocal(rawExperiences[experience], experience);
    const repaired = repairRetainedCandidate({
      workspaceId: route.workspaceId,
      experience,
      projectId: route.projectId,
      view: local.view,
      conversationId: local.conversationId,
      folderId: local.folderId,
    }, { allowViewRepair: true, repairableConversation: true, repairableFolder: true }, auth);
    experiences[experience] = localFromRoute(repaired);
  }

  let limit;
  try { limit = normalizeHistoryLimit(historyLimit === undefined ? data.historyLimit : historyLimit); }
  catch (error) {
    if (error instanceof RouteError && error.code === 'route/invalid') fail('state/invalid', 'The snapshot historyLimit is invalid.');
    throw error;
  }

  let entrySources;
  let rawIndex;
  if (data.history === undefined) {
    entrySources = [data.route];
    rawIndex = 0;
  } else {
    if (!data.history || typeof data.history !== 'object' || Array.isArray(data.history)) fail('state/invalid', 'snapshot.history must be an object.');
    if (!Array.isArray(data.history.entries) || data.history.entries.length === 0) fail('state/invalid', 'snapshot.history.entries must be a non-empty array.');
    if (!Number.isInteger(data.history.index) || data.history.index < 0 || data.history.index >= data.history.entries.length) {
      fail('state/invalid', 'snapshot.history.index is out of range.');
    }
    entrySources = data.history.entries;
    rawIndex = data.history.index;
  }

  const normalizedEntries = entrySources.map((entry, index) => {
    try { return normalizeRouteShape(entry); }
    catch { fail('state/invalid', `snapshot.history.entries[${index}] is malformed.`); }
  });
  if (!routesEqual(normalizedEntries[rawIndex], route)) {
    fail('state/invalid', 'snapshot.history.index does not point at the active route.');
  }

  const validEntries = [];
  let nextIndex = -1;
  for (let i = 0; i < normalizedEntries.length; i++) {
    try {
      const valid = validateRoute(normalizedEntries[i], auth);
      validEntries.push(valid);
      if (i === rawIndex) nextIndex = validEntries.length - 1;
    } catch (error) {
      if (!(error instanceof RouteError)) throw error;
      // A stale/unauthorized history target is dropped; it is never silently substituted.
    }
  }
  if (nextIndex < 0) fail('state/invalid', 'The active history entry could not be restored.');

  let entries = validEntries;
  let index = nextIndex;
  if (entries.length > limit) {
    const start = Math.max(0, Math.min(index, entries.length - limit));
    entries = entries.slice(start, start + limit);
    index -= start;
  }
  const history = Object.freeze({ entries: Object.freeze(entries), index });
  return buildNavigationState(route, experiences, history, limit);
}

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

export function selectActiveExperience(state) {
  return state.route.experience;
}

export function selectExperienceLocal(state, experience) {
  if (!EXPERIENCES.includes(experience)) fail('experience/invalid', `Unknown experience "${experience}".`, { experience });
  return state.experiences[experience];
}

export function canGoBack(state) {
  return state.history.index > 0;
}

export function canGoForward(state) {
  return state.history.index < state.history.entries.length - 1;
}

export function selectHistory(state) {
  return state.history;
}

/**
 * Accessible metadata for the three primary experience tabs. Exactly one tab
 * is active and carries ariaCurrent "page"; the route is the only input.
 * Render these as links/buttons in a <nav aria-label="Primary experiences">;
 * do not also give them role="tab" (aria-current is the navigation contract).
 */
export function selectExperienceTabs(state) {
  const active = state.route.experience;
  return Object.freeze(EXPERIENCES.map((id) => {
    const meta = EXPERIENCE_META[id];
    const isActive = id === active;
    return Object.freeze({
      id,
      label: meta.label,
      accessibleLabel: meta.accessibleLabel,
      description: meta.description,
      active: isActive,
      ariaCurrent: isActive ? 'page' : null,
      view: state.experiences[id].view,
    });
  }));
}

/** Concise screen-reader description of the active route. */
export function describeRoute(route, context) {
  const normalized = normalizeRouteShape(route);
  let auth = null;
  if (context !== undefined && context !== null) {
    try { auth = toAuthorizationContext(context); }
    catch (error) { if (!(error instanceof RouteError)) throw error; }
  }
  const workspace = auth ? auth.workspaces.get(normalized.workspaceId) : null;
  const project = auth && normalized.projectId ? auth.projects.get(normalized.projectId) : null;
  const parts = [
    `${EXPERIENCE_META[normalized.experience].label} experience`,
    `panel ${normalized.view}`,
    normalized.projectId ? `project ${(project && project.name) || normalized.projectId}` : 'all projects',
    `workspace ${workspace ? workspace.name || normalized.workspaceId : normalized.workspaceId}`,
  ];
  if (normalized.conversationId) parts.push(`conversation ${normalized.conversationId}`);
  if (normalized.folderId) parts.push(`folder ${normalized.folderId}`);
  return parts.join(', ');
}

/**
 * Accessible label contract for the shell chrome. These are English defaults
 * (the UI may localize the visible text); the structural fields — exactly one
 * active tab, ariaCurrent and accessibleLabel — do not depend on viewport,
 * locale or a separately stored active flag.
 */
export function selectAccessibleLabels(state, context) {
  return Object.freeze({
    ...ACCESSIBILITY_LABELS,
    experienceTabs: selectExperienceTabs(state),
    currentLocation: describeRoute(state.route, context),
  });
}
