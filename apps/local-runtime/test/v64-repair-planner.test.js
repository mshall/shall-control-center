// V6.4 O03 — pure safe repair planner for diagnostics.
//
// All fixtures are synthetic; the module is pure, so these tests exercise no
// filesystem, network, process or clock I/O. Every expected path below is a
// fake absolute path that only exists in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  planRepairs,
  validateRepairPlan,
  serializeRepairPlan,
  parseRepairPlan,
  formatRepairPlan,
  redactText,
  issuesFromDiagnostics,
  RepairPlannerError,
  REPAIR_PLAN_SCHEMA_VERSION,
  REPAIR_PLAN_KIND,
  PLAN_STATUSES,
  ACTION_STATES,
  REPAIR_ACTION_KINDS,
  REPAIR_ISSUE_CODES,
  REPAIR_ISSUE_RECIPES,
  MANUAL_GUIDANCE_KEYS,
  DEFAULT_REPAIR_POLICY,
  REPAIR_PLANNER_LIMITS,
} from '../src/repairPlanner.js';

const NOW = '2026-12-22T00:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIB = 1024 * 1024;
const CONFIRMED_AT = '2026-12-22T00:01:00.000Z';
const VERIFIED_AT = '2026-12-22T00:00:30.000Z';

const ROOTS = Object.freeze({
  dataDir: '/srv/shall/data',
  backupDir: '/srv/shall/backups',
  runDir: '/srv/shall/run',
  logDir: '/srv/shall/logs',
  cacheDir: '/srv/shall/cache',
  tempDir: '/srv/shall/tmp',
});

function fileObs(path, extra = {}) {
  return { path, realPath: path, exists: true, isSymlink: false, isFile: true, bytes: 100, ...extra };
}

function defaultObservations() {
  const pidPath = `${ROOTS.runDir}/local-runtime.json`;
  const lockPath = `${ROOTS.runDir}/local-runtime.lock`;
  const logPath = `${ROOTS.logDir}/local-runtime.log`;
  const cachePath = `${ROOTS.cacheDir}/fetch-abc.bin`;
  const tempPath = `${ROOTS.tempDir}/scratch.tmp`;
  return {
    pidMetadata: { ...fileObs(pidPath, { bytes: 180 }), schemaVersion: 1, pid: 4242, state: 'running', pidAlive: false },
    lockFile: { ...fileObs(lockPath, { bytes: 42 }), ownerPid: 4243, ownerAlive: false },
    logs: [fileObs(logPath, { bytes: 8 * MIB })],
    cacheEntries: [fileObs(cachePath, { bytes: 4096, mtimeMs: NOW_MS - 8 * DAY })],
    tempEntries: [fileObs(tempPath, { bytes: 2048, mtimeMs: NOW_MS - 2 * DAY })],
    backupDir: { path: ROOTS.backupDir, realPath: ROOTS.backupDir, exists: true, isDirectory: true, isSymlink: false, writable: true },
    directories: [{ root: 'cacheDir', exists: false, isDirectory: false, isSymlink: false, parentExists: true, parentIsSymlink: false, parentRealPath: '/srv/shall', writable: true }],
  };
}

function withObservations(overrides = {}) {
  return { ...defaultObservations(), ...overrides };
}

function makeInput(issues, options = {}) {
  const { observations, ...rest } = options;
  return {
    generatedAt: NOW,
    approvedRoots: ROOTS,
    issues,
    observations: observations === undefined ? defaultObservations() : observations,
    ...rest,
  };
}

function approvalFor(plan, overrides = {}) {
  return {
    planFingerprint: plan.fingerprint,
    confirmedAt: CONFIRMED_AT,
    confirmedBy: 'owner',
    backup: { planFingerprint: plan.fingerprint, verifiedAt: VERIFIED_AT, verified: true },
    ...overrides,
  };
}

function confirmedPlan(preview, input, overrides = {}) {
  return planRepairs({ ...input, approval: approvalFor(preview, overrides) });
}

function assertValidPlan(plan) {
  const result = validateRepairPlan(plan);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const json = serializeRepairPlan(plan);
  assert.equal(typeof json, 'string');
  const reparsed = parseRepairPlan(json);
  assert.deepEqual(reparsed, plan);
  return json;
}

function actionOfKind(plan, kind) {
  return plan.actions.find((action) => action.kind === kind);
}

// ---------------------------------------------------------------------------
// Catalog / contract
// ---------------------------------------------------------------------------

test('V6.4 repair planner: constants are frozen, allow-lists are explicit, and defaults are bounded', () => {
  assert.equal(REPAIR_PLAN_SCHEMA_VERSION, 1);
  assert.equal(REPAIR_PLAN_KIND, 'shall.repair-plan');
  assert.ok(PLAN_STATUSES.includes('preview') && PLAN_STATUSES.includes('ready') && PLAN_STATUSES.includes('refused'));
  assert.ok(ACTION_STATES.includes('needs-confirmation') && ACTION_STATES.includes('ready') && ACTION_STATES.includes('refused'));
  assert.ok(Object.isFrozen(DEFAULT_REPAIR_POLICY));
  assert.ok(Object.isFrozen(REPAIR_PLANNER_LIMITS));
  assert.ok(Object.isFrozen(REPAIR_ACTION_KINDS));
  assert.ok(Object.isFrozen(REPAIR_ISSUE_RECIPES));
  for (const kind of ['remove-stale-pid', 'remove-stale-lock', 'rotate-log', 'prune-cache', 'prune-temp', 'create-directory', 'manual-guidance']) {
    assert.ok(REPAIR_ACTION_KINDS.includes(kind), kind);
  }
  for (const code of ['stale-pid', 'log-oversized', 'cache-expired', 'missing-directory', 'version-mismatch']) {
    assert.ok(REPAIR_ISSUE_CODES.includes(code), code);
  }
  assert.ok(MANUAL_GUIDANCE_KEYS.includes('restart-runtime'));
  assert.ok(DEFAULT_REPAIR_POLICY.maxActions >= 1 && DEFAULT_REPAIR_POLICY.maxActions <= 32);
  assert.ok(DEFAULT_REPAIR_POLICY.maxCleanupBytes > 0);
  assert.ok(REPAIR_PLANNER_LIMITS.length >= 5);
  assert.ok(REPAIR_PLANNER_LIMITS.every((line) => typeof line === 'string' && line.length > 0));
});

// ---------------------------------------------------------------------------
// stale PID metadata
// ---------------------------------------------------------------------------

test('stale-pid: preview proposes one bounded, reversible removal with backup, verification and rollback', () => {
  const input = makeInput(['stale-pid']);
  const before = structuredClone(input);
  const plan = planRepairs(input);

  assert.deepEqual(input, before, 'the planner must not mutate its input');
  assert.equal(plan.kind, REPAIR_PLAN_KIND);
  assert.equal(plan.schemaVersion, REPAIR_PLAN_SCHEMA_VERSION);
  assert.equal(plan.status, 'preview');
  assert.equal(plan.canApply, false);
  assert.equal(plan.apply.allowed, false);
  assert.equal(plan.apply.reason, 'awaiting-confirmation');
  assert.match(plan.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(plan.counts.issues, 1);
  assert.equal(plan.counts.actions, 1);
  assert.equal(plan.counts.needsConfirmation, 1);
  assert.equal(plan.counts.mutations, 1);
  assert.equal(plan.counts.ready, 0);
  assert.equal(plan.approval.required, true);
  assert.equal(plan.approval.confirmed, false);
  assert.equal(plan.approval.backupRequired, true);

  const action = plan.actions[0];
  assert.equal(action.id, 'a1');
  assert.equal(action.kind, 'remove-stale-pid');
  assert.equal(action.state, 'needs-confirmation');
  assert.equal(action.mutation, true);
  assert.equal(action.reversible, true);
  assert.equal(action.reason, 'awaiting-confirmation');
  assert.deepEqual(action.target, { root: 'runDir', relativePath: 'local-runtime.json' });
  assert.deepEqual(action.requires, { confirmation: true, backup: true });
  assert.equal(action.backup.required, true);
  assert.equal(action.backup.root, 'backupDir');
  assert.match(action.backup.relativePath, /^repairs\/[0-9a-f]{12}\/local-runtime\.json\.bak$/);
  assert.match(action.idempotencyKey, /^[0-9a-f]{64}$/);
  assert.ok(action.preconditions.length >= 5);
  assert.ok(action.preconditions.every((pre) => pre.passed === true));
  assert.ok(action.preconditions.some((pre) => pre.id === 'pid-not-alive' && pre.passed === true));
  assert.ok(action.preconditions.some((pre) => pre.id === 'realpath-inside-root'));
  assert.ok(action.verification.some((item) => item.expect === 'file-absent'));
  assert.equal(action.rollback.available, true);
  assert.ok(action.steps.length >= 2);
  assert.equal(plan.issues[0].code, 'stale-pid');
  assert.equal(plan.issues[0].outcome, 'planned');
  assert.deepEqual(plan.issues[0].actionIds, ['a1']);

  const planJson = assertValidPlan(plan);
  assert.ok(!planJson.includes('/srv/shall'), 'absolute approved roots must never leak into the report');
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.actions[0]) && Object.isFrozen(plan.actions[0].preconditions[0]));
  assert.ok(Object.isFrozen(plan.bounded) && Object.isFrozen(plan.limits) && Object.isFrozen(plan.issues[0]));
});

