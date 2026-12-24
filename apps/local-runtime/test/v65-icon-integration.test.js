// V6.5 §5/6 — bundled plugin icon integration.
//
// Covers: HTTP serving of GET /plugin-icons/:file from the generated manifest
// allowlist (headers, body, cache validation, missing/traversal refusal, public
// under the auth gate), reconciled catalog icon metadata (37 CC0 + 1 CC-BY +
// 2 MIT, Huawei parent mark, 7 refs absent from Simple Icons 16.41.0) and the
// pluginDiscover icon slot (local src for all 40 entries, escaped fallback on
// failure, hostile URL refusal). No network, no live server, no user data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import * as ui from '../src/pluginDiscover.js';
import {
  CATALOG, CATALOG_ENTRIES, ICON_PACK, getCatalogSnapshot,
} from '../../../packages/shall-plugins/src/catalog.js';
import {
  ICON_ASSETS_DIR, ICON_MANIFEST, ICON_PACK as MANIFEST_ICON_PACK, ICON_URL_PREFIX,
  getPluginIcon, getPluginIconUrl,
} from '../../../packages/shall-plugins/src/icon-manifest.js';

const runtime = (options = {}) => createApp({ dbPath: ':memory:', autoStartScheduler: false, ...options });

async function withEnv(vars, run) {
  const saved = new Map();
  for (const [name, value] of Object.entries(vars)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try { return await run(); }
  finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function iconBytes(file) {
  return readFileSync(new URL(`../../../${ICON_ASSETS_DIR}/${file}`, import.meta.url));
}

const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: '1234567890-w111icon.apps.googleusercontent.com',
  SHALL_GOOGLE_CLIENT_SECRET: 'w111-icon-test-only-client-secret',
  SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43111/api/v1/auth/google/callback',
  SHALL_AUTH_TEST_IDP: undefined,
  SHALL_AUTH_TEST_DATA: undefined,
  SHALL_AUTH_COOKIE_SECURE: undefined,
  SHALL_API_TOKEN: undefined,
  NODE_ENV: undefined,
  SHALL_RELEASE: undefined,
  SHALL_CHANNEL: undefined,
});

