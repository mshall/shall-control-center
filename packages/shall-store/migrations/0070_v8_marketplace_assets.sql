-- 0070_v8_marketplace_assets — Shall Marketplace asset registry foundation (Phase 1, directive 2026-12-24).
-- Additive only, IF NOT EXISTS everywhere, no prior migration edited.
-- Visibility is a scope + scope_id pair: private (owner only), project, workspace, shared, global.
-- source_provider is an open string so future providers need no schema change.
CREATE TABLE IF NOT EXISTS marketplace_assets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  subcategory TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  source_provider TEXT NOT NULL DEFAULT 'internal',
  source_ref TEXT,
  owner TEXT,
  version TEXT NOT NULL DEFAULT '0.1.0',
  visibility_scope TEXT NOT NULL DEFAULT 'private' CHECK (visibility_scope IN ('private','project','workspace','shared','global')),
  scope_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','validated','published','deprecated')),
  validation_status TEXT NOT NULL DEFAULT 'unvalidated',
  accessibility_status TEXT,
  performance_status TEXT,
  license TEXT,
  content_hash TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_marketplace_assets_category ON marketplace_assets(category);
CREATE INDEX IF NOT EXISTS idx_marketplace_assets_scope ON marketplace_assets(visibility_scope, scope_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_marketplace_assets_source ON marketplace_assets(source_provider, source_ref) WHERE source_ref IS NOT NULL AND source_ref <> '';
