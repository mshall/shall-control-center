// V6.5 §5/6 Plugins → Discover UI module + composer Tools picker (w53).
//
// Pure unit tests (no DOM): the real 40-row catalog snapshot and the real
// adapter registry tool list drive the UI model/HTML renderers. Where runtime
// state is exercised, health envelopes use the documented adapter result shape
// (ok/error) — no network, no vendor call, no fake availability labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as catalog from '../../../packages/shall-plugins/src/catalog.js';
import { getPluginIconUrl } from '../../../packages/shall-plugins/src/icon-manifest.js';
import { createAdapterRegistry } from '../../../packages/shall-plugins/src/adapter-contract.js';
import { createCatalogAdapters } from '../../../packages/shall-plugins/src/adapters.js';
import * as ui from '../src/pluginDiscover.js';

const source = readFileSync(new URL('../src/pluginDiscover.js', import.meta.url), 'utf8');
const ALL_IDS = catalog.CATALOG_ENTRIES.map((e) => e.id);

function makeTinyCatalog() {
  return {
    schemaVersion: 1,
    catalogVersion: 'test',
    asOf: '2026-12-21',
    groups: [
      { id: 'alpha', label: 'Alpha', description: 'First group' },
      { id: 'beta', label: 'Beta', description: 'Second group' },
    ],
    entries: [
      {
        id: 'alpha-one', catalogId: '01', group: 'alpha', groupLabel: 'Alpha', name: 'Alpha One', shortName: 'Alpha One',
        publisher: 'Acme', description: 'First synthetic catalog row', aliases: ['One'], keywords: ['alpha'], capabilities: ['a'],
        authMethods: [{ id: 'none', label: 'Ready · No sign-in required', kind: 'none', interactive: false }],
        scopes: ['scope a'], prerequisites: ['requirement a'], environments: ['linux'],
        actions: [{ id: 'ping', title: 'Ping server', description: 'Ping', params: [], access: 'read', risk: 'low' }],
        primaryAction: 'ping', accessLevel: 'read-only', risk: 'low', riskNote: '', cost: 'included', costNote: 'No cost',
        icon: { reference: 'simple-icons:alpha', source: 'Test set', sourceUrl: 'https://example.com/icons', license: 'CC0', attribution: 'Test', bundled: false, status: 'reference-only' },
        docs: ['https://example.com/alpha'], relatedCapabilities: [], dataDestination: 'Stays local',
        limitations: ['Read only'], verification: { state: 'live-verified', label: 'Live verified', asOf: '2026-12-21', evidence: 'Checked once', liveVerified: true },
      },
      {
        id: 'beta-two', catalogId: '02', group: 'beta', groupLabel: 'Beta', name: 'Beta Two', shortName: 'Beta Two',
        publisher: 'Beta Co', description: 'Second synthetic catalog row', aliases: ['Two'], keywords: ['beta'], capabilities: ['b'],
        authMethods: [{ id: 'api-token', label: 'API token', kind: 'token', interactive: false }],
        scopes: ['scope b'], prerequisites: ['requirement b'], environments: ['darwin'],
        actions: [{ id: 'fetch', title: 'Fetch records', description: 'Fetch', params: ['limit'], access: 'read', risk: 'low' }],
        primaryAction: 'fetch', accessLevel: 'read-only', risk: 'low', riskNote: '', cost: 'included', costNote: 'No cost',
        icon: { reference: 'simple-icons:beta', source: 'Test set', sourceUrl: 'https://example.com/icons', license: 'CC0', attribution: 'Test', bundled: false, status: 'reference-only' },
        docs: ['https://example.com/beta'], relatedCapabilities: [], dataDestination: 'Stays local',
        limitations: ['Read only'], verification: { state: 'configuration-required', label: 'Configuration required', asOf: '2026-12-21', evidence: 'Needs a token', liveVerified: false },
      },
    ],
  };
}

function hostileCatalog() {
  const entry = {
    id: 'evil-1', catalogId: '99', group: 'alpha', groupLabel: 'Alpha',
    name: '<script>alert(1)</script>', shortName: '<b>Short</b>',
    publisher: '"><img src=x onerror=alert(1)>',
    description: '</p><svg onload=alert(2)>',
    aliases: ['<i>alias</i>'], keywords: ['<script>'], capabilities: ['cap'],
    authMethods: [{ kind: 'token', label: '<svg onload=alert(7)>' }],
    scopes: ['<script>scope</script>'], prerequisites: ['<img src=x onerror=alert(8)>'], environments: ['<b>linux</b>'],
    actions: [{
      id: 'act" onmouseover="alert(1)', title: '<img src=x onerror=alert(3)>', description: '<script>desc()</script>',
      params: ['<x>'], access: 'read', risk: 'low',
    }],
    primaryAction: 'act" onmouseover="alert(1)', accessLevel: 'read-only', risk: 'low', riskNote: '<b>note</b>',
    cost: 'included', costNote: '<script>cost()</script>',
    icon: { reference: 'simple-icons:<svg>', source: '<b>src</b>', sourceUrl: 'javascript:alert(1)', license: '<i>lic</i>', bundled: true, url: 'javascript:alert(1)', status: 'x', attribution: 'x' },
    docs: ['javascript:alert(1)', 'https://example.com/ok?x="><script>alert(4)</script>', 'http://example.com/insecure', 'data:text/html,<script>alert(5)</script>'],
    dataDestination: '<b>dest</b>', limitations: ['<script>limit()</script>'],
    verification: { state: 'configuration-required', label: '<svg onload=alert(6)>', asOf: '<img src=x>', evidence: '<script>evidence()</script>', liveVerified: false },
  };
  return {
    schemaVersion: 1, catalogVersion: 'evil', asOf: '<img>',
    groups: [{ id: 'alpha', label: '<b>Alpha</b>', description: '<script>group()</script>' }],
    entries: [entry],
  };
}

function realTools() {
  const registry = createAdapterRegistry({ adapters: createCatalogAdapters() });
  registry.enable('git');
  registry.enable('github');
  return registry.discoverTools();
}

