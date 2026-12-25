// C3-SLICE — read-only provenance / revocation / redaction diagnostics over
// the persisted C3 Context Manager state (`workforce_settings['v7.context.state.v1']`).
//
// Synthetic only: temp SQLite files under tmpdir, a loopback test IdP, an
// injected clock and invented entry text with synthetic secrets. No real
// owner data, credential, Keychain, network, deploy or mutation is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  ContextManager,
  contextStableStringify,
} from '../../../packages/shall-product/src/contextManager.js';
import { V7_CONTEXT_STATE_KEY, V7_CONTEXT_STATE_SCHEMA, V7_CONTEXT_STATE_VERSION } from '../src/v7ContextBackup.js';
import {
  CONTEXT_GOVERNANCE_DIAGNOSTICS_SCHEMA,
  CONTEXT_GOVERNANCE_DIAGNOSTICS_VERSION,
  CONTEXT_GOVERNANCE_DIAGNOSTICS_PATH,
  CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT,
  CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT,
  CONTEXT_GOVERNANCE_ERROR_CODES,
  buildContextGovernanceDiagnostics,
  parseContextGovernanceDiagnosticsLimit,
  parseContextGovernanceDiagnosticsQuery,
  readContextGovernanceSnapshot,
} from '../src/contextGovernanceDiagnostics.js';

const T = Date.parse('2026-12-25T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
}

function dumpSqlite(db) {
  const out = {};
  for (const name of tableNames(db)) {
    out[name] = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}" ORDER BY rowid`).all();
  }
  return JSON.stringify(out);
}

function digestFor(managerState) {
  return createHash('sha256').update(contextStableStringify(managerState)).digest('hex');
}

function persistedDoc(managerState, savedAt = T) {
  return {
    schema: V7_CONTEXT_STATE_SCHEMA,
    version: V7_CONTEXT_STATE_VERSION,
    savedAt: iso(savedAt),
    digest: digestFor(managerState),
    managerState,
  };
}

// ---------------------------------------------------------------------------
// Pure fixture: a real ContextManager state with every lifecycle/redaction
// shape the projection reports. No database or runtime is involved.
// ---------------------------------------------------------------------------

function makeFixture() {
  const clock = { now: T };
  const manager = new ContextManager({ clock: () => clock.now, authorizedActors: ['owner'] });
  const common = { owner: 'owner', source: { type: 'owner' }, reviewIntervalDays: 30 };
  const make = (input) => manager.createEntry({ ...common, ...input });

  const alpha = make({
    layer: 'project_knowledge', category: 'decision',
    title: 'SYNTHETIC_TITLE_ALPHA',
    content: 'Reach diag.alice@example.invalid about synthetic alpha details',
    topic: 'SYNTHETIC_TOPIC_ALPHA', tags: ['SYNTHETIC_TAG_ALPHA'],
    scope: { projectId: 'proj_synthetic_a' },
    source: { type: 'owner', ref: 'SYNTHETIC_REF_ALPHA' },
    approved: true,
  });
  const external = make({
    layer: 'workspace_rule', category: 'convention',
    title: 'SYNTHETIC_TITLE_BETA', content: 'Synthetic external content beta',
    scope: { workspaceId: 'ws_synthetic' },
    source: { type: 'file', ref: 'file:///synthetic/ref.txt' },
  });
  manager.approve(external.id, { actor: 'owner' });
  const revoked = make({
    layer: 'workspace_rule', category: 'convention',
    title: 'SYNTHETIC_TITLE_GAMMA', content: 'Synthetic revoked content gamma',
    scope: { workspaceId: 'ws_synthetic' }, approved: true,
  });
  manager.revoke(revoked.id, { actor: 'owner' });
  const deleted = make({
    layer: 'workspace_rule', category: 'convention',
    title: 'SYNTHETIC_TITLE_TOMBSTONE', content: 'Synthetic deleted content delta',
    scope: { workspaceId: 'ws_synthetic' }, approved: true,
  });
  manager.delete(deleted.id, { actor: 'owner' });
  const overdueA = make({
    layer: 'run_state', category: 'run_note',
    title: 'SYNTHETIC_TITLE_RUN_A', content: 'Synthetic run state content one',
    scope: { projectId: 'proj_synthetic_a', runId: 'run_diag_a' },
    expiresAt: iso(T + HOUR),
  });
  const overdueB = make({
    layer: 'run_state', category: 'run_note',
    title: 'SYNTHETIC_TITLE_RUN_B', content: 'Synthetic run state content two',
    scope: { projectId: 'proj_synthetic_a', runId: 'run_diag_b' },
    expiresAt: iso(T + 2 * HOUR),
  });
  const transfer = manager.transfer(alpha.id, { toProjectId: 'proj_synthetic_b', explicit: true, actor: 'owner' });

  return {
    state: manager.exportState(),
    ids: {
      alpha: alpha.id, external: external.id, revoked: revoked.id, deleted: deleted.id,
      overdueA: overdueA.id, overdueB: overdueB.id, transferCopy: transfer.entry.id,
    },
    secrets: [
      'SYNTHETIC_TITLE_ALPHA', 'SYNTHETIC_TITLE_BETA', 'SYNTHETIC_TITLE_GAMMA', 'SYNTHETIC_TITLE_TOMBSTONE',
      'SYNTHETIC_TITLE_RUN_A', 'SYNTHETIC_TITLE_RUN_B', 'diag.alice@example.invalid',
      'SYNTHETIC_TOPIC_ALPHA', 'SYNTHETIC_TAG_ALPHA', 'SYNTHETIC_REF_ALPHA',
      'Synthetic external content beta', 'Synthetic revoked content gamma', 'Synthetic deleted content delta',
      'proj_synthetic_a', 'proj_synthetic_b', 'ws_synthetic', 'run_diag_a', 'run_diag_b',
    ],
  };
}

