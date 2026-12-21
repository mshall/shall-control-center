// Proactive external webhook delivery — explicit owner-allowlisted destination,
// idempotent success audit, no redirects and no automatic remediation.
import { createHash, createHmac } from 'node:crypto';

export class ProactiveWebhookDeliverer {
  constructor({ db, proactive, allowlist = '', secret = null, fetchImpl = globalThis.fetch, timeoutMs = 5000, now = () => new Date() } = {}) {
    if (!db || typeof db.prepare !== 'function') throw new Error('ProactiveWebhookDeliverer requires a database');
    if (!proactive || typeof proactive.get !== 'function') throw new Error('ProactiveWebhookDeliverer requires a proactive service');
    if (typeof fetchImpl !== 'function') throw new Error('a fetch implementation is required');
    this.db = db; this.proactive = proactive; this.fetchImpl = fetchImpl; this.timeoutMs = timeoutMs; this.now = now;
    this.allowlist = new Set(String(allowlist || '').split(',').map((x) => x.trim()).filter(Boolean));
    this.secret = secret ? String(secret) : null;
  }
  #originAllowed(url) {
    try { const u = new URL(url); if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) return null; return this.allowlist.has(u.origin) ? u : null; } catch { return null; }
  }
  #audit(id, at, projectId, action, payload) { this.db.prepare('INSERT INTO audit_events (id,ts,project_id,action,payload_json) VALUES (?,?,?,?,?)').run(id, at, projectId, action, JSON.stringify(payload)); }
  async deliver(findingId, { url, actor = 'owner', dryRun = false } = {}) {
    if (typeof url !== 'string' || !url.trim()) throw new Error('url is required');
    const u = this.#originAllowed(url.trim()); if (!u) throw new Error('webhook origin is not owner-allowlisted (SHALL_PROACTIVE_WEBHOOK_ORIGINS)');
    if (this.allowlist.size === 0) throw new Error('no webhook origins are allowlisted');
    const finding = this.proactive.get(findingId); if (!finding) throw new Error('finding not found');
    if (!['open', 'acknowledged', 'snoozed'].includes(finding.status)) throw new Error('only active findings can be delivered');
    const key = `${finding.id}\u0000${u.origin}${u.pathname}${u.search}`;
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 24);
    const auditId = `pweb_${hash}`;
    if (this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(auditId)) return { delivered: false, skipped: true, reason: 'already_delivered', auditId, url: u.href };
    const at = this.now().toISOString();
    const payload = { event: 'proactive.finding', version: 1, finding: { id: finding.id, projectId: finding.projectId, category: finding.category, severity: finding.severity, title: finding.title, summary: finding.summary, status: finding.status, evidence: finding.evidence ?? null }, policy: 'notify', automaticRemediation: false, note: 'Owner-authorized external notification of an active proactive finding. No automatic remediation was performed.', requestedBy: actor, at };
    if (dryRun) return { delivered: false, dryRun: true, auditId: null, url: u.href, payload };
    const body = JSON.stringify(payload); const headers = { 'content-type': 'application/json', 'x-shall-event': 'proactive.finding', 'x-shall-delivery-id': hash };
    if (this.secret) headers['x-shall-signature'] = `sha256=${createHmac('sha256', this.secret).update(body).digest('hex')}`;
    let status;
    try {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try { const res = await this.fetchImpl(u.href, { method: 'POST', headers, body, redirect: 'manual', signal: controller.signal }); status = res.status; }
      finally { clearTimeout(timer); }
      if (!(status >= 200 && status < 300)) throw new Error(`webhook returned HTTP ${status}; only 2xx is success`);
      this.#audit(auditId, at, finding.projectId ?? null, 'proactive.webhook_delivery', { findingId: finding.id, url: u.href, status, delivered: true, actor, deliveryId: hash, fingerprint: finding.fingerprint ?? null, at });
      return { delivered: true, skipped: false, auditId, url: u.href, status };
    } catch (error) {
      const message = String(error?.message ?? error ?? 'webhook failed').slice(0, 500);
      this.#audit(`pwebf_${hash}_${Date.now()}`, at, finding.projectId ?? null, 'proactive.webhook_failure', { findingId: finding.id, url: u.href, status: status ?? null, error: message, actor, deliveryId: hash, at });
      throw new Error(`webhook delivery failed: ${message}`);
    }
  }
}
