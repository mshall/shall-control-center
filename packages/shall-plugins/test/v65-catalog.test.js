import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG, CATALOG_ENTRIES, CATALOG_GROUPS, CATALOG_VERSION, CATALOG_SCHEMA_VERSION, CATALOG_AS_OF,
  VERIFICATION_STATES, ICON_PACK, getCatalogEntry, normalizeSearchText, editDistance, queryCatalog,
  searchCatalog, groupEntries, catalogCounts, createCatalogPreferences, getFavoriteEntries,
  getRecentEntries, listLocalToolIds, toPluginManifest, getCatalogSnapshot,
} from '../src/catalog.js';
import { validatePluginManifest, PLUGIN_PERMISSIONS } from '../src/index.js';
import { getPluginIconUrl } from '../src/icon-manifest.js';

const REQUIRED_NAMES = [
  'Amazon Web Services (AWS)', 'Google Cloud (GCP)', 'Microsoft Azure', 'Huawei Cloud', 'Cloudflare', 'DigitalOcean',
  'GitHub', 'GitLab', 'Bitbucket', 'Azure DevOps', 'CircleCI', 'Docker', 'Kubernetes', 'Vercel', 'Netlify',
  'HCP Terraform', 'Jira', 'Linear', 'Asana', 'Trello', 'Figma', 'Slack', 'Microsoft Teams', 'Discord', 'Gmail',
  'Google Calendar', 'Google Drive', 'OneDrive', 'Dropbox', 'Notion', 'Confluence', 'Sentry', 'Grafana',
  'Datadog', 'Dynatrace', 'Git', 'Playwright', 'SQLite', 'Blender', 'Ollama',
];

test('catalog: versioned, offline, exactly 40 distinct entries in the required order', () => {
  assert.equal(CATALOG_ENTRIES.length, 40);
  assert.equal(new Set(CATALOG_ENTRIES.map((e) => e.id)).size, 40);
  assert.deepEqual(CATALOG_ENTRIES.map((e) => e.catalogId), Array.from({ length: 40 }, (_, i) => String(i + 1).padStart(2, '0')));
  assert.deepEqual(CATALOG_ENTRIES.map((e) => e.name), REQUIRED_NAMES);
  assert.equal(CATALOG.schemaVersion, CATALOG_SCHEMA_VERSION);
  assert.equal(CATALOG.catalogVersion, CATALOG_VERSION);
  assert.equal(CATALOG.asOf, CATALOG_AS_OF);
  assert.match(CATALOG_VERSION, /^\d+\.\d+\.\d+$/);

  const expectedGroups = { cloud: 6, 'source-control-ci': 5, 'delivery-infrastructure': 5, 'planning-design': 5, collaboration: 5, 'knowledge-storage': 5, observability: 4, 'local-tools': 5 };
  const counts = catalogCounts();
  for (const g of CATALOG_GROUPS) assert.equal(counts.byGroup[g.id], expectedGroups[g.id], `group ${g.id}`);
  assert.equal(CATALOG_GROUPS.reduce((a, g) => a + expectedGroups[g.id], 0), 40);

  // JSON snapshot is a disposable offline copy, not a live reference.
  const snap = getCatalogSnapshot();
  assert.equal(snap.entries.length, 40);
  snap.entries[0].name = 'mutated';
  assert.equal(CATALOG_ENTRIES[0].name, 'Amazon Web Services (AWS)');
  assert.ok(Object.isFrozen(CATALOG_ENTRIES[0]));
  assert.ok(Object.isFrozen(CATALOG_ENTRIES[0].actions));
});

