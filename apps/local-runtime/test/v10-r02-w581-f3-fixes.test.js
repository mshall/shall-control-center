// V10 R02 / W581-F3 — W639 fixes for the seven Low findings W637-F1..F7 of the
// independent value-scan validation (F7's wiring seam is covered end-to-end in
// v10-r02-w581-f3-independent-validation.test.js, updated in place by w639).
//
// Targeted, keychain-free, synthetic in-memory SQLite values only. Token-shaped
// literals are assembled at runtime so the tracked-tree secret scanner sees no
// literal credential-shaped value. No real secrets, account, device, network,
// Keychain/SecureStore, deployment, spend or full test suite is used.

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  ISOLATED_RESTORE_ERROR_CODES as E,
  RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS,
  scanRestoreCredentialValues,
} from '../src/isolatedRestoreService.js';

const pad = (text, length) => text.padEnd(length, 'A').slice(0, length);
const GITHUB_TOKEN = ['ghp', '_', pad('W639FixesGithub', 36)].join('');
const OPENAI_API_KEY = ['sk', '-proj-', pad('W639FixesOpenAI', 24)].join('');
const SLACK_TOKEN = ['xoxb', '-', pad('W639FixesSlack', 24)].join('');
const BEARER_TOKEN = 'W639FixesBearerToken0123456789AbCd';

// Unprefixed opaque values: only the JSON secret-like-key layer can find them.
const OPAQUE_A = 'W639FixesOpaqueCredentialValueA00000000000000000000';
const OPAQUE_B = 'W639FixesOpaqueCredentialValueB00000000000000000000';
const OPAQUE_C = 'W639FixesOpaqueCredentialValueC00000000000000000000';
const OPAQUE_D = 'W639FixesOpaqueCredentialValueD00000000000000000000';
const OPAQUE_E = 'W639FixesOpaqueCredentialValueE00000000000000000000';
const OPAQUE_F = 'W639FixesOpaqueCredentialValueF00000000000000000000';
const OPAQUE_G = 'W639FixesOpaqueCredentialValueG00000000000000000000';
const OPAQUE_H = 'W639FixesOpaqueCredentialValueH00000000000000000000';

function scanText(text) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare('INSERT INTO t(v) VALUES (?)').run(text);
    return scanRestoreCredentialValues(db);
  } finally {
    db.close();
  }
}

function captureScan(text) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare('INSERT INTO t(v) VALUES (?)').run(text);
    try {
      return { scan: scanRestoreCredentialValues(db), code: null, details: null };
    } catch (error) {
      return { scan: null, code: error?.code ?? null, details: error?.details ?? null };
    }
  } finally {
    db.close();
  }
}

function nestedJson(depth, leaf) {
  let value = leaf;
  for (let index = 0; index < depth; index += 1) value = { a: value };
  return JSON.stringify(value);
}

test('W639-F1 — high-confidence token shapes in JSON object keys are findings with a fixed redacted path and the key is never echoed', () => {
  const cases = [
    [JSON.stringify({ [GITHUB_TOKEN]: 'placeholder-only' }), 'github-token', '$[<redacted-key>]'],
    [JSON.stringify({ nested: { [OPENAI_API_KEY]: 'ok' } }), 'openai-api-key', '$.nested[<redacted-key>]'],
    [JSON.stringify([{ [SLACK_TOKEN]: 'ok' }]), 'slack-token', '$[0][<redacted-key>]'],
    [`{"ghp\\u005f${GITHUB_TOKEN.slice(4)}":"placeholder-only"}`, 'github-token', '$[<redacted-key>]'],
    [JSON.stringify({ ['prefix-' + GITHUB_TOKEN + '-suffix']: 'placeholder-only' }),
      'github-token', '$[<redacted-key>]'],
    [JSON.stringify({ [BEARER_TOKEN]: 'placeholder-only' }), null, null],
  ];
  for (const [doc, kind, path] of cases) {
    const scan = scanText(doc);
    if (kind === null) {
      // A bare opaque suffix without an auth scheme is not a high-confidence shape.
      assert.equal(scan.ok, true, 'an opaque key without a high-confidence shape is not a key-shape finding');
      continue;
    }
    assert.equal(scan.ok, false, `token-shaped key must be found in ${doc.slice(0, 40)}`);
    assert.ok(scan.findings.some((finding) => finding.kind === kind && finding.path === path),
      `expected ${kind} at ${path}, got ${JSON.stringify(scan.findings.map((finding) => [finding.kind, finding.path]))}`);
    const raw = JSON.stringify(scan);
    assert.equal(raw.includes(GITHUB_TOKEN), false, 'github-shaped key is never echoed');
    assert.equal(raw.includes(OPENAI_API_KEY), false, 'openai-shaped key is never echoed');
    assert.equal(raw.includes(SLACK_TOKEN), false, 'slack-shaped key is never echoed');
  }
  // A key that is only a secret-LIKE NAME (api_key) remains a normal path
  // segment; it is not itself a credential-shaped key and a placeholder under
  // it stays clean. tokenPolicy remains a policy key, not a secret key.
  const namedKey = scanText(JSON.stringify({ api_key: 'changeme', tokenPolicy: OPAQUE_A }));
  assert.equal(namedKey.ok, true);
});

