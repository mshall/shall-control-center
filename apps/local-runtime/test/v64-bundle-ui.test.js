// V6.4 §8 D08 — Settings → Updates & Versions UI honesty for the macOS
// app-bundle safety guard (code `unsupported_app_bundle`, gate `appBundleSafety`).
//
// Default-run: pure module + controller tests, a real update-engine temp-dir
// flow (bundle-shaped install refused at preview; plain install still updates)
// and a browser-like VM run of the real updateCenter.js module.
//
// The shipped content updater cannot verify or re-sign a macOS app bundle and
// refuses bundle shapes before consent or any file change. The UI must say so
// plainly ("App bundle updates are disabled in this build — a signed
// app-bundle updater is required"), show the bounded reason/path, and never
// offer an enabled Preview or any Install/Apply control for that install.
//
// An opt-in live Chromium test lives at the end (SHALL_V64_BUNDLE_UI_E2E=1).
// Everything uses fresh mkdtemp directories removed in t.after; no owner data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { format as formatConsole } from 'node:util';

import * as engine from '../../../scripts/shall-updates.mjs';
import * as updates from '../src/updateCenter.js';

const {
  APP_BUNDLE_DISABLED_STATEMENT, APP_BUNDLE_REQUIRED_CAPABILITY,
  normalizeStatus, normalizePreviewResult, normalizeAppBundleSafety,
  describeGate, describeBlocker, blockerKind, explainUpdateCode, buildLastResult,
  createUpdateCenterState, updateCenterReducer, selectUpdateCenter, renderUpdateCenter,
  createUpdateCenterController,
} = updates;

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '../../..');
const SOURCE = readFileSync(join(THIS_DIR, '..', 'src', 'updateCenter.js'), 'utf8');

const NOW = Date.parse('2026-12-22T10:00:00.000Z');
const AT = new Date(NOW).toISOString();
const T0 = '2026-12-22T09:50:00.000Z'; // consent issued at T0 expires 10:05 UTC, after NOW (10:00 UTC)
const TOKEN = 'ef'.repeat(32);
const CANDIDATE_ID = '1.1.0-abcdef123456';
const BACKUP_ID = 'backup-0123456789ab';
const STATEMENT = 'App bundle updates are disabled in this build — a signed app-bundle updater is required';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const shaFile = (path) => sha(readFileSync(path));

function statusFixture(over = {}) {
  return {
    ok: true,
    installId: 'install-1',
    version: '1.0.0',
    channel: 'stable',
    dataSchemaVersion: 1,
    revision: 3,
    autoInstall: false,
    backupId: null,
    previousVersion: null,
    installedAt: '2026-12-01T00:00:00.000Z',
    stagedCandidates: { stable: [CANDIDATE_ID], beta: [], development: [] },
    backups: [],
    pendingConsent: false,
    audit: { count: 1, recent: [] },
    ...over,
  };
}

function checkFixture(over = {}) {
  return {
    ok: true,
    available: true,
    candidateId: CANDIDATE_ID,
    channel: 'stable',
    version: '1.1.0',
    fromVersion: '1.0.0',
    kind: 'upgrade',
    manifestDigest: 'b'.repeat(64),
    artifacts: 1,
    totalBytes: 3 * 1024 * 1024,
    staged: true,
    autoInstall: false,
    notes: '- D08 UI honesty candidate',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    releasedAt: '2026-12-20T09:00:00.000Z',
    ...over,
  };
}

function previewReadyFixture(over = {}) {
  return {
    ok: true,
    candidateId: CANDIDATE_ID,
    channel: 'stable',
    fromVersion: '1.0.0',
    toVersion: '1.1.0',
    kind: 'upgrade',
    gates: [
      { id: 'candidate', ok: true, detail: { artifacts: 1, payloadBytes: 1024 } },
      { id: 'compatibility', ok: true, detail: { kind: 'upgrade', fromVersion: '1.0.0', toVersion: '1.1.0' } },
      { id: 'activeTasks', ok: true, detail: { activeTasks: 0 } },
      { id: 'disk', ok: true, detail: { availableBytes: 900 * 1024 * 1024, requiredBytes: 100 * 1024 * 1024 } },
      { id: 'backup', ok: true, detail: { backupId: BACKUP_ID, bytes: 50 * 1024 * 1024, includes: ['app', 'data'] } },
    ],
    blockers: [],
    estimate: { payloadBytes: 1024, backupBytes: 50 * 1024 * 1024, reserveBytes: 32 * 1024 * 1024, diskRequiredBytes: 100 * 1024 * 1024 },
    backup: { backupId: BACKUP_ID, includes: ['app', 'data'], bytes: 50 * 1024 * 1024, dataInventoryEntries: 4 },
    consent: { required: true, token: TOKEN, expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString() },
    autoInstall: false,
    ...over,
  };
}

function safetyFixture(over = {}) {
  return {
    ok: false,
    code: 'unsupported_app_bundle',
    scope: 'managed_app_tree',
    reason: 'info_plist',
    path: 'Contents/Info.plist',
    target: null,
    requiredCapability: 'signed_app_bundle_updater',
    ...over,
  };
}

const REFUSAL_MESSAGE = 'macOS app bundle detected in the managed install (info_plist: Contents/Info.plist); this updater only handles plain content files and has no signed app-bundle path (it cannot verify or re-sign the code signature), so the update is refused before consent or any file change';

function appBundleBlockedPreview(over = {}) {
  const safety = safetyFixture(over.safety);
  return {
    ok: false,
    code: 'unsupported_app_bundle',
    message: REFUSAL_MESSAGE,
    candidateId: CANDIDATE_ID,
    channel: 'stable',
    fromVersion: '1.0.0',
    toVersion: '1.1.0',
    kind: 'upgrade',
    consent: null,
    autoInstall: false,
    gates: [{ id: 'appBundleSafety', ok: false, code: 'unsupported_app_bundle', message: REFUSAL_MESSAGE }],
    blockers: [{ gate: 'appBundleSafety', code: 'unsupported_app_bundle', message: REFUSAL_MESSAGE }],
    appBundleSafety: safety,
    ...over,
  };
}

function seededStatus(over = {}) {
  let state = createUpdateCenterState();
  state = updateCenterReducer(state, { type: 'status/loaded', result: statusFixture(over), at: AT });
  return state;
}

function buttonHtml(html, action) {
  return html.match(new RegExp(`<button\\b[^>]*data-update-action="${action}"[^>]*>`, 'g')) ?? [];
}

function appSnapshot(root) {
  const parts = [];
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      let st;
      try { st = readFileSync(child); } catch { walk(child, key); continue; }
      parts.push(`${key}:${sha(st)}`);
    }
  };
  walk(join(root, 'app'), '');
  parts.push(`install.json:${shaFile(join(root, 'state', 'install.json'))}`);
  return sha(parts.join('\n'));
}

function makeRealCandidate(dir, options = {}) {
  const version = options.version ?? '1.1.0';
  const files = options.files ?? { 'lib/feature.js': `export const feature = ${JSON.stringify(version)};\n` };
  const artifacts = [];
  for (const [target, content] of Object.entries(files)) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const source = join(dir, 'payload', ...target.split('/'));
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, buffer);
    artifacts.push({ path: `payload/${target}`, target, sha256: sha(buffer), bytes: buffer.length });
  }
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version,
    releasedAt: T0, notes: 'V6.4 D08 bundle UI candidate',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

function newBox(t, prefix = 'shall-v64-bundle-ui-') {
  const box = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  return box;
}

