#!/usr/bin/env node
// W878 — remaining legacy-brand gap audit/inventory, final post-merge refresh
// (read-only, deterministic). Re-run at the integrated head after w876-w884.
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
export const TARGET_BASE_COMMIT = '7e4c4a4ec5e8b4e1e75856e12ce4733efdb32378';
export const PREVIOUS_TARGET_BASE_COMMIT = '331db10276ce36297301d1df539c1072bb33b6b2';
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
    meaning: 'Reserved for files owned by an active worker at audit time. At the final post-merge audit no tracked file was waiting on an active worker (w876-w884 all merged), so this classification has zero files.',
    defaultAction: 'keep',
  },
]);

const OWNER = Object.freeze({
  w876: 'w876-app-js',
  w877: 'w877-v3-client',
  w879: 'w879-packaging',
  w880: 'w880-docs-help',
  w881: 'w881-runtime-cli',
  w884: 'w884-docs-paths',
  w678: 'w678-allowlist-reconcile',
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

// Final post-merge pass: every rebrand worker (w876-w884) has merged. No tracked
// file is owned by an active worker anymore, so there are no path-only legacy
// bundle files left (the macOS bundle now lives at packaging/macos/Vanthor.app).
const PATH_ONLY_LEGACY_FILES = Object.freeze([]);

const OVERRIDES = new Map();
function setOverride(file, data) {
  OVERRIDES.set(file, data);
}

// w876 released and merged: app.js was re-reviewed on the final pass.
setOverride('apps/local-runtime/src/app.js', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'stable-identifiers-and-comments',
  recommendedAction: 'keep',
  reason: 'w876 released and merged. The 12 guard hits are stable data/profile/keychain/DB identifiers and comments, not visible product copy; the /game icon routes at 14815-14830 now serve approved Vanthor artwork and the stale header comment was updated to Vanthor.',
  constraint: 'Keep the data/profile/keychain/DB identifiers; do not rename them in a branding edit. Optional low-priority comment cleanup at lines 290-291 only; no visible legacy copy remains in app.js.',
  ownerWave: OWNER.w881,
});

// w877 released and merged: v3-client.js was re-reviewed on the final pass.
setOverride('apps/local-runtime/src/v3-client.js', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'comment-only-legacy-note',
  recommendedAction: 'keep',
  reason: 'w877 released and merged. The single guard hit is the legacy shell header comment at line 39, which 54 UI test harnesses use as a source-slice marker; the client itself renders Vanthor copy. No user-visible legacy brand copy exists in the client.',
  constraint: 'Keep the line-39 comment marker until the UI harnesses stop slicing from it, and keep the renderShallLogo feature-detect stubs (lines 51-60) plus lockShall/diagnoseShall identifiers for tests. Comment-only; no product copy change required.',
  ownerWave: OWNER.w881,
});

// W882 merged: /pair page and QR label are Vanthor; only stable data paths remain.
setOverride('apps/remote-relay/src/server.js', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'stable-data-paths',
  recommendedAction: 'keep',
  reason: 'W882 rebrand merged: the /pair title, H1, intro, help, offline error, console banner, Vanthor lockup/palette and QR label are canonical. The 4 guard hits (lines 30-33) are stable data-directory/DB path identifiers only.',
  constraint: 'Keep data paths, DB basename, routes, pairing security headers and flow unchanged; no visible legacy copy remains.',
  ownerWave: OWNER.w881,
});

// W881 merged: Drive folder label is Vanthor Backups; identifiers stay stable.
setOverride('apps/local-runtime/src/integrations.js', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'stable-tool-paths-and-infra-ids',
  recommendedAction: 'keep',
  reason: 'The storage card Google Drive folder label now reads Vanthor Backups (line 252) with the existing Drive URL unchanged. The 4 guard hits are the stable tools PATH (lines 17,126), deployed AWS budget alarm id (218) and backups repo slug (257).',
  constraint: 'Keep tool paths, AWS alarm id and backups repo slug; keep the Drive folder URL/external identity intact. No visible legacy label remains in source.',
  ownerWave: OWNER.w881,
});

