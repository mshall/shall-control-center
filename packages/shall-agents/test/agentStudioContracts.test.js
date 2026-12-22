// Agent Studio V8.1 G0 — contract tests. Pure node:test; no DB, network, UI,
// routes, scheduler or deployment. Fixture ids and timestamps are explicit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  AGENT_STUDIO_CONTRACT_VERSION,
  AGENT_STUDIO_SCHEMAS,
  AGENT_STUDIO_VALIDATORS,
  AgentStudioContractError,
  ERROR_CODES,
  ID_PREFIX,
  LIFECYCLE_AXIS_VALUES,
  PORTABLE_ENTITY_KINDS,
  SCHEMA_VALIDATORS,
  SCHEMA_VERSIONS,
  assertPortable,
  assertPublishedRevisionCompatible,
  assertScopeMatches,
  checkSchemaCompatibility,
  compareSemver,
  consumeApproval,
  createAgentDefinition,
  createAgentVersion,
  createApproval,
  createAttempt,
  createDeploymentManifest,
  createEvaluation,
  createHostConfig,
  createKnowledgeSource,
  createLifecycleState,
  createPolicyDecision,
  createRun,
  createRuntimeContext,
  createSkill,
  createTeam,
  createToolBinding,
  createToolReceipt,
  createUsageEvent,
  createWorkflow,
  decideApproval,
  digestOf,
  expireApproval,
  findPortableViolations,
  isSameScope,
  isSkillCompatible,
  migrateDocument,
  newStableId,
  releaseReadiness,
  revokeApproval,
  usageDedupeKey,
  validateAgentDefinition,
  validateAgentVersion,
  validateApproval,
  validateAttempt,
  validateDeploymentManifest,
  validateDocument,
  validateEvaluation,
  validateHostConfig,
  validateKnowledgeSource,
  validatePolicyDecision,
  validateRun,
  validateRunGraph,
  validateRuntimeContext,
  validateSkill,
  validateTeam,
  validateToolBinding,
  validateToolReceipt,
  validateUsageEvent,
  validateWorkflow,
  validateWorkflowGraph,
} from '../src/agentStudioContracts.js';

const scopeA = { tenantId: 'tnt_alpha', workspaceId: 'wsp_main' };
const scopeB = { tenantId: 'tnt_beta', workspaceId: 'wsp_main' };
const scopeC = { tenantId: 'tnt_alpha', workspaceId: 'wsp_other' };

const T0 = '2026-12-23T00:00:00.000Z';
const T1 = '2026-12-23T00:00:01.000Z';
const T2 = '2026-12-23T00:00:02.000Z';
const T3 = '2026-12-23T00:00:03.000Z';
const T4 = '2026-12-23T00:00:04.000Z';
const T5 = '2026-12-23T00:00:05.000Z';
const T10 = '2026-12-23T00:00:10.000Z';
const T30 = '2026-12-23T00:30:00.000Z';
const T60 = '2026-12-23T01:00:00.000Z';

function expectCode(fn, code, pathPart = null) {
  let error = null;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `expected throw with code ${code}`);
  assert.ok(error instanceof AgentStudioContractError, `expected AgentStudioContractError, got ${error.name}: ${error.message}`);
  assert.equal(error.code, code, `unexpected code (${error.message})`);
  if (pathPart !== null) assert.ok(String(error.path).includes(pathPart), `expected path containing ${pathPart}, got ${error.path}`);
  return error;
}

