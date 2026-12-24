// V6.4 §9 — capture policy pure state-machine tests.
//
// All fixtures are synthetic. The suite covers the explicit preview/consent
// gate, selected-resource-only dispatch, path/root/origin authorization,
// on-demand permission, cancellation/denial/revocation, expiry, redaction and
// crop metadata, unexpected input formats, and the redacted event audit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CapturePolicy,
  CapturePolicyError,
  createCapturePolicy,
  CAPTURE_POLICY_VERSION,
  CAPTURE_PREVIEW_SCHEMA,
  CAPTURE_STATES,
  CAPTURE_TERMINAL_STATES,
  CAPTURE_PERMISSION_STATES,
  CAPTURE_LIMITS,
  CAPTURE_GUARANTEES,
  CAPTURE_ACTION_CATALOG,
  CAPTURE_ACTION_IDS,
  CAPTURE_ACTION_LABELS,
  FINDER_ACTIONS,
  SCREENSHOT_ACTIONS,
  normalizeAbsolutePath,
  isPathWithinRoot,
  normalizeFinderSelection,
  normalizeDestination,
  normalizeOrigin,
  normalizeCrop,
  normalizeRedactions,
  sanitizeReason,
} from '../src/capturePolicy.js';

const FIXED = Date.parse('2026-12-21T12:00:00.000Z');
const ROOT = '/Users/owner/Projects/ShallDemo';
const FILE_A = `${ROOT}/src/App.js`;
const FILE_B = `${ROOT}/src/utils.js`;
const FOLDER_A = `${ROOT}/src`;

const FINDER_LABELS = [
  'Open with Vanthor', 'Add to Workspace', 'Analyze Project', 'Review Code', 'Explain Folder',
  'Generate Documentation', 'New Coding Session', 'Import Game Project', 'Ask Vanthor',
];
const SCREENSHOT_LABELS = ['Ask about', 'Improve UI', 'Identify issue', 'Extract text', 'Create task', 'Attach'];

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CapturePolicyError, `expected CapturePolicyError, got ${error && error.name}`);
    assert.equal(error.name, 'CapturePolicyError');
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

function makePolicy(overrides = {}) {
  let now = FIXED;
  const calls = [];
  const policy = new CapturePolicy({
    optIn: { finder: true, screenshots: true },
    workspaceRoots: { ws_1: [ROOT] },
    allowedOrigins: ['https://app.example.com', 'app:com.apple.Safari'],
    authorize: (payload) => {
      calls.push(payload);
      return { allowed: true, grantId: 'grant-default' };
    },
    now: () => now,
    ...overrides,
  });
  return {
    policy,
    calls,
    advance(ms) { now += ms; },
    at: () => now,
  };
}

function finderRequest(overrides = {}) {
  return {
    kind: 'finder',
    action: 'review_code',
    workspaceId: 'ws_1',
    selection: [
      { path: FILE_A, kind: 'file' },
      { path: FILE_B, kind: 'file' },
    ],
    ...overrides,
  };
}