function snapshotOf(state, at = T) {
  return { available: true, managerState: state, savedAt: iso(at), digestVerified: true };
}

// ---------------------------------------------------------------------------
// 1. Pure projection: deterministic, content-free, exact counts, bounded lists.
// ---------------------------------------------------------------------------

test('C3 context governance diagnostics: pure projection is deterministic, content-free and bounded', () => {
  const fx = makeFixture();
  const stateBefore = JSON.stringify(fx.state);
  const snapshot = snapshotOf(fx.state);
  const later = T + 25 * HOUR;
  const report = buildContextGovernanceDiagnostics({ now: later, limit: 50, snapshot });

  assert.equal(JSON.stringify(fx.state), stateBefore, 'the pure builder must not mutate its snapshot');
  assert.equal(report.schema, CONTEXT_GOVERNANCE_DIAGNOSTICS_SCHEMA);
  assert.equal(report.version, CONTEXT_GOVERNANCE_DIAGNOSTICS_VERSION);
  assert.deepEqual(report.route, { method: 'GET', path: CONTEXT_GOVERNANCE_DIAGNOSTICS_PATH });
  assert.equal(report.readOnly, true);
  assert.equal(report.advisoryOnly, true);
  assert.equal(report.actionsAvailable, false);
  assert.deepEqual(report.automaticActions, []);
  assert.equal(report.asOf, iso(later));
  assert.equal(report.nowMs, later);
  assert.equal(report.state.stateKey, V7_CONTEXT_STATE_KEY);
  assert.equal(report.state.managerSchema, 'shall.contextManager.state.v1');
  assert.equal(report.state.schemaVerified, true);
  assert.equal(report.state.digestVerified, true);
  assert.equal(report.state.savedAt, iso(T));

  // exact counts over all seven entries
  assert.equal(report.summary.entryCount, 7);
  assert.equal(report.summary.auditCount, fx.state.audit.length);
  assert.equal(report.state.revision, fx.state.revision);
  assert.equal(report.state.indexGeneration, fx.state.indexGeneration);
  assert.deepEqual(report.lifecycle.byStatus, {
    proposed: 2, approved: 3, excluded: 0, expired: 0, revoked: 1, deleted: 1,
  });
  assert.deepEqual(report.lifecycle.byLayer, {
    personal_preference: 0, workspace_rule: 3, project_knowledge: 2, run_state: 2, shared_knowledge: 0,
  });
  assert.equal(report.provenance.counts.entries, 7);
  assert.equal(report.provenance.counts.classified, 6, 'deleted tombstones are not source/trust classified');
  assert.equal(report.provenance.counts.active, 5);
  assert.equal(report.provenance.counts.approved, 3);
  assert.equal(report.provenance.counts.approvedExternal, 1);
  assert.equal(report.provenance.bySourceType.owner, 5);
  assert.equal(report.provenance.bySourceType.file, 1);
  assert.equal(report.provenance.byTrustLevel.trusted, 5);
  assert.equal(report.provenance.byTrustLevel.reviewed, 1);
  assert.equal(report.provenance.counts.transferAuditEvents, 1);
  assert.equal(report.provenance.counts.entriesWithTransferProvenance, 1);
  assert.equal(report.provenance.counts.transfersWithoutAudit, 0);
  assert.equal(report.provenance.counts.entriesWithoutCreationAudit, 0,
    'a transfer audit record is valid creation evidence for the transferred copy');
  assert.deepEqual(report.provenance.gaps, []);

  // overdue expiry is reported (not materialised); revoked content is retained
  assert.equal(report.lifecycle.counts.overdueExpiry, 2);
  assert.equal(report.lifecycle.overdue.length, 2);
  assert.equal(report.lifecycle.overdue[0].entryId, fx.ids.overdueA, 'most overdue first');
  assert.equal(report.lifecycle.overdue[1].entryId, fx.ids.overdueB);
  assert.equal(report.lifecycle.overdue[0].overdueMs, 24 * HOUR);
  assert.equal(report.lifecycle.overdue[1].overdueMs, 23 * HOUR);
  assert.equal(report.lifecycle.counts.revoked, 1);
  assert.equal(report.lifecycle.counts.revokedPinned, 0);
  assert.equal(report.lifecycle.counts.deletedRetainsContent, 0);
  assert.equal(report.lifecycle.counts.deletedMissingTimestamp, 0);
  assert.deepEqual(report.lifecycle.anomalies, []);

  // redaction summary matches the stored [REDACTED:<kind>] markers
  assert.equal(report.redaction.counts.entriesWithStoredRedaction, 2);
  assert.equal(report.redaction.counts.entriesWithObservedMarkers, 2);
  assert.equal(report.redaction.counts.declaredRedactionTotal, 2);
  assert.equal(report.redaction.counts.observedMarkerTotal, 2);
  assert.deepEqual(report.redaction.counts.byObservedKind, { email: 2 });
  assert.equal(report.redaction.counts.mismatchedEntries, 0);
  assert.equal(report.redaction.counts.residualSensitiveEntries, 0, 'already-redacted stored text must not re-match');
  assert.deepEqual(report.redaction.counts.residualKindCounts, {});
  assert.deepEqual(report.redaction.mismatches, []);

  assert.equal(report.audit.byAction.create, 6, 'the transferred copy is audited by the transfer record only');
  assert.equal(report.audit.byAction.approve, 1);
  assert.equal(report.audit.byAction.revoke, 1);
  assert.equal(report.audit.byAction.delete, 1);
  assert.equal(report.audit.byAction.transfer, 1);
  assert.equal(report.audit.orphanReferenceCount, 0);
  assert.deepEqual(report.audit.orphanReferences, []);

  // findings are fixed-code, fixed-text and advisory only
  assert.deepEqual(report.findings.map((finding) => finding.code), ['expiry_overdue', 'revoked_content_retained']);
  assert.deepEqual(report.summary.bySeverity, { critical: 0, warning: 1, info: 1 });
  assert.equal(report.summary.status, 'attention');
  assert.ok(report.findings.every((finding) => finding.automaticAction === 'none'));
  assert.ok(report.findings.every((finding) => finding.recommendation && typeof finding.recommendation.text === 'string'));
  assert.ok(report.recommendedOwnerActions.length > 0);
  assert.ok(report.recommendedOwnerActions.every((action) => action.automatic === false));
  assert.equal(report.recommendedOwnerActions[0].code, 'review_overdue_entries');
  assert.ok(Array.isArray(report.limitations) && report.limitations.length > 0);

  // the same snapshot + clock + limit yield identical JSON
  assert.deepEqual(buildContextGovernanceDiagnostics({ now: later, limit: 50, snapshot }), report);

  // content-free: no raw title/content/topic/tag/source ref/scope value is copied
  const serialized = JSON.stringify(report);
  for (const secret of fx.secrets) {
    assert.equal(serialized.includes(secret), false, `response must not echo ${secret}`);
  }
  for (const forbiddenKey of ['"content"', '"title"', '"excerpt"', '"topic"', '"tags"', '"scope"', '"sourceRef"']) {
    assert.equal(serialized.includes(forbiddenKey), false, `response must not carry a ${forbiddenKey} field`);
  }

  // at T neither run_state entry is due yet: only the info finding remains
  const fresh = buildContextGovernanceDiagnostics({ now: T, limit: 50, snapshot });
  assert.equal(fresh.lifecycle.counts.overdueExpiry, 0);
  assert.deepEqual(fresh.findings.map((finding) => finding.code), ['revoked_content_retained']);
  assert.equal(fresh.summary.status, 'nominal');
  assert.deepEqual(fresh.summary.bySeverity, { critical: 0, warning: 0, info: 1 });

  // limit=1 bounds the sample list while counts stay exact
  const bounded = buildContextGovernanceDiagnostics({ now: later, limit: 1, snapshot });
  assert.equal(bounded.limits.limit, 1);
  assert.equal(bounded.limits.truncated, true);
  assert.deepEqual(bounded.limits.truncatedLists, ['lifecycle.overdue']);
  assert.equal(bounded.lifecycle.overdue.length, 1);
  assert.equal(bounded.lifecycle.overdue[0].entryId, fx.ids.overdueA);
  assert.equal(bounded.lifecycle.counts.overdueExpiry, 2, 'the count stays exact under truncation');
  // default and maximum limits are accepted and this fixture fits the max
  const maxed = buildContextGovernanceDiagnostics({ now: later, limit: CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT, snapshot });
  assert.equal(maxed.limits.truncated, false);
  assert.equal(maxed.limits.maxLimit, CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT);
  assert.equal(buildContextGovernanceDiagnostics({ now: T, snapshot }).limits.limit, CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT);
});

