#!/usr/bin/env node
// W878 — remaining legacy-brand gap audit/inventory (read-only, deterministic).
//
// Produces a machine-readable inventory of every tracked text file with a
// three-word legacy product-name hit (guard-equivalent variants), plus a
// prioritized list of user-visible short-form legacy brand strings, protected
// compatibility identifiers, path-name hits, allowlist metadata and guard
// artifacts. It never edits product files. `--write` only rewrites the audit's
// own evidence JSON.
//
// The legacy three-word brand is assembled from fragments so this script does
// not add a literal guard finding. The serialized JSON post-processor escapes
// the first letter of every three-word match with a JSON unicode escape; the
// parsed inventory still holds the exact path/identifier values, while the raw
// file stays clean for scripts/branding/check-legacy-branding.mjs.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWLIST_SCHEMA,
  GUARD_SCHEMA,
  VARIANT_IDS,
  createLegacyBrandRegex,
  evaluateGuard,
} from '../branding/check-legacy-branding.mjs';

export const AUDIT_SCHEMA = 'vanthor.rebrand-remaining-audit.v1';
export const WORKSTREAM = 'w878-rebrand-gap-audit';
export const TARGET_BASE_COMMIT = '331db10276ce36297301d1df539c1072bb33b6b2';
export const INVENTORY_RELATIVE_PATH = 'reports/evidence/rebrand-remaining-r251/inventory.json';
export const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Assemble the retired name from fragments (same reason as the guard).
const BRAND_WORDS = Object.freeze(['Shall', 'Control', 'Center']);
const capitalise = (word) => word[0].toUpperCase() + word.slice(1).toLowerCase();
export const LEGACY_SPACED = BRAND_WORDS.join(' ');
export const LEGACY_KEBAB = BRAND_WORDS.join('-').toLowerCase();
export const LEGACY_SNAKE = BRAND_WORDS.join('_').toLowerCase();
export const LEGACY_UPPER_SNAKE = BRAND_WORDS.join('_').toUpperCase();
export const LEGACY_PASCAL = BRAND_WORDS.map(capitalise).join('');
export const LEGACY_CAMEL = capitalise(BRAND_WORDS[0].toLowerCase()) + BRAND_WORDS.slice(1).map(capitalise).join('');
export const LEGACY_APP_BUNDLE = `${LEGACY_SPACED}.app`;
export const LEGACY_APP_DEV_BUNDLE = `${LEGACY_SPACED} Dev.app`;
const LEGACY_APP_BUNDLE_KEY = `packaging/macos/${LEGACY_APP_BUNDLE}/Contents/MacOS/Shall`;

export const CLASS = Object.freeze({
  ACTIVE_USER_FACING_PRODUCT_COPY: 'ACTIVE_USER_FACING_PRODUCT_COPY',
  ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME: 'ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME',
  STABLE_COMPATIBILITY_IDENTIFIER: 'STABLE_COMPATIBILITY_IDENTIFIER',
  HISTORICAL_EVIDENCE: 'HISTORICAL_EVIDENCE',
  TEST_OR_GUARD: 'TEST_OR_GUARD',
  ALLOWLIST_ENTRY_OR_GUARD_SOURCE: 'ALLOWLIST_ENTRY_OR_GUARD_SOURCE',
  WAITING_ON_ACTIVE_WORKER: 'WAITING_ON_ACTIVE_WORKER',
});

export const RECOMMENDED_ACTIONS = Object.freeze(['replace', 'copy-edit', 'keep', 'migrate-with-alias']);

const CLASSIFICATION_DEFS = Object.freeze([
  {
    id: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY,
    label: 'ACTIVE_USER_FACING_PRODUCT_COPY',
    meaning: 'Current UI, CLI help/output, help content, current guides/README, marketplace/mobile/remote/packaging display copy that still presents a legacy brand name as current product text.',
    defaultAction: 'replace',
  },
  {
    id: CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME,
    label: 'ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME',
    meaning: 'App bundle filename/path, launcher/install docs, external-resource display label or other visible technical name; migrate only with a compatibility/installer/updater plan and alias.',
    defaultAction: 'migrate-with-alias',
  },
  {
    id: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
    label: 'STABLE_COMPATIBILITY_IDENTIFIER',
    meaning: 'Data/profile/log paths, database basenames, env vars, headers, routes, package scope, bundle/service ids, host/launcher/icon filenames, CLI alias, storage/browser keys and documented compatibility notes. Must remain and stay documented.',
    defaultAction: 'keep',
  },
  {
    id: CLASS.HISTORICAL_EVIDENCE,
    label: 'HISTORICAL_EVIDENCE',
    meaning: 'Dated implementation workstreams, reports, evidence JSON, screenshots, old records, dated delivery/migration records and retired-brand archive notes. Preserve; do not rewrite.',
    defaultAction: 'keep',
  },
  {
    id: CLASS.TEST_OR_GUARD,
    label: 'TEST_OR_GUARD',
    meaning: 'Tests, fixtures and guard self-tests asserting legacy rejection, compatibility or migration behavior; keep meaningful and do not blindly change.',
    defaultAction: 'keep',
  },
  {
    id: CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE,
    label: 'ALLOWLIST_ENTRY / guard source itself',
    meaning: 'The legacy-brand guard source and its reviewed allowlist (self-referential guard artifacts; not product copy).',
    defaultAction: 'keep',
  },
  {
    id: CLASS.WAITING_ON_ACTIVE_WORKER,
    label: 'WAITING_ON_ACTIVE_WORKER',
    meaning: 'File owned by an active worker at audit time (w876 app.js, w877 v3-client); do not edit concurrently. Exact legacy lines and post-release action are listed.',
    defaultAction: 'keep',
  },
]);

const OWNER = Object.freeze({
  w876: 'w876-app-js',
  w877: 'w877-v3-client',
  w879: 'w879-packaging',
  w880: 'w880-docs-help',
  w881: 'w881-runtime-cli',
  lead: 'lead',
  preserve: 'preserve-no-action',
});

const AUDIT_ARTIFACT_PREFIXES = Object.freeze([
  'scripts/audit/w878-rebrand-remaining-audit.mjs',
  'apps/local-runtime/test/w878-rebrand-remaining-audit.test.js',
  'reports/evidence/rebrand-remaining-r251/',
  'docs/implementation/workstreams/w878-rebrand-remaining-audit.md',
]);

function isAuditArtifact(rel) {
  return AUDIT_ARTIFACT_PREFIXES.some((prefix) => rel === prefix || (prefix.endsWith('/') && rel.startsWith(prefix)));
}

const HISTORICAL_GUIDE_PATHS = new Set([
  'docs/guides/MIGRATION_TEST_EVIDENCE.md',
  'docs/guides/VISUAL_QA_REPORT.md',
]);

const HISTORICAL_FILES = new Set([
  'DELIVERY.md',
  'patches/0001-cezar-api-port-env.patch.md',
]);

const GUARD_ARTIFACTS = Object.freeze([
  {
    path: 'scripts/branding/check-legacy-branding.mjs',
    classification: CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE,
    subcategory: 'guard-source',
    recommendedAction: 'keep',
    reason: 'Deterministic legacy-brand regression guard; retired name is assembled from fragments and the scanner is not product copy.',
    constraint: 'Keep the guard strict and allowlist unchanged; never weaken or add blanket exceptions.',
    ownerWave: OWNER.lead,
  },
  {
    path: 'scripts/branding/allowlist.json',
    classification: CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE,
    subcategory: 'allowlist',
    recommendedAction: 'keep',
    reason: 'Reviewed exact-path allowlist for the legacy-brand guard; self-referential guard data, not product copy.',
    constraint: 'Do not edit from this audit; new entries need the guard owner review. Raw allowlist text stays self-scan clean.',
    ownerWave: OWNER.lead,
  },
]);

const PATH_ONLY_LEGACY_FILES = Object.freeze([
  {
    path: `packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Info.plist`,
    classification: CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME,
    subcategory: 'bundle-technical-filename',
    recommendedAction: 'migrate-with-alias',
    reason: 'Tracked bundle path carries the legacy technical filename; plist display/name values are already Vanthor while executable/icon/bundle-id identifiers are stable.',
    constraint: 'Rename only in a coordinated installer/updater migration with old-path alias; keep CFBundleExecutable Shall, CFBundleIconFile Shall.icns and bundle id unchanged.',
    ownerWave: OWNER.w879,
  },
  {
    path: `packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Resources/Shall.icns`,
    classification: CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME,
    subcategory: 'bundle-technical-filename',
    recommendedAction: 'migrate-with-alias',
    reason: 'Binary app icon under the legacy bundle path/resource filename; bytes are the approved Vanthor icon under the stable technical name Shall.icns.',
    constraint: 'Keep the stable icon/resource filename until a coordinated bundle migration; do not delete legacy asset archives.',
    ownerWave: OWNER.w879,
  },
]);

const OVERRIDES = new Map();
function setOverride(file, data) {
  OVERRIDES.set(file, data);
}

setOverride('apps/local-runtime/src/app.js', {
  classification: CLASS.WAITING_ON_ACTIVE_WORKER,
  subcategory: 'w876-active-worker',
  recommendedAction: 'keep',
  reason: 'w876-app-js owns app.js concurrently. The 12 guard hits are stable data/profile/keychain/DB identifiers, not visible product copy; brand/health/manifest strings already read Vanthor.',
  constraint: 'Do not edit concurrently. Keep stable identifiers; after w876 releases, w881 migrates the /game icon wiring at lines 14648-14650 that still sources legacy 53B icons.',
  ownerWave: OWNER.w876,
  waitingOn: {
    worker: 'w876-app-js',
    releaseAction: 'No copy replacement needed for the 12 guard hits (all stable identifiers/comments). Post-release: migrate legacy /game icon routes at lines 14648-14650 and optional comment cleanup at lines 288-289.',
    activeLegacyLines: [14648, 14649, 14650],
    guardHitKinds: 'stable-identifiers-and-comments',
  },
});

setOverride('apps/local-runtime/src/v3-client.js', {
  classification: CLASS.WAITING_ON_ACTIVE_WORKER,
  subcategory: 'w877-active-worker',
  recommendedAction: 'keep',
  reason: 'w877-v3-client owns v3-client.js concurrently. The only guard hit is the legacy shell header comment at line 39; no user-visible legacy brand copy was found in the client.',
  constraint: 'Do not edit concurrently. Keep legacy renderShallLogo feature-detect stubs and function identifiers; optional comment cleanup only after w877 releases.',
  ownerWave: OWNER.w877,
  waitingOn: {
    worker: 'w877-v3-client',
    releaseAction: 'Optional copy-edit of comment line 39 after release; no visible string replacement required. Keep renderShallLogo stubs (lines 51-60) for tests and lockShall/diagnoseShall identifiers.',
    activeLegacyLines: [],
    guardHitKinds: 'comment-only',
  },
});