function makeFixtures() {
  const lifecycle = createLifecycleState({
    implementation: 'implemented',
    configuration: 'configured',
    activation: 'active',
    verification: 'verified',
  });

  const definition = createAgentDefinition({
    agentDefinitionId: 'agf_1',
    scope: scopeA,
    name: 'Receptionist',
    description: 'Answers hospital FAQ from approved knowledge only.',
    purpose: 'Help callers without making medical claims.',
    persona: 'Calm, concise, bilingual.',
    instructions: 'Answer only from the provided source. Never claim a booking without a host receipt.',
    supportedLanguages: ['en', 'ar-EG'],
    modelRouting: { primary: 'balanced', fallback: 'fast', reviewer: 'reviewer' },
    skillRefs: ['skl_1'],
    toolRefs: ['tlb_1'],
    knowledgeSourceIds: ['kns_1'],
    memory: { mode: 'session', retentionDays: 1 },
    permissions: { capabilities: ['chat.reply'], approvalRequiredFor: ['booking.cancel'] },
    risk: 'medium',
    budget: { currency: 'USD', amountMinor: 500, period: 'run' },
    channels: ['chat', 'api'],
    evaluationSuiteRefs: ['suite_reception'],
    lifecycle,
    owner: 'prn_owner',
    tags: ['reception', 'synthetic'],
  });

  const version = createAgentVersion({
    agentVersionId: 'agv_1',
    agentDefinitionId: 'agf_1',
    scope: scopeA,
    version: '1.0.0',
    definition,
    publishedAt: T0,
    publishedBy: 'prn_owner',
    changeSummary: 'Initial portable version',
  });

  const skill = createSkill({
    skillId: 'skl_1',
    scope: scopeA,
    name: 'FAQ answer',
    description: 'Answer an FAQ entry with a citation.',
    version: '1.0.0',
    lifecycle,
    sideEffects: ['read'],
    requiredPermissions: ['knowledge.read'],
    testVectors: [{ name: 'greeting', input: { q: 'hello' }, expected: { a: 'hello' } }],
    compatibility: { minimumRuntime: '1.0.0', maximumRuntime: '1.9.0' },
  });

  const toolBinding = createToolBinding({
    toolBindingId: 'tlb_1',
    scope: scopeA,
    name: 'Booking slot lookup',
    description: 'Read-only host booking availability lookup.',
    kind: 'http',
    provider: { adapterId: 'adp_booking', operation: 'lookupSlots' },
    sideEffects: ['read', 'network'],
    requiredPermissions: ['booking.read'],
    credentialRefs: ['secret://vault/booking-api-token'],
    risk: 'medium',
    idempotent: true,
    timeoutMs: 10000,
    destinationAllowlist: ['booking.internal.example'],
    lifecycle,
  });

  const workflow = createWorkflow({
    workflowId: 'wfl_1',
    scope: scopeA,
    name: 'FAQ then booking',
    description: 'One bounded retry loop and one terminal branch.',
    version: '1.0.0',
    lifecycle,
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    nodes: [
      { nodeId: 'n_start', kind: 'branch', label: 'start', next: ['n_agent', 'n_loop'] },
      { nodeId: 'n_agent', kind: 'agent', label: 'classify', next: ['n_join'], agentVersionId: 'agv_1' },
      { nodeId: 'n_loop', kind: 'loop', label: 'retry', next: ['n_loop', 'n_join'], maxIterations: 3 },
      { nodeId: 'n_join', kind: 'join', label: 'join', next: ['n_end'] },
      { nodeId: 'n_end', kind: 'terminal', label: 'end', next: [] },
    ],
    costCeiling: { currency: 'USD', amountMinor: 1000 },
    maxSteps: 50,
  });

  const team = createTeam({
    teamId: 'tem_1',
    scope: scopeA,
    name: 'Reception desk team',
    supervisorAgentVersionId: 'agv_1',
    members: [
      { agentVersionId: 'agv_1', role: 'supervisor', maxConcurrent: 2 },
      { agentVersionId: 'agv_2', role: 'specialist', maxConcurrent: 1 },
    ],
    delegation: { maxDepth: 2, maxFanOut: 3, timeoutMs: 60000 },
    sharedBudget: { currency: 'USD', amountMinor: 2000 },
  });

  const knowledgeSource = createKnowledgeSource({
    knowledgeSourceId: 'kns_1',
    scope: scopeA,
    name: 'Provider FAQ',
    description: 'Approved synthetic FAQ fixture.',
    kind: 'pdf',
    locator: { locatorKind: 'url', ref: 'https://docs.example.test/provider-faq' },
    classification: 'internal',
    requiredRoles: ['role_support'],
    retention: { days: 30, mode: 'hard_delete' },
    freshness: { maxAgeSeconds: 86400 },
  });

  const runtimeContext = createRuntimeContext({
    runtimeContextId: 'rtc_1',
    scope: scopeA,
    runId: 'run_1',
    environment: 'design',
    executionOwner: { kind: 'shall', ownerId: 'owner_shall_local', ownerEpoch: 1 },
    adapter: { id: 'host-adapter', version: '1.0.0' },
    agentVersionId: 'agv_1',
    traceId: 'trc_1',
    correlationId: 'cor_1',
    createdAt: T0,
    capabilities: ['model.invoke', 'tool.invoke'],
  });

  const attempt1 = createAttempt({
    attemptId: 'att_1',
    runId: 'run_1',
    scope: scopeA,
    attemptNumber: 1,
    operationId: 'op_a1',
    operationDigest: digestOf({ attempt: 'att_1' }),
    correlationId: 'cor_1',
    traceId: 'trc_1',
    runtimeContextId: 'rtc_1',
    agentVersionId: 'agv_1',
    status: 'failed',
    startedAt: T1,
    endedAt: T2,
    idempotencyKey: 'idem_1',
    inputDigest: digestOf({ input: 1 }),
    error: { code: 'model_unavailable', message: 'deterministic fixture failure', retryable: true },
  });

  const attempt2 = createAttempt({
    attemptId: 'att_2',
    runId: 'run_1',
    scope: scopeA,
    attemptNumber: 2,
    operationId: 'op_a2',
    operationDigest: digestOf({ attempt: 'att_2' }),
    correlationId: 'cor_1',
    traceId: 'trc_1',
    runtimeContextId: 'rtc_1',
    agentVersionId: 'agv_1',
    status: 'running',
    startedAt: T3,
    idempotencyKey: 'idem_2',
    inputDigest: digestOf({ input: 2 }),
  });

  const run = createRun({
    runId: 'run_1',
    scope: scopeA,
    correlationId: 'cor_1',
    traceId: 'trc_1',
    target: { kind: 'agent', id: 'agv_1', digest: version.contentDigest },
    environment: 'design',
    executionOwner: { kind: 'shall', ownerId: 'owner_shall_local', ownerEpoch: 1 },
    runtimeContextId: 'rtc_1',
    status: 'running',
    createdAt: T0,
    deadlineAt: T60,
    costCeiling: { currency: 'USD', amountMinor: 500 },
    operationId: 'op_1',
    attemptCount: 2,
    currentAttemptId: 'att_2',
  });

  const policyDecision = createPolicyDecision({
    policyDecisionId: 'pdc_1',
    scope: scopeA,
    operationId: 'op_1',
    correlationId: 'cor_1',
    traceId: 'trc_1',
    runtimeContextId: 'rtc_1',
    phase: 'admission',
    action: 'tool.invoke',
    decision: 'allow',
    code: 'allowed',
    reasons: [{ code: 'allowed' }],
    operationDigest: digestOf({ operation: 'op_1' }),
    authority: { name: 'executionPolicy', version: '1.0.0' },
    decidedBy: 'svc_policy',
    decidedAt: T1,
  });

  const toolReceipt = createToolReceipt({
    toolReceiptId: 'rcp_1',
    scope: scopeA,
    runId: 'run_1',
    attemptId: 'att_2',
    operationId: 'op_a2',
    correlationId: 'cor_1',
    toolBindingId: 'tlb_1',
    status: 'succeeded',
    startedAt: T3,
    completedAt: T4,
    inputDigest: digestOf({ slot: 1 }),
    outputDigest: digestOf({ slots: [] }),
    idempotencyKey: 'idem_tool_1',
    cost: { currency: 'USD', amountMinor: 25, basis: 'estimated' },
    evidenceRefs: [{ kind: 'receipt', ref: 'https://evidence.example.test/rcp_1' }],
  });

  const approval = createApproval({
    approvalId: 'apr_1',
    scope: scopeA,
    runId: 'run_1',
    attemptId: 'att_2',
    operationId: 'op_a2',
    operationRevision: 1,
    operationDigest: attempt2.operationDigest,
    correlationId: 'cor_1',
    action: 'booking.cancel',
    requestedBy: 'prn_owner',
    requestedAt: T10,
    expiresAt: T30,
    approverIds: ['prn_approver'],
  });

  const usageEvent = createUsageEvent({
    usageEventId: 'usg_1',
    scope: scopeA,
    runId: 'run_1',
    attemptId: 'att_2',
    operationId: 'op_a2',
    correlationId: 'cor_1',
    kind: 'model',
    quantity: 1200,
    unit: 'token',
    cost: { currency: 'USD', amountMinor: 50, basis: 'measured' },
    occurredAt: T4,
    billingPeriod: '2026-12',
    idempotencyKey: 'usage_1',
    agentVersionId: 'agv_1',
    modelId: 'balanced',
  });

  const evaluation = createEvaluation({
    evaluationId: 'evl_1',
    scope: scopeA,
    subject: { kind: 'agentVersion', id: 'agv_1' },
    suite: { suiteId: 'suite_reception', suiteVersion: '1.0.0', rubricId: 'rubric_reception', rubricVersion: '1.0.0' },
    datasetSplit: 'validation',
    locale: 'ar-EG',
    sampleSize: 20,
    thresholdsPredeclared: true,
    metrics: [{ name: 'task_completion', value: 0.9, unit: 'ratio', thresholdMet: true }],
    criticalFailures: [],
    outcome: 'passed',
    runId: 'run_1',
    attemptId: 'att_2',
    evaluator: 'svc_eval',
    evaluatedAt: T5,
    evidenceRefs: [{ kind: 'test', ref: 'urn:shall:evidence:eval-1' }],
  });

  const deploymentManifest = createDeploymentManifest({
    deploymentManifestId: 'dpm_1',
    scope: scopeA,
    name: 'Reception candidate',
    version: '1.0.0',
    targetStage: 'staging',
    artifact: {
      agentVersionId: 'agv_1',
      contentDigest: version.contentDigest,
      skillRefs: [{ skillId: 'skl_1', version: '1.0.0' }],
      workflowRef: { workflowId: 'wfl_1', version: '1.0.0' },
    },
    configuration: {
      configRefs: ['config://booking/default'],
      secretRefs: ['secret://vault/booking-api-token'],
    },
    hostTargets: [{ hostId: 'host_local_1', hostConfigRef: 'hostconfig://booking-local' }],
    rollout: { strategy: 'gradual', percent: 10 },
    healthCheck: { path: '/healthz', timeoutMs: 2000, intervalMs: 5000, failureThreshold: 3 },
    rollback: { rollbackToVersionId: null, strategy: 'manual', tested: false },
    provenance: { buildId: 'build_1', artifactDigest: digestOf({ artifact: '1' }), sourceRef: null },
    createdAt: T0,
    createdBy: 'prn_owner',
  });

  return {
    agentDefinition: definition,
    agentVersion: version,
    skill,
    toolBinding,
    workflow,
    team,
    knowledgeSource,
    policyDecision,
    runtimeContext,
    run,
    attempt: attempt2,
    attempt1,
    attempt2,
    toolReceipt,
    evaluation,
    approval,
    deploymentManifest,
    usageEvent,
  };
}

const fx = makeFixtures();
const graph = {
  run: fx.run,
  runtimeContext: fx.runtimeContext,
  attempts: [fx.attempt1, fx.attempt2],
  toolReceipts: [fx.toolReceipt],
  approvals: [fx.approval],
  usageEvents: [fx.usageEvent],
  policyDecisions: [fx.policyDecision],
};

const clone = (value) => JSON.parse(JSON.stringify(value));

test('registry exposes all 16 portable entity contracts with stable schema versions', () => {
  assert.equal(AGENT_STUDIO_CONTRACT_VERSION, 1);
  assert.equal(PORTABLE_ENTITY_KINDS.length, 16);
  assert.equal(new Set(PORTABLE_ENTITY_KINDS).size, 16);
  assert.equal(Object.keys(AGENT_STUDIO_SCHEMAS).length, 17); // 16 portable + hostConfig
  assert.equal(Object.keys(AGENT_STUDIO_VALIDATORS).length, 17);
  assert.equal(Object.keys(SCHEMA_VALIDATORS).length, 17);
  for (const kind of PORTABLE_ENTITY_KINDS) {
    assert.equal(typeof AGENT_STUDIO_VALIDATORS[kind], 'function', kind);
    assert.equal(AGENT_STUDIO_SCHEMAS[kind], `shall.agentStudio.${kind}.v1`);
    assert.ok(fx[kind], `missing fixture for ${kind}`);
    assert.ok(SCHEMA_VERSIONS[AGENT_STUDIO_SCHEMAS[kind]] === 1);
  }
  assert.ok(Object.values(ID_PREFIX).length >= 16);
  for (const axis of ['implementation', 'configuration', 'activation', 'verification', 'release']) {
    assert.ok(LIFECYCLE_AXIS_VALUES[axis].length >= 2);
  }
});

test('every portable entity validates, round-trips through JSON and is deeply frozen', () => {
  for (const kind of PORTABLE_ENTITY_KINDS) {
    const value = fx[kind];
    assert.equal(value.schema, AGENT_STUDIO_SCHEMAS[kind]);
    assert.equal(value.schemaVersion, 1);
    AGENT_STUDIO_VALIDATORS[kind](value);
    assert.deepEqual(value.scope, scopeA);
    assert.ok(Object.isFrozen(value), `${kind} is not frozen`);
    const roundTrip = JSON.parse(JSON.stringify(value));
    assert.deepEqual(roundTrip, value, `${kind} JSON round-trip changed content`);
    AGENT_STUDIO_VALIDATORS[kind](roundTrip);
    validateDocument(roundTrip, { expectedSchema: AGENT_STUDIO_SCHEMAS[kind] });
    // Nested records are frozen too (immutability of published revisions is not shallow).
    assert.ok(Object.isFrozen(value.scope), `${kind}.scope is not frozen`);
  }
  assert.ok(Object.isFrozen(fx.agentVersion.definition));
  assert.ok(Object.isFrozen(fx.agentVersion.definition.scope));
  assert.ok(Object.isFrozen(fx.workflow.nodes[0]));
});

