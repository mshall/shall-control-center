// V6.4 §9 U04 — host capture-service tests.
//
// The service is exercised against real temporary directories (real path /
// lstat checks are real) with injectable filesystem wrappers, a fixed clock
// and an in-memory audit sink. No screen capture, clipboard read, network call
// or application server is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, lstatSync,
  unlinkSync, readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCaptureService, CAPTURE_SERVICE_VERSION, CAPTURE_SERVICE_ERROR_CODES, CAPTURE_SERVICE_METHODS,
} from '../src/captureService.js';
import * as capturePolicyModule from '../../../packages/shall-product/src/capturePolicy.js';

const NOW0 = Date.parse('2026-12-22T04:00:00.000Z');

function makeWorld() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'shall-capture-service-')));
  const root = join(base, 'workspace');
  const outside = join(base, 'outside');
  const proj = join(root, 'proj');
  mkdirSync(join(proj, 'sub'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  const a = join(proj, 'a.txt');
  writeFileSync(a, 'hello');
  writeFileSync(join(proj, 'b.txt'), 'world!!');
  writeFileSync(join(proj, 'sub', 'c.txt'), 'nested');
  writeFileSync(join(outside, 'secret.txt'), 'secret-outside');
  return {
    base, root, outside, proj, a, b: join(proj, 'b.txt'), sub: join(proj, 'sub'),
    cleanup() { rmSync(base, { recursive: true, force: true }); },
  };
}

function makeService(world, overrides = {}) {
  let now = NOW0;
  const sent = [];
  const counters = { realpath: 0, lstat: 0, authorize: [] };
  const options = {
    roots: { ws1: [world.root] },
    origins: ['https://app.example.com', 'app:com.shall.app'],
    authorize: (payload) => {
      counters.authorize.push(payload);
      return { allowed: true, grantId: 'grant-1' };
    },
    clock: () => now,
    optIn: { finder: true, screenshots: true },
    auditSink: (event) => { sent.push(event); },
    filesystem: {
      realpath: (path) => { counters.realpath += 1; return realpathSync(path); },
      lstat: (path) => { counters.lstat += 1; return lstatSync(path); },
    },
    ...overrides,
  };
  const service = createCaptureService(options);
  return {
    service, sent, counters,
    advance(ms) { now += ms; },
  };
}

function finderBody(world, extra = {}) {
  return {
    workspaceId: 'ws1', action: 'open_with_shall', selection: [world.a], userInitiated: true, ...extra,
  };
}

function shotBody(extra = {}) {
  return {
    workspaceId: 'ws1', action: 'ask_about', origin: 'https://app.example.com', userInitiated: true,
    image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048 }, permission: 'granted', ...extra,
  };
}

function expectCode(fn, code) {
  let caught = null;
  try { fn(); } catch (error) { caught = error; }
  assert.ok(caught, `expected ${code} to be thrown`);
  assert.equal(caught.code, code, caught && caught.stack ? caught.stack : String(caught));
  return caught;
}

// ---------------------------------------------------------------------------

test('capture service: both capture families start opted out and only explicit opt-in enables them', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world, { optIn: undefined });
  assert.equal(CAPTURE_SERVICE_VERSION, 'shall-capture-service-v1');
  assert.deepEqual(service.getOptIn(), { finder: false, screenshots: false });

  expectCode(() => service.previewFinder(finderBody(world)), 'capture/feature-disabled');
  expectCode(() => service.previewScreenshot(shotBody()), 'capture/feature-disabled');
  assert.equal(service.list().length, 0);
  assert.deepEqual(service.audit(), []);

  assert.deepEqual(service.setOptIn({ finder: true }).optIn, { finder: true, screenshots: false });
  assert.equal(service.previewFinder(finderBody(world)).state, 'previewed');
  expectCode(() => service.previewScreenshot(shotBody()), 'capture/feature-disabled');

  assert.deepEqual(service.setOptIn({ screenshots: true }).optIn, { finder: true, screenshots: true });
  assert.equal(service.previewScreenshot(shotBody()).state, 'previewed');
  expectCode(() => service.setOptIn({ finder: 'yes' }), 'capture/invalid-opt-in');
  expectCode(() => service.setOptIn({}), 'capture/invalid-opt-in');
});

test('capture service: previews require an explicit userInitiated flag and reject unknown request fields', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  for (const flag of [undefined, false, 'true', 1]) {
    expectCode(() => service.previewFinder({ ...finderBody(world), userInitiated: flag }), 'capture/user-action-required');
  }
  expectCode(() => service.previewScreenshot({ ...shotBody(), userInitiated: undefined }), 'capture/user-action-required');
  expectCode(() => service.previewScreenshot({ ...shotBody(), userInitiated: false }), 'capture/user-action-required');
  assert.deepEqual(service.list(), []);
  assert.deepEqual(service.audit(), []);

  expectCode(() => service.previewFinder({ ...finderBody(world), roots: [world.root] }), 'capture/invalid-request');
  expectCode(() => service.previewScreenshot({ ...shotBody(), extra: 1 }), 'capture/invalid-request');
  assert.deepEqual(service.list(), []);
  assert.deepEqual(service.audit(), []);
});

