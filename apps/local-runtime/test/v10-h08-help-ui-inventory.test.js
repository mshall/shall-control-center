// V10 H08 / H04 — rendered-UI help-hook inventory (post-wiring re-run of the w303 baseline).
//
// This is an OPT-IN live Chromium inventory. The default test run only runs the
// pure classifier negative control below and skips the live browser audit.
//
//   SHALL_V10_HELP_UI_INVENTORY=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/playwright-core \
//   SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json \
//   SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
//
// What it does:
//   - starts the real local runtime on a dynamic loopback port with a temp
//     SQLite file, temp dataDir and the gated loopback test IdP;
//   - signs an owner in through the real landing → IdP → callback → /v3 flow;
//   - seeds one synthetic project, one synthetic goal and one queued prompt;
//   - enumerates the rendered DOM (buttons, links, inputs, selects, textareas,
//     roles, summaries, aria-label/title and data-* attributes) for the shell,
//     sidebar, every default/sidebar view (Chat/Code/Game Studio, Goals/Queue/
//     Backlog/Progress/Action Required, Plugins + all tabs incl. Health Center,
//     Agents/Automations/Knowledge/Artifacts and Code/Game mode views),
//     all 26 Settings nav cards and a bounded set of real dialogs;
//   - classifies every rendered control as having a stable help hook
//     (data-help-id on itself/an ancestor, or aria-describedby pointing at a
//     target with data-help-id) or missing one;
//   - records whether a "?" help trigger or any Help Center navigation exists.
//
// It NEVER confirms a destructive dialog, never calls an external service and
// never uses owner/real data. Evidence includes the complete machine inventory
// as well as counts, gaps, a negative control and the partial-coverage RED gate.
// SW-330 re-run: real hooks from the in-app Help Center now count (>0) while the
// classifier negative controls and the overall RED gate stay unchanged.
// SW-338 expansion: per-control data-help-id hooks now cover the main surfaces;
// the opt-in assertions were tightened (>=250 hooked, >=30 surfaces, >=50%) and
// now also require per-row plugin actions to be hooked on the button itself.
// SW-527 refresh (H08): re-ran the live inventory at base 1f0153e8 after new-UI help triggers
// after the w478 Project Health UI merged into Settings V7 Controls. It adds 2
// rendered controls — the `Check Project Health` button (hooked, self,
// diagnostics.check) and the Project `<select>` (unhooked; aria-describedby
// points at the read-only note, not help). The overall gate stays RED.
// SW-596 refresh (H04/H08): re-ran the live inventory at base 941e30e5 after
// v1.4.2 helpIds were wired for the unified Workspace tree, rich responses,
// shipped Steer and the isolated-restore controls. The tree/restore/Steer UI
// landed AFTER SW-527, so the denominator grew from 935 to 975 (live fixture
// key strings vary per run); 27 new per-control hooks were added and the
// overall gate stays RED (38 missing + routine controls intentionally unmapped).
// SW-614 refresh: re-runs at the v1.4.3/v3-client state and additionally
// enumerates the owner Settings → Account security card and its four explicit
// confirmation dialogs (they were rendered after the last snapshot and are not
// a Settings nav destination, so the nav-keyed loop alone never saw them).
// The dialogs are opened for inventory only and are always cancelled via
// Escape; no account-security action is ever confirmed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V10_HELP_UI_INVENTORY === '1';
const ENV_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const ENV_EVIDENCE_PATH = process.env.SHALL_V10_HELP_UI_INVENTORY_EVIDENCE || '';
const ENV_SCREENSHOT_DIR = process.env.SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR || '';

const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const EVIDENCE_PATH = ENV_EVIDENCE_PATH ? resolve(process.cwd(), ENV_EVIDENCE_PATH) : DEFAULT_EVIDENCE_PATH;
const SCREENSHOT_DIR = ENV_SCREENSHOT_DIR ? resolve(process.cwd(), ENV_SCREENSHOT_DIR) : '';
const SCREENSHOT_PREFIX = 'v10-help-ui-inventory-';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [ENV_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in V10 H08 help UI inventory: set SHALL_V10_HELP_UI_INVENTORY=1 (and SHALL_PLAYWRIGHT_CORE_PATH if needed)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

// ---------------------------------------------------------------------------
// Pure classification helpers (also exercised by the always-on negative test)
// ---------------------------------------------------------------------------

function normalizeLabel(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, 240);
}

function idsOf(value) {
  return String(value || '').trim().split(/\s+/).filter(Boolean);
}

/** A control has a stable help hook only if it (or an ancestor) has data-help-id,
 *  or aria-describedby points to a target which (or whose ancestor) has data-help-id.
 *  A plain inline hint id that merely contains the word "help" is NOT counted. */
function helpHookOf(raw) {
  const helpId = raw.helpIdSelf || raw.helpIdAncestor || null;
  const describedByHelpIds = [];
  for (const target of raw.describedBy || []) {
    if (target && target.exists && target.helpId) describedByHelpIds.push(target.helpId);
  }
  const helpHookKind = helpId ? 'data-help-id' : (describedByHelpIds.length ? 'aria-describedby' : null);
  return {
    helpId,
    helpHookKind,
    helpHookVia: helpId ? (raw.helpIdSelf ? 'self' : 'ancestor') : (helpHookKind ? 'aria-describedby' : null),
    ariaDescribedByHelpIds: describedByHelpIds,
  };
}

const CONSEQUENTIAL_WORD_RE = /delete|remove|revoke|archive|restore|reset|discard|\bstop\b|emergency|sign[\s_-]?out|\block\b|disconnect|uninstall|purge|overwrite|\bapply\b|install|approve|grant|\bpause\b|\bresume\b|cancel goal|complete|detach|send[\s_manager]*now|confirm|submit|rollback|forget|terminate|destroy|truncate/i;
const DANGER_CLASS_RE = /\b(danger|dangerous|destructive)\b/;
const DATA_ATTR_SKIP = new Set(['data-i18n', 'data-i18n-placeholder', 'data-i18n-title', 'data-i18n-aria-label', 'data-sidebar-kind']);

function deriveAction(raw) {
  const data = raw.dataAttributes || {};
  let best = null;
  for (const key of Object.keys(data)) {
    if (DATA_ATTR_SKIP.has(key)) continue;
    if (!best) best = key;
    if (/action|nav|view|modal|tab|toggle|delete|archive|restore|open|close|menu|switch|send|save|cancel|edit|new|retry|refresh|copy|download|upload|select|use|pick|create|start|stop|pause|resume|confirm|complete|approve|grant|revoke|detach|dismiss|clear|filter|sort|expand|set-|theme|locale|quick/.test(key)) { best = key; break; }
  }
  if (best) return `${best}${data[best] ? '=' + data[best] : ''}`.slice(0, 300);
  if (raw.id) return `id=${raw.id}`.slice(0, 300);
  if (raw.name) return `name=${raw.name}`.slice(0, 300);
  return `role=${raw.role}|label=${raw.label}`.slice(0, 300);
}

function consequentialSignals(item) {
  const signals = [];
  if (DANGER_CLASS_RE.test(item.className || '')) signals.push('class:danger');
  for (const key of Object.keys(item.dataAttributes || {})) {
    if (DATA_ATTR_SKIP.has(key)) continue;
    if (CONSEQUENTIAL_WORD_RE.test(key.replace(/^data-/, ''))) signals.push(`data:${key}`);
  }
  if (CONSEQUENTIAL_WORD_RE.test(item.elementId || '')) signals.push('id');
  if (CONSEQUENTIAL_WORD_RE.test([item.label, item.ariaLabel, item.title].filter(Boolean).join(' '))) signals.push('label');
  return [...new Set(signals)];
}

/** Convert one raw DOM scrape record into the public inventory record. */
function buildInventoryItem(surfaceId, raw) {
  const hook = helpHookOf(raw);
  const item = {
    surfaceId,
    label: normalizeLabel(raw.label) || String(raw.tag || 'control'),
    role: raw.role || raw.tag || 'generic',
    action: deriveAction(raw),
    helpId: hook.helpId,
    consequential: false,
    disabled: Boolean(raw.disabled),
    // extra provenance, not part of the minimum contract above:
    helpHookKind: hook.helpHookKind,
    helpHookVia: hook.helpHookVia,
    ariaDescribedBy: Array.isArray(raw.ariaDescribedBy) ? raw.ariaDescribedBy : [],
    ariaDescribedByHelpIds: hook.ariaDescribedByHelpIds,
    tag: raw.tag || '',
    elementId: raw.id || null,
    ariaLabel: raw.ariaLabel || null,
    title: raw.title || null,
    name: raw.name || null,
    className: raw.className || '',
    href: raw.href || null,
    dataAttributes: raw.dataAttributes || {},
  };
  const signals = consequentialSignals(item);
  item.consequentialSignals = signals;
  item.consequential = signals.length > 0;
  return item;
}

/** Coverage/gate over the rendered controls. RED when any rendered control has no hook. */
function computeCoverage(items) {
  const bySurface = new Map();
  for (const item of items) {
    if (!bySurface.has(item.surfaceId)) bySurface.set(item.surfaceId, { surfaceId: item.surfaceId, controls: 0, withHelpHook: 0, missingHelpHooks: 0, consequential: 0, disabled: 0 });
    const row = bySurface.get(item.surfaceId);
    row.controls += 1;
    if (item.helpHookKind) row.withHelpHook += 1;
    else row.missingHelpHooks += 1;
    if (item.consequential) row.consequential += 1;
    if (item.disabled) row.disabled += 1;
  }
  const totalControls = items.length;
  const withHelpHook = items.filter((item) => item.helpHookKind).length;
  const missingHelpHooks = totalControls - withHelpHook;
  const dataHelpId = items.filter((item) => item.helpHookKind === 'data-help-id').length;
  const ariaDescribedByToHelp = items.filter((item) => item.helpHookKind === 'aria-describedby').length;
  const surfaceRows = [...bySurface.values()];
  return {
    totalControls,
    withHelpHook,
    missingHelpHooks,
    helpHookCoveragePercent: totalControls ? Number(((withHelpHook / totalControls) * 100).toFixed(2)) : 0,
    helpHookKinds: { dataHelpId, ariaDescribedByToHelp },
    surfacesWithControls: surfaceRows.length,
    surfacesWithAnyHelpHook: surfaceRows.filter((row) => row.withHelpHook > 0).length,
    surfacesAllMissing: surfaceRows.filter((row) => row.withHelpHook === 0 && row.controls > 0).map((row) => row.surfaceId),
    missingHelpHookSurfaceIds: surfaceRows.filter((row) => row.missingHelpHooks > 0).map((row) => row.surfaceId),
    consequential: items.filter((item) => item.consequential).length,
    disabled: items.filter((item) => item.disabled).length,
    ok: missingHelpHooks === 0,
    status: missingHelpHooks === 0 ? 'GREEN' : 'RED',
  };
}

