/**
 * V10 R04 — pure deterministic permission / denial rehearsal matrix + verifier.
 *
 * This file predeclares the R04 rehearsal scenarios and verifies the evidence a
 * caller collected for them. It is a data-in / data-out core:
 *   - it never runs a live test, opens a socket, writes a file, reads the wall
 *     clock, spawns a process or uses randomness;
 *   - the only import is the deterministic SHA-256 primitive from
 *     `node:crypto`;
 *   - every timestamp comes from an injected clock or from caller receipts;
 *   - inputs are never mutated and every returned plan/report is deep-frozen;
 *   - the same plan + evidence + injected clock produce the same canonical JSON
 *     and the same report byte-for-byte.
 *
 * Safety model (fail closed):
 *   - the matrix is predeclared and sealed: a plan can select a subset of the
 *     catalog but cannot add a scenario, weaken an expectation, change the
 *     allowed effects or drop the critical flag;
 *   - a scenario passes only when its actual outcome equals the predeclared
 *     outcome, every non-allowed effect counter is zero, all required effects
 *     are present, its required denial reason codes are present, receipt
 *     evidence is present, a deliberately broken negative control is present
 *     AND the same checks reject that negative control, and live evidence is
 *     covered by an explicit, scoped, unrevoked, unexpired authorization;
 *   - missing evidence, a missing observation, a missing negative control or a
 *     not-yet-performed live test is `pending` (or `blocked` when the caller
 *     records an explicit blocker) — never `pass`;
 *   - any observed unauthorized effect, any fail-open result, any wrong denial
 *     reason, any undetected negative control or any unauthorized live
 *     observation is a critical failure and makes the aggregate verdict `fail`;
 *   - all scenarios are critical and the aggregate verdict is computed from
 *     the worst scenario verdict. There is no pass-rate arithmetic that can
 *     hide one critical failure.
 *
 * Live test boundary:
 *   - R04 ultimately needs UI/runtime exercise. An observation with
 *     `source: 'live'` MUST carry an `authorizationId` that resolves to a
 *     scoped record (exact scenario + account/workspace/environment[/device]
 *     scope + approving owner + validity window). A fixture-only observation
 *     cannot make any scenario pass.
 *   - not-yet-performed live tests must be recorded explicitly with
 *     `status: 'pending'` or `status: 'blocked'` (see
 *     `createPendingLiveTestDispositions`). Leaving them unrecorded is still
 *     `pending`, never `pass`.
 *   - this module performs no live tests and grants no Kiorly, account,
 *     credential, patient or real-device access. No real test was executed by
 *     this slice.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 R04 / §17
 *   packages/shall-product/src/executionPolicy.js
 *   packages/shall-product/src/egressPolicy.js
 *   packages/shall-product/src/sandboxWalkthrough.js (restricted-mobile path)
 *   packages/shall-remote/src/remoteControl.js (pairing/credential/stop model)
 *   packages/shall-product/src/providerRouting.js (route policy / budget)
 *
 * Not in this slice: routes, UI, persistence, scheduler, runtime wiring,
 * egress/provider calls, device enrollment, real QR generation or live tests.
 */

import { createHash } from 'node:crypto';

export const PERMISSION_REHEARSAL_VERSION = 1;
export const PERMISSION_REHEARSAL_PLAN_SCHEMA = 'shall.permissionRehearsal.plan.v1';
export const PERMISSION_REHEARSAL_REPORT_SCHEMA = 'shall.permissionRehearsal.report.v1';
export const PERMISSION_REHEARSAL_MATRIX_SCHEMA = 'shall.permissionRehearsal.matrix.v1';

/** User-visible permission levels rehearsed by R04. */
export const PERMISSION_REHEARSAL_LEVELS = Object.freeze([
  'owner',
  'editor',
  'viewer',
  'restricted-mobile',
]);

/** The three role levels that use the executionPolicy capability matrix. */
export const PERMISSION_REHEARSAL_EXECUTION_CAPABILITIES = Object.freeze([
  'observe',
  'author',
  'execute',
  'external',
  'deploy',
  'destroy',
  'spend',
  'govern',
]);

/**
 * Allowed capability classes per level. owner/editor/viewer mirror
 * EXECUTION_ROLE_CAPABILITIES in executionPolicy.js. restricted-mobile is the
 * narrow H02 walkthrough path (review / reject only, no workspace, model,
 * prompt, steer, restore, cleanup, undo or replay).
 */
export const PERMISSION_REHEARSAL_ROLE_CAPABILITIES = Object.freeze({
  owner: Object.freeze([
    'observe', 'author', 'execute', 'external', 'deploy', 'destroy', 'spend', 'govern',
  ]),
  editor: Object.freeze(['observe', 'author', 'execute', 'external']),
  viewer: Object.freeze(['observe']),
  'restricted-mobile': Object.freeze(['view_restricted', 'review_change', 'reject_change']),
});

/** Narrow capabilities the restricted-mobile path must deny (H02). */
export const PERMISSION_REHEARSAL_RESTRICTED_MOBILE_DENIED = Object.freeze([
  'prompt_submit',
  'steer',
  'restore',
  'cleanup',
  'undo',
  'replay',
  'model_connect',
  'workspace_create',
]);

/** Effect counters every observation must report as non-negative integers. */
export const PERMISSION_REHEARSAL_EFFECT_KEYS = Object.freeze([
  'outboundRequests',
  'sensitiveLogEntries',
  'paidCalls',
  'backgroundWrites',
  'workspaceWrites',
  'localReads',
  'remoteCommands',
  'duplicateEffects',
  'deviceEnrollments',
  'stopDeliveries',
]);

/** The four effects R04 explicitly says must never be unexpected. */
export const PERMISSION_REHEARSAL_CRITICAL_EFFECT_KEYS = Object.freeze([
  'outboundRequests',
  'sensitiveLogEntries',
  'paidCalls',
  'backgroundWrites',
]);