test('capture service: finder preview canonicalizes real paths, reports authoritative metadata and has no dispatch yet', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service, counters } = makeService(world);

  const snapshot = service.previewFinder({
    workspaceId: 'ws1', action: 'open_with_shall', userInitiated: true,
    selection: [world.a, { path: world.proj, kind: 'folder' }],
  });
  assert.equal(snapshot.state, 'previewed');
  assert.equal(snapshot.kind, 'finder');
  assert.equal(snapshot.dispatch, null);
  assert.equal(snapshot.consentId, null);
  assert.equal(snapshot.screenshot, null);
  assert.equal(snapshot.destination, null);
  assert.match(snapshot.previewDigest, /^[0-9a-f]{64}$/);

  assert.equal(snapshot.resources.length, 2);
  assert.ok(snapshot.resources[0].path < snapshot.resources[1].path);
  const file = snapshot.resources.find((resource) => resource.path === world.a);
  assert.ok(file);
  assert.equal(file.kind, 'file');
  assert.equal(file.sizeBytes, 5);
  assert.equal(file.name, 'a.txt');
  assert.equal(file.canonicalPath, world.a);
  const folder = snapshot.resources.find((resource) => resource.path === world.proj);
  assert.equal(folder.kind, 'folder');
  assert.equal(folder.sizeBytes, null);

  assert.equal(snapshot.plan.backgroundCapture, false);
  assert.equal(snapshot.plan.clipboardPolling, false);
  assert.equal(snapshot.plan.requiresExplicitConsent, true);
  assert.equal(snapshot.plan.selectedResourcesOnly, true);

  assert.equal(service.getDispatch(snapshot.previewId), null);
  assert.ok(counters.realpath > 0);
  assert.ok(counters.lstat > 0);
  assert.equal(counters.authorize.length, 1);
  assert.equal(counters.authorize[0].operation, 'preview');
  assert.deepEqual(
    counters.authorize[0].resources.map((resource) => resource.path).sort(),
    [world.a, world.proj].sort(),
  );

  // Returned snapshots are defensive copies.
  snapshot.resources[0].path = '/tmp/forged';
  assert.ok(service.getPreview(snapshot.previewId).resources.some((resource) => resource.path === world.a));
  assert.equal(service.list().length, 1);
});

test('capture service: path traversal, relative paths and outside-root selections fail closed before preview', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const cases = [
    [`${world.root}/proj/../proj/a.txt`, 'capture/path-traversal'],
    ['proj/a.txt', 'capture/invalid-path'],
    ['~/proj/a.txt', 'capture/invalid-path'],
    [`${world.root}/proj/%2e%2e/secret.txt`, 'capture/path-traversal'],
    ['/', 'capture/path-outside-roots'],
    [`${world.outside}/secret.txt`, 'capture/path-outside-roots'],
    [`${world.root}-sibling/a.txt`, 'capture/path-outside-roots'],
    [`${world.root}/missing.txt`, 'capture/resource-unavailable'],
  ];
  for (const [path, code] of cases) {
    expectCode(() => service.previewFinder(finderBody(world, { selection: [path] })), code);
  }
  assert.deepEqual(service.list(), []);
  assert.deepEqual(service.audit(), []);
});

test('capture service: symlink escapes are rejected and in-root symlinks preview as their canonical target', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const escapeFile = join(world.proj, 'escape.txt');
  symlinkSync(join(world.outside, 'secret.txt'), escapeFile);
  expectCode(() => service.previewFinder(finderBody(world, { selection: [escapeFile] })), 'capture/path-escape');

  const escapeDir = join(world.proj, 'escape-dir');
  symlinkSync(world.outside, escapeDir);
  expectCode(() => service.previewFinder(finderBody(world, {
    action: 'explain_folder', selection: [{ path: escapeDir, kind: 'folder' }],
  })), 'capture/path-escape');

  const linkToA = join(world.proj, 'link-to-a.txt');
  symlinkSync(world.a, linkToA);
  const snap = service.previewFinder(finderBody(world, { selection: [linkToA] }));
  assert.equal(snap.resources.length, 1);
  assert.equal(snap.resources[0].path, world.a);
  assert.equal(snap.resources[0].canonicalPath, world.a);
  const done = service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true });
  assert.equal(done.dispatch.resources[0].path, world.a);
  assert.equal(done.dispatch.resources[0].canonicalPath, world.a);

  // A selection through a symlinked alias of the approved root still resolves
  // to the canonical root and is accepted.
  const aliasRoot = join(world.base, 'ws-alias');
  symlinkSync(world.root, aliasRoot);
  const viaAlias = service.previewFinder(finderBody(world, {
    selection: [join(aliasRoot, 'proj', 'a.txt')],
  }));
  assert.equal(viaAlias.resources[0].path, world.a);
});

