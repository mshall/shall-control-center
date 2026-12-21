import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { createApp } from '../src/app.js';
async function req(app, path) { const res = await app.request(path); return { status: res.status, body: await res.json() }; }


test('V5 proactive foreign webhook: owner allowlist, HMAC, dry-run, 2xx-only delivery, idempotency and inactive gate', async () => {
  const received = []; let respond = 204;
  const server = createServer((req, res) => { let body = ''; req.on('data', (chunk) => { body += chunk; }); req.on('end', () => { received.push({ url: req.url, headers: req.headers, body }); res.writeHead(respond); res.end(); }); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; const origin = `http://127.0.0.1:${port}`;
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, proactiveWebhookAllowlist: origin, proactiveWebhookSecret: 'synthetic-test-secret' });
  try {
    const { app, db } = runtime;
    const project = (await (await app.request('/api/v1/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: runtime.bootstrap.workspaceId, name: 'Webhook project' }) })).json()).project;
    const at = new Date().toISOString();
    db.prepare(`INSERT INTO proactive_findings (id,fingerprint,project_id,category,severity,title,summary,evidence_json,confidence,response_policy,status,first_detected_at,last_seen_at,created_at,updated_at) VALUES ('pf_webhook_fixture','wh:fixture',?,'test','high','Webhook fixture','Owned finding','[]',0.9,'notify','open',?,?,?,?)`).run(project.id, at, at, at, at);
    const post = async (body, id = 'pf_webhook_fixture') => { const res = await app.request(`/api/v1/intelligence/findings/${id}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
    const caps = await req(app, '/api/v1/intelligence/webhook/capabilities'); assert.equal(caps.status, 200); assert.deepEqual(caps.body.configuredOrigins, [origin]); assert.equal(caps.body.secretConfigured, true); assert.doesNotMatch(JSON.stringify(caps.body), /synthetic-test-secret/);
    const preview = await post({ url: origin + '/notify', dryRun: true });
    assert.equal(preview.status, 200, JSON.stringify(preview.body)); assert.equal(preview.body.dryRun, true); assert.equal(preview.body.payload.finding.title, 'Webhook fixture'); assert.equal(preview.body.payload.automaticRemediation, false); assert.equal(received.length, 0);
    assert.equal((await post({ url: 'http://127.0.0.1:9/notify' })).status >= 400, true, 'unlisted origin rejected');
    assert.equal((await post({ url: origin + '/notify' }, 'missing-finding')).status >= 400, true);
    const sent = await post({ url: origin + '/notify' });
    assert.equal(sent.status, 201, JSON.stringify(sent.body)); assert.equal(sent.body.delivered, true); assert.equal(received.length, 1);
    const got = received[0]; const expected = 'sha256=' + createHmac('sha256', 'synthetic-test-secret').update(got.body).digest('hex');
    assert.equal(got.url, '/notify'); assert.equal(got.headers['x-shall-event'], 'proactive.finding'); assert.equal(got.headers['x-shall-signature'], expected); assert.equal(JSON.parse(got.body).finding.id, 'pf_webhook_fixture'); assert.equal(JSON.parse(got.body).automaticRemediation, false);
    const replay = await post({ url: origin + '/notify' }); assert.equal(replay.status, 200); assert.equal(replay.body.skipped, true); assert.equal(received.length, 1);
    respond = 500; db.prepare("UPDATE proactive_findings SET status='open' WHERE id='pf_webhook_fixture'").run();
    // Different path is a distinct delivery key; a non-2xx must fail and must not create a success audit.
    const failed = await post({ url: origin + '/fail' }); assert.equal(failed.status >= 400, true, JSON.stringify(failed.body)); assert.equal(received.length, 2);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='proactive.webhook_delivery' AND json_extract(payload_json,'$.url') LIKE '%/fail'").get().c, 0);
    db.prepare("UPDATE proactive_findings SET status='resolved' WHERE id='pf_webhook_fixture'").run();
    assert.equal((await post({ url: origin + '/notify' })).status >= 400, true);
  } finally { runtime.db.close(); await new Promise((resolve) => server.close(resolve)); }
});

test('V5 proactive webhook UI: allowlisted destination modal, dry-run default and explicit confirmation', async () => {
  const { readFileSync } = await import('node:fs');
  const ui = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  for (const needle of ['data-proactive-webhook="${esc(f.id)}"', 'if (t.dataset.proactiveWebhook) { openProactiveWebhookModal(t.dataset.proactiveWebhook); return; }', 'async function openProactiveWebhookModal(findingId)', 'SHALL_PROACTIVE_WEBHOOK_ORIGINS', 'Dry-run preview sends nothing', '/api/v1/intelligence/webhook/capabilities', 'Owner-allowlisted origins:', 'No origins are allowlisted yet', 'id="pw-dry" checked', 'Send an external webhook notification for this proactive finding to the allowlisted destination?', '/api/v1/intelligence/findings/${encodeURIComponent(findingId)}/webhook', 'no remediation and no arbitrary URL fetch']) assert.ok(ui.includes(needle), needle);
});