test('W639-F2 — every duplicate JSON key occurrence is walked regardless of order, nesting, escaped aliases or shadowed shapes', () => {
  const cases = [
    [`{"api_key":"${OPAQUE_A}","api_key":"changeme"}`, '$.api_key'],
    [`{"api_key":"changeme","api_key":"${OPAQUE_A}"}`, '$.api_key'],
    [`{"note":"${GITHUB_TOKEN}","note":"ordinary"}`, '$.note'],
    [`{"wrap":{"api_key":"${OPAQUE_B}","api_key":"changeme"}}`, '$.wrap.api_key'],
    [`{"api_key":"${OPAQUE_C}","api\\u005fkey":"changeme"}`, '$.api_key'],
    [`{"api_key":{"inner":"${OPAQUE_E}"},"api_key":"changeme"}`, '$.api_key.inner'],
  ];
  for (const [doc, path] of cases) {
    const scan = scanText(doc);
    assert.equal(scan.ok, false, `duplicate keys must not hide a credential: ${doc.slice(0, 60)}`);
    assert.ok(scan.findings.some((finding) => finding.path === path),
      `expected a finding at ${path}, got ${JSON.stringify(scan.findings.map((finding) => finding.path))}`);
    assert.equal(JSON.stringify(scan).includes(OPAQUE_A), false);
    assert.equal(JSON.stringify(scan).includes(OPAQUE_B), false);
    assert.equal(JSON.stringify(scan).includes(OPAQUE_C), false);
    assert.equal(JSON.stringify(scan).includes(OPAQUE_E), false);
    assert.equal(JSON.stringify(scan).includes(GITHUB_TOKEN), false);
  }
  // Nested JSON-in-string duplicate keys are preserved by the recursive parse.
  const nestedDup = scanText(JSON.stringify({
    payload: `{"password":"${OPAQUE_D}","password":"changeme"}`,
  }));
  assert.equal(nestedDup.ok, false);
  assert.ok(nestedDup.findings.some((finding) => finding.path === '$.payload.password'
    && finding.kind === 'json-secret-key-value'));

  // Only placeholder duplicates carry no credential material.
  const placeholdersOnly = scanText('{"api_key":"changeme","api_key":"placeholder"}');
  assert.equal(placeholdersOnly.ok, true);

  // Parser regression: ordinary arrays/objects keep their deterministic paths.
  const regular = scanText(JSON.stringify({ arr: [{ name: 'ok' }, { api_key: OPAQUE_F }], tail: 'normal' }));
  assert.equal(regular.ok, false);
  assert.ok(regular.findings.some((finding) => finding.path === '$.arr[1].api_key'));
});

