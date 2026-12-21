import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { WorkforceService } from '@shall/shall-workforce';
import { decideForRole } from '../src/roleRouting.js';
import { DEFAULT_COOLDOWN_MS, classifyProviderFailure } from '../src/failover.js';
import {
  routeForRoleWithFailover,
  classifyRunFailure,
  nextRecoveryProbe,
  PERSISTABLE_ROUTING_DECISIONS,
} from '../src/failoverRouting.js';

const NOW = Date.UTC(2026, 11, 21, 0, 0, 0);
const ROLE = 'backend-engineer'; // pref: kimi-cli -> claude -> codex -> ollama-local

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','P')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.y','O','org_owner')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','Ws')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage, classification) VALUES ('wi1','p1','task','Build API','backlog','internal')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage, classification) VALUES ('wi2','p1','task','Secret','backlog','confidential')").run();
  new WorkforceService(db).seed();
  return db;
}

function addLocal(db, identifier, total, kind = 'ollama-local') {
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status) VALUES (?,?,?,?,'authenticated')")
    .run(`prv_${identifier}`, 'u1', kind, 'Ollama');
  db.prepare("INSERT INTO models (id, provider_id, identifier, source, lifecycle) VALUES (?,?,?,'ollama','active')")
    .run(`m_${identifier}`, `prv_${identifier}`, identifier);
  if (total != null) {
    db.prepare("INSERT INTO model_scores (model_id, total, level) VALUES (?,?,'verified')").run(`m_${identifier}`, total);
  }
}

function addCli(db, kind, { unattended = true, id = `prv_${kind}` } = {}) {
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status, eligibility_json) VALUES (?,?,?,?,'authenticated',?)")
    .run(id, 'u1', kind, kind, JSON.stringify({ unattendedEligible: unattended }));
}

function decisionRowCount(db, workItemId) {
  return db.prepare('SELECT COUNT(*) c FROM routing_decisions WHERE work_item_id = ?').get(workItemId).c;
}

// ---------------------------------------------------------------------------
// Helpers: classifyRunFailure + nextRecoveryProbe
// ---------------------------------------------------------------------------

test('classifyRunFailure is a thin wrapper over classifyProviderFailure and keeps provider identity', () => {
  const cases = [
    ['claude', { exitCode: 1, output: 'You have exceeded your quota for this billing period' }, 'quota_exhausted'],
    ['claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests' }, 'rate_limited'],
    ['claude', { exitCode: 1, output: 'HTTP 401 Unauthorized' }, 'auth_required'],
    ['claude', { exitCode: 1, output: 'Your subscription has expired' }, 'subscription_expired'],
    ['claude', { exitCode: 1, output: 'account disabled by provider' }, 'disabled'],
    ['claude', { exitCode: 1, output: 'network is unreachable' }, 'offline'],
    ['claude', { exitCode: 1, output: 'server overloaded; try later' }, 'busy'],
    ['ollama-local', { exitCode: 137, output: 'process killed' }, 'degraded'],
    ['ollama-local', { signal: 'SIGKILL' }, 'degraded'],
    ['claude', { exitCode: 1, output: 'something odd happened' }, 'unknown'],
  ];
  for (const [provider, result, expected] of cases) {
    const wrapped = classifyRunFailure(provider, result);
    const direct = classifyProviderFailure({ ...result, provider });
    assert.equal(wrapped.state, expected, JSON.stringify(result));
    assert.equal(wrapped.provider, provider);
    assert.equal(wrapped.retryable, direct.retryable);
    assert.equal(wrapped.handoffRecommended, direct.handoffRecommended);
    assert.equal(wrapped.reason, direct.reason);
    assert.equal('retryAfterMs' in wrapped, 'retryAfterMs' in direct);
  }

  const rate = classifyRunFailure('claude', { output: 'HTTP 429 Too Many Requests\nRetry-After: 120' });
  assert.equal(rate.state, 'rate_limited');
  assert.equal(rate.retryAfterMs, 120_000);
  assert.equal(rate.provider, 'claude');

  const explicitlyDelayed = classifyRunFailure('claude', { exitCode: 1, output: 'ambiguous wording' });
  assert.equal(explicitlyDelayed.state, 'unknown');
  assert.equal('retryAfterMs' in explicitlyDelayed, false, 'unknown failures never invent a reset delay');

  const explicitRetryAfter = classifyRunFailure('claude', { output: 'nothing to classify', retryAfterMs: 7000 });
  assert.equal(explicitRetryAfter.retryAfterMs, 7000);

  const stateOverride = classifyRunFailure('claude', { state: 'available' });
  assert.equal(stateOverride.state, 'available');
  assert.equal(stateOverride.provider, 'claude');

  assert.equal('provider' in classifyRunFailure('', { output: 'HTTP 429' }), false);
});