// ---------------------------------------------------------------------------
// 1. Browser-safe, pure, data-driven module
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: module is pure browser-safe ESM and exports the documented API', () => {
  assert.equal(ui.PLUGIN_DISCOVER_VERSION, '65.1');
  assert.ok(!/^\s*import\s/m.test(source), 'no static imports');
  assert.ok(!/\brequire\s*\(/.test(source), 'no CommonJS require');
  assert.ok(!/from\s+['"]node:/.test(source), 'no node: imports');
  assert.ok(!/\b(document|window|localStorage|sessionStorage|navigator)\s*\./.test(source), 'no DOM/browser global access');
  assert.ok(!/\bfetch\s*\(/.test(source), 'no network calls');
  assert.ok(!/\bprocess\s*\./.test(source), 'no Node process access');

  for (const name of [
    'PLUGIN_UI_STATE_DEFS', 'PLUGIN_UI_STATE_IDS', 'DISCOVER_VIEWS', 'DISCOVER_LAYOUTS', 'DISCOVER_IDS',
    'escapeHtml', 'safeHttpsUrl', 'normalizeDiscoverText', 'discoverEditDistance',
    'scorePluginEntry', 'matchPluginEntries', 'searchPluginEntries', 'normalizeDiscoverCatalog', 'normalizeAdapterRecords',
    'derivePluginState', 'primaryCtaFor', 'normalizeRestrictions', 'mergeToolRestrictions', 'summarizeToolRestrictions',
    'createDiscoverState', 'discoverReducer', 'createToolsPickerState', 'toolsPickerReducer',
    'buildDiscoverModel', 'buildToolsPickerModel', 'renderPluginCard', 'renderPluginDetail',
    'renderDiscover', 'renderToolsPicker', 'pluginDiscoverCss',
    'discoverKeydown', 'toolsPickerKeydown', 'discoverActionFromDataset', 'toolsActionFromDataset',
  ]) {
    assert.ok(name in ui, `missing export: ${name}`);
  }

  // State table covers the required distinctions.
  for (const required of ['ready', 'connected', 'limited', 'configuration-required', 'missing-dependency', 'no-credential']) {
    assert.ok(ui.PLUGIN_UI_STATE_DEFS[required], `missing state: ${required}`);
    assert.ok(ui.PLUGIN_UI_STATE_IDS.includes(required));
  }
  assert.equal(ui.PLUGIN_UI_STATE_DEFS.ready.label, 'Ready · No sign-in required');
  assert.equal(ui.PLUGIN_UI_STATE_DEFS.connected.label, 'Connected');
  assert.equal(ui.PLUGIN_UI_STATE_DEFS.limited.label, 'Connected · Limited');
  assert.equal(ui.PLUGIN_UI_STATE_DEFS['missing-dependency'].label, 'Missing dependency');
  assert.equal(ui.PLUGIN_UI_STATE_DEFS['no-credential'].label, 'No credential');

  // The module must not hard-code vendor availability; catalog + adapter data are parameters.
  for (const vendor of ['github', 'gitlab', 'jira', 'notion', 'slack', 'docker', 'ollama', 'aws', 'kubernetes', 'playwright']) {
    assert.ok(!new RegExp(`['"\`]${vendor}['"\`]`, 'i').test(source), `vendor id ${vendor} is not hard-coded`);
  }
});

test('V6.5 plugins UI: discovery is driven only by the supplied catalog data', () => {
  const tiny = makeTinyCatalog();
  const model = ui.buildDiscoverModel({ catalog: tiny });
  assert.equal(model.cards.length, 2);
  assert.deepEqual(model.cards.map((c) => c.id), ['alpha-one', 'beta-two']);
  assert.deepEqual(model.sections.map((s) => s.id), ['alpha', 'beta']);
  assert.deepEqual(model.chips.map((c) => c.id), ['all', 'alpha', 'beta']);
  assert.equal(model.chips[0].count, 2);
  assert.equal(model.counts.byStatus['live-verified'], 1);
  assert.equal(model.counts.byStatus['configuration-required'], 1);
  assert.match(model.snapshotNote, /No adapter runtime health check reported/);

  // Module namespace shape (`entries`, `groups`, `asOf`, ...) is accepted too.
  const viaNamespace = ui.buildDiscoverModel({ catalog, state: { group: 'local-tools' } });
  assert.equal(viaNamespace.cards.length, 5);
  assert.deepEqual(viaNamespace.cards.map((c) => c.id).sort(), ['blender', 'git', 'ollama', 'playwright', 'sqlite']);

  // Missing catalog → honest unavailable state, never throws or invents rows.
  const unavailable = ui.renderDiscover({});
  assert.match(unavailable, /Catalog unavailable/);
  assert.ok(!unavailable.includes('data-plugin-id="'));
  assert.equal(ui.buildDiscoverModel({ catalog: null }).unavailable, true);
  assert.equal(ui.normalizeDiscoverCatalog(null), null);
});

// ---------------------------------------------------------------------------
// 2. 40 rows: grouped sections, chips, counts, card fields
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: all 40 catalog rows render grouped with chips, counts and complete card fields', () => {
  const model = ui.buildDiscoverModel({ catalog: catalog.CATALOG });
  assert.equal(model.cards.length, 40);
  assert.equal(new Set(model.cards.map((c) => c.id)).size, 40);
  assert.deepEqual(model.cards.map((c) => c.id).sort(), [...ALL_IDS].sort());
  assert.equal(model.sections.length, 8);
  assert.deepEqual(model.sections.map((s) => s.id), catalog.CATALOG_GROUPS.map((g) => g.id));
  assert.equal(model.sections.reduce((n, s) => n + s.count, 0), 40);
  assert.equal(model.sections.reduce((n, s) => n + s.cards.length, 0), 40);
  for (const section of model.sections) {
    assert.equal(section.count, section.cards.length);
    assert.ok(section.cards.every((c) => c.group === section.id));
    assert.ok(section.description.length > 0);
  }
  assert.equal(model.chips.length, 9);
  assert.equal(model.chips[0].id, 'all');
  assert.equal(model.chips[0].count, 40);
  assert.equal(model.chips.filter((c) => c.active).length, 1);
  assert.equal(model.chips[0].active, true);
  for (const chip of model.chips.slice(1)) {
    assert.equal(chip.count, model.sections.find((s) => s.id === chip.id).count);
  }
  assert.equal(model.viewTabs.length, 3);
  assert.deepEqual(model.viewTabs.map((v) => [v.id, v.count]), [['all', 40], ['favorites', 0], ['recents', 0]]);
  assert.equal(model.layouts.find((l) => l.active).id, 'list');
  assert.equal(model.counts.catalogTotal, 40);
  assert.equal(model.counts.runtimeReported, 0);
  assert.equal(model.counts.catalogByStatus['live-verified'], 5);
  assert.equal(model.counts.catalogByStatus['configuration-required'], 35);
  assert.equal(model.detail, null);
  assert.equal(model.empty, null);
  assert.match(model.snapshotNote, /Live verified 5 · Configuration required 35/);

  // Snapshot-derived states: 5 ready (no sign-in local tools) + 35 configuration required.
  const ready = model.cards.filter((c) => c.state.id === 'ready').map((c) => c.id).sort();
  assert.deepEqual(ready, ['docker', 'git', 'ollama', 'playwright', 'sqlite']);
  assert.ok(model.cards.filter((c) => c.state.id === 'configuration-required').every((c) => c.state.source === 'catalog-snapshot'));
  assert.ok(model.cards.every((c) => c.state.source === 'catalog-snapshot'));

  const byId = Object.fromEntries(catalog.CATALOG_ENTRIES.map((e) => [e.id, e]));
  for (const card of model.cards) {
    const entry = byId[card.id];
    assert.equal(card.name, entry.name);
    assert.equal(card.publisher, entry.publisher);
    assert.ok(card.icon.reference.length > 0, `${card.id}: icon reference slot`);
    assert.ok(card.icon.initial.length > 0, `${card.id}: icon fallback initial`);
    assert.equal(card.icon.bundled, true);
    assert.equal(card.icon.url, getPluginIconUrl(card.id));
    assert.equal(card.icon.src, getPluginIconUrl(card.id));
    assert.match(card.icon.url, /^\/plugin-icons\/[a-z0-9-]+\.svg$/);
    assert.ok(card.state.label.length > 0);
    assert.equal(card.access, 'Read-only');
    assert.equal(card.cost, 'included');
    assert.equal(card.costLabel, 'Included');
    assert.ok(card.costNote.length > 0);
    assert.ok(card.primaryAction.label.length > 0);
    assert.equal(card.primaryAction.actionId, entry.primaryAction);
    assert.equal(card.verificationState, entry.verification.state);
    assert.equal(card.favorite, false);
    assert.equal(card.recent, false);
    assert.equal(card.selected, false);
  }

  const html = ui.renderDiscover({ model });
  assert.equal((html.match(/<article class="shall-pd-card"/g) ?? []).length, 40);
  assert.equal((html.match(/data-icon-slot/g) ?? []).length, 40);
  assert.equal((html.match(/data-icon-reference="simple-icons:/g) ?? []).length, 40);
  assert.equal((html.match(/data-icon-bundled/g) ?? []).length, 40);
  assert.equal((html.match(/data-icon-img/g) ?? []).length, 40);
  for (const entry of catalog.CATALOG_ENTRIES) {
    assert.ok(html.includes(`data-icon-src="${getPluginIconUrl(entry.id)}"`), `${entry.id}: bundled local URL rendered`);
  }
  assert.equal((html.match(/aria-label="Add .* to favorites"/g) ?? []).length, 40);
  assert.equal((html.match(/data-pd-action="primary"/g) ?? []).length, 40);
  assert.equal((html.match(/<section class="shall-pd-section"/g) ?? []).length, 8);
  assert.match(html, /data-pd-action="set-group" data-group="cloud" aria-pressed="false" aria-label="Cloud: 6 plugins"/);
  assert.match(html, /id="shall-pd-count" role="status" aria-live="polite" aria-atomic="true">Showing 40 of 40 plugins\./);
  assert.match(html, /Offline catalog snapshot as of 2026-12-21/);
  assert.ok(!html.includes('<svg'), 'no raw SVG icons');
  // Card buttons for the five snapshot-ready tools are invokable; the other 35 are setup CTAs.
  assert.equal(model.cards.filter((c) => c.primaryAction.intent === 'invoke').length, 5);
  assert.equal(model.cards.filter((c) => c.primaryAction.intent === 'setup').length, 35);
  assert.equal(model.cards.find((c) => c.id === 'git').primaryAction.label, 'Show worktree status');
  assert.equal(model.cards.find((c) => c.id === 'github').primaryAction.label, 'Set up to list accessible repositories');
});

// ---------------------------------------------------------------------------
// 3. Search: typo, Arabic, aliases, parity with the catalog query
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: typo, Arabic and alias search matches catalog queryCatalog ranking', () => {
  const queries = ['githbu', 'ملفات', 'سحابة', 'tickets', 'docker', 'github', 'git', 'DOCKER', 'Cloud Run', 'أمازون', 'قاعدة بيانات', 'zzzzqq', ''];
  for (const query of queries) {
    const expected = catalog.queryCatalog({ query }).entries.map((e) => e.id);
    const actual = ui.matchPluginEntries(catalog.CATALOG_ENTRIES, query).map((h) => h.entry.id);
    assert.deepEqual(actual, expected, `ranking parity for ${JSON.stringify(query)}`);
  }

  const typo = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'githbu' } });
  assert.deepEqual(typo.cards.map((c) => c.id), ['github']);
  assert.equal(typo.counts.total, 1);
  assert.equal(typo.counts.catalogTotal, 40);
  assert.match(typo.summary, /1 of 40 plugins match “githbu”/);

  const arabicFiles = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'ملفات' } });
  assert.equal(arabicFiles.counts.total, 4);
  assert.deepEqual(arabicFiles.cards.map((c) => c.id).sort(), ['dropbox', 'google-drive', 'notion', 'onedrive']);
  const arabicCloud = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'سحابة' } });
  assert.ok(arabicCloud.counts.total >= 6);
  for (const id of ['aws', 'google-cloud', 'microsoft-azure', 'huawei-cloud', 'cloudflare', 'digitalocean']) {
    assert.ok(arabicCloud.cards.some((c) => c.id === id), `سحابة → ${id}`);
  }
  const tickets = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'tickets' } });
  assert.deepEqual(tickets.cards.map((c) => c.id).sort(), ['asana', 'jira', 'linear', 'trello']);

  // Arabic normalization folds hamza/diacritics/tatweel forms.
  assert.equal(ui.normalizeDiscoverText('أَمَازُون'), ui.normalizeDiscoverText('امازون'));
  assert.equal(ui.normalizeDiscoverText('قاعدة بيانات'), 'قاعده بيانات');

  // Whitespace-only query behaves like no query (all 40 rows).
  assert.equal(ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: '   ' } }).cards.length, 40);

  // No match → meaningful empty state with remedy actions, never fabricated rows.
  const none = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'zzzzqq' } });
  assert.equal(none.cards.length, 0);
  assert.equal(none.empty.kind, 'query');
  assert.match(none.empty.title, /No plugins match “zzzzqq”/);
  assert.deepEqual(none.empty.actions.map((a) => a.action), ['clear-query', 'clear-filters']);
  const noneHtml = ui.renderDiscover({ model: none });
  assert.match(noneHtml, /data-pd-empty-kind="query"/);
  assert.match(noneHtml, /data-pd-action="clear-query">Clear search</);
});