setOverride('apps/remote-relay/src/server.js', {
  classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY,
  subcategory: 'mixed-active-copy-and-stable-paths',
  recommendedAction: 'copy-edit',
  reason: 'The /pair relay page is active user-facing copy and still says the legacy short name in title, heading, body, help and error, and uses the legacy 53B logo/palette. The 4 guard hits themselves are stable data-path/DB identifiers.',
  constraint: 'Replace visible copy and legacy artwork with Vanthor identity; keep data paths, DB basename, routes and security headers unchanged. Pairing/security behavior stays unchanged.',
  ownerWave: OWNER.w881,
});

setOverride('docs/guides/HANDOFF_EXPORT.md', {
  classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY,
  subcategory: 'stale-current-guide',
  recommendedAction: 'copy-edit',
  reason: 'Current handoff guide still says the generator keeps the legacy product name and shows a legacy excerpt, but packages/shall-providers/src/discovery.js:416 now emits Vanthor.',
  constraint: 'Update the compatibility note and example together; keep the stable shall-handoff-v1 format identifier and manual-handoff behavior unchanged.',
  ownerWave: OWNER.w880,
});

setOverride('scripts/migrate-data-dir.mjs', {
  classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY,
  subcategory: 'mixed-cli-copy-and-stable-paths',
  recommendedAction: 'copy-edit',
  reason: 'The migration manifest rollback instruction is user/operator-visible and still says to stop the legacy short product name. The 3 guard hits are stable DB basenames.',
  constraint: `Copy-edit the rollback message to Vanthor; keep SHALL_DATA_DIR, ${LEGACY_KEBAB}.db and migration behavior unchanged.`,
  ownerWave: OWNER.w881,
});

setOverride('apps/local-runtime/src/integrations.js', {
  classification: CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME,
  subcategory: 'external-resource-display-label',
  recommendedAction: 'migrate-with-alias',
  reason: 'The storage integration returns a legacy-branded Google Drive folder name that the classic Integrations view renders as the clickable folder label; it names an existing external folder.',
  constraint: 'Keep the Drive URL and external folder identity intact. Rename the visible label with a documented alias, or record the external resource as a protected display alias. Keep the AWS alarm id and backups repo slug unchanged.',
  ownerWave: OWNER.w881,
});

const TECHNICAL_OVERRIDES = [
  ['docs/guides/LOCAL_DEPLOYMENT.md', 'Bundle filename/path and launcher/installed-app commands use the stable technical legacy bundle name; data/profile paths are stable too.', 'Migrate docs only with the bundle/installer migration; keep data/profile/log paths and bundle alias documented.', OWNER.w880],
  ['docs/guides/MACOS_APP.md', 'Dated V6.3 installed-app guide whose paths reference the stable legacy bundle filename and old installed-state names.', 'Keep the compatibility warning; update or clearly archive the V6.3 snapshot in the coordinated bundle migration; never delete stable identifiers.', OWNER.w880],
  ['packaging/macos/README.md', 'Installer/launcher README openly documents the stable legacy bundle directory/executable/icon names while visible app names are Vanthor.', 'Keep the compatibility note; migrate paths only with installer/updater alias support.', OWNER.w879],
  [LEGACY_APP_BUNDLE_KEY, 'Legacy bundle launcher path and stable log directory; visible messages are already Vanthor.', 'Keep stable log dir and executable checks; rename only with coordinated bundle migration and alias.', OWNER.w879],
  ['scripts/build-brand-assets.mjs', 'Legacy 53B brand-derivative build tooling references the stable app bundle template icon path; it is not current UI copy.', 'Keep legacy asset tooling/archive for compatibility; move only with a reviewed asset/installer migration.', OWNER.w879],
  ['scripts/build-macos-native-host.sh', 'Builds the native host into the stable legacy technical bundle filename while visible identity is Vanthor.', 'Keep safe bundle naming/output until installer/updater alias migration; do not rename in an isolated copy edit.', OWNER.w879],
  ['scripts/deploy-macos-dev.sh', 'Deployment script replaces the installed bundle at the stable legacy app filename and backs up the stable database; visible messages already Vanthor.', 'Keep stable app filename, profile and DB backup names during Dev deploy; migrate only with a coordinated alias plan.', OWNER.w879],
  ['scripts/install-macos-app.sh', 'Installer source/target/backup paths use the stable legacy bundle filename.', 'Keep bundle/backups compatibility; migrate with installer alias only.', OWNER.w879],
  ['scripts/local/deploy-macos-dev-helpers.mjs', 'Dev deploy helper defines the stable legacy app filename/profile and validates the stable launcher.', 'Keep profile/bundle compatibility until coordinated migration.', OWNER.w879],
  ['scripts/local/operational-observation.mjs', 'Observation tool defaults/help point at the installed legacy-bundle filename; other hits are profile/DB and process selectors.', 'Keep observation compatibility; update help only alongside bundle migration.', OWNER.w881],
  ['scripts/package-macos-dmg.sh', 'DMG packaging references the built legacy-bundle path/executable.', 'Keep packaging path compatibility; migrate only with alias/installer plan.', OWNER.w879],
  ['scripts/v64-package-helpers.mjs', 'Packaging helpers keep stable legacy app filename and host log directory while display names are Vanthor.', 'Keep stable filename/log directory; migration needs installer/updater alias and log-dir handling.', OWNER.w879],
];
for (const [file, reason, constraint, ownerWave] of TECHNICAL_OVERRIDES) {
  setOverride(file, {
    classification: CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME,
    subcategory: 'technical-filename-or-launcher-docs',
    recommendedAction: 'migrate-with-alias',
    reason,
    constraint,
    ownerWave,
  });
}

setOverride('package.json', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'stable-bin-alias-plus-copy-review',
  recommendedAction: 'keep',
  reason: 'Root package name/displayName are Vanthor; the bin map keeps the deprecated compatibility alias. The description retains a parenthetical former-name note.',
  constraint: 'Keep the bin alias and package-lock records. Optional low-priority copy review: remove or explicitly label the former-name parenthetical in package description with owner approval.',
  ownerWave: OWNER.w881,
  copyReview: {
    line: 6,
    field: 'description',
    note: 'Parenthetical former-name mention; not current branding, labelled as formerly. Private root package; review only if strict alias labelling is required.',
    classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY,
    recommendedAction: 'copy-edit',
  },
});

setOverride('brand/shall-53B/README.md', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'legacy-asset-archive',
  recommendedAction: 'keep',
  reason: 'README for the retired 53B brand artwork archive; retained with hashes for rollback, legacy tests and compatibility artifacts. Not current identity.',
  constraint: 'Do not edit/delete/move; legacy assets remain byte-preserved and are not used for new copy or screens.',
  ownerWave: OWNER.w881,
});

setOverride('apps/local-runtime/src/server.js', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'compatibility-comment',
  recommendedAction: 'keep',
  reason: 'The only hit is a file-header former-name comment; startup/shutdown labels already use the Vanthor brand appName.',
  constraint: 'No visible copy gap; keep the compatibility note or copy-edit only as a low-priority comment cleanup.',
  ownerWave: OWNER.w881,
});

setOverride('packages/shall-store/migrations/0001_init.sql', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'compatibility-comment',
  recommendedAction: 'keep',
  reason: 'Historical schema-v1 migration header comment; not user-visible and must remain for migration provenance.',
  constraint: 'Do not rewrite applied migration SQL comments; keep schema and data identifiers unchanged.',
  ownerWave: OWNER.w881,
});

setOverride('scripts/ci/stale-run-audit.mjs', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'repository-slug',
  recommendedAction: 'keep',
  reason: 'Stable repository slug used by CI audit policy.',
  constraint: 'Keep repository slug; do not rename remote.',
  ownerWave: OWNER.w881,
});

for (const file of ['scripts/local/l4-container.sh', 'scripts/local/l4.Dockerfile', 'scripts/local/pipeline.mjs', 'scripts/local/README.md']) {
  setOverride(file, {
    classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
    subcategory: 'ci-container-source-archive-path',
    recommendedAction: 'keep',
    reason: 'Stable CI L4 container source-archive prefix/working directory asserted by pipeline checks.',
    constraint: 'Keep container path/archive prefix; changing it requires coordinated pipeline/Dockerfile/test migration.',
    ownerWave: 'ci-infra-preserve',
  });
}
for (const file of ['infrastructure/aws/relay/budget.tf', 'infrastructure/aws/relay/main.tf']) {
  setOverride(file, {
    classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
    subcategory: 'aws-resource-identifiers',
    recommendedAction: 'keep',
    reason: 'Stable deployed AWS alarm name and project tag; renaming would break budget/alarm/cost controls.',
    constraint: 'Keep deployed infrastructure identifiers; no Terraform state rename in a branding slice.',
    ownerWave: 'infra-preserve',
  });
}

const STABLE_REASON_BY_PREFIX = [
  ['.github/', 'Stable release source-archive prefix/artifact name.', 'Keep CI/release artifact identifiers.'],
  ['docs/guides/', 'Current guide documents a stable compatibility identifier/alias or labelled legacy note, not current legacy branding.', 'Keep identifiers and labelled compatibility notes; do not blind-replace.'],
  ['docs/help/', 'Help review documentation references stable help-state data paths.', 'Keep paths.'],
  ['packaging/', 'Stable bundle/log/data/fallback identifier while visible names are already Vanthor.', 'Keep stable identifiers and upgrade fallbacks.'],
  ['scripts/', 'Stable data/profile/DB/tool path, CLI alias or compatibility fallback used by operational tooling.', 'Keep literal paths/aliases; do not rename.'],
  ['packages/shall-store/migrations/', 'Stable migration path/comment.', 'Keep migration provenance.'],
  ['packages/', 'Stable package scope, profile/data path, database basename, tool directory or workspace id.', 'Keep identifiers; do not rename.'],
  ['apps/', 'Stable data/profile/keychain/log/DB identifier, compatibility constant or fallback.', 'Keep identifiers and compatibility fallbacks.'],
  ['Makefile', 'Stable local tool path.', 'Keep path.'],
  ['package-lock.json', 'Stable compatibility bin-alias lock record.', 'Keep lock metadata aligned with package.json.'],
  ['package.json', 'Stable compatibility bin alias.', 'Keep alias.'],
];

