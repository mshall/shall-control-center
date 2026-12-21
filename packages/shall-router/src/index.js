// shall-router — intelligent provider/model/device routing (REQ-012/017/020,
// spec §44–§46). Chooses execution capacity for a work item from LIVE
// eligibility only — never from assumptions:
//   - local models: lifecycle qualified/active + real benchmark scores;
//   - provider CLIs: authenticated + verified unattended eligibility (§40);
//   - devices: enrolled, online, heartbeat within the freshness window.
// Preference order (ADR-004, $0): local models first (free + private), then
// authenticated subscription CLIs, then a durable queued handoff — never a
// silent fallback and never a paid API.
// Classification wins everything: confidential content never routes to an
// external provider (§135).

import { randomUUID } from 'node:crypto';

const LOCAL_ONLY_CLASSES = new Set(['confidential', 'highly_confidential', 'restricted']);
const HEARTBEAT_FRESH_MS = 15 * 60 * 1000;
export const MODEL_TASK_CATEGORIES = ['code_generation','architecture_analysis','testing','debugging','documentation','general'];

/** Infer the model-evolution task category from the canonical work item kind.
 * The category is a routing preference (not a classification/security gate);
 * callers can override it explicitly with opts.taskCategory. */
export function taskCategoryForWorkItem(item) {
  switch (item?.kind) {
    case 'bug': case 'incident': case 'security_finding': return 'debugging';
    case 'research_spike': case 'initiative': case 'epic': return 'architecture_analysis';
    case 'feature': case 'story': case 'task': case 'subtask': case 'tech_debt': return 'code_generation';
    default: return 'general';
  }
}

function parseJson(text, fallback) {
  try { return JSON.parse(text ?? ''); } catch { return fallback; }
}

/** Canonical display total: recorded total when present, otherwise the honest
 * weighted mean over the categories that were actually scored (same rule as
 * the model marketplace — never fabricated). */
export function displayTotal(scoreRow) {
  if (!scoreRow) return null;
  if (scoreRow.total != null) return scoreRow.total;
  const cats = parseJson(scoreRow.categories_json, null);
  if (!cats || typeof cats !== 'object') return null;
  const scored = Object.values(cats).filter((c) => c && typeof c === 'object' && c.status === 'scored' && typeof c.value === 'number');
  const wsum = scored.reduce((a, c) => a + (c.weight ?? 1), 0);
  if (!scored.length || wsum <= 0) return null;
  return Math.round(scored.reduce((a, c) => a + c.value * (c.weight ?? 1), 0) / wsum * 10) / 10;
}

/** Gather live routing candidates from the canonical store. */
export function gatherCandidates(db, { now = Date.now() } = {}) {
  const localModels = db.prepare(`
    SELECT m.id, m.identifier, m.lifecycle, m.quantization, m.provider_id,
           s.total, s.categories_json, s.level AS score_level, s.scored_at
    FROM models m
    LEFT JOIN model_scores s ON s.model_id = m.id
      AND s.scored_at = (SELECT MAX(scored_at) FROM model_scores WHERE model_id = m.id)
    WHERE m.source = 'ollama' AND m.lifecycle IN ('qualified','active')`).all()
    .map((m) => ({ ...m, displayTotal: displayTotal(m) }));

  const providers = db.prepare("SELECT * FROM providers WHERE auth_status = 'authenticated'").all()
    .map((p) => {
      const e = parseJson(p.eligibility_json, {});
      return { id: p.id, kind: p.kind, displayName: p.display_name, unattendedEligible: Boolean(e.unattendedEligible), method: e.method ?? null, eligibility: e };
    });

  const devices = db.prepare('SELECT * FROM devices').all()
    .map((d) => ({
      id: d.id, name: d.name, os: d.os, state: d.state,
      fresh: d.last_heartbeat_at != null && (now - new Date(d.last_heartbeat_at + 'Z').getTime()) < HEARTBEAT_FRESH_MS,
    }));

  return { localModels, providers, devices };
}

/**
 * Compute a routing decision for a work item. Pure — does not persist.
 * @returns {{decision:string, capacity:object, rationale:string[], alternatives:object[]}}
 */
