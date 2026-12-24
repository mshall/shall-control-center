import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
async function req(app, path, { method = 'GET', body } = {}) { const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, body: data }; }
test('V5 proactive desktop notification: explicit owner trigger, dry-run, active gate, idempotent audit and failure audit', async () => {
  const sent = []; let fail = false;
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, proactiveOsSender: async (payload) => { if (fail) throw new Error('synthetic sender failure'); sent.push(payload); return { deliveredTo: 'test-sender' }; } }); const { app, db } = runtime; try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Desktop notify project' } })).body.project; const at = new Date().toISOString();
    db.prepare(`INSERT INTO proactive_findings (id,fingerprint,project_id,category,severity,title,summary,evidence_json,confidence,response_policy,status,first_detected_at,last_seen_at,created_at,updated_at) VALUES ('pf_os_fixture','os:fixture',?,'test','high','Desktop notification fixture','Synthetic finding summary','[]',0.9,'notify','open',?,?,?,?)`).run(project.id, at, at, at, at);
    const post = async (body = {}, id = 'pf_os_fixture') => { const res = await app.request(`/api/v1/intelligence/findings/${id}/os-notify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
    const preview = await post({ dryRun: true }); assert.equal(preview.status, 200, JSON.stringify(preview.body)); assert.equal(preview.body.dryRun, true); assert.match(preview.body.notification.title, /Desktop notification fixture/); assert.equal(sent.length, 0);
    const first = await post(); assert.equal(first.status, 201, JSON.stringify(first.body)); assert.equal(first.body.delivered, true); assert.equal(sent.length, 1); assert.match(sent[0].title, /Vanthor proactive finding/);
    const replay = await post(); assert.equal(replay.status, 200); assert.equal(replay.body.skipped, true); assert.equal(sent.length, 1);
    db.prepare("UPDATE proactive_findings SET status='resolved' WHERE id='pf_os_fixture'").run(); assert.ok((await post()).status >= 400, 'resolved finding rejected');
    // New finding + sender failure writes failure audit only (no success audit).
    db.prepare(`INSERT INTO proactive_findings (id,fingerprint,project_id,category,severity,title,summary,evidence_json,confidence,response_policy,status,first_detected_at,last_seen_at,created_at,updated_at) VALUES ('pf_os_fail','os:fail',?,'test','medium','Failure fixture','Failure summary','[]',0.9,'notify','open',?,?,?,?)`).run(project.id, at, at, at, at); fail = true;
    const failed = await post({}, 'pf_os_fail'); assert.ok(failed.status >= 400, JSON.stringify(failed.body)); assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='proactive.os_notification' AND json_extract(payload_json,'$.findingId')='pf_os_fail'").get().c, 0); assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='proactive.os_notification_failure' AND json_extract(payload_json,'$.findingId')='pf_os_fail'").get().c, 1);
  } finally { db.close(); }
});

test('V5 proactive desktop notification UI: dry-run default, explicit confirm and no remediation wording', async () => {
  const { readFileSync } = await import('node:fs');
  const ui = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  for (const needle of ['data-proactive-os-notify="${esc(f.id)}"', 'if (t.dataset.proactiveOsNotify) { openProactiveOsNotifyModal(t.dataset.proactiveOsNotify); return; }', 'function openProactiveOsNotifyModal(findingId)', 'id="pon-dry" checked', 'Send a local macOS desktop notification for this proactive finding?', '/api/v1/intelligence/findings/${encodeURIComponent(findingId)}/os-notify', 'No network or external provider; notification only — no remediation.', 'Dry-run preview does not call osascript.']) assert.ok(ui.includes(needle), needle);
});