test('nextRecoveryProbe schedules at or after the documented cooldown and never invents a reset', () => {
  const quota = classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota' });
  const defaultProbe = nextRecoveryProbe(quota, { now: NOW });
  assert.equal(defaultProbe.action, 'probe');
  assert.equal(defaultProbe.probe, true);
  assert.equal(defaultProbe.provider, 'claude');
  assert.equal(defaultProbe.state, 'quota_exhausted');
  assert.equal(defaultProbe.cooldownMs, DEFAULT_COOLDOWN_MS);
  assert.equal(defaultProbe.delayMs, DEFAULT_COOLDOWN_MS);
  assert.equal(defaultProbe.dueAt, NOW + 5 * 60 * 1000);
  assert.equal(defaultProbe.dueAt, NOW + DEFAULT_COOLDOWN_MS);
  assert.equal('retryAfterMs' in defaultProbe, false, 'quota exhaustion alone states no reset delay');

  const shorter = nextRecoveryProbe(quota, { now: NOW, cooldownMs: 60_000 });
  assert.equal(shorter.dueAt, NOW + 60_000);
  assert.ok(shorter.dueAt >= NOW + 60_000);

  const rate = classifyRunFailure('claude', { output: 'HTTP 429 Too Many Requests\nRetry-After: 600' });
  assert.equal(rate.retryAfterMs, 600_000);
  const explicitGoverns = nextRecoveryProbe(rate, { now: NOW, cooldownMs: 60_000 });
  assert.equal(explicitGoverns.retryAfterMs, 600_000);
  assert.equal(explicitGoverns.dueAt, NOW + 600_000, 'an explicit provider delay longer than cooldown governs');
  assert.ok(explicitGoverns.dueAt >= NOW + 60_000);

  const shortExplicit = classifyRunFailure('claude', { output: 'HTTP 429 Too Many Requests\nRetry-After: 10' });
  const cooldownWins = nextRecoveryProbe(shortExplicit, { now: NOW, cooldownMs: 120_000 });
  assert.equal(cooldownWins.dueAt, NOW + 120_000);

  const unknown = classifyRunFailure('claude', { exitCode: 1, output: 'ambiguous' });
  const unknownProbe = nextRecoveryProbe(unknown, { now: NOW, cooldownMs: 5000 });
  assert.equal(unknownProbe.state, 'unknown');
  assert.equal(unknownProbe.dueAt, NOW + 5000);
  assert.equal('retryAfterMs' in unknownProbe, false);

  const available = classifyRunFailure('claude', { state: 'available' });
  assert.equal(nextRecoveryProbe(available, { now: NOW }).action, 'none');
  assert.equal(nextRecoveryProbe(available, { now: NOW }).dueAt, null);

  assert.throws(() => nextRecoveryProbe(quota, {}), /now must be a finite number/);
});

// ---------------------------------------------------------------------------
// Normal route is unchanged and never enters failover
// ---------------------------------------------------------------------------

test('normal role route is unaffected, has no failover fields, and persists exactly like routeForRole', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addCli(db, 'kimi-cli');
  addCli(db, 'claude');

  const normal = decideForRole(db, 'wi1', ROLE);
  assert.equal(normal.decision, 'route_provider_cli');
  assert.equal(normal.capacity.kind, 'kimi-cli');

  const result = routeForRoleWithFailover(db, 'wi1', { roleSlug: ROLE, now: NOW });
  assert.equal(result.decision, normal.decision);
  assert.deepEqual(result.capacity, normal.capacity);
  assert.deepEqual(result.rationale, normal.rationale);
  assert.deepEqual(result.alternatives, normal.alternatives);
  assert.equal(result.chosenRole, ROLE);
  assert.equal(result.preserveWork, true);
  assert.equal('failover' in result, false);
  assert.equal('original' in result, false);
  assert.equal('waiting' in result, false);
  assert.equal(result.persisted, true);
  assert.match(result.persistedId, /^rd_/);

  const row = db.prepare('SELECT * FROM routing_decisions WHERE id = ?').get(result.persistedId);
  assert.equal(row.decision, normal.decision);
  assert.equal(row.work_item_id, 'wi1');
  assert.deepEqual(JSON.parse(row.capacity_json), normal.capacity);
  // JSON persistence drops undefined fields exactly as routeForRole's own insert does.
  assert.deepEqual(JSON.parse(row.alternatives_json), JSON.parse(JSON.stringify(normal.alternatives)));
  assert.equal(JSON.parse(row.rationale_json)[0], `role: ${ROLE}`);

  // persist:false is pure; no row appears.
  db.prepare('DELETE FROM routing_decisions').run();
  const dry = routeForRoleWithFailover(db, 'wi1', { roleSlug: ROLE, now: NOW, persist: false });
  assert.equal(dry.decision, normal.decision);
  assert.equal(dry.persisted, false);
  assert.equal(dry.persistedId, null);
  assert.match(dry.persistSkipReason, /persist:false/);
  assert.equal(decisionRowCount(db, 'wi1'), 0);
});

