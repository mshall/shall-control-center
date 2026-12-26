// W881 — runtime helper, CLI, remote-mobile and marketplace brand-copy guard.
//
// Locks the canonical Vanthor identity on the remaining non-app.js surfaces and
// keeps the documented compatibility aliases stable. The legacy brand literal
// is assembled from fragments so this test never adds a new guard finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  arabic, canonicalIdentity, cliCommands, displayName, isAcceptedHealthAppName,
  legacyAliases, legacyAliasNotice, machineId, oldName, positioning, productName, tagline,
} from '../src/vanthorIdentity.js';
import { IntegrationsService } from '../src/integrations.js';
import { renderOwnerReportHtml } from '../src/ownerReport.js';
import { renderSpecReportHtml } from '../src/specReport.js';
import { SETTINGS_CONTROLS } from '../src/settingsRegistry.js';
import { STABLE_IDENTITY_EXCEPTION_MAP } from '../src/vanthorDataCompat.js';
import { renderVanthorLockup } from '../src/logoMotion.js';
import { PROVIDER_ADAPTERS } from '../../../packages/shall-providers/src/index.js';
import { listProviders, PROVIDER_IDS } from '../../../packages/shall-marketplace/src/providers.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const SRC = resolve(HERE, '../src');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const LEGACY_FULL = ['Shall', 'Control', 'Center'].join(' ');
const LEGACY_KEBAB = ['shall', 'control', 'center'].join('-');
const LEGACY_WORDS = new RegExp(['\\bShall\\b', 'Control\\s+Center'].join('|'));

test('identity stays canonical Vanthor with the legacy command, env prefix and health names accepted', () => {
  assert.equal(productName, 'Vanthor');
  assert.equal(displayName, 'Vanthor');
  assert.equal(machineId, 'vanthor');
  assert.equal(tagline, 'Intelligence. Under Your Command.');
  assert.equal(positioning, 'The Unified AI Operating Platform');
  assert.deepEqual([...arabic].map((ch) => ch.codePointAt(0)), [0x0641, 0x0627, 0x0646, 0x062B, 0x0648, 0x0631]);
  assert.equal(canonicalIdentity.productName, 'Vanthor');

  // Legacy values are accepted compatibility aliases, never the canonical name.
  assert.equal(oldName, LEGACY_FULL);
  assert.equal(legacyAliases.oldName, LEGACY_FULL);
  assert.equal(legacyAliases.command, LEGACY_KEBAB);
  assert.equal(legacyAliases.packageName, LEGACY_KEBAB);
  assert.equal(legacyAliases.envPrefix, 'SHALL_');
  assert.equal(legacyAliases.packageScope, '@shall/*');
  assert.deepEqual([...cliCommands], ['vanthor', LEGACY_KEBAB]);
  assert.equal(isAcceptedHealthAppName('Vanthor'), true);
  assert.equal(isAcceptedHealthAppName('Vanthor Dev'), true);
  assert.equal(isAcceptedHealthAppName(oldName), true);
  assert.equal(isAcceptedHealthAppName(`${oldName} Dev`), true);
  assert.equal(isAcceptedHealthAppName('Not Vanthor'), false);
  assert.equal(legacyAliasNotice(), `${LEGACY_KEBAB} is a deprecated compatibility alias for Vanthor; use vanthor instead.`);
});