test('stale-pid: approval bound to the fingerprint makes the plan ready; wrong fingerprint/backup/time is blocked', () => {
  const input = makeInput(['stale-pid']);
  const preview = planRepairs(input);
  assert.equal(preview.status, 'preview');

  const ready = confirmedPlan(preview, input);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.canApply, true);
  assert.equal(ready.apply.allowed, true);
  assert.equal(ready.apply.reason, 'approved');
  assert.equal(ready.approval.confirmed, true);
  assert.equal(ready.approval.confirmedBy, 'owner');
  assert.equal(ready.approval.confirmedAt, CONFIRMED_AT);
  assert.equal(ready.approval.backupVerified, true);
  assert.equal(ready.actions[0].state, 'ready');
  assert.equal(ready.actions[0].reason, 'approved');
  assert.equal(ready.fingerprint, preview.fingerprint, 'approval must not change the plan fingerprint');
  assertValidPlan(ready);

  const wrongFingerprint = confirmedPlan(preview, input, { planFingerprint: 'a'.repeat(64) });
  assert.equal(wrongFingerprint.status, 'blocked');
  assert.equal(wrongFingerprint.canApply, false);
  assert.ok(wrongFingerprint.blockedReasons.includes('approval-mismatch'));
  assert.equal(wrongFingerprint.actions[0].state, 'needs-confirmation');
  assert.equal(wrongFingerprint.approval.confirmed, false);

  const noBackup = planRepairs({ ...input, approval: { planFingerprint: preview.fingerprint, confirmedAt: CONFIRMED_AT, confirmedBy: 'owner' } });
  assert.equal(noBackup.status, 'blocked');
  assert.ok(noBackup.blockedReasons.includes('backup-required'));
  assert.equal(noBackup.approval.backupVerified, false);
  assert.equal(noBackup.actions[0].state, 'needs-confirmation');
  assertValidPlan(noBackup);

  const wrongBackup = confirmedPlan(preview, input, {
    backup: { planFingerprint: 'b'.repeat(64), verifiedAt: VERIFIED_AT, verified: true },
  });
  assert.equal(wrongBackup.status, 'blocked');
  assert.ok(wrongBackup.blockedReasons.includes('backup-mismatch'));

  const unverified = confirmedPlan(preview, input, {
    backup: { planFingerprint: preview.fingerprint, verifiedAt: VERIFIED_AT, verified: false },
  });
  assert.equal(unverified.status, 'blocked');
  assert.ok(unverified.blockedReasons.includes('backup-invalid'));

  const lateBackup = confirmedPlan(preview, input, {
    backup: { planFingerprint: preview.fingerprint, verifiedAt: '2026-12-22T00:02:00.000Z', verified: true },
  });
  assert.equal(lateBackup.status, 'blocked');
  assert.ok(lateBackup.blockedReasons.includes('backup-invalid'));

  const earlyBackup = confirmedPlan(preview, input, {
    backup: { planFingerprint: preview.fingerprint, verifiedAt: '2026-12-21T23:59:00.000Z', verified: true },
  });
  assert.equal(earlyBackup.status, 'blocked');
  assert.ok(earlyBackup.blockedReasons.includes('backup-invalid'));

  const expired = confirmedPlan(preview, input, { confirmedAt: new Date(NOW_MS + DEFAULT_REPAIR_POLICY.approvalTtlMs + MINUTE).toISOString() });
  assert.equal(expired.status, 'blocked');
  assert.ok(expired.blockedReasons.includes('approval-expired'));

  const predates = confirmedPlan(preview, input, { confirmedAt: '2026-12-21T23:59:00.000Z' });
  assert.equal(predates.status, 'blocked');
  assert.ok(predates.blockedReasons.includes('approval-predates-plan'));

  const badTime = confirmedPlan(preview, input, { confirmedAt: 'not-a-time' });
  assert.equal(badTime.status, 'blocked');
  assert.ok(badTime.blockedReasons.includes('approval-invalid'));

  const badLabel = confirmedPlan(preview, input, { confirmedBy: 'owner <script>alert(1)</script>' });
  assert.equal(badLabel.status, 'blocked');
  assert.ok(badLabel.blockedReasons.includes('approval-invalid'));
  assert.equal(badLabel.approval.confirmedBy, null);
  assert.ok(!JSON.stringify(badLabel).includes('<script>'));

  const notObject = planRepairs({ ...input, approval: 'yes' });
  assert.equal(notObject.status, 'blocked');
  assert.ok(notObject.blockedReasons.includes('approval-invalid'));

  const acceptedLabel = confirmedPlan(preview, input, { confirmedBy: 'Owner Admin' });
  assert.equal(acceptedLabel.status, 'ready');
  assert.equal(acceptedLabel.approval.confirmedBy, 'Owner Admin');
  assertValidPlan(acceptedLabel);
});

test('stale-pid: a live, unobserved, malformed or non-regular PID file is blocked and never ready', () => {
  const cases = [
    [{ pidAlive: true }, 'pid-alive'],
    [{ pidAlive: undefined }, 'liveness-unobserved'],
    [{ pidAlive: 'false' }, 'liveness-unobserved'],
    [{ schemaVersion: 2 }, 'metadata-invalid'],
    [{ state: 'stopped' }, 'metadata-invalid'],
    [{ pid: '4242' }, 'metadata-invalid'],
    [{ isFile: false, isDirectory: true }, 'not-regular-file'],
    [{ exists: undefined }, 'observation-invalid'],
  ];
  for (const [patch, reason] of cases) {
    const observations = withObservations({ pidMetadata: { ...defaultObservations().pidMetadata, ...patch } });
    const input = makeInput(['stale-pid'], { observations });
    const plan = planRepairs(input);
    assert.equal(plan.status, 'blocked', `${reason}: ${plan.status}`);
    assert.ok(plan.blockedReasons.includes(reason), `${reason}: ${plan.blockedReasons.join(',')}`);
    assert.equal(plan.actions[0].state, 'blocked');
    assert.equal(plan.actions[0].reason, reason);
    assertValidPlan(plan);

    // Even a valid-looking fingerprint approval must not promote blocked actions.
    const withApproval = planRepairs({ ...input, approval: approvalFor(plan) });
    assert.equal(withApproval.status, 'blocked');
    assert.equal(withApproval.canApply, false);
    assert.equal(withApproval.counts.ready, 0);
    assert.equal(withApproval.actions[0].state, 'blocked');
    assertValidPlan(withApproval);
  }

  const missing = planRepairs(makeInput(['stale-pid'], { observations: withObservations({ pidMetadata: undefined }) }));
  assert.equal(missing.status, 'blocked');
  assert.ok(missing.blockedReasons.includes('observation-missing'));
  assert.equal(missing.actions.length, 0);
});

test('stale-pid: absent metadata is an explicit no-op and a confirmed approval does not change that', () => {
  const observations = withObservations({ pidMetadata: { ...defaultObservations().pidMetadata, exists: false } });
  const input = makeInput(['stale-pid'], { observations });
  const plan = planRepairs(input);
  assert.equal(plan.status, 'no-op');
  assert.equal(plan.canApply, false);
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].state, 'no-op');
  assert.equal(plan.actions[0].reason, 'already-absent');
  assert.equal(plan.issues[0].outcome, 'no-op');
  assert.equal(plan.issues[0].reason, 'already-absent');
  assert.equal(plan.approval.required, false);
  assertValidPlan(plan);

  const withApproval = planRepairs({ ...input, approval: approvalFor(plan) });
  assert.equal(withApproval.status, 'no-op');
  assert.equal(withApproval.approval.confirmed, false, 'approval is ignored when nothing is proposed');
  assert.equal(withApproval.actions[0].state, 'no-op');
  assertValidPlan(withApproval);
});

// ---------------------------------------------------------------------------
// Path / symlink safety
// ---------------------------------------------------------------------------

test('path safety: wrong filename, outside roots, traversal, relative paths and symlinks are refused', () => {
  const base = defaultObservations().pidMetadata;
  const cases = [
    [{ ...base, path: `${ROOTS.runDir}/other.json`, realPath: `${ROOTS.runDir}/other.json` }, 'unexpected-target'],
    [{ ...base, path: `${ROOTS.dataDir}/shall.db`, realPath: `${ROOTS.dataDir}/shall.db` }, 'outside-approved-root'],
    [{ ...base, path: `${ROOTS.runDir}/../data/shall.db`, realPath: `${ROOTS.dataDir}/shall.db` }, 'path-traversal'],
    [{ ...base, path: 'local-runtime.json', realPath: 'local-runtime.json' }, 'path-invalid'],
    [{ ...base, path: `${ROOTS.runDir}\\local-runtime.json` }, 'path-invalid'],
    [{ ...base, path: `${ROOTS.runDir}/local-runtime\u0000.json` }, 'path-invalid'],
    [{ ...base, isSymlink: true }, 'symlink-not-allowed'],
    [{ ...base, realPath: `${ROOTS.dataDir}/local-runtime.json` }, 'symlink-escape'],
    [{ ...base, realPath: undefined }, 'realpath-unobserved'],
    [{ ...base, realPath: 'relative/real' }, 'symlink-escape'],
  ];
  for (const [pidMetadata, reason] of cases) {
    const input = makeInput(['stale-pid'], { observations: withObservations({ pidMetadata }) });
    const plan = planRepairs(input);
    assert.equal(plan.status, 'refused', `${reason}: ${plan.status}`);
    assert.ok(plan.refusalReasons.includes(reason), `${reason}: ${plan.refusalReasons.join(',')}`);
    assert.equal(plan.actions[0].state, 'refused');
    assert.equal(plan.actions[0].reason, reason);
    assert.equal(plan.actions[0].backup, null);
    assert.equal(plan.canApply, false);
    assertValidPlan(plan);
    const json = serializeRepairPlan(plan);
    assert.ok(!json.includes('/srv/shall'));
    assert.ok(!json.includes('shall.db'), 'a refused foreign target name must not be echoed');
  }
});