// ---------------------------------------------------------------------------
// 4. Category chips, views, layout, empty states
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: category chips, view tabs, list/grid layout and filter-aware counts', () => {
  const local = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { group: 'local-tools' } });
  assert.equal(local.cards.length, 5);
  assert.ok(local.cards.every((c) => c.group === 'local-tools'));
  assert.equal(local.chips.find((c) => c.active).id, 'local-tools');
  assert.equal(local.counts.byGroup['local-tools'], 5);
  assert.equal(local.counts.beforeGroup, 40);
  assert.match(local.summary, /Showing 5 of 40 plugins in Local tools/);

  const cloud = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { group: 'cloud' } });
  assert.equal(cloud.cards.length, 6);

  // Chips reflect the current query (counts before the category filter).
  const q = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'git' } });
  assert.equal(q.chips.find((c) => c.id === 'all').count, q.counts.total);
  assert.ok(q.chips.find((c) => c.id === 'local-tools').count >= 1);

  // Matches hidden by the active category → suggestion + clear actions.
  const hidden = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'github', group: 'local-tools' } });
  assert.equal(hidden.cards.length, 0);
  assert.equal(hidden.empty.kind, 'query');
  assert.match(hidden.empty.message, /hidden by the current category or view/);
  assert.ok(hidden.empty.suggestions.some((s) => s.id === 'github'));
  assert.ok(hidden.empty.actions.some((a) => a.action === 'clear-filters'));

  // Unknown category id falls back to all rows in the model.
  assert.equal(ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { group: 'no-such-group' } }).cards.length, 40);

  // Layout toggle: list/grid root data attribute, aria-pressed and CSS variant.
  const grid = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { layout: 'grid' } });
  assert.equal(grid.state.layout, 'grid');
  const gridHtml = ui.renderDiscover({ model: grid });
  assert.match(gridHtml, /data-pd-root data-pd-layout="grid"/);
  assert.match(gridHtml, /data-pd-action="set-layout" data-layout="grid" aria-pressed="true"/);
  assert.match(gridHtml, /data-pd-action="set-layout" data-layout="list" aria-pressed="false"/);
  assert.match(gridHtml, /class="shall-pd-grid shall-pd-grid--grid"/);
  const listHtml = ui.renderDiscover({ model: ui.buildDiscoverModel({ catalog: catalog.CATALOG }) });
  assert.match(listHtml, /class="shall-pd-grid shall-pd-grid--list"/);

  // Favorites / recents views filter rows and show dedicated counts.
  const favView = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { view: 'favorites', favorites: ['github', 'git', 'not-a-real-id'] } });
  assert.deepEqual(favView.cards.map((c) => c.id).sort(), ['git', 'github']);
  assert.equal(favView.viewTabs.find((v) => v.id === 'favorites').count, 2);
  assert.equal(favView.counts.favorites, 2, 'unknown favorite ids are ignored');
  assert.ok(favView.cards.every((c) => c.favorite === true));

  const recentView = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { view: 'recents', recents: ['ollama', 'git', 'docker'] } });
  // Sections keep catalog group order; within a section the recents order is preserved.
  assert.deepEqual(recentView.cards.map((c) => c.id), ['docker', 'ollama', 'git']);
  assert.deepEqual(recentView.sections.find((s) => s.id === 'local-tools').cards.map((c) => c.id), ['ollama', 'git']);
  const recentLocal = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { view: 'recents', recents: ['ollama', 'git'], group: 'local-tools' } });
  assert.deepEqual(recentLocal.cards.map((c) => c.id), ['ollama', 'git'], 'recents order preserved inside the group');
  assert.equal(recentView.viewTabs.find((v) => v.id === 'recents').count, 3);

  const emptyFav = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { view: 'favorites' } });
  assert.equal(emptyFav.empty.kind, 'favorites');
  assert.equal(emptyFav.empty.title, 'No favorites yet');
  assert.equal(emptyFav.empty.actions[0].view, 'all');
  const emptyRecent = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { view: 'recents' } });
  assert.equal(emptyRecent.empty.kind, 'recents');
  assert.equal(emptyRecent.empty.title, 'No recently viewed plugins yet');
  assert.match(ui.renderDiscover({ model: emptyFav }), /data-pd-empty-kind="favorites"/);
});

