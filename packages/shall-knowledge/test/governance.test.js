import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { KnowledgeService } from '../src/index.js';
import {
  KnowledgeConflictError,
  freshnessFor,
  getKnowledgeRecord,
  pinKnowledgeRecord,
  unpinKnowledgeRecord,
  softDeleteKnowledgeRecord,
  restoreKnowledgeRecord,
  setKnowledgeRetention,
  editKnowledgeRecord,
  searchKnowledge,
  listKnowledgeVersions,
  exportKnowledgePackage,
  importKnowledgePackage,
  applyRetention,
  DEFAULT_STALE_AFTER_DAYS,
  RETENTION_DELETE_REASON,
} from '../src/governance.js';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  for (const id of ['p1', 'p2', 'p3']) {
    db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, 'w1', ?, 'greenfield')").run(id, `Project ${id}`);
  }
  return { db, svc: new KnowledgeService(db) };
}

function seed(svc, projectId, category, content, extra = {}) {
  return svc.upsert({ projectId, category, content, ...extra });
}

function count(db, sql, ...params) {
  return db.prepare(sql).get(...params).c;
}

function makePackage(projectId, records) {
  const packaged = records.map((r) => ({
    category: r.category,
    content: r.content,
    sourceUri: r.sourceUri ?? null,
    gitRev: r.gitRev ?? null,
    docVersion: r.docVersion ?? '1',
    contentHash: r.contentHash ?? sha256(r.content),
    classification: r.classification ?? 'internal',
    verificationStatus: r.verificationStatus ?? 'unverified',
  }));
  return {
    format: 'shall-context-package',
    version: 1,
    projectId,
    exportedAt: new Date().toISOString(),
    records: packaged,
    packageHash: sha256(JSON.stringify(packaged)),
  };
}

test('0013 upgrades a populated 0012 database additively and creates the governance schema', () => {
  const db = openStore(':memory:');
  const migrationsDir = fileURLToPath(new URL('../../shall-store/migrations/', import.meta.url));
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const before = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql') && f < '0013_knowledge_governance.sql')
    .sort();
  assert.ok(before.length >= 12, 'expected the 0001..0012 migrations to be present');
  for (const file of before) {
    db.exec('BEGIN');
    db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
    db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(file.replace(/\.sql$/, ''));
    db.exec('COMMIT');
  }
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();

  // Pre-0013 data written through the untouched KnowledgeService.
  const svc = new KnowledgeService(db);
  const legacy = svc.upsert({ projectId: 'p1', category: 'architecture', content: 'legacy design', sourceUri: 'docs/legacy.md' });
  svc.verify(legacy.id, { evidence: 'review' });
  assert.equal(svc.exportPackage('p1').records.length, 1);

  const ran = migrate(db);
  assert.deepEqual(ran, ['0013_knowledge_governance', '0014_v3_product', '0015_plugin_artifacts', '0016_command_idempotency', '0017_v4_governance', '0018_proactive_intelligence', '0019_missions', '0020_reality_engine', '0021_prompt_autopilot', '0022_session_handoff', '0023_personal_memory', '0024_smart_specs', '0025_context_graph', '0026_challenger', '0027_startup_templates', '0028_model_evolution', '0029_variants', '0030_synthetic_personas', '0031_outcome_economics', '0032_product_intelligence', '0033_design_studio', '0034_preview_sessions', '0035_compute_network', '0036_commercial_readiness', '0037_preview_captures', '0038_preview_annotations', '0039_preview_annotation_actions', '0040_preview_browser_actions', '0041_preview_script_runs', '0042_preview_blocked_requests', '0043_proactive_scan_runs', '0044_proactive_scan_controls', '0045_proactive_finding_actions', '0046_compute_worker_tokens', '0047_v6_game_studio', '0048_v6_permissions', '0049_v6_game_production', '0050_v6_manual_proposals', '0051_v6_creative_studios', '0052_v6_game_monetization', '0053_v6_game_build_jobs', '0054_v6_game_play_defaults', '0055_v6_audio_cinematic_studios', '0056_v6_game_workforce', '0057_v6_play_audio_cinematic_defaults', '0058_v6_workforce_agent_link', '0059_v6_godot_project_scaffold', '0060_v6_godot_web_export', '0061_v6_godot_web_build_target', '0062_v64_accounts_identity', '0063_v65_goals', '0064_v64_resource_shares', '0065_v64_ownership_columns', '0066_v64_template_ownership', '0067_v66_schedules', '0069_v10_account_security', '0070_v8_marketplace_assets', '0071_v8_marketplace_favorites_collections']);

  const row = db.prepare('SELECT * FROM knowledge_records WHERE id = ?').get(legacy.id);
  assert.equal(row.content, 'legacy design');
  assert.equal(row.verification_status, 'verified');
  assert.equal(row.pinned_at, null);
  assert.equal(row.retention_until, null);
  assert.equal(row.deleted_at, null);
  assert.equal(row.deleted_reason, null);
  assert.equal(row.updated_by, null);

  const columns = db.prepare('PRAGMA table_info(knowledge_record_versions)').all().map((c) => c.name);
  for (const col of ['id', 'record_id', 'doc_version', 'snapshot_json', 'changed_by', 'changed_at']) {
    assert.ok(columns.includes(col), `knowledge_record_versions.${col}`);
  }
  const objects = db.prepare("SELECT name, type FROM sqlite_master WHERE name LIKE 'idx_knowledge%' OR type = 'trigger'").all();
  const names = new Map(objects.map((o) => [o.name, o.type]));
  assert.equal(names.get('trg_knowledge_records_version_au'), 'trigger');
  for (const idx of [
    'idx_knowledge_record_versions_record', 'idx_knowledge_project_pinned',
    'idx_knowledge_project_deleted', 'idx_knowledge_project_retention',
  ]) {
    assert.equal(names.get(idx), 'index', idx);
  }

  // Existing service behaviour is intact after the upgrade.
  const same = svc.upsert({ projectId: 'p1', category: 'architecture', content: 'legacy design', sourceUri: 'docs/legacy.md' });
  assert.equal(same.changed, false);
  assert.equal(svc.list({ projectId: 'p1' }).length, 1);
  assert.equal(svc.exportPackage('p1').records.length, 1);

  // Governance operates on the legacy row and the upgrade is idempotent.
  const pinned = pinKnowledgeRecord(db, { recordId: legacy.id, projectId: 'p1', changedBy: 'alice' });
  assert.equal(pinned.pinned, true);
  assert.equal(getKnowledgeRecord(db, { recordId: legacy.id, projectId: 'p1' }).verificationStatus, 'verified');
  assert.deepEqual(migrate(db), []);
});

