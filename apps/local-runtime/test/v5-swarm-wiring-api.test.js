// V5 swarm API wiring — HTTP tests for the routes added to app.js:
// context preview/index mode, template scaffolds, design CSS/diff, proactive
// policy runner, variant preview/diff/readiness/worktree-plan, outcome
// capture/joins. Success, validation 400, missing/other-project 404 and
// read-only behaviour are asserted against an in-memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data, headers: res.headers, text };
}
const newProject = async (app, name) => {
  // V6.2: project creation requires an explicit workspaceId (fixture reads the
  // owner's listed workspaces and passes the first active id).
  const listed = await req(app, '/api/v1/workspaces');
  const workspaceId = listed.body.workspaces[0].id;
  const created = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.project;
};
const countRows = (db, table, where = '', ...args) => db.prepare(`SELECT COUNT(*) AS c FROM ${table}${where ? ` WHERE ${where}` : ''}`).get(...args).c;
const dumpRows = (db, table, orderBy = 'id') => JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all());
const blockedPrompt = async (app, db, projectId, promptText) => {
  const created = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId, promptText, mode: 'execute', queueOnly: true } });
  assert.ok(created.body.id, JSON.stringify(created.body));
  db.prepare("UPDATE prompt_runs SET status='blocked', error=? WHERE id=?").run('Synthetic blocked change for API wiring test', created.body.id);
  return created.body.id;
};

test('V5 swarm wiring: context-graph preview is read-only and index forwards incremental/full mode', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'Graph Wiring Project');
    const other = await newProject(app, 'Graph Wiring Other');
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Wire preview and index mode through the HTTP API', mode: 'plan', queueOnly: true } });
    db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('rqw1',?,?,'RW1','Preview and mode must be visible through HTTP','verified')").run(prompt.body.id, project.id);

    const before = { nodes: countRows(db, 'context_nodes'), edges: countRows(db, 'context_edges') };
    assert.equal((await req(app, '/api/v1/context-graph/preview')).status, 400);
    assert.equal((await req(app, '/api/v1/context-graph/preview?projectId=missing')).status, 404);
    assert.equal((await req(app, `/api/v1/context-graph/preview?projectId=${project.id}&mode=bogus`)).status, 400);

    const preview = await req(app, `/api/v1/context-graph/preview?projectId=${project.id}`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.projectId, project.id);
    assert.equal(preview.body.mode, 'incremental');
    assert.equal(preview.body.upToDate, false);
    assert.ok(preview.body.changes.nodes.created >= 2);
    assert.ok(preview.body.sources && Array.isArray(preview.body.changedSources));
    assert.equal(preview.text.includes('indexedAt'), false, 'preview must not claim to have indexed');
    assert.equal(countRows(db, 'context_nodes'), before.nodes, 'preview must not write nodes');
    assert.equal(countRows(db, 'context_edges'), before.edges, 'preview must not write edges');

    const full = await req(app, '/api/v1/context-graph/index', { method: 'POST', body: { projectId: project.id, mode: 'full' } });
    assert.equal(full.status, 200, JSON.stringify(full.body));
    assert.equal(full.body.mode, 'full');
    assert.equal(full.body.projectId, project.id);
    assert.equal(full.body.nodesSeen, 2);
    assert.equal(full.body.summary.nodeCount, 2);
    assert.equal(full.body.summary.edgeCount, 1);
    assert.equal(full.body.changes.nodes.created, 2);
    assert.ok(full.body.indexedAt && full.body.sources && Array.isArray(full.body.changedSources));

    const incremental = await req(app, '/api/v1/context-graph/index', { method: 'POST', body: { projectId: project.id } });
    assert.equal(incremental.status, 200, JSON.stringify(incremental.body));
    assert.equal(incremental.body.mode, 'incremental');
    assert.equal(incremental.body.changes.nodes.created, 0);
    assert.equal(incremental.body.changes.nodes.updated, 0);
    assert.ok(incremental.body.changes.nodes.unchanged >= 2);
    assert.equal(incremental.body.summary.nodeCount, 2);

    // A later explicit full run really rewrites stored rows (the forwarded
    // mode reaches the service planner, it is not only echoed back).
    const fullAgain = await req(app, '/api/v1/context-graph/index', { method: 'POST', body: { projectId: project.id, mode: 'full' } });
    assert.equal(fullAgain.status, 200, JSON.stringify(fullAgain.body));
    assert.equal(fullAgain.body.mode, 'full');
    assert.equal(fullAgain.body.changes.nodes.created, 0);
    assert.equal(fullAgain.body.changes.nodes.updated, 2);

    const fresh = await req(app, `/api/v1/context-graph/preview?projectId=${project.id}`);
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.upToDate, true);
    const settled = { nodes: countRows(db, 'context_nodes'), edges: countRows(db, 'context_edges') };
    const fullPreview = await req(app, `/api/v1/context-graph/preview?projectId=${project.id}&mode=full`);
    assert.equal(fullPreview.status, 200);
    assert.equal(fullPreview.body.mode, 'full');
    assert.notEqual(fullPreview.body.upToDate, true, 'full mode always plans a heartbeat write');
    assert.deepEqual({ nodes: countRows(db, 'context_nodes'), edges: countRows(db, 'context_edges') }, settled, 'preview is read-only in every mode');

    assert.equal((await req(app, '/api/v1/context-graph/index', { method: 'POST', body: { projectId: project.id, mode: 'bogus' } })).status, 400);
    assert.equal((await req(app, '/api/v1/context-graph/index', { method: 'POST', body: { projectId: 'missing' } })).status, 404);
    const isolated = await req(app, `/api/v1/context-graph/preview?projectId=${other.id}`);
    assert.equal(isolated.status, 200);
    assert.equal(isolated.body.nodesSeen, 0);
    assert.equal(isolated.body.upToDate, true);
  } finally { runtime.db.close(); }
});

