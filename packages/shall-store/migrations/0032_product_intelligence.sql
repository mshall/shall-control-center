-- 0032_product_intelligence — source-tracked market observations and a
-- reviewable opportunity backlog. Unverified observations never become
-- mandatory implementation work automatically.

CREATE TABLE IF NOT EXISTS product_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT,
  publisher TEXT,
  source_type TEXT NOT NULL DEFAULT 'other'
    CHECK (source_type IN ('competitor','review','app_store','pricing_page','publication','regulatory','owner_feedback','other')),
  retrieved_at TEXT NOT NULL,
  published_at TEXT,
  market TEXT,
  currency TEXT,
  reliability TEXT NOT NULL DEFAULT 'unknown' CHECK (reliability IN ('high','medium','low','unknown')),
  access_notes TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, url)
);
CREATE INDEX IF NOT EXISTS idx_product_sources_project ON product_sources(project_id, source_type);

CREATE TABLE IF NOT EXISTS product_observations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES product_sources(id) ON DELETE CASCADE,
  competitor TEXT,
  category TEXT NOT NULL CHECK (category IN ('feature','pricing','complaint','market_trend','technology','regulatory','customer_feedback')),
  statement TEXT NOT NULL,
  evidence_excerpt TEXT,
  price_amount REAL,
  price_currency TEXT,
  price_period TEXT,
  market TEXT,
  confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0 AND confidence <= 1),
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','reviewed','outdated')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_product_observations_project ON product_observations(project_id, category, verification_status);

CREATE TABLE IF NOT EXISTS product_opportunities (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  observation_id TEXT REFERENCES product_observations(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  rationale TEXT NOT NULL,
  proposed_experiment TEXT,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','reviewing','accepted','rejected','archived')),
  owner_decision TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_product_opportunities_project ON product_opportunities(project_id, status);
