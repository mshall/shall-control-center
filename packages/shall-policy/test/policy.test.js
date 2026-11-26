import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { PolicyEngine, DECISION, DEFAULT_EXECUTION_POLICIES } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage) VALUES ('wi1','p1','task','T','in_progress')").run();
  return new PolicyEngine(db);
}

test('defaults: $0 additional spend, paid fallback disabled (spec §42)', () => {
  assert.equal(DEFAULT_EXECUTION_POLICIES.additionalSpendingCents, 0);
  assert.equal(DEFAULT_EXECUTION_POLICIES.paidApiFallback, 'DISABLED');
  assert.equal(DEFAULT_EXECUTION_POLICIES.cloudWorkers, 'DISABLED');
  assert.equal(DEFAULT_EXECUTION_POLICIES.provider, 'AUTO');
  assert.equal(DEFAULT_EXECUTION_POLICIES.localInferencePreference, 'LOCAL_FIRST');
});

test('categories A and B are allowed by default; C–F wait at $0 budget', () => {
  const p = setup();
  assert.equal(p.checkExecution({ category: 'A', scope: 'tenant', scopeId: 't1' }).decision, DECISION.ALLOW);
  assert.equal(p.checkExecution({ category: 'B', scope: 'tenant', scopeId: 't1' }).decision, DECISION.ALLOW);
  for (const c of ['C', 'D', 'E', 'F']) {
    const r = p.checkExecution({ category: c, scope: 'tenant', scopeId: 't1' });
    assert.equal(r.decision, DECISION.WAITING, `${c} must wait, never auto-allow`);
  }
});

test('scoped authorization enables a paid category until expiry/revocation; estimate cap enforced', () => {
  const p = setup();
  p.getPolicy('tenant', 't1'); // materialize the policy row before overriding budget
  p.db.prepare("UPDATE spending_policies SET monthly_additional_budget_cents = 1000 WHERE scope='tenant' AND scope_id='t1'").run();
  const future = new Date(Date.now() + 3600_000).toISOString();
  const id = p.authorizeSpending({ scope: 'tenant', scopeId: 't1', category: 'C', maxAmountCents: 500, expiresAt: future, approvedBy: 'u1' });
  assert.equal(p.checkExecution({ category: 'C', scope: 'tenant', scopeId: 't1', estimatedCostCents: 400 }).decision, DECISION.ALLOW);
  assert.equal(p.checkExecution({ category: 'C', scope: 'tenant', scopeId: 't1', estimatedCostCents: 600 }).decision, DECISION.REQUIRE_AUTHORIZATION);
  assert.equal(p.checkExecution({ category: 'D', scope: 'tenant', scopeId: 't1' }).decision, DECISION.REQUIRE_AUTHORIZATION);
  p.revokeAuthorization(id);
  assert.equal(p.checkExecution({ category: 'C', scope: 'tenant', scopeId: 't1' }).decision, DECISION.REQUIRE_AUTHORIZATION);
});

test('open-ended and non-positive authorizations are rejected', () => {
  const p = setup();
  assert.throws(() => p.authorizeSpending({ scope: 'tenant', scopeId: 't1', category: 'C', maxAmountCents: 100, expiresAt: '2020-01-01', approvedBy: 'u1' }), /future/);
  assert.throws(() => p.authorizeSpending({ scope: 'tenant', scopeId: 't1', category: 'C', maxAmountCents: 0, expiresAt: '2099-01-01', approvedBy: 'u1' }), /positive/);
  assert.throws(() => p.authorizeSpending({ scope: 'tenant', scopeId: 't1', category: 'A', maxAmountCents: 100, expiresAt: '2099-01-01', approvedBy: 'u1' }), /C–F/);
});

test('quota exhaustion: no paid fallback — task moves to waiting state with audit trail (spec §47)', () => {
  const p = setup();
  const r = p.handleQuotaExhaustion({ scope: 'tenant', scopeId: 't1', workItemId: 'wi1' });
  assert.equal(r.decision, DECISION.WAITING);
  assert.equal(p.db.prepare("SELECT stage FROM work_items WHERE id='wi1'").get().stage, 'waiting_for_authorized_execution_capacity');
  const t = p.db.prepare("SELECT * FROM stage_transitions WHERE work_item_id='wi1'").get();
  assert.match(t.evidence_json, /paid fallback disabled/);
});

test('cost records require source and actual/estimated distinction (never fabricated)', () => {
  const p = setup();
  assert.throws(() => p.recordCost({ amountCents: 1, kind: 'actual' }), /source/);
  assert.throws(() => p.recordCost({ source: 'aws', amountCents: 1, kind: 'guess' }), /actual.*estimated/);
  p.recordCost({ source: 'aws-ce-api', category: 'D', amountCents: 0, kind: 'actual' });
  assert.equal(p.db.prepare('SELECT COUNT(*) c FROM cost_records').get().c, 1);
});