const QUESTION_MARK_TRIGGER_RE = /^(?:\?|？)$|^(?:help|help me|مساعدة|المساعدة)(?:\s*[:—-].*)?$/i;
const HELP_CENTER_NAME_RE = /help\s*cent(?:er|re)|مركز\s+المساعدة/i;

test('V10 H08 UI help hooks — pure negative control proves missing hooks are detected (baseline RED, not vacuous)', () => {
  const rawMissing = {
    tag: 'button', role: 'button', label: 'Delete from queue', id: 'queue-delete-confirm',
    dataAttributes: { 'data-queue-delete': 'pr_synthetic' }, className: 'btn danger', disabled: false,
    helpIdSelf: null, helpIdAncestor: null, ariaDescribedBy: ['inline-hint'],
    describedBy: [{ id: 'inline-hint', exists: true, helpId: null, text: 'Inline hint — not a help article' }],
  };
  const missing = buildInventoryItem('synthetic:dialog', rawMissing);
  assert.equal(missing.helpId, null);
  assert.equal(missing.helpHookKind, null, 'a plain aria-describedby hint is not a help hook');
  assert.equal(missing.consequential, true, 'danger class + delete action is flagged consequential');
  assert.equal(missing.disabled, false);
  // Required machine-readable fields are present on every record.
  for (const key of ['surfaceId', 'label', 'role', 'action', 'helpId', 'consequential', 'disabled']) assert.ok(key in missing, `missing field ${key}`);
  assert.ok(missing.action.includes('data-queue-delete'), 'action records the stable DOM action identity');

  const red = computeCoverage([missing]);
  assert.equal(red.totalControls, 1);
  assert.equal(red.withHelpHook, 0);
  assert.equal(red.missingHelpHooks, 1);
  assert.equal(red.status, 'RED');
  assert.equal(red.ok, false);
  assert.deepEqual(red.missingHelpHookSurfaceIds, ['synthetic:dialog']);
  assert.deepEqual(red.surfacesAllMissing, ['synthetic:dialog']);

  // Negative control: flipping ONE synthetic record's data-help-id must change
  // the classification and the count — the detector is not returning a constant.
  const hooked = { ...missing, helpId: 'help.queue.delete', helpHookVia: 'self', helpHookKind: 'data-help-id' };
  const partial = computeCoverage([hooked, missing]);
  assert.equal(partial.withHelpHook, 1);
  assert.equal(partial.missingHelpHooks, 1);
  assert.equal(partial.status, 'RED', 'one hooked control cannot hide one missing control');
  assert.equal(partial.helpHookKinds.dataHelpId, 1);

  // aria-describedby → element carrying data-help-id is the second valid hook shape.
  const describedRaw = {
    ...rawMissing, helpIdSelf: null,
    describedBy: [{ id: 'v3-help-article', exists: true, helpId: 'help.queue.delete', text: 'Delete prompts explained' }],
    ariaDescribedBy: ['v3-help-article'],
  };
  const described = buildInventoryItem('synthetic:dialog', describedRaw);
  assert.equal(described.helpHookKind, 'aria-describedby');
  assert.deepEqual(described.ariaDescribedByHelpIds, ['help.queue.delete']);

  // An ancestor data-help-id counts (via=ancestor), with no per-element attribute.
  const ancestor = buildInventoryItem('synthetic:dialog', { ...rawMissing, helpIdAncestor: 'help.surface' });
  assert.equal(ancestor.helpHookKind, 'data-help-id');
  assert.equal(ancestor.helpHookVia, 'ancestor');

  const green = computeCoverage([hooked, described, ancestor]);
  assert.equal(green.withHelpHook, 3);
  assert.equal(green.missingHelpHooks, 0);
  assert.equal(green.status, 'GREEN');
  assert.equal(green.ok, true);
});

// ---------------------------------------------------------------------------
// DOM scrape (runs inside Chromium; must be fully self-contained)
// ---------------------------------------------------------------------------