function screenshotRequest(overrides = {}) {
  return {
    kind: 'screenshot',
    action: 'improve_ui',
    workspaceId: 'ws_1',
    origin: 'https://app.example.com',
    image: { mimeType: 'image/png', width: 1440, height: 900, byteLength: 2048 },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// catalog and opt-in
// ---------------------------------------------------------------------------

test('catalog: exactly the nine Finder and six screenshot actions with the required labels', () => {
  assert.deepEqual([...FINDER_ACTIONS], [
    'open_with_shall', 'add_to_workspace', 'analyze_project', 'review_code', 'explain_folder',
    'generate_documentation', 'new_coding_session', 'import_game_project', 'ask_shall',
  ]);
  assert.deepEqual([...SCREENSHOT_ACTIONS], [
    'ask_about', 'improve_ui', 'identify_issue', 'extract_text', 'create_task', 'attach',
  ]);
  assert.deepEqual(FINDER_ACTIONS.map((id) => CAPTURE_ACTION_LABELS[id]), FINDER_LABELS);
  assert.deepEqual(SCREENSHOT_ACTIONS.map((id) => CAPTURE_ACTION_LABELS[id]), SCREENSHOT_LABELS);
  assert.equal(CAPTURE_ACTION_IDS.length, 15);
  assert.equal(new Set(CAPTURE_ACTION_IDS).size, 15);
  for (const id of FINDER_ACTIONS) assert.equal(CAPTURE_ACTION_CATALOG[id].kind, 'finder');
  for (const id of SCREENSHOT_ACTIONS) assert.equal(CAPTURE_ACTION_CATALOG[id].kind, 'screenshot');
  assert.equal(CAPTURE_ACTION_CATALOG.add_to_workspace.label, 'Add to Workspace');
  assert.equal(CAPTURE_ACTION_CATALOG.add_to_workspace.requiresDestination, true);
  assert.equal(CAPTURE_ACTION_CATALOG.import_game_project.requiresDestination, true);
  assert.equal(CAPTURE_ACTION_CATALOG.generate_documentation.requiresDestination, true);
  assert.equal(CAPTURE_ACTION_CATALOG.review_code.requiresDestination, false);
  assert.equal(CAPTURE_ACTION_CATALOG.explain_folder.accepts.includes('file'), false);
  assert.equal(CAPTURE_ACTION_CATALOG.review_code.accepts.includes('folder'), false);
  assert.equal(CAPTURE_POLICY_VERSION, 'shall-capture-policy-v1');
  assert.equal(CAPTURE_PREVIEW_SCHEMA, 'shall.capture-policy.preview.v1');
  for (const state of ['previewed', 'permission_pending', 'consented', 'completed', 'failed', 'cancelled', 'denied', 'revoked', 'expired']) {
    assert.ok(CAPTURE_STATES.includes(state));
  }
  assert.equal(CAPTURE_TERMINAL_STATES.includes('consented'), false);
  assert.equal(CAPTURE_TERMINAL_STATES.includes('permission_pending'), false);
  assert.deepEqual([...CAPTURE_PERMISSION_STATES], ['granted', 'not-determined', 'denied', 'restricted']);
});

test('opt-in: both families are off by default and enabling is explicit per family', () => {
  const off = new CapturePolicy({ authorize: () => true, workspaceRoots: { ws_1: [ROOT] } });
  assert.deepEqual(off.getOptIn(), { finder: false, screenshots: false });
  expectCode(() => off.begin(finderRequest()), 'capture/feature-disabled');
  expectCode(() => off.begin(screenshotRequest()), 'capture/feature-disabled');
  assert.equal(off.listPreviews().length, 0);
  assert.equal(off.listEvents().length, 0);

  const onlyFinder = new CapturePolicy({
    optIn: { finder: true },
    authorize: () => true,
    workspaceRoots: { ws_1: [ROOT] },
    allowedOrigins: ['https://app.example.com'],
  });
  assert.deepEqual(onlyFinder.getOptIn(), { finder: true, screenshots: false });
  assert.equal(onlyFinder.begin(finderRequest()).state, 'previewed');
  expectCode(() => onlyFinder.begin(screenshotRequest()), 'capture/feature-disabled');

  const changed = onlyFinder.setOptIn({ screenshots: true });
  assert.deepEqual(changed.optIn, { finder: true, screenshots: true });
  assert.deepEqual(changed.revokedIds, []);
  assert.equal(onlyFinder.begin(screenshotRequest()).state, 'previewed');
  assert.ok(onlyFinder.listEvents().some((event) => event.type === 'opt_in_changed'));
});

// ---------------------------------------------------------------------------
// every action flows through preview -> consent -> dispatch -> complete
// ---------------------------------------------------------------------------

test('Finder: every action previews, requires consent, dispatches only the selection and completes', () => {
  const h = makePolicy();
  const file = { path: FILE_A, kind: 'file' };
  const folder = { path: FOLDER_A, kind: 'folder' };
  const perAction = {
    open_with_shall: { selection: [file] },
    add_to_workspace: { selection: [file], destination: 'imports/review' },
    analyze_project: { selection: [file] },
    review_code: { selection: [file] },
    explain_folder: { selection: [folder] },
    generate_documentation: { selection: [file], destination: 'docs/review' },
    new_coding_session: { selection: [file] },
    import_game_project: { selection: [folder], destination: 'games/import' },
    ask_shall: { selection: [file] },
  };
  assert.deepEqual(Object.keys(perAction), [...FINDER_ACTIONS]);
  for (const action of FINDER_ACTIONS) {
    const request = finderRequest({ action, ...perAction[action] });
    const preview = h.policy.begin(request);
    assert.equal(preview.state, 'previewed', action);
    assert.equal(preview.action, action);
    assert.equal(preview.label, CAPTURE_ACTION_LABELS[action]);
    assert.equal(preview.dispatch, null);
    assert.equal(preview.consent, null);
    assert.equal(preview.plan.requiresExplicitConsent, true);
    assert.equal(preview.plan.selectedResourcesOnly, true);
    assert.equal(preview.plan.backgroundCapture, false);
    assert.equal(preview.plan.clipboardPolling, false);
    assert.ok(preview.plan.sideEffects.length >= 1);
    assert.deepEqual(
      preview.resources.map((resource) => resource.path),
      perAction[action].selection.map((selected) => selected.path),
    );

    const consented = h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
    assert.equal(consented.state, 'consented', action);
    assert.equal(consented.dispatch.action, action);
    assert.deepEqual(consented.dispatch.resources, preview.resources);
    assert.equal(consented.dispatch.selectedResourcesOnly, true);
    if (perAction[action].destination) {
      assert.equal(consented.dispatch.destination.relative, perAction[action].destination);
      assert.equal(consented.dispatch.destination.root, ROOT);
      assert.equal(consented.dispatch.destination.path, `${ROOT}/${perAction[action].destination}`);
    }
    const completed = h.policy.complete(preview.previewId);
    assert.equal(completed.state, 'completed', action);
    assert.equal(completed.outcome.status, 'completed');
    assert.equal(completed.dispatch, null);
  }
  assert.equal(h.policy.listPreviews().length, 9);
  assert.ok(h.policy.listPreviews().every((preview) => preview.state === 'completed'));
});

test('Screenshot: every action previews and dispatches the reviewed crop/redactions after permission is granted', () => {
  const h = makePolicy();
  for (const action of SCREENSHOT_ACTIONS) {
    const request = screenshotRequest({
      action,
      permission: 'granted',
      crop: { x: 10, y: 20, width: 800, height: 500 },
      redactions: [{ x: 30, y: 40, width: 120, height: 30, reason: 'private text' }],
    });
    const preview = h.policy.begin(request);
    assert.equal(preview.state, 'previewed', action);
    assert.equal(preview.kind, 'screenshot');
    assert.equal(preview.label, CAPTURE_ACTION_LABELS[action]);
    assert.equal(preview.dispatch, null);
    assert.equal(preview.permission.id, 'screen_recording');
    assert.equal(preview.permission.state, 'granted');
    assert.equal(preview.permission.satisfied, true);
    assert.deepEqual(preview.screenshot.crop, { x: 10, y: 20, width: 800, height: 500 });
    assert.equal(preview.screenshot.redactions.length, 1);
    assert.deepEqual(preview.plan.crop, preview.screenshot.crop);
    assert.equal(preview.plan.redactionCount, 1);

    const consented = h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
    assert.equal(consented.state, 'consented', action);
    assert.equal(consented.dispatch.action, action);
    assert.deepEqual(consented.dispatch.screenshot, preview.screenshot);
    assert.deepEqual(consented.dispatch.resources, []);
    assert.equal(h.policy.complete(preview.previewId).state, 'completed');
  }
  assert.equal(h.policy.listPreviews().length, 6);
});

// ---------------------------------------------------------------------------
// preview / consent
// ---------------------------------------------------------------------------

test('preview/consent: explicit confirmation, digest match and selected-resources-only are enforced', () => {
  const h = makePolicy();
  const preview = h.policy.begin(finderRequest());
  assert.equal(preview.state, 'previewed');
  assert.equal(preview.dispatch, null);
  assert.equal(preview.consent, null);
  assert.equal(preview.outcome, null);
  assert.deepEqual(preview.resources.map((resource) => resource.path), [FILE_A, FILE_B]);
  assert.deepEqual(preview.resources.map((resource) => resource.name), ['App.js', 'utils.js']);
  assert.equal(preview.plan.selectedResourcesOnly, true);
  assert.equal(preview.plan.backgroundCapture, false);
  assert.equal(preview.plan.clipboardPolling, false);
  assert.equal(preview.plan.requiresExplicitConsent, true);
  assert.equal(preview.plan.resourceCount, 2);
  assert.equal(preview.plan.permission.required, false);
  assert.equal(preview.permission.state, 'not-required');
  assert.equal(preview.permission.requestable, false);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].operation, 'preview');
  assert.deepEqual(h.calls[0].resources, preview.resources);
  assert.equal(h.calls[0].digest, preview.previewDigest);
  assert.equal(h.policy.listEvents().some((event) => event.type === 'permission_requested'), false);

  const id = preview.previewId;
  expectCode(() => h.policy.consent(id, { digest: preview.previewDigest, confirm: false }), 'capture/confirmation-required');
  expectCode(() => h.policy.consent(id, { digest: preview.previewDigest }), 'capture/confirmation-required');
  expectCode(() => h.policy.consent(id, { digest: preview.previewDigest, confirm: 'yes' }), 'capture/confirmation-required');
  expectCode(() => h.policy.consent(id, { digest: '0'.repeat(64), confirm: true }), 'capture/preview-changed');
  expectCode(() => h.policy.consent(id, { digest: 'abc', confirm: true }), 'capture/preview-changed');
  // Extra resources cannot be smuggled through the consent call.
  expectCode(() => h.policy.consent(id, {
    digest: preview.previewDigest, confirm: true, resources: [{ path: `${ROOT}/src/extra.js` }],
  }), 'capture/invalid-request');
  expectCode(() => h.policy.consent(id, { digest: preview.previewDigest, confirm: true, selection: [] }), 'capture/invalid-request');
  assert.equal(h.policy.getPreview(id).state, 'previewed');
  assert.equal(h.policy.getPreview(id).dispatch, null);
  assert.equal(h.calls.length, 1);

  const consented = h.policy.consent(id, { digest: preview.previewDigest, confirm: true });
  assert.equal(consented.state, 'consented');
  assert.ok(consented.dispatch);
  assert.equal(consented.dispatch.previewId, id);
  assert.equal(consented.dispatch.previewDigest, preview.previewDigest);
  assert.deepEqual(consented.dispatch.resources, preview.resources);
  assert.equal(consented.dispatch.selectedResourcesOnly, true);
  assert.equal(consented.dispatch.backgroundCapture, false);
  assert.equal(consented.dispatch.clipboardPolling, false);
  assert.equal(consented.dispatch.grantId, 'grant-default');
  assert.equal(consented.consent.digest, preview.previewDigest);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].operation, 'dispatch');
  assert.deepEqual(h.calls[1].resources, preview.resources);
  expectCode(() => h.policy.consent(id, { digest: consented.previewDigest, confirm: true }), 'capture/invalid-state');

  const completed = h.policy.complete(id);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.dispatch, null);
  assert.equal(completed.outcome.status, 'completed');
  assert.equal(completed.outcome.dispatchId, consented.dispatch.dispatchId);
  assert.equal(completed.consent.digest, preview.previewDigest);
  expectCode(() => h.policy.consent(id, { digest: completed.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => h.policy.complete(id), 'capture/invalid-state');
});

// ---------------------------------------------------------------------------
// state machine terminal states
// ---------------------------------------------------------------------------