test('path safety: a real path that escapes only through the realpath of an intermediate directory is refused', () => {
  const pidPath = `${ROOTS.runDir}/local-runtime.json`;
  const observations = withObservations({
    pidMetadata: { ...defaultObservations().pidMetadata, path: pidPath, realPath: '/private/tmp/attacker/local-runtime.json' },
  });
  const plan = planRepairs(makeInput(['stale-pid'], { observations }));
  assert.equal(plan.status, 'refused');
  assert.ok(plan.refusalReasons.includes('symlink-escape'));
  assert.equal(plan.actions[0].state, 'refused');
  assert.ok(!serializeRepairPlan(plan).includes('attacker'));
});

test('path safety: root objects use both path and realPath and reject overlapping or overly broad roots', () => {
  const nested = {
    ...ROOTS,
    cacheDir: { path: `${ROOTS.dataDir}/cache`, realPath: `${ROOTS.dataDir}/cache` },
  };
  const overlap = planRepairs(makeInput(['stale-pid'], { approvedRoots: nested }));
  assert.equal(overlap.status, 'refused');
  assert.ok(overlap.refusalReasons.includes('approved-roots-overlap'));
  assert.equal(overlap.actions.length, 0);
  assertValidPlan(overlap);

  const realOverlap = planRepairs(makeInput(['stale-pid'], {
    approvedRoots: { ...ROOTS, logDir: { path: ROOTS.logDir, realPath: ROOTS.dataDir } },
  }));
  assert.equal(realOverlap.status, 'refused');
  assert.ok(realOverlap.refusalReasons.includes('approved-roots-overlap'));

  const broad = planRepairs(makeInput(['stale-pid'], { approvedRoots: { ...ROOTS, runDir: '/' } }));
  assert.equal(broad.status, 'refused');
  assert.ok(broad.refusalReasons.includes('root-too-broad'));

  const relative = planRepairs(makeInput(['stale-pid'], { approvedRoots: { ...ROOTS, runDir: 'run' } }));
  assert.equal(relative.status, 'refused');
  assert.ok(relative.refusalReasons.includes('approved-root-invalid'));

  const missingReal = planRepairs(makeInput(['stale-pid'], { approvedRoots: { ...ROOTS, runDir: { path: ROOTS.runDir } } }));
  assert.equal(missingReal.status, 'refused');
  assert.ok(missingReal.refusalReasons.includes('approved-root-invalid'));

  // A realpath different from the lexical path is allowed when the observation
  // also resolves inside that same realpath.
  const symlinkedRoot = {
    ...ROOTS,
    logDir: { path: ROOTS.logDir, realPath: '/srv/real-logs' },
  };
  const logPath = `${ROOTS.logDir}/local-runtime.log`;
  const okObservations = withObservations({
    logs: [fileObs(logPath, { realPath: '/srv/real-logs/local-runtime.log', bytes: 8 * MIB })],
  });
  const allowed = planRepairs(makeInput(['log-oversized'], { approvedRoots: symlinkedRoot, observations: okObservations }));
  assert.equal(allowed.status, 'preview');
  assert.equal(allowed.actions[0].kind, 'rotate-log');

  const escapingLog = withObservations({
    logs: [fileObs(logPath, { realPath: '/srv/elsewhere/local-runtime.log', bytes: 8 * MIB })],
  });
  const escaped = planRepairs(makeInput(['log-oversized'], { approvedRoots: symlinkedRoot, observations: escapingLog }));
  assert.equal(escaped.status, 'refused');
  assert.ok(escaped.refusalReasons.includes('symlink-escape'));

  const noRoots = planRepairs(makeInput(['stale-pid'], { approvedRoots: undefined }));
  assert.equal(noRoots.status, 'refused');
  assert.ok(noRoots.refusalReasons.includes('approved-root-invalid'));
  assertValidPlan(noRoots);
});

// ---------------------------------------------------------------------------
// Idempotency / determinism
// ---------------------------------------------------------------------------

test('idempotency: the same input yields the same fingerprint and actions; reordered inputs match', () => {
  const issuesA = ['stale-pid', 'log-oversized', 'cache-expired', 'missing-directory'];
  const issuesB = ['missing-directory', 'cache-expired', 'log-oversized', 'stale-pid'];
  const observations = withObservations({
    logs: [
      fileObs(`${ROOTS.logDir}/b.log`, { bytes: 8 * MIB }),
      fileObs(`${ROOTS.logDir}/a.log`, { bytes: 9 * MIB }),
    ],
    cacheEntries: [
      fileObs(`${ROOTS.cacheDir}/z.bin`, { bytes: 10, mtimeMs: NOW_MS - 30 * DAY }),
      fileObs(`${ROOTS.cacheDir}/a.bin`, { bytes: 20, mtimeMs: NOW_MS - 30 * DAY }),
    ],
  });
  const first = planRepairs(makeInput(issuesA, { observations }));
  const second = planRepairs(makeInput(issuesA, { observations }));
  assert.deepEqual(first, second);
  const reordered = planRepairs(makeInput(issuesB, { observations }));
  assert.equal(reordered.fingerprint, first.fingerprint);
  assert.deepEqual(reordered.actions.map((a) => a.kind), first.actions.map((a) => a.kind));
  assert.deepEqual(reordered.actions.map((a) => a.target?.relativePath ?? null), first.actions.map((a) => a.target?.relativePath ?? null));

  const changed = planRepairs(makeInput([...issuesA, 'stale-lock'], { observations }));
  assert.notEqual(changed.fingerprint, first.fingerprint, 'changing the issue set must change the fingerprint');
  assert.equal(validateRepairPlan(first).valid, true);
  assert.equal(validateRepairPlan(reordered).valid, true);
});

test('idempotency: an action already recorded in the ledger becomes an explicit no-op, never ready', () => {
  const input = makeInput(['stale-pid']);
  const preview = planRepairs(input);
  const key = preview.actions[0].idempotencyKey;
  const withLedger = planRepairs({ ...input, appliedActionKeys: [key] });
  assert.equal(withLedger.status, 'no-op');
  assert.equal(withLedger.actions[0].state, 'no-op');
  assert.equal(withLedger.actions[0].reason, 'already-applied');
  assert.equal(withLedger.issues[0].outcome, 'no-op');
  assert.equal(withLedger.issues[0].reason, 'already-applied');
  assert.equal(withLedger.approval.required, false);
  assert.match(withLedger.actions[0].idempotencyKey, /^[0-9a-f]{64}$/);
  assertValidPlan(withLedger);

  // Applying a valid confirmation to a ledger-applied plan must not revive it.
  const approved = planRepairs({ ...input, appliedActionKeys: [key], approval: approvalFor(preview) });
  assert.notEqual(approved.status, 'ready');
  assert.equal(approved.counts.ready, 0);
  assert.equal(approved.canApply, false);
  assertValidPlan(approved);

  // Unknown ledger keys are harmless and never echoed.
  const other = planRepairs({ ...input, appliedActionKeys: ['f'.repeat(64)] });
  assert.equal(other.status, 'preview');
  assert.equal(other.actions[0].state, 'needs-confirmation');
});

test('idempotency: re-observing after a prune/log rotation yields natural no-ops from current facts', () => {
  // After a prune the file is simply absent from the inventory (already clean).
  const emptyCache = planRepairs(makeInput(['cache-expired'], { observations: withObservations({ cacheEntries: [] }) }));
  assert.equal(emptyCache.status, 'no-op');
  assert.equal(emptyCache.issues[0].reason, 'already-clean');
  assert.equal(emptyCache.actions.length, 0);
  assertValidPlan(emptyCache);

  // After a log rotation the new log is back under the threshold.
  const smallLog = withObservations({ logs: [fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 1024 })] });
  const rotated = planRepairs(makeInput(['log-oversized'], { observations: smallLog }));
  assert.equal(rotated.status, 'no-op');
  assert.equal(rotated.issues[0].reason, 'below-threshold');
  assert.equal(rotated.actions.length, 0);
  assertValidPlan(rotated);

  // After mkdir the directory exists.
  const existsDir = withObservations({
    directories: [{ ...defaultObservations().directories[0], exists: true, isDirectory: true }],
  });
  const created = planRepairs(makeInput(['missing-directory'], { observations: existsDir }));
  assert.equal(created.status, 'no-op');
  assert.equal(created.issues[0].reason, 'already-exists');
  assertValidPlan(created);
});

// ---------------------------------------------------------------------------
// stale lock
// ---------------------------------------------------------------------------