test('catalog entries carry stable id/group/name/aliases/keywords/auth/prerequisites/actions/risk/cost/icon/verification', () => {
  for (const e of CATALOG_ENTRIES) {
    assert.match(e.id, /^[a-z0-9][a-z0-9-]{2,63}$/, e.id);
    assert.ok(CATALOG_GROUPS.some((g) => g.id === e.group), e.id + ' group');
    assert.ok(e.name.length > 0 && e.publisher.length > 0 && e.description.length > 0, e.id);
    assert.ok(Array.isArray(e.aliases) && e.aliases.length >= 1, e.id + ' aliases');
    assert.ok(Array.isArray(e.keywords) && e.keywords.length >= 3, e.id + ' keywords');
    assert.ok(e.authMethods.length >= 1 && e.authMethods.every((m) => m.id && m.label && m.kind), e.id + ' auth');
    assert.ok(e.prerequisites.length >= 1, e.id + ' prerequisites');
    assert.ok(e.actions.length >= 1 && e.actions.every((a) => a.id && a.title && a.description && a.access === 'read' && a.risk === 'low'), e.id + ' actions');
    assert.ok(e.actions.some((a) => a.id === e.primaryAction), e.id + ' primary action');
    assert.equal(e.accessLevel, 'read-only');
    assert.equal(e.risk, 'low');
    assert.ok(e.costNote.length > 0, e.id + ' cost note');
    assert.ok(e.icon && typeof e.icon.reference === 'string' && e.icon.license.length > 0 && e.icon.source.length > 0, e.id + ' icon reference + license');
    assert.ok(Object.values(VERIFICATION_STATES).includes(e.verification.label), e.id + ' verification label');
    assert.ok(Object.keys(VERIFICATION_STATES).includes(e.verification.state), e.id + ' verification state');
    assert.ok(e.verification.asOf === CATALOG_AS_OF && e.verification.evidence.length > 20, e.id + ' verification evidence');
    assert.ok(Array.isArray(e.docs) && e.docs.length >= 1 && e.docs.every((d) => d.startsWith('https://')), e.id + ' docs');
    assert.ok(e.limitations.length >= 1, e.id + ' limitations');
    assert.ok(e.dataDestination.length > 0, e.id + ' data destination');
  }
});

test('icons: bundled local artwork is reconciled with per-icon source/licence and honest Huawei parent-brand marking', () => {
  assert.equal(ICON_PACK.bundled, true);
  assert.equal(ICON_PACK.bundledCount, 40);
  assert.equal(ICON_PACK.fallbackCount, 0);
  assert.deepEqual(ICON_PACK.licenseCounts, { 'CC0-1.0': 37, MIT: 2, 'CC-BY-3.0': 1 });
  assert.deepEqual(ICON_PACK.bySource, {
    'simple-icons-12.0.0': 5,
    'simple-icons-16.41.0': 33,
    'boxicons-brands-1.2.4': 1,
    'tabler-icons-1.2.53': 1,
  });
  for (const e of CATALOG_ENTRIES) {
    assert.match(e.icon.reference, /^simple-icons:[a-z0-9]+$/, e.id);
    assert.equal(e.icon.bundled, true, e.id + ' icon art is bundled');
    assert.equal(e.icon.url, getPluginIconUrl(e.id), e.id + ' icon URL comes from the manifest');
    assert.equal(e.icon.url, `/plugin-icons/${e.id}.svg`, e.id + ' local icon URL');
    assert.ok(['CC0-1.0', 'CC-BY-3.0', 'MIT'].includes(e.icon.license), e.id + ' real licence');
    assert.ok(e.icon.sourceId && e.icon.sourceVersion && e.icon.licenseUrl && e.icon.attribution, e.id + ' provenance');
  }
  const byId = Object.fromEntries(CATALOG_ENTRIES.map((e) => [e.id, e]));
  // Seven catalog slugs do not exist in Simple Icons 16.41.0. Their catalog icon
  // rows must name the declared alternate licensed source, never 16.41.0.
  const alternate = ['aws', 'microsoft-azure', 'azure-devops', 'slack', 'microsoft-teams', 'onedrive', 'playwright'];
  for (const id of alternate) {
    assert.notEqual(byId[id].icon.sourceId, 'simple-icons-16.41.0', id + ' not in 16.41.0');
    assert.doesNotMatch(byId[id].icon.source, /16\.41\.0/, id + ' source string is truthful');
  }
  assert.equal(CATALOG_ENTRIES.filter((e) => e.icon.sourceId === 'simple-icons-16.41.0').length, 33);
  assert.equal(CATALOG_ENTRIES.filter((e) => e.icon.sourceId !== 'simple-icons-16.41.0').length, 7);
  assert.equal(byId.aws.icon.sourceId, 'simple-icons-12.0.0');
  assert.equal(byId['microsoft-teams'].icon.sourceId, 'boxicons-brands-1.2.4');
  assert.equal(byId.onedrive.icon.sourceId, 'tabler-icons-1.2.53');
  assert.equal(byId.git.icon.license, 'CC-BY-3.0');
  assert.match(byId.git.icon.attribution, /Git Logo by Jason Long/);
  assert.equal(byId['microsoft-teams'].icon.license, 'MIT');
  assert.equal(byId.onedrive.icon.license, 'MIT');

  const huawei = getCatalogEntry('huawei-cloud');
  assert.equal(huawei.icon.reference, 'simple-icons:huawei');
  assert.equal(huawei.icon.status, 'parent-brand-reference');
  assert.equal(huawei.icon.parentBrandOnly, true);
  assert.equal(huawei.icon.bundled, true);
  assert.equal(huawei.icon.url, '/plugin-icons/huawei-cloud.svg');
  assert.match(huawei.icon.note, /Parent Huawei mark only/i);
  assert.match(huawei.icon.note, /No Huawei Cloud product glyph/i);
  assert.equal(CATALOG_ENTRIES.filter((e) => e.icon.parentBrandOnly === true).length, 1);
  assert.match(ICON_PACK.attribution, /Jason Long/);
  assert.ok(ICON_PACK.name.length > 0);
  assert.equal(ICON_PACK.urlPrefix, '/plugin-icons/');
});

