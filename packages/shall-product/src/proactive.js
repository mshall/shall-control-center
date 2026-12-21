// Proactive Intelligence — deduplicated findings from canonical records.
// Detection is explicit (scan or scheduled trigger); response policy is stored
// metadata and automatic remediation is never implied unless implemented.
import { randomUUID } from 'node:crypto';

const nowIso = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };
const POLICIES = ['observe','notify','recommend','create_backlog','auto_remediate','remediate_and_verify'];
const DELIVERABLE_POLICIES = Object.freeze(['notify', 'recommend', 'create_backlog']);
const POLICY_CHANNEL = Object.freeze({ notify: 'notification', recommend: 'notification', create_backlog: 'action' });
const NOTIFICATION_SEVERITY = Object.freeze({ critical: 'critical', high: 'warning', medium: 'info', low: 'info' });
const POLICY_RUN_ACTION = 'proactive.policy_run';
const POLICY_DELIVERY_ACTION = 'proactive.policy_delivery';
const MAX_EXAMINED_FINDINGS = 500;
export const DEFAULT_POLICY_LIMITS = Object.freeze({ maxDeliveries: 10, minSeverity: 'low', maxAgeDays: null });
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const inTransaction = (db, fn) => {
  if (typeof db.isTransaction === 'boolean' && db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
};

export class ProactiveService {
  constructor(db) { this.db = db; }
  #view(row) {
    const action = row.action_item_id ? this.db.prepare('SELECT id,title,status,resolution_json,resolved_at,resolved_by FROM action_items WHERE id = ?').get(row.action_item_id) : null;
    return {
      id: row.id, fingerprint: row.fingerprint, projectId: row.project_id ?? null, category: row.category,
      severity: row.severity, title: row.title, summary: row.summary ?? null, evidence: parse(row.evidence_json, []),
      confidence: row.confidence, businessImpact: row.business_impact ?? null, technicalImpact: row.technical_impact ?? null,
      recommendedResponse: row.recommended_response ?? null, responsePolicy: row.response_policy, status: row.status,
      relatedRef: row.related_ref ?? null, owner: row.owner ?? null, firstDetectedAt: row.first_detected_at,
      lastSeenAt: row.last_seen_at, snoozedUntil: row.snoozed_until ?? null, resolvedAt: row.resolved_at ?? null,
      resolutionEvidence: row.resolution_evidence ?? null, actionItemId: row.action_item_id ?? null,
      actionItem: action ? { id: action.id, title: action.title, status: action.status, resolution: parse(action.resolution_json, null), resolvedAt: action.resolved_at ?? null, resolvedBy: action.resolved_by ?? null } : null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  #upsert(candidate, at) {
    const existing = this.db.prepare('SELECT * FROM proactive_findings WHERE fingerprint = ?').get(candidate.fingerprint);
    if (!existing) {
      const id = `pf_${randomUUID().slice(0, 12)}`;
      this.db.prepare(`INSERT INTO proactive_findings
        (id,fingerprint,project_id,category,severity,title,summary,evidence_json,confidence,business_impact,technical_impact,recommended_response,response_policy,status,related_ref,owner,first_detected_at,last_seen_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?,?,?,?,?,?)`).run(
        id, candidate.fingerprint, candidate.projectId ?? null, candidate.category, candidate.severity, candidate.title,
        candidate.summary ?? null, JSON.stringify(candidate.evidence ?? []), candidate.confidence ?? 0.95,
        candidate.businessImpact ?? null, candidate.technicalImpact ?? null, candidate.recommendedResponse ?? null,
        candidate.responsePolicy ?? 'notify', candidate.relatedRef ?? null, candidate.owner ?? null, at, at, at, at,
      );
      return { id, created: true };
    }
    const reopen = existing.status === 'resolved' && existing.response_policy !== 'observe';
    this.db.prepare(`UPDATE proactive_findings SET project_id=?, category=?, severity=?, title=?, summary=?, evidence_json=?, confidence=?,
      business_impact=?, technical_impact=?, recommended_response=?, last_seen_at=?, updated_at=?,
      status=CASE WHEN ? THEN 'open' ELSE status END,
      resolved_at=CASE WHEN ? THEN NULL ELSE resolved_at END,
      resolution_evidence=CASE WHEN ? THEN NULL ELSE resolution_evidence END
      WHERE id=?`).run(
      candidate.projectId ?? null, candidate.category, candidate.severity, candidate.title, candidate.summary ?? null,
      JSON.stringify(candidate.evidence ?? []), candidate.confidence ?? 0.95, candidate.businessImpact ?? null,
      candidate.technicalImpact ?? null, candidate.recommendedResponse ?? null, at, at, reopen ? 1 : 0, reopen ? 1 : 0, reopen ? 1 : 0, existing.id,
    );
    return { id: existing.id, created: false };
  }
  scan({ projectId = null } = {}) {
    if (projectId && !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const at = nowIso();
    const candidates = [];
    const add = (c) => { if (!candidates.some((x) => x.fingerprint === c.fingerprint)) candidates.push(c); };
    const scope = projectId ? ' AND p.project_id = ?' : '';
    const args = projectId ? [projectId] : [];

    for (const p of this.db.prepare(`SELECT p.* FROM prompt_runs p WHERE p.status IN ('failed','blocked')${scope}`).all(...args)) {
      add({
        fingerprint: `prompt-unhealthy:${p.id}`, projectId: p.project_id, category: 'execution_blocked',
        severity: ['critical','high'].includes(p.priority) ? 'high' : 'medium', title: `Prompt ${p.status}: ${p.title?.trim() || p.prompt_text.trim().slice(0, 80)}`,
        summary: p.error || `Prompt is ${p.status} with no error detail.`,
        evidence: [{ type: 'prompt_run', id: p.id, status: p.status, error: p.error ?? null, updatedAt: p.updated_at ?? p.created_at }],
        technicalImpact: 'Execution is not progressing; downstream work may be waiting.', businessImpact: 'Requested outcome is delayed.',
        recommendedResponse: 'Inspect the prompt in Progress, then retry, reassign or add an owner decision.', relatedRef: p.id,
      });
    }
    for (const r of this.db.prepare(`SELECT p.id, p.project_id, p.title, p.prompt_text, COUNT(c.id) total,
        SUM(CASE WHEN c.status = 'verified' THEN 1 ELSE 0 END) verified
      FROM prompt_runs p JOIN acceptance_criteria c ON c.prompt_id = p.id AND c.scope_state <> 'removed'
      WHERE p.status = 'completed'${scope} GROUP BY p.id HAVING total > 0 AND verified < total`).all(...args)) {
      add({
        fingerprint: `unverified-completion:${r.id}`, projectId: r.project_id, category: 'unverified_completion', severity: 'high',
        title: `Completion lacks verified criteria: ${r.title?.trim() || r.prompt_text.trim().slice(0, 80)}`,
        summary: `${r.verified} of ${r.total} current acceptance criteria are verified; the prompt is marked completed.`,
        evidence: [{ type: 'acceptance_criteria', promptId: r.id, total: r.total, verified: r.verified }],
        technicalImpact: 'A completed prompt is not fully verified.', businessImpact: 'Owner may rely on an unverified outcome.',
        recommendedResponse: 'Verify the remaining criteria with evidence or reopen the prompt.', relatedRef: r.id,
      });
    }
    for (const r of this.db.prepare(`SELECT r.*, p.title prompt_title, p.prompt_text, p.status prompt_status
      FROM prompt_requirements r JOIN prompt_runs p ON p.id = r.prompt_id
      WHERE p.status = 'completed' AND r.status NOT IN ('verified','superseded')${projectId ? ' AND p.project_id = ?' : ''}`).all(...args)) {
      const tests = parse(r.tests_json, []);
      add({
        fingerprint: `requirement-unverified:${r.id}`, projectId: r.project_id, category: tests.length ? 'unverified_requirement' : 'missing_tests',
        severity: tests.length ? 'medium' : 'high', title: `${tests.length ? 'Unverified requirement' : 'Requirement has no tests'}: ${r.requirement_key}`,
        summary: `${r.wording} — status ${r.status}, tests ${tests.length}.`,
        evidence: [{ type: 'prompt_requirement', id: r.id, promptId: r.prompt_id, key: r.requirement_key, status: r.status, tests }],
        technicalImpact: 'No independent evidence covers this part of the original instruction.', businessImpact: 'Delivered scope may be incomplete.',
        recommendedResponse: 'Add test evidence and independent verification, or mark the requirement blocked/superseded.', relatedRef: r.id,
      });
    }
    for (const f of this.db.prepare(`SELECT f.*, r.project_id, r.title run_title FROM verification_findings f JOIN verification_runs r ON r.id = f.run_id
      WHERE f.status IN ('open','fixed') AND r.status <> 'cancelled'${projectId ? ' AND r.project_id = ?' : ''}`).all(...args)) {
      add({
        fingerprint: `verification-finding:${f.id}`, projectId: f.project_id, category: 'verification_finding_open',
        severity: f.severity, title: `Verification ${f.status === 'fixed' ? 'awaits independent verification' : 'finding open'}: ${f.title}`,
        summary: f.detail || f.reproducible_evidence, evidence: [{ type: 'verification_finding', id: f.id, runId: f.run_id, status: f.status, evidence: f.reproducible_evidence }],
        technicalImpact: 'A recorded defect or unverified fix remains in the quality gate.', businessImpact: 'Readiness remains blocked.',
        recommendedResponse: f.status === 'fixed' ? 'Independently verify the corrective result.' : 'Fix the finding and record verification evidence.', relatedRef: f.run_id,
      });
    }
    for (const o of this.db.prepare(`SELECT * FROM objectives WHERE status = 'active' AND deadline IS NOT NULL AND deadline < ?${projectId ? ' AND project_id = ?' : ''}`).all(at, ...args)) {
      add({
        fingerprint: `objective-overdue:${o.id}`, projectId: o.project_id, category: 'objective_overdue', severity: 'high',
        title: `Objective past deadline: ${o.title}`, summary: `Deadline ${o.deadline}; objective is still active.`,
        evidence: [{ type: 'objective', id: o.id, deadline: o.deadline, status: o.status }],
        technicalImpact: 'Strategic outcome is not verified complete.', businessImpact: 'Committed objective date has passed.',
        recommendedResponse: 'Review remaining milestones, approved scope or a new deadline.', relatedRef: o.id,
      });
    }
    try {
      const latest = this.db.prepare("SELECT MAX(ts) latest FROM backups WHERE status = 'completed'").get();
      const latestMs = latest?.latest ? Date.parse(latest.latest) : 0;
      const stale = !latestMs || (Date.now() - latestMs > 7 * 24 * 60 * 60 * 1000);
      if (stale) add({
        fingerprint: 'backup-stale', projectId: null, category: 'backup_stale', severity: 'medium',
        title: 'No recent completed backup recorded', summary: latest?.latest ? `Latest recorded backup ${latest.latest} is older than 7 days.` : 'No completed backup is recorded in this store.',
        evidence: [{ type: 'backup', latestCompleted: latest?.latest ?? null }],
        technicalImpact: 'Recovery point objective cannot be demonstrated from this store.', businessImpact: 'Recent work may not be recoverable.',
        recommendedResponse: 'Run an encrypted backup and verify recovery evidence.', relatedRef: null,
      });
    } catch { /* backups table availability is optional for isolated fixtures */ }

    const fingerprints = new Set(candidates.map((c) => c.fingerprint));
    let created = 0, updated = 0, resolved = 0;
    for (const c of candidates) {
      const r = this.#upsert(c, at);
      if (r.created) created++; else updated++;
    }
    const existing = projectId
      ? this.db.prepare("SELECT id, fingerprint, action_item_id FROM proactive_findings WHERE project_id = ? AND status IN ('open','acknowledged','snoozed')").all(projectId)
      : this.db.prepare("SELECT id, fingerprint, action_item_id FROM proactive_findings WHERE status IN ('open','acknowledged','snoozed')").all();
    for (const row of existing) {
      if ((!projectId || true) && !fingerprints.has(row.fingerprint)) {
        if (projectId && candidates.some((c) => c.fingerprint === row.fingerprint)) continue;
        const changed = this.db.prepare("UPDATE proactive_findings SET status='resolved', resolved_at=?, resolution_evidence=?, updated_at=? WHERE id=? AND status IN ('open','acknowledged','snoozed')")
          .run(at, `Condition no longer detected by proactive scan at ${at}`, at, row.id).changes;
        if (changed) { resolved++; if (row.action_item_id) { const note = 'Finding condition no longer detected by proactive scan'; this.db.prepare("UPDATE action_items SET status='resolved', resolution_json=?, resolved_at=?, resolved_by=? WHERE id=? AND status='open'").run(JSON.stringify({ value: { decision: 'resolved', by: 'proactive_scan', note }, note }), at, 'proactive_scan', row.action_item_id); } }
      }
    }
    return { scannedAt: at, projectId, candidates: candidates.length, created, updated, resolved };
  }
  list({ projectId = null, status = 'open', severity = null, category = null } = {}) {
    let sql = 'SELECT * FROM proactive_findings WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status && status !== 'all') { sql += ' AND status = ?'; args.push(status); }
    if (severity) { sql += ' AND severity = ?'; args.push(severity); }
    if (category) { sql += ' AND category = ?'; args.push(category); }
    sql += ' ORDER BY CASE severity WHEN \'critical\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 ELSE 3 END, last_seen_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  summary({ projectId = null } = {}) {
    const rows = this.list({ projectId, status: 'all' });
    const byStatus = {}; const bySeverity = {}; const byCategory = {};
    for (const r of rows) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      if (['open','acknowledged','snoozed'].includes(r.status)) {
        bySeverity[r.severity] = (bySeverity[r.severity] ?? 0) + 1;
        byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
      }
    }
    return { total: rows.length, active: rows.filter((r) => ['open','acknowledged','snoozed'].includes(r.status)).length, byStatus, bySeverity, byCategory };
  }
  get(id) { const row = this.db.prepare('SELECT * FROM proactive_findings WHERE id = ?').get(id); return row ? this.#view(row) : null; }
  act(id, { action, until, evidence } = {}) {
    const row = this.db.prepare('SELECT * FROM proactive_findings WHERE id = ?').get(id);
    if (!row) throw new Error('finding not found');
    const at = nowIso();
    if (action === 'dismiss') this.db.prepare("UPDATE proactive_findings SET status='dismissed', updated_at=? WHERE id=?").run(at, id);
    else if (action === 'acknowledge') this.db.prepare("UPDATE proactive_findings SET status='acknowledged', updated_at=? WHERE id=?").run(at, id);
    else if (action === 'reopen') this.db.prepare("UPDATE proactive_findings SET status='open', resolved_at=NULL, resolution_evidence=NULL, snoozed_until=NULL, updated_at=? WHERE id=?").run(at, id);
    else if (action === 'snooze') {
      const when = Date.parse(until ?? '');
      if (!Number.isFinite(when) || when <= Date.now() || when > Date.now() + 90 * 24 * 60 * 60 * 1000) throw new Error('snooze until must be a future ISO time within 90 days');
      this.db.prepare("UPDATE proactive_findings SET status='snoozed', snoozed_until=?, updated_at=? WHERE id=?").run(new Date(when).toISOString(), at, id);
    } else if (action === 'resolve') {
      const ev = text(evidence, 'resolution evidence', 4000, true);
      this.db.prepare("UPDATE proactive_findings SET status='resolved', resolved_at=?, resolution_evidence=?, updated_at=? WHERE id=?").run(at, ev, at, id);
    } else throw new Error('action must be dismiss, acknowledge, reopen, snooze or resolve');
    return this.get(id);
  }
  linkFindingAction(id, actionItemId) {
    const row = this.db.prepare('SELECT * FROM proactive_findings WHERE id = ?').get(id); if (!row) throw new Error('finding not found');
    if (row.action_item_id) throw new Error('finding is already linked to an action item');
    if (!['open','acknowledged','snoozed'].includes(row.status)) throw new Error('only active findings can be converted to an action item');
    this.db.prepare('UPDATE proactive_findings SET action_item_id=?, updated_at=? WHERE id=?').run(text(actionItemId, 'actionItemId', 160, true), nowIso(), id);
    return this.get(id);
  }
  setPolicy(id, policy) {
    if (!this.db.prepare('SELECT id FROM proactive_findings WHERE id = ?').get(id)) throw new Error('finding not found');
    if (!POLICIES.includes(policy)) throw new Error(`policy must be one of ${POLICIES.join(', ')}`);
    this.db.prepare('UPDATE proactive_findings SET response_policy=?, updated_at=? WHERE id=?').run(policy, nowIso(), id);
    return this.get(id);
  }
}

// Policy-driven delivery — owner-authorized, bounded, audited, in-app only.
// A stored response_policy never delivers on its own: an owner must invoke
// runOnce with an explicit authorizedPolicies allowlist and (optionally)
// limits. Only an in-app notification or an Action Required review item is
// produced. No prompt, work item, code change or remediation is ever executed:
// auto_remediate / remediate_and_verify are refused as not implemented.
// Audit lives in the existing audit_events table (`proactive.policy_run` for
// each run, `proactive.policy_delivery` for each delivery/failure) so this
// increment needs no migration. A successful delivery uses the deterministic
// audit id `pdel_<channel>_<findingId>`, which is also the idempotency key.
export class ProactivePolicyRunner {
  constructor({ service, db = null, now = () => new Date() } = {}) {
    if (!service || typeof service.get !== 'function' || typeof service.linkFindingAction !== 'function') throw new Error('ProactivePolicyRunner requires a proactive service');
    this.service = service; this.db = db || service.db;
    if (!this.db) throw new Error('ProactivePolicyRunner requires a database handle');
    this.now = now;
  }
  #limits(limits) {
    if (limits == null) limits = {};
    if (typeof limits !== 'object' || Array.isArray(limits)) throw new Error('limits must be an object');
    for (const key of Object.keys(limits)) if (!['maxDeliveries', 'minSeverity', 'maxAgeDays'].includes(key)) throw new Error(`unknown limit: ${key}`);
    const maxDeliveries = limits.maxDeliveries === undefined ? DEFAULT_POLICY_LIMITS.maxDeliveries : limits.maxDeliveries;
    if (!Number.isInteger(maxDeliveries) || maxDeliveries < 0 || maxDeliveries > 100) throw new Error('limits.maxDeliveries must be an integer between 0 and 100');
    const minSeverity = limits.minSeverity === undefined ? DEFAULT_POLICY_LIMITS.minSeverity : limits.minSeverity;
    if (typeof minSeverity !== 'string' || !(minSeverity in SEVERITY_ORDER)) throw new Error('limits.minSeverity must be one of critical, high, medium, low');
    const maxAgeDays = limits.maxAgeDays === undefined ? DEFAULT_POLICY_LIMITS.maxAgeDays : limits.maxAgeDays;
    if (maxAgeDays !== null && (!Number.isInteger(maxAgeDays) || maxAgeDays < 1 || maxAgeDays > 365)) throw new Error('limits.maxAgeDays must be an integer between 1 and 365 or null');
    return { maxDeliveries, minSeverity, maxAgeDays };
  }
  #authorized(authorizedPolicies) {
    if (!Array.isArray(authorizedPolicies)) throw new Error('authorizedPolicies must be an array of owner-authorized policies');
    const out = [];
    for (const policy of authorizedPolicies) {
      if (policy === 'auto_remediate' || policy === 'remediate_and_verify') throw new Error(`policy ${policy} is not implemented: automatic remediation is refused`);
      if (!DELIVERABLE_POLICIES.includes(policy)) throw new Error(`authorizedPolicies entries must be one of ${DELIVERABLE_POLICIES.join(', ')}`);
      if (!out.includes(policy)) out.push(policy);
    }
    return out;
  }
  #findingIds(findingIds) {
    if (!Array.isArray(findingIds)) throw new Error('findingIds must be an array of finding ids');
    const ids = [];
    for (const raw of findingIds) {
      if (typeof raw !== 'string' || !raw.trim() || raw.length > 160) throw new Error('findingIds entries must be non-empty text of at most 160 characters');
      const id = raw.trim();
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  #candidates({ projectId, findingIds }) {
    if (findingIds !== undefined) return findingIds.map((id) => this.db.prepare('SELECT * FROM proactive_findings WHERE id = ?').get(id) ?? { __missingId: id });
    let sql = "SELECT * FROM proactive_findings WHERE status IN ('open','acknowledged','snoozed')";
    const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    sql += " ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, last_seen_at DESC, id ASC LIMIT ?";
    args.push(MAX_EXAMINED_FINDINGS);
    return this.db.prepare(sql).all(...args);
  }
  #gate(row, { projectId, authorized, limits, atMs }) {
    if (row.__missingId) return { outcome: 'skipped', reasonCode: 'not_found', reason: `Finding ${row.__missingId} does not exist.` };
    if (projectId && row.project_id !== projectId) return { outcome: 'skipped', reasonCode: 'outside_project', reason: 'Finding is not in the explicitly requested project.' };
    if (!['open', 'acknowledged', 'snoozed'].includes(row.status)) return { outcome: 'skipped', reasonCode: 'inactive_status', reason: `Finding status is ${row.status}; only active findings are eligible.` };
    if (row.status === 'snoozed' && row.snoozed_until && Date.parse(row.snoozed_until) > atMs) return { outcome: 'skipped', reasonCode: 'snoozed_until_due', reason: `Finding is snoozed until ${row.snoozed_until}.` };
    const policy = row.response_policy;
    if (policy === 'observe') return { outcome: 'skipped', reasonCode: 'policy_observe', reason: 'Policy observe never delivers.' };
    if (policy === 'auto_remediate' || policy === 'remediate_and_verify') return { outcome: 'skipped', reasonCode: 'auto_remediation_not_implemented', reason: 'Automatic remediation is not implemented and was not performed; owner review is required.' };
    if (!DELIVERABLE_POLICIES.includes(policy)) return { outcome: 'skipped', reasonCode: 'unsupported_policy', reason: `Policy ${policy} is not supported for delivery.` };
    if (!authorized.includes(policy)) return { outcome: 'skipped', reasonCode: 'policy_not_authorized', reason: `Owner did not authorize policy ${policy} for this run.` };
    if (SEVERITY_ORDER[row.severity] > SEVERITY_ORDER[limits.minSeverity]) return { outcome: 'skipped', reasonCode: 'below_min_severity', reason: `Severity ${row.severity} is below the minimum ${limits.minSeverity}.` };
    if (limits.maxAgeDays !== null) {
      const lastSeen = Date.parse(row.last_seen_at);
      if (!Number.isFinite(lastSeen) || atMs - lastSeen > limits.maxAgeDays * 86400000) return { outcome: 'skipped', reasonCode: 'stale_last_seen', reason: `Finding was not seen within the last ${limits.maxAgeDays} day(s).` };
    }
    if (!row.project_id) return { outcome: 'skipped', reasonCode: 'project_scope_required', reason: 'Delivery requires a project-scoped finding so the notification or action can be attributed.' };
    const channel = POLICY_CHANNEL[policy];
    if (this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(`pdel_${channel}_${row.id}`)) return { outcome: 'skipped', reasonCode: 'already_delivered', reason: `A ${channel} delivery for this finding already exists; deduplicated.` };
    if (channel === 'action' && row.action_item_id) return { outcome: 'skipped', reasonCode: 'already_linked_action', reason: `Finding is already linked to action item ${row.action_item_id}.` };
    return { outcome: 'eligible', channel };
  }
  #evidenceSummary(evidence, max = 1200) {
    const joined = (Array.isArray(evidence) ? evidence : []).map((item) => JSON.stringify(item)).join('; ');
    return joined.length > max ? `${joined.slice(0, max - 1)}…` : joined;
  }
  #notificationBody(finding, policy) {
    const lines = [
      `Owner policy '${policy}' matched proactive finding ${finding.id} (${finding.category}, ${finding.severity}).`,
      finding.summary ? `Summary: ${finding.summary}` : null,
      policy === 'recommend' && finding.recommendedResponse ? `Recommended response: ${finding.recommendedResponse}` : null,
      `Evidence: ${this.#evidenceSummary(finding.evidence) || 'none recorded'}`,
      'No automatic remediation was performed; review the finding to decide the response.',
    ];
    return lines.filter(Boolean).join('\n').slice(0, 2000);
  }
  #actionDetail(finding, policy) {
    const evidence = (Array.isArray(finding.evidence) ? finding.evidence : []).map((item) => JSON.stringify(item)).join('\n').slice(0, 2000);
    return [
      `Proactive finding: ${finding.title}`,
      `Severity: ${finding.severity}`,
      `Category: ${finding.category}`,
      `Policy: ${policy} (owner-authorized Action Required conversion)`,
      `Technical impact: ${finding.technicalImpact || '—'}`,
      `Business impact: ${finding.businessImpact || '—'}`,
      `Recommended response: ${finding.recommendedResponse || '—'}`,
      'Evidence:',
      evidence || '—',
      'No automatic remediation, backlog work item, queued prompt or code change was performed.',
    ].join('\n').slice(0, 4000);
  }
  #deliver(run, row, policy, channel, at) {
    const finding = this.service.get(row.id);
    if (!finding) return { outcome: 'skipped', reasonCode: 'not_found', reason: `Finding ${row.id} no longer exists.`, notificationId: null, actionItemId: null, error: null };
    const evidence = Array.isArray(finding.evidence) ? finding.evidence : [];
    const deliveryKey = `pdel_${channel}_${row.id}`;
    const reason = channel === 'notification'
      ? `Owner-authorized '${policy}' policy: in-app notification delivered; no automatic remediation performed.`
      : `Owner-authorized '${policy}' policy: Action Required review item created; no automatic remediation or backlog work item performed.`;
    try {
      const created = inTransaction(this.db, () => {
        if (this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(deliveryKey)) return { duplicate: true };
        let notificationId = null; let actionItemId = null;
        if (channel === 'notification') {
          notificationId = `nt_pr_${randomUUID().slice(0, 12)}`;
          this.db.prepare('INSERT INTO notifications (id,type,severity,title,body,ref_id,created_at) VALUES (?,?,?,?,?,?,?)')
            .run(notificationId, 'proactive_finding', NOTIFICATION_SEVERITY[row.severity] ?? 'info', `Proactive finding: ${finding.title}`.slice(0, 240), this.#notificationBody(finding, policy), row.project_id, at);
        } else {
          actionItemId = `act_${randomUUID().slice(0, 12)}`;
          this.db.prepare('INSERT INTO action_items (id,project_id,prompt_id,title,kind,detail,requested_by,options_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
            .run(actionItemId, row.project_id, null, `Review proactive finding: ${finding.title}`.slice(0, 240), 'review', this.#actionDetail(finding, policy), 'proactive_policy', JSON.stringify(['investigate', 'acknowledge', 'dismiss']), at);
          this.service.linkFindingAction(row.id, actionItemId);
        }
        this.db.prepare('INSERT INTO audit_events (id,ts,project_id,action,payload_json) VALUES (?,?,?,?,?)').run(deliveryKey, at, row.project_id, POLICY_DELIVERY_ACTION, JSON.stringify({
          runId: run.runId, findingId: row.id, fingerprint: row.fingerprint, projectId: row.project_id, category: row.category, severity: row.severity, title: row.title,
          policy, channel, outcome: 'delivered', reasonCode: 'policy_delivery', reason, evidence, notificationId, actionItemId, actor: run.actor,
          findingStatusBefore: row.status, findingStatusAfter: row.status, deliveredAt: at,
        }));
        return { duplicate: false, notificationId, actionItemId };
      });
      if (created.duplicate) return { outcome: 'skipped', reasonCode: 'already_delivered', reason: `A ${channel} delivery for this finding already exists; deduplicated.`, notificationId: null, actionItemId: null, error: null };
      return { outcome: 'delivered', reasonCode: 'policy_delivery', reason, notificationId: created.notificationId, actionItemId: created.actionItemId, error: null };
    } catch (error) {
      const message = String(error?.message ?? error ?? 'delivery failed').slice(0, 500);
      const failedKey = `pfail_${randomUUID().slice(0, 12)}`;
      try {
        this.db.prepare('INSERT INTO audit_events (id,ts,project_id,action,payload_json) VALUES (?,?,?,?,?)').run(failedKey, at, row.project_id, POLICY_DELIVERY_ACTION, JSON.stringify({
          runId: run.runId, findingId: row.id, fingerprint: row.fingerprint, projectId: row.project_id, category: row.category, severity: row.severity, title: row.title,
          policy, channel, outcome: 'failed', reasonCode: 'delivery_failed', reason: message, error: message, evidence, notificationId: null, actionItemId: null,
          actor: run.actor, findingStatusBefore: row.status, findingStatusAfter: row.status, deliveredAt: null, failedAt: at,
        }));
      } catch { /* the failed decision is still returned to the caller */ }
      return { outcome: 'failed', reasonCode: 'delivery_failed', reason: message, notificationId: null, actionItemId: null, error: message };
    }
  }
  #recordRun(run) {
    this.db.prepare('INSERT INTO audit_events (id,ts,project_id,action,payload_json) VALUES (?,?,?,?,?)').run(run.runId, run.finishedAt, run.projectId ?? null, POLICY_RUN_ACTION, JSON.stringify(run));
  }
  runOnce({ trigger = 'manual', projectId = null, findingIds, authorizedPolicies, limits = {}, dryRun = false, actor = 'owner' } = {}) {
    const scopeProject = projectId || null;
    if (scopeProject && (typeof scopeProject !== 'string' || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(scopeProject))) throw new Error('project not found');
    const authorized = this.#authorized(authorizedPolicies);
    const lim = this.#limits(limits);
    const trig = text(trigger ?? 'manual', 'trigger', 60, true);
    const actorText = text(actor ?? 'owner', 'actor', 120, true);
    if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
    const ids = findingIds === undefined ? undefined : this.#findingIds(findingIds);
    const startedAt = this.now().toISOString();
    const atMs = Date.parse(startedAt);
    const runId = `prun_${randomUUID().slice(0, 12)}`;
    const run = {
      runId, trigger: trig, projectId: scopeProject, actor: actorText, dryRun, authorizedPolicies: authorized, limits: lim,
      startedAt, finishedAt: null, status: 'completed', error: null,
      counts: { examined: 0, delivered: 0, notifications: 0, actions: 0, skipped: 0, failed: 0, alreadyDelivered: 0, previewed: 0 },
      decisions: [],
    };
    try {
      let attempts = 0;
      for (const row of this.#candidates({ projectId: scopeProject, findingIds: ids })) {
        const missing = row.__missingId;
        const base = missing
          ? { findingId: missing, fingerprint: null, title: null, category: null, severity: null, policy: null, status: null, projectId: null }
          : { findingId: row.id, fingerprint: row.fingerprint, title: row.title, category: row.category, severity: row.severity, policy: row.response_policy, status: row.status, projectId: row.project_id ?? null };
        const gate = this.#gate(row, { projectId: scopeProject, authorized, limits: lim, atMs });
        if (gate.outcome !== 'eligible') {
          run.decisions.push({ ...base, channel: null, outcome: 'skipped', reasonCode: gate.reasonCode, reason: gate.reason, notificationId: null, actionItemId: null, error: null });
          continue;
        }
        if (attempts >= lim.maxDeliveries) {
          run.decisions.push({ ...base, channel: gate.channel, outcome: 'skipped', reasonCode: 'run_limit_reached', reason: `Run limit maxDeliveries=${lim.maxDeliveries} reached.`, notificationId: null, actionItemId: null, error: null });
          continue;
        }
        if (dryRun) {
          attempts++;
          run.decisions.push({ ...base, channel: gate.channel, outcome: 'preview', reasonCode: 'dry_run', reason: `Dry run: ${gate.channel} would be delivered under policy ${base.policy}.`, notificationId: null, actionItemId: null, error: null });
          continue;
        }
        attempts++;
        const result = this.#deliver(run, row, base.policy, gate.channel, startedAt);
        if (result.outcome === 'skipped') attempts = Math.max(0, attempts - 1);
        run.decisions.push({ ...base, channel: gate.channel, ...result });
      }
      run.finishedAt = this.now().toISOString();
      for (const decision of run.decisions) {
        if (decision.outcome === 'delivered') {
          run.counts.delivered++;
          if (decision.channel === 'notification') run.counts.notifications++;
          if (decision.channel === 'action') run.counts.actions++;
        } else if (decision.outcome === 'failed') run.counts.failed++;
        else if (decision.outcome === 'preview') run.counts.previewed++;
        else if (decision.outcome === 'skipped') {
          run.counts.skipped++;
          if (decision.reasonCode === 'already_delivered') run.counts.alreadyDelivered++;
        }
      }
      run.counts.examined = run.decisions.length;
      if (run.counts.failed > 0) run.status = (run.counts.delivered + run.counts.previewed) > 0 ? 'partial' : 'failed';
      if (!dryRun) this.#recordRun(run);
      return run;
    } catch (error) {
      run.finishedAt = this.now().toISOString();
      run.status = 'failed';
      run.error = String(error?.message ?? error ?? 'policy run failed').slice(0, 500);
      run.counts.examined = run.decisions.length;
      if (!dryRun) { try { this.#recordRun(run); } catch { /* run status is still returned */ } }
      return run;
    }
  }
  listDeliveries({ findingId = null, outcome = null, limit = 50 } = {}) {
    const cap = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 500) : 50;
    const rows = this.db.prepare('SELECT id, ts, project_id, payload_json FROM audit_events WHERE action = ? ORDER BY ts DESC, rowid DESC').all(POLICY_DELIVERY_ACTION);
    const out = [];
    for (const row of rows) {
      const payload = parse(row.payload_json, {});
      if (findingId && payload.findingId !== findingId) continue;
      if (outcome && payload.outcome !== outcome) continue;
      out.push({ id: row.id, ts: row.ts, ...payload });
      if (out.length >= cap) break;
    }
    return out;
  }
  status({ limit = 20 } = {}) {
    const cap = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 20;
    const view = (row) => ({ id: row.id, ts: row.ts, ...parse(row.payload_json, {}) });
    const runs = this.db.prepare('SELECT id, ts, project_id, payload_json FROM audit_events WHERE action = ? ORDER BY ts DESC, rowid DESC LIMIT ?').all(POLICY_RUN_ACTION, cap).map(view);
    const deliveries = this.db.prepare('SELECT id, ts, project_id, payload_json FROM audit_events WHERE action = ? ORDER BY ts DESC, rowid DESC LIMIT ?').all(POLICY_DELIVERY_ACTION, cap).map(view);
    const totals = { delivered: 0, notifications: 0, actions: 0, failed: 0 };
    for (const row of this.db.prepare('SELECT payload_json FROM audit_events WHERE action = ?').all(POLICY_DELIVERY_ACTION)) {
      const payload = parse(row.payload_json, {});
      if (payload.outcome === 'delivered') {
        totals.delivered++;
        if (payload.channel === 'notification') totals.notifications++;
        if (payload.channel === 'action') totals.actions++;
      } else if (payload.outcome === 'failed') totals.failed++;
    }
    return { lastRun: runs[0] ?? null, recentRuns: runs, recentDeliveries: deliveries, totals };
  }
}

export class ProactiveScanScheduler {
  constructor({ service, db = null, intervalMs = 300000, now = () => new Date() } = {}) {
    if (!service || typeof service.scan !== 'function') throw new Error('ProactiveScanScheduler requires a proactive service');
    this.service = service; this.db = db; this.now = now;
    this.intervalMs = Math.max(50, Number(intervalMs) || 300000);
    this.timer = null; this.running = false; this.last = null;
  }
  start() {
    if (this.timer) return this;
    this.timer = setInterval(() => { this.runOnce().catch(() => {}); }, this.intervalMs);
    this.timer.unref?.();
    return this;
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; return this; }
  #view(row) {
    return { id: row.id, startedAt: row.started_at, finishedAt: row.finished_at, status: row.status, trigger: row.trigger_type, projectId: row.project_id ?? null, created: row.created, updated: row.updated, resolved: row.resolved, error: row.error ?? null };
  }
  #record(record) {
    if (!this.db) return;
    this.db.prepare('INSERT INTO proactive_scan_runs (id,started_at,finished_at,status,trigger_type,project_id,created,updated,resolved,error) VALUES (?,?,?,?,?,?,?,?,?,?)').run(record.id, record.startedAt, record.finishedAt, record.status, record.trigger, record.projectId ?? null, record.created, record.updated, record.resolved, record.error ?? null);
    this.db.prepare('DELETE FROM proactive_scan_runs WHERE id IN (SELECT id FROM proactive_scan_runs ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET 100)').run();
  }
  async runOnce({ trigger = 'scheduled', projectId = null } = {}) {
    if (this.running) return { skipped: true, reason: 'scan already running' };
    this.running = true;
    const startedAt = this.now().toISOString();
    try {
      const result = this.service.scan({ projectId: projectId || null });
      const finishedAt = this.now().toISOString();
      const record = { id: `pscan_${randomUUID().slice(0, 12)}`, startedAt, finishedAt, status: 'completed', trigger, projectId: projectId || null, created: Number(result.created || 0), updated: Number(result.updated || 0), resolved: Number(result.resolved || 0), error: null };
      this.last = record; this.#record(record);
      return this.last;
    } catch (error) {
      const finishedAt = this.now().toISOString();
      const record = { id: `pscan_${randomUUID().slice(0, 12)}`, startedAt, finishedAt, status: 'failed', trigger, projectId: projectId || null, created: 0, updated: 0, resolved: 0, error: String(error.message || error).slice(0, 1000) };
      this.last = record; this.#record(record);
      return this.last;
    } finally { this.running = false; }
  }
  configure({ intervalMs = this.intervalMs, enabled = Boolean(this.timer) } = {}) {
    const next = Number(intervalMs);
    if (!Number.isInteger(next) || next < 50 || next > 86400000) throw new Error('scan intervalMs must be an integer between 50 and 86400000');
    this.intervalMs = next;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (enabled) this.start();
    return this.status();
  }
  status() {
    const recent = this.db ? this.db.prepare('SELECT * FROM proactive_scan_runs ORDER BY started_at DESC, rowid DESC LIMIT 20').all().map((r) => this.#view(r)) : [];
    return { enabled: Boolean(this.timer), running: this.running, intervalMs: this.intervalMs, last: this.last || recent[0] || null, recent };
  }
}
