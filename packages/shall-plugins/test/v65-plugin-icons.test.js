import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_ENTRIES, ICON_PACK as CATALOG_ICON_PACK } from '../src/catalog.js';
import {
  ICON_ASSETS_DIR,
  ICON_ATTRIBUTION_FILE,
  ICON_MANIFEST,
  ICON_MANIFEST_AS_OF,
  ICON_PACK,
  ICON_SOURCES,
  ICON_URL_PREFIX,
  getPluginIcon,
  getPluginIconUrl,
} from '../src/icon-manifest.js';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(TEST_DIR, '..');
const ICON_DIR = join(PLUGIN_ROOT, 'assets', 'icons');
const SVG_NS = 'http://www.w3.org/2000/svg';
const ROOT_ATTRS = ['aria-hidden', 'focusable', 'height', 'viewBox', 'width', 'xmlns'];
const PATH_DATA_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]+$/;

// Strict, dependency-free parser for the small SVG subset we ship. It accepts only:
//   <svg ...>{one self-closed <path .../>}</svg>
// with quoted attributes, no entities, no comments, no CDATA, no namespaces other
// than the SVG namespace. It is intentionally narrower than a full XML parser.
function parseIconSvg(source) {
  const text = String(source);
  let pos = 0;
  const fail = (message) => {
    throw new Error(`${message} (offset ${pos})`);
  };
  const skipWs = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos += 1;
  };
  const expect = (token) => {
    if (!text.startsWith(token, pos)) fail(`expected ${token}`);
    pos += token.length;
  };
  const readName = () => {
    const match = /^[A-Za-z][A-Za-z0-9:-]*/.exec(text.slice(pos));
    if (!match) fail('expected a tag/attribute name');
    pos += match[0].length;
    return match[0];
  };
  const readAttributes = () => {
    const attrs = {};
    for (;;) {
      skipWs();
      if (text[pos] === '>' || text.startsWith('/>', pos)) break;
      const name = readName();
      skipWs();
      expect('=');
      skipWs();
      expect('"');
      const end = text.indexOf('"', pos);
      if (end === -1) fail('unterminated attribute value');
      const value = text.slice(pos, end);
      if (value.includes('<') || value.includes('&')) fail(`bad character in attribute ${name}`);
      if (Object.hasOwn(attrs, name)) fail(`duplicate attribute ${name}`);
      attrs[name] = value;
      pos = end + 1;
    }
    return attrs;
  };

  skipWs();
  expect('<');
  const rootName = readName();
  if (rootName !== 'svg') fail('root element must be <svg>');
  const root = readAttributes();
  skipWs();
  expect('>');

  const paths = [];
  for (;;) {
    skipWs();
    if (text.startsWith('</', pos)) {
      expect('</svg>');
      break;
    }
    if (pos >= text.length) fail('missing </svg>');
    expect('<');
    const name = readName();
    if (name !== 'path') fail(`element <${name}> is not allowed`);
    const attrs = readAttributes();
    skipWs();
    if (text.startsWith('/>', pos)) {
      pos += 2;
    } else {
      expect('>');
      skipWs();
      expect('</path>');
    }
    paths.push(attrs);
  }
  skipWs();
  if (pos !== text.length) fail('trailing content after </svg>');
  return { root, paths };
}

