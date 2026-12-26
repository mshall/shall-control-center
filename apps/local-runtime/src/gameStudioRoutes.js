// =========================================================================
// V6.0 Game Studio foundation HTTP surface (APPJS-EXTRACTION-2).
//
// The 39 /api/v1/game-studio/* routes below were moved verbatim from app.js,
// in their original order and with their original handler bodies. The GAME_*
// constants come from @shall/shall-product; gameCreativeProvidersForRequest
// and its builtin-provider id set moved with the one route that uses them.
// app.js calls this registrar once at the exact original sequence point
// (after the permission proposal routes, before V5.0 Proactive Intelligence);
// the central auth gate still runs before every handler.
// =========================================================================

import { GAME_CREATIVE_CATEGORIES, GAME_COST_CLASSES, GAME_BUILD_TARGETS } from '@shall/shall-product';

export function registerGameStudioRoutes(app, { gameStudio, gameBuilds, db, authzAccessibleIds, authIsInstanceOwner, bootstrap, productError }) {
  // Built-in creative providers are static repository metadata (the same four
  // rows GameStudioService#ensureProviders seeds). Owner-registered custom
  // providers stay visible only to the instance owner; keep this id list in
  // sync with DEFAULT_PROVIDERS in packages/shall-product/src/gameStudio.js.
  const GAME_CREATIVE_BUILTIN_PROVIDER_IDS = new Set([
    'prov_shall_canvas', 'prov_shall_webaudio', 'prov_owner_assets', 'prov_external_marketplace',
  ]);
  const gameCreativeProvidersForRequest = (c) => {
    const list = gameStudio.listCreativeProviders();
    const ctx = c.get('authContext') ?? null;
    if (!ctx || authIsInstanceOwner(ctx)) return list;
    return list.filter((provider) => GAME_CREATIVE_BUILTIN_PROVIDER_IDS.has(provider.id));
  };

  // --- V6.0 Game Studio foundation -------------------------------------------
  app.get('/api/v1/game-studio/games', (c) => {
    const projectId = c.req.query('projectId') ?? null;
    if (projectId && !db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return c.json({ error: 'project not found' }, 404);
    const authContext = c.get('authContext') ?? null;
    if (!authContext) return c.json({ games: gameStudio.listGames({ projectId }) });
    const accessible = authzAccessibleIds(authContext, 'game', 'read');
    if (projectId) {
      const allowed = new Set(accessible);
      return c.json({ games: gameStudio.listGames({ projectId }).filter((game) => allowed.has(game.id)) });
    }
    // listGames() slices the global top-200 window inside SQL; for a session
    // principal select the w58-visible ids first so an inaccessible game can
    // never consume a slot, then materialise the same view shape.
    const rows = db.prepare(`SELECT id FROM game_projects
      WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC, rowid DESC LIMIT 200`)
      .all(JSON.stringify(accessible));
    const games = rows.map((row) => {
      const game = gameStudio.getGame(row.id);
      if (!game) return null;
      const { gddVersions, ...rest } = game;
      return { ...rest, gddVersionCount: gddVersions.length };
    }).filter(Boolean);
    return c.json({ games });
  });
  app.post('/api/v1/game-studio/games', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.createGame(body), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id', (c) => { const g = gameStudio.getGame(c.req.param('id')); return g ? c.json(g) : c.json({ error: 'game project not found' }, 404); });
  app.post('/api/v1/game-studio/games/:id/gdd', (c) => { try { return c.json(gameStudio.generateGdd(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  // V6.4 A05 last slice: the static engine adapter catalogue is shared with any
  // signed-in session. Detected registry rows (local install paths/configured
  // state) stay visible only to the instance owner; discover/configure remain
  // owner-only mutators on the gate fallthrough.
  app.get('/api/v1/game-studio/engines', (c) => {
    const ctx = c.get('authContext') ?? null;
    const engines = !ctx || authIsInstanceOwner(ctx) ? gameStudio.listEngines() : [];
    return c.json({ engines, adapters: ['unreal','unity','godot'] });
  });
  app.post('/api/v1/game-studio/engines/discover', (c) => { try { return c.json({ engines: gameStudio.discoverEngines() }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/engines/:id/configure', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setEngineConfigured(c.req.param('id'), body.configured !== false)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/scaffold', (c) => { try { const result = gameStudio.scaffoldGame(c.req.param('id')); return c.json({ ...result, game: gameStudio.getGame(c.req.param('id')) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/gdd/:gddId/approve', async (c) => { const body = await c.req.json().catch(() => ({})); try { const gdd = gameStudio.getGdd(c.req.param('gddId')); if (!gdd || gdd.gameId !== c.req.param('id')) return c.json({ error: 'GDD not found for this game' }, 404); return c.json(gameStudio.approveGdd(c.req.param('gddId'), { userId: bootstrap.owner.id, note: body.note ?? null })); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/budget', (c) => { try { return c.json(gameStudio.getBudget(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/budget', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setBudget(c.req.param('id'), { monthlyLimitCents: body.monthlyLimitCents })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/cost-checks', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.checkCostIntent(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/cost-events', (c) => { try { return c.json({ events: gameStudio.listCostEvents(c.req.param('id')) }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/creative-providers', (c) => c.json({ providers: gameCreativeProvidersForRequest(c), categories: GAME_CREATIVE_CATEGORIES, costClasses: GAME_COST_CLASSES, note: 'Catalogue only. connected=true means a local procedural integration exists; no external provider is connected.' }));
  app.post('/api/v1/game-studio/creative-providers', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.registerCreativeProvider({ name: body.name, categories: body.categories, license: body.license ?? null, costClass: body.costClass ?? 'free', notes: body.notes ?? null }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/assets', (c) => { try { return c.json({ assets: gameStudio.listAssets({ gameId: c.req.param('id'), kind: c.req.query('kind') ?? null }) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/assets', async (c) => { const body = await c.req.json().catch(() => ({})); try { if (body.kind === 'character') return c.json(gameStudio.createCharacter(c.req.param('id'), { name: body.name, palette: body.palette ?? 'ember' }), 201); if (body.kind === 'world') return c.json(gameStudio.createWorld(c.req.param('id'), { name: body.name, theme: body.theme ?? 'meadow', seed: body.seed ?? null }), 201); if (body.kind === 'animation') return c.json(gameStudio.createAnimation(c.req.param('id'), { name: body.name, characterAssetId: body.characterAssetId, clip: body.clip ?? 'idle', durationMs: body.durationMs ?? 900 }), 201); if (body.kind === 'audio') return c.json(gameStudio.createAudioCue(c.req.param('id'), { name: body.name, waveform: body.waveform ?? 'sine', baseHz: body.baseHz ?? 440, durationMs: body.durationMs ?? 800, notes: Array.isArray(body.notes) ? body.notes : undefined }), 201); if (body.kind === 'cinematic') return c.json(gameStudio.createCinematic(c.req.param('id'), { name: body.name, scene: body.scene ?? 'arrival', characterAssetId: body.characterAssetId || null }), 201); return c.json({ error: 'kind must be character, world, animation, audio or cinematic' }, 400); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/assets/import', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.importCreativeAsset(c.req.param('id'), { kind: body.kind ?? 'character', name: body.name, svgText: body.svgText }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/assets/:id', (c) => { const asset = gameStudio.getAsset(c.req.param('id')); return asset ? c.json(asset) : c.json({ error: 'asset not found' }, 404); });
  app.post('/api/v1/game-studio/assets/:id/check', (c) => { try { return c.json(gameStudio.checkAnimation(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/assets/:id/approve', (c) => { try { return c.json(gameStudio.approveAsset(c.req.param('id'), { userId: bootstrap.owner.id })); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/monetization', (c) => { try { return c.json(gameStudio.getMonetization(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/monetization/policy', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setMonetizationPolicy(c.req.param('id'), { sandboxEnabled: body.sandboxEnabled === true, realPaymentsEnabled: body.realPaymentsEnabled === true, adsEnabled: body.adsEnabled === true })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/monetization/earn', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.earnSandboxSparks(c.req.param('id'), { sparks: body.sparks, reason: body.reason ?? 'sandbox play reward' })); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/monetization/purchase', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.purchaseSandboxProduct(c.req.param('id'), { productId: body.productId })); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/builds', (c) => { try { return c.json({ jobs: gameBuilds.listJobs({ gameId: c.req.param('id') }), targets: Object.entries(GAME_BUILD_TARGETS).map(([id, spec]) => ({ id, label: spec.label, steps: spec.steps })) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/builds', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameBuilds.createJob({ gameId: c.req.param('id'), target: body.target }), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/builds/:id', (c) => { const job = gameBuilds.getJob(c.req.param('id')); return job ? c.json(job) : c.json({ error: 'build job not found' }, 404); });
  app.post('/api/v1/game-studio/builds/:id/run', (c) => { const job = gameBuilds.getJob(c.req.param('id')); if (!job) return c.json({ error: 'build job not found' }, 404); if (['running','completed'].includes(job.status)) return c.json(job, 202); try { void gameBuilds.runJob(job.id).catch(() => {}); return c.json(gameBuilds.getJob(job.id), 202); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/play-profile', (c) => { try { return c.json(gameStudio.getPlayProfile(c.req.param('id'))); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/play-defaults', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.setGamePlayDefaults(c.req.param('id'), body)); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-project', (c) => { try { return c.json(gameStudio.createGodotProject(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-reference', (c) => { try { return c.json(gameStudio.createGodotReferenceProject(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-export', (c) => { try { return c.json(gameStudio.exportGodotWeb(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/godot-macos-export', (c) => { try { return c.json(gameStudio.exportGodotMacOS(c.req.param('id')), 201); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/workforce/roles', (c) => { try { return c.json({ roles: gameStudio.listGameRoles({ gameId: c.req.query('gameId') ?? null }), boundary: 'Production role planning only; assignments do not execute agents, grant permissions or hire/pay anyone.' }); } catch (error) { return productError(c, error); } });
  app.get('/api/v1/game-studio/games/:id/workforce', (c) => { try { return c.json({ roles: gameStudio.listGameRoles({ gameId: c.req.param('id') }), assignments: gameStudio.listGameAssignments(c.req.param('id')), agents: gameStudio.listGameAgents(c.req.param('id')) }); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/workforce/assign', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.assignGameRole(c.req.param('id'), { roleSlug: body.roleSlug, assignee: body.assignee ?? 'Owner-planned', status: body.status ?? 'planned', notes: body.notes ?? null, agentId: body.agentId ?? null }), 201); } catch (error) { return productError(c, error); } });
  app.post('/api/v1/game-studio/games/:id/workforce/remove', async (c) => { const body = await c.req.json().catch(() => ({})); try { return c.json(gameStudio.removeGameRole(c.req.param('id'), body.roleSlug)); } catch (error) { return productError(c, error); } });
}