test('state machine: denial, cancellation, completion and failure are fail-closed', () => {
  const h = makePolicy();

  const deniedPreview = h.policy.begin(finderRequest());
  const denied = h.policy.deny(deniedPreview.previewId, { reason: 'not now' });
  assert.equal(denied.state, 'denied');
  assert.equal(denied.dispatch, null);
  assert.equal(denied.closed.state, 'denied');
  assert.equal(denied.closed.by, 'user');
  assert.equal(denied.closed.reason, 'not now');
  expectCode(() => h.policy.consent(deniedPreview.previewId, { digest: denied.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => h.policy.revoke(deniedPreview.previewId), 'capture/invalid-state');

  const cancelPreview = h.policy.begin(finderRequest());
  const cancelled = h.policy.cancel(cancelPreview.previewId, { reason: 'user pressed escape' });
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.dispatch, null);
  assert.equal(cancelled.closed.code, 'cancelled');
  assert.equal(cancelled.closed.reason, 'user pressed escape');
  expectCode(() => h.policy.consent(cancelPreview.previewId, { digest: cancelled.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => h.policy.cancel(cancelPreview.previewId), 'capture/invalid-state');

  const unConsented = h.policy.begin(finderRequest());
  expectCode(() => h.policy.complete(unConsented.previewId), 'capture/invalid-state');
  expectCode(() => h.policy.fail(unConsented.previewId), 'capture/invalid-state');

  const failPreview = h.policy.begin(finderRequest());
  h.policy.consent(failPreview.previewId, { digest: failPreview.previewDigest, confirm: true });
  const failed = h.policy.fail(failPreview.previewId, { reason: 'host write failed' });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.dispatch, null);
  assert.equal(failed.outcome.status, 'failed');
  assert.equal(failed.outcome.reason, 'host write failed');
  assert.equal(failed.closed.code, 'dispatch-failed');
  expectCode(() => h.policy.complete(failPreview.previewId), 'capture/invalid-state');
  expectCode(() => h.policy.fail(failPreview.previewId), 'capture/invalid-state');

  const cancelConsented = h.policy.begin(finderRequest());
  const consented = h.policy.consent(cancelConsented.previewId, { digest: cancelConsented.previewDigest, confirm: true });
  assert.ok(consented.dispatch);
  const cancelledAfterConsent = h.policy.cancel(cancelConsented.previewId);
  assert.equal(cancelledAfterConsent.state, 'cancelled');
  assert.equal(cancelledAfterConsent.dispatch, null);
  expectCode(() => h.policy.complete(cancelConsented.previewId), 'capture/invalid-state');

  const types = h.policy.listEvents().map((event) => event.type);
  for (const type of ['preview_denied', 'preview_cancelled', 'dispatch_failed']) assert.ok(types.includes(type), type);
  assert.equal(types.includes('consent_granted'), true);
  assert.equal(types.includes('dispatch_completed'), false);
});

// ---------------------------------------------------------------------------
// permission on demand
// ---------------------------------------------------------------------------

test('permission: screenshot permission is requested only on demand and denial blocks dispatch', () => {
  const h = makePolicy();
  const preview = h.policy.begin(screenshotRequest());
  assert.equal(preview.state, 'previewed');
  assert.equal(preview.permission.state, 'not-determined');
  assert.equal(preview.permission.required, true);
  assert.equal(preview.permission.satisfied, false);
  assert.equal(preview.permission.requestable, true);
  assert.equal(preview.permission.requestedAt, null);
  assert.equal(preview.permission.resolvedAt, null);
  assert.equal(h.policy.listEvents().filter((event) => event.type === 'permission_requested').length, 0);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].operation, 'preview');
  expectCode(() => h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true }), 'capture/permission-required');
  assert.equal(h.policy.getPreview(preview.previewId).state, 'previewed');
  assert.equal(h.calls.length, 1);

  const pending = h.policy.requestPermission(preview.previewId);
  assert.equal(pending.state, 'permission_pending');
  assert.equal(pending.permission.requestedAt, new Date(FIXED).toISOString());
  assert.equal(pending.permission.requestable, false);
  assert.equal(h.policy.listEvents().filter((event) => event.type === 'permission_requested').length, 1);
  expectCode(() => h.policy.consent(preview.previewId, { digest: pending.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => h.policy.requestPermission(preview.previewId), 'capture/invalid-state');

  const granted = h.policy.resolvePermission(preview.previewId, { granted: true });
  assert.equal(granted.state, 'previewed');
  assert.equal(granted.permission.state, 'granted');
  assert.equal(granted.permission.satisfied, true);
  assert.equal(granted.permission.requestable, false);
  assert.notEqual(granted.previewDigest, preview.previewDigest);
  assert.equal(pending.previewDigest, preview.previewDigest);
  assert.notEqual(granted.previewDigest, pending.previewDigest);
  expectCode(() => h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true }), 'capture/preview-changed');
  const consented = h.policy.consent(preview.previewId, { digest: granted.previewDigest, confirm: true });
  assert.equal(consented.state, 'consented');
  assert.ok(consented.dispatch);
  expectCode(() => h.policy.requestPermission(preview.previewId), 'capture/invalid-state');

  const alreadyGranted = h.policy.begin(screenshotRequest({ permission: 'granted' }));
  expectCode(() => h.policy.requestPermission(alreadyGranted.previewId), 'capture/permission-not-needed');
  assert.equal(h.policy.getPreview(alreadyGranted.previewId).state, 'previewed');

  const finderPreview = h.policy.begin(finderRequest());
  expectCode(() => h.policy.requestPermission(finderPreview.previewId), 'capture/permission-not-needed');

  const deniedPreview = h.policy.begin(screenshotRequest());
  h.policy.requestPermission(deniedPreview.previewId);
  const denied = h.policy.resolvePermission(deniedPreview.previewId, { granted: false });
  assert.equal(denied.state, 'denied');
  assert.equal(denied.permission.state, 'denied');
  assert.equal(denied.dispatch, null);
  assert.equal(denied.closed.by, 'permission');
  assert.ok(h.policy.listEvents({ previewId: deniedPreview.previewId }).some((event) => event.type === 'preview_denied'));
  expectCode(() => h.policy.consent(deniedPreview.previewId, { digest: denied.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => h.policy.resolvePermission(deniedPreview.previewId, { granted: true }), 'capture/invalid-state');

  const hardDenied = h.policy.begin(screenshotRequest({ permission: 'denied' }));
  assert.equal(hardDenied.state, 'previewed');
  assert.equal(hardDenied.permission.satisfied, false);
  assert.equal(hardDenied.permission.requestable, false);
  expectCode(() => h.policy.requestPermission(hardDenied.previewId), 'capture/permission-denied');
  expectCode(() => h.policy.consent(hardDenied.previewId, { digest: hardDenied.previewDigest, confirm: true }), 'capture/permission-required');
  assert.equal(h.policy.getPreview(hardDenied.previewId).state, 'previewed');

  const restricted = h.policy.begin(screenshotRequest({ permission: 'restricted' }));
  expectCode(() => h.policy.requestPermission(restricted.previewId), 'capture/permission-denied');
  expectCode(() => h.policy.resolvePermission(restricted.previewId, { granted: true }), 'capture/invalid-state');
});

// ---------------------------------------------------------------------------
// expiry
// ---------------------------------------------------------------------------

test('expiry: a stale preview cannot be consented and expires exactly once', () => {
  const h = makePolicy();
  const preview = h.policy.begin(finderRequest());
  assert.equal(Date.parse(preview.expiresAt) - Date.parse(preview.createdAt), CAPTURE_LIMITS.defaultPreviewTtlMs);
  h.advance(CAPTURE_LIMITS.defaultPreviewTtlMs - 1);
  assert.equal(h.policy.getPreview(preview.previewId).state, 'previewed');
  assert.equal(h.policy.getPreview(preview.previewId).updatedAt, new Date(FIXED).toISOString());
  h.advance(1);
  expectCode(() => h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true }), 'capture/expired');
  const expired = h.policy.getPreview(preview.previewId);
  assert.equal(expired.state, 'expired');
  assert.equal(expired.dispatch, null);
  assert.equal(expired.closed.code, 'preview-expired');
  const expiryTime = new Date(FIXED + CAPTURE_LIMITS.defaultPreviewTtlMs).toISOString();
  assert.equal(expired.updatedAt, expiryTime);
  assert.equal(h.policy.listEvents({ previewId: preview.previewId, type: 'preview_expired' }).length, 1);
  assert.equal(h.policy.getPreview(preview.previewId).updatedAt, expiryTime);
  assert.equal(h.policy.listEvents({ previewId: preview.previewId, type: 'preview_expired' }).length, 1);
  expectCode(() => h.policy.consent(preview.previewId, { digest: expired.previewDigest, confirm: true }), 'capture/expired');
  expectCode(() => h.policy.cancel(preview.previewId), 'capture/expired');
  assert.equal(h.policy.listPreviews()[0].state, 'expired');

  const second = h.policy.begin(finderRequest());
  h.advance(CAPTURE_LIMITS.defaultPreviewTtlMs + 10);
  const pruned = h.policy.pruneExpired();
  assert.ok(pruned.expiredIds.includes(second.previewId));
  assert.equal(h.policy.getPreview(second.previewId).state, 'expired');
  assert.deepEqual(h.policy.pruneExpired().expiredIds, []);
  assert.equal(h.policy.getPreview('cp_missing'), null);
  expectCode(() => h.policy.consent('cp_missing', { digest: '0'.repeat(64), confirm: true }), 'capture/not-found');
});

// ---------------------------------------------------------------------------
// path boundaries, traversal and symlinks
// ---------------------------------------------------------------------------