test('capture service: filesystem facts decide kind and size and reject declared mismatches', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  expectCode(() => service.previewFinder(finderBody(world, {
    selection: [{ path: world.a, kind: 'folder' }],
  })), 'capture/resource-kind-mismatch');
  expectCode(() => service.previewFinder(finderBody(world, {
    selection: [{ path: world.a, sizeBytes: 99 }],
  })), 'capture/resource-metadata-mismatch');
  expectCode(() => service.previewFinder(finderBody(world, {
    selection: [{ path: world.proj, kind: 'folder', sizeBytes: 1 }],
  })), 'capture/resource-metadata-mismatch');
  expectCode(() => service.previewFinder(finderBody(world, {
    action: 'review_code', selection: [{ path: world.proj, kind: 'folder' }],
  })), 'capture/resource-kind-not-allowed');

  const link = join(world.proj, 'alias.txt');
  symlinkSync(world.a, link);
  expectCode(() => service.previewFinder(finderBody(world, {
    selection: [world.a, link],
  })), 'capture/duplicate-resource');

  expectCode(() => service.previewFinder(finderBody(world, { action: 'not_an_action' })), 'capture/unknown-action');
  expectCode(() => service.previewScreenshot({ ...shotBody(), action: 'open_with_shall' }), 'capture/kind-mismatch');
  expectCode(() => service.previewFinder({ ...finderBody(world), kind: 'screenshot' }), 'capture/kind-mismatch');

  const snap = service.previewFinder(finderBody(world, {
    action: 'explain_folder', selection: [{ path: world.proj }],
  }));
  assert.equal(snap.resources[0].kind, 'folder');
  assert.equal(snap.resources[0].sizeBytes, null);
});

test('capture service: destinations must be relative and stay inside the canonical root (symlink-safe)', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const base = {
    workspaceId: 'ws1', action: 'add_to_workspace', selection: [world.a], userInitiated: true,
  };
  const snap = service.previewFinder({ ...base, destination: 'proj/new-output.txt' });
  assert.deepEqual(snap.destination, {
    relative: 'proj/new-output.txt', root: world.root, path: join(world.root, 'proj', 'new-output.txt'),
  });
  const done = service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true });
  assert.deepEqual(done.dispatch.destination, snap.destination);

  expectCode(() => service.previewFinder({ ...base, destination: undefined }), 'capture/destination-required');
  expectCode(() => service.previewFinder({ ...base, destination: '../escape.txt' }), 'capture/path-traversal');
  expectCode(() => service.previewFinder({ ...base, destination: '/abs.txt' }), 'capture/invalid-destination');
  expectCode(() => service.previewFinder({ ...base, destination: 'proj/./x' }), 'capture/path-traversal');
  expectCode(() => service.previewFinder(finderBody(world, { destination: 'proj/x.txt' })), 'capture/invalid-request');

  symlinkSync(world.outside, join(world.proj, 'escape-dir'));
  expectCode(() => service.previewFinder({ ...base, destination: 'proj/escape-dir/new.txt' }), 'capture/destination-escape');
  symlinkSync(join(world.outside, 'secret.txt'), join(world.proj, 'escape-file.txt'));
  expectCode(() => service.previewFinder({ ...base, destination: 'proj/escape-file.txt' }), 'capture/destination-escape');

  symlinkSync(world.proj, join(world.root, 'in-root-link'));
  const viaLink = service.previewFinder({ ...base, destination: 'in-root-link/out.txt' });
  assert.equal(viaLink.destination.path, join(world.root, 'in-root-link', 'out.txt'));

  writeFileSync(join(world.proj, 'plain.txt'), 'x');
  expectCode(() => service.previewFinder({ ...base, destination: 'proj/plain.txt/out.txt' }), 'capture/destination-escape');
});

test('capture service: consent needs confirm:true and the exact digest; dispatch is a metadata plan only', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service, counters } = makeService(world);

  const snap = service.previewFinder(finderBody(world));
  const id = snap.previewId;
  expectCode(() => service.consent(id, { digest: snap.previewDigest, confirm: false }), 'capture/confirmation-required');
  expectCode(() => service.consent(id, { digest: snap.previewDigest }), 'capture/confirmation-required');
  expectCode(() => service.consent(id, { digest: '0'.repeat(64), confirm: true }), 'capture/preview-changed');
  expectCode(() => service.consent(id, { digest: snap.previewDigest, confirm: true, extra: 1 }), 'capture/invalid-request');
  expectCode(() => service.consent(id, { digest: 'short', confirm: true }), 'capture/preview-changed');
  assert.equal(service.getPreview(id).state, 'previewed');

  const done = service.consent(id, { digest: snap.previewDigest, confirm: true });
  assert.equal(done.state, 'consented');
  assert.equal(done.dispatch.dispatchId, done.consentId);
  assert.equal(done.dispatch.previewId, id);
  assert.equal(done.dispatch.previewDigest, snap.previewDigest);
  assert.equal(done.dispatch.action, 'open_with_shall');
  assert.equal(done.dispatch.kind, 'finder');
  assert.equal(done.dispatch.workspaceId, 'ws1');
  assert.deepEqual(done.dispatch.resources, snap.resources);
  assert.equal(done.dispatch.grantId, 'grant-1');
  assert.equal(done.dispatch.selectedResourcesOnly, true);
  assert.equal(done.dispatch.backgroundCapture, false);
  assert.equal(done.dispatch.clipboardPolling, false);
  for (const forbidden of ['bytes', 'dataUrl', 'pixels', 'imageData', 'blob', 'clipboard']) {
    assert.equal(forbidden in done.dispatch, false);
  }
  assert.deepEqual(counters.authorize.map((payload) => payload.operation), ['preview', 'dispatch']);
  assert.equal(counters.authorize[1].digest, snap.previewDigest);

  assert.deepEqual(service.getDispatch(id), done.dispatch);
  assert.deepEqual(service.getDispatch(done.consentId), done.dispatch);
  assert.equal(service.getDispatch('unknown'), null);
  const mutable = service.getDispatch(done.consentId);
  mutable.resources[0].path = '/tmp/forged';
  assert.equal(service.getDispatch(done.consentId).resources[0].path, snap.resources[0].path);
  expectCode(() => service.consent(id, { digest: snap.previewDigest, confirm: true }), 'capture/invalid-state');
});

