// V6.5 live UI E2E — REAL headless Chromium against an isolated in-process runtime.
//
// Default test runs skip this (like the other opt-in live GUI probes): it needs
// playwright-core and a Chromium/Chrome executable. Run it explicitly:
//
//   SHALL_V65_LIVE_UI_E2E=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_V65_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V65_E2E_EVIDENCE=reports/evidence/v65-live-ui-e2e-2026-12-21.json \
//   node --test apps/local-runtime/test/v65-live-ui-e2e.test.js
//
// What it proves with the unified-sidebar UI (no mocks, real routes):
//   - boot with no console/page errors on a configured update root;
//   - the grouped sidebar from sidebarModel.js: context selects, exactly the three
//     mode entries Chat / Code / Game Studio, Work, Tools and the per-mode views,
//     exactly one route-derived aria-current (Settings: documented zero), and no
//     legacy primary/header/nav/workspace/conversation strip left to duplicate it;
//   - sidebar mode switches, Work/Tool/mode-view navigation, and returning to
//     Chat from a shared panel by clicking its mode;
//   - Settings → Updates & Versions renders the real 1.0.0 install and the real
//     check → preview (1.1.0) flow, with one status request per Settings open and
//     the one-time consent token never present in the DOM/localStorage;
//   - Plugins → Discover renders 40 grouped rows (8 groups) from the real
//     /api/v1/plugins/catalog + /api/v1/plugins/adapters/status, honest per-card
//     states, search, group filter, layout, detail + Escape;
//   - composer Tools picker is empty before enablement and lists the 2 real
//     git.status/git.diff tools after installing+enabling git through the API;
//   - inline queue tray + Goal button appear; choosing a Goal for the next prompt
//     attaches it once (goalId sent), then clears (next prompt goalId null);
//   - quick theme (light↔dark) and language (en↔ar RTL) toggle immediately with
//     localized aria/title labels; logo motion System/On/Off incl. the documented
//     "explicit On overrides reduced motion" policy;
//   - missing SHALL_UPDATE_ROOT shows the honest error (its standard browser
//     503 network log is the ONE expected console entry, not a JS error);
//   - mobile 390×844 has no horizontal overflow and the drawer quick controls work.
//
// No owner state is used: temp data dir + in-memory DB + dynamic port + temp
// update root/source; the owner SHALL_* environment is cleared for the duration.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

// V7.1 P0-12 (SW-484): the update routes are behind the fail-closed signing
// gate. Use the same synthetic per-process Ed25519 test kit as the other
// update E2E files; the gate stays enforced (unsigned candidates 503).
const TEST_SIGNING = createUpdateSigningTestKit({
  keyId: 'w761-v65-live-ui-key', signerId: 'w761-v65-live-ui-publisher', teamId: 'TEAM-W761-V65-LIVE-UI',
});
const TEST_TRUST = TEST_SIGNING.updateSigningTrust;

const RUN_LIVE = process.env.SHALL_V65_LIVE_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    // Existing Playwright install on this workstation (created by the V6.4 UI smoke).
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live GUI: set SHALL_V65_LIVE_UI_E2E=1 (and SHALL_PLAYWRIGHT_CORE_PATH if playwright-core is not resolvable)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