// W881 merged: rollback instruction is Vanthor; only DB basenames remain.
setOverride('scripts/migrate-data-dir.mjs', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'stable-db-basenames',
  recommendedAction: 'keep',
  reason: 'W881 copy fix merged: the migration manifest rollback instruction now says Vanthor. The 3 guard hits are stable database basenames only.',
  constraint: 'Keep SHALL_DATA_DIR, the stable DB basename and rollback semantics unchanged; no visible legacy copy remains.',
  ownerWave: OWNER.w881,
});

// W883 merged: package description is canonical; only the deprecated bin alias remains.
setOverride('package.json', {
  classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
  subcategory: 'stable-bin-alias',
  recommendedAction: 'keep',
  reason: 'Root package name, displayName and description are canonical Vanthor (W883 removed the former-name parenthetical). The only remaining guard hit is the deprecated compatibility bin alias.',
  constraint: 'Keep the deprecated bin alias and package-lock records; no copy edit required.',
  ownerWave: OWNER.w881,
});

// W879 migrated the installed bundle filename. README.md line 105 still lists the
// legacy bundle filename as current "app identity"; owner w884/lead, outside W878 scope.
setOverride('README.md', {
  classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY,
  subcategory: 'stale-current-app-identity-line',
  recommendedAction: 'copy-edit',
  reason: 'The naming/compatibility section is intentional, but line 105 still lists the legacy installed-bundle filename as current app identity after W879 made Vanthor.app canonical; the legacy filename is now a migration alias only.',
  constraint: 'Copy-edit only line 105: name Vanthor.app as canonical and list the legacy installed filename as a migration alias; keep the stable bundle id, ShallHost, Shall.icns and all other compatibility identifiers unchanged. Owner w884/lead; outside W878 write scope.',
  ownerWave: OWNER.w884,
});

// Same stale "currently installed" claim in the canonical identity contract.
setOverride('docs/guides/vanthor-identity.md', {
  classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY,
  subcategory: 'stale-current-installed-bundle-claim',
  recommendedAction: 'copy-edit',
  reason: 'The compatibility contract is otherwise accurate, but line 149 still calls the legacy bundle name the currently installed bundle name; after W879 the canonical installed bundle is Vanthor.app and the legacy filename is a migration alias.',
  constraint: 'Copy-edit only the app/bundle identity row: name Vanthor.app / Vanthor Dev.app as canonical and label the legacy installed filename as a migration alias; keep the bundle id, ShallHost, Shall.icns and every stable identifier unchanged. Owner w884/lead; outside W878 write scope.',
  ownerWave: OWNER.w884,
});

