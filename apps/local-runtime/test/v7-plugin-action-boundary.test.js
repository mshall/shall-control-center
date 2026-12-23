// V7.1 P0-11 / SW-418 — runtime composition helper for plugin actions.
//
// Fakes only: no server, no app.js, no database, no network. The injected
// authorize / attemptRemote / invoke functions are spies with the same
// result shapes the existing v7SinkGate and boundary.attemptRemote produce.
// The suite proves every classification branch, every denial/failure path
// (zero invoke), the single remote final-egress call, secret-free digests and
// deterministic operation ids.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  classifyPluginAction,
  PLUGIN_EGRESS_CHANNEL,
} from '../../../packages/shall-product/src/pluginEgressClassification.js';
import {
  executePluginActionBoundary,
  PLUGIN_ACTION_BOUNDARY_SCHEMA,
  PLUGIN_ACTION_BOUNDARY_KIND,
  PLUGIN_ACTION_BOUNDARY_ROUTE,
  PLUGIN_ACTION_POLICY_CLASSIFICATION,
  PLUGIN_ACTION_EGRESS_CHANNEL,
  PLUGIN_ACTION_EGRESS_SOURCE_KIND,
  PLUGIN_ACTION_EGRESS_SOURCE_TYPE,
  PLUGIN_ACTION_BOUNDARY_CODES,
} from '../src/pluginActionBoundary.js';

const CODES = PLUGIN_ACTION_BOUNDARY_CODES;
const HERE = dirname(fileURLToPath(import.meta.url));
const REMOTE_SECRET = 'REMOTE-SECRET-VALUE';
const REMOTE_PARAMS = Object.freeze({
  url: `https://api.example.test/items/42?page=2&token=${REMOTE_SECRET}`,
  timeoutMs: 5000,
});

/**
 * The exact boundarySinks.gate operation id derivation for kind plugin_action:
 *   rowId = sink_<kind[0..20]>_<sha256(kind + '\n' + operationKey)[0..24]>
 *   operationId = prompt-run:<rowId>
 */
function boundaryOperationId(operationKey) {
  const digest = createHash('sha256')
    .update(`${PLUGIN_ACTION_BOUNDARY_KIND}\n${operationKey}`, 'utf8')
    .digest('hex')
    .slice(0, 24);
  return `prompt-run:sink_${PLUGIN_ACTION_BOUNDARY_KIND.slice(0, 20)}_${digest}`;
}

/** An allowed boundarySinks.gate-shaped result echoing the requested destination. */
function allowedGate(input, overrides = {}) {
  const operationId = boundaryOperationId(input.operationKey);
  return {
    schema: 'shall.executionBoundary.sink.v1',
    enforced: true,
    allowed: true,
    decision: 'allow',
    code: 'allow',
    kind: input.kind,
    boundary: 'api',
    operationId,
    operationRevision: 1,
    operationDigest: 'sha256:boundary-operation-digest',
    action: 'execute',
    category: 'execute',
    classification: input.classification,
    destination: input.destination,
    reasons: [],
    obligations: [],
    cost: { basis: 'included', amountMinor: 0, ceilingMinor: null },
    claims: null,
    operation: {
      action: 'execute', workspaceId: null, projectId: null,
      operationId, revision: 1, details: input.details,
    },
    egress: null,
    ...overrides,
  };
}

function egressAllow(destination, overrides = {}) {
  return {
    allowed: true,
    enforced: true,
    decision: {
      decision: 'allow',
      code: 'allow',
      operationDigest: 'sha256:egress-operation-digest',
      classification: 'internal',
      destination,
      channel: PLUGIN_ACTION_EGRESS_CHANNEL,
    },
    entry: { seq: 7 },
    ...overrides,
  };
}