test('stale-lock: dead owner is removable with backup; a live owner or unknown metadata is never removed', () => {
  const input = makeInput(['stale-lock']);
  const plan = planRepairs(input);
  assert.equal(plan.status, 'preview');
  const action = plan.actions[0];
  assert.equal(action.kind, 'remove-stale-lock');
  assert.deepEqual(action.target, { root: 'runDir', relativePath: 'local-runtime.lock' });
  assert.equal(action.backup.required, true);
  assert.match(action.backup.relativePath, /local-runtime\.lock\.bak$/);
  assert.ok(action.preconditions.some((pre) => pre.id === 'lock-owner-not-alive' && pre.passed === true));
  assertValidPlan(plan);

  const ready = confirmedPlan(plan, input);
  assert.equal(ready.status, 'ready');
  assertValidPlan(ready);

  for (const [patch, reason] of [
    [{ ownerAlive: true }, 'lock-owner-alive'],
    [{ ownerAlive: undefined }, 'liveness-unobserved'],
    [{ ownerPid: 0 }, 'metadata-invalid'],
    [{ ownerPid: '123' }, 'metadata-invalid'],
    [{ isFile: false }, 'not-regular-file'],
  ]) {
    const observations = withObservations({ lockFile: { ...defaultObservations().lockFile, ...patch } });
    const blocked = planRepairs(makeInput(['stale-lock'], { observations }));
    assert.equal(blocked.status, 'blocked', reason);
    assert.ok(blocked.blockedReasons.includes(reason), blocked.blockedReasons.join(','));
    assert.equal(blocked.actions[0].state, 'blocked');
    assertValidPlan(blocked);
  }

  const absent = planRepairs(makeInput(['stale-lock'], {
    observations: withObservations({ lockFile: { ...defaultObservations().lockFile, exists: false } }),
  }));
  assert.equal(absent.status, 'no-op');
  assert.equal(absent.actions[0].reason, 'already-absent');
});

// ---------------------------------------------------------------------------
// log rotation
// ---------------------------------------------------------------------------

test('log rotation: oversized log gets a reversible rotate-log action (confirmation only, no backup required)', () => {
  const input = makeInput(['log-oversized']);
  const plan = planRepairs(input);
  assert.equal(plan.status, 'preview');
  assert.equal(plan.actions.length, 1);
  const action = plan.actions[0];
  assert.equal(action.kind, 'rotate-log');
  assert.deepEqual(action.target, { root: 'logDir', relativePath: 'local-runtime.log' });
  assert.equal(action.requires.confirmation, true);
  assert.equal(action.requires.backup, false);
  assert.equal(action.backup.required, false);
  assert.equal(action.backup.root, null);
  assert.equal(action.rollback.available, true);
  assert.match(action.rollback.description, /Rename the archive back/);
  assert.ok(action.verification.some((item) => item.expect === 'log-archive-exists'));
  assert.ok(action.preconditions.some((pre) => pre.id === 'size-over-threshold' && pre.passed === true && pre.value === 8 * MIB));
  assert.equal(plan.approval.backupRequired, false);
  assertValidPlan(plan);

  // No backup attestation is needed for a rename-only rotation.
  const approved = planRepairs({
    ...input,
    approval: { planFingerprint: plan.fingerprint, confirmedAt: CONFIRMED_AT, confirmedBy: 'owner' },
  });
  assert.equal(approved.status, 'ready');
  assert.equal(approved.actions[0].state, 'ready');
  assert.equal(approved.approval.backupVerified, true);
  assertValidPlan(approved);

  // A mismatched backup object on a rotation is ignored: backup is not required.
  const withStrayBackup = planRepairs({
    ...input,
    approval: { planFingerprint: plan.fingerprint, confirmedAt: CONFIRMED_AT, confirmedBy: 'owner', backup: { verified: false } },
  });
  assert.equal(withStrayBackup.status, 'ready');
});

test('log rotation: threshold, archive slot, allow-list, protected names, symlinks and missing observations', () => {
  const below = planRepairs(makeInput(['log-oversized'], {
    observations: withObservations({ logs: [fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 5 * MIB })] }),
  }));
  assert.equal(below.status, 'no-op');
  assert.equal(below.issues[0].reason, 'below-threshold');
  assert.equal(below.actions.length, 0);
  assertValidPlan(below);

  const archiveExists = planRepairs(makeInput(['log-oversized'], {
    observations: withObservations({
      logs: [
        fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 8 * MIB }),
        fileObs(`${ROOTS.logDir}/local-runtime.log.1`, { bytes: 8 * MIB }),
      ],
    }),
  }));
  assert.equal(archiveExists.status, 'blocked');
  assert.ok(archiveExists.blockedReasons.includes('archive-exists'));
  assert.equal(archiveExists.actions[0].state, 'blocked');
  assertValidPlan(archiveExists);

  for (const [entry, reason] of [
    [fileObs(`${ROOTS.logDir}/notes.txt`, { bytes: 8 * MIB }), 'not-allowlisted-log'],
    [fileObs(`${ROOTS.logDir}/sub/local-runtime.log`, { bytes: 8 * MIB }), 'not-allowlisted-log'],
    [fileObs(`${ROOTS.logDir}/auth-secret.log`, { bytes: 8 * MIB }), 'protected-target'],
    [fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 8 * MIB, isSymlink: true }), 'symlink-not-allowed'],
    [fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 8 * MIB, realPath: '/etc/local-runtime.log' }), 'symlink-escape'],
    [fileObs(`${ROOTS.dataDir}/local-runtime.log`, { bytes: 8 * MIB }), 'outside-approved-root'],
    [fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 8 * MIB, isFile: false }), 'not-regular-file'],
    [fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: -1 }), 'observation-invalid'],
  ]) {
    const observations = withObservations({ logs: [entry] });
    const plan = planRepairs(makeInput(['log-oversized'], { observations }));
    assert.notEqual(plan.status, 'preview', reason);
    assert.equal(plan.actions[0].state === 'blocked' ? 'blocked' : 'refused', reason === 'not-regular-file' || reason === 'observation-invalid' ? 'blocked' : 'refused', reason);
    assert.equal(plan.actions[0].reason, reason, `${reason}: ${plan.actions[0].reason}`);
    assertValidPlan(plan);
  }

  const missing = planRepairs(makeInput(['log-oversized'], { observations: withObservations({ logs: undefined }) }));
  assert.equal(missing.status, 'blocked');
  assert.ok(missing.blockedReasons.includes('observation-missing'));
  assert.equal(missing.actions.length, 0);

  const empty = planRepairs(makeInput(['log-oversized'], { observations: withObservations({ logs: [] }) }));
  assert.equal(empty.status, 'no-op');
  assert.equal(empty.issues[0].reason, 'already-clean');

  const absentEntry = planRepairs(makeInput(['log-oversized'], {
    observations: withObservations({ logs: [fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 8 * MIB, exists: false })] }),
  }));
  assert.equal(absentEntry.status, 'no-op');
  assert.equal(absentEntry.issues[0].reason, 'already-clean');
});

test('log rotation: bounded by maxLogRotations and maxActions with an explicit budget-exceeded block', () => {
  const logs = [
    fileObs(`${ROOTS.logDir}/a.log`, { bytes: 8 * MIB }),
    fileObs(`${ROOTS.logDir}/b.log`, { bytes: 8 * MIB }),
    fileObs(`${ROOTS.logDir}/c.log`, { bytes: 8 * MIB }),
  ];
  const observations = withObservations({ logs });
  const capped = planRepairs(makeInput(['log-oversized'], { observations, policy: { maxLogRotations: 2 } }));
  assert.equal(capped.actions.length, 2);
  assert.equal(capped.actions.filter((a) => a.kind === 'rotate-log' && a.state === 'needs-confirmation').length, 2);
  assert.equal(capped.bounded.logRotations, 2);
  assert.equal(capped.bounded.truncated, true);
  assert.equal(capped.status, 'blocked');
  assert.ok(capped.blockedReasons.includes('budget-exceeded'));
  assert.equal(capped.issues[0].outcome, 'partial');
  assert.equal(capped.issues[0].reason, 'budget-exceeded');
  assertValidPlan(capped);

  const actionCapped = planRepairs(makeInput(['log-oversized'], { observations, policy: { maxActions: 1 } }));
  assert.equal(actionCapped.actions.length, 1);
  assert.equal(actionCapped.bounded.truncated, true);
  assert.equal(actionCapped.status, 'blocked');
  assert.equal(actionCapped.canApply, false);
  assertValidPlan(actionCapped);
});

// ---------------------------------------------------------------------------
// cache / temp pruning
// ---------------------------------------------------------------------------

test('cache cleanup: expired file is proposed with backup + confirmation, ready only after both attestations', () => {
  const input = makeInput(['cache-expired']);
  const preview = planRepairs(input);
  assert.equal(preview.status, 'preview');
  const action = preview.actions[0];
  assert.equal(action.kind, 'prune-cache');
  assert.deepEqual(action.target, { root: 'cacheDir', relativePath: 'fetch-abc.bin' });
  assert.equal(action.requires.confirmation, true);
  assert.equal(action.requires.backup, true);
  assert.equal(action.backup.required, true);
  assert.equal(action.backup.root, 'backupDir');
  assert.match(action.backup.relativePath, /^repairs\/[0-9a-f]{12}\/fetch-abc\.bin\.bak$/);
  assert.ok(action.preconditions.some((pre) => pre.id === 'older-than-max-age' && pre.passed === true));
  assert.ok(action.preconditions.some((pre) => pre.id === 'backup-writable' && pre.passed === true));
  assert.ok(action.verification.some((item) => item.expect === 'cache-entry-absent'));
  assert.equal(action.rollback.available, true);
  assertValidPlan(preview);

  const noBackup = planRepairs({
    ...input,
    approval: { planFingerprint: preview.fingerprint, confirmedAt: CONFIRMED_AT, confirmedBy: 'owner' },
  });
  assert.equal(noBackup.status, 'blocked');
  assert.ok(noBackup.blockedReasons.includes('backup-required'));
  assert.equal(noBackup.counts.ready, 0);
  assertValidPlan(noBackup);

  const ready = confirmedPlan(preview, input);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.actions[0].state, 'ready');
  assertValidPlan(ready);

  // cache-oversized shares the same recipe; only one action is proposed for the same file.
  const combined = planRepairs(makeInput(['cache-expired', 'cache-oversized']));
  assert.equal(combined.actions.length, 1);
  assert.equal(combined.issues.length, 2);
  assert.equal(combined.issues.every((issue) => issue.actionIds[0] === 'a1'), true);
  assertValidPlan(combined);
});