test('pin and unpin are idempotent, audited and fail closed across projects', () => {
  const { db, svc } = setup();
  const a = seed(svc, 'p1', 'architecture', 'A design');
  const b = seed(svc, 'p2', 'architecture', 'B design');

  assert.throws(() => pinKnowledgeRecord(db, { recordId: a.id, projectId: 'p2', pinned: true }), /not found in the explicit project/);
  assert.equal(db.prepare('SELECT pinned_at FROM knowledge_records WHERE id = ?').get(a.id).pinned_at, null);

  const first = pinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', pinned: true, changedBy: 'alice' });
  assert.deepEqual(first.pinned, true);
  assert.deepEqual(first.changed, true);
  assert.ok(first.pinnedAt);
  const row = db.prepare('SELECT pinned_at, updated_by FROM knowledge_records WHERE id = ?').get(a.id);
  assert.equal(row.pinned_at, first.pinnedAt);
  assert.equal(row.updated_by, 'alice');

  const again = pinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', pinned: true });
  assert.deepEqual(again, { id: a.id, pinned: true, pinnedAt: first.pinnedAt, changed: false });

  assert.throws(() => unpinKnowledgeRecord(db, { recordId: a.id, projectId: 'p2' }), /not found in the explicit project/);
  assert.ok(db.prepare('SELECT pinned_at FROM knowledge_records WHERE id = ?').get(a.id).pinned_at);

  const unpinned = unpinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', changedBy: 'bob' });
  assert.deepEqual(unpinned, { id: a.id, pinned: false, pinnedAt: null, changed: true });
  assert.equal(db.prepare('SELECT pinned_at FROM knowledge_records WHERE id = ?').get(a.id).pinned_at, null);
  assert.equal(unpinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1' }).changed, false);

  // Pinning B's record through A's scope neither works nor mutates B.
  assert.throws(() => pinKnowledgeRecord(db, { recordId: b.id, projectId: 'p1' }), /not found in the explicit project/);
  assert.equal(db.prepare('SELECT pinned_at FROM knowledge_records WHERE id = ?').get(b.id).pinned_at, null);

  // Pinning is metadata, not content: no version snapshots.
  assert.equal(count(db, 'SELECT COUNT(*) c FROM knowledge_record_versions'), 0);
  assert.equal(count(db, "SELECT COUNT(*) c FROM audit_events WHERE action = 'knowledge.pinned' AND project_id = 'p1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM audit_events WHERE action = 'knowledge.unpinned' AND project_id = 'p1'"), 1);

  assert.throws(() => pinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', pinned: 'yes' }), /pinned must be a boolean/);
  assert.throws(() => pinKnowledgeRecord(db, { recordId: a.id, projectId: '' }), /explicit projectId/);
  assert.throws(() => pinKnowledgeRecord(db, { recordId: a.id, projectId: 'missing' }), /project not found/);
});

test('soft delete and restore are project-scoped, reversible and preserve pin state', () => {
  const { db, svc } = setup();
  const a = seed(svc, 'p1', 'decisions', 'ADR-1: keep SQLite');
  const b = seed(svc, 'p2', 'decisions', 'B ADR');
  pinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', changedBy: 'alice' });

  assert.throws(() => softDeleteKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', reason: '' }), /non-empty reason/);
  assert.throws(() => softDeleteKnowledgeRecord(db, { recordId: a.id, projectId: 'p1' }), /non-empty reason/);
  assert.throws(() => softDeleteKnowledgeRecord(db, { recordId: a.id, projectId: 'p2', reason: 'cross' }), /not found in the explicit project/);
  assert.equal(db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(a.id).deleted_at, null);

  const del = softDeleteKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', reason: '  superseded  ', changedBy: 'alice' });
  assert.equal(del.deleted, true);
  assert.equal(del.alreadyDeleted, false);
  assert.equal(del.deletedReason, 'superseded');
  const row = db.prepare('SELECT * FROM knowledge_records WHERE id = ?').get(a.id);
  assert.equal(row.deleted_reason, 'superseded');
  assert.equal(row.updated_by, 'alice');
  assert.ok(row.deleted_at);
  assert.ok(row.pinned_at, 'pin state is preserved across soft delete');

  const again = softDeleteKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', reason: 'other' });
  assert.equal(again.alreadyDeleted, true);
  assert.equal(again.deletedAt, del.deletedAt);
  assert.equal(db.prepare('SELECT deleted_reason FROM knowledge_records WHERE id = ?').get(a.id).deleted_reason, 'superseded');

  assert.throws(() => getKnowledgeRecord(db, { recordId: a.id, projectId: 'p1' }), /deleted/);
  assert.equal(getKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', includeDeleted: true }).deleted, true);
  assert.throws(() => editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', content: 'nope' }), /deleted/);
  assert.throws(() => pinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', pinned: true }), /deleted/);
  assert.throws(() => setKnowledgeRetention(db, { recordId: a.id, projectId: 'p1', retentionUntil: '2030-01-01' }), /deleted/);

  assert.equal(searchKnowledge(db, { projectId: 'p1' }).length, 0);
  const withDeleted = searchKnowledge(db, { projectId: 'p1', includeDeleted: true });
  assert.equal(withDeleted.length, 1);
  assert.equal(withDeleted[0].deleted, true);
  assert.equal(withDeleted[0].deletedReason, 'superseded');

  // Cross-project restore refuses and leaves A deleted.
  assert.throws(() => restoreKnowledgeRecord(db, { recordId: a.id, projectId: 'p2' }), /not found in the explicit project/);
  assert.ok(db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(a.id).deleted_at);

  const restored = restoreKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', changedBy: 'bob' });
  assert.deepEqual(restored, { id: a.id, deleted: false, restored: true, deletedAt: null });
  const live = db.prepare('SELECT * FROM knowledge_records WHERE id = ?').get(a.id);
  assert.equal(live.deleted_at, null);
  assert.equal(live.deleted_reason, null);
  assert.ok(live.pinned_at);
  assert.equal(restoreKnowledgeRecord(db, { recordId: a.id, projectId: 'p1' }).restored, false);
  assert.equal(searchKnowledge(db, { projectId: 'p1' }).length, 1);

  assert.equal(db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(b.id).deleted_at, null);
  assert.equal(count(db, "SELECT COUNT(*) c FROM audit_events WHERE action = 'knowledge.soft_deleted' AND project_id = 'p1'"), 1);
  assert.equal(count(db, "SELECT COUNT(*) c FROM audit_events WHERE action = 'knowledge.restored' AND project_id = 'p1'"), 1);
});

test('search escapes LIKE wildcards, scopes to the project and reports metadata', () => {
  const { db, svc } = setup();
  const pct = seed(svc, 'p1', 'operations', 'discount 100% approved for legacy', { sourceUri: 'runbooks/discount.md' });
  const thousand = seed(svc, 'p1', 'operations', 'discount 1000 approved for new');
  const under = seed(svc, 'p1', 'operations', 'field a_b is literal');
  const axb = seed(svc, 'p1', 'operations', 'field axb is not literal');
  const slash = seed(svc, 'p1', 'architecture', 'path C:\\docs\\runbook lives here', { sourceUri: 'docs/arch.md' });
  const plain = seed(svc, 'p1', 'delivery', 'plain delivery note');
  const foreign = seed(svc, 'p2', 'operations', 'discount 100% secret in project B');
  svc.verify(plain.id, { evidence: 'review' });

  const ids = (rows) => rows.map((r) => r.id).sort();
  assert.deepEqual(ids(searchKnowledge(db, { projectId: 'p1', query: '100%' })), [pct.id]);
  assert.deepEqual(ids(searchKnowledge(db, { projectId: 'p1', query: 'a_b' })), [under.id]);
  assert.deepEqual(ids(searchKnowledge(db, { projectId: 'p1', query: 'C:\\docs' })), [slash.id]);

  // '%' and '_' alone match literally, never everything.
  const pctMatches = searchKnowledge(db, { projectId: 'p1', query: '%' });
  assert.deepEqual(ids(pctMatches), [pct.id]);
  assert.ok(pctMatches.every((r) => r.projectId === 'p1'));
  const underMatches = searchKnowledge(db, { projectId: 'p1', query: '_' });
  assert.deepEqual(ids(underMatches), [under.id]);

  // No project-B record can surface in project-A results.
  const all = searchKnowledge(db, { projectId: 'p1', limit: 200 });
  assert.equal(all.length, 6);
  assert.ok(!all.some((r) => r.id === foreign.id));
  assert.ok(all.some((r) => r.id === thousand.id));
  assert.ok(all.some((r) => r.id === axb.id));
  assert.ok(!JSON.stringify(all).includes('secret in project B'));
  assert.deepEqual(ids(searchKnowledge(db, { projectId: 'p2', query: '100%' })), [foreign.id]);
  assert.equal(searchKnowledge(db, { projectId: 'p3' }).length, 0);

  // source_uri is searchable too.
  assert.deepEqual(ids(searchKnowledge(db, { projectId: 'p1', query: 'arch.md' })), [slash.id]);

  // Result metadata: source, verification and freshness.
  const op = searchKnowledge(db, { projectId: 'p1', query: 'discount 100% approved' })[0];
  assert.equal(op.sourceUri, 'runbooks/discount.md');
  assert.deepEqual(op.source, { uri: 'runbooks/discount.md', gitRev: null, repositoryId: null });
  assert.equal(op.verificationStatus, 'unverified');
  assert.equal(op.pinned, false);
  assert.equal(op.pinnedAt, null);
  assert.equal(op.freshness.verified, false);
  assert.equal(op.freshness.needsVerification, true);
  assert.equal(typeof op.freshness.ageDays, 'number');
  const verifiedRow = searchKnowledge(db, { projectId: 'p1', query: 'plain delivery' })[0];
  assert.equal(verifiedRow.verificationStatus, 'verified');
  assert.ok(verifiedRow.verifiedAt);
  assert.equal(verifiedRow.freshness.verified, true);
  assert.equal(verifiedRow.freshness.basis, 'verified_at');

  // category filter, limit and validation.
  assert.deepEqual(ids(searchKnowledge(db, { projectId: 'p1', category: 'delivery' })), [plain.id]);
  assert.equal(searchKnowledge(db, { projectId: 'p1', limit: 2 }).length, 2);
  assert.throws(() => searchKnowledge(db, { projectId: 'p1', category: 'vibes' }), /unknown context category/);
  assert.throws(() => searchKnowledge(db, { projectId: 'p1', limit: 0 }), /limit/);
  assert.throws(() => searchKnowledge(db, { projectId: 'p1', limit: 1.5 }), /limit/);
  assert.throws(() => searchKnowledge(db, {}), /explicit projectId/);
  assert.throws(() => searchKnowledge(db, { projectId: 'nope' }), /project not found/);
  assert.throws(() => searchKnowledge(db, { projectId: 'p1', query: 42 }), /query must be a string/);
  assert.throws(() => searchKnowledge(db, { projectId: 'p1', includeDeleted: 'yes' }), /includeDeleted must be a boolean/);

  // Pinned records sort ahead of newer unpinned ones.
  const newest = seed(svc, 'p1', 'delivery', 'newest delivery note');
  pinKnowledgeRecord(db, { recordId: op.id, projectId: 'p1' });
  const ordered = searchKnowledge(db, { projectId: 'p1', limit: 200 });
  assert.equal(ordered[0].id, op.id);
  assert.equal(ordered[0].pinned, true);
  assert.ok(ordered.findIndex((r) => r.id === newest.id) > 0);
});

test('edit snapshots the old row, increments docVersion and rejects stale expectations', () => {
  const { db, svc } = setup();
  const a = seed(svc, 'p1', 'architecture', 'design v1', { sourceUri: null });
  const before = getKnowledgeRecord(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(before.docVersion, '1');
  assert.equal(before.contentHash, sha256('design v1'));

  assert.throws(
    () => editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', content: 'nope', expectedDocVersion: '9' }),
    (err) => err instanceof KnowledgeConflictError && err.code === 'KNOWLEDGE_CONFLICT' && err.status === 409 && /conflict/.test(err.message),
  );
  assert.throws(
    () => editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', content: 'nope', expectedContentHash: 'deadbeef' }),
    (err) => err instanceof KnowledgeConflictError && err.status === 409,
  );
  assert.equal(getKnowledgeRecord(db, { recordId: a.id, projectId: 'p1' }).content, 'design v1');
  assert.equal(count(db, 'SELECT COUNT(*) c FROM knowledge_record_versions'), 0);

  const edited = editKnowledgeRecord(db, {
    recordId: a.id, projectId: 'p1', content: 'design v2',
    expectedDocVersion: '1', expectedContentHash: before.contentHash, changedBy: 'bob',
  });
  assert.deepEqual(edited.changedFields, ['content']);
  assert.equal(edited.changed, true);
  assert.equal(edited.docVersion, '2');
  assert.equal(edited.contentHash, sha256('design v2'));
  const row = getKnowledgeRecord(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(row.content, 'design v2');
  assert.equal(row.docVersion, '2');
  assert.equal(row.updatedBy, 'bob');

  let versions = listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(versions.length, 1);
  assert.equal(versions[0].docVersion, '1');
  assert.equal(versions[0].changedBy, 'bob');
  assert.equal(versions[0].recordId, a.id);
  assert.ok(versions[0].changedAt);
  const snap = versions[0].snapshot;
  assert.equal(snap.content, 'design v1');
  assert.equal(snap.doc_version, '1');
  assert.equal(snap.content_hash, before.contentHash);
  assert.equal(snap.source_uri, null); // NULL-safe trigger snapshot
  assert.equal(snap.project_id, 'p1');
  assert.equal(snap.updated_by, null);
  assert.equal(snap.verified_at, null);
  assert.equal(Object.prototype.hasOwnProperty.call(snap, 'source_uri'), true);

  // Stale expected version now conflicts and reports the actual state.
  assert.throws(
    () => editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', content: 'v2.1', expectedDocVersion: '1' }),
    (err) => err instanceof KnowledgeConflictError && err.actualDocVersion === '2',
  );

  // A no-op edit writes neither the row nor a snapshot.
  const noop = editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', content: 'design v2', expectedDocVersion: '2' });
  assert.equal(noop.changed, false);
  assert.equal(noop.docVersion, '2');
  assert.equal(listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' }).length, 1);

  // A classification-only edit snapshots the previous classification.
  const reclass = editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', classification: 'confidential', expectedDocVersion: '2', changedBy: 'carol' });
  assert.deepEqual(reclass.changedFields, ['classification']);
  assert.equal(reclass.docVersion, '3');
  versions = listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(versions.length, 2);
  assert.equal(versions[1].docVersion, '2');
  assert.equal(versions[1].changedBy, 'carol');
  assert.equal(versions[1].snapshot.classification, 'internal');
  assert.equal(versions[1].snapshot.content, 'design v2');

  // Changing a NULL source_uri snapshots the NULL old value.
  const moved = editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', sourceUri: 'docs/design.md', expectedDocVersion: '3' });
  assert.deepEqual(moved.changedFields, ['source_uri']);
  assert.equal(moved.docVersion, '4');
  versions = listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(versions.length, 3);
  assert.equal(versions[2].snapshot.source_uri, null);
  assert.equal(versions[2].snapshot.doc_version, '3');

  // Validation.
  assert.throws(() => editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', content: '   ' }), /content is required/);
  assert.throws(() => editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', classification: 'secret' }), /invalid classification/);
  assert.throws(() => editKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', sourceUri: 7 }), /sourceUri must be a string or null/);

  assert.equal(count(db, "SELECT COUNT(*) c FROM audit_events WHERE action = 'knowledge.edited' AND project_id = 'p1'"), 3);

  // History survives soft delete and stays project-scoped.
  softDeleteKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', reason: 'cleanup' });
  assert.equal(listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' }).length, 3);
  assert.throws(() => listKnowledgeVersions(db, { recordId: a.id, projectId: 'p2' }), /not found in the explicit project/);
});

test('version trigger fires only for real tracked changes and captures NULL transitions', () => {
  const { db, svc } = setup();
  const a = seed(svc, 'p1', 'architecture', 'trigger v1', { sourceUri: null });

  // Raw SQL change of a tracked field snapshots the OLD row; with no actor on
  // the row, changed_by is NULL and the NULL source_uri is preserved as JSON null.
  db.prepare("UPDATE knowledge_records SET source_uri = 'docs/raw.md' WHERE id = ?").run(a.id);
  let versions = listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(versions.length, 1);
  assert.equal(versions[0].changedBy, null);
  assert.equal(versions[0].snapshot.source_uri, null);
  assert.equal(versions[0].snapshot.content, 'trigger v1');
  assert.equal(versions[0].snapshot.updated_by, null);

  // Verification and pinning are metadata, not content: no new snapshots.
  svc.verify(a.id, { evidence: 'review' });
  pinKnowledgeRecord(db, { recordId: a.id, projectId: 'p1', changedBy: 'alice' });
  assert.equal(listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' }).length, 1);

  // A same-value UPDATE naming a tracked column must not snapshot.
  db.prepare('UPDATE knowledge_records SET content = content WHERE id = ?').run(a.id);
  assert.equal(listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' }).length, 1);

  // Non-tracked fields never snapshot.
  db.prepare("UPDATE knowledge_records SET verification_status = 'unverified', retention_until = '2030-01-01T00:00:00.000Z', pinned_at = NULL WHERE id = ?").run(a.id);
  assert.equal(listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' }).length, 1);

  // A doc_version-only change snapshots too. changed_by mirrors NEW.updated_by
  // (still 'alice' from the earlier pin because raw SQL did not supply an actor).
  db.prepare("UPDATE knowledge_records SET doc_version = '9' WHERE id = ?").run(a.id);
  versions = listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(versions.length, 2);
  assert.equal(versions[1].docVersion, '1');
  assert.equal(versions[1].changedBy, 'alice');
  assert.equal(versions[1].snapshot.doc_version, '1');
  assert.equal(versions[1].snapshot.source_uri, 'docs/raw.md');
  assert.equal(versions[1].snapshot.updated_by, 'alice');

  // Changing a non-NULL source_uri back to NULL snapshots the old value.
  db.prepare('UPDATE knowledge_records SET source_uri = NULL WHERE id = ?').run(a.id);
  versions = listKnowledgeVersions(db, { recordId: a.id, projectId: 'p1' });
  assert.equal(versions.length, 3);
  assert.equal(versions[2].snapshot.source_uri, 'docs/raw.md');
  assert.equal(versions[2].docVersion, '9');

  // Hard-delete maintenance paths never leave orphan history: FK cascade when
  // foreign_keys is ON, and the delete trigger for paths that disable FKs.
  db.prepare('DELETE FROM knowledge_records WHERE id = ?').run(a.id);
  assert.equal(count(db, 'SELECT COUNT(*) c FROM knowledge_record_versions WHERE record_id = ?', a.id), 0);

  const b = seed(svc, 'p1', 'architecture', 'delete me', { sourceUri: 'docs/delete.md' });
  editKnowledgeRecord(db, { recordId: b.id, projectId: 'p1', content: 'delete me v2' });
  assert.equal(listKnowledgeVersions(db, { recordId: b.id, projectId: 'p1' }).length, 1);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM knowledge_records WHERE id = ?').run(b.id);
  db.exec('PRAGMA foreign_keys = ON');
  assert.equal(count(db, 'SELECT COUNT(*) c FROM knowledge_record_versions WHERE record_id = ?', b.id), 0);
});

test('edit refuses historical rows and source_uri lineage collisions', () => {
  const { db, svc } = setup();
  const v1 = seed(svc, 'p1', 'architecture', 'lineage one v1', { sourceUri: 'docs/a.md' });
  const v2 = seed(svc, 'p1', 'architecture', 'lineage one v2', { sourceUri: 'docs/a.md' });
  assert.equal(v2.docVersion, '2');
  // Pin created_at order so the legacy upsert's lineage lookup is deterministic.
  db.prepare("UPDATE knowledge_records SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(v1.id);
  db.prepare("UPDATE knowledge_records SET created_at = '2026-01-01T00:00:01.000Z' WHERE id = ?").run(v2.id);
  const other = seed(svc, 'p1', 'architecture', 'other lineage', { sourceUri: 'docs/b.md' });
  const foreign = seed(svc, 'p2', 'architecture', 'foreign', { sourceUri: 'docs/a.md' });

  // Editing an older row of the lineage is a conflict, even with the right version.
  assert.throws(
    () => editKnowledgeRecord(db, { recordId: v1.id, projectId: 'p1', content: 'rewrite history', expectedDocVersion: '1' }),
    (err) => err instanceof KnowledgeConflictError && /current version/.test(err.message),
  );
  assert.equal(count(db, 'SELECT COUNT(*) c FROM knowledge_record_versions'), 0);
  assert.equal(getKnowledgeRecord(db, { recordId: v1.id, projectId: 'p1' }).content, 'lineage one v1');

  // Editing the head works and increments from its doc_version.
  const headEdit = editKnowledgeRecord(db, { recordId: v2.id, projectId: 'p1', content: 'lineage one v3', expectedDocVersion: '2' });
  assert.equal(headEdit.docVersion, '3');
  assert.equal(listKnowledgeVersions(db, { recordId: v2.id, projectId: 'p1' }).length, 1);

  // Moving another lineage onto an existing source_uri conflicts.
  assert.throws(
    () => editKnowledgeRecord(db, { recordId: other.id, projectId: 'p1', sourceUri: 'docs/a.md' }),
    (err) => err instanceof KnowledgeConflictError && /target source lineage/.test(err.message),
  );
  assert.equal(getKnowledgeRecord(db, { recordId: other.id, projectId: 'p1' }).sourceUri, 'docs/b.md');

  // Editing across projects is not-found and mutates nothing.
  assert.throws(() => editKnowledgeRecord(db, { recordId: v2.id, projectId: 'p2', content: 'hijack' }), /not found in the explicit project/);
  assert.equal(getKnowledgeRecord(db, { recordId: v2.id, projectId: 'p1' }).content, 'lineage one v3');
  assert.throws(() => listKnowledgeVersions(db, { recordId: v2.id, projectId: 'p2' }), /not found in the explicit project/);
  assert.equal(getKnowledgeRecord(db, { recordId: foreign.id, projectId: 'p2' }).content, 'foreign');
  assert.throws(() => getKnowledgeRecord(db, { recordId: foreign.id, projectId: 'p1' }), /not found in the explicit project/);

  // The legacy upsert continues from the edited head (v3 -> v4).
  const next = seed(svc, 'p1', 'architecture', 'lineage one v4', { sourceUri: 'docs/a.md' });
  assert.equal(next.docVersion, '4');
});

test('getKnowledgeRecord returns source, verification, pin and freshness metadata in-project only', () => {
  const { db, svc } = setup();
  const rec = seed(svc, 'p1', 'security_governance', 'threat model', {
    sourceUri: 'docs/threat.md', gitRev: 'abc123', classification: 'confidential',
  });
  svc.verify(rec.id, { evidence: 'review' });
  pinKnowledgeRecord(db, { recordId: rec.id, projectId: 'p1', changedBy: 'alice' });
  const now = new Date(Date.now() + 10 * 86400000);
  const view = getKnowledgeRecord(db, { recordId: rec.id, projectId: 'p1', now });
  assert.equal(view.projectId, 'p1');
  assert.equal(view.category, 'security_governance');
  assert.equal(view.content, 'threat model');
  assert.equal(view.sourceUri, 'docs/threat.md');
  assert.deepEqual(view.source, { uri: 'docs/threat.md', gitRev: 'abc123', repositoryId: null });
  assert.equal(view.verificationStatus, 'verified');
  assert.ok(view.verifiedAt);
  assert.equal(view.pinned, true);
  assert.ok(view.pinnedAt);
  assert.equal(view.classification, 'confidential');
  assert.equal(view.deleted, false);
  assert.equal(view.retentionUntil, null);
  assert.equal(view.freshness.verified, true);
  assert.equal(view.freshness.basis, 'verified_at');
  assert.ok(view.freshness.ageDays >= 10);
  assert.equal(view.freshness.stale, false);

  assert.throws(() => getKnowledgeRecord(db, { recordId: rec.id, projectId: 'p2' }), /not found in the explicit project/);
  assert.throws(() => getKnowledgeRecord(db, { recordId: rec.id }), /explicit projectId/);
  assert.throws(() => getKnowledgeRecord(db, { recordId: rec.id, projectId: 'p1', includeDeleted: 'yes' }), /includeDeleted must be a boolean/);
});

test('freshnessFor reports age, basis, verification and age-based staleness', () => {
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  const raw = { verification_status: 'unverified', created_at: '2026-01-01T00:00:00.000Z', updated_at: null, verified_at: null };
  const fresh = freshnessFor(raw, new Date(base + 10 * 86400000));
  assert.equal(fresh.ageDays, 10);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.verified, false);
  assert.equal(fresh.needsVerification, true);
  assert.equal(fresh.basis, 'created_at');
  assert.equal(fresh.staleAfterDays, DEFAULT_STALE_AFTER_DAYS);
  assert.equal(fresh.asOf, '2026-01-11T00:00:00.000Z');

  const stale = freshnessFor(raw, base + 100 * 86400000);
  assert.equal(stale.ageDays, 100);
  assert.equal(stale.stale, true);

  // updated_at wins over created_at for unverified rows.
  const updated = freshnessFor({
    verification_status: 'unverified', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-02-01T00:00:00.000Z',
  }, base + 40 * 86400000);
  assert.equal(updated.basis, 'updated_at');
  assert.equal(updated.ageDays, 9);

  // Verified rows age from verified_at and stay verified.
  const verified = freshnessFor({
    verification_status: 'verified', created_at: '2026-01-01T00:00:00.000Z', verified_at: '2026-02-01T00:00:00.000Z',
  }, base + 100 * 86400000);
  assert.equal(verified.basis, 'verified_at');
  assert.equal(verified.ageDays, 69);
  assert.equal(verified.verified, true);
  assert.equal(verified.needsVerification, false);
  assert.equal(verified.stale, false);

  // camelCase views work too, and the threshold is configurable.
  const viewShape = freshnessFor({ verificationStatus: 'verified', verifiedAt: '2026-02-01T00:00:00.000Z' }, base + 200 * 86400000, { staleAfterDays: 30 });
  assert.equal(viewShape.ageDays, 169);
  assert.equal(viewShape.stale, true);
  assert.equal(viewShape.staleAfterDays, 30);

  // Future timestamps clamp to zero days; missing timestamps fail stale.
  assert.equal(freshnessFor(raw, base - 86400000).ageDays, 0);
  const unknown = freshnessFor({ verification_status: 'unverified' }, base);
  assert.equal(unknown.ageDays, null);
  assert.equal(unknown.stale, true);
  assert.equal(unknown.basis, null);

  assert.throws(() => freshnessFor(raw, 'not-a-date'), /invalid now/);
  assert.throws(() => freshnessFor(raw, base, { staleAfterDays: -1 }), /staleAfterDays/);
  assert.throws(() => freshnessFor(null, base), /requires a knowledge record/);
});

test('export wraps KnowledgeService output, excludes soft-deleted rows and stays in-project', () => {
  const { db, svc } = setup();
  const a1 = seed(svc, 'p1', 'architecture', 'A live one', { sourceUri: 'docs/a.md' });
  const a2 = seed(svc, 'p1', 'delivery', 'A deleted soon');
  seed(svc, 'p2', 'architecture', 'B SECRET');
  svc.verify(a1.id, { evidence: 'review' });

  const full = exportKnowledgePackage(db, { projectId: 'p1', service: svc });
  assert.equal(full.format, 'shall-context-package');
  assert.equal(full.version, 1);
  assert.equal(full.projectId, 'p1');
  assert.equal(full.records.length, 2);
  assert.equal(full.packageHash, sha256(JSON.stringify(full.records)));
  assert.ok(!JSON.stringify(full).includes('B SECRET'));
  assert.deepEqual(full.records.map((r) => r.content).sort(), ['A deleted soon', 'A live one']);
  assert.ok(full.records.every((r) => !('projectId' in r) && !('pinnedAt' in r)));

  softDeleteKnowledgeRecord(db, { recordId: a2.id, projectId: 'p1', reason: 'obsolete' });
  // The unchanged legacy export still includes the tombstoned row; governance export excludes it.
  assert.equal(svc.exportPackage('p1').records.length, 2);
  const afterDelete = exportKnowledgePackage(db, { projectId: 'p1', service: svc });
  assert.equal(afterDelete.records.length, 1);
  assert.equal(afterDelete.records[0].content, 'A live one');
  assert.equal(afterDelete.records[0].docVersion, '1');
  assert.equal(afterDelete.records[0].verificationStatus, 'verified');
  assert.equal(afterDelete.packageHash, sha256(JSON.stringify(afterDelete.records)));
  assert.ok(!JSON.stringify(afterDelete).includes('A deleted soon'));
  // Still a valid package for the existing importer.
  const res = svc.importPackage('p1', afterDelete);
  assert.equal(res.total, 1);

  // Service is optional; built from the same db it yields the same records/hash.
  const noService = exportKnowledgePackage(db, { projectId: 'p1' });
  assert.deepEqual(noService.records, afterDelete.records);
  assert.equal(noService.packageHash, afterDelete.packageHash);

  // A service bound to a different store handle is refused.
  const other = setup();
  assert.throws(() => exportKnowledgePackage(db, { projectId: 'p1', service: other.svc }), /same store handle/);
  // Explicit ownership is required.
  assert.throws(() => exportKnowledgePackage(db, { projectId: '', service: svc }), /explicit projectId/);
  assert.throws(() => exportKnowledgePackage(db, { projectId: 'nope', service: svc }), /project not found/);
});

test('import rejects foreign or mismatched project packages, tampering and invalid records atomically', () => {
  const { db, svc } = setup();
  // A valid package for p1 built in a separate DB through KnowledgeService.exportPackage.
  const src = setup();
  const s1 = seed(src.svc, 'p1', 'architecture', 'imported architecture', { sourceUri: 'docs/arch.md' });
  src.svc.verify(s1.id, { evidence: 'review' });
  seed(src.svc, 'p1', 'decisions', 'imported decision');
  const pkg = src.svc.exportPackage('p1');

  // Mismatched/foreign target is refused before anything is written.
  assert.throws(() => importKnowledgePackage(db, { projectId: 'p2', service: svc, pkg }), /package projectId must match the explicit projectId/);
  assert.equal(searchKnowledge(db, { projectId: 'p2' }).length, 0);
  assert.equal(searchKnowledge(db, { projectId: 'p1' }).length, 0);
  const { projectId: _missing, ...noProject } = pkg;
  assert.throws(() => importKnowledgePackage(db, { projectId: 'p1', service: svc, pkg: noProject }), /package projectId must match/);
  assert.throws(
    () => importKnowledgePackage(db, { projectId: 'p1', service: svc, pkg: { ...pkg, projectId: 'p2', packageHash: sha256(JSON.stringify(pkg.records)) } }),
    /package projectId must match/,
  );
  assert.equal(searchKnowledge(db, { projectId: 'p1' }).length, 0);

  // Successful same-project import.
  const res = importKnowledgePackage(db, { projectId: 'p1', service: svc, pkg });
  assert.deepEqual(res, { projectId: 'p1', imported: 2, unchanged: 0, total: 2 });
  const rows = searchKnowledge(db, { projectId: 'p1' });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.projectId === 'p1'));
  assert.equal(rows.find((r) => r.category === 'architecture').verificationStatus, 'verified');
  assert.equal(searchKnowledge(db, { projectId: 'p2' }).length, 0);
  assert.deepEqual(
    importKnowledgePackage(db, { projectId: 'p1', service: svc, pkg }),
    { projectId: 'p1', imported: 0, unchanged: 2, total: 2 },
  );

  // Known limitation of delegating to the existing importer: identical content in
  // a tombstoned lineage is reported unchanged, not resurrected; restore explicitly.
  const decisionsRow = rows.find((r) => r.category === 'decisions');
  softDeleteKnowledgeRecord(db, { recordId: decisionsRow.id, projectId: 'p1', reason: 'cleanup' });
  assert.deepEqual(
    importKnowledgePackage(db, { projectId: 'p1', service: svc, pkg }),
    { projectId: 'p1', imported: 0, unchanged: 2, total: 2 },
  );
  assert.equal(searchKnowledge(db, { projectId: 'p1' }).length, 1);
  restoreKnowledgeRecord(db, { recordId: decisionsRow.id, projectId: 'p1' });
  assert.equal(searchKnowledge(db, { projectId: 'p1' }).length, 2);

  // Tampering: outer package hash mismatch.
  const tampered = structuredClone(pkg);
  tampered.records[0].content = 'EVIL';
  assert.throws(() => importKnowledgePackage(db, { projectId: 'p1', service: svc, pkg: tampered }), /hash mismatch/);

  // Tampering: inner record hash mismatch with a recomputed package hash.
  const inner = structuredClone(pkg);
  inner.records[0].contentHash = 'deadbeef';
  inner.packageHash = sha256(JSON.stringify(inner.records));
  assert.throws(() => importKnowledgePackage(db, { projectId: 'p1', service: svc, pkg: inner }), /integrity failure/);

  // Invalid record fields are rejected before any write (first record valid, second invalid).
  const freshTarget = setup();
  const validRecord = {
    category: 'operations', content: 'fresh runbook', sourceUri: null, gitRev: null,
    docVersion: '1', classification: 'internal', verificationStatus: 'unverified',
  };
  const valid = { ...validRecord, contentHash: sha256(validRecord.content) };
  const invalidCases = [
    { ...valid, category: 'vibes' },
    { ...valid, content: '   ' },
    { ...valid, classification: 'secret' },
    { ...valid, verificationStatus: 'trust-me' },
    { ...valid, sourceUri: 7 },
    { ...valid, gitRev: 7 },
  ];
  for (const bad of invalidCases) {
    const rec = { ...bad };
    if (typeof rec.content === 'string') rec.contentHash = sha256(rec.content);
    const badPkg = makePackage('p1', [valid, rec]);
    assert.throws(
      () => importKnowledgePackage(freshTarget.db, { projectId: 'p1', service: freshTarget.svc, pkg: badPkg }),
      /invalid knowledge package record/,
    );
    assert.equal(searchKnowledge(freshTarget.db, { projectId: 'p1' }).length, 0, 'no partial import');
  }

  assert.throws(() => importKnowledgePackage(freshTarget.db, { projectId: 'p1', service: freshTarget.svc, pkg: { ...pkg, format: 'other' } }), /unsupported package format/);
  assert.throws(() => importKnowledgePackage(freshTarget.db, { projectId: 'p1', service: freshTarget.svc, pkg: { ...pkg, version: 2 } }), /unsupported package format/);
  assert.throws(
    () => importKnowledgePackage(freshTarget.db, { projectId: 'p1', service: freshTarget.svc, pkg: { ...pkg, records: 'nope', packageHash: sha256(JSON.stringify('nope')) } }),
    /package records must be an array/,
  );
  assert.throws(() => importKnowledgePackage(freshTarget.db, { projectId: 'p1', service: freshTarget.svc, pkg: null }), /must be an object/);
  assert.throws(() => importKnowledgePackage(freshTarget.db, { projectId: 'nope', service: freshTarget.svc, pkg }), /project not found/);
  assert.equal(searchKnowledge(freshTarget.db, { projectId: 'p1' }).length, 0);
  assert.throws(() => importKnowledgePackage(freshTarget.db, { projectId: 'p1', service: svc, pkg: makePackage('p1', [valid]) }), /same store handle/);
});

test('applyRetention dry-run then apply soft-deletes only expired unpinned live records in-project', () => {
  const { db, svc } = setup();
  const now = '2026-06-01T00:00:00.000Z';
  const past = '2026-05-01T00:00:00.000Z';
  const future = '2027-01-01T00:00:00.000Z';

  const expired = seed(svc, 'p1', 'operations', 'expired runbook');
  const expiredVerified = seed(svc, 'p1', 'operations', 'expired verified runbook');
  svc.verify(expiredVerified.id, { evidence: 'review' });
  const pinned = seed(svc, 'p1', 'operations', 'pinned expired runbook');
  const futureRec = seed(svc, 'p1', 'operations', 'future runbook');
  const noDeadline = seed(svc, 'p1', 'operations', 'no deadline runbook');
  const alreadyDeleted = seed(svc, 'p1', 'operations', 'already deleted runbook');
  const boundary = seed(svc, 'p1', 'operations', 'boundary runbook');
  const foreign = seed(svc, 'p2', 'operations', 'foreign expired runbook');

  setKnowledgeRetention(db, { recordId: expired.id, projectId: 'p1', retentionUntil: past });
  setKnowledgeRetention(db, { recordId: expiredVerified.id, projectId: 'p1', retentionUntil: past });
  setKnowledgeRetention(db, { recordId: pinned.id, projectId: 'p1', retentionUntil: past });
  setKnowledgeRetention(db, { recordId: futureRec.id, projectId: 'p1', retentionUntil: future });
  setKnowledgeRetention(db, { recordId: alreadyDeleted.id, projectId: 'p1', retentionUntil: past });
  setKnowledgeRetention(db, { recordId: boundary.id, projectId: 'p1', retentionUntil: now });
  setKnowledgeRetention(db, { recordId: foreign.id, projectId: 'p2', retentionUntil: past });
  pinKnowledgeRecord(db, { recordId: pinned.id, projectId: 'p1' });
  softDeleteKnowledgeRecord(db, { recordId: alreadyDeleted.id, projectId: 'p1', reason: 'manual' });

  assert.throws(() => setKnowledgeRetention(db, { recordId: expired.id, projectId: 'p2', retentionUntil: future }), /not found in the explicit project/);
  assert.throws(() => setKnowledgeRetention(db, { recordId: expired.id, projectId: 'p1', retentionUntil: 'not-a-date' }), /invalid retentionUntil/);

  // Dry run reports what would go and writes nothing.
  const dry = applyRetention(db, { projectId: 'p1', now, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.ids.slice().sort(), [expired.id, expiredVerified.id].sort());
  assert.equal(dry.count, 2);
  assert.equal(db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(expired.id).deleted_at, null);
  assert.equal(db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(expiredVerified.id).deleted_at, null);
  assert.equal(count(db, "SELECT COUNT(*) c FROM audit_events WHERE action = 'knowledge.retention_applied'"), 0);

  // Apply: only the eligible rows are soft-deleted.
  const applied = applyRetention(db, { projectId: 'p1', now });
  assert.deepEqual(applied.ids.slice().sort(), [expired.id, expiredVerified.id].sort());
  assert.equal(applied.count, 2);
  for (const id of applied.ids) {
    const r = db.prepare('SELECT * FROM knowledge_records WHERE id = ?').get(id);
    assert.equal(r.deleted_at, now);
    assert.equal(r.deleted_reason, RETENTION_DELETE_REASON);
    assert.equal(r.updated_by, 'system:retention');
  }
  // No hard delete: rows and content still present; verification flag preserved.
  assert.equal(count(db, 'SELECT COUNT(*) c FROM knowledge_records'), 8);
  const vrow = db.prepare('SELECT verification_status, content FROM knowledge_records WHERE id = ?').get(expiredVerified.id);
  assert.equal(vrow.verification_status, 'verified');
  assert.equal(vrow.content, 'expired verified runbook');

  for (const [id, label] of [
    [pinned.id, 'pinned'], [futureRec.id, 'future'], [noDeadline.id, 'no deadline'],
    [boundary.id, 'boundary'], [alreadyDeleted.id, 'already deleted'], [foreign.id, 'foreign'],
  ]) {
    const r = db.prepare('SELECT deleted_at, deleted_reason FROM knowledge_records WHERE id = ?').get(id);
    if (label === 'already deleted') {
      assert.ok(r.deleted_at);
      assert.equal(r.deleted_reason, 'manual');
    } else {
      assert.equal(r.deleted_at, null, `${label} must stay live`);
    }
  }

  // Second run: nothing new; other project unaffected apart from its own expired row.
  assert.deepEqual(applyRetention(db, { projectId: 'p1', now }).ids, []);
  const otherRun = applyRetention(db, { projectId: 'p2', now });
  assert.deepEqual(otherRun.ids, [foreign.id]);
  assert.notEqual(db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(foreign.id).deleted_at, null);
  assert.equal(count(db, "SELECT COUNT(*) c FROM audit_events WHERE action = 'knowledge.retention_applied'"), 2);

  // Restoring an expired record keeps retention_until, so it is eligible again.
  const restored = restoreKnowledgeRecord(db, { recordId: expired.id, projectId: 'p1' });
  assert.equal(restored.restored, true);
  assert.equal(getKnowledgeRecord(db, { recordId: expired.id, projectId: 'p1' }).retentionUntil, past);
  const again = applyRetention(db, { projectId: 'p1', now });
  assert.deepEqual(again.ids, [expired.id]);

  // Retention can be cleared or set on live records only.
  assert.equal(setKnowledgeRetention(db, { recordId: futureRec.id, projectId: 'p1', retentionUntil: null }).retentionUntil, null);
  assert.equal(setKnowledgeRetention(db, { recordId: futureRec.id, projectId: 'p1', retentionUntil: null }).changed, false);
  assert.throws(() => setKnowledgeRetention(db, { recordId: expired.id, projectId: 'p1', retentionUntil: future }), /deleted/);
  // Retention management never creates content version snapshots.
  assert.equal(count(db, 'SELECT COUNT(*) c FROM knowledge_record_versions'), 0);

  assert.throws(() => applyRetention(db, { projectId: 'p1', now: 'bogus' }), /invalid now/);
  assert.throws(() => applyRetention(db, { projectId: 'p1', now, dryRun: 'yes' }), /dryRun must be a boolean/);
  assert.throws(() => applyRetention(db, { projectId: '', now }), /explicit projectId/);
});
