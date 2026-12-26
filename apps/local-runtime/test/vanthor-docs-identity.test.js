// VANTHOR-DOCS-LOCALIZATION — deterministic documentation identity guard.
// Read-only: no network, no writes, no credentials, no live data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVICE_LABEL as REMOTE_WORKER_SERVICE_LABEL } from '../../../scripts/local/vanthor-remote-worker-service.mjs';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const has = (rel) => existsSync(join(ROOT, rel));

const ARABIC_NAME = 'فانثور';
const ARABIC_CODE_POINTS = ['641', '627', '646', '62b', '648', '631'];
const POSITIONING = 'The Unified AI Operating Platform';
const TAGLINE = 'Intelligence. Under Your Command.';
const LEGACY_VISIBLE = /\bShall\b|\bControl Center\b/;
const COMPAT_CONTEXT = /\b(?:legacy|compatib\w*|migrat\w*|historical|formerly|previously|previous|deprecated|renam\w*|replacement|replaced|alias(?:es)?)\b/i;

const OWNED_TOP = ['AGENTS.md', 'README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'DELIVERY.md'];
const OWNED_GUIDES = readdirSync(join(ROOT, 'docs', 'guides'))
  .filter((name) => name.endsWith('.md'))
  .sort()
  .map((name) => `docs/guides/${name}`);
const OWNED_DOCS = [...OWNED_TOP, ...OWNED_GUIDES];

// Dated historical records in docs/guides preserve the product name used at the
// time they were written (identity rule: dated records are not rewritten).
// VISUAL_QA_REPORT.md is the Phase 2 synthetic pass recorded on 2026-12-21; its
// two "Control Center" references describe the app under test on that date.
const DATED_HISTORICAL_GUIDES = new Set(['docs/guides/VISUAL_QA_REPORT.md']);

const HELP_SOURCE = 'docs/help/shall-help.v1.json';
const HELP_REVIEW_README = 'docs/help/review/README.md';
const HELP_REVIEW_STATE = 'docs/help/review/help-review-state.v1.json';
const HELP_REVIEW_PREP = 'docs/help/review/help-review-prep.v1.json';

// Narrow, documented exception to the `com.vanthor.` global-replacement scan:
// `com.vanthor.remote-worker` is the NEW user-level launchd label of the new
// remote-worker LaunchAgent (SERVICE_LABEL in
// scripts/local/vanthor-remote-worker-service.mjs), documented in
// docs/guides/REMOTE_WORKER.md. It is a brand-new label minted for a new
// service, not a rename of a stable identifier: the bundle id
// `com.shall.controlcenter.personal`, signing identifiers, env vars, headers,
// data paths and historical records are all unchanged. Allow that exact label
// only with its own `.plist` filename or `.test-<pid>` temp-label suffix,
// never any other com.vanthor.<stable> replacement.
const NEW_REMOTE_WORKER_LABEL = 'com.vanthor.remote-worker';
const GLOBAL_REPLACEMENT_ARTIFACTS = [
  'Vanthor_API_TOKEN', 'VANTHOR_API_TOKEN', 'Vanthor_DATA_DIR',
  'x-vanthor-token', 'X-Vanthor-Token', 'x-vanthor-runtime',
  'scripts/vanthor.mjs', '@vanthor/', 'packages/vanthor-',
  'com.vanthor.', 'vanthor-control-center.db', 'Vanthor Control Center',
];

function globalReplacementArtifactsInDocs(text) {
  const labelPattern = NEW_REMOTE_WORKER_LABEL.replace(/\./gu, '\\.');
  // Strip only the exact new label, optionally with its own .plist filename or
  // .test-<pid> temp-label suffix, when not followed by another identifier or
  // dot character. Keep `com.vanthor.` for every other occurrence.
  const withoutNewLabel = text.replace(new RegExp(`${labelPattern}(?:\\.plist|\\.test-[0-9]+)?(?![A-Za-z0-9_.-])`, 'gu'), '');
  return GLOBAL_REPLACEMENT_ARTIFACTS.filter((bad) => withoutNewLabel.includes(bad));
}

const BRAND_CONTRACT = [
  'brand/vanthor/README.md',
  'brand/vanthor/brand-guidelines.md',
  'brand/vanthor/design-tokens.json',
  'brand/vanthor/svg/vanthor-symbol.svg',
  'brand/vanthor/svg/vanthor-wordmark.svg',
  'brand/vanthor/svg/vanthor-horizontal.svg',
  'brand/vanthor/svg/vanthor-vertical.svg',
];

// Remove fenced blocks and inline code spans so the prose scan does not flag
// stable identifiers, command literals or verbatim generator output.
function proseOnly(text) {
  const out = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const ticks = /^\s*(`{3,})/.exec(line);
    if (fence) {
      if (ticks && ticks[1].length >= fence.length) fence = null;
      out.push('');
      continue;
    }
    if (ticks) {
      fence = ticks[1];
      out.push('');
      continue;
    }
    out.push(line.replace(/`[^`\n]*`/g, ' '));
  }
  return out.join('\n');
}
const paragraphs = (prose) => prose.split(/\n[ \t]*\n+/).map((p) => p.trim()).filter(Boolean);

