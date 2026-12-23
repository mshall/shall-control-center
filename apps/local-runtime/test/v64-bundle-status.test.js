// V6.4 §8 D08 — GET /api/v1/updates/status reports the macOS app-bundle safety
// guard immediately (before any preview), reusing the engine's own detection.
//
// The status route adds `appBundleSafety` only when the managed install root
// is bundle-shaped; a plain content root keeps the exact old response shape.
// Reading status must not write app files, install.json, audit, consent,
// backups or staging. All fixtures are fresh mkdtemp directories removed in
// t.after; no server/port/network, no installed .app, no owner data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import {
  appBundleSafetyForRoot, initializeInstall, previewUpdate,
} from '../../../scripts/shall-updates.mjs';
import { normalizeStatus } from '../src/updateCenter.js';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const APP_SOURCE = readFileSync(join(THIS_DIR, '..', 'src', 'app.js'), 'utf8');
const ENGINE_SOURCE = readFileSync(join(THIS_DIR, '..', '..', '..', 'scripts', 'shall-updates.mjs'), 'utf8');

const SAFETY = Object.freeze({
  ok: false,
  code: 'unsupported_app_bundle',
  scope: 'managed_app_tree',
  reason: 'info_plist',
  path: 'Contents/Info.plist',
  target: null,
  requiredCapability: 'signed_app_bundle_updater',
});

const sha = (value) => createHash('sha256').update(value).digest('hex');
// SW-484 / W378-G2: route candidates now need a verified detached signature.
const UPDATE_SIGNING_KIT = createUpdateSigningTestKit();

function tempBox(t, prefix = 'shall-v64-bundle-status-') {
  const box = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  return box;
}

function runtime() {
  return createApp({ dbPath: ':memory:', autoStartScheduler: false, updateSigningTrust: UPDATE_SIGNING_KIT.updateSigningTrust });
}