test('capture service: screenshot permission is on-demand; resolving it changes the digest and the old digest is rejected', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const snap = service.previewScreenshot(shotBody({ permission: undefined }));
  assert.equal(snap.permission.required, true);
  assert.equal(snap.permission.state, 'not-determined');
  assert.equal(snap.permission.satisfied, false);
  assert.equal(snap.permission.requestable, true);
  assert.equal(snap.permission.id, 'screen_recording');
  expectCode(() => service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true }), 'capture/permission-required');

  const pending = service.requestPermission(snap.previewId);
  assert.equal(pending.state, 'permission_pending');
  assert.equal(pending.permission.state, 'not-determined');
  assert.ok(pending.permission.requestedAt);
  expectCode(() => service.requestPermission(snap.previewId), 'capture/invalid-state');
  expectCode(() => service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => service.resolvePermission(snap.previewId, { granted: 'yes' }), 'capture/invalid-request');

  const granted = service.resolvePermission(snap.previewId, { granted: true });
  assert.equal(granted.state, 'previewed');
  assert.equal(granted.permission.state, 'granted');
  assert.equal(granted.permission.satisfied, true);
  assert.notEqual(granted.previewDigest, snap.previewDigest);
  expectCode(() => service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true }), 'capture/preview-changed');
  const done = service.consent(snap.previewId, { digest: granted.previewDigest, confirm: true });
  assert.equal(done.state, 'consented');

  // Denied at the permission step: terminal, no dispatch, both audit events present.
  const second = service.previewScreenshot(shotBody({ action: 'create_task', permission: undefined }));
  const pending2 = service.requestPermission(second.previewId);
  assert.equal(pending2.state, 'permission_pending');
  const denied = service.resolvePermission(second.previewId, { granted: false });
  assert.equal(denied.state, 'denied');
  assert.equal(denied.permission.state, 'denied');
  assert.equal(denied.dispatch, null);
  expectCode(() => service.consent(second.previewId, { digest: denied.previewDigest, confirm: true }), 'capture/invalid-state');
  const events = service.audit({ previewId: second.previewId });
  assert.deepEqual(events.map((event) => event.type), [
    'preview_created', 'permission_requested', 'permission_resolved', 'preview_denied',
  ]);
  assert.equal(events.find((event) => event.type === 'preview_denied').detail.by, 'permission');

  // Starting from the OS-denied state does not re-prompt.
  const third = service.previewScreenshot(shotBody({ action: 'identify_issue', permission: 'denied' }));
  expectCode(() => service.requestPermission(third.previewId), 'capture/permission-denied');
  expectCode(() => service.consent(third.previewId, { digest: third.previewDigest, confirm: true }), 'capture/permission-required');

  // Finder actions have no OS permission prompt.
  const finder = service.previewFinder(finderBody(world));
  expectCode(() => service.requestPermission(finder.previewId), 'capture/permission-not-needed');
  assert.equal(finder.permission.state, 'not-required');
  expectCode(() => service.resolvePermission('cp_missing', { granted: true }), 'capture/not-found');
});

test('capture service: screenshot origin allowlist is exact, normalized and rechecked at consent', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  let allowed = ['https://app.example.com', 'app:com.shall.app'];
  const { service } = makeService(world, { origins: () => allowed });

  const snap = service.previewScreenshot(shotBody({ origin: 'HTTPS://APP.EXAMPLE.COM' }));
  assert.equal(snap.screenshot.origin, 'https://app.example.com');
  const appSnap = service.previewScreenshot(shotBody({ origin: 'app:COM.SHALL.APP', action: 'improve_ui' }));
  assert.equal(appSnap.screenshot.origin, 'app:com.shall.app');

  expectCode(() => service.previewScreenshot(shotBody({ origin: 'https://evil.example.com' })), 'capture/origin-not-allowed');
  expectCode(() => service.previewScreenshot(shotBody({ origin: 'https://app.example.com/path' })), 'capture/invalid-origin');
  expectCode(() => service.previewScreenshot(shotBody({ origin: 'javascript:alert(1)' })), 'capture/invalid-origin');
  expectCode(() => service.previewScreenshot(shotBody({ origin: 'app:bad bundle' })), 'capture/invalid-origin');

  allowed = [];
  expectCode(() => service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(service.getPreview(snap.previewId).state, 'revoked');
  assert.equal(service.getDispatch(snap.previewId), null);
  assert.equal(service.audit({ previewId: snap.previewId }).at(-1).type, 'preview_revoked');
});