test('paths: traversal, root-prefix escape, relative paths and malformed paths fail closed', () => {
  const h = makePolicy();
  const badPaths = [
    [`${ROOT}/../escape.js`, 'capture/path-traversal'],
    [`${ROOT}/src/../../escape.js`, 'capture/path-traversal'],
    [`${ROOT}/src/./a.js`, 'capture/path-traversal'],
    [`${ROOT}/%2e%2e/escape.js`, 'capture/path-traversal'],
    [`${ROOT}/src/%2E%2E/escape.js`, 'capture/path-traversal'],
    [`${ROOT}/src/%2f..%2fescape.js`, 'capture/path-traversal'],
    ['src/App.js', 'capture/invalid-path'],
    [`${ROOT}\\src\\App.js`, 'capture/invalid-path'],
    [`${ROOT}/src//App.js`, 'capture/invalid-path'],
    [`${ROOT}/src/App.js\0`, 'capture/invalid-path'],
    [`~/${ROOT.slice(1)}`, 'capture/invalid-path'],
    [`/${'a'.repeat(4097)}`, 'capture/invalid-path'],
  ];
  for (const [path, code] of badPaths) {
    expectCode(() => h.policy.begin(finderRequest({ selection: [{ path, kind: 'file' }] })), code);
  }
  assert.equal(h.policy.listPreviews().length, 0);

  for (const path of [
    `${ROOT}-evil/file.js`,
    `${ROOT}2/file.js`,
    '/Users/owner/Projects/Other/file.js',
    '/etc/passwd',
    '/',
  ]) {
    expectCode(() => h.policy.begin(finderRequest({ selection: [{ path, kind: 'file' }] })), 'capture/path-outside-roots');
  }
  assert.equal(h.policy.listPreviews().length, 0);

  assert.equal(isPathWithinRoot(`${ROOT}/src`, ROOT), true);
  assert.equal(isPathWithinRoot(ROOT, ROOT), true);
  assert.equal(isPathWithinRoot(`${ROOT}-evil/src`, ROOT), false);
  assert.equal(isPathWithinRoot('/etc/passwd', ROOT), false);
  assert.throws(() => isPathWithinRoot(`${ROOT}/../x`, ROOT), (error) => error.code === 'capture/path-traversal');
  assert.equal(normalizeAbsolutePath(`${ROOT}/src/`), `${ROOT}/src`);
  assert.equal(normalizeAbsolutePath('/'), '/');

  expectCode(() => h.policy.begin(finderRequest({ selection: [] })), 'capture/invalid-selection');
  expectCode(() => h.policy.begin(finderRequest({ selection: 'not-an-array' })), 'capture/invalid-selection');
  expectCode(() => h.policy.begin(finderRequest({
    selection: [{ path: FILE_A, kind: 'file' }, { path: `${FILE_A}/`, kind: 'file' }],
  })), 'capture/duplicate-resource');
  const tooMany = Array.from({ length: CAPTURE_LIMITS.maxResources + 1 }, (_, index) => ({ path: `${ROOT}/src/f${index}.js`, kind: 'file' }));
  expectCode(() => h.policy.begin(finderRequest({ selection: tooMany })), 'capture/selection-too-large');

  const trailing = h.policy.begin(finderRequest({ selection: [{ path: `${ROOT}/src/`, kind: 'file' }] }));
  assert.equal(trailing.resources[0].path, `${ROOT}/src`);
  assert.equal(trailing.resources[0].name, 'src');

  const reversed = h.policy.begin(finderRequest({
    selection: [{ path: FILE_B, kind: 'file' }, { path: FILE_A, kind: 'file' }],
  }));
  const forward = h.policy.begin(finderRequest());
  assert.deepEqual(reversed.resources.map((resource) => resource.path), [FILE_A, FILE_B]);
  assert.equal(reversed.previewDigest, forward.previewDigest);
});

test('roots: missing or filesystem-root boundaries fail closed; the workspace root itself may be selected', () => {
  const noRoots = new CapturePolicy({ optIn: { finder: true }, authorize: () => true });
  expectCode(() => noRoots.begin(finderRequest()), 'capture/roots-unavailable');

  const emptyRoots = new CapturePolicy({
    optIn: { finder: true }, authorize: () => true, workspaceRoots: { ws_1: [] },
  });
  expectCode(() => emptyRoots.begin(finderRequest()), 'capture/roots-unavailable');

  const filesystemRoot = new CapturePolicy({
    optIn: { finder: true }, authorize: () => true, workspaceRoots: { ws_1: ['/'] },
  });
  expectCode(() => filesystemRoot.begin(finderRequest()), 'capture/roots-unavailable');

  const traversalRoot = new CapturePolicy({
    optIn: { finder: true }, authorize: () => true, workspaceRoots: { ws_1: [`${ROOT}/../other`] },
  });
  expectCode(() => traversalRoot.begin(finderRequest()), 'capture/roots-unavailable');

  const fnPolicy = new CapturePolicy({
    optIn: { finder: true },
    authorize: () => true,
    workspaceRoots: ({ workspaceId }) => (workspaceId === 'ws_1' ? [ROOT] : []),
  });
  assert.equal(fnPolicy.begin(finderRequest()).state, 'previewed');
  expectCode(() => fnPolicy.begin(finderRequest({ workspaceId: 'ws_unknown' })), 'capture/roots-unavailable');

  const h = makePolicy();
  const rootItself = h.policy.begin(finderRequest({ action: 'explain_folder', selection: [{ path: ROOT, kind: 'folder' }] }));
  assert.equal(rootItself.state, 'previewed');
  assert.equal(rootItself.resources[0].path, ROOT);
  expectCode(() => h.policy.begin(finderRequest({ workspaceId: 'ws_unknown' })), 'capture/roots-unavailable');
});

test('canonicalize: symlink escape and retargeting are blocked at preview and consent', () => {
  const linkPath = `${ROOT}/src/link.js`;
  const mapping = new Map();
  const h = makePolicy({ canonicalizePath: (path) => {
    if (path === `${ROOT}/src/throws.js`) throw new Error('EACCES /secret/detail');
    return mapping.get(path) ?? path;
  } });

  mapping.set(linkPath, '/etc/passwd');
  expectCode(() => h.policy.begin(finderRequest({ selection: [{ path: linkPath, kind: 'file' }] })), 'capture/path-escape');
  mapping.set(linkPath, `${ROOT}-evil/target.js`);
  expectCode(() => h.policy.begin(finderRequest({ selection: [{ path: linkPath, kind: 'file' }] })), 'capture/path-escape');
  mapping.set(linkPath, 'relative/target.js');
  expectCode(() => h.policy.begin(finderRequest({ selection: [{ path: linkPath, kind: 'file' }] })), 'capture/path-escape');
  expectCode(() => h.policy.begin(finderRequest({ selection: [{ path: `${ROOT}/src/throws.js`, kind: 'file' }] })), 'capture/path-escape');
  assert.equal(h.policy.listPreviews().length, 0);

  mapping.set(linkPath, `${ROOT}/real/inside.js`);
  const preview = h.policy.begin(finderRequest({ selection: [{ path: linkPath, kind: 'file' }] }));
  assert.equal(preview.resources[0].path, linkPath);
  assert.equal(preview.resources[0].canonicalPath, `${ROOT}/real/inside.js`);

  mapping.set(linkPath, `${ROOT}/real/moved.js`);
  expectCode(() => h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true }), 'capture/authorization-revoked');
  const revoked = h.policy.getPreview(preview.previewId);
  assert.equal(revoked.state, 'revoked');
  assert.equal(revoked.dispatch, null);
  const events = h.policy.listEvents({ previewId: preview.previewId });
  assert.ok(events.some((event) => event.type === 'authorization_revoked' && event.detail.reason === 'path-changed'));

  mapping.set(linkPath, `${ROOT}/real/inside.js`);
  const second = h.policy.begin(finderRequest({ selection: [{ path: linkPath, kind: 'file' }] }));
  assert.equal(second.state, 'previewed');
  mapping.set(linkPath, '/etc/hosts');
  expectCode(() => h.policy.consent(second.previewId, { digest: second.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(h.policy.getPreview(second.previewId).state, 'revoked');
});

// ---------------------------------------------------------------------------
// authorization hooks and revocation
// ---------------------------------------------------------------------------

test('authorization hook: preview and dispatch are both gated; throws, async and non-boolean answers deny', () => {
  const seen = [];
  const h = makePolicy({
    authorize: (payload) => {
      seen.push(payload);
      if (payload.operation === 'preview') return { allowed: true, grantId: 'grant-preview' };
      return { allowed: true, grantId: 'grant-dispatch' };
    },
  });
  const preview = h.policy.begin(finderRequest());
  assert.equal(seen.length, 1);
  assert.equal(seen[0].operation, 'preview');
  assert.equal(seen[0].action, 'review_code');
  assert.equal(seen[0].kind, 'finder');
  assert.equal(seen[0].workspaceId, 'ws_1');
  assert.equal(seen[0].previewId, preview.previewId);
  assert.equal(seen[0].digest, preview.previewDigest);
  assert.deepEqual(seen[0].resources, preview.resources);
  assert.equal(seen[0].screenshot, null);
  assert.equal(seen[0].destination, null);
  assert.equal(seen[0].permission.required, false);
  assert.equal(preview.authorization.preview.grantId, 'grant-preview');
  assert.equal(preview.authorization.dispatch, null);

  const consented = h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].operation, 'dispatch');
  assert.deepEqual(seen[1].resources, preview.resources);
  assert.equal(consented.dispatch.grantId, 'grant-dispatch');
  assert.equal(consented.authorization.dispatch.grantId, 'grant-dispatch');

  // Screenshot authorization payload carries the reviewed screenshot metadata.
  const shot = h.policy.begin(screenshotRequest({ permission: 'granted', crop: { x: 1, y: 2, width: 300, height: 200 } }));
  assert.equal(seen.at(-1).kind, 'screenshot');
  assert.equal(seen.at(-1).screenshot.origin, 'https://app.example.com');
  assert.deepEqual(seen.at(-1).screenshot.crop, { x: 1, y: 2, width: 300, height: 200 });
  assert.deepEqual(seen.at(-1).resources, []);
  assert.equal(shot.state, 'previewed');

  const noHook = new CapturePolicy({
    optIn: { finder: true }, workspaceRoots: { ws_1: [ROOT] },
  });
  let error;
  try {
    noHook.begin(finderRequest());
  } catch (caught) {
    error = caught;
  }
  assert.equal(error.code, 'capture/authorization-denied');
  assert.equal(typeof error.previewId, 'string');
  assert.equal(noHook.getPreview(error.previewId).state, 'denied');
  assert.equal(noHook.getPreview(error.previewId).dispatch, null);
  assert.deepEqual(noHook.listEvents({ previewId: error.previewId }).map((event) => event.type), ['preview_created', 'authorization_denied']);

  for (const answer of [false, { allowed: false }, { allowed: 1 }, { allowed: 'true' }, 'yes', null, { allowed: true, grantId: 5 }]) {
    const denied = makePolicy({ authorize: () => answer });
    expectCode(() => denied.policy.begin(finderRequest()), 'capture/authorization-denied');
  }

  const asyncDenied = makePolicy({ authorize: async () => true });
  expectCode(() => asyncDenied.policy.begin(finderRequest()), 'capture/authorization-denied');

  const throwing = makePolicy({ authorize: () => { throw new Error('Bearer top-secret-token should not leak'); } });
  try {
    throwing.policy.begin(finderRequest());
    assert.fail('expected denial');
  } catch (caught) {
    assert.equal(caught.code, 'capture/authorization-denied');
    assert.equal(caught.message.includes('top-secret-token'), false);
  }
  assert.equal(JSON.stringify(throwing.policy.listEvents()).includes('top-secret-token'), false);
});

