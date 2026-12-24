#!/usr/bin/env node
// V6.5 plugin icon builder (worker w110-plugin-icons).
//
// Regenerates the bundled SVG artwork in this directory and
// packages/shall-plugins/src/icon-manifest.js from the pinned devDependencies.
// Run from anywhere:  node packages/shall-plugins/assets/icons/build.mjs
// Verify afterwards:  cd packages/shall-plugins && node --test test/v65-plugin-icons.test.js
//
// Why there are three SVG sources:
//   - simple-icons@16.41.0 is the version the catalog references. It contains 33 of the
//     40 catalog slugs. The catalog's "slugs verified to exist in 16.41.0" claim is not
//     correct for seven entries: amazonwebservices, microsoftazure, azuredevops, slack,
//     microsoftteams, onedrive and playwright were removed from newer Simple Icons
//     releases (likely for trademark reasons).
//   - simple-icons@12.0.0 (CC0-1.0 for the selected marks) still contains amazonwebservices,
//     microsoftazure, azuredevops, slack and playwright. We deliberately do NOT use its
//     microsoftteams / microsoftonedrive icons: its metadata marks those two as a custom
//     Microsoft Fabric assets licence (restricted to Office add-in development), not CC0.
//   - Boxicons Brands (MIT) supplies microsoft-teams and Tabler Icons (MIT) supplies
//     onedrive. Both are local, monochrome, single-path icons.
//
// The generated files are a strict, script-free SVG subset: one <svg> with fixed 24x24
// viewBox plus exactly one <path> whose data uses only SVG path grammar. No scripts,
// event attributes, styles, <use>, href, images, entities or external references.

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_ENTRIES, CATALOG_VERSION } from '../../src/catalog.js';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(HERE, '..', '..', 'src');

const AS_OF = '2026-12-22';
const URL_PREFIX = '/plugin-icons/';
const ASSETS_DIR = 'packages/shall-plugins/assets/icons';
const ATTRIBUTION_FILE = 'packages/shall-plugins/assets/icons/ATTRIBUTION.md';

const CC0_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';
const CCBY3_URL = 'https://creativecommons.org/licenses/by/3.0/';
const SIMPLE_ICONS_URL = 'https://simpleicons.org/';
const SIMPLE_ICONS_ATTRIBUTION = 'Simple Icons contributors';

const SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">';
const SVG_CLOSE = '</svg>';
const PATH_DATA_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]+$/;

const pkgRoot = (name) => dirname(require.resolve(name));
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const iconList = (data) => (Array.isArray(data) ? data : data.icons);
const normalizeTitle = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const roots = {
  si16: pkgRoot('simple-icons'),
  si12: pkgRoot('simple-icons-v12'),
  bxl: pkgRoot('@iconify-json/bxl'),
  tabler: pkgRoot('@iconify-json/tabler'),
};

const versionOf = (root) => readJson(join(root, 'package.json')).version;
if (versionOf(roots.si16) !== '16.41.0') throw new Error('simple-icons must be pinned to 16.41.0');
if (versionOf(roots.si12) !== '12.0.0') throw new Error('simple-icons-v12 alias must be pinned to 12.0.0');
if (versionOf(roots.bxl) !== '1.2.4') throw new Error('@iconify-json/bxl must be pinned to 1.2.4');
if (versionOf(roots.tabler) !== '1.2.54') throw new Error('@iconify-json/tabler must be pinned to 1.2.54');

const si16Meta = iconList(readJson(join(roots.si16, 'data', 'simple-icons.json')));
const si12Meta = iconList(readJson(join(roots.si12, '_data', 'simple-icons.json')));
const si16BySlug = new Map(si16Meta.map((item) => [item.slug, item]));
const bxlIcons = readJson(join(roots.bxl, 'icons.json')).icons;
const tablerIcons = readJson(join(roots.tabler, 'icons.json')).icons;
const bxlInfo = readJson(join(roots.bxl, 'info.json'));
const tablerInfo = readJson(join(roots.tabler, 'info.json'));