test('verification: no cloud/SaaS entry claims live verification; live states are only local reads actually probed', () => {
  const live = CATALOG_ENTRIES.filter((e) => e.verification.state === 'live-verified').map((e) => e.id).sort();
  assert.deepEqual(live, ['docker', 'git', 'ollama', 'playwright', 'sqlite']);
  const localLiveOrConfig = ['docker', 'git', 'ollama', 'sqlite', 'playwright', 'kubernetes', 'blender'];
  for (const e of CATALOG_ENTRIES) {
    if (!localLiveOrConfig.includes(e.id)) {
      assert.equal(e.verification.state, 'configuration-required', e.id);
      assert.equal(e.verification.liveVerified, false, e.id);
    }
  }
  assert.equal(CATALOG_ENTRIES.filter((e) => e.verification.state === 'implemented-simulated').length, 0,
    'fixture-tested request builders must never be labelled as implemented/simulated working integrations');
  const byState = catalogCounts().byStatus;
  assert.equal(byState['live-verified'], 5);
  assert.equal(byState['configuration-required'], 35);
});

test('search: common product names, aliases, capabilities and provider terms resolve to the right entries', () => {
  const top = (q) => queryCatalog({ query: q }).entries[0]?.id;
  assert.equal(top('aws'), 'aws');
  assert.equal(top('Amazon'), 'aws');
  assert.equal(top('GCP'), 'google-cloud');
  assert.equal(top('Google Cloud'), 'google-cloud');
  assert.equal(top('MS Azure'), 'microsoft-azure');
  assert.equal(top('Huawei'), 'huawei-cloud');
  assert.equal(top('KooCLI'), 'huawei-cloud');
  assert.equal(top('docker'), 'docker');
  assert.equal(top('SQL'), 'sqlite');
  assert.equal(top('Ollama'), 'ollama');
  assert.equal(top('GitHub'), 'github');
  assert.equal(top('Git'), 'git');
  assert.equal(top('terraform'), 'hcp-terraform');

  const ids = (q) => queryCatalog({ query: q }).entries.map((e) => e.id);
  for (const id of ['jira', 'linear', 'asana', 'trello']) assert.ok(ids('tickets').includes(id), 'tickets -> ' + id);
  for (const id of ['github', 'gitlab', 'bitbucket']) assert.ok(ids('repos').includes(id), 'repos -> ' + id);
  for (const id of ['jira', 'linear', 'github', 'sentry']) assert.ok(ids('issues').includes(id), 'issues -> ' + id);
  for (const id of ['google-drive', 'onedrive', 'dropbox']) assert.ok(ids('storage').includes(id), 'storage -> ' + id);
  for (const id of ['sentry', 'grafana', 'datadog', 'dynatrace']) assert.ok(ids('logs').includes(id), 'logs -> ' + id);
  assert.deepEqual([...ids('sql')], ['sqlite']);
  // Result hits include match explanation + flags.
  const hit = queryCatalog({ query: 'github', favoriteIds: ['github'] }).hits[0];
  assert.equal(hit.id, 'github');
  assert.ok(hit.score > 0);
  assert.ok(hit.matched.includes('name'));
  assert.equal(hit.isFavorite, true);
});