test('V6.5 plugins UI: favorites/recents reducers are pure, bounded and JSON-serializable', () => {
  let s = ui.createDiscoverState();
  assert.deepEqual(s, { query: '', group: 'all', view: 'all', layout: 'list', selectedId: null, favorites: [], recents: [], maxRecents: 8 });

  s = ui.discoverReducer(s, { type: 'discover.toggleFavorite', id: 'github' });
  s = ui.discoverReducer(s, { type: 'discover.toggleFavorite', id: 'git' });
  assert.deepEqual(s.favorites, ['github', 'git']);
  s = ui.discoverReducer(s, { type: 'discover.toggleFavorite', id: 'github' });
  assert.deepEqual(s.favorites, ['git']);

  s = ui.discoverReducer(s, { type: 'discover.select', id: 'git' });
  s = ui.discoverReducer(s, { type: 'discover.select', id: 'github' });
  s = ui.discoverReducer(s, { type: 'discover.select', id: 'git' });
  assert.deepEqual(s.recents, ['git', 'github'], 'newest first, de-duplicated');
  assert.equal(s.selectedId, 'git');

  s = ui.discoverReducer(s, { type: 'discover.setQuery', query: 'git' });
  s = ui.discoverReducer(s, { type: 'discover.setGroup', group: 'local-tools' });
  s = ui.discoverReducer(s, { type: 'discover.setView', view: 'favorites' });
  s = ui.discoverReducer(s, { type: 'discover.setLayout', layout: 'grid' });
  assert.equal(s.query, 'git');
  assert.equal(s.group, 'local-tools');
  assert.equal(s.view, 'favorites');
  assert.equal(s.layout, 'grid');

  s = ui.discoverReducer(s, { type: 'discover.closeDetail' });
  assert.equal(s.selectedId, null);
  s = ui.discoverReducer(s, { type: 'discover.clearQuery' });
  assert.equal(s.query, '');
  s = ui.discoverReducer(s, { type: 'discover.clearFilters' });
  assert.equal(s.group, 'all');
  assert.equal(s.view, 'all');
  s = ui.discoverReducer(s, { type: 'discover.clearRecents' });
  assert.deepEqual(s.recents, []);
  // Invalid actions/values are ignored and never mutate the previous object.
  const before = s;
  assert.deepEqual(ui.discoverReducer(s, { type: 'nope' }), before);
  assert.equal(ui.discoverReducer(s, { type: 'discover.setView', view: 'bogus' }).view, 'all');
  assert.equal(ui.discoverReducer(s, { type: 'discover.setLayout', layout: 'bogus' }).layout, 'grid');

  // Bounded recents + hydrate + reset.
  let cap = ui.createDiscoverState({ maxRecents: 2 });
  for (const id of ['git', 'docker', 'ollama']) cap = ui.discoverReducer(cap, { type: 'discover.select', id });
  assert.deepEqual(cap.recents, ['ollama', 'docker']);
  const hydrated = ui.discoverReducer(ui.createDiscoverState(), { type: 'discover.hydrate', favorites: ['git', 'git', 'github'], recents: ['docker'], layout: 'grid' });
  assert.deepEqual(hydrated.favorites, ['git', 'github']);
  assert.deepEqual(hydrated.recents, ['docker']);
  assert.equal(hydrated.layout, 'grid');
  assert.equal(ui.discoverReducer(hydrated, { type: 'discover.reset' }).favorites.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(hydrated)), hydrated, 'state is JSON-serializable');

  // Rendered favorite + selected state.
  const model = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { ...hydrated, selectedId: 'docker' } });
  assert.equal(model.cards.find((c) => c.id === 'git').favorite, true);
  assert.equal(model.cards.find((c) => c.id === 'github').favorite, true);
  const html = ui.renderDiscover({ model });
  assert.match(html, /data-pd-action="favorite" data-plugin-id="git" aria-pressed="true" aria-label="Remove Git from favorites"/);
  assert.match(html, /data-pd-action="favorite" data-plugin-id="docker" aria-pressed="false" aria-label="Add Docker to favorites"/);
});

// ---------------------------------------------------------------------------
// 5. Detail panel
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: detail panel covers requirements, destination, actions, scopes, limitations, verification, last operation, disconnect for all 40 rows', () => {
  for (const entry of catalog.CATALOG_ENTRIES) {
    const model = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { selectedId: entry.id } });
    const detail = model.detail;
    assert.ok(detail, `${entry.id}: detail present`);
    assert.equal(detail.id, entry.id);
    assert.equal(detail.name, entry.name);
    assert.equal(detail.publisher, entry.publisher);
    assert.deepEqual(detail.requirements, [...entry.prerequisites]);
    assert.equal(detail.dataDestination, entry.dataDestination);
    assert.equal(detail.actions.length, entry.actions.length);
    assert.deepEqual(detail.actions.map((a) => a.id), entry.actions.map((a) => a.id));
    assert.deepEqual(detail.scopes, [...entry.scopes]);
    assert.deepEqual(detail.limitations, [...entry.limitations]);
    assert.equal(detail.verification.evidence, entry.verification.evidence);
    assert.equal(detail.verification.asOf, entry.verification.asOf);
    assert.equal(detail.verification.liveVerified, entry.verification.liveVerified === true);
    assert.equal(detail.lastOperation, null, `${entry.id}: no invented operation`);
    assert.equal(detail.disconnect.canDisconnect, false, `${entry.id}: nothing to disconnect by default`);
    assert.ok(detail.authMethods.length >= 1);
    assert.ok(detail.icon.reference.length > 0);
    assert.equal(detail.favorite, false);
    assert.equal(model.cards.find((c) => c.id === entry.id).selected, true);
  }

  // Configuration-required plugin: all action buttons disabled, no disconnect, honest no-credential copy.
  const gh = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { selectedId: 'github' } });
  assert.equal(gh.detail.state.id, 'configuration-required');
  assert.ok(gh.detail.actions.every((a) => a.enabled === false));
  assert.match(gh.detail.actions[0].disabledReason, /Unavailable in the current state/);
  assert.equal(gh.detail.disconnect.canDisconnect, false);
  assert.match(gh.detail.disconnect.reason, /No account is connected/);
  const ghHtml = ui.renderDiscover({ model: gh });
  for (const marker of [
    'id="shall-pd-detail"', 'role="region"', 'aria-labelledby="shall-pd-detail-title"',
    '>Verification</h3>', '>Requirements</h3>', '>Data destination</h3>', '>Actions', '>Scopes</h3>',
    '>Limitations</h3>', '>Last operation</h3>', '>Disconnect</h3>',
  ]) assert.ok(ghHtml.includes(marker), `detail markup has ${marker}`);
  assert.ok(ghHtml.includes(ui.escapeHtml(catalog.getCatalogEntry('github').dataDestination)));
  assert.match(ghHtml, /No operation has been reported for this plugin yet\./);
  assert.ok(!ghHtml.includes('data-pd-action="disconnect"'), 'no enabled disconnect when nothing is connected');
  assert.match(ghHtml, /data-pd-action="close-detail"/);
  const disabledRuns = ghHtml.match(/data-pd-action="run-action"[^>]*disabled/g) ?? [];
  assert.equal(disabledRuns.length, 2, 'both GitHub actions disabled while configuration is required');

  // Snapshot-ready local tool: actions are enabled and the run buttons are not disabled.
  const git = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { selectedId: 'git' } });
  assert.equal(git.detail.state.id, 'ready');
  assert.ok(git.detail.actions.length === 2 && git.detail.actions.every((a) => a.enabled === true));
  const gitHtml = ui.renderDiscover({ model: git });
  assert.ok(!/data-pd-action="run-action"[^>]*disabled/.test(gitHtml));
  assert.match(gitHtml, /data-pd-action="run-action" data-plugin-id="git" data-action-id="status"/);
  assert.match(gitHtml, /Ready · No sign-in required/);
  assert.match(gitHtml, /Catalog snapshot as of 2026-12-21/);

  // Connected runtime record: last operation, checked date and disconnect are shown.
  const connected = ui.derivePluginState(catalog.getCatalogEntry('github'), {
    enabled: true,
    health: { ok: true, data: { account: 'octocat' } },
    checkedAt: '2026-12-21T12:00:00Z',
    canDisconnect: true,
    lastOperation: { status: 'ok', title: 'List accessible repositories', actionId: 'repos.list', summary: '12 repositories', at: '2026-12-21T12:01:00Z' },
  });
  const ghConnected = ui.buildDiscoverModel({
    catalog: catalog.CATALOG,
    state: { selectedId: 'github' },
    adapters: { records: { github: {
      enabled: true,
      health: { ok: true, data: { account: 'octocat' } },
      checkedAt: '2026-12-21T12:00:00Z',
      canDisconnect: true,
      lastOperation: { status: 'ok', title: 'List accessible repositories', actionId: 'repos.list', summary: '12 repositories', at: '2026-12-21T12:01:00Z' },
    } } },
  });
  assert.equal(ghConnected.detail.state.id, 'connected');
  assert.equal(ghConnected.detail.checkedAt, '2026-12-21T12:00:00Z');
  assert.equal(ghConnected.detail.lastOperation.statusLabel, 'Succeeded');
  assert.equal(ghConnected.detail.lastOperation.summary, '12 repositories');
  assert.equal(ghConnected.detail.disconnect.canDisconnect, true);
  assert.ok(ghConnected.detail.actions.every((a) => a.enabled === true));
  assert.ok(ghConnected.cards.find((c) => c.id === 'github').primaryAction.intent === 'invoke');
  const connHtml = ui.renderDiscover({ model: ghConnected });
  assert.match(connHtml, /data-pd-action="disconnect" data-plugin-id="github"/);
  assert.match(connHtml, /12 repositories/);
  assert.match(connHtml, /Runtime health checked at 2026-12-21T12:00:00Z/);
  assert.match(connHtml, /data-pd-action="primary" data-plugin-id="github" data-pd-intent="invoke" data-action-id="repos\.list"/);

  // Selected detail survives when the row is filtered out of the list.
  const filtered = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { query: 'docker', selectedId: 'github' } });
  assert.equal(filtered.cards.length, 1);
  assert.equal(filtered.detail.id, 'github');

  // unknown selection id → no detail.
  assert.equal(ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { selectedId: 'not-a-plugin' } }).detail, null);
});