const sources = [
  {
    id: 'simple-icons-16.41.0',
    name: 'Simple Icons',
    package: 'simple-icons',
    version: '16.41.0',
    license: 'CC0-1.0',
    licenseUrl: CC0_URL,
    attribution: SIMPLE_ICONS_ATTRIBUTION,
    attributionUrl: SIMPLE_ICONS_URL,
    url: SIMPLE_ICONS_URL,
    note: 'Pack CC0-1.0; one selected icon has a per-icon exception: git is CC-BY-3.0 (see its manifest record).',
  },
  {
    id: 'simple-icons-12.0.0',
    name: 'Simple Icons',
    package: 'simple-icons-v12',
    version: '12.0.0',
    license: 'CC0-1.0',
    licenseUrl: CC0_URL,
    attribution: SIMPLE_ICONS_ATTRIBUTION,
    attributionUrl: SIMPLE_ICONS_URL,
    url: SIMPLE_ICONS_URL,
    note: 'Older release used only for five marks that were removed from later Simple Icons releases: amazonwebservices, microsoftazure, azuredevops, slack, playwright.',
  },
  {
    id: 'boxicons-brands-1.2.4',
    name: 'Boxicons Brands',
    package: '@iconify-json/bxl',
    version: '1.2.4',
    license: 'MIT',
    licenseUrl: bxlInfo.license.url,
    attribution: 'Boxicons',
    attributionUrl: 'https://github.com/box-icons/boxicons-core',
    url: 'https://icon-sets.iconify.design/bxl/',
    note: 'Used for microsoft-teams only (Simple Icons 16.41.0 has no Microsoft Teams slug).',
  },
  {
    id: 'tabler-icons-1.2.54',
    name: 'Tabler Icons',
    package: '@iconify-json/tabler',
    version: '1.2.54',
    license: 'MIT',
    licenseUrl: tablerInfo.license.url,
    attribution: 'Paweł Kuna / Tabler Icons',
    attributionUrl: 'https://github.com/tabler/tabler-icons',
    url: 'https://tabler.io/icons',
    note: 'Used for onedrive only (Simple Icons 16.41.0 has no OneDrive slug).',
  },
];
const sourceById = new Map(sources.map((source) => [source.id, source]));

// Simple Icons slugs that are not present in 16.41.0, with a properly licensed replacement.
const SOURCE_OVERRIDES = {
  amazonwebservices: { kind: 'si12', sourceSlug: 'amazonwebservices' },
  microsoftazure: { kind: 'si12', sourceSlug: 'microsoftazure' },
  azuredevops: { kind: 'si12', sourceSlug: 'azuredevops' },
  slack: { kind: 'si12', sourceSlug: 'slack' },
  playwright: { kind: 'si12', sourceSlug: 'playwright' },
  microsoftteams: { kind: 'bxl', sourceSlug: 'microsoft-teams' },
  onedrive: { kind: 'tabler', sourceSlug: 'brand-onedrive' },
};

function simpleIconsLicense(meta, sourceLabel) {
  const type = meta?.license?.type ?? 'CC0-1.0';
  if (type === 'CC0-1.0') {
    return {
      license: 'CC0-1.0',
      licenseUrl: CC0_URL,
      attribution: SIMPLE_ICONS_ATTRIBUTION,
      attributionUrl: SIMPLE_ICONS_URL,
    };
  }
  if (type === 'CC-BY-3.0') {
    return {
      license: 'CC-BY-3.0',
      licenseUrl: CCBY3_URL,
      attribution: 'Git Logo by Jason Long',
      attributionUrl: 'https://git-scm.com/community/logos',
    };
  }
  throw new Error(`Unsupported Simple Icons licence "${type}" for ${sourceLabel}`);
}

function assertPathData(d, label) {
  if (typeof d !== 'string' || d.length < 20) throw new Error(`${label}: path data is missing or too short`);
  if (!PATH_DATA_RE.test(d)) throw new Error(`${label}: path data contains characters outside SVG path grammar`);
  if (!/^[Mm]/.test(d)) throw new Error(`${label}: path data must start with a move command`);
  if (/[<>&"']/.test(d)) throw new Error(`${label}: path data contains markup characters`);
  return d;
}

function simpleIconsPath(root, sourceSlug, label) {
  const file = join(root, 'icons', `${sourceSlug}.svg`);
  if (!existsSync(file)) throw new Error(`${label}: missing source icon ${file}`);
  const raw = readFileSync(file, 'utf8').trim();
  const match =
    /^<svg role="img" viewBox="0 0 24 24" xmlns="http:\/\/www\.w3\.org\/2000\/svg"><title>[^<]*<\/title><path d="([^"]+)"\s*\/?>(?:<\/path>)?<\/svg>$/.exec(
      raw,
    );
  if (!match) throw new Error(`${label}: unexpected Simple Icons SVG shape in ${sourceSlug}.svg`);
  return assertPathData(match[1], label);
}