test('a classified "available" state is not a failure and returns the normal role route', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addCli(db, 'kimi-cli');
  const normal = decideForRole(db, 'wi1', ROLE);
  const result = routeForRoleWithFailover(db, 'wi1', {
    roleSlug: ROLE,
    failure: classifyRunFailure('kimi-cli', { state: 'available' }),
    now: NOW,
    persist: false,
  });
  assert.equal(result.decision, normal.decision);
  assert.deepEqual(result.capacity, normal.capacity);
  assert.equal('failover' in result, false);
  assert.equal(result.persisted, false);
});

// ---------------------------------------------------------------------------
// Failover selects the strongest eligible non-same-provider alternative
// ---------------------------------------------------------------------------

function healthyFailoverWorld() {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addLocal(db, 'gemma3:12b', 60);
  addCli(db, 'kimi-cli');
  addCli(db, 'claude');
  const health = {
    'local:qwen3-coder:30b': 'available',
    'local:gemma3:12b': 'available',
    'kimi-cli': 'available',
    'claude': 'available',
  };
  const capacity = {
    'local:qwen3-coder:30b': { currentLoad: 0.1 },
    'local:gemma3:12b': { currentLoad: 0.1 },
    'kimi-cli': { currentLoad: 0.1 },
    'claude': { currentLoad: 0.1 },
  };
  // claude would win on benchmark (99) but is the failed provider and must be excluded.
  const benchmarks = { 'kimi-cli': 85, claude: 99 };
  return { db, health, capacity, benchmarks };
}