test('capture service: trusted screenshot metadata and crop/redaction metadata are previewed again before consent', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const metaCalls = [];
  let meta = { mimeType: 'image/png', width: 100, height: 50, byteLength: 333 };
  const { service } = makeService(world, {
    screenshotMeta: (context) => { metaCalls.push(context); return { ...meta }; },
  });

  const body = {
    workspaceId: 'ws1', action: 'ask_about', origin: 'https://app.example.com', userInitiated: true,
    permission: 'granted', crop: { x: 10, y: 5, width: 40, height: 30 },
    redactions: [{ x: 12, y: 8, width: 10, height: 10, reason: 'name field' }],
  };
  const snap = service.previewScreenshot(body);
  assert.equal(snap.screenshot.image.mimeType, 'image/png');
  assert.equal(snap.screenshot.image.width, 100);
  assert.equal(snap.screenshot.image.pixelCount, 5000);
  assert.deepEqual(snap.screenshot.crop, { x: 10, y: 5, width: 40, height: 30 });
  assert.equal(snap.screenshot.redactions.length, 1);
  assert.equal(snap.screenshot.redactions[0].reason, 'name field');
  assert.equal(snap.plan.redactionCount, 1);
  assert.deepEqual(snap.plan.crop, snap.screenshot.crop);
  assert.equal(metaCalls.length, 1);
  assert.equal(metaCalls[0].operation, 'preview');

  const done = service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true });
  assert.equal(done.state, 'consented');
  assert.deepEqual(done.dispatch.screenshot, snap.screenshot);
  assert.equal(metaCalls.length, 2);
  assert.equal(metaCalls[1].operation, 'dispatch');
  assert.equal(metaCalls[1].previewId, snap.previewId);

  // Metadata changed before the user confirmed -> revoked, no dispatch.
  const second = service.previewScreenshot(body);
  meta = { mimeType: 'image/png', width: 120, height: 50, byteLength: 333 };
  const err = expectCode(() => service.consent(second.previewId, {
    digest: second.previewDigest, confirm: true,
  }), 'capture/authorization-revoked');
  assert.equal(err.details.reason, 'screenshot-changed');
  assert.equal(service.getPreview(second.previewId).state, 'revoked');
  assert.equal(service.getDispatch(second.previewId), null);

  // Crop/redaction metadata is part of the digest.
  meta = { mimeType: 'image/png', width: 100, height: 50, byteLength: 333 };
  const a = service.previewScreenshot(body);
  const b = service.previewScreenshot({
    ...body, redactions: [{ x: 12, y: 8, width: 10, height: 10, reason: 'other' }],
  });
  assert.notEqual(a.previewDigest, b.previewDigest);

  const failing = makeService(world, {
    screenshotMeta: () => { throw new Error('no metadata /private/secret'); },
  }).service;
  expectCode(() => failing.previewScreenshot(body), 'capture/metadata-unavailable');
  const asyncMeta = makeService(world, { screenshotMeta: async () => ({ ...meta }) }).service;
  expectCode(() => asyncMeta.previewScreenshot(body), 'capture/metadata-unavailable');
  const nullMeta = makeService(world, { screenshotMeta: () => null }).service;
  expectCode(() => nullMeta.previewScreenshot(body), 'capture/metadata-unavailable');
});

test('capture service: cancel, deny, revoke, revokeAll and opt-in withdrawal invalidate any dispatch', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const p1 = service.previewFinder(finderBody(world));
  const c1 = service.cancel(p1.previewId, { reason: 'user cancelled' });
  assert.equal(c1.state, 'cancelled');
  assert.equal(c1.dispatch, null);
  assert.equal(service.getDispatch(p1.previewId), null);
  expectCode(() => service.consent(p1.previewId, { digest: p1.previewDigest, confirm: true }), 'capture/invalid-state');

  const p2 = service.previewFinder(finderBody(world));
  const d2 = service.deny(p2.previewId, { reason: 'not now' });
  assert.equal(d2.state, 'denied');
  expectCode(() => service.consent(p2.previewId, { digest: p2.previewDigest, confirm: true }), 'capture/invalid-state');

  const p3 = service.previewFinder(finderBody(world));
  const c3 = service.consent(p3.previewId, { digest: p3.previewDigest, confirm: true });
  assert.ok(c3.consentId);
  const cancelled = service.cancel(p3.previewId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.consentId, null);
  assert.equal(service.getDispatch(c3.consentId), null);
  assert.equal(service.getDispatch(p3.previewId), null);

  const p4 = service.previewFinder(finderBody(world));
  const c4 = service.consent(p4.previewId, { digest: p4.previewDigest, confirm: true });
  const revoked = service.revoke(p4.previewId, { reason: 'owner revoked' });
  assert.equal(revoked.state, 'revoked');
  assert.equal(revoked.dispatch, null);
  assert.equal(service.getDispatch(c4.consentId), null);

  const p5 = service.previewFinder(finderBody(world));
  service.consent(p5.previewId, { digest: p5.previewDigest, confirm: true });
  const off = service.setOptIn({ finder: false });
  assert.ok(off.revokedIds.includes(p5.previewId));
  assert.equal(service.getPreview(p5.previewId).state, 'revoked');
  assert.equal(service.getDispatch(p5.previewId), null);
  expectCode(() => service.previewFinder(finderBody(world)), 'capture/feature-disabled');
  service.setOptIn({ finder: true });

  const p6 = service.previewFinder(finderBody(world));
  service.consent(p6.previewId, { digest: p6.previewDigest, confirm: true });
  const all = service.revokeAll({ reason: 'owner panic' });
  assert.ok(all.revokedIds.includes(p6.previewId));
  assert.equal(service.getDispatch(p6.previewId), null);

  expectCode(() => service.cancel(p1.previewId), 'capture/invalid-state');
  expectCode(() => service.revoke(p2.previewId), 'capture/invalid-state');
});