test('revocation: hook denial after preview and dynamic root revocation block dispatch', () => {
  let allow = true;
  const h = makePolicy({ authorize: () => (allow ? { allowed: true } : { allowed: false }) });
  const preview = h.policy.begin(finderRequest());
  allow = false;
  expectCode(() => h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true }), 'capture/authorization-revoked');
  const revoked = h.policy.getPreview(preview.previewId);
  assert.equal(revoked.state, 'revoked');
  assert.equal(revoked.dispatch, null);
  assert.equal(revoked.closed.by, 'authorization');
  assert.equal(revoked.closed.code, 'capture/authorization-revoked');
  assert.ok(h.policy.listEvents({ previewId: preview.previewId }).some((event) => event.type === 'authorization_revoked'
    && event.detail.operation === 'dispatch'));
  expectCode(() => h.policy.consent(preview.previewId, { digest: revoked.previewDigest, confirm: true }), 'capture/invalid-state');
  expectCode(() => h.policy.complete(preview.previewId), 'capture/invalid-state');

  let roots = [ROOT];
  const rootPolicy = makePolicy({ workspaceRoots: () => roots });
  const withDestination = rootPolicy.policy.begin(finderRequest({
    action: 'add_to_workspace', destination: 'imports/review',
  }));
  roots = [];
  expectCode(() => rootPolicy.policy.consent(withDestination.previewId, {
    digest: withDestination.previewDigest, confirm: true,
  }), 'capture/authorization-revoked');
  assert.equal(rootPolicy.policy.getPreview(withDestination.previewId).state, 'revoked');
  assert.ok(rootPolicy.policy.listEvents({ previewId: withDestination.previewId })
    .some((event) => event.type === 'authorization_revoked' && event.detail.reason === 'roots-unavailable'));

  roots = [ROOT];
  const second = rootPolicy.policy.begin(finderRequest());
  roots = [`${ROOT}-other`];
  expectCode(() => rootPolicy.policy.consent(second.previewId, { digest: second.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(rootPolicy.policy.getPreview(second.previewId).state, 'revoked');
});

// ---------------------------------------------------------------------------
// screenshot origin
// ---------------------------------------------------------------------------

test('origin: screenshot origins must be exact, well formed and allowlisted; live allowlist revocation blocks consent', () => {
  const h = makePolicy();
  for (const origin of [
    'https://app.example.com/base',
    'https://app.example.com/?q=1',
    'https://app.example.com/#frag',
    'https://user:pw@app.example.com',
    'javascript:alert(1)',
    'file:///tmp/shot.png',
    'data:image/png;base64,AAAA',
    'not a url',
    'app:',
    'app:com.apple.Safari/evil',
  ]) {
    expectCode(() => h.policy.begin(screenshotRequest({ origin })), 'capture/invalid-origin');
  }
  expectCode(() => h.policy.begin(screenshotRequest({ origin: 'https://evil.example.com' })), 'capture/origin-not-allowed');
  expectCode(() => h.policy.begin(screenshotRequest({ origin: 'http://app.example.com' })), 'capture/origin-not-allowed');
  expectCode(() => h.policy.begin(screenshotRequest({ origin: 'app:com.evil.App' })), 'capture/origin-not-allowed');
  expectCode(() => h.policy.begin(screenshotRequest({ origin: undefined })), 'capture/invalid-origin');
  assert.equal(h.policy.listPreviews().length, 0);

  for (const origin of [
    'https://app.example.com',
    'https://app.example.com/',
    'https://APP.EXAMPLE.COM:443',
    'app:com.apple.Safari',
    'app:COM.APPLE.SAFARI',
  ]) {
    const preview = h.policy.begin(screenshotRequest({ origin, permission: 'granted' }));
    assert.equal(preview.state, 'previewed', origin);
  }
  assert.equal(h.policy.begin(screenshotRequest({ origin: 'https://app.example.com', permission: 'granted' })).screenshot.origin, 'https://app.example.com');
  assert.equal(h.policy.begin(screenshotRequest({ origin: 'app:com.apple.Safari', permission: 'granted' })).screenshot.origin, 'app:com.apple.safari');
  assert.equal(h.policy.begin(screenshotRequest({ origin: 'https://APP.EXAMPLE.COM:443', permission: 'granted' })).screenshot.origin, 'https://app.example.com');

  const noAllowlist = new CapturePolicy({
    optIn: { screenshots: true }, authorize: () => true,
  });
  expectCode(() => noAllowlist.begin(screenshotRequest()), 'capture/origin-not-allowed');

  const fnAllowlist = new CapturePolicy({
    optIn: { screenshots: true },
    authorize: () => true,
    allowedOrigins: ({ workspaceId }) => (workspaceId === 'ws_1' ? ['https://app.example.com'] : []),
  });
  assert.equal(fnAllowlist.begin(screenshotRequest()).state, 'previewed');
  expectCode(() => fnAllowlist.begin(screenshotRequest({ workspaceId: 'ws_other' })), 'capture/origin-not-allowed');

  let origins = ['https://app.example.com'];
  const dynamic = makePolicy({ allowedOrigins: () => origins });
  const preview = dynamic.policy.begin(screenshotRequest({ permission: 'granted' }));
  origins = ['https://other.example.com'];
  expectCode(() => dynamic.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true }), 'capture/authorization-revoked');
  assert.equal(dynamic.policy.getPreview(preview.previewId).state, 'revoked');
  assert.ok(dynamic.policy.listEvents({ previewId: preview.previewId }).some((event) => event.type === 'authorization_revoked'
    && event.detail.reason === 'origin-revoked'));

  const throwing = makePolicy({ allowedOrigins: () => { throw new Error('lookup failed'); } });
  expectCode(() => throwing.policy.begin(screenshotRequest()), 'capture/origin-not-allowed');

  assert.equal(normalizeOrigin('https://Example.com:443/'), 'https://example.com');
  assert.equal(normalizeOrigin('app:com.Example.App'), 'app:com.example.app');
  assert.throws(() => normalizeOrigin('ftp://example.com'), (error) => error.code === 'capture/invalid-origin');
});

// ---------------------------------------------------------------------------
// screenshot crop / redaction metadata and formats
// ---------------------------------------------------------------------------