test('W639-F3 — encoded JSON string scalars are recursed (single/double/triple, nested/inside arrays) up to maxJsonDepth; excessive encoded or raw nesting fails closed', () => {
  const single = scanText(JSON.stringify('{"password":"' + OPAQUE_A + '"}'));
  assert.equal(single.ok, false);
  assert.ok(single.findings.some((finding) => finding.path === '$.password'));
  const double = scanText(JSON.stringify(JSON.stringify({ password: OPAQUE_B })));
  assert.equal(double.ok, false);
  assert.ok(double.findings.some((finding) => finding.path === '$.password'));
  const triple = scanText(JSON.stringify(JSON.stringify(JSON.stringify({ password: OPAQUE_C }))));
  assert.equal(triple.ok, false);
  assert.ok(triple.findings.some((finding) => finding.path === '$.password'));
  const inArray = scanText(JSON.stringify([JSON.stringify('{"token":"' + OPAQUE_D + '"}')]));
  assert.equal(inArray.ok, false);
  assert.ok(inArray.findings.some((finding) => finding.path === '$[0].token'));
  const nestedInObject = scanText(JSON.stringify({
    wrapper: JSON.stringify({ credentials: { password: OPAQUE_E } }),
  }));
  assert.equal(nestedInObject.ok, false);
  assert.ok(nestedInObject.findings.some((finding) => finding.path === '$.wrapper.credentials.password'));

  // Plain scalar strings and primitive JSON documents do not become findings.
  assert.equal(scanText(JSON.stringify('ordinary text about tokens but no credential')).ok, true);
  for (const doc of ['123', 'true', 'null', '"just text"']) {
    assert.equal(scanText(doc).ok, true, `primitive JSON ${doc} is not a secret`);
  }

  // Depth boundary for encoded layers: 21 object wrappers + 10 string layers +
  // the leaf string = depth 32 (allowed); 22 wrappers = depth 33 (refused).
  const encoded = (payload, layers) => {
    let text = JSON.stringify(payload);
    for (let index = 0; index < layers; index += 1) text = JSON.stringify(text);
    return text;
  };
  const wrap = (text, layers) => `${'{"a":'.repeat(layers)}${text}${'}'.repeat(layers)}`;
  const allowed = scanText(wrap(encoded({ password: OPAQUE_F }, 10), 21));
  assert.equal(allowed.ok, false, 'encoded nesting at the depth cap is still scanned');
  assert.ok(allowed.findings.some((finding) => finding.path.endsWith('.password')));
  const over = captureScan(wrap(encoded({ password: OPAQUE_F }, 10), 22));
  assert.equal(over.scan, null);
  assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(over.details.limit, 'maxJsonDepth');
  assert.equal(JSON.stringify(over.details ?? {}).includes(OPAQUE_F), false);

  // Existing raw-JSON depth cap is preserved (32 allowed, 33 refused).
  assert.equal(scanText(nestedJson(RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS.maxJsonDepth, 'leaf')).ok, true);
  const rawOver = captureScan(nestedJson(RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS.maxJsonDepth + 1, 'leaf'));
  assert.equal(rawOver.scan, null);
  assert.equal(rawOver.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(rawOver.details.limit, 'maxJsonDepth');
});

test('W639-F4/F6 — bare tokens containers, qualified plurals and numeric/version/case suffixes are strong secret keys; counters, metadata and tokenPolicy stay clean', () => {
  const positives = [
    ['tokens', { tokens: [OPAQUE_A] }, '$.tokens[0]'],
    ['tokens object', { tokens: { access: OPAQUE_B } }, '$.tokens.access'],
    ['accessTokens', { accessTokens: [OPAQUE_C] }, '$.accessTokens[0]'],
    ['auth_tokens', { auth_tokens: [OPAQUE_D] }, '$.auth_tokens[0]'],
    ['apiKeys plural', { apiKeys: [OPAQUE_E] }, '$.apiKeys[0]'],
    ['apiKeys2 plural+digit', { apiKeys2: [OPAQUE_F] }, '$.apiKeys2[0]'],
    ['apiKey2', { apiKey2: OPAQUE_G }, '$.apiKey2'],
    ['API_KEY_V2 casing', { API_KEY_V2: OPAQUE_G }, '$.API_KEY_V2'],
    ['api_key_v2', { api_key_v2: OPAQUE_G }, '$.api_key_v2'],
    ['password1', { password1: OPAQUE_G }, '$.password1'],
    ['clientSecret2', { clientSecret2: OPAQUE_G }, '$.clientSecret2'],
    ['client_secret_v10', { client_secret_v10: OPAQUE_G }, '$.client_secret_v10'],
    ['token2', { token2: OPAQUE_G }, '$.token2'],
    ['refreshToken2', { refreshToken2: OPAQUE_G }, '$.refreshToken2'],
    ['tokens_v2', { tokens_v2: [OPAQUE_H] }, '$.tokens_v2[0]'],
    ['password_hash_v2', { password_hash_v2: OPAQUE_H }, '$.password_hash_v2'],
    ['accessKey_1', { accessKey_1: OPAQUE_H }, '$.accessKey_1'],
  ];
  for (const [label, value, path] of positives) {
    const scan = scanText(JSON.stringify(value));
    assert.equal(scan.ok, false, `w639 F4/F6: ${label} must be a strong secret key`);
    assert.ok(scan.findings.some((finding) => finding.path === path
      && finding.kind === 'json-secret-key-value'), `${label} expected at ${path}`);
    for (const secret of [OPAQUE_A, OPAQUE_B, OPAQUE_C, OPAQUE_D, OPAQUE_E, OPAQUE_F, OPAQUE_G, OPAQUE_H]) {
      assert.equal(JSON.stringify(scan).includes(secret), false, `${label} never echoes the value`);
    }
  }
  const clean = scanText(JSON.stringify({
    maxTokens: 1200,
    promptTokens: 42,
    maxTokensLabel: 'unlimited',
    max_tokens: '2048',
    tokenCount: 3,
    tokenType: 'bearer',
    tokenPolicy: OPAQUE_A,
    tokenPolicyVersion: 'v2',
    tokenBudget: 8192,
    tokenization: 'whitespace',
    accessTokenExpiresAt: '2030-01-01T00:00:00.000Z',
    secretExposure: 'prohibited',
    secretName: 'workspace-setting',
  }));
  assert.equal(clean.ok, true, `counters/tokenPolicy/metadata must stay clean: ${JSON.stringify(clean.findings)}`);
});

test('W639-F5 — authorization/cookie(s) values are flagged only when credential-like; benign enums/policy and nested metadata stay clean while schemes, opaque values, cookie pairs and shapes are flagged', () => {
  const benign = [
    { authorization: 'required' },
    { authorization: 'optional' },
    { authorization: 'none' },
    { authorization: 'allow' },
    { authorization: 'deny' },
    { cookie: 'sameSite=lax' },
    { cookies: 'sameSite=lax' },
    { cookies: 'secure; httponly; sameSite=strict' },
    { headers: { authorization: 'required', cookies: 'sameSite=lax' } },
    { authorization: { scheme: 'bearer', required: false } },
    { cookies: 'theme=dark' },
  ];
  for (const value of benign) {
    const scan = scanText(JSON.stringify(value));
    assert.equal(scan.ok, true, `${JSON.stringify(value)} is policy metadata, not credential material`);
    assert.equal(scan.findingCount, 0);
  }
  const credentials = [
    ['Bearer scheme', { authorization: `Bearer ${BEARER_TOKEN}` }],
    ['Basic scheme', { authorization: `Basic ${Buffer.from('W639 synthetic user:password').toString('base64')}` }],
    ['opaque authorization', { authorization: OPAQUE_A }],
    ['opaque mixed-case authorization', { authorization: 'W639FixesOpaqueCredentialValueAbCdEfGhIjKlMnOp' }],
    ['nested opaque authorization', { authorization: { value: OPAQUE_B } }],
    ['session cookie', { cookies: `sessionid=${OPAQUE_C}; Path=/; HttpOnly` }],
    ['cookie shape', { cookies: GITHUB_TOKEN }],
    ['JSON string token under authorization', { authorization: JSON.stringify({ token: OPAQUE_D }) }],
    ['plural authorizations', { authorizations: [OPAQUE_E] }],
  ];
  for (const [label, value] of credentials) {
    const scan = scanText(JSON.stringify(value));
    assert.equal(scan.ok, false, `w639 F5: ${label} must still be flagged`);
    assert.ok(scan.findings.some((finding) => ['json-secret-key-value', 'bearer-token', 'github-token'].includes(finding.kind)), label);
    for (const secret of [BEARER_TOKEN, GITHUB_TOKEN, OPAQUE_A, OPAQUE_B, OPAQUE_C, OPAQUE_D, OPAQUE_E]) {
      assert.equal(JSON.stringify(scan).includes(secret), false, `${label} never echoes the value`);
    }
  }
});
