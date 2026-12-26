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
    assert.match(html, /data-vanthor-logo="horizontal"/); assert.match(html, /role="img" aria-label="Vanthor"/); assert.match(html, /\/assets\/vanthor\/favicon\/favicon-32\.png/); assert.match(html, /\/assets\/vanthor\/app-icons\/pwa\/icon-192\.png/); assert.doesNotMatch(html, /\/assets\/brand\//); assert.doesNotMatch(html, /\bShall\b|53B|Control Center/);
    for (const label of ['Projects', 'Game projects', 'Active local models', 'Detected engines', 'Queued prompts', 'Running prompts', 'Applied migrations']) assert.match(html, new RegExp(label));
    assert.match(html, /docs\/implementation\/V6_OWNER_REPORT\.md/); assert.match(html, /does not fabricate readiness|does not claim final production completion|not fabricate|cannot/i); assert.match(html, /Owner report/); assert.doesNotMatch(html, /M20 40 L32 18|brand\.logoSvg/);
    // Canonical and compatibility branding routes both still serve.
    assert.equal((await runtime.app.request('/assets/vanthor/favicon/favicon-32.png')).status, 200);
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
    assert.match(html, /data-vanthor-logo="horizontal"/); assert.match(html, /role="img" aria-label="Vanthor"/); assert.match(html, /\/assets\/vanthor\/favicon\/favicon-32\.png/); assert.match(html, /Print \/ save as PDF/); assert.doesNotMatch(html, /\/assets\/brand\/|\bShall\b|53B|Control Center/); assert.match(html, /@media print/); assert.match(html, /@page\{size:A4/);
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
  assert.equal((owner.match(/data-vanthor-logo="horizontal"/g) || []).length, 1, 'the report header renders one canonical Vanthor lockup');
  assert.match(owner, /role="img" aria-label="Vanthor"/, 'the inline lockup carries a canonical accessible label');
  assert.match(owner, /\u00b7 Vanthor brand assets\.<\/footer>/, 'footer names the canonical brand');
  assert.doesNotMatch(owner, /\bShall\b|53B|\/assets\/brand\//, 'no legacy brand copy or legacy 53B logo asset in the owner report');
  const spec = renderSpecReportHtml({ title: 'Fixture' });
  assert.match(spec, /<title>Vanthor — Fixture — specification<\/title>/);
  assert.match(spec, /<div class="meta">Vanthor<br>Smart Spec Builder report<br>/);
  assert.equal((spec.match(/data-vanthor-logo="horizontal"/g) || []).length, 1, 'the spec report header renders one canonical Vanthor lockup');
  assert.match(spec, /role="img" aria-label="Vanthor"/, 'the inline lockup carries a canonical accessible label');
  assert.doesNotMatch(spec, /\bShall\b|53B|\/assets\/brand\//, 'no legacy brand copy or legacy 53B logo asset in the spec report');
  assert.equal(/Control Center/.test(owner) || /Control Center/.test(spec), false);
});