test('screenshot metadata: crop and redaction rectangles are normalized, validated and included in the plan', () => {
  const h = makePolicy();
  const preview = h.policy.begin(screenshotRequest({
    permission: 'granted',
    crop: { x: 100, y: 50, width: 800, height: 500 },
    redactions: [
      { x: 120, y: 80, width: 200, height: 40, reason: 'account email' },
      { x: 820, y: 60, width: 20, height: 20 },
    ],
  }));
  assert.deepEqual(preview.screenshot.crop, { x: 100, y: 50, width: 800, height: 500 });
  assert.equal(preview.screenshot.redactions.length, 2);
  assert.deepEqual(preview.screenshot.redactions[0], { x: 120, y: 80, width: 200, height: 40, reason: 'account email' });
  assert.deepEqual(preview.screenshot.redactions[1], { x: 820, y: 60, width: 20, height: 20, reason: null });
  assert.equal(preview.screenshot.image.mimeType, 'image/png');
  assert.equal(preview.screenshot.image.width, 1440);
  assert.equal(preview.screenshot.image.height, 900);
  assert.equal(preview.screenshot.image.byteLength, 2048);
  assert.equal(preview.screenshot.image.pixelCount, 1440 * 900);
  assert.equal(preview.screenshot.origin, 'https://app.example.com');
  assert.deepEqual(preview.plan.crop, preview.screenshot.crop);
  assert.equal(preview.plan.redactionCount, 2);
  assert.deepEqual(preview.plan.destination, null);
  assert.equal(preview.plan.writesWorkspace, false);
  const consented = h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
  assert.deepEqual(consented.dispatch.screenshot, preview.screenshot);
  assert.equal(consented.dispatch.screenshot.redactions[0].reason, 'account email');

  const full = h.policy.begin(screenshotRequest({ permission: 'granted' }));
  assert.deepEqual(full.screenshot.crop, { x: 0, y: 0, width: 1440, height: 900 });
  assert.deepEqual(full.screenshot.redactions, []);
  assert.equal(full.plan.redactionCount, 0);

  const normalizedCrop = normalizeCrop({ x: 1, y: 2, width: 3, height: 4 }, { width: 10, height: 10 });
  assert.deepEqual(normalizedCrop, { x: 1, y: 2, width: 3, height: 4 });
  assert.deepEqual(normalizeCrop(undefined, { width: 10, height: 10 }), { x: 0, y: 0, width: 10, height: 10 });
  assert.deepEqual(normalizeRedactions([{ x: 2, y: 2, width: 2, height: 2 }], normalizedCrop), [
    { x: 2, y: 2, width: 2, height: 2, reason: null },
  ]);

  for (const crop of [
    { x: 0, y: 0, width: 1441, height: 100 },
    { x: 1400, y: 0, width: 100, height: 100 },
    { x: -1, y: 0, width: 10, height: 10 },
    { x: 0, y: 0, width: 0, height: 10 },
    { x: 0.5, y: 0, width: 10, height: 10 },
    { x: '0', y: 0, width: 10, height: 10 },
    { x: 0, y: 0, width: 10 },
    { x: 0, y: 0, width: 10, height: 10, extra: true },
    [],
  ]) {
    expectCode(() => h.policy.begin(screenshotRequest({ permission: 'granted', crop })), 'capture/invalid-crop');
  }
  const crop = { x: 100, y: 50, width: 800, height: 500 };
  for (const redactions of [
    [{ x: 0, y: 0, width: 10, height: 10 }],
    [{ x: 100, y: 50, width: 801, height: 10 }],
    [{ x: 100, y: 50, width: 10, height: 0 }],
    [{ x: 100.5, y: 50, width: 10, height: 10 }],
    [{ x: 100, y: 50, width: 10, height: 10, extra: 1 }],
    [null],
    [{ x: 100, y: 50, width: 10, height: 10, reason: 'x'.repeat(201) }],
    Array.from({ length: CAPTURE_LIMITS.maxRedactions + 1 }, () => ({ x: 100, y: 50, width: 10, height: 10 })),
    'not-an-array',
  ]) {
    expectCode(() => h.policy.begin(screenshotRequest({ permission: 'granted', crop, redactions })), 'capture/invalid-redaction');
  }

  // Preview digest is bound to the metadata shown to the user.
  const baseShot = h.policy.begin(screenshotRequest({ permission: 'granted', crop }));
  const withRedaction = h.policy.begin(screenshotRequest({
    permission: 'granted', crop, redactions: [{ x: 110, y: 60, width: 20, height: 20 }],
  }));
  const sameAgain = h.policy.begin(screenshotRequest({ permission: 'granted', crop }));
  assert.notEqual(baseShot.previewDigest, withRedaction.previewDigest);
  assert.equal(baseShot.previewDigest, sameAgain.previewDigest);
  expectCode(() => h.policy.consent(withRedaction.previewId, { digest: baseShot.previewDigest, confirm: true }), 'capture/preview-changed');
});

test('screenshot format: unexpected MIME types, malformed dimensions and extra fields are rejected', () => {
  const h = makePolicy();
  const baseImage = { mimeType: 'image/png', width: 1440, height: 900, byteLength: 2048 };
  const bad = [
    [{ ...baseImage, mimeType: 'image/svg+xml' }, 'capture/unsupported-format'],
    [{ ...baseImage, mimeType: 'image/gif' }, 'capture/unsupported-format'],
    [{ ...baseImage, mimeType: 'text/html' }, 'capture/unsupported-format'],
    [{ ...baseImage, mimeType: '' }, 'capture/unsupported-format'],
    [{ ...baseImage, mimeType: 42 }, 'capture/unsupported-format'],
    [{ ...baseImage, width: 0 }, 'capture/invalid-image'],
    [{ ...baseImage, width: 1.5 }, 'capture/invalid-image'],
    [{ ...baseImage, width: '1440' }, 'capture/invalid-image'],
    [{ ...baseImage, height: -5 }, 'capture/invalid-image'],
    [{ ...baseImage, height: CAPTURE_LIMITS.maxImageDimension + 1 }, 'capture/invalid-image'],
    [{ ...baseImage, width: 20000, height: 20000 }, 'capture/invalid-image'],
    [{ ...baseImage, byteLength: 0 }, 'capture/invalid-image'],
    [{ ...baseImage, byteLength: CAPTURE_LIMITS.maxScreenshotBytes + 1 }, 'capture/invalid-image'],
    [{ ...baseImage, dataUrl: 'data:image/png;base64,AAAA' }, 'capture/invalid-image'],
    [{ ...baseImage, bytes: 'raw' }, 'capture/invalid-image'],
    [undefined, 'capture/invalid-image'],
    [[], 'capture/invalid-image'],
    ['image/png', 'capture/invalid-image'],
  ];
  for (const [image, code] of bad) {
    expectCode(() => h.policy.begin(screenshotRequest({ permission: 'granted', image })), code);
  }
  assert.equal(h.policy.listPreviews().length, 0);

  const upper = h.policy.begin(screenshotRequest({ permission: 'granted', image: { ...baseImage, mimeType: ' IMAGE/PNG ' } }));
  assert.equal(upper.screenshot.image.mimeType, 'image/png');
  const jpeg = h.policy.begin(screenshotRequest({ permission: 'granted', image: { ...baseImage, mimeType: 'image/jpeg', byteLength: undefined } }));
  assert.equal(jpeg.screenshot.image.byteLength, null);
  const webp = h.policy.begin(screenshotRequest({ permission: 'granted', image: { ...baseImage, mimeType: 'image/webp' } }));
  assert.equal(webp.screenshot.image.mimeType, 'image/webp');

  for (const permission of ['allowed', 'always', 'not-required', '', 7, null, true]) {
    expectCode(() => h.policy.begin(screenshotRequest({ permission })), 'capture/invalid-request');
  }
  expectCode(() => h.policy.begin(screenshotRequest({ permission: 'granted', clipboard: 'read' })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(screenshotRequest({ permission: 'granted', selection: [{ path: FILE_A }] })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ image: baseImage })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ crop: { x: 0, y: 0, width: 1, height: 1 } })), 'capture/invalid-request');
});

// ---------------------------------------------------------------------------
// destination boundary
// ---------------------------------------------------------------------------