test('cache cleanup: fresh entries, bad observations, non-files, symlinks and protected names are never proposed', () => {
  const fresh = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: [fileObs(`${ROOTS.cacheDir}/fresh.bin`, { mtimeMs: NOW_MS - HOUR })] }),
  }));
  assert.equal(fresh.status, 'no-op');
  assert.equal(fresh.issues[0].reason, 'not-expired');

  const missingMtime = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: [fileObs(`${ROOTS.cacheDir}/x.bin`, { mtimeMs: undefined })] }),
  }));
  assert.equal(missingMtime.status, 'blocked');
  assert.ok(missingMtime.blockedReasons.includes('observation-invalid'));

  const directory = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: [fileObs(`${ROOTS.cacheDir}/dir.bin`, { isFile: false, isDirectory: true, mtimeMs: NOW_MS - 8 * DAY })] }),
  }));
  assert.equal(directory.status, 'blocked');
  assert.ok(directory.blockedReasons.includes('not-regular-file'));

  for (const relative of ['owner.db', '.env', 'credentials.json', 'backup-2026.tar', 'auth-session.bin', 'private.key', 'cache.sqlite3']) {
    const entry = fileObs(`${ROOTS.cacheDir}/${relative}`, { mtimeMs: NOW_MS - 8 * DAY });
    const plan = planRepairs(makeInput(['cache-expired'], { observations: withObservations({ cacheEntries: [entry] }) }));
    assert.equal(plan.status, 'refused', relative);
    assert.ok(plan.refusalReasons.includes('protected-target'), `${relative}: ${plan.refusalReasons.join(',')}`);
    assert.equal(plan.actions[0].state, 'refused');
    assert.equal(plan.canApply, false);
    assertValidPlan(plan);
  }

  const outside = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: [fileObs(`${ROOTS.dataDir}/shall.db`, { mtimeMs: NOW_MS - 8 * DAY })] }),
  }));
  assert.equal(outside.status, 'refused');
  assert.ok(outside.refusalReasons.includes('outside-approved-root'));
  assert.ok(!serializeRepairPlan(outside).includes('shall.db'));

  const symlink = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: [fileObs(`${ROOTS.cacheDir}/fetch-abc.bin`, { isSymlink: true, mtimeMs: NOW_MS - 8 * DAY })] }),
  }));
  assert.equal(symlink.status, 'refused');
  assert.ok(symlink.refusalReasons.includes('symlink-not-allowed'));

  const escape = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: [fileObs(`${ROOTS.cacheDir}/fetch-abc.bin`, { realPath: `${ROOTS.dataDir}/fetch-abc.bin`, mtimeMs: NOW_MS - 8 * DAY })] }),
  }));
  assert.equal(escape.status, 'refused');
  assert.ok(escape.refusalReasons.includes('symlink-escape'));

  const missingList = planRepairs(makeInput(['cache-expired'], { observations: withObservations({ cacheEntries: undefined }) }));
  assert.equal(missingList.status, 'blocked');
  assert.ok(missingList.blockedReasons.includes('observation-missing'));
  assert.equal(missingList.actions.length, 0);

  const empty = planRepairs(makeInput(['cache-expired'], { observations: withObservations({ cacheEntries: [] }) }));
  assert.equal(empty.status, 'no-op');
  assert.equal(empty.issues[0].reason, 'already-clean');

  const badBackup = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ backupDir: { ...defaultObservations().backupDir, writable: false } }),
  }));
  assert.equal(badBackup.status, 'blocked');
  assert.ok(badBackup.blockedReasons.includes('backup-unavailable'));

  const missingBackup = planRepairs(makeInput(['cache-expired'], { observations: withObservations({ backupDir: undefined }) }));
  assert.equal(missingBackup.status, 'blocked');
  assert.ok(missingBackup.blockedReasons.includes('backup-unavailable'));
});

test('cache cleanup: entry and byte budgets are enforced across cache and temp, and truncation blocks the plan', () => {
  const entries = [
    fileObs(`${ROOTS.cacheDir}/a.bin`, { bytes: 100, mtimeMs: NOW_MS - 20 * DAY }),
    fileObs(`${ROOTS.cacheDir}/b.bin`, { bytes: 100, mtimeMs: NOW_MS - 19 * DAY }),
    fileObs(`${ROOTS.cacheDir}/c.bin`, { bytes: 100, mtimeMs: NOW_MS - 18 * DAY }),
  ];
  const input = makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: entries }),
    policy: { maxCleanupEntries: 2 },
  });
  const plan = planRepairs(input);
  assert.equal(plan.actions.filter((a) => a.state === 'needs-confirmation').length, 2);
  assert.equal(plan.bounded.cleanupEntries, 2);
  assert.equal(plan.bounded.truncated, true);
  assert.equal(plan.status, 'blocked');
  assert.ok(plan.blockedReasons.includes('budget-exceeded'));
  assert.equal(plan.issues[0].outcome, 'partial');
  assert.ok(plan.actions.every((a) => a.target.relativePath === 'a.bin' || a.target.relativePath === 'b.bin'), 'oldest entries are chosen deterministically');
  assertValidPlan(plan);

  const byteCapped = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: entries }),
    policy: { maxCleanupBytes: 150 },
  }));
  assert.equal(byteCapped.bounded.cleanupEntries, 1);
  assert.equal(byteCapped.bounded.cleanupBytes, 100);
  assert.equal(byteCapped.status, 'blocked');
  assert.ok(byteCapped.blockedReasons.includes('budget-exceeded'));
  assertValidPlan(byteCapped);

  // Shared budget across cache and temp.
  const shared = planRepairs(makeInput(['cache-expired', 'temp-expired'], {
    observations: withObservations({
      cacheEntries: entries,
      tempEntries: [fileObs(`${ROOTS.tempDir}/t1.tmp`, { bytes: 100, mtimeMs: NOW_MS - 5 * DAY })],
    }),
    policy: { maxCleanupEntries: 2 },
  }));
  assert.equal(shared.actions.length, 2, 'the shared cap must hold across cache and temp');
  assert.equal(shared.bounded.cleanupEntries, 2);
  assert.ok(shared.bounded.cleanupEntries <= shared.bounded.maxCleanupEntries);
  assert.equal(shared.status, 'blocked');
  assertValidPlan(shared);
});

test('temp cleanup: expired temp files are proposed under the temp root with the same safety rules', () => {
  const preview = planRepairs(makeInput(['temp-expired']));
  assert.equal(preview.status, 'preview');
  const action = preview.actions[0];
  assert.equal(action.kind, 'prune-temp');
  assert.deepEqual(action.target, { root: 'tempDir', relativePath: 'scratch.tmp' });
  assert.equal(action.requires.backup, true);
  assertValidPlan(preview);

  const fresh = planRepairs(makeInput(['temp-expired'], {
    observations: withObservations({ tempEntries: [fileObs(`${ROOTS.tempDir}/fresh.tmp`, { mtimeMs: NOW_MS - HOUR })] }),
  }));
  assert.equal(fresh.status, 'no-op');
  assert.equal(fresh.issues[0].reason, 'not-expired');

  const protectedName = planRepairs(makeInput(['temp-expired'], {
    observations: withObservations({ tempEntries: [fileObs(`${ROOTS.tempDir}/token.json`, { mtimeMs: NOW_MS - 2 * DAY })] }),
  }));
  assert.equal(protectedName.status, 'refused');
  assert.ok(protectedName.refusalReasons.includes('protected-target'));
});

// ---------------------------------------------------------------------------
// missing directories
// ---------------------------------------------------------------------------

