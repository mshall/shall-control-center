// Role-aware routing (WORKFORCE_EXTENSION_SPEC §4–§6): mandatory eligibility
// gates first, then configurable weighted scoring. Role preferences are soft
// recommendations — hard security/privacy/financial gates always win.
// Unknown benchmark/history data stays unknown: excluded from the weighted
// sum with weights renormalized, never invented.
import { gatherCandidates, displayTotal, taskCategoryForWorkItem, MODEL_TASK_CATEGORIES } from './index.js';
import { randomUUID } from 'node:crypto';

const LOCAL_ONLY_CLASSES = new Set(['confidential', 'highly_confidential', 'restricted']);
const CLASS_ORDER = ['public', 'internal', 'confidential', 'highly_confidential', 'restricted'];

// §6 default weights; modes rebalance them.
export const ROUTING_MODES = {
  automatic: { proficiency: .25, expertise: .15, success: .15, context: .10, cost: .15, speed: .10, resource: .05, reliability: .05 },
  balanced: { proficiency: .25, expertise: .15, success: .15, context: .10, cost: .15, speed: .10, resource: .05, reliability: .05 },
  max_quality: { proficiency: .50, expertise: .20, success: .15, context: .05, cost: .00, speed: .00, resource: .05, reliability: .05 },
  fast: { proficiency: .15, expertise: .10, success: .10, context: .05, cost: .05, speed: .45, resource: .05, reliability: .05 },
  cost: { proficiency: .15, expertise: .10, success: .10, context: .05, cost: .50, speed: .05, resource: .05, reliability: .00 },
  local_only: { proficiency: .30, expertise: .15, success: .15, context: .15, cost: .10, speed: .10, resource: .05, reliability: .00 },
};

function parseJson(t, f) { try { return JSON.parse(t ?? ''); } catch { return f; } }

/** Historical success per provider kind from real checkpoints (null = unknown). */
function historicalSuccess(db) {
  const rows = db.prepare(`
    SELECT p.kind, COUNT(*) total,
           SUM(CASE WHEN c.status = 'completed' THEN 1 ELSE 0 END) ok
    FROM checkpoints c JOIN providers p ON p.id = c.provider_id
    GROUP BY p.kind`).all();
  const map = {};
  for (const r of rows) map[r.kind] = r.total >= 3 ? Math.round((r.ok / r.total) * 100) / 100 : null; // <3 samples = unknown
  return map;
}

function classIndex(c) { const i = CLASS_ORDER.indexOf(c); return i === -1 ? 1 : i; }

/**
 * Route a work item for a specific engineering role.
 * Gates: classification ceiling (§135 + role max), local_only, unattended
 * eligibility, min benchmark. Scoring: §6 weights over available evidence.
 */