// ---------------------------------------------------------------------------
// 6. State distinctions
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: ready/connected/limited/configuration-required/missing-dependency/no-credential and friends are distinct', () => {
  const entry = (id) => catalog.getCatalogEntry(id);
  const state = (id, record) => ui.derivePluginState(entry(id), record);

  const ready = state('git', null);
  assert.equal(ready.id, 'ready');
  assert.equal(ready.label, 'Ready · No sign-in required');
  assert.equal(ready.source, 'catalog-snapshot');
  assert.equal(ready.liveVerified, true);

  const snapshotConfig = state('github', null);
  assert.equal(snapshotConfig.id, 'configuration-required');
  assert.equal(snapshotConfig.source, 'catalog-snapshot');

  const connected = state('github', { enabled: true, health: { ok: true, data: { account: 'octocat' } }, checkedAt: '2026-12-21T12:00:00Z' });
  assert.equal(connected.id, 'connected');
  assert.equal(connected.label, 'Connected');
  assert.equal(connected.source, 'adapter-health');
  assert.equal(connected.detail, 'Connected as octocat');
  assert.equal(connected.checkedAt, '2026-12-21T12:00:00Z');

  const limited = state('github', { enabled: true, health: { ok: true, data: { account: 'octocat' } }, limitations: ['Read only public repositories'] });
  assert.equal(limited.id, 'limited');
  assert.equal(limited.label, 'Connected · Limited');
  assert.match(limited.detail, /Limited: Read only public repositories/);
  const forbidden = state('github', { enabled: true, health: { ok: false, error: { code: 'forbidden', message: 'Missing scope read:org' } } });
  assert.equal(forbidden.id, 'limited');

  const missingDep = state('playwright', { enabled: true, health: { ok: false, error: { code: 'missing_tool', message: 'playwright-core not resolvable', remedy: 'Install playwright-core or configure modulePath' } } });
  assert.equal(missingDep.id, 'missing-dependency');
  assert.equal(missingDep.label, 'Missing dependency');
  assert.equal(missingDep.remedy, 'Install playwright-core or configure modulePath');
  assert.equal(missingDep.source, 'adapter-health');

  const noCred = state('github', { enabled: true, credential: 'missing', health: { ok: false, error: { code: 'configuration_required', message: 'No access token', remedy: 'Add a token' } } });
  assert.equal(noCred.id, 'no-credential');
  assert.equal(noCred.label, 'No credential');
  assert.equal(noCred.remedy, 'Add a token');
  assert.equal(noCred.source, 'adapter-health');
  // credential-only auth (github: token/oauth) without an explicit credential flag also reads as no-credential.
  assert.equal(state('github', { enabled: true, health: { ok: false, error: { code: 'configuration_required', message: 'No token' } } }).id, 'no-credential');
  assert.equal(state('github', { enabled: true, health: { ok: false, error: { code: 'unauthorized', message: 'Token rejected' } } }).id, 'no-credential');

  const k8s = state('kubernetes', { enabled: true, health: { ok: false, error: { code: 'configuration_required', message: 'No current kubeconfig context', remedy: 'Select a context' } } });
  assert.equal(k8s.id, 'configuration-required');
  assert.equal(k8s.remedy, 'Select a context');
  // Explicit credential not missing → configuration required rather than no-credential.
  const needsProject = state('github', { enabled: true, credential: 'present', health: { ok: false, error: { code: 'configuration_required', message: 'Choose a project', remedy: 'Pick a project' } } });
  assert.equal(needsProject.id, 'configuration-required');

  assert.equal(state('github', { enabled: false, installed: true }).id, 'disabled');
  assert.equal(state('github', { enabled: false }).id, 'not-enabled');
  assert.equal(state('github', { enabled: true, health: { ok: false, error: { code: 'policy_denied', message: 'Blocked by policy' } } }).id, 'blocked');
  assert.equal(state('github', { enabled: true, health: { ok: false, error: { code: 'timeout', message: 'Timed out' } } }).id, 'error');
  assert.equal(state('github', { enabled: true, health: { ok: false, error: { code: 'rate_limited', message: 'Slow down' } } }).id, 'error');

  const simulated = { ...makeTinyCatalog().entries[0], id: 'sim', verification: { state: 'implemented-simulated', label: 'Implemented and simulated only', asOf: '2026-12-21', evidence: 'Simulated', liveVerified: false } };
  assert.equal(ui.derivePluginState(simulated, null).id, 'simulated-only');
  const unknown = { ...makeTinyCatalog().entries[0], id: 'unk', verification: undefined };
  assert.equal(ui.derivePluginState(unknown, null).id, 'unknown');
  assert.equal(ui.derivePluginState({ ...unknown, verification: { state: 'blocked' } }, null).id, 'blocked');
  assert.equal(ui.derivePluginState({ ...unknown, verification: { state: 'missing' } }, null).id, 'missing-dependency');

  // Explicit host override wins and is labelled as a record-sourced state.
  const explicit = state('github', { state: 'limited', detail: 'Token lacks read:org', remedy: 'Re-authorize', checkedAt: '2026-12-21T12:00:00Z', liveVerified: true });
  assert.equal(explicit.id, 'limited');
  assert.equal(explicit.detail, 'Token lacks read:org');
  assert.equal(explicit.remedy, 'Re-authorize');
  assert.equal(explicit.source, 'adapter-record');

  // Every state id renders a labelled chip with a defined tone.
  for (const id of ui.PLUGIN_UI_STATE_IDS) {
    const def = ui.PLUGIN_UI_STATE_DEFS[id];
    assert.ok(def.label && def.tone && def.detail, `state def ${id}`);
  }

  // State-driven CTA intent/label.
  const ghEntry = entry('github');
  assert.equal(ui.primaryCtaFor(ghEntry, ready).intent, 'invoke');
  assert.equal(ui.primaryCtaFor(ghEntry, connected).label, 'List accessible repositories');
  assert.equal(ui.primaryCtaFor(ghEntry, connected).enabled, true);
  assert.equal(ui.primaryCtaFor(ghEntry, snapshotConfig).intent, 'setup');
  assert.match(ui.primaryCtaFor(ghEntry, snapshotConfig).label, /^Set up to list accessible repositories$/);
  const disabledState = ui.derivePluginState(ghEntry, { enabled: false, installed: true });
  assert.equal(ui.primaryCtaFor(ghEntry, disabledState).intent, 'enable');
  assert.match(ui.primaryCtaFor(ghEntry, disabledState).label, /^Enable to /);
  assert.equal(ui.primaryCtaFor(ghEntry, state('github', { enabled: true, health: { ok: false, error: { code: 'timeout', message: 'x' } } })).intent, 'retry');
  assert.equal(ui.primaryCtaFor(ghEntry, { id: 'unknown', label: 'Not checked' }).intent, 'check');
  assert.equal(ui.primaryCtaFor(ghEntry, { id: 'simulated-only', label: 'Simulated' }).enabled, false);
  // blockedActionIds disables that action but not the CTA of other states.
  const blockedCta = ui.primaryCtaFor(ghEntry, connected, { blockedActionIds: ['repos.list'] });
  assert.equal(blockedCta.intent, 'blocked');
  assert.equal(blockedCta.enabled, false);

  // Model with runtime records reflects the reported mix and counts runtime reports.
  const adapters = { records: {
    github: { enabled: true, health: { ok: true, data: { account: 'octocat' } }, limitations: ['Public repositories only'] },
    playwright: { enabled: true, health: { ok: false, error: { code: 'missing_tool', message: 'playwright-core missing', remedy: 'Install playwright-core' } } },
    kubernetes: { enabled: true, health: { ok: false, error: { code: 'configuration_required', message: 'No context', remedy: 'Select a context' } } },
    docker: { enabled: true, health: { ok: true, data: { version: '29.9.3' } } },
  } };
  const mix = ui.buildDiscoverModel({ catalog: catalog.CATALOG, adapters, state: { selectedId: 'github' } });
  assert.equal(mix.counts.runtimeReported, 4);
  const stateById = Object.fromEntries(mix.cards.map((c) => [c.id, c.state.id]));
  assert.equal(stateById.github, 'limited');
  assert.equal(stateById.playwright, 'missing-dependency');
  assert.equal(stateById.kubernetes, 'configuration-required');
  assert.equal(stateById.docker, 'ready');
  assert.equal(mix.detail.state.id, 'limited');
  assert.equal(mix.cards.find((c) => c.id === 'docker').state.detail, '29.9.3');
  assert.match(mix.snapshotNote, /4 adapter runtime records included/);
  const mixHtml = ui.renderDiscover({ model: mix });
  assert.match(mixHtml, /data-plugin-id="github" data-pd-state="limited"/);
  assert.match(mixHtml, /data-plugin-id="playwright" data-pd-state="missing-dependency"/);
  assert.match(mixHtml, /data-plugin-id="kubernetes" data-pd-state="configuration-required"/);
  assert.match(mixHtml, /data-plugin-id="docker" data-pd-state="ready"/);
});

