// V7-A1-06 — unified workspace tree: authenticated HTTP routes over the merged
// WorkspaceTreeStore plus the two browser modules the /v3 client imports.
//
// This module owns NO tree logic of its own: it parses an explicit JSON body,
// resolves the actor from the verified session (never from the request body,
// query string or headers), calls one WorkspaceTreeStore method and returns
// its result + a fresh snapshot for the acting window. Every authorization
// decision stays in the store: fresh DB membership per actor, owner-scoped
// overlay, foreign workspaces/items indistinguishable from missing (404).
//
// Routes:
//   GET  /api/v1/workspace-tree                 readTree snapshot (?windowId=)
//   GET  /api/v1/workspace-tree/trash           listTrash (reversible tombstones)
//   POST /api/v1/workspace-tree/preview         previewImpact
//   POST /api/v1/workspace-tree/create-folder   createFolder
//   POST /api/v1/workspace-tree/create-chat     createChat
//   POST /api/v1/workspace-tree/rename          rename
//   POST /api/v1/workspace-tree/appearance      setAppearance
//   POST /api/v1/workspace-tree/favorite        setFavorite
//   POST /api/v1/workspace-tree/pin             setPinned
//   POST /api/v1/workspace-tree/move            move
//   POST /api/v1/workspace-tree/archive         archive
//   POST /api/v1/workspace-tree/restore         restore
//   POST /api/v1/workspace-tree/trash           trash
//   POST /api/v1/workspace-tree/undo-trash      undoTrash
//   POST /api/v1/workspace-tree/window-state    saveWindowState
//   POST /api/v1/workspace-tree/enabled-modes   setEnabledModes
//   POST /api/v1/workspace-tree/reopen          reopen
//
// No query parameter selects an actor, workspace or item. The only query
// input read is the GET snapshot's `windowId` (a per-pane state namespace,
// not an authorization input), which is shape-validated.

import { readFileSync } from 'node:fs';
import { WorkspaceTreeStore, WorkspaceTreeStoreError } from './workspaceTreeStore.js';
import { WorkspaceTreeModelError } from './workspaceTree.js';

export const V7_WORKSPACE_TREE_PREFIX = '/api/v1/workspace-tree';
export const V7_WORKSPACE_TREE_PATHS = Object.freeze({
  snapshot: `${V7_WORKSPACE_TREE_PREFIX}`,
  trashList: `${V7_WORKSPACE_TREE_PREFIX}/trash`,
  preview: `${V7_WORKSPACE_TREE_PREFIX}/preview`,
  createFolder: `${V7_WORKSPACE_TREE_PREFIX}/create-folder`,
  createChat: `${V7_WORKSPACE_TREE_PREFIX}/create-chat`,
  rename: `${V7_WORKSPACE_TREE_PREFIX}/rename`,
  appearance: `${V7_WORKSPACE_TREE_PREFIX}/appearance`,
  favorite: `${V7_WORKSPACE_TREE_PREFIX}/favorite`,
  pin: `${V7_WORKSPACE_TREE_PREFIX}/pin`,
  move: `${V7_WORKSPACE_TREE_PREFIX}/move`,
  archive: `${V7_WORKSPACE_TREE_PREFIX}/archive`,
  restore: `${V7_WORKSPACE_TREE_PREFIX}/restore`,
  trash: `${V7_WORKSPACE_TREE_PREFIX}/trash`,
  undoTrash: `${V7_WORKSPACE_TREE_PREFIX}/undo-trash`,
  windowState: `${V7_WORKSPACE_TREE_PREFIX}/window-state`,
  enabledModes: `${V7_WORKSPACE_TREE_PREFIX}/enabled-modes`,
  reopen: `${V7_WORKSPACE_TREE_PREFIX}/reopen`,
});

export const V7_WORKSPACE_TREE_STATIC_PATHS = Object.freeze({
  model: '/v3/workspaceTree.js',
  ui: '/v3/workspaceTreeUi.js',
});

const TREE_MODEL_SOURCE = readFileSync(new URL('./workspaceTree.js', import.meta.url), 'utf8');
const TREE_UI_SOURCE = readFileSync(new URL('./workspaceTreeUi.js', import.meta.url), 'utf8');
const MODULE_HEADERS = Object.freeze({
  'content-type': 'text/javascript; charset=utf-8',
  'cache-control': 'no-cache',
});

