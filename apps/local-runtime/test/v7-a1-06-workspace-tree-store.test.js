// V7-A1-06 — unified workspace tree first slice: durable overlay tests.
//
// Synthetic SQLite store only. No Keychain, no SecureStore, no credentials,
// no network and no filesystem repository access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openStore, migrate } from '@shall/shall-store';
import { WorkspaceTreeStore, WorkspaceTreeStoreError } from '../src/workspaceTreeStore.js';
import { createWorkspaceTreeModel } from '../src/workspaceTree.js';

const FIXED_NOW = '2026-12-23T12:00:00.000Z';
const storeSource = readFileSync(new URL('../src/workspaceTreeStore.js', import.meta.url), 'utf8');

// One tenant/owner pair per isolated world plus a non-owner workspace member
// and a suspended user. Every fixture is synthetic (@one.invalid / @two.invalid).
function setup({ now = () => new Date(FIXED_NOW) } = {}) {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES
      ('t1', 'personal', 'Personal'), ('t2', 'other', 'Other');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u1', 't1', 'owner@one.invalid', 'Owner One', 'org_owner', 'active'),
      ('u2', 't2', 'owner@two.invalid', 'Owner Two', 'org_owner', 'active'),
      ('u3', 't1', 'member@one.invalid', 'Member One', 'engineer', 'active'),
      ('u4', 't1', 'suspended@one.invalid', 'Suspended', 'org_owner', 'suspended');
    INSERT INTO organizations (id, tenant_id, name) VALUES
      ('o1', 't1', 'Org One'), ('o2', 't2', 'Org Two');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o1', 'u1', 'org_owner'), ('o1', 'u3', 'member'), ('o2', 'u2', 'org_owner');
    INSERT INTO workspaces (id, org_id, name, created_at) VALUES
      ('w1', 'o1', 'Default', '2026-12-21T09:00:00.000Z'),
      ('w2', 'o1', 'Second', '2026-12-21T09:01:00.000Z'),
      ('w3', 'o2', 'Other Owner', '2026-12-21T09:02:00.000Z');
    INSERT INTO projects (id, workspace_id, name, kind, created_at) VALUES
      ('p1', 'w1', 'Project One', 'greenfield', '2026-12-21T09:10:00.000Z'),
      ('p2', 'w1', 'Project Two', 'existing', '2026-12-21T09:11:00.000Z'),
      ('p3', 'w2', 'Project Three', 'greenfield', '2026-12-21T09:12:00.000Z'),
      ('p4', 'w3', 'Other Project', 'greenfield', '2026-12-21T09:13:00.000Z');
    INSERT INTO repositories (id, project_id, name, url) VALUES
      ('r1', 'p1', 'alpha-web', 'https://example.invalid/alpha-web.git'),
      ('r2', 'p1', 'alpha-api', 'https://example.invalid/alpha-api.git'),
      ('r3', 'p2', 'two-repo', 'https://example.invalid/two.git'),
      ('r4', 'p3', 'three-repo', 'https://example.invalid/three.git');
    INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at) VALUES
      ('c1', 'p1', 'Chat One', 0, '2026-12-21T09:20:00.000Z', '2026-12-22T10:00:00.000Z'),
      ('c2', 'p1', 'Archived Chat', 1, '2026-12-21T09:21:00.000Z', '2026-12-21T09:21:00.000Z'),
      ('c3', 'p2', 'Project Two Chat', 0, '2026-12-21T09:22:00.000Z', '2026-12-21T09:22:00.000Z'),
      ('c4', 'p3', 'Project Three Chat', 0, '2026-12-21T09:23:00.000Z', '2026-12-21T09:23:00.000Z');
    INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES
      ('run1', 'p1', 'a running prompt', 'running', '2026-12-22T09:00:00.000Z', 'c1'),
      ('run2', 'p1', 'a completed prompt', 'completed', '2026-12-21T09:00:00.000Z', 'c1'),
      ('run3', 'p2', 'project two completed', 'completed', '2026-12-21T09:30:00.000Z', 'c3');
    INSERT INTO goals (id, owner_user_id, tenant_id, workspace_id, project_id, state, title, created_by, created_at, updated_at) VALUES
      ('g1', 'u1', 't1', 'w1', 'p1', 'active', 'Goal One', 'u1', '2026-12-21T09:40:00.000Z', '2026-12-21T09:40:00.000Z'),
      ('g2', 'u1', 't1', 'w1', 'p1', 'completed', 'Goal Two', 'u1', '2026-12-21T09:41:00.000Z', '2026-12-21T09:41:00.000Z');
    INSERT INTO goal_dependencies (goal_id, depends_on_goal_id, created_at) VALUES
      ('g1', 'g2', '2026-12-21T09:42:00.000Z');
    INSERT INTO work_items (id, project_id, kind, title) VALUES
      ('wi1', 'p1', 'task', 'Task One'), ('wi2', 'p1', 'task', 'Task Two');
    INSERT INTO work_item_deps (work_item_id, depends_on_id) VALUES ('wi1', 'wi2');
    INSERT INTO schedules (id, owner_user_id, tenant_id, workspace_id, project_id, title, timezone, recurrence_json,
        starts_at, created_at, updated_at, created_by, state, paused_at, paused_by) VALUES
      ('s1', 'u1', 't1', 'w1', 'p1', 'Morning check', 'UTC', '{"freq":"daily","hour":9,"minute":0}',
        '2026-12-20T09:00:00.000Z', '2026-12-21T09:50:00.000Z', '2026-12-21T09:50:00.000Z', 'u1', 'active', NULL, NULL),
      ('s2', 'u1', 't1', 'w1', 'p1', 'Paused check', 'UTC', '{"freq":"weekly","hour":9,"minute":0,"daysOfWeek":[1]}',
        '2026-12-20T09:00:00.000Z', '2026-12-21T09:51:00.000Z', '2026-12-21T09:51:00.000Z', 'u1', 'paused',
        '2026-12-22T09:00:00.000Z', 'u1');
    INSERT INTO schedule_occurrences (id, schedule_id, nominal_at, scheduled_for, status, created_at, updated_at) VALUES
      ('occ1', 's1', '2026-12-24T09:00:00.000Z', '2026-12-24T09:00:00.000Z', 'pending', '2026-12-21T09:52:00.000Z', '2026-12-21T09:52:00.000Z');
    INSERT INTO memory_entries (id, project_id, scope, scope_ref, title, content, kind) VALUES
      ('m1', 'p1', 'project', 'p1', 'Project memory', 'Remember this', 'explicit_owner_instruction'),
      ('m2', 'p1', 'conversation', 'c1', 'Chat memory', 'Remember that', 'explicit_owner_instruction'),
      ('m3', NULL, 'workspace', 'w1', 'Workspace memory', 'Remember workspace', 'explicit_owner_instruction');
    INSERT INTO permission_grants (id, user_id, project_id, mode, scope_type, ttl_seconds, created_at, expires_at) VALUES
      ('pg1', 'u1', 'p1', 'full_admin', 'project_policy', 3600, '2026-12-23T00:00:00.000Z', '2026-12-24T00:00:00.000Z');
  `);
  return { db, store: new WorkspaceTreeStore(db, { now }) };
}

function read(store, actorId = 'u1', windowId = 'main') {
  const snap = store.readTree({ actorId, windowId });
  return { snap, model: createWorkspaceTreeModel(snap, { windowId }) };
}

function scopedModel(snap, workspaceId = 'w1', windowId = 'main') {
  return createWorkspaceTreeModel(snap, { windowId, workspaceId });
}

function expectError(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof WorkspaceTreeStoreError, `expected WorkspaceTreeStoreError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.name, 'WorkspaceTreeStoreError');
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.equal(typeof error.message, 'string');
    assert.ok(error.message.length > 0);
    return true;
  });
}