// ---------------------------------------------------------------------------
// 1. Copy + normaliser mapping
// ---------------------------------------------------------------------------

test('D08 UI copy: unsupported_app_bundle maps to the exact disabled statement in code, gate, blocker and last result', () => {
  assert.equal(APP_BUNDLE_DISABLED_STATEMENT, STATEMENT);
  assert.equal(APP_BUNDLE_REQUIRED_CAPABILITY, 'signed_app_bundle_updater');

  const help = explainUpdateCode('unsupported_app_bundle');
  assert.ok(help.includes(STATEMENT), 'explainUpdateCode includes the exact owner-facing sentence');
  assert.match(help, /cannot verify or re-sign/);

  assert.equal(blockerKind('unsupported_app_bundle', 'preview'), 'app-bundle');
  assert.equal(blockerKind('something_else', 'appBundleSafety'), 'app-bundle');

  const gate = describeGate({ id: 'appBundleSafety', ok: false, code: 'unsupported_app_bundle', message: 'engine gate text' });
  assert.equal(gate.label, 'App bundle safety');
  assert.equal(gate.code, 'unsupported_app_bundle');
  assert.ok(gate.summary.includes(STATEMENT));
  assert.equal(gate.message, 'engine gate text');
  const okGate = describeGate({ id: 'appBundleSafety', ok: true });
  assert.equal(okGate.ok, true);
  assert.match(okGate.summary, /plain content updates remain available/i);

  const blocker = describeBlocker({
    gate: 'appBundleSafety', code: 'unsupported_app_bundle', message: 'engine refusal text',
    scope: 'managed_app_tree', reason: 'info_plist', path: 'Contents/Info.plist',
  });
  assert.equal(blocker.kind, 'app-bundle');
  assert.equal(blocker.title, 'App bundle updates are disabled in this build');
  assert.equal(blocker.message, 'engine refusal text');
  assert.equal(blocker.safety.scope, 'managed_app_tree');
  assert.equal(blocker.safety.reason, 'info_plist');
  assert.equal(blocker.safety.path, 'Contents/Info.plist');
  assert.equal(blocker.safety.requiredCapability, 'signed_app_bundle_updater');
  assert.match(blocker.remedy, /signed app-bundle updater/i);

  const previewResult = buildLastResult('preview', appBundleBlockedPreview(), AT);
  assert.equal(previewResult.outcome, 'blocked');
  assert.ok(previewResult.message.includes(STATEMENT));
  const applyResult = buildLastResult('apply', { ok: false, code: 'unsupported_app_bundle', appBundleSafety: safetyFixture() }, AT);
  assert.equal(applyResult.outcome, 'blocked');
  assert.equal(applyResult.title, 'App bundle updates are disabled in this build');
  assert.ok(applyResult.message.includes(STATEMENT));
});