test('quota, 429, expired-auth and expired-subscription failures fail over to the strongest eligible non-same-provider alternative', () => {
  const { db, health, capacity, benchmarks } = healthyFailoverWorld();
  const normal = decideForRole(db, 'wi1', ROLE);

  const failures = [
    ['quota', classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota for this billing period' }), 'quota_exhausted'],
    ['429', classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests' }), 'rate_limited'],
    ['expired auth', classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 401 Unauthorized' }), 'auth_required'],
    ['expired subscription', classifyRunFailure('claude', { exitCode: 1, output: 'Your subscription has expired' }), 'subscription_expired'],
  ];

  for (const [label, failure, state] of failures) {
    assert.equal(failure.state, state, label);
    const result = routeForRoleWithFailover(db, 'wi1', {
      roleSlug: ROLE,
      failure,
      now: NOW,
      health,
      capacity,
      benchmarks,
    });

    assert.equal(result.decision, 'failover', label);
    assert.equal(result.failover.decision, 'failover', label);
    assert.equal(result.failover.applied, true, label);
    assert.equal(result.failureState, state, label);

    // qwen scores 88.2 (quality 88, load 0.1); kimi scores 85.5 (85, load 0.1);
    // gemma scores 63. claude (99) is rejected as the failed provider.
    assert.equal(result.capacity.type, 'local_model', label);
    assert.equal(result.capacity.identifier, 'qwen3-coder:30b', label);
    assert.equal(result.capacity.modelId, 'm_qwen3-coder:30b', label);
    assert.equal(result.capacity.score, 88, label);
    assert.equal(result.chosenRole, ROLE, label);
    assert.equal(result.preserveWork, true, label);
    assert.equal(result.original.decision, normal.decision, label);
    assert.equal(result.original.roleSlug, ROLE, label);
    assert.equal(result.original.capacity.kind, normal.capacity.kind, label);

    assert.equal(result.failover.candidate.provider, 'ollama-local', label);
    assert.equal(result.failover.score, 88.2, label);
    assert.equal(result.failover.ranked.length, 3, label);
    assert.ok(result.failover.ranked.every((c) => c.provider !== 'claude'), label);
    const claudeRejection = result.failover.rejected.find((r) => r.provider === 'claude');
    assert.ok(claudeRejection, label);
    assert.ok(claudeRejection.reasons.some((r) => r.includes('same provider "claude"')), label);
    assert.ok(claudeRejection.reasons.some((r) => r.includes('no account rotation')), label);

    // alternatives (top level) list remaining eligible candidates, best first.
    assert.deepEqual(result.alternatives.map((a) => a.provider), ['kimi-cli', 'ollama-local'], label);
    assert.equal(result.alternatives[0].model, 'kimi-cli', label);
    assert.equal(result.alternatives[1].identifier, 'gemma3:12b', label);

    assert.ok(result.rationale.some((line) => line.includes(`provider failure state "${state}"`)), label);
    assert.ok(result.rationale.some((line) => line.includes('selected ollama-local/qwen3-coder:30b')), label);
    assert.ok(result.rationale.some((line) => line.includes('mandatory gates passed')), label);
    assert.ok(result.rationale.every((line) => typeof line === 'string' && line.length > 0), label);

    assert.equal(result.persisted, false, label);
    assert.equal(result.persistedId, null, label);
    assert.match(result.persistSkipReason, /not allowed by the routing_decisions CHECK constraint/, label);
    assert.equal(decisionRowCount(db, 'wi1'), 0, `${label} must not persist an unsupported enum`);
  }
});

test('a failure with an explicit long Retry-After carries that value honestly on the failover plan', () => {
  const { db, health, capacity, benchmarks } = healthyFailoverWorld();
  const failure = classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests\nRetry-After: 900' });
  assert.equal(failure.retryAfterMs, 900_000);
  const result = routeForRoleWithFailover(db, 'wi1', {
    roleSlug: ROLE, failure, now: NOW, health, capacity, benchmarks, persist: false,
  });
  assert.equal(result.decision, 'failover');
  assert.equal(result.failover.retryAfterMs, 900_000);
});

// ---------------------------------------------------------------------------
// Mandatory gates
// ---------------------------------------------------------------------------

test('paid-only alternatives are blocked by cost policy => waiting with recovery, persisted as allowed waiting enum', () => {
  const db = setup();
  addCli(db, 'paid-a');
  addCli(db, 'paid-b');
  const health = { 'paid-a': 'available', 'paid-b': 'available' };
  const benchmarks = { 'paid-a': 95, 'paid-b': 80 };
  // The DB has no cost column for providers; the caller supplies cost evidence.
  const evidence = { 'paid-a': { costClass: 'C' }, 'paid-b': { costClass: 'D' } };
  const failure = classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota' });

  const result = routeForRoleWithFailover(db, 'wi1', {
    roleSlug: ROLE, failure, now: NOW, health, benchmarks, evidence,
  });

  assert.equal(result.decision, 'waiting');
  assert.deepEqual(result.capacity, {});
  assert.equal(result.failover.decision, 'waiting');
  assert.equal(result.failover.applied, false);
  assert.equal(result.failover.candidate, null);
  assert.equal(result.failover.ranked.length, 0);
  assert.equal(result.failover.rejected.length, 2);
  assert.ok(result.failover.rejected.every((r) => r.reasons.some((x) => /\$0 policy|only A\/B permitted/.test(x))));
  assert.ok(result.failover.rejected.some((r) => r.reasons.some((x) => x.includes('cost class C'))));
  assert.ok(result.failover.rejected.some((r) => r.reasons.some((x) => x.includes('cost class D'))));
  assert.equal(result.original.roleSlug, ROLE);
  assert.equal(result.preserveWork, true);

  // Recovery for the failed original provider, at/after the documented cooldown.
  assert.equal(result.waiting.reason, result.failover.reason);
  assert.equal(result.waiting.recovery.action, 'probe');
  assert.equal(result.waiting.recovery.provider, 'claude');
  assert.equal(result.waiting.recovery.state, 'quota_exhausted');
  assert.equal(result.waiting.recovery.dueAt, NOW + DEFAULT_COOLDOWN_MS);
  assert.ok(result.waiting.recovery.dueAt >= NOW + DEFAULT_COOLDOWN_MS);
  assert.equal('retryAfterMs' in result.waiting.recovery, false, 'no quota reset is invented');

  assert.ok(result.rationale.some((line) => line.includes('provider failure state "quota_exhausted"')));
  assert.ok(result.rationale.some((line) => line.includes('no eligible alternative passed')));

  // 'waiting' IS an allowed routing_decisions value, so the audit row is written.
  assert.equal(result.persisted, true);
  const row = db.prepare('SELECT * FROM routing_decisions WHERE id = ?').get(result.persistedId);
  assert.equal(row.decision, 'waiting');
  assert.equal(JSON.parse(row.capacity_json).constructor, Object);
  assert.deepEqual(JSON.parse(row.capacity_json), {});
  assert.equal(JSON.parse(row.rationale_json)[0], `role: ${ROLE}`);
  assert.ok(JSON.parse(row.rationale_json).some((line) => line.includes('quota_exhausted')));
  assert.equal(decisionRowCount(db, 'wi1'), 1);
});

test('privacy: confidential work only ever fails over to local capacity; external alternatives are rejected with reasons', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addCli(db, 'kimi-cli');
  addCli(db, 'claude');
  const health = {
    'local:qwen3-coder:30b': 'available',
    'kimi-cli': 'available',
    'claude': 'available',
  };
  // External benchmarks are high, so only the privacy gate can stop them.
  const benchmarks = { 'kimi-cli': 99, claude: 99 };
  const failure = classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests' });

  const result = routeForRoleWithFailover(db, 'wi2', {
    roleSlug: ROLE, failure, now: NOW, health, benchmarks, persist: false,
  });

  assert.equal(result.decision, 'failover');
  assert.equal(result.capacity.type, 'local_model');
  assert.equal(result.capacity.identifier, 'qwen3-coder:30b');
  assert.equal(result.failureState, 'rate_limited');
  assert.ok(result.failover.ranked.every((c) => c.local === true && c.costClass === 'A'));
  assert.ok(result.failover.ranked.every((c) => c.provider !== 'kimi-cli' && c.provider !== 'claude'));
  const kimi = result.failover.rejected.find((r) => r.provider === 'kimi-cli');
  assert.ok(kimi, 'external provider must appear in rejected');
  assert.ok(kimi.reasons.some((r) => r.includes('classification "confidential"') && r.includes('local-only capacity')));
  assert.ok(result.rationale.some((line) => line.includes('classification "confidential"')));
  assert.equal(result.persisted, false);
});

test('privacy: confidential work with no healthy local alternative waits rather than going external', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88); // no health supplied => cannot be selected
  addCli(db, 'kimi-cli');
  const health = { 'kimi-cli': 'available' };
  const benchmarks = { 'kimi-cli': 99 };
  const failure = classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests' });

  const result = routeForRoleWithFailover(db, 'wi2', {
    roleSlug: ROLE, failure, now: NOW, health, benchmarks, persist: false,
  });

  assert.equal(result.decision, 'waiting');
  assert.deepEqual(result.capacity, {});
  assert.equal(result.failover.candidate, null);
  const external = result.failover.rejected.find((r) => r.provider === 'kimi-cli');
  assert.ok(external.reasons.some((r) => r.includes('local-only capacity')));
  const local = result.failover.rejected.find((r) => r.provider === 'ollama-local');
  assert.ok(local.reasons.some((r) => r.includes('health is "unknown"')));
  assert.ok(result.waiting.recovery);
  assert.equal(result.persisted, false);
});