// ---------------------------------------------------------------------------
// 2. Mutated-but-restore-valid state: anomaly findings and bounded samples.
// ---------------------------------------------------------------------------

test('C3 context governance diagnostics: provenance, revocation and redaction anomalies are surfaced with fixed codes and bounded samples', () => {
  const fx = makeFixture();
  const state = clone(fx.state);
  const byId = new Map(state.entries.map((entry) => [entry.id, entry]));
  const alpha = byId.get(fx.ids.alpha);
  const external = byId.get(fx.ids.external);
  const revoked = byId.get(fx.ids.revoked);
  const deleted = byId.get(fx.ids.deleted);

  // revocation / deletion anomalies
  revoked.pinned = true; // a revoked entry must not stay pinned
  alpha.revokedAt = iso(T); // non-revoked entry carrying a revocation timestamp
  deleted.title = 'SYNTHETIC_TOMBSTONE_TITLE_LEAK';
  deleted.content = 'SYNTHETIC_TOMBSTONE_CONTENT_LEAK leak.bob@example.invalid';

  // redaction summary mismatch (marker still present, declared count reset)
  alpha.redaction = { count: 0, kinds: [] };
  // residual sensitive text that the deterministic classifier still matches
  external.content = 'Reach leak.bob@example.invalid after synthetic tamper';

  // provenance / audit gaps: remove one create record and the transfer record
  state.audit = state.audit.filter((record) => !(record.action === 'create' && record.entryId === fx.ids.overdueA));
  state.audit = state.audit.filter((record) => record.action !== 'transfer');
  state.audit.forEach((record, index) => { record.seq = index + 1; });
  state.audit.push({
    id: 'aud-orphan-1', seq: state.audit.length + 1, action: 'revoke', at: iso(T),
    entryId: 'ctx_missing_orphan', actor: 'owner', layer: 'project_knowledge',
  });

  // the mutated managerState is still structurally valid for the real restore
  assert.doesNotThrow(() => ContextManager.restore(state, {
    clock: () => T + 25 * HOUR, authorizedActors: ['owner'],
  }));
  const snapshot = snapshotOf(state);
  const serializedBefore = JSON.stringify(state);
  const report = buildContextGovernanceDiagnostics({ now: T + 25 * HOUR, limit: 50, snapshot });
  assert.equal(JSON.stringify(state), serializedBefore, 'anomaly detection must not mutate the snapshot');

  assert.deepEqual(report.findings.map((finding) => finding.code), [
    'deleted_tombstone_retains_content',
    'audit_orphan_reference',
    'expiry_overdue',
    'provenance_audit_gap',
    'redaction_residual_sensitive_content',
    'redaction_summary_mismatch',
    'revocation_timestamp_inconsistent',
    'revoked_entry_pinned',
    'revoked_content_retained',
  ]);
  assert.deepEqual(report.summary.bySeverity, { critical: 1, warning: 7, info: 1 });
  assert.equal(report.summary.status, 'attention');

  assert.equal(report.lifecycle.counts.revokedPinned, 1);
  assert.equal(report.lifecycle.counts.nonRevokedWithRevocationTimestamp, 1);
  assert.equal(report.lifecycle.counts.deletedRetainsContent, 1);
  assert.equal(report.lifecycle.counts.deletedMissingTimestamp, 0);
  assert.equal(report.lifecycle.counts.expiredMissingTimestamp, 0);
  assert.equal(report.lifecycle.anomalies.length, 3);
  assert.deepEqual(report.lifecycle.anomalies.map((item) => item.code), [
    'revocation_timestamp_on_non_revoked', 'revoked_pinned', 'deleted_retains_content',
  ]);

  assert.equal(report.redaction.counts.mismatchedEntries, 1);
  assert.equal(report.redaction.counts.residualSensitiveEntries, 1);
  assert.equal(report.redaction.counts.residualKindCounts.email, 1);
  assert.equal(report.redaction.mismatches.length, 1);
  assert.equal(report.redaction.mismatches[0].entryId, fx.ids.alpha);
  assert.equal(report.redaction.mismatches[0].declaredCount, 0);
  assert.equal(report.redaction.mismatches[0].observedCount, 1);
  assert.deepEqual(report.redaction.mismatches[0].observedKinds, ['email']);

  assert.equal(report.provenance.counts.entriesWithoutCreationAudit, 2);
  assert.equal(report.provenance.counts.transfersWithoutAudit, 1);
  assert.equal(report.provenance.gaps.length, 3);
  assert.deepEqual(report.provenance.gaps.map((gap) => gap.code), [
    'creation_audit_missing', 'creation_audit_missing', 'transfer_audit_missing',
  ]);

  assert.equal(report.audit.orphanReferenceCount, 1);
  assert.equal(report.audit.orphanReferences[0].auditId, 'aud-orphan-1');
  assert.equal(report.audit.orphanReferences[0].referencedId, 'ctx_missing_orphan');
  assert.equal(report.audit.orphanReferences[0].field, 'entryId');

  // no raw text is echoed even when the stored state is anomalous
  const serialized = JSON.stringify(report);
  for (const secret of ['leak.bob@example.invalid', 'SYNTHETIC_TOMBSTONE_TITLE_LEAK', 'SYNTHETIC_TOMBSTONE_CONTENT_LEAK',
    'Reach diag.alice@example.invalid']) {
    assert.equal(serialized.includes(secret), false, `response must not echo ${secret}`);
  }

  // every sample list is bounded by limit while counts stay exact
  const limited = buildContextGovernanceDiagnostics({ now: T + 25 * HOUR, limit: 1, snapshot });
  for (const list of [limited.lifecycle.overdue, limited.lifecycle.anomalies, limited.provenance.gaps,
    limited.redaction.mismatches, limited.audit.orphanReferences]) {
    assert.ok(list.length <= 1);
  }
  assert.equal(limited.limits.truncated, true);
  assert.deepEqual(limited.limits.truncatedLists,
    ['lifecycle.overdue', 'lifecycle.anomalies', 'provenance.gaps']);
  assert.equal(limited.lifecycle.counts.overdueExpiry, 2);
  assert.equal(limited.lifecycle.anomalies.length, 1);
  assert.equal(limited.provenance.gaps.length, 1);
});