test('D08 normaliser: appBundleSafety is recognised from the field, gates[], blockers[] and top-level code; plain shapes stay untouched', () => {
  const safety = safetyFixture();
  const direct = normalizeStatus(statusFixture({ appBundleSafety: safety }));
  assert.equal(direct.appBundleSafety.ok, false);
  assert.equal(direct.appBundleSafety.code, 'unsupported_app_bundle');
  assert.equal(direct.appBundleSafety.scope, 'managed_app_tree');
  assert.equal(direct.appBundleSafety.reason, 'info_plist');
  assert.equal(direct.appBundleSafety.path, 'Contents/Info.plist');
  assert.equal(direct.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');

  const shapes = [
    { gates: [{ id: 'appBundleSafety', ok: false, code: 'unsupported_app_bundle', message: 'blocked' }] },
    { blockers: [{ gate: 'appBundleSafety', code: 'unsupported_app_bundle', message: 'blocked', scope: 'managed_app_tree', reason: 'info_plist', path: 'Contents/Info.plist' }] },
    { code: 'unsupported_app_bundle', message: 'blocked' },
    { appBundleSafety: false },
  ];
  for (const shape of shapes) {
    const normalized = normalizeStatus(statusFixture(shape));
    assert.ok(normalized.appBundleSafety, `shape recognised: ${JSON.stringify(shape)}`);
    assert.equal(normalized.appBundleSafety.ok, false);
    assert.equal(normalized.appBundleSafety.code, 'unsupported_app_bundle');
  }
  const fromBlocker = normalizeStatus(statusFixture(shapes[1]));
  assert.equal(fromBlocker.appBundleSafety.path, 'Contents/Info.plist');

  const plain = normalizeStatus(statusFixture());
  assert.equal(plain.appBundleSafety, null, 'plain status reports no app-bundle safety block');
  const allowed = normalizeStatus(statusFixture({ appBundleSafety: { ...safety, ok: true } }));
  assert.equal(allowed.appBundleSafety, null, 'explicit ok:true safety is not treated as blocked');
  const plainAllowed = normalizeStatus(statusFixture({ gates: [{ id: 'appBundleSafety', ok: true }] }));
  assert.equal(plainAllowed.appBundleSafety, null);

  const rawPreview = appBundleBlockedPreview();
  const preview = normalizePreviewResult(rawPreview);
  assert.equal(preview.ok, false);
  assert.equal(preview.appBundleSafety.scope, 'managed_app_tree');
  assert.equal(preview.appBundleSafety.reason, 'info_plist');
  assert.equal(preview.appBundleSafety.path, 'Contents/Info.plist');
  assert.equal(preview.consentExpiresAt, null, 'a refusal carries no consent expiry');
  const blocker = preview.blockers.find((item) => item.kind === 'app-bundle');
  assert.ok(blocker, 'refusal becomes an app-bundle blocker');
  assert.equal(blocker.safety.path, 'Contents/Info.plist');
  assert.equal(blocker.safety.code, 'unsupported_app_bundle');
  const gate = preview.gates.find((item) => item.id === 'appBundleSafety');
  assert.ok(gate);
  assert.equal(gate.label, 'App bundle safety');
  assert.ok(gate.summary.includes(STATEMENT));

  // Engine-shaped blocker but no appBundleSafety field: the safety is derived.
  const codeOnly = normalizePreviewResult({
    ok: false, code: 'unsupported_app_bundle', candidateId: CANDIDATE_ID, consent: null,
    message: 'refused', gates: [{ id: 'appBundleSafety', ok: false, code: 'unsupported_app_bundle' }], blockers: [],
  });
  assert.ok(codeOnly.appBundleSafety);
  assert.ok(codeOnly.blockers.length >= 1);
  assert.equal(codeOnly.blockers[0].kind, 'app-bundle');

  const plainPreview = normalizePreviewResult(previewReadyFixture());
  assert.equal(plainPreview.appBundleSafety, null);
  assert.ok(plainPreview.blockers.every((item) => item.kind !== 'app-bundle'));

  // Strings are stripped of control characters and bounded (the HTML layer escapes).
  const nasty = normalizeAppBundleSafety(safetyFixture({ path: ' x\u0000\n' + 'a'.repeat(900), reason: '\u0007info_plist' }));
  assert.equal(nasty.path.includes('\u0000'), false);
  assert.equal(nasty.path.includes('\n'), false);
  assert.ok(nasty.path.length < 400, 'path is bounded before rendering');
  assert.equal(nasty.reason, 'info_plist');
});

// ---------------------------------------------------------------------------
// 2. Preview refusal rendering
// ---------------------------------------------------------------------------

test('D08 preview refusal: exact statement + reason/path, Preview disabled, no Install/Apply controls, no consent', () => {
  let state = seededStatus();
  state = updateCenterReducer(state, { type: 'check/loaded', result: checkFixture(), at: AT });
  state = updateCenterReducer(state, { type: 'preview/loaded', result: appBundleBlockedPreview(), at: AT });
  assert.equal(state.consent, null, 'no consent token is stored from a refusal');
  assert.equal(state.preview.consent, null);

  const view = selectUpdateCenter(state, { now: NOW + 1000, activeTasks: 0 });
  assert.equal(view.appBundle.disabled, true);
  assert.equal(view.appBundle.source, 'preview');
  assert.equal(view.appBundle.safety.scope, 'managed_app_tree');
  assert.equal(view.previewStatus, 'blocked');
  assert.equal(view.actions.preview, false, 'Preview is disabled after an app-bundle refusal');
  assert.equal(view.actions.askInstall, false);
  assert.equal(view.actions.apply, false);
  assert.equal(view.actions.defer, false);
  assert.equal(view.actions.resume, false);
  assert.equal(view.install.confirmationOpen, false);
  assert.equal(view.actions.check, true, 'preview-level block keeps Check available (status does not flag the bundle)');

  const html = renderUpdateCenter(state, { now: NOW + 1000, activeTasks: 0 });
  assert.ok(html.includes(STATEMENT), 'the exact disabled sentence is rendered');
  assert.match(html, /data-update-app-bundle="disabled" data-update-app-bundle-source="preview" data-update-code="unsupported_app_bundle"/);
  assert.match(html, /data-update-app-bundle-disabled="true"/);
  assert.match(html, /data-update-phase="blocked"/);
  assert.ok(html.includes('Contents/Info.plist'), 'blocker path is shown');
  assert.ok(html.includes('info_plist'), 'blocker reason is shown');
  assert.ok(html.includes('managed_app_tree'), 'blocker scope is shown');
  assert.ok(html.includes('signed_app_bundle_updater'), 'required capability is shown');
  assert.ok(html.includes('data-update-blocker="app-bundle"'));
  assert.ok(html.includes('data-update-blocker-gate="appBundleSafety"'));
  assert.equal(html.includes('data-update-action="apply"'), false, 'no Apply control exists');
  assert.equal(html.includes('data-update-action="ask-install"'), false, 'no Install confirmation control exists');
  assert.equal(html.includes('data-update-confirm="install"'), false);
  assert.equal(html.includes('data-update-action="rollback"'), false);
  assert.equal(html.includes(TOKEN), false);

  const previewButtons = buttonHtml(html, 'preview');
  assert.ok(previewButtons.length >= 1, 'Preview controls are still shown (so the reason is visible)');
  for (const button of previewButtons) assert.match(button, /\bdisabled\b/, 'every Preview control is disabled');
  const checkButton = buttonHtml(html, 'check')[0] ?? '';
  assert.equal(/\bdisabled\b/.test(checkButton), false, 'Check now stays enabled for a preview-level refusal');

  // Hostile strings in reason/path/target never become markup.
  const nasty = appBundleBlockedPreview({
    safety: safetyFixture({
      path: ' Contents/Info.plist\u0000\n<img src=x onerror=alert(1)> ',
      reason: '<script>alert(1)</script>',
      target: 'x" onmouseover="alert(1)',
    }),
  });
  let nastyState = seededStatus();
  nastyState = updateCenterReducer(nastyState, { type: 'preview/loaded', result: nasty, at: AT });
  const nastyHtml = renderUpdateCenter(nastyState, { now: NOW, activeTasks: 0 });
  assert.equal(nastyHtml.includes('<img'), false, 'raw <img> is never emitted');
  assert.equal(nastyHtml.includes('<script'), false, 'raw <script> is never emitted');
  assert.ok(nastyHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(nastyHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(nastyHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
  assert.equal(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(nastyHtml), false, 'control characters are stripped');
  assert.equal(nastyHtml.includes(' onmouseover="alert(1)'), false, 'attribute injection is escaped');

  // Last result panel uses the settled copy, not "Preview blocked".
  const last = html.match(/data-update-last-result="preview"[\s\S]*?<h4>Last result[^<]*<\/h4>/);
  assert.ok(last, 'last result panel for the refused preview is rendered');
  assert.ok(html.includes('App bundle updates are disabled in this build'));
});

// ---------------------------------------------------------------------------
// 3. Status-level block
// ---------------------------------------------------------------------------

test('D08 status block: banner + Check/Preview/Install disabled; rollback stays; a non-bundle status keeps the generic UI enabled', () => {
  const blockedStatus = statusFixture({ backupId: BACKUP_ID, appBundleSafety: safetyFixture({ target: 'Contents/Resources/runtime/main.js' }) });
  let state = createUpdateCenterState();
  state = updateCenterReducer(state, { type: 'status/loaded', result: blockedStatus, at: AT });
  state = updateCenterReducer(state, { type: 'check/loaded', result: checkFixture(), at: AT });
  state = updateCenterReducer(state, { type: 'tasks/set', activeTasks: 0, at: AT });

  const view = selectUpdateCenter(state, { now: NOW + 1000, activeTasks: 0 });
  assert.equal(view.appBundle.disabled, true);
  assert.equal(view.appBundle.source, 'status');
  assert.equal(view.actions.check, false, 'Check now is disabled by a status-level app-bundle block');
  assert.equal(view.actions.preview, false);
  assert.equal(view.actions.askInstall, false);
  assert.equal(view.actions.apply, false);
  assert.equal(view.actions.defer, false);
  assert.equal(view.actions.resume, false);
  assert.equal(view.actions.taskRetry, false);
  assert.equal(view.previewStatus, 'blocked');
  assert.equal(view.rollback.available, true);
  assert.equal(view.actions.askRollback, true, 'rollback is not an update and stays available');
  assert.equal(view.actions.channel, true, 'channel switching is not an install');

  const html = renderUpdateCenter(state, { now: NOW + 1000, activeTasks: 0 });
  assert.ok(html.includes(STATEMENT));
  assert.match(html, /data-update-app-bundle="disabled" data-update-app-bundle-source="status"/);
  assert.match(html, /data-update-app-bundle-disabled="true"/);
  assert.ok(html.includes('Contents/Info.plist'));
  assert.ok(html.includes('Contents/Resources/runtime/main.js'));
  assert.equal(html.includes('data-update-action="apply"'), false);
  assert.equal(html.includes('data-update-action="ask-install"'), false);
  assert.equal(html.includes('data-update-confirm="install"'), false);
  assert.equal(buttonHtml(html, 'preview').length, 1);
  for (const button of buttonHtml(html, 'preview')) assert.match(button, /\bdisabled\b/);
  const checkButton = buttonHtml(html, 'check')[0] ?? '';
  assert.match(checkButton, /\bdisabled\b/, 'Check now is disabled by a status-level block');
  assert.ok(buttonHtml(html, 'refresh').length === 1, 'Refresh status stays available');

  // Explicit ok:true safety gate: generic UI stays enabled.
  const allowed = selectUpdateCenter(seededStatus({ appBundleSafety: { ok: true, code: null } }), { now: NOW + 1000, activeTasks: 0 });
  assert.equal(allowed.appBundle.disabled, false);
  assert.equal(allowed.actions.check, true);

  // Negative control: a plain managed root keeps the whole generic flow enabled.
  let plain = createUpdateCenterState();
  plain = updateCenterReducer(plain, { type: 'status/loaded', result: statusFixture(), at: AT });
  plain = updateCenterReducer(plain, { type: 'check/loaded', result: checkFixture(), at: AT });
  plain = updateCenterReducer(plain, { type: 'tasks/set', activeTasks: 0, at: AT });
  plain = updateCenterReducer(plain, { type: 'preview/loaded', result: previewReadyFixture(), at: AT });
  plain = updateCenterReducer(plain, { type: 'confirm/set', value: 'install' });
  const plainView = selectUpdateCenter(plain, { now: NOW + 1000, activeTasks: 0 });
  assert.equal(plainView.appBundle.disabled, false);
  assert.equal(plainView.appBundle.source, null);
  assert.equal(plainView.actions.check, true);
  assert.equal(plainView.actions.preview, true);
  assert.equal(plainView.actions.askInstall, false);
  assert.equal(plainView.actions.apply, true);
  assert.equal(plainView.install.confirmationOpen, true);
  const plainHtml = renderUpdateCenter(plain, { now: NOW + 1000, activeTasks: 0 });
  assert.equal(plainHtml.includes(STATEMENT), false, 'plain roots never see the app-bundle statement');
  assert.equal(plainHtml.includes('data-update-app-bundle="disabled"'), false);
  assert.match(plainHtml, /data-update-app-bundle-disabled="false"/);
  assert.match(plainHtml, /data-update-phase="ready"/);
  assert.equal(buttonHtml(plainHtml, 'preview').every((b) => !/\bdisabled\b/.test(b)), true, 'Preview stays enabled on a plain root');
  assert.ok(buttonHtml(plainHtml, 'apply').length === 1);
  assert.equal(/\bdisabled\b/.test(buttonHtml(plainHtml, 'apply')[0] ?? 'disabled'), false, 'Apply is enabled on a plain, idle, confirmed preview');
});

// ---------------------------------------------------------------------------
// 4. Reducer + controller fail-closed behaviour (no adapter call = no POST)
// ---------------------------------------------------------------------------

test('D08 reducer: once status reports appBundleSafety a previously ready preview cannot be confirmed for install', () => {
  let state = seededStatus();
  state = updateCenterReducer(state, { type: 'preview/loaded', result: previewReadyFixture(), at: AT });
  assert.ok(state.consent, 'ready preview holds its consent token');
  state = updateCenterReducer(state, { type: 'status/loaded', result: statusFixture({ appBundleSafety: safetyFixture() }), at: AT });
  state = updateCenterReducer(state, { type: 'confirm/set', value: 'install' });
  assert.equal(state.confirm, null, 'confirm/set install is refused while appBundleSafety blocks');
  const view = selectUpdateCenter(state, { now: NOW + 1000, activeTasks: 0 });
  assert.equal(view.install.confirmationOpen, false);
  assert.equal(view.actions.apply, false);
});

test('D08 controller: a ready preview is neutralised when status reports appBundleSafety — zero apply/preview/check adapter calls', async () => {
  const calls = { status: 0, check: 0, preview: 0, apply: 0 };
  let currentStatus = statusFixture();
  let activeTasks = 0;
  const controller = createUpdateCenterController({
    getStatus: async () => { calls.status += 1; return currentStatus; },
    checkNow: async () => { calls.check += 1; return checkFixture(); },
    previewUpdate: async () => { calls.preview += 1; return previewReadyFixture(); },
    applyUpdate: async () => { calls.apply += 1; return { ok: true }; },
    getActiveTasks: async () => activeTasks,
    now: () => NOW,
  });
  try {
    await controller.refresh();
    await controller.checkNow();
    await controller.preview();
    controller.confirmInstall();
    const readyView = controller.getView({ now: NOW });
    assert.equal(readyView.actions.apply, true);
    assert.equal(calls.check, 1);
    assert.equal(calls.preview, 1);
    assert.equal(calls.apply, 0);

    // Same installId/revision: the reducer keeps the ready preview + consent.
    currentStatus = statusFixture({ appBundleSafety: safetyFixture() });
    await controller.refresh();
    const blockedView = controller.getView({ now: NOW + 1000 });
    assert.equal(blockedView.appBundle.disabled, true);
    assert.equal(blockedView.appBundle.source, 'status');
    assert.equal(blockedView.actions.apply, false);
    assert.equal(blockedView.install.confirmationOpen, false);
    assert.equal(blockedView.actions.defer, false);
    assert.equal(blockedView.actions.resume, false);
    assert.ok(blockedView.preview, 'the stale preview fact is still held, but cannot be installed');

    const html = controller.render({ now: NOW + 1000 });
    assert.ok(html.includes(STATEMENT));
    assert.equal(html.includes('data-update-action="apply"'), false);
    assert.equal(html.includes('data-update-confirm="install"'), false);

    const applyResult = await controller.applyUpdate();
    assert.equal(applyResult.ok, false);
    assert.equal(applyResult.code, 'unsupported_app_bundle');
    assert.equal(applyResult.thrown, true);
    assert.equal(calls.apply, 0, 'applyUpdate adapter is never called → no apply POST');

    const previewResult = await controller.preview();
    assert.equal(previewResult.code, 'unsupported_app_bundle');
    assert.equal(calls.preview, 1, 'previewUpdate adapter is not called again while blocked');

    const checkResult = await controller.checkNow();
    assert.equal(checkResult.code, 'unsupported_app_bundle');
    assert.equal(calls.check, 1, 'checkNow adapter is not called while status blocks');

    assert.equal(controller.getState().error.code, 'unsupported_app_bundle');
    controller.confirmInstall();
    assert.equal(controller.getView({ now: NOW }).install.confirmationOpen, false);
  } finally {
    controller.destroy();
  }
});

test('D08 controller fail-closed: blocked status refuses check/preview/apply locally; a plain content flow still calls the adapters', async () => {
  const calls = { check: 0, preview: 0, apply: 0 };
  const controller = createUpdateCenterController({
    getStatus: async () => statusFixture({ appBundleSafety: safetyFixture() }),
    checkNow: async () => { calls.check += 1; return checkFixture(); },
    previewUpdate: async () => { calls.preview += 1; return previewReadyFixture(); },
    applyUpdate: async () => { calls.apply += 1; return { ok: true }; },
    getActiveTasks: async () => 0,
    now: () => NOW,
  });
  try {
    await controller.refresh();
    assert.equal(controller.getView({ now: NOW }).actions.check, false);
    const c = await controller.checkNow();
    const p = await controller.preview();
    const a = await controller.applyUpdate();
    for (const result of [c, p, a]) {
      assert.equal(result.ok, false);
      assert.equal(result.code, 'unsupported_app_bundle');
      assert.equal(result.thrown, true);
    }
    assert.deepEqual(calls, { check: 0, preview: 0, apply: 0 });
    assert.equal(controller.getState().error.code, 'unsupported_app_bundle');
  } finally {
    controller.destroy();
  }

  const plainCalls = { check: 0, preview: 0, apply: 0 };
  const plain = createUpdateCenterController({
    getStatus: async () => statusFixture(),
    checkNow: async () => { plainCalls.check += 1; return checkFixture(); },
    previewUpdate: async () => { plainCalls.preview += 1; return previewReadyFixture(); },
    applyUpdate: async () => { plainCalls.apply += 1; return { ok: true, fromVersion: '1.0.0', toVersion: '1.1.0', dataPreserved: true, revision: 4 }; },
    getActiveTasks: async () => 0,
    now: () => NOW,
  });
  try {
    await plain.refresh();
    await plain.checkNow();
    await plain.preview();
    plain.setActiveTasks(0);
    plain.confirmInstall();
    assert.equal(plain.getView({ now: NOW }).actions.apply, true);
    const applied = await plain.applyUpdate();
    assert.equal(applied.ok, true);
    assert.deepEqual(plainCalls, { check: 1, preview: 1, apply: 1 }, 'plain non-bundle roots keep the generic check/preview/apply flow');
  } finally {
    plain.destroy();
  }
});

// ---------------------------------------------------------------------------
// 5. Real update-engine temp-dir flows (bundle vs plain)
// ---------------------------------------------------------------------------

function engineBackedController(root, source, nowRef) {
  const calls = { apply: 0 };
  const controller = createUpdateCenterController({
    getStatus: async () => ({ ...engine.getStatus({ root, now: nowRef() }), activeTasks: 0 }),
    checkNow: async () => engine.checkForUpdate({ root, source, now: nowRef() }),
    previewUpdate: async (p = {}) => ({ ...engine.previewUpdate({ root, candidateId: p.candidateId, activeTasks: 0, now: nowRef() }), activeTasks: 0 }),
    applyUpdate: async (p = {}) => { calls.apply += 1; return engine.applyUpdate({ root, candidateId: p.candidateId, consentToken: p.consentToken, activeTasks: 0, now: nowRef() }); },
    rollbackUpdate: async (p = {}) => engine.rollbackUpdate({ root, backupId: p.backupId, confirm: true, now: nowRef() }),
    setChannel: async (p = {}) => engine.setChannel({ root, channel: p.channel, now: nowRef() }),
    getActiveTasks: async () => 0,
    now: () => NOW,
  });
  return { controller, calls };
}

test('D08 real engine temp dir: bundle-shaped install preview is refused, rendered honestly and leaves zero mutation / zero apply adapter calls', async (t) => {
  const box = newBox(t);
  const root = join(box, 'install');
  const source = join(box, 'candidate');
  const init = engine.initializeInstall({
    root, version: '3.0.0', channel: 'stable', dataSchemaVersion: 1, now: T0,
    files: {
      'Contents/Info.plist': '<?xml version="1.0"?><plist version="1.0"><dict/></plist>\n',
      'Contents/MacOS/Shall': '#!/bin/sh\nexit 0\n',
      'Contents/Resources/runtime/main.js': 'export const BUNDLE_VERSION = "3.0.0";\n',
    },
  });
  assert.equal(init.ok, true, JSON.stringify(init));
  makeRealCandidate(source, { version: '3.1.0' });
  const before = appSnapshot(root);
  const { controller, calls } = engineBackedController(root, source, () => T0);
  try {
    await controller.refresh();
    assert.equal(controller.getView({ now: NOW }).appBundle.disabled, false, 'real engine status on the base shape has no appBundleSafety yet');
    await controller.checkNow();
    assert.equal(controller.getState().check.available, true, 'Check now still stages the local candidate (inert state)');

    const preview = await controller.preview();
    assert.equal(preview.ok, false);
    assert.equal(preview.code, 'unsupported_app_bundle');
    assert.equal(preview.consent, null);
    assert.equal(preview.appBundleSafety.scope, 'managed_app_tree');
    assert.equal(preview.appBundleSafety.reason, 'info_plist');
    assert.equal(preview.appBundleSafety.path, 'Contents/Info.plist');
    assert.equal(preview.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');
    assert.equal(controller.getState().consent, null, 'the UI holds no consent token after the refusal');

    const view = controller.getView({ now: NOW + 1000 });
    assert.equal(view.appBundle.disabled, true);
    assert.equal(view.appBundle.source, 'preview');
    assert.equal(view.actions.preview, false);
    assert.equal(view.actions.askInstall, false);
    assert.equal(view.actions.apply, false);
    assert.equal(view.install.confirmationOpen, false);

    const html = controller.render({ now: NOW + 1000 });
    assert.ok(html.includes(STATEMENT));
    assert.match(html, /data-update-app-bundle="disabled" data-update-app-bundle-source="preview" data-update-code="unsupported_app_bundle"/);
    assert.match(html, /data-update-app-bundle-disabled="true"/);
    assert.ok(html.includes('Contents/Info.plist'));
    assert.ok(html.includes('info_plist'));
    assert.ok(html.includes('managed_app_tree'));
    assert.equal(html.includes('data-update-action="apply"'), false);
    assert.equal(html.includes('data-update-action="ask-install"'), false);
    assert.equal(html.includes('data-update-confirm="install"'), false);
    const previewButtons = buttonHtml(html, 'preview');
    assert.ok(previewButtons.length >= 1);
    for (const button of previewButtons) assert.match(button, /\bdisabled\b/);

    // Even a direct controller apply cannot reach the adapter.
    const localApply = await controller.applyUpdate();
    assert.equal(localApply.ok, false);
    assert.equal(localApply.code, 'unsupported_app_bundle');
    assert.equal(calls.apply, 0, 'no apply adapter call → no apply POST');

    // Engine state is untouched by the refused preview / local UI guards.
    const afterStatus = engine.getStatus({ root, now: T0 });
    assert.equal(afterStatus.version, '3.0.0');
    assert.equal(afterStatus.revision, 0);
    assert.equal(afterStatus.pendingConsent, false);
    assert.equal(afterStatus.backupId, null);
    assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false);
    assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0);
    assert.equal(readdirSync(join(root, 'state', 'staging')).length, 0);
    assert.equal(appSnapshot(root), before, 'app tree + install.json are byte-identical after the refused flow');
    const afterHtml = controller.render({ now: NOW + 1000 });
    assert.ok(afterHtml.includes(STATEMENT));
    assert.equal(afterHtml.includes('data-update-action="apply"'), false);
  } finally {
    controller.destroy();
  }
});

test('D08 real engine temp dir: a plain content install still runs check → preview → consent → apply with no app-bundle copy', async (t) => {
  const box = newBox(t);
  const root = join(box, 'install');
  const source = join(box, 'candidate');
  const init = engine.initializeInstall({
    root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1, now: T0,
    files: { 'main.js': '// plain managed content\n' },
  });
  assert.equal(init.ok, true, JSON.stringify(init));
  makeRealCandidate(source);
  const { controller, calls } = engineBackedController(root, source, () => T0);
  try {
    await controller.refresh();
    assert.equal(controller.getView({ now: NOW }).appBundle.disabled, false);
    await controller.checkNow();
    const preview = await controller.preview();
    assert.equal(preview.ok, true, `real plain preview ok (code=${preview.code ?? 'none'})`);
    assert.ok(typeof preview.consent?.token === 'string' && preview.consent.token.length === 64);
    assert.equal(controller.getState().consent.token, preview.consent.token);
    const view = controller.getView({ now: NOW + 1000 });
    assert.equal(view.appBundle.disabled, false);
    assert.equal(view.appBundle.source, null);
    assert.equal(view.actions.preview, true);
    assert.equal(view.actions.askInstall, true);
    assert.equal(view.previewStatus, 'ready');
    const html = controller.render({ now: NOW + 1000 });
    assert.equal(html.includes(STATEMENT), false, 'the app-bundle statement is absent on a plain root');
    assert.equal(html.includes('data-update-app-bundle="disabled"'), false);
    assert.match(html, /data-update-app-bundle-disabled="false"/);
    assert.equal(buttonHtml(html, 'preview').every((b) => !/\bdisabled\b/.test(b)), true);
    assert.equal(html.includes(preview.consent.token), false, 'the real consent token is never in the HTML');

    controller.confirmInstall();
    assert.equal(controller.getView({ now: NOW + 1000 }).actions.apply, true);
    const applied = await controller.applyUpdate();
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.toVersion, '1.1.0');
    assert.equal(calls.apply, 1);
    const after = engine.getStatus({ root, now: T0 });
    assert.equal(after.version, '1.1.0');
    assert.equal(after.revision, 1);
    assert.ok(existsSync(join(root, 'app', 'lib', 'feature.js')));
    assert.equal(controller.render({ now: NOW + 1000 }).includes(preview.consent.token), false);
  } finally {
    controller.destroy();
  }
});

// ---------------------------------------------------------------------------
// 6. Browser-like VM (no Node/DOM globals) + static boundary
// ---------------------------------------------------------------------------

test('D08 browser-like VM: the real updateCenter.js runs with no Node/DOM globals and renders the blocked statement + disabled Preview', () => {
  const classic = SOURCE.replace(/^export (const|function) /gm, '$1 ');
  const names = ['APP_BUNDLE_DISABLED_STATEMENT', 'normalizeStatus', 'normalizePreviewResult', 'selectUpdateCenter',
    'renderUpdateCenter', 'createUpdateCenterState', 'updateCenterReducer'];
  const api = vm.runInNewContext(`${classic}\n;({ ${names.join(', ')} });`, {}, { filename: 'updateCenter.vm.js' });
  assert.equal(api.APP_BUNDLE_DISABLED_STATEMENT, STATEMENT);
  assert.equal(typeof api.renderUpdateCenter, 'function');

  let state = api.createUpdateCenterState();
  state = api.updateCenterReducer(state, {
    type: 'status/loaded',
    result: statusFixture({ appBundleSafety: safetyFixture() }),
    at: AT,
  });
  const view = api.selectUpdateCenter(state, { now: NOW, activeTasks: 0 });
  assert.equal(view.appBundle.disabled, true);
  assert.equal(view.actions.check, false);
  assert.equal(view.actions.preview, false);
  const html = api.renderUpdateCenter(state, { now: NOW, activeTasks: 0 });
  assert.ok(html.includes(STATEMENT));
  assert.match(html, /data-update-app-bundle="disabled" data-update-app-bundle-source="status"/);
  assert.match(html, /data-update-app-bundle-disabled="true"/);
  assert.ok(html.includes('Contents/Info.plist'));
  assert.equal(html.includes('data-update-action="apply"'), false);

  let refused = api.updateCenterReducer(api.createUpdateCenterState(), { type: 'status/loaded', result: statusFixture(), at: AT });
  refused = api.updateCenterReducer(refused, { type: 'preview/loaded', result: appBundleBlockedPreview(), at: AT });
  const refusedView = api.selectUpdateCenter(refused, { now: NOW, activeTasks: 0 });
  assert.equal(refusedView.appBundle.disabled, true);
  assert.equal(refusedView.actions.preview, false);
  const refusedHtml = api.renderUpdateCenter(refused, { now: NOW, activeTasks: 0 });
  assert.ok(refusedHtml.includes(STATEMENT));
  assert.equal(buttonHtml(refusedHtml, 'preview').every((b) => /\bdisabled\b/.test(b)), true);
});

test('D08 static boundary: the module stays import-free and names the gate, code, capability and exact copy', () => {
  assert.equal(/^import\s/m.test(SOURCE), false, 'updateCenter.js has no imports');
  assert.equal(/console\./.test(SOURCE), false, 'no logging');
  assert.ok(SOURCE.includes('unsupported_app_bundle'));
  assert.ok(SOURCE.includes('appBundleSafety'));
  assert.ok(SOURCE.includes('signed_app_bundle_updater'));
  assert.ok(SOURCE.includes(STATEMENT));
  assert.ok(SOURCE.includes('App bundle updates are disabled in this build'));
  // Existing plain-flow copy is not replaced by the app-bundle copy.
  assert.ok(SOURCE.includes('Checks a local candidate for this channel. No network download; nothing installs without preview and explicit consent.'));
  assert.ok(SOURCE.includes('Disabled — automatic installation is not supported.'));
});

// ---------------------------------------------------------------------------
// 7. Opt-in live Chromium E2E (real runtime, real v3-client, real engine)
// ---------------------------------------------------------------------------

const RUN_LIVE_E2E = process.env.SHALL_V64_BUNDLE_UI_E2E === '1';
const LIVE_SCREENSHOT_DIR = resolve(process.env.SHALL_V64_BUNDLE_UI_E2E_SCREENSHOT_DIR || join(REPO_ROOT, 'reports/screenshots'));
const LIVE_EVIDENCE_PATH = resolve(process.env.SHALL_V64_BUNDLE_UI_E2E_EVIDENCE || join(REPO_ROOT, 'reports/evidence/v64-bundle-ui-2026-12-22.json'));

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = [
    process.env.SHALL_PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}

const livePlaywright = RUN_LIVE_E2E ? loadPlaywright() : null;
const LIVE_SKIP = !RUN_LIVE_E2E
  ? 'opt-in live Chromium D08 bundle UI E2E: set SHALL_V64_BUNDLE_UI_E2E=1 (playwright-core must be resolvable)'
  : (livePlaywright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

test('D08 live Chromium: real Settings → Updates & Versions shows the app-bundle banner (real refused preview + status.appBundleSafety), disables Preview, never POSTs apply', { skip: LIVE_SKIP }, async (t) => {
  const { chromium } = livePlaywright;
  const startedAt = new Date().toISOString();

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v64-bundle-ui-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V64 Bundle UI E2E Owner';

  const serverConsole = [];
  const originalConsole = {};
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    originalConsole[method] = console[method];
    console[method] = (...args) => {
      try { serverConsole.push({ method, text: formatConsole(...args) }); } catch { /* best effort */ }
      return originalConsole[method].apply(console, args);
    };
  }

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const box = mkdtempSync(join(tmpdir(), 'shall-v64-bundle-ui-e2e-'));
  const dataDir = join(box, 'runtime-data');
  mkdirSync(dataDir, { recursive: true });
  const installRoot = join(box, 'install');
  const sourceRoot = join(box, 'candidate');

  const init = engine.initializeInstall({
    root: installRoot, version: '3.0.0', channel: 'stable', dataSchemaVersion: 1, now: T0,
    files: {
      'Contents/Info.plist': '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>3.0.0</string></dict></plist>\n',
      'Contents/MacOS/Shall': '#!/bin/sh\nexit 0\n',
      'Contents/_CodeSignature/CodeResources': '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>\n',
      'Contents/Resources/runtime/main.js': 'export const BUNDLE_VERSION = "3.0.0";\n',
    },
  });
  assert.equal(init.ok, true, JSON.stringify(init));
  makeRealCandidate(sourceRoot, { version: '3.1.0' });
  process.env.SHALL_UPDATE_ROOT = installRoot;
  process.env.SHALL_UPDATE_SOURCE_DIR = sourceRoot;
  const snapshotBefore = appSnapshot(installRoot);
  const ownerNotes = join(installRoot, 'data', 'owner', 'notes.txt');
  mkdirSync(dirname(ownerNotes), { recursive: true });
  writeFileSync(ownerNotes, 'owner data must never change during a refused app-bundle update\n');
  const ownerNotesSha = shaFile(ownerNotes);

  let runtime = null;
  let server = null;
  let browser = null;
  let failed = null;
  const evidence = {
    kind: 'v64-bundle-ui-live-e2e',
    branch: 'swarm/v64-bundle-ui',
    baseCommit: '69ed76f05b453ede44e463d8da16268c2783d12a',
    startedAt,
    finishedAt: null,
    ok: false,
    browser: null,
    runtime: { db: ':memory:', schedulerStarted: false, dataDirIsTemp: true, installRootIsTemp: true, candidateSourceIsTemp: true },
    fixture: {
      installedVersion: '3.0.0', candidateVersion: '3.1.0', channel: 'stable', dataSchemaVersion: 1,
      bundleMarkers: ['Contents/Info.plist', 'Contents/MacOS/Shall', 'Contents/_CodeSignature/CodeResources'],
      statement: STATEMENT,
    },
    checks: {},
    updateRequests: [],
    screenshots: [],
    limits: [
      'Headless Chromium 1440×900 desktop viewport + a 1440×2400 screenshot viewport; light theme only; no screen reader / WKWebView / physical keyboard pass.',
      'The preview-refusal phase is fully real: real /v3 UI, real /api/v1/updates preview route, real engine on a temp bundle-shaped managed install. The status-level phase intercepts GET /api/v1/updates/status in the browser to add appBundleSafety/gates/blockers, because the base backend getStatus/getUpdateStatus does not yet emit an appBundleSafety field; the intercepted request is still fetched from the real server.',
      'No consent token is ever issued in this flow (preview refused before consent); no apply is ever called.',
      'No downloader, signer, codesign, installed .app or owner data is used; every root is a fresh mkdtemp removed in finally.',
    ],
  };

  try {
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
    const ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;

    const projectRes = await fetch(`${base}/api/v1/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: ws, name: 'V64 Bundle UI E2E Project' }),
    });
    const projectBody = await projectRes.json();
    const projectId = projectBody?.project?.id;
    assert.ok(projectId, `project created: ${projectRes.status}`);

    browser = await chromium.launch({ headless: true });
    evidence.browser = { name: 'chromium', version: browser.version(), headless: true };
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const requestFailures = [];
    const updateRequests = [];
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => { pageErrors.push(String(err?.message || err)); });
    page.on('requestfailed', (req) => { requestFailures.push(`${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`); });
    page.on('request', (req) => {
      try {
        const url = new URL(req.url());
        if (url.pathname.startsWith('/api/v1/updates/')) {
          updateRequests.push({ method: req.method(), path: url.pathname });
        }
      } catch { /* ignore non-URLs */ }
    });
    const countUpdates = (method, path) => updateRequests.filter((r) => r.method === method && r.path === path).length;

    const openSettings = async () => {
      await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').includes('Local workspace'), null, { timeout: 30000 });
      await page.locator('#v3-account-gear').click();
      await page.waitForSelector('#v3-updates-mount [data-update-installed-version]', { timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('#v3-updates-mount [data-update-installed-version]')?.innerText.trim() === '3.0.0', null, { timeout: 30000 });
    };

    const readUi = () => page.evaluate(() => {
      const root = document.querySelector('#v3-updates-mount');
      if (!root) return null;
      const q = (selector) => root.querySelector(selector);
      const qa = (selector) => [...root.querySelectorAll(selector)];
      return {
        text: root.innerText,
        appBundle: q('[data-update-app-bundle]')?.getAttribute('data-update-app-bundle') ?? null,
        appBundleSource: q('[data-update-app-bundle]')?.getAttribute('data-update-app-bundle-source') ?? null,
        appBundleDisabledAttr: q('[data-update-center]')?.getAttribute('data-update-app-bundle-disabled') ?? null,
        phase: q('[data-update-center]')?.getAttribute('data-update-phase') ?? null,
        bannerText: q('[data-update-app-bundle]')?.innerText ?? '',
        detailsText: q('[data-update-app-bundle] [data-update-app-bundle-details]')?.innerText ?? '',
        previewDisabled: qa('[data-update-action="preview"]').map((b) => b.disabled),
        checkDisabled: q('[data-update-action="check"]')?.disabled ?? null,
        applyCount: qa('[data-update-action="apply"]').length,
        askInstallCount: qa('[data-update-action="ask-install"]').length,
        confirmInstallCount: qa('[data-update-confirm="install"]').length,
        blockerCount: qa('[data-update-blocker="app-bundle"]').length,
        installedVersion: q('[data-update-installed-version]')?.innerText?.trim() ?? null,
      };
    });

    const shot = async (name) => {
      mkdirSync(LIVE_SCREENSHOT_DIR, { recursive: true });
      const file = join(LIVE_SCREENSHOT_DIR, name);
      await page.setViewportSize({ width: 1440, height: 2400 });
      await page.evaluate(() => {
        const el = document.querySelector('#v3-updates-mount');
        if (el) { el.style.scrollMarginTop = '92px'; el.scrollIntoView({ block: 'start', behavior: 'instant' }); }
      });
      await page.waitForTimeout(200);
      await page.screenshot({ path: file, timeout: 30000 });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(100);
      evidence.screenshots.push(name);
      return file;
    };

    // ---- Phase A: real bundle-shaped install, real preview refusal ----
    await openSettings();
    let ui = await readUi();
    assert.equal(ui.installedVersion, '3.0.0');
    assert.equal(ui.appBundle, null, 'no banner before the refusal/status gate is known');
    assert.equal(ui.checkDisabled, false, 'Check now is enabled on the base status shape');

    const [checkResponse] = await Promise.all([
      page.waitForResponse((res) => { try { return new URL(res.url()).pathname === '/api/v1/updates/check' && res.request().method() === 'POST'; } catch { return false; } }),
      page.locator('#v3-updates-mount [data-update-action="check"]').click(),
    ]);
    const checkBody = await checkResponse.json();
    assert.equal(checkBody.ok, true);
    assert.equal(checkBody.available, true, `candidate available (code=${checkBody.code ?? 'none'})`);
    await page.waitForSelector('#v3-updates-mount [data-update-available="true"]', { timeout: 30000 });

    const [previewResponse] = await Promise.all([
      page.waitForResponse((res) => { try { return new URL(res.url()).pathname === '/api/v1/updates/preview' && res.request().method() === 'POST'; } catch { return false; } }),
      page.locator('#v3-updates-mount [data-update-action="preview"]:not([disabled])').first().click(),
    ]);
    const previewBody = await previewResponse.json();
    assert.equal(previewResponse.status(), 200);
    assert.equal(previewBody.ok, false);
    assert.equal(previewBody.code, 'unsupported_app_bundle');
    assert.equal(previewBody.consent, null);
    assert.equal(previewBody.appBundleSafety.scope, 'managed_app_tree');
    assert.equal(previewBody.appBundleSafety.reason, 'info_plist');
    assert.equal(previewBody.appBundleSafety.path, 'Contents/Info.plist');
    await page.waitForSelector('#v3-updates-mount [data-update-app-bundle="disabled"][data-update-app-bundle-source="preview"]', { timeout: 30000 });

    ui = await readUi();
    assert.ok(ui.bannerText.includes(STATEMENT), 'the exact statement is visible in the real card');
    assert.equal(ui.appBundleDisabledAttr, 'true');
    assert.equal(ui.phase, 'blocked');
    assert.equal(ui.installedVersion, '3.0.0');
    assert.ok(ui.detailsText.includes('managed_app_tree'));
    assert.ok(ui.detailsText.includes('info_plist'));
    assert.ok(ui.detailsText.includes('Contents/Info.plist'));
    assert.ok(ui.detailsText.includes('signed_app_bundle_updater'));
    assert.ok(ui.previewDisabled.length >= 1, 'at least one Preview control is rendered');
    assert.equal(ui.previewDisabled.every((disabled) => disabled === true), true, 'every Preview control is disabled');
    assert.equal(ui.applyCount, 0, 'no Apply control exists');
    assert.equal(ui.askInstallCount, 0, 'no Install confirmation control exists');
    assert.equal(ui.confirmInstallCount, 0);
    assert.ok(ui.blockerCount >= 1, 'the app-bundle blocker is rendered');
    assert.equal(ui.checkDisabled, false, 'preview-level refusal keeps Check now available (status has no gate)');
    assert.equal(countUpdates('POST', '/api/v1/updates/apply'), 0, 'no apply POST');
    assert.equal(existsSync(join(installRoot, 'state', 'pending-consent.json')), false);
    assert.equal(appSnapshot(installRoot), snapshotBefore, 'app tree + install.json unchanged after the refused preview');
    assert.equal(shaFile(ownerNotes), ownerNotesSha);
    await shot('v64-bundle-ui-e2e-01-preview-refusal.png');
    evidence.checks.previewRefusal = {
      previewOk: previewBody.ok, code: previewBody.code, consent: previewBody.consent,
      appBundleSafety: previewBody.appBundleSafety,
      ui: { appBundle: ui.appBundle, source: ui.appBundleSource, phase: ui.phase, previewDisabled: ui.previewDisabled, checkDisabled: ui.checkDisabled, applyCount: ui.applyCount, askInstallCount: ui.askInstallCount, blockerCount: ui.blockerCount },
      exactStatementVisible: true, applyPosts: countUpdates('POST', '/api/v1/updates/apply'),
      pendingConsentExists: false, appSnapshotUnchanged: true,
    };

    // ---- Phase B: status.appBundleSafety shape (browser-level status patch) ----
    const statusSafety = {
      ok: false, code: 'unsupported_app_bundle', scope: 'managed_app_tree', reason: 'info_plist',
      path: 'Contents/Info.plist', target: null, requiredCapability: 'signed_app_bundle_updater',
    };
    await context.route('**/api/v1/updates/status', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      const patched = {
        ...json,
        appBundleSafety: statusSafety,
        gates: [{ id: 'appBundleSafety', ok: false, code: 'unsupported_app_bundle', message: 'macOS app bundle detected in the managed install (info_plist: Contents/Info.plist)' }],
        blockers: [{ gate: 'appBundleSafety', code: 'unsupported_app_bundle', message: 'macOS app bundle detected in the managed install (info_plist: Contents/Info.plist)' }],
      };
      await route.fulfill({ status: response.status(), contentType: 'application/json', body: JSON.stringify(patched) });
    });
    const postsBeforeReload = updateRequests.filter((r) => r.method === 'POST').length;
    await openSettings();
    await page.waitForSelector('#v3-updates-mount [data-update-app-bundle="disabled"][data-update-app-bundle-source="status"]', { timeout: 30000 });
    ui = await readUi();
    assert.ok(ui.bannerText.includes(STATEMENT), 'status-level banner carries the exact statement');
    assert.equal(ui.appBundleSource, 'status');
    assert.equal(ui.appBundleDisabledAttr, 'true');
    assert.equal(ui.checkDisabled, true, 'status-level block disables Check now');
    assert.equal(ui.previewDisabled.length, 0, 'no Preview button is offered without a check result');
    assert.equal(ui.applyCount, 0);
    assert.equal(ui.askInstallCount, 0);
    assert.ok(ui.detailsText.includes('Contents/Info.plist'));
    assert.ok(ui.detailsText.includes('signed_app_bundle_updater'));
    assert.equal(updateRequests.filter((r) => r.method === 'POST').length, postsBeforeReload, 'reload + status block triggers no new POST');
    assert.equal(countUpdates('POST', '/api/v1/updates/apply'), 0, 'still no apply POST after reload');
    assert.equal(countUpdates('POST', '/api/v1/updates/preview'), 1, 'only the one real preview POST from phase A');
    await shot('v64-bundle-ui-e2e-02-status-blocked.png');
    evidence.checks.statusBlock = {
      appBundle: ui.appBundle, source: ui.appBundleSource, phase: ui.phase, checkDisabled: ui.checkDisabled,
      previewDisabled: ui.previewDisabled, applyCount: ui.applyCount, askInstallCount: ui.askInstallCount,
      exactStatementVisible: true, detailsVisible: ['managed_app_tree', 'info_plist', 'Contents/Info.plist', 'signed_app_bundle_updater'],
      postsAfterReload: 0, applyPostsTotal: countUpdates('POST', '/api/v1/updates/apply'),
    };

    // ---- Final invariants ----
    assert.equal(consoleErrors.length, 0, `browser console errors: ${consoleErrors.join(' | ').slice(0, 500)}`);
    assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(' | ').slice(0, 500)}`);
    assert.equal(requestFailures.length, 0, `request failures: ${requestFailures.join(' | ').slice(0, 500)}`);
    const finalStatus = engine.getStatus({ root: installRoot });
    assert.equal(finalStatus.ok, true);
    assert.equal(finalStatus.version, '3.0.0');
    assert.equal(finalStatus.revision, 0);
    assert.equal(finalStatus.pendingConsent, false);
    assert.equal(finalStatus.backupId, null);
    assert.equal(readdirSync(join(installRoot, 'state', 'backups')).length, 0);
    assert.equal(readdirSync(join(installRoot, 'state', 'staging')).length, 0);
    assert.equal(existsSync(join(installRoot, 'app', 'lib', 'feature.js')), false, 'the candidate target was never written');
    assert.equal(appSnapshot(installRoot), snapshotBefore, 'app tree + install.json are byte-identical after both phases');
    assert.equal(shaFile(ownerNotes), ownerNotesSha, 'owner data unchanged');
    evidence.updateRequests = updateRequests;
    evidence.checks.final = {
      installedVersion: finalStatus.version, revision: finalStatus.revision, pendingConsent: false, backupId: null,
      backups: 0, staging: 0, candidateTargetWritten: false, appSnapshotUnchanged: true, ownerDataUnchanged: true,
      applyPosts: countUpdates('POST', '/api/v1/updates/apply'), previewPosts: countUpdates('POST', '/api/v1/updates/preview'),
      checkPosts: countUpdates('POST', '/api/v1/updates/check'), statusGets: countUpdates('GET', '/api/v1/updates/status'),
      consoleErrors: consoleErrors.length, pageErrors: pageErrors.length, requestFailures: requestFailures.length,
      serverConsoleMessages: serverConsole.length,
    };
    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;
    mkdirSync(dirname(LIVE_EVIDENCE_PATH), { recursive: true });
    writeFileSync(LIVE_EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    t.diagnostic(`V6.4 D08 bundle UI live E2E ok — chromium ${evidence.browser.version}; preview refusal + status block rendered; 0 apply POSTs; ${evidence.screenshots.length} screenshots`);
  } catch (error) {
    failed = error;
    evidence.finishedAt = new Date().toISOString();
    evidence.error = String(error?.stack || error);
    try {
      mkdirSync(dirname(LIVE_EVIDENCE_PATH), { recursive: true });
      writeFileSync(LIVE_EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch { /* best effort */ }
    throw error;
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(box, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const method of Object.keys(originalConsole)) console[method] = originalConsole[method];
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    if (failed) t.diagnostic('live E2E failed; evidence written with ok:false and the error');
  }
});