test('V5 swarm wiring: template scaffold preview/export are deterministic attachments and write nothing', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const list = await req(app, '/api/v1/templates');
    assert.equal(list.status, 200);
    const template = list.body.templates.find((t) => t.builtin) ?? list.body.templates[0];
    assert.ok(template, 'at least one built-in template exists');
    const before = { projects: countRows(db, 'projects'), templates: countRows(db, 'startup_templates'), specs: countRows(db, 'specifications') };

    const name = 'Acme Rocket';
    const scaffold = await req(app, `/api/v1/templates/${template.id}/scaffold?projectName=${encodeURIComponent(name)}`);
    assert.equal(scaffold.status, 200, JSON.stringify(scaffold.body));
    assert.equal(scaffold.body.format, 'shall-template-scaffold-v1');
    assert.equal(scaffold.body.template.id, template.id);
    assert.equal(scaffold.body.projectName, name);
    assert.equal(scaffold.body.packageName, 'acme-rocket');
    assert.equal(scaffold.body.deterministic, true);
    assert.equal(scaffold.body.writes, 'none');
    assert.equal(scaffold.body.sideEffects, 'none');
    assert.equal(scaffold.body.validation.ok, true);
    assert.ok(scaffold.body.files.length > 0);
    assert.ok(scaffold.body.files.every((file) => typeof file.path === 'string' && typeof file.content === 'string'));
    assert.equal(scaffold.body.validation.fileCount, scaffold.body.files.length);
    assert.match(scaffold.body.contentDigest, /^[0-9a-f]{64}$/);

    const defaults = await req(app, `/api/v1/templates/${template.id}/scaffold`);
    assert.equal(defaults.status, 200);
    assert.equal(defaults.body.projectName, template.name);
    assert.match(defaults.body.packageName, /^[a-z0-9-]+$/);

    const exported = await req(app, `/api/v1/templates/${template.id}/scaffold/export?projectName=${encodeURIComponent(name)}`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type') ?? '', /^application\/json\b/i);
    assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="acme-rocket.scaffold.json"');
    assert.deepEqual(exported.body, scaffold.body);
    assert.equal('exportedAt' in exported.body, false);
    const secondExport = await req(app, `/api/v1/templates/${template.id}/scaffold/export?projectName=${encodeURIComponent(name)}`);
    assert.deepEqual(secondExport.body, exported.body);

    // Hostile-looking names never reach the filename through the package slug.
    const hostile = await req(app, `/api/v1/templates/${template.id}/scaffold/export?projectName=${encodeURIComponent('Acme "Quoted"; evil/name')}`);
    assert.equal(hostile.status, 200);
    assert.match(hostile.body.packageName, /^[a-z0-9-]+$/);
    assert.equal(hostile.headers.get('content-disposition'), `attachment; filename="${hostile.body.packageName}.scaffold.json"`);
    assert.equal(hostile.body.files.filter((file) => file.path === 'README.md').length, 1);

    assert.equal((await req(app, `/api/v1/templates/${template.id}/scaffold?projectName=${'x'.repeat(161)}`)).status, 400);
    assert.equal((await req(app, `/api/v1/templates/${template.id}/scaffold/export?projectName=${'x'.repeat(161)}`)).status, 400);
    assert.equal((await req(app, `/api/v1/templates/${template.id}/scaffold?projectName=%20%20`)).status, 400);
    assert.equal((await req(app, '/api/v1/templates/missing/scaffold')).status, 404);
    assert.equal((await req(app, '/api/v1/templates/missing/scaffold/export')).status, 404);

    assert.deepEqual({ projects: countRows(db, 'projects'), templates: countRows(db, 'startup_templates'), specs: countRows(db, 'specifications') }, before, 'scaffold GETs must not create project/spec/template rows');
  } finally { runtime.db.close(); }
});

