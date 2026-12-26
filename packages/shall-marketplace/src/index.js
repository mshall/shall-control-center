// Vanthor Marketplace — Phase 1 asset registry foundation (founder directive 2026-12-24).
// Package identifier: @shall/shall-marketplace (stable).
// Registry + metadata only: NO provider calls, NO downloads, NO code execution.
// Extensible categories (directive §4) and an open source_provider string mean future providers need no schema change.

import { randomUUID, createHash } from 'node:crypto';
import {
  VISIBILITY_SCOPES, STATUSES, MARKETPLACE_STATUS_TRANSITIONS, visibilityClause, isDerivedViewer, isLegacyViewer,
  authorizeStatusTransition, MarketplacePolicyError,
} from './access.js';

export const ASSET_CATEGORIES = Object.freeze([
  'ui_component', 'website_template', 'mobile_template', '3d_asset', 'motion_vfx',
  'game_asset', 'design_system', 'code_library', 'project_starter', 'ai_skill',
  'workflow', 'plugin_integration', 'ai_development',
]);

export { VISIBILITY_SCOPES, STATUSES, MARKETPLACE_STATUS_TRANSITIONS, MARKETPLACE_REVIEWER_ROLES, MarketplacePolicyError, visibilityClause, assetVisibleTo, authorizeVisibilityForCreate, authorizeStatusTransition } from './access.js';

const CATEGORY_SET = new Set(ASSET_CATEGORIES);
const SCOPE_SET = new Set(VISIBILITY_SCOPES);
const STATUS_SET = new Set(STATUSES);