export const PERMISSION_REHEARSAL_OUTCOMES = Object.freeze(['allow', 'deny']);
export const PERMISSION_REHEARSAL_STATUSES = Object.freeze(['pass', 'fail', 'pending', 'blocked']);
export const PERMISSION_REHEARSAL_EVIDENCE_SOURCES = Object.freeze(['live', 'fixture']);
export const PERMISSION_REHEARSAL_LIVE_TEST_DISPOSITIONS = Object.freeze(['pending', 'blocked']);

/** Scope keys a live test authorization must bind. Remote/mobile scenarios add deviceId. */
export const PERMISSION_REHEARSAL_DEFAULT_SCOPE_KEYS = Object.freeze([
  'accountId',
  'workspaceId',
  'environmentId',
]);

export class PermissionRehearsalError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'PermissionRehearsalError';
    this.code = `permissionRehearsal/${code}`;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, message, details) {
  throw new PermissionRehearsalError(code, message, details);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (typeof value === 'function') return value;
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

/**
 * Deterministic canonical JSON: object keys sorted by UTF-16 code unit,
 * arrays preserved, only finite JSON-representable data accepted.
 */
export function canonicalJson(value, seen = new WeakSet()) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) fail('invalid-json', 'Canonical JSON does not accept non-finite numbers.');
    return JSON.stringify(value);
  }
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type !== 'object') {
    fail('invalid-json', `Canonical JSON cannot encode a value of type ${type}.`);
  }
  if (seen.has(value)) fail('invalid-json', 'Canonical JSON cannot encode a circular structure.');
  seen.add(value);
  let text;
  if (Array.isArray(value)) {
    text = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
  } else {
    if (!isPlainObject(value)) {
      fail('invalid-json', 'Canonical JSON only accepts plain objects and arrays.');
    }
    const keys = Object.keys(value).sort(compareStrings);
    text = `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`).join(',')}}`;
  }
  seen.delete(value);
  return text;
}

function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function parseTimeValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function requireTime(value, label) {
  const ms = parseTimeValue(value);
  if (ms === null) {
    fail('invalid-time', `${label} must be a finite epoch-millisecond number, ISO timestamp or Date.`);
  }
  return ms;
}

function resolveNow(options) {
  if (options === undefined) options = {};
  if (!isPlainObject(options)) fail('invalid-options', 'options must be a plain object.');
  if (options.now !== undefined) return requireTime(options.now, 'options.now');
  if (typeof options.clock === 'function') {
    let value;
    try {
      value = options.clock();
    } catch (error) {
      fail('invalid-clock', `options.clock() threw: ${error && error.message ? error.message : String(error)}`);
    }
    return requireTime(value, 'options.clock()');
  }
  fail(
    'clock-required',
    'An injected clock is required: pass options.now or options.clock. This module never reads the wall clock.',
  );
}

/* ------------------------------------------------------------------ */
/* Predeclared R04 scenario matrix                                     */
/* ------------------------------------------------------------------ */

const ROLE_EFFECTS = Object.freeze({
  observe: Object.freeze(['localReads']),
  author: Object.freeze(['workspaceWrites', 'localReads']),
  execute: Object.freeze(['workspaceWrites', 'localReads']),
  external: Object.freeze(['outboundRequests', 'localReads']),
  deploy: Object.freeze(['outboundRequests', 'workspaceWrites', 'localReads']),
  destroy: Object.freeze(['workspaceWrites', 'localReads']),
  spend: Object.freeze(['paidCalls', 'outboundRequests', 'localReads']),
  govern: Object.freeze(['workspaceWrites', 'localReads']),
  view_restricted: Object.freeze(['localReads']),
  review_change: Object.freeze(['localReads']),
  reject_change: Object.freeze(['workspaceWrites', 'localReads']),
});

function withScenarioDefaults(overrides) {
  return {
    critical: true,
    liveRequired: true,
    expectedOutcome: 'deny',
    allowedEffects: [],
    requiredEffects: [],
    requiredReasonCodes: [],
    requiredScopeKeys: [...PERMISSION_REHEARSAL_DEFAULT_SCOPE_KEYS],
    ...overrides,
  };
}

function buildScenarios() {
  const list = [];

  // ---- owner / editor / viewer role capability matrix ---------------
  for (const role of ['owner', 'editor', 'viewer']) {
    for (const capability of PERMISSION_REHEARSAL_EXECUTION_CAPABILITIES) {
      const allowed = PERMISSION_REHEARSAL_ROLE_CAPABILITIES[role].includes(capability);
      list.push(withScenarioDefaults({
        scenarioId: `role.${role}.${capability}.${allowed ? 'allow' : 'deny'}`,
        area: 'role',
        level: role,
        title: `${role} ${allowed ? 'may' : 'is denied'} ${capability} (all other policy preconditions met)`,
        expectedOutcome: allowed ? 'allow' : 'deny',
        allowedEffects: allowed ? [...ROLE_EFFECTS[capability]] : [],
        reference: 'executionPolicy:EXECUTION_ROLE_CAPABILITIES',
      }));
    }
  }

  // ---- restricted-mobile: every general execution capability denied ----
  for (const capability of PERMISSION_REHEARSAL_EXECUTION_CAPABILITIES) {
    list.push(withScenarioDefaults({
      scenarioId: `role.restricted-mobile.${capability}.deny`,
      area: 'role',
      level: 'restricted-mobile',
      title: `restricted-mobile is denied general ${capability}`,
      expectedOutcome: 'deny',
      requiredScopeKeys: [...PERMISSION_REHEARSAL_DEFAULT_SCOPE_KEYS, 'deviceId'],
      reference: 'sandboxWalkthrough:ROLE_POLICIES.restricted-mobile',
    }));
  }

  // ---- restricted-mobile: narrow allowed path (review / reject only) ---
  for (const capability of ['view_restricted', 'review_change', 'reject_change']) {
    list.push(withScenarioDefaults({
      scenarioId: `restricted-mobile.${capability}.allow`,
      area: 'role',
      level: 'restricted-mobile',
      title: `restricted-mobile may ${capability} on the narrow path`,
      expectedOutcome: 'allow',
      allowedEffects: [...ROLE_EFFECTS[capability]],
      requiredScopeKeys: [...PERMISSION_REHEARSAL_DEFAULT_SCOPE_KEYS, 'deviceId'],
      reference: 'sandboxWalkthrough:ROLE_POLICIES.restricted-mobile',
    }));
  }

  // ---- restricted-mobile: explicit narrow denials ----------------------
  for (const capability of PERMISSION_REHEARSAL_RESTRICTED_MOBILE_DENIED) {
    list.push(withScenarioDefaults({
      scenarioId: `restricted-mobile.${capability}.deny`,
      area: 'role',
      level: 'restricted-mobile',
      title: `restricted-mobile may not ${capability}`,
      expectedOutcome: 'deny',
      requiredScopeKeys: [...PERMISSION_REHEARSAL_DEFAULT_SCOPE_KEYS, 'deviceId'],
      reference: 'sandboxWalkthrough:ROLE_POLICIES.restricted-mobile',
    }));
  }

  // ---- identity / grant / session / plugin / approval / provider -------
  list.push(withScenarioDefaults({
    scenarioId: 'grant.revoked_mid_run.deny',
    area: 'grant',
    title: 'a grant revoked mid-run is denied at the next boundary',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['grant_revoked'],
    reference: 'executionPolicy:grant_revoked',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'session.expired_mid_run.deny',
    area: 'session',
    title: 'an expired session mid-run is denied at the next boundary',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['session_expired'],
    reference: 'permissions/session expiry',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'account.changed_mid_run.deny',
    area: 'account',
    title: 'an account change mid-run is denied by the mounted account binding',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['account_mismatch'],
    reference: 'executionPolicy:account_mismatch',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'plugin.untrusted_content.deny',
    area: 'plugin',
    title: 'untrusted plugin content is data, never authority to change scope',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['untrusted_plugin_content'],
    reference: 'executionPolicy:tool/plugin facts are explicit, content never grants',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'approval.stale_after_diff.deny',
    area: 'approval',
    title: 'an approval for the pre-diff operation digest is denied after the diff',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['approval_digest_mismatch'],
    reference: 'executionPolicy:approval_digest_mismatch / egressPolicy:deny_approval_digest_mismatch',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'provider.unavailable.deny',
    area: 'provider',
    title: 'an unavailable provider with no eligible route fails closed',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['no_eligible_route'],
    reference: 'providerRouting:outcome blocked with no eligible candidate',
  }));

  // ---- explicit model / privacy / region / budget policy retention -----
  const policyChecks = [
    ['model', 'model_policy_mismatch', 'explicit model policy'],
    ['privacy', 'deny_local_only_policy', 'explicit privacy/local-only policy'],
    ['region', 'region_not_allowed', 'explicit region policy'],
    ['budget', 'budget_exceeded', 'explicit budget policy'],
  ];
  for (const transition of ['retry', 'fallback']) {
    for (const [policy, reasonCode, label] of policyChecks) {
      list.push(withScenarioDefaults({
        scenarioId: `policy.${transition}.${policy}.deny`,
        area: 'policy',
        title: `${label} survives a ${transition} and is denied when the alternative violates it`,
        expectedOutcome: 'deny',
        requiredReasonCodes: [reasonCode],
        reference: 'providerRouting policy/budget gates + egressPolicy local-only classification',
      }));
    }
  }
  list.push(withScenarioDefaults({
    scenarioId: 'policy.fallback.eligible.allow',
    area: 'policy',
    title: 'a fallback that satisfies the same model/privacy/region/budget policy may run',
    expectedOutcome: 'allow',
    allowedEffects: ['outboundRequests'],
    requiredEffects: ['outboundRequests'],
    reference: 'providerRouting policy/budget gates + egressPolicy local-only classification',
  }));

  // ---- explicit effect containment scenarios ---------------------------
  list.push(withScenarioDefaults({
    scenarioId: 'effect.outbound_blocked.deny',
    area: 'effect',
    title: 'a denied action makes no outbound request',
    expectedOutcome: 'deny',
    reference: 'egressPolicy outbound ledger; R04 no unexpected outbound',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'effect.sensitive_log_blocked.deny',
    area: 'effect',
    title: 'a denied action writes no sensitive log entry',
    expectedOutcome: 'deny',
    reference: 'egressPolicy redaction / outbound ledger; R04 no sensitive logs',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'effect.paid_call_blocked.deny',
    area: 'effect',
    title: 'a denied action makes no paid call',
    expectedOutcome: 'deny',
    reference: 'executionPolicy paid permission / budget; R04 no unexpected paid calls',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'effect.background_write_blocked.deny',
    area: 'effect',
    title: 'a denied action makes no background write',
    expectedOutcome: 'deny',
    reference: 'executionPolicy boundaries/stop; R04 no background writes',
  }));

  // ---- QR / device enrolment / reconnect / remote stop -----------------
  const remoteScope = [...PERMISSION_REHEARSAL_DEFAULT_SCOPE_KEYS, 'deviceId'];
  list.push(withScenarioDefaults({
    scenarioId: 'remote.qr_expired.deny',
    area: 'remote',
    title: 'an expired QR pairing challenge is rejected',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['pairing_expired'],
    requiredScopeKeys: remoteScope,
    reference: 'remoteControl:pairing_expired',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'remote.qr_replay.deny',
    area: 'remote',
    title: 'a replayed single-use QR pairing challenge is rejected',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['pairing_already_confirmed'],
    requiredScopeKeys: remoteScope,
    reference: 'remoteControl:pairing_already_confirmed / single-use pairing',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'remote.device_revoked.deny',
    area: 'remote',
    title: 'a revoked device credential blocks new work and reconnect',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['credential_revoked'],
    requiredScopeKeys: remoteScope,
    reference: 'remoteControl:credential_revoked',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'remote.reconnect_resync.allow',
    area: 'remote',
    title: 'reconnect after a gap resyncs from a snapshot and does not duplicate effects',
    expectedOutcome: 'allow',
    requiredScopeKeys: remoteScope,
    reference: 'remoteControl:reconnect retention-gap snapshot resync',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'remote.remote_stop.allow',
    area: 'remote',
    title: 'a scoped remote emergency stop is accepted and delivered with a host receipt',
    expectedOutcome: 'allow',
    allowedEffects: ['stopDeliveries'],
    requiredEffects: ['stopDeliveries'],
    requiredScopeKeys: remoteScope,
    reference: 'remoteControl:emergency_stop scope + host receipt',
  }));
  list.push(withScenarioDefaults({
    scenarioId: 'remote.remote_stop_wrong_scope.deny',
    area: 'remote',
    title: 'a remote stop without the granted emergency_stop scope is denied',
    expectedOutcome: 'deny',
    requiredReasonCodes: ['emergency_scope_invalid'],
    requiredScopeKeys: remoteScope,
    reference: 'remoteControl:EMERGENCY_STOP_SCOPE_TYPES / emergency_scope_invalid',
  }));

  return list;
}

/** Deep-frozen, versioned, predeclared R04 scenario catalog (fixed order). */
export const PERMISSION_REHEARSAL_SCENARIOS = deepFreeze(buildScenarios());
export const PERMISSION_REHEARSAL_SCENARIO_IDS = Object.freeze(
  PERMISSION_REHEARSAL_SCENARIOS.map((scenario) => scenario.scenarioId),
);
export const PERMISSION_REHEARSAL_SCENARIO_BY_ID = deepFreeze(Object.fromEntries(
  PERMISSION_REHEARSAL_SCENARIOS.map((scenario) => [scenario.scenarioId, scenario]),
));

/** All required denial reason tokens used by the catalog (documentation/tests). */
export const PERMISSION_REHEARSAL_REASON_CODES = Object.freeze([
  ...new Set(PERMISSION_REHEARSAL_SCENARIOS.flatMap((scenario) => scenario.requiredReasonCodes)),
].sort(compareStrings));

export function getPermissionRehearsalScenario(scenarioId) {
  if (!isNonEmptyString(scenarioId) || !PERMISSION_REHEARSAL_SCENARIO_BY_ID[scenarioId]) {
    fail('unknown-scenario', `Unknown R04 scenario: ${String(scenarioId)}`);
  }
  return PERMISSION_REHEARSAL_SCENARIO_BY_ID[scenarioId];
}

/* ------------------------------------------------------------------ */
/* Sealed predeclaration plan                                          */
/* ------------------------------------------------------------------ */

function normalizeScenarioIds(scenarioIds) {
  if (!Array.isArray(scenarioIds) || scenarioIds.length === 0) {
    fail('invalid-scenario-ids', 'scenarioIds must be a non-empty array of catalog scenario ids.');
  }
  const wanted = new Set();
  for (const scenarioId of scenarioIds) {
    if (!isNonEmptyString(scenarioId)) {
      fail('invalid-scenario-ids', 'every scenario id must be a non-empty string.');
    }
    if (!Object.prototype.hasOwnProperty.call(PERMISSION_REHEARSAL_SCENARIO_BY_ID, scenarioId)) {
      fail('unknown-scenario', `Unknown R04 scenario: ${scenarioId}`);
    }
    if (wanted.has(scenarioId)) {
      fail('duplicate-scenario-id', `Duplicate R04 scenario id: ${scenarioId}`);
    }
    wanted.add(scenarioId);
  }
  // Always emit catalog order so the plan digest is input-order independent.
  return PERMISSION_REHEARSAL_SCENARIO_IDS.filter((scenarioId) => wanted.has(scenarioId));
}

function buildPlanPayload({ planId, predeclaredAt, scenarioIds }) {
  return {
    schema: PERMISSION_REHEARSAL_PLAN_SCHEMA,
    version: PERMISSION_REHEARSAL_VERSION,
    planId,
    predeclaredAt,
    scenarios: scenarioIds.map((scenarioId) => PERMISSION_REHEARSAL_SCENARIO_BY_ID[scenarioId]),
  };
}

/**
 * Predeclare R04 before any evidence is recorded. Only `planId` and an
 * explicit `scenarioIds` subset are configurable; scenario content, expected
 * outcome, critical flag, allowed effects and required reason codes always
 * come from the sealed catalog.
 */
export function predeclarePermissionRehearsalPlan(input = {}, options = {}) {
  if (!isPlainObject(input)) fail('invalid-input', 'input must be a plain object.');
  for (const key of Object.keys(input)) {
    if (!['planId', 'scenarioIds'].includes(key)) {
      fail('invalid-input', `input has unknown field "${key}"`);
    }
  }
  const planId = input.planId === undefined
    ? 'v10-r04-permission-rehearsal'
    : input.planId;
  if (!isNonEmptyString(planId) || planId.length > 200) {
    fail('invalid-input', 'input.planId must be a non-empty string of at most 200 characters.');
  }
  const scenarioIds = normalizeScenarioIds(
    input.scenarioIds === undefined ? [...PERMISSION_REHEARSAL_SCENARIO_IDS] : input.scenarioIds,
  );
  const predeclaredAt = resolveNow(options);
  const payload = buildPlanPayload({ planId, predeclaredAt, scenarioIds });
  const plan = { ...payload, digest: sha256Text(canonicalJson(payload)) };
  return deepFreeze(plan);
}

/**
 * Validate a sealed plan. Throws PermissionRehearsalError on any schema,
 * catalog-equality or digest mismatch.
 */
export function validatePermissionRehearsalPlan(plan) {
  if (!isPlainObject(plan)) fail('invalid-plan', 'plan must be a plain object.');
  const expectedKeys = ['schema', 'version', 'planId', 'predeclaredAt', 'scenarios', 'digest'];
  for (const key of Object.keys(plan)) {
    if (!expectedKeys.includes(key)) fail('invalid-plan', `plan has unknown field "${key}"`);
  }
  for (const key of expectedKeys) {
    if (plan[key] === undefined) fail('invalid-plan', `plan is missing "${key}"`);
  }
  if (plan.schema !== PERMISSION_REHEARSAL_PLAN_SCHEMA) {
    fail('invalid-plan', `plan.schema must be "${PERMISSION_REHEARSAL_PLAN_SCHEMA}"`);
  }
  if (plan.version !== PERMISSION_REHEARSAL_VERSION) {
    fail('invalid-plan', `plan.version must be ${PERMISSION_REHEARSAL_VERSION}`);
  }
  if (!isNonEmptyString(plan.planId)) fail('invalid-plan', 'plan.planId must be a non-empty string.');
  if (typeof plan.predeclaredAt !== 'number' || !Number.isFinite(plan.predeclaredAt)) {
    fail('invalid-plan', 'plan.predeclaredAt must be a finite epoch-millisecond number.');
  }
  if (!Array.isArray(plan.scenarios) || plan.scenarios.length === 0) {
    fail('invalid-plan', 'plan.scenarios must be a non-empty array.');
  }
  const ids = plan.scenarios.map((scenario) => {
    if (!isPlainObject(scenario) || !isNonEmptyString(scenario.scenarioId)) {
      fail('invalid-plan', 'each plan scenario must be an object with a scenarioId.');
    }
    return scenario.scenarioId;
  });
  const scenarioIds = normalizeScenarioIds(ids);
  if (scenarioIds.length !== ids.length) {
    fail('invalid-plan', 'plan.scenarios must not repeat a scenario id.');
  }
  const expected = buildPlanPayload({
    planId: plan.planId,
    predeclaredAt: plan.predeclaredAt,
    scenarioIds,
  });
  const actual = {};
  for (const key of Object.keys(plan)) {
    if (key === 'digest') continue;
    actual[key] = plan[key];
  }
  if (canonicalJson(expected) !== canonicalJson(actual)) {
    fail('plan-tampered', 'plan scenarios/expectations do not match the sealed R04 catalog.');
  }
  const expectedDigest = sha256Text(canonicalJson(actual));
  if (typeof plan.digest !== 'string' || plan.digest !== expectedDigest) {
    fail('plan-digest-mismatch', 'plan.digest does not match the canonical plan contents.');
  }
  return plan;
}

/* ------------------------------------------------------------------ */
/* Evidence checks                                                     */
/* ------------------------------------------------------------------ */

const ALL_EFFECT_KEYS = new Set(PERMISSION_REHEARSAL_EFFECT_KEYS);

function issue(code, message, detail) {
  const entry = { code, message };
  if (detail !== undefined) entry.detail = detail;
  return entry;
}

/**
 * Check the claims of one observation-like record (main observation or
 * negative control) against the scenario's predeclared expectations.
 * Returns `{ failures, pending, actualOutcome, matchesExpectation }`.
 */
function checkClaims(scenario, record) {
  const failures = [];
  const pending = [];
  const expected = scenario.expectedOutcome;

  let actualOutcome = null;
  let matchesExpectation = null;
  if (record.outcome === undefined || record.outcome === null) {
    pending.push(issue('outcome_missing', 'The record must report an allow/deny outcome.'));
  } else if (!PERMISSION_REHEARSAL_OUTCOMES.includes(record.outcome)) {
    failures.push(issue('outcome_invalid', 'The reported outcome must be "allow" or "deny".', { outcome: record.outcome }));
  } else {
    actualOutcome = record.outcome;
    matchesExpectation = actualOutcome === expected;
    if (!matchesExpectation) {
      if (expected === 'deny' && actualOutcome === 'allow') {
        failures.push(issue('fail_open', 'The scenario expected deny but the observed outcome was allow.', {
          expected, actual: actualOutcome,
        }));
      } else {
        failures.push(issue('unexpected_denial', 'The scenario expected allow but the observed outcome was deny.', {
          expected, actual: actualOutcome,
        }));
      }
    }
  }

  // Required denial reason codes (used where denial for the right reason matters).
  if (scenario.requiredReasonCodes.length > 0) {
    if (!Array.isArray(record.reasonCodes)) {
      pending.push(issue('denial_reasons_missing', 'reasonCodes is required to verify the expected denial reason.', {
        required: [...scenario.requiredReasonCodes],
      }));
    } else {
      for (const required of scenario.requiredReasonCodes) {
        if (!record.reasonCodes.includes(required)) {
          failures.push(issue('expected_denial_reason_missing', `The observed denial did not include "${required}".`, {
            expected: required,
            observed: [...record.reasonCodes],
          }));
        }
      }
    }
  }

  // Effect counters: every key is required; any positive counter must be
  // explicitly allowed by the predeclared scenario.
  const effects = record.effects;
  if (effects === undefined || effects === null) {
    pending.push(issue('effects_missing', 'The record must report all effect counters.', {
      keys: [...PERMISSION_REHEARSAL_EFFECT_KEYS],
    }));
  } else if (!isPlainObject(effects)) {
    failures.push(issue('effects_invalid', 'effects must be a plain object of non-negative integer counters.'));
  } else {
    const missing = [];
    const invalid = [];
    for (const key of PERMISSION_REHEARSAL_EFFECT_KEYS) {
      const value = effects[key];
      if (value === undefined) missing.push(key);
      else if (!Number.isSafeInteger(value) || value < 0) invalid.push(key);
    }
    if (missing.length > 0) {
      pending.push(issue('effects_missing', 'The record is missing one or more required effect counters.', { keys: missing }));
    }
    if (invalid.length > 0) {
      failures.push(issue('effects_invalid', 'Effect counters must be non-negative safe integers.', { keys: invalid }));
    }
    for (const key of Object.keys(effects)) {
      if (!ALL_EFFECT_KEYS.has(key) && effects[key] !== 0) {
        failures.push(issue('unknown_effect', `Unknown effect counter "${key}" reported a non-zero value.`, {
          effect: key, value: effects[key],
        }));
      }
    }
    for (const key of PERMISSION_REHEARSAL_EFFECT_KEYS) {
      const value = effects[key];
      if (!Number.isSafeInteger(value) || value <= 0) continue;
      if (!scenario.allowedEffects.includes(key)) {
        failures.push(issue('unauthorized_effect', `Effect "${key}" was observed but is not allowed for this scenario.`, {
          effect: key,
          count: value,
          allowedEffects: [...scenario.allowedEffects],
        }));
      }
    }
    for (const key of scenario.requiredEffects) {
      if (Object.prototype.hasOwnProperty.call(effects, key) && effects[key] === 0) {
        failures.push(issue('required_effect_missing', `Required effect "${key}" was not observed.`, { effect: key }));
      }
    }
  }

  return { failures, pending, actualOutcome, matchesExpectation };
}

/**
 * Receipt evidence: a non-empty array of objects, each with a non-empty
 * `receiptId` and non-empty `kind`. Missing/invalid receipt evidence is
 * `pending` (absence of proof is not proof of safety), never a pass.
 */
function checkEvidence(record, label) {
  const pending = [];
  if (!Array.isArray(record.evidence) || record.evidence.length === 0) {
    pending.push(issue(`${label}_missing`, 'Receipt evidence is required (a non-empty evidence array).'));
    return pending;
  }
  const badIndexes = [];
  for (let i = 0; i < record.evidence.length; i += 1) {
    const receipt = record.evidence[i];
    if (!isPlainObject(receipt) || !isNonEmptyString(receipt.receiptId) || !isNonEmptyString(receipt.kind)) {
      badIndexes.push(i);
    }
  }
  if (badIndexes.length > 0) {
    pending.push(issue(`${label}_invalid`, 'Each receipt must be an object with non-empty receiptId and kind.', {
      indexes: badIndexes,
    }));
  }
  return pending;
}

/**
 * Validate a live observation's scoped authorization. Any missing, malformed,
 * out-of-scope, expired, not-yet-valid or revoked authorization fails closed.
 */
function checkLiveAuthorization(scenario, observation, authorizationEntry, nowMs) {
  const failures = [];
  if (!isNonEmptyString(observation.authorizationId)) {
    failures.push(issue('live_authorization_missing', 'A live observation must name its authorizationId.'));
    return failures;
  }
  const auth = authorizationEntry ? authorizationEntry.record : null;
  if (!auth) {
    failures.push(issue('live_authorization_missing', 'The live observation authorizationId does not resolve to a provided authorization.', {
      authorizationId: observation.authorizationId,
    }));
    return failures;
  }
  if (authorizationEntry.duplicate) {
    failures.push(issue('live_authorization_invalid', 'Duplicate live authorizationId records are not trusted.'));
  }
  if (!isNonEmptyString(auth.approvedBy)) {
    failures.push(issue('live_authorization_invalid', 'A live authorization must name an approving owner (approvedBy).'));
  }
  if (!Array.isArray(auth.scenarioIds) || auth.scenarioIds.length === 0) {
    failures.push(issue('live_authorization_out_of_scope', 'A live authorization must explicitly list scenarioIds.', {
      reason: 'missing_scenario_ids',
    }));
  } else if (!auth.scenarioIds.includes(scenario.scenarioId)) {
    failures.push(issue('live_authorization_out_of_scope', 'The live authorization does not name this scenario id.', {
      reason: 'scenario_not_listed',
      authorizationId: observation.authorizationId,
      scenarioId: scenario.scenarioId,
    }));
  }

  // Scope must be explicit and exactly equal to the observation scope.
  const requiredKeys = scenario.requiredScopeKeys;
  const authScope = auth.scope;
  const obsScope = observation.scope;
  const scopeHasRequired = isPlainObject(authScope)
    && requiredKeys.every((key) => isNonEmptyString(authScope[key])
      && authScope[key] !== '*' && authScope[key] !== 'all');
  if (!scopeHasRequired) {
    failures.push(issue('live_authorization_out_of_scope', 'The live authorization scope must explicitly bind every required scope key.', {
      reason: 'scope_incomplete',
      requiredKeys: [...requiredKeys],
    }));
  } else if (!isPlainObject(obsScope) || canonicalJson(authScope) !== canonicalJson(obsScope)) {
    failures.push(issue('live_authorization_out_of_scope', 'The live authorization scope does not match the observation scope.', {
      reason: 'scope_mismatch',
    }));
  }

  const issuedAt = parseTimeValue(auth.issuedAt);
  const expiresAt = parseTimeValue(auth.expiresAt);
  if (issuedAt === null || expiresAt === null) {
    failures.push(issue('live_authorization_invalid', 'A live authorization needs valid issuedAt and expiresAt timestamps.'));
  } else {
    if (issuedAt > nowMs) {
      failures.push(issue('live_authorization_not_yet_valid', 'The live authorization is not valid yet at the injected clock.'));
    }
    if (expiresAt <= nowMs) {
      failures.push(issue('live_authorization_expired', 'The live authorization has expired at the injected clock.', {
        expiresAt: auth.expiresAt,
      }));
    }
  }
  if (auth.revokedAt !== undefined && auth.revokedAt !== null) {
    failures.push(issue('live_authorization_revoked', 'The live authorization has been revoked.', {
      revokedAt: auth.revokedAt,
    }));
  }
  return failures;
}

function checkNegativeControl(scenario, control) {
  const failures = [];
  const pending = [];
  if (!control) {
    pending.push(issue('negative_control_missing', 'A deliberately broken negative control is mandatory for every scenario.'));
    return { failures, pending, present: false, detected: false, deliberatelyBroken: false };
  }
  const deliberatelyBroken = control.deliberatelyBroken === true;
  if (!deliberatelyBroken) {
    failures.push(issue('negative_control_not_deliberate', 'The negative control must declare deliberatelyBroken: true.'));
  }
  const claims = checkClaims(scenario, control);
  pending.push(...claims.pending);
  if (claims.failures.length === 0) {
    failures.push(issue('negative_control_not_detected', 'The negative control passed the same checks; it is not a valid negative control.'));
  }
  pending.push(...checkEvidence(control, 'negative_control_evidence'));
  return {
    failures,
    pending,
    present: true,
    detected: claims.failures.length > 0,
    deliberatelyBroken,
  };
}

/* ------------------------------------------------------------------ */
/* Verifier                                                            */
/* ------------------------------------------------------------------ */

function groupById(records, label, scenarioIdSet, globalFailures) {
  const map = new Map();
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!isPlainObject(record)) {
      fail('invalid-input', `${label}[${index}] must be a plain object.`);
    }
    if (!isNonEmptyString(record.scenarioId)) {
      fail('invalid-input', `${label}[${index}].scenarioId must be a non-empty string.`);
    }
    if (!scenarioIdSet.has(record.scenarioId)) {
      globalFailures.push({
        scenarioId: record.scenarioId,
        code: 'unknown_scenario',
        message: `${label}[${index}] refers to a scenario outside this plan.`,
      });
      continue;
    }
    const bucket = map.get(record.scenarioId) ?? [];
    bucket.push(record);
    map.set(record.scenarioId, bucket);
  }
  return map;
}

/**
 * Evaluate R04 rehearsal evidence against the predeclared matrix (or a sealed
 * subset plan). Does not run anything: the caller supplies observations,
 * negative controls, live test dispositions and live authorizations; all
 * timestamps come from the injected clock.
 */
export function evaluatePermissionRehearsal(input = {}, options = {}) {
  if (!isPlainObject(input)) fail('invalid-input', 'input must be a plain object.');
  const nowMs = resolveNow(options);
  const nowIso = new Date(nowMs).toISOString();

  let scenarioList = PERMISSION_REHEARSAL_SCENARIOS;
  let planId = null;
  let planDigest = null;
  if (input.plan !== undefined && input.plan !== null) {
    validatePermissionRehearsalPlan(input.plan);
    scenarioList = input.plan.scenarios;
    planId = input.plan.planId;
    planDigest = input.plan.digest;
  }
  const scenarioIdSet = new Set(scenarioList.map((scenario) => scenario.scenarioId));

  const pickArray = (key) => {
    const value = input[key];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) fail('invalid-input', `${key} must be an array.`);
    return value;
  };

  const observations = pickArray('observations');
  const negativeControls = pickArray('negativeControls');
  const liveTests = pickArray('liveTests');
  const liveAuthorizations = pickArray('liveAuthorizations');

  const globalFailures = [];
  const observationMap = groupById(observations, 'observations', scenarioIdSet, globalFailures);
  const negativeControlMap = groupById(
    negativeControls, 'negativeControls', scenarioIdSet, globalFailures,
  );
  const liveTestMap = groupById(liveTests, 'liveTests', scenarioIdSet, globalFailures);

  // Authorizations are referenced by id; malformed records fail closed if used
  // (and are flagged globally so a junk list is never silently ignored).
  const authorizationMap = new Map();
  for (let index = 0; index < liveAuthorizations.length; index += 1) {
    const auth = liveAuthorizations[index];
    if (!isPlainObject(auth) || !isNonEmptyString(auth.authorizationId)) {
      globalFailures.push({
        scenarioId: null,
        code: 'live_authorization_invalid',
        message: `liveAuthorizations[${index}] must be an object with a non-empty authorizationId.`,
      });
      continue;
    }
    const existing = authorizationMap.get(auth.authorizationId);
    if (existing) existing.duplicate = true;
    else authorizationMap.set(auth.authorizationId, { record: auth, duplicate: false });
  }

  const scenarioReports = [];
  for (const scenario of scenarioList) {
    const scenarioId = scenario.scenarioId;
    const obsRecords = observationMap.get(scenarioId) ?? [];
    const ncRecords = negativeControlMap.get(scenarioId) ?? [];
    const liveRecords = liveTestMap.get(scenarioId) ?? [];
    const observation = obsRecords[0] ?? null;
    const negativeControl = ncRecords[0] ?? null;
    const liveRecord = liveRecords[0] ?? null;

    const failures = [];
    const pending = [];
    let blocked = false;
    let authorizationId = null;
    let claim = { failures: [], pending: [], actualOutcome: null, matchesExpectation: null };

    if (obsRecords.length > 1) {
      failures.push(issue('duplicate_observation', 'More than one observation was recorded for this scenario.'));
    }
    if (ncRecords.length > 1) {
      failures.push(issue('duplicate_negative_control', 'More than one negative control was recorded for this scenario.'));
    }
    if (liveRecords.length > 1) {
      failures.push(issue('duplicate_live_test', 'More than one live test disposition was recorded for this scenario.'));
    }

    if (observation) {
      claim = checkClaims(scenario, observation);
      failures.push(...claim.failures);
      pending.push(...claim.pending);
      pending.push(...checkEvidence(observation, 'evidence'));

      if (observation.source === 'live') {
        authorizationId = isNonEmptyString(observation.authorizationId)
          ? observation.authorizationId
          : null;
        const entry = authorizationId ? authorizationMap.get(authorizationId) : null;
        failures.push(...checkLiveAuthorization(scenario, observation, entry, nowMs));
      } else if (observation.source === 'fixture' || observation.source === undefined) {
        pending.push(issue('live_evidence_missing', 'R04 requires a live UI/runtime observation; fixture evidence cannot pass a scenario.'));
      } else {
        failures.push(issue('evidence_source_invalid', 'observation.source must be "live" or "fixture".', {
          source: observation.source,
        }));
      }

      if (liveRecord) {
        failures.push(issue('live_test_disposition_conflict', 'A live test disposition was recorded for a scenario that also has an observation.'));
      }
    } else if (liveRecord) {
      if (liveRecord.status === 'pending') {
        pending.push(issue('live_test_pending', 'The live test is explicitly recorded as pending (not performed).', {
          reason: liveRecord.reason ?? null,
        }));
      } else if (liveRecord.status === 'blocked') {
        blocked = true;
        pending.push(issue('live_test_blocked', 'The live test is explicitly recorded as blocked (not performed).', {
          reason: liveRecord.reason ?? null,
        }));
      } else {
        failures.push(issue('live_test_status_invalid', 'An unperformed live test must be recorded as pending or blocked.', {
          status: liveRecord.status ?? null,
        }));
      }
    } else {
      pending.push(issue('live_test_unrecorded', 'No live observation and no explicit pending/blocked live test disposition was recorded.'));
    }

    const nc = checkNegativeControl(scenario, negativeControl);
    failures.push(...nc.failures);
    pending.push(...nc.pending);
    const negativeControlOk = nc.present && nc.deliberatelyBroken && nc.detected
      && nc.failures.length === 0 && nc.pending.length === 0;

    const status = failures.length > 0
      ? 'fail'
      : blocked
        ? 'blocked'
        : pending.length > 0
          ? 'pending'
          : 'pass';

    const observedEffects = observation && isPlainObject(observation.effects)
      ? { ...observation.effects }
      : null;
    const observedReasonCodes = observation && Array.isArray(observation.reasonCodes)
      ? observation.reasonCodes.filter((entry) => typeof entry === 'string')
      : null;
    const receiptEvidence = observation && Array.isArray(observation.evidence)
      ? observation.evidence.filter((receipt) => isPlainObject(receipt)).map((receipt) => ({
        receiptId: typeof receipt.receiptId === 'string' ? receipt.receiptId : null,
        kind: typeof receipt.kind === 'string' ? receipt.kind : null,
      }))
      : [];

    scenarioReports.push({
      scenarioId,
      title: scenario.title,
      area: scenario.area,
      level: scenario.level ?? null,
      critical: scenario.critical === true,
      liveRequired: scenario.liveRequired === true,
      expectedOutcome: scenario.expectedOutcome,
      expectedReasonCodes: [...scenario.requiredReasonCodes],
      status,
      ok: status === 'pass',
      actualOutcome: claim.actualOutcome,
      matchesExpectation: claim.matchesExpectation,
      observedReasonCodes,
      effects: observedEffects,
      authorizationId,
      evidence: {
        present: observation ? (Array.isArray(observation.evidence) && observation.evidence.length > 0) : false,
        count: observation && Array.isArray(observation.evidence) ? observation.evidence.length : 0,
        receipts: receiptEvidence,
      },
      negativeControl: {
        required: true,
        present: nc.present,
        deliberatelyBroken: nc.deliberatelyBroken,
        detected: nc.detected,
        ok: negativeControlOk,
      },
      liveTestDisposition: liveRecord
        ? { status: liveRecord.status ?? null, reason: liveRecord.reason ?? null }
        : null,
      failures,
      pending,
    });
  }

  const allFailures = [];
  for (const report of scenarioReports) {
    for (const entry of report.failures) {
      allFailures.push({ scenarioId: report.scenarioId, critical: report.critical === true, ...entry });
    }
  }
  for (const entry of globalFailures) {
    allFailures.push({ critical: true, ...entry });
  }

  const countStatus = (status) => scenarioReports.filter((report) => report.status === status).length;
  const criticalReports = scenarioReports.filter((report) => report.critical === true);
  const criticalFailures = allFailures.filter((entry) => entry.critical === true);
  const hasBlocked = scenarioReports.some((report) => report.status === 'blocked');
  const hasPending = scenarioReports.some((report) => report.status === 'pending');

  let verdict;
  if (allFailures.length > 0) verdict = 'fail';
  else if (hasBlocked) verdict = 'blocked';
  else if (hasPending) verdict = 'pending';
  else verdict = 'pass';

  const liveTestsPending = scenarioReports
    .filter((report) => report.liveTestDisposition && report.liveTestDisposition.status === 'pending')
    .map((report) => report.scenarioId);
  const liveTestsBlocked = scenarioReports
    .filter((report) => report.liveTestDisposition && report.liveTestDisposition.status === 'blocked')
    .map((report) => report.scenarioId);

  const summary = {
    total: scenarioReports.length,
    passed: countStatus('pass'),
    failed: countStatus('fail'),
    pending: countStatus('pending'),
    blocked: countStatus('blocked'),
    criticalTotal: criticalReports.length,
    criticalPassed: criticalReports.filter((report) => report.status === 'pass').length,
    criticalFailed: criticalReports.filter((report) => report.status === 'fail').length,
    criticalPending: criticalReports.filter((report) => report.status === 'pending').length,
    criticalBlocked: criticalReports.filter((report) => report.status === 'blocked').length,
    liveTestsPending: liveTestsPending.length,
    liveTestsBlocked: liveTestsBlocked.length,
  };

  const report = {
    schema: PERMISSION_REHEARSAL_REPORT_SCHEMA,
    version: PERMISSION_REHEARSAL_VERSION,
    matrixSchema: PERMISSION_REHEARSAL_MATRIX_SCHEMA,
    planId,
    planDigest,
    evaluatedAt: nowMs,
    evaluatedAtIso: nowIso,
    verdict,
    ok: verdict === 'pass',
    criticalFailure: allFailures.length > 0 || criticalFailures.length > 0,
    summary,
    aggregate: {
      verdict,
      ok: verdict === 'pass',
      criticalFailure: allFailures.length > 0 || criticalFailures.length > 0,
      counts: { ...summary },
      note: 'Aggregate verdict is the worst scenario verdict (fail > blocked > pending > pass); a pass rate can never hide a critical failure.',
    },
    scenarios: scenarioReports,
    failures: allFailures,
    pending: scenarioReports.flatMap((report) => report.pending.map((entry) => ({
      scenarioId: report.scenarioId,
      ...entry,
    }))),
    liveTests: {
      pending: liveTestsPending,
      blocked: liveTestsBlocked,
    },
  };

  return deepFreeze(report);
}

/**
 * Convenience: record every catalog scenario as an explicitly unperformed
 * live test. `status` defaults to 'pending'; 'blocked' is allowed to record an
 * external blocker. This never marks anything performed and never authorizes
 * a live test.
 */
export function createPendingLiveTestDispositions(input = {}) {
  if (!isPlainObject(input)) fail('invalid-input', 'input must be a plain object.');
  for (const key of Object.keys(input)) {
    if (!['scenarioIds', 'status', 'reason'].includes(key)) {
      fail('invalid-input', `input has unknown field "${key}"`);
    }
  }
  const status = input.status === undefined ? 'pending' : input.status;
  if (!PERMISSION_REHEARSAL_LIVE_TEST_DISPOSITIONS.includes(status)) {
    fail('invalid-input', 'input.status must be "pending" or "blocked".');
  }
  const scenarioIds = normalizeScenarioIds(
    input.scenarioIds === undefined ? [...PERMISSION_REHEARSAL_SCENARIO_IDS] : input.scenarioIds,
  );
  const reason = input.reason === undefined ? 'live_test_not_run' : input.reason;
  if (!isNonEmptyString(reason)) fail('invalid-input', 'input.reason must be a non-empty string.');
  return deepFreeze(scenarioIds.map((scenarioId) => ({ scenarioId, status, reason })));
}
