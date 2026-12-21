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
