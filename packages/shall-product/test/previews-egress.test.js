// W775 P0-PREVIEWS-GATE — pure CDP egress allowlist tests.
//
// previewRequestAllowed() is the guard applied to every request Chrome pauses
// in the Fetch domain (HTTP(S) subresources AND ws:/wss: WebSocket handshakes).
// No browser, network or real page is used here: the guard is pure and these
// are synthetic URLs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewRequestAllowed, previewWebSocketBlockPatterns, PREVIEW_EGRESS_PROTOCOLS } from '../src/previews.js';

test('CDP egress guard: http(s) and ws/wss share the authorized-host allowlist; unlisted and private hosts are refused', () => {
  const allowed = ['synthetic.example.invalid'];
  for (const url of [
    'https://synthetic.example.invalid/app',
    'http://synthetic.example.invalid/app?x=1',
    'wss://synthetic.example.invalid/socket',
    'ws://synthetic.example.invalid/socket',
    'https://SYNTHETIC.EXAMPLE.INVALID/',
    'ws://synthetic.example.invalid:8443/socket', // hostname-only entry keeps host-wide (any port) legacy semantics
  ]) assert.equal(previewRequestAllowed(url, allowed), true, url);

  for (const url of [
    'wss://arbitrary.invalid/socket',
    'ws://arbitrary.invalid/socket',
    'ws://127.0.0.1:9222/devtools/browser',
    'wss://localhost:9443/socket',
    'ws://[::1]:9222/',
    'wss://10.0.0.5/socket',
    'ws://192.168.1.10/socket',
    'ws://169.254.169.254/latest/meta-data',
    'ws://synthetic.example.invalid.attacker.invalid/socket',
    'wss://sub.synthetic.example.invalid/socket',
  ]) assert.equal(previewRequestAllowed(url, allowed), false, url);
});

test('CDP egress guard: loopback/private hosts need an exact allowlist entry', () => {
  assert.equal(previewRequestAllowed('ws://127.0.0.1:9222/devtools', ['127.0.0.1:9222']), true);
  assert.equal(previewRequestAllowed('ws://127.0.0.1:9222/devtools', ['127.0.0.1']), true);
  assert.equal(previewRequestAllowed('ws://127.0.0.1:9223/devtools', ['127.0.0.1:9222']), false);
  assert.equal(previewRequestAllowed('ws://[::1]:9222/devtools', ['[::1]:9222']), true);
  assert.equal(previewRequestAllowed('ws://[::1]:9222/devtools', ['[::1]']), true);
  assert.equal(previewRequestAllowed('ws://[::1]:9223/devtools', ['[::1]:9222']), false);
  assert.equal(previewRequestAllowed('wss://localhost:9443/socket', ['localhost:9443']), true);
  assert.equal(previewRequestAllowed('ws://localhost:9443/socket', ['localhost:9443']), true);
  assert.equal(previewRequestAllowed('http://localhost:4317/app', ['localhost']), true, 'owner local UI port stays reachable on a bare hostname allowlist entry');
  // The URL parser canonicalises alternate IPv4 spellings before the match.
  assert.equal(previewRequestAllowed('ws://2130706433:9222/', ['127.0.0.1']), true);
  assert.equal(previewRequestAllowed('ws://2130706433:9222/', ['2130706433']), true, 'the allowlist entry is canonicalised the same way');
});

test('CDP egress guard: host:port entries bind the port; origin entries bind host, port and secure/insecure family', () => {
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid:8443/s', ['synthetic.example.invalid:8443']), true);
  assert.equal(previewRequestAllowed('ws://synthetic.example.invalid:8443/s', ['synthetic.example.invalid:8443']), true);
  assert.equal(previewRequestAllowed('https://synthetic.example.invalid:8443/a', ['synthetic.example.invalid:8443']), true);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid:9443/s', ['synthetic.example.invalid:8443']), false);
  assert.equal(previewRequestAllowed('https://synthetic.example.invalid/a', ['synthetic.example.invalid:8443']), false);

  const secureOrigin = ['https://synthetic.example.invalid'];
  assert.equal(previewRequestAllowed('https://synthetic.example.invalid/', secureOrigin), true);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/socket', secureOrigin), true);
  assert.equal(previewRequestAllowed('https://synthetic.example.invalid:443/', secureOrigin), true);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid:443/socket', secureOrigin), true);
  assert.equal(previewRequestAllowed('ws://synthetic.example.invalid/socket', secureOrigin), false, 'ws is the insecure family');
  assert.equal(previewRequestAllowed('http://synthetic.example.invalid/', secureOrigin), false);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid:8443/socket', secureOrigin), false);

  const insecureOrigin = ['http://synthetic.example.invalid'];
  assert.equal(previewRequestAllowed('ws://synthetic.example.invalid/socket', insecureOrigin), true);
  assert.equal(previewRequestAllowed('http://synthetic.example.invalid/', insecureOrigin), true);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/socket', insecureOrigin), false);

  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid:8443/s', ['wss://synthetic.example.invalid:8443']), true);
  assert.equal(previewRequestAllowed('ws://synthetic.example.invalid:8443/s', ['wss://synthetic.example.invalid:8443']), false);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid:8443/s', ['https://synthetic.example.invalid:8443']), true);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/s', ['https://synthetic.example.invalid:8443']), false);
});