function iconifyPath(icons, sourceSlug, label) {
  const icon = icons[sourceSlug];
  if (!icon || typeof icon.body !== 'string') throw new Error(`${label}: missing Iconify icon ${sourceSlug}`);
  const match = /^<path\s+((?:[a-zA-Z-]+="[^"]*"\s*)+)\/?>$/.exec(icon.body.trim());
  if (!match) throw new Error(`${label}: unexpected Iconify body for ${sourceSlug}`);
  const attrs = {};
  let consumed = '';
  for (const part of match[1].matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) {
    attrs[part[1]] = part[2];
    consumed += part[0];
  }
  if (consumed.replace(/\s/g, '') !== match[1].replace(/\s/g, '')) {
    throw new Error(`${label}: unparsed Iconify attributes for ${sourceSlug}`);
  }
  return { attrs, d: assertPathData(attrs.d, label) };
}

function assertSafeSvg(svg, label) {
  if (!svg.startsWith(SVG_OPEN) || !svg.endsWith(SVG_CLOSE)) throw new Error(`${label}: unexpected SVG wrapper`);
  const body = svg.slice(SVG_OPEN.length, -SVG_CLOSE.length);
  if (!/^<path\s+[^<>]+\/>$/.test(body)) throw new Error(`${label}: SVG body must be exactly one self-closed path`);
  const withoutNamespace = svg.replace('xmlns="http://www.w3.org/2000/svg"', '');
  if (/https?:|href|url\(|javascript:|data:|script|foreignObject|<use|<image|<!|<\?|<\s*style|<\s*a\b|\son[a-z]+\s*=/i.test(withoutNamespace)) {
    throw new Error(`${label}: SVG contains a forbidden construct`);
  }
  if (/&/.test(svg)) throw new Error(`${label}: SVG contains an entity reference`);
}

const existingSvgFiles = existsSync(HERE) ? readdirSync(HERE).filter((name) => name.endsWith('.svg')) : [];
const writtenSvgFiles = new Set();
const manifest = [];

for (const entry of CATALOG_ENTRIES) {
  const refMatch = /^simple-icons:([a-z0-9]+)$/.exec(entry.icon.reference);
  if (!refMatch) throw new Error(`${entry.id}: unexpected catalog icon reference ${entry.icon.reference}`);
  const catalogSlug = refMatch[1];
  const override = SOURCE_OVERRIDES[catalogSlug] ?? { kind: 'si16', sourceSlug: catalogSlug };
  const sourceSlug = override.sourceSlug;
  const label = `${entry.id} (${entry.icon.reference})`;

  let sourceId;
  let sourceUrl;
  let license;
  let pathMarkup;

  if (override.kind === 'si16' || override.kind === 'si12') {
    const isSi16 = override.kind === 'si16';
    const root = isSi16 ? roots.si16 : roots.si12;
    const meta = isSi16
      ? si16BySlug.get(sourceSlug)
      : si12Meta.find((item) => normalizeTitle(item.title) === sourceSlug);
    if (!meta) throw new Error(`${label}: no Simple Icons metadata for ${sourceSlug} in ${isSi16 ? '16.41.0' : '12.0.0'}`);
    sourceId = isSi16 ? 'simple-icons-16.41.0' : 'simple-icons-12.0.0';
    sourceUrl = meta.source ?? sourceById.get(sourceId).url;
    license = simpleIconsLicense(meta, label);
    pathMarkup = `<path fill="currentColor" d="${simpleIconsPath(root, sourceSlug, label)}"/>`;
  } else if (override.kind === 'bxl') {
    const { attrs, d } = iconifyPath(bxlIcons, sourceSlug, label);
    if (Object.keys(attrs).sort().join(',') !== 'd,fill' || attrs.fill !== 'currentColor') {
      throw new Error(`${label}: unexpected Boxicons attributes (${Object.keys(attrs).join(',')})`);
    }
    sourceId = 'boxicons-brands-1.2.4';
    sourceUrl = 'https://github.com/box-icons/boxicons-core';
    const source = sourceById.get(sourceId);
    license = {
      license: source.license,
      licenseUrl: source.licenseUrl,
      attribution: source.attribution,
      attributionUrl: source.attributionUrl,
    };
    pathMarkup = `<path fill="currentColor" d="${d}"/>`;
  } else if (override.kind === 'tabler') {
    const { attrs, d } = iconifyPath(tablerIcons, sourceSlug, label);
    const expected =
      'd,fill,stroke,stroke-linecap,stroke-linejoin,stroke-width';
    if (
      Object.keys(attrs).sort().join(',') !== expected ||
      attrs.fill !== 'none' ||
      attrs.stroke !== 'currentColor' ||
      attrs['stroke-width'] !== '2' ||
      attrs['stroke-linecap'] !== 'round' ||
      attrs['stroke-linejoin'] !== 'round'
    ) {
      throw new Error(`${label}: unexpected Tabler attributes (${Object.keys(attrs).join(',')})`);
    }
    sourceId = 'tabler-icons-1.2.54';
    sourceUrl = 'https://tabler.io/icons/icon/brand-onedrive';
    const source = sourceById.get(sourceId);
    license = {
      license: source.license,
      licenseUrl: source.licenseUrl,
      attribution: source.attribution,
      attributionUrl: source.attributionUrl,
    };
    pathMarkup = `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;
  } else {
    throw new Error(`${label}: unknown source kind ${override.kind}`);
  }

  const file = `${entry.id}.svg`;
  const svg = `${SVG_OPEN}${pathMarkup}${SVG_CLOSE}`;
  assertSafeSvg(svg, label);
  const bytes = Buffer.from(svg, 'utf8');
  writeFileSync(join(HERE, file), bytes);
  writtenSvgFiles.add(file);

  manifest.push({
    pluginId: entry.id,
    catalogId: entry.catalogId,
    name: entry.name,
    reference: entry.icon.reference,
    slug: catalogSlug,
    file,
    url: `${URL_PREFIX}${file}`,
    bundled: true,
    fallback: null,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sourceId,
    sourcePackage: sourceById.get(sourceId).package,
    sourceVersion: sourceById.get(sourceId).version,
    sourceSlug,
    sourceUrl,
    license: license.license,
    licenseUrl: license.licenseUrl,
    attribution: license.attribution,
    attributionUrl: license.attributionUrl,
    ...(catalogSlug === 'huawei'
      ? {
          parentBrandOnly: true,
          note:
            'Parent Huawei mark only. No Huawei Cloud product glyph is bundled: it is not present in Simple Icons 16.41.0 and its artwork rights are unconfirmed.',
        }
      : {}),
  });
}

for (const oldFile of existingSvgFiles) {
  if (!writtenSvgFiles.has(oldFile)) unlinkSync(join(HERE, oldFile));
}

const licenseCounts = {};
const bySource = {};
for (const icon of manifest) {
  licenseCounts[icon.license] = (licenseCounts[icon.license] ?? 0) + 1;
  bySource[icon.sourceId] = (bySource[icon.sourceId] ?? 0) + 1;
}
for (const source of sources) source.count = bySource[source.id] ?? 0;

const distinctSha = new Set(manifest.map((icon) => icon.sha256));
const fallbackCount = manifest.filter((icon) => icon.bundled !== true).length;
const unresolved = CATALOG_ENTRIES.filter((entry) => !manifest.some((icon) => icon.pluginId === entry.id)).map(
  (entry) => entry.id,
);

const iconPack = {
  schemaVersion: 1,
  name: 'Shall Control Center V6.5 plugin icon pack',
  catalogVersion: CATALOG_VERSION,
  asOf: AS_OF,
  bundled: true,
  urlPrefix: URL_PREFIX,
  assetsDir: ASSETS_DIR,
  attributionFile: ATTRIBUTION_FILE,
  count: manifest.length,
  bundledCount: manifest.filter((icon) => icon.bundled === true).length,
  distinctCount: distinctSha.size,
  fallbackCount,
  unresolved,
  license:
    'Per icon: CC0-1.0 (37), CC-BY-3.0 (1: git), MIT (2: microsoft-teams, onedrive). Brand names and logos are trademarks of their respective owners; used for identification only.',
  attribution:
    'Simple Icons contributors; Boxicons (microsoft-teams); Paweł Kuna / Tabler Icons (onedrive); Git Logo by Jason Long (CC-BY-3.0). See the attribution file and each manifest record.',
  trademarkNotice:
    'All product names, logos and brands are property of their respective owners and are used for identification purposes only. No affiliation or endorsement is implied.',
  note:
    'Static local SVG artwork bundled for the 40 catalog entries. The local runtime must serve assetsDir under urlPrefix; no server/UI wiring is included in this workstream.',
  licenseCounts,
  bySource,
};

const sourcesJson = JSON.stringify(sources, null, 2);
const manifestJson = JSON.stringify(manifest, null, 2);
const packJson = JSON.stringify(iconPack, null, 2);
const packBody = packJson.slice(1, -1).trim();

const moduleSource = `// V6.5 plugin icon manifest — GENERATED FILE, do not edit by hand.
// Regenerate with: node packages/shall-plugins/assets/icons/build.mjs
//
// 40 bundled, sanitized local SVGs for the 40 catalog entries. Map a catalog entry's
// icon.reference (simple-icons:<slug>) or id to a record here, then use record.url
// (served from ICON_PACK.urlPrefix out of ICON_PACK.assetsDir) or record.file.
// This module is additive: catalog.js icon records stay reference-only (bundled:false)
// until the Integrator overlays this manifest. Seven catalog slugs do not exist in
// Simple Icons 16.41.0; their honest alternate sources are recorded per record.

export const ICON_MANIFEST_AS_OF = ${JSON.stringify(AS_OF)};
export const ICON_URL_PREFIX = ${JSON.stringify(URL_PREFIX)};
export const ICON_ASSETS_DIR = ${JSON.stringify(ASSETS_DIR)};
export const ICON_ATTRIBUTION_FILE = ${JSON.stringify(ATTRIBUTION_FILE)};

export const ICON_SOURCES = Object.freeze(
  ${sourcesJson}.map((source) => Object.freeze(source)),
);

export const ICON_MANIFEST = Object.freeze(
  ${manifestJson}.map((icon) => Object.freeze(icon)),
);

export const ICON_PACK = Object.freeze({
  ${packBody},
  sources: ICON_SOURCES,
});

const ICON_BY_PLUGIN_ID = new Map(ICON_MANIFEST.map((icon) => [icon.pluginId, icon]));

/** Bundled icon record for a catalog plugin id, or null for an unknown id. */
export function getPluginIcon(pluginId) {
  return ICON_BY_PLUGIN_ID.get(String(pluginId ?? '')) ?? null;
}

/** Local URL path for a bundled plugin icon, or null for an unknown id. */
export function getPluginIconUrl(pluginId) {
  return getPluginIcon(pluginId)?.url ?? null;
}
`;

writeFileSync(join(SRC_DIR, 'icon-manifest.js'), moduleSource);

function renderAttribution() {
  const sourceRows = sources
    .map((source) => {
      const packageLabel =
        source.package === 'simple-icons-v12'
          ? 'simple-icons-v12 (npm:simple-icons@12.0.0)'
          : `${source.package}@${source.version}`;
      return `| ${source.name} ${source.version} | \`${packageLabel}\` | ${source.count} | ${source.license} | ${source.attribution} | ${source.licenseUrl} |`;
    })
    .join('\n');
  const iconRows = manifest
    .map((icon) => {
      const source = sourceById.get(icon.sourceId);
      return `| ${icon.catalogId} | \`${icon.pluginId}\` | \`${icon.file}\` | \`${icon.reference}\` | \`${icon.sourceSlug}\` | ${source.name} ${source.version} | ${icon.license} | ${icon.attribution} |`;
    })
    .join('\n');

  return `# V6.5 plugin icon attribution and licence notes

Generated by \`packages/shall-plugins/assets/icons/build.mjs\` — snapshot ${AS_OF} (Asia/Dubai).
Machine-readable provenance lives in \`packages/shall-plugins/src/icon-manifest.js\`
(\`sourceId\`, \`sourcePackage\`, \`sourceVersion\`, \`sourceSlug\`, \`license\`, \`attribution\`, \`sha256\`).

**40 bundled SVG files · 40 distinct artworks · 0 missing / 0 fallback.**
Licence mix: **37 × CC0-1.0, 1 × CC-BY-3.0 (\`git\`), 2 × MIT (\`microsoft-teams\`, \`onedrive\`)**.

## Sources at a glance

| Source | Pinned npm package | Icons | Licence | Attribution | Licence URL |
| --- | --- | --- | --- | --- | --- |
${sourceRows}

Simple Icons 16.41.0 is the primary pack (CC0-1.0). Its metadata records one per-icon
exception among the selected icons: \`git\` is CC-BY-3.0 (attribution below). Simple Icons'
own disclaimer notes that brand marks remain the trademarks of their owners.

## Per-icon provenance (40 rows)

| # | Plugin id | File | Catalog reference | Upstream slug | Source | Licence | Attribution |
| --- | --- | --- | --- | --- | --- | --- | --- |
${iconRows}

## Why seven icons come from other releases/sets

Simple Icons **16.41.0 does not contain seven of the slugs in the catalog's icon references**:
\`amazonwebservices\`, \`microsoftazure\`, \`azuredevops\`, \`slack\`, \`microsoftteams\`,
\`onedrive\` and \`playwright\`. The catalog's \`icon.source = "Simple Icons 16.41.0"\` and its
w49 handoff note that all slugs were verified in 16.41.0 are inaccurate for these rows
(they are being corrected by the additive icon manifest, not by editing catalog.js in this workstream).

- \`amazonwebservices\`, \`microsoftazure\`, \`azuredevops\`, \`slack\`, \`playwright\` → **Simple Icons 12.0.0** (still CC0-1.0 for these marks).
- \`microsoftteams\` → **Boxicons Brands** \`microsoft-teams\` (MIT).
- \`onedrive\` → **Tabler Icons** \`brand-onedrive\` (MIT).

We deliberately did **not** use Simple Icons 12.0.0's \`microsoftteams\` / \`microsoftonedrive\`
artwork: that release's metadata marks both as a custom licence to
https://aka.ms/fluentui-assets-license (Microsoft Fabric assets, restricted to Office add-in
development), not CC0. Boxicons Brands and Tabler Icons are MIT-licensed alternatives.

## Special notices

### Git — CC-BY-3.0 (attribution required)

\`git.svg\` comes from Simple Icons 16.41.0's \`git\` icon, whose metadata licence is CC-BY-3.0.
**Git Logo by Jason Long** (https://git-scm.com/community/logos) is licensed under the
**Creative Commons Attribution 3.0 Unported Licence** (https://creativecommons.org/licenses/by/3.0/).
Keep this attribution with any redistribution. Change made: extracted the path data, dropped the
\`<title>\` element, added a fixed 24×24 wrapper and \`fill="currentColor"\`.

### Huawei Cloud — parent mark only

\`huawei-cloud.svg\` is the parent Huawei mark (\`simple-icons:huawei\`). No Huawei Cloud product
glyph is bundled: it is not present in Simple Icons 16.41.0 and its artwork rights are unconfirmed.
Used for identification only.

### Microsoft Teams & OneDrive

Bundled from Boxicons Brands / Tabler Icons (MIT) for the reasons above. The artwork is a
monochrome third-party mark used for identification only; it is not the official full-colour
Microsoft product logo. Check Microsoft's brand guidelines before use beyond identification.

## Trademarks

All product names, logos and brands are property of their respective owners and are used for
identification purposes only. No affiliation or endorsement is implied. The Simple Icons licence
is CC0-1.0 for the icon pack, but vendor brand marks remain trademarks of their owners — follow
each vendor's brand guidelines for uses beyond identification. This note is not legal advice.

## Licence texts

- **CC0 1.0 Universal** — 37 icons (all rows marked CC0-1.0). Full text: \`LICENSE-CC0-1.0.txt\`;
  https://creativecommons.org/publicdomain/zero/1.0/
- **CC BY 3.0** — \`git.svg\` only. https://creativecommons.org/licenses/by/3.0/ (attribution above).
- **MIT (Boxicons Brands)** — \`microsoft-teams.svg\`: Copyright (c) 2026 Boxicons. Full text:
  \`LICENSE-MIT-boxicons.txt\`; https://github.com/box-icons/boxicons-core/blob/main/LICENSE
- **MIT (Tabler Icons)** — \`onedrive.svg\`: Copyright (c) 2020-2026 Paweł Kuna. Full text:
  \`LICENSE-MIT-tabler.txt\`; https://github.com/tabler/tabler-icons/blob/master/LICENSE

## Build pins (devDependencies of packages/shall-plugins)

\`simple-icons@16.41.0\`, \`simple-icons-v12@npm:simple-icons@12.0.0\`, \`@iconify-json/bxl@1.2.4\`,
\`@iconify-json/tabler@1.2.54\`. These are build-time only; the runtime reads the committed SVG files.
`;
}

writeFileSync(join(HERE, 'ATTRIBUTION.md'), renderAttribution());

console.log(
  `built ${manifest.length} icons · distinct sha256 ${distinctSha.size} · ${Buffer.byteLength(moduleSource)} bytes manifest module`,
);
for (const source of sources) console.log(`  ${source.id}: ${source.count}`);
console.log('  licences:', JSON.stringify(licenseCounts));