test('constructors validate, reject missing/unknown fields and expose typed errors', () => {
  const missing = clone(fx.agentDefinition);
  delete missing.name;
  expectCode(() => validateDocument(missing), ERROR_CODES.MISSING_FIELD, '$.name');

  const unknown = clone(fx.agentDefinition);
  unknown.unexpectedField = true;
  const error = expectCode(() => validateDocument(unknown), ERROR_CODES.UNKNOWN_FIELD, '$.unexpectedField');
  assert.equal(error.retryable, false);
  assert.equal(error.toJSON().code, ERROR_CODES.UNKNOWN_FIELD);
  assert.equal(error.name, 'AgentStudioContractError');

  const wrongType = clone(fx.agentDefinition);
  wrongType.draftRevision = 'one';
  expectCode(() => validateDocument(wrongType), ERROR_CODES.INVALID_INPUT, '$.draftRevision');

  const badRisk = clone(fx.agentDefinition);
  badRisk.risk = 'catastrophic';
  expectCode(() => validateDocument(badRisk), ERROR_CODES.INVALID_FORMAT, '$.risk');
});

test('stable ids and digests are deterministic and need no clock or randomness', () => {
  assert.equal(newStableId('run', ['material', 1]), newStableId('run', ['material', 1]));
  assert.notEqual(newStableId('run', ['material', 1]), newStableId('run', ['material', 2]));
  assert.notEqual(newStableId('run', ['material', 1]), newStableId('att', ['material', 1]));
  assert.match(newStableId('agv', { a: 1, b: 2 }), /^agv_[0-9a-f]{24}$/);
  assert.equal(digestOf({ b: 2, a: 1 }), digestOf({ a: 1, b: 2 }));
  assert.match(digestOf({ a: 1 }), /^sha256:[0-9a-f]{64}$/);
  assert.throws(() => newStableId('nope', ['x']), AgentStudioContractError);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.1'), -1);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
});

test('schema versions fail closed: newer, unknown and mismatched schemas', () => {
  const newer = { ...clone(fx.skill), schemaVersion: 2 };
  const error = expectCode(() => validateDocument(newer), ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED, '$.schemaVersion');
  assert.equal(error.details.received, 2);
  assert.equal(error.details.supported, 1);

  const unknown = { ...clone(fx.skill), schema: 'shall.agentStudio.unknown.v1' };
  expectCode(() => validateDocument(unknown), ERROR_CODES.UNKNOWN_SCHEMA, '$.schema');

  expectCode(() => validateDocument(clone(fx.skill), { expectedSchema: AGENT_STUDIO_SCHEMAS.agentDefinition }), ERROR_CODES.SCHEMA_MISMATCH, '$.schema');

  assert.deepEqual(checkSchemaCompatibility(1), { compatible: true, action: 'accept', code: null });
  assert.equal(checkSchemaCompatibility(2).compatible, false);
  assert.equal(checkSchemaCompatibility(2).action, 'reject');
  assert.equal(checkSchemaCompatibility(0).code, ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED);
  assert.deepEqual(checkSchemaCompatibility(0, { migrationAvailable: true }), { compatible: true, action: 'migrate', code: null });
});

test('an explicit migration chain validates output and a missing step fails closed', () => {
  const legacy = clone(fx.agentDefinition);
  delete legacy.tags;
  legacy.schemaVersion = 0;
  const migrations = [{
    schema: AGENT_STUDIO_SCHEMAS.agentDefinition,
    fromVersion: 0,
    toVersion: 1,
    migrate: (document) => ({ ...document, schemaVersion: 1, tags: [] }),
  }];
  const result = migrateDocument(legacy, { migrations });
  assert.equal(result.migrated, true);
  assert.deepEqual(result.applied, [{ schema: AGENT_STUDIO_SCHEMAS.agentDefinition, fromVersion: 0, toVersion: 1 }]);
  assert.equal(result.document.schemaVersion, 1);
  validateAgentDefinition(result.document);
  assert.deepEqual(legacy.tags, undefined, 'migration must not mutate its input');

  expectCode(() => migrateDocument(legacy, { migrations: [] }), ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED, '$.schemaVersion');

  const wrongStep = [{ ...migrations[0], toVersion: 2 }];
  expectCode(() => migrateDocument(legacy, { migrations: wrongStep, currentVersion: 2 }), ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED, '$.schemaVersion');
});

test('tenant and workspace isolation fails closed in both dimensions', () => {
  assert.equal(isSameScope(scopeA, { ...scopeA }), true);
  expectCode(() => assertScopeMatches(fx.run, scopeB), ERROR_CODES.SCOPE_MISMATCH);
  expectCode(() => assertScopeMatches(fx.run, scopeC), ERROR_CODES.SCOPE_MISMATCH);
  assert.equal(isSameScope(scopeA, scopeB), false);
  assert.equal(isSameScope(scopeA, scopeC), false);
  assert.equal(assertScopeMatches(fx.run, { ...scopeA }), fx.run);
  // Same workspace id under another tenant is still a different scope.
  expectCode(() => assertScopeMatches(fx.agentDefinition, { tenantId: 'tnt_beta', workspaceId: 'wsp_main' }), ERROR_CODES.SCOPE_MISMATCH);
});

test('inline secrets, credential-like keys and credentialed URLs are rejected', () => {
  const providerToken = clone(fx.agentDefinition);
  providerToken.instructions = 'Use this token: ' + ['ghp', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].join('_');
  expectCode(() => validateAgentDefinition(providerToken), ERROR_CODES.INLINE_SECRET);

  const apiKeyKey = clone(fx.agentDefinition);
  apiKeyKey.inputSchema = { type: 'object', apiKey: 'not-even-needed' };
  expectCode(() => validateAgentDefinition(apiKeyKey), ERROR_CODES.INLINE_SECRET, apiKeyKey.inputSchema ? '$' : '$');

  const bearer = clone(fx.skill);
  bearer.description = 'header Bearer abcdefghijklmnopqrstuvwxyz012345';
  expectCode(() => validateSkill(bearer), ERROR_CODES.INLINE_SECRET);

  const urlCred = clone(fx.knowledgeSource);
  urlCred.locator.ref = 'https://user:password@example.test/private';
  expectCode(() => validateKnowledgeSource(urlCred), ERROR_CODES.INLINE_SECRET);

  const privateKey = clone(fx.toolBinding);
  privateKey.description = '-----BEGIN ' + 'RSA PRIVATE KEY' + '----- fixture -----END RSA PRIVATE KEY-----';
  expectCode(() => validateToolBinding(privateKey), ERROR_CODES.INLINE_SECRET);

  const violations = findPortableViolations({ a: 'Bearer abcdefghijklmnopqrstuvwxyz012345' });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].code, ERROR_CODES.INLINE_SECRET);
  assert.equal(violations[0].path, '$.a');
});

test('machine absolute paths and host-specific fields are rejected in portable documents', () => {
  const unixPath = clone(fx.agentDefinition);
  unixPath.description = 'Reads /Users/shall/.ssh/id_rsa for the database password';
  expectCode(() => validateAgentDefinition(unixPath), ERROR_CODES.ABSOLUTE_PATH);

  const windowsPath = clone(fx.toolBinding);
  windowsPath.description = 'Stored at C:\\Users\\shall\\runtime.cfg';
  expectCode(() => validateToolBinding(windowsPath), ERROR_CODES.ABSOLUTE_PATH);

  const homePath = clone(fx.skill);
  homePath.description = '~/.aws/credentials';
  expectCode(() => validateSkill(homePath), ERROR_CODES.ABSOLUTE_PATH);

  const fileUrl = clone(fx.knowledgeSource);
  fileUrl.locator.ref = 'file:///Users/shall/faq.pdf';
  expectCode(() => validateKnowledgeSource(fileUrl), ERROR_CODES.ABSOLUTE_PATH);

  const hostField = clone(fx.agentDefinition);
  hostField.inputSchema = { type: 'object', executablePath: '/opt/reception/bin/node' };
  expectCode(() => validateAgentDefinition(hostField), ERROR_CODES.HOST_SPECIFIC_FIELD, '$.inputSchema.executablePath');

  const topLevelHostField = clone(fx.agentDefinition);
  topLevelHostField.workingDirectory = '/tmp/work';
  expectCode(() => validateAgentDefinition(topLevelHostField), ERROR_CODES.UNKNOWN_FIELD, '$.workingDirectory');
});

