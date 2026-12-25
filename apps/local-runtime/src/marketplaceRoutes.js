// Vanthor Marketplace — Phase 1 read/write HTTP routes (directive 2026-12-24).
// Thin transport only: the registry holds validation, the access policy holds
// visibility/status authority. Flag-gated (SHALL_MARKETPLACE=1) in app.js; no
// provider calls, no downloads, no code execution.
//
// P0-MARKETPLACE-AUTHZ: every handler derives its actor from the central auth
// gate's verified session (or, only when the auth gate is NOT active, the
// legacy local owner). Query `scope`/`scopeId` and body `owner`/`status`/
// validation fields are ignored. Hidden assets are an indistinct 404.
import { MarketplaceRegistry, listProviders, authorizeVisibilityForCreate } from '@shall/shall-marketplace';
import {
  resolveMarketplaceActor, ownerTenantIdFor, recordMarketplaceStatusAudit,
} from './marketplaceAccess.js';

const REGISTRATION_TEXT_FIELDS = ['name', 'description', 'category', 'subcategory', 'sourceProvider', 'sourceRef', 'version', 'license'];

/** Copy only the metadata fields a registrant may supply; never owner/status/validation/hash. */
function registrationInput(body) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const input = {};
  for (const field of REGISTRATION_TEXT_FIELDS) {
    if (source[field] !== undefined) input[field] = source[field];
  }
  if (Array.isArray(source.tags)) input.tags = source.tags;
  if (source.metadata && typeof source.metadata === 'object' && !Array.isArray(source.metadata)) input.metadata = source.metadata;
  return input;
}

