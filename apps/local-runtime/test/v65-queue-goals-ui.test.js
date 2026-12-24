// V6.5 §3/§4 queue tray + Goal UI (w52) — static wiring checks + a DOM-shim VM
// of the real v3-client.js source with mocked fetch.
//
// The VM loads the real browser client source (imports stripped) and drives
// the real queue edit/delete/Undo/send-now and Goal picker/detail/lifecycle
// code paths against mocked runtime responses. No live server is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';

const source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

function sliceBetween(start, end) {
  const a = source.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return source.slice(a, b);
}
function count(haystack, needle) { return haystack.split(needle).length - 1; }
const tick = async (n = 25) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, tries = 120) {
  for (let i = 0; i < tries; i += 1) { if (predicate()) return true; await new Promise((resolve) => setTimeout(resolve, 5)); }
  return predicate();
}

// ---------------------------------------------------------------------------
// Static wiring assertions
// ---------------------------------------------------------------------------
test('V6.5 queue UI: tray mounts above the composer, shows live counts and hides with no work', () => {
  const ensure = sliceBetween('function ensureQueueUi()', 'function ensureComposerGoalButton()');
  assert.ok(ensure.includes("box.id = 'v3-queue-ui'"), 'injected queue container has a stable id');
  assert.ok(ensure.includes("wrap.querySelector('.composer')"), 'anchor is the existing composer inside #v3-composer-wrap');
  assert.ok(ensure.includes('wrap.insertBefore(box, composer)'), 'tray is inserted immediately above the composer');
  assert.ok(source.includes('ensureQueueUi();'), 'queue UI is ensured during init/boot');
  const init = sliceBetween('async function init() {', 'init().catch(');
  assert.ok(init.indexOf('ensureQueueUi();') >= 0 && init.indexOf('ensureQueueUi();') < init.indexOf('bindStatic();'), 'queue UI is created before static binding');
  assert.ok(init.includes('ensureComposerGoalButton();'), 'first-class Goal control is created beside the composer');

  const counts = sliceBetween('function queueCountsText(counts)', 'function queueTitle(row)');
  assert.ok(counts.includes('`${running} running`') && counts.includes('`${queued + waiting} queued`'), "'1 running · 2 queued' count format");
  assert.ok(counts.includes("parts.join(' · ')"), 'counts are joined with a middle dot');
  const tray = sliceBetween('function queueTrayHtml()', 'function renderQueueUi()');
  assert.ok(tray.includes('if (!hasContent) return \'\';'), 'the tray renders nothing (hidden) when there is no work');
  assert.ok(tray.includes('class="queue-tray-counts" role="status" aria-live="polite"'), 'counts are a polite live region');
  assert.ok(tray.includes('data-queue-toggle aria-expanded="'), 'tray disclosure exposes aria-expanded');
  assert.ok(tray.includes('aria-controls="v3-queue-rows"'), 'tray disclosure controls the row list');
  const render = sliceBetween('function renderQueueUi()', '// --- Data loading: queue + goals');
  assert.ok(render.includes("if (!authContentAllowed()) { box.innerHTML = ''; box.hidden = true; return; }"), 'blocked/locked accounts never see queue or goal data');
  assert.ok(render.includes('box.hidden = html.length === 0;'), 'empty queue + empty goal strip hides the whole block');

  const row = sliceBetween('function queueRowHtml(row, index)', 'function queueUndoHtml()');
  assert.ok(row.includes('queueStatusBadge(row.status)'), 'queue status is rendered as text + shape');
  assert.ok(row.includes('data-queue-expand="${esc(row.id)}" aria-expanded='), 'each row is expandable with aria-expanded');
  assert.ok(row.includes('aria-controls="queue-detail-${esc(row.id)}"'), 'row disclosure is associated with its detail');
  assert.ok(row.includes('data-queue-edit="${esc(row.id)}"'), 'direct Edit control');
  assert.ok(row.includes('data-queue-send-now="${esc(row.id)}"'), 'direct Send now control');
  assert.ok(row.includes('data-queue-delete="${esc(row.id)}"'), 'direct Delete control');
  assert.ok(row.includes("const canMutate = row.status !== 'running';"), 'a running prompt is never offered in-place mutation');
  assert.ok(row.includes("' disabled'"), 'non-mutatable rows disable the controls');
  const detail = sliceBetween('function queueRowDetailHtml(row)', 'function queueRowHtml(row, index)');
  for (const fact of ['Attachments', 'Goal', 'Model', 'Mode', 'Revision', 'Blocking reasons']) assert.ok(detail.includes(fact), `row detail shows ${fact}`);
  assert.ok(detail.includes('queueReasonsHtml(blockers'), 'precise runtime blocking reasons are shown in the row detail');
  const ordered = sliceBetween('function queueOrderedItems()', 'const QUEUE_STATUS_CATEGORY');
  assert.ok(ordered.includes("const rank = { running: 0, queued: 1, waiting: 1 };"), 'running first, then queue order');
  assert.ok(ordered.includes('queuePosition'), 'queue position from the API drives row order');

  // Composer is shared by Chat / Code / Game Studio and the tray polls live.
  const route = sliceBetween('async function applyRouteChange(previous, next)', '// One dispatch path for sidebar');
  assert.ok(route.includes("if (EXPERIENCE_IDS.includes(view)) await refreshQueueContext();"), 'tray refreshes for all three experiences');
  const poll = sliceBetween('function scheduleQueuePoll()', 'async function loadGoals(');
  assert.ok(poll.includes('}, active ? 1800 : 7000);'), 'live polling: fast while work is active, slower when idle');
  assert.ok(source.includes('await refreshQueueContext();'), 'route change refreshes queue and goals');
});