test('secret references are accepted; malformed refs, URLs and destinations are rejected', () => {
  validateToolBinding(fx.toolBinding);
  assert.deepEqual(fx.toolBinding.credentialRefs, ['secret://vault/booking-api-token']);

  const plainRef = clone(fx.toolBinding);
  plainRef.credentialRefs = ['plain-text-token'];
  expectCode(() => validateToolBinding(plainRef), ERROR_CODES.INVALID_FORMAT, '$.credentialRefs[0]');

  const traversalRef = clone(fx.toolBinding);
  traversalRef.credentialRefs = ['secret://vault/../escape'];
  expectCode(() => validateToolBinding(traversalRef), ERROR_CODES.INVALID_FORMAT, '$.credentialRefs[0]');

  const badConfig = clone(fx.deploymentManifest);
  badConfig.configuration.configRefs = ['/etc/shall/config'];
  expectCode(() => validateDeploymentManifest(badConfig), ERROR_CODES.INVALID_FORMAT, '$.configuration.configRefs[0]');

  const badHostRef = clone(fx.deploymentManifest);
  badHostRef.hostTargets[0].hostConfigRef = 'hostconfig://../escape';
  expectCode(() => validateDeploymentManifest(badHostRef), ERROR_CODES.INVALID_FORMAT, '$.hostTargets[0].hostConfigRef');

  const badDestination = clone(fx.toolBinding);
  badDestination.destinationAllowlist = ['https://booking.internal.example'];
  expectCode(() => validateToolBinding(badDestination), ERROR_CODES.INVALID_FORMAT, '$.destinationAllowlist[0]');

  // A URL path health probe is not a machine path and stays valid.
  const healthPath = clone(fx.deploymentManifest);
  assert.equal(healthPath.healthCheck.path, '/healthz');
  validateDeploymentManifest(healthPath);
});

test('HostConfig is explicitly host-local, may carry machine paths, never inline secrets', () => {
  const host = createHostConfig({
    hostConfigId: 'hst_1',
    hostId: 'host_local_1',
    scope: scopeA,
    runtime: { adapterId: 'node-standalone', version: '1.0.0' },
    executablePath: '/usr/local/bin/node',
    workingDirectory: '/Users/example/reception-runtime',
    settings: { port: 8080, mode: 'local', dataDir: '/var/lib/shall-reception' },
    environment: [
      { name: 'NODE_ENV', value: 'production' },
      { name: 'BOOKING_TOKEN', secretRef: 'secret://vault/booking-api-token' },
    ],
    secretRefs: ['secret://vault/booking-api-token'],
  });
  validateHostConfig(host);
  assert.equal(host.schema, AGENT_STUDIO_SCHEMAS.hostConfig);
  assert.ok(Object.isFrozen(host));
  assert.ok(!PORTABLE_ENTITY_KINDS.includes('hostConfig'));

  const relativeExe = clone(host);
  relativeExe.executablePath = 'node';
  expectCode(() => validateHostConfig(relativeExe), ERROR_CODES.INVALID_FORMAT, '$.executablePath');

  const both = clone(host);
  both.environment[0].secretRef = 'secret://vault/node-env';
  expectCode(() => validateHostConfig(both), ERROR_CODES.INVALID_INPUT, '$.environment[0]');

  const inlineEnv = clone(host);
  inlineEnv.environment[0].value = 'sk-' + 'live-' + 'abcdefghijklmnopqrstuvwxyz123456';
  expectCode(() => validateHostConfig(inlineEnv), ERROR_CODES.INLINE_SECRET, '$.environment[0].value');

  const inlineSetting = clone(host);
  inlineSetting.settings = { password: 'hunter2' };
  expectCode(() => validateHostConfig(inlineSetting), ERROR_CODES.INLINE_SECRET, '$.settings.password');

  // Portable definitions can never carry the host record itself.
  const embedded = clone(fx.agentDefinition);
  embedded.inputSchema = { type: 'object', hostConfig: host };
  expectCode(() => validateAgentDefinition(embedded), ERROR_CODES.HOST_SPECIFIC_FIELD);
});

test('AgentVersion publication is immutable and content-addressed', () => {
  const version = fx.agentVersion;
  assert.ok(Object.isFrozen(version));
  assert.ok(Object.isFrozen(version.definition));
  assert.match(version.contentDigest, /^sha256:[0-9a-f]{64}$/);
  validateAgentVersion(JSON.parse(JSON.stringify(version)));

  assert.throws(() => { version.version = '2.0.0'; }, TypeError);

  const tampered = clone(version);
  tampered.definition = { ...tampered.definition, name: 'Tampered' };
  expectCode(() => validateAgentVersion(tampered), ERROR_CODES.DIGEST_MISMATCH, '$.contentDigest');

  const second = createAgentVersion({
    agentVersionId: 'agv_1',
    agentDefinitionId: 'agf_1',
    scope: scopeA,
    version: '1.0.0',
    definition: { ...clone(fx.agentDefinition), name: 'Different content' },
    publishedAt: T0,
    publishedBy: 'prn_owner',
  });
  expectCode(() => assertPublishedRevisionCompatible(version, second), ERROR_CODES.IMMUTABLE_REVISION);

  const identical = createAgentVersion({
    agentVersionId: version.agentVersionId,
    agentDefinitionId: version.agentDefinitionId,
    scope: version.scope,
    version: version.version,
    definition: clone(version.definition),
    publishedAt: version.publishedAt,
    publishedBy: version.publishedBy,
    changeSummary: version.changeSummary,
    provenance: clone(version.provenance),
    previousVersionId: version.previousVersionId,
  });
  assert.equal(identical.contentDigest, version.contentDigest);
  assert.equal(assertPublishedRevisionCompatible(version, identical), true);

  const next = createAgentVersion({
    agentVersionId: 'agv_2',
    agentDefinitionId: 'agf_1',
    scope: scopeA,
    version: '1.0.1',
    definition: clone(fx.agentDefinition),
    publishedAt: T1,
    publishedBy: 'prn_owner',
    previousVersionId: 'agv_1',
  });
  assert.equal(assertPublishedRevisionCompatible(version, next), false);
  assert.notEqual(next.contentDigest, version.contentDigest);

  // A version snapshot must keep its definition identity and scope.
  expectCode(() => createAgentVersion({
    agentVersionId: 'agv_3', agentDefinitionId: 'agf_other', scope: scopeA, version: '1.0.0',
    definition: clone(fx.agentDefinition), publishedAt: T0, publishedBy: 'prn_owner',
  }), ERROR_CODES.LINK_MISMATCH, '$.agentDefinitionId');
});

test('lifecycle axes remain distinct; readiness is not a release claim', () => {
  const fresh = createLifecycleState();
  assert.deepEqual(fresh, {
    implementation: 'stub', configuration: 'unconfigured', activation: 'inactive', verification: 'unverified', release: 'unreleased',
  });
  assert.equal(releaseReadiness(fresh).ready, false);
  assert.equal(releaseReadiness(fresh).blockers.length, 4);

  const implemented = createLifecycleState({ implementation: 'implemented' });
  assert.equal(implemented.implementation, 'implemented');
  assert.equal(implemented.configuration, 'unconfigured');
  assert.equal(implemented.activation, 'inactive');
  assert.equal(releaseReadiness(implemented).blockers.length, 3);

  const active = createLifecycleState({ implementation: 'implemented', configuration: 'configured', activation: 'active' });
  assert.equal(active.verification, 'unverified');
  assert.equal(releaseReadiness(active).ready, false);
  assert.deepEqual(releaseReadiness(active).blockers, ['verification:unverified']);

  const ready = createLifecycleState({ implementation: 'implemented', configuration: 'configured', activation: 'active', verification: 'verified' });
  assert.equal(releaseReadiness(ready).ready, true);
  assert.equal(ready.release, 'unreleased', 'verified readiness must not imply a release');
  assert.equal(Object.isFrozen(fresh), true);

  expectCode(() => createLifecycleState({ verification: 'done' }), ERROR_CODES.INVALID_FORMAT, '$.verification');

  const overstated = createLifecycleState({ release: 'production', verification: 'verified' });
  assert.equal(overstated.release, 'production');
  assert.equal(releaseReadiness(overstated).ready, false);
  assert.ok(releaseReadiness(overstated).blockers.includes('implementation:stub'));
  assert.ok(releaseReadiness(overstated).blockers.includes('configuration:unconfigured'));
  assert.ok(releaseReadiness(overstated).blockers.includes('activation:inactive'));
});