function validateBundledIconSvg(source, label = 'svg') {
  const { root, paths } = parseIconSvg(source);
  assert.deepEqual(Object.keys(root).sort(), ROOT_ATTRS, `${label}: root attributes`);
  assert.equal(root.xmlns, SVG_NS, `${label}: SVG namespace`);
  assert.equal(root.viewBox, '0 0 24 24', `${label}: viewBox`);
  assert.equal(root.width, '24', `${label}: width`);
  assert.equal(root.height, '24', `${label}: height`);
  assert.equal(root['aria-hidden'], 'true', `${label}: aria-hidden`);
  assert.equal(root.focusable, 'false', `${label}: focusable`);
  assert.equal(paths.length, 1, `${label}: exactly one path`);

  const attrs = paths[0];
  for (const name of Object.keys(attrs)) {
    assert.ok(
      ['d', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'].includes(name),
      `${label}: unexpected path attribute ${name}`,
    );
    assert.ok(!/^on/i.test(name), `${label}: event attribute ${name}`);
  }
  const d = attrs.d ?? '';
  assert.ok(d.length > 20, `${label}: path data present`);
  assert.match(d, /^[Mm]/, `${label}: path starts with a move command`);
  assert.match(d, PATH_DATA_RE, `${label}: path data grammar`);

  if (attrs.fill === 'none') {
    assert.equal(attrs.stroke, 'currentColor', `${label}: stroke colour`);
    assert.equal(attrs['stroke-width'], '2', `${label}: stroke width`);
    assert.equal(attrs['stroke-linecap'], 'round', `${label}: stroke linecap`);
    assert.equal(attrs['stroke-linejoin'], 'round', `${label}: stroke linejoin`);
    assert.deepEqual(
      Object.keys(attrs).sort(),
      ['d', 'fill', 'stroke', 'stroke-linecap', 'stroke-linejoin', 'stroke-width'],
      `${label}: stroke path attributes`,
    );
  } else {
    assert.equal(attrs.fill, 'currentColor', `${label}: fill colour`);
    assert.deepEqual(Object.keys(attrs).sort(), ['d', 'fill'], `${label}: filled path attributes`);
  }

  // The only "http" token in the file may be the SVG namespace itself.
  const withoutNamespace = source.split(SVG_NS).join('');
  assert.ok(
    !/https?:|href|url\(|javascript:|data:|script|foreignObject|<use|<image|<!|<\?|<\s*style|<\s*a\b|\son[a-z]+\s*=/i.test(
      withoutNamespace,
    ),
    `${label}: forbidden active/external content`,
  );
  assert.ok(!/&/.test(source), `${label}: entity reference`);
  return { root, path: attrs };
}

const readIcon = (icon) => readFileSync(join(ICON_DIR, icon.file), 'utf8');

test('icons: manifest covers all 40 catalog entries 1:1, in order, with bundled=true and local URL keys', () => {
  assert.equal(CATALOG_ENTRIES.length, 40);
  assert.equal(ICON_MANIFEST.length, 40);
  assert.equal(ICON_PACK.bundled, true);
  assert.equal(ICON_PACK.count, 40);
  assert.equal(ICON_PACK.bundledCount, 40);
  assert.equal(ICON_PACK.distinctCount, 40);
  assert.equal(ICON_PACK.fallbackCount, 0);
  assert.deepEqual(ICON_PACK.unresolved, []);
  assert.equal(ICON_PACK.urlPrefix, '/plugin-icons/');
  assert.equal(ICON_URL_PREFIX, '/plugin-icons/');
  assert.equal(ICON_PACK.assetsDir, ICON_ASSETS_DIR);
  assert.equal(ICON_ASSETS_DIR, 'packages/shall-plugins/assets/icons');
  assert.ok(ICON_PACK.license.includes('CC0-1.0'));
  assert.ok(ICON_PACK.attribution.length > 0);
  assert.match(ICON_MANIFEST_AS_OF, /^\d{4}-\d{2}-\d{2}$/);

  const ids = new Set();
  const files = new Set();
  const slugs = new Set();
  const shas = new Set();
  const urls = new Set();
  ICON_MANIFEST.forEach((icon, index) => {
    const entry = CATALOG_ENTRIES[index];
    assert.equal(icon.pluginId, entry.id, `manifest order ${index}`);
    assert.equal(icon.catalogId, entry.catalogId, `${entry.id}: catalogId`);
    assert.equal(icon.name, entry.name, `${entry.id}: name`);
    assert.equal(icon.reference, entry.icon.reference, `${entry.id}: catalog reference`);
    assert.equal(icon.slug, entry.icon.reference.slice('simple-icons:'.length), `${entry.id}: catalog slug`);
    assert.equal(icon.bundled, true, `${entry.id}: bundled`);
    assert.equal(icon.fallback, null, `${entry.id}: no fallback needed`);
    assert.equal(icon.file, `${entry.id}.svg`, `${entry.id}: file`);
    assert.equal(icon.url, `${ICON_URL_PREFIX}${icon.file}`, `${entry.id}: local URL key`);
    assert.match(icon.url, /^\/plugin-icons\/[a-z0-9-]+\.svg$/, `${entry.id}: URL shape`);
    assert.ok(!/^[a-z][a-z0-9+.-]*:|^\/\//i.test(icon.url), `${entry.id}: URL must be local, not external`);
    assert.equal(icon.bytes, statSync(join(ICON_DIR, icon.file)).size, `${entry.id}: bytes on disk`);
    assert.match(icon.sha256, /^[0-9a-f]{64}$/, `${entry.id}: sha256 shape`);

    ids.add(icon.pluginId);
    files.add(icon.file);
    slugs.add(icon.slug);
    shas.add(icon.sha256);
    urls.add(icon.url);
    assert.ok(Object.isFrozen(icon), `${entry.id}: frozen record`);
  });
  assert.equal(ids.size, 40);
  assert.equal(files.size, 40);
  assert.equal(slugs.size, 40);
  assert.equal(shas.size, 40);
  assert.equal(urls.size, 40);
  assert.ok(Object.isFrozen(ICON_MANIFEST));
  assert.ok(Object.isFrozen(ICON_PACK));
  assert.ok(Object.isFrozen(ICON_SOURCES));
  assert.ok(ICON_SOURCES.every((source) => Object.isFrozen(source)));

  for (const icon of ICON_MANIFEST) {
    assert.equal(getPluginIcon(icon.pluginId), icon, `${icon.pluginId}: getPluginIcon`);
    assert.equal(getPluginIconUrl(icon.pluginId), icon.url, `${icon.pluginId}: getPluginIconUrl`);
  }
  assert.equal(getPluginIcon('not-a-plugin'), null);
  assert.equal(getPluginIconUrl('not-a-plugin'), null);
  assert.equal(getPluginIcon(null), null);
  assert.equal(getPluginIcon('toString'), null);
});

test('icons: all 40 bundled SVGs exist, are distinct and pass a strict safe-subset parse', () => {
  const onDisk = readdirSync(ICON_DIR)
    .filter((name) => name.endsWith('.svg'))
    .sort();
  const expected = ICON_MANIFEST.map((icon) => icon.file).sort();
  assert.deepEqual(onDisk, expected, 'exactly the 40 manifest SVGs, no orphans');

  const pathData = new Set();
  const bodies = new Set();
  for (const icon of ICON_MANIFEST) {
    assert.ok(existsSync(join(ICON_DIR, icon.file)), `${icon.file} exists`);
    const source = readIcon(icon);
    const parsed = validateBundledIconSvg(source, icon.pluginId);
    assert.ok(parsed.path.d.length > 20, `${icon.pluginId}: artwork is not an empty path`);
    assert.ok(!/<(?:script|style|foreignObject|use|image|a)\b/i.test(source), `${icon.pluginId}: no active elements`);
    assert.ok(!/\son[a-z]+\s*=/i.test(source), `${icon.pluginId}: no event attributes`);
    assert.ok(!/href|url\(|@import|javascript:|data:/i.test(source), `${icon.pluginId}: no external references`);
    pathData.add(parsed.path.d);
    bodies.add(source);
  }
  assert.equal(pathData.size, 40, '40 distinct path shapes (no duplicated/placeholder art)');
  assert.equal(bodies.size, 40, '40 distinct SVG files');
});

test('icons: each SVG is small and its manifest byte count + sha256 match the file on disk', () => {
  const sizes = [];
  for (const icon of ICON_MANIFEST) {
    const buffer = readFileSync(join(ICON_DIR, icon.file));
    assert.equal(icon.bytes, buffer.length, `${icon.pluginId}: bytes`);
    assert.equal(icon.bytes, statSync(join(ICON_DIR, icon.file)).size, `${icon.pluginId}: stat size`);
    assert.equal(icon.sha256, createHash('sha256').update(buffer).digest('hex'), `${icon.pluginId}: sha256`);
    assert.ok(icon.bytes >= 100, `${icon.pluginId}: non-trivial file`);
    assert.ok(icon.bytes < 5 * 1024, `${icon.pluginId}: under 5 KiB (got ${icon.bytes})`);
    sizes.push(icon.bytes);
  }
  const total = sizes.reduce((sum, value) => sum + value, 0);
  const avg = total / sizes.length;
  assert.ok(total < 50 * 1024, `total bundle under 50 KiB (got ${total})`);
  assert.ok(avg < 1280, `average under 1280 B (got ${Math.round(avg)})`);
  assert.equal(total, 44722, 'snapshot: 44,722 bytes across 40 files (max 4,817, avg 1,118)');
});

test('icons: licence, attribution and provenance are recorded per icon and the totals are honest', () => {
  const licenseCounts = {};
  const sourceCounts = {};
  for (const icon of ICON_MANIFEST) {
    assert.ok(icon.sourceId && icon.sourcePackage && icon.sourceVersion && icon.sourceSlug && icon.sourceUrl, icon.pluginId);
    assert.ok(icon.license && icon.licenseUrl && icon.attribution && icon.attributionUrl, icon.pluginId);
    const source = ICON_SOURCES.find((item) => item.id === icon.sourceId);
    assert.ok(source, `${icon.pluginId}: source ${icon.sourceId} declared`);
    assert.equal(source.package, icon.sourcePackage, `${icon.pluginId}: source package`);
    assert.equal(source.version, icon.sourceVersion, `${icon.pluginId}: source version`);
    assert.ok(source.license && source.licenseUrl && source.attribution, `${source.id}: source licence fields`);
    licenseCounts[icon.license] = (licenseCounts[icon.license] ?? 0) + 1;
    sourceCounts[icon.sourceId] = (sourceCounts[icon.sourceId] ?? 0) + 1;
  }
  assert.deepEqual(licenseCounts, { 'CC0-1.0': 37, 'CC-BY-3.0': 1, MIT: 2 });
  assert.deepEqual(ICON_PACK.licenseCounts, licenseCounts);
  assert.deepEqual(ICON_PACK.bySource, sourceCounts);
  assert.equal(Object.values(sourceCounts).reduce((sum, value) => sum + value, 0), 40);
  for (const source of ICON_SOURCES) assert.equal(source.count, sourceCounts[source.id] ?? 0, `${source.id}: count`);

  const git = getPluginIcon('git');
  assert.equal(git.license, 'CC-BY-3.0');
  assert.equal(git.licenseUrl, 'https://creativecommons.org/licenses/by/3.0/');
  assert.match(git.attribution, /Git Logo by Jason Long/);
  assert.equal(git.attributionUrl, 'https://git-scm.com/community/logos');

  const teams = getPluginIcon('microsoft-teams');
  assert.equal(teams.license, 'MIT');
  assert.equal(teams.sourcePackage, '@iconify-json/bxl');
  assert.equal(teams.sourceVersion, '1.2.4');
  assert.match(teams.attribution, /Boxicons/);

  const onedrive = getPluginIcon('onedrive');
  assert.equal(onedrive.license, 'MIT');
  assert.equal(onedrive.sourcePackage, '@iconify-json/tabler');
  assert.equal(onedrive.sourceVersion, '1.2.54');
  assert.match(onedrive.attribution, /Tabler Icons/);

  const attributionPath = join(PLUGIN_ROOT, '..', '..', ICON_ATTRIBUTION_FILE);
  const notice = readFileSync(attributionPath, 'utf8');
  for (const needle of ['Simple Icons', 'CC0-1.0', 'CC-BY-3.0', 'Jason Long', 'Boxicons', 'Tabler Icons', 'Huawei Cloud', 'trademark']) {
    assert.ok(notice.includes(needle), `ATTRIBUTION.md mentions ${needle}`);
  }
});

test('icons: seven catalog slugs removed from Simple Icons 16.41.0 use declared alternate licensed sources', () => {
  const alternate = ICON_MANIFEST.filter((icon) => icon.sourceId !== 'simple-icons-16.41.0');
  assert.deepEqual(
    alternate.map((icon) => icon.slug).sort(),
    ['amazonwebservices', 'azuredevops', 'microsoftazure', 'microsoftteams', 'onedrive', 'playwright', 'slack'],
  );
  const bySlug = new Map(ICON_MANIFEST.map((icon) => [icon.slug, icon]));
  for (const slug of ['amazonwebservices', 'microsoftazure', 'azuredevops', 'slack', 'playwright']) {
    const icon = bySlug.get(slug);
    assert.equal(icon.sourceId, 'simple-icons-12.0.0', `${slug}: older Simple Icons release`);
    assert.equal(icon.sourceVersion, '12.0.0');
    assert.equal(icon.license, 'CC0-1.0');
  }
  assert.equal(bySlug.get('microsoftteams').sourceId, 'boxicons-brands-1.2.4');
  assert.equal(bySlug.get('microsoftteams').sourceSlug, 'microsoft-teams');
  assert.equal(bySlug.get('onedrive').sourceId, 'tabler-icons-1.2.54');
  assert.equal(bySlug.get('onedrive').sourceSlug, 'brand-onedrive');

  assert.equal(new Set(ICON_MANIFEST.map((icon) => icon.sourceSlug)).size, 40, '40 distinct upstream icon slugs');
  for (const icon of alternate) {
    const parsed = validateBundledIconSvg(readIcon(icon), icon.pluginId);
    assert.ok(parsed.path.d.length > 100, `${icon.pluginId}: real artwork path, not a placeholder`);
  }
});

test('icons: Huawei Cloud bundles the parent Huawei mark only, with an explicit honest note', () => {
  const huawei = getPluginIcon('huawei-cloud');
  assert.equal(huawei.reference, 'simple-icons:huawei');
  assert.equal(huawei.slug, 'huawei');
  assert.equal(huawei.sourceSlug, 'huawei');
  assert.equal(huawei.sourceId, 'simple-icons-16.41.0');
  assert.equal(huawei.parentBrandOnly, true);
  assert.match(huawei.note, /Parent Huawei mark only/);
  assert.match(huawei.note, /No Huawei Cloud product glyph/);
  assert.equal(huawei.license, 'CC0-1.0');
  validateBundledIconSvg(readIcon(huawei), huawei.pluginId);
  assert.deepEqual(
    ICON_MANIFEST.filter((icon) => icon.parentBrandOnly === true).map((icon) => icon.pluginId),
    ['huawei-cloud'],
  );
});

let buildRequire = null;
try {
  buildRequire = createRequire(import.meta.url);
  for (const name of ['simple-icons', 'simple-icons-v12', '@iconify-json/bxl', '@iconify-json/tabler']) buildRequire.resolve(name);
} catch {
  buildRequire = null;
}

test(
  'icons: provenance — every bundled path matches the pinned upstream icon source',
  { skip: buildRequire ? false : 'devDependencies not installed; run npm ci to verify provenance' },
  () => {
    const rootOf = (name) => dirname(buildRequire.resolve(name));
    const roots = {
      'simple-icons': rootOf('simple-icons'),
      'simple-icons-v12': rootOf('simple-icons-v12'),
      '@iconify-json/bxl': rootOf('@iconify-json/bxl'),
      '@iconify-json/tabler': rootOf('@iconify-json/tabler'),
    };
    const iconify = (name) => JSON.parse(readFileSync(join(roots[name], 'icons.json'), 'utf8')).icons;
    const bxlIcons = iconify('@iconify-json/bxl');
    const tablerIcons = iconify('@iconify-json/tabler');

    for (const icon of ICON_MANIFEST) {
      assert.ok(roots[icon.sourcePackage], `${icon.pluginId}: known source package ${icon.sourcePackage}`);
      const pkg = JSON.parse(readFileSync(join(roots[icon.sourcePackage], 'package.json'), 'utf8'));
      assert.equal(pkg.version, icon.sourceVersion, `${icon.pluginId}: pinned upstream version`);
      const bundled = validateBundledIconSvg(readIcon(icon), icon.pluginId);
      let upstreamD;
      if (icon.sourcePackage.startsWith('simple-icons')) {
        const raw = readFileSync(join(roots[icon.sourcePackage], 'icons', `${icon.sourceSlug}.svg`), 'utf8');
        const match = /<path d="([^"]+)"/.exec(raw);
        assert.ok(match, `${icon.pluginId}: upstream path present`);
        upstreamD = match[1];
      } else {
        const body = (icon.sourcePackage === '@iconify-json/bxl' ? bxlIcons : tablerIcons)[icon.sourceSlug].body;
        const match = /d="([^"]+)"/.exec(body);
        assert.ok(match, `${icon.pluginId}: upstream Iconify path present`);
        upstreamD = match[1];
      }
      assert.equal(bundled.path.d, upstreamD, `${icon.pluginId}: bundled path equals upstream path data`);
    }
  },
);