async function requestJson(app, path, { method = 'GET', body } = {}) {
  const hasBody = body !== undefined;
  const res = await app.request(path, {
    method,
    headers: hasBody ? { 'content-type': 'application/json' } : {},
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { res, status: res.status, body: data, text };
}

async function withEnv(vars, run) {
  const saved = new Map();
  for (const [name, value] of Object.entries(vars)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try { return await run(); } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** Content+mode digest of the whole install root (app, data, state, candidates). */
function treeSnapshot(root) {
  const parts = [];
  const walk = (abs, rel) => {
    const st = lstatSync(abs);
    const kind = st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'link' : 'file';
    parts.push(`${rel || '.'}:${kind}:${st.mode & 0o777}`);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) {
        walk(join(abs, name), rel ? `${rel}/${name}` : name);
      }
    } else if (st.isFile()) {
      parts.push(`sha:${sha(readFileSync(abs))}`);
    }
  };
  walk(root, '');
  return sha(parts.join('\n'));
}

function bundleFiles() {
  return {
    'Contents/Info.plist': '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>3.0.0</string></dict></plist>\n',
    'Contents/MacOS/Shall': '#!/bin/sh\nexit 0\n',
    'Contents/_CodeSignature/CodeResources': '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>\n',
    'Contents/Resources/runtime/main.js': 'export const BUNDLE_VERSION = "3.0.0";\n',
  };
}

function makeCandidate(dir, { version = '3.1.0', target = 'lib/feature.js' } = {}) {
  const content = `export const feature = ${JSON.stringify(version)};\n`;
  const bytes = Buffer.from(content, 'utf8');
  mkdirSync(dirname(join(dir, 'payload', ...target.split('/'))), { recursive: true });
  writeFileSync(join(dir, 'payload', ...target.split('/')), bytes);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version,
    releasedAt: '2026-12-22T09:50:00.000Z', notes: 'V6.4 D08 bundle status probe',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [{
      path: `payload/${target}`, target, sha256: sha(bytes), bytes: bytes.length,
    }],
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  // SW-484: sign the synthetic candidate so the route signature gate can pass it.
  UPDATE_SIGNING_KIT.signCandidate(dir);
  return dir;
}

function addOwnerData(root) {
  const notes = join(root, 'data', 'owner', 'notes.txt');
  mkdirSync(dirname(notes), { recursive: true });
  writeFileSync(notes, 'owner data must never change when status reports the app-bundle guard\n');
  return { notes, sha: sha(readFileSync(notes)) };
}

test('V64 status route: bundle-shaped temp install emits appBundleSafety consistent with the real preview refusal; status is read-only', async (t) => {
  const rt = runtime();
  t.after(() => { try { rt.db.close(); } catch { /* best effort */ } });
  const box = tempBox(t);
  const root = join(box, 'install');
  const source = join(box, 'candidate');
  const init = initializeInstall({
    root, version: '3.0.0', channel: 'stable', dataSchemaVersion: 1, files: bundleFiles(),
  });
  assert.equal(init.ok, true, JSON.stringify(init));
  const owner = addOwnerData(root);
  makeCandidate(source);

  await withEnv({ SHALL_UPDATE_ROOT: root, SHALL_UPDATE_SOURCE_DIR: source }, async () => {
    const before = treeSnapshot(root);
    const statusRes = await requestJson(rt.app, '/api/v1/updates/status');
    assert.equal(statusRes.status, 200, statusRes.text);
    assert.equal(statusRes.res.headers.get('cache-control'), 'no-store');
    assert.equal(statusRes.body.ok, true);
    assert.equal(statusRes.body.version, '3.0.0');
    assert.equal(statusRes.body.revision, 0);
    assert.equal(typeof statusRes.body.activeTasks, 'number');
    assert.deepEqual(statusRes.body.appBundleSafety, SAFETY);
    assert.equal('gates' in statusRes.body, false, 'status adds only appBundleSafety, not preview gates');
    assert.equal('blockers' in statusRes.body, false);

    // No file/state mutation from reading status (app, data, install.json,
    // audit, candidates, backups, staging and the state directory all equal).
    assert.equal(treeSnapshot(root), before, 'status route leaves the whole install root byte+mode identical');
    assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false);
    assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0);
    assert.equal(readdirSync(join(root, 'state', 'staging')).length, 0);
    assert.equal(sha(readFileSync(owner.notes)), owner.sha);

    // The existing UI normaliser consumes the real route shape as a status block.
    const normalized = normalizeStatus(statusRes.body);
    assert.equal(normalized.appBundleSafety.code, 'unsupported_app_bundle');
    assert.equal(normalized.appBundleSafety.scope, 'managed_app_tree');
    assert.equal(normalized.appBundleSafety.reason, 'info_plist');
    assert.equal(normalized.appBundleSafety.path, 'Contents/Info.plist');
    assert.equal(normalized.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');

    // Direct helper and the real preview refusal agree field-for-field.
    assert.deepEqual(appBundleSafetyForRoot({ root }), SAFETY);
    const check = await requestJson(rt.app, '/api/v1/updates/check', { method: 'POST', body: {} });
    assert.equal(check.status, 200, check.text);
    assert.equal(check.body.available, true, JSON.stringify(check.body));
    const preview = await requestJson(rt.app, '/api/v1/updates/preview', {
      method: 'POST', body: { candidateId: check.body.candidateId },
    });
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.body.ok, false);
    assert.equal(preview.body.code, 'unsupported_app_bundle');
    assert.equal(preview.body.consent, null);
    assert.deepEqual(preview.body.appBundleSafety, statusRes.body.appBundleSafety, 'status and preview report the same safety view');
    assert.deepEqual(preview.body.appBundleSafety, SAFETY);

    const after = await requestJson(rt.app, '/api/v1/updates/status');
    assert.equal(after.body.ok, true);
    assert.deepEqual(after.body.appBundleSafety, SAFETY);
    assert.equal(sha(readFileSync(owner.notes)), owner.sha);
    assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false);
  });
});

