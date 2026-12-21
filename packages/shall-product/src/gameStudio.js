// V6 Game Studio foundation — project/GDD drafts, engine adapter registry and
// non-mutating local engine discovery. No engine project is executed or edited.
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const text = (value, name, max = 8000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
export const GAME_PLATFORMS = ['android','ios','windows','macos','linux','web'];
export const GAME_ENGINES = ['auto','unreal','unity','godot'];
export const GDD_SECTIONS = ['gameTitle','concept','genre','targetAudience','uniqueSellingProposition','coreGameplayLoop','secondaryGameplayLoops','playerObjectives','controls','camera','mechanics','physics','playerProgression','characterDefinitions','worldStructure','story','levels','rewards','difficultyCurve','economy','audioDirection','visualDirection','accessibility','localization','multiplayer','offlineBehavior','saveSystem','monetization','analytics','technicalArchitecture','deviceRequirements','performanceBudgets','testing','releasePlan','postLaunchOperations'];
const ADAPTER_NAMES = { unreal: 'Unreal Engine', unity: 'Unity', godot: 'Godot' };
const readPlistVersion = (appPath) => { try { const raw = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8'); return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)</.exec(raw)?.[1] ?? null; } catch { return null; } };
function detectInstalledEngines() {
  const detected = [];
  for (const dir of ['/Applications', join(homedir(), 'Applications')]) {
    let entries = []; try { entries = readdirSync(dir); } catch { continue; }
    for (const entry of entries) {
      if (!entry.endsWith('.app')) continue; const full = join(dir, entry);
      if (/godot/i.test(entry)) detected.push({ adapterKey: 'godot', name: ADAPTER_NAMES.godot, version: readPlistVersion(full), installPath: full, capabilities: { adapter: 'godot', automationVerified: false } });
      if (/unreal/i.test(entry)) detected.push({ adapterKey: 'unreal', name: ADAPTER_NAMES.unreal, version: readPlistVersion(full), installPath: full, capabilities: { adapter: 'unreal', automationVerified: false } });
    }
  }
  for (const root of ['/Applications/Unity/Hub/Editor', join(homedir(), 'Library/Application Support/Unity/Hub/Editor')]) {
    let versions = []; try { versions = readdirSync(root); } catch { continue; }
    for (const v of versions) { const app = join(root, v, 'Unity.app'); if (existsSync(app)) detected.push({ adapterKey: 'unity', name: ADAPTER_NAMES.unity, version: v, installPath: app, capabilities: { adapter: 'unity', automationVerified: false } }); }
  }
  for (const root of ['/Users/Shared/Epic Games']) {
    let versions = []; try { versions = readdirSync(root); } catch { continue; }
    for (const v of versions.filter((x) => x.startsWith('UE_')).sort().reverse()) { const path = join(root, v); if (existsSync(path)) detected.push({ adapterKey: 'unreal', name: ADAPTER_NAMES.unreal, version: v.replace(/^UE_/, '').replace('-', '.'), installPath: path, capabilities: { adapter: 'unreal', automationVerified: false } }); break; }
  }
  const results = [];
  for (const adapterKey of Object.keys(ADAPTER_NAMES)) { const found = detected.find((d) => d.adapterKey === adapterKey); results.push(found ?? { adapterKey, name: ADAPTER_NAMES[adapterKey], version: null, installPath: '', capabilities: { adapter: adapterKey, automationVerified: false }, status: 'not_detected' }); }
  return results.map((d) => ({ ...d, status: d.status ?? 'detected' }));
}

export class GameStudioService {
  constructor(db, { engineDiscover = detectInstalledEngines } = {}) { this.db = db; this.engineDiscover = engineDiscover; }
  #gameRow(id) { return this.db.prepare('SELECT * FROM game_projects WHERE id = ?').get(id) ?? null; }
  #gameView(r) { return { id: r.id, projectId: r.project_id, name: r.name, concept: r.concept, genre: r.genre ?? null, platforms: parse(r.platforms_json, []), engine: r.engine, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at }; }
  createGame({ projectId, name, concept, genre = null, platforms = ['android','ios'], engine = 'auto' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const cleanName = text(name, 'name', 160, true); const cleanConcept = text(concept, 'concept', 8000, true);
    const cleanGenre = text(genre, 'genre', 120);
    if (!Array.isArray(platforms) || !platforms.length || platforms.length > GAME_PLATFORMS.length || platforms.some((p) => !GAME_PLATFORMS.includes(p))) throw new Error(`platforms must be a non-empty list from ${GAME_PLATFORMS.join(', ')}`);
    if (!GAME_ENGINES.includes(engine)) throw new Error(`engine must be one of ${GAME_ENGINES.join(', ')}`);
    const id = `gp_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO game_projects (id,project_id,name,concept,genre,platforms_json,engine,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, projectId, cleanName, cleanConcept, cleanGenre, JSON.stringify([...new Set(platforms)]), engine, 'concept', at, at);
    const gdd = this.generateGdd(id);
    return { ...this.getGame(id), latestGdd: gdd };
  }
  listGames({ projectId = null } = {}) {
    const rows = projectId ? this.db.prepare('SELECT * FROM game_projects WHERE project_id = ? ORDER BY created_at DESC, rowid DESC').all(projectId) : this.db.prepare('SELECT * FROM game_projects ORDER BY created_at DESC, rowid DESC LIMIT 200').all();
    return rows.map((r) => { const gdd = this.listGdd(r.id)[0] ?? null; return { ...this.#gameView(r), gddVersionCount: this.db.prepare('SELECT COUNT(*) c FROM game_design_docs WHERE game_id = ?').get(r.id).c, latestGdd: gdd }; });
  }
  getGame(id) { const row = this.#gameRow(id); if (!row) return null; const docs = this.listGdd(id); return { ...this.#gameView(row), gddVersions: docs.map((d) => ({ id: d.id, version: d.version, status: d.status, createdAt: d.createdAt })), latestGdd: docs[0] ?? null }; }
  #gddView(r) { const parsed = parse(r.sections_json, { sections: {}, assumptions: [] }); return { id: r.id, gameId: r.game_id, version: r.version, status: r.status, sections: parsed.sections ?? {}, assumptions: parsed.assumptions ?? [], createdAt: r.created_at, updatedAt: r.updated_at }; }
  listGdd(gameId) { return this.db.prepare('SELECT * FROM game_design_docs WHERE game_id = ? ORDER BY version DESC').all(gameId).map((r) => this.#gddView(r)); }
  getGdd(id) { const row = this.db.prepare('SELECT * FROM game_design_docs WHERE id = ?').get(id); return row ? this.#gddView(row) : null; }
  generateGdd(gameId) {
    const game = this.#gameRow(gameId); if (!game) throw new Error('game project not found');
    const version = (this.db.prepare('SELECT COALESCE(MAX(version),0) v FROM game_design_docs WHERE game_id = ?').get(gameId).v ?? 0) + 1;
    const platforms = parse(game.platforms_json, []);
    const sections = {};
    for (const key of GDD_SECTIONS) sections[key] = `Draft — to be defined with the owner and qualified game agents.`;
    sections.gameTitle = game.name; sections.concept = game.concept; sections.genre = game.genre ?? 'To be chosen'; sections.localization = 'English and Arabic baseline requested unless the owner changes scope.';
    sections.controls = 'To be specified for touch and supported desktop input; validate playable controls before content scale-up.';
    sections.camera = 'To be specified with gameplay requirements; validate readability and performance.'; sections.levels = 'No levels exist yet. Plan three original validation levels for the first playable milestone.';
    sections.offlineBehavior = platforms.includes('android') || platforms.includes('ios') ? 'Offline-first is the default assumption; confirm before adding online dependencies.' : 'Confirm whether online features are required.';
    sections.monetization = 'Default: no paid spending, no live ads or real purchases in automated environments.';
    sections.technicalArchitecture = `Target platforms: ${platforms.join(', ')}. Engine selection: ${game.engine === 'auto' ? 'to be recommended after real engine discovery' : game.engine}.`;
    sections.performanceBudgets = 'No measured performance yet; define device tiers and budgets before claiming mobile quality.'; sections.testing = 'Validation requires automated tests and human playtesting; a concept or document is not a playable build.';
    sections.releasePlan = 'Release preparation only; no public submission or publishing without explicit owner authorization.';
    const assumptions = ['This GDD draft is generated deterministically from the owner prompt; it is not AI-authored detailed design and does not claim a playable build.', `Scope baseline: platforms ${platforms.join(', ')}, engine ${game.engine}.`, 'Creative choices, asset licenses, budgets and engine capabilities still need confirmation before production.'];
    const id = `gdd_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO game_design_docs (id,game_id,version,sections_json,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id, gameId, version, JSON.stringify({ sections, assumptions }), 'draft', at, at);
    return this.getGdd(id);
  }
  #engineView(r) { return { id: r.id, adapterKey: r.adapter_key, name: r.name, version: r.version ?? null, installPath: r.install_path || null, status: r.status, capabilities: parse(r.capabilities_json, {}), detectedAt: r.detected_at, updatedAt: r.updated_at }; }
  listEngines() { return this.db.prepare('SELECT * FROM game_engine_registry ORDER BY adapter_key, install_path').all().map((r) => this.#engineView(r)); }
  discoverEngines() {
    const found = this.engineDiscover(); const at = now();
    for (const d of found) {
      const id = `eng_${d.adapterKey}_${Math.abs([...String(d.installPath || 'none')].reduce((h, ch) => ((h * 31 + ch.charCodeAt(0)) >>> 0), 7))}`;
      this.db.prepare(`INSERT INTO game_engine_registry (id,adapter_key,name,version,install_path,status,capabilities_json,detected_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(adapter_key, install_path) DO UPDATE SET name=excluded.name, version=excluded.version, status=CASE WHEN game_engine_registry.status='configured' AND excluded.status='detected' THEN 'configured' ELSE excluded.status END, capabilities_json=excluded.capabilities_json, detected_at=excluded.detected_at, updated_at=excluded.updated_at`).run(id, d.adapterKey, d.name, d.version ?? null, d.installPath ?? '', d.status ?? 'detected', JSON.stringify(d.capabilities ?? {}), at, at);
    }
    return this.listEngines();
  }
  setEngineConfigured(id, configured) {
    const row = this.db.prepare('SELECT * FROM game_engine_registry WHERE id = ?').get(id); if (!row) throw new Error('engine registry entry not found');
    if (row.status === 'not_detected') throw new Error('an undetected engine cannot be configured');
    const status = configured ? 'configured' : 'detected'; const at = now();
    this.db.prepare('UPDATE game_engine_registry SET status=?, updated_at=? WHERE id=?').run(status, at, id);
    return this.#engineView(this.db.prepare('SELECT * FROM game_engine_registry WHERE id=?').get(id));
  }
}
