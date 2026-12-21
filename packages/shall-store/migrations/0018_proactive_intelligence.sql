-- 0018_proactive_intelligence — deduplicated owner-facing findings detected
-- from canonical work, requirements, verification and operational records.
-- Findings are not a second task queue; remediation policy is explicit metadata.

CREATE TABLE IF NOT EXISTS proactive_findings (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  project_id TEXT REFERENCES projects(id),
  category TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  title TEXT NOT NULL,
  summary TEXT,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0 AND confidence <= 1),
  business_impact TEXT,
  technical_impact TEXT,
  recommended_response TEXT,
  response_policy TEXT NOT NULL DEFAULT 'notify'
    CHECK (response_policy IN ('observe','notify','recommend','create_backlog','auto_remediate','remediate_and_verify')),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','acknowledged','snoozed','dismissed','resolved')),
  related_ref TEXT,
  owner TEXT,
  first_detected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  snoozed_until TEXT,
  resolved_at TEXT,
  resolution_evidence TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_proactive_findings_project_status ON proactive_findings(project_id, status, severity);
CREATE INDEX IF NOT EXISTS idx_proactive_findings_category ON proactive_findings(category, status);