export function decideForRole(db, workItemId, roleSlug, opts = {}) {
  const item = db.prepare('SELECT * FROM work_items WHERE id = ?').get(workItemId);
  if (!item) throw new Error(`work item not found: ${workItemId}`);
  const taskCategory = opts.taskCategory ?? taskCategoryForWorkItem(item);
  if (!MODEL_TASK_CATEGORIES.includes(taskCategory)) throw new Error(`invalid model task category: ${taskCategory}`);
  const role = db.prepare('SELECT * FROM agent_roles WHERE slug = ? AND archived = 0').get(roleSlug);
  if (!role) throw new Error(`role not found: ${roleSlug}`);
  if (!role.enabled) throw new Error(`role is disabled: ${roleSlug}`);
  const prefRow = db.prepare('SELECT * FROM routing_prefs WHERE role_id = ?').get(role.id);
  const pref = prefRow ? { ...prefRow, alternatives: parseJson(prefRow.alternatives, []) } : { preferred: null, alternatives: [], local_only: 0, routing_mode: 'automatic', min_benchmark: null, max_cost_class: null, max_classification: null };

  const mode = opts.mode ?? pref.routing_mode ?? 'automatic';
  const weights = ROUTING_MODES[mode] ?? ROUTING_MODES.automatic;
  const rationale = [`role "${role.name}" (${roleSlug}) · mode "${mode}"`];
  const { localModels, providers, devices } = gatherCandidates(db, opts);
  const history = historicalSuccess(db);
  const champion = db.prepare('SELECT * FROM model_champions WHERE task_category = ?').get(taskCategory) ?? null;
  const championModel = champion ? localModels.find((m) => m.identifier === champion.model_identifier) ?? null : null;
  if (champion && !championModel) rationale.push(`model champion for "${taskCategory}" ("${champion.model_identifier}") is not currently live-eligible; using standard role scoring`);

  // --- Mandatory gates -----------------------------------------------------
  const localOnlyForced = LOCAL_ONLY_CLASSES.has(item.classification) || pref.local_only === 1 || mode === 'local_only';
  if (LOCAL_ONLY_CLASSES.has(item.classification)) rationale.push(`classification "${item.classification}" forbids external providers (§135)`);
  if (pref.local_only === 1) rationale.push(`role routing pref: local-only`);
  if (pref.max_classification && classIndex(item.classification) > classIndex(pref.max_classification)) {
    return { decision: 'waiting', capacity: {}, rationale: [...rationale, `item classification "${item.classification}" exceeds role ceiling "${pref.max_classification}" — role may not receive it`], alternatives: [], role: roleSlug, mode };
  }

  // --- Build scored candidate list ----------------------------------------
  const candidates = [];
  for (const m of localModels) {
    const score = displayTotal(m);
    if (pref.min_benchmark != null && (score == null || score < pref.min_benchmark)) {
      rationale.push(`local model "${m.identifier}" gated out: ${score == null ? 'benchmark unknown' : `score ${score}`} below role minimum ${pref.min_benchmark}`);
      continue;
    }
    candidates.push({
      type: 'local_model', key: `local:${m.identifier}`, kind: 'ollama-local', identifier: m.identifier, modelId: m.id,
      evidence: { proficiency: score == null ? null : score / 100, cost: 1, speed: 0.6, success: history['ollama-local'] ?? null },
      benchmarkScore: score,
      ...(championModel?.identifier === m.identifier ? { championBoost: 0.05, championForCategory: taskCategory } : {}),
    });
  }
  if (!localOnlyForced) {
    for (const p of providers.filter((p) => p.unattendedEligible)) {
      const isPreferred = pref.preferred === p.kind;
      const altIndex = pref.alternatives.indexOf(p.kind);
      const prefBoost = isPreferred ? 0.15 : altIndex === 0 ? 0.08 : altIndex > 0 ? 0.04 : 0;
      candidates.push({
        type: 'provider_cli', key: `cli:${p.kind}`, kind: p.kind,
        evidence: { proficiency: null, cost: 0.8, speed: 0.8, success: history[p.kind] ?? null },
        prefBoost, method: p.method,
      });
    }
  } else {
    for (const p of providers) rationale.push(`provider "${p.kind}" excluded: local-only routing in effect`);
  }

  if (!candidates.length) {
    rationale.push('no eligible capacity after mandatory gates — work waits for authorized execution capacity');
    return { decision: 'waiting', capacity: {}, rationale, alternatives: [], role: roleSlug, mode };
  }

  // --- Weighted scoring over known criteria only ---------------------------
  const scored = candidates.map((c) => {
    let total = 0, wsum = 0;
    const parts = {};
    for (const [k, w] of Object.entries(weights)) {
      const v = c.evidence[k];
      if (v == null || w === 0) continue; // unknown or zero-weight: excluded, renormalized
      total += v * w; wsum += w;
      parts[k] = Math.round(v * 100) / 100;
    }
    const base = wsum > 0 ? total / wsum : 0;
    const final = Math.min(1, base + (c.prefBoost ?? 0) + (c.championBoost ?? 0));
    return { ...c, score: Math.round(final * 1000) / 1000, scoreParts: parts, criteriaKnown: Object.keys(parts).length };
  }).sort((a, b) => b.score - a.score);

  const best = scored[0];
  const device = devices.find((d) => d.state === 'online') ?? null;
  rationale.push(`selected "${best.identifier ?? best.kind}" — weighted score ${best.score} over ${best.criteriaKnown} known criteria (${JSON.stringify(best.scoreParts)})${best.prefBoost ? ` · role preference boost +${best.prefBoost}` : ''}`);
  if (best.championForCategory) rationale.push(`model champion for "${best.championForCategory}" is live-eligible and passes role gates · champion preference boost +${best.championBoost}`);
  if (best.type === 'local_model' && best.benchmarkScore != null) rationale.push(`benchmark evidence: ${best.benchmarkScore.toFixed(1)}/100 (locally measured)`);
  const alternatives = scored.slice(1).map((s) => ({ type: s.type, kind: s.kind, identifier: s.identifier, score: s.score }));
  return {
    decision: best.type === 'local_model' ? 'route_local_model' : 'route_provider_cli',
    capacity: best.type === 'local_model'
      ? { type: 'local_model', identifier: best.identifier, modelId: best.modelId, deviceId: device?.id ?? null, score: best.benchmarkScore, ...(best.championForCategory ? { champion: true, championForCategory: best.championForCategory, championReviewId: champion.review_id ?? null } : {}) }
      : { type: 'provider_cli', kind: best.kind },
    rationale, alternatives, role: roleSlug, mode, weights,
  };
}

/** Decide for a role AND persist for audit. */
export function routeForRole(db, workItemId, roleSlug, opts = {}) {
  const d = decideForRole(db, workItemId, roleSlug, opts);
  const rid = `rd_${randomUUID().slice(0, 8)}`;
  db.prepare(`INSERT INTO routing_decisions (id, work_item_id, decision, capacity_json, rationale_json, alternatives_json)
              VALUES (?,?,?,?,?,?)`)
    .run(rid, workItemId, d.decision, JSON.stringify(d.capacity), JSON.stringify([`role: ${roleSlug}`, ...d.rationale]), JSON.stringify(d.alternatives));
  return { id: rid, workItemId, ...d };
}