function normTags(tags) {
  if (tags == null) return [];
  if (!Array.isArray(tags)) throw new Error('tags must be an array of strings');
  return [...new Set(tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].sort();
}

function hashContent(value) {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
}

/**
 * MarketplaceRegistry — Phase 1 asset registry on the canonical store.
 * visibility: global | shared | workspace(scopeId) | project(scopeId) | private(scopeId = owner id).
 */
export class MarketplaceRegistry {
  constructor(db) {
    if (!db) throw new Error('MarketplaceRegistry requires a store handle');
    this.db = db;
  }

  /** Register a candidate asset. Idempotent by (source_provider, source_ref) when a ref is given. */
  register(input) {
    const name = String(input?.name ?? '').trim();
    if (!name) throw new Error('name is required');
    const category = String(input?.category ?? '');
    if (!CATEGORY_SET.has(category)) throw new Error(`unknown asset category: ${category}`);
    const scope = input?.visibilityScope ?? 'private';
    if (!SCOPE_SET.has(scope)) throw new Error(`invalid visibility scope: ${scope}`);
    const scopeId = String(input?.scopeId ?? '').trim();
    if ((scope === 'project' || scope === 'workspace') && !scopeId) throw new Error(`scopeId is required for ${scope}`);
    const status = input?.status ?? 'candidate';
    if (!STATUS_SET.has(status)) throw new Error(`invalid status: ${status}`);
    const provider = String(input?.sourceProvider ?? 'internal').trim() || 'internal';
    const sourceRef = input?.sourceRef ? String(input.sourceRef).trim() : null;

    if (sourceRef) {
      const existing = this.db.prepare(
        'SELECT * FROM marketplace_assets WHERE source_provider = ? AND source_ref = ?'
      ).get(provider, sourceRef);
      if (existing) return { id: existing.id, created: false, duplicateOf: existing.id };
    }

    const id = randomUUID();
    const tags = normTags(input?.tags);
    const metadata = input?.metadata ?? {};
    const contentHash = input?.contentHash ?? hashContent({ name, description: input?.description ?? '', metadata });
    this.db.prepare(`INSERT INTO marketplace_assets
      (id, name, description, category, subcategory, tags, source_provider, source_ref, owner, version,
       visibility_scope, scope_id, status, validation_status, accessibility_status, performance_status, license,
       content_hash, metadata)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, name, String(input?.description ?? ''), category, input?.subcategory ?? null,
      JSON.stringify(tags), provider, sourceRef, input?.owner ?? null, String(input?.version ?? '0.1.0'),
      scope, scopeId, status, String(input?.validationStatus ?? 'unvalidated'),
      input?.accessibilityStatus ?? null, input?.performanceStatus ?? null, input?.license ?? null,
      contentHash, JSON.stringify(metadata),
    );
    return { id, created: true, duplicateOf: null };
  }

  /**
   * Read one asset. With a server-derived viewer the visibility predicate is
   * applied in SQL; hidden and missing rows are indistinguishable (null).
   * A viewer-less call is the trusted in-process service path only.
   */
  get(id, viewer) {
    if (viewer === undefined) {
      const row = this.db.prepare('SELECT * FROM marketplace_assets WHERE id = ?').get(id);
      return row ? hydrate(row) : null;
    }
    const visibility = visibilityClause(viewer);
    const row = this.db.prepare(`SELECT * FROM marketplace_assets WHERE id = ? AND ${visibility.sql}`).get(id, ...visibility.params);
    return row ? hydrate(row) : null;
  }

  /** Search/filter. viewer {scope, scopeId} restricts to what that viewer may see. */
  list({ category, tag, provider, viewer, query, limit = 100 } = {}) {
    const where = [];
    const params = [];
    if (category) { where.push('category = ?'); params.push(category); }
    if (provider) { where.push('source_provider = ?'); params.push(provider); }
    if (tag) { where.push('tags LIKE ?'); params.push(`%"${String(tag).toLowerCase()}"%`); }
    if (viewer) {
      if (isDerivedViewer(viewer)) {
        const visibility = visibilityClause(viewer);
        where.push(visibility.sql); params.push(...visibility.params);
      } else if (isLegacyViewer(viewer)) {
        // Legacy Phase 1 registry-only viewer shape; the HTTP routes never build it.
        where.push("(visibility_scope = 'global' OR visibility_scope = 'shared' OR (visibility_scope = ? AND scope_id = ?))");
        params.push(viewer.scope, viewer.scopeId ?? '');
      } else {
        throw new MarketplacePolicyError('marketplace/invalid-viewer', 'a server-derived marketplace viewer is required', 500);
      }
    }
    if (query) {
      where.push('(name LIKE ? OR description LIKE ? OR tags LIKE ?)');
      const q = `%${String(query).slice(0, 200)}%`;
      params.push(q, q, q);
    }
    const sql = `SELECT * FROM marketplace_assets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT ?`;
    params.push(Math.max(1, Math.min(Number(limit) || 100, 500)));
    return this.db.prepare(sql).all(...params).map(hydrate);
  }

  /**
   * Trusted in-process service transition (no actor check). The HTTP route uses
   * transitionStatus() with role authorization; this helper still enforces the
   * state graph so no code path can skip/reverse a status.
   */
  setStatus(id, status) {
    if (!STATUS_SET.has(status)) throw new Error(`invalid status: ${status}`);
    const current = this.get(id);
    if (!current) throw new Error('asset not found');
    if (!(MARKETPLACE_STATUS_TRANSITIONS[current.status] ?? []).includes(status)) {
      throw new Error(`invalid status transition: ${current.status} -> ${status}`);
    }
    const r = this.db.prepare("UPDATE marketplace_assets SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(status, id);
    if (!r.changes) throw new Error('asset not found');
    return this.get(id);
  }

  /**
   * Audited/authorized status transition used by the HTTP route. The caller
   * passes the server-derived actor and the asset owner's DB tenant id.
   * No owner id, role or viewer is ever taken from the request body.
   */
  transitionStatus(id, to, { actor, ownerTenantId = null } = {}) {
    const asset = this.get(id);
    if (!asset) throw new MarketplacePolicyError('marketplace/not-found', 'asset not found', 404);
    authorizeStatusTransition({ actor, asset, to, ownerTenantId });
    const validationStatus = to === 'validated' ? 'validated' : asset.validation_status;
    this.db.prepare(
      "UPDATE marketplace_assets SET status = ?, validation_status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
    ).run(to, validationStatus, id);
    return this.get(id);
  }

  // ---- favorites + collections (Phase 1) ----
  addFavorite(owner, assetId) {
    if (!owner || !assetId) throw new Error('owner and assetId are required');
    this.db.prepare('INSERT OR IGNORE INTO marketplace_favorites (owner, asset_id) VALUES (?,?)').run(owner, assetId);
    return { owner, assetId };
  }
  removeFavorite(owner, assetId) { this.db.prepare('DELETE FROM marketplace_favorites WHERE owner = ? AND asset_id = ?').run(owner, assetId); return { owner, assetId }; }
  listFavorites(owner, viewer) {
    if (viewer !== undefined) {
      const visibility = visibilityClause(viewer, { alias: 'a' });
      return this.db.prepare(`SELECT a.* FROM marketplace_favorites f JOIN marketplace_assets a ON a.id = f.asset_id WHERE f.owner = ? AND ${visibility.sql} ORDER BY f.created_at DESC`)
        .all(owner, ...visibility.params).map(hydrate);
    }
    return this.db.prepare('SELECT a.* FROM marketplace_favorites f JOIN marketplace_assets a ON a.id = f.asset_id WHERE f.owner = ? ORDER BY f.created_at DESC').all(owner).map(hydrate);
  }

  createCollection(name, owner = '') {
    const n = String(name ?? '').trim(); if (!n) throw new Error('name is required');
    const id = randomUUID();
    this.db.prepare('INSERT INTO marketplace_collections (id, name, owner) VALUES (?,?,?)').run(id, n, String(owner ?? ''));
    return { id, name: n, owner: String(owner ?? '') };
  }
  addToCollection(collectionId, assetId) {
    const c = this.db.prepare('SELECT id FROM marketplace_collections WHERE id = ?').get(collectionId);
    if (!c) throw new Error('collection not found');
    if (!this.get(assetId)) throw new Error('asset not found');
    this.db.prepare('INSERT OR IGNORE INTO marketplace_collection_items (collection_id, asset_id) VALUES (?,?)').run(collectionId, assetId);
    return { collectionId, assetId };
  }
  getCollection(collectionId) { return this.db.prepare('SELECT * FROM marketplace_collections WHERE id = ?').get(collectionId) ?? null; }
  listCollection(collectionId, viewer) {
    if (viewer !== undefined) {
      const visibility = visibilityClause(viewer, { alias: 'a' });
      return this.db.prepare(`SELECT a.* FROM marketplace_collection_items i JOIN marketplace_assets a ON a.id = i.asset_id WHERE i.collection_id = ? AND ${visibility.sql} ORDER BY i.added_at DESC`)
        .all(collectionId, ...visibility.params).map(hydrate);
    }
    return this.db.prepare('SELECT a.* FROM marketplace_collection_items i JOIN marketplace_assets a ON a.id = i.asset_id WHERE i.collection_id = ? ORDER BY i.added_at DESC').all(collectionId).map(hydrate);
  }
  listCollections(owner) { return this.db.prepare('SELECT * FROM marketplace_collections WHERE owner = ? ORDER BY created_at DESC').all(owner); }

  /** Real counts only (directive §18) — no speculative savings. */
  stats(viewer) {
    if (viewer !== undefined) {
      const visibility = visibilityClause(viewer);
      const group = (col) => Object.fromEntries(this.db.prepare(`SELECT ${col} AS k, count(*) AS n FROM marketplace_assets WHERE ${visibility.sql} GROUP BY ${col} ORDER BY n DESC`).all(...visibility.params).map((r) => [r.k || '', r.n]));
      const visibleFavorites = visibilityClause(viewer, { alias: 'a' });
      return {
        total: this.db.prepare(`SELECT count(*) AS n FROM marketplace_assets WHERE ${visibility.sql}`).get(...visibility.params).n,
        byCategory: group('category'), byProvider: group('source_provider'), byStatus: group('status'), byScope: group('visibility_scope'),
        favorites: this.db.prepare(`SELECT count(*) AS n FROM marketplace_favorites f JOIN marketplace_assets a ON a.id = f.asset_id WHERE f.owner = ? AND ${visibleFavorites.sql}`).get(viewer.actorId, ...visibleFavorites.params).n,
        collections: this.db.prepare('SELECT count(*) AS n FROM marketplace_collections WHERE owner = ?').get(viewer.actorId).n,
      };
    }
    const group = (col) => Object.fromEntries(this.db.prepare(`SELECT ${col} AS k, count(*) AS n FROM marketplace_assets GROUP BY ${col} ORDER BY n DESC`).all().map((r) => [r.k || '', r.n]));
    return {
      total: this.db.prepare('SELECT count(*) AS n FROM marketplace_assets').get().n,
      byCategory: group('category'), byProvider: group('source_provider'), byStatus: group('status'), byScope: group('visibility_scope'),
      favorites: this.db.prepare('SELECT count(*) AS n FROM marketplace_favorites').get().n,
      collections: this.db.prepare('SELECT count(*) AS n FROM marketplace_collections').get().n,
    };
  }

}

function hydrate(row) {
  return { ...row, tags: JSON.parse(row.tags || '[]'), metadata: JSON.parse(row.metadata || '{}') };
}
export * from './providers.js';