test('explicit policy forbidding fallback => waiting (allowFailover:false, local-only role pref, narrowed cost classes)', () => {
  // (a) explicit policy switch says no fallback even though a strong alternative is eligible
  {
    const db = setup();
    addLocal(db, 'qwen3-coder:30b', 88);
    addCli(db, 'kimi-cli');
    const health = { 'local:qwen3-coder:30b': 'available', 'kimi-cli': 'available' };
    const benchmarks = { 'kimi-cli': 90 };
    const failure = classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota' });
    const result = routeForRoleWithFailover(db, 'wi1', {
      roleSlug: ROLE, failure, now: NOW, health, benchmarks, policy: { allowFailover: false }, persist: false,
    });
    assert.equal(result.decision, 'waiting');
    assert.equal(result.failover.decision, 'waiting');
    assert.equal(result.failover.originalDecision, 'failover');
    assert.equal(result.failover.applied, false);
    assert.equal(result.failover.candidate, null);
    assert.deepEqual(result.capacity, {});
    assert.match(result.waiting.reason, /allowFailover is false/);
    // kimi benchmark 90 (load unknown) outranks qwen 88 (load unknown) here.
    assert.equal(result.blockedCandidate.provider, 'kimi-cli');
    assert.ok(result.failover.ranked.length >= 1, 'eligible candidates remain visible as evidence');
    assert.ok(result.rationale.some((line) => line.includes('allowFailover is false')));
    assert.ok(result.failover.rationale.some((line) => line.includes('allowFailover is false')));
    assert.equal(result.persisted, false); // persist:false
  }

  // (b) role routing pref local_only forbids external fallback
  {
    const db = setup();
    addCli(db, 'kimi-cli');
    db.prepare("UPDATE routing_prefs SET local_only = 1 WHERE role_id = (SELECT id FROM agent_roles WHERE slug = ?)").run(ROLE);
    const failure = classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests' });
    const result = routeForRoleWithFailover(db, 'wi1', {
      roleSlug: ROLE, failure, now: NOW, health: { 'kimi-cli': 'available' }, benchmarks: { 'kimi-cli': 90 }, persist: false,
    });
    assert.equal(result.decision, 'waiting');
    const kimi = result.failover.rejected.find((r) => r.provider === 'kimi-cli');
    assert.ok(kimi.reasons.some((r) => r.includes('policy require local-only capacity')));
    assert.ok(result.rationale.some((line) => line.includes('local-only')));
  }

  // (c) explicit policy narrows allowed cost classes to A only; a B subscription alternative is blocked
  {
    const db = setup();
    addCli(db, 'kimi-cli');
    const failure = classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests' });
    const result = routeForRoleWithFailover(db, 'wi1', {
      roleSlug: ROLE, failure, now: NOW, health: { 'kimi-cli': 'available' }, benchmarks: { 'kimi-cli': 90 },
      policy: { allowedCostClasses: ['A'] }, persist: false,
    });
    assert.equal(result.decision, 'waiting');
    const kimi = result.failover.rejected.find((r) => r.provider === 'kimi-cli');
    assert.ok(kimi.reasons.some((r) => r.includes('cost class B is disabled by the narrowed policy')));
  }
});