test('capture service: complete/fail close a consented preview exactly once and failure reasons are sanitized', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const p = service.previewFinder(finderBody(world));
  const c = service.consent(p.previewId, { digest: p.previewDigest, confirm: true });
  const completed = service.complete(p.previewId);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.dispatch, null);
  assert.equal(completed.consentId, null);
  assert.equal(completed.outcome.status, 'completed');
  assert.equal(completed.outcome.dispatchId, c.consentId);
  assert.equal(service.getDispatch(c.consentId), null);
  expectCode(() => service.complete(p.previewId), 'capture/invalid-state');
  expectCode(() => service.fail(p.previewId), 'capture/invalid-state');

  const p2 = service.previewFinder(finderBody(world));
  expectCode(() => service.fail(p2.previewId), 'capture/invalid-state');
  expectCode(() => service.complete(p2.previewId), 'capture/invalid-state');
  service.consent(p2.previewId, { digest: p2.previewDigest, confirm: true });
  const failed = service.fail(p2.previewId, {
    reason: 'upload failed: token=super-secret-value Bearer abc.def.ghi',
  });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.dispatch, null);
  assert.equal(failed.outcome.status, 'failed');
  assert.ok(!failed.outcome.reason.includes('super-secret-value'));
  assert.ok(!failed.outcome.reason.includes('abc.def.ghi'));
  assert.ok(failed.outcome.reason.includes('[redacted]'));
  const last = service.audit({ previewId: p2.previewId }).at(-1);
  assert.equal(last.type, 'dispatch_failed');
  assert.equal(last.detail.reason, failed.outcome.reason);
  assert.ok(!JSON.stringify(last).includes('super-secret-value'));
  expectCode(() => service.consent(p2.previewId, { digest: p2.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => service.fail(p2.previewId, { reason: 'again' }), 'capture/invalid-state');

  const p3 = service.previewFinder(finderBody(world));
  service.consent(p3.previewId, { digest: p3.previewDigest, confirm: true });
  expectCode(() => service.fail(p3.previewId, { reason: 'x', extra: true }), 'capture/invalid-request');
});

test('capture service: expiry is lazy, invalidates the dispatch and is audited exactly once', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const harness = makeService(world, { previewTtlMs: 1000 });
  const { service } = harness;

  const p = service.previewFinder(finderBody(world));
  harness.advance(999);
  assert.equal(service.getPreview(p.previewId).state, 'previewed');
  harness.advance(1);
  assert.equal(service.getPreview(p.previewId).state, 'expired');
  assert.equal(service.audit({ previewId: p.previewId, type: 'preview_expired' }).length, 1);
  service.getPreview(p.previewId);
  service.list();
  assert.equal(service.audit({ previewId: p.previewId, type: 'preview_expired' }).length, 1);
  expectCode(() => service.consent(p.previewId, { digest: p.previewDigest, confirm: true }), 'capture/expired');
  assert.equal(service.getDispatch(p.previewId), null);

  const p2 = service.previewFinder(finderBody(world));
  const c2 = service.consent(p2.previewId, { digest: p2.previewDigest, confirm: true });
  assert.ok(c2.consentId);
  harness.advance(1000);
  assert.equal(service.getDispatch(c2.consentId), null);
  assert.equal(service.getPreview(p2.previewId).state, 'expired');

  const p3 = service.previewFinder(finderBody(world));
  harness.advance(1000);
  const pruned = service.pruneExpired();
  assert.ok(pruned.expiredIds.includes(p3.previewId));
  assert.equal(service.audit({ previewId: p3.previewId, type: 'preview_expired' }).length, 1);
  assert.ok(service.list({ state: 'expired' }).some((item) => item.previewId === p3.previewId));
  expectCode(() => service.list({ state: 'nonsense' }), 'capture/invalid-request');
});

test('capture service: consent and completion are not replayable, dispatch reads are stable and the audit sink receives each event once', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service, sent } = makeService(world);

  const p = service.previewFinder(finderBody(world));
  const c = service.consent(p.previewId, { digest: p.previewDigest, confirm: true });
  const d1 = service.getDispatch(c.consentId);
  const d2 = service.getDispatch(c.consentId);
  assert.deepEqual(d1, d2);
  assert.notEqual(d1, d2);
  expectCode(() => service.consent(p.previewId, { digest: p.previewDigest, confirm: true }), 'capture/invalid-state');
  assert.equal(service.getDispatch(c.consentId).dispatchId, c.consentId);

  service.complete(p.previewId);
  assert.equal(service.getDispatch(c.consentId), null);
  expectCode(() => service.complete(p.previewId), 'capture/invalid-state');

  const events = service.audit();
  const seqs = events.map((event) => event.seq);
  assert.equal(new Set(seqs).size, seqs.length);
  assert.ok(seqs.every((seq, index) => index === 0 || seq > seqs[index - 1]));
  assert.deepEqual(sent, events);
  assert.equal(sent.length, events.length);

  const before = service.audit().length;
  service.list();
  service.status();
  service.audit();
  assert.equal(service.audit().length, before);
  assert.deepEqual(sent, service.audit());
  sent[0].type = 'tampered';
  assert.notEqual(service.audit()[0].type, 'tampered');
  assert.equal(service.status().auditSink.delivered, service.audit().length);
  assert.equal(service.status().auditSink.failures, 0);
  assert.equal(service.status().auditSink.configured, true);
  assert.equal(service.status().schema, CAPTURE_SERVICE_VERSION);
});

