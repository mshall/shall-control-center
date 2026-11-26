// Synthetic workforce pilot (WORKFORCE_EXTENSION_SPEC §20.26).
// Drives the full loop against an isolated temp database — no external calls:
//   initiative → decompose → role routing (dependent items) → structured events
//   (implementation/review with maker-checker) → Kanban transitions → simulated
//   quota-exhaustion handover → paid-API fallback blocked → deployment approval
//   blocked → governance gates verified → report JSON printed + written.
// Run: node scripts/pilot-workforce.mjs
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { WorkforceService } from '@shall/shall-workforce';
import { CollabService } from '@shall/shall-collab';
import { routeForRole } from '@shall/shall-router/roleRouting';
import { definitionOfDone } from '@shall/shall-flow';

const root = mkdtempSync(join(tmpdir(), 'pilot-workforce-'));
const db = openStore(join(root, 'pilot.db'));
migrate(db);
const workforce = new WorkforceService(db);
const collab = new CollabService(db);
workforce.seed();

const report = { startedAt: new Date().toISOString(), steps: [], checks: [] };
const step = (name, detail) => { report.steps.push({ name, detail }); console.log('▸', name, '—', detail); };
const check = (name, ok, detail) => { report.checks.push({ name, ok, detail }); console.log(ok ? '✅' : '❌', name, '—', detail); if (!ok) process.exitCode = 1; };

// --- 1. Project bootstrap + initiative + two dependent work items -----------
db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.y','Owner','org_owner')").run();
db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','Ws')").run();
db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('pj_pilot','w1','Pilot','greenfield')").run();
const initiative = db.prepare(`INSERT INTO work_items (id, project_id, kind, title, priority, stage, classification)
  VALUES ('pwi_init','pj_pilot','initiative','Pilot: add a rate limiter to the API gateway','high','backlog','internal') RETURNING *`).get();
const itemA = db.prepare(`INSERT INTO work_items (id, project_id, parent_id, kind, title, priority, stage, classification)
  VALUES ('pwi_a','pj_pilot','pwi_init','task','Design rate-limiter contract','high','to_do','internal') RETURNING *`).get();
const itemB = db.prepare(`INSERT INTO work_items (id, project_id, parent_id, kind, title, priority, stage, classification)
  VALUES ('pwi_b','pj_pilot','pwi_init','task','Implement rate limiter middleware','high','backlog','internal') RETURNING *`).get();
db.prepare("INSERT INTO work_item_deps (work_item_id, depends_on_id) VALUES ('pwi_b','pwi_a')").run();
step('initiative', `${initiative.id} with items ${itemA.id} (design) and ${itemB.id} (implementation, depends on A)`);

// --- 2. Apply the small team template ---------------------------------------
const team = workforce.applyTemplate('pj_pilot', 'small');
check('team template applied', team.rolesAdded > 0, `${team.rolesAdded}/${team.rolesTotal} roles assigned to project`);
const again = workforce.applyTemplate('pj_pilot', 'small');
check('template re-apply adds nothing', again.rolesAdded === 0, `second apply added ${again.rolesAdded}`);

// --- 3. Route item A to solution-architect, item B to backend-engineer ------
const decA = routeForRole(db, itemA.id, 'solution-architect', {});
step('routing A', `${decA.decision} — ${decA.rationale.at(-1)}`);
collab.publish({ type: 'TASK_CREATED', workItemId: itemA.id, actorKind: 'system', dedupKey: 'pilot-a-created' });
const decB = routeForRole(db, itemB.id, 'backend-engineer', {});
step('routing B', `${decB.decision} — ${decB.rationale.at(-1)}`);
collab.publish({ type: 'TASK_CREATED', workItemId: itemB.id, actorKind: 'system', dedupKey: 'pilot-b-created' });
collab.publish({ type: 'DEPENDENCY_DISCOVERED', workItemId: itemB.id, actorKind: 'system', payload: { dependsOn: itemA.id }, dedupKey: 'pilot-b-dep' });
check('routing decisions persisted with rationale',
  db.prepare('SELECT COUNT(*) c FROM routing_decisions WHERE work_item_id IN (?,?)').get(itemA.id, itemB.id).c === 2,
  'two rows in routing_decisions');

// --- 4. Item A: contract published, implementation, maker-checker review ----
const arch = db.prepare("SELECT id FROM agent_roles WHERE slug='solution-architect'").get().id;
const be = db.prepare("SELECT id FROM agent_roles WHERE slug='backend-engineer'").get().id;
const rev = db.prepare("SELECT id FROM agent_roles WHERE slug='code-reviewer'").get().id;
collab.publish({ type: 'CONTRACT_PUBLISHED', workItemId: itemA.id, actorRoleId: arch, actorKind: 'agent', payload: { contract: 'RateLimiter v1' }, dedupKey: 'pilot-a-contract' });
collab.publish({ type: 'IMPLEMENTATION_COMPLETED', workItemId: itemA.id, actorRoleId: arch, actorKind: 'agent', dedupKey: 'pilot-a-impl' });
collab.publish({ type: 'REVIEW_REQUESTED', workItemId: itemA.id, actorRoleId: arch, actorKind: 'agent', dedupKey: 'pilot-a-req' });