test('icons: catalog reconciliation — catalog records expose bundled truth; icon-manifest.js stays the generated authority', () => {
  assert.equal(CATALOG_ICON_PACK.bundled, true);
  assert.equal(CATALOG_ICON_PACK.bundledCount, 40);
  assert.equal(CATALOG_ICON_PACK.fallbackCount, 0);
  assert.deepEqual(CATALOG_ICON_PACK.licenseCounts, ICON_PACK.licenseCounts);
  assert.deepEqual(CATALOG_ICON_PACK.bySource, ICON_PACK.bySource);
  assert.equal(ICON_PACK.bundled, true);
  const byId = new Map(ICON_MANIFEST.map((icon) => [icon.pluginId, icon]));
  for (const entry of CATALOG_ENTRIES) {
    const icon = byId.get(entry.id);
    assert.equal(icon.reference, entry.icon.reference);
    assert.equal(icon.url, `/plugin-icons/${entry.id}.svg`);
    assert.equal(entry.icon.bundled, true, `${entry.id}: catalog bundled truth`);
    assert.equal(entry.icon.url, getPluginIconUrl(entry.id), `${entry.id}: getPluginIconUrl`);
    assert.equal(entry.icon.url, icon.url, `${entry.id}: catalog icon URL`);
    assert.equal(entry.icon.license, icon.license, `${entry.id}: licence`);
    assert.equal(entry.icon.sourceId, icon.sourceId, `${entry.id}: sourceId`);
    assert.equal(entry.icon.sha256, icon.sha256, `${entry.id}: digest`);
    assert.equal(entry.icon.status, icon.parentBrandOnly ? 'parent-brand-reference' : 'bundled', `${entry.id}: status`);
    if (icon.parentBrandOnly) {
      assert.equal(entry.icon.parentBrandOnly, true);
      assert.equal(entry.icon.note, icon.note);
    }
  }
});
