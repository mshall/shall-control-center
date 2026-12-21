// V6 Game Studio foundation — project/GDD drafts, engine adapter registry and
// non-mutating local engine discovery. No engine project is executed or edited.
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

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
export const GAME_CREATIVE_CATEGORIES = ['2d_visuals','3d','characters','animation','audio','visuals','assets','ui'];
export const GAME_COST_CLASSES = ['free','subscription','metered'];
const DEFAULT_PROVIDERS = [
  { id: 'prov_shall_canvas', name: 'Shall procedural canvas kit', categories: ['2d_visuals','ui'], license: 'Original code authored for this repository; no third-party assets.', costClass: 'free', integrationKey: 'local_canvas', status: 'available', notes: 'Local procedural shapes, levels and UI; no external network or asset marketplace.' },
  { id: 'prov_shall_webaudio', name: 'Shall WebAudio synthesis', categories: ['audio'], license: 'Original procedural audio code; no third-party samples.', costClass: 'free', integrationKey: 'webaudio_synth', status: 'available', notes: 'Synthesized original cues; audio is optional and requires user gesture.' },
  { id: 'prov_owner_assets', name: 'Owner-supplied assets', categories: ['3d','characters','animation','audio','visuals','assets'], license: 'Owner must confirm rights per asset.', costClass: 'free', integrationKey: 'owner_supplied', status: 'catalog_only', notes: 'Import pipeline not implemented yet; recorded for planning only.' },
  { id: 'prov_external_marketplace', name: 'External creative marketplace (not connected)', categories: ['3d','characters','animation','audio','assets'], license: 'Terms not reviewed; no account connected.', costClass: 'metered', integrationKey: null, status: 'disabled', notes: 'No external provider is connected and no paid calls are made.' },
];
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
  constructor(db, { engineDiscover = detectInstalledEngines, dataDir = null } = {}) { this.db = db; this.engineDiscover = engineDiscover; this.dataDir = dataDir || null; }
  #gameRow(id) { return this.db.prepare('SELECT * FROM game_projects WHERE id = ?').get(id) ?? null; }
  #gameView(r) { return { id: r.id, projectId: r.project_id, name: r.name, concept: r.concept, genre: r.genre ?? null, platforms: parse(r.platforms_json, []), engine: r.engine, status: r.status, workspaceRef: r.workspace_ref ?? null, createdAt: r.created_at, updatedAt: r.updated_at }; }
  createGame({ projectId, name, concept, genre = null, platforms = ['android','ios'], engine = 'auto' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const cleanName = text(name, 'name', 160, true); const cleanConcept = text(concept, 'concept', 8000, true);
    const cleanGenre = text(genre, 'genre', 120);
    if (!Array.isArray(platforms) || !platforms.length || platforms.length > GAME_PLATFORMS.length || platforms.some((p) => !GAME_PLATFORMS.includes(p))) throw new Error(`platforms must be a non-empty list from ${GAME_PLATFORMS.join(', ')}`);
    if (!GAME_ENGINES.includes(engine)) throw new Error(`engine must be one of ${GAME_ENGINES.join(', ')}`);
    const id = `gp_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO game_projects (id,project_id,name,concept,genre,platforms_json,engine,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, projectId, cleanName, cleanConcept, cleanGenre, JSON.stringify([...new Set(platforms)]), engine, 'concept', at, at);
    this.db.prepare('INSERT OR IGNORE INTO game_budgets (game_id,monthly_limit_cents,spent_cents,currency,updated_at) VALUES (?,?,?,?,?)').run(id, 0, 0, 'USD', at);
    const gdd = this.generateGdd(id);
    this.scaffoldGame(id);
    return { ...this.getGame(id), latestGdd: gdd };
  }
  listGames({ projectId = null } = {}) {
    const rows = projectId ? this.db.prepare('SELECT * FROM game_projects WHERE project_id = ? ORDER BY created_at DESC, rowid DESC').all(projectId) : this.db.prepare('SELECT * FROM game_projects ORDER BY created_at DESC, rowid DESC LIMIT 200').all();
    return rows.map((r) => { const gdd = this.listGdd(r.id)[0] ?? null; return { ...this.#gameView(r), gddVersionCount: this.db.prepare('SELECT COUNT(*) c FROM game_design_docs WHERE game_id = ?').get(r.id).c, latestGdd: gdd, budget: this.getBudget(r.id) }; });
  }
  getGame(id) { const row = this.#gameRow(id); if (!row) return null; const docs = this.listGdd(id); return { ...this.#gameView(row), gddVersions: docs.map((d) => ({ id: d.id, version: d.version, status: d.status, createdAt: d.createdAt })), latestGdd: docs[0] ?? null, budget: this.getBudget(id) }; }
  #gddView(r) { const parsed = parse(r.sections_json, { sections: {}, assumptions: [] }); return { id: r.id, gameId: r.game_id, version: r.version, status: r.status, sections: parsed.sections ?? {}, assumptions: parsed.assumptions ?? [], traceability: parse(r.traceability_json, {}), approvedAt: r.approved_at ?? null, approvedBy: r.approved_by ?? null, ownerNote: r.owner_note ?? null, createdAt: r.created_at, updatedAt: r.updated_at }; }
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
    const traceability = { source: 'owner_concept_prompt', gameId, inputConcept: game.concept, engineAtGeneration: game.engine, platforms, generatedAt: at, generationMode: 'deterministic_scaffold', note: 'Sections are placeholders derived from the owner concept, not AI-authored design or a production approval.' };
    this.db.prepare('INSERT INTO game_design_docs (id,game_id,version,sections_json,status,created_at,updated_at,traceability_json) VALUES (?,?,?,?,?,?,?,?)').run(id, gameId, version, JSON.stringify({ sections, assumptions }), 'draft', at, at, JSON.stringify(traceability));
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

  approveGdd(id, { userId, note = null } = {}) {
    const row = this.db.prepare('SELECT * FROM game_design_docs WHERE id = ?').get(id); if (!row) throw new Error('GDD not found');
    if (!userId || !this.db.prepare('SELECT id FROM users WHERE id = ?').get(userId)) throw new Error('approving owner not found');
    const latest = this.db.prepare('SELECT COALESCE(MAX(version),0) v FROM game_design_docs WHERE game_id = ?').get(row.game_id).v;
    if (row.version !== latest) throw new Error('only the latest GDD draft can be approved');
    if (row.status === 'approved') return this.getGdd(id);
    const cleanNote = text(note, 'owner note', 2000); const at = now();
    this.db.prepare("UPDATE game_design_docs SET status='approved', approved_at=?, approved_by=?, owner_note=?, updated_at=? WHERE id=?").run(at, userId, cleanNote, at, id);
    this.db.prepare("UPDATE game_projects SET status='gdd_approved', updated_at=? WHERE id=?").run(at, row.game_id);
    const game = this.getGame(row.game_id); if (game?.workspaceRef) this.#writeWorkspace(row.game_id);
    return this.getGdd(id);
  }

  /** Create a private, isolated data-dir workspace containing only JSON/Markdown. */
  scaffoldGame(gameId) {
    const game = this.getGame(gameId); if (!game) throw new Error('game project not found');
    if (!this.dataDir) return { created: false, workspaceRef: null, reason: 'runtime dataDir not configured for this service instance' };
    if (!/^gp_[A-Za-z0-9-]+$/.test(gameId)) throw new Error('invalid game id for workspace');
    const base = resolve(this.dataDir, 'game-projects'); const dir = resolve(base, gameId); if (!(dir === base || dir.startsWith(base + sep))) throw new Error('workspace escapes game data directory');
    mkdirSync(dir, { recursive: true }); this.db.prepare('UPDATE game_projects SET workspace_ref=? WHERE id=?').run(`game-projects/${gameId}`, gameId); this.#writeWorkspace(gameId);
    return { created: true, workspaceRef: `game-projects/${gameId}` };
  }
  #writeWorkspace(gameId) {
    if (!this.dataDir) return;
    const game = this.getGame(gameId); if (!game) return; const gdd = game.latestGdd;
    const base = resolve(this.dataDir, 'game-projects'); const dir = resolve(base, gameId); if (!dir.startsWith(base + sep)) throw new Error('workspace escapes game data directory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'game-project.json'), JSON.stringify({ id: game.id, projectId: game.projectId, name: game.name, concept: game.concept, genre: game.genre, platforms: game.platforms, engine: game.engine, status: game.status, workspaceRef: `game-projects/${gameId}`, generatedAt: now(), boundary: 'Design scaffold only; no engine project, code generation or playable build yet.' }, null, 2) + '\n');
    writeFileSync(join(dir, 'README.md'), `# ${game.name}\n\nPrivate game design workspace generated by Shall Control Center.\n\n- Engine: ${game.engine}\n- Platforms: ${game.platforms.join(', ')}\n- GDD: ${gdd ? `v${gdd.version} (${gdd.status})` : 'none'}\n\nThis is an isolated design scaffold, not an engine project or playable build. No asset is downloaded.\n`);
    if (gdd) { writeFileSync(join(dir, `GDD-v${gdd.version}.md`), `# ${game.name} — GDD v${gdd.version} (${gdd.status})\n\n${Object.entries(gdd.sections).map(([k, v]) => `## ${k}\n\n${v}\n`).join('\n')}\n## Assumptions\n\n${(gdd.assumptions || []).map((a) => `- ${a}`).join('\n')}\n`); writeFileSync(join(dir, 'latest-gdd.json'), JSON.stringify(gdd, null, 2) + '\n'); }
  }

  #budgetView(gameId) {
    this.db.prepare('INSERT OR IGNORE INTO game_budgets (game_id,monthly_limit_cents,spent_cents,currency,updated_at) VALUES (?,?,?,?,?)').run(gameId, 0, 0, 'USD', now());
    const r = this.db.prepare('SELECT * FROM game_budgets WHERE game_id = ?').get(gameId);
    return { gameId, monthlyLimitCents: r.monthly_limit_cents, spentCents: r.spent_cents, remainingCents: Math.max(0, r.monthly_limit_cents - r.spent_cents), currency: r.currency, updatedAt: r.updated_at };
  }
  getBudget(gameId) { const game = this.#gameRow(gameId); if (!game) throw new Error('game project not found'); return this.#budgetView(gameId); }
  setBudget(gameId, { monthlyLimitCents } = {}) {
    const game = this.#gameRow(gameId); if (!game) throw new Error('game project not found');
    if (!Number.isInteger(monthlyLimitCents) || monthlyLimitCents < 0 || monthlyLimitCents > 10_000_000) throw new Error('monthlyLimitCents must be an integer between 0 and 10,000,000');
    const at = now(); this.db.prepare('INSERT INTO game_budgets (game_id,monthly_limit_cents,spent_cents,currency,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET monthly_limit_cents=excluded.monthly_limit_cents, updated_at=excluded.updated_at').run(gameId, monthlyLimitCents, 0, 'USD', at);
    return this.#budgetView(gameId);
  }
  checkCostIntent(gameId, { amountCents, category = 'general', description = null } = {}) {
    const game = this.#gameRow(gameId); if (!game) throw new Error('game project not found');
    if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > 10_000_000) throw new Error('amountCents must be an integer between 1 and 10,000,000');
    const cleanCategory = text(category, 'category', 120) || 'general'; const cleanDescription = text(description, 'description', 1000);
    const budget = this.#budgetView(gameId); const allowed = amountCents <= budget.remainingCents; const at = now();
    this.db.prepare('INSERT INTO game_cost_events (id,game_id,kind,amount_cents,category,description,created_at) VALUES (?,?,?,?,?,?,?)').run(`gce_${randomUUID().slice(0, 12)}`, gameId, allowed ? 'estimate' : 'denied', amountCents, cleanCategory, cleanDescription, at);
    return allowed ? { allowed: true, decision: 'allow_estimate', reason: `$${(amountCents / 100).toFixed(2)} fits within remaining game budget; this is a non-charging estimate only.`, budget: this.#budgetView(gameId) } : { allowed: false, decision: 'deny', reason: `Cost $${(amountCents / 100).toFixed(2)} exceeds remaining game budget $${(budget.remainingCents / 100).toFixed(2)}; no paid provider was called.`, budget };
  }
  listCostEvents(gameId) { const game = this.#gameRow(gameId); if (!game) throw new Error('game project not found'); return this.db.prepare('SELECT * FROM game_cost_events WHERE game_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100').all(gameId).map((e) => ({ id: e.id, gameId: e.game_id, kind: e.kind, amountCents: e.amount_cents, category: e.category, description: e.description, createdAt: e.created_at })); }

  #ensureProviders() {
    for (const p of DEFAULT_PROVIDERS) { this.db.prepare('INSERT OR IGNORE INTO game_creative_providers (id,name,categories_json,license,cost_class,integration_key,status,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(p.id, p.name, JSON.stringify(p.categories), p.license, p.costClass, p.integrationKey, p.status, p.notes, now(), now()); }
  }
  #providerView(r) { return { id: r.id, name: r.name, categories: parse(r.categories_json, []), license: r.license, costClass: r.cost_class, integrationKey: r.integration_key, status: r.status, connected: r.status === 'available' || r.status === 'configured', notes: r.notes, createdAt: r.created_at, updatedAt: r.updated_at }; }
  listCreativeProviders() { this.#ensureProviders(); return this.db.prepare("SELECT * FROM game_creative_providers ORDER BY CASE status WHEN 'available' THEN 0 WHEN 'configured' THEN 1 WHEN 'catalog_only' THEN 2 ELSE 3 END, name").all().map((r) => this.#providerView(r)); }
  registerCreativeProvider({ name, categories, license = null, costClass = 'free', notes = null } = {}) {
    const cleanName = text(name, 'name', 160, true); if (!Array.isArray(categories) || !categories.length || categories.some((c) => !GAME_CREATIVE_CATEGORIES.includes(c))) throw new Error(`categories must be a non-empty list from ${GAME_CREATIVE_CATEGORIES.join(', ')}`);
    if (!GAME_COST_CLASSES.includes(costClass)) throw new Error(`costClass must be one of ${GAME_COST_CLASSES.join(', ')}`);
    const cleanLicense = text(license, 'license', 1000); const cleanNotes = text(notes, 'notes', 2000); const at = now(); const id = `prov_${randomUUID().slice(0, 12)}`;
    try { this.db.prepare('INSERT INTO game_creative_providers (id,name,categories_json,license,cost_class,integration_key,status,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, cleanName, JSON.stringify([...new Set(categories)]), cleanLicense, costClass, null, 'catalog_only', cleanNotes, at, at); } catch (error) { if (/UNIQUE constraint failed/i.test(String(error.message))) throw new Error('a creative provider with this name already exists'); throw error; }
    return this.#providerView(this.db.prepare('SELECT * FROM game_creative_providers WHERE id = ?').get(id));
  }

}
