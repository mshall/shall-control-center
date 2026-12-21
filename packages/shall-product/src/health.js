// V5 Operational Trust — single owner-facing diagnosis built from live facts.
// No arbitrary health score: checks are explicit and repairs are suggestions.

const now = () => new Date().toISOString();
const safeCount = (db, sql, args = []) => { try { return db.prepare(sql).get(...args)?.c ?? 0; } catch { return 0; } };

export class HealthService {
  constructor(db) { this.db = db; this.startedAt = now(); }
  diagnose({ projectId = null, runtime = {} } = {}) {
    if (projectId && !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const at = now(); const checks = []; const repairs = [];
    const add = (id, label, status, detail, extra = {}) => { checks.push({ id, label, status, detail, ...extra }); };
    const repair = (id, title, detail) => { if (!repairs.some((r) => r.id === id)) repairs.push({ id, title, detail, execution: 'manual_or_explicit_action' }); };

    // Database facts
    let integrity = 'unknown'; let pageCount = null; let pageSize = null; let journalMode = 'unknown';
    try { integrity = this.db.prepare('PRAGMA integrity_check').get().integrity_check; } catch { integrity = 'unavailable'; }
    try { pageCount = this.db.prepare('PRAGMA page_count').get().page_count; pageSize = this.db.prepare('PRAGMA page_size').get().page_size; } catch { /* optional */ }
    try { journalMode = this.db.prepare('PRAGMA journal_mode').get().journal_mode; } catch { /* optional */ }
    const dbSize = Number(pageCount) && Number(pageSize) ? Number(pageCount) * Number(pageSize) : null;
    add('database_integrity', 'Database integrity', integrity === 'ok' ? 'ok' : 'critical', `SQLite integrity_check: ${integrity}`, { value: integrity });
    if (integrity !== 'ok') repair('database_integrity', 'Investigate the database before continuing', 'Stop unsafe execution and restore from a verified backup; do not run destructive repair commands automatically.');
    let migrations = []; try { migrations = this.db.prepare('SELECT version AS id, applied_at FROM schema_migrations ORDER BY version ASC').all(); } catch { /* optional */ }
    add('migrations', 'Schema migrations', migrations.length ? 'ok' : 'warning', `${migrations.length} migration(s) applied; latest ${migrations.at(-1)?.id ?? 'unknown'}`, { value: { count: migrations.length, latest: migrations.at(-1)?.id ?? null } });
    add('journal_mode', 'Journal mode', journalMode === 'wal' ? 'ok' : 'info', `SQLite journal_mode: ${journalMode}`, { value: journalMode });
    add('storage', 'Database size', 'info', dbSize == null ? 'Size unavailable' : `${(dbSize / 1_048_576).toFixed(2)} MiB (${dbSize} bytes)`, { value: { bytes: dbSize } });

    // Backup freshness
    let latestBackup = null; try { latestBackup = this.db.prepare("SELECT id, ts, destination, size_bytes, status FROM backups WHERE status = 'completed' ORDER BY ts DESC LIMIT 1").get() ?? null; } catch { /* optional */ }
    const backupAgeDays = latestBackup?.ts ? Math.floor((Date.now() - Date.parse(latestBackup.ts)) / 86_400_000) : null;
    if (!latestBackup) { add('backup', 'Backup freshness', 'warning', 'No completed backup is recorded.', { value: null }); repair('backup', 'Create and verify a backup', 'Run an encrypted backup, then record its recovery evidence before significant operations.'); }
    else if (Number.isFinite(backupAgeDays) && backupAgeDays > 7) { add('backup', 'Backup freshness', 'warning', `Latest completed backup is ${backupAgeDays} day(s) old (${latestBackup.ts}).`, { value: latestBackup }); repair('backup', 'Refresh the backup', 'Create a new backup; verify the recovery point objective with a synthetic/isolated recovery test.'); }
    else add('backup', 'Backup freshness', 'ok', `Latest completed backup ${latestBackup.ts} (${backupAgeDays ?? 'unknown'} day(s) old).`, { value: latestBackup });
    const recoveryTests = safeCount(this.db, 'SELECT COUNT(*) c FROM recovery_tests WHERE finished_at IS NOT NULL');
    add('recovery_tests', 'Recovery verification', recoveryTests > 0 ? 'ok' : 'info', `${recoveryTests} completed recovery test(s) recorded.`);

    // Work queue and execution facts (optionally scoped to a project)
    const scope = projectId ? ' AND project_id = ?' : ''; const args = projectId ? [projectId] : [];
    const promptStatuses = {}; try { for (const r of this.db.prepare(`SELECT status, COUNT(*) c FROM prompt_runs WHERE 1=1${scope} GROUP BY status`).all(...args)) promptStatuses[r.status] = r.c; } catch { /* optional */ }
    const failed = promptStatuses.failed ?? 0; const blocked = promptStatuses.blocked ?? 0; const running = promptStatuses.running ?? 0; const queued = promptStatuses.queued ?? 0; const waiting = promptStatuses.waiting ?? 0;
    add('work_failures', 'Failed/blocked prompts', failed + blocked > 0 ? 'warning' : 'ok', `${failed} failed, ${blocked} blocked; ${running} running, ${queued} queued, ${waiting} waiting.`, { value: promptStatuses });
    if (failed + blocked > 0) repair('work_failures', 'Review failed/blocked execution', 'Open Progress or Backlog, inspect the latest error/blocker, then retry, reassign or add an owner decision. No automatic retry is performed.');
    const staleRunning = safeCount(this.db, `SELECT COUNT(*) c FROM prompt_runs WHERE status='running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?${scope}`, [at, ...args]);
    add('stale_leases', 'Stale running leases', staleRunning > 0 ? 'critical' : 'ok', `${staleRunning} running lease(s) expired at diagnosis time.`, { value: staleRunning });
    if (staleRunning > 0) repair('stale_leases', 'Recover expired execution leases', 'Inspect the durable scheduler/worker; do not duplicate execution. Restart cleanly only after checking the run evidence and ownership.');
    if (runtime.scheduler) add('scheduler', 'Scheduler', runtime.scheduler.started ? 'ok' : 'warning', `Scheduler ${runtime.scheduler.started ? 'started' : 'not started'}${runtime.scheduler.active != null ? ` · ${runtime.scheduler.active} active` : ''}.`, { value: runtime.scheduler });

    // Owner decisions and quality facts
    const openActions = safeCount(this.db, `SELECT COUNT(*) c FROM action_items WHERE status='open'${scope}`, args);
    add('owner_actions', 'Owner decisions waiting', openActions > 0 ? 'info' : 'ok', `${openActions} open action item(s).`, { value: openActions });
    if (openActions > 0) repair('owner_actions', 'Resolve owner decisions', 'Open Action Required / Universal Inbox; routine work should not block on decisions that are within approved policy.');
    const openFindings = safeCount(this.db, projectId ? "SELECT COUNT(*) c FROM verification_findings f JOIN verification_runs r ON r.id=f.run_id WHERE f.status IN ('open','fixed') AND r.project_id = ?" : "SELECT COUNT(*) c FROM verification_findings WHERE status IN ('open','fixed')", args);
    add('verification_findings', 'Open/unverified QA findings', openFindings > 0 ? 'warning' : 'ok', `${openFindings} finding(s) still open or awaiting independent verification.`, { value: openFindings });
    if (openFindings > 0) repair('verification_findings', 'Resolve QA findings', 'Open Verify Everything and complete corrective work plus independent verification; do not mark the instance healthy by suppressing the finding.');
    const highProactive = safeCount(this.db, `SELECT COUNT(*) c FROM proactive_findings WHERE status IN ('open','acknowledged','snoozed') AND severity IN ('high','critical')${scope}`, args);
    add('proactive_findings', 'High-severity proactive findings', highProactive > 0 ? 'warning' : 'ok', `${highProactive} active high/critical proactive finding(s).`, { value: highProactive });
    if (highProactive > 0) repair('proactive_findings', 'Review high-severity proactive findings', 'Open Proactive, inspect evidence and apply an explicit response policy; do not auto-remediate unless authorized.');

    // Local capacity visibility (informational)
    const activeLocalModels = safeCount(this.db, "SELECT COUNT(*) c FROM models WHERE source='ollama' AND lifecycle IN ('active','qualified')");
    add('local_models', 'Local model availability', activeLocalModels > 0 ? 'ok' : 'info', `${activeLocalModels} active/qualified local model(s) registered.`, { value: activeLocalModels });

    if (runtime.uptimeSeconds != null || runtime.memoryBytes != null) add('process', 'Runtime process', 'info', `Uptime ${runtime.uptimeSeconds ?? 'unknown'}s · RSS ${runtime.memoryBytes != null ? (runtime.memoryBytes / 1_048_576).toFixed(1) + ' MiB' : 'unknown'}.`, { value: { uptimeSeconds: runtime.uptimeSeconds ?? null, memoryBytes: runtime.memoryBytes ?? null } });

    const critical = checks.filter((c) => c.status === 'critical').length;
    const warnings = checks.filter((c) => c.status === 'warning').length;
    const status = critical > 0 ? 'critical' : warnings > 0 ? 'attention' : 'healthy';
    return {
      diagnosedAt: at, projectId, status, facts: { databaseIntegrity: integrity, migrations: migrations.length, latestMigration: migrations.at(-1)?.id ?? null, journalMode, dbSizeBytes: dbSize, lastBackupAt: latestBackup?.ts ?? null, promptStatuses, openActions, openVerificationFindings: openFindings, highProactiveFindings: highProactive, activeLocalModels, staleRunningLeases: staleRunning, recoveryTests },
      checks, repairs,
      policy: 'Status is derived from explicit live checks (critical > attention > healthy); no arbitrary score. Repairs are suggestions requiring explicit action, not silent fixes.',
    };
  }
}