export const V7_WORKSPACE_TREE_LIMITS = Object.freeze([
  'The actor is the verified session principal (legacy local mode: the bootstrap owner). It is never read from the body, query string or headers.',
  'Every read and write is authorized by WorkspaceTreeStore against fresh DB membership and the owner-scoped overlay: foreign workspaces/items answer 404 like a missing one.',
  'The GET snapshot accepts only windowId as a query input; all mutation input comes from the JSON body and unknown fields are dropped.',
  'Impact acknowledgement is enforced by the store: archive/trash/cross-scope move require the preview token for the current revision and an explicit activeWork {decision:"keep"} when active work exists.',
  'No route starts, resumes or stops work. Restore only clears the archive marker.',
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const WINDOW_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

const fail = (code, message, status = 400, details = {}) => ({
  status, body: { ok: false, error: message, code, ...(Object.keys(details).length ? { details } : {}) },
});

/** Shape-validate the per-pane state namespace. Never used for authorization. */
export function normalizeWorkspaceTreeWindowId(value, fallback = 'main') {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return WINDOW_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Read the actor id from the verified session context only. */
export function resolveWorkspaceTreeActor(authContext, fallbackOwnerUserId) {
  const fromPrincipal = authContext && authContext.principal ? authContext.principal.userId : null;
  if (typeof fromPrincipal === 'string' && fromPrincipal.trim()) return fromPrincipal.trim();
  if (typeof fallbackOwnerUserId === 'string' && fallbackOwnerUserId.trim()) return fallbackOwnerUserId.trim();
  return null;
}

/** Rebuild the window-state patch from explicit allow-listed fields only. */
function cleanWindowPatch(raw) {
  if (!isRecord(raw)) return null;
  const patch = {};
  if ('mode' in raw) patch.mode = raw.mode;
  if ('view' in raw) patch.view = raw.view;
  if ('searchQuery' in raw) patch.searchQuery = raw.searchQuery;
  if ('workspaceId' in raw) patch.workspaceId = raw.workspaceId;
  if ('selection' in raw) patch.selection = isRecord(raw.selection) ? { selectedId: raw.selection.selectedId ?? null } : raw.selection;
  if ('expandedIds' in raw) patch.expandedIds = raw.expandedIds;
  if ('preferences' in raw) patch.preferences = raw.preferences;
  return patch;
}

function cleanActiveWork(value) {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) return value;
  const decision = typeof value.decision === 'string' ? value.decision.trim().toLowerCase() : value.decision;
  return { decision };
}

function pickRevision(body, required = true) {
  const value = body.expectedRevision;
  if (value === undefined || value === null) {
    return required ? { error: fail('workspace-tree/invalid-input', 'expectedRevision (integer) is required', 400, { field: 'expectedRevision' }) } : { value: undefined };
  }
  if (!Number.isInteger(value) || value < 0) {
    return { error: fail('workspace-tree/invalid-input', 'expectedRevision must be a non-negative integer', 400, { field: 'expectedRevision' }) };
  }
  return { value };
}

function stringField(body, field) {
  return typeof body[field] === 'string' ? body[field] : undefined;
}

/**
 * Execute one operation against the store. Pure of HTTP: returns
 * `{ status, body }`. `actorId` MUST come from the verified session.
 */
export function executeV7WorkspaceTreeOperation(store, input = {}) {
  const operation = input.operation;
  const actorId = input.actorId;
  if (typeof actorId !== 'string' || !actorId.trim()) {
    return fail('workspace-tree/actor-required', 'an authenticated actor is required', 403);
  }
  const body = input.body === undefined || input.body === null ? {} : input.body;
  if (!isRecord(body)) return fail('workspace-tree/invalid-body', 'request body must be a JSON object', 400);
  const query = isRecord(input.query) ? input.query : {};
  const requestedWindowId = operation === 'snapshot' ? query.windowId : body.windowId;
  const windowId = normalizeWorkspaceTreeWindowId(requestedWindowId);
  if (windowId === null) {
    return fail('workspace-tree/invalid-window', 'windowId must be 1-64 characters of [A-Za-z0-9._:-]', 400, { field: 'windowId' });
  }

  try {
    let result;
    switch (operation) {
      case 'snapshot':
        return { status: 200, body: { ok: true, operation, snapshot: store.readTree({ actorId, windowId }) } };
      case 'trashList':
        return { status: 200, body: { ok: true, operation, trash: store.listTrash({ actorId }) } };
      case 'preview': {
        const revision = pickRevision(body, false);
        if (revision.error) return revision.error;
        const preview = store.previewImpact({
          actorId,
          workspaceId: stringField(body, 'workspaceId'),
          key: stringField(body, 'key'),
          action: stringField(body, 'action') ?? 'archive',
          targetWorkspaceId: stringField(body, 'targetWorkspaceId') ?? null,
        });
        return { status: 200, body: { ok: true, operation, preview } };
      }
      case 'createFolder': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.createFolder({
          actorId, workspaceId: stringField(body, 'workspaceId'), name: stringField(body, 'name'),
          parentId: stringField(body, 'parentId'), icon: body.icon ?? null, accent: body.accent ?? null,
          expectedRevision: revision.value,
        });
        break;
      }
      case 'createChat': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.createChat({
          actorId, workspaceId: stringField(body, 'workspaceId'), title: body.title,
          parentId: stringField(body, 'parentId'), projectId: stringField(body, 'projectId'),
          expectedRevision: revision.value,
        });
        break;
      }
      case 'rename': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.rename({ actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'), name: body.name, expectedRevision: revision.value });
        break;
      }
      case 'appearance': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.setAppearance({
          actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'),
          icon: body.icon ?? null, accent: body.accent ?? null, expectedRevision: revision.value,
        });
        break;
      }
      case 'favorite': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.setFavorite({ actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'), favorite: body.favorite !== false, expectedRevision: revision.value });
        break;
      }
      case 'pin': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.setPinned({ actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'), pinned: body.pinned !== false, expectedRevision: revision.value });
        break;
      }
      case 'move': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.move({
          actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'),
          targetParentId: stringField(body, 'targetParentId'),
          targetIndex: Number.isInteger(body.targetIndex) ? body.targetIndex : undefined,
          targetWorkspaceId: stringField(body, 'targetWorkspaceId'),
          impactToken: stringField(body, 'impactToken'),
          activeWork: cleanActiveWork(body.activeWork),
          expectedRevision: revision.value,
        });
        break;
      }
      case 'archive': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.archive({
          actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'),
          impactToken: stringField(body, 'impactToken'), activeWork: cleanActiveWork(body.activeWork),
          expectedRevision: revision.value,
        });
        break;
      }
      case 'restore': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.restore({ actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'), expectedRevision: revision.value });
        break;
      }
      case 'trash': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.trash({
          actorId, workspaceId: stringField(body, 'workspaceId'), key: stringField(body, 'key'),
          impactToken: stringField(body, 'impactToken'), activeWork: cleanActiveWork(body.activeWork),
          expectedRevision: revision.value,
        });
        break;
      }
      case 'undoTrash': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.undoTrash({ actorId, token: stringField(body, 'token'), expectedRevision: revision.value });
        break;
      }
      case 'windowState': {
        const revision = pickRevision(body, false);
        if (revision.error) return revision.error;
        const patch = cleanWindowPatch(body.patch);
        if (patch === null) return fail('workspace-tree/invalid-input', 'patch object is required', 400, { field: 'patch' });
        if (body.windowId === undefined || body.windowId === null || body.windowId === '') {
          return fail('workspace-tree/invalid-window', 'windowId is required', 400, { field: 'windowId' });
        }
        result = store.saveWindowState({ actorId, windowId, patch, ...(revision.value !== undefined ? { expectedRevision: revision.value } : {}) });
        break;
      }
      case 'enabledModes': {
        const revision = pickRevision(body, true);
        if (revision.error) return revision.error;
        result = store.setEnabledModes({ actorId, enabledModes: body.enabledModes, expectedRevision: revision.value });
        break;
      }
      case 'reopen': {
        const revision = pickRevision(body);
        if (revision.error) return revision.error;
        result = store.reopen({ actorId, windowId, key: stringField(body, 'key'), expectedRevision: revision.value });
        break;
      }
      default:
        return fail('workspace-tree/unknown-operation', 'unknown workspace tree operation', 404);
    }
    return {
      status: 200,
      body: { ok: true, operation, result, snapshot: store.readTree({ actorId, windowId }) },
    };
  } catch (error) {
    if (error instanceof WorkspaceTreeStoreError) {
      return {
        status: error.status || 400,
        body: { ok: false, error: error.message, code: error.code, ...(error.details && Object.keys(error.details).length ? { details: error.details } : {}) },
      };
    }
    if (error instanceof WorkspaceTreeModelError) {
      return {
        status: error.status || 400,
        body: { ok: false, error: error.message, code: error.code, ...(error.details && Object.keys(error.details).length ? { details: error.details } : {}) },
      };
    }
    return { status: 500, body: { ok: false, error: 'workspace tree request failed', code: 'workspace-tree/internal-error' } };
  }
}