// ---------------------------------------------------------------------------
// 3. Strict argument/query parsing and pure input validation.
// ---------------------------------------------------------------------------

test('C3 context governance diagnostics: strict query parsing and input validation use fixed codes', () => {
  const parsed = (query) => parseContextGovernanceDiagnosticsQuery(new URLSearchParams(query));
  assert.deepEqual(parsed(''), { ok: true, limit: CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT });
  assert.deepEqual(parsed('limit=5'), { ok: true, limit: 5 });
  assert.deepEqual(parsed('limit=50'), { ok: true, limit: 50 });
  assert.deepEqual(parsed(`limit=${encodeURIComponent('1')}`), { ok: true, limit: 1 });

  for (const raw of ['0', '51', '101', 'abc', '1.5', '', '-1', '01', '1e2', ' 1']) {
    assert.equal(parseContextGovernanceDiagnosticsLimit(raw), null, `limit ${JSON.stringify(raw)}`);
    assert.deepEqual(parsed(`limit=${encodeURIComponent(raw)}`), { ok: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.invalidLimit });
  }
  assert.equal(parseContextGovernanceDiagnosticsLimit(undefined), CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT);

  // unknown keys, duplicate keys and injected identity/clock/authority values are rejected outright
  for (const query of ['foo=1', 'limit=1&limit=2', 'limit=1&ownerId=attacker', 'now=0', 'limit=1&automaticActions=approve',
    'effectiveAuthority=unified', 'actor=owner']) {
    assert.deepEqual(parsed(query), { ok: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery }, query);
  }
  assert.deepEqual(parseContextGovernanceDiagnosticsQuery(null), { ok: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery });

  const snapshot = snapshotOf(makeFixture().state);
  for (const limit of [0, 51, 1.5, -1, '1']) {
    assert.throws(() => buildContextGovernanceDiagnostics({ now: T, limit, snapshot }), RangeError);
  }
  for (const now of [NaN, -1, '2026-12-25', null, Infinity]) {
    assert.throws(() => buildContextGovernanceDiagnostics({ now, limit: 10, snapshot }), RangeError);
  }
  assert.throws(() => buildContextGovernanceDiagnostics({ now: T, limit: 10 }), TypeError);
  assert.throws(() => buildContextGovernanceDiagnostics({ now: T, limit: 10, snapshot: { available: false } }), TypeError);
});