test('mandatory gates: unattended eligibility, benchmark threshold, supplied health, and role ceiling', () => {
  const db = setup();
  addLocal(db, 'weak:7b', 40);
  addLocal(db, 'qwen3-coder:30b', 88);
  addLocal(db, 'unhealthy:30b', 95);
  addCli(db, 'codex', { unattended: false });
  addCli(db, 'kimi-cli');
  addCli(db, 'claude');
  addCli(db, 'unbenchmarked-cli');
  // Role minimum benchmark applies to failover as a floor.
  db.prepare("UPDATE routing_prefs SET min_benchmark = 70 WHERE role_id = (SELECT id FROM agent_roles WHERE slug = ?)").run(ROLE);

  const health = {
    'local:weak:7b': 'available',
    'local:qwen3-coder:30b': 'available',
    'local:unhealthy:30b': 'offline',
    'codex': 'available',
    'kimi-cli': 'available',
    'claude': 'available',
    'unbenchmarked-cli': 'available',
  };
  const benchmarks = { codex: 99, 'kimi-cli': 60, claude: 99, 'unbenchmarked-cli': null };
  const failure = classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota' });

  const result = routeForRoleWithFailover(db, 'wi1', {
    roleSlug: ROLE, failure, now: NOW, health, benchmarks, persist: false,
  });

  assert.equal(result.decision, 'failover');
  assert.equal(result.capacity.identifier, 'qwen3-coder:30b');
  const rejected = result.failover.rejected;
  const byProvider = (p) => rejected.find((r) => r.provider === p);
  assert.ok(byProvider('ollama-local') === undefined || byProvider('ollama-local').model !== 'qwen3-coder:30b');
  // local gates are reported per candidate index/provider/model
  const localRejections = rejected.filter((r) => r.provider === 'ollama-local');
  assert.ok(localRejections.some((r) => r.model === 'weak:7b' && r.reasons.some((x) => x.includes('quality 40 is below threshold 70'))));
  const unhealthy = localRejections.find((r) => r.model === 'unhealthy:30b');
  assert.ok(unhealthy && unhealthy.reasons.some((x) => x.includes('health is "offline"')));
  const codex = byProvider('codex');
  assert.ok(codex.reasons.some((x) => x.includes('eligibility is not verified')));
  const kimi = byProvider('kimi-cli');
  assert.ok(kimi.reasons.some((x) => x.includes('quality 60 is below threshold 70')));
  const unbenchmarked = byProvider('unbenchmarked-cli');
  assert.ok(unbenchmarked.reasons.some((x) => x.includes('quality is unknown')));
  const claude = byProvider('claude');
  assert.ok(claude.reasons.some((x) => x.includes('same provider "claude"')));
  assert.ok(result.rationale.some((line) => line.includes('mandatory gates passed for 1 of')));
  assert.equal(result.failover.ranked.length, 1);

  // unknown role ceiling still blocks failover for a role that may not receive the item
  const db2 = setup();
  addLocal(db2, 'qwen3-coder:30b', 88);
  db2.prepare("UPDATE routing_prefs SET max_classification = 'internal' WHERE role_id = (SELECT id FROM agent_roles WHERE slug = 'product-manager')").run();
  const ceilingFailure = classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests' });
  const ceiling = routeForRoleWithFailover(db2, 'wi2', {
    roleSlug: 'product-manager', failure: ceilingFailure, now: NOW,
    health: { 'local:qwen3-coder:30b': 'available' }, persist: false,
  });
  assert.equal(ceiling.decision, 'waiting');
  assert.deepEqual(ceiling.capacity, {});
  assert.equal(ceiling.failover, undefined);
  assert.ok(ceiling.rationale.some((line) => line.includes('failover blocked by role ceiling')));
  assert.ok(ceiling.waiting.reason.includes('may not receive classification'));
  assert.equal(ceiling.waiting.recovery.provider, 'claude');
  assert.equal(ceiling.waiting.recovery.dueAt, NOW + DEFAULT_COOLDOWN_MS);
});

