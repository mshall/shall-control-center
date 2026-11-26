-- 0003_discovery — model discovery support (spec §58–§62).
-- Eligibility evaluations are an append-only audit trail: a failed gate is a
-- fact of record and must never be silently overwritten (§60, §163).

CREATE TABLE IF NOT EXISTS model_eligibility_audits (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES models(id),
  eligible INTEGER NOT NULL,
  gates_json TEXT NOT NULL,
  evaluated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_eligibility_model ON model_eligibility_audits (model_id, evaluated_at DESC);