// ---------------------------------------------------------------------------
// 7. Escaping / no raw untrusted markup
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: hostile catalog values are escaped in cards, detail, empty state and tool rows; only https docs become links', () => {
  assert.equal(ui.escapeHtml('<a href="x" onclick=\'y\'>&'), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;');
  assert.equal(ui.escapeHtml(null), '');
  assert.equal(ui.safeHttpsUrl('javascript:alert(1)'), null);
  assert.equal(ui.safeHttpsUrl('http://example.com'), null);
  assert.equal(ui.safeHttpsUrl('data:text/html,x'), null);
  assert.equal(ui.safeHttpsUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');

  const evil = hostileCatalog();
  const model = ui.buildDiscoverModel({ catalog: evil, state: { selectedId: 'evil-1' } });
  assert.equal(model.cards.length, 1);
  assert.equal(model.detail.id, 'evil-1');
  // Only the https doc survives URL sanitization.
  assert.deepEqual(model.detail.docs.length, 1);
  assert.ok(model.detail.docs[0].startsWith('https://example.com/ok'));
  assert.equal(model.detail.icon.slug, '');
  assert.equal(model.cards[0].icon.slug, '');

  const html = ui.renderDiscover({ model });
  for (const raw of [/<script\b/i, /<svg\b/i, /<img\b/i, /<iframe\b/i, /<b>\s*Alpha/i, /<i>lic/i, /<b>dest/i]) {
    assert.ok(!raw.test(html), `raw markup leaked: ${raw}`);
  }
  for (const tag of html.match(/<\/?[a-zA-Z][^>]*>/g) ?? []) {
    const withoutValues = tag.replace(/="[^"]*"/g, '=""');
    assert.ok(!/\son[a-z]+\s*=/i.test(withoutValues), `event-handler attribute leaked in tag: ${tag.slice(0, 100)}`);
  }
  assert.ok(!/href="javascript:/i.test(html), 'no javascript: href');
  assert.ok(!/href="http:\/\//i.test(html), 'no insecure docs link');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'name is visible as escaped text');
  assert.ok(html.includes('&lt;b&gt;dest&lt;/b&gt;'), 'data destination escaped');
  assert.ok(html.includes('&lt;script&gt;evidence()&lt;/script&gt;'), 'verification evidence escaped');

  // Search for the escaped text still works (no regex/HTML interpretation).
  const found = ui.buildDiscoverModel({ catalog: evil, state: { query: 'alert' } });
  assert.equal(found.cards.length, 1);

  // Empty state with a hostile query echoes it escaped only.
  const emptyQuery = ui.buildDiscoverModel({ catalog: evil, state: { query: '<script>alert(9)</script>' } });
  const emptyHtml = ui.renderDiscover({ model: emptyQuery });
  assert.ok(!/<script\b/i.test(emptyHtml));
  assert.ok(emptyHtml.includes('&lt;script&gt;alert(9)&lt;/script&gt;'));

  // Tools picker with hostile tool fields.
  const toolModel = ui.buildToolsPickerModel({
    catalog: evil,
    tools: [{
      name: 'evil" onclick="alert(1)', title: '<img src=x onerror=alert(2)>', description: '<script>tool()</script>',
      adapterId: 'evil-1', actionId: 'a', access: 'read', risk: 'low',
    }],
    state: { open: true },
  });
  const toolHtml = ui.renderToolsPicker({ model: toolModel });
  for (const raw of [/<script\b/i, /<img\b/i, /<svg\b/i]) assert.ok(!raw.test(toolHtml), `raw tool markup leaked: ${raw}`);
  for (const tag of toolHtml.match(/<\/?[a-zA-Z][^>]*>/g) ?? []) {
    const withoutValues = tag.replace(/="[^"]*"/g, '=""');
    assert.ok(!/\son[a-z]+\s*=/i.test(withoutValues), `event-handler attribute leaked in tools tag: ${tag.slice(0, 100)}`);
  }
  assert.ok(toolHtml.includes('&lt;img src=x onerror=alert(2)&gt;'));
});

// ---------------------------------------------------------------------------
// 8. Tools picker (near the composer)
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: Tools picker uses real discovered tools, inclusion/exclusion, search and restriction summaries', () => {
  const tools = realTools();
  assert.ok(tools.length >= 4, 'real registry returned discovered tools for enabled adapters');
  assert.ok(tools.every((t) => typeof t.name === 'string' && t.adapterId && t.actionId));

  const base = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG });
  assert.equal(base.counts.discovered, tools.length);
  assert.equal(base.counts.available, tools.length);
  assert.equal(base.counts.included, 0);
  assert.equal(base.counts.excluded, 0);
  assert.equal(base.open, false);
  assert.equal(base.restrictions.restricted, false);
  assert.equal(base.restrictions.text, 'Applies to any workspace, any project and any agent.');
  assert.deepEqual(base.restrictions.parts.map((p) => [p.key, p.restricted, p.value]), [
    ['workspace', false, 'Any workspace'], ['project', false, 'Any project'], ['agent', false, 'Any agent'],
  ]);
  const baseHtml = ui.renderToolsPicker({ model: base });
  assert.match(baseHtml, /data-pd-action="tools-toggle"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"[^>]*aria-controls="shall-pd-tools-panel"/);
  assert.match(baseHtml, /id="shall-pd-tools-panel" role="dialog" aria-labelledby="shall-pd-tools-title" hidden>/);
  assert.match(baseHtml, /aria-label="Available tools"/);
  assert.equal((baseHtml.match(/class="shall-pd-tool"/g) ?? []).length, tools.length);
  assert.match(baseHtml, /Applies to any workspace, any project and any agent\./);

  // Opening and searching.
  const open = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: { open: true, query: 'diff' } });
  assert.equal(open.tools.length, 1);
  assert.equal(open.tools[0].name, 'git.diff');
  const worktreeSearch = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: { query: 'worktree' } });
  assert.deepEqual(worktreeSearch.tools.map((t) => t.name).sort(), ['git.diff', 'git.status'], 'search covers title and description');
  assert.equal(open.tools[0].modeLabel, 'Available');
  const openHtml = ui.renderToolsPicker({ model: open });
  assert.match(openHtml, /aria-expanded="true"/);
  assert.ok(!/id="shall-pd-tools-panel"[^>]*hidden/.test(openHtml));
  const noHit = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: { query: 'zzzzzz' } });
  assert.equal(noHit.tools.length, 0);
  assert.equal(noHit.empty.kind, 'query');
  assert.match(ui.renderToolsPicker({ model: noHit }), /data-pd-tools-empty-kind="query"/);

  // Reducer: include, exclude, exclusion wins, reset.
  let ts = ui.createToolsPickerState();
  ts = ui.toolsPickerReducer(ts, { type: 'tools.toggleOpen' });
  assert.equal(ts.open, true);
  ts = ui.toolsPickerReducer(ts, { type: 'tools.include', tool: 'git.status' });
  assert.deepEqual(ts.included, ['git.status']);
  let m = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: ts });
  assert.equal(m.counts.included, 1);
  assert.equal(m.counts.available, 1, 'an explicit inclusion list limits availability to included tools');
  assert.equal(m.counts.discovered, tools.length);
  assert.equal(m.tools.find((t) => t.name === 'git.status').modeLabel, 'Included');
  assert.equal(m.tools.find((t) => t.name === 'git.diff').modeLabel, 'Not included');
  assert.equal(m.tools.find((t) => t.name === 'git.diff').available, false);

  ts = ui.toolsPickerReducer(ts, { type: 'tools.exclude', tool: 'git.status' });
  assert.deepEqual(ts.excluded, ['git.status']);
  assert.deepEqual(ts.included, [], 'excluding an included tool removes the inclusion');
  m = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: ts });
  assert.equal(m.counts.excluded, 1);
  assert.equal(m.counts.included, 0);
  assert.equal(m.counts.available, tools.length - 1);
  assert.equal(m.tools.find((t) => t.name === 'git.status').modeLabel, 'Excluded');
  assert.equal(m.tools.find((t) => t.name === 'git.status').available, false);
  // Exclude wins when included state also names the tool (defensive: hand-built state).
  const both = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: { included: ['git.diff'], excluded: ['git.diff'] } });
  assert.equal(both.counts.available, 0, 'with an inclusion list, an excluded included tool leaves nothing available');
  assert.equal(both.tools.find((t) => t.name === 'git.diff').available, false);

  // Excluding everything else leaves only the explicitly included tool.
  ts = ui.toolsPickerReducer(ts, { type: 'tools.resetTool', tool: 'git.status' });
  ts = ui.toolsPickerReducer(ts, { type: 'tools.include', tool: 'git.diff' });
  m = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: ts });
  assert.equal(m.counts.available, 1);
  assert.equal(m.tools.find((t) => t.name === 'git.diff').available, true);
  const mHtml = ui.renderToolsPicker({ model: m });
  assert.match(mHtml, /data-pd-action="tools-include" data-tool="git\.diff" aria-pressed="true"/);
  assert.match(mHtml, /data-pd-action="tools-exclude" data-tool="git\.diff" aria-pressed="false"/);
  ts = ui.toolsPickerReducer(ts, { type: 'tools.reset' });
  assert.deepEqual(ts.included, []);
  assert.deepEqual(ts.excluded, []);
  assert.equal(ts.query, '');

  // Restriction summaries: workspace/project/agent with legacy flat and canonical shapes.
  ts = ui.toolsPickerReducer(ts, { type: 'tools.setRestrictions', restrictions: { workspaceId: 'ws-1', workspaceName: 'Control Center', project: { id: 'prj-2', label: 'Shall' }, agentId: 'planner' } });
  m = ui.buildToolsPickerModel({ tools, catalog: catalog.CATALOG, state: ts });
  assert.equal(m.restrictions.restricted, true);
  assert.equal(m.restrictions.text, 'Restricted: Workspace: Control Center · Project: Shall · Agent: planner.');
  assert.deepEqual(m.restrictions.parts.map((p) => p.value), ['Control Center', 'Shall', 'planner']);
  assert.equal(m.restrictions.parts.find((p) => p.key === 'workspace').restricted, true);
  const restrictedHtml = ui.renderToolsPicker({ model: m });
  assert.ok(restrictedHtml.includes('Restricted: Workspace: Control Center · Project: Shall · Agent: planner.'));
  assert.match(restrictedHtml, /data-pd-restriction-part="workspace"/);
  assert.match(restrictedHtml, /data-pd-action="tools-clear-restrictions">Clear restrictions</);
  ts = ui.toolsPickerReducer(ts, { type: 'tools.clearRestrictions' });
  assert.equal(ui.summarizeToolRestrictions(ts.restrictions).restricted, false);
  // Patch merge keeps previous fields and validates normalization.
  ts = ui.toolsPickerReducer(ts, { type: 'tools.setRestrictions', restrictions: { agent: 'reviewer' } });
  ts = ui.toolsPickerReducer(ts, { type: 'tools.setRestrictions', restrictions: { project: 'prj-9' } });
  assert.equal(ts.restrictions.agent.label, 'reviewer');
  assert.equal(ts.restrictions.project.id, 'prj-9');
  assert.equal(ts.restrictions.workspace, null);
  assert.equal(ui.normalizeRestrictions({ workspaceId: '', projectName: 'P', agent: { id: 'a1' } }).workspace, null);
  assert.equal(ui.normalizeRestrictions('not-an-object').workspace, null);
  // mergeToolRestrictions changes only the supplied slot and can clear a slot explicitly.
  const merged = ui.mergeToolRestrictions({ workspace: { id: 'ws-1', label: 'Control Center' }, agent: 'planner' }, { project: 'prj-2' });
  assert.deepEqual(merged, {
    workspace: { id: 'ws-1', label: 'Control Center' },
    project: { id: 'prj-2', label: 'prj-2' },
    agent: { id: 'planner', label: 'planner' },
  });
  assert.equal(ui.mergeToolRestrictions(merged, { workspace: null }).workspace, null);
  assert.equal(ui.mergeToolRestrictions(merged, { agent: '' }).agent, null);
  assert.deepEqual(ui.mergeToolRestrictions(merged, {}), merged);

  // Only supplied/discovered tools are listed: catalog alone yields none.
  const noTools = ui.buildToolsPickerModel({ catalog: catalog.CATALOG });
  assert.equal(noTools.counts.discovered, 0);
  assert.equal(noTools.tools.length, 0);
  assert.equal(noTools.empty.kind, 'no-tools');
  assert.match(noTools.empty.message, /Connect and enable a plugin/);
  const noToolsHtml = ui.renderToolsPicker({ model: noTools });
  assert.match(noToolsHtml, /data-pd-tools-empty-kind="no-tools"/);
  assert.equal((noToolsHtml.match(/class="shall-pd-tool"/g) ?? []).length, 0);

  // Bundle `adapters.tools` is used when `tools` is omitted; disabled adapters' tools are never offered.
  const bundled = ui.buildToolsPickerModel({ catalog: catalog.CATALOG, adapters: { records: { git: { enabled: true } }, tools } });
  assert.equal(bundled.counts.discovered, tools.length);
  const disabled = ui.buildToolsPickerModel({ catalog: catalog.CATALOG, adapters: { records: { git: { enabled: false }, github: { enabled: false } } }, tools });
  assert.equal(disabled.counts.discovered, 0);
  assert.equal(disabled.empty.kind, 'no-tools');
  const singleObj = ui.buildToolsPickerModel({ catalog: catalog.CATALOG, tools: tools.slice(0, 2), adapters: { git: { enabled: true } } });
  assert.equal(singleObj.counts.discovered, 2);
  assert.ok(singleObj.tools.every((t) => t.providerName.length > 0 && t.title.length > 0));
});

