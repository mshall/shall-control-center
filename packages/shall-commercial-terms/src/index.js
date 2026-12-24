// Shall Control Center — Business commercial terms (founder D-Y; w333 request).
// The pure-module contract on the Clinic side reads ONE block: featureDefaults.kiorlyBilling.commercialTerms.
// Strict validation: unknown keys refused at every level; an invalid block makes the engine fall back to the neutral values.

export const NEUTRAL_TERMS = Object.freeze({
  enabled: false,
  trial: Object.freeze({ freeMonths: 0 }),
  intervalDiscountPercent: Object.freeze({ MONTHLY: 0, ANNUAL: 0 }),
  pause: Object.freeze({ allowed: false, maxDays: 1 }),
  cancel: Object.freeze({ allowImmediate: false }),
  packageChange: Object.freeze({ upgradeTiming: 'IMMEDIATE', downgradeTiming: 'PERIOD_END' }),
});

const TIMINGS = ['IMMEDIATE', 'PERIOD_END'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const decimals = (n) => String(n).split('.')[1]?.length ?? 0;

function checkKeys(obj, allowed, path, errs) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) errs.push(`${path}.${k}: unknown key`);
}

/** Returns { ok, errors[] } — never throws. */
export function validateCommercialTerms(value) {
  const errs = [];
  if (!isObj(value)) return { ok: false, errors: ['commercialTerms: must be an object'] };
  checkKeys(value, ['enabled', 'trial', 'intervalDiscountPercent', 'pause', 'cancel', 'packageChange'], 'commercialTerms', errs);
  if (typeof value.enabled !== 'boolean') errs.push('enabled: boolean required');
  if (isObj(value.trial)) { checkKeys(value.trial, ['freeMonths'], 'trial', errs); if (!isInt(value.trial.freeMonths) || value.trial.freeMonths < 0 || value.trial.freeMonths > 24) errs.push('trial.freeMonths: integer 0..24'); } else errs.push('trial: object required');
  if (isObj(value.intervalDiscountPercent)) { checkKeys(value.intervalDiscountPercent, ['MONTHLY', 'ANNUAL'], 'intervalDiscountPercent', errs); for (const k of ['MONTHLY', 'ANNUAL']) { const n = value.intervalDiscountPercent[k]; if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100 || decimals(n) > 2) errs.push(`intervalDiscountPercent.${k}: number 0..100, at most two decimals`); } } else errs.push('intervalDiscountPercent: object required');
  if (isObj(value.pause)) { checkKeys(value.pause, ['allowed', 'maxDays'], 'pause', errs); if (typeof value.pause.allowed !== 'boolean') errs.push('pause.allowed: boolean required'); if (!isInt(value.pause.maxDays) || value.pause.maxDays < 1 || value.pause.maxDays > 365) errs.push('pause.maxDays: integer 1..365'); } else errs.push('pause: object required');
  if (isObj(value.cancel)) { checkKeys(value.cancel, ['allowImmediate'], 'cancel', errs); if (typeof value.cancel.allowImmediate !== 'boolean') errs.push('cancel.allowImmediate: boolean required'); } else errs.push('cancel: object required');
  if (isObj(value.packageChange)) { checkKeys(value.packageChange, ['upgradeTiming', 'downgradeTiming'], 'packageChange', errs); for (const k of ['upgradeTiming', 'downgradeTiming']) if (!TIMINGS.includes(value.packageChange[k])) errs.push(`packageChange.${k}: IMMEDIATE | PERIOD_END`); } else errs.push('packageChange: object required');
  return { ok: errs.length === 0, errors: errs };
}

/** Preview: discount rounded half up once per period; net = list - discount (amounts in minor units). */
export function previewDiscount(listMinor, interval, terms) {
  const pct = Number(terms?.intervalDiscountPercent?.[interval] ?? 0);
  const discountMinor = Math.floor((listMinor * pct) / 100 + 0.5);
  return { listMinor, discountMinor, netMinor: listMinor - discountMinor, percent: pct };
}