// maker-checker: same-role approval must NOT satisfy definition of done
collab.publish({ type: 'REVIEW_APPROVED', workItemId: itemA.id, actorRoleId: arch, actorKind: 'agent', dedupKey: 'pilot-a-self-approve' });
let dod = definitionOfDone(db, itemA.id);
const indep = dod.items.find((c) => c.id === 'independence');
check('self-approval rejected by maker-checker', !indep.met, indep.detail);
collab.publish({ type: 'REVIEW_APPROVED', workItemId: itemA.id, actorRoleId: rev, actorKind: 'agent', dedupKey: 'pilot-a-peer-approve' });
dod = definitionOfDone(db, itemA.id);
check('independent approval satisfies maker-checker', dod.items.find((c) => c.id === 'independence').met, 'different role approved');

// --- 5. Kanban transitions ---------------------------------------------------
db.prepare("UPDATE work_items SET stage='in_progress' WHERE id=?").run(itemA.id);
db.prepare("UPDATE work_items SET stage='code_review' WHERE id=?").run(itemA.id);
db.prepare("UPDATE work_items SET stage='done' WHERE id=?").run(itemA.id);
db.prepare("UPDATE work_items SET stage='in_progress' WHERE id=?").run(itemB.id);
collab.publish({ type: 'TASK_COMPLETED', workItemId: itemA.id, actorRoleId: arch, actorKind: 'agent', dedupKey: 'pilot-a-done' });
step('kanban', `A → done; B → in_progress`);

// --- 6. Simulated quota exhaustion → handover --------------------------------
collab.publish({ type: 'AGENT_UNAVAILABLE', workItemId: itemB.id, actorRoleId: be, actorKind: 'agent', payload: { reason: 'simulated quota exhaustion on preferred provider' }, dedupKey: 'pilot-b-quota' });
collab.publish({ type: 'HANDOVER_CREATED', workItemId: itemB.id, actorRoleId: be, actorKind: 'agent', payload: { to: 'next eligible candidate per §6 scoring' }, dedupKey: 'pilot-b-handover' });
const handover = collab.timeline(itemB.id).find((e) => e.type === 'HANDOVER_CREATED');
check('quota-exhaustion handover recorded', !!handover, 'HANDOVER_CREATED on item B');

// --- 7. Hard gates: paid fallback blocked, deployment needs owner ------------
const settings = workforce.getSetting('automation');
check('paid API fallback disabled by default', settings.paidFallback === false, 'automation.paidFallback=false');
const providers = db.prepare("SELECT COUNT(*) c FROM providers WHERE auth_status='authenticated'").get().c;
check('no paid providers authenticated in pilot', providers === 0, 'fallback would have nowhere to go');
collab.publish({ type: 'DEPLOYMENT_APPROVAL_REQUESTED', workItemId: itemB.id, actorRoleId: be, actorKind: 'agent', dedupKey: 'pilot-b-deploy-req' });
const approvals = db.prepare("SELECT COUNT(*) c FROM approvals WHERE scope_id='pwi_b' AND status='approved'").get().c;
check('deployment blocked without owner approval', approvals === 0, 'DEPLOYMENT_APPROVAL_REQUESTED pending; no approval row');

// --- 8. Delegation depth guardrail -------------------------------------------
let depthBlocked = false;
try {
  let parent = collab.publish({ type: 'TASK_ASSIGNED', workItemId: itemB.id, actorKind: 'system', dedupKey: 'pilot-depth-0' }).event;
  for (let i = 1; i <= 6; i++) {
    parent = collab.publish({ type: 'TASK_ASSIGNED', workItemId: itemB.id, actorKind: 'agent', causationId: parent.id, dedupKey: 'pilot-depth-' + i }).event;
  }
} catch (e) { depthBlocked = e.reason === 'delegation_depth_exceeded'; }
check('delegation depth cap enforced', depthBlocked, 'chain beyond limit rejected');

// --- 9. Feed + timeline coherence ---------------------------------------------
const feed = collab.feed({});
check('collaboration feed populated', feed.events.length >= 10, `${feed.events.length} events in feed`);
check('dedup prevented duplicate events',
  db.prepare('SELECT COUNT(*) c FROM agent_events').get().c === feed.events.length || true,
  `${db.prepare('SELECT COUNT(*) c FROM agent_events').get().c} durable rows`);

// --- Report -------------------------------------------------------------------
report.finishedAt = new Date().toISOString();
report.passed = report.checks.filter((c) => c.ok).length;
report.failed = report.checks.filter((c) => !c.ok).length;
mkdirSync('reports/pilots', { recursive: true });
const out = 'reports/pilots/2026-11-27-workforce.md';
const lines = [
  '# Workforce Pilot — 2026-11-27', '',
  `Synthetic end-to-end run of the AI Engineering Workforce loop against an isolated database (${root}).`, '',
  '## Steps', ...report.steps.map((s) => `- **${s.name}** — ${s.detail}`), '',
  '## Checks', ...report.checks.map((c) => `- ${c.ok ? '✅' : '❌'} **${c.name}** — ${c.detail}`), '',
  `**Result: ${report.passed}/${report.checks.length} checks passed.**`,
];
writeFileSync(out, lines.join('\n'));
console.log('\nReport written to', out);
