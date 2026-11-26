import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_ADAPTERS, getAdapter, evaluateAdapter, contractViolations } from '../src/index.js';

test('adapter registry covers every commercial provider plus local engine', () => {
  const kinds = PROVIDER_ADAPTERS.map((a) => a.kind);
  for (const k of ['claude', 'codex', 'cursor-agent', 'kimi-cli', 'copilot', 'ollama-local']) {
    assert.ok(kinds.includes(k), `missing adapter: ${k}`);
  }
});

test('contract has zero §40 violations', () => {
  assert.deepEqual(contractViolations(), []);
});

test('no adapter claims capabilities without a compliance story', () => {
  for (const a of PROVIDER_ADAPTERS) {
    assert.ok(a.compliance.rateLimitRespect.length > 10, `${a.kind} needs a rate-limit statement`);
    assert.ok(a.compliance.tosNotes.length > 10, `${a.kind} needs ToS notes`);
  }
});

test('local engine is always ready', () => {
  assert.equal(evaluateAdapter(getAdapter('ollama-local'), null).status, 'ready');
});

test('unregistered provider is reported honestly', () => {
  assert.equal(evaluateAdapter(getAdapter('codex'), null).status, 'unregistered');
});

test('unauthenticated provider asks for owner login', () => {
  const r = evaluateAdapter(getAdapter('claude'), { auth_status: 'not_authenticated', eligibility_json: '{}' });
  assert.equal(r.status, 'unauthenticated');
});

test('authenticated + verified unattended → ready', () => {
  const r = evaluateAdapter(getAdapter('codex'), { auth_status: 'authenticated', eligibility_json: JSON.stringify({ unattendedEligible: true, method: 'ChatGPT subscription' }) });
  assert.equal(r.status, 'ready');
});

test('authenticated but unverified unattended → queued handoff, never silent', () => {
  const r = evaluateAdapter(getAdapter('cursor-agent'), { auth_status: 'authenticated', eligibility_json: '{}' });
  assert.equal(r.status, 'handoff');
  assert.ok(r.reasons.some((x) => x.includes('§40')));
});

test('copilot always handoffs even when authenticated', () => {
  const r = evaluateAdapter(getAdapter('copilot'), { auth_status: 'authenticated', eligibility_json: JSON.stringify({ unattendedEligible: true }) });
  assert.equal(r.status, 'handoff');
  assert.ok(r.reasons.some((x) => x.includes('forbids')));
});

test('verified-unattended adapter still requires live eligibility evidence', () => {
  const r = evaluateAdapter(getAdapter('codex'), { auth_status: 'authenticated', eligibility_json: '{}' });
  assert.equal(r.status, 'handoff');
});