test('DeploymentManifest enforces promotion stage bounds and production guards', () => {
  validateDeploymentManifest(fx.deploymentManifest);
  const base = clone(fx.deploymentManifest);

  expectCode(() => createDeploymentManifest({
    ...base,
    deploymentManifestId: 'dpm_over',
    targetStage: 'staging',
    lifecycle: createLifecycleState({ implementation: 'implemented', configuration: 'configured', activation: 'active', verification: 'verified', release: 'production' }),
    rollback: { rollbackToVersionId: null, strategy: 'redeploy_previous', tested: true },
  }), ERROR_CODES.LIFECYCLE_INCONSISTENT, '$.lifecycle.release');

  expectCode(() => createDeploymentManifest({
    ...base,
    deploymentManifestId: 'dpm_prod1',
    targetStage: 'production',
    lifecycle: createLifecycleState({ implementation: 'implemented', configuration: 'configured', activation: 'active', verification: 'unverified', release: 'production' }),
    rollback: { rollbackToVersionId: null, strategy: 'redeploy_previous', tested: true },
  }), ERROR_CODES.LIFECYCLE_INCONSISTENT, '$.lifecycle');

  expectCode(() => createDeploymentManifest({
    ...base,
    deploymentManifestId: 'dpm_prod2',
    targetStage: 'production',
    lifecycle: createLifecycleState({ implementation: 'implemented', configuration: 'configured', activation: 'active', verification: 'verified', release: 'production' }),
    rollback: { rollbackToVersionId: 'agv_0', strategy: 'redeploy_previous', tested: false },
  }), ERROR_CODES.LIFECYCLE_INCONSISTENT, '$.rollback.tested');

  const productionValid = createDeploymentManifest({
    ...base,
    deploymentManifestId: 'dpm_prod3',
    targetStage: 'production',
    lifecycle: createLifecycleState({ implementation: 'implemented', configuration: 'configured', activation: 'active', verification: 'verified', release: 'production' }),
    rollback: { rollbackToVersionId: 'agv_0', strategy: 'redeploy_previous', tested: true },
  });
  validateDeploymentManifest(productionValid);
  assert.ok(Object.isFrozen(productionValid));

  const badPercent = clone(base);
  badPercent.rollout = { strategy: 'gradual', percent: 100 };
  expectCode(() => validateDeploymentManifest(badPercent), ERROR_CODES.OUT_OF_RANGE, '$.rollout.percent');

  const sameRollback = clone(base);
  sameRollback.rollback.rollbackToVersionId = 'agv_1';
  expectCode(() => validateDeploymentManifest(sameRollback), ERROR_CODES.POLICY_INCONSISTENT, '$.rollback.rollbackToVersionId');

  const duplicateHosts = clone(base);
  duplicateHosts.hostTargets = [base.hostTargets[0], base.hostTargets[0]];
  expectCode(() => validateDeploymentManifest(duplicateHosts), ERROR_CODES.DUPLICATE_ID, '$.hostTargets');
});

test('Workflow graph validates edges, terminals, reachability and bounded cycles', () => {
  validateWorkflowGraph(fx.workflow);
  assert.deepEqual(validateWorkflowGraph(fx.workflow), { nodes: 5, terminals: 1 });

  const clamped = clone(fx.workflow);
  clamped.nodes.find((node) => node.nodeId === 'n_loop').maxIterations = null;
  expectCode(() => validateWorkflow(clamped), ERROR_CODES.UNBOUNDED_CYCLE);

  const dangling = clone(fx.workflow);
  dangling.nodes[0].next = ['n_missing'];
  expectCode(() => validateWorkflow(dangling), ERROR_CODES.GRAPH_INVALID, '$.nodes[0].next[0]');

  const noTerminal = clone(fx.workflow);
  noTerminal.nodes = noTerminal.nodes.filter((node) => node.kind !== 'terminal');
  noTerminal.nodes.find((node) => node.nodeId === 'n_join').next = [];
  expectCode(() => validateWorkflow(noTerminal), ERROR_CODES.GRAPH_INVALID);

  const terminalEdge = clone(fx.workflow);
  terminalEdge.nodes.find((node) => node.nodeId === 'n_end').next = ['n_start'];
  expectCode(() => validateWorkflow(terminalEdge), ERROR_CODES.GRAPH_INVALID, '$.nodes[4].next');

  const deadEnd = clone(fx.workflow);
  deadEnd.nodes.push({ nodeId: 'n_dead', kind: 'transform', label: 'dead', next: [] });
  expectCode(() => validateWorkflow(deadEnd), ERROR_CODES.GRAPH_INVALID, '$.nodes');

  const duplicate = clone(fx.workflow);
  duplicate.nodes.push({ ...duplicate.nodes[3], nodeId: 'n_start' });
  expectCode(() => validateWorkflow(duplicate), ERROR_CODES.DUPLICATE_ID, '$.nodes');

  const missingAgentRef = clone(fx.workflow);
  delete missingAgentRef.nodes.find((node) => node.nodeId === 'n_agent').agentVersionId;
  expectCode(() => validateWorkflow(missingAgentRef), ERROR_CODES.GRAPH_INVALID, '$.nodes[1]');

  const scheduledNowhere = clone(fx.workflow);
  scheduledNowhere.trigger = { kind: 'schedule', reference: null };
  expectCode(() => validateWorkflow(scheduledNowhere), ERROR_CODES.POLICY_INCONSISTENT, '$.trigger.reference');

  const scheduled = clone(fx.workflow);
  scheduled.trigger = { kind: 'schedule', reference: 'sched_morning' };
  validateWorkflow(scheduled);
});

test('Skill compatibility is pinned to an explicit runtime version', () => {
  assert.equal(isSkillCompatible(fx.skill, '1.0.0'), true);
  assert.equal(isSkillCompatible(fx.skill, '1.5.0'), true);
  assert.equal(isSkillCompatible(fx.skill, '1.9.0'), true);
  assert.equal(isSkillCompatible(fx.skill, '2.0.0'), false);
  assert.equal(isSkillCompatible(fx.skill, '0.9.0'), false);

  const openEnded = clone(fx.skill);
  openEnded.compatibility.maximumRuntime = null;
  validateSkill(openEnded);
  assert.equal(isSkillCompatible(openEnded, '9.0.0'), true);

  const inverted = clone(fx.skill);
  inverted.compatibility = { minimumRuntime: '2.0.0', maximumRuntime: '1.0.0' };
  expectCode(() => validateSkill(inverted), ERROR_CODES.OUT_OF_RANGE, '$.compatibility');

  const prefix = clone(fx.skill);
  prefix.compatibility.maximumRuntime = '1.9.1';
  assert.equal(isSkillCompatible(prefix, '1.9.0'), true);
  assert.equal(isSkillCompatible(prefix, '1.9.2'), false);

  const deprecatedNoMessage = clone(fx.skill);
  deprecatedNoMessage.deprecation.deprecated = true;
  expectCode(() => validateSkill(deprecatedNoMessage), ERROR_CODES.POLICY_INCONSISTENT, '$.deprecation.message');

  const noneMixed = clone(fx.skill);
  noneMixed.sideEffects = ['none', 'read'];
  expectCode(() => validateSkill(noneMixed), ERROR_CODES.POLICY_INCONSISTENT, '$.sideEffects');

  const selfDependency = clone(fx.skill);
  selfDependency.dependencyRefs = [{ skillId: 'skl_1', version: '1.0.0' }];
  expectCode(() => validateSkill(selfDependency), ERROR_CODES.POLICY_INCONSISTENT, '$.dependencyRefs[0].skillId');
});

test('Team requires the supervisor to be a member and unique members', () => {
  validateTeam(fx.team);
  const noSupervisorMember = clone(fx.team);
  noSupervisorMember.members = [fx.team.members[1]];
  expectCode(() => validateTeam(noSupervisorMember), ERROR_CODES.LINK_MISMATCH, '$.supervisorAgentVersionId');

  const duplicateMember = clone(fx.team);
  duplicateMember.members = [fx.team.members[0], fx.team.members[0]];
  expectCode(() => validateTeam(duplicateMember), ERROR_CODES.DUPLICATE_ID, '$.members');

  const badDepth = clone(fx.team);
  badDepth.delegation.maxDepth = 0;
  expectCode(() => validateTeam(badDepth), ERROR_CODES.OUT_OF_RANGE, '$.delegation.maxDepth');

  const creates = createTeam({
    teamId: 'tem_2', scope: scopeA, name: 'Minimal', supervisorAgentVersionId: 'agv_1',
    members: [{ agentVersionId: 'agv_1', role: 'lead', maxConcurrent: 1 }],
    delegation: { maxDepth: 1, maxFanOut: 1, timeoutMs: 1000 },
    sharedBudget: { currency: 'USD', amountMinor: 0 },
  });
  assert.ok(Object.isFrozen(creates));
});

test('KnowledgeSource locator, retention, refresh and no-training invariants', () => {
  validateKnowledgeSource(fx.knowledgeSource);
  const training = clone(fx.knowledgeSource);
  training.trainingAllowed = true;
  expectCode(() => validateKnowledgeSource(training), ERROR_CODES.SCHEMA_MISMATCH, '$.trainingAllowed');

  const scheduledNoInterval = clone(fx.knowledgeSource);
  scheduledNoInterval.refresh = { mode: 'scheduled', intervalSeconds: null };
  expectCode(() => validateKnowledgeSource(scheduledNoInterval), ERROR_CODES.POLICY_INCONSISTENT, '$.refresh.intervalSeconds');

  const manualWithInterval = clone(fx.knowledgeSource);
  manualWithInterval.refresh = { mode: 'manual', intervalSeconds: 60 };
  expectCode(() => validateKnowledgeSource(manualWithInterval), ERROR_CODES.POLICY_INCONSISTENT, '$.refresh.intervalSeconds');

  const noScheme = clone(fx.knowledgeSource);
  noScheme.locator.ref = 'provider-faq.pdf';
  expectCode(() => validateKnowledgeSource(noScheme), ERROR_CODES.INVALID_FORMAT, '$.locator.ref');

  const scheduled = clone(fx.knowledgeSource);
  scheduled.refresh = { mode: 'scheduled', intervalSeconds: 3600 };
  validateKnowledgeSource(scheduled);
});