export function registerMarketplaceRoutes(app, {
  db, actorFor, authGateEnabled = () => false, instanceOwnerUserId = null,
}) {
  const registry = new MarketplaceRegistry(db);
  const fail = (c, error) => {
    if (error && Number.isInteger(error.status)) {
      return c.json({ error: String(error.message ?? error), ...(error.code ? { code: error.code } : {}) }, error.status);
    }
    return c.json({ error: String(error?.message ?? error) }, 400);
  };
  const contextFor = (c) => (typeof c.get === 'function' ? c.get('authContext') ?? null : null);
  const actorForRequest = (c) => resolveMarketplaceActor(db, {
    authContext: contextFor(c),
    legacyActorId: actorFor?.(c) ?? null,
    authGateEnabled: Boolean(authGateEnabled?.()),
    instanceOwnerUserId,
  });
  const assetNotFound = (c) => c.json({ error: 'asset not found' }, 404);
  const collectionNotFound = (c) => c.json({ error: 'collection not found' }, 404);

  app.get('/api/v1/marketplace/stats', (c) => {
    try { return c.json(registry.stats(actorForRequest(c))); } catch (error) { return fail(c, error); }
  });
  app.get('/api/v1/marketplace/providers', (c) => {
    try { actorForRequest(c); return c.json({ items: Object.values(listProviders()) }); } catch (error) { return fail(c, error); }
  });

  app.get('/api/v1/marketplace/assets', (c) => {
    try {
      const actor = actorForRequest(c);
      const q = c.req.query();
      // Deliberately ignore q.scope / q.scopeId: the viewer comes only from actorForRequest.
      const items = registry.list({
        category: q.category || undefined, tag: q.tag || undefined, provider: q.provider || undefined,
        query: q.q || undefined, viewer: actor, limit: q.limit ? Number(q.limit) : undefined,
      });
      return c.json({ items, total: items.length });
    } catch (error) { return fail(c, error); }
  });

  app.get('/api/v1/marketplace/assets/:id', (c) => {
    try {
      const item = registry.get(c.req.param('id'), actorForRequest(c));
      if (!item) return assetNotFound(c);
      return c.json(item);
    } catch (error) { return fail(c, error); }
  });

  app.post('/api/v1/marketplace/assets', async (c) => {
    try {
      const actor = actorForRequest(c);
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'invalid body' }, 400);
      const visibility = authorizeVisibilityForCreate({
        actor, visibilityScope: body.visibilityScope, scopeId: body.scopeId,
      });
      // Owner, status, validation/accessibility/performance claims and content
      // hash are server-owned: they are never copied from the request body.
      const result = registry.register({
        ...registrationInput(body),
        owner: actor.actorId,
        visibilityScope: visibility.visibilityScope,
        scopeId: visibility.scopeId,
        status: 'candidate',
        validationStatus: 'unvalidated',
      });
      if (!result.created) {
        // Dedupe must not leak the id/detail of an asset this actor cannot see.
        if (!registry.get(result.id, actor)) {
          return c.json({ error: 'source reference already registered', code: 'marketplace/duplicate-source' }, 409);
        }
      }
      return c.json(result, result.created ? 201 : 200);
    } catch (error) { return fail(c, error); }
  });

  app.get('/api/v1/marketplace/favorites', (c) => {
    try {
      const actor = actorForRequest(c);
      return c.json({ items: registry.listFavorites(actor.actorId, actor) });
    } catch (error) { return fail(c, error); }
  });
  app.post('/api/v1/marketplace/favorites', async (c) => {
    try {
      const actor = actorForRequest(c);
      const body = await c.req.json().catch(() => null);
      if (!registry.get(body?.assetId, actor)) return assetNotFound(c);
      return c.json(registry.addFavorite(actor.actorId, body.assetId));
    } catch (error) { return fail(c, error); }
  });
  app.post('/api/v1/marketplace/favorites/remove', async (c) => {
    try {
      const actor = actorForRequest(c);
      const body = await c.req.json().catch(() => null);
      return c.json(registry.removeFavorite(actor.actorId, body?.assetId));
    } catch (error) { return fail(c, error); }
  });
  app.get('/api/v1/marketplace/collections', (c) => {
    try { return c.json({ items: registry.listCollections(actorForRequest(c).actorId) }); } catch (error) { return fail(c, error); }
  });
  app.post('/api/v1/marketplace/collections', async (c) => {
    try {
      const actor = actorForRequest(c);
      const body = await c.req.json().catch(() => null);
      return c.json(registry.createCollection(body?.name, actor.actorId), 201);
    } catch (error) { return fail(c, error); }
  });
  app.get('/api/v1/marketplace/collections/:id', (c) => {
    try {
      const actor = actorForRequest(c);
      const collection = registry.getCollection(c.req.param('id'));
      if (!collection || collection.owner !== actor.actorId) return collectionNotFound(c);
      return c.json({ items: registry.listCollection(collection.id, actor) });
    } catch (error) { return fail(c, error); }
  });
  app.post('/api/v1/marketplace/collections/:id/items', async (c) => {
    try {
      const actor = actorForRequest(c);
      const collection = registry.getCollection(c.req.param('id'));
      if (!collection || collection.owner !== actor.actorId) return collectionNotFound(c);
      const body = await c.req.json().catch(() => null);
      if (!registry.get(body?.assetId, actor)) return assetNotFound(c);
      return c.json(registry.addToCollection(collection.id, body.assetId));
    } catch (error) { return fail(c, error); }
  });

  app.post('/api/v1/marketplace/assets/:id/status', async (c) => {
    try {
      const actor = actorForRequest(c);
      const body = await c.req.json().catch(() => null);
      const asset = registry.get(c.req.param('id'), actor);
      if (!asset) return assetNotFound(c);
      const ownerTenantId = ownerTenantIdFor(db, asset);
      const updated = registry.transitionStatus(asset.id, body?.status, { actor, ownerTenantId });
      recordMarketplaceStatusAudit(db, { actor, assetId: asset.id, from: asset.status, to: updated.status });
      return c.json(updated);
    } catch (error) { return fail(c, error); }
  });
}