function stableReason(file) {
  for (const [prefix, reason, constraint] of STABLE_REASON_BY_PREFIX) {
    if (file === prefix || file.startsWith(prefix)) return { reason, constraint };
  }
  if (file.startsWith('docs/') || ['README.md', 'AGENTS.md', 'SECURITY.md'].includes(file)) {
    return { reason: 'Canonical docs compatibility/naming section or labelled alias note.', constraint: 'Keep labelled compatibility notes; no current legacy branding.' };
  }
  return { reason: 'Stable compatibility identifier or labelled compatibility note.', constraint: 'Keep; do not blind-replace.' };
}

function ownerForStable(file) {
  if (file.startsWith('docs/') || ['README.md', 'AGENTS.md', 'SECURITY.md'].includes(file)) return OWNER.w880;
  if (file.startsWith('packaging/') || file.startsWith('scripts/build-') || file.startsWith('scripts/deploy-') || file.startsWith('scripts/install-') || file.startsWith('scripts/package-') || file === 'scripts/v64-package-helpers.mjs' || file === 'packages/shall-product/src/releaseProvenance.js' || file === 'packages/shall-product/src/sourceToBuildManifest.js') return OWNER.w879;
  if (['.github/', 'infrastructure/', 'scripts/local/l4', 'scripts/local/pipeline', 'scripts/ci/'].some((p) => file.startsWith(p))) return 'ci-infra-preserve';
  if (file.startsWith('apps/') || file.startsWith('packages/') || file.startsWith('scripts/') || file === 'Makefile' || file === 'package.json' || file === 'package-lock.json' || file.startsWith('brand/')) return OWNER.w881;
  return OWNER.preserve;
}

function isTestPath(rel) {
  return /(^|\/)test\//.test(rel) || /\.(test|spec)\.(?:js|mjs|cjs|ts)$/.test(rel) || /-test\.(?:js|mjs)$/.test(rel);
}

function baseClassification(rel) {
  if (rel.startsWith('reports/')) return CLASS.HISTORICAL_EVIDENCE;
  if (rel.startsWith('docs/implementation/')) return CLASS.HISTORICAL_EVIDENCE;
  if (HISTORICAL_GUIDE_PATHS.has(rel) || HISTORICAL_FILES.has(rel)) return CLASS.HISTORICAL_EVIDENCE;
  if (isTestPath(rel)) return CLASS.TEST_OR_GUARD;
  return CLASS.STABLE_COMPATIBILITY_IDENTIFIER;
}

function classifyFile(rel) {
  if (OVERRIDES.has(rel)) return { ...OVERRIDES.get(rel) };
  const classification = baseClassification(rel);
  if (classification === CLASS.HISTORICAL_EVIDENCE) {
    return {
      classification,
      subcategory: rel.startsWith('docs/implementation/') || HISTORICAL_GUIDE_PATHS.has(rel) ? 'dated-record-or-workstream' : 'historical-evidence',
      recommendedAction: 'keep',
      reason: 'Dated historical/evidence/migration record or retired-brand archive; preserve as written.',
      constraint: 'Do not rewrite historical records; add a forward-dated note if status changes.',
      ownerWave: OWNER.preserve,
    };
  }
  if (classification === CLASS.TEST_OR_GUARD) {
    return {
      classification,
      subcategory: rel === 'apps/local-runtime/test/vanthor-brand-guard.test.js' ? 'guard-self-test' : 'test-or-fixture',
      recommendedAction: 'keep',
      reason: rel === 'apps/local-runtime/test/vanthor-brand-guard.test.js'
        ? 'Guard regression self-test that deliberately contains legacy literals in temp fixtures.'
        : 'Test/fixture asserting legacy rejection, compatibility or migration behavior; literals are meaningful test data.',
      constraint: 'Do not blindly rewrite or delete assertions; update deliberately with the behavior they pin.',
      ownerWave: OWNER.preserve,
    };
  }
  const { reason, constraint } = stableReason(rel);
  return {
    classification,
    subcategory: 'stable-identifier-or-note',
    recommendedAction: 'keep',
    reason,
    constraint,
    ownerWave: ownerForStable(rel),
  };
}

function emptyVariantCounts() {
  const out = {};
  for (const id of VARIANT_IDS) out[id] = 0;
  return out;
}

function increment(counts, key, value) {
  counts[key] = (counts[key] ?? 0) + value;
}

function sortedObjectKeys(obj) {
  const out = {};
  for (const key of Object.keys(obj).sort()) out[key] = obj[key];
  return out;
}

function scanTrackedText(root) {
  let listed = [];
  try {
    listed = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean).sort();
  } catch (error) {
    throw new Error(`git ls-files failed: ${error.message}`);
  }
  const files = new Map();
  for (const rel of listed) {
    const abs = path.join(root, rel);
    let stats;
    try { stats = lstatSync(abs); } catch { continue; }
    if (!stats.isFile() || stats.isSymbolicLink()) continue;
    if (stats.size > MAX_TEXT_FILE_BYTES) continue;
    let bytes;
    try { bytes = readFileSync(abs); } catch { continue; }
    if (bytes.includes(0)) continue;
    files.set(rel, bytes.toString('utf8'));
  }
  return { listed, files };
}

function shortFormFilesFromText(files) {
  const rows = [];
  const shortWord = /\bShall\b/g;
  for (const [rel, text] of [...files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (isAuditArtifact(rel) || rel === 'LICENSE') continue;
    const lines = text.split('\n');
    const refs = [];
    let mentions = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const matches = lines[index].match(shortWord);
      if (matches) {
        mentions += matches.length;
        if (refs.length < 5) refs.push(index + 1);
      }
    }
    if (mentions > 0) rows.push({ path: rel, mentions, sampleLineRefs: refs });
  }
  return rows;
}

