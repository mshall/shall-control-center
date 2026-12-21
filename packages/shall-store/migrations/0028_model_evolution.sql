-- 0028_model_evolution — Champion vs Challenger qualification records with
-- measured comparisons, manual promotion by task category and rollback.
-- Promotions require identity/source, compatibility, license, storage and
-- evidence-bearing measurements; no automatic model download/removal occurs.

CREATE TABLE IF NOT EXISTS model_evolution_reviews (
  id TEXT PRIMARY KEY,
  task_category TEXT NOT NULL CHECK (task_category IN ('code_generation','architecture_analysis','testing','debugging','documentation','general')),
  champion_identifier TEXT NOT NULL,
  champion_version TEXT,
  candidate_identifier TEXT NOT NULL,
  candidate_version TEXT,
  candidate_source TEXT,
  license_name TEXT,
  license_suitable INTEGER NOT NULL DEFAULT 0 CHECK (license_suitable IN (0,1)),
  quantization TEXT,
  context_window INTEGER,
  tool_support TEXT,
  memory_requirement_gb REAL,
  storage_gb REAL,
  source_verified INTEGER NOT NULL DEFAULT 0 CHECK (source_verified IN (0,1)),
  compatibility TEXT NOT NULL DEFAULT 'unknown' CHECK (compatibility IN ('unknown','compatible','incompatible')),
  storage_verified INTEGER NOT NULL DEFAULT 0 CHECK (storage_verified IN (0,1)),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','evaluated','promoted','rejected')),
  recommendation TEXT NOT NULL DEFAULT 'insufficient_evidence'
    CHECK (recommendation IN ('promote','keep_champion','insufficient_evidence','not_qualified')),
  summary TEXT,
  evaluated_at TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_model_evolution_reviews_category ON model_evolution_reviews(task_category, status);

CREATE TABLE IF NOT EXISTS model_evolution_measurements (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES model_evolution_reviews(id) ON DELETE CASCADE,
  metric TEXT NOT NULL CHECK (metric IN ('functional_quality','tool_reliability','task_quality','latency_ms','memory_gb','storage_gb','context_window_tokens','general_quality')),
  champion_value REAL NOT NULL,
  candidate_value REAL NOT NULL,
  unit TEXT,
  higher_is_better INTEGER NOT NULL DEFAULT 1 CHECK (higher_is_better IN (0,1)),
  sample_size INTEGER,
  evidence TEXT NOT NULL,
  measured_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_model_evolution_measurements_review ON model_evolution_measurements(review_id, metric);

CREATE TABLE IF NOT EXISTS model_champions (
  task_category TEXT PRIMARY KEY,
  model_identifier TEXT NOT NULL,
  model_version TEXT,
  previous_model_identifier TEXT,
  review_id TEXT REFERENCES model_evolution_reviews(id) ON DELETE SET NULL,
  promoted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS model_promotion_events (
  id TEXT PRIMARY KEY,
  task_category TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('promote','rollback')),
  from_identifier TEXT,
  to_identifier TEXT NOT NULL,
  review_id TEXT,
  actor TEXT NOT NULL DEFAULT 'owner',
  evidence TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER IF NOT EXISTS model_promotion_events_no_update BEFORE UPDATE ON model_promotion_events
BEGIN SELECT RAISE(ABORT, 'model_promotion_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS model_promotion_events_no_delete BEFORE DELETE ON model_promotion_events
BEGIN SELECT RAISE(ABORT, 'model_promotion_events is append-only'); END;
CREATE INDEX IF NOT EXISTS idx_model_promotion_events_category ON model_promotion_events(task_category, created_at);
