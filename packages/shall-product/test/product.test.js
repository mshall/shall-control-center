import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  ConversationService, BacklogService, ProgressService, ActionCenterService, PromptRevisionService,
  BriefingService, ownerCategoryFor,
} from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  const addPrompt = (id, projectId = 'p1', status = 'queued') => db.prepare(
    "INSERT INTO prompt_runs (id, project_id, prompt_text, title, status, mode) VALUES (?,?,?,?,?,'ask')"
  ).run(id, projectId, `Prompt ${id}`, `Title ${id}`, status);
  return { db, addPrompt };
}

test('V3 status mapping uses the five owner categories and preserves supplemental states', () => {
  assert.equal(ownerCategoryFor('running'), 'in_progress');
  assert.equal(ownerCategoryFor('completed'), 'done');
  assert.equal(ownerCategoryFor('blocked'), 'blocked');
  assert.equal(ownerCategoryFor('failed'), 'blocked');
  assert.equal(ownerCategoryFor('queued'), 'pending');
  assert.equal(ownerCategoryFor('cancelled'), 'cancelled');
  assert.equal(ownerCategoryFor('running', 1), 'action_required');
});

test('backlogs: create, reorder, move prompt, archive and delete safely reassigns to General', () => {
  const { db, addPrompt } = setup(); addPrompt('pr1');
  const svc = new BacklogService(db);
  svc.ensureDefault();
  const a = svc.create({ name: 'Shall Development', scopeType: 'project', scopeId: 'p1' });
  const b = svc.create({ name: 'Scheduled Instructions', scopeType: 'owner', scopeId: 'u1' });
  assert.equal(svc.list().length, 3);
  assert.throws(() => svc.create({ name: 'Shall Development', scopeType: 'project', scopeId: 'p1' }), /already exists/);
  svc.reorder([b.id, 'bl_general', a.id]);
  assert.equal(svc.list()[0].id, b.id);
  svc.movePrompt('pr1', a.id);
  assert.equal(svc.get(a.id).counts.queued, 1);
  const moved = svc.delete(a.id);
  assert.equal(moved.movedPromptsTo, 'bl_general');
  assert.equal(db.prepare("SELECT backlog_id FROM prompt_runs WHERE id='pr1'").get().backlog_id, 'bl_general');
  assert.throws(() => svc.delete('bl_general'), /cannot be deleted/);
  svc.update(b.id, { archived: true });
  assert.equal(svc.list().some((x) => x.id === b.id), false);
  assert.equal(svc.list({ includeArchived: true }).some((x) => x.id === b.id), true);
});

test('conversations: create, search, pin, soft delete, restore and project isolation', () => {
  const { db } = setup();
  const svc = new ConversationService(db);
  const c = svc.create({ projectId: 'p1', title: 'Design review' });
  assert.equal(svc.create({ projectId: 'p1', title: 'Second chat' }).projectId, 'p1');
  assert.equal(svc.list({ projectId: 'p1' }).length, 2);
  assert.equal(svc.list({ projectId: 'p1', search: 'design' }).length, 1);
  assert.equal(svc.update(c.id, 'p1', { pinned: true }).pinned, true);
  assert.equal(svc.list({ projectId: 'p1' })[0].id, c.id, 'pinned conversation sorts first');
  assert.equal(svc.delete(c.id, 'p1').recoverable, true);
  assert.equal(svc.list({ projectId: 'p1' }).length, 1);
  assert.equal(svc.list({ projectId: 'p1', includeDeleted: true }).length, 2);
  assert.equal(svc.restore(c.id, 'p1').deletedAt, null);
  assert.throws(() => svc.update(c.id, 'p2', { title: 'cross project' }), /not found/);
});

test('verified progress is deterministic weighted evidence, never model optimism', () => {
  const { db, addPrompt } = setup(); addPrompt('pr1');
  const svc = new ProgressService(db);
  assert.equal(svc.summary('pr1').measuring, false);
  assert.equal(svc.summary('pr1').percent, null);
  const criteria = svc.addCriteria('pr1', { projectId: 'p1', criteria: [
    { criterion: 'Architecture', weight: 15 }, { criterion: 'Backend', weight: 25 },
    { criterion: 'Frontend', weight: 20 }, { criterion: 'Integration', weight: 15 },
    { criterion: 'Automated testing', weight: 15 }, { criterion: 'Independent verification', weight: 10 },
  ] });
  assert.equal(criteria.length, 6);
  assert.equal(svc.summary('pr1').percent, 0);
  for (let i = 0; i < 3; i++) svc.verifyCriterion(criteria[i].id, { projectId: 'p1', evidence: `Synthetic evidence ${i}`, verifiedBy: 'owner' });
  assert.equal(svc.summary('pr1').percent, 60);
  assert.equal(svc.summary('pr1').verifiedCount, 3);
  assert.throws(() => svc.verifyCriterion(criteria[3].id, { projectId: 'p1', evidence: '   ' }), /evidence is required/);
  svc.reopenCriterion(criteria[1].id, { projectId: 'p1', reason: 'regression' });
  assert.equal(svc.summary('pr1').percent, 35);
  // Scope: add 10 weight verified criterion => 45/110 = 40.91%; removing 15 verified => 30/95 = 31.58%.
  const added = svc.addCriteria('pr1', { projectId: 'p1', criteria: [{ criterion: 'Added scope', weight: 10, addedScope: true }] })[0];
  svc.verifyCriterion(added.id, { projectId: 'p1', evidence: 'Added evidence' });
  assert.equal(svc.summary('pr1').percent, 40.91);
  assert.equal(svc.summary('pr1').scopeChanged, true);
  svc.removeScope(criteria[2].id, { projectId: 'p1', reason: 'out of scope' });
  const sum = svc.summary('pr1');
  assert.equal(sum.percent, 27.78);
  assert.equal(sum.addedWeight, 10);
  assert.equal(sum.removedWeight, 20);
  assert.ok(sum.events.some((e) => e.kind === 'scope_added'));
  assert.ok(sum.events.some((e) => e.kind === 'scope_removed'));
  assert.throws(() => svc.verifyCriterion('ac_unknown', { projectId: 'p1', evidence: 'x' }), /not found/);
});

