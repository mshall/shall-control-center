import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openStore, migrate } from '@shall/shall-store';
import { MemoryService, MEMORY_EXPORT_FORMAT, MEMORY_EXPORT_VERSION } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Memory project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p3','w1','Mapped project','greenfield');`);
  return db;
}

const canonical = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item === undefined ? null : item)).join(',')}]`;
  return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
};
// Test-only helper for constructing a validly checksummed but semantically invalid bundle.
function seal(bundle) {
  const { integrity: _ignored, ...payload } = bundle;
  return { ...payload, integrity: { algorithm: 'sha256', digest: createHash('sha256').update(canonical(payload)).digest('hex') } };
}
const countRows = (db, table) => db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;

test('memory scope isolation and explicit vs inferred approval rules', () => {
  const db = setup(); const svc = new MemoryService(db);
  const explicit = svc.create({ projectId: 'p1', scope: 'project', title: 'Prefer shared components', content: 'Reuse shared components across screens.', kind: 'explicit_owner_instruction' });
  assert.equal(explicit.status, 'approved'); assert.equal(explicit.versions.length, 1);
  const inferred = svc.create({ projectId: 'p1', scope: 'project', title: 'Inferred style', content: 'Might prefer compact density.', kind: 'inferred_preference', source: 'observation', sourceRef: 'synthetic' });
  assert.equal(inferred.status, 'proposed');
  assert.deepEqual(svc.resolve({ projectId: 'p1' }).map((m) => m.id), [explicit.id]);
  const approved = svc.approve(inferred.id, { reason: 'Owner explicitly approves compact density' });
  assert.equal(approved.status, 'approved'); assert.equal(approved.versions.length, 2); assert.equal(approved.versions[1].changeReason, 'Owner explicitly approves compact density');
  assert.deepEqual(new Set(svc.resolve({ projectId: 'p1' }).map((m) => m.id)), new Set([explicit.id, inferred.id]));
  assert.equal(svc.resolve({ projectId: 'p2' }).length, 0);
  const global = svc.create({ scope: 'global_engineering', title: 'Independent verification', content: 'Require independent verification for critical work.', kind: 'explicit_owner_instruction' });
  assert.equal(global.projectId, null); assert.ok(svc.resolve({ projectId: 'p2' }).some((m) => m.id === global.id));
  const personal = svc.create({ scope: 'personal', title: 'Private note', content: 'Do not expose to unrelated projects.', kind: 'approved_preference' });
  assert.equal(svc.resolve({ projectId: 'p1' }).some((m) => m.id === personal.id), false);
  assert.throws(() => svc.create({ projectId: 'p1', scope: 'personal', title: 'Bad', content: 'Bad' }), /must not be project-scoped/);
  assert.throws(() => svc.create({ scope: 'project', title: 'Missing project', content: 'Bad' }), /requires projectId/);
});

test('memory approval, rejection, editing, expiry, soft delete and immutable versions', () => {
  const db = setup(); const svc = new MemoryService(db);
  const inferred = svc.create({ projectId: 'p1', scope: 'project', title: 'Inferred rule', content: 'Maybe use dark mode.', kind: 'historical_observation' });
  assert.throws(() => svc.reject(inferred.id), /reason/);
  const rejected = svc.reject(inferred.id, { reason: 'Not an owner preference' });
  assert.equal(rejected.status, 'rejected'); assert.equal(rejected.rejectionReason, 'Not an owner preference');
  assert.throws(() => svc.approve(inferred.id), /only proposed/);
  const m = svc.create({ projectId: 'p1', scope: 'project', title: 'Initial', content: 'Initial content', kind: 'approved_preference' });
  const edited = svc.update(m.id, { content: 'Edited content', pinned: true });
  assert.equal(edited.content, 'Edited content'); assert.equal(edited.pinned, true); assert.equal(edited.versions.length, 2);
  const demoted = svc.update(m.id, { kind: 'inferred_preference' });
  assert.equal(demoted.status, 'proposed'); assert.equal(demoted.approvedBy, null);
  assert.throws(() => db.prepare('UPDATE memory_versions SET content = ? WHERE memory_id = ?').run('tampered', m.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM memory_versions WHERE memory_id = ?').run(m.id), /append-only/);
  assert.throws(() => svc.create({ projectId: 'p1', scope: 'project', title: 'Temp', content: 'T', kind: 'temporary_context' }), /requires expiresAt/);
  const temp = svc.create({ projectId: 'p1', scope: 'temporary_session', title: 'Temporary', content: 'Only for this session', kind: 'temporary_context', expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  assert.equal(temp.status, 'approved');
  db.prepare("UPDATE memory_entries SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(temp.id);
  const expired = svc.get(temp.id);
  assert.equal(expired.status, 'expired'); assert.equal(expired.versions[expired.versions.length - 1].changedBy, 'system:expiry');
  const removed = svc.delete(m.id);
  assert.equal(removed.status, 'deleted'); assert.equal(removed.pinned, false);
  assert.equal(svc.list({ projectId: 'p1' }).some((x) => x.id === m.id), false);
  assert.equal(svc.list({ projectId: 'p1', includeDeleted: true }).some((x) => x.id === m.id), true);
  assert.equal(svc.summary({ projectId: 'p1' }).byStatus.deleted, 1);
});

test('memory bundle roundtrip preserves approvals, versions, expiry, tombstones and project scope', () => {
  const source = setup(); const svc = new MemoryService(source);
  const explicit = svc.create({ projectId: 'p1', scope: 'project', scopeRef: 'src/ui', title: 'Prefer shared components', content: 'Reuse shared components across screens.', kind: 'explicit_owner_instruction', source: 'owner', sourceRef: 'synthetic-note' });
  const edited = svc.update(explicit.id, { content: 'Reuse shared components across every screen.', pinned: true });
  const inferredBase = svc.create({ projectId: 'p1', scope: 'project', title: 'Inferred style', content: 'Might prefer compact density.', kind: 'inferred_preference', source: 'observation', sourceRef: 'synthetic' });
  const inferred = svc.approve(inferredBase.id, { reason: 'Owner explicitly approves compact density' });
  const sparse = svc.create({ projectId: 'p1', scope: 'project', scopeRef: '', title: 'Sparse provenance', content: 'Optional provenance text may be empty.', kind: 'approved_preference', source: '', sourceRef: '' });
  const proposed = svc.create({ projectId: 'p1', scope: 'project', title: 'Proposed only', content: 'Maybe use a light theme.', kind: 'historical_observation' });
  const rejectedBase = svc.create({ projectId: 'p1', scope: 'project', title: 'Rejected observation', content: 'Maybe prefer gradients.', kind: 'inferred_preference' });
  const rejected = svc.reject(rejectedBase.id, { reason: 'Not an owner preference' });
  const temporary = svc.create({ projectId: 'p1', scope: 'temporary_session', title: 'Temporary session rule', content: 'Only for this session.', kind: 'temporary_context', expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  const expiredBase = svc.create({ projectId: 'p1', scope: 'temporary_session', title: 'Expired rule', content: 'No longer applies.', kind: 'temporary_context', expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  source.prepare("UPDATE memory_entries SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(expiredBase.id);
  const expired = svc.get(expiredBase.id);
  assert.equal(expired.status, 'expired');
  const deletedBase = svc.create({ projectId: 'p1', scope: 'project', title: 'Deleted preference', content: 'Keep out of active memory.', kind: 'explicit_owner_instruction' });
  const deleted = svc.delete(deletedBase.id);
  const global = svc.create({ scope: 'global_engineering', title: 'Independent verification', content: 'Require independent verification for critical work.', kind: 'explicit_owner_instruction' });
  const personal = svc.create({ scope: 'personal', title: 'Private note', content: 'Do not expose to unrelated projects.', kind: 'approved_preference' });
  const other = svc.create({ projectId: 'p2', scope: 'project', title: 'Other project rule', content: 'Belongs to the other project only.', kind: 'explicit_owner_instruction' });
  const ids = [edited.id, inferred.id, sparse.id, proposed.id, rejected.id, temporary.id, expired.id, deleted.id, global.id, personal.id, other.id];
  const allSource = svc.list({ includeDeleted: true });
  assert.equal(allSource.length, ids.length);
  assert.deepEqual(new Set(allSource.map((m) => m.status)), new Set(['approved', 'proposed', 'rejected', 'expired', 'deleted']));

  const exported = svc.exportBundle({ includeDeleted: true });
  assert.equal(exported.format, MEMORY_EXPORT_FORMAT);
  assert.equal(exported.version, MEMORY_EXPORT_VERSION);
  assert.deepEqual(exported.integrity.algorithm, 'sha256');
  assert.match(exported.integrity.digest, /^[a-f0-9]{64}$/);
  assert.equal(exported.entries.length, ids.length);
  assert.equal(svc.exportBundle().entries.some((entry) => entry.id === deleted.id), false, 'deleted entries need an explicit opt-in for export');
  const scoped = svc.exportBundle({ projectId: 'p1', scope: 'project' });
  assert.ok(scoped.entries.length > 0);
  assert.ok(scoped.entries.every((entry) => entry.projectId === 'p1' && entry.scope === 'project' && entry.status !== 'deleted'));
  assert.equal(scoped.entries.some((entry) => [global.id, personal.id, other.id, deleted.id].includes(entry.id)), false);

  const bundle = JSON.parse(JSON.stringify(exported));
  const dest = setup(); const ds = new MemoryService(dest);
  const preview = ds.importBundle(bundle, { dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.counts.imported, ids.length);
  assert.equal(preview.counts.skipped, 0);
  assert.equal(preview.counts.expiredOnImport, 0);
  assert.equal(countRows(dest, 'memory_entries'), 0, 'dry-run must not persist entries');
  assert.equal(countRows(dest, 'memory_versions'), 0, 'dry-run must not persist versions');

  const imported = ds.importBundle(JSON.stringify(bundle));
  assert.equal(imported.dryRun, false);
  assert.equal(imported.counts.imported, ids.length);
  assert.equal(imported.counts.skipped, 0);
  assert.equal(imported.counts.expiredOnImport, 0);
  assert.deepEqual(imported.imported.map((m) => m.id).sort(), [...ids].sort());
  for (const id of ids) assert.deepEqual(ds.get(id), svc.get(id), `roundtrip must preserve ${id}`);
  assert.deepEqual(new Set(ds.resolve({ projectId: 'p1' }).map((m) => m.id)), new Set([edited.id, inferred.id, sparse.id, temporary.id, global.id]));
  assert.deepEqual(new Set(ds.resolve({ projectId: 'p2' }).map((m) => m.id)), new Set([other.id, global.id]));
  assert.equal(ds.resolve({ projectId: 'p1' }).some((m) => [personal.id, proposed.id, rejected.id, expired.id, deleted.id, other.id].includes(m.id)), false);
  assert.equal(ds.get(deleted.id).status, 'deleted');
  assert.equal(ds.get(deleted.id).pinned, false);
  assert.equal(ds.get(expired.id).status, 'expired');
  assert.deepEqual(ds.exportBundle({ includeDeleted: true }).entries, svc.exportBundle({ includeDeleted: true }).entries, 're-export is deterministic after a roundtrip');

  const versionsBefore = countRows(dest, 'memory_versions');
  const again = ds.importBundle(bundle);
  assert.equal(again.counts.imported, 0);
  assert.equal(again.counts.skipped, ids.length);
  assert.ok(again.skipped.every((item) => item.reason === 'existing-id'));
  assert.equal(countRows(dest, 'memory_entries'), ids.length);
  assert.equal(countRows(dest, 'memory_versions'), versionsBefore, 're-import must not append duplicate versions');
});

test('memory import rejects corrupt, tampered and incoherent bundles without partial writes', () => {
  const source = setup(); const svc = new MemoryService(source);
  const approved = svc.create({ projectId: 'p1', scope: 'project', title: 'Accessible controls', content: 'Ensure keyboard access.', kind: 'explicit_owner_instruction' });
  const edited = svc.update(approved.id, { content: 'Ensure keyboard access on every control.' });
  const proposed = svc.create({ projectId: 'p1', scope: 'project', title: 'Inferred layout', content: 'Maybe use a sidebar.', kind: 'inferred_preference' });
  const base = JSON.parse(JSON.stringify(svc.exportBundle()));
  assert.equal(base.entries.length, 2);
  const dest = setup(); const ds = new MemoryService(dest);

  assert.throws(() => ds.importBundle('{not-json'), /valid JSON/);
  const wrongFormat = structuredClone(base); wrongFormat.format = 'other';
  assert.throws(() => ds.importBundle(wrongFormat), /memory export format must be/);
  const wrongVersion = structuredClone(base); wrongVersion.version = 99;
  assert.throws(() => ds.importBundle(wrongVersion), /unsupported memory export version: 99/);
  const noIntegrity = structuredClone(base); delete noIntegrity.integrity;
  assert.throws(() => ds.importBundle(noIntegrity), /integrity is missing or invalid/);
  const badDigest = structuredClone(base); badDigest.integrity.digest = 'not-a-digest';
  assert.throws(() => ds.importBundle(badDigest), /integrity is missing or invalid/);
  const tamperedContent = structuredClone(base); tamperedContent.entries.find((entry) => entry.id === edited.id).content = 'Tampered after export.';
  assert.throws(() => ds.importBundle(tamperedContent), /integrity check failed/);
  const tamperedTime = structuredClone(base); tamperedTime.exportedAt = new Date(0).toISOString();
  assert.throws(() => ds.importBundle(tamperedTime), /integrity check failed/);

  const unprovenApproval = structuredClone(base);
  const unproven = unprovenApproval.entries.find((entry) => entry.id === proposed.id);
  unproven.status = 'approved'; unproven.versions.at(-1).status = 'approved';
  assert.throws(() => ds.importBundle(seal(unprovenApproval)), /approved memory requires approval provenance/);
  const proposedWithApproval = structuredClone(base);
  const proposedEntry = proposedWithApproval.entries.find((entry) => entry.id === proposed.id);
  proposedEntry.approvedBy = 'owner'; proposedEntry.approvedAt = new Date().toISOString();
  assert.throws(() => ds.importBundle(seal(proposedWithApproval)), /proposed memory must not carry approval provenance/);
  const mismatchedHead = structuredClone(base);
  mismatchedHead.entries.find((entry) => entry.id === edited.id).content = 'Head rewritten without history.';
  assert.throws(() => ds.importBundle(seal(mismatchedHead)), /latest version does not match the entry \(content\)/);
  const historyGap = structuredClone(base);
  const editedEntry = historyGap.entries.find((entry) => entry.id === edited.id);
  editedEntry.versions = [editedEntry.versions[1]];
  assert.throws(() => ds.importBundle(seal(historyGap)), /contiguous from 1/);
  const duplicateVersionIds = structuredClone(base);
  duplicateVersionIds.entries.find((entry) => entry.id === proposed.id).versions[0].id = editedEntry.versions[0].id;
  assert.throws(() => ds.importBundle(seal(duplicateVersionIds)), /version ids must be unique across entries/);
  const duplicateEntryIds = structuredClone(base);
  duplicateEntryIds.entries.push(structuredClone(duplicateEntryIds.entries[0]));
  assert.throws(() => ds.importBundle(seal(duplicateEntryIds)), /id is duplicated/);
  const invalidSecond = structuredClone(base); invalidSecond.entries[1].scope = 'not-a-scope';
  assert.throws(() => ds.importBundle(seal(invalidSecond)), /has an invalid scope/);

  assert.equal(countRows(dest, 'memory_entries'), 0, 'rejected bundles must not leave partial entries');
  assert.equal(countRows(dest, 'memory_versions'), 0, 'rejected bundles must not leave partial versions');
  const valid = ds.importBundle(base);
  assert.equal(valid.counts.imported, 2);
  assert.equal(ds.get(edited.id).versions.length, 2);
  assert.equal(ds.get(proposed.id).status, 'proposed');
});

test('memory import expires stale approvals, deduplicates content and never resurrects tombstones', () => {
  const source = setup(); const svc = new MemoryService(source);
  const keep = svc.create({ projectId: 'p1', scope: 'project', scopeRef: 'ui', title: 'Keep contrast', content: 'Keep contrast high.', kind: 'explicit_owner_instruction' });
  const archivedBase = svc.create({ projectId: 'p1', scope: 'project', title: 'Archived memory', content: 'Archived content never reused.', kind: 'explicit_owner_instruction' });
  const archived = svc.delete(archivedBase.id);
  const temporary = svc.create({ projectId: 'p1', scope: 'temporary_session', title: 'Short-lived import', content: 'Only valid briefly.', kind: 'temporary_context', expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  const bundle = JSON.parse(JSON.stringify(svc.exportBundle({ includeDeleted: true })));
  const temporaryEntry = bundle.entries.find((entry) => entry.id === temporary.id);
  temporaryEntry.expiresAt = '2020-01-01T00:00:00.000Z';
  temporaryEntry.versions.at(-1).expiresAt = temporaryEntry.expiresAt;
  const stale = seal(bundle);

  const dest = setup(); const ds = new MemoryService(dest);
  const imported = ds.importBundle(stale);
  assert.equal(imported.counts.imported, 3);
  assert.equal(imported.counts.skipped, 0);
  assert.equal(imported.counts.expiredOnImport, 1);
  const expired = ds.get(temporary.id);
  assert.equal(expired.status, 'expired');
  assert.equal(expired.versions.length, 2);
  assert.equal(expired.versions.at(-1).status, 'expired');
  assert.equal(expired.versions.at(-1).changedBy, 'system:expiry');
  assert.equal(expired.versions.at(-1).changeReason, 'Memory expired at its configured time');
  assert.equal(ds.resolve({ projectId: 'p1' }).some((m) => m.id === temporary.id), false);
  assert.equal(ds.get(archived.id).status, 'deleted');
  assert.equal(ds.resolve({ projectId: 'p1' }).some((m) => m.id === archived.id), false);
  const entriesBefore = countRows(dest, 'memory_entries'); const versionsBefore = countRows(dest, 'memory_versions');
  const replay = ds.importBundle(stale);
  assert.equal(replay.counts.imported, 0);
  assert.equal(replay.counts.expiredOnImport, 0);
  assert.equal(replay.counts.skipped, 3);
  assert.ok(replay.skipped.every((item) => item.reason === 'existing-id'));
  assert.equal(countRows(dest, 'memory_entries'), entriesBefore);
  assert.equal(countRows(dest, 'memory_versions'), versionsBefore);

  const duplicateSource = setup(); const duplicateSvc = new MemoryService(duplicateSource);
  duplicateSvc.create({ projectId: 'p1', scope: 'project', scopeRef: 'UI', title: 'KEEP   contrast', content: 'keep   contrast high.', kind: 'explicit_owner_instruction' });
  const duplicateBundle = duplicateSvc.exportBundle({ projectId: 'p1', scope: 'project' });
  assert.equal(duplicateBundle.entries.length, 1);
  assert.notEqual(duplicateBundle.entries[0].id, keep.id);
  const duplicate = ds.importBundle(duplicateBundle);
  assert.equal(duplicate.counts.imported, 0);
  assert.equal(duplicate.counts.skipped, 1);
  assert.deepEqual(duplicate.skipped.map((item) => item.reason), ['duplicate-content']);

  const otherSource = setup(); const otherSvc = new MemoryService(otherSource);
  const otherCopy = otherSvc.create({ projectId: 'p2', scope: 'project', scopeRef: 'ui', title: 'Keep contrast', content: 'Keep contrast high.', kind: 'explicit_owner_instruction' });
  const otherImported = ds.importBundle(otherSvc.exportBundle({ projectId: 'p2', scope: 'project' }));
  assert.equal(otherImported.counts.imported, 1, 'identical content in another project is not a duplicate');
  assert.equal(ds.get(otherCopy.id).projectId, 'p2');

  const revivalSource = setup(); const revivalSvc = new MemoryService(revivalSource);
  revivalSvc.create({ projectId: 'p1', scope: 'project', title: 'Archived memory', content: 'Archived content never reused.', kind: 'explicit_owner_instruction' });
  const revival = ds.importBundle(revivalSvc.exportBundle({ projectId: 'p1', scope: 'project' }));
  assert.equal(revival.counts.imported, 0);
  assert.equal(revival.counts.skipped, 1);
  assert.equal(revival.skipped[0].reason, 'duplicate-content');
  assert.equal(ds.get(archived.id).status, 'deleted', 'an active copy must not revive a tombstoned memory');
  assert.equal(ds.resolve({ projectId: 'p1' }).some((m) => m.content === 'Archived content never reused.'), false);

  const batchSourceA = setup(); const batchSvcA = new MemoryService(batchSourceA);
  batchSvcA.create({ projectId: 'p1', scope: 'project', title: 'Batch duplicate', content: 'Only one copy should survive.', kind: 'explicit_owner_instruction' });
  const batchSourceB = setup(); const batchSvcB = new MemoryService(batchSourceB);
  batchSvcB.create({ projectId: 'p1', scope: 'project', title: 'Batch duplicate', content: 'Only one copy should survive.', kind: 'explicit_owner_instruction' });
  const firstBundle = batchSvcA.exportBundle({ projectId: 'p1', scope: 'project' });
  const secondBundle = batchSvcB.exportBundle({ projectId: 'p1', scope: 'project' });
  const combined = { ...firstBundle, entries: [...firstBundle.entries, ...secondBundle.entries] };
  const batchDest = setup(); const batchDs = new MemoryService(batchDest);
  const batchResult = batchDs.importBundle(seal(combined));
  assert.equal(batchResult.counts.imported, 1);
  assert.equal(batchResult.counts.skipped, 1);
  assert.equal(batchResult.skipped[0].reason, 'duplicate-content');

  const drySource = setup(); const drySvc = new MemoryService(drySource);
  const dryEntry = drySvc.create({ projectId: 'p1', scope: 'project', title: 'Dry run entry', content: 'Preview only.', kind: 'explicit_owner_instruction' });
  const before = countRows(dest, 'memory_entries');
  const preview = ds.importBundle(drySvc.exportBundle({ projectId: 'p1', scope: 'project' }), { dryRun: true });
  assert.equal(preview.counts.imported, 1);
  assert.equal(preview.imported[0].id, dryEntry.id);
  assert.equal(countRows(dest, 'memory_entries'), before);
  assert.equal(ds.get(dryEntry.id), null);
});

test('memory lexical retrieval is deterministic, approved-only and explicitly non-semantic', () => {
  const db = setup(); const svc = new MemoryService(db);
  const gate = svc.create({ projectId: 'p1', scope: 'project', title: 'Contrast gate', content: 'Always verify contrast for dialog surfaces.', kind: 'explicit_owner_instruction' });
  const spacing = svc.create({ projectId: 'p1', scope: 'project', title: 'Dialog spacing', content: 'Use contrast-safe focus outlines; spacing on dialog rows.', kind: 'approved_preference', pinned: true });
  const global = svc.create({ scope: 'global_engineering', title: 'Independent verification', content: 'Require independent verification before shipping.', kind: 'explicit_owner_instruction' });
  const personal = svc.create({ scope: 'personal', title: 'Secret contrast preference', content: 'Private contrast preference must not enter project retrieval.', kind: 'approved_preference' });
  const other = svc.create({ projectId: 'p2', scope: 'project', title: 'Other project contrast', content: 'Other project contrast secret.', kind: 'explicit_owner_instruction' });
  const proposed = svc.create({ projectId: 'p1', scope: 'project', title: 'Proposed contrast', content: 'Proposed contrast is not approved.', kind: 'inferred_preference' });
  const temporary = svc.create({ projectId: 'p1', scope: 'temporary_session', title: 'Temporary contrast', content: 'Temporary contrast expires.', kind: 'temporary_context', expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  db.prepare("UPDATE memory_entries SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(temporary.id);

  const hits = svc.retrieve({ projectId: 'p1', query: 'contrast' });
  assert.equal(hits.mode, 'lexical');
  assert.equal(hits.semantic, false);
  assert.equal(hits.match, 'all');
  assert.deepEqual(hits.terms, ['contrast']);
  assert.deepEqual(hits.results.map((m) => m.id), [gate.id, spacing.id]);
  assert.deepEqual(hits.results.map((m) => m.score), [4, 1]);
  assert.equal(hits.total, 2);
  assert.equal(hits.returned, 2);
  assert.ok(hits.results.every((m) => m.versions === undefined));
  assert.equal(svc.get(temporary.id).status, 'expired');
  assert.equal(hits.results.some((m) => [personal.id, other.id, proposed.id, temporary.id].includes(m.id)), false);
  assert.deepEqual(svc.retrieve({ projectId: 'p1', query: 'contrast' }), hits, 'retrieval and tie-break order are deterministic');

  const browse = svc.retrieve({ projectId: 'p1' });
  assert.deepEqual(browse.terms, []);
  assert.equal(browse.results[0].id, spacing.id, 'pinned approved memory leads an unfiltered result');
  assert.deepEqual(new Set(browse.results.map((m) => m.id)), new Set([gate.id, spacing.id, global.id]));
  assert.deepEqual(svc.retrieve({ projectId: 'p1', query: 'CONTRAST' }).results.map((m) => m.id), [gate.id, spacing.id]);
  assert.deepEqual(svc.retrieve({ projectId: 'p1', query: 'independent verification' }).results.map((m) => m.id), [global.id]);
  assert.equal(svc.retrieve({ projectId: 'p1', query: 'contrast verification' }).total, 0, 'multiple terms use AND matching');
  const otherHits = svc.retrieve({ projectId: 'p2', query: 'contrast' });
  assert.deepEqual(otherHits.results.map((m) => m.id), [other.id]);
  assert.equal(svc.retrieve({ projectId: 'p2', query: 'verification' }).results[0].id, global.id);
  assert.equal(svc.retrieve({ projectId: 'p1', query: 'accessibility' }).total, 0, 'no embeddings, stemming or synonym expansion');
  const limited = svc.retrieve({ projectId: 'p1', query: 'contrast', limit: 1 });
  assert.equal(limited.total, 2);
  assert.equal(limited.returned, 1);
  assert.equal(limited.results[0].id, gate.id);
  assert.deepEqual(new Set(svc.resolve({ projectId: 'p1' }).map((m) => m.id)), new Set([gate.id, spacing.id, global.id]), 'resolve keeps its existing approved scope boundary');

  assert.throws(() => svc.retrieve({ projectId: 'missing' }), /project not found/);
  assert.throws(() => svc.retrieve({}), /project not found/);
  assert.throws(() => svc.retrieve({ projectId: 'p1', limit: 0 }), /limit must be/);
  assert.throws(() => svc.retrieve({ projectId: 'p1', limit: 51 }), /limit must be/);
  assert.throws(() => svc.retrieve({ projectId: 'p1', query: '...' }), /at least one letter or digit/);
  assert.throws(() => svc.retrieve({ projectId: 'p1', query: 'x'.repeat(501) }), /query must be text/);
});

test('memory project-scoped export and mapped import preserve project isolation', () => {
  const source = setup(); const svc = new MemoryService(source);
  const p1 = svc.create({ projectId: 'p1', scope: 'project', title: 'Mapped contrast', content: 'Mapped contrast in source project p1.', kind: 'explicit_owner_instruction' });
  const p2 = svc.create({ projectId: 'p2', scope: 'project', title: 'Other source preference', content: 'Belongs to source p2 only.', kind: 'explicit_owner_instruction' });
  const personal = svc.create({ scope: 'personal', title: 'Private export note', content: 'Private note not exported with a project filter.', kind: 'approved_preference' });
  const global = svc.create({ scope: 'global_engineering', title: 'Global standard', content: 'Global engineering standard.', kind: 'explicit_owner_instruction' });
  const p1Bundle = svc.exportBundle({ projectId: 'p1', scope: 'project' });
  assert.deepEqual(p1Bundle.entries.map((entry) => entry.id), [p1.id]);
  assert.deepEqual(p1Bundle.filters, { projectId: 'p1', scope: 'project', includeDeleted: false });

  const dest = setup(); const ds = new MemoryService(dest);
  const mapped = ds.importBundle(p1Bundle, { projectIdMap: { p1: 'p3' } });
  assert.equal(mapped.counts.imported, 1);
  assert.equal(mapped.imported[0].projectId, 'p3');
  assert.equal(ds.get(p1.id).projectId, 'p3');
  assert.deepEqual(ds.resolve({ projectId: 'p3' }).map((m) => m.id), [p1.id]);
  assert.equal(ds.resolve({ projectId: 'p1' }).length, 0);
  assert.equal(ds.resolve({ projectId: 'p2' }).length, 0);
  assert.deepEqual(ds.retrieve({ projectId: 'p3', query: 'mapped contrast' }).results.map((m) => m.id), [p1.id]);
  assert.equal(ds.retrieve({ projectId: 'p1', query: 'mapped contrast' }).total, 0);
  assert.equal(ds.get(p2.id), null);
  assert.equal(ds.list({ includeDeleted: true }).some((m) => [personal.id, global.id, p2.id].includes(m.id)), false, 'a project-filtered bundle must not carry personal, global or other-project entries');

  const projectBundle = svc.exportBundle({ scope: 'project' });
  assert.throws(() => ds.importBundle(projectBundle, { projectIdMap: { p1: 'p3', p2: 'p3' } }), /merge exported projects/);
  assert.equal(ds.get(p2.id), null);
  assert.equal(ds.get(p1.id).projectId, 'p3');

  source.exec("INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p9','w1','Ninth project','greenfield');");
  const p9 = svc.create({ projectId: 'p9', scope: 'project', title: 'Ninth project rule', content: 'Only ninth project.', kind: 'explicit_owner_instruction' });
  const p9Bundle = svc.exportBundle({ projectId: 'p9' });
  const dest2 = setup(); const ds2 = new MemoryService(dest2);
  assert.throws(() => ds2.importBundle(p9Bundle), /unknown project p9/);
  assert.equal(ds2.list({ includeDeleted: true }).length, 0);
  assert.throws(() => ds2.importBundle(p9Bundle, { projectIdMap: { p9: 'missing' } }), /destination project not found/);
  const remapped = ds2.importBundle(p9Bundle, { projectIdMap: { p9: 'p2' } });
  assert.equal(remapped.counts.imported, 1);
  assert.equal(remapped.imported[0].projectId, 'p2');
  assert.deepEqual(ds2.resolve({ projectId: 'p2' }).map((m) => m.id), [p9.id]);
  assert.equal(ds2.resolve({ projectId: 'p1' }).length, 0);
  assert.equal(ds2.resolve({ projectId: 'p3' }).length, 0);
});