test('missing-directory: creates only a missing approved root with confirmation, no backup needed', () => {
  const input = makeInput(['missing-directory']);
  const preview = planRepairs(input);
  assert.equal(preview.status, 'preview');
  const action = preview.actions[0];
  assert.equal(action.kind, 'create-directory');
  assert.deepEqual(action.target, { root: 'cacheDir', relativePath: '' });
  assert.equal(action.requires.confirmation, true);
  assert.equal(action.requires.backup, false);
  assert.equal(action.backup.required, false);
  assert.equal(action.rollback.available, true);
  assert.ok(action.preconditions.some((pre) => pre.id === 'parent-realpath-matches' && pre.passed === true));
  assert.ok(action.preconditions.some((pre) => pre.id === 'parent-writable' && pre.passed === true));
  assert.ok(action.preconditions.every((pre) => pre.passed === true));
  assertValidPlan(preview);

  const withOnlyConfirm = planRepairs({
    ...input,
    approval: { planFingerprint: preview.fingerprint, confirmedAt: CONFIRMED_AT, confirmedBy: 'owner' },
  });
  assert.equal(withOnlyConfirm.status, 'ready');
  assert.equal(withOnlyConfirm.actions[0].state, 'ready');
  assert.equal(withOnlyConfirm.approval.backupRequired, false);
  assertValidPlan(withOnlyConfirm);

  const exists = planRepairs(makeInput(['missing-directory'], {
    observations: withObservations({
      directories: [{ ...defaultObservations().directories[0], exists: true, isDirectory: true }],
    }),
  }));
  assert.equal(exists.status, 'no-op');
  assert.equal(exists.issues[0].reason, 'already-exists');

  const notDir = planRepairs(makeInput(['missing-directory'], {
    observations: withObservations({
      directories: [{ ...defaultObservations().directories[0], exists: true, isDirectory: false, isFile: true }],
    }),
  }));
  assert.equal(notDir.status, 'blocked');
  assert.ok(notDir.blockedReasons.includes('not-a-directory'));

  const symlinkDir = planRepairs(makeInput(['missing-directory'], {
    observations: withObservations({
      directories: [{ ...defaultObservations().directories[0], exists: true, isDirectory: true, isSymlink: true }],
    }),
  }));
  assert.equal(symlinkDir.status, 'refused');
  assert.ok(symlinkDir.refusalReasons.includes('symlink-not-allowed'));

  for (const [patch, reason, status] of [
    [{ parentExists: false }, 'parent-missing', 'blocked'],
    [{ parentIsSymlink: true }, 'parent-symlink', 'refused'],
    [{ parentRealPath: '/srv/shall/data' }, 'symlink-escape', 'refused'],
    [{ parentRealPath: undefined }, 'realpath-unobserved', 'refused'],
    [{ writable: false }, 'not-writable', 'blocked'],
    [{ exists: undefined }, 'observation-invalid', 'blocked'],
  ]) {
    const observations = withObservations({
      directories: [{ ...defaultObservations().directories[0], ...patch }],
    });
    const plan = planRepairs(makeInput(['missing-directory'], { observations }));
    assert.equal(plan.status, status, reason);
    assert.equal(plan.actions[0].reason, reason, `${reason}: ${plan.actions[0].reason}`);
    assertValidPlan(plan);
  }

  const missing = planRepairs(makeInput(['missing-directory'], { observations: withObservations({ directories: undefined }) }));
  assert.equal(missing.status, 'blocked');
  assert.ok(missing.blockedReasons.includes('observation-missing'));

  const unknownRoot = planRepairs(makeInput(['missing-directory'], {
    observations: withObservations({ directories: [{ root: 'elsewhere', exists: false }] }),
  }));
  assert.equal(unknownRoot.status, 'refused');
  assert.ok(unknownRoot.refusalReasons.includes('unexpected-target'));
  assertValidPlan(unknownRoot);

  const malformedEntries = planRepairs(makeInput(['missing-directory'], {
    observations: withObservations({ directories: ['bogus', { root: 'cacheDir', exists: false, parentExists: false }] }),
  }));
  assert.equal(malformedEntries.status, 'blocked');
  assertValidPlan(malformedEntries);

  const noApprovedRoot = planRepairs(makeInput(['missing-directory'], {
    approvedRoots: { dataDir: ROOTS.dataDir, backupDir: ROOTS.backupDir, runDir: ROOTS.runDir, logDir: ROOTS.logDir, tempDir: ROOTS.tempDir },
  }));
  assert.equal(noApprovedRoot.status, 'blocked');
  assert.ok(noApprovedRoot.blockedReasons.includes('approved-root-missing'));

  const duplicate = planRepairs(makeInput(['missing-directory'], {
    observations: withObservations({
      directories: [defaultObservations().directories[0], { ...defaultObservations().directories[0] }],
    }),
  }));
  assert.equal(duplicate.actions.length, 1);
  assertValidPlan(duplicate);
});

// ---------------------------------------------------------------------------
// manual guidance / unknown faults
// ---------------------------------------------------------------------------

test('manual guidance: restart/repair issues produce manual-only actions and never a ready mutation', () => {
  const guidanceIssues = ['version-mismatch', 'restart-required', 'runtime-not-running', 'runtime-starting', 'port-conflict', 'duplicate-runtime', 'duplicate-schedulers', 'crash-loop', 'bundle-missing', 'database-integrity', 'dependency-missing', 'lock-busy', 'login-item-mismatch', 'metadata-invalid'];
  for (const code of guidanceIssues) {
    assert.ok(REPAIR_ISSUE_RECIPES[code].guidance, code);
    const input = makeInput([code]);
    const plan = planRepairs(input);
    assert.equal(plan.status, 'manual', code);
    assert.equal(plan.canApply, false, code);
    assert.equal(plan.apply.allowed, false, code);
    assert.equal(plan.counts.mutations, 0, code);
    assert.equal(plan.counts.ready, 0, code);
    assert.equal(plan.actions.length, 1, code);
    const action = plan.actions[0];
    assert.equal(action.kind, 'manual-guidance', code);
    assert.equal(action.state, 'manual', code);
    assert.equal(action.mutation, false, code);
    assert.equal(action.target, null, code);
    assert.equal(action.backup, null, code);
    assert.equal(action.idempotencyKey, null, code);
    assert.deepEqual(action.requires, { confirmation: false, backup: false }, code);
    assert.ok(action.steps.length >= 2, code);
    assert.ok(action.verification.length >= 1, code);
    assert.equal(action.rollback.available, false, code);
    assert.equal(plan.approval.required, false, code);
    assertValidPlan(plan);

    const withApproval = planRepairs({ ...input, approval: approvalFor(plan) });
    assert.equal(withApproval.status, 'manual', `${code}: approval must not make guidance ready`);
    assert.equal(withApproval.counts.ready, 0, code);
    assertValidPlan(withApproval);
  }

  // A mixed plan stays preview (mutation needs confirmation) while guidance remains manual.
  const mixed = planRepairs(makeInput(['stale-pid', 'version-mismatch']));
  assert.equal(mixed.status, 'preview');
  assert.equal(mixed.actions.length, 2);
  assert.equal(mixed.actions.filter((a) => a.state === 'manual').length, 1);
  assert.equal(mixed.actions.filter((a) => a.state === 'needs-confirmation').length, 1);
  assertValidPlan(mixed);
});

test('manual guidance copy speaks as Vanthor, never the retired standalone brand word', () => {
  const guidanceIssues = ['version-mismatch', 'restart-required', 'runtime-not-running', 'runtime-starting', 'port-conflict', 'duplicate-runtime', 'duplicate-schedulers', 'crash-loop', 'bundle-missing', 'database-integrity', 'dependency-missing', 'lock-busy', 'login-item-mismatch', 'metadata-invalid'];
  const texts = [];
  for (const code of guidanceIssues) {
    const action = planRepairs(makeInput([code])).actions[0];
    texts.push(action.title, action.reasonText, ...action.steps);
  }
  const all = texts.join('\n');
  assert.doesNotMatch(all, /\bShall\b/, 'manual guidance must not show the retired standalone brand word');
  for (const expected of [
    'quit Vanthor from its own menu',
    'Diagnose Vanthor',
    'installed Vanthor app',
    'extra Vanthor windows',
    'active Vanthor command',
    'approve Vanthor',
  ]) assert.ok(all.includes(expected), `missing canonical repair guidance: ${expected}`);
});

test('unknown faults fail closed: unknown/malformed issue codes are refused and never echoed', () => {
  const marker = ['sk-ant','SECRET_MARKER_never_echo_this_1234567890'].join('-');
  const plan = planRepairs(makeInput([marker]));
  assert.equal(plan.status, 'refused');
  assert.equal(plan.canApply, false);
  assert.equal(plan.apply.allowed, false);
  assert.equal(plan.actions.length, 0);
  assert.ok(plan.refusalReasons.includes('unknown-fault'));
  assert.equal(plan.issues.length, 1);
  assert.equal(plan.issues[0].code, 'unknown');
  assert.equal(plan.issues[0].known, false);
  assert.equal(plan.issues[0].outcome, 'refused');
  assert.equal(plan.counts.unknownIssues, 1);
  assert.equal(plan.counts.knownIssues, 0);
  assert.ok(!JSON.stringify(plan).includes('SECRET_MARKER'));
  assert.ok(!formatRepairPlan(plan).includes('SECRET_MARKER'));
  assertValidPlan(plan);

  const malformed = planRepairs(makeInput([42, { nope: true }, null]));
  assert.equal(malformed.status, 'refused');
  assert.equal(malformed.issues[0].code, 'unknown');
  assert.equal(malformed.issues[0].reason, 'invalid-issue');
  assert.equal(malformed.issues[0].occurrences, 3);
  assertValidPlan(malformed);

  // A known safe repair alongside an unknown fault must not become executable.
  const input = makeInput(['stale-pid', 'some-new-fault']);
  const preview = planRepairs(input);
  assert.equal(preview.status, 'refused');
  assert.ok(preview.refusalReasons.includes('unknown-fault'));
  assert.equal(preview.counts.needsConfirmation, 1, 'the known action is still described but not executable');
  const withApproval = planRepairs({ ...input, approval: approvalFor(preview) });
  assert.equal(withApproval.status, 'refused');
  assert.equal(withApproval.canApply, false);
  assert.equal(withApproval.counts.ready, 0);
  assert.ok(withApproval.actions.every((a) => a.state !== 'ready'));
  assertValidPlan(withApproval);
});