test('destinations: write actions need an explicit relative path inside the workspace root', () => {
  const h = makePolicy();
  expectCode(() => h.policy.begin(finderRequest({ action: 'add_to_workspace' })), 'capture/destination-required');
  expectCode(() => h.policy.begin(finderRequest({ action: 'generate_documentation' })), 'capture/destination-required');
  expectCode(() => h.policy.begin(finderRequest({
    action: 'import_game_project', selection: [{ path: FOLDER_A, kind: 'folder' }],
  })), 'capture/destination-required');
  for (const destination of [
    '/etc', '~/.ssh', '../outside', 'imports/../../outside', '%2e%2e/outside',
    'a/%2fescape', 'imports\\ui', '', 'docs/', 'docs//x', '.', '..', 42, null, [],
  ]) {
    expectCode(() => h.policy.begin(finderRequest({ action: 'add_to_workspace', destination })), destination === '../outside' || destination === 'imports/../../outside' || destination === '%2e%2e/outside' || destination === 'a/%2fescape' || destination === '.' || destination === '..'
      ? 'capture/path-traversal' : 'capture/invalid-destination');
  }
  expectCode(() => h.policy.begin(finderRequest({ action: 'review_code', destination: 'docs/review' })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(screenshotRequest({ permission: 'granted', destination: 'docs/review' })), 'capture/invalid-request');

  assert.equal(normalizeDestination('docs/review'), 'docs/review');
  assert.equal(normalizeDestination('a/b/c'), 'a/b/c');
  assert.throws(() => normalizeDestination('../x'), (error) => error.code === 'capture/path-traversal');

  const preview = h.policy.begin(finderRequest({ action: 'add_to_workspace', destination: 'imports/review' }));
  assert.deepEqual(preview.destination, { relative: 'imports/review', root: ROOT, path: `${ROOT}/imports/review` });
  assert.deepEqual(preview.plan.destination, preview.destination);
  assert.equal(preview.plan.writesWorkspace, true);
  assert.equal(preview.plan.requiresDestination, true);
  const consented = h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
  assert.deepEqual(consented.dispatch.destination, preview.destination);
  assert.equal(consented.dispatch.writesWorkspace, true);
  assert.equal(h.policy.complete(preview.previewId).state, 'completed');

  const nested = h.policy.begin(finderRequest({
    action: 'import_game_project',
    selection: [{ path: FOLDER_A, kind: 'folder' }],
    destination: 'games/lantern-trial',
  }));
  assert.equal(nested.destination.path, `${ROOT}/games/lantern-trial`);
  assert.equal(nested.resources[0].kind, 'folder');
});

// ---------------------------------------------------------------------------
// malformed requests and options
// ---------------------------------------------------------------------------

test('unexpected formats: malformed requests, wrong kinds, bad resources and unexpected fields are rejected', () => {
  const h = makePolicy();
  for (const request of [null, undefined, [], 'request', 7, true]) {
    expectCode(() => h.policy.begin(request), 'capture/invalid-request');
  }
  expectCode(() => h.policy.begin({ action: 'review_code', workspaceId: 'ws_1', selection: [FILE_A] }), 'capture/invalid-request');
  expectCode(() => h.policy.begin({ kind: 'finder', action: 'no_such_action', workspaceId: 'ws_1', selection: [FILE_A] }), 'capture/unknown-action');
  expectCode(() => h.policy.begin({ kind: 'finder', workspaceId: 'ws_1', selection: [FILE_A] }), 'capture/unknown-action');
  expectCode(() => h.policy.begin(finderRequest({ kind: 'screenshot' })), 'capture/kind-mismatch');
  expectCode(() => h.policy.begin(screenshotRequest({ action: 'review_code' })), 'capture/kind-mismatch');
  expectCode(() => h.policy.begin(finderRequest({ workspaceId: '' })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ workspaceId: 'bad\nid' })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ workspaceId: 42 })), 'capture/invalid-request');

  for (const selection of [[42], [null], [true], [['nested']]]) {
    expectCode(() => h.policy.begin(finderRequest({ selection })), 'capture/invalid-resource');
  }
  for (const selection of [[{}], [{ path: 5 }]]) {
    expectCode(() => h.policy.begin(finderRequest({ selection })), 'capture/invalid-path');
  }
  expectCode(() => h.policy.begin(finderRequest({
    selection: [{ path: `${ROOT}/src/link.js`, kind: 'symlink' }],
  })), 'capture/resource-kind-not-allowed');
  expectCode(() => h.policy.begin(finderRequest({
    selection: [{ path: FOLDER_A, kind: 'folder' }],
  })), 'capture/resource-kind-not-allowed');
  expectCode(() => h.policy.begin(finderRequest({
    action: 'explain_folder', selection: [{ path: FILE_A, kind: 'file' }],
  })), 'capture/resource-kind-not-allowed');
  expectCode(() => h.policy.begin(finderRequest({
    action: 'import_game_project', destination: 'games/x', selection: [{ path: FILE_A, kind: 'file' }],
  })), 'capture/resource-kind-not-allowed');
  expectCode(() => h.policy.begin(finderRequest({
    selection: [{ path: FILE_A, kind: 'file', sizeBytes: -1 }],
  })), 'capture/invalid-resource');
  expectCode(() => h.policy.begin(finderRequest({
    selection: [{ path: FILE_A, kind: 'file', sizeBytes: 1.5 }],
  })), 'capture/invalid-resource');
  expectCode(() => h.policy.begin(finderRequest({
    selection: [{ path: FILE_A, kind: 'file', extra: true }],
  })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ clipboard: true })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ captureNow: true })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ permission: 'granted' })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ crop: null })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ redactions: [] })), 'capture/invalid-request');
  expectCode(() => h.policy.begin(finderRequest({ origin: 'https://app.example.com' })), 'capture/invalid-request');

  const preview = h.policy.begin(finderRequest());
  expectCode(() => h.policy.consent(preview.previewId, null), 'capture/invalid-request');
  expectCode(() => h.policy.consent(preview.previewId, []), 'capture/invalid-request');
  expectCode(() => h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true, extra: 1 }), 'capture/invalid-request');
  expectCode(() => h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true, selection: [{ path: FILE_A }] }), 'capture/invalid-request');
  expectCode(() => h.policy.cancel(preview.previewId, { reason: 7 }), 'capture/invalid-request');
  expectCode(() => h.policy.deny(preview.previewId, { code: 'nope' }), 'capture/invalid-request');
  expectCode(() => h.policy.resolvePermission(preview.previewId, null), 'capture/invalid-request');
  expectCode(() => h.policy.listEvents('nope'), 'capture/invalid-request');
  expectCode(() => h.policy.listEvents({ bogus: true }), 'capture/invalid-request');
  expectCode(() => h.policy.listEvents({ limit: 0 }), 'capture/invalid-request');
  expectCode(() => h.policy.setOptIn('finder'), 'capture/invalid-opt-in');
  expectCode(() => h.policy.setOptIn({ other: true }), 'capture/invalid-opt-in');
  expectCode(() => h.policy.setOptIn({ finder: 'yes' }), 'capture/invalid-opt-in');
  assert.equal(h.policy.getOptIn().finder, true);

  expectCode(() => new CapturePolicy(null), 'capture/invalid-options');
  expectCode(() => new CapturePolicy({ bogus: 1 }), 'capture/invalid-options');
  expectCode(() => new CapturePolicy({ optIn: { other: true } }), 'capture/invalid-opt-in');
  expectCode(() => new CapturePolicy({ optIn: { finder: 1 } }), 'capture/invalid-opt-in');
  expectCode(() => new CapturePolicy({ previewTtlMs: 0 }), 'capture/invalid-options');
  expectCode(() => new CapturePolicy({ previewTtlMs: 10.5 }), 'capture/invalid-options');
  expectCode(() => new CapturePolicy({ maxAuditEvents: 1 }), 'capture/invalid-options');
  expectCode(() => new CapturePolicy({ authorize: 'allow' }), 'capture/invalid-options');
  expectCode(() => new CapturePolicy({ workspaceRoots: 7 }), 'capture/invalid-options');
  expectCode(() => new CapturePolicy({ allowedOrigins: 7 }), 'capture/invalid-options');
  const badClock = new CapturePolicy({
    optIn: { finder: true }, workspaceRoots: { ws_1: [ROOT] }, authorize: () => true, now: () => 'later',
  });
  expectCode(() => badClock.begin(finderRequest()), 'capture/invalid-clock');
});

// ---------------------------------------------------------------------------
// audit and revocation of opt-in / all previews
// ---------------------------------------------------------------------------

