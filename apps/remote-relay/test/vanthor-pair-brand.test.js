// W882 — canonical VANTHOR branding on the public relay pairing page, the
// offline error and the QR code accessible label. These tests pin the approved
// artwork/palette geometry as well as the visible copy; pairing security
// behaviour is covered by the existing relay suites and is not relaxed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openStore, migrate } from '@shall/shall-store';
import { DeviceService } from '@shall/shall-device';
import { ApprovalService } from '@shall/shall-policy';
import { createRelayApp } from '../src/server.js';
import { renderQrSvg } from '../src/qr-code.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const TOKENS = JSON.parse(read('brand/vanthor/design-tokens.json'));
const APPROVED_HORIZONTAL = read('brand/vanthor/svg/vanthor-horizontal.svg');

function setup(fetchImpl = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })) {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
  `);
  const app = createRelayApp({ db, runtimeUrl: 'http://127.0.0.1:3995', fetchImpl });
  const post = (path, body) => app.request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { db, app, post };
}

// Geometry-only comparison: every approved rect/path element must be present
// byte-for-byte, regardless of formatting whitespace in the surrounding SVG.
const geometryElements = (svg) => [...svg.matchAll(/<(?:rect|path)\b[^>]*\/>/g)].map((m) => m[0]).sort();

test('public /pair page renders approved VANTHOR artwork and canonical copy', async () => {
  const { db, app } = setup();
  try {
    const res = await app.request('http://localhost/pair');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    const html = await res.text();

    // Canonical product copy (title, H1, intro, help, form affordances).
    assert.ok(html.includes('<title>Pair with Vanthor</title>'));
    assert.ok(html.includes('<h1>Pair this device with Vanthor</h1>'));
    assert.ok(html.includes('Pairing lets this browser control the Vanthor runtime on your Mac over your private network.'));
    assert.ok(html.includes('On your Mac open Vanthor → Remote Control → Enable Remote Control'));
    assert.ok(html.includes('id="pair-form"'));
    assert.ok(html.includes('id="pair-button"'));
    assert.ok(html.includes('id="pair-error"'));
    // No legacy short name (English or Arabic) anywhere in the visible page.
    assert.doesNotMatch(html, /\bShall\b/);
    assert.ok(!html.includes('شال'));

    // No legacy 53B renderer, asset URL, or warm palette token remains.
    assert.ok(!html.includes('/assets/brand/mark.svg'));
    assert.ok(!html.includes('shall-logo'));
    assert.ok(!html.includes('shall-53B'));
    assert.doesNotMatch(html, /#f7f3eb|#fffdf8|#231f1a|#6d6257|#e5dccf|#a64b2a|#166534|#991b1b|#171512|#211e1a|#f0e9de|#b4a697|#39332b|#e08a61|#1a120d|#9fe6b8|#ffc4c4|#181613/i);

    // Approved VANTHOR semantic + status tokens (light and dark).
    const light = TOKENS.color.semantic.light;
    const dark = TOKENS.color.semantic.dark;
    for (const [name, value] of Object.entries({ '--bg': light.bg, '--surface': light.surface, '--text': light.text, '--muted': light.muted, '--line': light.line, '--line-strong': light.lineStrong, '--accent': light.accent, '--accent-hover': light.accentHover, '--accent-ink': light.accentInk })) {
      assert.ok(html.includes(`${name}:${value}`), `light token ${name}:${value}`);
    }
    for (const [name, value] of Object.entries({ '--bg': dark.bg, '--surface': dark.surface, '--text': dark.text, '--muted': dark.muted, '--line': dark.line, '--line-strong': dark.lineStrong, '--accent': dark.accent, '--accent-hover': dark.accentHover, '--accent-ink': dark.accentInk })) {
      assert.ok(html.includes(`${name}:${value}`), `dark token ${name}:${value}`);
    }
    for (const [name, value] of Object.entries({ '--ok': TOKENS.status.light.success, '--err': TOKENS.status.light.danger })) {
      assert.ok(html.includes(`${name}:${value}`), `light status token ${name}:${value}`);
    }
    for (const [name, value] of Object.entries({ '--ok': TOKENS.status.dark.success, '--err': TOKENS.status.dark.danger })) {
      assert.ok(html.includes(`${name}:${value}`), `dark status token ${name}:${value}`);
    }
    assert.ok(html.includes(`<meta name="theme-color" content="${TOKENS.color.palette.obsidian}">`));

    // The visible brand slot carries the approved horizontal lockup: exact
    // Collective symbol + Custom Futuristic wordmark geometry, currentColor.
    const svg = /<div class="pair-brand">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
    assert.match(svg, /^<svg\b/);
    assert.deepEqual(geometryElements(svg), geometryElements(APPROVED_HORIZONTAL), 'inline artwork geometry equals brand/vanthor/svg/vanthor-horizontal.svg');
    assert.ok(svg.includes('viewBox="0 0 320 84"'));
    assert.ok(svg.includes('role="img"'));
    assert.ok(svg.includes('aria-labelledby="vanthor-horizontal-title"'));
    assert.ok(svg.includes('<title id="vanthor-horizontal-title">Vanthor</title>'));
    assert.ok(svg.includes('dir="ltr"'));
    assert.ok(svg.includes('transform="translate(76 -92)"'));
    assert.ok(svg.includes('stroke-width="3.5"'));
    assert.ok(svg.includes('stroke-linecap="round"'));
    assert.ok(svg.includes('stroke-linejoin="round"'));
    assert.ok(svg.includes('fill="currentColor"'));
    assert.ok(svg.includes('stroke="currentColor"'));
    // Self-contained, brand-pure artwork: no scripts, links, fonts or colour literals.
    assert.ok(!svg.includes('#'));
    assert.ok(!/<(?:script|image|foreignObject|text|style)\b/i.test(svg));
    assert.ok(!/\s(?:href|xlink:href|on\w+)=/i.test(svg));
  } finally {
    db.close();
  }
});

test('QR SVG accessible label defaults to Vanthor and stays deterministic', () => {
  const input = 'w882-synthetic-qr-sample';
  const svg = renderQrSvg(input);
  assert.ok(svg.includes('aria-label="QR code to pair this device with Vanthor"'));
  assert.ok(!svg.includes('Shall'));
  assert.ok(!svg.includes('شال'));
  assert.equal(renderQrSvg(input), svg, 'default rendering stays deterministic');
  assert.ok(renderQrSvg(input, { label: 'Custom accessible label' }).includes('aria-label="Custom accessible label"'));
});

test('relay offline error, operator banner and source carry Vanthor branding only', async () => {
  const { db, app, post } = setup(async () => { throw new Error('ECONNREFUSED'); });
  try {
    const devices = new DeviceService(db);
    const token = devices.createPairingToken({ userId: 'u1', label: 'Synthetic phone', permissionProfile: 'operator' });
    const claimRes = await post('/api/v1/remote/pair/claim', { code: token.code, name: 'Synthetic phone' });
    assert.equal(claimRes.status, 201);
    const claim = await claimRes.json();
    const approval = db.prepare("SELECT id FROM approvals WHERE kind = 'remote_device_pairing' AND scope_id = ?").get(claim.requestId);
    assert.ok(approval, 'the synthetic claim created the owner approval row');
    new ApprovalService(db).decide(approval.id, { decision: 'approved', decidedBy: 'u1' });
    const completeRes = await post('/api/v1/remote/pair/complete', { requestId: claim.requestId, pollToken: claim.pollToken });
    assert.equal(completeRes.status, 200);
    const cookie = /^shall_remote_session=[^;]+/.exec(completeRes.headers.get('set-cookie') ?? '')?.[0];
    assert.ok(cookie, 'approved completion still issues the HttpOnly session cookie');

    const down = await app.request('http://localhost/api/v1/progress', { headers: { cookie } });
    assert.equal(down.status, 502);
    assert.deepEqual(await down.json(), { error: 'Vanthor host is unavailable', offline: true });
  } finally {
    db.close();
  }

  const serverSource = read('apps/remote-relay/src/server.js');
  assert.ok(serverSource.includes('console.log(`Vanthor remote relay → http://${info.address}:${info.port}/ [authenticated; authoritative runtime ${runtimeUrl}]`);'));
  assert.doesNotMatch(serverSource, /Shall host is unavailable|Shall remote relay|Pair with Shall|Pair this device with Shall|renderShallLogo|shallLogoCss/);
  // server.js may keep the legacy 53B asset URLs in the public-asset allowlist
  // for already-cached old pairing pages (compatibility only), but it must not
  // import or render the legacy logo component anywhere.
  assert.doesNotMatch(serverSource, /from\s+['"][^'"]*brand\/shall-53B/);
  assert.doesNotMatch(serverSource, /renderShallLogo|shallLogoCss/);
  for (const file of ['qr-code.js', 'qr-pairing.js']) {
    const source = read(`apps/remote-relay/src/${file}`);
    assert.ok(!source.includes('brand/shall-53B'), `${file} has no legacy 53B artwork dependency`);
  }
});