test('empty issue list is a clean no-op plan with valid counts and fingerprint', () => {
  const plan = planRepairs(makeInput([]));
  assert.equal(plan.status, 'no-op');
  assert.equal(plan.canApply, false);
  assert.equal(plan.apply.allowed, false);
  assert.equal(plan.apply.reason, 'no-op');
  assert.equal(plan.counts.issues, 0);
  assert.equal(plan.counts.actions, 0);
  assert.equal(plan.issues.length, 0);
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.approval.required, false);
  assert.match(plan.fingerprint, /^[0-9a-f]{64}$/);
  assert.ok(plan.summary.length > 0);
  assertValidPlan(plan);

  const withApproval = planRepairs({ ...makeInput([]), approval: 'garbage' });
  assert.equal(withApproval.status, 'no-op');
  assert.equal(withApproval.blockedReasons.length, 0);
  assertValidPlan(withApproval);
});

test('issuesFromDiagnostics flattens whitelisted diagnostics codes and ignores malformed entries', () => {
  const report = {
    checks: [
      { id: 'runtime_ownership', details: { codes: ['stale-pid', 'metadata-invalid'] } },
      { id: 'passing', details: { codes: [] } },
      { id: 'missing-code-field', details: {} },
      { id: 'bad', details: { codes: ['log-oversized', 7, null, { secret: 'x' }] } },
      'not-an-object',
    ],
  };
  assert.deepEqual(issuesFromDiagnostics(report), [
    { code: 'stale-pid' },
    { code: 'metadata-invalid' },
    { code: 'log-oversized' },
  ]);
  assert.deepEqual(issuesFromDiagnostics(null), []);
  assert.deepEqual(issuesFromDiagnostics({ checks: 'nope' }), []);
  assert.deepEqual(issuesFromDiagnostics({ checks: [{ details: { codes: ['x'.repeat(200)] } }] }), []);

  const plan = planRepairs(makeInput(issuesFromDiagnostics(report)));
  // stale-pid and log-oversized become preview proposals; metadata-invalid is manual guidance.
  assert.equal(plan.status, 'preview');
  assert.equal(plan.actions.filter((a) => a.state === 'needs-confirmation').length, 2);
  assert.equal(plan.actions.filter((a) => a.state === 'manual').length, 1);
  assert.equal(plan.canApply, false);
  assertValidPlan(plan);
});

// ---------------------------------------------------------------------------
// privacy / redaction
// ---------------------------------------------------------------------------

test('privacy: reports never contain absolute roots, secrets, extra observation fields or raw messages', () => {
  const secret = 'SECRET_MARKER_ABC123_never_leak';
  const observations = {
    ...defaultObservations(),
    pidMetadata: {
      ...defaultObservations().pidMetadata,
      message: `raw log line with ${secret}`,
      argv: ['node', 'server.js', '--token', secret],
      contents: secret,
      note: secret,
    },
    logs: [
      {
        ...fileObs(`${ROOTS.logDir}/local-runtime.log`, { bytes: 8 * MIB }),
        content: secret,
        excerpt: secret,
      },
    ],
    cacheEntries: [
      {
        ...fileObs(`${ROOTS.cacheDir}/fetch-abc.bin`, { bytes: 4096, mtimeMs: NOW_MS - 8 * DAY }),
        prompt: secret,
      },
    ],
    token: secret,
    environment: { SHALL_API_TOKEN: secret },
  };
  const input = makeInput(['stale-pid', 'log-oversized', 'cache-expired', 'missing-directory', 'version-mismatch'], { observations });
  input.extra = { password: secret };
  input.issues.push({ code: 'stale-pid', message: secret });
  const plan = planRepairs(input);
  const json = serializeRepairPlan(plan);
  assert.ok(!json.includes(secret), 'secret marker leaked into the serialized plan');
  assert.ok(!json.includes('/srv/shall'), 'absolute root leaked');
  assert.ok(!json.includes('local-runtime.log.bak.1'));
  assert.ok(!JSON.stringify(plan).includes('raw log line'));
  assert.ok(!formatRepairPlan(plan).includes(secret));
  assertValidPlan(plan);
});

test('privacy: a secret-looking target name is not echoed and the action is refused', () => {
  const secretName = 'sk-ant-api03-abcdefghijklmnop.bin';
  const observations = withObservations({
    cacheEntries: [fileObs(`${ROOTS.cacheDir}/${secretName}`, { bytes: 10, mtimeMs: NOW_MS - 30 * DAY })],
  });
  const plan = planRepairs(makeInput(['cache-expired'], { observations }));
  assert.equal(plan.status, 'refused');
  assert.ok(plan.refusalReasons.includes('path-invalid'));
  assert.equal(plan.actions[0].target.relativePath, null);
  assert.ok(!JSON.stringify(plan).includes('sk-ant'));
  assertValidPlan(plan);
});

test('redactText removes tokens, key-value secrets, bearer values, long hex and home paths, and bounds output', () => {
  const samples = [
    'Authorization: Bearer abcdefghijklmnop.qrstuv',
    'token=supersecretvalue',
    'key sk-proj-abcdefghijklmnop',
    'github ghp_abcdefghijklmnop1234',
    'slack xoxb-1234567890-abcdef',
    'aws AKIAIOSFODNN7EXAMPLE',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkl',
    'hex 0123456789abcdef0123456789abcdef0123',
    'path /Users/someone/Documents/secret.txt',
    'path /home/alice/.config/shall/token.json',
    'path C:\\Users\\alice\\AppData\\token.txt',
    'secret: "hunter2"',
  ];
  for (const sample of samples) {
    const out = redactText(sample);
    assert.equal(typeof out, 'string');
    for (const needle of ['supersecretvalue', 'abcdefghijklmnop', 'ghp_abcdefghijklmnop1234', 'xoxb-1234567890-abcdef', 'AKIAIOSFODNN7EXAMPLE', '/Users/someone', '/home/alice', 'hunter2', 'C:\\Users\\alice']) {
      if (sample.includes(needle)) assert.ok(!out.includes(needle), `${sample} -> ${out}`);
    }
    assert.ok(!out.includes(secretFrom(sample)));
  }
  assert.equal(redactText(null), '');
  assert.equal(redactText(42), '');
  assert.equal(redactText('  plain   text  '), 'plain text');
  assert.ok(redactText('x'.repeat(5000)).length <= 500);
  assert.ok(!redactText(`token=${'a'.repeat(60)}`).includes('a'.repeat(60)));

  function secretFrom(sample) {
    if (sample.includes('hunter2')) return 'hunter2';
    if (sample.includes('supersecretvalue')) return 'supersecretvalue';
    return 'never-present-sentinel';
  }
});

test('formatRepairPlan renders a redacted plain-text preview with status, issues, actions, checks and limits', () => {
  const plan = planRepairs(makeInput(['stale-pid', 'version-mismatch']));
  const text = formatRepairPlan(plan);
  assert.ok(text.includes('Repair plan — preview'));
  assert.ok(text.includes('Repair plan'));
  assert.ok(text.includes('stale-pid'));
  assert.ok(text.includes('Remove stale PID metadata'));
  assert.ok(text.includes('target: runDir/local-runtime.json'));
  assert.ok(text.includes('verify:'));
  assert.ok(text.includes('rollback:'));
  assert.ok(text.includes('Limits:'));
  assert.ok(!text.includes('/srv/shall'));
  assert.ok(!text.includes('sk-ant'));
});

// ---------------------------------------------------------------------------
// bounds / invalid input / validation
// ---------------------------------------------------------------------------

test('bounds: maxActions truncates deterministically and blocks instead of silently dropping work', () => {
  const input = makeInput(['stale-pid', 'stale-lock', 'log-oversized', 'cache-expired', 'temp-expired', 'missing-directory'], { policy: { maxActions: 3 } });
  const plan = planRepairs(input);
  assert.equal(plan.actions.length, 3);
  assert.equal(plan.bounded.actions, 3);
  assert.equal(plan.bounded.maxActions, 3);
  assert.equal(plan.bounded.truncated, true);
  assert.equal(plan.status, 'blocked');
  assert.ok(plan.blockedReasons.includes('budget-exceeded'));
  assert.ok(plan.issues.some((issue) => issue.outcome === 'partial' || issue.outcome === 'blocked'));
  assert.equal(plan.canApply, false);
  assertValidPlan(plan);

  const oversizedLogs = Array.from({ length: 5 }, (_, i) => fileObs(`${ROOTS.logDir}/l${i}.log`, { bytes: 8 * MIB }));
  const capped = planRepairs(makeInput(['log-oversized'], {
    observations: withObservations({ logs: oversizedLogs }),
    policy: { maxLogRotations: 1, maxActions: 2 },
  }));
  assert.ok(capped.actions.length <= 2);
  assert.equal(capped.bounded.truncated, true);
  assertValidPlan(capped);
});

test('input validation: malformed top-level input and invalid policy throw typed RepairPlannerError', () => {
  assert.throws(() => planRepairs(null), (error) => error instanceof RepairPlannerError && error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ issues: [] }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: 'yesterday', issues: [] }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: 'stale-pid' }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: new Array(257).fill('stale-pid') }), (error) => error.code === 'repair/invalid-input');
  assert.doesNotThrow(() => planRepairs({ generatedAt: NOW, issues: [], policy: null }));
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: [], policy: { maxActions: 0 } }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: [], policy: { logMaxBytes: -5 } }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: [], policy: { approvalTtlMs: Number.POSITIVE_INFINITY } }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: [], appliedActionKeys: 'not-an-array' }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: [], appliedActionKeys: [123] }), (error) => error.code === 'repair/invalid-input');
  assert.throws(() => planRepairs({ generatedAt: NOW, issues: [], appliedActionKeys: new Array(257).fill('x') }), (error) => error.code === 'repair/invalid-input');
  assert.doesNotThrow(() => planRepairs({ generatedAt: NOW, issues: [], observations: 'garbage' }));
});

