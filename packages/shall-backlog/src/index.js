// shall-backlog — spec §47–§50: backlog generation from initiatives.
// Decomposes a parent work item (initiative/epic/feature) into child work
// items using deterministic rule templates, with optional assistance from a
// local LLM ($0, ADR-004) when the caller provides an `assist` function.
// Hard rules honored here:
// - Decomposition is a proposal: children are created in `backlog` stage and
//   flow through the normal pipeline like any other work item (one scheduler).
// - Never invent scope: rule templates derive from the parent title,
//   description and acceptance criteria only.
// - LLM assistance is advisory and local-only; failure falls back to the
//   deterministic rule path and the mode is recorded for evidence.

import { randomUUID } from 'node:crypto';

// ---------------------------------------------------------------------------
// Child-kind ladder: what a given parent kind decomposes into.
// ---------------------------------------------------------------------------
const CHILD_KIND = {
  initiative: 'epic',
  epic: 'feature',
  feature: 'story',
  story: 'task',
};

// Keyword → work-stream hints. Keeps templates tied to the parent's own text.
const STREAM_HINTS = [
  [/auth|login|sso|oauth|credential/i, 'Authentication & access'],
  [/ui|ux|screen|page|dashboard|frontend|interface/i, 'User interface'],
  [/api|endpoint|integration|webhook|sdk/i, 'API & integrations'],
  [/data|schema|database|migration|storage|model(?!\/)/i, 'Data & persistence'],
  [/test|quality|coverage|benchmark|qa/i, 'Quality & verification'],
  [/deploy|release|ci|cd|pipeline|infra/i, 'Delivery & infrastructure'],
  [/secur|privacy|complian|permission|classif/i, 'Security & compliance'],
  [/agent|llm|model|prompt|inference/i, 'Agent & model behavior'],
  [/monitor|metric|report|analytics|observ/i, 'Observability & reporting'],
  [/migrat|onboard|import|sync/i, 'Migration & onboarding'],
];

const GENERIC_STREAMS = {
  initiative: ['Discovery & scoping', 'Foundation', 'Core implementation', 'Quality & verification', 'Rollout & handover'],
  epic: ['Happy-path implementation', 'Edge cases & failure handling', 'Verification & acceptance'],
  feature: ['Implementation', 'Tests', 'Documentation & handover'],
  story: ['Implement', 'Verify'],
};

/**
 * Pure proposal builder. Returns child proposals (not persisted).
 * @param {{kind:string,title:string,description?:string,acceptance?:string[]}} parent
 */
export function proposeChildren(parent, { maxChildren = 8 } = {}) {
  const childKind = CHILD_KIND[parent.kind];
  if (!childKind) return [];
  const text = `${parent.title} ${parent.description ?? ''} ${(parent.acceptance ?? []).join(' ')}`;
  const hinted = STREAM_HINTS.filter(([re]) => re.test(text)).map(([, label]) => label);
  const generic = GENERIC_STREAMS[parent.kind] ?? ['Implementation', 'Verification'];
  const streams = [...new Set([...hinted, ...generic])].slice(0, maxChildren);
  return streams.map((label, i) => ({
    kind: childKind,
    title: `${parent.title} — ${label}`,
    description: `Decomposed from ${parent.kind} "${parent.title}" (work stream ${i + 1}/${streams.length}: ${label}).\n\nParent description:\n${parent.description ?? '(none)'}`,
    priority: parent.priority ?? 'medium',
    order: i + 1,
  }));
}

/**
 * Parse extra suggestions out of an LLM assist response. The assist prompt
 * asks for one proposal per line as `- title | rationale`. Malformed lines
 * are ignored; the rule proposals always remain the baseline.
 */
export function parseAssistLines(text) {
  if (!text || typeof text !== 'string') return [];
  return text.split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('- '))
    .map(l => l.slice(2))
    .map(l => {
      const [title, rationale] = l.split('|').map(s => s?.trim());
      return title ? { title, rationale: rationale ?? '' } : null;
    })
    .filter(Boolean)
    .slice(0, 6);
}

export function buildAssistPrompt(parent, ruleProposals) {
  return [
    'You are decomposing a software work item into child backlog items.',
    `Parent ${parent.kind}: ${parent.title}`,
    parent.description ? `Description: ${parent.description}` : null,
    (parent.acceptance ?? []).length ? `Acceptance criteria:\n${parent.acceptance.map(a => `- ${a}`).join('\n')}` : null,
    'Already proposed work streams:',
    ...ruleProposals.map(p => `- ${p.title}`),
    'Suggest up to 4 additional child items that are missing. One per line, format:',
    '- <short title> | <why it is needed>',
    'Only output those lines. Do not repeat the already-proposed streams.',
  ].filter(Boolean).join('\n');
}

/**
 * Decompose a work item into persisted child work items.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} parentId
 * @param {{assist?: (prompt:string)=>Promise<string>, maxChildren?: number}} opts
 * @returns {{children: object[], mode: 'rules'|'rules+llm', skipped: boolean}}
 */
export async function decompose(db, parentId, { assist, maxChildren = 8 } = {}) {
  const parent = db.prepare('SELECT * FROM work_items WHERE id = ?').get(parentId);
  if (!parent) throw new Error(`work item not found: ${parentId}`);
  if (!CHILD_KIND[parent.kind]) return { children: [], mode: 'rules', skipped: true, reason: `kind "${parent.kind}" cannot be decomposed further` };

  const existing = db.prepare('SELECT id, title FROM work_items WHERE parent_id = ? AND deleted_at IS NULL').all(parentId);
  let acceptance = [];
  try { const parsed = JSON.parse(parent.acceptance_json ?? '[]'); if (Array.isArray(parsed)) acceptance = parsed; } catch { /* legacy rows may hold non-array metadata */ }
  const proposals = proposeChildren({
    kind: parent.kind,
    title: parent.title,
    description: parent.description,
    acceptance,
    priority: parent.priority,
  }, { maxChildren });

  let mode = 'rules';
  if (typeof assist === 'function') {
    try {
      const extra = parseAssistLines(await assist(buildAssistPrompt(parent, proposals)));
      for (const e of extra) {
        proposals.push({
          kind: CHILD_KIND[parent.kind],
          title: `${parent.title} — ${e.title}`,
          description: `LLM-assisted decomposition suggestion. Rationale: ${e.rationale || '(none given)'}`,
          priority: parent.priority ?? 'medium',
          order: proposals.length + 1,
        });
      }
      if (extra.length) mode = 'rules+llm';
    } catch {
      // Assist is advisory — the deterministic rule path stands on its own.
    }
  }

  const existingTitles = new Set(existing.map(r => r.title));
  const insert = db.prepare(`INSERT INTO work_items
    (id, project_id, parent_id, kind, title, description, priority, stage, classification)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'backlog', ?)`);
  const children = [];
  db.exec('BEGIN');
  try {
    for (const p of proposals) {
      if (existingTitles.has(p.title)) continue; // idempotent re-runs
      const id = randomUUID();
      insert.run(id, parent.project_id, parentId, p.kind, p.title, p.description, p.priority, parent.classification);
      children.push({ id, ...p, stage: 'backlog', parent_id: parentId, project_id: parent.project_id });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { children, mode, skipped: false };
}
