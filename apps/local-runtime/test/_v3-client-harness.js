// Shared VM harness for deterministic v3-client queue/goal UI tests.
// Extracted from v65-queue-goals-ui.test.js: real client source (imports
// stripped), DOM shim and mocked fetch. No server, browser, credentials or
// network are used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';

const source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const tick = async (n = 25) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function createHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  const focusedIds = [];
  let document;
  const register = (selector, el) => elements.set(selector, el);
  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetParent: null,
      firstChild: null, parentNode: null, checked: false, inert: false, selectionStart: 0, selectionEnd: 0,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { this[`attr:${name}`] = String(value); },
      getAttribute(name) { return this[`attr:${name}`] ?? null; },
      removeAttribute(name) { delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild() {}, insertBefore() {}, remove() {},
      focus() { focusedIds.push(el.id); if (document) document.activeElement = el; },
      blur() {}, click() {}, scrollIntoView() {},
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) register(`#${value}`, el); },
    });
    return el;
  }

  for (const id of ['v3-modal', 'v3-palette', 'v3-toast']) { const el = makeElement('div'); el.id = id; el.hidden = true; }
  const pageTitle = makeElement('title');
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector)) return null;
    const el = makeElement('div');
    el.id = selector.startsWith('#') ? selector.slice(1) : '';
    register(selector, el);
    return el;
  }
  const documentListeners = new Map();
  document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800 },
    body: makeElement('body'), head: makeElement('head'), title: pageTitle,
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return getOrCreate(`#${id}`); },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  loc.assign = () => {}; loc.reload = () => {};
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl(options.url || '/v3');

  const storage = new Map(Object.entries(options.storage || {}));
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };

  const model = {
    workspaces: options.workspaces ?? [{ id: 'w1', name: 'Alpha', isDefault: true, status: 'active' }],
    projects: options.projects ?? [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }],
    conversations: options.conversations ?? [{ id: 'c1', projectId: 'p1', title: 'First chat', folder: null }],
    messages: options.messages ?? [],
    runs: options.runs ?? [],
    goals: options.goals ?? [],
    postedPrompts: [], patchedPrompts: [], deletedPrompts: [], restoreCalls: [], sendNowCalls: [], steerCalls: [],
    createdGoals: [], revisedGoals: [], attached: [], detached: [], goalActions: [],
    queuePatchError: null, queueDeleteError: null, restoreError: null, sendNowErrors: {}, goalErrors: {}, steerError: null,
    nextPromptId: 1,
  };
  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  function respond(spec) {
    if (spec === undefined) return jsonResponse({ error: 'not found' }, 404);
    if (spec instanceof Error) throw spec;
    if (typeof spec === 'number') return jsonResponse({ error: `HTTP ${spec}` }, spec);
    if (spec && typeof spec === 'object' && ('httpStatus' in spec || 'body' in spec)) return jsonResponse(spec.body === undefined ? {} : spec.body, spec.httpStatus ?? 200);
    return jsonResponse(spec, 200);
  }
  const calls = [];
  const fetchCalls = [];
  const counts = () => {
    const c = { running: 0, queued: 0, waiting: 0 };
    for (const r of model.runs) if (!r.tombstoned && c[r.status] !== undefined) c[r.status] += 1;
    return c;
  };
  const visibleRuns = () => model.runs.filter((r) => !r.tombstoned);
  const findGoal = (id) => model.goals.find((g) => g.id === id) || null;
  const goalProgressPayload = (g) => ({
    goalId: g.id, state: g.state, isDone: g.state === 'completed', progress: g.progress ?? { assessing: true, percent: null },
    acceptanceCriteria: g.acceptanceCriteria ?? [], checkpoints: g.checkpoints ?? [], roundGuard: g.roundGuard ?? { maxRounds: 25, roundsUsed: 0 },
    dispatch: g.dispatch ?? { allowed: g.state === 'active', reasons: [] }, revision: g.revision ?? { number: 1 },
    proof: g.proof ?? { goalId: g.id, state: g.state, isDone: false, progress: g.progress ?? {}, criteria: [], evidence: [], verifications: [], checkpoints: [], checkpointEvents: [], approvals: [], acceptedResults: [] },
  });

  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    fetchCalls.push(raw);
    let parsedBody = null; if (typeof opts.body === 'string') { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ path: raw, method, body: parsedBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (options.onFetch) {
      const out = await options.onFetch({ pathname, method, body: parsedBody, u, model });
      if (out !== undefined) return respond(out);
    }
    if (pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: model.workspaces });
    if (pathname === '/api/v1/projects') {
      const workspaceId = u.searchParams.get('workspaceId');
      if (!workspaceId) return jsonResponse({ error: 'workspaceId required' }, 400);
      return jsonResponse({ projects: model.projects.filter((p) => p.workspaceId === workspaceId) });
    }
    if (pathname === '/api/v1/conversations') return jsonResponse({ projectId: u.searchParams.get('projectId'), conversations: model.conversations });
    if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathname)) {
      const id = decodeURIComponent(pathname.split('/')[5]);
      return jsonResponse({ messages: model.messages, conversation: model.conversations.find((c) => c.id === id) || { id } });
    }
    if (pathname === '/api/v1/permissions/status') return jsonResponse({ activeGrants: [] });
    if (pathname === '/api/v1/inbox') return jsonResponse({ counts: { open: 0 }, items: [] });
    if (pathname === '/api/v1/workforce/roles') return jsonResponse({ roles: [] });
    if (pathname === '/api/v1/models') return jsonResponse({ models: [] });
    if (pathname === '/api/v1/game-studio/games') return jsonResponse({ games: [] });
    if (pathname === '/api/v1/game-studio/engines') return jsonResponse({ engines: [] });
    if (pathname === '/api/v1/game-studio/creative-providers') return jsonResponse({ providers: [] });

    if (pathname === '/api/v1/prompts' && method === 'GET') {
      const c = counts();
      return jsonResponse({ projectId: u.searchParams.get('projectId'), runs: visibleRuns(), queued: c.queued, waiting: c.waiting, running: c.running, total: visibleRuns().length });
    }
    if (pathname === '/api/v1/prompts' && method === 'POST') {
      model.postedPrompts.push(parsedBody);
      const id = `pr_new_${model.nextPromptId++}`;
      const created = { id, promptId: id, conversationId: parsedBody.conversationId || 'c_new', projectId: parsedBody.projectId, status: parsedBody.queueOnly ? 'waiting' : 'queued' };
      return jsonResponse(created, 201);
    }
    let m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)\/queue$/);
    if (m && method === 'PATCH') {
      const id = decodeURIComponent(m[1]);
      if (model.queuePatchError) return respond(model.queuePatchError);
      model.patchedPrompts.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      const version = Number(parsedBody.expectedRevision) + 1;
      if (row) { if (parsedBody.promptText !== undefined) row.prompt_text = parsedBody.promptText; if (parsedBody.title !== undefined) row.title = parsedBody.title; row.version = version; }
      return jsonResponse({ changed: true, promptId: id, version, expectedRevision: parsedBody.expectedRevision, status: 'queued', prompt: { id, promptText: parsedBody.promptText ?? row?.prompt_text ?? '', title: parsedBody.title ?? row?.title ?? null, status: 'queued', version }, queuePosition: row?.queuePosition ?? 1, counts: counts() });
    }
    if (m && method === 'DELETE') {
      const id = decodeURIComponent(m[1]);
      if (model.queueDeleteError) return respond(model.queueDeleteError);
      model.deletedPrompts.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      if (row) { row.tombstoned = true; row.status = 'cancelled'; row.version = Number(row.version ?? 1) + 1; }
      const expiresAt = new Date(Date.now() + 60000).toISOString();
      return jsonResponse({ deleted: true, promptId: id, version: row?.version ?? 1, tombstone: { id: `qt_${id}`, expiresAt, priorStatus: 'queued' }, undoToken: `qt_${id}`, undoWindowMs: 60000, counts: counts(), remainingOrder: [] });
    }
    m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)\/queue\/restore$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      if (model.restoreError) return respond(model.restoreError);
      model.restoreCalls.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      if (row) { row.tombstoned = false; row.status = 'queued'; row.version = Number(row.version ?? 1) + 1; }
      return jsonResponse({ restored: true, promptId: id, status: 'queued', priorStatus: 'queued', version: row?.version ?? 1, held: false, blockedReasons: [], queuePosition: 1, counts: counts(), remainingOrder: [] });
    }
    m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)\/send-now$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const onBusy = parsedBody?.onBusy || 'block';
      if (model.sendNowErrors[onBusy]) return respond(model.sendNowErrors[onBusy]);
      model.sendNowCalls.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      // 'next' leaves the prompt queued; 'parallel' keeps the original queued;
      // a direct claim or a replace claim leaves the selected prompt running.
      if (row && (onBusy === 'block' || onBusy === 'replace')) row.status = 'running';
      const response = onBusy === 'next' ? { action: 'run_next_pending', accepted: true, promptId: id, status: row?.status || 'queued', queuePosition: 1, waitingFor: ['pr_running'], counts: counts() }
        : onBusy === 'parallel' ? { action: 'parallel_fork', sent: true, promptId: id, forkPromptId: 'pr_fork', fork: { id: 'pr_fork' }, originalPromptId: id, originalPromptStatus: 'queued', counts: counts(), remainingOrder: [] }
          : onBusy === 'replace' ? { action: 'replaced_and_claimed', replacedPromptId: 'pr_old', sent: true, promptId: id, status: 'running', counts: counts(), remainingOrder: [] }
            : { action: 'claimed', sent: true, promptId: id, status: 'running', leaseOwner: 'test', queuePosition: null, counts: counts(), remainingOrder: [] };
      return jsonResponse(response, onBusy === 'next' ? 202 : 200);
    }
    m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)\/steer$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      model.steerCalls.push({ id, body: parsedBody });
      if (model.steerError) return respond(model.steerError);
      const row = model.runs.find((r) => r.id === id);
      if (!row) return jsonResponse({ error: 'prompt not found in the explicit project', code: 'steer/not-found' }, 404);
      if (row.status === 'running' || row.lease_owner) return jsonResponse({ error: 'prompt was claimed/running; a running prompt is never mutated in place', code: 'steer/claimed', promptStatus: row.status }, 409);
      if (!['queued', 'waiting'].includes(row.status)) return jsonResponse({ error: `prompt in status ${row.status} cannot be steered`, code: 'steer/invalid-state', promptStatus: row.status }, 409);
      const currentRevision = Number(row.version ?? 1);
      if (Number(parsedBody?.expectedRevision) !== currentRevision) return jsonResponse({ error: `prompt changed to revision ${currentRevision}`, code: 'steer/revision-conflict', currentRevision, expectedRevision: parsedBody?.expectedRevision, promptStatus: row.status }, 409);
      const nextRevision = currentRevision + 1;
      row.version = nextRevision;
      row.prompt_text = `${row.prompt_text}\n\n[Owner steer guidance] rev ${nextRevision}\n${parsedBody.guidance}\n[/Owner steer guidance]`;
      return jsonResponse({ steered: true, promptId: id, projectId: row.projectId || 'p1', version: nextRevision, expectedRevision: currentRevision, status: row.status, dispatchBlocked: false, blockedReasons: [], guidance: { id: `stg_test_${nextRevision}`, text: parsedBody.guidance, actor: 'owner', recordedAt: new Date().toISOString(), fromRevision: currentRevision, toRevision: nextRevision, commandId: parsedBody.commandId ?? null }, prompt: { id, projectId: row.projectId || 'p1', promptText: row.prompt_text, title: row.title ?? null, status: row.status, version: nextRevision, updatedAt: new Date().toISOString() } });
    }
    m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)$/);
    if (m && method === 'GET') {
      const row = model.runs.find((r) => r.id === decodeURIComponent(m[1]));
      return row ? jsonResponse(row) : jsonResponse({ error: 'not found' }, 404);
    }

    if (pathname === '/api/v1/goals' && method === 'GET') {
      const items = model.goals.filter((g) => g.state !== 'deleted');
      return jsonResponse({ items, total: items.length });
    }
    if (pathname === '/api/v1/goals' && method === 'POST') {
      model.createdGoals.push(parsedBody);
      const criteria = (parsedBody.acceptanceCriteria || []).map((c, i) => ({ id: c.id || `crit_new_${i}`, text: c.text, weight: c.weight ?? 1, status: 'unverified' }));
      const goal = {
        id: `goal_new_${model.createdGoals.length}`, projectId: parsedBody.projectId, title: parsedBody.title, objective: parsedBody.objective,
        state: 'draft', stateLabel: 'Draft', priority: parsedBody.priority || 'normal', acceptanceCriteria: criteria,
        checkpoints: [], attachments: [], revision: { number: 1 }, roundGuard: { maxRounds: parsedBody.maxRounds || 25, roundsUsed: 0 },
        progress: { assessing: criteria.length === 0, percent: null, criteriaVerified: 0, criteriaTotal: criteria.length },
        dispatch: { allowed: false, reasons: [{ code: 'goal_not_active', message: 'goal is draft; only an active goal may dispatch', state: 'draft' }] },
      };
      model.goals.push(goal);
      return jsonResponse({ goal }, 201);
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/progress$/);
    if (m && method === 'GET') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      return jsonResponse(goalProgressPayload(g));
    }
    for (const [action, mutate] of [
      ['activate', (g) => { g.state = 'active'; g.stateLabel = 'Active'; return { goal: g, releasedPromptCount: 1 }; }],
      ['pause', (g) => { g.state = 'paused'; g.stateLabel = 'Paused'; return { goal: g, heldPromptCount: 2 }; }],
      ['resume', (g) => { g.state = 'active'; g.stateLabel = 'Active'; return { goal: g, releasedPromptCount: 1 }; }],
    ]) {
      m = pathname.match(new RegExp(`^/api/v1/goals/([^/]+)/${action}$`));
      if (m && method === 'POST') {
        const id = decodeURIComponent(m[1]);
        model.goalActions.push({ id, action, body: parsedBody });
        if (model.goalErrors[action]) return respond(model.goalErrors[action]);
        const g = findGoal(id);
        if (!g) return jsonResponse({ error: 'goal not found' }, 404);
        return jsonResponse(mutate(g));
      }
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/revise$/);
    if (m && method === 'POST') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      model.revisedGoals.push({ id: g.id, body: parsedBody });
      if (model.goalErrors.revise) return respond(model.goalErrors.revise);
      const changes = parsedBody.changes || {};
      if (changes.title) g.title = changes.title;
      if (changes.objective) g.objective = changes.objective;
      if (changes.acceptanceCriteria) g.acceptanceCriteria = changes.acceptanceCriteria.map((c, i) => ({ id: c.id || `crit_${i}`, text: c.text, weight: c.weight ?? 1, status: 'unverified' }));
      if (changes.priority) g.priority = changes.priority;
      if (changes.maxRounds) g.roundGuard = { ...(g.roundGuard || { roundsUsed: 0 }), maxRounds: changes.maxRounds };
      if ('deadlineAt' in changes) g.deadlineAt = changes.deadlineAt;
      g.revision = { number: Number(g.revision?.number ?? 1) + 1 };
      return jsonResponse({ goal: g });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/attach$/);
    if (m && method === 'POST') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      model.attached.push({ id: g.id, body: parsedBody });
      g.attachments = g.attachments || [];
      if (parsedBody.conversationId) g.attachments.push({ id: `gatt_${g.attachments.length + 1}`, conversationId: parsedBody.conversationId, promptRunId: null });
      if (parsedBody.promptRunId) g.attachments.push({ id: `gatt_${g.attachments.length + 1}`, conversationId: null, promptRunId: parsedBody.promptRunId });
      return jsonResponse({ attachment: { id: 'gatt_new' }, duplicate: false, heldPromptIds: [], goal: g }, 201);
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/detach$/);
    if (m && method === 'POST') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      model.detached.push({ id: g.id, body: parsedBody });
      g.attachments = (g.attachments || []).filter((a) => !(parsedBody.promptRunId && a.promptRunId === parsedBody.promptRunId) && !(parsedBody.conversationId && a.conversationId === parsedBody.conversationId));
      return jsonResponse({ detached: [{}], releasedPromptCount: 0, goal: g });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (method === 'DELETE') {
        const g = findGoal(id);
        if (!g) return jsonResponse({ error: 'goal not found' }, 404);
        model.goalActions.push({ id, action: 'delete', body: parsedBody });
        g.state = 'deleted'; g.stateLabel = 'Deleted';
        return jsonResponse({ goal: g });
      }
      if (method === 'GET') {
        const g = findGoal(id);
        return g ? jsonResponse({ goal: g }) : jsonResponse({ error: 'goal not found' }, 404);
      }
    }
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const timers = new Map(); let timerId = 0;
  const context = vm.createContext({
    ...routeModel, console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) } }, FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout(fn, ms) { timerId += 1; timers.set(timerId, { fn, ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = source.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = source.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exportNames = [
    'state', 'init', 'bootNavigation', 'ensureShellNavigation', 'ensureQueueUi', 'ensureComposerGoalButton', 'bindStatic',
    'renderQueueUi', 'queueTrayHtml', 'queueCountsText', 'queueOrderedItems', 'loadQueueTray', 'loadGoals', 'refreshQueueContext',
    'resetWorkspaceMemory', 'handleViewClick', 'handleGoalActionClick', 'handleModalGoalClick', 'handleQueueUiClick',
    'beginQueueEdit', 'saveQueueEdit', 'submitQueueFallback', 'applyQueueMarkdown', 'deleteQueuePrompt', 'undoQueueDelete',
    'queueSendNow', 'openQueueSendNowBusyModal', 'openQueueReplaceConfirmModal', 'openGoalPickerModal', 'chooseGoalForNextPrompt',
    'queueRowSteerable', 'queueSteerModalHtml', 'openQueueSteerModal', 'confirmQueueSteer', 'reloadQueueSteerAfterConflict', 'closeModal',
    'attachGoalToConversation', 'attachGoalToPrompt', 'detachGoal', 'goalAction', 'openGoalDetailModal', 'openGoalProgressModal',
    'openGoalEditModal', 'saveGoalEdit', 'openGoalCreateModal', 'createGoalFromModal', 'deleteGoal', 'sendPrompt', 'renderChat',
    'renderMessage', 'openConversationMenuForPrompt', 'conversationGoals', 'goalsForMessage', 'selectedGoal', 'applyRouteChange',
    'queueRowHtml', 'queueRowDetailHtml', 'goalProgressHtml', 'goalProgressDetailsHtml', 'goalMeasuredPercent', 'goalPercentText',
    'goalSelectableForPrompt', 'goalSelectionBlockedText', 'queueOwnerLabel', 'goalOwnerLabel',
    'conversationGoalHeaderHtml', 'composerGoalStripHtml', 'navigateAction', 'setView',
  ];
  const script = `${source.slice(start, stop)}\n;globalThis.__q = { ${exportNames.join(', ')}, getNav: () => nav, getNavContext: () => navContext }; globalThis.__setState = (key, value) => { state[key] = value; };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__q;
  api.ensureShellNavigation();
  api.ensureQueueUi();
  api.ensureComposerGoalButton();
  api.bindStatic();
  return { context, api, elements, document, loc, setUrl, storage, localStorage, historyCalls, fetchCalls, calls, windowListeners, model, timers, focusedIds, getElement: (sel) => elements.get(sel), setState: (key, value) => context.__setState(key, value) };
}

const CHAT_URL = '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1';
async function bootChat(h, url = CHAT_URL) {
  h.setUrl(url);
  const booted = await h.api.bootNavigation();
  await tick(45);
  assert.equal(booted, true, 'route booted');
}
function queueRow(id, status, extra = {}) {
  return { id, status, title: `Title ${id}`, prompt_text: `Prompt body ${id}`, version: 2, queuePosition: null, mode: 'execute', permission_mode: 'auto', requested_model_id: 'model-local-1', capacity_json: '{}', attachments: [], goals: [], blockedReasons: [], conversation_id: 'c1', created_at: '2026-12-21T10:00:00.000Z', ...extra };
}
function goalFixture(id, extra = {}) {
  return {
    id, title: `Goal ${id}`, objective: `Objective ${id}`, state: 'active', stateLabel: 'Active', priority: 'normal',
    acceptanceCriteria: [{ id: `crit_${id}`, text: 'Tests pass', weight: 1, status: 'unverified' }],
    checkpoints: [], attachments: [], progress: { assessing: false, percent: 50, criteriaVerified: 1, criteriaTotal: 2 },
    dispatch: { allowed: true, reasons: [] }, roundGuard: { maxRounds: 25, roundsUsed: 1 }, revision: { number: 2 },
    ...extra,
  };
}

export { createHarness, bootChat, queueRow, goalFixture, tick, CHAT_URL };