// ---------------------------------------------------------------------------
// 4. Read-only persisted-state snapshot (in-memory SQLite).
// ---------------------------------------------------------------------------

function readerDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  db.exec('CREATE TABLE unrelated_rows (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  db.prepare('INSERT INTO unrelated_rows (id, body) VALUES (?, ?)').run('r1', 'synthetic');
  return db;
}

test('C3 context governance diagnostics reader: SELECT-only, digest-verified and fail-closed with fixed codes', () => {
  const fx = makeFixture();
  const db = readerDb();
  try {
    const doc = persistedDoc(fx.state);
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)')
      .run(V7_CONTEXT_STATE_KEY, JSON.stringify(doc), iso(T));
    const before = dumpSqlite(db);

    const snapshot = readContextGovernanceSnapshot(db, { nowMs: T });
    assert.equal(snapshot.available, true);
    assert.equal(snapshot.digestVerified, true);
    assert.equal(snapshot.savedAt, iso(T));
    assert.equal(snapshot.stateKey, V7_CONTEXT_STATE_KEY);
    assert.deepEqual(snapshot.managerState, fx.state);
    assert.equal(dumpSqlite(db), before, 'the reader must not change any row or create a table');

    // a well-formed digest that does not match the canonical state fails closed
    const badDigest = clone(doc);
    badDigest.digest = '0'.repeat(64);
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(badDigest), V7_CONTEXT_STATE_KEY);
    const badDigestBefore = dumpSqlite(db);
    let result = readContextGovernanceSnapshot(db, { nowMs: T });
    assert.deepEqual(result, { available: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable });
    assert.equal(JSON.stringify(result).includes('digest'), false, 'no raw error or digest value is echoed');
    assert.equal(dumpSqlite(db), badDigestBefore);

    // a recomputed digest cannot hide a structurally invalid manager state
    const invalidState = clone(fx.state);
    invalidState.entries.push(clone(invalidState.entries[0]));
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(persistedDoc(invalidState)), V7_CONTEXT_STATE_KEY);
    result = readContextGovernanceSnapshot(db, { nowMs: T });
    assert.deepEqual(result, { available: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable });

    // malformed JSON and a missing row both fail closed without any write
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not-json', V7_CONTEXT_STATE_KEY);
    assert.deepEqual(readContextGovernanceSnapshot(db, { nowMs: T }),
      { available: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable });
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(V7_CONTEXT_STATE_KEY);
    const missingBefore = dumpSqlite(db);
    assert.deepEqual(readContextGovernanceSnapshot(db, { nowMs: T }),
      { available: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable });
    assert.equal(dumpSqlite(db), missingBefore);
  } finally {
    db.close();
  }

  // a database without the settings table stays untouched (no lazy table creation)
  const empty = new DatabaseSync(':memory:');
  try {
    const before = dumpSqlite(empty);
    assert.deepEqual(readContextGovernanceSnapshot(empty, { nowMs: T }),
      { available: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable });
    assert.equal(dumpSqlite(empty), before);
  } finally {
    empty.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Real createApp HTTP proof: central owner auth, GET-only, strict query,
//    deterministic read-only projection and no context/audit state mutation.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w734c3.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w734', 'c3', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43174/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w734c3', email: 'w734c3-owner@example.invalid', email_verified: true,
  name: 'W734C3 Owner', picture: 'https://example.invalid/w734c3-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w734c3', email: 'w734c3-second@example.invalid', email_verified: true,
  name: 'W734C3 Second', picture: 'https://example.invalid/w734c3-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function httpCall(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

async function signIn(app, { params = {} } = {}) {
  const start = await httpCall(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${start.text.slice(0, 300)}`);
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(start.body.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w734c3-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w734c3-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w734c3-synthetic-test-identity' },
  });
}

// Context/audit footprint: every table's row count plus the full
// workforce_settings rows (the context document lives there). Auth session
// rows are only counted — the pre-existing auth layer slides session
// timestamps on every authenticated request.
function contextFootprint(db) {
  const names = tableNames(db);
  const counts = {};
  for (const name of names) {
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replace(/"/g, '""')}"`).get().c;
  }
  const settings = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  const auditEvents = names.includes('audit_events')
    ? db.prepare('SELECT * FROM audit_events ORDER BY rowid').all() : null;
  return JSON.stringify({ names, counts, settings, auditEvents });
}

