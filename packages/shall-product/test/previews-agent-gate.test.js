// W775 P0-PREVIEWS-GATE — agent-attributed preview operations must pass the
// session's assertAgentCanOperate state machine (active + agent control + the
// session's named agent). Owner-attributed operations (the default used by the
// local owner UI) keep working, and owner control transitions stay owner-only.
// Synthetic in-memory store + injected runners only: no browser, capture,
// keyboard, mouse, OS permission or network is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { PreviewService } from '../src/index.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Preview project','greenfield');`);
  return db;
}
const browserSession = (overrides = {}) => ({
  projectId: 'p1', title: 'Synthetic browser preview', previewKind: 'browser', environment: 'synthetic-test',
  authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate', 'read'],
  dataClassification: 'project_confidential', agentName: 'agent-a', ...overrides,
});
const URL_ALLOWED = 'https://synthetic.example.invalid/';

test('W775 agent gate: agent-attributed navigate/click/run/capture pass while active and stop after owner takeover, pause or revoke', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w775-agent-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = setup();
  const calls = [];
  const svc = new PreviewService(db, {
    dataDir: dir,
    actionRunner: async (args) => { calls.push(['action', args.selector]); return args.selector ? { url: 'https://synthetic.example.invalid/#clicked', title: 'Clicked' } : { url: 'https://synthetic.example.invalid/#nav', title: 'Nav' }; },
    scriptRunner: async () => { calls.push(['script']); return { url: 'https://synthetic.example.invalid/#run', title: 'Run' }; },
    captureRunner: async ({ filePath }) => { calls.push(['capture']); writeFileSync(filePath, 'synthetic-png-bytes'); },
  });
  const s = svc.createSession(browserSession());
  assert.equal(svc.assertAgentCanOperate(s.id, { agent: 'agent-a' }).valid, true);

  // Active + agent control + matching agent name → the agent-attributed path works.
  const nav = await svc.navigate(s.id, { url: URL_ALLOWED, actor: 'agent-a' });
  assert.equal(nav.status, 'completed'); assert.equal(nav.actor, 'agent-a');
  const clicked = await svc.click(s.id, { selector: 'body', actor: 'agent-a' });
  assert.equal(clicked.status, 'completed');
  const run = await svc.runSteps(s.id, { steps: [{ type: 'wait', ms: 1 }], actor: 'agent-a' });
  assert.equal(run.status, 'completed');
  const shot = await svc.capture(s.id, { url: URL_ALLOWED, actor: 'agent-a' });
  assert.ok(shot.id); assert.equal(shot.actor, 'agent-a');
  assert.equal(calls.length, 4);

  // Wrong agent name and blank/forged actor values are refused before any runner call.
  const before = calls.length;
  await assert.rejects(() => svc.navigate(s.id, { url: URL_ALLOWED, actor: 'agent-b' }), /not authorized/);
  await assert.rejects(() => svc.click(s.id, { selector: 'body', actor: 'agent-b' }), /not authorized/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'wait', ms: 1 }], actor: 'agent-b' }), /not authorized/);
  await assert.rejects(() => svc.capture(s.id, { url: URL_ALLOWED, actor: 'agent-b' }), /not authorized/);
  await assert.rejects(() => svc.navigate(s.id, { url: URL_ALLOWED, actor: '' }), /not authorized/);
  await assert.rejects(() => svc.navigate(s.id, { url: URL_ALLOWED, actor: '   ' }), /not authorized/);
  await assert.rejects(() => svc.navigate(s.id, { url: URL_ALLOWED, actor: 42 }), /not authorized/);
  assert.equal(calls.length, before, 'denied agent operations never reach a runner');

  // Owner takeover blocks every agent-attributed operation; the owner path keeps working.
  svc.takeover(s.id);
  await assert.rejects(() => svc.navigate(s.id, { url: URL_ALLOWED, actor: 'agent-a' }), /agent cannot operate/);
  await assert.rejects(() => svc.click(s.id, { selector: 'body', actor: 'agent-a' }), /agent cannot operate/);
  await assert.rejects(() => svc.runSteps(s.id, { steps: [{ type: 'wait', ms: 1 }], actor: 'agent-a' }), /agent cannot operate/);
  await assert.rejects(() => svc.capture(s.id, { url: URL_ALLOWED, actor: 'agent-a' }), /agent cannot operate/);
  assert.equal(calls.length, before, 'agent operations denied under owner control never reach a runner');
  assert.equal((await svc.navigate(s.id, { url: URL_ALLOWED, actor: 'owner' })).status, 'completed');
  assert.equal((await svc.navigate(s.id, { url: URL_ALLOWED })).status, 'completed', 'default owner actor stays authorized');

  // Hand control back → the named agent can operate again.
  svc.returnControl(s.id);
  await svc.navigate(s.id, { url: URL_ALLOWED, actor: 'agent-a' });

  // Pause blocks (existing active-session rule); owner resume restores agent operation.
  svc.pause(s.id);
  await assert.rejects(() => svc.navigate(s.id, { url: URL_ALLOWED, actor: 'agent-a' }), /requires an active session/);
  await assert.rejects(() => svc.capture(s.id, { url: URL_ALLOWED, actor: 'agent-a' }), /agent cannot operate/);
  svc.resume(s.id);
  await svc.navigate(s.id, { url: URL_ALLOWED, actor: 'agent-a' });

  // Revoke is terminal for agents as well.
  svc.revoke(s.id, { reason: 'synthetic agent gate revoke' });
  await assert.rejects(() => svc.navigate(s.id, { url: URL_ALLOWED, actor: 'agent-a' }), /requires an active session/);
  await assert.rejects(() => svc.capture(s.id, { url: URL_ALLOWED, actor: 'agent-a' }), /agent cannot operate/);
  db.close();
});

test('W775 agent gate: assertAgentCanOperate requires the session to name an agent; control transitions reject agent actors', () => {
  const db = setup();
  const svc = new PreviewService(db);
  const s = svc.createSession(browserSession());
  // The agent name must match the name recorded on the session (null names no agent).
  assert.throws(() => svc.assertAgentCanOperate(s.id, { agent: 'agent-a ' }), /not authorized/);
  assert.throws(() => svc.assertAgentCanOperate(s.id, {}), /not authorized/);
  const unnamed = svc.createSession(browserSession({ title: 'Unnamed agent session', agentName: null }));
  assert.throws(() => svc.assertAgentCanOperate(unnamed.id, { agent: 'agent-a' }), /not authorized/);

  // Control-plane transitions stay owner-only: an agent actor can never move control.
  for (const action of [
    () => svc.takeover(s.id, { actor: 'agent-a' }),
    () => svc.pause(s.id, { actor: 'agent-a' }),
    () => svc.resume(s.id, { actor: 'agent-a' }),
    () => svc.returnControl(s.id, { actor: 'agent-a' }),
    () => svc.addInstruction(s.id, { instruction: 'synthetic', actor: 'agent-a' }),
    () => svc.end(s.id, { actor: 'agent-a' }),
    () => svc.revoke(s.id, { reason: 'synthetic', actor: 'agent-a' }),
  ]) assert.throws(action, /only the owner may change preview control/);
  const after = svc.getSession(s.id);
  assert.equal(after.status, 'active'); assert.equal(after.controlOwner, 'agent');
  assert.equal(after.currentOperation, null);
  // Owner default/owner-attributed control transitions still work.
  assert.equal(svc.takeover(s.id, { actor: 'owner' }).controlOwner, 'owner');
  db.close();
});