function scrapeRenderedControls(rootSelectors) {
  const SELECTOR = [
    'button', 'a[href]', 'input', 'select', 'textarea', 'summary',
    '[role="button"]', '[role="tab"]', '[role="switch"]', '[role="menuitem"]',
    '[role="checkbox"]', '[role="radio"]', '[role="combobox"]', '[role="textbox"]',
    '[role="link"]', '[onclick]', 'label:has(input[type="file"])', '[contenteditable="true"]',
  ].join(',');
  const norm = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const textOf = (el) => norm(el.innerText != null ? el.innerText : el.textContent);
  const attr = (el, name) => { const value = el.getAttribute(name); return value == null ? null : norm(value); };

  const labelOf = (el) => {
    const tag = el.tagName;
    const aria = attr(el, 'aria-label');
    if (aria) return aria;
    const labelledBy = attr(el, 'aria-labelledby');
    if (labelledBy) {
      const joined = labelledBy.split(/\s+/).map((id) => { const e = document.getElementById(id); return e ? textOf(e) : ''; }).filter(Boolean).join(' ');
      if (joined) return joined;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      const placeholder = attr(el, 'placeholder'); if (placeholder) return placeholder;
      const fromLabels = el.labels ? [...el.labels].map(textOf).filter(Boolean).join(' ') : '';
      if (fromLabels) return fromLabels;
      const title = attr(el, 'title'); if (title) return title;
      if (el.id) return el.id;
      if (el.name) return el.name;
      return '';
    }
    if (tag === 'LABEL') return textOf(el);
    const text = textOf(el); if (text) return text;
    const title = attr(el, 'title'); if (title) return title;
    if (el.id) return el.id;
    return '';
  };

  const roleOf = (el) => {
    const explicit = attr(el, 'role'); if (explicit) return explicit.split(/\s+/)[0];
    const tag = el.tagName;
    if (tag === 'BUTTON') return 'button';
    if (tag === 'A') return 'link';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'SUMMARY') return 'disclosure-summary';
    if (tag === 'LABEL') return 'file-input';
    if (tag === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'file') return 'file-input';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'search') return 'searchbox';
      if (['submit', 'button', 'reset'].includes(type)) return 'button';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return 'generic';
  };

  const seen = new Set();
  const out = [];
  const process = (el) => {
    if (seen.has(el)) return;
    seen.add(el);
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && !el.hidden;
    if (!visible) return;

    const dataAttributes = {};
    for (const a of [...el.attributes]) {
      if (a.name.startsWith('data-')) dataAttributes[a.name] = String(a.value).slice(0, 200);
    }
    const ariaDescribedBy = String(el.getAttribute('aria-describedby') || '').trim().split(/\s+/).filter(Boolean);
    const describedBy = ariaDescribedBy.map((id) => {
      const target = document.getElementById(id);
      if (!target) return { id, exists: false, helpId: null, text: '' };
      const own = target.getAttribute('data-help-id');
      const ancestorEl = target.closest('[data-help-id]');
      const ancestor = ancestorEl && ancestorEl !== target ? ancestorEl.getAttribute('data-help-id') : null;
      return { id, exists: true, helpId: own || ancestor || null, text: textOf(target).slice(0, 160) };
    });
    const ancestorEl = el.closest('[data-help-id]');
    const helpIdAncestor = ancestorEl && ancestorEl !== el ? ancestorEl.getAttribute('data-help-id') : null;

    out.push({
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || null,
      role: roleOf(el),
      id: el.id || null,
      name: el.getAttribute('name') || null,
      label: labelOf(el),
      text: textOf(el).slice(0, 240),
      ariaLabel: attr(el, 'aria-label'),
      title: attr(el, 'title'),
      placeholder: attr(el, 'placeholder'),
      className: String(typeof el.className === 'string' ? el.className : '').slice(0, 200),
      href: el.tagName === 'A' ? (el.getAttribute('href') || '').slice(0, 200) : null,
      dataAttributes,
      disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true' || el.matches(':disabled'),
      helpIdSelf: el.getAttribute('data-help-id') || null,
      helpIdAncestor,
      ariaDescribedBy,
      describedBy,
      ariaState: {
        expanded: el.getAttribute('aria-expanded'),
        pressed: el.getAttribute('aria-pressed'),
        checked: el.getAttribute('aria-checked'),
        selected: el.getAttribute('aria-selected'),
      },
    });
  };

  for (const rootSelector of rootSelectors) {
    for (const root of document.querySelectorAll(rootSelector)) {
      if (root.matches(SELECTOR)) process(root);
      for (const el of root.querySelectorAll(SELECTOR)) process(el);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Opt-in live Chromium inventory
// ---------------------------------------------------------------------------

const OWNER = Object.freeze({
  sub: 'google-sub-w303-help-inventory-owner',
  email: 'w303-help-inventory-owner@example.invalid',
  email_verified: true,
  name: 'W303 Inventory Owner',
});
const CLIENT_ID = '1234567890-w303help.apps.googleusercontent.com';
const CLIENT_SECRET = 'w303-help-inventory-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const PROJECT_ID = 'prj_w303_synthetic_help_inventory';
const PROJECT_NAME = 'W303 Synthetic Inventory Project';
const DOM_CONTROL_SELECTOR = [
  'button', 'a[href]', 'input', 'select', 'textarea', 'summary',
  '[role="button"]', '[role="tab"]', '[role="switch"]', '[role="menuitem"]',
  '[role="checkbox"]', '[role="radio"]', '[role="combobox"]', '[role="textbox"]',
  '[role="link"]', '[onclick]', 'label:has(input[type="file"])', '[contenteditable="true"]',
].join(',');

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

test('V10 H08 live — rendered help-hook inventory with real Chromium, temp SQLite, temp dataDir and loopback-IdP owner sign-in', { skip: SKIP_LIVE }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  let tempBase = '';
  let runtime = null; let server = null; let idp = null; let browser = null; let context = null; let page = null;
  let port = null; let base = '';
  let ownerSessionCookie = '';
  const secrets = new Set([CLIENT_SECRET]);
  const screenshots = [];

  // Only SHALL_* environment is owner config; clear it for this isolated run and
  // restore every saved value in the finally block. Values needed by the test
  // were captured into module constants before this point.
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-h08-help-ui-inventory-2026-12-23',
    kind: 'v10-h08-help-ui-inventory',
    workstream: 'V10 H08 rendered-UI help-hook inventory — SW-627 refresh at 5f847405 after the Help v1.4.4 PWR-10 embed sync and Device Power & Recovery contextual hooks (supersedes the SW-614 snapshot; adds the owner-only routed remote view surface incl. the read-only Device Power & Recovery panel)',
    task: 'SW-627 / PWR-10 / H08 / H04 / current-validation',
    worker: 'w627-pwr-live-help-pins',
    branch: 'swarm/v10-pwr-help-live-hooks-final-pins',
    baseCommit: '5f847405',
    worktree: '.worktrees/worker-627-pwr-live-help-pins',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-627', 'PWR-10', 'H08', 'H04'] },
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_HELP_UI_INVENTORY=1',
    command: 'SHALL_V10_HELP_UI_INVENTORY=1 SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js',
    browser: { engine: 'chromium', headless: true, version: null, viewport: { width: 1440, height: 900 }, colorScheme: 'light' },
    runtime: {
      port: null, db: 'temp SQLite file (real migrations)', dbIsTemp: true, dataDirIsTemp: true,
      schedulerStarted: false, auth: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1); real Google never contacted',
      idp: 'loopback test IdP only', ownerSignIn: 'real landing Sign in with Google → POST start → loopback IdP → callback → /v3',
    },
    owner: { name: OWNER.name, email: OWNER.email, subject: OWNER.sub },
    fixture: { syntheticOnly: true, projectId: PROJECT_ID, projectName: PROJECT_NAME, goalId: null, queuedPromptId: null, seededVia: 'same-origin fetch with the signed-in owner cookie' },
    counts: {},
    inventory: null,
    helpUi: null,
    negativeControl: null,
    checks: {},
    sourceScan: null,
    diagnostics: { consoleErrors: [], pageErrors: [], httpErrors: [], consoleWarnings: [] },
    screenshots: [],
    limits: [],
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w303-help-ui-inventory-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    process.env.SHALL_OWNER_EMAIL = OWNER.email;
    process.env.SHALL_OWNER_NAME = OWNER.name;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');

    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER], issuer: ISSUER,
      });
    } finally {
      delete process.env.SHALL_TEST_ONLY_IDP;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'help-ui.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });

    // Link the owner's synthetic Google subject through the real migration
    // service (same fixture pattern as the v64 authenticated live harness).
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({
        verified: true, issuer: ISSUER, subject: OWNER.sub,
        verifiedAt: new Date().toISOString(), method: 'w303-help-ui-inventory-fixture',
      }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const linkClaim = migration.prepareLink({
      ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub,
      idempotencyKey: 'w303-help-ui-inventory-owner',
    });
    await migration.completeLink({
      claimId: linkClaim.id, proofToken: ownerProof.token,
      confirmation: { type: 'w303-help-ui-inventory-fixture' },
    });

    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_ID, runtime.bootstrap.workspaceId, PROJECT_NAME, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser.version = await browser.version();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 500));
      if (msg.type() === 'warning') evidence.diagnostics.consoleWarnings.push(msg.text().slice(0, 500));
    });
    page.on('pageerror', (err) => evidence.diagnostics.pageErrors.push(String(err && err.message || err).slice(0, 800)));
    page.on('response', (res) => {
      if (res.status() < 400) return;
      let pathname = res.url();
      try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
      evidence.diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
    });

    // --- 1. Owner signs in through the real landing → loopback IdP → callback → /v3.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER.name), {
      timeout: 30000, label: 'owner signed in through the loopback IdP',
    });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });

    const me = await page.evaluate(async () => (await (await fetch('/api/v1/auth/me')).json()).principal || null);
    assert.ok(me, '/api/v1/auth/me answered a principal after UI sign-in');
    assert.equal(me.email, OWNER.email);
    ownerSessionCookie = (await context.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value || '';
    assert.ok(ownerSessionCookie, 'callback issued the owner web session cookie');
    secrets.add(ownerSessionCookie);
    evidence.checks.signedInOwnerThroughLoopbackIdP = true;
    evidence.checks.ownerPrincipalEmail = me.email;
    evidence.checks.ownerPrincipalPlatformRole = me.platformRole ?? null;
    evidence.checks.ownerSessionCookieHttpOnly = Boolean((await context.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.httpOnly);

    // --- 2. Seed synthetic goal + queued prompt through the signed-in owner session.
    const seeded = await page.evaluate(async ({ projectId, goalTitle, goalObjective, promptTitle, promptText }) => {
      const post = async (path, body) => {
        const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        let parsed = null;
        try { parsed = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: parsed };
      };
      const goal = await post('/api/v1/goals', {
        projectId, title: goalTitle, objective: goalObjective,
        acceptanceCriteria: [{ text: 'Synthetic acceptance criterion (inventory fixture)' }], priority: 'normal',
      });
      const goalId = goal.body?.goal?.id || null;
      const activate = goalId ? await post(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {}) : null;
      const prompt = await post('/api/v1/prompts', {
        projectId, promptText, title: promptTitle, mode: 'ask', priority: 'medium', permissionMode: 'auto',
      });
      return {
        goalStatus: goal.status, goalId, activateStatus: activate?.status ?? null,
        promptStatus: prompt.status, promptId: prompt.body?.id || null, promptRunStatus: prompt.body?.status || null,
      };
    }, {
      projectId: PROJECT_ID,
      goalTitle: 'W303 synthetic goal for inventory',
      goalObjective: 'Synthetic fixture only — no real project, user or model data',
      promptTitle: 'W303 synthetic queued prompt',
      promptText: 'Synthetic queued prompt for the V10 UI inventory',
    });
    assert.equal(seeded.goalStatus, 201, `synthetic goal seed: ${JSON.stringify(seeded)}`);
    assert.equal(seeded.activateStatus, 200, `synthetic goal activate: ${JSON.stringify(seeded)}`);
    assert.equal(seeded.promptStatus, 201, `synthetic prompt seed: ${JSON.stringify(seeded)}`);
    assert.ok(seeded.goalId && seeded.promptId, 'seeded ids present');
    evidence.fixture.goalId = seeded.goalId;
    evidence.fixture.queuedPromptId = seeded.promptId;
    evidence.fixture.queuedPromptStatus = seeded.promptRunStatus;
    evidence.checks.syntheticFixtureSeeded = true;
    assert.equal(await page.evaluate(() => document.querySelector('[data-auth-action="signin"]') !== null), false, 'not signed out again');

    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-queue-ui [data-queue-toggle]', { state: 'visible', timeout: 30000 });
    await sleep(500);

    // --- 3. Helpers for the DOM inventory.
    const inventoryItems = [];
    const surfaceIds = [];
    const descriptors = new Map();
    const shotNames = new Map([
      ['view:chat', '01-chat'],
      ['view:code', '02-code'],
      ['view:game', '03-game'],
      ['view:goals', '04-goals'],
      ['view:queue', '05-queue'],
      ['view:backlog', '06-backlog'],
      ['view:progress', '07-progress'],
      ['view:actions', '08-action-required'],
      ['view:plugins:health', '09-plugins-health'],
      ['settings:v7-controls', '10-settings-v7-controls'],
      ['settings:v7-data', '11-settings-v7-data'],
      ['settings:v7-mission', '12-settings-v7-mission'],
      ['settings:schedules', '13-settings-schedules'],
      ['settings:remote-control', '14-settings-remote-control'],
      ['settings:v7-routing', '15-settings-v7-routing'],
      ['dialog:emergency', '16-dialog-emergency'],
      ['dialog:emergency-review', '17-dialog-emergency-review'],
      ['dialog:goal-delete', '18-dialog-goal-delete'],
      ['dialog:queue-delete', '19-dialog-queue-delete'],
      ['dialog:safe-repairs', '20-dialog-safe-repairs'],
    ]);
    const shot = async (surfaceId) => {
      if (!SCREENSHOT_DIR) return;
      const slug = shotNames.get(surfaceId);
      if (!slug) return;
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const filename = `${SCREENSHOT_PREFIX}${slug}.png`;
      await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
      screenshots.push({ surfaceId, filename });
      const descriptor = descriptors.get(surfaceId);
      if (descriptor) descriptor.screenshot = filename;
    };
    const addSurface = (surfaceId, kind, meta, raw) => {
      if (descriptors.has(surfaceId)) throw new Error(`duplicate surface id: ${surfaceId}`);
      const built = raw.map((entry) => buildInventoryItem(surfaceId, entry));
      inventoryItems.push(...built);
      surfaceIds.push(surfaceId);
      descriptors.set(surfaceId, {
        surfaceId, kind, label: meta.label || surfaceId,
        title: meta.title || null, view: meta.view || null, tab: meta.tab || null,
        settingsKey: meta.key || null, screenshot: null,
      });
      return built;
    };
    const scrape = (roots) => page.evaluate(scrapeRenderedControls, roots);
    const viewTitle = () => page.locator('#v3-view-title').innerText().catch(() => '');
    const modalTitle = () => page.locator('#v3-modal-title').innerText().catch(() => '');
    const sidebarNavEntries = () => page.evaluate(() => [...document.querySelectorAll('#v3-sidebar [data-sidebar-id][data-view]')].map((el) => ({
      sidebarId: el.getAttribute('data-sidebar-id'),
      view: el.getAttribute('data-view'),
      kind: el.getAttribute('data-sidebar-kind'),
      label: el.getAttribute('aria-label') || (el.innerText || '').replace(/\s+/g, ' ').trim(),
    })));
    const clickSidebarNav = async (sidebarId, view) => {
      const locator = page.locator(`#v3-sidebar [data-sidebar-id="${sidebarId}"]`).first();
      assert.ok(await locator.count(), `sidebar entry exists: ${sidebarId}`);
      await locator.click();
      await page.waitForFunction((wantedView) => new URL(location.href).searchParams.get('view') === wantedView, view, { timeout: 20000 });
      await page.waitForFunction(() => (document.querySelector('#v3-view-title')?.textContent || '').trim().length > 0, null, { timeout: 10000 });
      await sleep(700);
    };
    const collectViewSurface = async (view, label, meta = {}) => {
      const title = (await viewTitle()).trim();
      addSurface(`view:${view}`, 'view', { label, title, view, ...meta }, await scrape(['#v3-view']));
      await shot(`view:${view}`);
    };
    const closeOverlays = async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const openState = await page.evaluate(() => ({
          modal: Boolean(document.querySelector('#v3-modal:not([hidden])')),
          menu: Boolean(document.querySelector('#v3-account-menu:not([hidden])')),
        }));
        if (!openState.modal && !openState.menu) return;
        await page.keyboard.press('Escape');
        await sleep(250);
      }
      throw new Error('could not close an overlay with Escape');
    };
    const openAccountMenu = async () => {
      await page.locator('#v3-account-button').click();
      await page.waitForSelector('#v3-account-menu:not([hidden])', { state: 'visible', timeout: 10000 });
      await sleep(150);
    };
    const addModalSurface = async (surfaceId, label) => {
      await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 10000 });
      const title = (await modalTitle()).trim();
      addSurface(surfaceId, 'dialog', { label, title }, await scrape(['#v3-modal-box']));
      await shot(surfaceId);
      return title;
    };

    // --- 4. Shell + sidebar + every DOM-discovered main view.
    addSurface('sidebar', 'shell', { label: 'Sidebar' }, await scrape(['#v3-sidebar']));
    addSurface('shell:header', 'shell', { label: 'Workspace header' }, await scrape(['#v3-header']));
    addSurface('shell:composer', 'shell', { label: 'Chat composer' }, await scrape(['#v3-composer']));
    addSurface('shell:queue-tray', 'shell', { label: 'Composer queue tray' }, await scrape(['#v3-queue-ui']));
    await collectViewSurface('chat', 'Chat');

    await clickSidebarNav('mode:code', 'code');
    await collectViewSurface('code', 'Code');
    const allDiscoveredModeViewIds = [];
    let discoveredModeViewIds = (await sidebarNavEntries()).filter((entry) => entry.kind === 'modeView');
    allDiscoveredModeViewIds.push(...discoveredModeViewIds);
    for (const entry of discoveredModeViewIds) {
      await clickSidebarNav(entry.sidebarId, entry.view);
      await collectViewSurface(entry.view, entry.label);
    }

    await clickSidebarNav('mode:game', 'game');
    await collectViewSurface('game', 'Game Studio');
    discoveredModeViewIds = (await sidebarNavEntries()).filter((entry) => entry.kind === 'modeView');
    allDiscoveredModeViewIds.push(...discoveredModeViewIds);
    for (const entry of discoveredModeViewIds) {
      await clickSidebarNav(entry.sidebarId, entry.view);
      await collectViewSurface(entry.view, entry.label);
    }

    const collectPluginTabs = async () => {
      await page.waitForSelector('#v3-view [data-plugin-tab]', { state: 'visible', timeout: 15000 });
      const tabs = await page.evaluate(() => [...document.querySelectorAll('#v3-view [data-plugin-tab]')].map((el) => ({
        tab: el.getAttribute('data-plugin-tab'), label: (el.innerText || '').replace(/\s+/g, ' ').trim(),
      })));
      assert.ok(tabs.length >= 3, `plugin tabs discovered: ${JSON.stringify(tabs)}`);
      for (const tabInfo of tabs) {
        await page.locator(`#v3-view [data-plugin-tab="${tabInfo.tab}"]`).first().click();
        await page.waitForFunction((tab) => document.querySelector(`#v3-view [data-plugin-tab="${tab}"]`)?.getAttribute('aria-selected') === 'true', tabInfo.tab, { timeout: 10000 });
        if (tabInfo.tab === 'health') {
          await page.waitForSelector('[data-plugin-health-root], [data-plugin-health-unavailable]', { state: 'visible', timeout: 20000 }).catch(() => {});
          await sleep(700);
        } else {
          await sleep(1400);
        }
        addSurface(`view:plugins:${tabInfo.tab}`, 'view', {
          label: `Plugins · ${tabInfo.label}`, title: (await viewTitle()).trim(), view: 'plugins', tab: tabInfo.tab,
        }, await scrape(['#v3-view']));
        await shot(`view:plugins:${tabInfo.tab}`);
      }
    };

    const workAndToolEntries = (await sidebarNavEntries()).filter((entry) => entry.kind === 'work' || entry.kind === 'tool');
    assert.ok(workAndToolEntries.length >= 10, `work/tool sidebar entries discovered: ${workAndToolEntries.length}`);
    for (const entry of workAndToolEntries) {
      await clickSidebarNav(entry.sidebarId, entry.view);
      if (entry.view === 'plugins') await collectPluginTabs();
      else await collectViewSurface(entry.view, entry.label);
    }
    // --- SW-627: the owner-only Device Power & Recovery panel is rendered in
    // the routed `remote` view. The default simple sidebar hides that entry,
    // so open the same routed URL directly (read-only; the panel's on-open GET
    // is the only request made). No PWR action button exists or is clicked.
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=chat&view=remote`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-power-recovery-body', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-power-recovery-body [data-power-recovery-summary], #v3-power-recovery-body [data-power-recovery-error], #v3-power-recovery-body [data-power-recovery-blocked]', { state: 'visible', timeout: 30000 });
    await sleep(500);
    await collectViewSurface('remote', 'Remote Control · Device Power & Recovery');
    evidence.checks.powerRecoverySurfaceVisited = true;
    evidence.checks.discoveredModeViewSurfaces = allDiscoveredModeViewIds.map((entry) => `view:${entry.view}`);
    evidence.checks.mainViewSurfaceIds = surfaceIds.filter((id) => id.startsWith('view:'));
    evidence.checks.shellSurfaceIds = surfaceIds.filter((id) => id === 'sidebar' || id.startsWith('shell:'));

    // --- 5. Settings: settings nav-holder + all 26 DOM-discovered nav destinations.
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => (document.querySelector('#v3-view-title')?.textContent || '').trim() === 'Settings', null, { timeout: 15000 });
    await page.waitForSelector('#v3-settings-nav-body', { state: 'visible', timeout: 15000 });
    await sleep(700);
    addSurface('settings:nav', 'settings', { label: 'Settings navigation and search' }, await scrape(['.settings-nav-shell']));

    const settingsNavAttrs = ['data-settings-nav', 'data-v7-settings-nav', 'data-v7-data-nav', 'data-v7-mission-nav', 'data-schedules-nav', 'data-remote-nav', 'data-v7-routing-nav'];
    const settingsNavEntries = await page.evaluate((attrNames) => {
      const selector = attrNames.map((name) => `[${name}]`).join(',');
      return [...document.querySelectorAll(selector)].map((el) => {
        const attrName = attrNames.find((name) => el.hasAttribute(name));
        return { attrName, key: el.getAttribute(attrName), label: (el.innerText || '').replace(/\s+/g, ' ').trim() };
      });
    }, settingsNavAttrs);
    assert.ok(settingsNavEntries.length >= 26, `settings nav entries discovered: ${settingsNavEntries.length}`);
    const hiddenSettingsTargets = [];
    const renderedSettingsKeys = [];
    for (const entry of settingsNavEntries) {
      const navLocator = page.locator(`[${entry.attrName}="${entry.key}"]`).first();
      assert.ok(await navLocator.count(), `settings nav item exists: ${entry.attrName}=${entry.key}`);
      await navLocator.click();
      await sleep(220);
      const active = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        return {
          tag: el.tagName, id: el.id || null,
          section: el.getAttribute('data-settings-section'),
          card: el.getAttribute('data-settings-card'),
          heading: (el.querySelector('h2,h3,h4')?.innerText || el.querySelector('strong')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        };
      });
      let targetSelector = active?.section
        ? `[data-settings-section="${active.section}"]`
        : (active?.card ? `[data-settings-card="${active.card}"]` : null);
      if (!targetSelector) {
        // Some nav destinations point at a card that exists but is hidden in
        // this fixture (e.g. Install Vanthor until the browser offers an install
        // prompt). The click then leaves focus on the nav button.
        const fallback = `[data-settings-section="${entry.key}"], [data-settings-card="${entry.key}"]`;
        if (await page.locator(fallback).count()) targetSelector = fallback;
      }
      assert.ok(targetSelector, `settings nav ${entry.key} has a card/section target; active=${JSON.stringify(active)}`);
      const targetCount = await page.locator(targetSelector).count();
      assert.ok(targetCount >= 1, `settings target exists for ${entry.key}: ${targetSelector}`);
      const targetVisible = await page.locator(targetSelector).first().isVisible().catch(() => false);
      if (!targetVisible) {
        hiddenSettingsTargets.push(entry.key);
        continue;
      }
      assert.equal(targetCount, 1, `rendered settings target is unique for ${entry.key}: ${targetSelector}`);
      addSurface(`settings:${entry.key}`, 'settings', {
        label: entry.label, title: active.heading || entry.label, key: entry.key,
      }, await scrape([targetSelector]));
      renderedSettingsKeys.push(entry.key);
      await shot(`settings:${entry.key}`);
    }
    evidence.checks.settingsHiddenTargets = hiddenSettingsTargets;
    evidence.checks.settingsRenderedKeys = renderedSettingsKeys;

    if (await page.locator('#v3-settings-registry-index').count()) {
      addSurface('settings:canonical-index', 'settings', { label: 'Canonical settings index' }, await scrape(['#v3-settings-registry-index']));
    }
    if (await page.locator('#v3-settings-registry').count()) {
      const registry = page.locator('#v3-settings-registry');
      if (!(await registry.evaluate((el) => el.open))) {
        await page.locator('#v3-settings-registry > summary').first().click();
        await sleep(200);
      }
      addSurface('settings:canonical-registry', 'settings', { label: 'Canonical settings registry' }, await scrape(['#v3-settings-registry']));
    }
    // Every rendered interactive in Settings must be accounted for by one of
    // the settings surfaces above (proves the per-card enumeration is complete).
    const settingsLeftoverSelector = DOM_CONTROL_SELECTOR.split(',').map((part) => `#v3-view ${part.trim()}`).join(',');
    const settingsLeftovers = await page.evaluate((selector) => {
      const visible = [...document.querySelectorAll(selector)].filter((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && !el.hidden;
      });
      return visible.filter((el) => !el.closest('.settings-nav-shell')
        && !el.closest('[data-settings-section], [data-settings-card]')
        && !el.closest('#v3-settings-registry-index')
        && !el.closest('#v3-settings-registry')).map((el) => (el.getAttribute('aria-label') || el.innerText || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 80));
    }, settingsLeftoverSelector);
    evidence.checks.settingsLeftoverRenderedControls = settingsLeftovers;
    assert.deepEqual(settingsLeftovers, [], 'all rendered Settings controls are covered by the settings surfaces');
    evidence.checks.settingsSurfaceIds = surfaceIds.filter((id) => id.startsWith('settings:'));
    evidence.checks.settingsSurfaceCount = settingsNavEntries.length;

    // --- SW-614: Account security card + its 4 confirmation dialogs ---------
    // The card is rendered in Settings but is not a settings-nav destination
    // (the nav loop above therefore never scraped it). It carries the v1.4.3
    // account-security helpIds. Dialog inventory only: never confirm.
    const accountSecuritySelector = '#v3-settings-account-security';
    if ((await page.locator(accountSecuritySelector).count()) && await page.locator(accountSecuritySelector).first().isVisible()) {
      await page.waitForSelector('[data-account-security-revision]', { state: 'visible', timeout: 15000 });
      addSurface('settings:account-security', 'settings', {
        label: 'Account security', title: 'Account security', key: 'account-security',
      }, await scrape([accountSecuritySelector]));
      await shot('settings:account-security');
      for (const [action, slug, expectedTitle] of [
        ['grantConsent', 'grant-consent', 'Grant account consent?'],
        ['withdrawConsent', 'withdraw-consent', 'Withdraw account consent?'],
        ['revoke', 'revoke', 'Revoke this account?'],
        ['delete', 'delete', 'Delete this account?'],
      ]) {
        const actionButton = page.locator(`[data-account-security-action="${action}"]`).first();
        assert.ok(await actionButton.count(), `account security ${action} control is rendered`);
        // Withdraw consent is honestly disabled until consent is granted; the
        // inventory never mutates the account just to open that dialog.
        if (!(await actionButton.isEnabled())) continue;
        await actionButton.click();
        await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 10000 });
        await page.waitForSelector(`#v3-modal [data-account-security-confirm-action="${action}"]`, { state: 'visible', timeout: 5000 });
        await sleep(150);
        assert.equal((await modalTitle()).trim(), expectedTitle);
        addSurface(`dialog:account-security-${slug}`, 'dialog', { label: `Account security · ${expectedTitle}` }, await scrape(['#v3-modal-box']));
        await shot(`dialog:account-security-${slug}`);
        await closeOverlays();
      }
    }

    // --- 6. Dialogs: opened for inventory only; never confirm a consequential action.
    await openAccountMenu();
    addSurface('dialog:account-menu', 'dialog', { label: 'Account menu', title: 'Account menu' }, await scrape(['#v3-account-menu']));
    await page.locator('#v3-account-menu [data-account-action="sessions"]').first().click();
    await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 10000 });
    await page.waitForSelector('#v3-sessions-body', { state: 'visible', timeout: 15000 }).catch(() => {});
    await sleep(400);
    await addModalSurface('dialog:sessions', 'Sessions & devices');
    await closeOverlays();

    await openAccountMenu();
    await page.locator('#v3-account-menu [data-account-action="emergency"]').first().click();
    await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 10000 });
    await page.waitForSelector('#emergency-control', { state: 'visible', timeout: 15000 });
    await page.waitForSelector('[data-emergency-state="ready"]', { state: 'visible', timeout: 10000 }).catch(() => {});
    await sleep(250);
    await addModalSurface('dialog:emergency', 'Emergency controls');
    // Choose the account-scoped control (no target id needed) and open the
    // review screen only; the "Confirm and request this stop" button is never clicked.
    await page.selectOption('#emergency-control', 'pause_all_authorized_jobs');
    await sleep(350);
    await page.locator('#emergency-review').click();
    await page.waitForFunction(() => (document.querySelector('#v3-modal-box')?.innerText || '').includes('Confirm emergency stop'), null, { timeout: 10000 });
    await sleep(200);
    await addModalSurface('dialog:emergency-review', 'Emergency stop review');
    await closeOverlays();

    await clickSidebarNav('work:goals', 'goals');
    await page.waitForSelector('#v3-view [data-goal-open]', { state: 'visible', timeout: 15000 });
    const openGoalDetail = async () => {
      await page.locator('#v3-view [data-goal-open]').first().click();
      await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 10000 });
      await page.waitForSelector('#v3-modal-box [data-goal-delete]', { state: 'visible', timeout: 10000 });
      await sleep(200);
    };
    await openGoalDetail();
    await addModalSurface('dialog:goal-detail', 'Goal detail');
    await closeOverlays();

    for (const [attr, surfaceId, label] of [
      ['data-goal-history', 'dialog:goal-history', 'Goal history'],
      ['data-goal-progress', 'dialog:goal-progress', 'Goal progress & proof'],
      ['data-goal-edit', 'dialog:goal-edit', 'Goal edit'],
      ['data-goal-workflow', 'dialog:goal-workflow', 'Goal workflow transition'],
    ]) {
      await openGoalDetail();
      const trigger = page.locator(`#v3-modal-box [${attr}]`).first();
      assert.ok(await trigger.count(), `goal detail exposes ${attr}`);
      await trigger.click();
      await sleep(500);
      await addModalSurface(surfaceId, label);
      await closeOverlays();
    }

    await openGoalDetail();
    await page.locator('#v3-modal-box [data-goal-delete]').first().click();
    await sleep(450);
    await addModalSurface('dialog:goal-delete', 'Goal delete confirmation');
    await closeOverlays();

    await page.locator('#v3-view [data-goal-archive]').first().click();
    await sleep(350);
    await addModalSurface('dialog:goal-archive', 'Goal archive confirmation');
    await closeOverlays();

    await page.locator('#v3-view [data-goal-new]').first().click();
    await sleep(350);
    await addModalSurface('dialog:goal-new', 'New goal');
    await closeOverlays();

    await clickSidebarNav('mode:chat', 'chat');
    await page.waitForSelector('#v3-queue-ui [data-queue-toggle]', { state: 'visible', timeout: 15000 });
    if ((await page.locator('#v3-queue-ui [data-queue-toggle]').first().getAttribute('aria-expanded')) !== 'true') {
      await page.locator('#v3-queue-ui [data-queue-toggle]').first().click();
      await sleep(250);
    }
    await page.waitForSelector('#v3-queue-ui [data-queue-delete]', { state: 'visible', timeout: 15000 });
    await page.locator('#v3-queue-ui [data-queue-delete]').first().click();
    await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 10000 });
    await sleep(200);
    await addModalSurface('dialog:queue-delete', 'Queue delete confirmation');
    await closeOverlays();

    await page.locator('#v3-queue-ui [data-queue-edit]').first().click();
    await page.waitForSelector('#v3-queue-ui [data-queue-edit-save]', { state: 'visible', timeout: 10000 });
    await sleep(200);
    addSurface('inline:queue-edit', 'inline', { label: 'Queue inline editor', title: 'Edit queued prompt' }, await scrape(['#v3-queue-ui']));
    await page.locator('#v3-queue-ui [data-queue-edit-cancel]').first().click();
    await sleep(250);

    await page.locator('#v3-account-gear').click();
    await page.waitForSelector('#v3-diagnose', { state: 'visible', timeout: 15000 });
    await sleep(500);
    for (const [buttonId, surfaceId, label] of [
      ['v3-diagnose', 'dialog:diagnose', 'Diagnose Vanthor'],
      ['v3-runtime-diagnostics', 'dialog:runtime-diagnostics', 'Runtime diagnostics'],
      ['v3-runtime-repairs', 'dialog:safe-repairs', 'Diagnostics & safe repairs'],
    ]) {
      await page.locator(`#${buttonId}`).scrollIntoViewIfNeeded();
      await page.locator(`#${buttonId}`).click();
      await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 10000 });
      await sleep(900);
      await addModalSurface(surfaceId, label);
      await closeOverlays();
    }
    evidence.checks.dialogSurfaceIds = surfaceIds.filter((id) => id.startsWith('dialog:') || id.startsWith('inline:'));

    // --- 7. The dialogs were all cancelled: the synthetic fixture is unchanged.
    const goalAfter = runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(seeded.goalId);
    const promptAfter = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.promptId);
    evidence.checks.seededGoalStateAfterDialogInventory = goalAfter?.state ?? null;
    evidence.checks.seededPromptStatusAfterDialogInventory = promptAfter?.status ?? null;
    assert.equal(goalAfter?.state, 'active', 'goal stayed active — no consequential dialog was confirmed');
    assert.equal(promptAfter?.status, 'queued', 'queued prompt stayed queued — no destructive action was confirmed');

    // --- 8. Help-hook gap, "?" trigger, Help Center navigation and source scan.
    const coverage = computeCoverage(inventoryItems);
    const grouped = new Map();
    for (const item of inventoryItems) {
      if (!grouped.has(item.surfaceId)) grouped.set(item.surfaceId, []);
      grouped.get(item.surfaceId).push(item);
    }
    const surfaceSummaries = surfaceIds.map((surfaceId) => {
      const list = grouped.get(surfaceId) || [];
      const descriptor = descriptors.get(surfaceId) || {};
      const surfaceCoverage = computeCoverage(list);
      return {
        surfaceId,
        kind: descriptor.kind || null,
        label: descriptor.label || null,
        title: descriptor.title || null,
        view: descriptor.view || null,
        tab: descriptor.tab || null,
        settingsKey: descriptor.settingsKey || null,
        screenshot: descriptor.screenshot || null,
        controlCount: list.length,
        withHelpHook: surfaceCoverage.withHelpHook,
        missingHelpHooks: surfaceCoverage.missingHelpHooks,
        consequential: surfaceCoverage.consequential,
        disabled: surfaceCoverage.disabled,
      };
    });
    const helpTriggerMatches = inventoryItems.filter((item) =>
      QUESTION_MARK_TRIGGER_RE.test(normalizeLabel(item.label))
      || QUESTION_MARK_TRIGGER_RE.test(normalizeLabel(item.ariaLabel))
      || QUESTION_MARK_TRIGGER_RE.test(normalizeLabel(item.title)));
    const helpNamedControls = inventoryItems.filter((item) =>
      /\bhelp\b|مساعدة/i.test([item.label, item.ariaLabel, item.title].filter(Boolean).join(' ')));
    const helpCenterNavMatches = inventoryItems.filter((item) =>
      HELP_CENTER_NAME_RE.test([item.label, item.ariaLabel, item.title, item.action].filter(Boolean).join(' '))
      || /help[-_]?cent(?:er|re)|helpCenter/i.test(JSON.stringify(item.dataAttributes || {})));
    const dataHelpIdMatches = inventoryItems.filter((item) => item.helpHookKind === 'data-help-id');
    const ariaDescribedByMatches = inventoryItems.filter((item) => (item.ariaDescribedBy || []).length > 0);
    const finalDomDataHelpIdCount = await page.evaluate(() => document.querySelectorAll('[data-help-id]').length);

    const settingsButtonIds = ['v3-diagnose', 'v3-runtime-diagnostics', 'v3-runtime-repairs'];
    const clientFiles = [
      'apps/local-runtime/src/v3-client.js', 'apps/local-runtime/src/v3-shell.js',
      'apps/local-runtime/src/pluginDiscover.js', 'apps/local-runtime/src/updateCenter.js',
      'apps/local-runtime/src/sidebarModel.js',
    ];
    let dataHelpIdOccurrences = 0;
    let helpCenterNameOccurrences = 0;
    for (const relative of clientFiles) {
      const text = readFileSync(join(REPO_ROOT, relative), 'utf8');
      dataHelpIdOccurrences += (text.match(/data-help-id/g) || []).length;
      helpCenterNameOccurrences += (text.match(/help\s*cent(?:er|re)|Help Center|مركز المساعدة/gi) || []).length;
    }
    const sourceScan = { files: clientFiles, dataHelpIdOccurrences, helpCenterNameOccurrences };
    evidence.sourceScan = sourceScan;

    evidence.counts = coverage;
    evidence.helpUi = {
      dataHelpIdControls: coverage.helpHookKinds.dataHelpId,
      ariaDescribedByControls: ariaDescribedByMatches.length,
      ariaDescribedByHelpControls: coverage.helpHookKinds.ariaDescribedByToHelp,
      dataHelpIdElementsInFinalDom: finalDomDataHelpIdCount,
      dataHelpIdSourceOccurrences: dataHelpIdOccurrences,
      ariaDescribedByInlineHintExamples: ariaDescribedByMatches.filter((item) => (item.ariaDescribedBy || []).some((id) => /help/i.test(id))).map((item) => ({ surfaceId: item.surfaceId, label: item.label, ariaDescribedBy: item.ariaDescribedBy })).slice(0, 12),
      helpNamedControls: helpNamedControls.map((item) => ({ surfaceId: item.surfaceId, label: item.label, role: item.role, action: item.action })),
      questionMarkHelpTriggers: helpTriggerMatches.map((item) => ({ surfaceId: item.surfaceId, label: item.label, role: item.role, action: item.action })),
      helpCenterNavigationCandidates: helpCenterNavMatches.map((item) => ({ surfaceId: item.surfaceId, label: item.label, role: item.role, action: item.action })),
      helpCenterNavigation: helpCenterNavMatches.length > 0,
      helpCenterNameSourceOccurrences: helpCenterNameOccurrences,
      questionMarkTriggerCount: helpTriggerMatches.length,
      noHelpCenterNavigationCurrently: helpCenterNavMatches.length === 0,
      noQuestionMarkHelpTriggerCurrently: helpTriggerMatches.length === 0,
    };
    evidence.inventory = {
      schema: 'shall.v10.help-ui-inventory.v1',
      generatedAt: new Date().toISOString(),
      fields: ['surfaceId', 'label', 'role', 'action', 'helpId', 'consequential', 'disabled'],
      fieldNotes: {
        surfaceId: 'stable surface identifier assigned by this inventory (shell/view/settings/dialog)',
        label: 'DOM-derived accessible label approximation (aria-label, aria-labelledby, label, placeholder, innerText, title, id)',
        role: 'explicit role attribute, else derived from tag/input type',
        action: 'stable action identity from a data-* attribute or id/name, e.g. data-goal-delete=goal_...',
        helpId: 'data-help-id on the element or nearest ancestor; null means none',
        consequential: 'heuristic flag from a side-effect verb in the label/action/id or danger class; not a semantic proof',
        disabled: 'HTML disabled or aria-disabled=true',
      },
      surfaceCount: surfaceIds.length,
      controlCount: inventoryItems.length,
      coverage,
      surfaces: surfaceSummaries,
      items: inventoryItems,
    };
    evidence.checks.inventoryNonEmpty = inventoryItems.length > 0;
    evidence.checks.visibleControlCount = inventoryItems.length;
    evidence.checks.renderedDisabledControlCount = coverage.disabled;
    evidence.checks.renderedConsequentialControlCount = coverage.consequential;
    evidence.checks.questionMarkHelpTriggerCount = helpTriggerMatches.length;
    evidence.checks.helpCenterNavigationCandidateCount = helpCenterNavMatches.length;
    evidence.checks.dataHelpIdElementsInFinalDom = finalDomDataHelpIdCount;
    evidence.checks.finalUrl = page.url().replace(base, 'http://127.0.0.1:<port>');
    // The isolated temp profile has no SHALL_UPDATE_ROOT: the honest update
    // status answer is HTTP 503 and the browser logs it as a resource error.
    // That is the only expected network/console error category in this run.
    const expectedUpdate503 = evidence.diagnostics.httpErrors.filter((entry) => entry.includes('/api/v1/updates/status')).length;
    const unexpectedHttpErrors = evidence.diagnostics.httpErrors.filter((entry) => !entry.includes('/api/v1/updates/status'));
    evidence.diagnostics.expected = expectedUpdate503
      ? [{ status: 503, path: '/api/v1/updates/status', reason: 'no SHALL_UPDATE_ROOT in the isolated temp profile — honest unavailable update status' }]
      : [];
    evidence.diagnostics.unexpectedHttpErrors = unexpectedHttpErrors;
    evidence.checks.pageErrorCount = evidence.diagnostics.pageErrors.length;
    evidence.checks.consoleErrorCount = evidence.diagnostics.consoleErrors.length;
    evidence.checks.expectedOfflineUpdate503Count = expectedUpdate503;
    assert.equal(evidence.diagnostics.pageErrors.length, 0, `no uncaught page errors: ${JSON.stringify(evidence.diagnostics.pageErrors)}`);

    // Deep controls the brief asks about must really be rendered in the survey.
    const bySurface = new Map();
    for (const item of inventoryItems) { if (!bySurface.has(item.surfaceId)) bySurface.set(item.surfaceId, []); bySurface.get(item.surfaceId).push(item); }
    const labelsFor = (surfaceId) => (bySurface.get(surfaceId) || []).map((item) => item.label);
    assert.ok((bySurface.get('view:goals') || []).some((item) => item.action.startsWith('data-goal-archive')), 'goals surface has a real goal action');
    assert.ok(labelsFor('dialog:emergency-review').some((label) => /Confirm and request this stop/i.test(label)), 'emergency review shows the consequential confirm button');
    assert.ok((bySurface.get('dialog:emergency-review') || []).some((item) => item.consequential && /Confirm and request this stop/i.test(item.label)), 'emergency confirm is flagged consequential');
    assert.ok(labelsFor('dialog:goal-delete').some((label) => /Delete goal/i.test(label)), 'goal delete dialog shows its confirm');
    assert.ok(labelsFor('dialog:queue-delete').some((label) => /Delete from queue/i.test(label)), 'queue delete dialog shows its confirm');
    assert.ok(coverage.disabled > 0, 'rendered disabled controls were captured');
    assert.ok(labelsFor('view:plugins:health').length > 0, 'Health Center surface captured real controls');

    // --- 9. Assertions: baseline is honestly RED because there are no hooks.
    for (const item of inventoryItems) {
      for (const required of ['surfaceId', 'label', 'role', 'action', 'helpId', 'consequential', 'disabled']) assert.ok(required in item, `inventory field ${required} present on ${JSON.stringify({ surfaceId: item.surfaceId, label: item.label })}`);
      assert.ok(item.label.length > 0);
      assert.ok(item.role.length > 0);
      assert.ok(item.action.length > 0);
      assert.equal(typeof item.consequential, 'boolean');
      assert.equal(typeof item.disabled, 'boolean');
    }
    assert.equal(coverage.totalControls, inventoryItems.length);
    assert.equal(coverage.withHelpHook + coverage.missingHelpHooks, coverage.totalControls);
    // Post-wiring (SW-330): real Help Center UI + contextual `?` hooks exist.
    // Coverage is a deliberate partial, so the overall gate stays RED — no
    // blanket hook (e.g. data-help-id on a whole container) was added to game it.
    assert.ok(coverage.withHelpHook > 0, 'post-wiring: rendered controls have real stable help hooks');
    assert.equal(coverage.helpHookKinds.dataHelpId, coverage.withHelpHook, 'counted hooks are data-help-id hooks');
    assert.ok(coverage.missingHelpHooks > 0, 'partial wiring only: most controls remain intentionally unhooked');
    assert.ok(coverage.withHelpHook < coverage.totalControls, 'help coverage is partial, not 824/824');
    assert.equal(coverage.ok, false, 'overall help-hook gate is still RED (partial coverage)');
    assert.equal(coverage.status, 'RED');
    assert.ok(coverage.surfacesWithAnyHelpHook > 0, 'some rendered surfaces now have help hooks');
    // SW-338 H04/H08 expansion: tighten the post-wiring floor (it was > 0).
    // The mixed shape is deliberate: a per-control data-help-id map for the
    // main surfaces and a contextual "?" only where the source entry is
    // consequential. The overall gate stays RED because routine/low-risk
    // controls remain intentionally unmapped.
    assert.ok(coverage.withHelpHook >= 850, `SW-351 remaining-hooks: at least 850 rendered controls carry a real help hook (got ${coverage.withHelpHook}/${coverage.totalControls})`);
    assert.ok(coverage.helpHookCoveragePercent >= 90, `SW-351 remaining-hooks: hook coverage is at least 90% (got ${coverage.helpHookCoveragePercent}%)`);
    assert.ok(coverage.surfacesWithAnyHelpHook >= 60, `SW-351 remaining-hooks: at least 60 rendered surfaces have help hooks (got ${coverage.surfacesWithAnyHelpHook})`);
    assert.ok(coverage.missingHelpHooks > 0 && coverage.status === 'RED', 'routine/low-risk controls stay intentionally unmapped — still not full coverage');
    for (const requiredHelpId of [
      'chat.send', 'chat.attach', 'ui.surface.backlog', 'goal.verify', 'goals.pause',
      'surface.settings.plugins', 'settings.plugins.grant', 'diagnostics.check',
      'schedules.create', 'artifact.share', 'settings.models.routing', 'ui.model.install',
      'ui.mission.overview', 'ui.diagnostics.repairs',
      'ui.home.briefing', 'ui.account.sessions', 'ui.chat.outbox', 'ui.surface.game',
      'ui.settings.language', 'ui.updates.unavailable', 'model.discover', 'settings.permissions.mode',
      'ui.stopControl.refresh',
      'power-recovery.panel', 'power-recovery.readiness', 'power-recovery.capability.wake',
      'power-recovery.state.unreachable', 'power-recovery.relay', 'power-recovery.matrix.intel',
    ]) {
      assert.ok(dataHelpIdMatches.some((item) => item.helpId === requiredHelpId), `SW-351 remaining-hooks: rendered hook for ${requiredHelpId}`);
    }
    // SW-627: the owner-only Device Power & Recovery panel is rendered in the
    // routed remote view. Its 12 readiness + 9 capability + 7 state rows get
    // contextual ? triggers; the panel, refresh, relay, matrix/Intel and the
    // Limits disclosure are hooked too. The four legacy remote-view controls
    // without a hook are pre-existing and remain honest H08 gaps.
    assert.ok(surfaceIds.includes('view:remote'), 'SW-627 PWR remote view surface enumerated');
    const pwrPanelItems = inventoryItems.filter((item) => item.surfaceId === 'view:remote'
      && (String(item.helpId || '').startsWith('power-recovery') || item.helpId === 'surface.power-recovery'));
    const pwrTriggered = pwrPanelItems.filter((item) => String(item.action || '').startsWith('data-help-trigger=power-recovery'));
    assert.ok(pwrTriggered.length >= 18, `SW-627 PWR contextual ? triggers rendered (got ${pwrTriggered.length})`);
    for (const id of ['power-recovery.panel', 'power-recovery.readiness', 'power-recovery.capabilities',
      'power-recovery.states', 'power-recovery.relay', 'power-recovery.matrix', 'power-recovery.matrix.intel',
      'power-recovery.capability.wake', 'power-recovery.capability.workload_transfer',
      'power-recovery.readiness.independent_relay', 'power-recovery.state.unreachable']) {
      assert.ok(pwrTriggered.some((item) => item.action === `data-help-trigger=${id}`), `SW-627 PWR ? trigger for ${id}`);
    }
    const pwrRefresh = inventoryItems.find((item) => item.surfaceId === 'view:remote' && item.action === 'data-power-recovery-refresh=1');
    assert.ok(pwrRefresh && pwrRefresh.helpId === 'power-recovery.readiness' && pwrRefresh.helpHookKind === 'data-help-id', 'SW-627 PWR refresh hooked to power-recovery.readiness');
    // Per-action, not container-level: every rendered per-row plugin action that
    // is not a filter carries its own data-help-id on the button itself.
    const healthRowActions = inventoryItems.filter((item) => item.surfaceId === 'view:plugins:health'
      && item.dataAttributes['data-plugin-health-action']
      && item.dataAttributes['data-plugin-health-action'] !== 'set-state');
    assert.ok(healthRowActions.length >= 100, `Plugin Health Center per-row action count (got ${healthRowActions.length})`);
    assert.ok(healthRowActions.every((item) => item.helpHookVia === 'self' && item.helpId), 'every per-row Plugin Health action carries its own data-help-id');
    const discoverActions = inventoryItems.filter((item) => item.surfaceId === 'view:plugins:discover'
      && ['open', 'primary'].includes(item.dataAttributes['data-pd-action']));
    assert.ok(discoverActions.length >= 70, `Plugin discover per-card action count (got ${discoverActions.length})`);
    assert.ok(discoverActions.every((item) => item.helpHookVia === 'self' && item.helpId), 'every per-card Plugin discover open/primary action carries its own data-help-id');
    // SW-527: the w478 Project Health controls now carry dedicated helpIds and a
    // contextual ? sibling; the select is no longer in the missing denominator.
    const projectHealthControls = inventoryItems.filter((item) => /^data-v7ph-/.test(String(item.action || '')));
    assert.equal(projectHealthControls.length, 2, `Project Health adds exactly 2 rendered controls (got ${projectHealthControls.length})`);
    const phRefresh = projectHealthControls.find((item) => item.action === 'data-v7ph-refresh');
    assert.ok(phRefresh && phRefresh.helpId === 'ui.v7.projectHealth.refresh' && phRefresh.helpHookVia === 'self' && phRefresh.helpHookKind === 'data-help-id', 'Project Health refresh button is self-hooked to its dedicated helpId');
    const phProject = projectHealthControls.find((item) => item.action === 'data-v7ph-project');
    assert.ok(phProject && phProject.helpId === 'ui.v7.projectHealth.project' && phProject.helpHookVia === 'self' && phProject.helpHookKind === 'data-help-id', 'Project Health project <select> is self-hooked to its dedicated helpId');
    assert.ok((phProject.ariaDescribedBy || []).includes('v3-v7-project-health-note'), 'Project Health select still references the read-only note');
    for (const helpId of ['ui.v7.releaseProvenance.open', 'ui.v7.releaseProvenance.refresh', 'ui.v7.contextQuality.refresh', 'ui.v7.projectHealth.refresh', 'ui.v7.projectHealth.project']) {
      assert.ok(inventoryItems.some((item) => item.helpHookKind === 'data-help-id' && item.helpId === helpId), `SW-527 rendered hook for ${helpId}`);
      assert.ok(inventoryItems.some((item) => item.action === `data-help-trigger=${helpId}`), `SW-527 ? trigger for ${helpId}`);
    }
    assert.ok(dataHelpIdMatches.length > 0);
    assert.ok(finalDomDataHelpIdCount > 0, 'rendered DOM contains data-help-id hooks');
    assert.ok(dataHelpIdOccurrences > 0, 'v3-client source contains data-help-id hooks');
    assert.ok(helpCenterNameOccurrences > 0, 'v3-client source names the Help Center');
    assert.ok(helpCenterNavMatches.length > 0, 'UI Help Center navigation exists');
    assert.ok(helpTriggerMatches.length > 0, 'contextual "?" help triggers exist');
    assert.equal(evidence.helpUi.helpCenterNavigation, true);
    assert.equal(evidence.helpUi.noHelpCenterNavigationCurrently, false);
    assert.equal(evidence.helpUi.noQuestionMarkHelpTriggerCurrently, false);
    assert.ok(dataHelpIdMatches.some((item) => item.helpId === 'help.center' || item.helpId === 'chat.model' || item.helpId === 'settings.permissions.mode'), 'at least one named high-risk/Help Center hook is rendered');
    assert.ok(surfaceIds.filter((id) => id.startsWith('view:')).length >= 25, 'main view surfaces enumerated');
    assert.ok(surfaceIds.filter((id) => id.startsWith('settings:')).length >= 28, 'settings surfaces enumerated');
    assert.ok(surfaceIds.filter((id) => id.startsWith('dialog:')).length >= 12, 'dialog surfaces enumerated');
    assert.ok(surfaceIds.includes('view:plugins:health'), 'Plugin Health Center is an enumerated view surface');
    assert.ok(surfaceIds.includes('dialog:goal-delete'), 'consequential goal-delete dialog enumerated');
    assert.ok(surfaceIds.includes('dialog:queue-delete'), 'consequential queue-delete dialog enumerated');
    assert.ok(surfaceIds.includes('dialog:emergency-review'), 'emergency confirmation dialog enumerated');
    evidence.checks.requiredSurfacePresence = true;

    // Live negative control: adding a synthetic data-help-id to one real record
    // that is currently UNHOOKED must flip its classification and increment the
    // hooked count by exactly one (detector not vacuous after real hooks exist).
    const missingIndex = inventoryItems.findIndex((item) => !item.helpHookKind);
    assert.ok(missingIndex >= 0, 'live negative control: at least one real unhooked control exists');
    const hookedClone = { ...inventoryItems[missingIndex], helpId: 'help.synthetic.negative-control', helpHookVia: 'self', helpHookKind: 'data-help-id' };
    const partialItems = inventoryItems.map((item, index) => (index === missingIndex ? hookedClone : item));
    const partial = computeCoverage(partialItems);
    const green = computeCoverage(inventoryItems.map((item) => ({ ...item, helpId: 'help.synthetic.all', helpHookKind: 'data-help-id' })));
    assert.equal(partial.withHelpHook, coverage.withHelpHook + 1, 'negative control: one synthetic hook increments the hooked count by exactly one');
    assert.equal(partial.missingHelpHooks, coverage.missingHelpHooks - 1);
    assert.equal(partial.withHelpHook + partial.missingHelpHooks, inventoryItems.length);
    assert.equal(partial.status, 'RED');
    assert.equal(green.withHelpHook, inventoryItems.length);
    assert.equal(green.missingHelpHooks, 0);
    assert.equal(green.status, 'GREEN');
    evidence.negativeControl = {
      description: 'live negative control: clone one real currently-unhooked record and add a synthetic data-help-id (count must rise by exactly one); then hook all',
      baseline: { total: coverage.totalControls, withHelpHook: coverage.withHelpHook, missingHelpHooks: coverage.missingHelpHooks, status: coverage.status },
      oneSyntheticHook: { total: partial.totalControls, withHelpHook: partial.withHelpHook, missingHelpHooks: partial.missingHelpHooks, status: partial.status },
      allSyntheticHooks: { total: green.totalControls, withHelpHook: green.withHelpHook, missingHelpHooks: green.missingHelpHooks, status: green.status },
      baselineRedToGreenOnAuthorityChange: coverage.status === 'RED' && partial.status === 'RED' && green.status === 'GREEN',
    };
    evidence.gaps = {
      baselineStatus: coverage.status,
      baselineRed: coverage.ok === false,
      missingHelpHooks: coverage.missingHelpHooks,
      missingHelpHookSurfaceIds: coverage.missingHelpHookSurfaceIds,
      surfacesAllMissing: coverage.surfacesAllMissing,
      helpUiExists: helpCenterNavMatches.length > 0 || helpTriggerMatches.length > 0,
      helpCenterNavigationExists: helpCenterNavMatches.length > 0,
      questionMarkHelpTriggerExists: helpTriggerMatches.length > 0,
      partialCoverage: coverage.withHelpHook > 0 && coverage.missingHelpHooks > 0,
      statement: 'Post-expansion (SW-338 / H04 / H08): the rendered UI now has Help Center navigation, expanded per-control data-help-id hooks across the main surfaces and contextual "?" triggers for consequential controls. The overall gate stays RED because routine/low-risk controls are still intentionally unhooked (see docs/implementation/workstreams/v10-h08-help-hooks-expansion.md). Negative controls below are unchanged.',
    };

    evidence.limits = [
      'Headless Chromium only at 1440×900 light theme: no physical display, native WKWebView, screen reader or mobile pass in this evidence.',
      'DOM semantics are a deterministic HTML scrape (button/a/input/select/textarea/summary/role/aria-label/title/data-*); an accessible-name approximation from DOM order is not a screen-reader announcement test.',
      'Inventory is the rendered baseline for a fresh synthetic owner project after seeding one synthetic goal + one queued prompt via the signed-in owner cookie. Empty-state-only surfaces and other seeded datasets may render different controls.',
      'A bounded, non-mutating dialog set was opened and cancelled (account menu, sessions, emergency + review, goal detail/history/progress/edit/workflow/delete/archive/new, queue delete, inline queue edit, diagnose, runtime diagnostics and safe repairs). Every other dialog in the large client (plugins install detail, schedules, remotes, sharing, artifacts, etc.) is NOT claimed covered.',
      'consequential is a heuristic flag (side-effect verb in label/action/id or danger class), not a semantic proof of impact.',
      'The main surface set is DOM-discovered from the sidebar (all modes, mode views, work/tool entries) plus all DOM-discovered Settings nav destinations and the canonical registry. Links to views outside the sidebar (e.g. Missions, Reality) are not traversed as separate surfaces.',
      'Source scan is supporting evidence only (five runtime client files) and is not a substitute for the rendered inventory.',
      'Post-expansion re-run (SW-338): Help Center UI, contextual ? triggers and an expanded per-control data-help-id map exist (real counts above). The overall gate stays RED because routine/low-risk controls remain unhooked; this is not full H04/H08 coverage.',
      'SW-388 re-run: this inventory deliberately does NOT click "Check stop control status". Only the on-demand Stop Control pre-read control (Check stop control status) and its contextual ? were visible at snapshot time and are counted in settings:v7-controls; the loaded Stop Control status/forms/dialogs/reauth/step-up controls are covered separately by the opt-in v10-stop-control-help-hooks live test, not counted here. The 20 baseline v10-help-ui-inventory screenshots were not regenerated in this evidence run (none are referenced as new evidence).',
      'SW-527 refresh: re-run at base 1f0153e8 after v3-client added dedicated contextual help hooks for Release Provenance (open + refresh), Context Quality (refresh) and Project Health (refresh + project select). Each now has a dedicated helpId anchored to the new v1.4.0 articles and a sibling ? trigger; the Project Health select is no longer one of the missing hooks. Loaded-state report disclosures only render after an explicit owner click and are NOT in this denominator. No screenshots were regenerated in this refresh.',
      'SW-596 refresh: re-run at base 941e30e5 with v1.4.2 helpIds wired for the unified Workspace tree (workspace.tree, .smart-views, .archive, .restore, .move), rich responses (rich.response, .tables, .copy, .columns, .bidi; emitted by @shall/shall-render only when a response has output), shipped Steer (chat.steer/chat.steer.disabled) and isolated restore (existing backup.restore metadata). Rich-response controls are not in this inventory (the synthetic fixture has no completed assistant output in the chat surface); they are covered by the opt-in scroll/rich tests and the new v10-help-hooks-scroll test. Account security has no dedicated helpId/article in v1.4.2 and is deliberately not wired. No screenshots were regenerated in this refresh.',
      'SW-614 refresh: re-run at base 3d6c355d with the Help source v1.4.3 / pure contextual registry sync. The owner Settings → Account security card (not a settings-nav destination, so missed by the earlier nav-keyed loop) and its enabled confirmation dialogs (grant consent, revoke, delete) are now scraped; each keeps its data-help-id and sibling ? trigger. `withdrawConsent` starts honestly disabled until consent is granted, so its dialog is NOT opened in this fresh read-only fixture (the disabled control itself is counted and hooked). No dialog was confirmed; no account-security state changed. Screenshots were not regenerated for the committed evidence (the run set no screenshot dir).',
      'The signed-out/local "Help & connection diagnostics" dialog (diagnostics, not a Help Center) is outside this signed-in owner inventory.',
      'SW-627 refresh: re-run after the Help v1.4.4 pure-registry sync (all 101 embedded helpIds incl. the 39 PWR-10 ids) and the Device Power & Recovery contextual hook specs. The routed owner-only remote view (direct URL; the simple-mode sidebar hides it) is now enumerated as view:remote. It adds 43 rendered controls incl. the PWR panel: panel/refresh, 12 readiness rows, 9 capability rows, 7 state badge triggers (only the current state is rendered), relay, matrix + Intel row and the Limits disclosure; 37 rendered remote-view records carry a PWR helpId and 35 PWR ? triggers render (triggers are counted as controls too). The four pre-existing legacy remote-view controls (relay address, permission profile, Save relay address, New pairing code) remain unhooked; no PWR action exists or was clicked, and the panel made its single on-open GET. The plugin discovery fixture (Git/Ollama health) varies by 2 controls across runs; committed counts are from this run. No screenshots were regenerated.',
      'Evidence contains synthetic fixture names/emails only; no real owner data, credentials, screenshots of real content, or external calls.',
    ];

    evidence.ok = true;
  } catch (error) {
    evidence.error = { message: String(error && error.message || error).slice(0, 2000), stack: String(error && error.stack || '').slice(0, 4000) };
    throw error;
  } finally {
    try { if (page && !page.isClosed()) await page.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') idp.close(); } catch { /* best effort */ }
    try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots;
    evidence.tests = {
      file: 'apps/local-runtime/test/v10-h08-help-ui-inventory.test.js',
      optIn: RUN_LIVE, defaultRun: 'pure classifier negative control runs; live Chromium inventory is skipped unless SHALL_V10_HELP_UI_INVENTORY=1',
      thisRun: 'live Chromium inventory (SHALL_V10_HELP_UI_INVENTORY=1)',
    };
    let serialized = JSON.stringify(evidence, null, 2);
    if (ownerSessionCookie && serialized.includes(ownerSessionCookie)) serialized = serialized.split(ownerSessionCookie).join('[redacted-session-cookie]');
    if (serialized.includes(CLIENT_SECRET)) serialized = serialized.split(CLIENT_SECRET).join('[redacted-test-only-secret]');
    if (serialized.includes(CLIENT_SECRET) || (ownerSessionCookie && serialized.includes(ownerSessionCookie))) {
      evidence.redaction = 'redaction failed';
    }
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);

    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});
