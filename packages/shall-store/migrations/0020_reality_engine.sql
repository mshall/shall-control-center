-- 0020_reality_engine — feature-level evidence matrix for the Engineering
-- Reality Engine. Capability state is computed from fresh evidence and linked
-- requirement status; it is not a manually assigned arbitrary score.

CREATE TABLE IF NOT EXISTS reality_capabilities (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  feature_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  business_outcome TEXT,
  claimed_state TEXT NOT NULL DEFAULT 'proposed'
    CHECK (claimed_state IN ('proposed','specified','implemented','connected','test_passing','runtime_verified','journey_verified','business_verified','operationally_verified','degraded','regressed')),
  current_revision TEXT,
  environment TEXT,
  requirement_ids_json TEXT NOT NULL DEFAULT '[]',
  incident_state TEXT CHECK (incident_state IN ('degraded','regressed')),
  incident_reason TEXT,
  incident_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, feature_key)
);
CREATE INDEX IF NOT EXISTS idx_reality_capabilities_project ON reality_capabilities(project_id, feature_key);

CREATE TABLE IF NOT EXISTS reality_evidence (
  id TEXT PRIMARY KEY,
  capability_id TEXT NOT NULL REFERENCES reality_capabilities(id) ON DELETE CASCADE,
  dimension TEXT NOT NULL
    CHECK (dimension IN ('requirements','implementation','integration','runtime','user_journey','business_outcome','operational_readiness')),
  evidence_type TEXT NOT NULL
    CHECK (evidence_type IN ('source_reference','commit','git_diff','test_execution','browser_screenshot','browser_trace','synthetic_workflow','api_verification','build_output','review_record','deployment_identifier','runtime_health','business_metric')),
  reference TEXT NOT NULL,
  summary TEXT,
  observed_at TEXT NOT NULL,
  source_revision TEXT,
  environment TEXT,
  confidence REAL NOT NULL DEFAULT 0.8 CHECK (confidence >= 0 AND confidence <= 1),
  freshness_ttl_seconds INTEGER NOT NULL DEFAULT 604800 CHECK (freshness_ttl_seconds > 0 AND freshness_ttl_seconds <= 31536000),
  verified_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_reality_evidence_capability ON reality_evidence(capability_id, dimension);