test('audit: events are ordered, filterable, redacted and immutable from the outside', () => {
  const h = makePolicy();
  const preview = h.policy.begin(finderRequest({ action: 'add_to_workspace', destination: 'imports/review' }));
  h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
  h.policy.complete(preview.previewId);
  const events = h.policy.listEvents();
  assert.deepEqual(events.map((event) => event.type), ['preview_created', 'consent_granted', 'dispatch_completed']);
  assert.deepEqual(events.map((event) => event.seq), [1, 2, 3]);
  assert.ok(events.every((event) => event.previewId === preview.previewId));
  assert.ok(events.every((event) => event.action === 'add_to_workspace'));
  assert.ok(events.every((event) => event.kind === 'finder'));
  assert.ok(events.every((event) => event.workspaceId === 'ws_1'));
  assert.ok(events.every((event) => event.at === new Date(FIXED).toISOString()));
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(ROOT), false);
  assert.equal(serialized.includes('App.js'), false);
  assert.equal(serialized.includes('imports/review'), false);
  assert.equal(serialized.includes('previewDigest'), false);

  const second = h.policy.begin(finderRequest());
  const all = h.policy.listEvents();
  assert.equal(all.length, 4);
  assert.equal(h.policy.listEvents({ previewId: preview.previewId }).length, 3);
  assert.equal(h.policy.listEvents({ previewId: second.previewId }).length, 1);
  assert.equal(h.policy.listEvents({ type: 'preview_created' }).length, 2);
  assert.equal(h.policy.listEvents({ type: 'preview_created', previewId: second.previewId }).length, 1);
  assert.deepEqual(h.policy.listEvents({ afterSeq: 2 }).map((event) => event.seq), [3, 4]);
  assert.deepEqual(h.policy.listEvents({ limit: 2 }).map((event) => event.seq), [3, 4]);
  assert.deepEqual(h.policy.listEvents({ afterSeq: 1, limit: 1 }).map((event) => event.seq), [4]);
  const copied = h.policy.listEvents();
  copied[0].type = 'tampered';
  copied[0].detail.resourceCount = 999;
  assert.equal(h.policy.listEvents()[0].type, 'preview_created');
  assert.equal(h.policy.listEvents()[0].detail.resourceCount, 2);

  h.policy.deny(second.previewId, { reason: 'Bearer abc.def.ghi password=letmein api_key=sk-12345678' });
  const deniedEvent = h.policy.listEvents({ previewId: second.previewId, type: 'preview_denied' })[0];
  assert.equal(deniedEvent.detail.by, 'user');
  assert.equal(deniedEvent.detail.reason.includes('abc.def.ghi'), false);
  assert.equal(deniedEvent.detail.reason.includes('letmein'), false);
  assert.equal(deniedEvent.detail.reason.includes('sk-12345678'), false);
  assert.ok(deniedEvent.detail.reason.includes('[redacted]'));
  assert.equal(sanitizeReason('ok\u0000\u0007 text ' + 'x'.repeat(500)).length, CAPTURE_LIMITS.maxReasonLength);

  const ring = makePolicy({ maxAuditEvents: 10 });
  for (let index = 0; index < 6; index += 1) {
    const one = ring.policy.begin(finderRequest());
    ring.policy.cancel(one.previewId);
  }
  const ringEvents = ring.policy.listEvents();
  assert.equal(ringEvents.length, 10);
  assert.equal(ringEvents.at(-1).seq, 12);
  assert.equal(ringEvents[0].seq, 3);
  assert.ok(ringEvents.every((event, index) => index === 0 || event.seq === ringEvents[index - 1].seq + 1));
});

test('opt-in withdrawal and revokeAll invalidate active previews immediately', () => {
  const h = makePolicy();
  const active = h.policy.begin(finderRequest());
  const withdrawn = h.policy.setOptIn({ finder: false });
  assert.deepEqual(withdrawn.revokedIds, [active.previewId]);
  assert.equal(withdrawn.optIn.finder, false);
  const revoked = h.policy.getPreview(active.previewId);
  assert.equal(revoked.state, 'revoked');
  assert.equal(revoked.dispatch, null);
  assert.equal(revoked.closed.by, 'opt_in');
  assert.equal(revoked.closed.code, 'capture/feature-disabled');
  expectCode(() => h.policy.consent(active.previewId, { digest: revoked.previewDigest, confirm: true }), 'capture/invalid-state');
  assert.ok(h.policy.listEvents({ previewId: active.previewId }).some((event) => event.type === 'preview_revoked'));
  expectCode(() => h.policy.begin(finderRequest()), 'capture/feature-disabled');

  h.policy.setOptIn({ finder: true });
  const reenabled = h.policy.begin(finderRequest());
  assert.equal(reenabled.state, 'previewed');
  assert.equal(h.policy.cancel(reenabled.previewId).state, 'cancelled');

  const consentedPreview = h.policy.begin(finderRequest());
  const consented = h.policy.consent(consentedPreview.previewId, { digest: consentedPreview.previewDigest, confirm: true });
  assert.ok(consented.dispatch);
  const revokedAfterConsent = h.policy.revoke(consentedPreview.previewId, { reason: 'owner cancelled' });
  assert.equal(revokedAfterConsent.state, 'revoked');
  assert.equal(revokedAfterConsent.dispatch, null);
  assert.equal(revokedAfterConsent.closed.by, 'owner');
  expectCode(() => h.policy.complete(consentedPreview.previewId), 'capture/invalid-state');

  const a = h.policy.begin(finderRequest());
  const b = h.policy.begin(screenshotRequest({ permission: 'granted' }));
  const c = h.policy.begin(finderRequest());
  h.policy.consent(c.previewId, { digest: c.previewDigest, confirm: true });
  h.policy.complete(c.previewId);
  const onDeny = h.policy.begin(finderRequest());
  h.policy.deny(onDeny.previewId);
  const result = h.policy.revokeAll({ reason: 'emergency stop' });
  assert.deepEqual([...result.revokedIds].sort(), [a.previewId, b.previewId].sort());
  for (const id of [a.previewId, b.previewId]) assert.equal(h.policy.getPreview(id).state, 'revoked');
  assert.equal(h.policy.getPreview(c.previewId).state, 'completed');
  assert.equal(h.policy.getPreview(onDeny.previewId).state, 'denied');
  assert.deepEqual(h.policy.revokeAll().revokedIds, []);
  expectCode(() => h.policy.consent(a.previewId, { digest: h.policy.getPreview(a.previewId).previewDigest, confirm: true }), 'capture/invalid-state');
});

// ---------------------------------------------------------------------------
// defensive copies and purity
// ---------------------------------------------------------------------------

test('snapshots are defensive copies and cannot inject resources or metadata at consent time', () => {
  const h = makePolicy();
  const preview = h.policy.begin(finderRequest());
  preview.resources[0].path = '/etc/passwd';
  preview.resources.push({ path: `${ROOT}/src/injected.js`, name: 'injected.js', kind: 'file', sizeBytes: null });
  preview.plan.sideEffects.push('injected effect');
  preview.plan.resourceCount = 999;

  const again = h.policy.getPreview(preview.previewId);
  assert.deepEqual(again.resources.map((resource) => resource.path), [FILE_A, FILE_B]);
  assert.equal(again.resources.some((resource) => resource.name === 'injected.js'), false);
  assert.equal(again.plan.resourceCount, 2);
  assert.equal(again.plan.sideEffects.some((effect) => effect.includes('injected')), false);
  assert.equal(again.previewDigest, preview.previewDigest);

  const consented = h.policy.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
  consented.dispatch.resources[0].path = '/tmp/changed';
  consented.dispatch.destination = { relative: 'evil', root: '/', path: '/evil' };
  const fresh = h.policy.getPreview(preview.previewId);
  assert.deepEqual(fresh.dispatch.resources.map((resource) => resource.path), [FILE_A, FILE_B]);
  assert.equal(fresh.dispatch.destination, null);
  assert.equal(fresh.resources[0].path, FILE_A);
});

test('purity: module has no timers, clipboard, filesystem or network side effects', () => {
  const source = readFileSync(new URL('../src/capturePolicy.js', import.meta.url), 'utf8');
  const imports = source.match(/^import .*$/gm) ?? [];
  assert.deepEqual(imports, ["import { createHash, randomUUID } from 'node:crypto';"]);
  for (const forbidden of [
    /\bsetInterval\s*\(/, /\bsetTimeout\s*\(/, /\bsetImmediate\s*\(/, /clipboard\s*\./,
    /node:fs/, /node:net/, /node:child_process/, /child_process/, /\bfetch\s*\(/,
    /\bexec\s*\(/, /\bspawn\s*\(/, /XMLHttpRequest/, /WebSocket/,
  ]) {
    assert.equal(forbidden.test(source), false, `source must not match ${forbidden}`);
  }
  assert.equal(CAPTURE_GUARANTEES.backgroundCapture, false);
  assert.equal(CAPTURE_GUARANTEES.clipboardPolling, false);
  assert.equal(CAPTURE_GUARANTEES.explicitConsentBeforeDispatch, true);
  assert.equal(CAPTURE_GUARANTEES.selectedResourcesOnly, true);
  assert.equal(CAPTURE_GUARANTEES.optInDefaultOff, true);
  assert.equal(CAPTURE_GUARANTEES.permissionRequestedOnDemand, true);
  assert.equal(CAPTURE_GUARANTEES.silentSendOrImport, false);
  const policy = createCapturePolicy({
    optIn: { finder: true, screenshots: true },
    workspaceRoots: { ws_1: [ROOT] },
    allowedOrigins: ['https://app.example.com'],
    authorize: () => true,
    now: () => FIXED,
  });
  assert.ok(policy instanceof CapturePolicy);
  const shot = policy.begin(screenshotRequest());
  assert.equal(shot.plan.backgroundCapture, false);
  assert.equal(shot.plan.clipboardPolling, false);
  assert.equal(shot.plan.requiresExplicitConsent, true);
  assert.equal(shot.permission.requestable, true);
});