test('CDP egress guard: other schemes, credentials, wildcards and malformed URLs fail closed', () => {
  const allowed = ['synthetic.example.invalid'];
  for (const url of [
    'file:///etc/passwd', 'data:text/html,hi', 'blob:https://synthetic.example.invalid/x',
    'chrome://version', 'ftp://synthetic.example.invalid/a', 'javascript:alert(1)',
    'https://user:pass@synthetic.example.invalid/', 'https://user@synthetic.example.invalid/',
    'wss://user:pass@synthetic.example.invalid/socket',
    'not a url', '', null, undefined,
  ]) assert.equal(previewRequestAllowed(url, allowed), false, String(url));

  for (const wildcard of ['*.synthetic.example.invalid', 'synthetic.example.invalid*', 'synthetic.example.invalid.']) {
    assert.equal(previewRequestAllowed('https://synthetic.example.invalid/', [wildcard]), false, `wildcard/odd entry ${wildcard}`);
  }
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/socket', null), false);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/socket', []), false);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/socket', ['https://other.invalid/path']), false);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/socket', ['https://synthetic.example.invalid/some/path']), false);
  assert.equal(previewRequestAllowed('wss://synthetic.example.invalid/socket', [null, 42, {}]), false);

  assert.deepEqual([...PREVIEW_EGRESS_PROTOCOLS], ['http:', 'https:', 'ws:', 'wss:']);
});

test('CDP websocket egress guard: BlockPattern list allows only exact ws/wss destinations before catch-all blocks', () => {
  const patterns = previewWebSocketBlockPatterns([
    'synthetic.example.invalid', 'localhost:9443', 'https://secure.example.invalid',
    'http://plain.example.invalid', '*.bad.invalid', 'bad@host', '[::1]:9222',
  ]);
  const firstBlock = patterns.findIndex((p) => p.block === true);
  assert.ok(firstBlock > 0, 'allow patterns come before the catch-all block rules');
  assert.ok(patterns.slice(firstBlock).every((p) => p.block === true));
  assert.deepEqual(patterns.slice(firstBlock).map((p) => p.urlPattern), ['ws://*:*/*', 'wss://*:*/*']);
  for (const p of patterns) assert.match(p.urlPattern, /^(?:ws|wss):\/\//);
  assert.deepEqual(patterns.filter((p) => p.block === false).map((p) => p.urlPattern).sort(), [
    'ws://localhost:9443/*', 'wss://localhost:9443/*',
    'ws://synthetic.example.invalid:*/*', 'wss://synthetic.example.invalid:*/*',
    'wss://secure.example.invalid:443/*',
    'ws://plain.example.invalid:80/*',
  ].sort(), 'IPv6 literal hosts have no URLPattern syntax so they stay blocked (fail closed)');
  assert.deepEqual(previewWebSocketBlockPatterns([]), [
    { urlPattern: 'ws://*:*/*', block: true }, { urlPattern: 'wss://*:*/*', block: true },
  ]);
  assert.deepEqual(previewWebSocketBlockPatterns(null), [
    { urlPattern: 'ws://*:*/*', block: true }, { urlPattern: 'wss://*:*/*', block: true },
  ]);
});

test('CDP websocket egress guard: generated URLPattern rules parse and match the allowlist policy', (t) => {
  if (typeof URLPattern !== 'function') { t.skip('URLPattern is not available in this Node runtime'); return; }
  const patterns = previewWebSocketBlockPatterns(['synthetic.example.invalid', 'localhost:9443', 'https://secure.example.invalid']);
  for (const p of patterns) assert.doesNotThrow(() => new URLPattern(p.urlPattern), p.urlPattern);
  const compiled = patterns.map((p) => ({ ...p, pattern: new URLPattern(p.urlPattern) }));
  const blocked = (url) => compiled.find((p) => p.pattern.test(url))?.block === true;
  assert.equal(blocked('ws://synthetic.example.invalid/socket'), false);
  assert.equal(blocked('wss://synthetic.example.invalid/socket'), false);
  assert.equal(blocked('ws://localhost:9443/socket'), false);
  assert.equal(blocked('wss://localhost:9443/socket'), false);
  assert.equal(blocked('wss://secure.example.invalid/socket'), false);
  assert.equal(blocked('wss://secure.example.invalid:443/socket'), false);
  for (const url of [
    'ws://localhost:9444/socket', 'wss://localhost:9443/socket'.replace('localhost', 'evil.invalid'),
    'ws://secure.example.invalid/socket', 'wss://secure.example.invalid:8443/socket',
    'ws://127.0.0.1:9222/devtools', 'wss://10.0.0.5/socket', 'ws://169.254.169.254/latest',
    'ws://[::1]:9222/', 'wss://sub.synthetic.example.invalid/socket',
  ]) assert.equal(blocked(url), true, url);
});
