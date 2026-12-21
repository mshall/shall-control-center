// Task-driven role selection. A single hard-coded "backend-engineer" role is
// not a routing policy. Explicit role wins; a selected agent's role is mapped
// to the workforce catalogue; project policy and task capability hints are
// used only when the caller did not choose either.

const AGENT_ROLE_MAP = Object.freeze({
  coordinator: 'engineering-manager',
  architect: 'software-architect',
  backend_engineer: 'backend-engineer',
  frontend_engineer: 'frontend-engineer',
  reviewer: 'code-reviewer',
  security_reviewer: 'appsec-engineer',
  tester: 'test-automation-engineer',
  docs_writer: 'technical-writer',
  sre: 'sre',
});

const CAPABILITY_HINTS = [
  ['appsec-engineer', /\b(security|vulnerab|threat|auth(?:entication|orization)?|secret|cve|owasp|penetration)\b/i],
  ['devops-engineer', /\b(ci\/cd|pipeline|docker|kubernetes|deploy(?:ment)?|terraform|infrastructure)\b/i],
  ['database-engineer', /\b(database|sql|postgres|mysql|sqlite|migration|schema)\b/i],
  ['frontend-engineer', /\b(frontend|react|vue|svelte|css|tailwind|accessibility|rtl|browser ui|design system)\b/i],
  ['mobile-engineer', /\b(ios|android|react native|swift|kotlin|mobile app)\b/i],
  ['test-automation-engineer', /\b(test|qa|playwright|e2e|regression|verification)\b/i],
  ['technical-writer', /\b(documentation|readme|guide|changelog|technical writing|docs)\b/i],
  ['software-architect', /\b(architecture|design review|adr|system design|refactor plan)\b/i],
  ['data-engineer', /\b(data pipeline|etl|warehouse|analytics|spark)\b/i],
  ['ai-ml-engineer', /\b(machine learning|llm|model training|fine.?tun|inference|embedding)\b/i],
];

function roleExists(db, slug) {
  return db.prepare('SELECT 1 AS ok FROM agent_roles WHERE slug = ? AND archived = 0 AND enabled = 1').get(slug)?.ok === 1;
}

/**
 * Choose the role for a work item without consulting the active-project UI state.
 * @returns {{role:string, source:'explicit'|'agent'|'project-policy'|'inferred'|'default', rationale:string[], requiredCapabilities:string[]}}
 */
export function selectRoleForTask(db, workItemId, { requestedRole, agentId, projectPolicyRole } = {}) {
  const item = db.prepare(`
    SELECT w.id, w.title, w.description, w.project_id, p.workspace_id, ws.org_id
    FROM work_items w JOIN projects p ON p.id = w.project_id
    JOIN workspaces ws ON ws.id = p.workspace_id WHERE w.id = ?`).get(workItemId);
  if (!item) throw new Error(`work item not found: ${workItemId}`);
  const rationale = [];
  if (requestedRole != null && requestedRole !== '') {
    const slug = String(requestedRole).trim();
    if (!roleExists(db, slug)) throw new Error(`explicit role '${slug}' is unknown, archived or disabled`);
    return { role: slug, source: 'explicit', rationale: [`role explicitly selected by owner: ${slug}`], requiredCapabilities: [] };
  }
  if (agentId != null && agentId !== '') {
    const agent = db.prepare('SELECT id, name, role, org_id, lifecycle_status FROM agent_definitions WHERE id = ?').get(String(agentId));
    if (!agent) throw new Error(`selected agent not found: ${agentId}`);
    if (agent.org_id !== item.org_id) throw new Error('selected agent belongs to another organization');
    if (agent.lifecycle_status !== 'active') throw new Error(`selected agent is ${agent.lifecycle_status}`);
    const mapped = AGENT_ROLE_MAP[agent.role];
    if (mapped && roleExists(db, mapped)) {
      return {
        role: mapped, source: 'agent',
        rationale: [`agent "${agent.name}" (${agent.role}) maps to workforce role ${mapped}`],
        requiredCapabilities: [agent.role],
      };
    }
    rationale.push(`agent "${agent.name}" has no direct workforce mapping; using project/task policy`);
  }
  if (projectPolicyRole && roleExists(db, projectPolicyRole)) {
    return {
      role: projectPolicyRole, source: 'project-policy',
      rationale: [`project policy role: ${projectPolicyRole}`], requiredCapabilities: [],
    };
  }
  const text = `${item.title ?? ''}\n${item.description ?? ''}`;
  const capabilities = CAPABILITY_HINTS.filter(([, re]) => re.test(text)).map(([slug]) => slug);
  for (const slug of capabilities) {
    if (roleExists(db, slug)) {
      return {
        role: slug, source: 'inferred',
        rationale: [`task capabilities matched enabled role ${slug}`],
        requiredCapabilities: capabilities,
      };
    }
  }
  for (const fallback of ['engineering-lead', 'fullstack-engineer', 'backend-engineer']) {
    if (roleExists(db, fallback)) {
      return {
        role: fallback, source: 'default',
        rationale: ['no explicit role, selected agent or task-specific capability match; using the enabled general engineering role'],
        requiredCapabilities: [],
      };
    }
  }
  throw new Error('no enabled engineering role is available for task routing');
}