// ---------------------------------------------------------------------------
// 1. Authorization / owner isolation
// ---------------------------------------------------------------------------

test('owner-scoped reads and writes: workspaces and every overlay stay isolated between synthetic owners', () => {
  const { db, store } = setup();

  const one = read(store, 'u1').snap;
  const two = read(store, 'u2').snap;
  assert.deepEqual(one.workspaces.map((w) => w.id), ['w1', 'w2']);
  assert.deepEqual(two.workspaces.map((w) => w.id), ['w3']);
  assert.equal(one.items.some((item) => item.workspaceId === 'w3'), false);
  assert.equal(two.items.some((item) => item.workspaceId === 'w1'), false);
  assert.equal(one.items.some((item) => item.key === 'project:p4'), false);
  assert.equal(one.items.some((item) => item.key === 'project:p1'), true);

  // A non-owner org member still reads their org's workspaces.
  assert.deepEqual(read(store, 'u3').snap.workspaces.map((w) => w.id), ['w1', 'w2']);
  // Suspended / unknown / missing actors fail closed.
  expectError(() => store.readTree({ actorId: 'u4' }), 'workspace-tree/actor-required', 403);
  expectError(() => store.readTree({ actorId: 'ghost' }), 'workspace-tree/actor-required', 403);
  expectError(() => store.readTree({}), 'workspace-tree/invalid-input', 400);
  expectError(() => store.createFolder({ actorId: 'u1' }), 'workspace-tree/invalid-input', 400);

  // Explicit scope ids: another owner's workspace is indistinguishable from a missing one.
  const rev1 = one.revision;
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w3', name: 'Hijack', expectedRevision: rev1 }), 'workspace-tree/workspace-not-found', 404);
  expectError(() => store.rename({ actorId: 'u1', workspaceId: 'w3', key: 'project:p4', name: 'Hijack', expectedRevision: rev1 }), 'workspace-tree/workspace-not-found', 404);
  expectError(() => store.rename({ actorId: 'u1', workspaceId: 'w3', key: 'workspace:w3', name: 'Hijack', expectedRevision: rev1 }), 'workspace-tree/workspace-not-found', 404);
  expectError(() => store.setPinned({ actorId: 'u1', workspaceId: 'w3', key: 'project:p4', pinned: true, expectedRevision: rev1 }), 'workspace-tree/workspace-not-found', 404);
  // A folder created in w2 cannot be addressed through the w1 scope id.
  const w2Folder = store.createFolder({ actorId: 'u1', workspaceId: 'w2', name: 'Second workspace folder', expectedRevision: rev1 });
  assert.match(w2Folder.folder.key, /^folder:f_/);
  expectError(() => store.rename({ actorId: 'u1', workspaceId: 'w1', key: w2Folder.folder.key, name: 'Cross-ws rename', expectedRevision: w2Folder.revision }), 'workspace-tree/item-not-found', 404);

  // u1's folder in w1 is invisible to u2 — even in an all-workspaces read.
  const created = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Owner One Folder', expectedRevision: rev1 + 1 });
  const after = read(store, 'u1').snap;
  assert.ok(after.items.some((item) => item.key === created.folder.key));
  const other = read(store, 'u2').snap;
  assert.equal(other.items.some((item) => item.key === created.folder.key), false);
  expectError(() => store.rename({ actorId: 'u2', workspaceId: 'w1', key: created.folder.key, name: 'nope', expectedRevision: other.revision }), 'workspace-tree/workspace-not-found', 404);

  // Only the one namespaced overlay key is written; the lifecycle key is untouched by this read/write path.
  assert.deepEqual(db.prepare('SELECT key FROM workforce_settings ORDER BY key').all().map((row) => row.key), ['workspace_tree_v1']);
  // Other owners' overlay state is keyed separately in the one document.
  const doc = JSON.parse(db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'workspace_tree_v1'").get().value_json);
  assert.ok(doc.owners.u1 && !doc.owners.u2, 'u2 only read; no overlay was created for it');
});

// ---------------------------------------------------------------------------
// 2. Create + durability + nested folders, general chats, multi-repo projects
// ---------------------------------------------------------------------------

test('create: nested folders, general (no-repo) chats, project chats and multi-repo projects are durable across restart', () => {
  const { db, store } = setup();
  let { snap } = read(store);
  assert.equal(snap.revision, 0);

  const inbox = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: '  Inbox  ', expectedRevision: snap.revision });
  assert.match(inbox.folder.key, /^folder:f_[0-9a-f]{16}$/);
  assert.equal(inbox.folder.label, 'Inbox');
  assert.equal(inbox.revision, 1);

  const nested = store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: inbox.folder.key, name: 'Research', expectedRevision: 1 });
  assert.equal(nested.revision, 2);
  assert.equal(nested.folder.parentId, inbox.folder.key);

  const general = store.createChat({ actorId: 'u1', workspaceId: 'w1', parentId: nested.folder.key, title: 'General thought', expectedRevision: 2 });
  assert.equal(general.chat.source, 'general_chat');
  assert.equal(general.chat.projectId, null);
  assert.match(general.chat.key, /^chat:gchat_[0-9a-f]{16}$/);

  const rootGeneral = store.createChat({ actorId: 'u1', workspaceId: 'w1', title: 'Workspace-level chat', expectedRevision: 3 });
  assert.equal(rootGeneral.chat.source, 'general_chat');
  assert.equal(rootGeneral.chat.parentId, 'workspace:w1');

  const projectChat = store.createChat({ actorId: 'u1', workspaceId: 'w1', projectId: 'p1', title: 'Project chat', expectedRevision: 4 });
  assert.equal(projectChat.chat.source, 'conversation');
  assert.equal(projectChat.chat.projectId, 'p1');
  assert.equal(projectChat.chat.parentId, 'project:p1');
  assert.equal(db.prepare('SELECT project_id, title FROM conversations WHERE id = ?').get(projectChat.chat.id).project_id, 'p1');

  const folderProjectChat = store.createChat({
    actorId: 'u1', workspaceId: 'w1', parentId: inbox.folder.key, projectId: 'p1', title: 'Chat in folder', expectedRevision: 5,
  });
  assert.equal(folderProjectChat.chat.source, 'conversation');
  assert.equal(folderProjectChat.chat.parentId, inbox.folder.key);

  snap = read(store).snap;
  assert.equal(snap.revision, 6);
  const items = new Map(snap.items.map((item) => [item.key, item]));
  assert.equal(items.get(nested.folder.key).parentId, inbox.folder.key);
  assert.equal(items.get(general.chat.key).parentId, nested.folder.key);
  assert.equal(items.get(general.chat.key).projectId, undefined);
  assert.equal(items.get(general.chat.key).source, 'general_chat');
  assert.equal(items.get(folderProjectChat.chat.key).parentId, inbox.folder.key);

  // Project p1 owns TWO repositories in the unified snapshot.
  const repos = snap.items.filter((item) => item.kind === 'repo' && item.projectId === 'p1');
  assert.deepEqual(repos.map((item) => item.id).sort(), ['r1', 'r2']);
  assert.equal(items.get('repo:r1').parentId, 'project:p1');

  // Durable across a fresh store instance on the same database.
  const restarted = new WorkspaceTreeStore(db, { now: () => new Date(FIXED_NOW) });
  const again = restarted.readTree({ actorId: 'u1', windowId: 'main' });
  assert.equal(again.revision, 6);
  assert.ok(again.items.some((item) => item.key === general.chat.key));
  assert.ok(again.items.some((item) => item.key === folderProjectChat.chat.key));

  // Validation: duplicate folder name in one parent is refused; same name elsewhere is fine.
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: ' inbox ', expectedRevision: 6 }), 'workspace-tree/duplicate-name', 409);
  assert.equal(store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: inbox.folder.key, name: 'Inbox', expectedRevision: 6 }).folder.label, 'Inbox');
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: '   ', expectedRevision: 7 }), 'workspace-tree/invalid-name', 400);
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'x'.repeat(200), expectedRevision: 7 }), 'workspace-tree/invalid-name', 400);
  expectError(() => store.createChat({ actorId: 'u1', workspaceId: 'w1', parentId: 'repo:r1', title: 'nope', expectedRevision: 7 }), 'workspace-tree/invalid-parent-kind', 409);
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: 'repo:r1', name: 'nope', expectedRevision: 7 }), 'workspace-tree/invalid-parent-kind', 409);
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: 'folder:missing', name: 'nope', expectedRevision: 7 }), 'workspace-tree/target-not-found', 404);
});