test('search: Arabic keywords and normalization (hamza/ta marbuta/diacritics)', () => {
  assert.equal(normalizeSearchText('سحابة'), normalizeSearchText('سحابه'));
  assert.equal(normalizeSearchText('أمازون'), normalizeSearchText('امازون'));
  assert.equal(normalizeSearchText('مَلَفَات'), 'ملفات');
  const ids = (q) => queryCatalog({ query: q }).entries.map((e) => e.id);
  const files = ids('ملفات');
  for (const id of ['google-drive', 'onedrive', 'dropbox', 'notion']) assert.ok(files.includes(id), 'ملفات -> ' + id);
  const cloud = ids('سحابة');
  for (const id of ['aws', 'google-cloud', 'microsoft-azure', 'huawei-cloud', 'cloudflare', 'digitalocean']) assert.ok(cloud.includes(id), 'سحابة -> ' + id);
  assert.ok(ids('سحابه').includes('aws'), 'ta marbuta variant');
  assert.ok(ids('تذاكر').includes('jira'));
  assert.ok(ids('بريد').includes('gmail'));
  assert.ok(ids('تقويم').includes('google-calendar'));
});

test('search: typo tolerance handles transpositions/insertions without matching unrelated entries', () => {
  assert.equal(editDistance('githbu', 'github'), 1);
  assert.equal(editDistance('kuberentes', 'kubernetes'), 1);
  const ids = (q) => queryCatalog({ query: q }).entries.map((e) => e.id);
  assert.equal(ids('githbu')[0], 'github');
  assert.equal(ids('kuberentes')[0], 'kubernetes');
  assert.equal(ids('dokcer')[0], 'docker');
  assert.equal(ids('notoin')[0], 'notion');
  assert.equal(ids('docker').includes('hcp-terraform'), false, 'loose fuzzy matches must not leak unrelated entries');
  assert.equal(queryCatalog({ query: 'zzzzzz' }).total, 0);
  assert.equal(queryCatalog({ query: 'zzzzzz' }).empty, true);
});

test('filters: category chips, auth kind, verification state, capability and local-only with counts', () => {
  const cloud = queryCatalog({ groups: ['cloud'] });
  assert.equal(cloud.total, 6);
  assert.equal(cloud.counts.byGroup.cloud, 6);
  assert.equal(cloud.groups.length, 1);
  assert.equal(cloud.groups[0].label, 'Cloud');
  assert.equal(cloud.groups[0].count, 6);

  const local = queryCatalog({ groups: 'local-tools' });
  assert.equal(local.total, 5);
  assert.deepEqual(local.entries.map((e) => e.id), ['git', 'playwright', 'sqlite', 'blender', 'ollama']);

  const live = queryCatalog({ status: 'live-verified' });
  assert.deepEqual(live.entries.map((e) => e.id).sort(), ['docker', 'git', 'ollama', 'playwright', 'sqlite']);

  const oauth = queryCatalog({ auth: 'oauth' });
  assert.ok(oauth.total >= 10);
  assert.ok(oauth.entries.every((e) => e.authMethods.some((m) => m.kind === 'oauth')));
  assert.ok(oauth.entries.some((e) => e.id === 'jira'));

  const storageCap = queryCatalog({ capability: 'storage' });
  assert.ok(storageCap.entries.some((e) => e.id === 'google-drive'));
  assert.ok(storageCap.entries.every((e) => e.capabilities.includes('storage')));

  const combined = queryCatalog({ query: 'google', groups: ['cloud'] });
  assert.deepEqual(combined.entries.map((e) => e.id), ['google-cloud']);

  const none = queryCatalog({ query: 'github', groups: ['cloud'] });
  assert.equal(none.total, 0);
  assert.ok(none.emptyState && /filters/i.test(none.emptyState.message));
  assert.ok(none.suggestions.length >= 1, 'matches hidden by filters are suggested');

  const grouped = groupEntries(CATALOG_ENTRIES);
  assert.equal(grouped.length, 8);
  assert.equal(grouped.reduce((a, g) => a + g.count, 0), 40);
  assert.equal(grouped.find((g) => g.id === 'observability').count, 4);
});