test('input validation: pathological policy values and non-object observations never throw or become ready', () => {
  const plan = planRepairs({ generatedAt: NOW, issues: ['stale-pid'], approvedRoots: ROOTS, observations: 'garbage' });
  assert.equal(plan.status, 'blocked');
  assert.ok(plan.blockedReasons.includes('observation-missing'));
  assertValidPlan(plan);

  const notArray = planRepairs(makeInput(['log-oversized'], { observations: withObservations({ logs: { length: 1 } }) }));
  assert.equal(notArray.status, 'blocked');
  assert.ok(notArray.blockedReasons.includes('observation-missing'));

  const huge = planRepairs(makeInput(['log-oversized'], {
    observations: withObservations({ logs: new Array(300).fill(fileObs(`${ROOTS.logDir}/a.log`, { bytes: 8 * MIB })) }),
  }));
  assert.equal(huge.status, 'blocked');
  assert.ok(huge.blockedReasons.includes('observation-too-large'));
  assert.equal(huge.actions.length, 0);
  assertValidPlan(huge);

  const hugeCache = planRepairs(makeInput(['cache-expired'], {
    observations: withObservations({ cacheEntries: new Array(600).fill(fileObs(`${ROOTS.cacheDir}/a.bin`, { mtimeMs: NOW_MS - 30 * DAY })) }),
  }));
  assert.equal(hugeCache.status, 'blocked');
  assert.ok(hugeCache.blockedReasons.includes('observation-too-large'));
  assertValidPlan(hugeCache);
});

test('validation: tampered plans are rejected and parse/serialize enforce the typed contract', () => {
  const plan = planRepairs(makeInput(['stale-pid']));
  const json = serializeRepairPlan(plan);
  assert.deepEqual(parseRepairPlan(json), plan);
  assert.ok(Object.isFrozen(parseRepairPlan(json)));

  assert.throws(() => parseRepairPlan('{not json'), (error) => error instanceof RepairPlannerError && error.code === 'repair/invalid-plan');
  assert.throws(() => parseRepairPlan(42), (error) => error.code === 'repair/invalid-plan');
  assert.throws(() => parseRepairPlan('x'.repeat(100 * 1024)), (error) => error.code === 'repair/plan-too-large');
  assert.throws(() => serializeRepairPlan({ ...plan, kind: 'other' }), (error) => error.code === 'repair/invalid-plan');

  const tamper = (mutate) => {
    const copy = JSON.parse(json);
    mutate(copy);
    return validateRepairPlan(copy);
  };
  assert.equal(tamper(() => {}).valid, true);
  assert.equal(tamper((p) => { p.status = 'ready'; }).valid, false);
  assert.equal(tamper((p) => { p.canApply = true; }).valid, false);
  assert.equal(tamper((p) => { p.fingerprint = 'nothex'; }).valid, false);
  assert.equal(tamper((p) => { p.kind = 'shall.other'; }).valid, false);
  assert.equal(tamper((p) => { p.schemaVersion = 2; }).valid, false);
  assert.equal(tamper((p) => { p.generatedAt = 'today'; }).valid, false);
  assert.equal(tamper((p) => { p.counts.actions = 99; }).valid, false);
  assert.equal(tamper((p) => { p.counts.ready = 1; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].state = 'ready'; }).valid, false, 'ready without confirmation must be rejected');
  assert.equal(tamper((p) => { p.actions[0].mutation = false; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].kind = 'rm -rf /'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].target.relativePath = '/etc/passwd'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].target.relativePath = '../secret'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].target.root = 'rootDir'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].backup.relativePath = '/etc/backup'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].reason = 'not a token!'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].preconditions[0].passed = false; }).valid, false, 'a proposed action with a failed precondition must be invalid');
  assert.equal(tamper((p) => { p.actions[0].rollback.available = false; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].verification[0].expect = 'made-up'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].id = 'a99'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].token = 'secret'; }).valid, false);
  assert.equal(tamper((p) => { p.extra = 'nope'; }).valid, false);
  assert.equal(tamper((p) => { p.summary = 'path /Users/alice/file'; }).valid, false);
  assert.equal(tamper((p) => { p.limits[0] = 'Bearer abcdefghijklmnop'; }).valid, false);
  assert.equal(tamper((p) => { p.approval.confirmed = true; }).valid, false);
  assert.equal(tamper((p) => { p.apply.allowed = true; }).valid, false);
  assert.equal(tamper((p) => { p.issues[0].actionIds = ['a99']; }).valid, false);
  assert.equal(tamper((p) => { p.issues[0].known = false; }).valid, false);
  assert.equal(tamper((p) => { p.bounded.actions = 0; }).valid, false);
  assert.equal(tamper((p) => { p.bounded.cleanupBytes = p.bounded.maxCleanupBytes + 1; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].idempotencyKey = null; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].steps = 'one'; }).valid, false);
  assert.equal(tamper((p) => { p.actions[0].backup.note = 42; }).valid, false);

  // JSON-safety walk rejects non-finite numbers, functions, cycles and undefined on live objects.
  const live = JSON.parse(json);
  live.bounded.cleanupBytes = Number.NaN;
  assert.equal(validateRepairPlan(live).valid, false);
  live.bounded.cleanupBytes = 0;
  live.actions[0].extra = undefined;
  assert.equal(validateRepairPlan(live).valid, false);
  const cyclic = JSON.parse(json);
  cyclic.self = cyclic;
  assert.equal(validateRepairPlan(cyclic).valid, false);
  const fn = JSON.parse(json);
  fn.fn = () => {};
  assert.equal(validateRepairPlan(fn).valid, false);

  // A ready plan round-trips too.
  const ready = confirmedPlan(plan, makeInput(['stale-pid']));
  const readyJson = serializeRepairPlan(ready);
  assert.deepEqual(parseRepairPlan(readyJson), ready);
  const tamperedReady = JSON.parse(readyJson);
  tamperedReady.approval.confirmed = false;
  assert.equal(validateRepairPlan(tamperedReady).valid, false);
});

test('serialization size stays under the 96 KiB bound for a maximal allow-listed plan', () => {
  const logs = Array.from({ length: 4 }, (_, i) => fileObs(`${ROOTS.logDir}/l${i}.log`, { bytes: 8 * MIB }));
  const cacheEntries = Array.from({ length: 8 }, (_, i) => fileObs(`${ROOTS.cacheDir}/c${i}.bin`, { bytes: 100, mtimeMs: NOW_MS - (30 - i) * DAY }));
  const tempEntries = Array.from({ length: 8 }, (_, i) => fileObs(`${ROOTS.tempDir}/t${i}.tmp`, { bytes: 100, mtimeMs: NOW_MS - (30 - i) * DAY }));
  const input = makeInput(
    ['stale-pid', 'stale-lock', 'log-oversized', 'cache-expired', 'temp-expired', 'missing-directory', 'version-mismatch', 'crash-loop', 'port-conflict', 'duplicate-runtime'],
    {
      observations: withObservations({ logs, cacheEntries, tempEntries }),
      policy: { maxActions: 16, maxCleanupEntries: 8, maxCleanupBytes: 64 * MIB, maxLogRotations: 4 },
    },
  );
  const plan = planRepairs(input);
  assert.ok(plan.actions.length <= 16);
  const json = serializeRepairPlan(plan);
  assert.ok(json.length < 96 * 1024, `plan is ${json.length} bytes`);
  assert.equal(validateRepairPlan(plan).valid, true);
  const ready = planRepairs({ ...input, approval: approvalFor(plan) });
  const readyJson = serializeRepairPlan(ready);
  assert.ok(readyJson.length < 96 * 1024, `ready plan is ${readyJson.length} bytes`);
  assertValidPlan(ready);
});

test('browser-safe: the planner source has no imports, Node built-ins, clock, randomness or environment access', () => {
  // Read as text only to assert purity; the planner itself never touches disk.
  const source = readFileSync(new URL('../src/repairPlanner.js', import.meta.url), 'utf8');
  assert.ok(!/^\s*import\b/m.test(source), 'module must not import anything');
  assert.ok(!/\brequire\s*\(/.test(source), 'module must not require anything');
  assert.ok(!source.includes('node:'), 'module must not reference node: built-ins');
  assert.ok(!/\bDate\.now\s*\(/.test(source), 'module must not read the clock');
  assert.ok(!/\bMath\.random\s*\(/.test(source), 'module must not use randomness');
  assert.ok(!/\bnew\s+Date\b/.test(source), 'module must not construct clock values');
  assert.ok(!/\bprocess\.env\b/.test(source), 'module must not read the environment');
  assert.ok(!/\bprocess\.cwd\b/.test(source) && !/\bprocess\.platform\b/.test(source));
  assert.ok(!/\bfetch\s*\(/.test(source), 'module must not perform network I/O');
  assert.ok(!/\bwriteFile|\breadFile|\bstatSync|\bexistsSync/.test(source), 'module must not perform filesystem I/O');
  // It must not interpolate raw issue/observation text: titles, reasons and steps are static.
  assert.ok(source.includes('sha256Hex') && source.includes('TextEncoder'), 'the fingerprint is a browser-safe pure JS SHA-256');
});