// ---------------------------------------------------------------------------
// Same-provider exclusion + ambiguous failures
// ---------------------------------------------------------------------------

test('same provider is excluded when failure.provider matches; duplicate accounts of one provider never become alternatives', () => {
  const db = setup();
  // two authenticated accounts of the same provider kind
  addCli(db, 'claude', { id: 'prv_claude_account_1' });
  addCli(db, 'claude', { id: 'prv_claude_account_2' });
  addCli(db, 'kimi-cli');
  const health = { claude: 'available', 'kimi-cli': 'available' };
  const benchmarks = { claude: 99, 'kimi-cli': 70 };
  const failure = classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota' });

  const result = routeForRoleWithFailover(db, 'wi1', {
    roleSlug: ROLE, failure, now: NOW, health, benchmarks, persist: false,
  });
  assert.equal(result.decision, 'failover');
  assert.equal(result.capacity.type, 'provider_cli');
  assert.equal(result.capacity.kind, 'kimi-cli');
  assert.equal(result.failover.ranked.length, 1);
  assert.ok(result.failover.ranked.every((c) => c.provider !== 'claude'));
  assert.equal(result.failover.rejected.filter((r) => r.provider === 'claude').length, 1, 'accounts collapse to one candidate');
  assert.ok(result.failover.rejected[0].reasons.some((x) => x.includes('same provider "claude"')));

  // With the only other provider removed, work waits instead of retrying/rotating claude.
  const db2 = setup();
  addCli(db2, 'claude');
  addCli(db2, 'claude', { id: 'prv_claude_account_2' });
  const waiting = routeForRoleWithFailover(db2, 'wi1', {
    roleSlug: ROLE, failure, now: NOW, health: { claude: 'available' }, benchmarks: { claude: 99 }, persist: false,
  });
  assert.equal(waiting.decision, 'waiting');
  assert.deepEqual(waiting.capacity, {});
  assert.ok(waiting.failover.rejected.length === 1);
  assert.ok(waiting.failover.rejected[0].reasons.some((x) => x.includes('same provider "claude"')));
  assert.equal(waiting.failover.ranked.length, 0);
});