const OPERATION_BY_PATH = Object.freeze({
  [V7_WORKSPACE_TREE_PATHS.snapshot]: 'snapshot',
  [V7_WORKSPACE_TREE_PATHS.trashList]: 'trashList',
  [V7_WORKSPACE_TREE_PATHS.preview]: 'preview',
  [V7_WORKSPACE_TREE_PATHS.createFolder]: 'createFolder',
  [V7_WORKSPACE_TREE_PATHS.createChat]: 'createChat',
  [V7_WORKSPACE_TREE_PATHS.rename]: 'rename',
  [V7_WORKSPACE_TREE_PATHS.appearance]: 'appearance',
  [V7_WORKSPACE_TREE_PATHS.favorite]: 'favorite',
  [V7_WORKSPACE_TREE_PATHS.pin]: 'pin',
  [V7_WORKSPACE_TREE_PATHS.move]: 'move',
  [V7_WORKSPACE_TREE_PATHS.archive]: 'archive',
  [V7_WORKSPACE_TREE_PATHS.restore]: 'restore',
  [V7_WORKSPACE_TREE_PATHS.trash]: 'trash',
  [V7_WORKSPACE_TREE_PATHS.undoTrash]: 'undoTrash',
  [V7_WORKSPACE_TREE_PATHS.windowState]: 'windowState',
  [V7_WORKSPACE_TREE_PATHS.enabledModes]: 'enabledModes',
  [V7_WORKSPACE_TREE_PATHS.reopen]: 'reopen',
});