test('V6.5 queue UI: inline Markdown edit, revision conflicts, claimed fallback, delete confirm/Undo and send-now strategies', () => {
  assert.ok(source.includes('expectedRevision: edit.revision'), 'edit sends the optimistic revision');
  assert.ok(source.includes('promptText: edit.text'), 'edit sends the full structural Markdown text');
  assert.ok(source.includes("title: String(edit.title || '').trim() || null"), 'edit also updates the title');
  assert.ok(source.includes('data-queue-md="bold"') || source.includes("['bold', 'B', 'Bold']"), 'Markdown toolbar has bold');
  for (const cmd of ["'italic'", "'heading'", "'bullet'", "'number'", "'code'", "'codeblock'", "'quote'"]) assert.ok(source.includes(cmd), `Markdown formatting command ${cmd}`);
  assert.ok(source.includes('id="queue-edit-text"') && source.includes('aria-label="Prompt text in Markdown"'), 'structural Markdown textarea is labelled');
  assert.ok(source.includes('data-queue-edit-save=') && source.includes('data-queue-edit-cancel'), 'Save and Cancel controls');
  assert.ok(source.includes("data.code === 'queue/revision-conflict'"), '409 revision conflict is handled explicitly');
  assert.ok(source.includes('edit.revision = current'), 'conflict adopts the runtime current revision without overwriting');
  assert.ok(source.includes('Nothing was overwritten.'), 'conflict copy is explicit');
  assert.ok(source.includes('edit.fallback = { code: data.code, message: error.message }'), 'claimed/other 409 stores a follow-up/duplicate fallback');
  assert.ok(source.includes('data-queue-followup') && source.includes('data-queue-duplicate'), 'fallback offers follow-up and queued duplicate');
  assert.ok(source.includes("queueOnly: kind === 'duplicate'"), 'duplicate creates queued work');
  const fallbackBlock = sliceBetween('async function submitQueueFallback(kind)', '// --- Queue delete + Undo');
  assert.ok(fallbackBlock.includes('// No goalId here on purpose'), 'fallback never carries a Goal over silently');
  assert.ok(!fallbackBlock.includes('goalId:'), 'fallback payload has no goalId field');

  const del = sliceBetween('function openQueueDeleteModal(id)', 'async function undoQueueDelete()');
  assert.ok(del.includes('Delete this queued prompt?'), 'delete has an explicit confirm dialog');
  assert.ok(del.includes('commandId: queueCommandId()'), 'delete sends an idempotent commandId');
  assert.ok(del.includes('state.queueUndo = {'), 'successful delete keeps an Undo record');
  assert.ok(source.includes('data-queue-undo') && source.includes('queue/restore'), 'Undo posts to the restore route');
  assert.ok(source.includes("error?.status === 410 || code === 'queue/undo-expired'"), 'expired Undo is reported honestly');
  assert.ok(source.includes('Removed from the queue. Undo is available below.'), 'undo strip copy');

  assert.ok(source.includes("code === 'queue/lane-busy'"), 'busy lane is handled separately');
  assert.ok(source.includes("data-queue-send-strategy=\"next\"") && source.includes("data-queue-send-strategy=\"parallel\"") && source.includes("data-queue-send-strategy=\"replace\""), 'Run next, parallel fork and stop-current options');
  assert.ok(source.includes('<strong>Run next</strong>') && source.includes('<strong>Parallel fork</strong>') && source.includes('Stop current &amp; send now'), 'busy lane options are labelled');
  assert.ok(source.includes('function openQueueReplaceConfirmModal(id)'), 'replace requires a separate confirmation');
  assert.ok(source.includes('Stop the running prompt and send this one?'), 'replace confirm copy names the consequence');
  assert.ok(source.includes("if (code === 'queue/blocked')"), 'precise blocked reasons are opened from the API response');
  assert.ok(source.includes('data.reasons || []'), 'reasons come from the runtime response, not invented');
  assert.ok(!/reason\s*=\s*['"]blocked/.test(source.slice(source.indexOf('async function queueSendNow'), source.indexOf('async function openGoalPickerModal'))), 'send-now does not fabricate a blocked reason');
  assert.ok(source.includes('function queueReasonsHtml(reasons'), 'shared reason list renderer');
});

test('V6.5 Goal UI: first-class Goal affordances call the existing Goals routes and never carry a Goal silently', () => {
  for (const route of ['/api/v1/goals', '/attach', '/detach', '/pause', '/resume', '/activate', '/revise', '/progress', '/delete']) assert.ok(source.includes(route), `Goals route wired: ${route}`);
  assert.ok(source.includes('/api/v1/goals/${encodeURIComponent(id)}/pause') && source.includes('/api/v1/goals/${encodeURIComponent(id)}/resume'), 'pause/resume endpoints');
  assert.ok(source.includes("method: 'DELETE'"), 'goal delete uses DELETE /api/v1/goals/:id');
  assert.ok(source.includes('/queue/restore') && source.includes('/send-now'), 'queue routes present');

  assert.ok(source.includes("goalId: selectedGoal()?.id || null,"), 'prompt creation sends the explicitly selected goalId');
  assert.ok(source.includes('state.goalSelectionId = null;'), 'goal selection is cleared after sending and on route change');
  assert.ok(source.includes('This prompt only — not carried over.'), 'composer strip states the choice is not carried over');
  assert.ok(!source.includes('shall.v3.goal'), 'no Goal selection is persisted to localStorage');
  assert.ok(!/state\.goalSelectionId\s*=\s*(localStorage|saved|readStored)/.test(source), 'Goal choice is never restored from storage');

  assert.ok(source.includes("data-goal-pick=\"next\"") && source.includes("data-goal-pick=\"conversation\"") && source.includes("data-goal-pick=\"prompt\""), 'Goal pickers for next prompt, conversation and prompt');
  assert.ok(source.includes('Choose or change goal') && source.includes('Set a goal for the next prompt'), 'Goal button aria labels');
  assert.ok(source.includes('Goal for the next prompt') && source.includes('Goal for this conversation'), 'picker headings');
  assert.ok(source.includes('Use for next prompt') && source.includes('Attach to this conversation') && source.includes('Attach to this prompt'), 'picker actions');
  assert.ok(source.includes('Conversation goal') && source.includes('Next prompt goal'), 'compact goal strip labels');
  for (const label of ['Pause goal', 'Resume goal', 'Activate goal', 'Edit goal', 'Delete goal', 'View progress &amp; proof', 'Detach from this conversation']) assert.ok(source.includes(label), `Goal detail offers ${label}`);
  assert.ok(source.includes('data-goal-edit=') && source.includes('data-goal-progress=') && source.includes('data-goal-delete=') && source.includes('data-goal-detach-conversation='), 'edit / progress+proof / delete / detach controls');
  assert.ok(source.includes('goalCriterionListHtml') && source.includes('goalProofSectionHtml'), 'progress + proof trail renderers');
  assert.ok(source.includes('New goal') && source.includes('Create draft goal'), 'new Goal dialog');
  assert.ok(source.includes('Save new revision'), 'Goal edit creates a new revision');
  assert.ok(source.includes('expectedRevision: Number(g.revision?.number ?? 1)'), 'Goal revision conflict protection');
  assert.ok(source.includes('goals/conflict'), 'Goal conflict is surfaced');
  assert.ok(source.includes('Conversation goal') && source.includes("role=\"group\" aria-label=\"Conversation goal\""), 'conversation header Goal affordance is a labelled group');
  assert.ok(source.includes('prompt-goal-chip') && source.includes('data-goal-open'), 'prompt rows show their Goal with an open control');
  assert.ok(source.includes('prompt-detail-goals') && source.includes('Set a Goal for this prompt'), 'prompt detail offers Goal attach/detach');
  assert.ok(source.includes('function goalBadgeHtml') && source.includes('data-goal-state='), 'Goal status carries text and a semantic state attribute');
  assert.ok(source.includes('role="progressbar"') && source.includes('aria-valuenow=') && source.includes('aria-valuetext="Assessing scope"'), 'Goal progress is an accessible progressbar (assessing stated, no fake percent)');
  assert.ok(source.includes('Assessing scope') && source.includes('% verified'), 'progress text distinguishes assessing from verified percent');
  // w35 / w47 preserved
  assert.ok(sliceBetween('async function applyRouteChange(previous, next)', '// One dispatch path').includes('if (EXPERIENCE_IDS.includes(view)) restoreDraft(next.experience);'), 'w35 draft restore preserved');
  assert.ok(sliceBetween('async function navigateAction(action)', '// Browser Back/Forward').includes('writeDraftNow($(\'#v3-input\')?.value ?? \'\', before.route.experience, before.route.projectId, before.route.conversationId)'), 'w35 draft save preserved');
  assert.ok(sliceBetween('function renderChat(', 'async function loadChat(').includes('if (forceBottom || nearBottom) el.scrollTop = el.scrollHeight;'), 'scroll preservation preserved');
  assert.ok(source.includes("output = `<div dir=\"auto\" class=\"rich-response\">${m.output_html || esc(m.output_text)}</div>`;"), 'streaming/output rendering preserved');
  assert.ok(css.includes('#v3-app.auth-blocked #v3-composer-wrap,') && source.includes("if (!authContentAllowed()) return;"), 'w47 fail-closed gating intact');
});

test('V6.5 queue/goal CSS: compact, wrapping desktop + mobile layouts with readable touch targets', () => {
  for (const sel of ['.queue-ui', '.queue-tray', '.queue-tray-toggle', '.queue-rows', '.queue-row', '.queue-row-actions', '.queue-row-detail', '.queue-facts', '.queue-reasons', '.queue-edit-toolbar', '.queue-send-options', '.queue-undo', '.queue-notice', '.goal-strip', '.goal-strip-selection', '.prompt-goal-chip', '.conversation-goal-header', '.goal-picker', '.goal-detail-actions', '.goal-criteria', '.goal-proof']) assert.ok(css.includes(sel), `missing CSS: ${sel}`);
  const sectionStart = css.indexOf('V6.5 — live prompt queue tray');
  assert.ok(sectionStart > 0, 'V6.5 CSS section exists');
  const mobile = css.slice(css.indexOf('@media (max-width: 620px) {', sectionStart));
  assert.ok(css.includes('@media (max-width: 620px) {'), 'mobile breakpoint exists');
  assert.ok(mobile.includes('min-height: 38px;'), 'mobile queue/goal controls have 38px touch targets');
  assert.ok(mobile.includes('.queue-md-btn { min-width: 38px; min-height: 36px; }'), 'mobile Markdown toolbar buttons are tappable');
  assert.ok(css.includes('.queue-ui { display: grid; gap: 6px; max-width: 820px; margin: 0 auto 7px;'), 'tray aligns with the 820px composer column');
  assert.ok(css.includes('.queue-row-actions { display: flex; flex-wrap: wrap; gap: 5px;'), 'row actions wrap on mobile instead of overflowing');
  assert.ok(css.includes('overflow-wrap: anywhere;'), 'long prompt/goal text can wrap');
  assert.ok(css.includes('.queue-ui[hidden]') || css.includes('[hidden] { display: none !important; }'), 'hidden attribute wins over the grid layout');
});

// ---------------------------------------------------------------------------
// VM harness: real client source with imports stripped, DOM shim + fetch mock
// ---------------------------------------------------------------------------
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
  ];
  const script = `${source.slice(start, stop)}\n;globalThis.__q = { ${exportNames.join(', ')}, getNav: () => nav, getNavContext: () => navContext };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__q;
  api.ensureShellNavigation();
  api.ensureQueueUi();
  api.ensureComposerGoalButton();
  api.bindStatic();
  return { context, api, elements, document, loc, setUrl, storage, localStorage, historyCalls, fetchCalls, calls, windowListeners, model, timers, focusedIds, getElement: (sel) => elements.get(sel) };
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

// ---------------------------------------------------------------------------
// VM behaviour tests
// ---------------------------------------------------------------------------
test('V6.5 queue VM: live counts/order/preview/detail render, running rows are read-only, hidden when empty', async () => {
  const running = queueRow('pr_run', 'running', { status: 'running', title: 'Running task', prompt_text: 'Running prompt', queuePosition: 1 });
  const queued = queueRow('pr_q1', 'queued', { title: 'Queued one', prompt_text: 'First queued prompt text', queuePosition: 2, attachments: [{ id: 'a1', filename: 'spec.md' }], goals: [{ id: 'g1', title: 'Goal g1', state: 'active', stateLabel: 'Active', progress: { assessing: false, percent: 50 } }], requested_model_id: 'llama-local' });
  const waiting = queueRow('pr_w1', 'waiting', { title: 'Waiting one', prompt_text: 'Waiting prompt', queuePosition: 3, blockedReasons: [{ code: 'goal_paused', message: 'goal is paused', goalTitle: 'Goal g1' }] });
  const h = createHarness({ runs: [queued, running, waiting] }); // deliberately out of order
  await bootChat(h);
  const html = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(html.includes('1 running · 2 queued · 1 waiting'), 'counts read from the live prompt list');
  assert.ok(html.includes('data-queue-status="running"') && html.includes('>In Progress</span>'), 'running status shows the STATUS_SEMANTICS token label and keeps the raw status on data-queue-status (text, not colour only)');
  assert.ok(html.includes('data-queue-status="queued"') && html.includes('>Pending</span>'), 'queued rows show the token pending label ("Pending"), raw status stays on data-queue-status');
  assert.equal(count(html, 'data-queue-row='), 3, 'three active rows rendered');
  assert.ok(html.indexOf('Running task') < html.indexOf('Queued one'), 'running row is ordered before queued rows');
  assert.ok(html.indexOf('Queued one') < html.indexOf('Waiting one'), 'queuePosition orders queued/waiting rows');
  assert.ok(html.includes('#1') && html.includes('#2') && html.includes('#3'), 'row order is visible');
  assert.ok(html.includes('First queued prompt text'), 'preview is rendered');
  assert.ok(html.includes('data-queue-edit="pr_q1"') && html.includes('data-queue-send-now="pr_q1"') && html.includes('data-queue-delete="pr_q1"'), 'direct Edit/Delete/Send now controls for a queued row');
  assert.ok(html.includes('data-queue-edit="pr_run" disabled') && html.includes('data-queue-send-now="pr_run" disabled') && html.includes('data-queue-delete="pr_run" disabled'), 'running row controls are disabled');
  assert.ok(html.includes('aria-expanded="false"') && html.includes('aria-controls="queue-detail-pr_q1"'), 'rows start collapsed with aria-controls');
  const detailStart = html.indexOf('id="queue-detail-pr_q1"');
  assert.ok(detailStart > 0, 'row detail exists in the DOM behind the disclosure');
  // SW-406: status badges now carry data-status + a per-state icon element, so the
  // detail block is longer; widen the window without changing what is asserted.
  const detail = html.slice(detailStart, detailStart + 5000);
  assert.ok(detail.includes('spec.md'), 'attachments listed in detail');
  assert.ok(detail.includes('Goal g1'), 'Goal listed in detail');
  assert.ok(detail.includes('llama-local'), 'model listed in detail');
  assert.ok(detail.includes('goal_paused') && detail.includes('goal is paused'), 'blocking reason from the API shown in detail');
  // expand via the delegated handler
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueExpand: 'pr_q1' } }) } });
  assert.ok(h.api.state.queueExpanded.has('pr_q1'));
  assert.ok(!h.getElement('#v3-queue-ui').innerHTML.includes('id="queue-detail-pr_q1" hidden'), 'expanded row detail is no longer hidden');
  // collapse tray via toggle
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueToggle: '' } }) } });
  assert.equal(h.api.state.queueOpen, false);
  assert.ok(h.getElement('#v3-queue-ui').innerHTML.includes('id="v3-queue-rows" class="queue-rows" hidden'), 'collapsed tray hides the row list');
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueToggle: '' } }) } });
  assert.equal(h.api.state.queueOpen, true);

  // no work at all: the tray + strip disappear entirely
  h.model.runs = [];
  await h.api.loadQueueTray({ silent: true });
  assert.equal(h.getElement('#v3-queue-ui').hidden, true, 'queue UI hidden with no work');
  assert.equal(h.getElement('#v3-queue-ui').innerHTML, '', 'no stale rows remain');
});

test('V6.5 queue VM: inline Markdown edit saves with expectedRevision and Cancel restores the row view', async () => {
  const h = createHarness({ runs: [queueRow('pr_q1', 'queued', { prompt_text: 'Old text', title: 'Old title', version: 3 })] });
  await bootChat(h);
  h.api.beginQueueEdit('pr_q1');
  let html = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(html.includes('id="queue-edit-text"'), 'inline textarea edit');
  assert.ok(html.includes('Old text') && html.includes('Old title'), 'existing text/title seeded');
  assert.ok(html.includes('revision 3'), 'revision shown');
  assert.ok(html.includes('data-queue-md="bold"') && html.includes('data-queue-md="heading"') && html.includes('data-queue-md="bullet"') && html.includes('data-queue-md="codeblock"'), 'Markdown toolbar');
  assert.ok(html.includes('data-queue-edit-save="pr_q1"') && html.includes('data-queue-edit-cancel'), 'Save / Cancel');

  // structural Markdown helpers
  h.api.applyQueueMarkdown('heading');
  assert.ok(h.api.state.queueEdit.text.startsWith('## '), 'heading inserts structural Markdown');
  h.api.state.queueEdit.text = 'keep me while typing';
  h.api.renderQueueUi();
  assert.ok(h.getElement('#v3-queue-ui').innerHTML.includes('keep me while typing'), 're-render preserves in-progress edit text');
  h.api.state.queueEdit.text = '## Plan\n- Step one\n- Step two';
  h.api.state.queueEdit.title = 'New title';
  await h.api.saveQueueEdit();
  const patchCall = h.model.patchedPrompts[0];
  assert.ok(patchCall, 'PATCH /queue was called');
  assert.equal(patchCall.body.expectedRevision, 3, 'expectedRevision sent');
  assert.equal(patchCall.body.promptText, '## Plan\n- Step one\n- Step two', 'full structural Markdown text sent');
  assert.equal(patchCall.body.title, 'New title', 'title sent');
  assert.ok(typeof patchCall.body.commandId === 'string' && patchCall.body.commandId.length > 0, 'idempotent commandId sent');
  assert.equal(h.model.runs[0].version, 4, 'version bumped by the runtime');
  assert.equal(h.api.state.queueEdit, null, 'edit closes after success');
  assert.ok(h.getElement('#v3-queue-ui').innerHTML.includes('Saved in place at revision 4'), 'success notice shows the new revision');

  // Cancel path via delegated click
  h.api.beginQueueEdit('pr_q1');
  assert.ok(h.api.state.queueEdit);
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueEditCancel: '' } }) } });
  assert.equal(h.api.state.queueEdit, null, 'Cancel discards the edit');
  assert.ok(h.getElement('#v3-queue-ui').innerHTML.includes('data-queue-edit="pr_q1"'), 'row returns to its normal view');
});

test('V6.5 queue VM: revision conflict keeps the text and retries with the new revision; claimed 409 falls back to follow-up/duplicate', async () => {
  const h = createHarness({ runs: [queueRow('pr_q1', 'queued', { prompt_text: 'Original', title: 'Original title', version: 3 })] });
  await bootChat(h);
  h.model.queuePatchError = { httpStatus: 409, body: { error: 'prompt changed', code: 'queue/revision-conflict', currentRevision: 7, expectedRevision: 3 } };
  h.api.beginQueueEdit('pr_q1');
  h.api.state.queueEdit.text = 'My edited text';
  await h.api.saveQueueEdit();
  assert.equal(h.api.state.queueEdit.revision, 7, 'conflict adopts the current revision');
  assert.equal(h.api.state.queueEdit.text, 'My edited text', 'conflict keeps local text');
  assert.ok(h.api.state.queueEdit.notice.text.includes('revision 7'), 'conflict explains the new revision');
  assert.ok(h.api.state.queueEdit.notice.text.includes('Nothing was overwritten'), 'conflict is never a silent overwrite');
  // retry saves against the new revision
  h.model.queuePatchError = null;
  await h.api.saveQueueEdit();
  assert.equal(h.model.patchedPrompts[0].body.expectedRevision, 7, 'retry uses the refreshed revision');
  assert.equal(h.api.state.queueEdit, null);

  // claimed 409 fallback
  h.api.beginQueueEdit('pr_q1');
  h.api.state.queueEdit.text = 'Edited after claim';
  h.api.state.queueEdit.title = 'Fallback title';
  h.model.queuePatchError = { httpStatus: 409, body: { error: 'prompt was claimed/running', code: 'queue/claimed' } };
  await h.api.saveQueueEdit();
  assert.ok(h.api.state.queueEdit && h.api.state.queueEdit.fallback, 'claimed shows the fallback panel');
  let html = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(html.includes('data-queue-followup') && html.includes('data-queue-duplicate'), 'follow-up and duplicate fallback controls');
  assert.ok(html.includes('queue/claimed'), 'the runtime code is shown');
  assert.equal(h.model.postedPrompts.length, 0, 'nothing was posted until the owner chooses');

  await h.api.submitQueueFallback('followup');
  assert.equal(h.model.postedPrompts.length, 1);
  const follow = h.model.postedPrompts[0];
  assert.equal(follow.promptText, 'Edited after claim');
  assert.equal(follow.title, 'Fallback title');
  assert.equal(follow.conversationId, 'c1');
  assert.ok(!('goalId' in follow), 'follow-up does not carry a Goal silently');
  assert.equal(follow.queueOnly, false);
  assert.equal(h.api.state.queueEdit, null, 'fallback closes after follow-up');

  // duplicate path
  h.model.queuePatchError = { httpStatus: 409, body: { error: 'prompt was claimed/running', code: 'queue/claimed' } };
  h.api.beginQueueEdit('pr_q1');
  h.api.state.queueEdit.text = 'Duplicate text';
  await h.api.saveQueueEdit();
  await h.api.submitQueueFallback('duplicate');
  const dup = h.model.postedPrompts[1];
  assert.equal(dup.promptText, 'Duplicate text');
  assert.equal(dup.queueOnly, true, 'duplicate is created as queued work');
  assert.ok(!('goalId' in dup), 'duplicate does not carry a Goal silently');
});

test('V6.5 queue VM: delete confirm + Undo restores; expired Undo and action failures are reported', async () => {
  const h = createHarness({ runs: [queueRow('pr_q1', 'queued', { title: 'Delete me' })] });
  await bootChat(h);
  await h.api.deleteQueuePrompt('pr_q1');
  assert.equal(h.model.deletedPrompts.length, 1, 'DELETE /queue called');
  assert.equal(h.model.deletedPrompts[0].body.expectedRevision, 2, 'delete sends expectedRevision');
  assert.ok(h.model.deletedPrompts[0].body.commandId, 'delete sends commandId');
  assert.ok(h.api.state.queueUndo && h.api.state.queueUndo.undoToken === 'qt_pr_q1', 'Undo token stored');
  let html = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(html.includes('data-queue-undo'), 'persistent Undo control rendered');
  assert.ok(html.includes('Delete me'), 'Undo copy names the deleted prompt');
  assert.ok(!h.model.runs.some((r) => r.id === 'pr_q1' && r.status === 'queued'), 'row is tombstoned in the queue');
  assert.equal(h.api.state.queueItems.length, 0, 'tombstoned row is no longer an active queue item');

  await h.api.undoQueueDelete();
  assert.equal(h.model.restoreCalls.length, 1, 'POST /queue/restore called');
  assert.equal(h.model.restoreCalls[0].body.undoToken, 'qt_pr_q1');
  assert.equal(h.api.state.queueUndo, null, 'Undo cleared after restore');
  assert.ok(h.api.state.queueNotice.text.includes('Restored to queued'), 'restore result reported');
  assert.equal(h.api.state.queueItems.length, 1, 'restored row is back in the active queue');

  // expired undo (410)
  await h.api.deleteQueuePrompt('pr_q1');
  h.model.restoreError = { httpStatus: 410, body: { error: 'undo expired', code: 'queue/undo-expired' } };
  await h.api.undoQueueDelete();
  assert.equal(h.api.state.queueUndo, null, 'expired Undo is dropped');
  assert.ok(h.api.state.queueNotice.text.includes('Undo window has expired'), 'expired Undo is honest');
  // undo failure other than 410 keeps a notice without pretending success
  h.model.restoreError = null;
});

test('V6.5 queue VM: Send now surfaces precise blockers, busy-lane options and replace confirmation', async () => {
  const h = createHarness({ runs: [queueRow('pr_q1', 'queued', { title: 'Send me' }), queueRow('pr_run', 'running', { title: 'Current run' })] });
  await bootChat(h);

  // blocked: precise reasons from the API are shown, nothing invented
  h.model.sendNowErrors.block = { httpStatus: 409, body: { error: 'prompt is blocked from dispatch', code: 'queue/blocked', reasons: [{ code: 'goal_paused', message: 'goal is paused; new dispatch is frozen', goalId: 'g1', goalTitle: 'Goal g1' }, { code: 'dependency_incomplete', message: 'dependency not complete' }] } };
  await h.api.queueSendNow('pr_q1', 'block');
  const modalBox = h.getElement('#v3-modal-box');
  assert.ok(modalBox.innerHTML.includes('This prompt is blocked from dispatch'), 'blocked modal opened');
  assert.ok(modalBox.innerHTML.includes('goal_paused') && modalBox.innerHTML.includes('goal is paused; new dispatch is frozen'), 'precise API reason code + message');
  assert.ok(modalBox.innerHTML.includes('Goal g1'), 'goal title from the blocker shown');
  assert.ok(modalBox.innerHTML.includes('dependency_incomplete'), 'every blocker listed');
  assert.equal(h.model.sendNowCalls.length, 0, 'no strategy call happened while blocked');

  // busy lane: options + lane info
  h.model.sendNowErrors.block = { httpStatus: 409, body: { error: 'the execution lane is busy', code: 'queue/lane-busy', reasons: [{ code: 'project_lane_busy', message: 'project lane has a running prompt' }], options: ['next', 'parallel', 'replace'], lane: { effectiveConcurrency: 1, perProjectConcurrency: 1, globalActive: 1, projectRunningIds: ['pr_run'] } } };
  await h.api.queueSendNow('pr_q1', 'block');
  assert.ok(modalBox.innerHTML.includes('The lane is busy'), 'busy modal');
  assert.ok(modalBox.innerHTML.includes('Run next') && modalBox.innerHTML.includes('Parallel fork') && modalBox.innerHTML.includes('Stop current &amp; send now'), 'all three busy-lane options');
  assert.ok(modalBox.innerHTML.includes('project_lane_busy') && modalBox.innerHTML.includes('pr_run'), 'busy reasons + running ids from the API');
  assert.ok(modalBox.innerHTML.includes('data-queue-send-strategy="next"') && modalBox.innerHTML.includes('data-queue-send-strategy="parallel"') && modalBox.innerHTML.includes('data-queue-send-strategy="replace"'), 'option buttons wired by strategy');
  h.api.openQueueReplaceConfirmModal('pr_q1');
  assert.ok(modalBox.innerHTML.includes('Stop the running prompt and send this one?'), 'replace demands a confirmation step');
  assert.ok(modalBox.innerHTML.includes('Current run'), 'confirmation names the run that will be stopped');
  assert.ok(modalBox.innerHTML.includes('id="queue-replace-confirm"'), 'confirm control present');

  // direct strategies
  h.model.sendNowErrors = {};
  await h.api.queueSendNow('pr_q1', 'next');
  assert.equal(h.model.sendNowCalls.at(-1).body.onBusy, 'next');
  assert.ok(h.api.state.queueNotice.text.includes('runs next'), 'next accepted copy');
  await h.api.queueSendNow('pr_q1', 'parallel');
  assert.equal(h.model.sendNowCalls.at(-1).body.onBusy, 'parallel');
  assert.ok(h.api.state.queueNotice.text.includes('parallel fork'), 'parallel fork copy');
  await h.api.queueSendNow('pr_q1', 'replace');
  assert.equal(h.model.sendNowCalls.at(-1).body.onBusy, 'replace');
  assert.ok(h.api.state.queueNotice.text.includes('Stopped the running prompt'), 'replace copy reports the replaced run');

  // cancel-not-acknowledged shows a reasons modal and never claims success
  h.model.runs.find((r) => r.id === 'pr_q1').status = 'queued';
  await h.api.loadQueueTray({ silent: true });
  h.model.sendNowErrors.replace = { httpStatus: 409, body: { error: 'the current run did not acknowledge cancellation in time', code: 'queue/cancel-not-acknowledged' } };
  await h.api.queueSendNow('pr_q1', 'replace');
  assert.ok(modalBox.innerHTML.includes('Send now was refused'), 'refusal is not reported as success');
});

test('V6.5 Goal VM: conversation Goal strip + prompt rows, detach/pause/resume/delete call the real routes', async () => {
  const g1 = goalFixture('g1', { title: 'Conversation Goal', attachments: [{ id: 'gatt1', conversationId: 'c1', promptRunId: null }] });
  const g2 = goalFixture('g2', { title: 'Other Goal', state: 'draft', stateLabel: 'Draft', attachments: [] });
  const run = queueRow('pr_msg', 'running', { title: 'Prompt with goal', goals: [{ id: 'g1', title: 'Conversation Goal', state: 'active', stateLabel: 'Active', progress: { assessing: false, percent: 50 } }] });
  const message = { id: 'pr_msg', prompt_text: 'Prompt with goal', status: 'running', created_at: '2026-12-21T10:00:00Z', goals: [] };
  const h = createHarness({ runs: [run], goals: [g1, g2], messages: [message] });
  await bootChat(h);

  const ui = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(ui.includes('Conversation goal') && ui.includes('Conversation Goal'), 'compact conversation goal strip above the composer');
  assert.ok(ui.includes('data-goal-pause="g1"') && ui.includes('Progress &amp; proof') && ui.includes('data-goal-edit="g1"') && ui.includes('data-goal-detach-conversation="g1"') && ui.includes('data-goal-delete="g1"'), 'strip offers pause/edit/progress+proof/detach/delete');
  const view = h.getElement('#v3-view').innerHTML;
  assert.ok(!view.includes('conversation-goal-header') && view.includes('prompt-goal-chip'), 'chat thread renders prompt Goal chips only; the conversation Goal controls live once above the composer');
  assert.ok(view.includes('prompt-goal-chip') && view.includes('Conversation Goal') && view.includes('data-goal-open="g1"'), 'prompt row shows its Goal with an open control');
  assert.ok(view.includes('50% verified'), 'Goal progress shows verified percent');

  await h.api.goalAction('g1', 'pause');
  assert.equal(h.model.goalActions.at(-1).action, 'pause');
  assert.ok(h.api.state.queueNotice.text.includes('Goal paused'));
  assert.ok(h.api.state.queueNotice.text.includes('2 queued prompt(s) moved to waiting'), 'held prompt count from the runtime reported');
  assert.equal(g1.state, 'paused');
  await h.api.goalAction('g1', 'resume');
  assert.equal(h.model.goalActions.at(-1).action, 'resume');
  assert.ok(h.api.state.queueNotice.text.includes('1 held prompt(s) released'), 'released count reported');
  assert.equal(g1.state, 'active');

  await h.api.detachGoal('g1', { conversationId: 'c1' });
  assert.equal(h.model.detached.length, 1);
  assert.deepEqual(h.model.detached[0].body.conversationId, 'c1');
  assert.ok(!h.api.conversationGoals().some((g) => g.id === 'g1'), 'detached goal leaves the conversation strip');
  await h.api.attachGoalToConversation('g1');
  assert.equal(h.model.attached.length, 1);
  assert.deepEqual(h.model.attached[0].body.conversationId, 'c1');
  await h.api.attachGoalToPrompt('g1', 'pr_msg');
  assert.equal(h.model.attached.at(-1).body.promptRunId, 'pr_msg');
  assert.ok(h.api.conversationGoals().some((g) => g.id === 'g1'), 'reattached goal returns to the conversation strip');

  await h.api.goalAction('g2', 'activate');
  assert.equal(h.model.goalActions.at(-1).action, 'activate');
  assert.equal(g2.state, 'active');

  await h.api.deleteGoal('g1');
  assert.equal(h.model.goalActions.at(-1).action, 'delete');
  assert.equal(g1.state, 'deleted');
  assert.ok(!h.api.state.goals.some((g) => g.id === 'g1'), 'deleted goal disappears from the project list');
  assert.ok(h.api.state.queueNotice.text.includes('history, revisions and evidence are preserved'), 'delete copy states history is kept');
});

test('V6.5 Goal VM: picker chooses explicitly, creates a draft, edits a revision and shows progress + proof', async () => {
  const g1 = goalFixture('g1', { title: 'Existing Goal', objective: 'Existing objective', attachments: [] });
  const proof = {
    goalId: 'g1', state: 'active', isDone: false, revisionNumber: 2,
    progress: { assessing: false, percent: 50, verifiedWeight: 1, totalWeight: 2 },
    criteria: [], evidence: [{ id: 'e1', title: 'Test run', kind: 'test', criterionId: 'crit_g1', summary: 'all green' }],
    verifications: [{ id: 'v1', criterionId: 'crit_g1', verdict: 'verified', note: 'confirmed by owner' }],
    checkpoints: [], checkpointEvents: [], approvals: [], acceptedResults: [],
  };
  g1.proof = proof;
  const h = createHarness({ runs: [], goals: [g1] });
  await bootChat(h);

  await h.api.openGoalPickerModal({ mode: 'next' });
  let box = h.getElement('#v3-modal-box');
  assert.ok(box.innerHTML.includes('Goal for the next prompt'), 'next-prompt picker heading');
  assert.ok(box.innerHTML.includes('Use for next prompt') && box.innerHTML.includes('New goal') && box.innerHTML.includes('No goal'), 'picker actions');
  assert.ok(box.innerHTML.includes('Existing Goal') && box.innerHTML.includes('data-goal-use="g1"'), 'existing Goal listed with explicit choice');
  h.api.chooseGoalForNextPrompt('g1');
  assert.equal(h.api.state.goalSelectionId, 'g1', 'explicit selection stored in memory');
  assert.ok(h.getElement('#v3-queue-ui').innerHTML.includes('Next prompt goal') && h.getElement('#v3-queue-ui').innerHTML.includes('not carried over'), 'selection strip shown with non-carryover copy');
  assert.equal(h.storage.has('shall.v3.goalSelection') || h.storage.has('shall.v3.goal'), false, 'Goal selection is not persisted');
  h.api.chooseGoalForNextPrompt(null);
  assert.equal(h.api.state.goalSelectionId, null, 'selection can be cleared');

  // Conversation + prompt pickers
  await h.api.openGoalPickerModal({ mode: 'conversation', conversationId: 'c1' });
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('Goal for this conversation') && h.getElement('#v3-modal-box').innerHTML.includes('Attach to this conversation'), 'conversation picker');
  await h.api.openGoalPickerModal({ mode: 'prompt', promptRunId: 'pr_msg', conversationId: 'c1' });
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('Goal for this prompt') && h.getElement('#v3-modal-box').innerHTML.includes('Attach to this prompt'), 'prompt picker');

  // create a new draft Goal from the modal fields
  const field = (sel, value) => { h.document.querySelector(sel).value = value; };
  field('#goal-new-title', 'Draft Goal from UI');
  field('#goal-new-objective', 'Achieve a measurable outcome');
  field('#goal-new-criteria', 'Criterion one\nCriterion two');
  field('#goal-new-priority', 'high');
  field('#goal-new-rounds', '12');
  await h.api.createGoalFromModal();
  await tick(30);
  const created = h.model.createdGoals[0];
  assert.equal(created.projectId, 'p1', 'explicit projectId sent');
  assert.equal(created.title, 'Draft Goal from UI');
  assert.equal(created.objective, 'Achieve a measurable outcome');
  assert.deepEqual(created.acceptanceCriteria, [{ text: 'Criterion one' }, { text: 'Criterion two' }]);
  assert.equal(created.priority, 'high');
  assert.equal(created.maxRounds, 12);
  assert.ok(h.api.state.goals.some((g) => g.title === 'Draft Goal from UI'), 'new goal loaded into the project list');
  box = h.getElement('#v3-modal-box');
  assert.ok(box.innerHTML.includes('Draft Goal from UI') && box.innerHTML.includes('Acceptance criteria') && box.innerHTML.includes('Activate goal'), 'detail modal opened for the draft goal with Activate affordance');
  assert.ok(box.innerHTML.includes('Activate goal'), 'draft goal can be activated');

  // edit -> revise with expectedRevision, build a revision
  await h.api.openGoalEditModal('g1');
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('Save new revision'), 'edit modal');
  field('#goal-edit-title', 'Edited Goal Title');
  field('#goal-edit-objective', 'Edited objective');
  field('#goal-edit-criteria', 'Tests pass\nSecond criterion');
  field('#goal-edit-priority', 'high');
  field('#goal-edit-rounds', '30');
  field('#goal-edit-deadline', '');
  await h.api.saveGoalEdit(g1);
  await tick(25);
  const revised = h.model.revisedGoals[0];
  assert.equal(revised.id, 'g1');
  assert.equal(revised.body.expectedRevision, 2, 'Goal revision uses expectedRevision');
  assert.equal(revised.body.changes.title, 'Edited Goal Title');
  assert.equal(revised.body.changes.objective, 'Edited objective');
  assert.equal(revised.body.changes.priority, 'high');
  assert.equal(revised.body.changes.maxRounds, 30);
  assert.equal(revised.body.changes.acceptanceCriteria.length, 2);
  assert.equal(revised.body.changes.acceptanceCriteria[0].id, 'crit_g1', 'existing criterion id is preserved for unchanged text');
  assert.equal(g1.revision.number, 3, 'new revision number');
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('revision 3'), 'detail shows the new revision');

  // progress + proof view uses GET /api/v1/goals/:id/progress
  await h.api.openGoalProgressModal('g1');
  const proofHtml = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(proofHtml.includes('Progress &amp; proof'), 'progress + proof modal');
  assert.ok(proofHtml.includes('Proof trail') && proofHtml.includes('Test run') && proofHtml.includes('all green'), 'evidence from the proof route');
  assert.ok(proofHtml.includes('verified') && proofHtml.includes('confirmed by owner'), 'verification verdict from the proof route');
  assert.ok(proofHtml.includes('role="progressbar"') && proofHtml.includes('aria-valuenow="50"'), 'accessible progress bar');
  assert.ok(h.fetchCalls.some((p) => p.includes('/api/v1/goals/g1/progress')), 'progress route called');
});

test('V6.5 Goal VM: detail modal shows dispatch blockers, criteria and the full action set', async () => {
  const g1 = goalFixture('g1', {
    title: 'Paused Goal', state: 'paused', stateLabel: 'Paused',
    dispatch: { allowed: false, reasons: [{ code: 'goal_paused', message: 'goal is paused; new dispatch is frozen' }] },
    attachments: [{ id: 'gatt1', conversationId: 'c1', promptRunId: null }],
  });
  const h = createHarness({ runs: [], goals: [g1] });
  await bootChat(h);
  await h.api.openGoalDetailModal('g1');
  const html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('Paused Goal') && html.includes('data-goal-state="paused"'), 'goal detail shows title + semantic state');
  assert.ok(html.includes('Resume goal'), 'paused goal offers Resume');
  assert.ok(html.includes('data-goal-resume="g1"'));
  assert.ok(html.includes('goal_paused') && html.includes('goal is paused; new dispatch is frozen'), 'dispatch blocker from GET /goals/:id shown');
  assert.ok(html.includes('Acceptance criteria') && html.includes('Tests pass'), 'criteria shown');
  assert.ok(html.includes('Rounds 1 / 25'), 'round guard shown');
  assert.ok(html.includes('Detach from this conversation'), 'attached conversation can be detached');
  for (const label of ['Edit goal', 'View progress &amp; proof', 'Delete goal', 'Use for next prompt']) assert.ok(html.includes(label), `detail offers ${label}`);
  assert.ok(html.includes('role="progressbar"'), 'progressbar uses the goal progress');
});

test('V6.5 VM: explicit Goal is sent with the next prompt, cleared after send, and drafts/scroll survive tray refreshes', async () => {
  const g1 = goalFixture('g1', { title: 'Ship V6.5' });
  const h = createHarness({ runs: [queueRow('pr_q1', 'queued', { title: 'Queued' })], goals: [g1], messages: [] });
  await bootChat(h);
  h.storage.set('shall.v3.draft.p1.c1.chat', 'my draft text');
  const input = h.getElement('#v3-input');
  input.value = 'My prompt with an explicit Goal';
  h.getElement('#v3-mode').value = 'ask';
  h.getElement('#v3-queue-mode').value = 'now';
  h.api.chooseGoalForNextPrompt('g1');
  assert.equal(h.api.state.goalSelectionId, 'g1');
  assert.ok(h.getElement('#v3-queue-ui').innerHTML.includes('Next prompt goal'), 'goal strip visible before send');

  // refresh the tray while the draft is in the composer: draft + scroll stay put
  const view = h.getElement('#v3-view');
  view.scrollHeight = 1000; view.clientHeight = 300; view.scrollTop = 25;
  await h.api.loadQueueTray({ silent: true });
  assert.equal(input.value, 'My prompt with an explicit Goal', 'tray refresh leaves the composer draft intact');
  assert.equal(view.scrollTop, 25, 'tray refresh does not jump a scrolled-up conversation');
  assert.equal(h.storage.get('shall.v3.draft.p1.c1.chat'), 'my draft text', 'stored draft untouched by tray refresh');

  await h.api.sendPrompt();
  await tick(30);
  assert.equal(h.model.postedPrompts.length, 1, 'prompt posted');
  assert.equal(h.model.postedPrompts[0].goalId, 'g1', 'explicit goalId attached to the prompt');
  assert.equal(h.api.state.goalSelectionId, null, 'selection cleared after the prompt is created');
  assert.ok(!h.getElement('#v3-queue-ui').innerHTML.includes('Next prompt goal'), 'goal strip gone after send');
  assert.equal(input.value, '', 'composer cleared after successful send');
  assert.equal(h.storage.has('shall.v3.draft.p1.c1.chat'), false, 'this conversation draft cleared after send');
  assert.equal(h.storage.get('shall.v3.draft.p1.c1.code') ?? null, null);

  // a second prompt without a goal must not silently carry the first goal
  input.value = 'Second prompt without a Goal';
  await h.api.sendPrompt();
  await tick(30);
  assert.equal(h.model.postedPrompts[1].goalId, null, 'Goal is not carried to a later prompt');

  // switching routes also clears an explicit selection
  h.api.chooseGoalForNextPrompt('g1');
  await h.api.applyRouteChange({ workspaceId: 'w1', experience: 'chat', view: 'chat', projectId: 'p1', conversationId: 'c1', folderId: null }, { workspaceId: 'w1', experience: 'chat', view: 'chat', projectId: 'p1', conversationId: null, folderId: null });
  assert.equal(h.api.state.goalSelectionId, null, 'route change clears Goal selection');

  // account/lock gating and reset clear the queue UI
  h.api.state.auth.locked = true;
  h.api.renderQueueUi();
  assert.equal(h.getElement('#v3-queue-ui').innerHTML, '', 'locked: queue UI cleared');
  assert.equal(h.getElement('#v3-queue-ui').hidden, true, 'locked: queue UI hidden');
  const before = h.fetchCalls.length;
  await h.api.loadQueueTray({ silent: true });
  assert.equal(h.fetchCalls.length, before, 'locked: no queue fetch');
  h.api.state.auth.locked = false;
  h.api.resetWorkspaceMemory();
  assert.equal(h.api.state.queueItems.length, 0);
  assert.equal(h.api.state.goals.length, 0);
  assert.equal(h.api.state.goalSelectionId, null);
  assert.equal(h.getElement('#v3-queue-ui').innerHTML, '', 'reset clears queue UI');
});

test('V6.5 VM: prompt detail modal exposes Goal detach/set and delegated goal clicks open the detail', async () => {
  const g1 = goalFixture('g1', { title: 'Row Goal', attachments: [{ id: 'gatt1', conversationId: null, promptRunId: 'pr_msg' }] });
  const run = queueRow('pr_msg', 'running', { title: 'Prompt row', goals: [{ id: 'g1', title: 'Row Goal', state: 'active', stateLabel: 'Active', progress: { assessing: false, percent: 50 } }] });
  const message = { id: 'pr_msg', prompt_text: 'Prompt row text', status: 'running', created_at: '2026-12-21T10:00:00Z', goals: [] };
  const h = createHarness({ runs: [run], goals: [g1], messages: [message] });
  await bootChat(h);
  const view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('Row Goal') && view.includes('prompt-goal-chip'), 'prompt row goal chip rendered from the decorated prompt list');
  h.api.openConversationMenuForPrompt('pr_msg');
  const box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('prompt-detail-goals') && box.includes('Row Goal'), 'prompt detail lists the Goal');
  assert.ok(box.includes('data-goal-detach-prompt="g1"') && box.includes('data-prompt-id="pr_msg"'), 'prompt detail can detach the Goal from this prompt');
  assert.ok(box.includes('Set another Goal') && box.includes('data-goal-pick="prompt"'), 'prompt detail can set/change a Goal');
  h.api.handleGoalActionClick({ dataset: { goalOpen: 'g1' } });
  await tick(25);
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('Row Goal'), 'delegated open loads the Goal detail');
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('Acceptance criteria'));
});

test('V6.5 VM: Goal pause refusal surfaces runtime blockers; no work = hidden tray', async () => {
  const g1 = goalFixture('g1', { title: 'Refused Goal' });
  const h = createHarness({ runs: [], goals: [g1] });
  await bootChat(h);
  // no active work + no explicit selection + no conversation attachment = hidden UI
  assert.equal(h.getElement('#v3-queue-ui').hidden, true, 'nothing to show → hidden');
  assert.equal(h.getElement('#v3-queue-ui').innerHTML, '', 'empty queue UI has no markup');
  h.model.goalErrors.pause = { httpStatus: 409, body: { error: 'goal cannot pause', code: 'goals/resume-blocked', details: { blockers: [{ code: 'ongoing_limit_reached', message: 'workspace already has 5 ongoing goals' }] } } };
  await h.api.goalAction('g1', 'pause');
  assert.ok(h.api.state.queueNotice.text.includes('Goal pause refused'), 'refusal surfaced in the notice');
  assert.equal(h.model.goalActions.at(-1).action, 'pause');
  const box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Goal pause blocked'), 'blocker modal opened for a refused goal transition');
  assert.ok(box.includes('ongoing_limit_reached') && box.includes('workspace already has 5 ongoing goals'), 'runtime blockers listed precisely');
  h.api.state.queueNotice = null;
  h.api.renderQueueUi();
  assert.equal(h.getElement('#v3-queue-ui').hidden, true, 'once the notice is dismissed and there is no work the tray is hidden again');
});

// ---------------------------------------------------------------------------
// V10 R05 (SW-583) — visible Steer action in the real queue UI.
// ---------------------------------------------------------------------------
test('V10 R05 Steer VM: queued/waiting rows offer a distinct Steer control; running rows hide it; explicit confirm records guidance without sending or stopping', async () => {
  const running = queueRow('pr_run', 'running', { title: 'Running task', prompt_text: 'Running prompt body', queuePosition: 1 });
  const queued = queueRow('pr_q1', 'queued', { title: 'Queued one', prompt_text: 'Queued prompt body', queuePosition: 2 });
  const waiting = queueRow('pr_w1', 'waiting', { title: 'Waiting one', prompt_text: 'Waiting prompt body', queuePosition: 3 });
  const h = createHarness({ runs: [queued, running, waiting] });
  await bootChat(h);

  const html = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(html.includes('data-queue-steer="pr_q1"'), 'queued rows expose a direct Steer control');
  assert.ok(html.includes('data-queue-steer="pr_w1"'), 'waiting rows expose a direct Steer control');
  assert.equal(html.includes('data-queue-steer="pr_run"'), false, 'running rows never offer Steer');
  assert.equal(count(html, 'data-queue-steer='), 2, 'only the two queued/waiting rows are steerable');
  assert.ok(html.includes('aria-label="Steer pending prompt Queued one: add guidance for its next run"'), 'Steer has a distinct accessible name');
  assert.ok(html.includes('>Steer…</button>'), 'visible Steer label is distinct from Edit/Send now/Delete');
  assert.ok(html.includes('does not send, stop or resume work and does not clear Stop.'), 'Steer tooltip states its narrower semantics');
  assert.ok(html.includes('data-queue-edit="pr_q1"') && html.includes('data-queue-send-now="pr_q1"') && html.includes('data-queue-delete="pr_q1"'), 'existing Edit/Send now/Delete controls stay');
  assert.equal(h.api.queueRowSteerable({ status: 'queued' }), true);
  assert.equal(h.api.queueRowSteerable({ status: 'waiting' }), true);
  assert.equal(h.api.queueRowSteerable({ status: 'running' }), false);
  assert.equal(h.api.queueRowSteerable({ status: 'cancelled' }), false);
  assert.equal(h.api.queueRowSteerable({ status: 'completed' }), false);
  assert.equal(h.api.queueRowSteerable({ status: 'queued', cancel_requested: 1 }), false, 'cancel-flagged prompts are hidden from Steer');
  assert.equal(h.api.queueRowSteerable({ status: 'queued', tombstoned: true }), false, 'tombstoned prompts are hidden from Steer');

  // Open Steer: an explicit confirmation dialog, not an inline auto-submitting form.
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueSteer: 'pr_q1' } }) } });
  assert.ok(h.api.state.queueSteer, 'Steer opens its own dialog state');
  assert.equal(h.api.state.queueSteer.id, 'pr_q1');
  assert.equal(h.api.state.queueSteer.revision, 2, 'the dialog captures expectedRevision');
  let box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Steer this pending prompt?'), 'dialog heading asks for explicit confirmation');
  assert.ok(box.includes('it does not send the prompt now') && box.includes('clear a Stop'), 'dialog explains that Steer neither sends nor clears Stop');
  assert.ok(box.includes('for="queue-steer-guidance"') && box.includes('id="queue-steer-guidance"'), 'guidance textarea is explicitly labelled');
  assert.ok(box.includes('aria-describedby="queue-steer-help"') && box.includes('id="queue-steer-help"'), 'guidance is described by the narrow-semantics help');
  assert.ok(box.includes('maxlength="20000"'), 'the dialog communicates the runtime guidance limit');
  assert.ok(box.includes('id="queue-steer-confirm" disabled'), 'Confirm steer starts disabled before any guidance is typed');
  assert.ok(box.includes('Confirm steer') && box.includes('Keep without steering'), 'confirm and dismiss labels are unambiguous');
  assert.equal(h.model.steerCalls.length, 0, 'opening Steer never submits a request');
  assert.ok(h.focusedIds.includes('queue-steer-guidance'), 'focus moves to the guidance field');

  const ta = h.getElement('#queue-steer-guidance');
  ta.value = 'Keep the unit tests targeted and keychain-free.';
  ta.oninput();
  assert.equal(h.api.state.queueSteer.guidance, ta.value, 'typing is held in dialog state');
  assert.equal(h.getElement('#queue-steer-confirm').disabled, false, 'Confirm steer is enabled after typing');
  assert.equal(h.model.steerCalls.length, 0, 'typing guidance never auto-submits');

  await h.api.confirmQueueSteer();
  await tick(20);
  assert.equal(h.model.steerCalls.length, 1, 'the explicit Confirm steer click sends exactly one request');
  const call = h.model.steerCalls[0];
  assert.equal(call.id, 'pr_q1');
  assert.equal(call.body.projectId, 'p1');
  assert.equal(call.body.expectedRevision, 2);
  assert.equal(call.body.guidance, 'Keep the unit tests targeted and keychain-free.');
  assert.ok(typeof call.body.commandId === 'string' && call.body.commandId.length > 0, 'a commandId is sent for idempotent retry safety');
  assert.equal(h.api.state.queueSteer, null, 'success closes the dialog state');
  assert.equal(h.getElement('#v3-modal').hidden, true, 'success closes the modal');
  assert.ok(h.api.state.queueNotice.text.includes('Steer guidance recorded at revision 3'), 'the notice reports the new revision');
  assert.ok(h.api.state.queueNotice.text.includes('status and Stop are unchanged'), 'the notice says Stop was not touched');
  assert.equal(h.model.sendNowCalls.length, 0, 'Steer never calls send-now');
  const updated = h.model.runs.find((row) => row.id === 'pr_q1');
  assert.equal(updated.status, 'queued', 'Steer never changes the prompt status');
  assert.equal(updated.version, 3, 'the fixture applied the revision bump');
  assert.ok(updated.prompt_text.includes('[Owner steer guidance] rev 3'), 'the guidance is appended to the prompt text');
  assert.equal(h.api.state.queueItems.find((row) => row.id === 'pr_q1').version, 3, 'the queue re-reads the steered revision');

  // Revision conflict: keep the typed guidance, adopt currentRevision, offer Reload.
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueSteer: 'pr_w1' } }) } });
  const ta2 = h.getElement('#queue-steer-guidance');
  ta2.value = 'Conflict guidance must be preserved.';
  ta2.oninput();
  h.model.runs.find((row) => row.id === 'pr_w1').version = 9;
  await h.api.confirmQueueSteer();
  assert.ok(h.api.state.queueSteer, 'a conflict keeps the dialog open');
  assert.equal(h.api.state.queueSteer.revision, 9, 'the conflict adopts the runtime currentRevision');
  assert.equal(h.api.state.queueSteer.busy, false);
  assert.equal(h.api.state.queueSteer.reload, true, 'the conflict offers a reload affordance');
  assert.equal(h.api.state.queueSteer.notice.tone, 'warning');
  assert.ok(h.api.state.queueSteer.notice.text.includes('revision 9'), 'the conflict names the runtime revision');
  assert.ok(h.api.state.queueSteer.notice.text.includes('Nothing was overwritten'), 'the conflict is never a silent overwrite');
  assert.equal(h.api.state.queueSteer.guidance, 'Conflict guidance must be preserved.', 'typed guidance survives the conflict');
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('id="queue-steer-reload"') && box.includes('Reload queue'), 'the conflict exposes an explicit Reload queue button');
  assert.ok(box.includes('Conflict guidance must be preserved.'), 'the guidance is still rendered after the conflict');

  h.getElement('#queue-steer-reload').onclick();
  await waitFor(() => h.api.state.queueSteer && h.api.state.queueSteer.reload === false);
  assert.equal(h.api.state.queueSteer.revision, 9, 'Reload re-reads the queue revision');
  assert.ok(h.api.state.queueSteer.notice.text.includes('Reloaded the queue: this prompt is now revision 9'));
  assert.ok(h.api.state.queueSteer.notice.text.includes('Your guidance is kept'));
  assert.equal(h.api.state.queueSteer.guidance, 'Conflict guidance must be preserved.');
  await h.api.confirmQueueSteer();
  assert.equal(h.model.steerCalls.at(-1).body.expectedRevision, 9, 'Confirm after Reload uses the current revision');
  assert.equal(h.model.runs.find((row) => row.id === 'pr_w1').version, 10);
  assert.equal(h.api.state.queueSteer, null);
  assert.equal(h.model.steerCalls.length, 3);

  // A 409 steer/claimed surfaces the refusal, keeps the guidance and offers Reload;
  // Reload discovers the prompt is now running and removes its Steer control.
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueSteer: 'pr_q1' } }) } });
  const ta3 = h.getElement('#queue-steer-guidance');
  ta3.value = 'This guidance must survive the claimed refusal.';
  ta3.oninput();
  h.model.steerError = { httpStatus: 409, body: { error: 'prompt was claimed/running; a running prompt is never mutated in place', code: 'steer/claimed', promptStatus: 'running' } };
  await h.api.confirmQueueSteer();
  assert.ok(h.api.state.queueSteer.notice.text.includes('steer/claimed'), 'the claimed refusal code is surfaced');
  assert.ok(h.api.state.queueSteer.notice.text.includes('can no longer be steered'));
  assert.equal(h.api.state.queueSteer.guidance, 'This guidance must survive the claimed refusal.');
  h.model.steerError = null;
  h.model.runs.find((row) => row.id === 'pr_q1').status = 'running';
  await h.api.reloadQueueSteerAfterConflict();
  assert.equal(h.api.state.queueSteer, null, 'Reload closes Steer when the prompt is no longer queued/waiting');
  assert.equal(h.getElement('#v3-modal').hidden, true);
  assert.ok(h.api.state.queueNotice.text.includes('no longer queued or waiting'));
  assert.equal(h.getElement('#v3-queue-ui').innerHTML.includes('data-queue-steer="pr_q1"'), false, 'a running prompt has no Steer control');
  assert.equal(h.model.steerCalls.length, 4, 'no further request happened after Reload');

  // Dismissing the dialog sends nothing.
  h.api.handleQueueUiClick({ target: { closest: () => ({ dataset: { queueSteer: 'pr_w1' } }) } });
  assert.ok(h.api.state.queueSteer, 'another steerable prompt opens the dialog again');
  h.getElement('#queue-steer-cancel').onclick();
  assert.equal(h.api.state.queueSteer, null, 'Keep without steering closes the dialog');
  assert.equal(h.getElement('#v3-modal').hidden, true);
  assert.equal(h.model.steerCalls.length, 4, 'dismissing sends nothing');
});

test('V10 R05 Steer UI static: live client route, a11y/focus hooks, no auto-submit key binding, token-only CSS', () => {
  assert.ok(source.includes('}/steer`, {'), 'v3-client POSTs to the live /api/v1/prompts/:id/steer route');
  assert.ok(source.includes('Confirm steer') && source.includes('Keep without steering'), 'explicit confirm and dismiss copy');
  assert.ok(source.includes('Steer this pending prompt?'));
  assert.ok(source.includes('guidance for its next run'), 'accessible Steer label');
  assert.ok(source.includes('or clear a Stop') && source.includes('does not clear Stop.'), 'copy says Steer never clears Stop');
  assert.ok(source.includes('steer/revision-conflict') && source.includes("'steer/claimed', 'steer/invalid-state', 'steer/cancelled', 'steer/deleted'"), 'conflict/refusal codes surfaced');
  assert.ok(source.includes('data-queue-steer-reload') && source.includes('id="queue-steer-reload"'), 'reload affordance on conflicts');
  assert.ok(source.includes('queueRowSteerable') && source.includes("['queued', 'waiting'].includes(row.status)"), 'only queued/waiting rows are steerable');
  assert.ok(source.includes("Number(row.cancel_requested ?? 0) === 0"), 'cancel-flagged prompts are not steerable');
  assert.ok(source.includes("data-queue-steer=\"${esc(row.id)}\""), 'Steer is a visible per-row control');
  assert.ok(source.includes("aria-describedby=\"queue-steer-help\""), 'guidance textarea has a described-by help element');
  assert.ok(source.includes('dir="auto" aria-describedby="queue-steer-help"'), 'typed guidance uses dir=auto for RTL/LTR content');
  assert.ok(source.includes("queueSteer: (el.getAttribute('data-queue-steer') || '') || null"), 'modal focus return captures the Steer opener');
  assert.ok(source.includes('[data-queue-steer="${cssEsc(key.queueSteer)}"]'), 'modal focus return resolves the rerendered Steer control');
  assert.ok(source.includes('ta.oninput = () =>') && !source.includes("confirmQueueSteer().catch(() => {}); return; }"), 'typing is not wired to auto-submit');
  // No Enter-key handler may submit the Steer dialog; only the explicit button does.
  const steerBlock = sliceBetween('// --- Steer: owner guidance for a queued/waiting prompt', '// --- Goal pickers, detail');
  assert.equal(/key === 'Enter'|keydown|onkeydown/.test(steerBlock), false, 'no keyboard auto-submit in the Steer block');
  assert.ok(steerBlock.includes('closeModal()') || source.includes('Esc cancels'), 'Escape/cancel return through the shared modal path');
  assert.ok(css.includes('.queue-steer-modal') && css.includes('.queue-steer-label') && css.includes('.queue-steer-help'), 'Steer CSS exists with token variables only');
  const cssStart = css.indexOf('.queue-steer-modal {');
  assert.ok(cssStart > 0, 'Steer CSS block exists');
  const steerCss = css.slice(cssStart, css.indexOf('.queue-send-options {', cssStart));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(steerCss), false, 'Steer CSS adds no raw hex colors');
});
