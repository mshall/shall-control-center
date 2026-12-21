// V6 Game Studio foundation — project/GDD drafts, engine adapter registry and
// non-mutating local engine discovery. No engine project is executed or edited.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { buildGodotReferenceFiles } from './godotReference.js';

function writeGodotPresets(dir) {
  const common = ['runnable=true', 'dedicated_server=false', 'custom_features=""', 'export_filter="all_resources"', 'include_filter="*.ttf,*.txt"', 'exclude_filter="verify.gd,verify_external.gd,verify_world.gd"', 'encryption_include_filters=""', 'encryption_exclude_filters=""', 'encrypt_pck=false', 'encrypt_directory=false', 'script_export_mode=2'];
  const web = ['[preset.0]', 'name="Web"', 'platform="Web"', ...common, 'export_path="build/web/index.html"', '', '[preset.0.options]', 'custom_template/debug=""', 'custom_template/release=""', 'variant/extensions_support=false', 'variant/thread_support=false', 'vram_texture_compression/for_desktop=true', 'vram_texture_compression/for_mobile=false', 'html/export_icon=true', 'html/custom_html_shell=""', 'html/head_include=""', 'html/canvas_resize_policy=2', 'html/focus_canvas_on_start=true', 'html/experimental_virtual_keyboard=false', 'progressive_web_app/enabled=false', ''].join('\n');
  const mac = ['[preset.1]', 'name="macOS"', 'platform="macOS"', ...common, 'export_path="build/macos/LanternMeadows.app"', '', '[preset.1.options]', 'custom_template/debug=""', 'custom_template/release=""', 'application/bundle_identifier="com.shall.controlcenter.lanternmeadows"', 'application/short_version="1.0.0"', 'application/version="1.0.0"', 'application/name="Lantern Meadows"', 'codesign/codesign=1', 'codesign/identity="-"', 'codesign/entitlements/allow_jit_code_execution=true', 'codesign/entitlements/allow_unsigned_executable_memory=true', ''].join('\n');
  writeFileSync(join(dir, 'export_presets.cfg'), web + '\n' + mac);
}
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
const GAME_WORKFORCE_ROLES = [
  { slug: 'game_director', name: 'Game Director', discipline: 'Leadership', description: 'Owns creative vision, scope and final design coherence.', responsibilities: ['Protect the game vision and scope', 'Resolve cross-discipline design tradeoffs'], capabilities: ['vision', 'scope_governance', 'review'] },
  { slug: 'producer', name: 'Producer', discipline: 'Production', description: 'Plans milestones, dependencies, risks and owner checkpoints.', responsibilities: ['Maintain milestone plan and risks', 'Coordinate approvals and delivery checkpoints'], capabilities: ['planning', 'risk', 'coordination'] },
  { slug: 'game_designer', name: 'Game Designer', discipline: 'Design', description: 'Designs core loops, levels, progression and validation goals.', responsibilities: ['Specify gameplay loop and levels', 'Define acceptance criteria for playtests'], capabilities: ['game_design', 'level_design', 'balance'] },
  { slug: 'narrative_designer', name: 'Narrative Designer', discipline: 'Design', description: 'Shapes story, characters, world voice and localized copy.', responsibilities: ['Write narrative beats and dialogue', 'Review localization and tone'], capabilities: ['writing', 'localization', 'character_voice'] },
  { slug: 'gameplay_engineer', name: 'Gameplay Engineer', discipline: 'Engineering', description: 'Implements gameplay systems, controls, saves and performance work.', responsibilities: ['Implement and test gameplay code', 'Profile performance and fix defects'], capabilities: ['code', 'testing', 'performance'] },
  { slug: 'technical_artist', name: 'Technical Artist', discipline: 'Art & Tech', description: 'Bridges art direction with tools, shaders, rigs and asset constraints.', responsibilities: ['Define asset pipelines and constraints', 'Validate visual quality and runtime budgets'], capabilities: ['pipeline', 'shaders', 'optimization'] },
  { slug: 'character_artist', name: 'Character Artist', discipline: 'Art', description: 'Creates original characters and consistent visual identity.', responsibilities: ['Create character sheets and variants', 'Check silhouette and readability'], capabilities: ['character_art', 'color', 'silhouette'] },
  { slug: 'environment_artist', name: 'Environment Artist', discipline: 'Art', description: 'Builds worlds, props and environmental composition.', responsibilities: ['Design level environments and props', 'Verify readable traversal and landmarks'], capabilities: ['world_building', 'composition', 'lighting'] },
  { slug: 'animator', name: 'Animator', discipline: 'Art', description: 'Creates motion clips and validates timing and feel.', responsibilities: ['Author gameplay animation clips', 'Check loops, timing and state transitions'], capabilities: ['animation', 'timing', 'motion_review'] },
  { slug: 'audio_designer', name: 'Audio Designer', discipline: 'Audio', description: 'Designs sound cues, music direction and mix constraints.', responsibilities: ['Create cue and music direction', 'Check loudness and audio accessibility'], capabilities: ['sound_design', 'music', 'mixing'] },
  { slug: 'qa_tester', name: 'QA Tester', discipline: 'Quality', description: 'Tests flows, edge cases, accessibility and device behaviour.', responsibilities: ['Execute playtest and regression checks', 'Report reproducible evidence and risks'], capabilities: ['testing', 'accessibility', 'device_qa'] },
  { slug: 'release_manager', name: 'Release Manager', discipline: 'Production', description: 'Prepares release checklists, store materials and rollback plans.', responsibilities: ['Maintain release checklist and evidence', 'Verify signing/store prerequisites'], capabilities: ['release', 'compliance', 'rollback'] },
];
const MONETIZATION_PRODUCTS = [
  { id: 'twilight_frame', name: 'Twilight Frame', kind: 'cosmetic_frame', priceSparks: 6, description: 'Sandbox cosmetic frame preview entitlement; not a real purchase.' },
  { id: 'lantern_trail', name: 'Lantern Trail', kind: 'cosmetic_effect', priceSparks: 4, description: 'Sandbox cosmetic trail entitlement; not a real purchase.' },
];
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
  constructor(db, { engineDiscover = detectInstalledEngines, dataDir = null, godotRun = spawnSync } = {}) { this.db = db; this.engineDiscover = engineDiscover; this.dataDir = dataDir || null; this.godotRun = godotRun; }
  #gameRow(id) { return this.db.prepare('SELECT * FROM game_projects WHERE id = ?').get(id) ?? null; }
  #gameView(r) { return { id: r.id, projectId: r.project_id, name: r.name, concept: r.concept, genre: r.genre ?? null, platforms: parse(r.platforms_json, []), engine: r.engine, status: r.status, workspaceRef: r.workspace_ref ?? null, engineProjectRef: r.engine_project_ref ?? null, engineExportRef: r.engine_export_ref ?? null, playDefaults: { worldAssetId: r.default_world_asset_id ?? null, characterAssetId: r.default_character_asset_id ?? null, animationAssetId: r.default_animation_asset_id ?? null, audioAssetId: r.default_audio_asset_id ?? null, cinematicAssetId: r.default_cinematic_asset_id ?? null }, createdAt: r.created_at, updatedAt: r.updated_at }; }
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
    writeFileSync(join(dir, 'game-project.json'), JSON.stringify({ id: game.id, projectId: game.projectId, name: game.name, concept: game.concept, genre: game.genre, platforms: game.platforms, engine: game.engine, status: game.status, workspaceRef: `game-projects/${gameId}`, generatedAt: now(), boundary: 'Design workspace plus optional Godot 4 project scaffold under godot/; no engine export or finished playable build claim.' }, null, 2) + '\n');
    writeFileSync(join(dir, 'README.md'), `# ${game.name}\n\nPrivate game design workspace generated by Shall Control Center.\n\n- Engine: ${game.engine}\n- Platforms: ${game.platforms.join(', ')}\n- GDD: ${gdd ? `v${gdd.version} (${gdd.status})` : 'none'}\n\nThis is an isolated design scaffold, not an engine project or playable build. No asset is downloaded.\n`);
    if (gdd) { writeFileSync(join(dir, `GDD-v${gdd.version}.md`), `# ${game.name} — GDD v${gdd.version} (${gdd.status})\n\n${Object.entries(gdd.sections).map(([k, v]) => `## ${k}\n\n${v}\n`).join('\n')}\n## Assumptions\n\n${(gdd.assumptions || []).map((a) => `- ${a}`).join('\n')}\n`); writeFileSync(join(dir, 'latest-gdd.json'), JSON.stringify(gdd, null, 2) + '\n'); }
  }

  /** Generate a small real Godot 4 project scaffold (2D lights demo) for a Godot-targeted game.
   *  It is locally editable and can be run by the engine; not a full production/export build. */
  createGodotProject(gameId) {
    const game = this.getGame(gameId); if (!game) throw new Error('game project not found'); if (!this.dataDir) throw new Error('runtime dataDir is not configured for engine scaffolding'); if (game.engine !== 'godot') throw new Error('game engine must be godot to create a Godot project'); if (!/^gp_[A-Za-z0-9-]+$/.test(gameId)) throw new Error('invalid game id for engine project');
    const configured = this.db.prepare("SELECT * FROM game_engine_registry WHERE adapter_key='godot' AND status='configured' ORDER BY updated_at DESC LIMIT 1").get(); if (!configured) throw new Error('configure a detected Godot engine in the registry before creating a Godot project');
    const base = resolve(this.dataDir, 'game-projects'); const gameDir = resolve(base, gameId); const dir = resolve(gameDir, 'godot'); if (!(dir === base || dir.startsWith(base + sep)) || !(gameDir === base || gameDir.startsWith(base + sep))) throw new Error('engine workspace escapes game data directory'); mkdirSync(dir, { recursive: true });
    const profile = this.getPlayProfile(gameId); const activeWorld = profile.world?.spec?.world ?? null; const walls = Array.isArray(activeWorld?.walls) ? activeWorld.walls : []; const fireflies = Array.isArray(activeWorld?.fireflies) ? activeWorld.fireflies : [[220, 110], [360, 150], [460, 240]]; const startPoint = activeWorld?.start ?? { x: 120, y: 180 }; const exitRect = activeWorld?.exit ?? { x: 574, y: 142, w: 42, h: 42 }; const worldRef = profile.world?.name ?? null;
    const safeTitle = game.name.replace(/[^\p{L}\p{N} .,:;!?()\-]/gu, ' ').trim() || 'Shall Game'; const title = JSON.stringify(safeTitle);
    const projectGodot = ['config_version=5', '', '[application]', `config/name=${title}`, 'run/main_scene="res://main.tscn"', 'config/features=PackedStringArray("4.8", "GL Compatibility")', '', '[display]', 'window/size/viewport_width=640', 'window/size/viewport_height=360', 'window/size/window_width_override=960', 'window/size/window_height_override=540', 'window/stretch/mode="canvas_items"', '', '[rendering]', 'renderer/rendering_method="gl_compatibility"', 'renderer/rendering_method.mobile="gl_compatibility"', ''].join('\n');
    const mainScene = ['[gd_scene load_steps=2 format=3]', '', '[ext_resource type="Script" path="res://main.gd" id="1"]', '', '[node name="Main" type="Node2D"]', 'script = ExtResource("1")', ''].join('\n');
    const wallList = walls.map((w) => `Rect2(${w.map((v) => Number(v)).join(', ')})`).join(', '); const lightList = fireflies.map((f) => `Vector2(${f.map((v) => Number(v)).join(', ')})`).join(', ');
    const mainGd = ['extends Node2D', '', `const GAME_TITLE = ${title}`, `var world_ref := ${JSON.stringify(worldRef ?? 'scaffold-default')}`, 'var speed := 220.0', `var player := Vector2(${Number(startPoint.x)}, ${Number(startPoint.y)})`, `var start_position := Vector2(${Number(startPoint.x)}, ${Number(startPoint.y)})`, `var moved_reported := false`, `var fireflies: Array[Vector2] = [${lightList}]`, 'var start_fireflies: Array[Vector2] = []', `var walls: Array[Rect2] = [${wallList}]`, `var exit_rect := Rect2(${Number(exitRect.x)}, ${Number(exitRect.y)}, ${Number(exitRect.w)}, ${Number(exitRect.h)})`, 'var collected := 0', 'var done := false', 'var elapsed := 0.0', '', 'func _ready() -> void:', '    print("SHALL_GODOT_SCAFFOLD_OK: " + GAME_TITLE)', '    start_fireflies = fireflies.duplicate()', '    _publish_trace()', '    set_process(true)', '', 'func _publish_trace() -> void:', '    if Engine.has_singleton("JavaScriptBridge"):', '        var js = Engine.get_singleton("JavaScriptBridge")', '        var rem := ""', '        for i in range(fireflies.size()):', '            if fireflies[i] != Vector2(-1, -1):', '                rem += str(i) + ","', '        js.eval("window.__shallGodotTrace = {x: %.3f, y: %.3f, collected: %d, done: %s, remaining: [%s]};" % [player.x, player.y, collected, str(done).to_lower(), rem])', '', 'func _blocked(pos: Vector2) -> bool:', '    if pos.x < 20.0 or pos.x > 620.0 or pos.y < 20.0 or pos.y > 340.0:', '        return true', '    for wall in walls:', '        if wall.grow(12.0).has_point(pos):', '            return true', '    return false', '', 'func _process(delta: float) -> void:', '    if done and Input.is_key_pressed(KEY_R):', '        _restart()', '    if not done:', '        elapsed += delta', '        var direction := Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down")', '        var step := direction * speed * delta', '        var next := Vector2(player.x + step.x, player.y)', '        if not _blocked(next):', '            player.x = next.x', '        next = Vector2(player.x, player.y + step.y)', '        if not _blocked(next):', '            player.y = next.y', '        if not moved_reported and player.distance_to(start_position) > 5.0:', '            moved_reported = true', '            print("SHALL_GODOT_PLAYER_MOVED: %s" % str(player))', '        for i in range(fireflies.size()):', '            if fireflies[i] != Vector2(-1, -1) and player.distance_to(fireflies[i]) < 22.0:', '                fireflies[i] = Vector2(-1, -1)', '                collected += 1', '        if collected >= fireflies.size() and exit_rect.grow(10.0).has_point(player):', '            done = true', '            print("SHALL_GODOT_SCAFFOLD_COMPLETE after %.1fs" % elapsed)', '        queue_redraw()', '    _publish_trace()', '    if Input.is_action_just_pressed("ui_cancel"):', '        get_tree().quit()', '', 'func _restart() -> void:',
    '    player = start_position',
    '    fireflies = start_fireflies.duplicate()',
    '    collected = 0',
    '    done = false',
    '    elapsed = 0.0',
    '    moved_reported = false',
    '    print("SHALL_GODOT_SCAFFOLD_REPLAY")',
    '    _publish_trace()',
    '    queue_redraw()',
    '',
    'func _draw() -> void:',
    '    draw_rect(Rect2(0, 0, 640, 360), Color("#f5eddf"))', '    draw_rect(Rect2(16, 16, 608, 328), Color("#e3d2b5"), false, 2.0)', '    for wall in walls:', '        draw_rect(wall, Color("#5c6b43"))', '    draw_rect(exit_rect, Color("#8a6b4a"))', '    for light in fireflies:', '        if light != Vector2(-1, -1):', '            draw_circle(light, 9.0, Color("#ffb347"))', '    draw_circle(player, 12.0, Color("#c96b32"))', '    draw_string(ThemeDB.fallback_font, Vector2(20, 24), "Lights: %d / %d   |   arrows move, Esc quits" % [collected, fireflies.size()], HORIZONTAL_ALIGNMENT_LEFT, -1, 14, Color("#4d3b2e"))',
    '    if done:',
    '        draw_rect(Rect2(146, 138, 348, 92), Color("#f5eddfef"))',
    '        draw_rect(Rect2(146, 138, 348, 92), Color("#c9b99c"), false, 1.5)',
    '        draw_string(ThemeDB.fallback_font, Vector2(184, 180), "Lights complete!", HORIZONTAL_ALIGNMENT_LEFT, -1, 28, Color("#4d3b2e"))',
    '        draw_string(ThemeDB.fallback_font, Vector2(154, 206), "Press R to replay · Esc to quit", HORIZONTAL_ALIGNMENT_LEFT, -1, 14, Color("#6b5744"))',
    ''].join('\n');
    const verifyGd = ['extends SceneTree', 'func _init() -> void:', '    _run.call_deferred()', '', 'func _run() -> void:', '    await process_frame', '    var scene = load("res://main.tscn").instantiate()', '    root.add_child(scene)', '    await process_frame', '    for light in scene.fireflies:', '        scene.player = light', '        scene._process(0.016)', '    scene.player = scene.exit_rect.get_center()', '    scene._process(0.016)', '    print("SHALL_GODOT_SELFTEST_DONE done=%s collected=%s" % [scene.done, scene.collected])', '    quit(0 if scene.done else 1)', ''].join('\n');
    writeFileSync(join(dir, 'project.godot'), projectGodot); writeFileSync(join(dir, 'main.tscn'), mainScene); writeFileSync(join(dir, 'main.gd'), mainGd); writeFileSync(join(dir, 'verify.gd'), verifyGd); writeFileSync(join(dir, 'world.json'), JSON.stringify({ source: worldRef ? 'active_generated_world' : 'scaffold_default', world: activeWorld, fallbackFireflies: activeWorld ? null : fireflies }, null, 2) + '\n');
    writeFileSync(join(dir, 'README.md'), `# ${safeTitle} — Godot 4 project scaffold\n\nGenerated by Shall Control Center for game \`${gameId}\` using configured Godot ${configured.version ?? 'unknown'}.\n\nWorld source: ${worldRef ? `active generated world “${worldRef}”` : 'scaffold default (no active generated world)'}.\n\nRun locally: \`godot --path .\` (arrow keys move; collect all lights then reach the exit; Esc quits). This is an editable minimal 2D Godot demo (not the full Lantern Meadows web slice), and not an exported/published build. No export preset/templates are created by this scaffold.\n\nHeadless self-test: \`godot --headless --path . --script res://verify.gd\` moves the test player through each firefly and the exit, prints SHALL_GODOT_SELFTEST_DONE and exits 0 only when the objective logic completes. This is a scripted logic check, not real input automation.\n`);
    const ref = `game-projects/${gameId}/godot`; this.db.prepare('UPDATE game_projects SET engine_project_ref=?, updated_at=? WHERE id=?').run(ref, now(), gameId);
    return { created: true, gameId, engine: 'godot', engineProjectRef: ref, engineVersion: configured.version ?? null, files: ['project.godot', 'main.tscn', 'main.gd', 'verify.gd', 'world.json', 'README.md'], worldUsed: worldRef, fireflies: fireflies.length, walls: walls.length, engineValidated: false, boundary: 'Real editable Godot 4 project scaffold using active generated world geometry when pinned; run/verify with the local engine. Not a finished production game, export preset, web/Android/iOS export or store build.' };
  }

  /** Generate the separate full three-level Lantern Meadows reference Godot project. */
  createGodotReferenceProject(gameId) {
    const game = this.getGame(gameId); if (!game) throw new Error('game project not found'); if (!this.dataDir) throw new Error('runtime dataDir is not configured for engine scaffolding'); if (game.engine !== 'godot') throw new Error('game engine must be godot to create a Godot reference project'); if (!/^gp_[A-Za-z0-9-]+$/.test(gameId)) throw new Error('invalid game id for engine project');
    const configured = this.db.prepare("SELECT * FROM game_engine_registry WHERE adapter_key='godot' AND status='configured' ORDER BY updated_at DESC LIMIT 1").get(); if (!configured) throw new Error('configure a detected Godot engine in the registry before creating a Godot reference project');
    const base = resolve(this.dataDir, 'game-projects'); const gameDir = resolve(base, gameId); const dir = resolve(gameDir, 'godot-reference'); if (!(dir === base || dir.startsWith(base + sep)) || !(gameDir === base || gameDir.startsWith(base + sep))) throw new Error('reference workspace escapes game data directory'); mkdirSync(dir, { recursive: true });
    const files = buildGodotReferenceFiles({ title: game.name }); for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    const ref = `game-projects/${gameId}/godot-reference`; this.db.prepare('UPDATE game_projects SET engine_project_ref=?, engine_export_ref=NULL, updated_at=? WHERE id=?').run(ref, now(), gameId);
    return { created: true, gameId, mode: 'godot_reference', engine: 'godot', engineProjectRef: ref, engineVersion: configured.version ?? null, files: Object.keys(files), levels: 3, engineValidated: false, parity: 'three-level core: fireflies, walls/exit, wandering shadows, stumbles, timer, classic/twilight palettes, ConfigFile save/resume, restart/next/variant keys; external creative query pipeline for character/anim/audio/cine with safe validation', gaps: ['generated-world query override (world=)', 'Arabic mixed-direction layout polish'], boundary: 'Real Godot 4 three-level reference game project (separate from the minimal generated-world scaffold); requires actual engine run/verification. This replaces the active Godot project and clears any previous export ref until re-exported.' };
  }

  /** Export the generated minimal Godot scaffold to web using the configured local Godot binary/templates. */
  exportGodotWeb(gameId) {
    const game = this.getGame(gameId); if (!game) throw new Error('game project not found'); if (!this.dataDir) throw new Error('runtime dataDir is not configured for Godot export'); if (game.engine !== 'godot') throw new Error('game engine must be godot to export a Godot web build');
    const configured = this.db.prepare("SELECT * FROM game_engine_registry WHERE adapter_key='godot' AND status='configured' ORDER BY updated_at DESC LIMIT 1").get(); if (!configured) throw new Error('configure a detected Godot engine in the registry before exporting'); if (!game.engineProjectRef) throw new Error('create the Godot project scaffold before exporting');
    const base = resolve(this.dataDir, 'game-projects'); const dir = resolve(this.dataDir, game.engineProjectRef); if (!(dir === base || dir.startsWith(base + sep))) throw new Error('engine export path escapes game data directory'); if (!existsSync(join(dir, 'project.godot'))) throw new Error('Godot project scaffold files are missing; create/refresh the Godot project first');
    writeGodotPresets(dir);
    const webDir = join(dir, 'build', 'web'); mkdirSync(webDir, { recursive: true }); const out = join(webDir, 'index.html'); const installPath = configured.install_path || ''; const binary = installPath.endsWith('.app') ? join(installPath, 'Contents', 'MacOS', 'Godot') : (process.env.GODOT_BIN || 'godot');
    const result = this.godotRun(binary, ['--headless', '--path', dir, '--export-release', 'Web', out], { encoding: 'utf8', timeout: 90000 });
    if (result.error) throw new Error(`Godot web export failed to run: ${result.error.message}`); if (result.status !== 0) throw new Error(`Godot web export failed (code ${result.status}): ${String(result.stderr || result.stdout || '').slice(-600)}`);
    for (const required of ['index.html', 'index.js', 'index.wasm', 'index.pck']) if (!existsSync(join(webDir, required))) throw new Error(`Godot web export is missing ${required} (are 4.8 web export templates installed?)`);
    const referenceMode = existsSync(join(dir, 'levels.json')); const exportRoot = game.engineProjectRef.replace(/\/$/, ''); const files = readdirSync(webDir).sort().map((file) => ({ file, bytes: statSync(join(webDir, file)).size })); const ref = `${exportRoot}/build/web`; this.db.prepare('UPDATE game_projects SET engine_export_ref=?, updated_at=? WHERE id=?').run(ref, now(), gameId);
    return { exported: true, target: 'web', mode: referenceMode ? 'godot_reference' : 'godot_scaffold', engineExportRef: ref, engineVersion: configured.version ?? null, files: files.map((f) => f.file), bytes: files.reduce((sum, f) => sum + f.bytes, 0), boundary: referenceMode ? 'Real Godot 4.8 web export of the three-level Lantern Meadows reference project; serve via local HTTP. Still not a store/physical-device build; Arabic/sound/cinematic/touch/FPS parity remains to be verified.' : 'Real Godot 4.8 web export of the minimal local Godot scaffold; serve via local HTTP. Not the Lantern Meadows web/engine reference game, not an Android/iOS/store/release build; requires Godot export templates installed locally.' };
  }

  /** Export the active Godot project as an ad-hoc signed macOS desktop app using installed templates. */
  exportGodotMacOS(gameId) {
    const game = this.getGame(gameId); if (!game) throw new Error('game project not found'); if (!this.dataDir) throw new Error('runtime dataDir is not configured for Godot export'); if (game.engine !== 'godot') throw new Error('game engine must be godot to export a Godot macOS build');
    const configured = this.db.prepare("SELECT * FROM game_engine_registry WHERE adapter_key='godot' AND status='configured' ORDER BY updated_at DESC LIMIT 1").get(); if (!configured) throw new Error('configure a detected Godot engine in the registry before exporting'); if (!game.engineProjectRef) throw new Error('create the Godot project scaffold before exporting');
    const base = resolve(this.dataDir, 'game-projects'); const dir = resolve(this.dataDir, game.engineProjectRef); if (!(dir === base || dir.startsWith(base + sep))) throw new Error('engine export path escapes game data directory'); if (!existsSync(join(dir, 'project.godot'))) throw new Error('Godot project scaffold files are missing; create/refresh the Godot project first');
    writeGodotPresets(dir);
    const macDir = join(dir, 'build', 'macos'); mkdirSync(macDir, { recursive: true }); const appPath = join(macDir, 'LanternMeadows.app');
    const installPath = configured.install_path || ''; const binary = installPath.endsWith('.app') ? join(installPath, 'Contents', 'MacOS', 'Godot') : (process.env.GODOT_BIN || 'godot');
    const result = this.godotRun(binary, ['--headless', '--path', dir, '--export-release', 'macOS', appPath], { encoding: 'utf8', timeout: 120000 });
    if (result.error) throw new Error(`Godot macOS export failed to run: ${result.error.message}`); if (result.status !== 0) throw new Error(`Godot macOS export failed (code ${result.status}): ${String(result.stderr || result.stdout || '').slice(-600)}`);
    const required = ['Contents/Info.plist', 'Contents/MacOS/Lantern Meadows', 'Contents/Resources/Lantern Meadows.pck']; for (const rel of required) if (!existsSync(join(appPath, rel))) throw new Error(`Godot macOS export is missing ${rel} (are 4.8 macOS export templates installed?)`);
    const codesign = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath], { encoding: 'utf8', timeout: 30000 });
    const files = required.map((rel) => ({ path: rel, bytes: statSync(join(appPath, rel)).size })); const pck = readFileSync(join(appPath, 'Contents/Resources/Lantern Meadows.pck')); const binaryHash = createHash('sha256').update(readFileSync(join(appPath, 'Contents/MacOS/Lantern Meadows'))).digest('hex');
    const referenceMode = existsSync(join(dir, 'levels.json')); const exportRoot = game.engineProjectRef.replace(/\/$/, ''); const ref = `${exportRoot}/build/macos/LanternMeadows.app`; this.db.prepare('UPDATE game_projects SET engine_export_ref=?, updated_at=? WHERE id=?').run(ref, now(), gameId);
    return { exported: true, target: 'macos', mode: referenceMode ? 'godot_reference' : 'godot_scaffold', engineExportRef: ref, engineVersion: configured.version ?? null, files, bytes: files.reduce((sum, f) => sum + f.bytes, 0), bundleId: 'com.shall.controlcenter.lanternmeadows', version: '1.0.0', codesignVerified: codesign.status === 0, codesign: 'ad-hoc local (identity -); not Developer ID notarized', pckSha256: createHash('sha256').update(pck).digest('hex'), executableSha256: binaryHash, boundary: 'Real Godot 4.8 macOS desktop app export with ad-hoc signature of the active Godot project (reference or scaffold), verified local bundle; not Developer ID/notarized, not a store-approved release, not Windows/Linux/Android/iOS engine export and not a full game completion proof.' };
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


  #assetRow(id) { return this.db.prepare('SELECT * FROM game_creative_assets WHERE id = ?').get(id) ?? null; }
  #assetView(r) { if (!r) return null; const spec = parse(r.spec_json, {}); return { id: r.id, gameId: r.game_id, kind: r.kind, name: r.name, version: r.version, status: r.status, spec, svgText: r.svg_text ?? null, createdAt: r.created_at, updatedAt: r.updated_at }; }
  getAsset(id) { return this.#assetView(this.#assetRow(id)); }
  listAssets({ gameId, kind = null } = {}) { const game = this.#gameRow(gameId); if (!game) throw new Error('game project not found'); const rows = kind ? this.db.prepare('SELECT * FROM game_creative_assets WHERE game_id = ? AND kind = ? ORDER BY created_at, rowid').all(gameId, kind) : this.db.prepare('SELECT * FROM game_creative_assets WHERE game_id = ? ORDER BY created_at, rowid').all(gameId); return rows.map((r) => this.#assetView(r)); }
  #saveAsset({ gameId, kind, name, spec, svgText = null }) {
    if (!this.#gameRow(gameId)) throw new Error('game project not found');
    const cleanName = text(name, 'name', 120, true); if (!/^[\p{L}\p{N} _.-]{1,120}$/u.test(cleanName)) throw new Error('name may contain letters, numbers, spaces, dot, underscore or dash');
    const at = now(); const existing = this.db.prepare('SELECT * FROM game_creative_assets WHERE game_id = ? AND kind = ? AND name = ?').get(gameId, kind, cleanName);
    if (existing) { this.db.prepare('UPDATE game_creative_assets SET version = ?, spec_json = ?, svg_text = ?, status = ?, updated_at = ? WHERE id = ?').run(existing.version + 1, JSON.stringify(spec), svgText, 'draft', at, existing.id); return this.getAsset(existing.id); }
    const id = `ast_${randomUUID().slice(0, 12)}`; this.db.prepare('INSERT INTO game_creative_assets (id,game_id,kind,name,version,status,spec_json,svg_text,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, gameId, kind, cleanName, 1, 'draft', JSON.stringify(spec), svgText, at, at);
    return this.getAsset(id);
  }
  #seed(value, fallbackText) { if (value != null && Number.isFinite(Number(value))) return Math.abs(Math.floor(Number(value))) % 1000000; let hash = 2166136261; for (const ch of String(fallbackText)) { hash ^= ch.codePointAt(0); hash = Math.imul(hash, 16777619); } return Math.abs(hash) % 1000000; }
  createCharacter(gameId, { name = 'Ember Fox', palette = 'ember' } = {}) {
    const palettes = { ember: { bg: '#fff3df', body: '#c96b32', dark: '#8f3f1e', eye: '#2b2118', accent: '#ffb347' }, moss: { bg: '#edf4de', body: '#5f8a4e', dark: '#395c35', eye: '#1d2b1b', accent: '#d8e68d' }, moon: { bg: '#e9eef9', body: '#6d7da8', dark: '#3e4c77', eye: '#17213d', accent: '#c8d8ff' } };
    if (!palettes[palette]) throw new Error('palette must be one of ember, moss, moon');
    const cleanName = text(name, 'name', 120, true); const seed = this.#seed(null, cleanName + palette); const p = palettes[palette]; const tail = seed % 2 === 0 ? 'M22 86 Q6 76 14 109 Q27 116 35 98 Z' : 'M20 88 Q4 93 11 115 Q27 119 38 100 Z';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="Original procedural character"><rect width="120" height="120" rx="24" fill="${p.bg}"/><path d="M24 48 L22 16 L48 38 Z M96 48 L98 16 L72 38 Z" fill="${p.dark}"/><path d="${tail}" fill="${p.dark}"/><ellipse cx="60" cy="74" rx="35" ry="33" fill="${p.body}"/><circle cx="47" cy="68" r="4" fill="${p.eye}"/><circle cx="73" cy="68" r="4" fill="${p.eye}"/><path d="M53 83 Q60 90 67 83" fill="none" stroke="${p.eye}" stroke-width="3" stroke-linecap="round"/><circle cx="84" cy="87" r="9" fill="${p.accent}"/><rect x="82" y="85" width="4" height="4" rx="1" fill="${p.bg}"/></svg>`;
    return this.#saveAsset({ gameId, kind: 'character', name: cleanName, spec: { palette, traits: ['fox', 'lantern', `variant-${seed % 5}`], generator: 'procedural_character_v1' }, svgText: svg });
  }
  createWorld(gameId, { name = 'Generated Meadow', theme = 'meadow', seed = null } = {}) {
    if (!['meadow', 'twilight', 'frost'].includes(theme)) throw new Error('theme must be one of meadow, twilight, frost');
    const cleanName = text(name, 'name', 120, true); const s = this.#seed(seed, cleanName + theme); let state = (s + 17) % 2147483647; const rand = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
    const walls = []; const xs = [176, 326, 476]; for (let i = 0; i < xs.length; i++) { const gapY = 86 + Math.floor(rand() * 140); const gapH = 76 + Math.floor(rand() * 24); const topH = Math.max(24, gapY - 56); const bottomY = gapY + gapH; const bottomH = Math.max(24, 344 - bottomY); walls.push([xs[i], 56, 24, topH]); walls.push([xs[i], bottomY, 24, bottomH]); }
    const start = { x: 68, y: Math.floor(150 + rand() * 150) }; const exit = { x: 554, y: 56 + Math.floor(rand() * 210), w: 58, h: 58 };
    const hits = (x, y, r = 14) => walls.some(([wx, wy, ww, wh]) => { const nx = Math.max(wx, Math.min(x, wx + ww)); const ny = Math.max(wy, Math.min(y, wy + wh)); return (x - nx) ** 2 + (y - ny) ** 2 < r * r; });
    const fireflies = []; let guard = 0; while (fireflies.length < 4 && guard++ < 500) { const x = 42 + Math.floor(rand() * 556); const y = 72 + Math.floor(rand() * 254); if (!hits(x, y) && !(x > exit.x - 18 && x < exit.x + exit.w + 18 && y > exit.y - 18 && y < exit.y + exit.h + 18) && !(Math.abs(x - start.x) < 30 && Math.abs(y - start.y) < 30)) fireflies.push([x, y]); }
    const world = { width: 640, height: 360, theme, start, exit, walls, fireflies, shadow: s % 2 === 0, bounds: { x: 20, y: 56, w: 600, h: 288 } };
    const wallRects = walls.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="#5c6b43"/>`).join('');
    const flies = fireflies.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="7" fill="#ffd166"/>`).join('');
    const bg = theme === 'twilight' ? '#172237' : theme === 'frost' ? '#eef4fa' : '#efe1c4';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" role="img" aria-label="Generated world preview"><rect width="640" height="360" rx="18" fill="${bg}"/><rect x="20" y="56" width="600" height="288" fill="#e2cfa8" opacity=".75"/>${wallRects}<rect x="${exit.x}" y="${exit.y}" width="${exit.w}" height="${exit.h}" rx="9" fill="#88663b"/><circle cx="${start.x}" cy="${start.y}" r="12" fill="#c96b32"/>${flies}</svg>`;
    return this.#saveAsset({ gameId, kind: 'world', name: cleanName, spec: { world, generator: 'procedural_world_v1', seed: s }, svgText: svg });
  }
  createAnimation(gameId, { name = 'Idle', characterAssetId, clip = 'idle', durationMs = 900 } = {}) {
    const character = this.#assetRow(characterAssetId); if (!character || character.game_id !== gameId || character.kind !== 'character') throw new Error('character asset not found in this game');
    if (!['idle', 'hop', 'glide'].includes(clip)) throw new Error('clip must be one of idle, hop, glide');
    if (!Number.isInteger(durationMs) || durationMs < 120 || durationMs > 6000) throw new Error('durationMs must be an integer between 120 and 6000');
    const keyframes = clip === 'idle' ? [{ at: 0, scaleY: 1, translateY: 0 }, { at: 0.5, scaleY: 0.94, translateY: 2 }, { at: 1, scaleY: 1, translateY: 0 }] : clip === 'hop' ? [{ at: 0, scaleY: 1, translateY: 0 }, { at: 0.45, scaleY: 1.06, translateY: -18 }, { at: 0.8, scaleY: 0.96, translateY: 0 }, { at: 1, scaleY: 1, translateY: 0 }] : [{ at: 0, scaleY: 1, translateX: -14 }, { at: 0.5, scaleY: 1, translateX: 14 }, { at: 1, scaleY: 1, translateX: -14 }];
    return this.#saveAsset({ gameId, kind: 'animation', name: text(name, 'name', 120, true), spec: { characterAssetId, clip, durationMs, keyframes, generator: 'procedural_animation_v1' }, svgText: null });
  }
  checkAnimation(assetId) {
    const row = this.#assetRow(assetId); if (!row) throw new Error('asset not found'); if (row.kind !== 'animation') throw new Error('asset is not an animation');
    const spec = parse(row.spec_json, {}); const issues = []; const character = this.#assetRow(spec.characterAssetId); if (!character || character.game_id !== row.game_id || character.kind !== 'character') issues.push('referenced character asset is missing'); if (!Array.isArray(spec.keyframes) || spec.keyframes.length < 2) issues.push('animation needs at least two keyframes');
    for (const frame of spec.keyframes ?? []) { if (typeof frame.at !== 'number' || frame.at < 0 || frame.at > 1) issues.push('keyframe time must be between 0 and 1'); for (const field of ['scaleX', 'scaleY', 'translateX', 'translateY', 'rotate']) if (frame[field] != null && !Number.isFinite(frame[field])) issues.push(`keyframe ${field} must be finite`); }
    if (issues.length === 0) this.db.prepare("UPDATE game_creative_assets SET status='approved', updated_at=? WHERE id=?").run(now(), assetId);
    return { valid: issues.length === 0, issues, animation: this.getAsset(assetId), character: character ? this.getAsset(character.id) : null };
  }
  importCreativeAsset(gameId, { kind = 'character', name, svgText } = {}) {
    if (!['character', 'world'].includes(kind)) throw new Error('import kind must be character or world'); if (!this.#gameRow(gameId)) throw new Error('game project not found');
    const cleanName = text(name, 'name', 120, true); if (typeof svgText !== 'string' || svgText.length < 30 || svgText.length > 40000) throw new Error('svgText must be 30 to 40000 characters');
    const trimmed = svgText.trim(); if (!/^<svg[\s>]/i.test(trimmed)) throw new Error('imported artwork must be an SVG document'); const scanned = trimmed.replaceAll('http://www.w3.org/2000/svg', '').replaceAll('https://www.w3.org/2000/svg', ''); if (/<script\b|\son[a-z]+\s*=|<(foreignObject|image|iframe|object|embed|style|animate|use)\b|(?:xlink:)?href\s*=|https?:\/\/|url\s*\(/i.test(scanned)) throw new Error('SVG contains active, external or unsupported content');
    return this.#saveAsset({ gameId, kind, name: cleanName, spec: { imported: true, generator: 'owner_import' }, svgText: trimmed });
  }
  approveAsset(id, { userId } = {}) { const row = this.#assetRow(id); if (!row) throw new Error('asset not found'); if (!userId || !this.db.prepare('SELECT id FROM users WHERE id = ?').get(userId)) throw new Error('approving owner not found'); this.db.prepare("UPDATE game_creative_assets SET status='approved', updated_at=? WHERE id=?").run(now(), id); return this.getAsset(id); }


  #ensureMonetization(gameId) {
    if (!this.#gameRow(gameId)) throw new Error('game project not found'); const at = now();
    this.db.prepare('INSERT OR IGNORE INTO game_monetization_policies (game_id,sandbox_enabled,currency,real_payments_enabled,ads_enabled,updated_at) VALUES (?,?,?,?,?,?)').run(gameId, 0, 'sparks', 0, 0, at);
    this.db.prepare('INSERT OR IGNORE INTO game_sandbox_wallets (game_id,balance_sparks,updated_at) VALUES (?,?,?)').run(gameId, 0, at);
  }
  getMonetization(gameId) {
    this.#ensureMonetization(gameId); const policy = this.db.prepare('SELECT * FROM game_monetization_policies WHERE game_id = ?').get(gameId); const wallet = this.db.prepare('SELECT * FROM game_sandbox_wallets WHERE game_id = ?').get(gameId);
    const entitlements = this.db.prepare('SELECT * FROM game_sandbox_entitlements WHERE game_id = ? ORDER BY granted_at DESC').all(gameId).map((e) => ({ productId: e.product_id, source: e.source, grantedAt: e.granted_at }));
    const ledger = this.db.prepare('SELECT * FROM game_sandbox_ledger WHERE game_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50').all(gameId).map((e) => ({ id: e.id, kind: e.kind, sparks: e.sparks, productId: e.product_id ?? null, note: e.note ?? null, createdAt: e.created_at }));
    return { gameId, sandboxEnabled: policy.sandbox_enabled === 1, currency: policy.currency, realPaymentsEnabled: false, adsEnabled: false, products: MONETIZATION_PRODUCTS.map((p) => ({ ...p, owned: entitlements.some((e) => e.productId === p.id) })), wallet: { balanceSparks: wallet.balance_sparks, updatedAt: wallet.updated_at }, entitlements, ledger, boundary: 'Local sandbox only: virtual sparks, no real payments, no live ads, no store submission and no external provider. Purchases grant sandbox entitlements only.' };
  }
  setMonetizationPolicy(gameId, { sandboxEnabled = false, realPaymentsEnabled = false, adsEnabled = false } = {}) {
    if (realPaymentsEnabled || adsEnabled) throw new Error('real payments and live ads are disabled in this monetization sandbox'); this.#ensureMonetization(gameId);
    this.db.prepare('UPDATE game_monetization_policies SET sandbox_enabled=?, real_payments_enabled=0, ads_enabled=0, updated_at=? WHERE game_id=?').run(sandboxEnabled ? 1 : 0, now(), gameId); return this.getMonetization(gameId);
  }
  earnSandboxSparks(gameId, { sparks, reason = 'sandbox play reward' } = {}) {
    this.#ensureMonetization(gameId); const policy = this.getMonetization(gameId); if (!policy.sandboxEnabled) throw new Error('enable the monetization sandbox before earning virtual sparks');
    if (!Number.isInteger(sparks) || sparks < 1 || sparks > 1000) throw new Error('sparks must be an integer between 1 and 1000'); const cleanReason = text(reason, 'reason', 300) || 'sandbox play reward'; const at = now();
    this.db.prepare('UPDATE game_sandbox_wallets SET balance_sparks=balance_sparks+?, updated_at=? WHERE game_id=?').run(sparks, at, gameId); this.db.prepare('INSERT INTO game_sandbox_ledger (id,game_id,kind,sparks,product_id,note,created_at) VALUES (?,?,?,?,?,?,?)').run(`gsl_${randomUUID().slice(0, 12)}`, gameId, 'earn', sparks, null, cleanReason, at); return this.getMonetization(gameId);
  }
  purchaseSandboxProduct(gameId, { productId } = {}) {
    this.#ensureMonetization(gameId); const policy = this.getMonetization(gameId); if (!policy.sandboxEnabled) throw new Error('enable the monetization sandbox before purchasing'); const product = MONETIZATION_PRODUCTS.find((p) => p.id === productId); if (!product) throw new Error('sandbox product not found');
    const owned = this.db.prepare('SELECT * FROM game_sandbox_entitlements WHERE game_id=? AND product_id=?').get(gameId, productId); if (owned) return { purchased: false, alreadyOwned: true, product, balanceSparks: policy.wallet.balanceSparks, entitlement: { productId, source: owned.source, grantedAt: owned.granted_at } };
    if (policy.wallet.balanceSparks < product.priceSparks) throw new Error(`insufficient sandbox sparks: need ${product.priceSparks}, have ${policy.wallet.balanceSparks}`); const at = now();
    this.db.prepare('UPDATE game_sandbox_wallets SET balance_sparks=balance_sparks-?, updated_at=? WHERE game_id=?').run(product.priceSparks, at, gameId); this.db.prepare('INSERT INTO game_sandbox_ledger (id,game_id,kind,sparks,product_id,note,created_at) VALUES (?,?,?,?,?,?,?)').run(`gsl_${randomUUID().slice(0, 12)}`, gameId, 'spend', product.priceSparks, productId, `sandbox purchase: ${product.name}`, at); this.db.prepare('INSERT INTO game_sandbox_entitlements (game_id,product_id,source,granted_at) VALUES (?,?,?,?)').run(gameId, productId, 'sandbox_purchase', at);
    return { purchased: true, alreadyOwned: false, product, balanceSparks: policy.wallet.balanceSparks - product.priceSparks, entitlement: { productId, source: 'sandbox_purchase', grantedAt: at } };
  }


  #playDefaultsFromRow(r) { return { worldAssetId: r.default_world_asset_id ?? null, characterAssetId: r.default_character_asset_id ?? null, animationAssetId: r.default_animation_asset_id ?? null, audioAssetId: r.default_audio_asset_id ?? null, cinematicAssetId: r.default_cinematic_asset_id ?? null }; }
  getPlayProfile(gameId) {
    const row = this.#gameRow(gameId); if (!row) throw new Error('game project not found'); const defaults = this.#playDefaultsFromRow(row); const pick = (id, kind) => { const asset = id ? this.#assetRow(id) : null; return asset && asset.game_id === gameId && asset.kind === kind ? this.#assetView(asset) : null; };
    const world = pick(defaults.worldAssetId, 'world'); const character = pick(defaults.characterAssetId, 'character'); const animation = pick(defaults.animationAssetId, 'animation'); const audio = pick(defaults.audioAssetId, 'audio'); const cinematic = pick(defaults.cinematicAssetId, 'cinematic'); const params = new URLSearchParams();
    if (world?.spec?.world) params.set('world', Buffer.from(JSON.stringify(world.spec.world), 'utf8').toString('base64'));
    if (character?.svgText) params.set('character', Buffer.from(character.svgText, 'utf8').toString('base64'));
    if (animation?.spec) params.set('anim', Buffer.from(JSON.stringify({ clip: animation.spec.clip, durationMs: animation.spec.durationMs, keyframes: animation.spec.keyframes }), 'utf8').toString('base64'));
    if (audio?.spec) params.set('audio', Buffer.from(JSON.stringify({ waveform: audio.spec.waveform, durationMs: audio.spec.durationMs, frequencies: audio.spec.frequencies, notes: audio.spec.notes }), 'utf8').toString('base64'));
    if (cinematic?.spec) params.set('cine', Buffer.from(JSON.stringify({ scene: cinematic.spec.scene, panels: cinematic.spec.panels }), 'utf8').toString('base64'));
    const query = params.toString(); return { gameId, defaults, world, character, animation, audio, cinematic, complete: Boolean(world && character && animation), fullSet: Boolean(world && character && animation && audio && cinematic), playable: Boolean(world || character || animation || audio || cinematic), playUrl: '/game/' + (query ? `?${query}` : '') };
  }
  setGamePlayDefaults(gameId, patch = {}) {
    const row = this.#gameRow(gameId); if (!row) throw new Error('game project not found'); if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('play defaults must be an object');
    const current = this.#playDefaultsFromRow(row); const next = { ...current };
    const has = (key) => Object.prototype.hasOwnProperty.call(patch, key); const validate = (id, kind, label) => { if (id == null) return null; const asset = this.#assetRow(id); if (!asset || asset.game_id !== gameId || asset.kind !== kind) throw new Error(`${label} asset not found in this game`); return id; };
    if (has('worldAssetId')) next.worldAssetId = validate(patch.worldAssetId, 'world', 'world');
    if (has('characterAssetId')) next.characterAssetId = validate(patch.characterAssetId, 'character', 'character');
    if (has('animationAssetId')) { next.animationAssetId = validate(patch.animationAssetId, 'animation', 'animation'); if (next.animationAssetId && patch.characterAssetId == null && has('characterAssetId')) { /* explicit character clear */ } }
    if (next.animationAssetId) { const anim = this.#assetRow(next.animationAssetId); const char = next.characterAssetId ? this.#assetRow(next.characterAssetId) : null; if (!char || !anim || anim.kind !== 'animation' || parse(anim.spec_json, {}).characterAssetId !== char.id) { if (has('animationAssetId')) throw new Error('animation must reference the active character'); next.animationAssetId = null; } }
    if (has('audioAssetId')) next.audioAssetId = validate(patch.audioAssetId, 'audio', 'audio');
    if (has('cinematicAssetId')) next.cinematicAssetId = validate(patch.cinematicAssetId, 'cinematic', 'cinematic');
    this.db.prepare('UPDATE game_projects SET default_world_asset_id=?, default_character_asset_id=?, default_animation_asset_id=?, default_audio_asset_id=?, default_cinematic_asset_id=?, updated_at=? WHERE id=?').run(next.worldAssetId ?? null, next.characterAssetId ?? null, next.animationAssetId ?? null, next.audioAssetId ?? null, next.cinematicAssetId ?? null, now(), gameId);
    return this.getPlayProfile(gameId);
  }


  createAudioCue(gameId, { name = 'Lantern Chime', waveform = 'sine', baseHz = 440, durationMs = 800, notes = [0, 4, 7] } = {}) {
    const cleanName = text(name, 'name', 120, true); if (!['sine', 'triangle', 'square', 'sawtooth'].includes(waveform)) throw new Error('waveform must be sine, triangle, square or sawtooth'); if (!Number.isFinite(baseHz) || baseHz < 80 || baseHz > 2000) throw new Error('baseHz must be between 80 and 2000'); if (!Number.isInteger(durationMs) || durationMs < 80 || durationMs > 4000) throw new Error('durationMs must be an integer between 80 and 4000'); if (!Array.isArray(notes) || !notes.length || notes.length > 8 || notes.some((n) => !Number.isFinite(n) || n < -24 || n > 24)) throw new Error('notes must be 1 to 8 semitone offsets between -24 and 24');
    const frequencies = notes.map((n) => Math.round(baseHz * (2 ** (n / 12)) * 100) / 100); return this.#saveAsset({ gameId, kind: 'audio', name: cleanName, spec: { waveform, baseHz, durationMs, notes: [...notes], frequencies, generator: 'procedural_audio_v1' }, svgText: null });
  }
  createCinematic(gameId, { name = 'Lantern Storyboard', scene = 'arrival', characterAssetId = null } = {}) {
    const cleanName = text(name, 'name', 120, true); if (!['arrival', 'lantern', 'shadow'].includes(scene)) throw new Error('scene must be arrival, lantern or shadow'); let character = null; if (characterAssetId) { character = this.#assetRow(characterAssetId); if (!character || character.game_id !== gameId || character.kind !== 'character') throw new Error('character asset not found in this game'); }
    const titles = scene === 'arrival' ? ['A quiet meadow', 'The fox wakes', 'First light'] : scene === 'lantern' ? ['A flickering glow', 'The path opens', 'Into the brook'] : ['A long shadow', 'The lantern dims', 'A new resolve'];
    const panels = titles.map((title, i) => ({ shot: i + 1, title, durationMs: 1800 + i * 300, camera: i === 1 ? 'slow push-in' : 'gentle pan', caption: scene === 'shadow' ? 'The wanderer draws near.' : scene === 'lantern' ? 'Carry the light forward.' : 'The meadow waits.' }));
    const colors = scene === 'shadow' ? ['#1a2238', '#584c7a', '#d7c8ff'] : scene === 'lantern' ? ['#fff0d6', '#ffb347', '#7a5235'] : ['#efe1c4', '#c96b32', '#5c6b43'];
    const shapes = panels.map((p, i) => `<rect x="${16 + i * 208}" y="20" width="192" height="116" rx="10" fill="${colors[i % colors.length]}"/><circle cx="${70 + i * 208}" cy="${76 + (i % 2) * 8}" r="24" fill="${colors[(i + 1) % colors.length]}" opacity=".9"/><path d="M${30 + i * 208} 124 L${78 + i * 208} 68 L${126 + i * 208} 124 Z" fill="${colors[(i + 2) % colors.length]}" opacity=".55"/>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 156" role="img" aria-label="Procedural cinematic storyboard"><rect width="640" height="156" rx="18" fill="#f7f0e3"/>${shapes}</svg>`;
    return this.#saveAsset({ gameId, kind: 'cinematic', name: cleanName, spec: { scene, panels, characterAssetId: character?.id ?? null, generator: 'procedural_storyboard_v1' }, svgText: svg });
  }


  #ensureGameRoles() { const at = now(); for (const role of GAME_WORKFORCE_ROLES) this.db.prepare('INSERT OR IGNORE INTO game_workforce_roles (slug,name,discipline,description,responsibilities_json,capabilities_json,built_in,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(role.slug, role.name, role.discipline, role.description, JSON.stringify(role.responsibilities), JSON.stringify(role.capabilities), 1, at, at); }
  #roleView(r, assignment = null) { return { slug: r.slug, name: r.name, discipline: r.discipline, description: r.description, responsibilities: parse(r.responsibilities_json, []), capabilities: parse(r.capabilities_json, []), builtIn: r.built_in === 1, assigned: Boolean(assignment), assignment: assignment ? { id: assignment.id, assignee: assignment.assignee, status: assignment.status, notes: assignment.notes ?? null, agentId: assignment.agent_id ?? null, agentName: assignment.agent_name ?? null, assignedAt: assignment.created_at, updatedAt: assignment.updated_at } : null }; }
  #gameOrgId(gameId) { const row = this.db.prepare('SELECT w.org_id FROM game_projects gp JOIN projects p ON p.id = gp.project_id JOIN workspaces w ON w.id = p.workspace_id WHERE gp.id = ?').get(gameId); return row?.org_id ?? null; }
  listGameAgents(gameId) { if (!this.#gameRow(gameId)) throw new Error('game project not found'); const orgId = this.#gameOrgId(gameId); if (!orgId) return []; return this.db.prepare('SELECT id, name, role, lifecycle_status FROM agent_definitions WHERE org_id = ? ORDER BY role, name').all(orgId).map((a) => ({ id: a.id, name: a.name, role: a.role, lifecycleStatus: a.lifecycle_status })); }
  listGameRoles({ gameId = null } = {}) {
    this.#ensureGameRoles(); if (gameId && !this.#gameRow(gameId)) throw new Error('game project not found');
    const rows = this.db.prepare('SELECT * FROM game_workforce_roles ORDER BY built_in DESC, discipline, name').all(); const assignments = gameId ? new Map(this.db.prepare('SELECT a.*, ad.name AS agent_name FROM game_workforce_assignments a LEFT JOIN agent_definitions ad ON ad.id = a.agent_id WHERE a.game_id = ?').all(gameId).map((a) => [a.role_slug, a])) : new Map();
    return rows.map((r) => this.#roleView(r, assignments.get(r.slug) ?? null));
  }
  listGameAssignments(gameId) { if (!this.#gameRow(gameId)) throw new Error('game project not found'); return this.db.prepare('SELECT a.*, ad.name AS agent_name, r.name, r.discipline, r.description, r.responsibilities_json, r.capabilities_json, r.built_in FROM game_workforce_assignments a JOIN game_workforce_roles r ON r.slug = a.role_slug LEFT JOIN agent_definitions ad ON ad.id = a.agent_id WHERE a.game_id = ? ORDER BY a.created_at, a.rowid').all(gameId).map((a) => ({ id: a.id, gameId: a.game_id, roleSlug: a.role_slug, roleName: a.name, discipline: a.discipline, status: a.status, assignee: a.assignee, agentId: a.agent_id ?? null, agentName: a.agent_name ?? null, notes: a.notes ?? null, assignedAt: a.created_at, updatedAt: a.updated_at })); }
  assignGameRole(gameId, { roleSlug, assignee = 'Owner-planned', status = 'planned', notes = null, agentId = null } = {}) {
    if (!this.#gameRow(gameId)) throw new Error('game project not found'); this.#ensureGameRoles(); const role = this.db.prepare('SELECT * FROM game_workforce_roles WHERE slug = ?').get(roleSlug); if (!role) throw new Error('game workforce role not found'); if (!['planned', 'active', 'inactive'].includes(status)) throw new Error('assignment status must be planned, active or inactive'); const cleanNotes = text(notes, 'notes', 1000);
    let agent = null; if (agentId != null && agentId !== '') { agent = this.db.prepare('SELECT * FROM agent_definitions WHERE id = ?').get(String(agentId)); if (!agent) throw new Error('AgentOrg agent not found'); const orgId = this.#gameOrgId(gameId); if (!orgId || agent.org_id !== orgId) throw new Error('agent must belong to the organization of this game project'); }
    let cleanAssignee = text(assignee, 'assignee', 140) || 'Owner-planned'; if (agent && (!assignee || assignee === 'Owner-planned')) cleanAssignee = agent.name;
    const existing = this.db.prepare('SELECT * FROM game_workforce_assignments WHERE game_id = ? AND role_slug = ?').get(gameId, roleSlug); const at = now(); if (existing) { this.db.prepare('UPDATE game_workforce_assignments SET assignee=?, status=?, notes=?, agent_id=?, updated_at=? WHERE id=?').run(cleanAssignee, status, cleanNotes, agent?.id ?? null, at, existing.id); } else { this.db.prepare('INSERT INTO game_workforce_assignments (id,game_id,role_slug,assignee,status,notes,agent_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(`gwa_${randomUUID().slice(0, 12)}`, gameId, roleSlug, cleanAssignee, status, cleanNotes, agent?.id ?? null, at, at); }
    return this.listGameAssignments(gameId).find((a) => a.roleSlug === roleSlug);
  }
  removeGameRole(gameId, roleSlug) { if (!this.#gameRow(gameId)) throw new Error('game project not found'); const changed = this.db.prepare('DELETE FROM game_workforce_assignments WHERE game_id = ? AND role_slug = ?').run(gameId, roleSlug).changes; return { removed: changed > 0, roleSlug }; }

}