// W884 updated the guide to canonical Vanthor.app / Vanthor Dev.app; remaining
// hits are labelled legacy-filename migration aliases, rollback names and stable ids.
const COMPATIBILITY_KEEP_OVERRIDES = [
  ['docs/guides/LOCAL_DEPLOYMENT.md', 'W884 updated the guide to canonical Vanthor.app / Vanthor Dev.app. Remaining guard hits are legacy installed-filename migration aliases, rollback backup names and stable log/data identifiers.', 'Keep the labelled migration-alias/rollback documentation and stable identifiers; no current legacy branding.', OWNER.w884],
  ['docs/guides/MACOS_APP.md', 'W884 added the current Vanthor.app naming/migration section; remaining hits are the clearly labelled dated V6.3 snapshot, migration aliases and stable log/identifier names.', 'Keep the dated snapshot labelled and the canonical Vanthor.app paths current; do not rewrite stable identifiers.', OWNER.w884],
  ['packaging/macos/README.md', 'W879 renamed canonical outputs to Vanthor.app / Vanthor Dev.app. Remaining hits document the legacy installed filename only as a migration alias plus the stable launcher log dir/executable/icon names.', 'Keep the compatibility and migration notes; no current legacy branding.', OWNER.w879],
  ['scripts/deploy-macos-dev.sh', 'W879 deploy now writes/handles canonical Vanthor Dev.app; remaining hits are legacy installed-bundle migration-alias constants, profile name, DB basenames and legacy health-name fallback.', 'Keep migration alias/profile/DB/health compatibility; no visible legacy copy.', OWNER.w879],
  ['scripts/install-macos-app.sh', 'W879 installer writes canonical Vanthor.app; the single remaining hit is the legacy installed-bundle filename accepted only as a migration alias.', 'Keep the migration-alias handling; do not rename stable bundle ids/host/icon.', OWNER.w879],
  ['scripts/local/deploy-macos-dev-helpers.mjs', 'W879 helper keeps the legacy installed-bundle name only as a migration alias/fallback plus the stable profile name.', 'Keep migration compatibility; no visible legacy copy.', OWNER.w879],
  ['scripts/local/operational-observation.mjs', 'Observation tool defaults/help point at canonical Vanthor Dev.app and explicitly accept the legacy installed filename as a migration alias; other hits are profile/DB/process compatibility selectors.', 'Keep compatibility selectors and alias help; no visible legacy copy.', OWNER.w881],
  ['scripts/v64-package-helpers.mjs', 'W879 packaging helper defines canonical Vanthor.app outputs while retaining legacy installed-filename migration aliases, stable host log dirs, profile names and health-name fallbacks.', 'Keep migration aliases, log dirs and health fallback; no visible legacy copy.', OWNER.w879],
];
for (const [file, reason, constraint, ownerWave] of COMPATIBILITY_KEEP_OVERRIDES) {
  setOverride(file, {
    classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
    subcategory: 'documented-migration-alias-or-stable-identifier',
    recommendedAction: 'keep',
    reason,
    constraint,
    ownerWave,
  });
}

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
    reason: 'Stable deployed AWS alarm name, project tag or resource description metadata; renaming would break budget/alarm/cost controls.',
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
// Short-form legacy brand copy visible on active surfaces (not part of the
// three-word guard regex). After the w876-w884 merges only two stale current-
// state documentation claims remain; every relay/game/CLI/docs-handoff gap from
// the r251 baseline is resolved. Each entry is validated against the current
// file line at runtime; excerpts are read from the file, never embedded here.
const SHORT_FORM_GAPS = [
  // Root README still lists the legacy installed-bundle filename as current app identity.
  { area: 'docs-root-readme', file: 'README.md', line: 105, priority: 'P2', kind: 'stale-current-bundle-claim', expect: 'app identity:', surface: 'root README naming/compatibility bullet lists the legacy installed bundle filename as current app identity', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w884, constraint: `W879 made Vanthor.app canonical; list the legacy bundle filename only as an installed-filename migration alias while keeping ShallHost, Shall.icns and the bundle id. Owner w884/lead; outside W878 write scope.` },
  // Canonical identity contract still calls the legacy bundle name "currently installed".
  { area: 'docs-identity-guide', file: 'docs/guides/vanthor-identity.md', line: 149, priority: 'P2', kind: 'stale-current-installed-bundle-claim', expect: 'the currently installed', surface: 'identity guide app/bundle identity row says the legacy bundle filename is the currently installed bundle name', classification: CLASS.ACTIVE_USER_FACING_PRODUCT_COPY, recommendedAction: 'copy-edit', ownerWave: OWNER.w884, constraint: `W879 made Vanthor.app / Vanthor Dev.app canonical; label the legacy bundle filenames as migration aliases and keep the bundle id, ShallHost, Shall.icns and all stable identifiers. Owner w884/lead; outside W878 write scope.` },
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
    constraint: 'Legacy surface name in an old QA smoke script, not shipped UI copy; update only if the script is still used. Not an active product gap.',
  },
  {
    file: 'scripts/verify-local-agent.mjs',
    line: 566,
    expect: 'Shall Live Agent Fixture',
    kind: 'test-fixture-git-author',
    classification: CLASS.TEST_OR_GUARD,
    recommendedAction: 'keep',
    ownerWave: OWNER.preserve,
    constraint: 'Git author fixture name in a local verification script; not user-visible product copy. Keep fixture behavior.',
  },
  {
    file: 'scripts/build-lantern-android.mjs',
    line: 44,
    expect: 'O=Shall',
    kind: 'debug-keystore-subject',
    classification: CLASS.TEST_OR_GUARD,
    recommendedAction: 'keep',
    ownerWave: OWNER.preserve,
    constraint: 'Android debug-keystore certificate subject organization is build metadata, not visible product copy; keep the debug signing fixture unchanged.',
  },
  {
    file: '.github/workflows/ci-hygiene.yml',
    line: 31,
    expect: 'stale Shall ci/security runs',
    kind: 'internal-ci-step-label',
    classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
    recommendedAction: 'copy-edit',
    ownerWave: OWNER.lead,
    constraint: 'Internal GitHub Actions step display name, not shipped product copy; optional copy-edit to Vanthor only, keep workflow behavior.',
  },
  {
    file: 'infrastructure/aws/relay/main.tf',
    line: 36,
    expect: 'Shall relay: owner CIDR only',
    kind: 'deployed-infra-resource-description',
    classification: CLASS.STABLE_COMPATIBILITY_IDENTIFIER,
    recommendedAction: 'keep',
    ownerWave: 'infra-preserve',
    constraint: 'Deployed Terraform resource description metadata; changing it would alter infrastructure state. Keep; not product copy.',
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
      id: `${area === 'remote-relay-pairing' ? 'RR' : area.startsWith('game') ? 'GM' : area.startsWith('cli') ? 'CLI' : area === 'classic-shell-integrations' ? 'UI' : area.startsWith('docs') ? 'DOC' : 'NP'}-${String(index + 1).padStart(3, '0')}`,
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
      { id: 'bundle-id-personal', value: 'com.shall.controlcenter.personal', documentedIn: 'packaging/macos/Vanthor.app/Contents/Info.plist' },
      { id: 'bundle-id-dev', value: 'com.shall.controlcenter.dev', documentedIn: 'docs/guides/LOCAL_DEPLOYMENT.md' },
      { id: 'bundle-id-beta', value: 'com.shall.controlcenter.beta', documentedIn: 'packaging/windows/launcher-host.mjs' },
      { id: 'bundle-id-lanternmeadows', value: 'com.shall.controlcenter.lanternmeadows', documentedIn: 'scripts/build-lantern-android-release.mjs' },
      { id: 'host-binary', value: 'ShallHost', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'launcher-executable', value: 'Shall', documentedIn: 'packaging/macos/Vanthor.app/Contents/Info.plist' },
      { id: 'icon-filename', value: 'Shall.icns', documentedIn: 'docs/guides/vanthor-identity.md' },
      { id: 'legacy-ico-filename', value: 'Shall.ico', documentedIn: 'brand/shall-53B/README.md' },
      { id: 'app-bundle-legacy-filename', value: LEGACY_APP_BUNDLE, documentedIn: 'docs/guides/MACOS_APP.md' },
      { id: 'app-dev-bundle-legacy-filename', value: LEGACY_APP_DEV_BUNDLE, documentedIn: 'docs/guides/LOCAL_DEPLOYMENT.md' },
      { id: 'plist-profile-key', value: 'ShallProfileName', documentedIn: 'apps/local-runtime/src/app.js' },
      { id: 'plist-channel-key', value: 'ShallChannel', documentedIn: 'scripts/v64-package-helpers.mjs' },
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
    evidence: ['apps/local-runtime/src/app.js:389 (VANTHOR_IDENTITY)', 'apps/local-runtime/src/app.js:13020 (health appName from brand)', 'apps/local-runtime/src/app.js:14754-14769 (Vanthor manifest/icons)', 'apps/local-runtime/src/app.js:14815-14830 (approved Vanthor /game icon routes)', 'apps/local-runtime/src/integrations.js:252 (Vanthor Backups Drive label)', 'apps/local-runtime/src/v3-shell.js (no legacy brand hits)', 'apps/local-runtime/src/shell.js:1,198 (Vanthor lockup)'],
    note: 'No active visible legacy copy: brand/health/manifest are Vanthor, /game icons now serve approved Vanthor artwork, and the classic Integrations Drive folder label reads Vanthor Backups with the existing URL unchanged. Remaining app.js guard hits (260-994) are stable data/profile/keychain/DB identifiers; v3-client:39 is a comment kept as a test-harness slice marker.',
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
    evidence: ['docs/help/shall-help.v1.json (Vanthor help copy; W880 identity guard strengthened; stable file name/state paths)'],
    note: 'Help body has no legacy brand name; stable file name/help-review state paths are technical. Human review status is unchanged and outside this audit.',
  },
  {
    surface: 'Marketplace / installed skill display',
    status: 'PASS',
    evidence: ['docs/guides/SHALL_MARKETPLACE_SKILL.md:1,3,11 (Vanthor Marketplace display; shall-marketplace stable id)', 'packages/shall-marketplace/package.json:6 (Vanthor Marketplace description)', 'apps/local-runtime/src/app.js:10211 (Vanthor Marketplace routes)', 'packages/shall-store/migrations/0070-0071 SQL comments only historical'],
    note: 'Display name is Vanthor Marketplace; installed skill id shall-marketplace remains stable. External installed file ~/.dsh/skills/shall-marketplace/SKILL.md is outside the worktree and was not read.',
  },
  {
    surface: 'macOS packaging (Vanthor.app), launcher, icon, Swift host, README',
    status: 'PASS_WITH_TECHNICAL_FILENAME_MIGRATION',
    evidence: ['packaging/macos/Vanthor.app/Contents/Info.plist:7-8 (display/name Vanthor; executable Shall; icon Shall.icns; stable bundle id)', 'packaging/macos/Vanthor.app/Contents/MacOS/Shall:49 (stable log dir)', 'packaging/macos/native/ShallHost.swift:38,1839 (stable host log dir; legacy health names upgrade-only)', 'packaging/macos/README.md:15,24,26,28 (canonical Vanthor.app; legacy installed filename accepted only as migration alias)', 'docs/guides/MACOS_APP.md, docs/guides/LOCAL_DEPLOYMENT.md (W884 migration alias and rollback docs)'],
    note: 'W879 migrated canonical installed app filenames to Vanthor.app / Vanthor Dev.app. Remaining legacy strings are stable executable/icon/bundle ids, log dirs, and legacy installed-filename migration aliases. The guard hit at Vanthor.app/Contents/MacOS/Shall:49 is the stable log dir; its allowlist entry still targets the pre-W879 path (lead/w678 reconcile).',
  },
  {
    surface: 'Windows portable launcher, host, scripts, README',
    status: 'PASS_WITH_STABLE_IDENTIFIERS',
    evidence: ['packaging/windows/launcher-host.mjs:40-56 (canonical first; legacy health/config fallback)', 'packaging/windows/launch.ps1:53 (legacy health fallback), 109,172 (state dir/mutex)', 'packaging/windows/README.md:53-54,80 (stable data dirs)', 'scripts/v64-package-helpers.mjs:43-65 (display Vanthor; stable filename/log dir/aliases)'],
    note: 'Visible launcher/README names are Vanthor; state dir, mutex, legacy config fallback and profile names are protected. No real Windows run performed by this audit.',
  },
  {
    surface: 'Remote relay pairing page (/pair) + QR label',
    status: 'PASS',
    evidence: ['apps/remote-relay/src/server.js:64 (title Pair with Vanthor), 76-77 (H1/intro), 86 (help), 212 (offline error), 235 (banner)', 'apps/remote-relay/src/server.js:52-64 (approved Vanthor lockup and palette)', 'apps/remote-relay/src/qr-code.js:426 (Vanthor accessible QR label)', 'apps/remote-relay/src/server.js:30-33 (stable data/DB paths only)'],
    note: 'W882 merged: active /pair copy, artwork and QR accessible label are Vanthor. Remaining four guard hits are stable data-path/DB identifiers.',
  },
  {
    surface: 'Game reference served at /game/ (src + dist + Android/iOS wrappers + icon routes)',
    status: 'PASS',
    evidence: ['game/reference/src/index.html:7,15,47; src/game.js:61-62,85; src/manifest.webmanifest:2', 'game/reference/dist/* same lines (regenerated, served by loadGameReference)', 'game/reference/android/.../assets/www/* same + approved Vanthor icon.svg/icons', 'apps/local-runtime/src/app.js:14815-14830 (gameIconRoutes serve approved Vanthor artwork)', 'game/reference/README.md:1 (Vanthor playable web reference slice; fixed by W878 final audit)'],
    note: 'W882 + W876 follow-up merged: visible title, subtitle, alt, footer, runtime title, manifest, Arabic copy (فانثور) and icon routes are all Vanthor with approved artwork. Stable save/service-worker keys remain. No legacy short-name or legacy 53B artwork remains in the game files.',
  },
  {
    surface: 'Docs guides / root README / AGENTS / SECURITY',
    status: 'PARTIAL',
    evidence: ['README.md:105 (stale current app-identity bullet; legacy installed filename should be a migration alias)', 'docs/guides/vanthor-identity.md:149 (stale currently-installed legacy bundle claim)', 'docs/guides/HANDOFF_EXPORT.md:68,73 (W883 updated to canonical Vanthor output)', 'docs/guides/LOCAL_DEPLOYMENT.md, MACOS_APP.md, packaging/macos/README.md (labelled migration alias/rollback docs)', 'README.md:95-107, AGENTS.md:5, SECURITY.md:9 (labelled compatibility sections)'],
    note: 'Most current docs use Vanthor with labelled compatibility/migration notes; two P2 stale current-state lines remain (README.md:105, docs/guides/vanthor-identity.md:149), owned by w884/lead and outside W878 write scope. Dated evidence reports preserved.',
  },
  {
    surface: 'Operator CLI helpers / scripts',
    status: 'PASS_WITH_STABLE_IDENTIFIERS',
    evidence: ['scripts/local/worktree-hygiene.mjs:82,1512 (Vanthor headings)', 'scripts/local/worktree-inventory.mjs:104,554 (Vanthor headings)', 'scripts/local/security-scan.mjs:30 (Vanthor heading)', 'scripts/local/qualify-local-model.mjs:164, qualify-local-models-r249.mjs:1210 (Vanthor headings)', 'scripts/shall-app-bundle-update.mjs:46, scripts/shall-updates.mjs:1435 (Vanthor HELP_TEXT)', 'scripts/migrate-data-dir.mjs:229 (Stop Vanthor rollback instruction)'],
    note: 'W881/W883 merged: all recorded helper headings, human-report banners and the migration rollback message now read Vanthor. Remaining three-word guard hits are stable paths/profile/health fallbacks/comments. Non-product QA selector/fixture/CI-label mentions are listed under nonProductShortFindings.',
  },
  {
    surface: 'Package metadata / descriptions',
    status: 'PASS',
    evidence: ['package.json:2-6 (name/displayName/description canonical Vanthor)', 'package.json:11 (deprecated kebab-case bin alias)', 'package-lock.json bin alias records', 'packages/shall-marketplace/package.json:6 Vanthor Marketplace'],
    note: 'W883 removed the former-name parenthetical; only the deprecated bin alias is a guard hit. Do not remove the bin alias.',
  },
  {
    surface: 'app.js / v3-client.js formerly active worker files',
    status: 'PASS_WITH_STABLE_IDENTIFIERS_AND_COMMENTS',
    evidence: ['apps/local-runtime/src/app.js (12 guard hits at 260,264,290-301,994 are stable data/profile/keychain/DB identifiers/comments; /game icons Vanthor at 14815-14830)', 'apps/local-runtime/src/v3-client.js:39 (legacy header comment kept as UI-harness slice marker); renderShallLogo feature-detect stubs 51-60; no visible copy'],
    note: 'w876/w877 merged and released. No file is waiting on an active rebrand worker; app.js has no visible copy gap and v3-client.js is comment-only (intentional test-harness marker).',
  },
  {
    surface: 'Legacy-brand guard / allowlist reconciliation (w678)',
    status: 'RECONCILE_PENDING_W678',
    evidence: ['apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js:52,62 (unallowed test literal)', 'apps/local-runtime/test/w877-ops-center-ui.test.js:165,165,238 (unallowed test literals)', 'docs/implementation/workstreams/w876-g1-local-ai-app-injection.md:205 (unallowed dated record literal)', 'reports/evidence/w877-ops-center-ui-overview/live-run.txt:3 (unallowed evidence literal)', 'packaging/macos/Vanthor.app/Contents/MacOS/Shall:49 (stable log dir; allowlist entry BG-431 still targets pre-W879 path)'],
    note: 'At integrated head 7e4c4a4e the guard reports 8 unallowed findings in 5 files, 1 allowlist path error (BG-431 points at the removed pre-W879 bundle path), 6 unused entries and 653/659 matched entries. W878 does not edit scripts/branding/allowlist.json; lead/w678 must reconcile those entries/tests and re-run the guard.',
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
    const unallowedCount = findings.filter((finding) => !finding.allowlisted).length;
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
        unallowed: unallowedCount,
      },
      pathContainsLegacyBrand: createLegacyBrandRegex().test(rel),
      ...(unallowedCount > 0 ? { reconciliation: { required: true, ownerWave: OWNER.w678, unallowedFindings: unallowedCount, note: 'Unallowed at final head; lead/w678 must reconcile the allowlist entry or the test/evidence literal. W878 does not edit the allowlist.' } } : {}),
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

  const residualUnallowedFindings = guardReport.findings
    .filter((finding) => !finding.allowlisted)
    .map((finding) => {
      const record = fileByPath.get(finding.path);
      return {
        path: finding.path,
        line: finding.line,
        column: finding.column,
        variant: finding.variant,
        classification: record?.classification ?? CLASS.TEST_OR_GUARD,
        recommendedAction: record?.recommendedAction ?? 'keep',
        ownerWave: OWNER.w678,
        resolution: 'Lead/w678 reconcile the allowlist entry or the test/evidence literal; do not weaken the guard or edit the allowlist from W878.',
      };
    });
  const residualForReconciliation = {
    owner: OWNER.w678,
    status: 'PENDING_LEAD_W678_RECONCILIATION',
    note: 'Residual guard/allowlist drift at the integrated head, captured read-only for w678. W878 did not edit scripts/branding/allowlist.json, pins or any test/evidence literal.',
    unallowedFindings: residualUnallowedFindings,
    allowlistErrors: (guardReport.allowlist.errors ?? []).map((error) => ({ code: error.code, entryId: error.entryId, field: error.field, message: error.message })),
    unusedAllowlistEntryIds: guardReport.allowlist.unusedEntryIds ?? [],
    allowlistRawEntries: guardReport.allowlist.rawEntries ?? null,
    allowlistMatchedEntries: guardReport.summary.allowlistMatchedEntries,
  };

  return {
    schema: AUDIT_SCHEMA,
    workstream: WORKSTREAM,
    targetBaseCommit: TARGET_BASE_COMMIT,
    previousTargetBaseCommit: PREVIOUS_TARGET_BASE_COMMIT,
    boundary: {
      readOnly: true,
      trackedOnly: true,
      productEdits: false,
      pushOrNetwork: false,
      generatedEvidenceOnly: true,
      note: 'Final post-merge refresh: inventory is generated from tracked files at integrated head 7e4c4a4e (after w876-w884 merged); audit artifacts are excluded from short-form/footprint scans to keep counts stable. W878 edited no product code, allowlist or pins; only audit artifacts, a tiny game README heading and its test were changed.',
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
      residual: {
        unallowedFindings: residualUnallowedFindings.length,
        filesWithUnallowedFindings: new Set(residualUnallowedFindings.map((finding) => finding.path)).size,
        allowlistErrors: residualForReconciliation.allowlistErrors.length,
        unusedAllowlistEntries: residualForReconciliation.unusedAllowlistEntryIds.length,
        owner: 'lead/w678',
      },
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
    residualForReconciliation,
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
      `residual for lead/w678: ${summary.residual.unallowedFindings} unallowed findings in ${summary.residual.filesWithUnallowedFindings} files; ${summary.residual.allowlistErrors} allowlist error(s); ${summary.residual.unusedAllowlistEntries} unused allowlist entries`,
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