test('V64 status route: a plain content install keeps the old response shape (no appBundleSafety/gates/blockers) and is read-only', async (t) => {
  const rt = runtime();
  t.after(() => { try { rt.db.close(); } catch { /* best effort */ } });
  const box = tempBox(t);
  const root = join(box, 'install');
  const source = join(box, 'candidate');
  const init = initializeInstall({
    root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
    files: { 'main.js': 'export const version = "1.0.0";\n' },
  });
  assert.equal(init.ok, true, JSON.stringify(init));
  addOwnerData(root);
  makeCandidate(source, { version: '1.1.0' });

  await withEnv({ SHALL_UPDATE_ROOT: root, SHALL_UPDATE_SOURCE_DIR: source }, async () => {
    const before = treeSnapshot(root);
    const statusRes = await requestJson(rt.app, '/api/v1/updates/status');
    assert.equal(statusRes.status, 200, statusRes.text);
    assert.equal(statusRes.body.ok, true);
    assert.equal(statusRes.body.version, '1.0.0');
    assert.equal(Object.hasOwn(statusRes.body, 'appBundleSafety'), false, 'plain root response has no appBundleSafety field');
    assert.equal(Object.hasOwn(statusRes.body, 'gates'), false);
    assert.equal(Object.hasOwn(statusRes.body, 'blockers'), false);
    assert.equal(statusRes.text.includes('unsupported_app_bundle'), false);
    assert.equal(statusRes.text.includes('signed_app_bundle_updater'), false);
    assert.equal(normalizeStatus(statusRes.body).appBundleSafety, null, 'the UI does not show an app-bundle block for plain content');
    assert.equal(appBundleSafetyForRoot({ root }), null);
    assert.equal(treeSnapshot(root), before, 'plain status read is read-only');

    // The unchanged plain preview still returns no appBundleSafety (positive control).
    const check = await requestJson(rt.app, '/api/v1/updates/check', { method: 'POST', body: {} });
    assert.equal(check.body.available, true, JSON.stringify(check.body));
    const preview = await requestJson(rt.app, '/api/v1/updates/preview', {
      method: 'POST', body: { candidateId: check.body.candidateId },
    });
    assert.equal(preview.body.ok, true, JSON.stringify(preview.body));
    assert.equal(preview.body.appBundleSafety, undefined);
    assert.deepEqual(preview.body.gates.map((gate) => gate.id), ['candidate', 'compatibility', 'activeTasks', 'disk', 'backup']);
  });
});

