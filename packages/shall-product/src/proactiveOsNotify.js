// Owner-triggered local desktop notification for an active proactive finding.
// No network, no external provider; only macOS `osascript display notification`.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

function escapeAppleScript(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').replace(/[\u0000-\u001f]/g, ' ').slice(0, 220);
}
export async function sendMacOsNotification({ title, body } = {}) {
  if (process.platform !== 'darwin') throw new Error('desktop notifications are supported only on macOS');
  const script = `display notification "${escapeAppleScript(body)}" with title "${escapeAppleScript(title)}"`;
  await new Promise((resolve, reject) => {
    const child = spawn('osascript', ['-e', script], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`osascript exited with code ${code}`)));
  });
}

export class ProactiveOsNotifier {
  constructor({ db, proactive, sender = sendMacOsNotification, now = () => new Date() } = {}) {
    if (!db || typeof db.prepare !== 'function') throw new Error('ProactiveOsNotifier requires a database');
    if (!proactive || typeof proactive.get !== 'function') throw new Error('ProactiveOsNotifier requires a proactive service');
    if (typeof sender !== 'function') throw new Error('sender must be a function');
    this.db = db; this.proactive = proactive; this.sender = sender; this.now = now;
  }
  async notify(findingId, { actor = 'owner', dryRun = false } = {}) {
    const finding = this.proactive.get(findingId); if (!finding) throw new Error('finding not found');
    if (!['open', 'acknowledged', 'snoozed'].includes(finding.status)) throw new Error('only active findings can be notified');
    const auditId = `posn_${createHash('sha256').update(String(finding.id)).digest('hex').slice(0, 24)}`;
    if (this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(auditId)) return { delivered: false, skipped: true, reason: 'already_delivered', auditId };
    const at = this.now().toISOString();
    const notification = { title: `Vanthor proactive finding: ${String(finding.title ?? '').slice(0, 120)}`, body: `${String(finding.severity ?? '').toUpperCase()} · ${String(finding.category ?? '')} · ${String(finding.summary ?? '').slice(0, 160)}`.trim() };
    if (dryRun) return { delivered: false, dryRun: true, auditId: null, notification };
    try {
      const result = await this.sender(notification);
      this.db.prepare('INSERT INTO audit_events (id,ts,project_id,action,payload_json) VALUES (?,?,?,?,?)').run(auditId, at, finding.projectId ?? null, 'proactive.os_notification', JSON.stringify({ findingId: finding.id, actor, title: notification.title, body: notification.body, delivered: true, at }));
      return { delivered: true, skipped: false, auditId, result: result ?? null };
    } catch (error) {
      const message = String(error?.message ?? error ?? 'notification failed').slice(0, 500);
      this.db.prepare('INSERT INTO audit_events (id,ts,project_id,action,payload_json) VALUES (?,?,?,?,?)').run(`posnf_${Date.now()}`, at, finding.projectId ?? null, 'proactive.os_notification_failure', JSON.stringify({ findingId: finding.id, actor, error: message, at }));
      throw new Error(`desktop notification failed: ${message}`);
    }
  }
}
