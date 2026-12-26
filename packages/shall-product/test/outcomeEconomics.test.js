import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { OutcomeEconomicsService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Economics project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');
    INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode) VALUES ('pr1','p1','Synthetic work','completed','execute');
    INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode) VALUES ('pr2','p2','Other work','completed','execute');`);
  return db;
}
const outcome = (overrides = {}) => ({ projectId: 'p1', promptId: 'pr1', outcomeType: 'verified_feature', agent: 'agent-a', provider: 'local', model: 'qwen', role: 'engineer', taskType: 'implementation', evidence: 'Test + browser evidence', verifiedBy: 'independent-reviewer', ...overrides });
const usage = (overrides = {}) => ({ projectId: 'p1', promptId: 'pr1', agent: 'agent-a', provider: 'local', model: 'qwen', role: 'engineer', taskType: 'implementation', costClass: 'actual_billed', amountUsd: 1.5, tokensInput: 1000, tokensOutput: 500, durationMs: 2000, retryCount: 1, evidence: 'Synthetic invoice/usage evidence', ...overrides });

test('outcome/usage records require evidence and keep cost classes distinct', () => {
  const svc = new OutcomeEconomicsService(setup());
  const o = svc.recordOutcome(outcome());
  assert.equal(o.outcomeType, 'verified_feature'); assert.equal(o.verifiedBy, 'independent-reviewer');
  assert.throws(() => svc.recordOutcome(outcome({ outcomeType: 'made_up' })), /invalid outcome type/);
  assert.throws(() => svc.recordOutcome(outcome({ evidence: '' })), /evidence/);
  assert.throws(() => svc.recordOutcome(outcome({ verifiedBy: '' })), /verifiedBy/);
  assert.throws(() => svc.recordOutcome(outcome({ promptId: 'pr2' })), /prompt not found/);
  assert.throws(() => svc.recordUsage(usage({ costClass: 'made_up' })), /invalid cost class/);
  assert.throws(() => svc.recordUsage(usage({ costClass: 'allocated_subscription', allocationMethod: null })), /allocationMethod/);
  assert.throws(() => svc.recordUsage(usage({ costClass: 'unavailable', amountUsd: 2 })), /must not include an amountUsd/);
  assert.throws(() => svc.recordUsage(usage({ amountUsd: undefined })), /amountUsd/);
  assert.throws(() => svc.recordUsage(usage({ evidence: '' })), /evidence/);
  assert.throws(() => svc.recordUsage(usage({ promptId: 'pr2' })), /prompt not found/);
  assert.equal(svc.listOutcomes({ projectId: 'p2' }).length, 0);
});

test('outcome analytics separate paid incremental spend from subscription allocation and local estimates', () => {
  const svc = new OutcomeEconomicsService(setup());
  svc.recordOutcome(outcome());
  svc.recordOutcome(outcome({ outcomeType: 'corrected_defect', agent: 'agent-b', occurredAt: '2026-12-20T10:00:00.000Z' }));
  svc.recordUsage(usage());
  svc.recordUsage(usage({ costClass: 'incremental_spend', amountUsd: 0.5, retryCount: 0 }));
  svc.recordUsage(usage({ costClass: 'existing_subscription', amountUsd: 20, retryCount: 0 }));
  svc.recordUsage(usage({ costClass: 'allocated_subscription', amountUsd: 2.5, allocationMethod: 'documented equal-share by approved task count', retryCount: 0 }));
  svc.recordUsage(usage({ costClass: 'local_estimated', amountUsd: 0.25, retryCount: 0 }));
  svc.recordUsage(usage({ costClass: 'unavailable', amountUsd: undefined, tokensInput: null, tokensOutput: null, retryCount: 0 }));
  const a = svc.analytics({ projectId: 'p1' });
  assert.equal(a.outcomes.totalVerified, 2); assert.equal(a.outcomes.byType.verified_feature, 1); assert.equal(a.outcomes.byType.corrected_defect, 1);
  assert.equal(a.usage.records, 6);
  assert.equal(a.usage.byCostClass.actual_billed.amountUsd, 1.5); assert.equal(a.usage.byCostClass.incremental_spend.amountUsd, 0.5);
  assert.equal(a.usage.byCostClass.existing_subscription.amountUsd, 20); assert.equal(a.usage.byCostClass.allocated_subscription.amountUsd, 2.5);
  assert.equal(a.usage.byCostClass.local_estimated.amountUsd, 0.25); assert.equal(a.usage.byCostClass.unavailable.count, 1); assert.equal(a.usage.byCostClass.unavailable.amountUsd, null);
  assert.equal(a.paidCostPerVerifiedOutcome, 1); assert.match(a.paidCostBasis, /Only actual_billed \+ incremental_spend/);
  assert.equal(a.usage.totalRetries, 1); assert.equal(a.usage.tokensInput, 5000); assert.equal(a.usage.recordsWithoutTokenCounts, 1);
  assert.equal(a.dataLimitations.unavailableCostRecords, 1);
  assert.equal(svc.analytics({ projectId: 'p2' }).outcomes.totalVerified, 0);
  assert.equal(svc.analytics({ projectId: 'p1', from: '2026-12-21T00:00:00Z' }).outcomes.totalVerified >= 0, true);
  assert.throws(() => svc.analytics({ projectId: 'p1', from: 'not-a-date' }), /from must be an ISO timestamp/);
  assert.throws(() => svc.analytics({ projectId: 'missing' }), /project not found/);
});

const captureBatch = (overrides = {}) => ({
  projectId: 'p1', sourceKind: 'provider_invoice', sourceReference: 'INV-2026-12',
  sourceUrl: 'https://billing.example.invalid/invoice/2026-12', evidence: 'Synthetic invoice PDF line items',
  currency: 'USD', capturedAt: '2026-12-20T12:00:00.000Z', recordedAt: '2026-12-20T12:00:00.000Z',
  rows: [
    { lineRef: 'L1', promptId: 'pr1', agent: 'agent-a', provider: 'local', model: 'qwen', role: 'engineer', taskType: 'implementation', costClass: 'actual_billed', amount: 1.5, tokensInput: 1000, tokensOutput: 500, durationMs: 2000, retryCount: 1, evidence: 'Line 1 synthetic invoice' },
    { lineRef: 'L2', provider: 'cloud', model: 'model-x', costClass: 'actual_billed', amount: 0.25, tokensInput: 10, tokensOutput: 5 },
    { lineRef: 'L3', provider: 'local', model: 'qwen', costClass: 'unavailable', tokensInput: null, tokensOutput: null },
  ],
  ...overrides,
});

function setupWorkflow() {
  const db = setup();
  db.exec(`
    INSERT INTO work_items (id, project_id, kind, title, stage) VALUES
      ('w1','p1','feature','First-pass feature','done'),
      ('w2','p1','feature','Reworked feature','done'),
      ('w3','p1','feature','Awaiting completion evidence','in_progress'),
      ('w4','p1','feature','Deleted item','done');
    UPDATE work_items SET deleted_at = '2026-12-19T00:00:00.000Z' WHERE id = 'w4';
    INSERT INTO prompt_runs (id, project_id, work_item_id, prompt_text, status, mode) VALUES
      ('pr3','p1','w1','First-pass work','completed','execute'),
      ('pr4','p1','w2','Reworked work','completed','execute'),
      ('pr5','p1','w3','Awaiting work','completed','execute'),
      ('pr7','p1','w4','Deleted work','completed','execute');
    INSERT INTO stage_transitions (id, work_item_id, from_stage, to_stage, actor, ts) VALUES
      ('st1','w1','in_progress','done','reviewer','2026-12-20T10:00:00.000Z'),
      ('st2','w2','in_progress','done','reviewer','2026-12-20T10:00:00.000Z'),
      ('st3','w2','done','reopened','reviewer','2026-12-20T11:00:00.000Z'),
      ('st4','w2','reopened','done','reviewer','2026-12-20T12:00:00.000Z'),
      ('st5','w3','backlog','in_progress','reviewer','2026-12-20T09:00:00.000Z');
  `);
  return db;
}

test('captured usage batches record explicit provenance with deterministic ids and idempotent replay', () => {
  const svc = new OutcomeEconomicsService(setup());
  const manual = svc.recordUsage(usage({ evidence: 'Owner-entered invoice', recordedAt: '2026-12-20T09:00:00.000Z' }));
  assert.equal(manual.provenance.mode, 'manual');
  assert.equal(manual.provenance.captured, false);
  assert.equal(manual.provenance.sourceKind, null);
  assert.equal(manual.createdBy, 'owner');
  assert.equal(manual.evidence, 'Owner-entered invoice');

  const first = svc.captureUsageBatch(captureBatch());
  assert.equal(first.insertedCount, 3);
  assert.equal(first.existingCount, 0);
  assert.equal(first.records.length, 3);
  for (const r of first.records) { assert.equal(r.createdBy, 'capture'); assert.equal(r.provenance.mode, 'captured'); assert.equal(r.provenance.captured, true); }
  const [l1, l2, l3] = first.records;
  assert.match(l1.id, /^ru_[0-9a-f]{20}$/);
  assert.equal(l1.evidence, 'Line 1 synthetic invoice');
  assert.equal(l1.amountUsd, 1.5);
  assert.deepEqual(l1.provenance, {
    mode: 'captured', captured: true, sourceKind: 'provider_invoice', sourceReference: 'INV-2026-12',
    sourceUrl: 'https://billing.example.invalid/invoice/2026-12', lineRef: 'L1', currency: 'USD',
    sourceAmount: 1.5, amountUsd: 1.5, converted: false, conversionEvidence: null, capturedAt: '2026-12-20T12:00:00.000Z',
  });
  assert.equal(l2.evidence, 'Synthetic invoice PDF line items');
  assert.equal(l2.provenance.lineRef, 'L2');
  assert.equal(l2.provenance.sourceAmount, 0.25);
  assert.equal(l2.provenance.amountUsd, 0.25);
  assert.equal(l2.promptId, null);
  assert.equal(l3.costClass, 'unavailable');
  assert.equal(l3.amountUsd, null);
  assert.equal(l3.provenance.currency, null);
  assert.equal(l3.provenance.sourceAmount, null);
  assert.equal(l3.provenance.amountUsd, null);
  assert.equal(l3.retryCount, 0);
  assert.equal(l1.recordedAt, '2026-12-20T12:00:00.000Z');
  assert.equal(l1.promptId, 'pr1');

  const replay = svc.captureUsageBatch({ ...captureBatch(), capturedAt: '2026-12-22T00:00:00.000Z' });
  assert.equal(replay.insertedCount, 0);
  assert.equal(replay.existingCount, 3);
  assert.deepEqual(replay.records.map((r) => r.id), first.records.map((r) => r.id));
  assert.equal(replay.records[0].provenance.capturedAt, '2026-12-20T12:00:00.000Z');
  assert.equal(svc.listUsage({ projectId: 'p1' }).length, 4);

  assert.throws(() => svc.captureUsageBatch({ ...captureBatch(), rows: [{ ...captureBatch().rows[0], amount: 1.6 }] }), /already recorded with different values/);
  assert.equal(svc.listUsage({ projectId: 'p1' }).length, 4);
  const reloaded = svc.listUsage({ projectId: 'p1' }).find((r) => r.id === l1.id);
  assert.equal(reloaded.amountUsd, 1.5);
  assert.equal(reloaded.provenance.mode, 'captured');

  const a = svc.analytics({ projectId: 'p1' });
  assert.equal(a.usage.records, 4);
  assert.equal(a.usage.provenance.manualRecords, 1);
  assert.equal(a.usage.provenance.capturedRecords, 3);
  assert.deepEqual(a.usage.provenance.capturedBySourceKind, { provider_invoice: 3 });
  assert.equal(a.usage.provenance.manualPaidCostUsd, 1.5);
  assert.equal(a.usage.provenance.capturedPaidCostUsd, 1.75);
});

test('captured non-USD amounts require owner-supplied USD conversion and conversion evidence', () => {
  const svc = new OutcomeEconomicsService(setup());
  svc.recordOutcome(outcome({ occurredAt: '2026-12-20T10:00:00.000Z' }));
  svc.recordOutcome(outcome({ occurredAt: '2026-12-20T11:00:00.000Z' }));
  const result = svc.captureUsageBatch(captureBatch({
    sourceReference: 'INV-EUR-1', currency: 'eur', capturedAt: '2026-12-20T12:00:00.000Z', recordedAt: '2026-12-20T12:00:00.000Z',
    rows: [{ lineRef: 'A', costClass: 'actual_billed', amount: 10, amountUsd: 10.8, conversionEvidence: 'Owner FX note: card statement converted EUR 10 to USD 10.80', tokensInput: 100, tokensOutput: 20 }],
  }));
  assert.equal(result.currency, 'EUR');
  const r = result.records[0];
  assert.equal(r.amountUsd, 10.8);
  assert.equal(r.provenance.currency, 'EUR');
  assert.equal(r.provenance.sourceAmount, 10);
  assert.equal(r.provenance.amountUsd, 10.8);
  assert.equal(r.provenance.converted, true);
  assert.match(r.provenance.conversionEvidence, /card statement/);

  assert.throws(() => svc.captureUsageBatch(captureBatch({ sourceReference: 'INV-EUR-2', currency: 'EUR', rows: [{ lineRef: 'B', costClass: 'actual_billed', amount: 10 }] })), /amountUsd is required for EUR captures/);
  assert.throws(() => svc.captureUsageBatch(captureBatch({ sourceReference: 'INV-EUR-3', currency: 'EUR', rows: [{ lineRef: 'C', costClass: 'actual_billed', amount: 10, amountUsd: 11 }] })), /conversionEvidence/);
  assert.throws(() => svc.captureUsageBatch(captureBatch({ sourceReference: 'INV-USD-1', rows: [{ lineRef: 'D', costClass: 'actual_billed', amount: 1, amountUsd: 2 }] })), /must equal amount for USD captures/);
  assert.equal(svc.listUsage({ projectId: 'p1' }).length, 1);
  const a = svc.analytics({ projectId: 'p1' });
  assert.equal(a.usage.byCostClass.actual_billed.amountUsd, 10.8);
  assert.equal(a.paidCostPerVerifiedOutcome, 5.4);
  assert.equal(a.usage.provenance.capturedPaidCostUsd, 10.8);
});

test('capture validation rejects malformed rows without partial writes', () => {
  const svc = new OutcomeEconomicsService(setup());
  const base = captureBatch();
  const row = base.rows[0];
  const capture = (extra) => svc.captureUsageBatch({ ...base, ...extra });
  assert.throws(() => svc.captureUsageBatch({ ...base, sourceKind: 'scraped' }), /invalid capture sourceKind/);
  assert.throws(() => capture({ sourceReference: '' }), /sourceReference/);
  assert.throws(() => capture({ evidence: '' }), /evidence/);
  assert.throws(() => capture({ sourceUrl: 'ftp://billing.example.invalid/x' }), /absolute http\(s\) URL/);
  assert.throws(() => capture({ currency: 'US' }), /three-letter ISO 4217/);
  assert.throws(() => capture({ rows: [] }), /non-empty array/);
  assert.throws(() => capture({ rows: 'not-rows' }), /non-empty array/);
  assert.throws(() => capture({ rows: Array.from({ length: 2001 }, (_, i) => ({ ...row, lineRef: `L${i}` })) }), /at most 2000/);
  assert.throws(() => capture({ rows: [null] }), /rows\[0\] must be an object/);
  assert.throws(() => capture({ rows: [{ ...row, currency: 'USD' }] }), /unknown field "currency"/);
  assert.throws(() => capture({ rows: [{ ...row, lineRef: '' }] }), /lineRef/);
  assert.throws(() => capture({ rows: [row, row] }), /duplicate lineRef/);
  assert.throws(() => capture({ rows: [{ ...row, costClass: 'made_up' }] }), /invalid cost class/);
  assert.throws(() => capture({ rows: [{ ...row, amount: undefined }] }), /rows\[0\]\.amount must be a non-negative number/);
  assert.throws(() => capture({ rows: [{ ...row, amount: -1 }] }), /non-negative number/);
  assert.throws(() => capture({ rows: [{ ...row, tokensInput: 1.5 }] }), /non-negative integer/);
  assert.throws(() => capture({ rows: [{ ...row, tokensOutput: -1 }] }), /non-negative integer/);
  assert.throws(() => capture({ rows: [{ ...row, retryCount: 2.5 }] }), /non-negative integer/);
  assert.throws(() => capture({ currency: null, rows: [{ ...row, lineRef: 'NO-CUR' }] }), /currency is required/);
  assert.throws(() => capture({ rows: [{ ...row, costClass: 'unavailable' }] }), /unavailable cost class must not include an amount/);
  assert.throws(() => capture({ rows: [{ ...row, costClass: 'allocated_subscription', allocationMethod: null }] }), /allocationMethod/);
  assert.throws(() => capture({ rows: [{ ...row, promptId: 'pr2' }] }), /prompt not found/);
  assert.throws(() => capture({ rows: [{ ...row, recordedAt: 'nope' }] }), /recordedAt must be an ISO timestamp/);
  assert.throws(() => capture({ rows: [row, { ...base.rows[1], amount: -5 }] }), /non-negative number/);
  assert.equal(svc.listUsage({ projectId: 'p1' }).length, 0);
  assert.equal(svc.captureUsageBatch(base).insertedCount, 3);
  assert.equal(svc.listUsage({ projectId: 'p1' }).length, 3);
});

test('provider/model joins aggregate tokens and paid cost deterministically while keeping non-paid classes separate', () => {
  const svc = new OutcomeEconomicsService(setupWorkflow());
  const at = '2026-12-20T10:30:00.000Z';
  svc.recordOutcome(outcome({ promptId: 'pr3', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr5', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr3', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr3', provider: 'local', model: 'qwen2', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr4', provider: 'cloud', model: 'model-x', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr4', provider: 'cloud', model: 'model-x', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: null, agent: null, provider: null, model: null, occurredAt: at }));

  svc.captureUsageBatch(captureBatch({
    sourceReference: 'INV-JOIN-1', recordedAt: '2026-12-20T12:00:00.000Z',
    rows: [
      { lineRef: 'J1', promptId: 'pr3', provider: 'local', model: 'qwen', costClass: 'actual_billed', amount: 0.1, tokensInput: 1000, tokensOutput: 500, retryCount: 1 },
      { lineRef: 'J2', promptId: 'pr4', provider: 'cloud', model: 'model-x', costClass: 'actual_billed', amount: 0.7, tokensInput: 3000, tokensOutput: 1000, retryCount: 2 },
      { lineRef: 'J3', promptId: 'pr3', provider: 'local', model: 'qwen', costClass: 'actual_billed', amount: 0.7, tokensInput: null, tokensOutput: 0, retryCount: 0 },
    ],
  }));
  svc.recordUsage(usage({ promptId: 'pr3', costClass: 'incremental_spend', amountUsd: 0.2, tokensInput: 200, tokensOutput: 100, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr4', costClass: 'existing_subscription', amountUsd: 20, tokensInput: null, tokensOutput: null, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr1', agent: null, provider: null, model: null, role: null, taskType: null, costClass: 'local_estimated', amountUsd: 0.25, tokensInput: 50, tokensOutput: 0, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr7', provider: 'local', model: 'qwen2', costClass: 'unavailable', amountUsd: undefined, tokensInput: null, tokensOutput: null, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));

  const a = svc.analytics({ projectId: 'p1' });
  const models = a.joins.attribution.byModel;
  assert.deepEqual(models.map((g) => [g.provider, g.model]), [['cloud', 'model-x'], ['local', 'qwen'], ['local', 'qwen2'], [null, null]]);
  assert.deepEqual(a.joins.attribution.byProvider.map((g) => g.provider), ['cloud', 'local', null]);

  const qwen = models.find((g) => g.model === 'qwen');
  assert.equal(qwen.outcomes, 3);
  assert.equal(qwen.usageRecords, 4);
  assert.equal(qwen.tokensInput, 1200);
  assert.equal(qwen.tokensOutput, 600);
  assert.equal(qwen.totalTokens, 1800);
  assert.equal(qwen.recordsWithoutTokenCounts, 1);
  assert.equal(qwen.totalRetries, 1);
  assert.equal(qwen.averageRetriesPerRecord, 0.25);
  assert.equal(qwen.paidCostUsd, 1);
  assert.equal(qwen.paidUsageRecords, 3);
  assert.equal(qwen.paidCostPerVerifiedOutcome, 0.333333);
  assert.equal(qwen.byCostClass.actual_billed.amountUsd, 0.8);
  assert.equal(qwen.byCostClass.incremental_spend.amountUsd, 0.2);
  assert.equal(qwen.byCostClass.existing_subscription.amountUsd, 20);
  assert.equal(qwen.provenance.manualRecords, 2);
  assert.equal(qwen.provenance.capturedRecords, 2);
  assert.equal(qwen.provenance.manualPaidCostUsd, 0.2);
  assert.equal(qwen.provenance.capturedPaidCostUsd, 0.8);

  const qwen2 = models.find((g) => g.model === 'qwen2');
  assert.equal(qwen2.outcomes, 1);
  assert.equal(qwen2.usageRecords, 1);
  assert.equal(qwen2.paidCostUsd, 0);
  assert.equal(qwen2.paidUsageRecords, 0);
  assert.equal(qwen2.paidCostPerVerifiedOutcome, null);
  assert.equal(qwen2.byCostClass.unavailable.count, 1);
  assert.equal(qwen2.byCostClass.unavailable.amountUsd, null);

  const local = a.joins.attribution.byProvider.find((g) => g.provider === 'local');
  assert.equal(local.outcomes, 4);
  assert.equal(local.usageRecords, 5);
  assert.equal(local.tokensInput, 1200);
  assert.equal(local.tokensOutput, 600);
  assert.equal(local.paidCostUsd, 1);
  assert.equal(local.paidCostPerVerifiedOutcome, 0.25);
  assert.equal(local.recordsWithoutTokenCounts, 2);
  assert.equal(local.provenance.capturedRecords, 2);
  assert.equal(local.provenance.manualRecords, 3);

  const unattributed = models[models.length - 1];
  assert.equal(unattributed.outcomes, 1);
  assert.equal(unattributed.usageRecords, 1);
  assert.equal(unattributed.paidCostUsd, 0);
  assert.equal(unattributed.paidCostPerVerifiedOutcome, null);
  assert.equal(unattributed.tokensInput, 50);
  assert.equal(unattributed.byCostClass.local_estimated.amountUsd, 0.25);

  assert.equal(a.usage.byCostClass.actual_billed.amountUsd, 1.5);
  assert.equal(a.usage.byCostClass.incremental_spend.amountUsd, 0.2);
  assert.equal(a.usage.byCostClass.existing_subscription.amountUsd, 20);
  assert.equal(a.usage.byCostClass.local_estimated.amountUsd, 0.25);
  assert.equal(a.usage.provenance.capturedRecords, 3);
  assert.equal(a.usage.provenance.manualRecords, 4);
  assert.equal(a.usage.provenance.capturedPaidCostUsd, 1.5);
  assert.equal(a.usage.provenance.manualPaidCostUsd, 0.2);
  assert.equal(a.paidCostPerVerifiedOutcome, 0.242857);
});

test('first-pass and rework workflow join uses work-item transitions and reports unlinked data', () => {
  const svc = new OutcomeEconomicsService(setupWorkflow());
  const at = '2026-12-20T10:30:00.000Z';
  svc.recordOutcome(outcome({ promptId: 'pr3', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr3', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr4', provider: 'cloud', model: 'model-x', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr4', provider: 'cloud', model: 'model-x', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr5', occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: null, occurredAt: at }));
  svc.recordOutcome(outcome({ promptId: 'pr7', provider: 'local', model: 'qwen2', occurredAt: at }));

  svc.captureUsageBatch(captureBatch({
    sourceReference: 'INV-FLOW-1', recordedAt: '2026-12-20T12:00:00.000Z',
    rows: [
      { lineRef: 'F1', promptId: 'pr3', provider: 'local', model: 'qwen', costClass: 'actual_billed', amount: 0.4, tokensInput: 1000, tokensOutput: 500, retryCount: 1 },
      { lineRef: 'F2', promptId: 'pr4', provider: 'cloud', model: 'model-x', costClass: 'actual_billed', amount: 1, tokensInput: 3000, tokensOutput: 1000, retryCount: 2 },
    ],
  }));
  svc.recordUsage(usage({ promptId: 'pr3', costClass: 'incremental_spend', amountUsd: 0.1, tokensInput: 200, tokensOutput: 100, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr4', costClass: 'existing_subscription', amountUsd: 20, tokensInput: null, tokensOutput: null, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr1', agent: null, provider: null, model: null, role: null, taskType: null, costClass: 'local_estimated', amountUsd: 0.25, tokensInput: 50, tokensOutput: 0, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr7', provider: 'local', model: 'qwen2', costClass: 'unavailable', amountUsd: undefined, tokensInput: null, tokensOutput: null, retryCount: 0, recordedAt: '2026-12-20T12:00:00.000Z' }));

  const a = svc.analytics({ projectId: 'p1' });
  const w = a.joins.workflow;
  assert.equal(w.outcomes.total, 7);
  assert.equal(w.outcomes.linked, 5);
  assert.equal(w.outcomes.unlinked, 2);
  assert.equal(w.outcomes.firstPass, 2);
  assert.equal(w.outcomes.rework, 2);
  assert.equal(w.outcomes.awaitingCompletionEvidence, 1);
  assert.equal(w.outcomes.firstPassRateDenominator, 4);
  assert.equal(w.outcomes.firstPassRate, 0.5);
  assert.equal(w.workItems.total, 3);
  assert.equal(w.workItems.firstPass, 1);
  assert.equal(w.workItems.rework, 1);
  assert.equal(w.workItems.awaitingCompletionEvidence, 1);
  assert.equal(w.workItems.firstPassRateDenominator, 2);
  assert.equal(w.workItems.firstPassRate, 0.5);
  assert.deepEqual(w.missing.outcomes, { noPrompt: 1, promptNotFoundInProject: 0, promptWithoutWorkItem: 0, workItemUnavailable: 1, total: 2 });
  assert.deepEqual(w.missing.usage, { noPrompt: 0, promptNotFoundInProject: 0, promptWithoutWorkItem: 1, workItemUnavailable: 1, total: 2 });

  assert.deepEqual(w.cohorts.first_pass, { outcomes: 2, workItems: 1, usageRecords: 2, tokensInput: 1200, tokensOutput: 600, totalTokens: 1800, paidCostUsd: 0.5, paidUsageRecords: 2, paidCostPerVerifiedOutcome: 0.25 });
  assert.deepEqual(w.cohorts.rework, { outcomes: 2, workItems: 1, usageRecords: 2, tokensInput: 3000, tokensOutput: 1000, totalTokens: 4000, paidCostUsd: 1, paidUsageRecords: 1, paidCostPerVerifiedOutcome: 0.5 });
  assert.deepEqual(w.cohorts.awaiting_completion_evidence, { outcomes: 1, workItems: 1, usageRecords: 0, tokensInput: 0, tokensOutput: 0, totalTokens: 0, paidCostUsd: 0, paidUsageRecords: 0, paidCostPerVerifiedOutcome: null });
  assert.deepEqual(w.cohorts.unlinked, { outcomes: 2, workItems: 0, usageRecords: 2, tokensInput: 50, tokensOutput: 0, totalTokens: 50, paidCostUsd: 0, paidUsageRecords: 0, paidCostPerVerifiedOutcome: null });

  assert.deepEqual(w.items.map((i) => i.workItemId), ['w1', 'w2', 'w3']);
  assert.equal(w.items[0].classification, 'first_pass');
  assert.equal(w.items[0].firstPass, true);
  assert.equal(w.items[0].firstDoneAt, '2026-12-20T10:00:00.000Z');
  assert.equal(w.items[0].reworkEvents, 0);
  assert.equal(w.items[0].outcomes, 2);
  assert.equal(w.items[0].usageRecords, 2);
  assert.equal(w.items[0].paidCostPerVerifiedOutcome, 0.25);
  assert.equal(w.items[1].classification, 'rework');
  assert.equal(w.items[1].firstPass, false);
  assert.equal(w.items[1].reworkEvents, 1);
  assert.equal(w.items[1].usageRecords, 2);
  assert.equal(w.items[1].paidCostUsd, 1);
  assert.equal(w.items[1].paidCostPerVerifiedOutcome, 0.5);
  assert.equal(w.items[2].classification, 'awaiting_completion_evidence');
  assert.equal(w.items[2].firstDoneAt, null);
  assert.equal(w.items[2].paidCostPerVerifiedOutcome, null);

  const qwen = a.joins.attribution.byModel.find((g) => g.model === 'qwen' && g.provider === 'local');
  assert.equal(qwen.outcomes, 4);
  assert.equal(qwen.paidCostUsd, 0.5);
  assert.equal(qwen.paidCostPerVerifiedOutcome, 0.125);
  assert.equal(qwen.provenance.capturedRecords, 1);
  assert.equal(qwen.provenance.capturedPaidCostUsd, 0.4);
  assert.equal(qwen.provenance.manualPaidCostUsd, 0.1);

  const standalone = svc.economicsJoins({ projectId: 'p1' });
  assert.deepEqual(standalone.workflow, a.joins.workflow);
  assert.deepEqual(standalone.attribution, a.joins.attribution);
  assert.equal(standalone.provenance.capturedRecords, 2);
  assert.equal(standalone.provenance.manualRecords, 4);
});

test('economics joins respect the analytics window and keep missing denominators null', () => {
  const svc = new OutcomeEconomicsService(setupWorkflow());
  svc.recordOutcome(outcome({ promptId: 'pr3', occurredAt: '2026-12-19T10:00:00.000Z' }));
  svc.recordOutcome(outcome({ promptId: 'pr3', occurredAt: '2026-12-21T10:00:00.000Z' }));
  svc.recordOutcome(outcome({ promptId: 'pr3', provider: 'local', model: 'no-usage', occurredAt: '2026-12-21T10:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr3', amountUsd: 0.5, tokensInput: 10, tokensOutput: 5, retryCount: 0, recordedAt: '2026-12-19T11:00:00.000Z' }));
  svc.recordUsage(usage({ promptId: 'pr3', amountUsd: 0.5, tokensInput: 20, tokensOutput: 10, retryCount: 0, recordedAt: '2026-12-21T11:00:00.000Z' }));

  const inWindow = svc.economicsJoins({ projectId: 'p1', from: '2026-12-21T00:00:00.000Z', to: '2026-12-21T23:59:59.000Z' });
  assert.equal(inWindow.attribution.byModel.length, 2);
  const qwen = inWindow.attribution.byModel.find((g) => g.model === 'qwen');
  assert.equal(qwen.outcomes, 1);
  assert.equal(qwen.usageRecords, 1);
  assert.equal(qwen.tokensInput, 20);
  assert.equal(qwen.tokensOutput, 10);
  assert.equal(qwen.paidCostUsd, 0.5);
  assert.equal(qwen.paidCostPerVerifiedOutcome, 0.5);
  const noUsage = inWindow.attribution.byModel.find((g) => g.model === 'no-usage');
  assert.equal(noUsage.outcomes, 1);
  assert.equal(noUsage.usageRecords, 0);
  assert.equal(noUsage.tokensInput, 0);
  assert.equal(noUsage.tokensOutput, 0);
  assert.equal(noUsage.paidCostUsd, 0);
  assert.equal(noUsage.paidUsageRecords, 0);
  assert.equal(noUsage.paidCostPerVerifiedOutcome, null);
  assert.equal(inWindow.workflow.outcomes.total, 2);
  assert.equal(inWindow.workflow.outcomes.firstPass, 2);
  assert.equal(inWindow.workflow.outcomes.firstPassRate, 1);
  assert.equal(inWindow.workflow.cohorts.first_pass.usageRecords, 1);
  assert.equal(inWindow.workflow.cohorts.first_pass.paidCostPerVerifiedOutcome, 0.25);

  const empty = svc.economicsJoins({ projectId: 'p1', from: '2027-01-01T00:00:00.000Z' });
  assert.equal(empty.attribution.byModel.length, 0);
  assert.equal(empty.attribution.byProvider.length, 0);
  assert.equal(empty.workflow.outcomes.total, 0);
  assert.equal(empty.workflow.outcomes.firstPassRate, null);
  assert.equal(empty.workflow.workItems.firstPassRate, null);
  assert.deepEqual(empty.workflow.items, []);
  assert.equal(empty.workflow.cohorts.first_pass.outcomes, 0);
  assert.equal(empty.workflow.cohorts.first_pass.paidCostPerVerifiedOutcome, null);
  assert.equal(empty.provenance.manualRecords, 0);
  assert.equal(empty.provenance.capturedRecords, 0);
  assert.throws(() => svc.economicsJoins({ projectId: 'p1', from: 'not-a-date' }), /from must be an ISO timestamp/);
  assert.throws(() => svc.economicsJoins({ projectId: 'missing' }), /project not found/);
});

test('join arithmetic rounds to micro-USD and never leaks floating point noise', () => {
  const svc = new OutcomeEconomicsService(setup());
  svc.recordOutcome(outcome({ promptId: 'pr1', occurredAt: '2026-12-20T10:00:00.000Z' }));
  svc.captureUsageBatch(captureBatch({
    sourceReference: 'ROUND-1', recordedAt: '2026-12-20T12:00:00.000Z',
    rows: [
      { lineRef: 'R1', promptId: 'pr1', provider: 'local', model: 'qwen', costClass: 'actual_billed', amount: 0.1 },
      { lineRef: 'R2', promptId: 'pr1', provider: 'local', model: 'qwen', costClass: 'incremental_spend', amount: 0.2 },
    ],
  }));
  const a = svc.analytics({ projectId: 'p1' });
  const qwen = a.joins.attribution.byModel.find((g) => g.model === 'qwen');
  assert.equal(qwen.paidCostUsd, 0.3);
  assert.equal(qwen.paidCostPerVerifiedOutcome, 0.3);
  assert.equal(a.usage.byCostClass.actual_billed.amountUsd, 0.1);
  assert.equal(a.usage.byCostClass.incremental_spend.amountUsd, 0.2);
  assert.equal(a.paidCostPerVerifiedOutcome, 0.3);
  svc.recordOutcome(outcome({ promptId: 'pr1', occurredAt: '2026-12-20T10:00:00.000Z' }));
  svc.recordOutcome(outcome({ promptId: 'pr1', occurredAt: '2026-12-20T10:00:00.000Z' }));
  const b = svc.analytics({ projectId: 'p1' });
  const qwenAfter = b.joins.attribution.byModel.find((g) => g.model === 'qwen');
  assert.equal(qwenAfter.paidCostUsd, 0.3);
  assert.equal(qwenAfter.paidCostPerVerifiedOutcome, 0.1);
});

test('W872 recordUsage optional idempotencyKey gives deterministic project-scoped ids, replay-safe no-ops and conflict errors', () => {
  const db = setup(); const svc = new OutcomeEconomicsService(db);
  const base = usage({ costClass: 'existing_subscription', amountUsd: 0, allocationMethod: 'local_ollama_unmetered', tokensInput: 123, tokensOutput: 45, durationMs: 350, retryCount: 0, evidence: 'W872 measured local usage evidence', createdBy: 'runtime:local-ollama' });
  const key = 'local-ollama:pr1:attempt-1:chat:qwen:call-1';
  const first = svc.recordUsage({ ...base, promptId: 'pr1', recordedAt: '2026-12-26T12:00:00.000Z', idempotencyKey: key });
  assert.match(first.id, /^ru_[0-9a-f]{24}$/);
  // Replay with the same usage facts (even with a later clock/recordedAt) returns the same row, no duplicate.
  const replay = svc.recordUsage({ ...base, promptId: 'pr1', recordedAt: '2026-12-26T12:00:05.000Z', idempotencyKey: key });
  assert.equal(replay.id, first.id);
  assert.equal(replay.recordedAt, first.recordedAt);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM resource_usage WHERE created_by = 'runtime:local-ollama'").get().c, 1);
  // Conflicting facts under the same key fail loudly and never overwrite.
  assert.throws(() => svc.recordUsage({ ...base, promptId: 'pr1', tokensInput: 999, recordedAt: '2026-12-26T12:00:00.000Z', idempotencyKey: key }), /different values for this idempotency key/);
  assert.equal(db.prepare('SELECT tokens_input FROM resource_usage WHERE id = ?').get(first.id).tokens_input, 123);
  // The key is project-scoped: the same key in another project is a distinct row (no cross-project id collision).
  const other = svc.recordUsage({ ...base, projectId: 'p2', promptId: 'pr2', recordedAt: '2026-12-26T12:00:00.000Z', idempotencyKey: key });
  assert.notEqual(other.id, first.id);
  assert.equal(other.projectId, 'p2');
  // A distinct actual attempt/call key records a second row.
  const secondCall = svc.recordUsage({ ...base, promptId: 'pr1', recordedAt: '2026-12-26T12:00:01.000Z', idempotencyKey: 'local-ollama:pr1:attempt-1:chat:qwen:call-2' });
  assert.notEqual(secondCall.id, first.id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 3);
  // Prompt attribution is still validated against the explicit project.
  assert.throws(() => svc.recordUsage({ ...base, promptId: 'pr2', recordedAt: '2026-12-26T12:00:00.000Z', idempotencyKey: 'local-ollama:pr1:attempt-1:chat:qwen:call-9' }), /prompt not found/);
  // Absent idempotencyKey keeps the historical random-id behaviour: two identical calls are two rows.
  const a = svc.recordUsage({ ...base, promptId: 'pr1', recordedAt: '2026-12-26T12:00:00.000Z' });
  const b = svc.recordUsage({ ...base, promptId: 'pr1', recordedAt: '2026-12-26T12:00:00.000Z' });
  assert.notEqual(a.id, b.id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 5);
  // Invalid key types/lengths are rejected before writing.
  assert.throws(() => svc.recordUsage({ ...base, promptId: 'pr1', idempotencyKey: 42 }), /idempotencyKey must be text/);
  assert.throws(() => svc.recordUsage({ ...base, promptId: 'pr1', idempotencyKey: 'x'.repeat(401) }), /idempotencyKey must be text/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 5);
});