test('V5 swarm wiring: design CSS export and token diff validate input and enforce project scope on BOTH systems without writes', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'Design Wiring Project');
    const other = await newProject(app, 'Design Wiring Other');
    const mkSystem = async (projectId, name) => {
      const created = await req(app, '/api/v1/design/systems', { method: 'POST', body: { projectId, name, description: 'Synthetic', direction: 'Calm' } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      return created.body.id;
    };
    const a1 = await mkSystem(project.id, 'Tokens v1');
    const a2 = await mkSystem(project.id, 'Tokens v2');
    const b1 = await mkSystem(other.id, 'Foreign Tokens');
    const addToken = async (systemId, body) => {
      const added = await req(app, `/api/v1/design/systems/${systemId}/tokens`, { method: 'POST', body });
      assert.equal(added.status, 201, JSON.stringify(added.body));
    };
    await addToken(a1, { tokenType: 'color', name: 'brand.primary', lightValue: '#123456', darkValue: '#abcdef' });
    await addToken(a1, { tokenType: 'spacing', name: 'card', lightValue: '12px', darkValue: '8px' });
    await addToken(a1, { tokenType: 'color', name: 'brand.bad', value: 'url(https://example.invalid/x)' });
    await addToken(a2, { tokenType: 'color', name: 'brand.primary', value: '#654321' });
    await addToken(a2, { tokenType: 'color', name: 'surface.base', value: '#ffffff' });
    await addToken(a2, { tokenType: 'radius', name: 'sm', lightValue: '4px', darkValue: '2px' });
    await addToken(b1, { tokenType: 'color', name: 'brand.primary', value: '#000000' });

    const before = { systems: dumpRows(db, 'design_systems'), tokens: dumpRows(db, 'design_tokens') };

    const css = await req(app, `/api/v1/design/systems/${a1}/tokens/css?projectId=${project.id}`);
    assert.equal(css.status, 200, JSON.stringify(css.body));
    assert.equal(css.body.format, 'shall-design-css-v1');
    assert.equal(css.body.systemId, a1);
    assert.deepEqual(css.body.selectors, { light: ':root', dark: '[data-theme="dark"]' });
    assert.match(css.body.css, /:root \{/);
    assert.ok(css.body.css.includes('--shall-color-brand-primary: #123456;'));
    assert.ok(css.body.css.includes('--shall-spacing-card: 12px;'));
    assert.ok(css.body.css.includes('[data-theme="dark"] {'));
    assert.ok(css.body.css.includes('--shall-color-brand-primary: #abcdef;'));
    assert.ok(css.body.css.includes('--shall-spacing-card: 8px;'));
    assert.equal(css.body.css.includes('url('), false);
    assert.equal(css.body.counts.tokens, 3);
    assert.equal(css.body.counts.emitted, 2);
    assert.equal(css.body.counts.skipped, 1);
    assert.ok(css.body.skipped.some((entry) => entry.name === 'brand.bad' && entry.reason === 'unsupported_value'));

    const customPrefix = await req(app, `/api/v1/design/systems/${a1}/tokens/css?prefix=acme&projectId=${project.id}`);
    assert.equal(customPrefix.status, 200);
    assert.ok(customPrefix.body.css.includes('--acme-color-brand-primary: #123456;'));

    // Existing GET-by-id scope convention still allows omitting projectId, but
    // a supplied projectId (even empty) must match.
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/css`)).status, 200);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/css?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/css?projectId=missing`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/css?projectId=`)).status, 404);
    assert.equal((await req(app, '/api/v1/design/systems/missing/tokens/css')).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/css?prefix=${encodeURIComponent('Bad Prefix')}&projectId=${project.id}`)).status, 400);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/css?prefix=${'a'.repeat(33)}&projectId=${project.id}`)).status, 400);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/css?prefix=&projectId=${project.id}`)).status, 400);

    const diff = await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=${a2}&projectId=${project.id}`);
    assert.equal(diff.status, 200, JSON.stringify(diff.body));
    assert.equal(diff.body.format, 'shall-design-token-diff-v1');
    assert.equal(diff.body.before.systemId, a1);
    assert.equal(diff.body.after.systemId, a2);
    assert.equal(diff.body.summary.hasChanges, true);
    assert.equal(diff.body.summary.added, 2);
    assert.equal(diff.body.summary.removed, 2);
    assert.equal(diff.body.summary.changed, 1);
    assert.equal(diff.body.summary.totalBefore, 3);
    assert.equal(diff.body.summary.totalAfter, 3);
    const changed = diff.body.changed[0];
    assert.equal(changed.name, 'brand.primary');
    assert.deepEqual(changed.fields.sort(), ['darkValue', 'lightValue', 'value']);

    const selfDiff = await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=${a1}&projectId=${project.id}`);
    assert.equal(selfDiff.status, 200);
    assert.equal(selfDiff.body.summary.hasChanges, false);
    assert.equal(selfDiff.body.summary.unchanged, 3);

    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?projectId=${project.id}`)).status, 400);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=&projectId=${project.id}`)).status, 400);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=missing&projectId=${project.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=missing`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/missing/tokens/diff?against=${a1}&projectId=${project.id}`)).status, 404);

    // Project scope is enforced on both the :id system and the `against` system.
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=${b1}&projectId=${project.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${b1}/tokens/diff?against=${a1}&projectId=${project.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=${a2}&projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=${a2}&projectId=missing`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${a1}/tokens/diff?against=${a2}&projectId=`)).status, 404);

    assert.equal(dumpRows(db, 'design_systems'), before.systems, 'CSS/diff GETs must not mutate systems');
    assert.equal(dumpRows(db, 'design_tokens'), before.tokens, 'CSS/diff GETs must not mutate token rows');
  } finally { runtime.db.close(); }
});

