// W775 P0-PREVIEWS-GATE — capture consent honesty and fail-closed execution.
//
// The capturePolicy state machine produces a consent-bound dispatch PLAN. No
// native executor is wired in this runtime: the dispatch must say so, and an
// attempted executeDispatch() must throw capture/executor-not-wired without
// changing state. Synthetic temp files only; no screen capture, clipboard, OS
// permission change, browser or network is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCaptureService, CAPTURE_DISPATCH_EXECUTION, CAPTURE_SERVICE_METHODS } from '../src/captureService.js';
import { createApp } from '../src/app.js';

test('W775 capture consent: dispatch metadata declares no executor/no execution; executeDispatch fails closed without changing state', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'shall-w775-capture-honesty-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'workspace'); mkdirSync(root, { recursive: true });
  const note = join(root, 'notes.txt'); writeFileSync(note, 'synthetic note\n');
  const service = createCaptureService({
    roots: { ws1: [root] },
    origins: ['https://app.example.invalid'],
    authorize: () => ({ allowed: true, grantId: 'grant-synthetic' }),
    optIn: { finder: true, screenshots: true },
  });

  assert.equal(CAPTURE_SERVICE_METHODS.includes('executeDispatch'), true);
  assert.equal(typeof service.executeDispatch, 'function');

  const preview = service.previewFinder({
    workspaceId: 'ws1', action: 'open_with_shall', selection: [note], userInitiated: true,
  });
  assert.equal(preview.state, 'previewed');
  assert.equal(preview.dispatch, null);

  const consented = service.consent(preview.previewId, { digest: preview.previewDigest, confirm: true });
  assert.equal(consented.state, 'consented');
  assert.ok(consented.dispatch);

  // Every dispatch metadata object carries the explicit honesty marker.
  assert.deepEqual(CAPTURE_DISPATCH_EXECUTION, { executorWired: false, metadataOnly: true, executed: false });
  assert.deepEqual(consented.dispatch.execution, CAPTURE_DISPATCH_EXECUTION);
  assert.equal(consented.dispatch.execution.executorWired, false);
  assert.equal(consented.dispatch.execution.executed, false);
  assert.equal(consented.dispatch.execution.metadataOnly, true);
  const listed = service.list().find((entry) => entry.previewId === preview.previewId);
  assert.deepEqual(listed.dispatch.execution, CAPTURE_DISPATCH_EXECUTION, 'list() snapshots carry the same honesty marker');

  const dispatch = service.getDispatch(consented.consentId);
  assert.deepEqual(dispatch.execution, CAPTURE_DISPATCH_EXECUTION);
  assert.deepEqual(dispatch, consented.dispatch);
  assert.notEqual(dispatch.execution, CAPTURE_DISPATCH_EXECUTION, 'marker is a per-response copy, not shared mutable state');

  // There is no executor here: the attempted execute path fails closed.
  const before = service.getPreview(preview.previewId);
  assert.equal(before.state, 'consented');
  let caught = null;
  try { service.executeDispatch(consented.consentId); } catch (error) { caught = error; }
  assert.ok(caught, 'executeDispatch must throw');
  assert.equal(caught.code, 'capture/executor-not-wired');
  assert.match(caught.message, /nothing was executed/i);
  assert.equal(caught.previewId, undefined);

  const after = service.getPreview(preview.previewId);
  assert.equal(after.state, 'consented', 'a refused execute attempt does not move state');
  assert.deepEqual(after.dispatch, before.dispatch);
  assert.equal(after.dispatch.execution.executed, false);
  assert.deepEqual(service.getDispatch(consented.consentId).execution, CAPTURE_DISPATCH_EXECUTION);

  // Only an explicit manual state closure changes the state (the UI labels it
  // "Mark complete (after an executor runs)"; nothing executed here).
  const completed = service.complete(preview.previewId);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.dispatch, null);
  assert.equal(service.getDispatch(consented.consentId), null);
});

test('W775 capture consent: no execute HTTP route is registered', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const res = await runtime.app.request('http://localhost/api/v1/capture/consents/cd_missing/execute', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }),
    });
    assert.equal(res.status, 404, 'an invented execute path must not exist in this runtime');
    // The only consent-addressed route is the read-only GET dispatch, behind
    // the explicit capture session gate (401 without a signed-in session here).
    const read = await runtime.app.request('http://localhost/api/v1/capture/consents/cd_missing/dispatch');
    assert.equal(read.status, 401);
  } finally { runtime.db.close(); }
});