test('progress list/filter propagates blocked child state to parent and counts accurately', () => {
  const { db, addPrompt } = setup();
  addPrompt('parent', 'p1', 'running'); addPrompt('child', 'p1', 'blocked');
  db.prepare("UPDATE prompt_runs SET parent_prompt_id = 'parent' WHERE id = 'child'").run();
  addPrompt('done', 'p1', 'completed'); addPrompt('other', 'p2', 'queued');
  const svc = new ProgressService(db);
  const all = svc.listProgress({ projectId: 'p1' });
  assert.equal(all.counts.all, 3);
  assert.equal(all.counts.blocked, 2, 'parent inherits blocked child, child also counts');
  const blocked = svc.listProgress({ projectId: 'p1', categories: 'blocked' });
  assert.deepEqual(blocked.prompts.map((p) => p.id).sort(), ['child', 'parent']);
  const action = new ActionCenterService(db).create({ projectId: 'p1', promptId: 'parent', title: 'Choose scope', options: ['A', 'B'] });
  assert.equal(svc.listProgress({ projectId: 'p1', categories: 'action_required' }).prompts[0].id, 'parent');
  const actionSvc = new ActionCenterService(db);
  assert.equal(actionSvc.counts({ projectId: 'p1' }).open, 1);
  actionSvc.resolve(action.id, { status: 'resolved', resolution: 'A', resolvedBy: 'owner' });
  assert.equal(actionSvc.counts({ projectId: 'p1' }).open, 0);
  assert.equal(svc.summary('parent').ownerCategory, 'in_progress');
});

test('prompt edits preserve history; editing running work creates a traceable child follow-up', () => {
  const { db, addPrompt } = setup(); addPrompt('q1', 'p1', 'queued'); addPrompt('r1', 'p1', 'running');
  const svc = new PromptRevisionService(db);
  const first = svc.edit('q1', { projectId: 'p1', promptText: 'Revised queued instruction', title: 'Revised' });
  assert.equal(first.changed, true); assert.equal(first.followUp, false);
  assert.equal(first.prompt.version, 2);
  const revs = svc.revisions('q1', { projectId: 'p1' });
  assert.equal(revs.length, 1); assert.equal(revs[0].promptText, 'Prompt q1');
  const follow = svc.edit('r1', { projectId: 'p1', promptText: 'New instruction while running' });
  assert.equal(follow.followUp, true); assert.equal(follow.prompt.parent_prompt_id, 'r1');
  assert.equal(db.prepare("SELECT prompt_text FROM prompt_runs WHERE id='r1'").get().prompt_text, 'Prompt r1', 'historical instruction immutable');
  assert.equal(follow.prompt.backlog_id, 'bl_general');
});

test('action center creates, requires reauthentication, rejects double resolution and reopens', () => {
  const { db } = setup();
  const svc = new ActionCenterService(db);
  const a = svc.create({ projectId: 'p1', title: 'Publish release?', detail: 'Needs owner approval', options: ['approve', 'reject'], requiresReauthentication: true });
  assert.equal(a.status, 'open');
  assert.equal(svc.list({ projectId: 'p1' }).length, 1);
  const done = svc.resolve(a.id, { status: 'resolved', resolution: 'approve', resolvedBy: 'owner' });
  assert.equal(done.status, 'resolved');
  assert.throws(() => svc.resolve(a.id, { status: 'rejected' }), /already resolved/);
  assert.equal(svc.reopen(a.id).status, 'open');
  assert.throws(() => svc.create({ projectId: 'p1', promptId: 'wrong-project-prompt', title: 'x' }), /prompt not found|prompt/);
});

test('briefing facts are counted from records with no unsupported completion claims', () => {
  const { db, addPrompt } = setup();
  addPrompt('done1', 'p1', 'completed'); addPrompt('run1', 'p1', 'running'); addPrompt('block1', 'p1', 'blocked'); addPrompt('wait1', 'p1', 'waiting');
  const actions = new ActionCenterService(db);
  actions.create({ projectId: 'p1', promptId: 'run1', title: 'Owner decision', detail: 'Needs approval' });
  const summary = new BriefingService(db).summary({ projectId: 'p1', period: 'today' });
  assert.equal(summary.counts.done, 1); assert.equal(summary.counts.inProgress, 0); assert.equal(summary.counts.actionRequired, 1);
  assert.equal(summary.counts.blocked, 1); assert.equal(summary.counts.pending, 1); assert.equal(summary.counts.openActions, 1);
  assert.equal(summary.sections.completed[0].id, 'done1');
  assert.ok(summary.headline.includes('1 completed'));
  assert.match(summary.evidencePolicy, /no AI-generated/);
  assert.equal(summary.sections.actions[0].title, 'Owner decision');
});