test('V5 swarm wiring: proactive policy runner routes gate delivery by explicit authorization and project scope, dedupe and stay read-only on reads', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'Policy Wiring Project');
    const other = await newProject(app, 'Policy Wiring Other');
    await blockedPrompt(app, db, project.id, 'Wire proactive policy delivery');
    const scan = await req(app, '/api/v1/intelligence/scan', { method: 'POST', body: { projectId: project.id } });
    assert.equal(scan.status, 200, JSON.stringify(scan.body));
    const findings = (await req(app, `/api/v1/intelligence/findings?projectId=${project.id}`)).body.findings;
    assert.equal(findings.length, 1, 'one blocked prompt yields exactly one finding');
    const finding = findings[0];
    assert.equal(finding.responsePolicy, 'notify');
    assert.equal(finding.projectId, project.id);

    const initialStatus = await req(app, '/api/v1/intelligence/policies/status');
    assert.equal(initialStatus.status, 200);
    assert.equal(initialStatus.body.lastRun, null);
    assert.deepEqual(initialStatus.body.totals, { delivered: 0, notifications: 0, actions: 0, failed: 0 });
    assert.deepEqual((await req(app, '/api/v1/intelligence/policies/deliveries')).body.deliveries, []);

    const auditBefore = countRows(db, 'audit_events');
    const notifBefore = countRows(db, 'notifications');
    // Validation errors throw before any run/audit/notification write.
    assert.equal((await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: {} })).status, 400);
    assert.equal((await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, authorizedPolicies: ['auto_remediate'] } })).status, 400);
    assert.equal((await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, authorizedPolicies: ['notify'], limits: { maxDeliveries: 101 } } })).status, 400);
    assert.equal((await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, authorizedPolicies: ['notify'], dryRun: 'yes' } })).status, 400);
    assert.equal((await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: 'missing', authorizedPolicies: ['notify'] } })).status, 404);
    assert.equal(countRows(db, 'audit_events'), auditBefore, 'invalid runs write no audit rows');
    assert.equal(countRows(db, 'notifications'), notifBefore);

    const dryRun = await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, authorizedPolicies: ['notify'], dryRun: true } });
    assert.equal(dryRun.status, 200, JSON.stringify(dryRun.body));
    assert.equal(dryRun.body.dryRun, true);
    assert.equal(dryRun.body.counts.delivered, 0);
    assert.equal(dryRun.body.counts.previewed, 1);
    assert.equal(dryRun.body.decisions[0].outcome, 'preview');
    assert.equal(dryRun.body.decisions[0].reasonCode, 'dry_run');
    assert.equal(countRows(db, 'audit_events'), auditBefore, 'dry run writes no audit rows');
    assert.equal(countRows(db, 'notifications'), notifBefore, 'dry run writes no notifications');
    assert.equal((await req(app, '/api/v1/intelligence/policies/status')).body.lastRun, null, 'dry run does not update lastRun');

    const delivered = await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, authorizedPolicies: ['notify'], actor: 'owner', trigger: 'manual' } });
    assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
    assert.equal(delivered.body.status, 'completed');
    assert.equal(delivered.body.dryRun, false);
    assert.equal(delivered.body.counts.delivered, 1);
    assert.equal(delivered.body.counts.notifications, 1);
    assert.equal(delivered.body.decisions.length, 1);
    const delivery = delivered.body.decisions[0];
    assert.equal(delivery.findingId, finding.id);
    assert.equal(delivery.outcome, 'delivered');
    assert.equal(delivery.channel, 'notification');
    assert.ok(delivery.notificationId);
    const notification = db.prepare('SELECT * FROM notifications WHERE id = ?').get(delivery.notificationId);
    assert.ok(notification, 'delivery created the in-app notification row');
    assert.equal(notification.ref_id, project.id);
    assert.equal(notification.type, 'proactive_finding');
    assert.equal(notification.title, `Proactive finding: ${finding.title}`);
    assert.match(notification.body, /No automatic remediation was performed/);
    assert.equal(countRows(db, 'notifications', 'ref_id = ?', project.id), 1);
    // Delivery never changes the finding status or runs remediation.
    assert.equal(db.prepare('SELECT status FROM proactive_findings WHERE id = ?').get(finding.id).status, 'open');

    const duplicate = await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, authorizedPolicies: ['notify'] } });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.counts.delivered, 0);
    assert.equal(duplicate.body.counts.alreadyDelivered, 1);
    assert.equal(duplicate.body.decisions[0].reasonCode, 'already_delivered');
    assert.equal(countRows(db, 'notifications', 'ref_id = ?', project.id), 1, 'repeat run cannot duplicate the notification');

    const status = await req(app, '/api/v1/intelligence/policies/status');
    assert.equal(status.status, 200);
    assert.equal(status.body.lastRun.runId, duplicate.body.runId);
    assert.equal(status.body.recentRuns.length, 2);
    assert.equal(status.body.recentDeliveries.length, 1);
    assert.deepEqual(status.body.totals, { delivered: 1, notifications: 1, actions: 0, failed: 0 });

    const deliveries = await req(app, '/api/v1/intelligence/policies/deliveries');
    assert.equal(deliveries.status, 200);
    assert.equal(deliveries.body.deliveries.length, 1);
    assert.equal(deliveries.body.deliveries[0].findingId, finding.id);
    assert.equal(deliveries.body.deliveries[0].outcome, 'delivered');
    assert.equal(deliveries.body.deliveries[0].projectId, project.id);
    assert.deepEqual((await req(app, `/api/v1/intelligence/policies/deliveries?findingId=${finding.id}&outcome=delivered&limit=1`)).body.deliveries.map((d) => d.findingId), [finding.id]);
    assert.deepEqual((await req(app, '/api/v1/intelligence/policies/deliveries?outcome=failed')).body.deliveries, []);
    assert.deepEqual((await req(app, '/api/v1/intelligence/policies/deliveries?findingId=missing')).body.deliveries, []);
    assert.equal((await req(app, '/api/v1/intelligence/policies/deliveries?limit=0')).status, 400);
    assert.equal((await req(app, '/api/v1/intelligence/policies/deliveries?limit=abc')).status, 400);
    assert.equal((await req(app, '/api/v1/intelligence/policies/deliveries?limit=501')).status, 400);
    assert.equal((await req(app, '/api/v1/intelligence/policies/deliveries?outcome=bogus')).status, 400);

    // create_backlog converts only to an open Action Required REVIEW item —
    // no work item, queued prompt, code change or remediation is created.
    const policy = await req(app, `/api/v1/intelligence/findings/${finding.id}/policy`, { method: 'PATCH', body: { policy: 'create_backlog' } });
    assert.equal(policy.status, 200);
    assert.equal(policy.body.responsePolicy, 'create_backlog');
    const workItemsBefore = countRows(db, 'work_items');
    const promptsBefore = countRows(db, 'prompt_runs');
    const actionRun = await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, authorizedPolicies: ['create_backlog'] } });
    assert.equal(actionRun.status, 200, JSON.stringify(actionRun.body));
    assert.equal(actionRun.body.counts.actions, 1);
    const actionDecision = actionRun.body.decisions.find((decision) => decision.channel === 'action');
    assert.ok(actionDecision && actionDecision.actionItemId);
    const actionItem = db.prepare('SELECT * FROM action_items WHERE id = ?').get(actionDecision.actionItemId);
    assert.equal(actionItem.kind, 'review');
    assert.equal(actionItem.requested_by, 'proactive_policy');
    assert.equal(actionItem.project_id, project.id);
    assert.equal(actionItem.prompt_id, null);
    assert.match(actionItem.title, /^Review proactive finding:/);
    assert.match(actionItem.detail, /No automatic remediation, backlog work item, queued prompt or code change was performed/);
    assert.equal(countRows(db, 'work_items'), workItemsBefore, 'create_backlog must not create a work item');
    assert.equal(countRows(db, 'prompt_runs'), promptsBefore, 'create_backlog must not queue a prompt');
    const actionStatus = await req(app, '/api/v1/intelligence/policies/status');
    assert.deepEqual(actionStatus.body.totals, { delivered: 2, notifications: 1, actions: 1, failed: 0 });
    assert.equal((await req(app, '/api/v1/intelligence/policies/deliveries')).body.deliveries.length, 2);

    // Explicit project scope: a foreign finding is refused (skipped), never delivered.
    await blockedPrompt(app, db, other.id, 'Foreign project blocked prompt');
    const otherScan = await req(app, '/api/v1/intelligence/scan', { method: 'POST', body: { projectId: other.id } });
    assert.equal(otherScan.status, 200, JSON.stringify(otherScan.body));
    const otherFinding = (await req(app, `/api/v1/intelligence/findings?projectId=${other.id}`)).body.findings[0];
    assert.ok(otherFinding && otherFinding.projectId === other.id);
    const crossRun = await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: project.id, findingIds: [otherFinding.id], authorizedPolicies: ['notify'] } });
    assert.equal(crossRun.status, 200, JSON.stringify(crossRun.body));
    assert.equal(crossRun.body.counts.delivered, 0);
    assert.equal(crossRun.body.decisions[0].reasonCode, 'outside_project');
    assert.equal(countRows(db, 'notifications', 'ref_id = ?', other.id), 0, 'foreign finding is not delivered');
    assert.equal(countRows(db, 'notifications', 'ref_id = ?', project.id), 1, 'own project notifications unchanged');

    // A stored policy is never delivered without explicit authorization for it.
    const notAuthorized = await req(app, '/api/v1/intelligence/policies/run', { method: 'POST', body: { projectId: other.id, authorizedPolicies: ['recommend'] } });
    assert.equal(notAuthorized.status, 200);
    assert.equal(notAuthorized.body.counts.delivered, 0);
    assert.equal(notAuthorized.body.decisions[0].reasonCode, 'policy_not_authorized');
    assert.equal(countRows(db, 'notifications', 'ref_id = ?', other.id), 0);

    // Read endpoints are pure: reading status/deliveries changes no rows.
    const readSnapshot = JSON.stringify([db.prepare('SELECT * FROM audit_events ORDER BY id').all(), db.prepare('SELECT * FROM notifications ORDER BY id').all(), db.prepare('SELECT * FROM action_items ORDER BY id').all()]);
    await req(app, '/api/v1/intelligence/policies/status');
    await req(app, '/api/v1/intelligence/policies/deliveries?limit=500');
    const afterReadSnapshot = JSON.stringify([db.prepare('SELECT * FROM audit_events ORDER BY id').all(), db.prepare('SELECT * FROM notifications ORDER BY id').all(), db.prepare('SELECT * FROM action_items ORDER BY id').all()]);
    assert.equal(afterReadSnapshot, readSnapshot);
  } finally { runtime.db.close(); }
});

