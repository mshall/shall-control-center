import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DATA_CLASSES, FLOW_CHANNELS, DEFAULT_FLOW_MATRIX,
  checkFlow, guardAiRequest, classifyContent,
} from '../src/index.js';

test('spec §135 classes and channels are complete', () => {
  assert.deepEqual(DATA_CLASSES, ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'HIGHLY_CONFIDENTIAL', 'RESTRICTED']);
  assert.ok(FLOW_CHANNELS.includes('local_model'));
  for (const cls of DATA_CLASSES) for (const ch of FLOW_CHANNELS) {
    assert.ok(ch in DEFAULT_FLOW_MATRIX[cls], `matrix missing ${cls}.${ch}`);
  }
});

test('RESTRICTED never flows to any AI channel (spec §135)', () => {
  for (const ch of ['local_model', 'subscription_provider', 'paid_api']) {
    assert.equal(checkFlow({ dataClass: 'RESTRICTED', channel: ch }).decision, 'deny');
  }
  assert.equal(checkFlow({ dataClass: 'RESTRICTED', channel: 'backup' }).decision, 'approval_required');
});

test('CONFIDENTIAL is local+subscription only; HIGHLY_CONFIDENTIAL local-only', () => {
  assert.equal(checkFlow({ dataClass: 'CONFIDENTIAL', channel: 'paid_api' }).decision, 'deny');
  assert.equal(checkFlow({ dataClass: 'CONFIDENTIAL', channel: 'subscription_provider' }).decision, 'allow');
  assert.equal(checkFlow({ dataClass: 'HIGHLY_CONFIDENTIAL', channel: 'subscription_provider' }).decision, 'deny');
  assert.equal(checkFlow({ dataClass: 'HIGHLY_CONFIDENTIAL', channel: 'local_model' }).decision, 'allow');
  assert.equal(checkFlow({ dataClass: 'HIGHLY_CONFIDENTIAL', channel: 'export' }).decision, 'approval_required');
});

test('guardAiRequest denies unclassified content by default', () => {
  const r = guardAiRequest({ payload: 'hello', channel: 'local_model' });
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /unclassified/);
});

test('guardAiRequest with classifier: secrets become RESTRICTED and are denied', () => {
  const r = guardAiRequest({
    payload: 'use this key: AKIA1234567890ABCDEF in the request',
    channel: 'subscription_provider',
    contentClassifier: classifyContent,
  });
  assert.equal(r.dataClass, 'RESTRICTED');
  assert.equal(r.decision, 'deny');
});

test('classifyContent detects private keys, tokens, JWTs', () => {
  assert.equal(classifyContent('-----BEGIN OPENSSH PRIVATE KEY-----\nabc'), 'RESTRICTED');
  assert.equal(classifyContent('ghp_' + 'a'.repeat(30)), 'RESTRICTED');
  assert.equal(classifyContent('export const x = 1;'), 'INTERNAL');
});

test('unknown class or channel is denied, never allowed', () => {
  assert.equal(checkFlow({ dataClass: 'MAYBE', channel: 'local_model' }).decision, 'deny');
  assert.equal(checkFlow({ dataClass: 'PUBLIC', channel: 'carrier_pigeon' }).decision, 'deny');
});