test('V6.5 live UI E2E — real headless Chromium against an isolated temp runtime', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v65-live-ui-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V65 Live UI E2E Owner';

  const { createApp } = await import('../src/app.js');
  const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');
  const { toPluginManifest } = await import('../../../packages/shall-plugins/src/catalog.js');
  const { serve } = await import('@hono/node-server');

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-live-ui-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  const installRoot = join(tempBase, 'install');
  const sourceRoot = join(tempBase, 'candidate');

  // Real local update fixture: initialized 1.0.0 install + a valid 1.1.0 candidate.
  const init = initializeInstall({
    root: installRoot, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
    files: { 'main.js': 'export const version = "1.0.0";\n' },
  });
  assert.equal(init.ok, true, `initializeInstall: ${JSON.stringify(init)}`);
  mkdirSync(join(sourceRoot, 'payload'), { recursive: true });
  const candidateBytes = Buffer.from('export const feature = "v65-live-ui-e2e";\n');
  writeFileSync(join(sourceRoot, 'payload', 'feature.js'), candidateBytes);
  writeFileSync(join(sourceRoot, 'manifest.json'), JSON.stringify({
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0',
    releasedAt: '2026-12-21T12:00:00.000Z', notes: 'Synthetic V6.5 live UI E2E candidate',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [{
      path: 'payload/feature.js', target: 'lib/feature.js',
      sha256: createHash('sha256').update(candidateBytes).digest('hex'), bytes: candidateBytes.length,
    }],
  }));
  // Detached synthetic-key signature required by the route signing gate.
  TEST_SIGNING.signCandidate(sourceRoot);
  process.env.SHALL_UPDATE_ROOT = installRoot;
  process.env.SHALL_UPDATE_SOURCE_DIR = sourceRoot;

  let runtime = null;
  let server = null;
  let browser = null;
  let base = '';
  let ws = '';
  let projectId = '';
  let goalId = '';
  const evidence = {
    kind: 'v65-live-ui-e2e',
    startedAt,
    browser: null,
    runtime: { port: null, dataDirIsTemp: true, db: ':memory:', schedulerStarted: false, candidateVersion: '1.1.0', installedVersion: '1.0.0' },
    checks: {},
    defectsFoundAndFixed: [],
    reconciliation: {
      base: 'b14eb45 (w74 unified sidebar IA merged)',
      summary: 'The opt-in w68 E2E still clicked the removed legacy strips (#v3-nav, #v3-primary-tabs, #v3-header-tabs). It now drives the sidebarModel.js IA: [data-sidebar-id="mode:*"] / "work:*" / "tool:*" / "modeView:*", plus #v3-account-gear for Settings (outside the model IA). It asserts group order, exact Chat/Code/Game Studio labels, Work/Tools/per-mode views, exactly one route-derived aria-current on IA routes (Settings: documented zero), no legacy strip left in the DOM, and mobile drawer open/navigate/inert.',
      productCodeChanged: false,
    },
    limits: [
      'Chromium headless only (desktop 1440×900 + mobile 390×844 emulation); no physical phone, screen reader or native WKWebView pass.',
      'Update flow stops after preview/Ready-to-install; apply/rollback were not clicked in the browser (real engine flows stay covered by v65-plugin-update-api.test.js / v64-updates.test.js).',
      'Plugin tool list proves the git adapter installed/enabled through the existing API on a temp DB only; prompt tool include/exclude is still client-side (documented V6.5 limit).',
      'Missing SHALL_UPDATE_ROOT path necessarily logs the browser standard "Failed to load resource: 503" console entry for the real 503 status probe; it is counted/expected and there are no JS/page errors. Configured-root path has zero console errors.',
      'Adapter health is machine-dependent: state counts are asserted against the live /api/v1/plugins/adapters/status payload (7 local records) and the catalog snapshot note, not hard-coded readiness.',
      'Unified sidebar labels come from sidebarModel.js and localize for Arabic (w80: Chat → الدردشة etc.); the locale check asserts dir=rtl, localized quick-control/static-shell labels, the localized Settings heading and the Arabic sidebar label, with the single aria-current unchanged.',
      'Settings is outside the sidebar model IA: w74 deliberately yields zero aria-current there (asserted). Every IA route tested has exactly one, and the suite never observes more than one.',
      'A cross-experience mode click uses the reducer switchExperience, which restores that experience\'s last local view (existing v62 navigation behaviour). The w68 "leave a shared panel via the experience entry" case is covered with the Chat mode entry from Plugins.',
    ],
  };

  try {
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, updateSigningTrust: TEST_TRUST });
    ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const requestJson = async (path, { method = 'GET', body } = {}) => {
      const res = await fetch(base + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body: json };
    };

    const projectRes = await requestJson('/api/v1/projects', { method: 'POST', body: { workspaceId: ws, name: 'V65 Live UI E2E Project' } });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    projectId = projectRes.body.project.id;
    const goalRes = await requestJson('/api/v1/goals', {
      method: 'POST',
      body: { projectId, title: 'Ship live UI', objective: 'Verify the merged UI live end to end', acceptanceCriteria: [{ text: 'Live UI verified' }], priority: 'normal' },
    });
    assert.equal(goalRes.status, 201, JSON.stringify(goalRes.body));
    goalId = goalRes.body.goal.id;
    const goalActivate = await requestJson(`/api/v1/goals/${goalId}/activate`, { method: 'POST', body: {} });
    assert.equal(goalActivate.status, 200, JSON.stringify(goalActivate.body));

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const newContext = (options) => browser.newContext(options);
    const track = (page) => {
      const state = { consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], updateStatusRequests: [] };
      page.on('console', (msg) => { if (msg.type() === 'error') state.consoleErrors.push(msg.text()); });
      page.on('pageerror', (err) => state.pageErrors.push(err.message));
      page.on('response', (res) => {
        if (res.status() >= 400) state.serverErrors.push(`${res.status()} ${res.url()}`);
        if (res.url().endsWith('/api/v1/updates/status')) state.updateStatusRequests.push(res.status());
      });
      page.on('requestfailed', (req) => state.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
      return state;
    };
    const shot = async (page, name, options = {}) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name), ...options });
    };
    const scrollTop = (page) => page.evaluate(() => {
      // #v3-view is the real scroll container (the window itself does not scroll).
      for (const sel of ['#v3-view', '#v3-panel-body']) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const previous = el.style.scrollBehavior;
        el.style.scrollBehavior = 'auto';
        el.scrollTop = 0;
        el.style.scrollBehavior = previous;
      }
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    });
    const chatUrl = (pid) => `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(pid)}`;
    const waitBoot = async (page) => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('#v3-account-button')?.innerText.includes('Local workspace'), null, { timeout: 30000 });
    };
    // The unified sidebar (w74) is rendered from sidebarModel.js. Read its
    // structure + the ONE route-derived aria-current from the live DOM.
    const readSidebar = (target = page) => target.evaluate(() => {
      const text = (sel) => [...document.querySelectorAll(sel)].map((e) => (e.querySelector('.sidebar-label')?.textContent || e.textContent || '').trim());
      const sidebar = document.querySelector('#v3-sidebar');
      const pageCurrent = [...document.querySelectorAll('[aria-current="page"]')].map((e) => ({
        sidebarId: e.dataset?.sidebarId || null, tag: e.tagName, id: e.id || null,
      }));
      // W761-F6: with the unified tree active the conversation route's current
      // marker lives on the tree row (data-tree-current), not on a hidden
      // legacy sidebar conversation entry.
      const treeCurrentKeys = [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-current="true"]')]
        .map((e) => e.dataset.treeOpen || e.dataset.treeKey || null);
      const sidebarIds = [...document.querySelectorAll('#v3-sidebar [data-sidebar-id]')].map((e) => e.dataset.sidebarId);
      const bottom = document.querySelector('#v3-bottom');
      return {
        sidebarModelClass: Boolean(sidebar?.classList.contains('sidebar-model')),
        sidebarHost: Boolean(document.querySelector('#v3-sidebar-groups[data-sidebar-model="v1"]')),
        groupIds: [...document.querySelectorAll('#v3-sidebar-groups [data-sidebar-group]')].map((g) => g.dataset.sidebarGroup),
        treePane: Boolean(document.querySelector('#v3-workspace-tree-host .wt-pane[data-tree-pane="1"]')),
        modes: text('#v3-sidebar [data-sidebar-kind="mode"]'),
        modeIds: [...document.querySelectorAll('#v3-sidebar [data-sidebar-kind="mode"]')].map((e) => e.dataset.sidebarId),
        modeTabs: [...document.querySelectorAll('#v3-sidebar [data-sidebar-kind="mode"]')].map((e) => e.dataset.primaryTab),
        quick: text('#v3-sidebar [data-sidebar-group="quickActions"] [data-sidebar-id]'),
        work: text('#v3-sidebar [data-sidebar-group="work"] [data-sidebar-id]'),
        workIds: [...document.querySelectorAll('#v3-sidebar [data-sidebar-group="work"] [data-sidebar-id]')].map((e) => e.dataset.sidebarId),
        tools: text('#v3-sidebar [data-sidebar-group="tools"] [data-sidebar-id]'),
        toolIds: [...document.querySelectorAll('#v3-sidebar [data-sidebar-group="tools"] [data-sidebar-id]')].map((e) => e.dataset.sidebarId),
        modeViews: text('#v3-sidebar [data-sidebar-group="modeViews"] [data-sidebar-id]'),
        modeViewIds: [...document.querySelectorAll('#v3-sidebar [data-sidebar-group="modeViews"] [data-sidebar-id]')].map((e) => e.dataset.sidebarId),
        pageCurrent,
        treeCurrentKeys,
        duplicateSidebarIds: sidebarIds.filter((id, i) => sidebarIds.indexOf(id) !== i),
        legacyStrips: ['#v3-primary-tabs', '#v3-nav', '#v3-header-tabs', '#v3-projects', '#v3-conversations', '#v3-new-chat', '#v3-search-open'].filter((sel) => document.querySelector(sel)),
        legacyTabElements: document.querySelectorAll('.primary-tab, .header-experience-tab, .header-tabs').length,
        bottomHiddenAndEmpty: !bottom || (bottom.hidden === true && bottom.getAttribute('aria-hidden') === 'true' && bottom.innerHTML.trim() === ''),
        sidebarQuickControls: Boolean(document.querySelector('#v3-sidebar .side-head #v3-quick-theme') && document.querySelector('#v3-sidebar .side-head #v3-quick-locale')),
      };
    });

    // =====================================================================
    // A. Desktop: settings / updates / motion / quick controls / discover /
    //    tools / composer / queue / goal — configured temp update root.
    // =====================================================================
    const contextA = await newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await contextA.newPage();
    const errorsA = track(page);
    await page.goto(chatUrl(projectId), { waitUntil: 'domcontentloaded' });
    await waitBoot(page);
    await page.waitForFunction(() => document.querySelector('#shall-pd-tools-trigger')?.innerText.includes('0 of 0 available'), null, { timeout: 30000 });
    // V7-A1-06: the unified workspace tree supersedes the pinned/projects/recents sidebar navigator groups.
    await page.waitForSelector('#v3-workspace-tree-host .wt-pane[data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
    evidence.checks.boot = { localWorkspaceFooter: true, composerVisible: await page.locator('#v3-input').isVisible(), goalButtonVisible: await page.locator('#v3-goal-button').isVisible() };
    assert.equal(evidence.checks.boot.composerVisible, true);
    assert.equal(evidence.checks.boot.goalButtonVisible, true);
    assert.equal((await page.locator('#v3-queue-ui').innerText()).trim(), '', 'queue UI is empty before any work exists');

    // --- Unified sidebar IA (w74): flat destination labels, one active entry.
    let sidebar = await readSidebar();
    assert.equal(sidebar.sidebarModelClass, true, '#v3-sidebar carries sidebar-model');
    assert.equal(sidebar.sidebarHost, true, '#v3-sidebar-groups is the model host');
    assert.equal(sidebar.treePane, true, 'the unified workspace tree pane is rendered and owns workspace navigation');
    // W761-F6: workspaceTreeAdaptSidebarModel/renderSidebarGroupsHtml hide the
    // retired pinned/projects/recents groups whenever the unified tree is on.
    assert.deepEqual(sidebar.groupIds, ['context', 'modes', 'quickActions', 'work', 'tools'], 'group order on Chat home (unified tree supersedes projects/recents; pinned empty + Chat has no mode views)');
    assert.deepEqual(sidebar.modes, ['Chat', 'Code', 'Game Studio', 'Marketplace'], 'exactly the four mode entries, in order');
    assert.deepEqual(sidebar.modeIds, ['mode:chat', 'mode:code', 'mode:game', 'mode:marketplace']);
    assert.deepEqual(sidebar.modeTabs, ['chat', 'code', 'game', 'marketplace']);
    assert.equal(sidebar.modes.length, 4);
    assert.deepEqual(sidebar.quick, ['New chat', 'Search chats']);
    assert.deepEqual(sidebar.work, ['Goals', 'Queue', 'Backlog', 'Progress', 'Needs action']);
    assert.deepEqual(sidebar.workIds, ['work:goals', 'work:queue', 'work:backlog', 'work:progress', 'work:needsAction']);
    assert.deepEqual(sidebar.tools, ['Agents & Models', 'Plugins', 'Automations', 'Knowledge', 'Artifacts']);
    assert.deepEqual(sidebar.toolIds, ['tool:agents', 'tool:plugins', 'tool:automations', 'tool:knowledge', 'tool:artifacts']);
    assert.deepEqual(sidebar.modeViews, [], 'Chat has no mode-view group');
    assert.equal(sidebar.pageCurrent.length, 1, 'exactly one aria-current="page" in the whole document');
    assert.equal(sidebar.pageCurrent[0].sidebarId, 'mode:chat');
    assert.deepEqual(sidebar.duplicateSidebarIds, [], 'no duplicate sidebar ids');
    assert.deepEqual(sidebar.legacyStrips, [], 'no legacy primary/header/nav/workspace/conversation strip is left in the DOM');
    assert.equal(sidebar.legacyTabElements, 0, 'no legacy primary/header tab elements remain');
    assert.equal(sidebar.bottomHiddenAndEmpty, true, '#v3-bottom is hidden and emptied in model mode');
    assert.equal(sidebar.sidebarQuickControls, true, 'the w61 quick theme/locale controls stay in the sidebar header');
    evidence.checks.sidebar = {
      chatGroups: sidebar.groupIds, modes: sidebar.modes, work: sidebar.work, tools: sidebar.tools,
      ariaCurrentChat: 1, legacyStripsInDom: sidebar.legacyStrips.length,
    };

    // Mode switches: Code and Game Studio expose their own mode-view group and
    // contextual quick actions; the single aria-current follows the route.
    await page.locator('[data-sidebar-id="mode:code"]').click();
    await page.waitForFunction(() => ['experience', 'view'].every((k) => new URLSearchParams(location.search).get(k) === 'code'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('#v3-view h2')?.innerText.includes('evidence'), null, { timeout: 15000 });
    sidebar = await readSidebar();
    assert.deepEqual(sidebar.groupIds, ['context', 'modes', 'quickActions', 'work', 'modeViews', 'tools'], 'mode views sit between work and tools in Code (projects/recents superseded by the unified tree)');
    assert.deepEqual(sidebar.modeViews, ['Files', 'Changes', 'Tests']);
    assert.deepEqual(sidebar.modeViewIds, ['modeView:code-files', 'modeView:code-changes', 'modeView:code-tests']);
    assert.deepEqual(sidebar.quick, ['New code task', 'Search code']);
    assert.equal(sidebar.pageCurrent.length, 1);
    assert.equal(sidebar.pageCurrent[0].sidebarId, 'mode:code');

    await page.locator('[data-sidebar-id="modeView:code-files"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'code-files', null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('#v3-view h2')?.innerText.trim() === 'Files', null, { timeout: 15000 });
    sidebar = await readSidebar();
    assert.equal(sidebar.pageCurrent.length, 1);
    assert.equal(sidebar.pageCurrent[0].sidebarId, 'modeView:code-files', 'a mode-view entry can own the single aria-current');

    await page.locator('[data-sidebar-id="mode:game"]').click();
    await page.waitForFunction(() => ['experience', 'view'].every((k) => new URLSearchParams(location.search).get(k) === 'game'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('#v3-view h2')?.innerText.includes('original game'), null, { timeout: 15000 });
    sidebar = await readSidebar();
    assert.deepEqual(sidebar.modeViews, ['Overview', 'GDD', 'Assets', 'Builds', 'Play', 'Workforce'], 'Game Studio mode views');
    assert.deepEqual(sidebar.modeViewIds, ['modeView:game-overview', 'modeView:game-gdd', 'modeView:game-assets', 'modeView:game-builds', 'modeView:game-play', 'modeView:game-workforce']);
    assert.deepEqual(sidebar.quick, ['New game', 'Search Game Studio']);
    assert.equal(sidebar.pageCurrent.length, 1);
    assert.equal(sidebar.pageCurrent[0].sidebarId, 'mode:game');

    await page.locator('[data-sidebar-id="mode:chat"]').click();
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 15000 });
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'chat', null, { timeout: 15000 });
    sidebar = await readSidebar();
    assert.deepEqual(sidebar.groupIds, ['context', 'modes', 'quickActions', 'work', 'tools'], 'the Chat mode-view group disappears again (projects/recents superseded by the unified tree)');
    assert.equal(sidebar.pageCurrent.length, 1);
    assert.equal(sidebar.pageCurrent[0].sidebarId, 'mode:chat');

    evidence.checks.sidebar = {
      ...evidence.checks.sidebar,
      codeModeViews: ['Files', 'Changes', 'Tests'], gameModeViews: ['Overview', 'GDD', 'Assets', 'Builds', 'Play', 'Workforce'],
      oneAriaCurrentAcross: ['mode:chat', 'mode:code', 'modeView:code-files', 'mode:game', 'work:goals', 'work:queue', 'tool:knowledge'],
      legacyStripsInDom: 0,
    };

    // Work + Tool destinations inside the model IA: each renders its view and
    // moves the single aria-current to the clicked entry.
    for (const [id, expectedView, heading] of [['work:goals', 'goals', 'Goals'], ['work:queue', 'queue', 'Queue'], ['tool:knowledge', 'knowledge', 'Knowledge']]) {
      await page.locator(`[data-sidebar-id="${id}"]`).click();
      await page.waitForFunction((v) => new URLSearchParams(location.search).get('view') === v, expectedView, { timeout: 15000 });
      await page.waitForFunction((h) => document.querySelector('#v3-view h2')?.innerText.includes(h), heading, { timeout: 15000 });
      if (expectedView === 'goals') {
        await page.waitForFunction(() => document.querySelector('#v3-view')?.innerText.includes('Ship live UI'), null, { timeout: 15000 });
        assert.match(await page.locator('#v3-view').innerText(), /Ship live UI/, 'the goals view renders the real Goal card');
      }
      sidebar = await readSidebar();
      assert.equal(sidebar.pageCurrent.length, 1, `${id}: exactly one aria-current`);
      assert.equal(sidebar.pageCurrent[0].sidebarId, id, `${id}: aria-current moves to the clicked destination`);
    }

    // --- Settings → Updates & Versions from the real routes.
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => document.querySelector('#v3-updates-mount')?.innerText.includes('1.0.0'), null, { timeout: 30000 });
    await page.waitForTimeout(500);
    assert.equal(errorsA.updateStatusRequests.length, 1, 'one status request per Settings open (no duplicate active-task refresh)');
    assert.equal(errorsA.pageErrors.length, 0);
    assert.equal(errorsA.consoleErrors.length, 0, `configured-root Settings load has no console errors: ${errorsA.consoleErrors.join(' | ').slice(0, 300)}; HTTP errors: ${errorsA.serverErrors.join(' | ').slice(0, 300)}`);
    sidebar = await readSidebar();
    assert.equal(sidebar.pageCurrent.length, 0, 'Settings is outside the model IA (w74 documents zero active entries, never more than one)');
    let updatesText = await page.locator('#v3-updates-mount').innerText();
    assert.match(updatesText, /Updates & Versions/);
    assert.match(updatesText, /Installed version/i);
    assert.match(updatesText, /1\.0\.0/);
    assert.match(updatesText, /Automatic installation/);
    assert.match(updatesText, /Disabled — automatic installation is not supported/);

    await page.locator('#v3-updates-mount [data-update-action="check"]').click();
    await page.waitForFunction(() => {
      const t = document.querySelector('#v3-updates-mount')?.innerText || '';
      return t.includes('Update available') && t.includes('1.1.0');
    }, null, { timeout: 30000 });
    assert.match(await page.locator('#v3-updates-mount').innerText(), /Preview update/);

    const previewResponsePromise = page.waitForResponse((res) => res.url().endsWith('/api/v1/updates/preview') && res.request().method() === 'POST', { timeout: 30000 });
    await page.locator('#v3-updates-mount [data-update-action="preview"]:not([disabled])').first().click();
    const previewResponse = await previewResponsePromise;
    const previewBody = await previewResponse.json();
    const consentToken = previewBody?.consent?.token;
    assert.match(String(consentToken), /^[0-9a-f]{64}$/, 'preview returned the one-time consent token to the owner');
    await page.waitForFunction(() => document.querySelector('#v3-updates-mount')?.innerText.includes('Ready to install'), null, { timeout: 30000 });
    assert.ok(!(await page.locator('#v3-updates-mount').innerHTML()).includes(consentToken), 'consent token is never rendered');
    assert.ok(!(await page.content()).includes(consentToken), 'consent token is not in the page HTML');
    assert.ok(!JSON.stringify(await page.evaluate(() => ({ ...localStorage }))).includes(consentToken), 'consent token is not persisted');
    await scrollTop(page);
    await page.waitForTimeout(150);
    await shot(page, 'v65-live-ui-e2e-updates.png', { fullPage: true });
    evidence.checks.updates = { installed: '1.0.0', candidate: '1.1.0', previewReady: true, statusRequestsOnOpen: 1, consentTokenRendered: false, autoInstall: 'disabled' };

    // --- Settings → Appearance → Logo motion (incl. reduced-motion policy).
    const readMotion = () => page.evaluate(() => {
      const visible = [...document.querySelectorAll('.shall-logo-motion')].find((el) => el.offsetParent !== null && el.closest('.brand'));
      const mascot = visible?.querySelector('.shall-lm-mascot');
      return {
        attr: document.documentElement.getAttribute('data-logo-motion'),
        stored: localStorage.getItem('shall.v3.logoMotion'),
        pressed: [...document.querySelectorAll('[data-logo-motion-set]')].map((b) => `${b.dataset.logoMotionSet}=${b.getAttribute('aria-pressed')}`),
        animation: mascot ? getComputedStyle(mascot).animationName : 'no-mascot',
        paused: visible?.getAttribute('data-lm-paused') ?? null,
      };
    });
    assert.equal(await page.locator('[data-logo-motion-set]').count(), 3, 'System / On / Off options exist');
    assert.equal((await page.locator('[data-logo-motion-setting]').innerText()).includes('Logo motion'), true);
    const motionLabels = await page.locator('[data-logo-motion-set]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    assert.ok(motionLabels[1].includes('always animate, including when the device requests reduced motion'));

    // VANTHOR-UI-BRAND (d7ed0561): Vanthor renders a static brand mark; the
    // retained logo-motion preference is explicitly documented as a legacy
    // mascot preference (storage key + controls still work). The old
    // .shall-logo-motion/.shall-lm-mascot animation assertions are obsolete.
    const motionSettingText = await page.locator('[data-logo-motion-setting]').innerText();
    assert.match(motionSettingText, /Legacy mascot animation preference/i, 'the retained preference is labelled legacy after the Vanthor rebrand');
    assert.match(motionSettingText, /static brand mark/i, 'the setting states Vanthor uses a static brand mark');
    const legacyMascot = await page.evaluate(() => ({
      brandRoots: document.querySelectorAll('.brand .shall-logo-motion, .brand [data-logo-motion-variant]').length,
      mascots: document.querySelectorAll('.shall-lm-mascot').length,
    }));
    assert.equal(legacyMascot.brandRoots, 0, 'Vanthor renders a static brand mark: no legacy .shall-logo-motion root in the brand');
    assert.equal(legacyMascot.mascots, 0, 'no legacy .shall-lm-mascot is rendered');

    let motion = await readMotion();
    assert.equal(motion.attr, 'system');
    assert.equal(motion.animation, 'no-mascot', 'the rebranded brand has no animated mascot');
    await page.locator('[data-logo-motion-set="off"]').click();
    await page.waitForTimeout(300);
    motion = await readMotion();
    assert.equal(motion.attr, 'off'); assert.equal(motion.stored, 'off'); assert.equal(motion.animation, 'no-mascot');
    assert.ok(motion.pressed.includes('off=true'));
    await page.locator('[data-logo-motion-set="on"]').click();
    await page.waitForTimeout(300);
    motion = await readMotion();
    assert.equal(motion.attr, 'on'); assert.equal(motion.stored, 'on'); assert.equal(motion.animation, 'no-mascot'); assert.equal(motion.paused, null);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(300);
    const reducedSidebar = await page.evaluate(() => {
      const el = document.querySelector('#v3-sidebar .sidebar-group-toggle .sidebar-chevron');
      return { transitionDuration: el ? getComputedStyle(el).transitionDuration : null };
    });
    assert.equal(reducedSidebar.transitionDuration, '0s', 'the blanket reduced-motion rule also disables sidebar transitions');
    await page.locator('[data-logo-motion-set="system"]').click();
    await page.waitForTimeout(300);
    motion = await readMotion();
    assert.equal(motion.attr, 'system');
    assert.equal(motion.animation, 'no-mascot', 'System + reduced motion still has no legacy mascot to animate');
    assert.equal(motion.paused, null);
    await page.locator('[data-logo-motion-set="on"]').click();
    await page.waitForTimeout(300);
    motion = await readMotion();
    assert.equal(motion.attr, 'on');
    assert.equal(motion.animation, 'no-mascot', 'explicit On still shows the static Vanthor brand mark');
    assert.equal(motion.paused, null);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('[data-logo-motion-set="system"]').click();
    await page.waitForTimeout(300);
    motion = await readMotion();
    assert.equal(motion.attr, 'system');
    assert.equal(motion.animation, 'no-mascot');
    assert.ok((await page.locator('#v3-updates-mount').innerText()).includes('Ready to install'), 'logo-motion re-render keeps the update preview state');
    evidence.checks.logoMotion = { options: ['system', 'on', 'off'], legacyMascotRoots: legacyMascot.brandRoots, legacyMascots: legacyMascot.mascots, descriptionIsLegacy: true, animation: 'no-mascot', reducedMotionSidebarTransitionDuration: reducedSidebar.transitionDuration, settingsRerenderKeptPreview: true };

    // --- Quick theme + language controls (immediate labels).
    const readQuick = () => page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      themePreference: document.documentElement.dataset.themePreference,
      themeStored: localStorage.getItem('shall.v3.theme'),
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      localeStored: localStorage.getItem('shall.v3.locale'),
      themeAria: document.querySelector('#v3-quick-theme')?.getAttribute('aria-label'),
      themeTitle: document.querySelector('#v3-quick-theme')?.getAttribute('title'),
      localeAria: document.querySelector('#v3-quick-locale')?.getAttribute('aria-label'),
      groupAria: document.querySelector('#v3-quick-controls')?.getAttribute('aria-label'),
      sidebarModeLabel: document.querySelector('#v3-sidebar [data-sidebar-id="mode:chat"] .sidebar-label')?.textContent?.trim() || '',
      skipLink: document.querySelector('.skip-link')?.innerText || '',
      hostState: document.querySelector('#v3-host-state')?.innerText || '',
    }));
    let quick = await readQuick();
    assert.equal(quick.theme, 'light'); assert.equal(quick.lang, 'en'); assert.equal(quick.dir, 'ltr');
    assert.equal(quick.themeAria, 'Theme: Light. Activate to switch to Dark.');
    await page.locator('#v3-quick-theme').click();
    await page.waitForTimeout(200);
    quick = await readQuick();
    assert.equal(quick.theme, 'dark'); assert.equal(quick.themePreference, 'dark'); assert.equal(quick.themeStored, 'dark');
    assert.equal(quick.themeAria, 'Theme: Dark. Activate to switch to Light.');
    assert.equal(quick.themeTitle, 'Theme: Dark');
    await page.locator('#v3-quick-theme').click();
    await page.waitForTimeout(200);
    quick = await readQuick();
    assert.equal(quick.theme, 'light');

    await page.locator('#v3-quick-locale').click();
    await page.waitForTimeout(400);
    quick = await readQuick();
    assert.equal(quick.lang, 'ar'); assert.equal(quick.dir, 'rtl'); assert.equal(quick.localeStored, 'ar');
    assert.equal(quick.groupAria, 'المظهر واللغة');
    assert.ok(quick.themeAria.startsWith('المظهر: فاتح.'));
    assert.ok(quick.localeAria.startsWith('اللغة: العربية.'));
    assert.ok(quick.skipLink.includes('انتقل إلى المحتوى'), 'static shell text is localized in Arabic');
    assert.ok(quick.hostState.includes('مساحة عمل محلية'), 'account footer host state is localized in Arabic');
    assert.match(await page.locator('#v3-view h2').first().innerText(), /الإعدادات/);
    assert.ok((await page.locator('#v3-updates-mount').innerText()).includes('Ready to install'), 'locale re-render keeps the update preview state');
    assert.equal(quick.sidebarModeLabel, 'الدردشة', 'the unified sidebar label follows the quick locale switch');
    await scrollTop(page);
    await page.waitForTimeout(150);
    await shot(page, 'v65-live-ui-e2e-ar.png', { fullPage: true });
    await page.locator('#v3-quick-locale').click();
    await page.waitForTimeout(300);
    quick = await readQuick();
    assert.equal(quick.lang, 'en'); assert.equal(quick.dir, 'ltr');
    assert.equal(quick.themeAria, 'Theme: Light. Activate to switch to Dark.');
    assert.equal(quick.groupAria, 'Appearance and language');
    evidence.checks.quickControls = { themeLightDark: true, localeEnAr: true, immediateAriaLabels: true, rtl: true, settingsRerenderKeptPreview: true };
    assert.equal(errorsA.consoleErrors.length, 0, 'no console errors after settings + motion + quick controls');

    // --- Plugins → Discover from the real catalog + adapters status.
    await page.locator('[data-mode-set="professional"]').click();
    await page.waitForTimeout(300);
    await page.locator('[data-sidebar-id="tool:plugins"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 30000 });
    const cardCount = await page.locator('.shall-pd-card').count();
    assert.equal(cardCount, 40);
    const sections = await page.locator('.shall-pd-section').evaluateAll((els) => els.map((e) => ({
      id: e.dataset.group,
      count: e.querySelectorAll('.shall-pd-card').length,
      heading: e.querySelector('.shall-pd-section-title')?.innerText || '',
    })));
    assert.equal(sections.length, 8, '40 entries are grouped into the 8 catalog groups');
    assert.equal(sections.reduce((n, s) => n + s.count, 0), 40);
    assert.ok(sections.every((s) => s.count > 0 && s.heading.trim().startsWith(s.heading.trim().split(' ')[0])));
    const cardStates = await page.locator('.shall-pd-card').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.dataset.pluginId, e.dataset.pdState])));
    const adaptersRes = await requestJson('/api/v1/plugins/adapters/status');
    assert.equal(adaptersRes.status, 200);
    const localRecords = adaptersRes.body.records;
    assert.equal(Object.keys(localRecords).length, 7, 'seven local adapter runtime records');
    for (const [id, record] of Object.entries(localRecords)) assert.equal(cardStates[id], record.state, `${id} card state mirrors the real adapters/status record`);
    const nonRecordIds = Object.keys(cardStates).filter((id) => !(id in localRecords));
    assert.equal(nonRecordIds.length, 33);
    for (const id of nonRecordIds) assert.equal(cardStates[id], 'configuration-required', `${id} keeps its honest catalog snapshot state`);
    const stateCounts = {};
    for (const value of Object.values(cardStates)) stateCounts[value] = (stateCounts[value] || 0) + 1;
    assert.equal(stateCounts.ready, Object.values(localRecords).filter((r) => r.state === 'ready').length);
    assert.equal(stateCounts['missing-dependency'], Object.values(localRecords).filter((r) => r.state === 'missing-dependency').length);
    const snapshotNote = await page.locator('.shall-pd-snapshot-note').innerText();
    assert.match(snapshotNote, /Offline catalog snapshot/);
    assert.match(snapshotNote, /Live verified 5/);
    assert.match(snapshotNote, /Configuration required 35/);
    assert.match(snapshotNote, /7 adapter runtime records included/);
    assert.equal(await page.locator('#shall-pd-count').innerText(), 'Showing 40 of 40 plugins.');

    // Search with the real input event (focus must survive the re-render).
    await page.locator('#shall-pd-search').fill('github');
    await page.waitForFunction(() => { const n = document.querySelectorAll('.shall-pd-card').length; return n > 0 && n < 40; }, null, { timeout: 15000 });
    const searchCount = await page.locator('.shall-pd-card').count();
    assert.ok((await page.locator('#shall-pd-results').innerText()).includes('GitHub'));
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'shall-pd-search', 'search input keeps focus across re-render');
    assert.match(await page.locator('#shall-pd-count').innerText(), /match/);
    await page.locator('#shall-pd-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 15000 });

    // Group filter (local-tools = 5) + layout toggle + back to all.
    const localToolsLabel = await page.locator('.shall-pd-chips [data-pd-action="set-group"][data-group="local-tools"] .shall-pd-chip-count').innerText();
    await page.locator('.shall-pd-chips [data-pd-action="set-group"][data-group="local-tools"]').click();
    await page.waitForFunction((n) => document.querySelectorAll('.shall-pd-card').length === n, Number(localToolsLabel), { timeout: 15000 });
    assert.match(await page.locator('#shall-pd-count').innerText(), /Local tools/);
    await page.locator('.shall-pd-chips [data-pd-action="set-group"][data-group="all"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 15000 });
    await page.locator('[data-pd-action="set-layout"][data-layout="grid"]').click();
    await page.waitForFunction(() => document.querySelector('#shall-pd')?.dataset.pdLayout === 'grid', null, { timeout: 15000 });
    await page.locator('[data-pd-action="set-layout"][data-layout="list"]').click();
    await page.waitForFunction(() => document.querySelector('#shall-pd')?.dataset.pdLayout === 'list', null, { timeout: 15000 });

    // Detail panel + Escape.
    await page.locator('.shall-pd-card-open[data-plugin-id="github"]').click();
    await page.waitForSelector('#shall-pd-detail', { timeout: 15000 });
    const detailText = await page.locator('#shall-pd-detail').innerText();
    assert.match(detailText, /Verification/);
    assert.match(detailText, /Requirements/);
    assert.match(detailText, /GitHub/);
    await shot(page, 'v65-live-ui-e2e-discover-detail.png', { fullPage: true });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#shall-pd-detail'), null, { timeout: 15000 });
    await scrollTop(page);
    await page.waitForTimeout(150);
    await shot(page, 'v65-live-ui-e2e-discover.png', { fullPage: true });
    evidence.checks.discover = { cards: 40, groups: sections.length, groupCounts: sections.map((s) => `${s.id}:${s.count}`), stateCounts, adapterRecords: Object.keys(localRecords).length, snapshotNote, searchCount, groupFilterCount: Number(localToolsLabel), detailOpened: true, escapeClosed: true };
    sidebar = await readSidebar();
    assert.equal(sidebar.pageCurrent.length, 1, 'Plugins view: exactly one aria-current');
    assert.equal(sidebar.pageCurrent[0].sidebarId, 'tool:plugins', 'the sidebar Plugins entry owns the single aria-current');

    // Regression (w68 behaviour, w74 model path): on a shared panel the mode
    // entry returns to its home view even when the experience is already Chat.
    await page.locator('[data-sidebar-id="mode:chat"]').click();
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 15000 });
    assert.ok(page.url().includes('view=chat'), 'the Chat mode entry from Plugins navigated back to the chat view');
    sidebar = await readSidebar();
    assert.equal(sidebar.pageCurrent.length, 1);
    assert.equal(sidebar.pageCurrent[0].sidebarId, 'mode:chat');
    evidence.checks.activeExperienceTabReturns = true;

    // --- Tools picker: no enabled tools yet → honest empty state.
    await page.waitForFunction(() => document.querySelector('#shall-pd-tools-trigger')?.innerText.includes('0 of 0 available'), null, { timeout: 15000 });
    await page.locator('#shall-pd-tools-trigger').click();
    await page.waitForSelector('#shall-pd-tools-panel', { state: 'visible' });
    assert.match(await page.locator('#shall-pd-tools-panel').innerText(), /No tools available yet/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#shall-pd-tools-panel')?.hidden === true, null, { timeout: 15000 });

    // --- Goal button → picker lists the real Goal → choose for the next prompt.
    await page.locator('#v3-goal-button').click();
    await page.waitForSelector(`#v3-modal-box [data-goal-use="${goalId}"]`, { timeout: 15000 });
    assert.ok((await page.locator('#v3-modal-box').innerText()).includes('Ship live UI'));
    await page.locator(`#v3-modal-box [data-goal-use="${goalId}"]`).click();
    await page.waitForFunction(() => (document.querySelector('#v3-goal-button')?.innerText || '').includes('Ship live UI'), null, { timeout: 15000 });
    assert.match(await page.locator('#v3-goal-button').getAttribute('aria-label'), /Goal for the next prompt: Ship live UI/);

    // --- Composer works; queue tray appears with the created prompt + goalId.
    const promptWithGoal = 'Live E2E: verify the composer, queue tray and goal';
    await page.locator('#v3-input').fill(promptWithGoal);
    await page.locator('#v3-send').click();
    await page.waitForFunction(() => document.querySelector('.queue-tray-counts')?.innerText.includes('1 queued'), null, { timeout: 30000 });
    assert.equal(await page.locator('#v3-input').inputValue(), '', 'composer cleared after send');
    assert.equal(await page.locator('.queue-row').count(), 1);
    const trayText1 = await page.locator('#v3-queue-ui').innerText();
    // SW-406 status semantics: a queued prompt renders the canonical Pending
    // label (raw queued stays in data-status/data-queue-status).
    assert.match(trayText1, /Pending/, 'the queue row badge uses the STATUS_SEMANTICS label for a queued prompt');
    assert.match(trayText1, /Live E2E: verify the composer/);
    const runs1 = await requestJson(`/api/v1/prompts?projectId=${encodeURIComponent(projectId)}&limit=50`);
    const firstRun = (runs1.body.runs || []).find((r) => r.prompt_text === promptWithGoal);
    assert.ok(firstRun, 'the composer POST created the prompt');
    assert.equal(firstRun.goalId, goalId, 'choosing a Goal attached it to exactly this prompt');
    assert.match(await page.locator('#v3-goal-button').innerText(), /^◎ Goal$/, 'goal selection is cleared after a successful send');

    // Second prompt carries NO goal (one-prompt selection only).
    const promptWithoutGoal = 'Live E2E: plain follow-up without a Goal';
    await page.locator('#v3-input').fill(promptWithoutGoal);
    await page.locator('#v3-send').click();
    await page.waitForFunction(() => document.querySelector('.queue-tray-counts')?.innerText.includes('2 queued'), null, { timeout: 30000 });
    const runs2 = await requestJson(`/api/v1/prompts?projectId=${encodeURIComponent(projectId)}&limit=50`);
    const secondRun = (runs2.body.runs || []).find((r) => r.prompt_text === promptWithoutGoal);
    assert.ok(secondRun, 'the second composer POST created its prompt');
    assert.equal(secondRun.goalId, null, 'no goal carryover to the next prompt');
    await page.waitForTimeout(400);
    sidebar = await readSidebar();
    const conversationAfterSend = await page.evaluate(() => new URLSearchParams(location.search).get('conversationId'));
    if (sidebar.pageCurrent.length === 0 && (sidebar.treeCurrentKeys || []).length === 0 && conversationAfterSend) {
      // W761-F6: a newly created conversation's tree row is under the project
      // node, which may still be collapsed. Reveal it (normal tree toggle)
      // and assert the tree marks exactly this conversation as current.
      const projectExpanded = await page.evaluate((pid) => document.querySelector(`#v3-workspace-tree-host [data-tree-key="project:${pid}"]`)?.getAttribute('aria-expanded'), projectId);
      if (projectExpanded !== 'true') await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${projectId}"]`).click();
      await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="chat:${conversationAfterSend}"][data-tree-current="true"]`, { state: 'attached', timeout: 15000 });
      sidebar = await readSidebar();
    }
    // W761-F6: after the prompt creates a conversation, the visible current
    // marker is the tree's data-tree-current row (the legacy sidebar
    // conversation entries are hidden by the unified tree). Accept exactly one
    // current marker tied to that conversation, or the sidebar model entry.
    const activeAfterSend = sidebar.pageCurrent[0]?.sidebarId || sidebar.treeCurrentKeys?.[0] || '';
    const sideMatchesConversation = sidebar.pageCurrent.length === 1
      && (sidebar.pageCurrent[0].sidebarId === 'mode:chat'
        || (conversationAfterSend && sidebar.pageCurrent[0].sidebarId === `conversation:${conversationAfterSend}`));
    const treeMatchesConversation = Boolean(conversationAfterSend)
      && sidebar.treeCurrentKeys?.length === 1 && sidebar.treeCurrentKeys[0] === `chat:${conversationAfterSend}`;
    assert.ok(treeMatchesConversation || sideMatchesConversation,
      `the post-send current marker follows the route truthfully: sidebar=${JSON.stringify(sidebar.pageCurrent)} tree=${JSON.stringify(sidebar.treeCurrentKeys)} conversation=${conversationAfterSend}`);
    evidence.checks.composerQueueGoal = { promptCreated: true, goalIdAttachedOnce: true, nextPromptGoalId: null, queueCounts: await page.locator('.queue-tray-counts').innerText(), goalButtonCleared: true, ariaCurrentAfterSend: activeAfterSend };

    // Screenshot the dark + light chat view later; enable git through the real API.
    const installGit = await requestJson('/api/v1/plugins/install', { method: 'POST', body: { manifest: toPluginManifest('git') } });
    assert.equal(installGit.status, 201, JSON.stringify(installGit.body));
    const enableGit = await requestJson('/api/v1/plugins/git/enable', { method: 'POST', body: { acknowledgePermissions: true } });
    assert.equal(enableGit.status, 200, JSON.stringify(enableGit.body));
    const toolsStatus = await requestJson('/api/v1/plugins/adapters/status');
    assert.deepEqual((toolsStatus.body.tools || []).map((x) => x.name), ['git.status', 'git.diff']);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitBoot(page);
    await page.waitForFunction(() => document.querySelector('#shall-pd-tools-trigger')?.innerText.includes('2 of 2 available'), null, { timeout: 30000 });
    await page.locator('#shall-pd-tools-trigger').click();
    await page.waitForSelector('#shall-pd-tools-panel', { state: 'visible' });
    assert.equal(await page.locator('.shall-pd-tool').count(), 2);
    assert.ok((await page.locator('#shall-pd-tools-panel').innerText()).includes('git.status'));
    assert.ok((await page.locator('#shall-pd-tools-panel').innerText()).includes('git.diff'));
    assert.equal(await page.locator('.shall-pd-tools-count').innerText(), '2 tools · 0 included · 0 excluded · 2 available');
    await page.locator('#shall-pd-tools-search').fill('diff');
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-tool').length === 1, null, { timeout: 15000 });
    assert.equal(await page.locator('.shall-pd-tool').getAttribute('data-pd-tool'), 'git.diff');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'shall-pd-tools-search');
    await page.locator('#shall-pd-tools-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-tool').length === 2, null, { timeout: 15000 });
    await page.locator('.shall-pd-tool[data-pd-tool="git.status"] [data-pd-action="tools-exclude"]').click();
    await page.waitForFunction(() => document.querySelector('.shall-pd-tools-count')?.innerText.includes('1 excluded'), null, { timeout: 15000 });
    assert.equal(await page.locator('.shall-pd-tools-count').innerText(), '2 tools · 0 included · 1 excluded · 1 available');
    await shot(page, 'v65-live-ui-e2e-tools-picker.png', { fullPage: true });
    await page.locator('#shall-pd-tools-panel [data-pd-action="tools-reset"]').click();
    await page.waitForFunction(() => document.querySelector('.shall-pd-tools-count')?.innerText.includes('0 excluded'), null, { timeout: 15000 });
    assert.equal(await page.locator('.shall-pd-tools-count').innerText(), '2 tools · 0 included · 0 excluded · 2 available');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'shall-pd-tools-search', 'focus stays inside the Tools dialog after Reset');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#shall-pd-tools-panel')?.hidden === true, null, { timeout: 15000 });
    evidence.checks.toolsPicker = { beforeEnable: '0 of 0 available', afterEnable: '2 of 2 available', tools: ['git.status', 'git.diff'], searchDiffRows: 1, excludeCounts: '2 tools · 0 included · 1 excluded · 1 available', resetCounts: '2 tools · 0 included · 0 excluded · 2 available', escapeClosed: true };

    // --- Light / dark screenshots on the chat view (queue tray + Tools visible).
    await scrollTop(page);
    await shot(page, 'v65-live-ui-e2e-light.png', { fullPage: true });
    await page.locator('#v3-quick-theme').click();
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await scrollTop(page);
    await shot(page, 'v65-live-ui-e2e-dark.png', { fullPage: true });
    await page.locator('#v3-quick-theme').click();
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');

    // Installed tab now reports the installed git plugin (real /api/v1/plugins).
    await page.locator('[data-sidebar-id="tool:plugins"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 30000 });
    await page.waitForFunction(() => /(^|\D)1(\D|$)/.test(document.querySelector('[data-plugin-tab="installed"]')?.innerText || ''), null, { timeout: 15000 });
    assert.match(await page.locator('[data-plugin-tab="installed"]').innerText(), /1/, 'Installed tab badge reflects the 1 real installed plugin');
    evidence.checks.installedBadgeAfterEnable = (await page.locator('[data-plugin-tab="installed"]').innerText()).replace(/\s+/g, ' ').trim();

    assert.equal(errorsA.pageErrors.length, 0, `page errors: ${errorsA.pageErrors.join(' | ')}`);
    assert.equal(errorsA.consoleErrors.length, 0, `console errors on configured-root path: ${errorsA.consoleErrors.join(' | ')}`);
    assert.equal(errorsA.serverErrors.length, 0, `HTTP >=400 responses on configured-root path: ${errorsA.serverErrors.join(' | ')}`);
    assert.equal(errorsA.requestFailures.length, 0, `failed requests: ${errorsA.requestFailures.join(' | ')}`);
    evidence.checks.desktopConsoleErrors = 0;
    await contextA.close();

    // =====================================================================
    // B. Missing SHALL_UPDATE_ROOT → honest error (expected browser 503 log).
    // =====================================================================
    delete process.env.SHALL_UPDATE_ROOT;
    delete process.env.SHALL_UPDATE_SOURCE_DIR;
    const contextB = await newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const pageB = await contextB.newPage();
    const errorsB = track(pageB);
    await pageB.goto(chatUrl(projectId), { waitUntil: 'domcontentloaded' });
    await waitBoot(pageB);
    await pageB.locator('#v3-account-gear').click();
    await pageB.waitForFunction(() => document.querySelector('#v3-updates-mount')?.innerText.includes('update_root_not_configured'), null, { timeout: 30000 });
    await pageB.waitForTimeout(400);
    const unconfiguredText = await pageB.locator('#v3-updates-mount').innerText();
    assert.match(unconfiguredText, /Could not complete: Refresh status/);
    assert.match(unconfiguredText, /no managed update install root is configured/);
    assert.match(unconfiguredText, /Code: update_root_not_configured/);
    assert.equal(errorsB.pageErrors.length, 0);
    assert.equal(errorsB.updateStatusRequests.length, 1, 'honest missing-root path probes status once');
    assert.equal(errorsB.serverErrors.length, 1);
    assert.match(errorsB.serverErrors[0], /^503 /);
    assert.equal(errorsB.consoleErrors.length, 1, 'the standard browser 503 resource log is the only console entry');
    assert.match(errorsB.consoleErrors[0], /Failed to load resource: the server responded with a status of 503/);
    await shot(pageB, 'v65-live-ui-e2e-updates-unconfigured.png', { fullPage: true });
    evidence.checks.updatesUnconfigured = { errorCodeShown: 'update_root_not_configured', pageErrors: 0, expectedBrowserConsoleEntries: errorsB.consoleErrors.length, httpStatusProbes: errorsB.serverErrors };
    await contextB.close();
    process.env.SHALL_UPDATE_ROOT = installRoot;
    process.env.SHALL_UPDATE_SOURCE_DIR = sourceRoot;

    // =====================================================================
    // C. Mobile 390×844 — no horizontal overflow, drawer quick controls.
    // =====================================================================
    const mobileProjectRes = await requestJson('/api/v1/projects', { method: 'POST', body: { workspaceId: ws, name: 'V65 Live UI E2E Mobile Project' } });
    assert.equal(mobileProjectRes.status, 201);
    const mobileProjectId = mobileProjectRes.body.project.id;
    const contextC = await newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' });
    const pageC = await contextC.newPage();
    const errorsC = track(pageC);
    await pageC.goto(chatUrl(mobileProjectId), { waitUntil: 'domcontentloaded' });
    await waitBoot(pageC);
    await pageC.waitForFunction(() => document.querySelector('#shall-pd-tools-trigger')?.innerText.includes('2 of 2 available'), null, { timeout: 30000 });
    assert.equal(await pageC.locator('#v3-menu').isVisible(), true);
    assert.equal(await pageC.locator('#v3-goal-button').isVisible(), true);
    assert.equal(await pageC.locator('#shall-pd-tools-trigger').isVisible(), true);
    const overflowBefore = await pageC.evaluate(() => ({ innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth }));
    assert.ok(overflowBefore.docScrollWidth <= overflowBefore.innerWidth, `no horizontal overflow at 390: ${JSON.stringify(overflowBefore)}`);

    await pageC.locator('#v3-input').fill('Mobile live E2E prompt');
    await pageC.locator('#v3-send').click();
    await pageC.waitForFunction(() => document.querySelector('.queue-tray-counts')?.innerText.includes('1 queued'), null, { timeout: 30000 });
    assert.equal(await pageC.locator('.queue-row').count(), 1);
    assert.match(await pageC.locator('.queue-row').innerText(), /Mobile live E2E prompt/);
    const overflowAfter = await pageC.evaluate(() => ({ innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth }));
    assert.ok(overflowAfter.docScrollWidth <= overflowAfter.innerWidth, `no horizontal overflow after queue render: ${JSON.stringify(overflowAfter)}`);
    await pageC.waitForTimeout(2500);
    await shot(pageC, 'v65-live-ui-e2e-mobile-390.png', { fullPage: true });

    await pageC.locator('#v3-menu').click();
    await pageC.waitForSelector('#v3-quick-theme', { state: 'visible', timeout: 15000 });
    await pageC.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
    await pageC.waitForFunction(() => document.querySelector('#v3-sidebar').getBoundingClientRect().left >= -1, null, { timeout: 5000 });
    await pageC.waitForSelector('#v3-workspace-tree-host .wt-pane[data-tree-pane="1"]', { state: 'attached', timeout: 30000 });
    assert.equal(await pageC.locator('#v3-quick-locale').isVisible(), true);
    const mobileSidebar = await readSidebar(pageC);
    assert.deepEqual(mobileSidebar.modes, ['Chat', 'Code', 'Game Studio', 'Marketplace'], 'mobile drawer renders the same four modes');
    assert.equal(mobileSidebar.treePane, true, 'the mobile drawer also renders the unified workspace tree');
    assert.deepEqual(mobileSidebar.groupIds, ['context', 'modes', 'quickActions', 'work', 'tools'], 'mobile drawer group order after the unified tree supersedes projects/recents');
    const mobileConversationId = await pageC.evaluate(() => new URLSearchParams(location.search).get('conversationId'));
    if (mobileSidebar.pageCurrent.length === 0 && (mobileSidebar.treeCurrentKeys || []).length === 0 && mobileConversationId) {
      const projectExpanded = await pageC.evaluate((pid) => document.querySelector(`#v3-workspace-tree-host [data-tree-key="project:${pid}"]`)?.getAttribute('aria-expanded'), mobileProjectId);
      if (projectExpanded !== 'true') await pageC.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${mobileProjectId}"]`).click();
      await pageC.waitForSelector(`#v3-workspace-tree-host [data-tree-open="chat:${mobileConversationId}"][data-tree-current="true"]`, { state: 'attached', timeout: 15000 });
      Object.assign(mobileSidebar, await readSidebar(pageC));
    }
    const mobileCurrent = mobileSidebar.pageCurrent[0]?.sidebarId || mobileSidebar.treeCurrentKeys?.[0] || '';
    const mobileSideMatches = mobileSidebar.pageCurrent.length === 1
      && (mobileSidebar.pageCurrent[0].sidebarId === 'mode:chat'
        || (mobileConversationId && mobileSidebar.pageCurrent[0].sidebarId === `conversation:${mobileConversationId}`));
    const mobileTreeMatches = Boolean(mobileConversationId)
      && mobileSidebar.treeCurrentKeys?.length === 1 && mobileSidebar.treeCurrentKeys[0] === `chat:${mobileConversationId}`;
    assert.ok(mobileTreeMatches || mobileSideMatches,
      `mobile current marker matches the route after the prompt created a conversation: sidebar=${JSON.stringify(mobileSidebar.pageCurrent)} tree=${JSON.stringify(mobileSidebar.treeCurrentKeys)}`);
    assert.deepEqual(mobileSidebar.legacyStrips, [], 'mobile drawer has no legacy strips');
    const drawerLayout = await pageC.evaluate(() => {
      const rect = document.querySelector('#v3-sidebar').getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, innerWidth: window.innerWidth, mainInert: document.querySelector('#v3-main').hasAttribute('inert') };
    });
    assert.ok(drawerLayout.left >= -1 && drawerLayout.right <= drawerLayout.innerWidth + 1, `drawer stays inside the 390px viewport: ${JSON.stringify(drawerLayout)}`);
    assert.equal(drawerLayout.mainInert, true, 'the main area is inert while the mobile drawer is open');
    const overflowDrawer = await pageC.evaluate(() => ({ innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth }));
    assert.ok(overflowDrawer.docScrollWidth <= overflowDrawer.innerWidth, 'drawer adds no horizontal overflow');
    await shot(pageC, 'v65-live-ui-e2e-mobile-drawer.png', { fullPage: false });
    await pageC.locator('#v3-quick-theme').click();
    await pageC.waitForTimeout(200);
    assert.equal(await pageC.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await pageC.evaluate(() => document.querySelector('#v3-scrim').click());
    await pageC.waitForFunction(() => !document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
    assert.equal(await pageC.evaluate(() => document.querySelector('#v3-main').hasAttribute('inert')), false, 'closing the drawer releases inert');

    // Navigating from the drawer closes it and moves the single aria-current.
    await pageC.locator('#v3-menu').click();
    await pageC.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
    await pageC.locator('[data-sidebar-id="tool:plugins"]').click();
    await pageC.waitForFunction(() => !document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
    await pageC.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 30000 });
    assert.ok(pageC.url().includes('view=plugins'), 'mobile sidebar Plugins entry navigated');
    const mobilePluginsSidebar = await readSidebar(pageC);
    assert.equal(mobilePluginsSidebar.pageCurrent.length, 1);
    assert.equal(mobilePluginsSidebar.pageCurrent[0].sidebarId, 'tool:plugins');
    const overflowMobilePlugins = await pageC.evaluate(() => ({ innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth }));
    assert.ok(overflowMobilePlugins.docScrollWidth <= overflowMobilePlugins.innerWidth, `no horizontal overflow on mobile Plugins: ${JSON.stringify(overflowMobilePlugins)}`);
    assert.equal(errorsC.pageErrors.length, 0);
    assert.equal(errorsC.consoleErrors.length, 0, `mobile console errors: ${errorsC.consoleErrors.join(' | ')}`);
    assert.equal(errorsC.serverErrors.length, 0);
    evidence.checks.mobile390 = { ...overflowBefore, overflowAfterQueue: overflowAfter, drawerQuickControlsVisible: true, drawerThemeToggle: 'dark', drawerSidebar: { modes: mobileSidebar.modes, groups: mobileSidebar.groupIds, oneAriaCurrent: true, insideViewport: true, mainInert: true }, drawerNavigationClosed: true, mobilePluginsAriaCurrent: 'tool:plugins', overflowMobilePlugins, consoleErrors: 0 };
    await contextC.close();

    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;
    t.diagnostic(`V6.5 live UI E2E ok — browser ${evidence.browser}; discover states ${JSON.stringify(stateCounts)}; queue ${evidence.checks.composerQueueGoal.queueCounts}`);
    if (evidencePath) {
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    }
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