test('AgentDefinition invariants: memory, schedule, duplicates, input validation', () => {
  validateAgentDefinition(fx.agentDefinition);
  const noMemoryRetention = clone(fx.agentDefinition);
  noMemoryRetention.memory = { mode: 'none', retentionDays: 1 };
  expectCode(() => validateAgentDefinition(noMemoryRetention), ERROR_CODES.POLICY_INCONSISTENT, '$.memory.retentionDays');

  const memoryWithoutRetention = clone(fx.agentDefinition);
  memoryWithoutRetention.memory = { mode: 'session', retentionDays: 0 };
  expectCode(() => validateAgentDefinition(memoryWithoutRetention), ERROR_CODES.POLICY_INCONSISTENT, '$.memory.retentionDays');

  const scheduledNoRef = clone(fx.agentDefinition);
  scheduledNoRef.schedule = { mode: 'scheduled', scheduleRef: null };
  expectCode(() => validateAgentDefinition(scheduledNoRef), ERROR_CODES.POLICY_INCONSISTENT, '$.schedule.scheduleRef');

  const manualWithRef = clone(fx.agentDefinition);
  manualWithRef.schedule = { mode: 'manual', scheduleRef: 'sched_1' };
  expectCode(() => validateAgentDefinition(manualWithRef), ERROR_CODES.POLICY_INCONSISTENT, '$.schedule.scheduleRef');

  const duplicateSkill = clone(fx.agentDefinition);
  duplicateSkill.skillRefs = ['skl_1', 'skl_1'];
  expectCode(() => validateAgentDefinition(duplicateSkill), ERROR_CODES.DUPLICATE_ID, '$.skillRefs');

  const badSchema = clone(fx.agentDefinition);
  badSchema.inputSchema = { type: 'object', properties: { password: { type: 'string' } } };
  expectCode(() => validateAgentDefinition(badSchema), ERROR_CODES.INLINE_SECRET, '$.inputSchema.properties.password');

  const badTimeout = clone(fx.toolBinding);
  badTimeout.timeoutMs = 0;
  expectCode(() => validateToolBinding(badTimeout), ERROR_CODES.OUT_OF_RANGE, '$.timeoutMs');
});

test('PolicyDecision binds scope, operation, digest and runtime context', () => {
  validatePolicyDecision(fx.policyDecision);
  assert.ok(Object.isFrozen(fx.policyDecision));
  const noReason = clone(fx.policyDecision);
  noReason.reasons = [];
  expectCode(() => validatePolicyDecision(noReason), ERROR_CODES.OUT_OF_RANGE, '$.reasons');

  const badDecision = clone(fx.policyDecision);
  badDecision.decision = 'maybe';
  expectCode(() => validatePolicyDecision(badDecision), ERROR_CODES.INVALID_FORMAT, '$.decision');

  const badDigest = clone(fx.policyDecision);
  badDigest.operationDigest = 'sha256:nothex';
  expectCode(() => validatePolicyDecision(badDigest), ERROR_CODES.INVALID_FORMAT, '$.operationDigest');

  const crossScope = clone(fx.policyDecision);
  crossScope.scope = scopeB;
  expectCode(() => validateRunGraph({ ...graph, policyDecisions: [crossScope] }), ERROR_CODES.SCOPE_MISMATCH);

  const wrongContext = clone(fx.policyDecision);
  wrongContext.runtimeContextId = 'rtc_other';
  expectCode(() => validateRunGraph({ ...graph, policyDecisions: [wrongContext] }), ERROR_CODES.LINK_MISMATCH, '$.policyDecisions[0].runtimeContextId');
});

test('approval lifecycle: request, decide, consume once, revoke and expire', () => {
  const approval = fx.approval;
  validateApproval(approval);
  assert.equal(approval.status, 'pending');
  assert.equal(approval.singleUse, true);

  expectCode(() => decideApproval(approval, { decision: 'approved', decidedBy: 'prn_other', at: T10 }), ERROR_CODES.APPROVER_NOT_ALLOWED);
  expectCode(() => decideApproval(approval, { decision: 'approved', decidedBy: 'prn_owner', at: T10 }), ERROR_CODES.APPROVER_NOT_ALLOWED);
  expectCode(() => decideApproval(approval, { decision: 'approved', decidedBy: 'prn_approver', at: T30 }), ERROR_CODES.APPROVAL_STATE_INVALID);
  expectCode(() => decideApproval(approval, { decision: 'maybe', decidedBy: 'prn_approver', at: T10 }), ERROR_CODES.INVALID_INPUT);

  const approved = decideApproval(approval, { decision: 'approved', decidedBy: 'prn_approver', at: T10 });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.decidedBy, 'prn_approver');
  assert.equal(approval.status, 'pending', 'transition must not mutate the source record');
  assert.ok(Object.isFrozen(approved));

  expectCode(() => decideApproval(approved, { decision: 'rejected', decidedBy: 'prn_approver', at: T10 }), ERROR_CODES.APPROVAL_STATE_INVALID);
  expectCode(() => consumeApproval(approved, { at: T10, operationDigest: digestOf({ other: 'op' }) }), ERROR_CODES.APPROVAL_BINDING_MISMATCH);
  expectCode(() => consumeApproval(approved, { at: '2026-12-23T00:31:00.000Z' }), ERROR_CODES.APPROVAL_STATE_INVALID);

  const consumed = consumeApproval(approved, { at: T10, operationDigest: approved.operationDigest });
  assert.equal(consumed.status, 'consumed');
  assert.equal(consumed.consumedAt, T10);
  assert.equal(approved.status, 'approved');
  expectCode(() => consumeApproval(consumed, { at: T10 }), ERROR_CODES.APPROVAL_STATE_INVALID);

  const rejected = decideApproval(approval, { decision: 'rejected', decidedBy: 'prn_approver', at: T10 });
  assert.equal(rejected.status, 'rejected');
  expectCode(() => consumeApproval(rejected, { at: T10 }), ERROR_CODES.APPROVAL_STATE_INVALID);

  const revoked = revokeApproval(approved, { revokedBy: 'prn_owner', at: T10, reason: 'changed mind' });
  assert.equal(revoked.status, 'revoked');
  assert.equal(revoked.reason, 'changed mind');
  expectCode(() => revokeApproval(consumed, { revokedBy: 'prn_owner', at: T10 }), ERROR_CODES.APPROVAL_STATE_INVALID);
  expectCode(() => consumeApproval(revoked, { at: T10 }), ERROR_CODES.APPROVAL_STATE_INVALID);

  expectCode(() => expireApproval(approval, { at: T10 }), ERROR_CODES.APPROVAL_STATE_INVALID);
  const expired = expireApproval(approval, { at: T30 });
  assert.equal(expired.status, 'expired');
  expectCode(() => decideApproval(expired, { decision: 'approved', decidedBy: 'prn_approver', at: T30 }), ERROR_CODES.APPROVAL_STATE_INVALID);
});

test('approval validation rejects inconsistent or unbound records', () => {
  const approvedNoDecision = clone(fx.approval);
  approvedNoDecision.status = 'approved';
  expectCode(() => validateApproval(approvedNoDecision), ERROR_CODES.APPROVAL_STATE_INVALID, '$.status');

  const explicitApprovedNoApprover = { ...clone(fx.approval), status: 'approved', decidedBy: 'prn_approver', decidedAt: T10 };
  validateApproval(explicitApprovedNoApprover);

  const badWindow = clone(fx.approval);
  badWindow.expiresAt = '2026-12-22T00:00:00.000Z';
  expectCode(() => validateApproval(badWindow), ERROR_CODES.OUT_OF_RANGE, '$.expiresAt');

  const multiUse = clone(fx.approval);
  multiUse.singleUse = false;
  expectCode(() => validateApproval(multiUse), ERROR_CODES.SCHEMA_MISMATCH, '$.singleUse');

  const consumedNoTime = clone(fx.approval);
  consumedNoTime.status = 'consumed';
  consumedNoTime.decidedBy = 'prn_approver';
  consumedNoTime.decidedAt = T10;
  expectCode(() => validateApproval(consumedNoTime), ERROR_CODES.APPROVAL_STATE_INVALID, '$.consumedAt');

  const pendingConsumed = clone(fx.approval);
  pendingConsumed.consumedAt = T10;
  expectCode(() => validateApproval(pendingConsumed), ERROR_CODES.APPROVAL_STATE_INVALID, '$.consumedAt');

  const duplicateApprovers = clone(fx.approval);
  duplicateApprovers.approverIds = ['prn_approver', 'prn_approver'];
  expectCode(() => validateApproval(duplicateApprovers), ERROR_CODES.DUPLICATE_ID, '$.approverIds');
});

