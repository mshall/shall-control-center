import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEUTRAL_TERMS, validateCommercialTerms, previewDiscount } from '../src/index.js';

const valid = { enabled: false, trial: { freeMonths: 0 }, intervalDiscountPercent: { MONTHLY: 0, ANNUAL: 0 }, pause: { allowed: false, maxDays: 1 }, cancel: { allowImmediate: false }, packageChange: { upgradeTiming: 'IMMEDIATE', downgradeTiming: 'PERIOD_END' } };

test('neutral terms are valid', () => {
  assert.equal(validateCommercialTerms(NEUTRAL_TERMS).ok, true);
  const v = validateCommercialTerms(valid); assert.equal(v.ok, true, v.errors.join('; '));
});

test('strict: unknown keys and out-of-range values are refused', () => {
  const unknown = { ...valid, extra: 1 };
  assert.equal(validateCommercialTerms(unknown).ok, false);
  assert.equal(validateCommercialTerms({ ...valid, trial: { freeMonths: 25 } }).ok, false);
  assert.equal(validateCommercialTerms({ ...valid, pause: { allowed: true, maxDays: 0 } }).ok, false);
  assert.equal(validateCommercialTerms({ ...valid, intervalDiscountPercent: { MONTHLY: 1.234, ANNUAL: 0 } }).ok, false);
  assert.equal(validateCommercialTerms({ ...valid, packageChange: { upgradeTiming: 'NOW', downgradeTiming: 'PERIOD_END' } }).ok, false);
  assert.equal(validateCommercialTerms({ ...valid, cancel: { allowImmediate: 'yes' } }).ok, false);
  assert.equal(validateCommercialTerms(null).ok, false);
});

test('preview rounds half up once per period and net = list - discount', () => {
  const t = { ...valid, intervalDiscountPercent: { MONTHLY: 10, ANNUAL: 25 } };
  const p = previewDiscount(1999, 'MONTHLY', t);
  assert.equal(p.discountMinor, 200); assert.equal(p.netMinor, 1799);
  assert.equal(previewDiscount(333, 'ANNUAL', t).discountMinor, 83); // 83.25 -> 83
  assert.equal(previewDiscount(1000, 'ANNUAL', t).netMinor, 750);
});