test('the helper exports its boundary contract and imports no runtime wiring', () => {
  assert.equal(PLUGIN_ACTION_BOUNDARY_SCHEMA, 'shall.pluginActionBoundary.v1');
  assert.equal(PLUGIN_ACTION_BOUNDARY_KIND, 'plugin_action');
  assert.equal(PLUGIN_ACTION_BOUNDARY_ROUTE, 'POST /api/v1/plugins/:id/action');
  assert.equal(PLUGIN_ACTION_POLICY_CLASSIFICATION, 'confidential');
  assert.equal(PLUGIN_ACTION_EGRESS_CHANNEL, 'tool_call');
  assert.equal(PLUGIN_ACTION_EGRESS_CHANNEL, PLUGIN_EGRESS_CHANNEL);
  assert.equal(PLUGIN_ACTION_EGRESS_SOURCE_KIND, 'telemetry');
  assert.equal(PLUGIN_ACTION_EGRESS_SOURCE_TYPE, 'system');
  assert.equal(typeof executePluginActionBoundary, 'function');
  assert.ok(Object.values(CODES).every((code) => code.startsWith('plugin_action_boundary/')));

  const source = readFileSync(join(HERE, '../src/pluginActionBoundary.js'), 'utf8');
  const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['../../../packages/shall-product/src/pluginEgressClassification.js'],
    'the helper imports only the pure classifier; gate/egress/effect are injected');
  assert.equal(/from\s+['"](?:\.\/app\.js|\.\/boundarySinks\.js|hono|node:)/.test(source), false);
});

test('local read_only: gate carries the local destination, no final egress, invoke exactly once', async () => {
  const params = { token: 'local-read-secret-value' };
  const before = structuredClone(params);
  const calls = [];
  let gateInput = null;
  let gateResult = null;
  let remoteCalls = 0;

  const outcome = await executePluginActionBoundary({
    pluginId: 'git',
    actionId: 'status',
    params,
    authorize: async (input) => {
      calls.push('authorize');
      gateInput = input;
      gateResult = allowedGate(input);
      return gateResult;
    },
    attemptRemote: async () => {
      remoteCalls += 1;
      calls.push('attemptRemote');
      return { allowed: true };
    },
    invoke: async () => {
      calls.push('invoke');
      return { ok: true, result: { clean: true } };
    },
  });

  const expected = classifyPluginAction({ pluginId: 'git', actionId: 'status', params });
  assert.equal(expected.classification, 'local');
  assert.equal(expected.effect, 'read_only');
  assert.equal(expected.requiresPolicySideEffect, false);

  assert.deepEqual(calls, ['authorize', 'invoke']);
  assert.equal(remoteCalls, 0, 'a local read-only action never reaches final egress');
  assert.deepEqual(params, before, 'the caller params object is never mutated');

  // v7SinkGate-like gate input: existing kind/classification, local destination.
  assert.equal(gateInput.kind, PLUGIN_ACTION_BOUNDARY_KIND);
  assert.equal(gateInput.operationKey, expected.operationId);
  assert.equal(gateInput.classification, 'confidential');
  assert.deepEqual(gateInput.destination, expected.destination);
  assert.equal(gateInput.destination.id, 'local:plugin');
  assert.equal(gateInput.destination.locality, 'local');
  assert.equal(gateInput.remote, false);
  assert.equal(gateInput.effect, 'read_only');
  assert.equal(gateInput.requiresPolicySideEffect, false);
  assert.equal(gateInput.channel, undefined);

  // Details are content-free: ids, flags and the classifier's redacted digest.
  assert.equal(gateInput.details.version, 2);
  assert.equal(gateInput.details.route, PLUGIN_ACTION_BOUNDARY_ROUTE);
  assert.equal(gateInput.details.pluginId, 'git');
  assert.equal(gateInput.details.actionId, 'status');
  assert.equal(gateInput.details.pluginEgress.schema, expected.schema);
  assert.equal(gateInput.details.pluginEgress.classification, 'local');
  assert.equal(gateInput.details.pluginEgress.effect, 'read_only');
  assert.equal(gateInput.details.pluginEgress.code, 'allow_local_read');
  assert.equal(gateInput.details.pluginEgress.operationDigest, expected.operationDigest);
  assert.equal(gateInput.details.pluginEgress.requiresPolicySideEffect, false);
  assert.equal(gateInput.details.pluginEgress.origin, null);
  assert.equal(gateInput.details.pluginEgress.destinationDigest, null);
  assert.equal(JSON.stringify(gateInput).includes('local-read-secret-value'), false);

  assert.equal(outcome.allowed, true);
  assert.equal(outcome.decision, 'allow');
  assert.equal(outcome.stage, 'complete');
  assert.equal(outcome.code, CODES.ALLOWED);
  assert.equal(outcome.httpStatus, 200);
  assert.equal(outcome.operationId, expected.operationId);
  assert.equal(outcome.operationDigest, expected.operationDigest);
  assert.deepEqual(outcome.destination, expected.destination);
  assert.equal(outcome.boundaryOperationId, gateResult.operationId);
  assert.equal(outcome.gate, gateResult);
  assert.equal(outcome.egress, null);
  assert.equal(outcome.invoked, true);
  assert.deepEqual(outcome.result, { ok: true, result: { clean: true } });
  assert.equal(outcome.denial, null);
  assert.equal(outcome.pluginEgress.redactedParams.token, '[REDACTED]');
  assert.equal(outcome.redactedParams.token, '[REDACTED]');
  assert.equal(JSON.stringify(outcome).includes('local-read-secret-value'), false);
});

test('local_mutation: the classifier side-effect requirement reaches the gate, then invoke once', async () => {
  const metadata = { effect: 'local_mutation', network: 'none' };
  const params = { file: 'notes.db' };
  const calls = [];
  let gateInput = null;

  const outcome = await executePluginActionBoundary({
    pluginId: 'sqlite',
    actionId: 'write',
    params,
    metadata,
    authorize: async (input) => {
      calls.push('authorize');
      gateInput = input;
      return allowedGate(input);
    },
    attemptRemote: async () => {
      calls.push('attemptRemote');
      throw new Error('local_mutation must not call the remote egress gate');
    },
    invoke: async () => {
      calls.push('invoke');
      return { ok: true };
    },
  });

  const expected = classifyPluginAction({ pluginId: 'sqlite', actionId: 'write', params, metadata });
  assert.equal(expected.classification, 'local');
  assert.equal(expected.effect, 'local_mutation');
  assert.equal(expected.requiresPolicySideEffect, true);
  assert.equal(expected.destination.id, 'local:plugin');

  assert.deepEqual(calls, ['authorize', 'invoke']);
  assert.deepEqual(gateInput.destination, expected.destination);
  assert.equal(gateInput.remote, false, 'local mutation stays on the local gate path');
  // The gate must require the side effect: the classifier flag is carried both
  // top-level (for a v7SinkGate-like consumer) and in the bound details.
  assert.equal(gateInput.effect, 'local_mutation');
  assert.equal(gateInput.requiresPolicySideEffect, true);
  assert.equal(gateInput.details.pluginEgress.effect, 'local_mutation');
  assert.equal(gateInput.details.pluginEgress.code, 'allow_local_mutation');
  assert.equal(gateInput.details.pluginEgress.requiresPolicySideEffect, true);
  assert.equal(gateInput.details.pluginEgress.operationDigest, expected.operationDigest);
  // Execution-policy data classification is the existing route value, not the
  // egress classification enum.
  assert.equal(gateInput.classification, 'confidential');
  assert.equal(gateInput.operationKey, expected.operationId);

  assert.equal(outcome.allowed, true);
  assert.equal(outcome.invoked, true);
  assert.equal(outcome.egress, null);
  assert.equal(outcome.result.ok, true);
  assert.equal(outcome.pluginEgress.effect, 'local_mutation');
});

test('unknown classification: deny before gate/invoke and before any dependency is called', async () => {
  const cases = [
    { pluginId: 'docker', actionId: 'engine.info', params: { token: 'unknown-secret-token' }, code: 'quarantine_unknown_destination' },
    { pluginId: 'playwright', actionId: 'run', params: {}, code: 'quarantine_missing_url' },
    { pluginId: 'playwright', actionId: 'run', params: { url: 'data:text/html,hello' }, code: 'quarantine_opaque_url' },
    { pluginId: 'newplug', actionId: 'do', params: {}, code: 'quarantine_unknown_action' },
  ];
  for (const fixture of cases) {
    const calls = [];
    const outcome = await executePluginActionBoundary({
      pluginId: fixture.pluginId,
      actionId: fixture.actionId,
      params: fixture.params,
      authorize: async () => {
        calls.push('authorize');
        throw new Error('unknown classification must not reach the policy gate');
      },
      attemptRemote: async () => {
        calls.push('attemptRemote');
        throw new Error('unknown classification must not reach final egress');
      },
      invoke: async () => {
        calls.push('invoke');
        throw new Error('unknown classification must never invoke');
      },
    });

    assert.deepEqual(calls, [], `${fixture.pluginId}.${fixture.actionId} called a dependency`);
    assert.equal(outcome.allowed, false);
    assert.equal(outcome.decision, 'deny');
    assert.equal(outcome.stage, 'classification');
    assert.equal(outcome.code, CODES.EGRESS_UNKNOWN);
    assert.equal(outcome.httpStatus, 403);
    assert.equal(outcome.pluginEgress.classification, 'unknown');
    assert.equal(outcome.pluginEgress.code, fixture.code);
    assert.equal(outcome.invoked, false);
    assert.equal(outcome.gate, null);
    assert.equal(outcome.egress, null);
    assert.equal(outcome.result, undefined);
    assert.equal(outcome.denial.allowed, false);
    assert.equal(outcome.denial.code, CODES.EGRESS_UNKNOWN);
    assert.equal(outcome.denial.httpStatus, 403);
    assert.equal(outcome.denial.operationId, outcome.operationId);
    assert.equal(outcome.denial.egress, null);
    assert.equal(JSON.stringify(outcome).includes('unknown-secret-token'), false);
    assert.equal(JSON.stringify(outcome.denial).includes('unknown-secret-token'), false);
  }
});

test('classifier throws and malformed params fail closed without gate or invoke', async () => {
  let calls = 0;
  const dependencies = {
    authorize: async () => { calls += 1; return {}; },
    attemptRemote: async () => { calls += 1; return { allowed: true }; },
    invoke: async () => { calls += 1; return { ok: true }; },
  };

  // Malformed CALL (pluginId contains a dot): classifyPluginAction throws.
  const invalidCall = await executePluginActionBoundary({
    pluginId: 'bad.id', actionId: 'run', params: {}, ...dependencies,
  });
  assert.equal(invalidCall.allowed, false);
  assert.equal(invalidCall.stage, 'classification');
  assert.equal(invalidCall.code, CODES.CLASSIFICATION_FAILED);
  assert.equal(invalidCall.errorCode, 'plugin_egress/invalid_pluginId');
  assert.equal(invalidCall.pluginEgress, null);
  assert.equal(invalidCall.invoked, false);
  assert.equal(invalidCall.denial.allowed, false);
  assert.equal(invalidCall.denial.code, CODES.CLASSIFICATION_FAILED);
  assert.equal(invalidCall.denial.operationId, null);
  assert.equal(calls, 0);

  // Malformed ARGUMENTS are a quarantine classification, never a throw.
  const circular = {};
  circular.self = circular;
  const invalidParams = await executePluginActionBoundary({
    pluginId: 'git', actionId: 'status', params: circular, ...dependencies,
  });
  assert.equal(invalidParams.allowed, false);
  assert.equal(invalidParams.code, CODES.EGRESS_UNKNOWN);
  assert.equal(invalidParams.pluginEgress.code, 'quarantine_invalid_arguments');
  assert.equal(invalidParams.invoked, false);
  assert.equal(calls, 0);

  // Non-object input: fail closed, never throw before the effect.
  const nonObject = await executePluginActionBoundary(null);
  assert.equal(nonObject.allowed, false);
  assert.equal(nonObject.code, CODES.CLASSIFICATION_FAILED);
  assert.equal(nonObject.errorCode, 'plugin_action_boundary/invalid_call');
  assert.equal(nonObject.invoked, false);
  assert.equal(calls, 0);
});

test('remote: gate gets the exact remote destination, then ONE final egress call, then invoke once', async () => {
  const calls = [];
  let gateInput = null;
  let gateResult = null;
  let egressArgs = null;
  let egressSink = null;
  let callsWhenSinkRan = null;

  const outcome = await executePluginActionBoundary({
    pluginId: 'playwright',
    actionId: 'run',
    params: REMOTE_PARAMS,
    authorize: async (input) => {
      calls.push('authorize');
      gateInput = input;
      gateResult = allowedGate(input);
      return gateResult;
    },
    attemptRemote: async (args, sink) => {
      calls.push('attemptRemote');
      egressArgs = args;
      egressSink = sink;
      const sinkResult = await sink();
      callsWhenSinkRan = calls.slice();
      assert.equal(sinkResult, null, 'the helper passes a no-op sink; it invokes the effect only after allow');
      return egressAllow(args.destination);
    },
    invoke: async () => {
      calls.push('invoke');
      return { ok: true, result: { text: 'page' } };
    },
  });

  const expected = classifyPluginAction({
    pluginId: 'playwright', actionId: 'run', params: REMOTE_PARAMS,
  });
  assert.equal(expected.classification, 'remote');
  assert.equal(expected.effect, 'network');
  assert.equal(expected.destination.locality, 'remote');
  assert.equal(expected.destination.providerId, 'plugin_action:playwright');
  assert.equal(expected.origin, 'https://api.example.test');
  assert.match(expected.destination.id, /^plugin_action:playwright:origin-[0-9a-f]{16}$/);

  // The exact order: policy gate -> final egress -> effect. The no-op sink did
  // not invoke the effect; the helper invokes it after the egress allow.
  assert.deepEqual(calls, ['authorize', 'attemptRemote', 'invoke']);
  assert.deepEqual(callsWhenSinkRan, ['authorize', 'attemptRemote']);
  assert.equal(typeof egressSink, 'function');

  // Gate input: exact origin-derived remote destination and existing policy
  // content classification; NEVER v7SinkGate's remote:true (that would make
  // boundarySinks.gate call boundary.attemptRemote itself = twice).
  assert.equal(gateInput.kind, PLUGIN_ACTION_BOUNDARY_KIND);
  assert.equal(gateInput.operationKey, expected.operationId);
  assert.equal(gateInput.classification, 'confidential');
  assert.equal(gateInput.remote, false);
  assert.equal(gateInput.channel, PLUGIN_ACTION_EGRESS_CHANNEL);
  assert.equal(gateInput.sourceKind, PLUGIN_ACTION_EGRESS_SOURCE_KIND);
  assert.equal(gateInput.sourceType, PLUGIN_ACTION_EGRESS_SOURCE_TYPE);
  assert.equal(gateInput.requiresPolicySideEffect, true);
  assert.equal(gateInput.effect, 'network');
  assert.deepEqual(gateInput.destination, expected.destination);
  assert.equal(gateInput.destination.id, expected.destination.id);
  assert.equal(gateInput.details.pluginEgress.classification, 'remote');
  assert.equal(gateInput.details.pluginEgress.origin, expected.origin);
  assert.equal(gateInput.details.pluginEgress.destinationDigest, expected.destinationDigest);
  assert.equal(gateInput.details.pluginEgress.operationDigest, expected.operationDigest);
  assert.equal(gateInput.details.pluginEgress.code, 'require_remote_allowlist_and_approval');
  assert.equal(gateInput.details.pluginEgress.requiresPolicySideEffect, true);

  // One final egress decision, bound to the boundary gate operation id and
  // the classifier's redacted canonical operation content.
  assert.deepEqual(egressArgs, {
    operationId: gateResult.operationId,
    content: expected.egress.content,
    destination: expected.destination,
    channel: 'tool_call',
    sourceId: null,
    sourceKind: 'telemetry',
    sourceType: 'system',
  });
  assert.equal(egressArgs.destination.id, expected.destination.id);
  assert.equal(egressArgs.content.includes(REMOTE_SECRET), false);
  assert.ok(egressArgs.content.includes('%5BREDACTED%5D'));

  assert.equal(outcome.allowed, true);
  assert.equal(outcome.decision, 'allow');
  assert.equal(outcome.stage, 'complete');
  assert.equal(outcome.code, CODES.ALLOWED);
  assert.equal(outcome.invoked, true);
  assert.equal(outcome.operationId, expected.operationId);
  assert.equal(outcome.operationDigest, expected.operationDigest);
  assert.equal(outcome.boundaryOperationId, gateResult.operationId);
  assert.deepEqual(outcome.destination, expected.destination);
  assert.deepEqual(outcome.result, { ok: true, result: { text: 'page' } });
  assert.equal(outcome.denial, null);
  assert.deepEqual(outcome.egress, {
    allowed: true,
    enforced: true,
    code: 'allow',
    decision: 'allow',
    operationDigest: 'sha256:egress-operation-digest',
    classification: 'internal',
    destination: expected.destination,
    channel: 'tool_call',
    entrySeq: 7,
  });
  assert.equal(JSON.stringify(gateInput).includes(REMOTE_SECRET), false);
  assert.equal(JSON.stringify(outcome).includes(REMOTE_SECRET), false);
  assert.equal(outcome.pluginEgress.redactedParams.url.includes('token=%5BREDACTED%5D'), true);
});

test('remote egress denial: no invoke; denial carries the exact approval-bound egress facts', async () => {
  const calls = [];
  let gateInput = null;
  let gateResult = null;
  let egressArgs = null;

  const outcome = await executePluginActionBoundary({
    pluginId: 'playwright',
    actionId: 'run',
    params: REMOTE_PARAMS,
    authorize: async (input) => {
      calls.push('authorize');
      gateInput = input;
      gateResult = allowedGate(input);
      return gateResult;
    },
    attemptRemote: async (args) => {
      calls.push('attemptRemote');
      egressArgs = args;
      return {
        allowed: false,
        enforced: true,
        code: 'deny_approval_required',
        error: 'Egress policy blocked remote dispatch (deny_approval_required). No remote provider was called.',
        decision: {
          decision: 'deny',
          code: 'deny_approval_required',
          operationDigest: 'sha256:egress-denied-operation-digest',
          classification: 'internal',
          destination: args.destination,
          channel: 'tool_call',
        },
        entry: { seq: 9 },
      };
    },
    invoke: async () => {
      calls.push('invoke');
      throw new Error('an egress denial must never invoke');
    },
  });

  const expected = classifyPluginAction({
    pluginId: 'playwright', actionId: 'run', params: REMOTE_PARAMS,
  });
  assert.deepEqual(calls, ['authorize', 'attemptRemote']);
  assert.equal(egressArgs.operationId, allowedGate(gateInput).operationId);
  assert.equal(gateResult.operationId, egressArgs.operationId);

  assert.equal(outcome.allowed, false);
  assert.equal(outcome.decision, 'deny');
  assert.equal(outcome.stage, 'egress');
  assert.equal(outcome.code, 'deny_approval_required');
  assert.equal(outcome.httpStatus, 403);
  assert.equal(outcome.invoked, false);
  assert.equal(outcome.result, undefined);
  assert.equal(outcome.gate, gateResult, 'the policy gate allowed; the final egress said no');
  assert.equal(outcome.gate.allowed, true);
  assert.equal(outcome.operationId, expected.operationId);
  assert.equal(outcome.boundaryOperationId, gateResult.operationId);

  // These are the facts the owner needs to add an exact destination
  // allowlist entry and issue an approval bound to the exact operation digest.
  assert.deepEqual(outcome.egress, {
    allowed: false,
    enforced: true,
    code: 'deny_approval_required',
    decision: 'deny',
    operationDigest: 'sha256:egress-denied-operation-digest',
    classification: 'internal',
    destination: expected.destination,
    channel: 'tool_call',
    entrySeq: 9,
  });
  assert.equal(outcome.egress.destination.id, expected.destination.id);
  assert.equal(outcome.egress.channel, 'tool_call');

  assert.equal(outcome.denial.allowed, false);
  assert.equal(outcome.denial.decision, 'deny');
  assert.equal(outcome.denial.code, 'deny_approval_required');
  assert.equal(outcome.denial.httpStatus, 403);
  assert.equal(outcome.denial.operationId, gateResult.operationId);
  assert.equal(outcome.denial.operationDigest, gateResult.operationDigest);
  assert.deepEqual(outcome.denial.egress, outcome.egress);
  assert.equal(outcome.denial.reasons.length, 1);
  assert.equal(outcome.denial.reasons[0].code, 'deny_approval_required');
  assert.equal(JSON.stringify(outcome.denial).includes(REMOTE_SECRET), false);
});

test('remote final-egress failures and malformed results fail closed with zero invoke', async () => {
  const fixtures = [
    {
      name: 'attemptRemote throws',
      attemptRemote: async () => {
        const error = new Error('egress runtime exploded');
        error.code = 'egress_runtime/test_failure';
        throw error;
      },
      expectedCode: CODES.EGRESS_FAILED,
      expectedErrorCode: 'egress_runtime/test_failure',
    },
    {
      name: 'attemptRemote resolves undefined',
      attemptRemote: async () => undefined,
      expectedCode: CODES.EGRESS_DENIED,
    },
    {
      name: 'attemptRemote resolves allowed:false without code',
      attemptRemote: async () => ({ allowed: false, enforced: true }),
      expectedCode: CODES.EGRESS_DENIED,
    },
    {
      name: 'attemptRemote resolves allowed:"true" (not strict true)',
      attemptRemote: async () => ({ allowed: 'true', enforced: true }),
      expectedCode: CODES.EGRESS_DENIED,
    },
  ];

  for (const fixture of fixtures) {
    const calls = [];
    const outcome = await executePluginActionBoundary({
      pluginId: 'playwright',
      actionId: 'run',
      params: REMOTE_PARAMS,
      authorize: async (input) => {
        calls.push('authorize');
        return allowedGate(input);
      },
      attemptRemote: async () => {
        calls.push('attemptRemote');
        return fixture.attemptRemote();
      },
      invoke: async () => {
        calls.push('invoke');
        throw new Error('a failed final egress must never invoke');
      },
    });

    assert.deepEqual(calls, ['authorize', 'attemptRemote'], fixture.name);
    assert.equal(outcome.allowed, false, fixture.name);
    assert.equal(outcome.stage, 'egress', fixture.name);
    assert.equal(outcome.code, fixture.expectedCode, fixture.name);
    assert.equal(outcome.invoked, false, fixture.name);
    assert.equal(outcome.httpStatus, 403, fixture.name);
    assert.equal(outcome.denial.allowed, false, fixture.name);
    assert.equal(outcome.denial.code, fixture.expectedCode, fixture.name);
    assert.equal(outcome.denial.httpStatus, 403, fixture.name);
    if (fixture.expectedErrorCode) {
      assert.equal(outcome.errorCode, fixture.expectedErrorCode, fixture.name);
      assert.equal(outcome.egress, null, fixture.name);
    } else {
      assert.ok(outcome.egress && outcome.egress.allowed === false, fixture.name);
      assert.equal(outcome.egress.code, null, fixture.name);
      assert.equal(outcome.egress.channel, 'tool_call', fixture.name);
    }
  }

  // Missing attemptRemote is detected BEFORE the gate can consume an approval.
  const noEgressCalls = [];
  const noEgress = await executePluginActionBoundary({
    pluginId: 'playwright',
    actionId: 'run',
    params: REMOTE_PARAMS,
    authorize: async () => { noEgressCalls.push('authorize'); return {}; },
    invoke: async () => { noEgressCalls.push('invoke'); return { ok: true }; },
  });
  assert.deepEqual(noEgressCalls, []);
  assert.equal(noEgress.allowed, false);
  assert.equal(noEgress.stage, 'egress');
  assert.equal(noEgress.code, CODES.EGRESS_UNAVAILABLE);
  assert.equal(noEgress.invoked, false);
  assert.equal(noEgress.gate, null);
  assert.equal(noEgress.denial.allowed, false);
});

test('gate denial and gate requires_approval: preserve the gate decision, zero egress, zero invoke', async () => {
  const fixtures = [
    {
      decision: 'requires_approval',
      code: 'policy_requires_approval',
      message: 'exact operation approval is required',
    },
    {
      decision: 'deny',
      code: 'execution_policy/deny',
      message: 'an execution policy rule denied this action',
    },
  ];

  for (const fixture of fixtures) {
    const calls = [];
    let gateDenial = null;
    const outcome = await executePluginActionBoundary({
      pluginId: 'git',
      actionId: 'status',
      params: {},
      authorize: async (input) => {
        calls.push('authorize');
        gateDenial = allowedGate(input, {
          allowed: false,
          decision: fixture.decision,
          code: fixture.code,
          reasons: [{ code: fixture.code, message: fixture.message }],
        });
        return gateDenial;
      },
      attemptRemote: async () => {
        calls.push('attemptRemote');
        throw new Error('a denied gate must never reach final egress');
      },
      invoke: async () => {
        calls.push('invoke');
        throw new Error('a denied gate must never invoke');
      },
    });

    assert.deepEqual(calls, ['authorize']);
    assert.equal(outcome.allowed, false);
    assert.equal(outcome.stage, 'gate');
    assert.equal(outcome.decision, fixture.decision);
    assert.equal(outcome.code, fixture.code);
    assert.equal(outcome.httpStatus, 403);
    assert.equal(outcome.invoked, false);
    assert.equal(outcome.egress, null);
    assert.equal(outcome.gate, gateDenial);
    assert.equal(outcome.gate.allowed, false);

    // Gate-shaped denial: the route can still use v7SinkBlocked unchanged and
    // the exact operation facts for a policy approval remain present.
    assert.equal(outcome.denial.allowed, false);
    assert.equal(outcome.denial.decision, fixture.decision);
    assert.equal(outcome.denial.code, fixture.code);
    assert.equal(outcome.denial.operationId, gateDenial.operationId);
    assert.equal(outcome.denial.operationDigest, gateDenial.operationDigest);
    assert.equal(outcome.denial.operationRevision, 1);
    assert.equal(outcome.denial.operation.action, 'execute');
    assert.equal(outcome.denial.reasons[0].code, fixture.code);
    assert.equal(outcome.denial.httpStatus, 403);
    assert.equal(outcome.denial.egress, null);
    assert.equal(JSON.stringify(outcome.denial).includes('"params"'), false);
  }
});

test('gate failures, malformed gate results and missing dependencies fail closed with zero invoke', async () => {
  const params = { file: 'notes.db' };

  // authorize throws.
  let calls = [];
  const thrown = await executePluginActionBoundary({
    pluginId: 'git', actionId: 'status', params,
    authorize: async () => {
      calls.push('authorize');
      const error = new Error('gate exploded');
      error.code = 'gate/test_failure';
      throw error;
    },
    attemptRemote: async () => { calls.push('attemptRemote'); return { allowed: true }; },
    invoke: async () => { calls.push('invoke'); return { ok: true }; },
  });
  assert.deepEqual(calls, ['authorize']);
  assert.equal(thrown.allowed, false);
  assert.equal(thrown.stage, 'gate');
  assert.equal(thrown.code, CODES.GATE_FAILED);
  assert.equal(thrown.errorCode, 'gate/test_failure');
  assert.equal(thrown.gate, null);
  assert.equal(thrown.invoked, false);
  assert.equal(thrown.denial.allowed, false);

  // authorize returns a non-object (undefined).
  calls = [];
  const undefinedGate = await executePluginActionBoundary({
    pluginId: 'git', actionId: 'status', params,
    authorize: async () => { calls.push('authorize'); return undefined; },
    invoke: async () => { calls.push('invoke'); return { ok: true }; },
  });
  assert.deepEqual(calls, ['authorize']);
  assert.equal(undefinedGate.allowed, false);
  assert.equal(undefinedGate.code, CODES.GATE_FAILED);
  assert.equal(undefinedGate.gate, null);
  assert.equal(undefinedGate.invoked, false);

  // An object without allowed:true is a denial (no code → GATE_DENIED).
  calls = [];
  const falseyGate = await executePluginActionBoundary({
    pluginId: 'git', actionId: 'status', params,
    authorize: async () => { calls.push('authorize'); return { allowed: 'true' }; },
    invoke: async () => { calls.push('invoke'); return { ok: true }; },
  });
  assert.deepEqual(calls, ['authorize']);
  assert.equal(falseyGate.allowed, false);
  assert.equal(falseyGate.decision, 'deny');
  assert.equal(falseyGate.code, CODES.GATE_DENIED);
  assert.equal(falseyGate.invoked, false);
  assert.equal(falseyGate.gate.allowed, 'true', 'raw gate decision is preserved for diagnosis');
  assert.equal(falseyGate.denial.allowed, false);

  // No authorize function at all.
  calls = [];
  const noAuthorize = await executePluginActionBoundary({
    pluginId: 'git', actionId: 'status', params,
    invoke: async () => { calls.push('invoke'); return { ok: true }; },
  });
  assert.deepEqual(calls, []);
  assert.equal(noAuthorize.allowed, false);
  assert.equal(noAuthorize.stage, 'gate');
  assert.equal(noAuthorize.code, CODES.AUTHORIZE_UNAVAILABLE);
  assert.equal(noAuthorize.invoked, false);

  // No invoke function: rejected BEFORE the gate can consume an approval.
  calls = [];
  const noInvoke = await executePluginActionBoundary({
    pluginId: 'git', actionId: 'status', params,
    authorize: async () => { calls.push('authorize'); return {}; },
  });
  assert.deepEqual(calls, []);
  assert.equal(noInvoke.allowed, false);
  assert.equal(noInvoke.stage, 'invoke');
  assert.equal(noInvoke.code, CODES.INVOKE_UNAVAILABLE);
  assert.equal(noInvoke.gate, null);
  assert.equal(noInvoke.invoked, false);
});

test('a remote gate that already egressed, changed the destination or lost its operation id fails closed', async () => {
  const expected = classifyPluginAction({
    pluginId: 'playwright', actionId: 'run', params: REMOTE_PARAMS,
  });

  const fixtures = [
    {
      name: 'gate.egress non-null means v7SinkGate already ran attemptRemote',
      overrides: { egress: { allowed: true, enforced: true, code: 'allow' } },
      expectedCode: CODES.GATE_EGRESS_UNEXPECTED,
    },
    {
      name: 'gate reports a different destination than the classified exact origin',
      overrides: {
        destination: {
          ...expected.destination,
          id: 'plugin_action:playwright:origin-0000000000000000',
          region: 'origin-0000000000000000',
        },
      },
      expectedCode: CODES.GATE_DESTINATION_MISMATCH,
    },
    {
      name: 'gate allowed but returned no operationId to bind final egress to',
      overrides: { operationId: '' },
      expectedCode: CODES.GATE_OPERATION_MISSING,
    },
  ];

  for (const fixture of fixtures) {
    const calls = [];
    const outcome = await executePluginActionBoundary({
      pluginId: 'playwright',
      actionId: 'run',
      params: REMOTE_PARAMS,
      authorize: async (input) => {
        calls.push('authorize');
        return allowedGate(input, fixture.overrides);
      },
      attemptRemote: async () => {
        calls.push('attemptRemote');
        throw new Error('the helper must refuse a non-conforming gate before final egress');
      },
      invoke: async () => {
        calls.push('invoke');
        throw new Error('a non-conforming gate must never invoke');
      },
    });
    assert.deepEqual(calls, ['authorize'], fixture.name);
    assert.equal(outcome.allowed, false, fixture.name);
    assert.equal(outcome.stage, 'gate', fixture.name);
    assert.equal(outcome.code, fixture.expectedCode, fixture.name);
    assert.equal(outcome.invoked, false, fixture.name);
    assert.equal(outcome.egress, null, fixture.name);
    assert.equal(outcome.gate.allowed, true, fixture.name);
    assert.equal(outcome.denial.allowed, false, fixture.name);
    assert.equal(outcome.denial.code, fixture.expectedCode, fixture.name);
    assert.equal(outcome.denial.egress, null, fixture.name);
  }
});

test('deterministic operation id across secret rotation; changed non-secret args change the digest; no mutation', async () => {
  const gateInputs = [];
  const egressInputs = [];
  let invokes = 0;

  async function permitted(params) {
    return executePluginActionBoundary({
      pluginId: 'playwright',
      actionId: 'run',
      params,
      authorize: async (input) => {
        gateInputs.push(input);
        return allowedGate(input);
      },
      attemptRemote: async (args) => {
        egressInputs.push(args);
        return egressAllow(args.destination);
      },
      invoke: async () => {
        invokes += 1;
        return { ok: true };
      },
    });
  }

  const p1 = { url: 'https://api.example.test/items/42?page=2&token=ALPHA-SECRET' };
  const p2 = { url: 'https://api.example.test/items/42?page=2&token=BETA-SECRET' };
  const p1Before = structuredClone(p1);
  const p2Before = structuredClone(p2);

  const first = await permitted(p1);
  const second = await permitted(p2);
  assert.deepEqual(p1, p1Before);
  assert.deepEqual(p2, p2Before);
  assert.equal(invokes, 2);

  // Rotation of the credential query value leaves the redacted args digest,
  // operation id, boundary operation id and egress operation id unchanged.
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(first.operationId, second.operationId);
  assert.equal(first.operationDigest, second.operationDigest);
  assert.equal(first.boundaryOperationId, second.boundaryOperationId);
  assert.equal(first.egress.operationDigest, second.egress.operationDigest);
  assert.equal(gateInputs[0].operationKey, gateInputs[1].operationKey);
  assert.equal(gateInputs[0].operationKey, first.operationId);
  assert.equal(egressInputs[0].operationId, egressInputs[1].operationId);
  assert.equal(egressInputs[0].content, egressInputs[1].content);
  assert.equal(egressInputs[0].content.includes('%5BREDACTED%5D'), true);
  assert.equal(gateInputs[0].details.pluginEgress.operationDigest, first.operationDigest);
  assert.deepEqual(first.destination, second.destination);

  for (const value of [gateInputs[0], gateInputs[1], egressInputs[0], egressInputs[1], first, second]) {
    const text = JSON.stringify(value);
    assert.equal(text.includes('ALPHA-SECRET'), false);
    assert.equal(text.includes('BETA-SECRET'), false);
  }

  // Same origin, different non-secret path: same destination name but a
  // different operation digest and operation id (must be separately approved).
  const p3 = { url: 'https://api.example.test/items/43?page=2&token=ALPHA-SECRET' };
  const third = await permitted(p3);
  assert.equal(third.allowed, true);
  assert.equal(third.destination.id, first.destination.id);
  assert.notEqual(third.operationDigest, first.operationDigest);
  assert.notEqual(third.operationId, first.operationId);
  assert.notEqual(third.boundaryOperationId, first.boundaryOperationId);
  assert.notEqual(egressInputs[2].operationId, egressInputs[0].operationId);

  // Different origin: a different exact destination name.
  const other = await permitted({ url: 'https://other.example.test/items/42?page=2&token=ALPHA-SECRET' });
  assert.equal(other.allowed, true);
  assert.notEqual(other.destination.id, first.destination.id);
  // The origin enters the operation digest as well, so a different exact
  // origin is a different operation even when the redacted argument shape is
  // identical.
  assert.notEqual(other.operationId, first.operationId);
  assert.notEqual(other.operationDigest, first.operationDigest);
});

test('an exception from the allowed effect propagates after exactly one invocation (no retry)', async () => {
  let invokes = 0;
  await assert.rejects(
    () => executePluginActionBoundary({
      pluginId: 'git',
      actionId: 'status',
      params: {},
      authorize: async (input) => allowedGate(input),
      attemptRemote: async () => { throw new Error('unused'); },
      invoke: async () => {
        invokes += 1;
        throw new Error('adapter exploded');
      },
    }),
    /adapter exploded/,
  );
  assert.equal(invokes, 1);
});
