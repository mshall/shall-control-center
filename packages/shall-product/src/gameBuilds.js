// V6 durable checkpointed builds for feasible local targets. This is NOT an
// full engine build pipeline; web reference, iOS simulator wrapper and the
// configured-Godot minimal web scaffold export are the allowed targets.
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const TARGETS = {
  web_reference: { label: 'Web reference build', steps: ['verify-sources', 'build-web', 'verify-manifest'] },
  ios_simulator: { label: 'iOS simulator wrapper build', steps: ['verify-sources', 'build-ios-simulator', 'verify-evidence'] },
  godot_web: { label: 'Godot web export (minimal scaffold)', steps: ['verify-sources', 'export-godot-web', 'verify-export'] },
};
export const GAME_BUILD_TARGETS = TARGETS;

export class GameBuildService {
  constructor(db, { runner = null, rootDir = ROOT, godotExport = null, godotVerify = null } = {}) { this.db = db; this.runner = runner; this.rootDir = rootDir; this.godotExport = godotExport; this.godotVerify = godotVerify; this.running = new Set(); }
  #jobRow(id) { return this.db.prepare('SELECT * FROM game_build_jobs WHERE id = ?').get(id) ?? null; }
  #jobView(row) { if (!row) return null; const steps = parse(row.steps_json, []); const current = steps[row.current_step] ?? null; return { id: row.id, gameId: row.game_id, target: row.target, targetLabel: TARGETS[row.target]?.label ?? row.target, status: row.status, currentStep: row.current_step, steps, currentStepKey: current?.key ?? null, result: parse(row.result_json, {}), error: row.error ?? null, attemptCount: row.attempt_count, createdAt: row.created_at, updatedAt: row.updated_at, startedAt: row.started_at ?? null, completedAt: row.completed_at ?? null }; }
  createJob({ gameId, target } = {}) {
    if (!gameId || !this.db.prepare('SELECT id FROM game_projects WHERE id = ?').get(gameId)) throw new Error('game project not found');
    const spec = TARGETS[target]; if (!spec) throw new Error(`build target must be one of ${Object.keys(TARGETS).join(', ')}`);
    const id = `bld_${randomUUID().slice(0, 12)}`; const at = now(); const steps = spec.steps.map((key) => ({ key, status: 'pending', startedAt: null, completedAt: null, output: null }));
    this.db.prepare('INSERT INTO game_build_jobs (id,game_id,target,status,current_step,steps_json,result_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id, gameId, target, 'queued', 0, JSON.stringify(steps), '{}', at, at);
    return this.getJob(id);
  }
  getJob(id) { return this.#jobView(this.#jobRow(id)); }
  listJobs({ gameId }) { if (!this.db.prepare('SELECT id FROM game_projects WHERE id = ?').get(gameId)) throw new Error('game project not found'); return this.db.prepare('SELECT * FROM game_build_jobs WHERE game_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50').all(gameId).map((r) => this.#jobView(r)); }
  recoverInterrupted() { const at = now(); const changed = this.db.prepare("UPDATE game_build_jobs SET status='interrupted', error=COALESCE(error, 'Runtime restarted while build was running; resume from the last completed checkpoint.'), updated_at=? WHERE status='running'").run(at).changes; return { recovered: changed }; }
  markInterrupted(id, reason = 'Build interrupted before completion') {
    const row = this.#jobRow(id); if (!row) throw new Error('build job not found'); if (row.status !== 'running') return this.getJob(id);
    const steps = parse(row.steps_json, []); const idx = row.current_step; if (steps[idx]?.status === 'running') steps[idx] = { ...steps[idx], status: 'pending', output: 'interrupted before checkpoint completion' };
    this.db.prepare("UPDATE game_build_jobs SET status='interrupted', error=?, steps_json=?, updated_at=? WHERE id=?").run(reason, JSON.stringify(steps), now(), id);
    return this.getJob(id);
  }
  #runNode(script, args = []) {
    return new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, [join(this.rootDir, script), ...args], { cwd: this.rootDir, env: { ...process.env, SHALL_BUILD_JOB: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = ''; child.stdout.on('data', (d) => { stdout += d; }); child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', reject); child.on('close', (code) => { const output = [stdout, stderr].filter(Boolean).join('\n').trim(); if (code === 0) resolvePromise(output); else reject(new Error(`${script} exited ${code}: ${output.slice(-1000)}`)); });
    });
  }
  async #executeStep(job, step) {
    if (this.runner) return this.runner({ job, target: job.target, step: step.key, stepIndex: job.current_step });
    const root = this.rootDir;
    if (job.target === 'web_reference') {
      if (step.key === 'verify-sources') { for (const f of ['game/reference/src/index.html', 'game/reference/src/game.js', 'game/reference/src/style.css', 'game/reference/src/manifest.webmanifest', 'game/reference/src/sw.js', 'scripts/build-game-reference.mjs']) if (!existsSync(join(root, f))) throw new Error(`build source missing: ${f}`); return 'web reference source files present'; }
      if (step.key === 'build-web') return await this.#runNode('scripts/build-game-reference.mjs');
      if (step.key === 'verify-manifest') { const dir = join(root, 'game/reference/dist'); const manifest = JSON.parse(readFileSync(join(dir, 'build-manifest.json'), 'utf8')); for (const [file, entry] of Object.entries(manifest.files || {})) { const bytes = readFileSync(join(dir, file)); if (bytes.length !== entry.bytes || sha(bytes) !== entry.sha256) throw new Error(`built file hash mismatch: ${file}`); } return `verified ${Object.keys(manifest.files || {}).length} web build files`; }
    }
    if (job.target === 'ios_simulator') {
      if (step.key === 'verify-sources') { for (const f of ['game/reference/ios/LanternMeadows/LanternMeadowsApp.swift', 'scripts/build-lantern-ios.mjs']) if (!existsSync(join(root, f))) throw new Error(`build source missing: ${f}`); return 'iOS wrapper source present'; }
      if (step.key === 'build-ios-simulator') return await this.#runNode('scripts/build-lantern-ios.mjs');
      if (step.key === 'verify-evidence') { const file = join(root, 'game/reference/ios/build/ios-build-evidence.json'); if (!existsSync(file)) throw new Error('iOS build evidence missing after build'); const evidence = JSON.parse(readFileSync(file, 'utf8')); if (!evidence.executableSha256 || !evidence.executableBytes) throw new Error('iOS build evidence is incomplete'); return `verified iOS simulator wrapper (${evidence.target}, ${evidence.executableBytes} bytes)`; }
    }
    if (job.target === 'godot_web') {
      if (step.key === 'verify-sources') { if (!this.godotExport || !this.godotVerify) throw new Error('Godot exporter is not configured on this runtime'); return 'Godot web exporter and verifier are wired'; }
      if (step.key === 'export-godot-web') { const result = await this.godotExport(job.game_id); if (!result?.exported || !result.engineExportRef) throw new Error('Godot web export did not return an export ref'); return `exported Godot web scaffold: ${result.engineExportRef} (${result.bytes ?? 0} bytes)`; }
      if (step.key === 'verify-export') return await this.godotVerify(job.game_id);
    }
    throw new Error(`unknown build step: ${step.key}`);
  }
  async runJob(id) {
    if (this.running.has(id)) return this.getJob(id); const initial = this.#jobRow(id); if (!initial) throw new Error('build job not found'); if (initial.status === 'completed') return this.getJob(id); if (initial.status === 'cancelled') throw new Error('cancelled build job cannot run'); if (initial.status === 'running') return this.getJob(id);
    const at = now(); this.running.add(id); this.db.prepare("UPDATE game_build_jobs SET status='running', error=NULL, attempt_count=attempt_count+1, started_at=COALESCE(started_at, ?), completed_at=NULL, updated_at=? WHERE id=?").run(at, at, id);
    try {
      while (true) {
        const row = this.#jobRow(id); if (!row || row.status !== 'running') break; const steps = parse(row.steps_json, []); const idx = row.current_step; if (idx >= steps.length) break;
        const step = steps[idx]; steps[idx] = { ...step, status: 'running', startedAt: step.startedAt ?? now() }; this.db.prepare('UPDATE game_build_jobs SET steps_json=?, updated_at=? WHERE id=?').run(JSON.stringify(steps), now(), id);
        let output; try { output = await this.#executeStep(row, steps[idx]); } catch (error) {
          const after = this.#jobRow(id); if (after?.status === 'interrupted') return this.getJob(id);
          const current = parse(after?.steps_json ?? '[]', []); current[idx] = { ...current[idx], status: 'failed', completedAt: now(), output: String(error.message).slice(0, 2000) };
          this.db.prepare("UPDATE game_build_jobs SET status='failed', error=?, steps_json=?, updated_at=?, completed_at=? WHERE id=?").run(String(error.message).slice(0, 2000), JSON.stringify(current), now(), now(), id); return this.getJob(id);
        }
        const afterStep = this.#jobRow(id); if (!afterStep || afterStep.status !== 'running') return this.getJob(id);
        const current = parse(afterStep.steps_json, []); current[idx] = { ...current[idx], status: 'done', completedAt: now(), output: String(output ?? '').slice(0, 4000) };
        this.db.prepare('UPDATE game_build_jobs SET current_step=?, steps_json=?, updated_at=? WHERE id=?').run(idx + 1, JSON.stringify(current), now(), id);
      }
      const final = this.#jobRow(id); if (final?.status === 'running') { const done = parse(final.steps_json, []); this.db.prepare("UPDATE game_build_jobs SET status='completed', result_json=?, error=NULL, updated_at=?, completed_at=? WHERE id=?").run(JSON.stringify({ target: final.target, stepsCompleted: done.length, steps: done.map((s) => s.key), output: done[done.length - 1]?.output ?? '' }), now(), now(), id); }
      return this.getJob(id);
    } finally { this.running.delete(id); }
  }
}