test('V5 swarm wiring: variant preview/diff/adoption-readiness/worktree-plan validate, scope by group+project and stay read-only', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'Variants Wiring Project');
    const other = await newProject(app, 'Variants Wiring Other');
    const created = await req(app, '/api/v1/variants/groups', { method: 'POST', body: { projectId: project.id, title: 'Wiring variants', objective: 'Compare wired preview routes', variantType: 'ui_design' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const gid = created.body.id;
    const addVariant = async (body) => {
      const added = await req(app, `/api/v1/variants/groups/${gid}/items`, { method: 'POST', body });
      assert.equal(added.status, 201, JSON.stringify(added.body));
      return added.body.variants.find((variant) => variant.label === body.label).id;
    };
    const v1 = await addVariant({ label: 'Candidate A', agentName: 'agent-a', branch: 'variant/a', commitRef: 'aa11', previewUrl: 'http://127.0.0.1/a' });
    const v2 = await addVariant({ label: 'Candidate B', agentName: 'agent-b' });
    for (const [variantId, body] of [
      [v1, { metric: 'usability', value: 8, unit: 'points', subjective: true, evidence: 'Usability test A' }],
      [v1, { metric: 'test_coverage', value: 70, unit: 'percent', subjective: false, evidence: 'Coverage A' }],
      [v2, { metric: 'usability', value: 9, unit: 'points', subjective: true, evidence: 'Usability test B' }],
    ]) {
      const measured = await req(app, `/api/v1/variants/items/${variantId}/measurements`, { method: 'POST', body });
      assert.equal(measured.status, 201, JSON.stringify(measured.body));
    }
    const otherGroup = await req(app, '/api/v1/variants/groups', { method: 'POST', body: { projectId: other.id, title: 'Foreign group', objective: 'Foreign', variantType: 'ui_design' } });
    assert.equal(otherGroup.status, 201);
    const foreignVariant = (await req(app, `/api/v1/variants/groups/${otherGroup.body.id}/items`, { method: 'POST', body: { label: 'Foreign A' } })).body.variants[0].id;

    const snapshot = () => JSON.stringify({
      groups: db.prepare('SELECT * FROM variant_groups ORDER BY id').all(),
      variants: db.prepare('SELECT * FROM variants ORDER BY id').all(),
      measurements: db.prepare('SELECT * FROM variant_measurements ORDER BY id').all(),
      decisions: db.prepare('SELECT * FROM variant_decisions ORDER BY id').all(),
      worktrees: db.prepare('SELECT * FROM worktrees ORDER BY id').all(),
      repositories: db.prepare('SELECT * FROM repositories ORDER BY id').all(),
    });
    const before = snapshot();

    const preview = await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=${project.id}`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.groupId, gid);
    assert.equal(preview.body.variants.length, 2);
    assert.equal(preview.body.capabilities.readOnly, true);
    assert.equal(preview.body.capabilities.browserPreviewExecuted, false);
    assert.match(preview.body.policy, /No browser preview/);
    assert.equal(preview.body.variants.every((variant) => variant.preview.runtimeChecked === false), true);

    const filtered = await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=${project.id}&variantId=${v1}&requiredMetrics=test_coverage,usability`);
    assert.equal(filtered.status, 200, JSON.stringify(filtered.body));
    assert.equal(filtered.body.variants.length, 1);
    assert.equal(filtered.body.variants[0].id, v1);
    assert.deepEqual(filtered.body.requiredMetrics, ['usability', 'test_coverage']);
    assert.deepEqual(filtered.body.variants[0].evidence.missingRequiredMetrics, []);
    const repeated = await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=${project.id}&variantId=${v2}&requiredMetrics=test_coverage&requiredMetrics=usability`);
    assert.equal(repeated.status, 200);
    assert.deepEqual(repeated.body.requiredMetrics, ['usability', 'test_coverage']);
    assert.deepEqual(repeated.body.variants[0].evidence.missingRequiredMetrics, ['test_coverage']);
    assert.ok(repeated.body.variants[0].gaps.some((gap) => gap.code === 'required_metric_missing' && gap.metric === 'test_coverage'));
    const emptyMetrics = await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=${project.id}&requiredMetrics=`);
    assert.equal(emptyMetrics.status, 200);
    assert.deepEqual(emptyMetrics.body.requiredMetrics, []);

    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=${project.id}&requiredMetrics=not_a_metric`)).status, 400);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=${project.id}&variantId=missing`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=missing`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/preview?projectId=`)).status, 404);
    assert.equal((await req(app, '/api/v1/variants/groups/missing/preview')).status, 404);

    const diff = await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${project.id}&baseVariantId=${v1}&candidateVariantId=${v2}&requiredMetrics=usability`);
    assert.equal(diff.status, 200, JSON.stringify(diff.body));
    assert.equal(diff.body.base.id, v1);
    assert.equal(diff.body.candidate.id, v2);
    assert.deepEqual(diff.body.requiredMetrics, ['usability']);
    const usability = diff.body.metricDiffs.find((row) => row.metric === 'usability');
    assert.equal(usability.status, 'compared'); assert.equal(usability.delta, 1); assert.equal(usability.better, 'candidate');
    const coverage = diff.body.metricDiffs.find((row) => row.metric === 'test_coverage');
    assert.equal(coverage.status, 'missing_candidate'); assert.equal(coverage.delta, null); assert.equal(coverage.better, null);
    assert.equal(diff.body.summary.compared, 1);
    assert.equal(diff.body.summary.missingCandidate, 1);
    assert.equal(diff.body.sourceDiff.performed, false);
    assert.equal(diff.body.previews.runtimeCheck, 'not_performed');
    assert.equal(diff.body.capabilities.readOnly, true);

    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${project.id}`)).status, 400);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${project.id}&baseVariantId=${v1}`)).status, 400, 'no selected candidate to default to');
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${project.id}&baseVariantId=${v1}&candidateVariantId=${v1}`)).status, 400);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${project.id}&baseVariantId=missing&candidateVariantId=${v2}`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${project.id}&baseVariantId=${v1}&candidateVariantId=${foreignVariant}`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${project.id}&baseVariantId=${v1}&candidateVariantId=${v2}&requiredMetrics=bad`)).status, 400);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/diff?projectId=${other.id}&baseVariantId=${v1}&candidateVariantId=${v2}`)).status, 404);

    const readiness = await req(app, `/api/v1/variants/groups/${gid}/adoption-readiness?projectId=${project.id}&variantId=${v1}&requiredMetrics=usability`);
    assert.equal(readiness.status, 200, JSON.stringify(readiness.body));
    assert.equal(readiness.body.target.id, v1);
    assert.equal(readiness.body.manualOnly, true);
    assert.equal(readiness.body.ready, false);
    assert.equal(readiness.body.status, 'blocked');
    assert.deepEqual(readiness.body.requiredMetrics, ['usability']);
    assert.equal(readiness.body.requiredMetricsSource, 'explicit');
    assert.equal(readiness.body.manualSteps.length, 4);
    assert.ok(readiness.body.manualSteps.every((step) => step.performedBy === 'human' && step.executed === false));
    assert.match(readiness.body.planDigest, /^[0-9a-f]{64}$/);
    assert.equal(readiness.body.capabilities.mergePerformed, false);
    assert.equal(readiness.body.capabilities.worktreeCreated, false);
    assert.equal(readiness.body.capabilities.branchOperationsPerformed, false);
    const unselected = await req(app, `/api/v1/variants/groups/${gid}/adoption-readiness?projectId=${project.id}`);
    assert.equal(unselected.status, 200);
    assert.equal(unselected.body.target, null);
    assert.equal(unselected.body.status, 'blocked');
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/adoption-readiness?projectId=${project.id}&variantId=missing`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/adoption-readiness?projectId=other&variantId=${v1}`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/adoption-readiness?projectId=${project.id}&requiredMetrics=bad`)).status, 400);

    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/worktree-plan?projectId=${project.id}`)).status, 400, 'no selection and no variantId');
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/worktree-plan?projectId=${project.id}&variantId=missing`)).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/worktree-plan?projectId=${other.id}&variantId=${v1}`)).status, 404);
    const relative = encodeURIComponent('relative/path');
    const parentSegment = encodeURIComponent('/tmp/../etc');
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/worktree-plan?projectId=${project.id}&variantId=${v1}&worktreeRoot=${relative}`)).status, 400);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/worktree-plan?projectId=${project.id}&variantId=${v1}&worktreeRoot=${parentSegment}`)).status, 400);
    const plan = await req(app, `/api/v1/variants/groups/${gid}/worktree-plan?projectId=${project.id}&variantId=${v1}&worktreeRoot=${encodeURIComponent('/tmp/shall-wiring-plans')}`);
    assert.equal(plan.status, 200, JSON.stringify(plan.body));
    assert.equal(plan.body.groupId, gid);
    assert.equal(plan.body.variantId, v1);
    assert.equal(plan.body.alreadyLinked, false);
    assert.equal(plan.body.action, 'create_isolated_worktree');
    assert.ok(plan.body.worktreePath.suggested.startsWith('/tmp/shall-wiring-plans/'));
    assert.equal(plan.body.branch.suggested, 'variant/a');
    assert.equal(plan.body.branch.source, 'recorded_variant_branch');
    assert.equal(plan.body.capabilities.worktreeCreated, false);
    assert.equal(plan.body.capabilities.filesystemChecked, false);
    assert.match(plan.body.policy, /never created, checked out or persisted/);
    assert.ok(plan.body.blockers.some((blocker) => blocker.code === 'no_repository'));

    assert.equal(snapshot(), before, 'the four read-only variant GETs must not mutate any variant/worktree row');

    // No adopt/merge route exists at all; selection recording is the only write path.
    const writeLikeVariantRoutes = runtime.app.routes.filter((route) => route.path.startsWith('/api/v1/variants/') && route.method !== 'GET');
    assert.equal(writeLikeVariantRoutes.some((route) => /adopt|merge/i.test(route.path)), false, 'no adopt/merge route may be registered');
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/adopt`, { method: 'POST', body: { projectId: project.id } })).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/merge`, { method: 'POST', body: { projectId: project.id } })).status, 404);
    assert.equal((await req(app, `/api/v1/variants/groups/${gid}/preview`, { method: 'POST', body: { projectId: project.id } })).status, 404);
  } finally { runtime.db.close(); }
});