test('UsageEvent: idempotent key, honest unknown cost, period and refund links', () => {
  const event = fx.usageEvent;
  validateUsageEvent(event);
  const key = usageDedupeKey(event);
  assert.equal(key, 'tnt_alpha:wsp_main:usage_1');
  assert.equal(usageDedupeKey(JSON.parse(JSON.stringify(event))), key);
  assert.notEqual(usageDedupeKey({ ...event, scope: scopeB }), key);
  assert.notEqual(usageDedupeKey({ ...event, scope: scopeC }), key);
  assert.notEqual(usageDedupeKey({ ...event, idempotencyKey: 'usage_2' }), key);

  const unknownZero = clone(event);
  unknownZero.cost = { currency: 'USD', amountMinor: 0, basis: 'unknown' };
  expectCode(() => validateUsageEvent(unknownZero), ERROR_CODES.POLICY_INCONSISTENT, '$.cost.amountMinor');

  const measuredNull = clone(event);
  measuredNull.cost = { currency: 'USD', amountMinor: null, basis: 'measured' };
  expectCode(() => validateUsageEvent(measuredNull), ERROR_CODES.POLICY_INCONSISTENT, '$.cost.amountMinor');

  const unknownOk = clone(event);
  unknownOk.cost = { currency: 'USD', amountMinor: null, basis: 'unknown' };
  validateUsageEvent(unknownOk);

  const refundWrongKind = clone(event);
  refundWrongKind.usageEventId = 'usg_2';
  refundWrongKind.refundOf = 'usg_1';
  refundWrongKind.kind = 'model';
  expectCode(() => validateUsageEvent(refundWrongKind), ERROR_CODES.POLICY_INCONSISTENT, '$.kind');

  const refundOk = clone(refundWrongKind);
  refundOk.kind = 'credit';
  validateUsageEvent(refundOk);

  const selfRefund = clone(refundOk);
  selfRefund.refundOf = 'usg_2';
  expectCode(() => validateUsageEvent(selfRefund), ERROR_CODES.LINK_MISMATCH, '$.refundOf');

  const badPeriod = clone(event);
  badPeriod.billingPeriod = '2026-13';
  expectCode(() => validateUsageEvent(badPeriod), ERROR_CODES.INVALID_FORMAT, '$.billingPeriod');

  const unlinked = clone(event);
  unlinked.operationId = null;
  expectCode(() => validateUsageEvent(unlinked), ERROR_CODES.LINK_MISMATCH, '$.runId');

  const standalone = createUsageEvent({
    usageEventId: 'usg_3', scope: scopeA, kind: 'storage', quantity: 2.5, unit: 'gb_month',
    cost: { currency: 'USD', amountMinor: null, basis: 'unknown' }, occurredAt: T5, billingPeriod: '2026-12',
    idempotencyKey: 'storage_1',
  });
  validateUsageEvent(standalone);
  assert.equal(usageDedupeKey(standalone), 'tnt_alpha:wsp_main:storage_1');
});

test('Run graph validates Run, single owner/context, attempts, receipts, approvals, decisions and usage', () => {
  const counts = validateRunGraph(graph);
  assert.deepEqual(counts, {
    runId: 'run_1', attempts: 2, toolReceipts: 1, approvals: 1, usageEvents: 1, policyDecisions: 1,
  });

  // Wrong tenant or workspace in any linked record is rejected.
  const otherAttempt = clone(fx.attempt1);
  otherAttempt.scope = scopeC;
  expectCode(() => validateRunGraph({ ...graph, attempts: [otherAttempt, fx.attempt2] }), ERROR_CODES.SCOPE_MISMATCH, '$.attempts[0].scope');

  const otherReceipt = clone(fx.toolReceipt);
  otherReceipt.scope = scopeB;
  expectCode(() => validateRunGraph({ ...graph, toolReceipts: [otherReceipt] }), ERROR_CODES.SCOPE_MISMATCH, '$.toolReceipts[0].scope');

  const otherUsage = clone(fx.usageEvent);
  otherUsage.scope = scopeB;
  expectCode(() => validateRunGraph({ ...graph, usageEvents: [otherUsage] }), ERROR_CODES.SCOPE_MISMATCH, '$.usageEvents[0].scope');

  const otherApproval = clone(fx.approval);
  otherApproval.scope = scopeB;
  expectCode(() => validateRunGraph({ ...graph, approvals: [otherApproval] }), ERROR_CODES.SCOPE_MISMATCH, '$.approvals[0].scope');

  // A Run has exactly one execution owner/context.
  const conflictingOwner = clone(fx.runtimeContext);
  conflictingOwner.executionOwner = { kind: 'shall', ownerId: 'other_owner', ownerEpoch: 1 };
  expectCode(() => validateRunGraph({ ...graph, runtimeContext: conflictingOwner }), ERROR_CODES.EXECUTION_OWNER_CONFLICT);

  const otherContextId = clone(fx.runtimeContext);
  otherContextId.runtimeContextId = 'rtc_2';
  expectCode(() => validateRunGraph({ ...graph, runtimeContext: otherContextId }), ERROR_CODES.LINK_MISMATCH, '$.runtimeContext.runtimeContextId');

  const wrongRunContext = clone(fx.runtimeContext);
  wrongRunContext.runId = 'run_other';
  expectCode(() => validateRunGraph({ ...graph, runtimeContext: wrongRunContext }), ERROR_CODES.LINK_MISMATCH, '$.runtimeContext.runId');

  // attempt links
  const wrongRun = clone(fx.attempt1);
  wrongRun.runId = 'run_other';
  expectCode(() => validateRunGraph({ ...graph, attempts: [wrongRun, fx.attempt2] }), ERROR_CODES.LINK_MISMATCH, '$.attempts[0].runId');

  const wrongCorrelation = clone(fx.attempt1);
  wrongCorrelation.correlationId = 'cor_other';
  expectCode(() => validateRunGraph({ ...graph, attempts: [wrongCorrelation, fx.attempt2] }), ERROR_CODES.LINK_MISMATCH, '$.attempts[0].correlationId');

  const wrongRuntime = clone(fx.attempt1);
  wrongRuntime.runtimeContextId = 'rtc_other';
  expectCode(() => validateRunGraph({ ...graph, attempts: [wrongRuntime, fx.attempt2] }), ERROR_CODES.LINK_MISMATCH, '$.attempts[0].runtimeContextId');

  const duplicateNumber = clone(fx.attempt2);
  duplicateNumber.attemptId = 'att_3';
  duplicateNumber.operationId = 'op_a3';
  duplicateNumber.operationDigest = digestOf({ attempt: 'att_3' });
  duplicateNumber.attemptNumber = 1;
  expectCode(() => validateRunGraph({ ...graph, attempts: [fx.attempt1, duplicateNumber] }), ERROR_CODES.DUPLICATE_ID, '$.attempts');

  const wrongCount = clone(fx.run);
  wrongCount.attemptCount = 1;
  expectCode(() => validateRunGraph({ ...graph, run: wrongCount }), ERROR_CODES.LINK_MISMATCH, '$.attempts');

  const wrongCurrent = clone(fx.run);
  wrongCurrent.currentAttemptId = 'att_1';
  expectCode(() => validateRunGraph({ ...graph, run: wrongCurrent }), ERROR_CODES.LINK_MISMATCH, '$.run.currentAttemptId');

  const missingAttempt = clone(fx.run);
  missingAttempt.currentAttemptId = 'att_missing';
  expectCode(() => validateRunGraph({ ...graph, run: missingAttempt }), ERROR_CODES.LINK_MISMATCH, '$.run.currentAttemptId');

  // tool receipt links
  const badReceiptAttempt = clone(fx.toolReceipt);
  badReceiptAttempt.attemptId = 'att_missing';
  expectCode(() => validateRunGraph({ ...graph, toolReceipts: [badReceiptAttempt] }), ERROR_CODES.LINK_MISMATCH, '$.toolReceipts[0].attemptId');

  const badReceiptOperation = clone(fx.toolReceipt);
  badReceiptOperation.operationId = 'op_other';
  expectCode(() => validateRunGraph({ ...graph, toolReceipts: [badReceiptOperation] }), ERROR_CODES.LINK_MISMATCH, '$.toolReceipts[0].operationId');

  const badReceiptCorrelation = clone(fx.toolReceipt);
  badReceiptCorrelation.correlationId = 'cor_other';
  expectCode(() => validateRunGraph({ ...graph, toolReceipts: [badReceiptCorrelation] }), ERROR_CODES.LINK_MISMATCH, '$.toolReceipts[0].correlationId');

  // approval links
  const badApprovalDigest = clone(fx.approval);
  badApprovalDigest.operationDigest = digestOf({ other: 'digest' });
  expectCode(() => validateRunGraph({ ...graph, approvals: [badApprovalDigest] }), ERROR_CODES.APPROVAL_BINDING_MISMATCH, '$.approvals[0].operationDigest');

  const badApprovalOperation = clone(fx.approval);
  badApprovalOperation.operationId = 'op_other';
  expectCode(() => validateRunGraph({ ...graph, approvals: [badApprovalOperation] }), ERROR_CODES.LINK_MISMATCH, '$.approvals[0].operationId');

  const badApprovalAttempt = clone(fx.approval);
  badApprovalAttempt.attemptId = 'att_missing';
  expectCode(() => validateRunGraph({ ...graph, approvals: [badApprovalAttempt] }), ERROR_CODES.LINK_MISMATCH, '$.approvals[0].attemptId');

  // usage links
  const badUsageCorrelation = clone(fx.usageEvent);
  badUsageCorrelation.correlationId = 'cor_other';
  expectCode(() => validateRunGraph({ ...graph, usageEvents: [badUsageCorrelation] }), ERROR_CODES.LINK_MISMATCH, '$.usageEvents[0].correlationId');

  const badUsageAttempt = clone(fx.usageEvent);
  badUsageAttempt.attemptId = 'att_missing';
  expectCode(() => validateRunGraph({ ...graph, usageEvents: [badUsageAttempt] }), ERROR_CODES.LINK_MISMATCH, '$.usageEvents[0].attemptId');

  const badUsageOperation = clone(fx.usageEvent);
  badUsageOperation.operationId = 'op_other';
  expectCode(() => validateRunGraph({ ...graph, usageEvents: [badUsageOperation] }), ERROR_CODES.LINK_MISMATCH, '$.usageEvents[0].operationId');

  // policy decision links
  const badDecisionCorrelation = clone(fx.policyDecision);
  badDecisionCorrelation.correlationId = 'cor_other';
  expectCode(() => validateRunGraph({ ...graph, policyDecisions: [badDecisionCorrelation] }), ERROR_CODES.LINK_MISMATCH, '$.policyDecisions[0].correlationId');

  const badDecisionOperation = clone(fx.policyDecision);
  badDecisionOperation.operationId = 'op_other';
  expectCode(() => validateRunGraph({ ...graph, policyDecisions: [badDecisionOperation] }), ERROR_CODES.LINK_MISMATCH, '$.policyDecisions[0].operationId');

  // Attempt that exists in graph under another framework id is fine; unknown operation is not.
  const attemptDecision = clone(fx.policyDecision);
  attemptDecision.operationId = 'op_a2';
  validateRunGraph({ ...graph, policyDecisions: [attemptDecision] });
});