test('canonical Vanthor identity strings are present in README, identity guide and branding guide', () => {
  const readme = read('README.md');
  assert.match(readme, /^# Vanthor\n/);
  for (const file of ['README.md', 'docs/guides/vanthor-identity.md', 'docs/guides/BRANDING.md']) {
    const text = read(file);
    assert.ok(text.includes(POSITIONING), `${file} missing positioning`);
    assert.ok(text.includes(TAGLINE), `${file} missing tagline`);
    assert.ok(text.includes(ARABIC_NAME), `${file} missing Arabic name`);
    assert.match(text, /Collective symbol/, `${file} missing Collective symbol`);
    assert.match(text, /Custom Futuristic wordmark/, `${file} missing Custom Futuristic wordmark`);
  }
  assert.match(readme, /srcset="brand\/vanthor\/svg\/vanthor-horizontal-dark\.svg"/);
  assert.match(readme, /src="brand\/vanthor\/svg\/vanthor-horizontal-light\.svg"/);
  assert.doesNotMatch(readme, /srcset="[^"]*brand\/shall-53B/);
  assert.doesNotMatch(readme, /Personal AI Engineering Operating System/);
  assert.match(readme, /## Brand and identity/);
  assert.match(readme, /## Naming and compatibility/);
});

test('Arabic product name is exactly فانثور with the approved code points and RTL usage is documented', () => {
  assert.equal(ARABIC_NAME.length, 6);
  assert.deepEqual([...ARABIC_NAME].map((c) => c.codePointAt(0).toString(16)), ARABIC_CODE_POINTS);
  const identity = read('docs/guides/vanthor-identity.md');
  assert.ok(identity.includes(`**${ARABIC_NAME}**`));
  assert.match(identity, /lang="ar"/);
  assert.match(identity, /dir="rtl"/);
  assert.match(identity, /<bdi>Vanthor<\/bdi>/);
  assert.match(identity, /logical CSS/i);
  assert.match(identity, /mirror/i);
  assert.ok(!/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(identity), 'no invisible bidi control characters');
  for (const wrong of ['فانتور', 'فانثورة']) assert.ok(!identity.includes(wrong), `wrong Arabic spelling: ${wrong}`);
  assert.ok(read('README.md').includes(ARABIC_NAME), 'README must carry the localized Arabic name');
});

test('brand/vanthor contract references match the approved paths and every contract file exists', () => {
  for (const rel of BRAND_CONTRACT) {
    assert.ok(has(rel), `missing brand contract file: ${rel}`);
    assert.ok(statSync(join(ROOT, rel)).size > 0, `empty brand contract file: ${rel}`);
  }
  for (const variant of ['brand/vanthor/svg/vanthor-horizontal-light.svg', 'brand/vanthor/svg/vanthor-horizontal-dark.svg']) {
    assert.ok(has(variant), `missing light/dark brand variant: ${variant}`);
  }
  assert.ok(statSync(join(ROOT, 'brand/vanthor/app-icons')).isDirectory(), 'missing brand/vanthor/app-icons/');
  const docs = ['README.md', 'docs/guides/vanthor-identity.md', 'docs/guides/BRANDING.md', 'docs/guides/DESIGN_SYSTEM.md'].map(read).join('\n');
  for (const rel of BRAND_CONTRACT.slice(0, 3)) assert.ok(docs.includes(rel), `owned docs must reference ${rel}`);
  for (const base of ['vanthor-symbol.svg', 'vanthor-wordmark.svg', 'vanthor-horizontal.svg', 'vanthor-vertical.svg']) {
    assert.ok(docs.includes(base), `owned docs must reference ${base}`);
  }
  const tokens = JSON.parse(read('brand/vanthor/design-tokens.json'));
  assert.equal(tokens.name, 'Vanthor');
});

test('every relative Markdown/HTML link in the owned docs resolves to a file or directory inside the repository', () => {
  let checked = 0;
  for (const rel of OWNED_DOCS) {
    const visible = proseOnly(read(rel));
    const targets = [];
    for (const m of visible.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) targets.push(m[1]);
    for (const m of visible.matchAll(/<(?:img|source)\b[^>]*?(?:src|srcset)="([^"]+)"/gi)) targets.push(m[1]);
    for (let raw of targets) {
      raw = raw.trim();
      if (raw.startsWith('<')) raw = raw.slice(1, raw.indexOf('>'));
      else raw = raw.replace(/\s+(?:"[^"]*"|'[^']*')$/, '');
      if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
      let clean;
      try { clean = decodeURIComponent(raw.split('#')[0].split('?')[0]); } catch { clean = raw.split('#')[0].split('?')[0]; }
      if (!clean) continue;
      const abs = resolve(dirname(join(ROOT, rel)), clean);
      const relToRoot = relative(ROOT, abs);
      assert.ok(relToRoot && !relToRoot.startsWith(`..${sep}`) && relToRoot !== '..' && !isAbsolute(relToRoot), `link escapes repository: ${rel} -> ${raw}`);
      assert.ok(existsSync(abs), `broken link in ${rel}: ${raw}`);
      checked++;
    }
  }
  assert.ok(checked > 50, `expected many owned relative links to be checked, got ${checked}`);
});

test('owned current docs use Vanthor; visible legacy names appear only in compatibility or migration contexts', () => {
  for (const rel of OWNED_DOCS) {
    if (DATED_HISTORICAL_GUIDES.has(rel)) continue;
    const prose = proseOnly(read(rel));
    for (const para of paragraphs(prose)) {
      if (!LEGACY_VISIBLE.test(para)) continue;
      assert.match(para, COMPAT_CONTEXT, `${rel}: unintended visible legacy product name: ${para.slice(0, 160).replace(/\n/g, ' ')}`);
    }
    for (const line of read(rel).split('\n').filter((l) => /^#{1,6}\s/.test(l))) {
      if (!LEGACY_VISIBLE.test(line)) continue;
      assert.match(line, /legacy|compatib|historical|migrat/i, `${rel}: legacy product name in a current heading: ${line}`);
    }
  }
});

test('active Help content uses Vanthor and human review stays pending with zero decisions', () => {
  const helpBytes = readFileSync(join(ROOT, HELP_SOURCE));
  const help = JSON.parse(helpBytes.toString('utf8'));
  const strings = [];
  const collect = (value, at) => {
    if (typeof value === 'string') {
      strings.push([at, value]);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => collect(item, `${at}[${index}]`));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        collect(key, `${at}#key`);
        collect(item, `${at}.${key}`);
      }
    }
  };
  collect(help, 'help');
  assert.ok(strings.length > 6000, `expected the active Help source strings to be scanned, got ${strings.length}`);
  for (const [at, text] of strings) {
    assert.doesNotMatch(text, LEGACY_VISIBLE, `unintended visible legacy product name in active Help content at ${at}: ${text.slice(0, 140).replace(/\n/g, ' ')}`);
  }
  const helpText = strings.map(([, text]) => text).join('\n');
  assert.ok(helpText.includes('Vanthor'), 'active Help source must carry the canonical Vanthor name');
  assert.ok(helpText.includes(ARABIC_NAME), 'active Help source must carry the Arabic فانثور name');

  // The human review path is evidence only: automation must never mark the
  // source reviewed or record human decisions on the owner's behalf.
  assert.equal(help.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(help.reviewed, false);
  assert.equal(help.reviewQueue?.reviewed, false);
  assert.equal(help.benchmark?.reviewed, false);
  const critical = help.articles.filter((article) => article.criticalSafety === true);
  assert.equal(help.articles.length, 30);
  assert.equal(critical.length, 18);
  for (const article of help.articles) {
    assert.equal(article.sourceStatus, 'baseline-authored-unreviewed', `${article.id} sourceStatus`);
    assert.equal(article.verifiedAt, null, `${article.id} must keep verifiedAt:null without independent human review`);
    assert.equal(article.verifiedBaseline, null, `${article.id} must keep verifiedBaseline:null without independent human review`);
  }

  const reviewReadme = proseOnly(read(HELP_REVIEW_README));
  for (const para of paragraphs(reviewReadme)) {
    if (!LEGACY_VISIBLE.test(para)) continue;
    assert.match(para, COMPAT_CONTEXT, `Help review README: unintended visible legacy product name: ${para.slice(0, 160).replace(/\n/g, ' ')}`);
  }

  const state = JSON.parse(read(HELP_REVIEW_STATE));
  assert.equal(state.helpSource.path, HELP_SOURCE);
  assert.equal(state.helpSource.sha256, createHash('sha256').update(helpBytes).digest('hex'), 'review store must pin the unchanged Help source file hash');
  assert.equal(state.helpSource.semanticHash, helpSourceHash(help), 'review store must pin the unchanged Help semantic source hash');
  assert.equal(state.events.length, 0, 'checked-in human review store must stay at 0 events');
  for (const [id, record] of Object.entries(state.articles)) {
    assert.equal(record.decision, null, `${id} must stay pending (no fabricated human decision)`);
    assert.deepEqual(record.comments, [], `${id} must have no fabricated review comments`);
  }
  assert.deepEqual(state.counters, { nextCommentId: 1, nextEventSeq: 1 });

  const prep = JSON.parse(read(HELP_REVIEW_PREP));
  assert.equal(prep.helpSource.sha256, state.helpSource.sha256, 'prep notes must pin the same Help source file hash');
  assert.equal(prep.helpSource.semanticHash, state.helpSource.semanticHash, 'prep notes must pin the same Help semantic source hash');
  assert.match(prep.scope, /NOT a human review and NOT approval/i);
});

test('compatibility section keeps legacy names as aliases only and stable security identifiers unchanged', () => {
  const readme = read('README.md');
  const identity = read('docs/guides/vanthor-identity.md');
  assert.match(readme, /## Naming and compatibility/);
  assert.match(readme, /compatibility aliases only/i);
  assert.match(identity, /## Compatibility: legacy names are aliases only/);
  assert.match(identity, /Security identifiers are explicitly unchanged/);
  assert.match(readme, /legacy filename kept as migration alias only/i);
  assert.match(identity, /legacy filename kept as migration alias only/i);
  for (const token of ['@shall/', 'scripts/shall.mjs', 'SHALL_API_TOKEN', 'SHALL_ALLOW_REMOTE', 'SHALL_DATA_DIR', 'SHALL_BACKUP_PASSPHRASE', 'SHALL_ROOT', 'SHALL_PORT', 'x-shall-token', 'X-Shall-Api-Token', 'x-shall-runtime', 'shall.v3.*', 'shall-handoff-v1', 'shall-context-package', 'com.shall.controlcenter.personal', 'Vanthor.app', 'Vanthor Dev.app', 'ShallHost', 'Shall.icns', 'SHALL_MARKETPLACE', 'shall-marketplace', 'mshall/shall-control-center']) {
    assert.ok(identity.includes(token), `identity guide missing stable identifier: ${token}`);
  }
  for (const token of ['@shall/', 'scripts/shall.mjs', 'SHALL_API_TOKEN', 'SHALL_ALLOW_REMOTE', 'SHALL_DATA_DIR', 'SHALL_BACKUP_PASSPHRASE', 'SHALL_ROOT', 'SHALL_PORT', 'x-shall-token', 'X-Shall-Api-Token', 'x-shall-runtime', 'shall.v3.*', 'shall-handoff-v1', 'shall-context-package', 'com.shall.controlcenter.personal', 'Vanthor.app', 'Vanthor Dev.app', 'ShallHost', 'Shall.icns', 'SHALL_MARKETPLACE', 'shall-marketplace', 'mshall/shall-control-center']) {
    assert.ok(readme.includes(token), `README missing stable identifier: ${token}`);
  }
  assert.match(readme, /No database or data migration is required/);
  assert.match(identity, /No data migration is needed/);
  for (const file of ['SECURITY.md', 'docs/guides/SECURITY_AND_PRIVACY.md', 'docs/guides/vanthor-identity.md']) {
    const text = read(file);
    assert.match(text, /SHALL_API_TOKEN/, `${file} must name the stable security token variable`);
    assert.match(text, /x-shall-token/, `${file} must name the stable security header`);
  }
});

test('CLI identity documents canonical vanthor command and VANTHOR_* config vars with legacy fallback', () => {
  const CLI_ENV = ['DATA_DIR', 'STATE_DIR', 'RUN_DIR', 'LOG_DIR', 'HOST', 'PROFILE_CONFIG'];
  const cli = read('docs/guides/OPERATIONS_CLI.md');
  const identity = read('docs/guides/vanthor-identity.md');
  const readme = read('README.md');
  const agents = read('AGENTS.md');
  assert.match(cli, /Deprecated compatibility alias.*shall-control-center/i);
  assert.match(cli, /present always wins.*even when its value is the empty string/i);
  assert.match(cli, /Only these six CLI configuration variables are aliased/);
  for (const suffix of CLI_ENV) {
    const canonical = `VANTHOR_${suffix}`;
    const legacy = `SHALL_${suffix}`;
    for (const [file, text] of [['OPERATIONS_CLI.md', cli], ['vanthor-identity.md', identity], ['README.md', readme], ['AGENTS.md', agents]]) {
      assert.ok(text.includes(canonical), `${file} missing canonical ${canonical}`);
      assert.ok(text.includes(legacy), `${file} missing legacy fallback ${legacy}`);
    }
  }
  for (const file of ['README.md', 'AGENTS.md', 'docs/guides/vanthor-identity.md', 'docs/guides/OPERATIONS_CLI.md', 'docs/guides/OWNER_QUICK_START.md', 'docs/guides/MACOS_APP.md']) {
    const text = read(file);
    assert.ok(text.includes('vanthor'), `${file} missing canonical vanthor command`);
    assert.ok(text.includes('shall-control-center'), `${file} missing deprecated compatibility alias`);
  }
  // Only the six implemented CLI configuration aliases may be documented as VANTHOR_* names.
  const tokens = new Set([...OWNED_DOCS.map(read).join('\n').matchAll(/\bVANTHOR_[A-Z0-9_]+\b/g)].map((m) => m[0]));
  for (const token of tokens) {
    assert.ok(CLI_ENV.map((suffix) => `VANTHOR_${suffix}`).includes(token), `unimplemented VANTHOR_* alias documented: ${token}`);
  }
  assert.deepEqual([...tokens].sort(), CLI_ENV.map((suffix) => `VANTHOR_${suffix}`).sort());
  // Secret-bearing / selector / profile-format identifiers stay legacy-only and unchanged.
  for (const token of ['SHALL_API_TOKEN', 'SHALL_ALLOW_REMOTE', 'SHALL_BACKUP_PASSPHRASE', 'SHALL_ROOT', 'SHALL_NODE_BIN', 'SHALL_PORT', 'PORT', 'SHALL_COCKPIT_AUTOSTART', 'SHALL_MARKETPLACE']) {
    assert.ok(cli.includes(token), `OPERATIONS_CLI.md missing legacy-only identifier ${token}`);
  }
  assert.match(cli, /no such aliases are implemented/i);
  assert.match(identity, /No `VANTHOR_\*` security alias exists/);
});

test('Operations CLI documents the explicit opt-in migrate-data contract and unchanged defaults', () => {
  const cli = read('docs/guides/OPERATIONS_CLI.md');
  const readme = read('README.md');
  assert.match(cli, /^## Data migration: explicit opt-in `vanthor migrate-data`$/m);
  for (const token of [
    'vanthor migrate-data [--plan | --apply --yes] [--source <absolute-dir> --target <absolute-dir>] [--json]',
    '--plan', '--apply', '--yes', '--source', '--target', '--json',
    'migration-confirmation-required', 'already-migrated', 'explicit-data-dir-in-use',
    'ERR_MIGRATION_LOCKED', 'ERR_STAGING_CONFLICT', 'ERR_JOURNAL_CORRUPT',
  ]) {
    assert.ok(cli.includes(token), `OPERATIONS_CLI.md missing migrate-data contract token: ${token}`);
  }
  assert.match(cli, /never runs on startup/i);
  assert.match(cli, /Defaults unchanged/i);
  assert.match(cli, /default paths are never used for apply/i);
  assert.match(cli, /No\s+`--use-default-paths`[^.]*option exists/i);
  assert.match(cli, /`--force`[\s\S]{0,140}rejected for `migrate-data`/i);
  assert.match(cli, /creates no backup/i);
  assert.match(readme, /explicit opt-in `vanthor migrate-data` command/);
});

test('no destructive global replacement: stable identifiers, legacy assets and historical records survive', () => {
  for (const rel of ['scripts/shall.mjs', 'scripts/ensure-shall-workspace.mjs', 'packages/shall-store/package.json', 'apps/local-runtime/src/brand.js', 'brand/shall-53B/manifest.json', 'brand/shall-53B/shall-53B-mark.svg', 'brand/shall-logo/index.html', 'reports/evidence/v61-branding-qa-2026-12-21.json', 'docs/implementation/CURRENT_CHECKPOINT.md', 'CHANGELOG.md']) {
    assert.ok(has(rel), `stable or historical path was removed: ${rel}`);
  }
  const rootPkg = JSON.parse(read('package.json'));
  assert.equal(rootPkg.name, 'vanthor');
  assert.equal(rootPkg.bin.vanthor, 'apps/local-runtime/bin/vanthor.mjs');
  assert.equal(rootPkg.bin['shall-control-center'], 'apps/local-runtime/bin/vanthor.mjs');
  const runtimePkg = JSON.parse(read('apps/local-runtime/package.json'));
  assert.equal(runtimePkg.name, '@shall/local-runtime');
  assert.equal(runtimePkg.bin.vanthor, './bin/vanthor.mjs');
  assert.equal(runtimePkg.bin['shall-control-center'], './bin/vanthor.mjs');
  assert.ok(has('apps/local-runtime/bin/vanthor.mjs'), 'missing canonical CLI launcher');
  assert.ok(has('apps/local-runtime/src/vanthorIdentity.js'), 'missing canonical identity helper');
  assert.equal(JSON.parse(read('packages/shall-store/package.json')).name, '@shall/shall-store');
  const owned = OWNED_DOCS.map(read).join('\n');
  assert.equal(REMOTE_WORKER_SERVICE_LABEL, NEW_REMOTE_WORKER_LABEL, 'exception must match the label the service actually installs');
  assert.ok(owned.includes(NEW_REMOTE_WORKER_LABEL), 'owned docs must document the installed remote-worker LaunchAgent label');
  const artifacts = globalReplacementArtifactsInDocs(owned);
  assert.deepEqual(artifacts, [], `global-replacement artifact in owned docs: ${artifacts.join(', ')}`);
  assert.ok(read('CHANGELOG.md').includes('Shall workspace'), 'historical changelog must remain as written');
  assert.ok(read('docs/implementation/CURRENT_CHECKPOINT.md').includes('Shall Control Center'), 'historical implementation record must remain as written');
});

test('global-replacement exception is exact: other com.vanthor.<stable> replacements still fail', () => {
  // Allowed: the new remote-worker label and suffixes derived from it.
  assert.deepEqual(globalReplacementArtifactsInDocs('label `com.vanthor.remote-worker` plist `com.vanthor.remote-worker.plist`'), []);
  assert.deepEqual(globalReplacementArtifactsInDocs('temp label com.vanthor.remote-worker.test-55766'), []);
  // Negative controls: any other com.vanthor.<stable> replacement is still a failure.
  for (const sample of [
    'bundle id `com.vanthor.controlcenter.personal`',
    'header `com.vanthor.api-token`',
    'token var `com.vanthor.SHALL_API_TOKEN`',
    'label `com.vanthor.remote-worker2`',
    'label `com.vanthor.remote-worker-old`',
    'label `com.vanthor.remote-worker.evil`',
    'plist `com.vanthor.remote-worker.edited.plist`',
  ]) {
    assert.deepEqual(globalReplacementArtifactsInDocs(sample), ['com.vanthor.'], `must still flag: ${sample}`);
  }
  // Negative controls: the rest of the global-replacement scan is not disabled.
  assert.deepEqual(globalReplacementArtifactsInDocs('renamed `Vanthor_API_TOKEN`'), ['Vanthor_API_TOKEN']);
  assert.deepEqual(globalReplacementArtifactsInDocs('renamed @vanthor/client'), ['@vanthor/']);
  assert.deepEqual(globalReplacementArtifactsInDocs('scripts/vanthor.mjs'), ['scripts/vanthor.mjs']);
  assert.deepEqual(globalReplacementArtifactsInDocs('Vanthor Control Center'), ['Vanthor Control Center']);
});
