-- 0036_commercial_readiness — edition/entitlement bookkeeping for commercial
-- readiness. No payment processing, invoicing, tax or license-key enforcement.

CREATE TABLE IF NOT EXISTS commercial_editions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  license_model TEXT NOT NULL DEFAULT 'subscription'
    CHECK (license_model IN ('free','subscription','one_time','self_hosted','internal')),
  seat_limit INTEGER CHECK (seat_limit IS NULL OR seat_limit > 0),
  included_features_json TEXT NOT NULL DEFAULT '[]',
  limits_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(tenant_id, key)
);
CREATE INDEX IF NOT EXISTS idx_commercial_editions_tenant ON commercial_editions(tenant_id, status);

CREATE TABLE IF NOT EXISTS tenant_plans (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  edition_id TEXT NOT NULL REFERENCES commercial_editions(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','cancelled')),
  assigned_by TEXT NOT NULL DEFAULT 'owner',
  assigned_at TEXT NOT NULL,
  note TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feature_overrides (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  limit_value INTEGER CHECK (limit_value IS NULL OR limit_value >= 0),
  source TEXT NOT NULL DEFAULT 'manual_override' CHECK (source IN ('manual_override','trial','contract')),
  expires_at TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(tenant_id, feature_key)
);

CREATE TABLE IF NOT EXISTS commercial_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('edition_created','plan_assigned','override_set','override_cleared')),
  actor TEXT NOT NULL DEFAULT 'owner',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS commercial_events_no_update BEFORE UPDATE ON commercial_events
BEGIN SELECT RAISE(ABORT, 'commercial_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS commercial_events_no_delete BEFORE DELETE ON commercial_events
BEGIN SELECT RAISE(ABORT, 'commercial_events is append-only'); END;
CREATE INDEX IF NOT EXISTS idx_commercial_events_tenant ON commercial_events(tenant_id, created_at);