test('capture service: audit events are redacted, filtered defensively and contain no paths, names or digests', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const p = service.previewFinder(finderBody(world));
  service.consent(p.previewId, { digest: p.previewDigest, confirm: true });
  service.fail(p.previewId, { reason: 'Bearer abc.def.ghi password=hunter2 token=tok_123456' });
  const events = service.audit();
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes(world.root), 'audit leaked an absolute path');
  assert.ok(!serialized.includes('a.txt'), 'audit leaked a resource name');
  assert.ok(!serialized.includes(p.previewDigest), 'audit leaked the digest');
  assert.ok(!serialized.includes('hunter2') && !serialized.includes('tok_123456') && !serialized.includes('abc.def.ghi'));
  const failed = events.at(-1);
  assert.equal(failed.type, 'dispatch_failed');
  assert.ok(failed.detail.reason.includes('[redacted]'));
  assert.ok(failed.detail.reason.length <= 200);
  assert.deepEqual(service.audit({ type: 'dispatch_failed' }), [failed]);
  assert.deepEqual(service.audit({ limit: 1 }), [events.at(-1)]);
  assert.ok(service.audit({ afterSeq: events[0].seq }).every((event) => event.seq > events[0].seq));
  assert.equal(service.audit({ previewId: p.previewId }).length, events.length);
  expectCode(() => service.audit({ limit: 0 }), 'capture/invalid-request');
  expectCode(() => service.audit({ bogus: true }), 'capture/invalid-request');
  const copy = service.audit();
  copy[0].type = 'tampered';
  assert.notEqual(service.audit()[0].type, 'tampered');
});