// ---------------------------------------------------------------------------
// 9. Keyboard + ARIA + dataset action mapping
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: accessible labels/ARIA, keyboard helpers and dataset→action mapping', () => {
  const model = ui.buildDiscoverModel({ catalog: catalog.CATALOG, state: { selectedId: 'git', view: 'all', favorites: ['git'] } });
  const html = ui.renderDiscover({ model });
  assert.match(html, /<section class="shall-pd"[^>]*aria-label="Plugins Discover"/);
  assert.match(html, /<label class="shall-pd-search-label" for="shall-pd-search">Search plugins<\/label>/);
  assert.match(html, /<input class="shall-pd-search-input" id="shall-pd-search" name="plugin-search" type="search" value=""[^>]*aria-describedby="shall-pd-count" aria-controls="shall-pd-results"/);
  assert.match(html, /<div class="shall-pd-chips" role="group" aria-label="Categories">/);
  assert.match(html, /<div class="shall-pd-views" role="group" aria-label="Plugin views">/);
  assert.match(html, /<div class="shall-pd-layouts" role="group" aria-label="Display layout">/);
  assert.match(html, /data-pd-action="favorite" data-plugin-id="git" aria-pressed="true"/);
  assert.match(html, /data-pd-action="open" data-plugin-id="git" aria-expanded="true" aria-controls="shall-pd-detail"/);
  assert.match(html, /<aside class="shall-pd-detail" id="shall-pd-detail" role="region" aria-labelledby="shall-pd-detail-title"/);
  assert.match(html, /<button type="button" class="shall-pd-detail-close" data-pd-action="close-detail" aria-label="Close details for Git">/);
  assert.match(html, /aria-live="polite"/);
  assert.ok(!/onclick=/i.test(html), 'no inline event handlers in markup');
  // Every button declares a type so it cannot submit an enclosing form.
  const buttons = html.match(/<button\b[^>]*>/g) ?? [];
  assert.ok(buttons.length > 0 && buttons.every((b) => /type="button"/.test(b)), 'all buttons are type=button');

  let s = ui.createDiscoverState({ query: 'git', group: 'cloud', view: 'favorites', selectedId: 'github', favorites: ['github'] });
  let r = ui.discoverKeydown(s, 'Escape');
  assert.equal(r.handled, true);
  assert.equal(r.state.selectedId, null);
  r = ui.discoverKeydown(r.state, 'Escape');
  assert.equal(r.state.query, '');
  assert.equal(r.focus, 'search');
  r = ui.discoverKeydown(r.state, 'Escape');
  assert.equal(r.state.group, 'all');
  assert.equal(r.state.view, 'all');
  assert.equal(ui.discoverKeydown(r.state, 'Escape').handled, false);

  const ids = ['git', 'github', 'docker'];
  s = ui.createDiscoverState();
  r = ui.discoverKeydown(s, 'ArrowDown', { visibleIds: ids });
  assert.equal(r.state.selectedId, 'git');
  assert.equal(r.focus, 'card:git');
  r = ui.discoverKeydown(r.state, 'ArrowDown', { visibleIds: ids });
  assert.equal(r.state.selectedId, 'github');
  r = ui.discoverKeydown(r.state, 'ArrowUp', { visibleIds: ids });
  assert.equal(r.state.selectedId, 'git');
  r = ui.discoverKeydown(r.state, 'End', { visibleIds: ids });
  assert.equal(r.state.selectedId, 'docker');
  r = ui.discoverKeydown(r.state, 'Home', { visibleIds: ids });
  assert.equal(r.state.selectedId, 'git');
  assert.equal(ui.discoverKeydown(r.state, 'ArrowRight', { visibleIds: ids }).handled, false);
  r = ui.discoverKeydown(r.state, 'ArrowRight', { visibleIds: ids, grid: true });
  assert.equal(r.state.selectedId, 'github');
  assert.deepEqual(r.state.recents.slice(0, 2), ['github', 'git'], 'arrow selection records recents through discover.select');

  const slash = ui.discoverKeydown(s, '/', { visibleIds: ids });
  assert.equal(slash.handled, true);
  assert.equal(slash.focus, 'search');
  assert.equal(ui.discoverKeydown(s, '/', { visibleIds: ids, isEditable: true }).handled, false);
  assert.equal(ui.discoverKeydown(s, 'ArrowDown', { visibleIds: [] }).handled, false);
  assert.equal(ui.discoverKeydown(s, 'x', { visibleIds: ids }).handled, false);

  let ts = ui.createToolsPickerState({ open: true });
  let tr = ui.toolsPickerKeydown(ts, 'Escape');
  assert.equal(tr.handled, true);
  assert.equal(tr.state.open, false);
  assert.equal(tr.focus, 'trigger');
  tr = ui.toolsPickerKeydown(ts, '/');
  assert.equal(tr.handled, true);
  assert.equal(tr.focus, 'tools-search');
  assert.equal(ui.toolsPickerKeydown(ts, '/', { isEditable: true }).handled, false);
  assert.equal(ui.toolsPickerKeydown(ui.createToolsPickerState({ open: false }), 'Escape').handled, false);

  assert.deepEqual(ui.discoverActionFromDataset({ pdAction: 'set-group', group: 'cloud' }), { type: 'discover.setGroup', group: 'cloud' });
  assert.deepEqual(ui.discoverActionFromDataset({ pdAction: 'set-view', view: 'favorites' }), { type: 'discover.setView', view: 'favorites' });
  assert.deepEqual(ui.discoverActionFromDataset({ pdAction: 'set-layout', layout: 'grid' }), { type: 'discover.setLayout', layout: 'grid' });
  assert.deepEqual(ui.discoverActionFromDataset({ pdAction: 'open', pluginId: 'git' }), { type: 'discover.select', id: 'git' });
  assert.deepEqual(ui.discoverActionFromDataset({ pdAction: 'favorite', pluginId: 'git' }), { type: 'discover.toggleFavorite', id: 'git' });
  assert.equal(ui.discoverActionFromDataset({ pdAction: 'primary', pluginId: 'git' }), null, 'host-owned action');
  assert.equal(ui.discoverActionFromDataset({ pdAction: 'disconnect', pluginId: 'git' }), null, 'host-owned action');
  assert.deepEqual(ui.toolsActionFromDataset({ pdAction: 'tools-include', tool: 'git.status' }), { type: 'tools.include', tool: 'git.status' });
  assert.deepEqual(ui.toolsActionFromDataset({ pdAction: 'tools-exclude', tool: 'git.status' }), { type: 'tools.exclude', tool: 'git.status' });
  assert.deepEqual(ui.toolsActionFromDataset({ pdAction: 'tools-toggle' }), { type: 'tools.toggleOpen' });
  assert.equal(ui.toolsActionFromDataset({ pdAction: 'tools-close' }).type, 'tools.close');
  assert.equal(ui.toolsActionFromDataset({ pdAction: 'nope' }), null);

  // Mapping feeds the reducers directly.
  const mapped = ui.discoverReducer(ui.createDiscoverState(), ui.discoverActionFromDataset({ pdAction: 'set-group', group: 'cloud' }));
  assert.equal(mapped.group, 'cloud');
  const mappedTools = ui.toolsPickerReducer(ui.createToolsPickerState(), ui.toolsActionFromDataset({ pdAction: 'tools-include', tool: 'git.status' }));
  assert.deepEqual(mappedTools.included, ['git.status']);
});

