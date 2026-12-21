-- 0026_challenger — structured independent challenge of decisions and claims.
-- Facts, estimates and opinions are explicitly classified; an independent
-- reviewer must submit the review before the owner decides.

CREATE TABLE IF NOT EXISTS challenger_reviews (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  decision TEXT NOT NULL,
  context TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','decided','archived')),
  reviewer TEXT,
  independence_statement TEXT,
  independent INTEGER NOT NULL DEFAULT 0 CHECK (independent IN (0,1)),
  outcome TEXT CHECK (outcome IN ('adopt','reject','revise','defer')),
  decision_conditions TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_challenger_reviews_project ON challenger_reviews(project_id, status);

CREATE TABLE IF NOT EXISTS challenger_points (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES challenger_reviews(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('assumption','supporting_evidence','contradictory_evidence','missing_information','alternative_explanation','failure_scenario','cost_implication','operational_risk','benefit','reversibility','safer_alternative','validation_experiment','condition_change','recommendation')),
  statement TEXT NOT NULL,
  fact_class TEXT NOT NULL DEFAULT 'unknown' CHECK (fact_class IN ('fact','estimate','opinion','unknown')),
  evidence TEXT,
  confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0 AND confidence <= 1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_challenger_points_review ON challenger_points(review_id, type);