async function withAuthRuntime(run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let dir; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-c3-context-governance-http-'));
    const clock = { now: T };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W734C3 keychain-free test: plugin credential vault must never be created'); },
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w734c3_second', ?, 'W734C3 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w734c3_second', ?, ?, 'W734C3 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w734c3_second', 'u_w734c3_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w734c3_second', 'o_w734c3_second', 'W734C3 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w734c3_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({ runtime, app, db, bootstrap, dir, clock, owner, second });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

test('C3 context governance diagnostics HTTP: central owner auth, GET-only, strict query, deterministic read-only projection and no state writes', async () => {
  await withAuthRuntime(async ({ app, db, bootstrap, clock, owner, second }) => {
    const path = CONTEXT_GOVERNANCE_DIAGNOSTICS_PATH;

    // --- central auth gate + GET-only before any context entry exists ---
    let res = await httpCall(app, 'GET', path);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'GET', path, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'POST', path, { cookie: second.cookie, body: {} });
    assert.equal(res.status, 403, 'non-owner is denied before any method branch');

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.schema, CONTEXT_GOVERNANCE_DIAGNOSTICS_SCHEMA);
    assert.equal(res.body.version, CONTEXT_GOVERNANCE_DIAGNOSTICS_VERSION);
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.advisoryOnly, true);
    assert.equal(res.body.actionsAvailable, false);
    assert.deepEqual(res.body.automaticActions, []);
    assert.equal(res.body.asOf, iso(T));
    assert.equal(res.body.nowMs, T);
    assert.equal(res.body.summary.status, 'nominal');
    assert.equal(res.body.summary.entryCount, 0);
    assert.equal(res.body.summary.findingCount, 0);
    assert.deepEqual(res.body.findings, []);
    assert.equal(res.body.state.digestVerified, true);
    assert.equal(res.body.limits.limit, CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      res = await httpCall(app, method, path, { cookie: owner.cookie, body: method === 'DELETE' ? undefined : {} });
      assert.equal(res.status, 404, `owner ${method} has no route (GET-only surface)`);
    }

    // --- strict query: fixed 400 codes and no report body ---
    for (const raw of ['0', '51', '101', 'abc', '1.5', '', '-1', '01']) {
      res = await httpCall(app, 'GET', `${path}?limit=${encodeURIComponent(raw)}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, `limit ${JSON.stringify(raw)}`);
      assert.equal(res.body.code, CONTEXT_GOVERNANCE_ERROR_CODES.invalidLimit);
      assert.equal(res.body.error, `limit must be an integer from 1 to ${CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT}`);
      assert.equal(res.body.summary, undefined);
      assert.equal(res.body.schema, undefined);
    }
    for (const query of ['limit=1&limit=2', 'foo=1', 'limit=1&foo=2', 'now=0', 'ownerId=attacker',
      'limit=1&ownerId=attacker', 'automaticActions=approve', 'actor=owner']) {
      res = await httpCall(app, 'GET', `${path}?${query}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, query);
      assert.equal(res.body.code, CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery, query);
      assert.equal(res.body.error, 'query may contain only a single optional limit parameter');
      assert.equal(res.body.summary, undefined);
    }

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie, headers: { 'x-shall-owner-id': 'attacker', 'x-shall-role': 'owner' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'principal/self-asserted-identity');

    // --- seed real synthetic C3 state through the existing owner API routes ---
    res = await httpCall(app, 'POST', '/api/v1/projects', { cookie: owner.cookie, body: { name: 'W734C3 Project A', workspaceId: bootstrap.workspaceId } });
    assert.equal(res.status, 201, res.text.slice(0, 500));
    const projectA = res.body.project.id;
    res = await httpCall(app, 'POST', '/api/v1/projects', { cookie: owner.cookie, body: { name: 'W734C3 Project B', workspaceId: bootstrap.workspaceId } });
    assert.equal(res.status, 201, res.text.slice(0, 500));
    const projectB = res.body.project.id;

    const rawEmail = 'diag.alice@example.invalid';
    const rawToken = `ghp_${'SyntheticTokenSynthetic12345'}`;
    const secrets = [
      'SYNTHETIC_HTTP_TITLE_ALPHA', 'SYNTHETIC_HTTP_TOPIC_ALPHA', 'SYNTHETIC_HTTP_TAG_ALPHA',
      'SYNTHETIC_HTTP_REF_ALPHA', rawEmail, rawToken, projectA, projectB, bootstrap.workspaceId,
      bootstrap.owner.id,
    ];

    const createEntry = async (body) => {
      const response = await httpCall(app, 'POST', '/api/v1/v7/context/entries', { cookie: owner.cookie, body });
      assert.equal(response.status, 201, response.text.slice(0, 500));
      return response.body.entry;
    };

    const alpha = await createEntry({
      layer: 'project_knowledge', category: 'decision',
      title: 'SYNTHETIC_HTTP_TITLE_ALPHA',
      content: `Reach ${rawEmail} and use ${rawToken} for synthetic details`,
      topic: 'SYNTHETIC_HTTP_TOPIC_ALPHA', tags: ['SYNTHETIC_HTTP_TAG_ALPHA'],
      scope: { projectId: projectA },
      source: { type: 'owner', ref: 'SYNTHETIC_HTTP_REF_ALPHA' },
      approved: true,
    });
    assert.equal(alpha.status, 'approved');
    assert.equal(alpha.redaction.count, 2, 'email + token are redacted before storage');
    assert.ok(alpha.content.includes('[REDACTED:email]'));
    assert.equal(alpha.content.includes(rawEmail), false);

    const external = await createEntry({
      layer: 'workspace_rule', category: 'convention',
      title: 'SYNTHETIC_HTTP_TITLE_BETA', content: 'Synthetic external content beta',
      scope: { workspaceId: bootstrap.workspaceId },
      source: { type: 'file', ref: 'file:///synthetic/ref.txt' },
    });
    assert.equal(external.status, 'proposed');
    assert.equal(external.trustLevel, 'untrusted');
    res = await httpCall(app, 'POST', `/api/v1/v7/context/entries/${external.id}/approve`, { cookie: owner.cookie, body: {} });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.entry.status, 'approved');
    assert.equal(res.body.entry.trustLevel, 'reviewed');

    const revoked = await createEntry({
      layer: 'workspace_rule', category: 'convention',
      title: 'SYNTHETIC_HTTP_TITLE_GAMMA', content: 'Synthetic revoked content gamma',
      scope: { workspaceId: bootstrap.workspaceId }, approved: true,
    });
    res = await httpCall(app, 'POST', `/api/v1/v7/context/entries/${revoked.id}/revoke`, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.entry.status, 'revoked');

    const deleted = await createEntry({
      layer: 'workspace_rule', category: 'convention',
      title: 'SYNTHETIC_HTTP_TITLE_TOMBSTONE', content: 'Synthetic deleted content delta',
      scope: { workspaceId: bootstrap.workspaceId }, approved: true,
    });
    res = await httpCall(app, 'POST', `/api/v1/v7/context/entries/${deleted.id}/delete`, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.entry.status, 'deleted');

    const overdueA = await createEntry({
      layer: 'run_state', category: 'run_note',
      title: 'SYNTHETIC_HTTP_TITLE_RUN_A', content: 'Synthetic run state content one',
      scope: { projectId: projectA, runId: 'run_diag_a' }, expiresAt: iso(T + HOUR),
    });
    const overdueB = await createEntry({
      layer: 'run_state', category: 'run_note',
      title: 'SYNTHETIC_HTTP_TITLE_RUN_B', content: 'Synthetic run state content two',
      scope: { projectId: projectA, runId: 'run_diag_b' }, expiresAt: iso(T + 2 * HOUR),
    });

    res = await httpCall(app, 'POST', `/api/v1/v7/context/entries/${alpha.id}/transfer`, {
      cookie: owner.cookie, body: { toProjectId: projectB },
    });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.transferred, true);
    const transferCopy = res.body.entry;
    assert.ok(transferCopy.transferredFrom);

    const seeded = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY).value_json);
    assert.equal(seeded.managerState.entries.length, 7);
    const seededFootprint = contextFootprint(db);

    // --- owner GET: exact, content-free, deterministic read-only projection ---
    const first = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(first.status, 200, first.text.slice(0, 500));
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.body.schema, CONTEXT_GOVERNANCE_DIAGNOSTICS_SCHEMA);
    assert.equal(first.body.state.digestVerified, true);
    assert.equal(first.body.state.savedAt, iso(T));
    assert.equal(first.body.state.revision, seeded.managerState.revision);
    assert.equal(first.body.summary.entryCount, 7);
    assert.equal(first.body.summary.auditCount, seeded.managerState.audit.length);
    assert.deepEqual(first.body.lifecycle.byStatus, {
      proposed: 2, approved: 3, excluded: 0, expired: 0, revoked: 1, deleted: 1,
    });
    assert.equal(first.body.provenance.counts.approved, 3);
    assert.equal(first.body.provenance.counts.approvedExternal, 1);
    assert.equal(first.body.provenance.counts.entriesWithoutCreationAudit, 0);
    assert.equal(first.body.provenance.counts.entriesWithTransferProvenance, 1);
    assert.equal(first.body.provenance.counts.transfersWithoutAudit, 0);
    assert.equal(first.body.lifecycle.counts.overdueExpiry, 0, 'both run_state entries expire later');
    assert.equal(first.body.lifecycle.counts.revoked, 1);
    assert.equal(first.body.redaction.counts.entriesWithStoredRedaction, 2);
    assert.equal(first.body.redaction.counts.observedMarkerTotal, 4);
    assert.equal(first.body.redaction.counts.byObservedKind.email, 2);
    assert.equal(first.body.redaction.counts.byObservedKind.secret, 2);
    assert.equal(first.body.redaction.counts.mismatchedEntries, 0);
    assert.equal(first.body.redaction.counts.residualSensitiveEntries, 0);
    assert.deepEqual(first.body.findings.map((finding) => finding.code), ['revoked_content_retained']);
    assert.equal(first.body.summary.status, 'nominal');
    assert.equal(first.body.audit.orphanReferenceCount, 0);

    // no raw content / title / topic / tag / ref / scope value / secret echoed
    for (const secret of secrets) {
      assert.equal(first.text.includes(secret), false, `response must not echo ${secret}`);
    }
    for (const forbiddenKey of ['"content"', '"title"', '"excerpt"', '"topic"', '"tags"', '"scope"', '"sourceRef"']) {
      assert.equal(first.text.includes(forbiddenKey), false, `response must not carry a ${forbiddenKey} field`);
    }

    // deterministic for the same clock + state, and GETs wrote nothing
    const secondRead = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(secondRead.status, 200);
    assert.deepEqual(secondRead.body, first.body);
    assert.equal(contextFootprint(db), seededFootprint, 'diagnostics GETs changed no context, audit or settings row');
    const stateRowAfter = db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY);
    assert.equal(stateRowAfter.value_json, JSON.stringify(seeded));

    // --- injected clock: overdue entries are reported but NOT expired ---
    clock.now = T + 3 * HOUR;
    const bounded = await httpCall(app, 'GET', `${path}?limit=1`, { cookie: owner.cookie });
    assert.equal(bounded.status, 200, bounded.text.slice(0, 500));
    assert.equal(bounded.body.nowMs, T + 3 * HOUR);
    assert.equal(bounded.body.asOf, iso(T + 3 * HOUR));
    assert.equal(bounded.body.limits.limit, 1);
    assert.equal(bounded.body.limits.truncated, true);
    assert.deepEqual(bounded.body.limits.truncatedLists, ['lifecycle.overdue']);
    assert.equal(bounded.body.lifecycle.overdue.length, 1);
    assert.equal(bounded.body.lifecycle.counts.overdueExpiry, 2);
    assert.equal(bounded.body.lifecycle.overdue[0].entryId, overdueA.id);
    assert.equal(bounded.body.lifecycle.overdue[1], undefined);
    assert.equal(contextFootprint(db), seededFootprint, 'the clock-driven read changed no row');

    const later = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(later.status, 200, later.text.slice(0, 500));
    assert.equal(later.body.lifecycle.counts.overdueExpiry, 2);
    assert.deepEqual(later.body.lifecycle.overdue.map((item) => item.entryId), [overdueA.id, overdueB.id]);
    assert.ok(later.body.findings.some((finding) => finding.code === 'expiry_overdue'));
    assert.equal(later.body.summary.status, 'attention');
    assert.equal(later.body.summary.bySeverity.warning, 1);
    assert.equal(later.body.summary.bySeverity.info, 1);
    assert.deepEqual(JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY).value_json), seeded,
      'overdue expiry was reported without materialising it in the persisted state');

    // the existing owner entries GET is what materialises lazy expiry (proves the reported fact is real)
    res = await httpCall(app, 'GET', '/api/v1/v7/context/entries?limit=500&includeDeleted=1', { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    const afterExpiry = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY).value_json);
    assert.equal(afterExpiry.managerState.entries.find((entry) => entry.id === overdueA.id).status, 'expired');
    const afterExpiryReport = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(afterExpiryReport.status, 200);
    assert.equal(afterExpiryReport.body.lifecycle.counts.overdueExpiry, 0);
    assert.equal(afterExpiryReport.body.lifecycle.byStatus.expired, 2);
    assert.equal(afterExpiryReport.body.lifecycle.byStatus.approved, 3);
    assert.equal(afterExpiryReport.body.redaction.counts.mismatchedEntries, 0);

    // --- tampered persisted digest fails closed with a fixed 503 code ---
    const doc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY).value_json);
    doc.digest = '0'.repeat(64);
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(doc), V7_CONTEXT_STATE_KEY);
    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, {
      error: 'context state is unavailable or failed its integrity check',
      code: CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable,
    });
    assert.equal(res.text.includes('digest'), false, 'no raw digest/error is echoed');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});