// ---------------------------------------------------------------------------
// 10. Theme-safe CSS + markup hygiene
// ---------------------------------------------------------------------------

test('V6.5 plugins UI: CSS is theme-safe, responsive, focus-visible and asset-free', () => {
  const css = ui.pluginDiscoverCss();
  assert.ok(css.includes('.shall-pd'));
  assert.ok(css.includes('.shall-pd-tools'));
  assert.ok(css.includes('color: inherit'));
  assert.ok(css.includes('currentColor'));
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('@media (max-width: 860px)'));
  assert.ok(css.includes('@media (max-width: 520px)'));
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes('.shall-pd-grid--grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); }'));
  assert.ok(css.includes('.shall-pd-body--with-detail { grid-template-columns: minmax(0, 1fr) minmax(280px, 380px); }'));
  assert.ok(css.includes('.shall-pd-tools-panel[hidden] { display: none !important; }'));
  assert.ok(css.includes('overflow-wrap: anywhere'));

  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css), 'no hard-coded hex colours');
  assert.ok(!/\brgba?\(\s*(?!127\s*,\s*127\s*,\s*127)/i.test(css), 'only translucent neutral grey surfaces');
  assert.ok(!/\bhsla?\(/i.test(css), 'no hsl colours');
  assert.ok(!/url\s*\(/i.test(css), 'no external url() assets');
  assert.ok(!/@import/i.test(css), 'no @import');
  assert.ok(!/position\s*:\s*fixed/i.test(css), 'no fixed-position hijack');
  assert.ok(!/<svg/i.test(css));

  // Balanced tags in the full rendered document.
  const html = ui.renderDiscover({ catalog: catalog.CATALOG, state: { selectedId: 'github' } });
  const voidTags = new Set(['input', 'br', 'hr', 'img', 'meta', 'link', 'wbr']);
  const stack = [];
  const re = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[1].toLowerCase();
    if (m[0].startsWith('</')) {
      assert.equal(stack.pop(), tag, `closing tag mismatch at ${m.index}`);
    } else if (!voidTags.has(tag) && !m[0].endsWith('/>')) stack.push(tag);
  }
  assert.deepEqual(stack, [], 'all tags close');
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((x) => x[1]);
  assert.equal(new Set(ids).size, ids.length, 'element ids are unique');
});
