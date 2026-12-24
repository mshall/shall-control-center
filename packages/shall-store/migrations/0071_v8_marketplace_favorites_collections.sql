-- 0071_v8_marketplace_favorites_collections — Shall Marketplace Phase 1: favorites + collections.
-- Additive only, IF NOT EXISTS everywhere, no prior migration edited.
CREATE TABLE IF NOT EXISTS marketplace_favorites (
  owner TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (owner, asset_id)
);
CREATE TABLE IF NOT EXISTS marketplace_collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS marketplace_collection_items (
  collection_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (collection_id, asset_id)
);