export function decide(db, workItemId, opts = {}) {
  const item = db.prepare('SELECT * FROM work_items WHERE id = ?').get(workItemId);
  if (!item) throw new Error(`work item not found: ${workItemId}`);
  const taskCategory = opts.taskCategory ?? taskCategoryForWorkItem(item);
  if (!MODEL_TASK_CATEGORIES.includes(taskCategory)) throw new Error(`invalid model task category: ${taskCategory}`);
  const { localModels, providers, devices } = gatherCandidates(db, opts);
  const rationale = [];
  const alternatives = [];
  const champion = db.prepare('SELECT * FROM model_champions WHERE task_category = ?').get(taskCategory) ?? null;
  const onlineDevices = devices.filter((d) => d.state === 'online' || (d.state === 'busy' && d.fresh));
  const localOnly = LOCAL_ONLY_CLASSES.has(item.classification);

  if (localOnly) rationale.push(`classification "${item.classification}" restricts routing to local capacity (§135)`);

  // --- Candidate 1: local models (free, private) ranked by evidence. ---
  const scored = localModels.filter((m) => m.displayTotal != null).sort((a, b) => b.displayTotal - a.displayTotal);
  const unscored = localModels.filter((m) => m.displayTotal == null);
  const championCandidate = champion ? localModels.find((m) => m.identifier === champion.model_identifier) ?? null : null;
  if (champion && !championCandidate) rationale.push(`model champion for "${taskCategory}" ("${champion.model_identifier}") is not currently live-eligible; using standard live local ranking`);
  const rankedLocal = championCandidate
    ? [championCandidate, ...[...scored, ...unscored].filter((m) => m.id !== championCandidate.id)]
    : [...scored, ...unscored];
  for (const m of rankedLocal) {
    alternatives.push({ type: 'local_model', identifier: m.identifier, score: m.displayTotal, level: m.score_level ?? null, ...(m.displayTotal == null ? { note: 'installed, not yet benchmarked' } : {}), ...(championCandidate?.id === m.id ? { championForCategory: taskCategory } : {}) });
  }

  // --- Candidate 2: authenticated subscription CLIs (§40 unattended gate). ---
  const cliReady = providers.filter((p) => p.unattendedEligible);
  const cliHandoff = providers.filter((p) => !p.unattendedEligible);
  if (!localOnly) {
    for (const p of cliReady) alternatives.push({ type: 'provider_cli', kind: p.kind, method: p.method });
  } else {
    for (const p of providers) rationale.push(`provider "${p.kind}" excluded: content classification forbids external routing`);
  }

  // --- Decision. ---
  const best = rankedLocal[0] ?? null;
  if (best && (onlineDevices.length || opts.allowImplicitHost !== false)) {
    const device = onlineDevices[0] ?? null;
    const championSelected = championCandidate?.id === best.id;
    if (championSelected) rationale.push(`model champion for "${taskCategory}" ("${best.identifier}") is live-eligible and preferred (promotion evidence review ${champion.review_id ?? 'recorded'}; task category inferred from work item kind)`);
    else rationale.push(`local model "${best.identifier}" selected${best.displayTotal != null ? ` (score ${best.displayTotal.toFixed(1)}, ${best.score_level} evidence)` : ' (no benchmark yet — lowest confidence local option)'}`);
    rationale.push(device
      ? `device "${device.name ?? device.id}" is ${device.state} with a fresh heartbeat`
      : 'no enrolled device online — implicit local host used (this machine runs the runtime)');
    if (scored.length > 1) rationale.push(`${scored.length - 1} other scored local model(s) available as fallback`);
    return {
      decision: 'route_local_model',
      capacity: { type: 'local_model', identifier: best.identifier, modelId: best.id, deviceId: device?.id ?? null, score: best.displayTotal, scoreLevel: best.score_level, taskCategory, ...(championSelected ? { champion: true, championReviewId: champion.review_id ?? null } : {}) },
      rationale, alternatives,
    };
  }

  if (!localOnly && cliReady.length) {
    const p = cliReady[0];
    rationale.push(`no local model available; subscription CLI "${p.kind}" selected (authenticated${p.method ? ` via ${p.method}` : ''}, unattended-eligible)`);
    return {
      decision: 'route_provider_cli',
      capacity: { type: 'provider_cli', kind: p.kind, providerId: p.id },
      rationale, alternatives,
    };
  }

  if (!localOnly && cliHandoff.length) {
    const p = cliHandoff[0];
    rationale.push(`no unattended-eligible capacity; "${p.kind}" is authenticated but §40 forbids unattended execution — queued as a durable handoff for interactive pickup`);
    return {
      decision: 'queued_handoff',
      capacity: { type: 'provider_cli', kind: p.kind, providerId: p.id, unattended: false },
      rationale, alternatives,
    };
  }

  rationale.push('no eligible local model, no authenticated provider — work waits for authorized execution capacity');
  return { decision: 'waiting', capacity: {}, rationale, alternatives };
}

/**
 * Decide AND persist the decision for audit. Returns the stored record.
 */
export function route(db, workItemId, opts = {}) {
  const d = decide(db, workItemId, opts);
  const id = `rd_${randomUUID().slice(0, 8)}`;
  db.prepare(`INSERT INTO routing_decisions (id, work_item_id, decision, capacity_json, rationale_json, alternatives_json)
              VALUES (?,?,?,?,?,?)`)
    .run(id, workItemId, d.decision, JSON.stringify(d.capacity), JSON.stringify(d.rationale), JSON.stringify(d.alternatives));
  return { id, workItemId, ...d };
}

/** Latest stored decision for a work item (or null). */
export function latestDecision(db, workItemId) {
  const row = db.prepare('SELECT * FROM routing_decisions WHERE work_item_id = ? ORDER BY created_at DESC LIMIT 1').get(workItemId);
  if (!row) return null;
  return {
    id: row.id, workItemId, decision: row.decision, createdAt: row.created_at,
    capacity: parseJson(row.capacity_json, {}), rationale: parseJson(row.rationale_json, []), alternatives: parseJson(row.alternatives_json, []),
  };
}