test('CLI help, banner and version output stay canonical Vanthor and document the deprecated alias', () => {
  const cli = join(ROOT, 'scripts', 'shall.mjs');
  const run = (args) => spawnSync(process.execPath, [cli, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });

  const version = run(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stderr, '');
  assert.equal(version.stdout, 'Vanthor operations CLI 0.1.0\n');

  const help = run(['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.equal(help.stderr, '');
  assert.match(help.stdout, /^Vanthor operations CLI\n/);
  assert.ok(help.stdout.includes(tagline));
  assert.ok(help.stdout.includes(positioning));
  assert.ok(help.stdout.includes('vanthor <command> [options]'));
  assert.ok(help.stdout.includes(legacyAliases.command), 'help documents the compatibility alias');
  assert.ok(help.stdout.includes('deprecated compatibility alias for Vanthor'));
  assert.doesNotMatch(help.stdout, LEGACY_WORDS);
});

test('runtime helper copy and commit identities use Vanthor while stable external identifiers stay put', () => {
  const storage = new IntegrationsService(null, { env: { HOME: tmpdir() } }).storage();
  assert.equal(storage.googleDrive.folder.name, 'Vanthor Backups');
  assert.equal(storage.googleDrive.folder.url, 'https://drive.google.com/drive/folders/1XMH5VxkBsUuKJrHZ24dzf4YRNpzr_L86', 'only the display label changed; the Drive folder URL is stable');
  const backupsRepoSlug = ['shall', 'control', 'center'].join('-') + '-backups';
  assert.equal(storage.backupsRepo.url, `https://github.com/mshall/${backupsRepoSlug}`, 'backup repository slug stays stable');
  assert.doesNotMatch(JSON.stringify(storage), LEGACY_WORDS);
  assert.equal(JSON.stringify(storage).includes('Shall Control'), false);

  const codex = PROVIDER_ADAPTERS.find((adapter) => adapter.kind === 'codex');
  assert.ok(codex, 'codex adapter exists');
  assert.match(codex.compliance.rateLimitRespect, /Vanthor backs off$/);
  assert.doesNotMatch(JSON.stringify(PROVIDER_ADAPTERS), LEGACY_WORDS);

  const diagnose = SETTINGS_CONTROLS.find((control) => control.id === 'v3.settings.diagnose');
  assert.ok(diagnose);
  assert.match(diagnose.label, /Diagnose Vanthor$/);
  assert.equal(diagnose.current, '#v3-diagnose runs live diagnostics from the Settings view.');
  assert.equal(diagnose.current.includes('diagnoseShall'), false);

  const onboarding = read('packages/shall-onboard/src/index.js');
  assert.ok(onboarding.includes('// the Vanthor UI — that explicit act is the authorization'));
  assert.ok(onboarding.includes("note: 'owner-authorized import via Vanthor UI (spec §5)'"));
  assert.equal(onboarding.includes('Control Center'), false);
  assert.ok(onboarding.includes("workspaceName = 'Shall', projectName = 'Vanthor'"), 'legacy workspace data name stays readable; the project name is Vanthor');

  const identities = [
    ['apps/local-runtime/src/lifecycleIntegration.js', 'Vanthor Lifecycle Integration', 'lifecycle-integration@vanthor.invalid'],
    ['apps/local-runtime/src/localCIMergeGateIntegrator.js', 'Vanthor Local CI Gate', 'local-ci-gate@vanthor.invalid'],
    ['apps/local-runtime/src/localMergeTrainGit.js', 'Vanthor Local Merge Train', 'local-merge-train@vanthor.invalid'],
  ];
  for (const [file, name, email] of identities) {
    const source = read(file);
    assert.ok(source.includes(`user.name=${name}`), `${file} commit author is Vanthor`);
    assert.ok(source.includes(`user.email=${email}`), `${file} commit email uses the Vanthor reserved domain`);
    assert.equal(/user\.name=Shall\b/.test(source), false, `${file} has no legacy author name`);
    assert.equal(source.includes('@shall.invalid'), false, `${file} has no legacy commit email`);
  }
});

test('printed owner and Smart Spec reports embed the canonical Vanthor lockup and copy', () => {
  const owner = renderOwnerReportHtml({ counts: {} });
  assert.match(owner, /<title>Vanthor — owner report<\/title>/);
  assert.match(owner, /<h1>Vanthor — owner report<\/h1>/);
  assert.ok(owner.includes(renderVanthorLockup({ title: 'Vanthor', className: 'report-brand-lockup' })), 'owner report renders the shared canonical lockup');
  assert.match(owner, /role="img" aria-label="Vanthor"/);
  assert.ok(owner.includes('/assets/vanthor/favicon/favicon-32.png'));
  assert.ok(owner.includes('/assets/vanthor/app-icons/pwa/icon-192.png'));
  assert.ok(owner.includes('· Vanthor brand assets.</footer>'));
  assert.equal(owner.includes('/assets/brand/'), false, 'no legacy 53B logo/icon route remains in the owner report');
  assert.doesNotMatch(owner, LEGACY_WORDS);
  assert.equal(/\b53B\b/.test(owner), false, 'the retired brand era is not printed as current');

  const spec = renderSpecReportHtml({ title: 'Fixture <script>alert(1)</script>' });
  assert.match(spec, /<title>Vanthor — Fixture &lt;script&gt;alert\(1\)&lt;\/script&gt; — specification<\/title>/);
  assert.ok(spec.includes(renderVanthorLockup({ title: 'Vanthor', className: 'report-brand-lockup' })));
  assert.match(spec, /role="img" aria-label="Vanthor"/);
  assert.ok(spec.includes('/assets/vanthor/favicon/favicon-32.png'));
  assert.ok(spec.includes('/assets/vanthor/app-icons/pwa/icon-192.png'));
  assert.equal(spec.includes('/assets/brand/'), false, 'no legacy 53B logo/icon route remains in the spec report');
  assert.doesNotMatch(spec, LEGACY_WORDS);
  assert.equal(/\b53B\b/.test(spec), false);

  const custom = renderOwnerReportHtml({ brand: { appName: 'Vanthor Dev' }, counts: {} });
  assert.match(custom, /aria-label="Vanthor Dev"/);
  assert.match(custom, /<title>Vanthor Dev — owner report<\/title>/);
});

test('remote-mobile shell and manifest stay canonical Vanthor Remote with stable pairing/cache identifiers', () => {
  const dir = join(SRC, 'remote-mobile');
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const app = readFileSync(join(dir, 'app.js'), 'utf8');
  const sw = readFileSync(join(dir, 'sw.js'), 'utf8');
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.webmanifest'), 'utf8'));

  assert.equal(manifest.id, '/remote/');
  assert.equal(manifest.name, 'Vanthor Remote — paired device');
  assert.equal(manifest.short_name, 'Vanthor Remote');
  assert.equal(manifest.description, 'Vanthor — The Unified AI Operating Platform');
  assert.equal(manifest.tagline, 'Intelligence. Under Your Command.');
  assert.equal(manifest.start_url, '/remote/');
  assert.equal(manifest.scope, '/remote/');
  for (const icon of manifest.icons) assert.match(icon.src, /^\/assets\/vanthor\//);

  assert.match(html, /<title>Vanthor Remote — paired device<\/title>/);
  assert.ok(html.includes('<meta name="application-name" content="Vanthor Remote">'));
  assert.ok(html.includes('<meta name="apple-mobile-web-app-title" content="Vanthor Remote">'));
  assert.ok(html.includes('<meta property="og:site_name" content="Vanthor">'));
  assert.ok(html.includes('<meta name="description" content="Vanthor — The Unified AI Operating Platform">'));
  assert.ok(html.includes('<meta name="tagline" content="Intelligence. Under Your Command.">'));
  assert.ok(html.includes('<div class="brand"><span class="brand-mark" aria-hidden="true">V</span><span>Vanthor <b>Remote</b></span></div>'));
  assert.ok(html.includes('/assets/vanthor/favicon/favicon-32.png'));
  assert.equal(html.includes('/assets/brand/'), false);

  for (const surface of [html, app, sw, JSON.stringify(manifest)]) assert.doesNotMatch(surface, LEGACY_WORDS);
  assert.equal(sw.startsWith('// Vanthor Remote — offline shell service worker'), true);
  assert.ok(sw.includes("const CACHE = 'vanthor-remote-shell-v2';"));
  assert.ok(sw.includes("key.startsWith('shall-remote-shell-')"), 'old shell caches are still evicted');
  assert.ok(sw.includes('Offline — the Vanthor Remote shell is not cached yet.'));
  assert.ok(app.startsWith('/* Vanthor Remote — paired-device phone page'));
  assert.ok(app.includes("credential: 'shall.remote.credential'"), 'device storage keys stay stable');
  assert.ok(html.includes('shall-remote://pair?host=…'), 'legacy pairing URI scheme stays accepted');
});

test('marketplace display copy is Vanthor Marketplace while package, skill and provider identifiers stay stable', () => {
  const pkg = JSON.parse(read('packages/shall-marketplace/package.json'));
  assert.equal(pkg.name, '@shall/shall-marketplace');
  assert.match(pkg.description, /^Vanthor Marketplace — /);
  assert.equal(/Shall Marketplace/.test(pkg.description), false);

  for (const file of ['index.js', 'access.js', 'providers.js', 'fixture-adapter.js']) {
    const source = read(`packages/shall-marketplace/src/${file}`);
    assert.ok(source.startsWith('// Vanthor Marketplace — '), `${file} header names Vanthor Marketplace`);
    assert.doesNotMatch(source, LEGACY_WORDS);
  }

  assert.deepEqual([...PROVIDER_IDS], ['21st', 'ui8', 'horizonx', 'uberdesigner', 'spline', 'forge-ui8']);
  const providers = listProviders();
  assert.equal(providers['21st'].label, '21st.dev');
  assert.equal(providers['forge-ui8'].label, 'Forge by UI8');
  assert.doesNotMatch(JSON.stringify(providers), LEGACY_WORDS);
});

test('data-compat exception map points at the renamed macOS Vanthor template without renaming stable identifiers', () => {
  const entry = STABLE_IDENTITY_EXCEPTION_MAP['bundle-id.stable'];
  assert.ok(entry, 'bundle-id.stable exception exists');
  assert.deepEqual([...entry.identifiers], ['com.shall.controlcenter.personal'], 'bundle id is stable');
  assert.equal(entry.identifier, 'com.shall.controlcenter.personal');
  assert.ok(entry.surfaces.includes('packaging/macos/Vanthor.app/Contents/Info.plist'), 'surface points at the w879 renamed template');
  assert.equal(entry.surfaces.some((surface) => surface.includes('Shall Control')), false, 'no old template path remains in the surface list');
  assert.ok(entry.surfaces.includes('packages/shall-product/src/releaseProvenance.js'));
});