test('V65 icons HTTP: GET /plugin-icons/:file serves exactly the 40 allowlisted manifest SVGs with safe headers', async () => {
  const rt = runtime();
  try {
    assert.equal(ICON_MANIFEST.length, 40);
    for (const icon of ICON_MANIFEST) {
      const res = await rt.app.request(icon.url);
      assert.equal(res.status, 200, `${icon.pluginId}: ${icon.url}`);
      assert.equal(res.headers.get('content-type'), 'image/svg+xml; charset=utf-8', icon.pluginId);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', icon.pluginId);
      assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; sandbox", icon.pluginId);
      assert.equal(res.headers.get('cache-control'), 'public, max-age=3600', icon.pluginId);
      const etag = res.headers.get('etag');
      assert.equal(etag, `"sha256-${icon.sha256.slice(0, 32)}"`, icon.pluginId);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.ok(bytes.equals(iconBytes(icon.file)), `${icon.pluginId}: served bytes equal the bundled SVG`);
      assert.equal(bytes.length, icon.bytes, `${icon.pluginId}: byte count`);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), icon.sha256, `${icon.pluginId}: digest`);
      assert.ok(bytes.toString('utf8').includes('<svg'), `${icon.pluginId}: SVG body`);
    }

    // Conditional GET: the digest-derived ETag validates without re-sending bytes.
    const first = await rt.app.request('/plugin-icons/git.svg');
    const etag = first.headers.get('etag');
    const cached = await rt.app.request('/plugin-icons/git.svg', { headers: { 'if-none-match': etag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(cached.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(await cached.text(), '');
    const stale = await rt.app.request('/plugin-icons/git.svg', { headers: { 'if-none-match': '"sha256-not-the-digest"' } });
    assert.equal(stale.status, 200);
    assert.ok((await stale.arrayBuffer()).byteLength > 0);
  } finally { rt.db.close(); }
});

test('V65 icons HTTP: missing, wrong-name and traversal requests are refused without exposing files', async () => {
  const rt = runtime();
  try {
    const mustRefuse = [
      '/plugin-icons/missing.svg',
      '/plugin-icons/not-a-plugin.svg',
      '/plugin-icons/aws.svg.bak',
      '/plugin-icons/AWS.SVG',
      '/plugin-icons/package.json',
      '/plugin-icons/icons/aws.svg',
      '/plugin-icons/aws.svg/extra',
      '/plugin-icons/%2e%2e%2fpackage.json',
      '/plugin-icons/..%2f..%2fpackage.json',
      '/plugin-icons/%2e%2e/%2e%2e/package.json',
      '/plugin-icons/..%5c..%5cpackage.json',
      '/plugin-icons/%2Fetc%2Fpasswd',
      '/plugin-icons/aws.svg%00.txt',
      '/plugin-icons/aws.svg%20',
      '/plugin-icons/%2e%2e%2fsrc%2fapp.js',
      '/plugin-icons/..%2fapps%2flocal-runtime%2fsrc%2fapp.js',
    ];
    for (const route of mustRefuse) {
      const res = await rt.app.request(route);
      const text = await res.text();
      assert.notEqual(res.status, 200, `${route}: must not be served`);
      assert.ok([400, 401, 403, 404].includes(res.status), `${route}: expected refusal, got ${res.status}`);
      assert.notEqual(res.headers.get('content-type'), 'image/svg+xml; charset=utf-8', `${route}: not an SVG response`);
      assert.ok(!text.includes('ICON_MANIFEST_AS_OF'), `${route}: no manifest source leaked`);
      assert.ok(!text.includes('shall-control-center'), `${route}: no repository file leaked`);
      assert.ok(!text.includes('import { Hono }'), `${route}: no app source leaked`);
    }
    // Only the exact manifest filename works; the same file under another
    // spelling (case, subdirectory, suffix) does not.
    assert.equal((await rt.app.request('/plugin-icons/aws.svg')).status, 200);
    const slash = await rt.app.request('/plugin-icons/%2e%2e%2fpackage.json');
    assert.equal(slash.status, 404);
    assert.deepEqual(await slash.json(), { error: 'not found' });
  } finally { rt.db.close(); }
});

test('V65 icons HTTP: icons stay public with the auth gate on and with SHALL_API_TOKEN; data APIs still require auth', async () => {
  await withEnv(AUTH_ENV, async () => {
    const rt = runtime();
    try {
      const icon = await rt.app.request('/plugin-icons/github.svg');
      assert.equal(icon.status, 200, 'bundled icon is public under the auth gate');
      assert.equal(icon.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
      assert.equal(icon.headers.get('content-security-policy'), "default-src 'none'; sandbox");
      assert.ok((await icon.arrayBuffer()).byteLength > 0);

      const catalog = await rt.app.request('/api/v1/plugins/catalog');
      assert.equal(catalog.status, 401, 'plugin catalog data still requires a signed-in session');
      assert.equal(catalog.headers.get('cache-control'), 'no-store');
      const missing = await rt.app.request('/plugin-icons/not-in-manifest.svg');
      assert.equal(missing.status, 401, 'only exact manifest icon paths are public');
      assert.equal((await rt.app.request('/plugin-icons/%2e%2e%2fpackage.json')).status, 401);
      assert.equal((await rt.app.request('/api/v1/plugins/adapters/status')).status, 401);
    } finally { rt.db.close(); }
  });

  await withEnv({ SHALL_API_TOKEN: 'v65-icon-static-token' }, async () => {
    const rt = runtime();
    try {
      const icon = await rt.app.request('/plugin-icons/git.svg');
      assert.equal(icon.status, 200, 'icons are static assets, not /api/ data routes');
      assert.ok((await icon.arrayBuffer()).byteLength > 0);
      assert.equal((await rt.app.request('/api/v1/plugins/catalog')).status, 401);
      const allowed = await rt.app.request('/api/v1/plugins/catalog', { headers: { authorization: 'Bearer v65-icon-static-token' } });
      assert.equal(allowed.status, 200);
    } finally { rt.db.close(); }
  });
});

test('V65 icons catalog: ICON_PACK and every entry state the real bundled licence/provenance truth', async () => {
  assert.equal(CATALOG.iconPack.bundled, true);
  assert.equal(ICON_PACK.bundled, true);
  assert.equal(ICON_PACK.count, 40);
  assert.equal(ICON_PACK.bundledCount, 40);
  assert.equal(ICON_PACK.fallbackCount, 0);
  assert.deepEqual(ICON_PACK.licenseCounts, { 'CC0-1.0': 37, MIT: 2, 'CC-BY-3.0': 1 });
  assert.deepEqual(ICON_PACK.bySource, {
    'simple-icons-12.0.0': 5,
    'simple-icons-16.41.0': 33,
    'boxicons-brands-1.2.4': 1,
    'tabler-icons-1.2.54': 1,
  });
  assert.deepEqual({ ...ICON_PACK.licenseCounts }, { ...MANIFEST_ICON_PACK.licenseCounts });
  assert.equal(ICON_PACK.urlPrefix, ICON_URL_PREFIX);
  assert.equal(ICON_PACK.urlPrefix, '/plugin-icons/');

  for (const entry of CATALOG_ENTRIES) {
    assert.equal(entry.icon.bundled, true, `${entry.id}: bundled`);
    assert.equal(entry.icon.url, getPluginIconUrl(entry.id), `${entry.id}: URL from getPluginIconUrl`);
    assert.equal(entry.icon.url, `/plugin-icons/${entry.id}.svg`, `${entry.id}: local URL`);
    assert.equal(entry.icon.license, getPluginIcon(entry.id).license, `${entry.id}: licence`);
    assert.ok(['CC0-1.0', 'CC-BY-3.0', 'MIT'].includes(entry.icon.license), `${entry.id}: known licence`);
    assert.ok(entry.icon.sourceId && entry.icon.sourceVersion && entry.icon.sha256, `${entry.id}: provenance`);
  }

  const byId = Object.fromEntries(CATALOG_ENTRIES.map((entry) => [entry.id, entry]));
  const absentFrom1641 = ['aws', 'microsoft-azure', 'azure-devops', 'slack', 'microsoft-teams', 'onedrive', 'playwright'];
  assert.deepEqual(
    CATALOG_ENTRIES.filter((entry) => entry.icon.sourceId !== 'simple-icons-16.41.0').map((entry) => entry.id).sort(),
    [...absentFrom1641].sort(),
  );
  for (const id of absentFrom1641) {
    assert.doesNotMatch(byId[id].icon.source, /16\.41\.0/, `${id}: stale 16.41.0 source claim removed`);
  }
  for (const id of ['aws', 'microsoft-azure', 'azure-devops', 'slack', 'playwright']) {
    assert.equal(byId[id].icon.sourceId, 'simple-icons-12.0.0', `${id}: alternate Simple Icons 12.0.0`);
  }
  assert.equal(byId['microsoft-teams'].icon.sourceId, 'boxicons-brands-1.2.4');
  assert.equal(byId.onedrive.icon.sourceId, 'tabler-icons-1.2.54');

  assert.equal(byId.git.icon.license, 'CC-BY-3.0');
  assert.match(byId.git.icon.attribution, /Git Logo by Jason Long/);
  assert.equal(byId.git.icon.attributionUrl, 'https://git-scm.com/community/logos');
  assert.equal(byId['microsoft-teams'].icon.license, 'MIT');
  assert.equal(byId.onedrive.icon.license, 'MIT');

  const huawei = byId['huawei-cloud'];
  assert.equal(huawei.icon.reference, 'simple-icons:huawei');
  assert.equal(huawei.icon.bundled, true);
  assert.equal(huawei.icon.status, 'parent-brand-reference');
  assert.equal(huawei.icon.parentBrandOnly, true);
  assert.match(huawei.icon.note, /Parent Huawei mark only/i);
  assert.match(huawei.icon.note, /No Huawei Cloud product glyph/i);
  assert.equal(CATALOG_ENTRIES.filter((entry) => entry.icon.parentBrandOnly === true).length, 1);

  const snapshot = getCatalogSnapshot();
  assert.ok(snapshot.entries.every((entry) => entry.icon.bundled === true && entry.icon.url === `/plugin-icons/${entry.id}.svg`));
  assert.equal(snapshot.iconPack.bundled, true);

  const rt = runtime();
  try {
    const res = await rt.app.request('/api/v1/plugins/catalog');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.count, 40);
    for (const entry of body.entries) {
      assert.equal(entry.icon.bundled, true, `${entry.id}: API entry bundled`);
      assert.equal(entry.icon.url, getPluginIconUrl(entry.id), `${entry.id}: API entry icon URL`);
    }
    const apiGit = body.entries.find((entry) => entry.id === 'git');
    assert.equal(apiGit.icon.license, 'CC-BY-3.0');
    assert.match(apiGit.icon.attribution, /Git Logo by Jason Long/);
  } finally { rt.db.close(); }
});

test('V65 icons UI: all 40 entries render a local bundled src + fallback; detail credit is truthful', () => {
  const model = ui.buildDiscoverModel({ catalog: CATALOG });
  assert.equal(model.cards.length, 40);
  for (const card of model.cards) {
    assert.equal(card.icon.bundled, true, `${card.id}: bundled`);
    assert.equal(card.icon.url, getPluginIconUrl(card.id), `${card.id}: icon URL`);
    assert.equal(card.icon.src, getPluginIconUrl(card.id), `${card.id}: src`);
    assert.equal(card.icon.file, `${card.id}.svg`);
    assert.ok(card.icon.initial.length > 0, `${card.id}: fallback letter preserved`);
  }

  const html = ui.renderDiscover({ model });
  assert.equal((html.match(/<article class="shall-pd-card"/g) ?? []).length, 40);
  assert.equal((html.match(/data-icon-bundled/g) ?? []).length, 40);
  assert.equal((html.match(/data-icon-img/g) ?? []).length, 40);
  assert.equal((html.match(/data-icon-fallback/g) ?? []).length, 40);
  assert.equal((html.match(/<img\b/g) ?? []).length, 40);
  for (const icon of ICON_MANIFEST) {
    assert.ok(html.includes(`data-icon-src="${icon.url}"`), `${icon.pluginId}: slot src data`);
    assert.ok(html.includes(`src="${icon.url}"`), `${icon.pluginId}: img src`);
    assert.ok(html.includes(`--shall-pd-icon-url:url(&quot;${icon.url}&quot;)`), `${icon.pluginId}: mask URL`);
    assert.ok(!icon.url.startsWith('http') && !icon.url.startsWith('//'), `${icon.pluginId}: local only`);
  }
  assert.ok(!html.includes('<svg'), 'no raw SVG markup');
  assert.ok(!/<img[^>]+\son[a-z]+\s*=/i.test(html), 'no inline event handlers on icon images');
  assert.ok(!/<img[^>]+src="https?:/i.test(html), 'no remote image src');
  assert.ok(!/artwork is not bundled/i.test(html), 'bundled artwork copy is truthful');

  const detailHtml = ui.renderDiscover({ catalog: CATALOG, state: { selectedId: 'git' } });
  assert.match(detailHtml, /Bundled local icon:/);
  assert.match(detailHtml, /CC-BY-3\.0/);
  assert.match(detailHtml, /Git Logo by Jason Long/);
  const huaweiHtml = ui.renderDiscover({ catalog: CATALOG, state: { selectedId: 'huawei-cloud' } });
  assert.match(huaweiHtml, /Parent Huawei mark only/);
  assert.ok(huaweiHtml.includes('No Huawei Cloud product glyph is bundled'), 'the note explicitly denies a product glyph');

  const css = ui.pluginDiscoverCss();
  assert.match(css, /mask-image: var\(--shall-pd-icon-url\)/);
  assert.match(css, /background-color: currentColor/);
  assert.match(css, /\.shall-pd-icon\[data-icon-bundled\] \.shall-pd-icon-fallback \{ display: none; \}/);
  assert.match(css, /\.shall-pd-icon\[data-icon-failed\] \.shall-pd-icon-fallback \{ display: inline; \}/);
  assert.ok(!/url\s*\(/i.test(css), 'mask URL comes from the escaped per-entry attribute, not static CSS url()');
});

test('V65 icons UI: untrusted URLs are rejected, HTML stays escaped and the error fallback is wired by v3-client', () => {
  const entry = (id, icon) => ({
    id, catalogId: '01', group: 'alpha', groupLabel: 'Alpha', name: `Alpha ${id}`,
    publisher: 'Acme', description: 'Synthetic icon row', aliases: ['Alpha'], keywords: ['alpha'],
    authMethods: [{ id: 'none', label: 'Ready', kind: 'none' }], scopes: ['scope'], prerequisites: ['req'],
    actions: [{ id: 'ping', title: 'Ping', description: 'Ping', params: [], access: 'read', risk: 'low' }],
    primaryAction: 'ping', accessLevel: 'read-only', risk: 'low', cost: 'included', costNote: 'No cost',
    icon, docs: ['https://example.com/a'], verification: { state: 'live-verified', label: 'Live verified', asOf: '2026-12-22', evidence: 'Checked', liveVerified: true },
  });
  const badIcons = [
    { reference: 'simple-icons:github', bundled: false, url: '/plugin-icons/evil-1.svg' },
    { reference: 'simple-icons:github', bundled: true, url: 'https://evil.example/evil-1.svg' },
    { reference: 'simple-icons:github', bundled: true, url: '//evil.example/evil-1.svg' },
    { reference: 'simple-icons:github', bundled: true, url: 'javascript:alert(1)' },
    { reference: 'simple-icons:github', bundled: true, url: 'data:image/svg+xml,<svg onload=alert(1)>' },
    { reference: 'simple-icons:github', bundled: true, url: '/plugin-icons/other.svg' },
    { reference: 'simple-icons:github', bundled: true, url: '/plugin-icons/../github.svg' },
    { reference: 'simple-icons:github', bundled: true, url: '/plugin-icons/evil-1.svg?x=1' },
    { reference: 'simple-icons:github', bundled: true, url: '/plugin-icons/evil-1.svg" onerror="alert(1)' },
  ];
  for (const icon of badIcons) {
    const html = ui.renderDiscover({ catalog: [entry('evil-1', icon)] });
    assert.ok(!html.includes('<img'), `untrusted icon URL must not render an image: ${icon.url}`);
    assert.ok(!/<img\b[^>]*\ssrc=/i.test(html), 'no src attribute for untrusted icon data');
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no event handler attribute');
    assert.ok(!html.includes('url(&quot;'), 'no mask style for untrusted icon data');
    assert.ok(!html.includes('evil.example') && !html.includes('javascript:'), 'untrusted URL never appears in markup');
  }

  const valid = entry('evil-1', {
    reference: 'simple-icons:github', bundled: true, url: '/plugin-icons/evil-1.svg',
    source: '<img src=x onerror=alert(1)>', license: '<b>CC0</b>', attribution: '<script>x</script>',
    sourceUrl: 'javascript:alert(1)', licenseUrl: 'javascript:alert(2)', attributionUrl: 'data:text/html,x',
  });
  const validHtml = ui.renderDiscover({ catalog: [valid] });
  assert.match(validHtml, /<img class="shall-pd-icon-img" src="\/plugin-icons\/evil-1\.svg" alt="" width="24" height="24"/);
  assert.match(validHtml, /data-icon-fallback>A<\/span>/);
  assert.ok(!/src=x/i.test(validHtml), 'hostile source string is escaped, not markup');
  assert.ok(!/<script/i.test(validHtml), 'hostile attribution is escaped');
  assert.ok(!/href="javascript:/i.test(validHtml), 'unsafe attribution/licence URLs are not linked');
  for (const tag of validHtml.match(/<\/?[a-zA-Z][^>]*>/g) ?? []) {
    const withoutValues = tag.replace(/="[^"]*"/g, '=""');
    assert.ok(!/\son[a-z]+\s*=/i.test(withoutValues), `event-handler attribute leaked: ${tag.slice(0, 100)}`);
  }

  const client = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  assert.ok(client.includes("viewEl.addEventListener('error', handlePluginIconLoadError, true)"), 'capture-phase error listener is wired');
  assert.ok(client.includes('function handlePluginIconLoadError'), 'load-error handler exists');
  assert.ok(client.includes('function markFailedPluginIcons'), 'already-failed images are swept after render');
  assert.ok(client.includes("slot.setAttribute('data-icon-failed', '')"), 'failure marks the slot for the CSS fallback');
  assert.ok(!/onerror\s*=\s*["']/.test(ui.renderDiscover({ catalog: [valid] })), 'no inline onerror fallback is emitted');
});