test('V5 swarm wiring: outcome usage capture is project-scoped, atomic, idempotent and joins stay compatible with usage/analytics', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'Outcome Wiring Project');
    const other = await newProject(app, 'Outcome Wiring Other');
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Outcome capture wiring prompt', mode: 'plan', queueOnly: true } });
    assert.ok(prompt.body.id, JSON.stringify(prompt.body));

    const batch = {
      projectId: project.id,
      sourceKind: 'provider_invoice',
      sourceReference: 'INV-2026-12',
      sourceUrl: 'https://billing.example/inv/12',
      evidence: 'Synthetic invoice PDF + line items',
      currency: 'USD',
      capturedAt: '2026-12-20T12:00:00.000Z',
      recordedAt: '2026-12-20T12:00:00.000Z',
      rows: [
        { lineRef: 'L1', costClass: 'actual_billed', amount: 1.5, provider: 'local', model: 'qwen', tokensInput: 1000, tokensOutput: 500, durationMs: 2000, retryCount: 1, evidence: 'Invoice line 1' },
        { lineRef: 'L2', costClass: 'unavailable', provider: 'local', model: 'qwen', evidence: 'Provider did not expose line 2 cost' },
      ],
    };
    const analyticsBefore = await req(app, `/api/v1/outcome-economics/analytics?projectId=${project.id}`);
    assert.equal(analyticsBefore.status, 200);
    assert.equal(analyticsBefore.body.usage.provenance.capturedRecords, 0);
    assert.ok(analyticsBefore.body.joins && analyticsBefore.body.joins.attribution && analyticsBefore.body.joins.workflow);

    // Validation and scoping errors leave the store empty.
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: { ...batch, projectId: undefined } })).status, 400);
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: { ...batch, projectId: 'missing' } })).status, 404);
    assert.equal((await req(app, `/api/v1/outcome-economics/usage/capture?projectId=${other.id}`, { method: 'POST', body: batch })).status, 400, 'query and body projectId must agree');
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: { ...batch, sourceKind: 'made_up' } })).status, 400);
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: { ...batch, rows: [] } })).status, 400);
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: { ...batch, sourceReference: 'INV-TYPO', rows: [{ ...batch.rows[0], lineRef: 'T1', typo: true }] } })).status, 400);
    assert.equal(countRows(db, 'resource_usage'), 0, 'rejected captures insert nothing');

    // A malformed row rolls the whole batch back (all-or-nothing).
    const atomicBatch = { ...batch, sourceReference: 'INV-ATOMIC', rows: [{ ...batch.rows[0], lineRef: 'A1' }, { ...batch.rows[0], lineRef: 'A2', costClass: 'not_a_cost_class' }] };
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: atomicBatch })).status, 400);
    assert.equal(countRows(db, 'resource_usage'), 0, 'a partially invalid batch must not leave rows behind');

    // A prompt belonging to another project is refused with 404 and inserts nothing for `other`.
    const foreignPromptBatch = { ...batch, projectId: other.id, sourceReference: 'INV-FOREIGN', rows: [{ ...batch.rows[0], lineRef: 'F1', promptId: prompt.body.id }] };
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: foreignPromptBatch })).status, 404);
    assert.equal(countRows(db, 'resource_usage', 'project_id = ?', other.id), 0);
    assert.equal(countRows(db, 'resource_usage'), 0);

    const captured = await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: batch });
    assert.equal(captured.status, 201, JSON.stringify(captured.body));
    assert.equal(captured.body.projectId, project.id);
    assert.equal(captured.body.sourceKind, 'provider_invoice');
    assert.equal(captured.body.sourceReference, 'INV-2026-12');
    assert.equal(captured.body.currency, 'USD');
    assert.equal(captured.body.capturedAt, '2026-12-20T12:00:00.000Z');
    assert.equal(captured.body.insertedCount, 2);
    assert.equal(captured.body.existingCount, 0);
    assert.equal(captured.body.records.length, 2);
    const first = captured.body.records[0];
    assert.equal(first.costClass, 'actual_billed');
    assert.equal(first.evidence, 'Invoice line 1');
    assert.equal(first.amountUsd, 1.5);
    assert.equal(first.tokensInput, 1000);
    assert.equal(first.tokensOutput, 500);
    assert.equal(first.retryCount, 1);
    assert.equal(first.provenance.mode, 'captured');
    assert.equal(first.provenance.captured, true);
    assert.equal(first.provenance.sourceKind, 'provider_invoice');
    assert.equal(first.provenance.sourceReference, 'INV-2026-12');
    assert.equal(first.provenance.sourceUrl, 'https://billing.example/inv/12');
    assert.equal(first.provenance.lineRef, 'L1');
    assert.equal(first.provenance.currency, 'USD');
    assert.equal(first.provenance.sourceAmount, 1.5);
    assert.equal(first.provenance.amountUsd, 1.5);
    assert.equal(first.provenance.converted, false);
    assert.equal(first.provenance.capturedAt, '2026-12-20T12:00:00.000Z');
    const second = captured.body.records[1];
    assert.equal(second.costClass, 'unavailable');
    assert.equal(second.amountUsd, null);
    assert.equal(second.provenance.currency, null);
    assert.equal(second.provenance.sourceAmount, null);
    assert.equal(second.provenance.amountUsd, null);
    assert.equal(second.provenance.lineRef, 'L2');

    const replay = await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: { ...batch, capturedAt: '2026-12-21T00:00:00.000Z' } });
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal(replay.body.insertedCount, 0);
    assert.equal(replay.body.existingCount, 2);
    assert.deepEqual(replay.body.records.map((record) => record.id), captured.body.records.map((record) => record.id));
    assert.equal(countRows(db, 'resource_usage'), 2, 'identical replay inserts nothing');

    const conflictBatch = { ...batch, rows: [{ ...batch.rows[0], amount: 9.99 }, batch.rows[1]] };
    assert.equal((await req(app, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: conflictBatch })).status, 400);
    assert.equal(countRows(db, 'resource_usage'), 2, 'a conflicting replay changes nothing');
    assert.equal(db.prepare("SELECT amount_usd FROM resource_usage WHERE id = ?").get(first.id).amount_usd, 1.5);

    // Existing usage route stays compatible and exposes visible provenance.
    const usage = await req(app, `/api/v1/outcome-economics/usage?projectId=${project.id}`);
    assert.equal(usage.status, 200, JSON.stringify(usage.body));
    assert.equal(usage.body.projectId, project.id);
    assert.equal(usage.body.usage.length, 2);
    assert.equal(usage.body.usage.every((row) => row.provenance.mode === 'captured'), true);
    assert.equal(usage.body.usage.some((row) => row.provenance.sourceKind === 'provider_invoice' && row.provenance.lineRef === 'L1'), true);

    // Existing manual usage + outcome routes remain compatible alongside capture.
    const manual = await req(app, '/api/v1/outcome-economics/usage', { method: 'POST', body: { projectId: project.id, costClass: 'incremental_spend', amountUsd: 0.5, provider: 'manual-provider', model: 'manual-model', evidence: 'Manual owner-entered spend' } });
    assert.equal(manual.status, 201, JSON.stringify(manual.body));
    assert.equal(manual.body.provenance.mode, 'manual');
    const outcome = await req(app, '/api/v1/outcome-economics/outcomes', { method: 'POST', body: { projectId: project.id, outcomeType: 'verified_requirement', agent: 'agent-a', provider: 'local', model: 'qwen', role: 'engineer', taskType: 'implementation', evidence: 'Independent review evidence', verifiedBy: 'reviewer' } });
    assert.equal(outcome.status, 201, JSON.stringify(outcome.body));
    assert.equal((await req(app, '/api/v1/outcome-economics/usage', { method: 'POST', body: { projectId: project.id, costClass: 'allocated_subscription', amountUsd: 2, evidence: 'Missing allocation method' } })).status, 400);

    const analytics = await req(app, `/api/v1/outcome-economics/analytics?projectId=${project.id}`);
    assert.equal(analytics.status, 200, JSON.stringify(analytics.body));
    for (const legacyKey of ['outcomes', 'usage', 'paidCostPerVerifiedOutcome', 'paidCostBasis', 'dataLimitations']) assert.ok(legacyKey in analytics.body, `analytics retains ${legacyKey}`);
    assert.equal(analytics.body.outcomes.totalVerified, 1);
    assert.equal(analytics.body.usage.records, 3);
    assert.equal(analytics.body.usage.provenance.manualRecords, 1);
    assert.equal(analytics.body.usage.provenance.capturedRecords, 2);
    assert.equal(analytics.body.usage.provenance.capturedBySourceKind.provider_invoice, 2);
    assert.equal(analytics.body.usage.provenance.capturedPaidCostUsd, 1.5);
    assert.equal(analytics.body.usage.provenance.manualPaidCostUsd, 0.5);
    assert.equal(analytics.body.usage.byCostClass.actual_billed.amountUsd, 1.5);
    const modelGroup = analytics.body.joins.attribution.byModel.find((group) => group.provider === 'local' && group.model === 'qwen');
    assert.ok(modelGroup, 'captured + outcome attribution group is present');
    assert.equal(modelGroup.outcomes, 1);
    assert.equal(modelGroup.usageRecords, 2);
    assert.equal(modelGroup.tokensInput, 1000);
    assert.equal(modelGroup.tokensOutput, 500);
    assert.equal(modelGroup.totalTokens, 1500);
    assert.equal(modelGroup.recordsWithoutTokenCounts, 1);
    assert.equal(modelGroup.totalRetries, 1);
    assert.equal(modelGroup.paidCostUsd, 1.5);
    assert.equal(modelGroup.paidUsageRecords, 1);
    assert.equal(modelGroup.paidCostPerVerifiedOutcome, 1.5);
    assert.equal(modelGroup.provenance.capturedRecords, 2);
    assert.equal(modelGroup.provenance.capturedPaidCostUsd, 1.5);
    assert.equal(modelGroup.provenance.manualRecords, 0);

    const joins = await req(app, `/api/v1/outcome-economics/joins?projectId=${project.id}`);
    assert.equal(joins.status, 200, JSON.stringify(joins.body));
    assert.equal(joins.body.projectId, project.id);
    assert.equal(joins.body.from, null);
    assert.equal(joins.body.to, null);
    assert.ok(typeof joins.body.generatedAt === 'string' && joins.body.generatedAt.length > 0);
    assert.deepEqual(joins.body.attribution, analytics.body.joins.attribution);
    assert.deepEqual(joins.body.workflow, analytics.body.joins.workflow);
    assert.deepEqual(joins.body.limitations, analytics.body.joins.limitations);
    assert.deepEqual(joins.body.provenance, analytics.body.usage.provenance);

    const windowed = await req(app, `/api/v1/outcome-economics/joins?projectId=${project.id}&from=${encodeURIComponent('2027-01-01T00:00:00.000Z')}`);
    assert.equal(windowed.status, 200, JSON.stringify(windowed.body));
    assert.equal(windowed.body.provenance.capturedRecords, 0);
    assert.equal(windowed.body.attribution.byModel.length, 0);
    assert.equal(windowed.body.workflow.outcomes.total, 0);

    assert.equal((await req(app, '/api/v1/outcome-economics/joins')).status, 400);
    assert.equal((await req(app, '/api/v1/outcome-economics/joins?projectId=missing')).status, 404);
    assert.equal((await req(app, `/api/v1/outcome-economics/joins?projectId=${project.id}&from=not-a-date`)).status, 400);
    assert.equal((await req(app, `/api/v1/outcome-economics/joins?projectId=${other.id}`)).body.attribution.byModel.length, 0);
    assert.equal((await req(app, `/api/v1/outcome-economics/analytics?projectId=${other.id}`)).body.usage.records, 0);

    // Read endpoints (usage, analytics, joins) never write.
    const readSnapshot = JSON.stringify([db.prepare('SELECT * FROM resource_usage ORDER BY id').all(), db.prepare('SELECT * FROM outcome_events ORDER BY id').all()]);
    await req(app, `/api/v1/outcome-economics/usage?projectId=${project.id}`);
    await req(app, `/api/v1/outcome-economics/analytics?projectId=${project.id}`);
    await req(app, `/api/v1/outcome-economics/joins?projectId=${project.id}`);
    assert.equal(JSON.stringify([db.prepare('SELECT * FROM resource_usage ORDER BY id').all(), db.prepare('SELECT * FROM outcome_events ORDER BY id').all()]), readSnapshot);
  } finally { runtime.db.close(); }
});
