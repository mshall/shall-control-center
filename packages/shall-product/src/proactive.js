// Proactive Intelligence — deduplicated findings from canonical records.
// Detection is explicit (scan or scheduled trigger); response policy is stored
// metadata and automatic remediation is never implied unless implemented.
import { randomUUID } from 'node:crypto';

const nowIso = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };
const POLICIES = ['observe','notify','recommend','create_backlog','auto_remediate','remediate_and_verify'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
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
