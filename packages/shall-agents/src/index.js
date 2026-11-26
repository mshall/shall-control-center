// shall-agents — virtual engineering organization (spec §94–§96, PART XV).
// Agents are defined roles with scopes and budgets; assignments bind them to
// work items under policy constraints. Assignment never implies execution
// capacity — execution still passes shall-execute's three gates.

import { randomUUID } from 'node:crypto';

export const AGENT_ROLES = Object.freeze([
  'coordinator',      // owns scheduling, dependencies, assignments, gates (§97)
  'architect',
  'backend_engineer',
  'frontend_engineer',
  'reviewer',         // independent review (spec §42 INDEPENDENT_REVIEW)
  'security_reviewer',
  'tester',
  'docs_writer',
  'sre',
]);

function now() { return new Date().toISOString(); }

export class AgentOrg {
  constructor(db) {
    if (!db) throw new Error('AgentOrg requires a store handle');
    this.db = db;
  }

  define({ orgId, name, role, responsibilities = null, hierarchyParentId = null, instructions = null, scopes = {}, budgets = {}, providerPolicy = 'AUTO', modelPolicy = 'AUTO', devicePolicy = 'AUTO_DEVICE' }) {
    if (!AGENT_ROLES.includes(role)) throw new Error(`unknown agent role: ${role}`);
    if (!name?.trim()) throw new Error('agent name is required');
    if (hierarchyParentId) {
      const parent = this.db.prepare("SELECT id, role FROM agent_definitions WHERE id = ?").get(hierarchyParentId);
      if (!parent) throw new Error(`parent agent not found: ${hierarchyParentId}`);
    }
    const id = `ag_${randomUUID().slice(0, 8)}`;
    this.db.prepare(
      `INSERT INTO agent_definitions (id, org_id, name, role, responsibilities, hierarchy_parent_id, provider_policy, model_policy, device_policy, instructions, scopes_json, budgets_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, orgId, name, role, responsibilities, hierarchyParentId, providerPolicy, modelPolicy, devicePolicy, instructions,
      JSON.stringify(scopes), JSON.stringify(budgets));
    return { id, name, role };
  }

  list(orgId) {
    return this.db.prepare("SELECT id, name, role, hierarchy_parent_id, lifecycle_status FROM agent_definitions WHERE org_id = ? ORDER BY role, name").all(orgId);
  }

  /** Assign an agent to a work item. Exactly one coordinator per task tree is enforced. */
  assign({ agentId, taskRef, providerId = null, modelId = null, deviceId = null }) {
    const agent = this.db.prepare('SELECT * FROM agent_definitions WHERE id = ?').get(agentId);
    if (!agent) throw new Error(`agent not found: ${agentId}`);
    if (agent.lifecycle_status !== 'active') throw new Error(`agent ${agentId} is ${agent.lifecycle_status}`);
    const item = this.db.prepare('SELECT id FROM work_items WHERE id = ?').get(taskRef);
    if (!item) throw new Error(`work item not found: ${taskRef}`);
    if (agent.role === 'coordinator') {
      const existing = this.db.prepare(
        `SELECT COUNT(*) c FROM agent_assignments aa JOIN agent_definitions ad ON ad.id = aa.agent_id
         WHERE aa.task_ref = ? AND ad.role = 'coordinator' AND aa.status = 'assigned'`
      ).get(taskRef).c;
      if (existing) throw new Error(`work item ${taskRef} already has a coordinator — §97 single-owner rule`);
    }
    const id = `aa_${randomUUID().slice(0, 8)}`;
    this.db.prepare(
      `INSERT INTO agent_assignments (id, agent_id, task_ref, provider_id, model_id, device_id) VALUES (?,?,?,?,?,?)`
    ).run(id, agentId, taskRef, providerId, modelId, deviceId);
    return { id, agentId, taskRef, status: 'assigned' };
  }

  unassign(assignmentId) {
    const r = this.db.prepare("UPDATE agent_assignments SET status = 'released' WHERE id = ? AND status = 'assigned'").run(assignmentId);
    if (!r.changes) throw new Error(`assignment not found or already released: ${assignmentId}`);
    return { id: assignmentId, status: 'released' };
  }

  /** Who is on a work item, with roles. */
  team(taskRef) {
    return this.db.prepare(
      `SELECT aa.id AS assignment_id, aa.status, ad.name, ad.role, ad.id AS agent_id
       FROM agent_assignments aa JOIN agent_definitions ad ON ad.id = aa.agent_id
       WHERE aa.task_ref = ? AND aa.status = 'assigned' ORDER BY ad.role`
    ).all(taskRef);
  }

  /** Bootstrap the standard org roles (idempotent by name). */
  bootstrapStandardOrg(orgId) {
    const existing = new Set(this.list(orgId).map((a) => `${a.role}:${a.name}`));
    const created = [];
    const mk = (name, role, opts = {}) => {
      if (existing.has(`${role}:${name}`)) return null;
      const r = this.define({ orgId, name, role, ...opts });
      created.push(r);
      return r.id;
    };
    const coordinatorId = mk('Coordinator', 'coordinator', { responsibilities: 'Scheduling, dependencies, assignments, routing, quality gates (spec §97)' });
    mk('Architect', 'architect', { hierarchyParentId: coordinatorId });
    mk('Backend Engineer', 'backend_engineer', { hierarchyParentId: coordinatorId });
    mk('Frontend Engineer', 'frontend_engineer', { hierarchyParentId: coordinatorId });
    mk('Independent Reviewer', 'reviewer', { hierarchyParentId: coordinatorId, responsibilities: 'Independent review — never reviews own output (spec §42)' });
    mk('Tester', 'tester', { hierarchyParentId: coordinatorId });
    return { created: created.length, total: this.list(orgId).length };
  }
}