// `/trash` is GET (list) and POST (create tombstone) on the same path.
export const V7_WORKSPACE_TREE_METHODS = Object.freeze({
  snapshot: Object.freeze(['GET']),
  trashList: Object.freeze(['GET']),
  trash: Object.freeze(['POST']),
  preview: Object.freeze(['POST']), createFolder: Object.freeze(['POST']), createChat: Object.freeze(['POST']),
  rename: Object.freeze(['POST']), appearance: Object.freeze(['POST']), favorite: Object.freeze(['POST']),
  pin: Object.freeze(['POST']), move: Object.freeze(['POST']), archive: Object.freeze(['POST']),
  restore: Object.freeze(['POST']), undoTrash: Object.freeze(['POST']), windowState: Object.freeze(['POST']),
  enabledModes: Object.freeze(['POST']), reopen: Object.freeze(['POST']),
});

const readJsonBody = async (c) => {
  const raw = await c.req.text().catch(() => '');
  if (!raw || !raw.trim()) return { body: {}, valid: true };
  try {
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? { body: parsed, valid: true } : { body: null, valid: false };
  } catch {
    return { body: null, valid: false };
  }
};

/**
 * Register the API + the two /v3 browser modules. Returns the store + handler
 * for tests/integration. Registration touches only app.all / app.get.
 */
export function registerV7WorkspaceTreeRoutes(app, deps = {}) {
  if (!app || typeof app.all !== 'function' || typeof app.get !== 'function') {
    throw new TypeError('registerV7WorkspaceTreeRoutes requires an app with all() and get()');
  }
  if (!isRecord(deps)) throw new TypeError('registerV7WorkspaceTreeRoutes requires an options object');
  const store = deps.store ?? new WorkspaceTreeStore(deps.db, typeof deps.now === 'function' ? { now: deps.now } : {});
  if (!store || typeof store.readTree !== 'function') throw new TypeError('registerV7WorkspaceTreeRoutes requires a WorkspaceTreeStore');
  const ownerUserId = typeof deps.ownerUserId === 'string' ? deps.ownerUserId : null;

  const run = async (c, operation) => {
    const method = String(c.req.method ?? '').toUpperCase();
    const allowed = V7_WORKSPACE_TREE_METHODS[operation] ?? ['GET'];
    c.header('cache-control', 'no-store');
    if (!allowed.includes(method)) {
      c.header('allow', allowed.join(', '));
      return c.json({ ok: false, error: 'method not allowed', code: 'workspace-tree/method-not-allowed' }, 405);
    }
    let body = {};
    if (method === 'POST') {
      const parsed = await readJsonBody(c);
      if (!parsed.valid) return c.json({ ok: false, error: 'request body must be a JSON object', code: 'workspace-tree/invalid-body' }, 400);
      body = parsed.body;
    }
    const authContext = typeof c.get === 'function' ? (c.get('authContext') ?? null) : null;
    const actorId = resolveWorkspaceTreeActor(authContext, ownerUserId);
    const query = operation === 'snapshot' ? { windowId: c.req.query('windowId') } : {};
    const outcome = executeV7WorkspaceTreeOperation(store, { operation, actorId, body, query });
    return c.json(outcome.body, outcome.status);
  };

  for (const [path, operation] of Object.entries(OPERATION_BY_PATH)) {
    if (path === V7_WORKSPACE_TREE_PATHS.trash) continue; // GET + POST below
    app.all(path, (c) => run(c, operation));
  }
  app.all(V7_WORKSPACE_TREE_PATHS.trash, (c) => {
    const method = String(c.req.method ?? '').toUpperCase();
    return run(c, method === 'GET' ? 'trashList' : 'trash');
  });

  app.get(V7_WORKSPACE_TREE_STATIC_PATHS.model, (c) => c.body(TREE_MODEL_SOURCE, 200, MODULE_HEADERS));
  app.get(V7_WORKSPACE_TREE_STATIC_PATHS.ui, (c) => c.body(TREE_UI_SOURCE, 200, MODULE_HEADERS));

  return { store, execute: (input) => executeV7WorkspaceTreeOperation(store, input) };
}
