import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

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
