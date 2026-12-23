import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { PreviewService, resolveChromePath } from '../src/index.js';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Preview project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const browserSession = (overrides = {}) => ({ projectId: 'p1', title: 'Synthetic browser preview', previewKind: 'browser', environment: 'synthetic-test', authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate','read'], authorizationProfile: 'synthetic-profile', dataClassification: 'project_confidential', agentName: 'agent-a', currentOperation: 'Open test page', ...overrides });

test('preview sessions enforce authorized scope and owner/agent control handover', () => {
  const svc = new PreviewService(setup());
  assert.throws(() => svc.createSession(browserSession({ authorizedDomains: [] })), /at least one authorized domain/);
  assert.throws(() => svc.createSession(browserSession({ previewKind: 'desktop' })), /requires authorizedApplication/);
  assert.throws(() => svc.createSession(browserSession({ dataClassification: 'public' })), /invalid data classification/);
  const s = svc.createSession(browserSession({ authorizedProfile: 'synthetic-profile' }));
  assert.equal(s.status, 'active'); assert.equal(s.controlOwner, 'agent'); assert.equal(s.labels.streamingImplemented, false);
  assert.deepEqual(s.authorizedDomains, ['synthetic.example.invalid']); assert.equal(s.events[0].type, 'started');
  assert.equal(svc.assertAgentCanOperate(s.id, { agent: 'agent-a' }).valid, true);
  assert.throws(() => svc.assertAgentCanOperate(s.id, { agent: 'agent-b' }), /not authorized/);
  const taken = svc.takeover(s.id);
  assert.equal(taken.status, 'owner_control'); assert.equal(taken.controlOwner, 'owner');
  assert.throws(() => svc.assertAgentCanOperate(s.id, { agent: 'agent-a' }), /owner_control/);
  const instructed = svc.addInstruction(s.id, { instruction: 'Complete the manual action, then return control.' });
  assert.equal(instructed.currentOperation, 'Complete the manual action, then return control.');
  assert.equal(instructed.events.at(-1).type, 'instruction'); assert.equal(instructed.events.at(-1).detail.controlOwner, 'owner');
  const paused = svc.pause(s.id);
  assert.equal(paused.status, 'paused');
  assert.throws(() => svc.takeover(s.id), /paused; resume/);
  assert.equal(svc.resume(s.id).status, 'owner_control');
  const returned = svc.returnControl(s.id);
  assert.equal(returned.status, 'active'); assert.equal(returned.controlOwner, 'agent');
  assert.equal(svc.assertAgentCanOperate(s.id, { agent: 'agent-a' }).valid, true);
  const ended = svc.end(s.id, { reason: 'Synthetic session complete' });
  assert.equal(ended.status, 'ended'); assert.ok(ended.endedAt);
  assert.throws(() => svc.pause(s.id), /control state cannot change/);
});

test('preview events are append-only; revoke needs a reason and sessions stay project-scoped', () => {
  const db = setup(); const svc = new PreviewService(db);
  const s = svc.createSession(browserSession({ previewKind: 'terminal', authorizedDomains: [], agentName: 'agent-a' }));
  assert.equal(s.previewKind, 'terminal');
  assert.throws(() => svc.revoke(s.id), /reason/);
  const revoked = svc.revoke(s.id, { reason: 'Synthetic test profile revoked' });
  assert.equal(revoked.status, 'revoked'); assert.equal(revoked.endedReason, 'Synthetic test profile revoked');
  assert.throws(() => svc.addInstruction(s.id, { instruction: 'late' }), /control state cannot change/);
  assert.deepEqual(svc.listSessions({ projectId: 'p2' }).length, 0);
  assert.equal(svc.listSessions({ projectId: 'p1' }).length, 1);
  const event = revoked.events[0];
  assert.throws(() => db.prepare('UPDATE preview_events SET actor = ? WHERE id = ?').run('tampered', event.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM preview_events WHERE id = ?').run(event.id), /append-only/);
});

test('preview captures are owner-triggered, authorized-domain bounded and stored as explicit screenshot evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-preview-capture-'));
  try {
    const svc = new PreviewService(setup(), { dataDir: dir, captureRunner: async ({ filePath }) => writeFileSync(filePath, Buffer.from('synthetic-png-bytes')) });
    const s = svc.createSession(browserSession());
    const capture = await svc.capture(s.id, { url: 'https://synthetic.example.invalid/onboarding', width: 1280, height: 900 });
    assert.equal(capture.labels.evidenceType, 'preview_screenshot'); assert.equal(capture.labels.liveStream, false);
    assert.equal(capture.width, 1280); assert.equal(capture.bytes, 19);
    assert.equal(svc.listCaptures(s.id).length, 1);
    assert.equal(svc.getSession(s.id).captures.length, 1);
    assert.equal(svc.listSessions({ projectId: 'p1' })[0].captures.length, 1);
    const annotation = svc.addCaptureAnnotation(capture.id, { xPercent: 40, yPercent: 60, comment: 'Synthetic spacing note', severity: 'high' });
    assert.equal(annotation.status, 'open'); assert.equal(annotation.xPercent, 40); assert.equal(annotation.severity, 'high'); assert.equal(annotation.actionItemId, null);
    assert.equal(svc.listCaptures(s.id)[0].annotations.length, 1);
    assert.throws(() => svc.addCaptureAnnotation(capture.id, { xPercent: 40, comment: 'missing y' }), /both be provided or both omitted/);
    assert.throws(() => svc.addCaptureAnnotation(capture.id, { xPercent: 101, yPercent: 50, comment: 'out of range' }), /between 0 and 100/);
    assert.throws(() => svc.addCaptureAnnotation(capture.id, { xPercent: 40, yPercent: 50, comment: '' }), /comment/);
    assert.equal(svc.updateCaptureAnnotation(annotation.id, { status: 'resolved' }).status, 'resolved');
    assert.equal(svc.listCaptures(s.id)[0].annotations[0].status, 'resolved');
    assert.throws(() => svc.updateCaptureAnnotation(annotation.id, { status: 'bad' }), /open or resolved/);
    assert.equal(svc.getCaptureAnnotation(annotation.id).actionItemId, null);
    const linked = svc.linkCaptureAnnotationAction(annotation.id, 'act_synthetic');
    assert.equal(linked.actionItemId, 'act_synthetic');
    assert.throws(() => svc.linkCaptureAnnotationAction(annotation.id, 'act_other'), /already linked/);
    assert.throws(() => svc.editCaptureAnnotation(annotation.id, { comment: 'Edit linked' }), /linked preview annotation cannot be edited/);
    assert.throws(() => svc.deleteCaptureAnnotation(annotation.id), /linked preview annotation cannot be deleted/);
    const editable = svc.addCaptureAnnotation(capture.id, { comment: 'Original general note', severity: 'low' });
    const edited = svc.editCaptureAnnotation(editable.id, { xPercent: 10, yPercent: 20, comment: 'Edited note', severity: 'high' });
    assert.equal(edited.comment, 'Edited note'); assert.equal(edited.xPercent, 10); assert.equal(edited.yPercent, 20); assert.equal(edited.severity, 'high');
    assert.throws(() => svc.editCaptureAnnotation(editable.id, { xPercent: 10, comment: 'No y' }), /both be provided or both omitted/);
    assert.throws(() => svc.editCaptureAnnotation(editable.id, { comment: '', severity: 'low' }), /comment/);
    assert.deepEqual(svc.deleteCaptureAnnotation(editable.id), { deleted: true, id: editable.id });
    assert.equal(svc.getCaptureAnnotation(editable.id), null);
    const raw = svc.getCapture(capture.id);
    assert.equal(readFileSync(join(dir, raw.file_path), 'utf8'), 'synthetic-png-bytes');
    assert.equal(existsSync(join(dir, 'previews', s.id, `profile-${capture.id}`)), false, 'temporary profile cleaned up');
    await assert.rejects(() => svc.capture(s.id, { url: 'https://evil.invalid/page' }), /authorized domains/);
    await assert.rejects(() => svc.capture(s.id, { url: 'ftp://synthetic.example.invalid/page' }), /absolute http\(s\) URL/);
    await assert.rejects(() => svc.capture(s.id, { url: 'https://synthetic.example.invalid/page', width: 100 }), /320–3840/);
    const terminal = svc.createSession(browserSession({ previewKind: 'terminal', authorizedDomains: [] }));
    await assert.rejects(() => svc.capture(terminal.id, { url: 'https://synthetic.example.invalid/page' }), /browser preview sessions only/);
    svc.pause(s.id);
    await assert.rejects(() => svc.capture(s.id, { url: 'https://synthetic.example.invalid/page' }), /requires an active session/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('preview browser navigate/click uses injected runner only within authorized domains and records actions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-preview-actions-')); const db = setup(); const calls = [];
  try {
    const svc = new PreviewService(db, {
      dataDir: dir, captureRunner: async ({ filePath }) => writeFileSync(filePath, Buffer.from('png')),
      actionRunner: async (args) => { calls.push(args); return args.selector ? { url: 'https://synthetic.example.invalid/#settings', title: 'Settings', textSnippet: 'Settings page' } : { url: 'https://synthetic.example.invalid/#chat', title: 'Shall', textSnippet: 'Chat page' }; },
    });
    const s = svc.createSession(browserSession());
    await assert.rejects(() => svc.click(s.id, { selector: 'body' }), /no current URL/);
    await assert.rejects(() => svc.navigate(s.id, { url: 'https://evil.invalid/' }), /authorized domains/);
    const navigated = await svc.navigate(s.id, { url: 'https://synthetic.example.invalid/' });
    assert.equal(navigated.actionType, 'navigate'); assert.equal(navigated.status, 'completed'); assert.equal(navigated.finalUrl, 'https://synthetic.example.invalid/#chat');
    assert.equal(navigated.title, 'Shall'); assert.equal(navigated.textSnippet, 'Chat page'); assert.equal(calls[0].selector, null); assert.deepEqual(calls[0].allowedHosts, ['synthetic.example.invalid']);
    let session = svc.getSession(s.id); assert.equal(session.currentUrl, 'https://synthetic.example.invalid/#chat'); assert.equal(session.actions.length, 1);
    const clicked = await svc.click(s.id, { selector: '[data-view="settings"]' });
    assert.equal(clicked.actionType, 'click'); assert.equal(clicked.target, '[data-view="settings"]'); assert.equal(clicked.finalUrl, 'https://synthetic.example.invalid/#settings');
    assert.equal(calls[1].selector, '[data-view="settings"]'); assert.equal(calls[1].url, 'https://synthetic.example.invalid/#chat');
    session = svc.getSession(s.id); assert.equal(session.currentUrl, 'https://synthetic.example.invalid/#settings'); assert.equal(session.actions.length, 2); assert.equal(svc.listActions(s.id).length, 2);
    await assert.rejects(() => svc.click(s.id, { selector: 'a\nb' }), /control characters/);
    await assert.rejects(() => svc.navigate('missing', { url: 'https://synthetic.example.invalid/' }), /not found/);
    const evilSvc = new PreviewService(db, { actionRunner: async () => ({ url: 'https://evil.invalid/', title: 'Evil' }) });
    const evilSession = evilSvc.createSession(browserSession({ authorizedDomains: ['synthetic.example.invalid'] }));
    await assert.rejects(() => evilSvc.navigate(evilSession.id, { url: 'https://synthetic.example.invalid/' }), /authorized domains/);
    svc.revoke(s.id, { reason: 'done' });
    await assert.rejects(() => svc.navigate(s.id, { url: 'https://synthetic.example.invalid/' }), /requires an active session/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('preview script runs validate bounded steps and record completed/failed script evidence', async () => {
  const db = setup(); const calls = [];
  const svc = new PreviewService(db, { scriptRunner: async (args) => { calls.push(args); return { url: 'https://synthetic.example.invalid/#done', title: 'Done', textSnippet: 'Hello Shall', blockedRequests: ['https://blocked.example/resource'] }; } });
  const s = svc.createSession(browserSession());
  await assert.rejects(() => svc.runSteps(s.id, { steps: [] }), /1–12 actions/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'click', selector: 'body' }] }), /requires a current URL/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'navigate', url: 'https://evil.invalid/' }] }), /authorized domains/);
  const run = await svc.runSteps(s.id, { steps: [{ type: 'navigate', url: 'https://synthetic.example.invalid/form' }, { type: 'fill', selector: '#name', value: 'Shall' }, { type: 'click', selector: '#go' }, { type: 'wait', ms: 100 }] });
  assert.equal(run.status, 'completed'); assert.equal(run.finalUrl, 'https://synthetic.example.invalid/#done'); assert.equal(run.textSnippet, 'Hello Shall'); assert.deepEqual(run.blocked, ['https://blocked.example/resource']); assert.equal(run.steps.length, 4); assert.equal(run.steps[1].value, 'Shall');
  assert.equal(calls[0].startUrl, 'https://synthetic.example.invalid/form'); assert.equal(calls[0].steps[2].type, 'click'); assert.deepEqual(calls[0].allowedHosts, ['synthetic.example.invalid']);
  const session = svc.getSession(s.id); assert.equal(session.currentUrl, 'https://synthetic.example.invalid/#done'); assert.equal(session.scriptRuns.length, 1);
  const waitRun = await svc.runSteps(s.id, { steps: [{ type: 'wait', ms: 20 }] }); assert.equal(waitRun.status, 'completed'); assert.equal(calls[1].startUrl, 'https://synthetic.example.invalid/#done');
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'fill', selector: '#name', value: 42 }] }), /value must be text/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'wait', ms: 3001 }] }), /between 0 and 3000/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'click', selector: 'a\nb' }] }), /control characters/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'made_up' }] }), /unsupported type/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: Array.from({ length: 13 }, () => ({ type: 'wait', ms: 1 })) }), /1–12 actions/);
  const failing = new PreviewService(db, { scriptRunner: async () => { throw new Error('synthetic runner failure'); } });
  const s2 = failing.createSession(browserSession({ title: 'Failing script session' }));
  await assert.rejects(() => failing.runSteps(s2.id, { steps: [{ type: 'navigate', url: 'https://synthetic.example.invalid/' }] }), /synthetic runner failure/);
  assert.equal(failing.getSession(s2.id).scriptRuns.length, 1); assert.equal(failing.getSession(s2.id).scriptRuns[0].status, 'failed'); assert.match(failing.getSession(s2.id).scriptRuns[0].error, /synthetic runner failure/);
});

test('preview default Chrome selection is cross-platform and SHALL_CHROME_PATH wins', () => {
  const darwin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.equal(resolveChromePath({ env: { SHALL_CHROME_PATH: '/custom/chrome' }, platform: 'linux', exists: () => false }), '/custom/chrome');
  assert.equal(resolveChromePath({ env: {}, platform: 'darwin', exists: (candidate) => candidate === darwin }), darwin);
  assert.equal(resolveChromePath({ env: {}, platform: 'linux', exists: (candidate) => candidate === '/usr/bin/chromium' }), '/usr/bin/chromium');
  assert.equal(resolveChromePath({ env: {}, platform: 'linux', exists: (candidate) => candidate === '/usr/bin/chromium-browser' }), '/usr/bin/chromium-browser');
  assert.equal(resolveChromePath({ env: {}, platform: 'linux', exists: () => false }), '/usr/bin/google-chrome');
});
