// Vanthor Marketplace — Phase 1 read/write HTTP routes (directive 2026-12-24).
// Thin transport only: the registry holds all validation logic. Flag-gated (SHALL_MARKETPLACE=1)
// in app.js; no provider calls, no downloads, no code execution.
import { MarketplaceRegistry, listProviders } from '@shall/shall-marketplace';

export function registerMarketplaceRoutes(app, { db, actorFor }) {
  const registry = new MarketplaceRegistry(db);
  const bad = (c, error) => c.json({ error: String(error?.message ?? error) }, 400);

  app.get('/api/v1/marketplace/stats', (c) => {
    try { return c.json(registry.stats()); } catch (error) { return bad(c, error); }
  });
  app.get('/api/v1/marketplace/providers', (c) => {
    try { return c.json({ items: Object.values(listProviders()) }); } catch (error) { return bad(c, error); }
  });

  app.get('/api/v1/marketplace/assets', (c) => {
    try {
      const q = c.req.query();
      const viewer = q.scope ? { scope: q.scope, scopeId: q.scopeId ?? '' } : undefined;
      const items = registry.list({
        category: q.category || undefined, tag: q.tag || undefined, provider: q.provider || undefined,
        query: q.q || undefined, viewer, limit: q.limit ? Number(q.limit) : undefined,
      });
      return c.json({ items, total: items.length });
    } catch (error) { return bad(c, error); }
  });

  app.get('/api/v1/marketplace/assets/:id', (c) => {
    const item = registry.get(c.req.param('id'));
    if (!item) return c.json({ error: 'asset not found' }, 404);
    return c.json(item);
  });

  app.post('/api/v1/marketplace/assets', async (c) => {
    try {
      const body = await c.req.json();
      const owner = body.owner ?? actorFor?.(c) ?? 'owner';
      const result = registry.register({ ...body, owner });
      return c.json(result, result.created ? 201 : 200);
    } catch (error) { return bad(c, error); }
  });

  app.get('/api/v1/marketplace/favorites', (c) => {
    try { return c.json({ items: registry.listFavorites(actorFor?.(c) ?? 'owner') }); } catch (error) { return bad(c, error); }
  });
  app.post('/api/v1/marketplace/favorites', async (c) => {
    try { const body = await c.req.json(); return c.json(registry.addFavorite(actorFor?.(c) ?? 'owner', body?.assetId)); } catch (error) { return bad(c, error); }
  });
  app.post('/api/v1/marketplace/favorites/remove', async (c) => {
    try { const body = await c.req.json(); return c.json(registry.removeFavorite(actorFor?.(c) ?? 'owner', body?.assetId)); } catch (error) { return bad(c, error); }
  });
  app.get('/api/v1/marketplace/collections', (c) => {
    try { return c.json({ items: registry.listCollections(actorFor?.(c) ?? 'owner') }); } catch (error) { return bad(c, error); }
  });
  app.post('/api/v1/marketplace/collections', async (c) => {
    try { const body = await c.req.json(); return c.json(registry.createCollection(body?.name, actorFor?.(c) ?? 'owner'), 201); } catch (error) { return bad(c, error); }
  });
  app.get('/api/v1/marketplace/collections/:id', (c) => {
    try { return c.json({ items: registry.listCollection(c.req.param('id')) }); } catch (error) { return bad(c, error); }
  });
  app.post('/api/v1/marketplace/collections/:id/items', async (c) => {
    try { const body = await c.req.json(); return c.json(registry.addToCollection(c.req.param('id'), body?.assetId)); } catch (error) { return bad(c, error); }
  });

  app.post('/api/v1/marketplace/assets/:id/status', async (c) => {
    try {
      const body = await c.req.json();
      return c.json(registry.setStatus(c.req.param('id'), body?.status));
    } catch (error) { return bad(c, error); }
  });
}
