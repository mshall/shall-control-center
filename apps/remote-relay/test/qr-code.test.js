import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeQrMatrix, renderQrSvg, QR_MAX_BYTES } from '../src/qr-code.js';
import {
  buildPairingUrl, createPairingPayload, renderPairingQr, isPrivateRelayHost,
  normalizePairingCode, sanitizeDeviceLabel, PairingError,
} from '../src/qr-pairing.js';

const digestMatrix = (modules) => createHash('sha256').update(modules.map((row) => row.join('')).join('\n')).digest('hex');

test('pairing URL: normalises base/code and refuses unsafe inputs', () => {
  assert.equal(
    buildPairingUrl({ relayUrl: 'http://100.64.1.2:3100/', code: 'abcd2345' }),
    'http://100.64.1.2:3100/pair?code=ABCD2345',
  );
  assert.equal(
    buildPairingUrl({ relayUrl: 'https://mac.tailnet.ts.net:8443/base/', code: 'WXYZ2345' }),
    'https://mac.tailnet.ts.net:8443/base/pair?code=WXYZ2345',
  );
  assert.equal(
    buildPairingUrl({ relayUrl: 'http://192.168.1.20:3100/pair', code: 'WXYZ2345' }),
    'http://192.168.1.20:3100/pair?code=WXYZ2345',
  );
  assert.throws(() => buildPairingUrl({ relayUrl: 'javascript:alert(1)', code: 'ABCD2345' }), /http or https/);
  assert.throws(() => buildPairingUrl({ relayUrl: 'http://user:pw@100.64.1.2:3100', code: 'ABCD2345' }), /credentials/);
  assert.throws(() => buildPairingUrl({ relayUrl: 'http://100.64.1.2:3100/x?y=1', code: 'ABCD2345' }), /query string or fragment/);
  assert.throws(() => buildPairingUrl({ relayUrl: 'http://100.64.1.2:3100/#x', code: 'ABCD2345' }), /query string or fragment/);
  assert.throws(() => buildPairingUrl({ relayUrl: 'http://100.64.1.2:3100', code: 'abc' }), /6 to 8 letters or digits/);
  assert.throws(() => buildPairingUrl({ relayUrl: 'not a url', code: 'ABCD2345' }), /absolute http/);
  // Cleartext URLs are limited to private-network hosts; public names need https.
  assert.throws(() => buildPairingUrl({ relayUrl: 'http://example.com', code: 'ABCD2345' }), (e) => e instanceof PairingError && e.code === 'INSECURE_RELAY_URL');
  assert.equal(buildPairingUrl({ relayUrl: 'https://example.com', code: 'ABCD2345' }), 'https://example.com/pair?code=ABCD2345');
  assert.equal(isPrivateRelayHost('100.101.102.103'), true);
  assert.equal(isPrivateRelayHost('[::1]'), true);
  assert.equal(isPrivateRelayHost('mac.tailnet.ts.net'), true);
  assert.equal(isPrivateRelayHost('8.8.8.8'), false);
  // Any URL accepted here must fit the dependency-free QR encoder (213 bytes).
  const suffix = '/pair?code=ABCD2345';
  const exact = buildPairingUrl({ relayUrl: `https://example.com/${'a'.repeat(213 - 'https://example.com/'.length - suffix.length)}`, code: 'ABCD2345' });
  assert.equal(exact.length, 213);
  assert.equal(encodeQrMatrix(exact).version, 10);
  assert.throws(() => buildPairingUrl({ relayUrl: `https://example.com/${'a'.repeat(214 - 'https://example.com/'.length - suffix.length)}`, code: 'ABCD2345' }), /213 characters/);
  assert.equal(buildPairingUrl({ relayUrl: 'http://[::1]:3100/', code: 'ABCD2345' }), 'http://[::1]:3100/pair?code=ABCD2345');
  assert.equal(normalizePairingCode('  abcd2345 '), 'ABCD2345');
  assert.equal(sanitizeDeviceLabel('  My \n iPhone \u202e '), 'My iPhone');
});

test('pairing payload model carries the exact QR URL and no secrets beyond the code', () => {
  const payload = createPairingPayload({
    relayUrl: 'http://100.64.1.2:3100', code: 'abcd2345', expiresAt: '2026-12-21T18:15:00.000Z',
  });
  assert.deepEqual(payload, {
    v: 1,
    type: 'shall-remote-pairing',
    url: 'http://100.64.1.2:3100/pair?code=ABCD2345',
    relayBase: 'http://100.64.1.2:3100',
    code: 'ABCD2345',
    expiresAt: '2026-12-21T18:15:00.000Z',
  });
  const rendered = renderPairingQr({ relayUrl: 'http://100.64.1.2:3100', code: 'abcd2345' });
  assert.equal(rendered.payload.url, 'http://100.64.1.2:3100/pair?code=ABCD2345');
  assert.equal(rendered.svg, renderQrSvg(rendered.payload.url));
});