test('pagination + sort + empty state shape', () => {
  const page = queryCatalog({ limit: 5, offset: 10 });
  assert.equal(page.total, 40);
  assert.equal(page.entries.length, 5);
  assert.equal(page.entries[0].catalogId, '11');
  const byName = queryCatalog({ sort: 'name' });
  assert.equal(byName.entries[0].name, 'Amazon Web Services (AWS)');
  const none = queryCatalog({ query: 'nothing-matches-this' });
  assert.equal(none.emptyState.remedy, 'Clear search');
  assert.equal(none.emptyState.categories.length, 8);
  assert.equal(searchCatalog('github')[0].id, 'github');
});

test('favorites and recents helpers keep order, dedupe and reject unknown ids', () => {
  const prefs = createCatalogPreferences({ favorites: ['github', 'nope', 'github'], recents: ['docker', 'nope', 'git'] });
  assert.deepEqual(prefs.favoriteIds(), ['github']);
  assert.deepEqual(prefs.recentIds(), ['docker', 'git']);
  assert.equal(prefs.toggleFavorite('gitlab'), true);
  assert.equal(prefs.isFavorite('gitlab'), true);
  assert.deepEqual(prefs.favoriteIds(), ['github', 'gitlab']);
  assert.equal(prefs.toggleFavorite('gitlab'), false);
  assert.deepEqual(prefs.favoriteIds(), ['github']);
  assert.throws(() => prefs.recordRecent('nope'), /unknown catalog entry/);
  assert.throws(() => prefs.toggleFavorite('nope'), /unknown catalog entry/);
  prefs.recordRecent('git');
  prefs.recordRecent('notion');
  assert.deepEqual(prefs.recentIds(), ['notion', 'git', 'docker']);
  assert.deepEqual(prefs.favorites().map((e) => e.id), ['github']);
  assert.deepEqual(getFavoriteEntries(['slack', 'github']).map((e) => e.id), ['github', 'slack'], 'fixed catalog order');
  assert.deepEqual(getRecentEntries(['notion', 'git']).map((e) => e.id), ['notion', 'git']);
  assert.deepEqual(listLocalToolIds(), ['git', 'playwright', 'sqlite', 'blender', 'ollama']);

  const fav = queryCatalog({ favoriteIds: ['github', 'jira'], favoritesOnly: true });
  assert.deepEqual(fav.entries.map((e) => e.id), ['github', 'jira']);
  assert.equal(fav.hits[0].isFavorite, true);
  const rec = queryCatalog({ recentIds: ['notion', 'github'], sort: 'recent' });
  assert.deepEqual(rec.entries.slice(0, 2).map((e) => e.id), ['notion', 'github']);
  assert.equal(rec.hits[0].isRecent, true);
});

test('bridge: every catalog entry yields a manifest accepted by the existing plugin registry', () => {
  for (const e of CATALOG_ENTRIES) {
    const manifest = toPluginManifest(e);
    const validated = validatePluginManifest(manifest);
    assert.equal(validated.id, e.id);
    assert.equal(validated.apiVersion, '1');
    assert.equal(validated.version, CATALOG_VERSION);
    assert.ok(validated.permissions.includes('project:read'));
    assert.ok(validated.permissions.every((p) => PLUGIN_PERMISSIONS.includes(p)));
    assert.ok(validated.tools.length >= 1, e.id + ' tools');
    for (const t of validated.tools) assert.match(t.name, /^[a-z][a-z0-9_-]{1,63}$/, `${e.id} tool ${t.name}`);
    assert.ok(['integration', 'tool', 'infrastructure'].includes(validated.type));
  }
  assert.throws(() => toPluginManifest('nope'), /unknown catalog entry/);
});
