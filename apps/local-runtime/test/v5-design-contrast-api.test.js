import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';

const setup = () => createApp({ dbPath: ':memory:', autoStartScheduler: false });
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 design contrast: deterministic token-only WCAG report over HTTP with project scope and validation', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Contrast project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other project' } })).body.project;
    const created = await req(app, '/api/v1/design/systems', { method: 'POST', body: { projectId: project.id, name: 'Contrast system' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const sys = created.body;
    for (const [name, lightValue, darkValue] of [['ink', '#000000', '#ffffff'], ['paper', '#ffffff', '#000000']]) {
      const added = await req(app, `/api/v1/design/systems/${sys.id}/tokens`, { method: 'POST', body: { tokenType: 'color', name, lightValue, darkValue } });
      assert.equal(added.status, 201, JSON.stringify(added.body));
    }
    const pair = encodeURIComponent(JSON.stringify([{ foreground: 'ink', background: 'paper' }]));
    const res = await req(app, `/api/v1/design/systems/${sys.id}/tokens/contrast?projectId=${project.id}&themes=light,dark&pairs=${pair}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.systemId, sys.id); assert.equal(res.body.format, 'shall-design-contrast-v1');
    assert.equal(res.body.results.length, 2); assert.equal(res.body.summary.evaluated, 2); assert.equal(res.body.summary.skipped, 0);
    assert.equal(res.body.results[0].status, 'evaluated'); assert.equal(res.body.results[0].ratio, 21);
    assert.equal(res.body.results[0].conformance.normalText.aa, true); assert.equal(res.body.results[0].conformance.normalText.aaa, true);
    assert.match(res.body.policy, /recorded color token values only/);
    // Explicit project scope must match; invalid themes and malformed pairs are 400 with no writes.
    assert.equal((await req(app, `/api/v1/design/systems/${sys.id}/tokens/contrast?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `/api/v1/design/systems/${sys.id}/tokens/contrast?themes=sepia`)).status, 400);
    const before = runtime.db.prepare('SELECT COUNT(*) c FROM design_tokens').get().c;
    assert.equal((await req(app, `/api/v1/design/systems/${sys.id}/tokens/contrast?themes=light,sepia`)).status, 400);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM design_tokens').get().c, before);
  } finally { runtime.db.close(); }
});

test('V5 design contrast UI button/modal is wired to the read-only route and states its scope', () => {
  const ui = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  for (const needle of ['data-design-contrast="${esc(s.id)}"', 'if (t.dataset.designContrast) { openDesignContrast(t.dataset.designContrast); return; }', 'async function openDesignContrast(systemId)', '/tokens/contrast${projectQuery()}', 'Deterministic WCAG math over recorded color token values only', 'not a DOM, screenshot or full accessibility audit', 'id="design-contrast-close"']) assert.ok(ui.includes(needle), needle);
});