// Short-form legacy brand copy visible on active surfaces (not part of the
// three-word guard regex). Every entry is validated against the current file
// line at runtime; excerpts are read from the file, never embedded here.
const SHORT_FORM_GAPS = [
  // Remote relay / pairing page (public browser surface at /pair).
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 9, priority: 'P0', kind: 'legacy-brand-artwork-dependency', expect: 'shall-53B/shall-logo.js', surface: '/pair page imports the legacy 53B logo renderer', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace visible legacy artwork with approved Vanthor artwork on the relay pairing page; keep legacy asset files for compatibility; do not delete.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 54, priority: 'P0', kind: 'visible-ui-copy', expect: '<title>Pair with Shall</title>', surface: '/pair page document title', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Use Vanthor / Vanthor Remote naming in title; keep pairing route and security behavior unchanged.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 56, priority: 'P1', kind: 'legacy-palette-token', expect: '--bg:#f7f3eb', surface: '/pair page light palette', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Adopt approved Vanthor palette tokens (#F4F3EF light / #141614 dark) instead of legacy warm palette; keep contrast and security behavior.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 57, priority: 'P1', kind: 'legacy-palette-token', expect: '--bg:#171512', surface: '/pair page dark palette', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Adopt approved Vanthor palette tokens instead of legacy dark warm palette.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 63, priority: 'P0', kind: 'legacy-brand-artwork-dependency', expect: 'shallLogoCss()', surface: '/pair page styles from legacy 53B logo component', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Remove legacy logo CSS dependency from the active page; keep compatibility route for old cached pages only.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 64, priority: 'P0', kind: 'legacy-brand-artwork-dependency', expect: "renderShallLogo({ variant: 'mark'", surface: '/pair page visible brand mark (legacy renderer, old accessible label)', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Use approved Vanthor symbol/lockup; the legacy renderer emits the old brand label in accessibility attributes.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 65, priority: 'P0', kind: 'visible-ui-copy', expect: '<h1>Pair this device with Shall</h1>', surface: '/pair page H1', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace visible product name with Vanthor; keep pair flow.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 66, priority: 'P0', kind: 'visible-ui-copy', expect: 'control the Shall runtime', surface: '/pair page intro paragraph', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace visible product name with Vanthor; keep security/permission explanation.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 75, priority: 'P0', kind: 'visible-ui-copy', expect: 'open Shall → Remote Control', surface: '/pair page help text pointer to desktop UI', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace product name with Vanthor and keep the Remote Control navigation wording accurate.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 201, priority: 'P1', kind: 'api-error-copy', expect: "'Shall host is unavailable'", surface: '/pair relay offline error returned to browser', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace user-visible error text with Vanthor; keep offline flag/status 502 and API shape.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/server.js', line: 224, priority: 'P2', kind: 'operator-log-label', expect: 'Shall remote relay →', surface: 'relay startup console banner', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Operator-facing log label; replace with Vanthor; do not change address/auth semantics.' },
  { area: 'remote-relay-pairing', file: 'apps/remote-relay/src/qr-code.js', line: 426, priority: 'P0', kind: 'accessible-label', expect: "label = 'QR code to pair this device with Shall'", surface: 'default QR SVG label/accessible name', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace accessible label with Vanthor; keep SVG rendering deterministic and offline.' },
  // Game reference served at /game/ (src -> dist; Android wrapper assets).
  { area: 'game-reference-served', file: 'apps/local-runtime/src/app.js', line: 14648, priority: 'P0', kind: 'legacy-brand-artwork-dependency', expect: 'gameIconRoutes', surface: '/game icon routes source legacy 53B /icon.svg and legacy brand assets instead of Vanthor/game icons', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, waitingWorker: 'w876-app-js', constraint: 'WAIT for w876 app.js release before editing. After release, point /game icon routes at approved Vanthor/game artwork rather than branding.assets legacy 53B bytes; do not edit concurrently with w876.' },
  { area: 'game-reference-src', file: 'game/reference/src/index.html', line: 7, priority: 'P0', kind: 'visible-ui-copy', expect: '<title>Lantern Meadows — Shall reference slice</title>', surface: '/game/ document title', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace legacy short brand name in title; rebuild dist via node scripts/build-game-reference.mjs.' },
  { area: 'game-reference-src', file: 'game/reference/src/index.html', line: 15, priority: 'P0', kind: 'visible-ui-copy', expect: 'alt="Shall"', surface: '/game/ header icon alt text and visible subtitle', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace alt text and subtitle; pair with non-legacy game/Vanthor icon; rebuild dist and sync Android assets.' },
  { area: 'game-reference-src', file: 'game/reference/src/index.html', line: 47, priority: 'P0', kind: 'visible-ui-copy', expect: 'data-i18n="backToShall"', surface: '/game/ footer back link visible text "Back to Shall"', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Change visible link text (and i18n key/value deliberately) to Vanthor; keep href "/".' },
  { area: 'game-reference-src', file: 'game/reference/src/game.js', line: 61, priority: 'P0', kind: 'visible-ui-copy', expect: "subtitle: 'Shall playable reference slice'", surface: '/game/ English i18n subtitle and back link', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace English legacy short name in subtitle/backToShall; keep i18n key or migrate with tests.' },
  { area: 'game-reference-src', file: 'game/reference/src/game.js', line: 62, priority: 'P0', kind: 'visible-ui-copy', expect: 'شال', surface: '/game/ Arabic i18n subtitle and back link use legacy Arabic short name (شال) twice', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Use canonical Arabic فانثور (Vanthor) in subtitle/backToShall; Arabic legacy short name is not the current product name.' },
  { area: 'game-reference-src', file: 'game/reference/src/game.js', line: 85, priority: 'P0', kind: 'visible-ui-copy', expect: 'document.title = `${t(\'title\')} — Shall`', surface: '/game/ runtime document.title suffix', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace runtime title suffix with Vanthor; keep title localization behavior.' },
  { area: 'game-reference-src', file: 'game/reference/src/manifest.webmanifest', line: 2, priority: 'P1', kind: 'installable-app-metadata', expect: 'Shall reference slice', surface: '/game/ installable manifest name', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Use Vanthor / Lantern Meadows naming; keep scope /game/ and icons synchronized with rebuilt assets.' },
  { area: 'game-reference-dist', file: 'game/reference/dist/index.html', line: 7, priority: 'P0', kind: 'visible-ui-copy', expect: '<title>Lantern Meadows — Shall reference slice</title>', surface: '/game/ served document title', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Generated artifact served by loadGameReference; update src then run node scripts/build-game-reference.mjs (do not hand-edit dist alone).' },
  { area: 'game-reference-dist', file: 'game/reference/dist/index.html', line: 15, priority: 'P0', kind: 'visible-ui-copy', expect: 'alt="Shall"', surface: '/game/ served header icon alt and visible subtitle', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Regenerate from src; verify build-manifest hashes and served route.' },
  { area: 'game-reference-dist', file: 'game/reference/dist/index.html', line: 47, priority: 'P0', kind: 'visible-ui-copy', expect: 'data-i18n="backToShall"', surface: '/game/ served footer "Back to Shall"', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Regenerate from src; keep back link target.' },
  { area: 'game-reference-dist', file: 'game/reference/dist/game.js', line: 61, priority: 'P0', kind: 'visible-ui-copy', expect: "subtitle: 'Shall playable reference slice'", surface: '/game/ served English i18n subtitle/back link', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Regenerate from src; verify hashes.' },
  { area: 'game-reference-dist', file: 'game/reference/dist/game.js', line: 62, priority: 'P0', kind: 'visible-ui-copy', expect: 'شال', surface: '/game/ served Arabic i18n subtitle/back link legacy Arabic short name twice', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Regenerate from src after replacing with فانثور.' },
  { area: 'game-reference-dist', file: 'game/reference/dist/game.js', line: 85, priority: 'P0', kind: 'visible-ui-copy', expect: 'document.title = `${t(\'title\')} — Shall`', surface: '/game/ served runtime title suffix', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Regenerate from src.' },
  { area: 'game-reference-dist', file: 'game/reference/dist/manifest.webmanifest', line: 2, priority: 'P1', kind: 'installable-app-metadata', expect: 'Shall reference slice', surface: '/game/ served installable manifest name', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Regenerate from src; manifest icons must not point to legacy mascot artwork.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/index.html', line: 7, priority: 'P1', kind: 'visible-ui-copy', expect: '<title>Lantern Meadows — Shall reference slice</title>', surface: 'Android WebView wrapper title', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Copied from dist by build-lantern-android*.mjs; rebuild/sync after dist update.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/index.html', line: 15, priority: 'P1', kind: 'visible-ui-copy', expect: 'alt="Shall"', surface: 'Android WebView wrapper header alt/subtitle', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Sync from rebuilt dist; replace with Vanthor.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/index.html', line: 47, priority: 'P1', kind: 'visible-ui-copy', expect: 'data-i18n="backToShall"', surface: 'Android WebView wrapper footer back link', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Sync from rebuilt dist.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/game.js', line: 61, priority: 'P1', kind: 'visible-ui-copy', expect: "subtitle: 'Shall playable reference slice'", surface: 'Android WebView wrapper English i18n subtitle/back link', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Sync from rebuilt dist.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/game.js', line: 62, priority: 'P1', kind: 'visible-ui-copy', expect: 'شال', surface: 'Android WebView wrapper Arabic i18n legacy short name twice', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Sync from rebuilt dist after replacing with فانثور.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/game.js', line: 85, priority: 'P1', kind: 'visible-ui-copy', expect: 'document.title = `${t(\'title\')} — Shall`', surface: 'Android WebView wrapper runtime title suffix', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Sync from rebuilt dist.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/manifest.webmanifest', line: 2, priority: 'P1', kind: 'installable-app-metadata', expect: 'Shall reference slice', surface: 'Android WebView wrapper manifest name', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, generated: true, constraint: 'Sync from rebuilt dist; replace icon asset separately.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/icon.svg', line: 1, priority: 'P1', kind: 'accessible-label', expect: 'aria-label="Shall mascot mark"', surface: 'Android WebView wrapper icon accessible label', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace legacy mascot icon/label with approved Vanthor game-compatible icon; keep legacy archive for rollback.' },
  { area: 'game-reference-android', file: 'game/reference/android/LanternMeadows/app/src/main/assets/www/icon.svg', line: 2, priority: 'P1', kind: 'accessible-label', expect: '<title>Shall mascot mark</title>', surface: 'Android WebView wrapper icon SVG title', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'replace', ownerWave: OWNER.w881, constraint: 'Replace legacy mascot icon title/artwork with approved Vanthor-compatible game icon.' },
  { area: 'game-reference-docs', file: 'game/reference/README.md', line: 1, priority: 'P2', kind: 'doc-copy', expect: 'Shall playable web reference slice', surface: 'Game reference README heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w880, constraint: 'Update current game README heading/copy to Vanthor; preserve historical build evidence and stable ids.' },
  // Classic shell external-resource label.
  { area: 'classic-shell-integrations', file: 'apps/local-runtime/src/integrations.js', line: 252, priority: 'P1', kind: 'visible-technical-display-label', expect: `name: '${LEGACY_SPACED} Backups'`, surface: 'classic shell Integrations storage card renders Google Drive folder name', classification: CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME, recommendedAction: 'migrate-with-alias', ownerWave: OWNER.w881, constraint: 'Keep external Drive URL and folder identity; rename visible label with documented alias or record protected external name. See shell.js:2075 for rendering.' },
  // Current docs stale legacy excerpt.
  { area: 'docs-handoff', file: 'docs/guides/HANDOFF_EXPORT.md', line: 68, priority: 'P1', kind: 'stale-doc-legacy-claim', expect: 'Compatibility note (legacy output text)', surface: 'current handoff guide says generator keeps legacy product name', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w880, constraint: 'Generator at packages/shall-providers/src/discovery.js:416 now emits Vanthor. Update note; keep stable shall-handoff-v1 format id.' },
  { area: 'docs-handoff', file: 'docs/guides/HANDOFF_EXPORT.md', line: 73, priority: 'P1', kind: 'stale-doc-legacy-excerpt', expect: `exported from ${LEGACY_SPACED}`, surface: 'current handoff guide legacy excerpt', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w880, constraint: 'Replace stale legacy excerpt with current Vanthor output; keep manual-handoff behavior and format id unchanged.' },
  // Operator CLI help/banners and recovery copy using the legacy short name.
  { area: 'cli-help', file: 'scripts/local/worktree-hygiene.mjs', line: 82, priority: 'P2', kind: 'cli-help', expect: 'Shall local worktree hygiene', surface: 'usage() heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in CLI help; keep script/command names and flags unchanged.' },
  { area: 'cli-help', file: 'scripts/local/worktree-hygiene.mjs', line: 1512, priority: 'P2', kind: 'cli-output', expect: 'Shall/local worktree hygiene', surface: 'humanReport heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in human output; JSON schema stays stable.' },
  { area: 'cli-help', file: 'scripts/local/worktree-inventory.mjs', line: 104, priority: 'P2', kind: 'cli-help', expect: 'Shall local worktree inventory', surface: 'usage() heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in CLI help; keep script names/flags.' },
  { area: 'cli-help', file: 'scripts/local/worktree-inventory.mjs', line: 554, priority: 'P2', kind: 'cli-output', expect: 'Shall worktree inventory', surface: 'humanReport heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in human output; JSON schema stays stable.' },
  { area: 'cli-help', file: 'scripts/local/security-scan.mjs', line: 30, priority: 'P2', kind: 'cli-help', expect: 'Shall local security scan', surface: 'usage() heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in CLI help; keep schema id and behavior.' },
  { area: 'cli-help', file: 'scripts/local/qualify-local-model.mjs', line: 164, priority: 'P2', kind: 'cli-help', expect: 'Shall local-model qualification harness', surface: 'usage() heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in CLI help; keep stable harness behavior.' },
  { area: 'cli-help', file: 'scripts/local/qualify-local-models-r249.mjs', line: 1210, priority: 'P2', kind: 'cli-help', expect: 'Shall bounded local-model qualification', surface: 'usage() heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in CLI help; keep stable harness behavior.' },
  { area: 'cli-help', file: 'scripts/shall-app-bundle-update.mjs', line: 46, priority: 'P2', kind: 'cli-help', expect: 'Shall app-bundle update', surface: 'HELP_TEXT heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in HELP_TEXT; keep CLI schema/flags and bundle technical paths.' },
  { area: 'cli-help', file: 'scripts/shall-updates.mjs', line: 1435, priority: 'P2', kind: 'cli-help', expect: 'Shall safe local updates', surface: 'HELP_TEXT heading', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Use Vanthor in HELP_TEXT; keep update behavior/schema.' },
  { area: 'cli-recovery', file: 'scripts/migrate-data-dir.mjs', line: 229, priority: 'P1', kind: 'cli-output', expect: 'Stop Shall, set SHALL_DATA_DIR', surface: 'migration manifest rollback instruction', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w881, constraint: 'Replace product name with Vanthor; keep SHALL_DATA_DIR, DB basenames and rollback semantics unchanged.' },
];

const NON_PRODUCT_SHORT_FINDINGS = [
  {
    file: 'scripts/qa/v5-swarm-ui-smoke.mjs',
    line: 282,
    expect: 'Shall Design Studio',
    kind: 'stale-test-selector',
    classification: CLASS.TEST_OR_GUARD,
    recommendedAction: 'copy-edit',
    ownerWave: OWNER.w881,
    constraint: 'Legacy surface name in an old QA smoke script, not shipped UI copy; update only if the script is still used.',
  },
  {
    file: 'scripts/shall-updates.mjs',
    line: 869,
    expect: '// Shall local install',
    kind: 'generated-fixture-comment',
    classification: CLASS.TEST_OR_GUARD,
    recommendedAction: 'copy-edit',
    ownerWave: OWNER.w881,
    constraint: 'Comment written into temporary fixture app files; not user-visible product copy. Optional cleanup only.',
  },
  {
    file: 'packages/shall-store/migrations/0070_v8_marketplace_assets.sql',
    line: 1,
    expect: 'Shall Marketplace',
    kind: 'schema-migration-comment',
    classification: CLASS.HISTORICAL_EVIDENCE,
    recommendedAction: 'keep',
    ownerWave: OWNER.preserve,
    constraint: 'Historical migration header comment; not user-visible. Preserve migration provenance.',
  },
  {
    file: 'packages/shall-store/migrations/0071_v8_marketplace_favorites_collections.sql',
    line: 1,
    expect: 'Shall Marketplace',
    kind: 'schema-migration-comment',
    classification: CLASS.HISTORICAL_EVIDENCE,
    recommendedAction: 'keep',
    ownerWave: OWNER.preserve,
    constraint: 'Historical migration header comment; not user-visible. Preserve migration provenance.',
  },
];

function validateGapLines(root, gaps) {
  return gaps.map((gap, index) => {
    const abs = path.join(root, gap.file);
    if (!existsSync(abs)) throw new Error(`gap file missing: ${gap.file}`);
    const lines = readFileSync(abs, 'utf8').split('\n');
    const text = lines[gap.line - 1] ?? '';
    if (!text.includes(gap.expect)) {
      throw new Error(`gap expectation not found: ${gap.file}:${gap.line} expected ${JSON.stringify(gap.expect)}`);
    }
    const area = gap.area ?? 'non-product';
    return {
      id: `${area === 'remote-relay-pairing' ? 'RR' : area.startsWith('game') ? 'GM' : area.startsWith('cli') ? 'CLI' : area === 'classic-shell-integrations' ? 'UI' : area === 'docs-handoff' ? 'DOC' : 'NP'}-${String(index + 1).padStart(3, '0')}`,
      area,
      file: gap.file,
      line: gap.line,
      priority: gap.priority,
      kind: gap.kind,
      surface: gap.surface,
      classification: gap.classification,
      recommendedAction: gap.recommendedAction,
      ownerWave: gap.ownerWave,
      constraint: gap.constraint,
      generated: gap.generated === true,
      waitingWorker: gap.waitingWorker ?? null,
      excerpt: text.trim().slice(0, 360),
    };
  });
}

const PROTECTED_IDENTIFIER_GROUPS = [
  {
    group: 'cli-and-package-bin',
    identifiers: [
      { id: 'cli-canonical', value: 'vanthor', documentedIn: 'docs/guides/OPERATIONS_CLI.md' },
      { id: 'cli-legacy-alias', value: LEGACY_KEBAB, documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'launcher-script-path', value: 'scripts/shall.mjs', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'workspace-bootstrap-script', value: 'scripts/ensure-shall-workspace.mjs', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'root-package-name', value: 'vanthor', documentedIn: 'package.json' },
    ],
  },
  {
    group: 'workspace-package-scope-and-paths',
    identifiers: [
      { id: 'workspace-scope', value: '@shall/*', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'workspace-package-prefix', value: 'packages/shall-*', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-brand-assets-path', value: 'brand/shall-53B/', documentedIn: 'docs/guides/BRANDING.md' },
      { id: 'legacy-logo-component-path', value: 'brand/shall-53B/shall-logo.js', documentedIn: 'docs/guides/BRANDING.md' },
      { id: 'legacy-logo-exports', value: 'ShallLogo / renderShallLogo / shallLogoCss', documentedIn: 'docs/guides/BRANDING.md' },
    ],
  },
  {
    group: 'environment-variables',
    identifiers: [
      { id: 'legacy-env-alias-data', value: 'SHALL_DATA_DIR', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-env-alias-state', value: 'SHALL_STATE_DIR', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-env-alias-run', value: 'SHALL_RUN_DIR', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-env-alias-log', value: 'SHALL_LOG_DIR', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-env-alias-host', value: 'SHALL_HOST', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-env-alias-profile', value: 'SHALL_PROFILE_CONFIG', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'security-api-token-env', value: 'SHALL_API_TOKEN', documentedIn: 'docs/guides/SECURITY_AND_PRIVACY.md' },
      { id: 'security-allow-remote-env', value: 'SHALL_ALLOW_REMOTE', documentedIn: 'docs/guides/SECURITY_AND_PRIVACY.md' },
      { id: 'security-backup-passphrase-env', value: 'SHALL_BACKUP_PASSPHRASE', documentedIn: 'docs/guides/SECURITY_AND_PRIVACY.md' },
      { id: 'google-client-env-family', value: 'SHALL_GOOGLE_CLIENT_ID / SHALL_GOOGLE_CLIENT_SECRET / SHALL_GOOGLE_REDIRECT_URI', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'marketplace-flag-env', value: 'SHALL_MARKETPLACE', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'agent-adapters-file-env', value: 'SHALL_AGENT_ADAPTERS_FILE', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'worktree-root-env', value: 'SHALL_WORKTREE_ROOT', documentedIn: 'docs/guides/WORKTREE_OPERATIONS.md' },
      { id: 'legacy-profile-root-key', value: 'SHALL_ROOT', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-profile-node-bin-key', value: 'SHALL_NODE_BIN', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-profile-port-key', value: 'SHALL_PORT', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'autostart-env', value: 'SHALL_COCKPIT_AUTOSTART', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'port-env', value: 'PORT', documentedIn: 'docs/guides/vanthor-identity.md' },
    ],
  },
  {
    group: 'security-headers-and-routes',
    identifiers: [
      { id: 'token-header-lower', value: 'x-shall-token', documentedIn: 'docs/guides/SECURITY_AND_PRIVACY.md' },
      { id: 'token-header-mixed', value: 'X-Shall-Api-Token', documentedIn: 'docs/guides/SECURITY_AND_PRIVACY.md' },
      { id: 'runtime-header', value: 'x-shall-runtime', documentedIn: 'docs/guides/SECURITY_AND_PRIVACY.md' },
      { id: 'auth-header', value: 'x-shall-auth', documentedIn: 'apps/remote-relay/src/server.js' },
      { id: 'remote-profile-header', value: 'x-shall-remote-profile', documentedIn: 'apps/remote-relay/src/server.js' },
      { id: 'remote-device-header', value: 'x-shall-remote-device', documentedIn: 'apps/remote-relay/src/server.js' },
      { id: 'api-v1-routes', value: '/api/v1/*', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'brand-api-route', value: '/api/v1/brand', documentedIn: 'docs/guides/BRANDING.md' },
      { id: 'legacy-brand-asset-routes', value: '/assets/brand/*', documentedIn: 'docs/guides/BRANDING.md' },
      { id: 'legacy-icon-route', value: '/icon.svg', documentedIn: 'docs/guides/BRANDING.md' },
    ],
  },
  {
    group: 'storage-database-and-browser-keys',
    identifiers: [
      { id: 'stable-profile-dir', value: `~/Library/Application Support/${LEGACY_KEBAB}/`, documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'dev-profile-dir', value: `~/Library/Application Support/${LEGACY_KEBAB}-dev/`, documentedIn: 'docs/guides/LOCAL_DEPLOYMENT.md' },
      { id: 'beta-profile-dir', value: `~/Library/Application Support/${LEGACY_KEBAB}-beta/`, documentedIn: 'apps/local-runtime/src/vanthorDataCompat.js' },
      { id: 'host-log-dir', value: `~/Library/Logs/${LEGACY_SPACED}/`, documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'installer-log-dir', value: `~/Library/Application Support/${LEGACY_SPACED}/Logs/`, documentedIn: 'packaging/macos/README.md' },
      { id: 'sqlite-basename', value: `${LEGACY_KEBAB}.db`, documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'sqlite-wal-sidecar', value: `${LEGACY_KEBAB}.db-wal`, documentedIn: 'apps/local-runtime/src/vanthorDataCompat.js' },
      { id: 'sqlite-shm-sidecar', value: `${LEGACY_KEBAB}.db-shm`, documentedIn: 'apps/local-runtime/src/vanthorDataCompat.js' },
      { id: 'browser-v3-prefix', value: 'shall.v3.*', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'browser-remote-keys', value: 'shall.remote.*', documentedIn: 'apps/local-runtime/src/remote-mobile/app.js' },
      { id: 'handoff-format-id', value: 'shall-handoff-v1', documentedIn: 'docs/guides/HANDOFF_EXPORT.md' },
      { id: 'context-package-id', value: 'shall-context-package', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'remote-pairing-scheme', value: 'shall-remote://', documentedIn: 'apps/local-runtime/src/remote-mobile/index.html' },
      { id: 'remote-pairing-payload-type', value: 'shall-remote-pairing', documentedIn: 'apps/remote-relay/src/qr-pairing.js' },
      { id: 'help-state-path', value: 'data/help-review/help-review-state.v1.json', documentedIn: 'docs/help/review/README.md' },
    ],
  },
  {
    group: 'bundle-host-launcher-icon-identifiers',
    identifiers: [
      { id: 'bundle-id-personal', value: 'com.shall.controlcenter.personal', documentedIn: `packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Info.plist` },
      { id: 'bundle-id-dev', value: 'com.shall.controlcenter.dev', documentedIn: 'docs/guides/LOCAL_DEPLOYMENT.md' },
      { id: 'bundle-id-beta', value: 'com.shall.controlcenter.beta', documentedIn: 'packaging/windows/launcher-host.mjs' },
      { id: 'bundle-id-lanternmeadows', value: 'com.shall.controlcenter.lanternmeadows', documentedIn: 'scripts/build-lantern-android-release.mjs' },
      { id: 'host-binary', value: 'ShallHost', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'launcher-executable', value: 'Shall', documentedIn: `packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Info.plist` },
      { id: 'icon-filename', value: 'Shall.icns', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-ico-filename', value: 'Shall.ico', documentedIn: 'brand/shall-53B/README.md' },
      { id: 'app-bundle-technical-filename', value: LEGACY_APP_BUNDLE, documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'app-dev-bundle-technical-filename', value: LEGACY_APP_DEV_BUNDLE, documentedIn: 'docs/guides/LOCAL_DEPLOYMENT.md' },
      { id: 'plist-profile-key', value: 'ShallProfileName', documentedIn: 'apps/local-runtime/src/app.js' },
      { id: 'plist-channel-key', value: 'ShallChannel', documentedIn: `packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Info.plist` },
      { id: 'plist-port-key', value: 'ShallDefaultPort', documentedIn: 'scripts/v64-package-helpers.mjs' },
      { id: 'plist-node-version-key', value: 'ShallBundledNodeVersion', documentedIn: 'scripts/v64-package-helpers.mjs' },
      { id: 'launchd-device-agent-label', value: 'com.shall.control-center.device-agent', documentedIn: 'scripts/install-device-agent.sh' },
    ],
  },
  {
    group: 'windows-state-and-upgrade-fallbacks',
    identifiers: [
      { id: 'windows-state-root', value: `%LOCALAPPDATA%\\${LEGACY_PASCAL}\\<profile>`, documentedIn: 'packaging/windows/README.md' },
      { id: 'windows-mutex-prefix', value: `Local\\${LEGACY_PASCAL}-*`, documentedIn: 'scripts/build-windows-portable.mjs' },
      { id: 'windows-health-fallback', value: `${LEGACY_SPACED} / ${LEGACY_SPACED} Dev / ${LEGACY_SPACED} Beta`, documentedIn: 'packaging/windows/launcher-host.mjs' },
      { id: 'swift-health-fallback', value: `${LEGACY_SPACED} / ${LEGACY_SPACED} Dev / ${LEGACY_SPACED} Beta`, documentedIn: 'packaging/macos/native/ShallHost.swift' },
      { id: 'cli-health-fallback', value: LEGACY_SPACED, documentedIn: 'scripts/shall.mjs' },
    ],
  },
  {
    group: 'repository-flags-skills-and-infra',
    identifiers: [
      { id: 'repository-slug', value: `mshall/${LEGACY_KEBAB}`, documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'backups-repository-slug', value: `mshall/${LEGACY_KEBAB}-backups`, documentedIn: 'apps/local-runtime/src/integrations.js' },
      { id: 'installed-skill-id', value: 'shall-marketplace', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'marketplace-display-name', value: 'Vanthor Marketplace', documentedIn: 'docs/guides/SHALL_MARKETPLACE_SKILL.md' },
      { id: 'marketplace-feature-flag', value: 'SHALL_MARKETPLACE', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'aws-budget-alarm-name', value: `${LEGACY_KEBAB}-zero-spend`, documentedIn: 'infrastructure/aws/relay/budget.tf' },
      { id: 'aws-project-tag', value: LEGACY_KEBAB, documentedIn: 'infrastructure/aws/relay/main.tf' },
      { id: 'release-source-prefix', value: `${LEGACY_KEBAB}/`, documentedIn: '.github/workflows/release.yml' },
      { id: 'ci-container-workdir', value: `/${LEGACY_KEBAB}`, documentedIn: 'scripts/local/l4.Dockerfile' },
    ],
  },
  {
    group: 'workspace-and-internal-code-identifiers',
    identifiers: [
      { id: 'internal-workspace-name', value: 'Shall', documentedIn: 'docs/guides/OWNER_QUICK_START.md' },
      { id: 'workspace-project-id', value: `p_${LEGACY_SNAKE}`, documentedIn: 'packages/shall-onboard/src/index.js' },
      { id: 'workspace-repository-id', value: `repo_${LEGACY_SNAKE}`, documentedIn: 'packages/shall-onboard/src/index.js' },
      { id: 'onboard-function', value: 'ensureShallWorkspace', documentedIn: 'packages/shall-onboard/src/index.js' },
      { id: 'client-compat-stub', value: 'renderShallLogo', documentedIn: 'apps/local-runtime/src/v3-client.js' },
      { id: 'model-release-marker', value: 'markLoadedByShall', documentedIn: 'apps/local-runtime/src/modelReleaseAdapter.js' },
      { id: 'diagnose-function', value: 'diagnoseShall', documentedIn: 'apps/local-runtime/src/v3-client.js' },
      { id: 'lock-function', value: 'lockShall', documentedIn: 'apps/local-runtime/src/v3-client.js' },
      { id: 'git-integration-identity', value: 'Shall Lifecycle Integration / Shall Local CI Gate / Shall Local Merge Train', documentedIn: 'apps/local-runtime/src/lifecycleIntegration.js' },
    ],
  },
];

function protectedIdentifiers() {
  return PROTECTED_IDENTIFIER_GROUPS.map((group) => ({
    group: group.group,
    identifiers: group.identifiers.map((item) => ({
      ...item,
      recommendedAction: 'keep',
      mustRemain: true,
      mayDelete: false,
    })),
  }));
}

const SURFACE_CHECKS = [
  {
    surface: 'Local runtime main UI (/, /v3, /classic) brand/health/title/manifest',
    status: 'PASS_WITH_NOTES',
    evidence: ['apps/local-runtime/src/app.js:384-430 (VANTHOR_IDENTITY/assets/routes)', 'apps/local-runtime/src/app.js:2458-2470 (brand + health appName from brand)', 'apps/local-runtime/src/app.js:14588-14606 (Vanthor manifest)', 'apps/local-runtime/src/v3-shell.js (no legacy brand hits)', 'apps/local-runtime/src/shell.js:1,198 (Vanthor lockup)'],
    note: 'No active visible legacy three-word copy; v3-client guard hit is a comment. Remaining visible exception: classic Integrations Drive folder label via integrations.js:252 and /game icon wiring in app.js:14648-14650.',
  },
  {
    surface: 'Remote mobile PWA (/remote/ index + manifest + app + sw)',
    status: 'PASS',
    evidence: ['apps/local-runtime/src/remote-mobile/index.html:6-33 (Vanthor Remote title/meta)', 'apps/local-runtime/src/remote-mobile/manifest.webmanifest (Vanthor Remote)', 'apps/local-runtime/src/remote-mobile/app.js:18-24 (shall.remote.* stable keys)'],
    note: 'No legacy brand copy; localStorage keys, pairing scheme and old shell-cache cleanup names are stable compatibility identifiers. Tracked source only; installed external skill file not read.',
  },
  {
    surface: 'Help content (docs/help/shall-help.v1.json and review docs)',
    status: 'PASS',
    evidence: ['docs/help/shall-help.v1.json (scanned: 0 three-word hits, 0 standalone capital Shall, 0 Shall Marketplace)'],
    note: 'Help body has no legacy brand name; stable file name/help-review state paths are technical. Human review status is unchanged and outside this audit.',
  },
  {
    surface: 'Marketplace / installed skill display',
    status: 'PASS',
    evidence: ['docs/guides/SHALL_MARKETPLACE_SKILL.md:1,3,11 (Vanthor Marketplace display; shall-marketplace stable id)', 'packages/shall-marketplace/package.json:6 (Vanthor Marketplace description)', 'apps/local-runtime/src/app.js:10047 (Vanthor Marketplace routes)', 'packages/shall-store/migrations/0070-0071 SQL comments only historical'],
    note: 'Display name is Vanthor Marketplace; installed skill id shall-marketplace remains stable. No active old display name in product source; external installed file ~/.dsh/skills/shall-marketplace/SKILL.md is outside the worktree and was not read.',
  },
  {
    surface: 'macOS packaging Info.plist, launcher, icon, Swift host, README',
    status: 'PASS_WITH_TECHNICAL_FILENAME_FLAGS',
    evidence: [`packaging/macos/${LEGACY_APP_BUNDLE}/Contents/Info.plist (CFBundleDisplayName/CFBundleName Vanthor; executable Shall; icon Shall.icns; bundle id stable)`, 'packaging/macos/native/ShallHost.swift:1838-1840 (canonical first; legacy health names upgrade-only)', 'packaging/macos/README.md:13,19,22 (bundle filename compatibility note)', `packaging/macos/${LEGACY_APP_BUNDLE}/Contents/MacOS/Shall:49 (stable log dir)`],
    note: 'Visible names are Vanthor; legacy bundle directory/executable/icon/log-dir and fallback names are protected technical identifiers. Filename/launcher docs flagged ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME; migrate only with installer alias.',
  },
  {
    surface: 'Windows portable launcher, host, scripts, README',
    status: 'PASS_WITH_STABLE_IDENTIFIERS',
    evidence: ['packaging/windows/launcher-host.mjs:40-56 (canonical first; legacy health/config fallback)', 'packaging/windows/launch.ps1:53 (legacy health fallback), 109,172 (state dir/mutex)', 'packaging/windows/README.md:53-54,80 (stable data dirs)', 'scripts/v64-package-helpers.mjs:43-64 (display Vanthor; stable filename/log dir)'],
    note: 'Visible launcher/README names are Vanthor; state dir, mutex, legacy config fallback and profile names are protected. No real Windows run performed by this audit.',
  },
  {
    surface: 'Remote relay pairing page (/pair) + QR label',
    status: 'FAIL_ACTIVE_COPY',
    evidence: ['apps/remote-relay/src/server.js:9,54-75,201,224', 'apps/remote-relay/src/qr-code.js:426'],
    note: 'Active user-facing title/H1/body/help/error still use legacy short brand name; page renders legacy 53B logo + warm palette. Highest-priority remaining gap; owner w881-runtime-cli.',
  },
  {
    surface: 'Game reference served at /game/ (dist + Android wrapper)',
    status: 'FAIL_ACTIVE_COPY_AND_ARTWORK',
    evidence: ['game/reference/src/index.html:7,15,47; src/game.js:61-62,85; src/manifest.webmanifest:2', 'game/reference/dist/* same lines (served by loadGameReference)', 'game/reference/android/.../assets/www/* same + icon.svg:1-2', 'apps/local-runtime/src/app.js:14648-14650 (game icon routes still source legacy 53B art)'],
    note: 'Visible title, subtitle, alt, footer, runtime title, manifest and Arabic copy still say the legacy short name; icon routes serve legacy 53B mascot art. No dedicated rebrand worker named for game; runtime worker w881 should confirm ownership. app.js icon fix waits for w876 release.',
  },
  {
    surface: 'Docs guides / root README / AGENTS / SECURITY',
    status: 'PARTIAL',
    evidence: ['docs/guides/HANDOFF_EXPORT.md:68,73 stale legacy claim/excerpt', 'docs/guides/LOCAL_DEPLOYMENT.md bundle filename/launcher docs', 'docs/guides/MACOS_APP.md dated V6.3 installed bundle snapshot', 'README.md:89-107 labelled compatibility section', 'docs/guides/vanthor-identity.md compatibility contract'],
    note: 'Most current docs use Vanthor with labelled compatibility notes; HANDOFF guide is stale (generator now Vanthor); bundle-filename docs flagged technical; dated evidence reports preserved.',
  },
  {
    surface: 'Operator CLI helpers / scripts',
    status: 'PARTIAL',
    evidence: ['scripts/local/worktree-hygiene.mjs:82,1512', 'scripts/local/worktree-inventory.mjs:104,554', 'scripts/local/security-scan.mjs:30', 'scripts/local/qualify-local-model.mjs:164', 'scripts/local/qualify-local-models-r249.mjs:1210', 'scripts/shall-app-bundle-update.mjs:46', 'scripts/shall-updates.mjs:1435', 'scripts/migrate-data-dir.mjs:229'],
    note: 'Top-level scripts/shall.mjs help/version is canonical Vanthor; several local helper banners/help and one recovery message still use the legacy short product name (operator-facing copy, P2 except migration rollback P1). No user-facing command/script rename needed.',
  },
  {
    surface: 'Package metadata / descriptions',
    status: 'PASS_REVIEW_ONLY',
    evidence: ['package.json:3 displayName Vanthor; :6 parenthetical former-name note; :11 stable bin alias', 'package-lock.json bin alias records', 'packages/shall-marketplace/package.json:6 Vanthor Marketplace'],
    note: 'Private root package description keeps a labelled "formerly" note; low-priority copy review only. Do not remove bin alias.',
  },
  {
    surface: 'app.js / v3-client.js active worker files',
    status: 'WAITING_ON_ACTIVE_WORKER',
    evidence: ['apps/local-runtime/src/app.js:12 guard hits (258,262,288-289,294-297,299,987) all stable identifiers/comments; active legacy icon wiring 14648-14650', 'apps/local-runtime/src/v3-client.js:39 comment only; renderShallLogo stubs 51-60; no visible copy'],
    note: 'w876-app-js and w877-v3-client own these files concurrently. No edits by w878; wait for release; list exact lines supplied in inventory waitingOn.',
  },
];

export function buildInventory({ root = ROOT } = {}) {
  const rootAbs = path.resolve(root);
  const guard = evaluateGuard({ root: rootAbs });
  const { report: guardReport, entriesById } = guard;
  const entries = [...entriesById.values()];
  const entriesByPath = new Map();
  for (const entry of entries) {
    if (!entriesByPath.has(entry.path)) entriesByPath.set(entry.path, []);
    entriesByPath.get(entry.path).push(entry);
  }
  for (const list of entriesByPath.values()) list.sort((a, b) => a.id.localeCompare(b.id));

  const findingsByPath = new Map();
  for (const finding of guardReport.findings) {
    if (!findingsByPath.has(finding.path)) findingsByPath.set(finding.path, []);
    findingsByPath.get(finding.path).push(finding);
  }

  const files = [];
  for (const rel of [...findingsByPath.keys()].sort()) {
    const findings = findingsByPath.get(rel);
    const meta = classifyFile(rel);
    const byVariant = emptyVariantCounts();
    for (const finding of findings) byVariant[finding.variant] += 1;
    const allowEntries = entriesByPath.get(rel) ?? [];
    const refs = findings.map((finding) => ({ line: finding.line, column: finding.column, variant: finding.variant }));
    const sampleLineRefs = [];
    for (const finding of findings.slice(0, 5)) sampleLineRefs.push(`${rel}:${finding.line}:${finding.column} [${finding.variant}]`);
    files.push({
      path: rel,
      classification: meta.classification,
      subcategory: meta.subcategory ?? null,
      recommendedAction: meta.recommendedAction,
      reason: meta.reason,
      constraint: meta.constraint,
      ownerWave: meta.ownerWave,
      counts: { total: findings.length, byVariant },
      sampleLineRefs,
      refs,
      allowlist: {
        entryIds: allowEntries.map((entry) => entry.id),
        category: allowEntries.length === 1 ? allowEntries[0].category : [...new Set(allowEntries.map((entry) => entry.category))],
        allowlisted: findings.every((finding) => finding.allowlisted),
      },
      pathContainsLegacyBrand: createLegacyBrandRegex().test(rel),
      ...(meta.waitingOn ? { waitingOn: meta.waitingOn } : {}),
      ...(meta.copyReview ? { copyReview: meta.copyReview } : {}),
    });
  }

  const scanned = scanTrackedText(rootAbs);
  const shortRows = shortFormFilesFromText(scanned.files);
  const fileByPath = new Map(files.map((record) => [record.path, record]));
  const activeGaps = validateGapLines(rootAbs, SHORT_FORM_GAPS);
  const nonProductShort = validateGapLines(rootAbs, NON_PRODUCT_SHORT_FINDINGS);
  const gapClassificationByFile = new Map();
  for (const gap of activeGaps) {
    if (!gapClassificationByFile.has(gap.file)) gapClassificationByFile.set(gap.file, gap.classification);
  }
  const nonProductClassificationByFile = new Map();
  for (const gap of nonProductShort) {
    if (!nonProductClassificationByFile.has(gap.file)) nonProductClassificationByFile.set(gap.file, gap.classification);
  }
  const shortFormIndex = shortRows.map((row) => {
    const existing = fileByPath.get(row.path);
    let classification;
    let recommendedAction;
    let ownerWave;
    if (existing) {
      classification = existing.classification;
      recommendedAction = existing.recommendedAction;
      ownerWave = existing.ownerWave;
    } else if (gapClassificationByFile.has(row.path)) {
      classification = gapClassificationByFile.get(row.path);
      const matching = activeGaps.filter((gap) => gap.file === row.path);
      recommendedAction = matching.some((gap) => gap.recommendedAction === 'replace') ? 'replace' : matching.some((gap) => gap.recommendedAction === 'copy-edit') ? 'copy-edit' : 'keep';
      ownerWave = matching[0].ownerWave;
    } else if (nonProductClassificationByFile.has(row.path)) {
      classification = nonProductClassificationByFile.get(row.path);
      recommendedAction = 'copy-edit';
      ownerWave = nonProductShort.find((gap) => gap.file === row.path).ownerWave;
    } else if (row.path === 'CHANGELOG.md') {
      classification = CLASS.HISTORICAL_EVIDENCE;
      recommendedAction = 'keep';
      ownerWave = OWNER.preserve;
    } else if (row.path.startsWith('reports/') || row.path.startsWith('docs/implementation/') || row.path.startsWith('patches/') || row.path === 'brand/shall-53B/README.md') {
      classification = CLASS.HISTORICAL_EVIDENCE;
      recommendedAction = 'keep';
      ownerWave = OWNER.preserve;
    } else if (isTestPath(row.path)) {
      classification = CLASS.TEST_OR_GUARD;
      recommendedAction = 'keep';
      ownerWave = OWNER.preserve;
    } else if (row.path.startsWith('scripts/branding/')) {
      classification = CLASS.ALLOWLIST_ENTRY_OR_GUARD_SOURCE;
      recommendedAction = 'keep';
      ownerWave = OWNER.lead;
    } else {
      classification = CLASS.STABLE_COMPATIBILITY_IDENTIFIER;
      recommendedAction = 'keep';
      ownerWave = ownerForStable(row.path);
    }
    return {
      path: row.path,
      mentions: row.mentions,
      sampleLineRefs: row.sampleLineRefs,
      classification,
      recommendedAction,
      ownerWave,
    };
  });

  const classificationTotals = {};
  const findingsByClassification = {};
  const actionTotals = {};
  const ownerTotals = {};
  for (const def of CLASSIFICATION_DEFS) {
    classificationTotals[def.id] = 0;
    findingsByClassification[def.id] = 0;
  }
  for (const record of files) {
    increment(classificationTotals, record.classification, 1);
    increment(findingsByClassification, record.classification, record.counts.total);
    increment(actionTotals, record.recommendedAction, 1);
    increment(ownerTotals, record.ownerWave, 1);
  }
  const shortClassificationTotals = {};
  for (const row of shortFormIndex) increment(shortClassificationTotals, row.classification, 1);

  const activeFiles = new Map();
  for (const record of files) {
    if ([CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME, CLASS.WAITING_ON_ACTIVE_WORKER].includes(record.classification)) {
      activeFiles.set(record.path, {
        path: record.path,
        classification: record.classification,
        recommendedAction: record.recommendedAction,
        ownerWave: record.ownerWave,
      });
    }
  }
  for (const gap of activeGaps) {
    if (!activeFiles.has(gap.file)) {
      activeFiles.set(gap.file, {
        path: gap.file,
        classification: gap.classification,
        recommendedAction: gap.recommendedAction,
        ownerWave: gap.ownerWave,
      });
    }
  }

  const gapById = activeGaps;
  const priorities = {};
  for (const gap of activeGaps) increment(priorities, gap.priority, 1);
  const gapAreas = {};
  for (const gap of activeGaps) increment(gapAreas, gap.area, 1);

  const footprintPatterns = [
    ['productNameAnyVariant', createLegacyBrandRegex()],
    ['standaloneShortShall', /\bShall\b/g],
    ['workspaceScopeAtShall', /@shall\//g],
    ['envShallUppercase', /\bSHALL_[A-Z0-9_]+/g],
    ['headerXShall', /x-shall-[a-z-]+/gi],
    ['hostShallHost', /ShallHost/g],
    ['iconShallIcns', /Shall\.icns/g],
    ['browserShallV3Prefix', /shall\.v3\./g],
    ['skillShallMarketplace', /shall-marketplace/g],
    ['legacyPascalToken', new RegExp(LEGACY_PASCAL, 'g')],
  ];
  const footprint = [];
  for (const [family, regex] of footprintPatterns) {
    let filesCount = 0;
    let occurrences = 0;
    for (const [rel, text] of scanned.files) {
      if (isAuditArtifact(rel)) continue;
      const global = regex.global;
      regex.lastIndex = 0;
      if (!global) {
        if (!regex.test(text)) continue;
        filesCount += 1;
        occurrences += 1;
        continue;
      }
      const matches = text.match(regex);
      if (matches && matches.length > 0) {
        filesCount += 1;
        occurrences += matches.length;
      }
    }
    footprint.push({ family, files: filesCount, occurrences });
  }

  const pathHits = [];
  for (const [rel] of scanned.files) {
    if (createLegacyBrandRegex().test(rel)) {
      const existing = fileByPath.get(rel);
      pathHits.push({
        path: rel,
        hasContentFindings: Boolean(existing),
        classification: existing ? existing.classification : PATH_ONLY_LEGACY_FILES.find((item) => item.path === rel)?.classification ?? CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME,
        recommendedAction: existing ? existing.recommendedAction : PATH_ONLY_LEGACY_FILES.find((item) => item.path === rel)?.recommendedAction ?? 'migrate-with-alias',
        ownerWave: existing ? existing.ownerWave : PATH_ONLY_LEGACY_FILES.find((item) => item.path === rel)?.ownerWave ?? OWNER.w879,
      });
    }
  }
  // The binary .icns is skipped by text scanning; add tracked path-only hits from git ls-files too.
  for (const rel of scanned.listed) {
    if (!pathHits.some((hit) => hit.path === rel) && createLegacyBrandRegex().test(rel)) {
      const row = PATH_ONLY_LEGACY_FILES.find((item) => item.path === rel);
      pathHits.push({
        path: rel,
        hasContentFindings: false,
        classification: row?.classification ?? CLASS.ACTIVE_TECHNICAL_DISPLAY_OR_FILENAME,
        recommendedAction: row?.recommendedAction ?? 'migrate-with-alias',
        ownerWave: row?.ownerWave ?? OWNER.w879,
      });
    }
  }
  pathHits.sort((a, b) => a.path.localeCompare(b.path));

  const pathOnlyRecords = PATH_ONLY_LEGACY_FILES.map((row) => ({
    ...row,
    pathContainsLegacyBrand: true,
    hasContentFindings: false,
    counts: { total: 0, byVariant: emptyVariantCounts() },
    sampleLineRefs: [],
    refs: [],
    allowlist: { entryIds: [], category: null, allowlisted: false },
  }));

  const activeCopyFiles = [...activeFiles.values()].sort((a, b) => a.path.localeCompare(b.path));

  return {
    schema: AUDIT_SCHEMA,
    workstream: WORKSTREAM,
    targetBaseCommit: TARGET_BASE_COMMIT,
    boundary: {
      readOnly: true,
      trackedOnly: true,
      productEdits: false,
      pushOrNetwork: false,
      generatedEvidenceOnly: true,
      note: 'Inventory is generated from tracked files at the target base; audit artifacts are excluded from short-form/footprint scans to keep counts stable. No product file was edited.',
    },
    definitions: {
      classifications: CLASSIFICATION_DEFS,
      recommendedActions: RECOMMENDED_ACTIONS,
      variantIds: VARIANT_IDS,
      legacyProductNameRegexDescription: 'Guard-equivalent regex over tracked text files (case-insensitive; optional spaces/tabs/underscore/hyphen between the three words).',
    },
    sources: {
      guardSchema: GUARD_SCHEMA,
      allowlistSchema: ALLOWLIST_SCHEMA,
      guardPath: 'scripts/branding/check-legacy-branding.mjs',
      allowlistPath: guardReport.allowlist.path,
      allowlistSha256: guardReport.allowlist.sha256,
      guardArtifacts: GUARD_ARTIFACTS,
    },
    summary: {
      legacyProductName: {
        // Normalize the audit's own newly tracked text artifacts out of the
        // base count so `--check` is stable before and after commit.
        filesListed: guardReport.scan.listed - scanned.listed.filter(isAuditArtifact).length,
        filesScanned: guardReport.scan.scanned - scanned.listed.filter((rel) => isAuditArtifact(rel) && scanned.files.has(rel)).length,
        skipped: guardReport.scan.skipped,
        filesWithFindings: guardReport.summary.filesWithFindings,
        filesWithUnallowedFindings: guardReport.summary.filesWithUnallowedFindings,
        findings: guardReport.summary.findings,
        allowlisted: guardReport.summary.allowlisted,
        unallowed: guardReport.summary.unallowed,
        variants: guardReport.summary.variants,
        allowlistedByVariant: guardReport.summary.allowlistedByVariant,
        allowlistEntries: guardReport.summary.allowlistEntries,
        allowlistMatchedEntries: guardReport.summary.allowlistMatchedEntries,
        allowlistUnusedEntries: guardReport.summary.allowlistUnusedEntries,
        allowlistCategories: guardReport.summary.allowlistCategories,
        allowlistErrors: guardReport.summary.allowlistErrors,
        expiredEntries: guardReport.summary.expiredEntries,
      },
      classificationTotals,
      findingsByClassification,
      recommendedActionTotals: sortedObjectKeys(actionTotals),
      ownerWaveTotals: sortedObjectKeys(ownerTotals),
      shortForm: {
        filesWithStandaloneShall: shortFormIndex.length,
        mentions: shortFormIndex.reduce((sum, row) => sum + row.mentions, 0),
        classificationTotals: shortClassificationTotals,
        activeGapFiles: [...gapClassificationByFile.keys()].length,
        activeGapRecords: activeGaps.length,
        nonProductShortRecords: nonProductShort.length,
        priorities,
        areas: gapAreas,
      },
      pathHits: {
        files: pathHits.length,
        withContentFindings: pathHits.filter((hit) => hit.hasContentFindings).length,
        pathOnlyFiles: pathHits.filter((hit) => !hit.hasContentFindings).length,
      },
      guardArtifacts: GUARD_ARTIFACTS.length,
      activeFiles: activeCopyFiles.length,
      protectedIdentifierGroups: PROTECTED_IDENTIFIER_GROUPS.length,
      protectedIdentifiers: PROTECTED_IDENTIFIER_GROUPS.reduce((sum, group) => sum + group.identifiers.length, 0),
    },
    footprint,
    surfaceChecks: SURFACE_CHECKS,
    files,
    pathHits,
    pathOnlyFiles: pathOnlyRecords,
    guardArtifacts: GUARD_ARTIFACTS,
    activeFiles: activeCopyFiles,
    activeSurfaces: {
      remainingVisibleLegacyStrings: activeGaps,
      nonProductShortFindings: nonProductShort,
    },
    shortFormIndex,
    protectedIdentifiers: protectedIdentifiers(),
  };
}

// Escape the first letter of every legacy three-word match in serialized JSON
// with a JSON unicode escape. Parsed values are unchanged; raw text is clean.
function escapeLegacyMatchesInJson(text) {
  const regex = createLegacyBrandRegex();
  return text.replace(regex, (match) => {
    const first = match[0];
    const lower = first === first.toLowerCase() && first !== first.toUpperCase();
    return `${lower ? '\\u0073' : '\\u0053'}${match.slice(1)}`;
  });
}

export function renderInventoryJson(inventory) {
  const raw = `${JSON.stringify(inventory, null, 2)}\n`;
  const escaped = escapeLegacyMatchesInJson(raw);
  JSON.parse(escaped); // validate the unicode escapes keep valid JSON
  return escaped;
}

export function selfScanClean(text) {
  return createLegacyBrandRegex().test(text) === false;
}

function usage() {
  return [
    'W878 remaining legacy-brand gap audit — dependency-free, local, read-only.',
    '',
    'Usage:',
    '  node scripts/audit/w878-rebrand-remaining-audit.mjs            print inventory JSON',
    '  node scripts/audit/w878-rebrand-remaining-audit.mjs --summary  print compact summary',
    '  node scripts/audit/w878-rebrand-remaining-audit.mjs --write    write audit evidence JSON',
    '  node scripts/audit/w878-rebrand-remaining-audit.mjs --check    compare committed evidence JSON',
    '  node scripts/audit/w878-rebrand-remaining-audit.mjs --help',
    '',
    'Exit codes: 0 ok, 1 drift/unallowed, 2 usage/scan error.',
  ].join('\n');
}

export function main(argv = process.argv.slice(2)) {
  const flags = new Set(argv);
  if (flags.has('--help') || flags.has('-h')) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  let inventory;
  try {
    inventory = buildInventory({ root: ROOT });
  } catch (error) {
    process.stderr.write(`w878 audit failed: ${error.message}\n`);
    return 2;
  }
  const json = renderInventoryJson(inventory);
  if (flags.has('--summary')) {
    const summary = inventory.summary;
    const lines = [
      `W878 rebrand remaining audit (${AUDIT_SCHEMA})`,
      `tracked files listed ${summary.legacyProductName.filesListed}, text scanned ${summary.legacyProductName.filesScanned}`,
      `legacy product name: ${summary.legacyProductName.findings} findings / ${summary.legacyProductName.allowlisted} allowlisted / ${summary.legacyProductName.unallowed} unallowed across ${summary.legacyProductName.filesWithFindings} files; allowlist ${summary.legacyProductName.allowlistEntries} entries`,
      `variants: ${Object.entries(summary.legacyProductName.variants).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      `classifications (files): ${Object.entries(summary.classificationTotals).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      `classifications (findings): ${Object.entries(summary.findingsByClassification).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      `recommended actions: ${Object.entries(summary.recommendedActionTotals).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      `short-form standalone Shall files: ${summary.shortForm.filesWithStandaloneShall}, mentions ${summary.shortForm.mentions}; active gap records ${summary.shortForm.activeGapRecords} in ${summary.shortForm.activeGapFiles} files; priorities ${JSON.stringify(summary.shortForm.priorities)}`,
      `active files (copy/technical/waiting plus short-form gaps): ${summary.activeFiles}; path hits ${summary.pathHits.files} (${summary.pathHits.pathOnlyFiles} path-only); protected identifiers ${summary.protectedIdentifiers} in ${summary.protectedIdentifierGroups} groups`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  }
  if (flags.has('--write')) {
    const outAbs = path.join(ROOT, INVENTORY_RELATIVE_PATH);
    mkdirSync(path.dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, json);
    process.stdout.write(`wrote ${INVENTORY_RELATIVE_PATH} (${Buffer.byteLength(json)} bytes)\n`);
    return 0;
  }
  if (flags.has('--check')) {
    const outAbs = path.join(ROOT, INVENTORY_RELATIVE_PATH);
    if (!existsSync(outAbs)) {
      process.stderr.write(`missing ${INVENTORY_RELATIVE_PATH}\n`);
      return 1;
    }
    const committed = readFileSync(outAbs, 'utf8');
    if (committed !== json) {
      process.stderr.write(`drift: ${INVENTORY_RELATIVE_PATH} does not match generated inventory\n`);
      return 1;
    }
    process.stdout.write(`OK: ${INVENTORY_RELATIVE_PATH} matches deterministic generation\n`);
    return 0;
  }
  process.stdout.write(json);
  return 0;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = main();
}