test('QR matrix is deterministic and matches reference-derived known answers', () => {
  const cases = [
    {
      text: 'http://100.64.1.2:3100/pair?code=ABCD1234',
      version: 3, mask: 4, size: 29,
      sha256: 'd55b96b35d36b1fe3af35c2b24e9185ec5bbddfd3c26d3654127cb8e46654674',
    },
    {
      text: 'https://mac.tailnet.ts.net:8443/pair?code=WXYZ2345',
      version: 4, mask: 6, size: 33,
      sha256: '280d807426abdb0525d2afb9633c215ff813d986858d2561037c044581f6251c',
    },
  ];
  for (const c of cases) {
    const again = encodeQrMatrix(c.text);
    assert.deepEqual(encodeQrMatrix(c.text), again, 'same input must produce the same matrix');
    assert.equal(again.version, c.version);
    assert.equal(again.mask, c.mask);
    assert.equal(again.size, c.size);
    assert.equal(again.size, 17 + 4 * again.version);
    assert.equal(digestMatrix(again.modules), c.sha256);
    // structure: 7×7 finder cores in three corners + timing patterns
    assert.equal(again.modules[0][0], 1);
    assert.equal(again.modules[1][1], 0);
    assert.equal(again.modules[3][3], 1);
    assert.equal(again.modules[0][again.size - 7], 1);
    assert.equal(again.modules[again.size - 7][0], 1);
    for (let i = 8; i < again.size - 8; i++) {
      assert.equal(again.modules[6][i], i % 2 === 0 ? 1 : 0);
      assert.equal(again.modules[i][6], i % 2 === 0 ? 1 : 0);
    }
    // forcing a mask must yield the same result as the automatic choice
    assert.deepEqual(encodeQrMatrix(c.text, { maskPattern: c.mask }).modules, again.modules);
  }
  // Forcing different masks must change the module pattern.
  assert.notDeepEqual(encodeQrMatrix(cases[0].text, { maskPattern: 0 }).modules, cases[0].modules);
});

test('QR encoder covers versions 1–10 up to the 213-byte capacity and rejects overflow', () => {
  // Byte-mode capacity boundaries for level M (max length → version).
  const boundaries = [
    [14, 1], [15, 2], [26, 2], [27, 3], [42, 3], [43, 4], [62, 4], [63, 5], [84, 5],
    [85, 6], [106, 6], [107, 7], [122, 7], [123, 8], [152, 8], [153, 9], [180, 9], [181, 10], [213, 10],
  ];
  for (const [total, expected] of boundaries) {
    const m = encodeQrMatrix('x'.repeat(total));
    assert.equal(m.version, expected, `${total} bytes should be QR version ${expected}`);
    assert.equal(m.size, 17 + 4 * m.version);
  }
  const prefix = 'https://mac.tailnet.ts.net:8443/pair?code=ABCD2345&pad=';
  for (const total of [1, 10, 41, 80, 120, 180, 213]) {
    const text = total <= prefix.length ? prefix.slice(0, total) : prefix + 'x'.repeat(total - prefix.length);
    const m = encodeQrMatrix(text);
    assert.ok(m.version >= 1 && m.version <= 10);
    assert.equal(m.size, 17 + 4 * m.version);
  }
  assert.equal(encodeQrMatrix('x'.repeat(QR_MAX_BYTES)).version, 10);
  assert.throws(() => encodeQrMatrix('x'.repeat(QR_MAX_BYTES + 1)), /too long/);
  assert.throws(() => encodeQrMatrix('é'.repeat(107)), /too long/);
  assert.throws(() => encodeQrMatrix(''), /must not be empty/);
  assert.throws(() => encodeQrMatrix(42), /must be a string/);
  assert.throws(() => encodeQrMatrix('x', { maskPattern: 8 }), /maskPattern/);
});

test('SVG is deterministic, self-contained, escaped and carries a quiet zone', () => {
  const url = 'http://100.64.1.2:3100/pair?code=ABCD1234';
  const svg = renderQrSvg(url);
  assert.equal(svg, renderQrSvg(url));
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.match(svg, /viewBox="0 0 37 37"/); // version 3 (29) + 4-module margin on each side
  assert.match(svg, /width="296" height="296"/); // 37 modules × 8 px
  assert.match(svg, /role="img"/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.ok(!svg.includes('<script'));
  assert.ok(!svg.includes('href='));
  assert.ok(!/\son\w+=/.test(svg));
  const { size, modules } = encodeQrMatrix(url);
  // Number of dark runs drawn must equal the number of dark runs in the matrix.
  let runs = 0;
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) { c++; continue; }
      while (c < size && modules[r][c]) c++;
      runs++;
    }
  }
  assert.equal((svg.match(/M\d+ \d+h\d+v1h-\d+z/g) ?? []).length, runs);
  const escaped = renderQrSvg(url, { label: 'Pair "phone" <now> & later', dark: '#000000', light: '#ffffff', margin: 2 });
  assert.match(escaped, /aria-label="Pair &quot;phone&quot; &lt;now&gt; &amp; later"/);
  assert.match(escaped, /viewBox="0 0 33 33"/);
  assert.throws(() => renderQrSvg(url, { dark: 'red;background:url(x)' }), /#rrggbb/);
  assert.throws(() => renderQrSvg(url, { margin: 99 }), /margin/);
  assert.throws(() => renderQrSvg(url, { scale: 0 }), /scale/);
});