// ---------------------------------------------------------------------------
// 6. Static safety: the new module has no write/IO/network/clock surface.
// ---------------------------------------------------------------------------

test('C3 context governance diagnostics: module is GET-only, SELECT-only and carries no fs/env/child-process/network surface', () => {
  const source = readFileSync(new URL('../src/contextGovernanceDiagnostics.js', import.meta.url), 'utf8');
  for (const banned of ['node:fs', 'node:child_process', 'process.env', 'child_process', 'fetch(', 'setTimeout',
    'setInterval', 'Math.random', 'node:http', 'node:https', 'node:net']) {
    assert.equal(source.includes(banned), false, `module must not contain ${banned}`);
  }
  // exactly one route registration, GET only (no other HTTP method helper)
  assert.equal((source.match(/app\.get\(/g) ?? []).length, 1, 'exactly one app.get registration');
  assert.equal(/app\.(post|put|patch|delete|all|on)\(/.test(source), false, 'no non-GET method is registered');
  // no ContextManager mutator is called; the only ContextManager static call is restore()
  for (const mutator of ['.createEntry(', '.approve(', '.revoke(', '.delete(', '.edit(', '.pin(',
    '.exclude(', '.expire(', '.review(', '.transfer(', '.setProjectPolicy(', '.exportBundle(', '.rebuild(',
    '.retrieve(', '.summarize(']) {
    assert.equal(source.includes(mutator), false, `module must not call ${mutator}`);
  }
  assert.ok(source.includes('ContextManager.restore('));
  assert.ok(source.includes("loadPersistedContextState(db)"));
  // the only Date.now occurrence is the injectable route clock default
  const nowLines = source.split('\n').filter((line) => line.includes('Date.now'));
  assert.deepEqual(nowLines.map((line) => line.trim()), ['now = () => Date.now(),']);
});