test('ambiguous unknown failures below threshold retry rather than switch; threshold or open circuit unlocks alternatives', () => {
  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addCli(db, 'kimi-cli');
  const health = { 'local:qwen3-coder:30b': 'available', 'kimi-cli': 'available' };
  const benchmarks = { 'kimi-cli': 99 };
  const failure = classifyRunFailure('claude', { exitCode: 1, output: 'unexpected thing happened' });
  assert.equal(failure.state, 'unknown');

  const base = { roleSlug: ROLE, failure, now: NOW, health, benchmarks };

  const retry = routeForRoleWithFailover(db, 'wi1', base);
  assert.equal(retry.decision, 'retry');
  assert.deepEqual(retry.capacity, {});
  assert.equal(retry.failureState, 'unknown');
  assert.equal(retry.failover.decision, 'retry');
  assert.equal(retry.failover.applied, false);
  assert.equal(retry.failover.unknownFailureCount, 0);
  assert.equal(retry.failover.unknownFailureThreshold, 3);
  assert.match(retry.waiting.reason, /unknown failure count 0 is below threshold 3/);
  assert.match(retry.waiting.reason, /do not immediately switch/);
  assert.equal(retry.waiting.recovery.state, 'unknown');
  assert.equal(retry.waiting.recovery.provider, 'claude');
  assert.equal(retry.waiting.recovery.dueAt, NOW + DEFAULT_COOLDOWN_MS);
  assert.equal('retryAfterMs' in retry.waiting.recovery, false);
  assert.ok(retry.rationale.some((line) => line.includes('state remains unknown')));
  assert.equal(retry.persisted, false, 'retry is not a routing_decisions enum value');
  assert.equal(retry.persistedId, null);
  assert.match(retry.persistSkipReason, /not allowed by the routing_decisions CHECK constraint/);
  assert.equal(decisionRowCount(db, 'wi1'), 0);

  const below = routeForRoleWithFailover(db, 'wi1', { ...base, consecutiveFailures: 2, persist: false });
  assert.equal(below.decision, 'retry');
  assert.equal(below.failover.unknownFailureCount, 2);
  assert.match(below.waiting.reason, /below threshold 3/);

  const atThreshold = routeForRoleWithFailover(db, 'wi1', { ...base, consecutiveFailures: 3, persist: false });
  assert.equal(atThreshold.decision, 'failover');
  assert.equal(atThreshold.capacity.kind, 'kimi-cli');
  assert.equal(atThreshold.failover.unknownFailureCount, 3);

  const openCircuit = routeForRoleWithFailover(db, 'wi1', { ...base, consecutiveFailures: 0, circuitOpen: true, persist: false });
  assert.equal(openCircuit.decision, 'failover');
  assert.equal(openCircuit.capacity.kind, 'kimi-cli');

  const customThreshold = routeForRoleWithFailover(db, 'wi1', {
    ...base, consecutiveFailures: 2, policy: { unknownFailureThreshold: 2 }, persist: false,
  });
  assert.equal(customThreshold.decision, 'failover');
  assert.equal(customThreshold.failover.unknownFailureThreshold, 2);
});

// ---------------------------------------------------------------------------
// Persistence enum guard
// ---------------------------------------------------------------------------

test('no persisted decision for unsupported enum: DB CHECK rejects failover/retry and the layer writes nothing for them', () => {
  assert.deepEqual([...PERSISTABLE_ROUTING_DECISIONS], ['route_local_model', 'route_provider_cli', 'queued_handoff', 'waiting']);

  const db = setup();
  addLocal(db, 'qwen3-coder:30b', 88);
  addCli(db, 'kimi-cli');
  const base = {
    roleSlug: ROLE, now: NOW,
    health: { 'local:qwen3-coder:30b': 'available', 'kimi-cli': 'available' },
    benchmarks: { 'kimi-cli': 90 },
  };
  const quota = classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota' });

  // default persist:true — failover is still returned as a plan, not written.
  const success = routeForRoleWithFailover(db, 'wi1', { ...base, failure: quota });
  assert.equal(success.decision, 'failover');
  assert.equal(success.persisted, false);
  assert.equal(success.persistedId, null);
  assert.match(success.persistSkipReason, /decision "failover" is not allowed/);
  assert.equal(decisionRowCount(db, 'wi1'), 0);

  const unknown = classifyRunFailure('claude', { exitCode: 1, output: 'ambiguous' });
  const retry = routeForRoleWithFailover(db, 'wi1', { ...base, failure: unknown });
  assert.equal(retry.decision, 'retry');
  assert.equal(retry.persisted, false);
  assert.match(retry.persistSkipReason, /decision "retry" is not allowed/);
  assert.equal(decisionRowCount(db, 'wi1'), 0);

  // The decision column genuinely does not accept these enum values.
  for (const bad of ['failover', 'retry']) {
    assert.throws(() => {
      db.prepare(`INSERT INTO routing_decisions (id, work_item_id, decision, capacity_json, rationale_json, alternatives_json)
                  VALUES (?,?,?,'{}','[]','[]')`).run(`rd_bad_${bad}`, 'wi1', bad);
    }, /CHECK constraint failed/);
  }

  // waiting is the one failover-branch outcome that genuinely maps to the enum and IS written.
  const blocked = routeForRoleWithFailover(db, 'wi1', {
    ...base, failure: quota, policy: { allowFailover: false },
  });
  assert.equal(blocked.decision, 'waiting');
  assert.equal(blocked.persisted, true);
  assert.equal(decisionRowCount(db, 'wi1'), 1);
  const row = db.prepare('SELECT * FROM routing_decisions WHERE id = ?').get(blocked.persistedId);
  assert.equal(row.decision, 'waiting');
  assert.equal(JSON.parse(row.rationale_json)[0], `role: ${ROLE}`);
  assert.ok(JSON.parse(row.rationale_json).some((line) => line.includes('provider failure state "quota_exhausted"')));
  assert.ok(JSON.parse(row.alternatives_json).length >= 1);
});