test('Run and Attempt state stays consistent (timestamps, attempt count, terminal states)', () => {
  validateRun(fx.run);
  validateAttempt(fx.attempt2);

  const runningWithEnd = clone(fx.attempt2);
  runningWithEnd.endedAt = T4;
  expectCode(() => validateAttempt(runningWithEnd), ERROR_CODES.POLICY_INCONSISTENT, '$.endedAt');

  const completedWithoutEnd = clone(fx.attempt2);
  completedWithoutEnd.status = 'completed';
  expectCode(() => validateAttempt(completedWithoutEnd), ERROR_CODES.POLICY_INCONSISTENT, '$.endedAt');

  const endBeforeStart = clone(fx.attempt1);
  endBeforeStart.endedAt = '2026-12-22T23:59:59.000Z';
  expectCode(() => validateAttempt(endBeforeStart), ERROR_CODES.OUT_OF_RANGE, '$.endedAt');

  const completed = createAttempt({
    attemptId: 'att_3', runId: 'run_1', scope: scopeA, attemptNumber: 3,
    operationId: 'op_a3', operationDigest: digestOf({ attempt: 'att_3' }), correlationId: 'cor_1', traceId: 'trc_1',
    runtimeContextId: 'rtc_1', agentVersionId: 'agv_1', status: 'completed', startedAt: T3, endedAt: T4,
    idempotencyKey: 'idem_3', inputDigest: digestOf({ input: 3 }), outcomeDigest: digestOf({ out: 3 }),
  });
  assert.equal(completed.status, 'completed');

  const runningNoAttempt = clone(fx.run);
  runningNoAttempt.status = 'queued';
  runningNoAttempt.attemptCount = 0;
  runningNoAttempt.currentAttemptId = null;
  validateRun(runningNoAttempt);
  runningNoAttempt.status = 'running';
  expectCode(() => validateRun(runningNoAttempt), ERROR_CODES.POLICY_INCONSISTENT, '$.status');

  const countMismatch = clone(fx.run);
  countMismatch.currentAttemptId = null;
  countMismatch.attemptCount = 2;
  expectCode(() => validateRun(countMismatch), ERROR_CODES.POLICY_INCONSISTENT, '$.attemptCount');

  const deadlineBad = clone(fx.run);
  deadlineBad.deadlineAt = '2026-12-22T23:59:00.000Z';
  expectCode(() => validateRun(deadlineBad), ERROR_CODES.OUT_OF_RANGE, '$.deadlineAt');

  const updatedEarly = clone(fx.run);
  updatedEarly.updatedAt = '2026-12-22T23:59:59.000Z';
  expectCode(() => validateRun(updatedEarly), ERROR_CODES.OUT_OF_RANGE, '$.updatedAt');
});

test('Evaluation cannot hide a critical failure or undeclared thresholds', () => {
  validateEvaluation(fx.evaluation);

  const withCritical = clone(fx.evaluation);
  withCritical.criticalFailures = [{ code: 'cross_tenant_disclosure', count: 1 }];
  expectCode(() => validateEvaluation(withCritical), ERROR_CODES.POLICY_INCONSISTENT, '$.criticalFailures');

  const undeclared = clone(fx.evaluation);
  undeclared.thresholdsPredeclared = false;
  expectCode(() => validateEvaluation(undeclared), ERROR_CODES.POLICY_INCONSISTENT, '$.thresholdsPredeclared');

  const failed = clone(withCritical);
  failed.outcome = 'failed';
  failed.thresholdsPredeclared = true;
  validateEvaluation(failed);

  const inconclusive = clone(fx.evaluation);
  inconclusive.outcome = 'inconclusive';
  inconclusive.thresholdsPredeclared = false;
  validateEvaluation(inconclusive);

  const orphanAttempt = clone(fx.evaluation);
  orphanAttempt.runId = null;
  expectCode(() => validateEvaluation(orphanAttempt), ERROR_CODES.LINK_MISMATCH, '$.attemptId');

  const wrongSubject = clone(fx.evaluation);
  wrongSubject.subject = { kind: 'agentVersion', id: 'skl_1' };
  expectCode(() => validateEvaluation(wrongSubject), ERROR_CODES.LINK_MISMATCH, '$.subject.id');

  const zeroSamples = clone(fx.evaluation);
  zeroSamples.sampleSize = 0;
  expectCode(() => validateEvaluation(zeroSamples), ERROR_CODES.OUT_OF_RANGE, '$.sampleSize');

  const invalidLocale = clone(fx.evaluation);
  invalidLocale.locale = 'Arabic';
  expectCode(() => validateEvaluation(invalidLocale), ERROR_CODES.INVALID_FORMAT, '$.locale');
});

test('the contract module is pure: no filesystem, network, clock or randomness', () => {
  const source = readFileSync(new URL('../src/agentStudioContracts.js', import.meta.url), 'utf8');
  for (const forbidden of ['Date.now', 'new Date', 'Math.random', 'randomUUID', 'randomBytes', "from 'node:fs'", "from 'node:http'", "from 'node:https'", 'fetch(', 'process.env']) {
    assert.equal(source.includes(forbidden), false, `contract module must not contain ${forbidden}`);
  }
  assert.equal(source.includes("from 'node:crypto'"), true);
  assert.equal(source.includes('export function createAgentDefinition'), true);
});

test('every exported constructor result is frozen and mutating a copy validates independently', () => {
  const copy = clone(fx.run);
  copy.status = 'cancelled';
  assert.equal(copy.status, 'cancelled');
  assert.equal(fx.run.status, 'running');
  validateRun(copy);
  validateRun(fx.run);
  assert.notEqual(copy, fx.run);

  const changed = createAgentDefinition({ ...clone(fx.agentDefinition), agentDefinitionId: 'agf_2', name: 'Other' });
  assert.ok(Object.isFrozen(changed));
  assert.notEqual(changed.name, fx.agentDefinition.name);

  // Mutating nested frozen input must fail instead of silently invalidating a snapshot.
  assert.throws(() => { fx.agentDefinition.inputSchema.type = 'array'; }, TypeError);
  assert.equal(fx.agentVersion.definition.inputSchema.type, 'object');

  // A deep JSON round-trip has no shared references with the frozen original.
  const plain = JSON.parse(JSON.stringify(fx.agentVersion));
  plain.definition.name = 'Local only';
  assert.equal(fx.agentVersion.definition.name, 'Receptionist');
  expectCode(() => validateAgentVersion(plain), ERROR_CODES.DIGEST_MISMATCH);
  // validateDocument does not mutate or freeze its caller's data
  const fresh = clone(fx.toolBinding);
  validateDocument(fresh);
  assert.equal(Object.isFrozen(fresh), false);
  assert.equal(JSON.stringify(fresh), JSON.stringify(fx.toolBinding));
});