test('V64 status route: managed-root markers (.app root path, top-level .app dir) also block immediately, with no candidate required', async (t) => {
  const rt = runtime();
  t.after(() => { try { rt.db.close(); } catch { /* best effort */ } });
  const box = tempBox(t);
  const appRoot = join(box, 'Shall Control Center.app');
  const initApp = initializeInstall({
    root: appRoot, version: '3.0.0', channel: 'stable',
    files: { 'main.js': 'export const version = "3.0.0";\n' },
  });
  assert.equal(initApp.ok, true, JSON.stringify(initApp));

  const dirRoot = join(box, 'install-with-vendor-app');
  const initDir = initializeInstall({
    root: dirRoot, version: '3.0.0', channel: 'stable',
    files: { 'main.js': 'export const version = "3.0.0";\n' },
  });
  assert.equal(initDir.ok, true, JSON.stringify(initDir));
  mkdirSync(join(dirRoot, 'Vendor.app', 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(dirRoot, 'Vendor.app', 'Contents', 'MacOS', 'Vendor'), '#!/bin/sh\n');

  const expectedApp = {
    ok: false, code: 'unsupported_app_bundle', scope: 'managed_root',
    reason: 'root_path_is_app_bundle', path: 'Shall Control Center.app',
    target: null, requiredCapability: 'signed_app_bundle_updater',
  };
  const expectedDir = {
    ok: false, code: 'unsupported_app_bundle', scope: 'managed_root',
    reason: 'root_contains_app_bundle_directory', path: 'Vendor.app',
    target: null, requiredCapability: 'signed_app_bundle_updater',
  };

  await withEnv({ SHALL_UPDATE_ROOT: appRoot, SHALL_UPDATE_SOURCE_DIR: undefined }, async () => {
    const before = treeSnapshot(appRoot);
    const statusRes = await requestJson(rt.app, '/api/v1/updates/status');
    assert.equal(statusRes.status, 200, statusRes.text);
    assert.deepEqual(statusRes.body.appBundleSafety, expectedApp);
    assert.equal(treeSnapshot(appRoot), before, 'managed-root status read is read-only');
  });
  assert.deepEqual(appBundleSafetyForRoot({ root: appRoot }), expectedApp);

  await withEnv({ SHALL_UPDATE_ROOT: dirRoot, SHALL_UPDATE_SOURCE_DIR: undefined }, async () => {
    const before = treeSnapshot(dirRoot);
    const statusRes = await requestJson(rt.app, '/api/v1/updates/status');
    assert.equal(statusRes.status, 200, statusRes.text);
    assert.deepEqual(statusRes.body.appBundleSafety, expectedDir);
    assert.equal(treeSnapshot(dirRoot), before, 'top-level .app dir status read is read-only');
  });
  assert.deepEqual(appBundleSafetyForRoot({ root: dirRoot }), expectedDir);
});

test('V64 status route: status reports only managed-install safety; a bundle-target candidate is still refused at preview with candidate_target', async (t) => {
  const rt = runtime();
  t.after(() => { try { rt.db.close(); } catch { /* best effort */ } });
  const box = tempBox(t);
  const root = join(box, 'install');
  const source = join(box, 'candidate');
  const init = initializeInstall({
    root, version: '1.0.0', channel: 'stable',
    files: { 'main.js': 'export const version = "1.0.0";\n' },
  });
  assert.equal(init.ok, true, JSON.stringify(init));
  makeCandidate(source, { version: '1.1.0', target: 'Vendor.app/Resources/runtime/feature.js' });

  await withEnv({ SHALL_UPDATE_ROOT: root, SHALL_UPDATE_SOURCE_DIR: source }, async () => {
    const statusRes = await requestJson(rt.app, '/api/v1/updates/status');
    assert.equal(statusRes.body.ok, true);
    assert.equal(Object.hasOwn(statusRes.body, 'appBundleSafety'), false, 'status has no candidate manifest, so it cannot guess candidate_target');
    assert.equal(appBundleSafetyForRoot({ root }), null);

    const check = await requestJson(rt.app, '/api/v1/updates/check', { method: 'POST', body: {} });
    assert.equal(check.status, 200, check.text);
    assert.equal(check.body.available, true, JSON.stringify(check.body));
    const preview = await requestJson(rt.app, '/api/v1/updates/preview', {
      method: 'POST', body: { candidateId: check.body.candidateId },
    });
    assert.equal(preview.body.ok, false);
    assert.equal(preview.body.code, 'unsupported_app_bundle');
    assert.equal(preview.body.appBundleSafety.scope, 'candidate_target');
    assert.equal(preview.body.appBundleSafety.target, 'Vendor.app/Resources/runtime/feature.js');
    assert.equal(preview.body.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');

    // The engine-only preview (no route, no candidate id) agrees with the route.
    const direct = previewUpdate({
      root, candidateId: check.body.candidateId, activeTasks: 0,
      updateSigningTrust: UPDATE_SIGNING_KIT.updateSigningTrust,
    });
    assert.deepEqual(direct.appBundleSafety, preview.body.appBundleSafety);
  });
});

test('V64 status route static boundary: app.js reuses the exported engine detector (no duplicated bundle scanning)', () => {
  assert.match(APP_SOURCE, /appBundleSafetyForRoot as getUpdateAppBundleSafety/);
  assert.match(APP_SOURCE, /appBundleSafety = status\?\.ok === true \? getUpdateAppBundleSafety\(\{ root \}\) : null/);
  assert.match(APP_SOURCE, /\.\.\.\(appBundleSafety \? \{ appBundleSafety \} : \{\}\)/);
  for (const forbidden of ['bundlePathMarker', 'scanAppTreeForBundle', 'managedRootBundleMarker', 'BUNDLE_PATH_RE', '_CodeSignature', 'signed_app_bundle_updater', 'unsupported_app_bundle']) {
    assert.equal(APP_SOURCE.includes(forbidden), false, `app.js must not duplicate the engine scan/marker literal: ${forbidden}`);
  }
  assert.match(ENGINE_SOURCE, /export function appBundleSafetyForRoot/);
  // The managed-install decision is defined once and called by both preview/apply and the status helper.
  assert.match(ENGINE_SOURCE, /function detectManagedAppBundleRefusal\(l\)/);
  assert.match(ENGINE_SOURCE, /const managedRefusal = detectManagedAppBundleRefusal\(l\);/);
  assert.match(ENGINE_SOURCE, /const refusal = detectManagedAppBundleRefusal\(layoutFor\(rootAbs\)\);/);
  // Read-only helper: no writes / lock / recovery inside its body.
  const helper = ENGINE_SOURCE.slice(ENGINE_SOURCE.indexOf('export function appBundleSafetyForRoot'));
  const helperBody = helper.slice(0, helper.indexOf('\nfunction readInstall'));
  for (const write of ['writeFile', 'writeJson', 'mkdirSync', 'rmSync', 'acquireLock', 'recoverJournal', 'recordAudit']) {
    assert.equal(helperBody.includes(write), false, `appBundleSafetyForRoot must stay read-only (found ${write})`);
  }
});