// ---------------------------------------------------------------------------
// 3. Stale writes
// ---------------------------------------------------------------------------

test('stale-write revision conflicts reject the write and report the stored revision', () => {
  const { store } = setup();
  store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'First', expectedRevision: 0 });

  assert.throws(
    () => store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Lost update', expectedRevision: 0 }),
    (error) => {
      assert.ok(error instanceof WorkspaceTreeStoreError);
      assert.equal(error.code, 'workspace-tree/revision-conflict');
      assert.equal(error.status, 409);
      assert.equal(error.details.expectedRevision, 0);
      assert.equal(error.details.revision, 1);
      return true;
    },
  );

  // The rejected write changed nothing.
  const snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.revision, 1);
  assert.equal(snap.items.filter((item) => item.kind === 'folder').length, 1);

  // Every content mutation requires an integer expectedRevision.
  expectError(() => store.rename({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', name: 'x' }), 'workspace-tree/invalid-input', 400);
  expectError(() => store.setPinned({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', pinned: true }), 'workspace-tree/invalid-input', 400);
  expectError(() => store.archive({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1' }), 'workspace-tree/invalid-input', 400);

  // With the current revision the same write succeeds.
  const retried = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Second', expectedRevision: 1 });
  assert.equal(retried.revision, 2);
});

// ---------------------------------------------------------------------------
// 4. Rename / appearance / favorite / pins
// ---------------------------------------------------------------------------

test('rename, icon, accent, favorite and pin keep canonical truth where it exists and overlay the rest', () => {
  const { db, store } = setup();
  let { snap, model } = read(store);

  // Canonical renames.
  store.rename({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', name: 'Renamed Project', expectedRevision: snap.revision });
  assert.equal(db.prepare('SELECT name FROM projects WHERE id = ?').get('p1').name, 'Renamed Project');
  let revision = read(store).snap.revision;
  store.rename({ actorId: 'u1', workspaceId: 'w1', key: 'chat:c1', name: 'Renamed Chat', expectedRevision: revision });
  assert.equal(db.prepare('SELECT title FROM conversations WHERE id = ?').get('c1').title, 'Renamed Chat');
  revision = read(store).snap.revision;
  store.rename({ actorId: 'u1', workspaceId: 'w1', key: 'repo:r1', name: 'renamed-repo', expectedRevision: revision });
  assert.equal(db.prepare('SELECT name FROM repositories WHERE id = ?').get('r1').name, 'renamed-repo');
  revision = read(store).snap.revision;

  // Workspace rename truth stays in workspaces.name via the lifecycle service.
  const wsRenamed = store.rename({ actorId: 'u1', workspaceId: 'w1', key: 'workspace:w1', name: 'Renamed Workspace', expectedRevision: revision });
  assert.equal(wsRenamed.label, 'Renamed Workspace');
  assert.equal(db.prepare('SELECT name FROM workspaces WHERE id = ?').get('w1').name, 'Renamed Workspace');
  revision = read(store).snap.revision;
  // Workspace rename is org-owner protected by the lifecycle service.
  const memberRevision = read(store, 'u3').snap.revision;
  assert.throws(
    () => store.rename({ actorId: 'u3', workspaceId: 'w1', key: 'workspace:w1', name: 'Member rename', expectedRevision: memberRevision }),
    (error) => error.code === 'workspace/owner-required' && error.status === 403,
  );

  // Folder rename + duplicate sibling prevention.
  const folder = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Folder A', expectedRevision: revision });
  revision = folder.revision;
  store.rename({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, name: 'Folder A2', expectedRevision: revision });
  revision = read(store).snap.revision;
  store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Folder B', expectedRevision: revision });
  revision = read(store).snap.revision;
  expectError(() => store.rename({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, name: 'folder b', expectedRevision: revision }), 'workspace-tree/duplicate-name', 409);

  // Icon + accent and validation.
  store.setAppearance({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', icon: 'rocket', accent: '#336699', expectedRevision: revision });
  revision = read(store).snap.revision;
  let item = read(store).snap.items.find((entry) => entry.key === 'project:p1');
  assert.equal(item.icon, 'rocket');
  assert.equal(item.accent, '#336699');
  expectError(() => store.setAppearance({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', icon: 'Rocket Ship!', expectedRevision: revision }), 'workspace-tree/invalid-icon', 400);
  expectError(() => store.setAppearance({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', accent: 'not a colour', expectedRevision: revision }), 'workspace-tree/invalid-accent', 400);

  // Favorite is an overlay flag surfaced through the smart view.
  store.setFavorite({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', favorite: true, expectedRevision: revision });
  revision = read(store).snap.revision;
  ({ snap, model } = read(store));
  assert.equal(model.smartViews.find((view) => view.id === 'favorites').items.some((entry) => entry.key === 'project:p1'), true);
  store.setFavorite({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', favorite: false, expectedRevision: revision });
  revision = read(store).snap.revision;

  // Pin references: project (overlay) + conversation (canonical conversations.pinned).
  store.setPinned({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', pinned: true, expectedRevision: revision });
  revision = read(store).snap.revision;
  store.setPinned({ actorId: 'u1', workspaceId: 'w1', key: 'chat:c1', pinned: true, expectedRevision: revision });
  assert.equal(db.prepare('SELECT pinned FROM conversations WHERE id = ?').get('c1').pinned, 1);
  revision = read(store).snap.revision;
  store.setPinned({ actorId: 'u1', workspaceId: 'w1', key: 'chat:c1', pinned: true, expectedRevision: revision });
  revision = read(store).snap.revision;
  ({ snap, model } = read(store));
  const pinKeys = model.pins.map((pin) => pin.key);
  assert.deepEqual(pinKeys.sort(), ['chat:c1', 'project:p1']);
  assert.equal(new Set(pinKeys).size, pinKeys.length);
  assert.equal(model.counts.pinned, 2);
  // A canonical conversation unpins; a non-canonical value is rejected.
  store.setPinned({ actorId: 'u1', workspaceId: 'w1', key: 'chat:c1', pinned: false, expectedRevision: revision });
  revision = read(store).snap.revision;
  assert.equal(db.prepare('SELECT pinned FROM conversations WHERE id = ?').get('c1').pinned, 0);
  assert.deepEqual(read(store).model.pins.map((pin) => pin.key), ['project:p1']);

  // Durable across restart.
  const restarted = new WorkspaceTreeStore(db, { now: () => new Date(FIXED_NOW) });
  const persisted = restarted.readTree({ actorId: 'u1' });
  assert.equal(persisted.revision, revision);
  assert.equal(persisted.items.find((entry) => entry.key === 'project:p1').icon, 'rocket');
  assert.equal(persisted.items.find((entry) => entry.key === 'project:p1').pinned, true);
  assert.equal(persisted.items.find((entry) => entry.key === 'project:p1').label, 'Renamed Project');
});

// ---------------------------------------------------------------------------
// 5. Move / reorder
// ---------------------------------------------------------------------------

test('move: reparent and reorder work, cycles and duplicate targets are refused, canonical membership is kept', () => {
  const { db, store } = setup();
  let snap = store.readTree({ actorId: 'u1' });
  let rev = snap.revision;

  const a = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Folder A', expectedRevision: rev });
  const b = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Folder B', expectedRevision: a.revision });
  rev = b.revision;

  // Valid reparent.
  const movedB = store.move({ actorId: 'u1', workspaceId: 'w1', key: b.folder.key, targetParentId: a.folder.key, targetIndex: 0, expectedRevision: rev });
  rev = movedB.revision;
  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.items.find((entry) => entry.key === b.folder.key).parentId, a.folder.key);

  // Cycle prevention: A cannot go inside its own descendant B.
  expectError(() => store.move({ actorId: 'u1', workspaceId: 'w1', key: a.folder.key, targetParentId: b.folder.key, expectedRevision: rev }), 'workspace-tree/move-cycle', 409);
  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.items.find((entry) => entry.key === a.folder.key).parentId, 'workspace:w1');
  assert.equal(snap.revision, rev);

  // Invalid parent kind + self-parent.
  expectError(() => store.move({ actorId: 'u1', workspaceId: 'w1', key: 'repo:r1', targetParentId: a.folder.key, expectedRevision: rev }), 'workspace-tree/invalid-parent-kind', 409);
  expectError(() => store.move({ actorId: 'u1', workspaceId: 'w1', key: a.folder.key, targetParentId: a.folder.key, expectedRevision: rev }), 'workspace-tree/move-into-self', 409);

  // Move a project into a folder + a project chat into the folder (conversation.project_id unchanged).
  const movedProject = store.move({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', targetParentId: a.folder.key, targetIndex: 0, expectedRevision: rev });
  rev = movedProject.revision;
  const movedChat = store.move({ actorId: 'u1', workspaceId: 'w1', key: 'chat:c1', targetParentId: a.folder.key, targetIndex: 0, expectedRevision: rev });
  rev = movedChat.revision;
  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.items.find((entry) => entry.key === 'project:p1').parentId, a.folder.key);
  assert.equal(snap.items.find((entry) => entry.key === 'chat:c1').parentId, a.folder.key);
  assert.equal(db.prepare('SELECT project_id FROM conversations WHERE id = ?').get('c1').project_id, 'p1', 'moving a chat never changes its project');

  // Reorder the two repositories inside p1.
  const reorder = store.move({ actorId: 'u1', workspaceId: 'w1', key: 'repo:r2', targetParentId: 'project:p1', targetIndex: 0, expectedRevision: rev });
  rev = reorder.revision;
  snap = store.readTree({ actorId: 'u1' });
  const model = scopedModel(snap, 'w1');
  const project = model.index['project:p1'];
  project.children.filter((node) => node.kind === 'repo').forEach((node, index) => {
    assert.equal(node.key, index === 0 ? 'repo:r2' : 'repo:r1');
  });

  // Duplicate sibling target prevention inside a folder.
  const dup1 = store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: a.folder.key, name: 'Shared', expectedRevision: rev });
  rev = dup1.revision;
  const dup2 = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Shared', expectedRevision: rev });
  rev = dup2.revision;
  expectError(() => store.move({ actorId: 'u1', workspaceId: 'w1', key: dup2.folder.key, targetParentId: a.folder.key, expectedRevision: rev }), 'workspace-tree/duplicate-target', 409);

  // Stale move is rejected.
  expectError(() => store.move({ actorId: 'u1', workspaceId: 'w1', key: 'repo:r1', targetParentId: 'project:p1', targetIndex: 0, expectedRevision: rev - 1 }), 'workspace-tree/revision-conflict', 409);
  assert.equal(store.readTree({ actorId: 'u1' }).revision, rev);
});

test('move: a repo cannot be reparented under another project; canonical ownership, placement and revision stay unchanged', () => {
  // SW-616 W615-F2 regression at the store/model layer. The repo row's
  // canonical owner is repositories.project_id; a placement-only move to
  // another project would show it under that project and route to the old one.
  const { db, store } = setup();
  const before = store.readTree({ actorId: 'u1' });
  const rev = before.revision;
  expectError(() => store.move({
    actorId: 'u1', workspaceId: 'w1', key: 'repo:r1', targetParentId: 'project:p2', targetIndex: 0, expectedRevision: rev,
  }), 'workspace-tree/repo-project-mismatch', 409);

  const after = store.readTree({ actorId: 'u1' });
  assert.equal(after.revision, rev, 'refused repo reparent never bumps the tree revision');
  const repoItem = after.items.find((entry) => entry.key === 'repo:r1');
  assert.equal(repoItem.parentId, 'project:p1', 'display placement stays under the canonical project');
  assert.equal(repoItem.projectId, 'p1', 'snapshot canonical membership stays the original project');
  assert.equal(db.prepare('SELECT project_id FROM repositories WHERE id = ?').get('r1').project_id, 'p1', 'repositories.project_id is unchanged');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM repositories').get().c, 4, 'no repository rows are added or removed');

  // The model exposes the canonical projectId on repo nodes and keeps the row
  // under its own project, so the open link and ownership agree.
  const model = scopedModel(after, 'w1');
  assert.equal(model.index['repo:r1'].projectId, 'p1');
  assert.equal(model.index['repo:r1'].parentId, 'project:p1');
  assert.equal(after.items.some((entry) => entry.key === 'repo:r1' && entry.parentId === 'project:p2'), false, 'repo:r1 was not placed under Project Two');

  // A same-project reorder is still accepted.
  const reorder = store.move({
    actorId: 'u1', workspaceId: 'w1', key: 'repo:r1', targetParentId: 'project:p1', targetIndex: 1, expectedRevision: rev,
  });
  assert.equal(reorder.revision, rev + 1);
  const final = store.readTree({ actorId: 'u1' });
  assert.equal(final.items.find((entry) => entry.key === 'repo:r1').parentId, 'project:p1');
  assert.equal(final.items.find((entry) => entry.key === 'repo:r1').projectId, 'p1');
});

// ---------------------------------------------------------------------------
// 6. Archive / restore / active work
// ---------------------------------------------------------------------------

test('impact preview reports real counts and a revision-bound acknowledgement token', () => {
  const { store } = setup();
  const preview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', action: 'archive' });

  assert.equal(preview.action, 'archive');
  assert.equal(preview.target.key, 'project:p1');
  assert.equal(preview.history, 2, 'two prompt runs in the project subtree');
  assert.equal(preview.activeRuns, 1);
  assert.equal(preview.schedules, 2);
  assert.equal(preview.memory, 2, 'project + conversation memory rows');
  assert.equal(preview.permissions, 1);
  assert.equal(preview.dependencies, 2, 'one goal dependency + one work-item dependency');
  assert.deepEqual(preview.activeWork, { runningRuns: 1, queuedRuns: 0, activeSchedules: 1, total: 2 });
  assert.equal(preview.requiresActiveWorkDecision, true);
  assert.deepEqual(preview.choices, ['keep']);
  assert.match(preview.token, /^[0-9a-f]{24}$/);

  // Deterministic for the same revision; changes when the tree revision moves.
  assert.equal(store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', action: 'archive' }).token, preview.token);
  store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Bump', expectedRevision: 0 });
  const later = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', action: 'archive' });
  assert.notEqual(later.token, preview.token);
  assert.equal(later.history, 2);

  // An idle folder needs no active-work decision but still requires the ack token to archive.
  const folder = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Idle', expectedRevision: 1 });
  const idle = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, action: 'archive' });
  assert.equal(idle.requiresActiveWorkDecision, false);
  assert.deepEqual(idle.choices, []);
  assert.equal(idle.history, 0);
  expectError(() => store.archive({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, expectedRevision: folder.revision }), 'workspace-tree/impact-acknowledgement-required', 409);
  expectError(() => store.archive({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, expectedRevision: folder.revision, impactToken: 'stale' }), 'workspace-tree/impact-acknowledgement-required', 409);
});

test('archive blocks new work in the subtree; active work needs an explicit decision; restore never reactivates', () => {
  const { db, store } = setup();

  // --- folder archive blocks new work -------------------------------------
  let rev = 0;
  const folder = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Cold Storage', expectedRevision: rev });
  rev = folder.revision;
  const chat = store.createChat({ actorId: 'u1', workspaceId: 'w1', parentId: folder.folder.key, title: 'inside folder', expectedRevision: rev });
  rev = chat.revision;

  let folderPreview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, action: 'archive' });
  assert.equal(folderPreview.requiresActiveWorkDecision, false);
  const archivedFolder = store.archive({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, expectedRevision: rev, impactToken: folderPreview.token });
  assert.equal(archivedFolder.archived, true);
  assert.equal(archivedFolder.alreadyArchived, false);
  rev = archivedFolder.revision;

  let snap = store.readTree({ actorId: 'u1' });
  let model = scopedModel(snap, 'w1');
  assert.equal(model.index[folder.folder.key].archived, true);
  assert.equal(model.index[chat.chat.key].archived, true, 'archive is inherited by the subtree');
  assert.equal(model.index[chat.chat.key].writable, false);

  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: folder.folder.key, name: 'new under archived', expectedRevision: rev }), 'workspace-tree/archived-parent', 409);
  expectError(() => store.createChat({ actorId: 'u1', workspaceId: 'w1', parentId: folder.folder.key, title: 'new under archived', expectedRevision: rev }), 'workspace-tree/archived-parent', 409);
  expectError(() => store.move({ actorId: 'u1', workspaceId: 'w1', key: 'chat:c3', targetParentId: folder.folder.key, expectedRevision: rev }), 'workspace-tree/archived-parent', 409);
  expectError(() => store.rename({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, name: 'cannot rename archived', expectedRevision: rev }), 'workspace-tree/archived', 409);
  // Work outside the archived subtree is still allowed.
  store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Still alive', expectedRevision: rev });
  rev = store.readTree({ actorId: 'u1' }).revision;

  // Idempotent archive does not bump the revision again.
  const again = store.archive({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, expectedRevision: rev, impactToken: folderPreview.token });
  assert.equal(again.alreadyArchived, true);
  assert.equal(again.revision, rev);

  // Restore clears only the archive marker; nothing is reactivated or selected.
  const restored = store.restore({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, expectedRevision: rev });
  assert.equal(restored.restored, true);
  assert.equal(restored.reactivated, false);
  assert.equal(restored.resumedSchedules, 0);
  assert.equal(restored.resumedRuns, 0);
  assert.equal(restored.selectionChanged, false);
  rev = restored.revision;
  snap = store.readTree({ actorId: 'u1' });
  model = scopedModel(snap, 'w1');
  assert.equal(model.index[folder.folder.key].archived, false);
  assert.equal(model.index[chat.chat.key].archived, false);
  assert.equal(model.index[chat.chat.key].writable, true);
  // ...and it is writable again.
  store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: folder.folder.key, name: 'After restore', expectedRevision: rev });
  rev = store.readTree({ actorId: 'u1' }).revision;
  const restoredAgain = store.restore({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, expectedRevision: rev });
  assert.equal(restoredAgain.alreadyActive, true);

  // --- project archive with active work -----------------------------------
  const projectPreview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', action: 'archive' });
  expectError(
    () => store.archive({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', expectedRevision: rev, impactToken: projectPreview.token }),
    'workspace-tree/active-work-decision-required', 409,
  );
  expectError(
    () => store.archive({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', expectedRevision: rev, impactToken: projectPreview.token, activeWork: { decision: 'pause' } }),
    'workspace-tree/active-work-decision-unsupported', 400,
  );
  // The active-work decision is only added after a valid preview acknowledgement.
  expectError(
    () => store.archive({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', expectedRevision: rev, impactToken: 'nope', activeWork: { decision: 'keep' } }),
    'workspace-tree/impact-acknowledgement-required', 409,
  );

  const archivedProject = store.archive({
    actorId: 'u1', workspaceId: 'w1', key: 'project:p1', expectedRevision: rev,
    impactToken: projectPreview.token, activeWork: { decision: 'keep' },
  });
  assert.equal(archivedProject.archived, true);
  assert.equal(archivedProject.activeWork, 'keep');
  rev = archivedProject.revision;
  assert.equal(db.prepare('SELECT status FROM projects WHERE id = ?').get('p1').status, 'archived');
  // Existing work was explicitly kept: nothing was stopped or silently rewritten.
  assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run1').status, 'running');
  assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('s1').state, 'active');
  assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('s2').state, 'paused');

  snap = store.readTree({ actorId: 'u1' });
  model = scopedModel(snap, 'w1');
  assert.equal(model.index['project:p1'].archived, true);
  assert.equal(model.index['repo:r1'].archived, true);
  assert.equal(model.index['chat:c1'].archived, true);
  assert.equal(model.index['repo:r1'].writable, false);
  // Archived project blocks new work.
  expectError(() => store.createChat({ actorId: 'u1', workspaceId: 'w1', projectId: 'p1', title: 'blocked', expectedRevision: rev }), 'workspace-tree/archived-parent', 409);
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', parentId: 'project:p1', name: 'blocked', expectedRevision: rev }), 'workspace-tree/archived-parent', 409);
  // A descendant cannot be restored while its containing project is archived.
  expectError(() => store.restore({ actorId: 'u1', workspaceId: 'w1', key: 'chat:c1', expectedRevision: rev }), 'workspace-tree/archived-parent', 409);

  const projectRestored = store.restore({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', expectedRevision: rev });
  assert.equal(projectRestored.reactivated, false);
  rev = projectRestored.revision;
  assert.equal(db.prepare('SELECT status FROM projects WHERE id = ?').get('p1').status, 'active');
  // No silent reactivation: the paused schedule stays paused and its occurrence is untouched.
  assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('s2').state, 'paused');
  assert.equal(db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get('occ1').status, 'pending');

  // --- workspace archive via the existing lifecycle service --------------
  const wsPreview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'workspace:w1', action: 'archive' });
  assert.equal(wsPreview.requiresActiveWorkDecision, true);
  const wsArchived = store.archive({
    actorId: 'u1', workspaceId: 'w1', key: 'workspace:w1', expectedRevision: rev,
    impactToken: wsPreview.token, activeWork: { decision: 'keep' },
  });
  assert.equal(wsArchived.archived, true);
  rev = wsArchived.revision;
  const lifecycleState = JSON.parse(db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'workspace_lifecycle_v1'").get().value_json);
  assert.ok(lifecycleState.archived.w1, 'the workspace archive marker stays in the lifecycle state key');
  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.workspaces.find((workspace) => workspace.id === 'w1').status, 'archived');
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'blocked by workspace archive', expectedRevision: rev }), 'workspace-tree/archived-parent', 409);
  const wsRestored = store.restore({ actorId: 'u1', workspaceId: 'w1', key: 'workspace:w1', expectedRevision: rev });
  assert.equal(wsRestored.reactivated, false);
  assert.equal(store.readTree({ actorId: 'u1' }).workspaces.find((workspace) => workspace.id === 'w1').status, 'active');
});

// ---------------------------------------------------------------------------
// 7. Cross-workspace move
// ---------------------------------------------------------------------------

test('cross-workspace move requires a preview token + active-work decision and carries canonical children', () => {
  const { db, store } = setup();
  let snap = store.readTree({ actorId: 'u1' });
  const preview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', action: 'move', targetWorkspaceId: 'w2' });
  assert.equal(preview.action, 'move');

  const base = { actorId: 'u1', workspaceId: 'w1', key: 'project:p1', targetParentId: 'workspace:w2', targetWorkspaceId: 'w2', expectedRevision: snap.revision };
  expectError(() => store.move(base), 'workspace-tree/impact-acknowledgement-required', 409);
  expectError(() => store.move({ ...base, impactToken: preview.token }), 'workspace-tree/active-work-decision-required', 409);
  expectError(() => store.move({ ...base, impactToken: preview.token, activeWork: 'pause' }), 'workspace-tree/active-work-decision-unsupported', 400);

  const moved = store.move({ ...base, impactToken: preview.token, activeWork: { decision: 'keep' } });
  assert.equal(moved.crossScope, true);
  assert.equal(moved.moved.workspaceId, 'w2');
  assert.equal(moved.moved.parentId, 'workspace:w2');
  assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get('p1').workspace_id, 'w2');

  // Canonical rows are untouched: both repositories, both conversations, both prompt runs.
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM repositories WHERE project_id = ?').get('p1').c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE project_id = ?').get('p1').c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get('p1').c, 2);

  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.items.some((item) => item.key === 'project:p1' && item.workspaceId === 'w1'), false);
  const project = snap.items.find((item) => item.key === 'project:p1');
  assert.equal(project.workspaceId, 'w2');
  assert.equal(project.parentId, 'workspace:w2');
  assert.equal(snap.items.find((item) => item.key === 'repo:r1').workspaceId, 'w2');
  assert.equal(snap.items.find((item) => item.key === 'repo:r1').parentId, 'project:p1');
  assert.equal(snap.items.find((item) => item.key === 'chat:c1').workspaceId, 'w2');
  assert.equal(snap.items.find((item) => item.key === 'chat:c1').parentId, 'project:p1');

  // A folder that still contains canonical work may not cross the boundary.
  const pack = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Pack', expectedRevision: moved.revision });
  const withProject = store.move({ actorId: 'u1', workspaceId: 'w1', key: 'project:p2', targetParentId: pack.folder.key, expectedRevision: pack.revision });
  const folderPreview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: pack.folder.key, action: 'move', targetWorkspaceId: 'w2' });
  expectError(
    () => store.move({
      actorId: 'u1', workspaceId: 'w1', key: pack.folder.key, targetParentId: 'workspace:w2',
      targetWorkspaceId: 'w2', expectedRevision: withProject.revision, impactToken: folderPreview.token,
    }),
    'workspace-tree/cross-scope-unsupported', 409,
  );

  // Cross-owner is not reachable at all.
  expectError(() => store.move({ ...base, actorId: 'u2', expectedRevision: 0, impactToken: preview.token }), 'workspace-tree/workspace-not-found', 404);
});

// ---------------------------------------------------------------------------
// 8. Trash / undo
// ---------------------------------------------------------------------------

test('trash tombstones are reversible; canonical rows, history and source repositories are never deleted', () => {
  const { db, store } = setup();
  const repoCount = () => db.prepare('SELECT COUNT(*) AS c FROM repositories').get().c;
  const projectCount = () => db.prepare('SELECT COUNT(*) AS c FROM projects').get().c;
  const conversationCount = () => db.prepare('SELECT COUNT(*) AS c FROM conversations').get().c;
  const runCount = () => db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
  const before = { repos: repoCount(), projects: projectCount(), conversations: conversationCount(), runs: runCount() };

  let snap = store.readTree({ actorId: 'u1' });
  const preview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', action: 'trash' });
  assert.equal(preview.history, 2);

  expectError(
    () => store.trash({ actorId: 'u1', workspaceId: 'w1', key: 'project:p1', expectedRevision: snap.revision, impactToken: preview.token }),
    'workspace-tree/active-work-decision-required', 409,
  );
  const trashed = store.trash({
    actorId: 'u1', workspaceId: 'w1', key: 'project:p1', expectedRevision: snap.revision,
    impactToken: preview.token, activeWork: { decision: 'keep' },
  });
  assert.equal(trashed.trashed, true);
  assert.equal(trashed.reversible, true);
  assert.match(trashed.token, /^trash_[0-9a-f]{20}$/);
  assert.ok(trashed.keys.includes('project:p1'));
  assert.ok(trashed.keys.includes('repo:r1') && trashed.keys.includes('repo:r2'));
  assert.ok(trashed.keys.includes('chat:c1') && trashed.keys.includes('chat:c2'));

  snap = store.readTree({ actorId: 'u1' });
  for (const key of trashed.keys) assert.equal(snap.items.some((item) => item.key === key), false, `${key} hidden by trash`);
  assert.ok(snap.items.some((item) => item.key === 'project:p2'));

  // Nothing canonical was deleted — especially not the repositories.
  assert.deepEqual({ repos: repoCount(), projects: projectCount(), conversations: conversationCount(), runs: runCount() }, before);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM repositories WHERE project_id = ?').get('p1').c, 2);

  // Owner isolation for trash: u2 cannot see or undo u1's token.
  assert.equal(store.listTrash({ actorId: 'u1' }).length, 1);
  assert.equal(store.listTrash({ actorId: 'u2' }).length, 0);
  expectError(() => store.undoTrash({ actorId: 'u2', token: trashed.token, expectedRevision: read(store, 'u2').snap.revision }), 'workspace-tree/trash-not-found', 404);

  // Stale revision undo is rejected; the correct one restores the whole closure.
  expectError(() => store.undoTrash({ actorId: 'u1', token: trashed.token, expectedRevision: snap.revision - 1 }), 'workspace-tree/revision-conflict', 409);
  const undone = store.undoTrash({ actorId: 'u1', token: trashed.token, expectedRevision: snap.revision });
  assert.equal(undone.restored, true);
  assert.deepEqual(undone.keys.slice().sort(), trashed.keys.slice().sort());
  snap = store.readTree({ actorId: 'u1' });
  for (const key of trashed.keys) assert.ok(snap.items.some((item) => item.key === key), `${key} restored`);
  assert.equal(store.listTrash({ actorId: 'u1' }).length, 0);
  assert.equal(repoCount(), before.repos);

  // Trash a folder with a nested general chat, then undo.
  let rev = snap.revision;
  const folder = store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Trash me', expectedRevision: rev });
  rev = folder.revision;
  const child = store.createChat({ actorId: 'u1', workspaceId: 'w1', parentId: folder.folder.key, title: 'child general chat', expectedRevision: rev });
  rev = child.revision;
  const folderPreview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, action: 'trash' });
  const folderTrash = store.trash({ actorId: 'u1', workspaceId: 'w1', key: folder.folder.key, expectedRevision: rev, impactToken: folderPreview.token });
  assert.ok(folderTrash.keys.includes(folder.folder.key));
  assert.ok(folderTrash.keys.includes(child.chat.key));
  let hidden = store.readTree({ actorId: 'u1' });
  assert.equal(hidden.items.some((item) => item.key === folder.folder.key || item.key === child.chat.key), false);
  store.undoTrash({ actorId: 'u1', token: folderTrash.token, expectedRevision: hidden.revision });
  hidden = store.readTree({ actorId: 'u1' });
  assert.ok(hidden.items.some((item) => item.key === child.chat.key && item.parentId === folder.folder.key));

  // Workspaces use the lifecycle archive / delete, never the trash tombstone.
  const wsPreview = store.previewImpact({ actorId: 'u1', workspaceId: 'w1', key: 'workspace:w1', action: 'trash' });
  expectError(() => store.trash({ actorId: 'u1', workspaceId: 'w1', key: 'workspace:w1', expectedRevision: hidden.revision, impactToken: wsPreview.token, activeWork: 'keep' }), 'workspace-tree/trash-unsupported', 409);

  // Source-level guard: this store contains no DELETE statement and no filesystem access.
  assert.equal(/\bDELETE\s+FROM\b/i.test(storeSource), false);
  assert.equal(/from\s+['"]node:fs/.test(storeSource), false);
});

// ---------------------------------------------------------------------------
// 9. Per-window state, enabled modes, reopen
// ---------------------------------------------------------------------------

test('per-window state is independent and durable; enabled modes change explicitly and never switch a pane mode', () => {
  const { store } = setup();
  let snap = store.readTree({ actorId: 'u1' });

  const savedA = store.saveWindowState({
    actorId: 'u1', windowId: 'pane-a',
    patch: {
      mode: 'code', workspaceId: 'w1', selection: { selectedId: 'project:p1' },
      expandedIds: ['project:p1'], preferences: { density: 'compact', showItemCounts: false },
    },
  });
  assert.equal(savedA.windowRevision, 1);
  assert.equal(savedA.window.mode, 'code');
  assert.equal(savedA.window.selection.selectedId, 'project:p1');
  assert.deepEqual(savedA.window.expandedIds, ['project:p1']);

  // Stale pane revision.
  expectError(
    () => store.saveWindowState({ actorId: 'u1', windowId: 'pane-a', expectedRevision: 0, patch: { mode: 'game' } }),
    'workspace-tree/window-revision-conflict', 409,
  );
  expectError(
    () => store.saveWindowState({ actorId: 'u1', windowId: 'pane-a', patch: { selection: { selectedId: 'chat:nope' } } }),
    'workspace-tree/item-not-found', 404,
  );

  const savedB = store.saveWindowState({
    actorId: 'u1', windowId: 'pane-b',
    patch: { mode: 'chat', workspaceId: 'w2', selection: { selectedId: 'project:p3' }, expandedIds: [] },
  });
  assert.equal(savedB.windowRevision, 1);

  // A pane save never bumps the tree-content revision and two panes do not clobber each other.
  assert.equal(store.readTree({ actorId: 'u1' }).revision, 0);
  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.windows['pane-a'].mode, 'code');
  assert.equal(snap.windows['pane-b'].mode, 'chat');
  assert.deepEqual(snap.windows['pane-a'].expandedIds, ['project:p1']);
  assert.deepEqual(snap.windows['pane-b'].expandedIds, []);
  assert.equal(snap.windows['pane-a'].workspaceId, 'w1');
  assert.equal(snap.windows['pane-b'].workspaceId, 'w2');
  assert.equal(snap.windows['pane-a'].preferences.density, 'compact');
  assert.equal(snap.windows['pane-b'].preferences.density, 'comfortable');
  assert.equal(snap.windowRevisions['pane-a'], 1);
  assert.equal(snap.windowRevisions['pane-b'], 1);

  // Enabled modes: explicit user setting; windows keep their mode and are reported.
  const enabled = store.setEnabledModes({ actorId: 'u1', enabledModes: ['chat', 'game'], expectedRevision: 0 });
  assert.deepEqual(enabled.enabledModes, ['chat', 'game']);
  assert.equal(enabled.windowsModeUnchanged, true);
  assert.deepEqual(enabled.windowsWithDisabledMode, ['pane-a']);
  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.windows['pane-a'].mode, 'code', 'the pane mode is never silently switched');
  assert.deepEqual(snap.enabledModes, ['chat', 'game']);
  const modelA = createWorkspaceTreeModel(snap, { windowId: 'pane-a' });
  assert.equal(modelA.mode, 'code');
  assert.equal(modelA.modeEnabled, false);

  // Saving a disabled mode is refused; the pane stays as it was.
  expectError(
    () => store.saveWindowState({ actorId: 'u1', windowId: 'pane-a', expectedRevision: 1, patch: { mode: 'code' } }),
    'workspace-tree/mode-not-enabled', 409,
  );
  assert.equal(store.readTree({ actorId: 'u1' }).windows['pane-a'].mode, 'code');

  expectError(() => store.setEnabledModes({ actorId: 'u1', enabledModes: ['chat'], expectedRevision: 0 }), 'workspace-tree/revision-conflict', 409);
  expectError(() => store.setEnabledModes({ actorId: 'u1', enabledModes: [], expectedRevision: 1 }), 'workspace-tree/enabled-modes-required', 400);
  store.setEnabledModes({ actorId: 'u1', enabledModes: ['chat', 'code', 'game'], expectedRevision: 1 });
  assert.deepEqual(store.readTree({ actorId: 'u1' }).enabledModes, ['chat', 'code', 'game']);

  // Reopen: selection + recency only; expansion and other panes are untouched.
  const beforeReopen = store.readTree({ actorId: 'u1' });
  const reopened = store.reopen({ actorId: 'u1', windowId: 'pane-a', key: 'chat:c1', expectedRevision: beforeReopen.revision });
  assert.equal(reopened.selectedId, 'chat:c1');
  assert.equal(reopened.workspaceId, 'w1');
  snap = store.readTree({ actorId: 'u1' });
  assert.equal(snap.windows['pane-a'].selection.selectedId, 'chat:c1');
  assert.deepEqual(snap.windows['pane-a'].expandedIds, ['project:p1'], 'reopen does not auto-expand or collapse');
  assert.equal(snap.windows['pane-a'].mode, 'code');
  assert.equal(snap.windows['pane-b'].selection.selectedId, 'project:p3', 'the other pane selection is untouched');
  assert.equal(snap.items.find((item) => item.key === 'chat:c1').lastActivityAt >= Date.parse(FIXED_NOW), true, 'recency stamp recorded');
  assert.equal(reopened.revision, beforeReopen.revision + 1);
  expectError(() => store.reopen({ actorId: 'u1', windowId: 'pane-a', key: 'chat:missing', expectedRevision: reopened.revision }), 'workspace-tree/item-not-found', 404);

  // Durable across a fresh store instance.
  const restarted = new WorkspaceTreeStore(store.db, { now: () => new Date(FIXED_NOW) });
  const persisted = restarted.readTree({ actorId: 'u1' });
  assert.equal(persisted.windows['pane-a'].mode, 'code');
  assert.equal(persisted.windows['pane-a'].selection.selectedId, 'chat:c1');
  assert.deepEqual(persisted.windows['pane-a'].expandedIds, ['project:p1']);
  assert.equal(persisted.windows['pane-b'].workspaceId, 'w2');
  assert.equal(persisted.windowRevisions['pane-a'], 2);
});

// ---------------------------------------------------------------------------
// 10. Corrupt state
// ---------------------------------------------------------------------------

test('corrupt overlay state fails deterministically and never touches unrelated settings', () => {
  const { db, store } = setup();
  db.prepare("INSERT INTO workforce_settings (key, value_json) VALUES ('active_project', ?)").run(JSON.stringify({ id: 'p1' }));
  store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'Saved', expectedRevision: 0 });
  const saved = db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'workspace_tree_v1'").get().value_json;

  db.prepare("UPDATE workforce_settings SET value_json = '{not-json' WHERE key = 'workspace_tree_v1'").run();
  expectError(() => store.readTree({ actorId: 'u1' }), 'workspace-tree/state-corrupt', 500);
  expectError(() => store.createFolder({ actorId: 'u1', workspaceId: 'w1', name: 'x', expectedRevision: 0 }), 'workspace-tree/state-corrupt', 500);

  db.prepare("UPDATE workforce_settings SET value_json = ? WHERE key = 'workspace_tree_v1'").run(saved);
  assert.equal(store.readTree({ actorId: 'u1' }).revision, 1);
  assert.deepEqual(
    JSON.parse(db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'active_project'").get().value_json),
    { id: 'p1' },
  );
});
