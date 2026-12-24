import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { renderOwnerReportHtml } from '../src/ownerReport.js';
import { renderSpecReportHtml } from '../src/specReport.js';

test('branded owner report is a print-ready HTML snapshot using approved logo and live counts', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false }); try {
    const res = await runtime.app.request('/reports/owner'); const html = await res.text();
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /^text\/html/); assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(html, /branded, print-ready snapshot/i); assert.match(html, /Print \/ save as PDF/); assert.match(html, /@media print/); assert.match(html, /@page\{size:A4/);
    assert.match(html, /\/assets\/brand\/logo-light\.svg/); assert.match(html, /\/assets\/brand\/logo-dark\.svg/); assert.match(html, /\/assets\/brand\/favicon-32\.png/); assert.match(html, /\/assets\/brand\/icon-192\.png/);
    for (const label of ['Projects', 'Game projects', 'Active local models', 'Detected engines', 'Queued prompts', 'Running prompts', 'Applied migrations']) assert.match(html, new RegExp(label));
    assert.match(html, /docs\/implementation\/V6_OWNER_REPORT\.md/); assert.match(html, /does not fabricate readiness|does not claim final production completion|not fabricate|cannot/i); assert.match(html, /Owner report/); assert.doesNotMatch(html, /M20 40 L32 18|brand\.logoSvg/);
    // Existing approved branding still serves; the report must not replace it.
    assert.equal((await runtime.app.request('/assets/brand/favicon-32.png')).status, 200);
  } finally { await runtime.scheduler.stop?.(); runtime.db.close(); }
});

test('Smart Spec print report is branded, escaped, print-ready HTML and refuses unsupported formats', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false }); try {
    const call = async (path, method = 'GET', body) => runtime.app.request(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const project = (await (await call('/api/v1/projects', 'POST', { workspaceId: runtime.bootstrap.workspaceId, name: 'Spec Print Report QA', kind: 'greenfield' })).json()).project;
    const spec = await (await call('/api/v1/specs', 'POST', { projectId: project.id, title: 'Billing <script>alert(1)</script>', idea: 'Monthly plans & invoices <img src=x onerror=alert(2)>', sections: { objective: 'Recurring billing', acceptanceCriteria: ['Plans change without losing data', 'Invoices are immutable'] }, requirements: [{ key: 'R1', wording: 'Monthly and yearly subscriptions', classification: 'owner_requested' }, { key: 'R2', wording: 'Suggested annual discount <b>bold</b>', classification: 'suggested_improvement' }] })).json();
    const res = await call(`/api/v1/specs/${spec.id}/export?format=html`); const html = await res.text();
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /^text\/html/); assert.equal(res.headers.get('cache-control'), 'no-store'); assert.match(res.headers.get('content-disposition'), /^inline;/);
    assert.match(html, /\/assets\/brand\/logo-light\.svg/); assert.match(html, /\/assets\/brand\/logo-dark\.svg/); assert.match(html, /\/assets\/brand\/favicon-32\.png/); assert.match(html, /Print \/ save as PDF/); assert.match(html, /@media print/); assert.match(html, /@page\{size:A4/);
    assert.match(html, /Specification record only/); assert.match(html, /not a claim that the specification is implemented/); assert.match(html, /DRAFT/); assert.match(html, /version 1/); assert.match(html, /owner_requested/); assert.match(html, /suggested_improvement/);
    assert.match(html, /Billing &lt;script&gt;alert\(1\)&lt;\/script&gt;/); assert.match(html, /Monthly plans &amp; invoices &lt;img src=x onerror=alert\(2\)&gt;/); assert.match(html, /Suggested annual discount &lt;b&gt;bold&lt;\/b&gt;/); assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/); assert.doesNotMatch(html, /<img src=x onerror=alert\(2\)>/); assert.doesNotMatch(html, /<b>bold<\/b>/);
    assert.match(html, /Acceptance Criteria/); assert.match(html, /Plans change without losing data/); assert.match(html, /Objective/); assert.match(html, /Recurring billing/);
    assert.equal((await call(`/api/v1/specs/${spec.id}/export?format=pdf`)).status, 400); assert.equal((await call('/api/v1/specs/missing-spec/export?format=html')).status, 404); assert.equal((await call(`/api/v1/specs/${spec.id}/export?format=md`)).status, 200);
  } finally { await runtime.scheduler.stop?.(); runtime.db.close(); }
});

test('report generators fall back to the canonical Vanthor display name without a brand override', () => {
  const owner = renderOwnerReportHtml({ counts: {} });
  assert.match(owner, /<title>Vanthor — owner report<\/title>/);
  assert.match(owner, /<h1>Vanthor — owner report<\/h1>/);
  assert.match(owner, /<div class="meta">Vanthor<br>Owner report<br>/);
  assert.equal((owner.match(/alt="Vanthor"/g) || []).length, 2, 'both report logo variants carry the canonical alt');
  assert.doesNotMatch(owner, /\bShall\b/, 'no standalone legacy brand copy in the owner report');
  const spec = renderSpecReportHtml({ title: 'Fixture' });
  assert.match(spec, /<title>Vanthor — Fixture — specification<\/title>/);
  assert.match(spec, /<div class="meta">Vanthor<br>Smart Spec Builder report<br>/);
  assert.equal((spec.match(/alt="Vanthor"/g) || []).length, 2, 'both spec report logo variants carry the canonical alt');
  assert.doesNotMatch(spec, /\bShall\b/, 'no standalone legacy brand copy in the spec report');
  assert.equal(/Control Center/.test(owner) || /Control Center/.test(spec), false);
});