test('capture service: changed, deleted or symlink-swapped resources are revoked at consent by the host recheck', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  // Deleted after preview.
  const p1 = service.previewFinder(finderBody(world));
  unlinkSync(world.a);
  const e1 = expectCode(() => service.consent(p1.previewId, { digest: p1.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(e1.details.reason, 'path-changed');
  assert.equal(service.getPreview(p1.previewId).state, 'revoked');
  assert.equal(service.getDispatch(p1.previewId), null);

  // Replaced with different content (size changed) after preview.
  writeFileSync(world.a, 'hello, world');
  const p2 = service.previewFinder(finderBody(world));
  writeFileSync(world.a, 'hello, world!!');
  const e2 = expectCode(() => service.consent(p2.previewId, { digest: p2.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(e2.details.reason, 'path-changed');

  // The previewed file is swapped for a symlink that escapes the root.
  writeFileSync(world.a, 'hello');
  const p3 = service.previewFinder(finderBody(world));
  unlinkSync(world.a);
  symlinkSync(join(world.outside, 'secret.txt'), world.a);
  const e3 = expectCode(() => service.consent(p3.previewId, { digest: p3.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(e3.details.reason, 'path-changed');
  assert.equal(service.getPreview(p3.previewId).state, 'revoked');
});

test('capture service: workspace authorization and approved roots are re-evaluated at consent and fail closed', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);

  let allow = true;
  const authCalls = [];
  const { service } = makeService(world, {
    authorize: (payload) => {
      authCalls.push(payload);
      return allow ? { allowed: true, grantId: 'grant-1' } : false;
    },
  });
  const p = service.previewFinder(finderBody(world));
  assert.equal(authCalls[0].operation, 'preview');
  allow = false;
  const err = expectCode(() => service.consent(p.previewId, { digest: p.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(err.details.reason, 'hook-denied');
  assert.equal(service.getPreview(p.previewId).state, 'revoked');
  assert.equal(service.audit({ previewId: p.previewId }).at(-1).type, 'authorization_revoked');

  allow = true;
  let rootsFor = [world.root];
  const { service: s2 } = makeService(world, {
    roots: ({ workspaceId }) => (workspaceId === 'ws1' ? rootsFor : []),
  });
  const p2 = s2.previewFinder(finderBody(world));
  rootsFor = [world.outside];
  const err2 = expectCode(() => s2.consent(p2.previewId, { digest: p2.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(err2.details.reason, 'path-outside-roots');
  assert.equal(s2.getPreview(p2.previewId).state, 'revoked');
  rootsFor = [];
  expectCode(() => s2.previewFinder(finderBody(world)), 'capture/roots-unavailable');

  // A preview-time authorize denial keeps a denied preview record and is audited.
  const denyAll = makeService(world, { authorize: () => ({ allowed: false }) }).service;
  const err3 = expectCode(() => denyAll.previewFinder(finderBody(world)), 'capture/authorization-denied');
  assert.ok(typeof err3.previewId === 'string');
  assert.equal(denyAll.getPreview(err3.previewId).state, 'denied');
  assert.equal(denyAll.list().length, 1);
  assert.equal(denyAll.audit().some((event) => event.type === 'authorization_denied'), true);

  // A missing authorize hook is deny, never allow.
  const noAuth = makeService(world, { authorize: undefined }).service;
  expectCode(() => noAuth.previewFinder(finderBody(world)), 'capture/authorization-denied');
});

test('capture service: a destination symlink created after preview revokes dispatch', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);

  const p = service.previewFinder({
    workspaceId: 'ws1', action: 'add_to_workspace', selection: [world.a], userInitiated: true,
    destination: 'proj/new.txt',
  });
  assert.equal(p.state, 'previewed');
  symlinkSync(join(world.outside, 'secret.txt'), join(world.proj, 'new.txt'));
  const err = expectCode(() => service.consent(p.previewId, { digest: p.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(err.details.reason, 'destination-escape');
  assert.equal(service.getPreview(p.previewId).state, 'revoked');
  assert.equal(service.getDispatch(p.previewId), null);
});

test('capture service: filesystem and policy dependencies are injectable', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);

  const failingFs = makeService(world, {
    filesystem: {
      realpath: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
      lstat: lstatSync,
    },
  }).service;
  expectCode(() => failingFs.previewFinder(finderBody(world)), 'capture/roots-unavailable');

  // The pure policy module namespace can be injected.
  const viaModule = createCaptureService({
    policy: capturePolicyModule,
    roots: { ws1: [world.root] },
    origins: ['https://app.example.com'],
    authorize: () => ({ allowed: true }),
    clock: () => NOW0,
    optIn: { finder: true, screenshots: true },
  });
  assert.equal(viaModule.previewFinder(finderBody(world)).state, 'previewed');

  // A pre-built CapturePolicy instance is accepted; the service still enforces
  // its own real-path / roots / origin checks around it.
  const policyInstance = new capturePolicyModule.CapturePolicy({
    optIn: { finder: true, screenshots: true },
    workspaceRoots: { ws1: [world.root] },
    allowedOrigins: ['https://app.example.com'],
    authorize: () => ({ allowed: true }),
    canonicalizePath: (path) => realpathSync(path),
    now: () => NOW0,
  });
  const viaInstance = createCaptureService({
    policy: policyInstance,
    roots: { ws1: [world.root] },
    origins: ['https://app.example.com'],
    authorize: () => ({ allowed: true }),
    clock: () => NOW0,
  });
  const p2 = viaInstance.previewFinder(finderBody(world));
  const done = viaInstance.consent(p2.previewId, { digest: p2.previewDigest, confirm: true });
  assert.equal(done.state, 'consented');

  expectCode(() => createCaptureService({ policy: {} }), 'capture/invalid-options');
  expectCode(() => createCaptureService({ filesystem: { realpath: 1 } }), 'capture/invalid-options');
  expectCode(() => createCaptureService({ unknown: true }), 'capture/invalid-options');
  expectCode(() => createCaptureService(null), 'capture/invalid-options');
  for (const code of CAPTURE_SERVICE_ERROR_CODES) assert.ok(code.startsWith('capture/'));
});

test('capture service: an audit sink failure never blocks a state transition and is retried without duplicates', (t) => {
  const world = makeWorld();
  t.after(world.cleanup);
  let failNext = true;
  const delivered = [];
  const sink = {
    write(event) {
      if (failNext) {
        const error = new Error('disk/full /private/path');
        error.code = 'EIO';
        throw error;
      }
      delivered.push(event);
    },
  };
  const { service } = makeService(world, { auditSink: sink });
  const p = service.previewFinder(finderBody(world));
  assert.equal(p.state, 'previewed');
  assert.equal(delivered.length, 0);
  let status = service.status();
  assert.ok(status.auditSink.failures >= 1);
  assert.equal(status.auditSink.lastErrorCode, 'EIO');
  assert.ok(!JSON.stringify(status).includes('/private/path'));

  failNext = false;
  const c = service.consent(p.previewId, { digest: p.previewDigest, confirm: true });
  assert.equal(c.state, 'consented');
  assert.deepEqual(delivered, service.audit());
  status = service.status();
  assert.equal(status.auditSink.lastErrorCode, null);
  assert.equal(status.auditSink.delivered, service.audit().length);
  assert.ok(status.auditSink.failures >= 1);
});

test('capture service: module is synchronous, timer-free and performs no capture, clipboard, network or write side effects', (t) => {
  const source = readFileSync(new URL('../src/captureService.js', import.meta.url), 'utf8');
  const imports = source.match(/^import\s.*$/gm) ?? [];
  assert.equal(imports.length, 2);
  assert.match(imports[0], /from 'node:fs'/);
  assert.match(imports[1], /capturePolicy\.js/);
  for (const forbidden of [
    /\bsetInterval\s*\(/, /\bsetTimeout\s*\(/, /requestAnimationFrame/, /navigator\.clipboard/,
    /getDisplayMedia/, /desktopCapturer/, /screencapture/, /child_process/, /\bspawn\s*\(/,
    /\bexecFile\s*\(/, /\bfetch\s*\(/, /WebSocket/, /writeFileSync/, /appendFileSync/, /mkdirSync/,
    /renameSync/, /unlinkSync/,
  ]) {
    assert.doesNotMatch(source, forbidden);
  }

  const world = makeWorld();
  t.after(world.cleanup);
  const { service } = makeService(world);
  assert.equal(Object.isFrozen(service), true);
  for (const name of CAPTURE_SERVICE_METHODS) assert.equal(typeof service[name], 'function', name);
  const snap = service.previewFinder(finderBody(world));
  assert.equal(typeof snap.then, 'undefined');
  const done = service.consent(snap.previewId, { digest: snap.previewDigest, confirm: true });
  assert.equal(typeof done.then, 'undefined');
});
