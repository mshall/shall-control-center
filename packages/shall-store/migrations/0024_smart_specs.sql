-- 0024_smart_specs — structured product specifications with explicit
-- requirement classification, review workflow, immutable versions and an
-- optional link to a mission created after approval.

CREATE TABLE IF NOT EXISTS specifications (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  idea TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','REVIEW','REFINE','APPROVE','PLAN','EXECUTE','VERIFY')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  sections_json TEXT NOT NULL DEFAULT '{}',
  evidence TEXT,
  mission_id TEXT REFERENCES objectives(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL DEFAULT 'owner',
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_specifications_project ON specifications(project_id, status);

CREATE TABLE IF NOT EXISTS spec_requirements (
  id TEXT PRIMARY KEY,
  spec_id TEXT NOT NULL REFERENCES specifications(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requirement_key TEXT NOT NULL,
  wording TEXT NOT NULL,
  classification TEXT NOT NULL
    CHECK (classification IN ('owner_requested','derived_technical_dependency','suggested_improvement','assumption','unresolved_decision','out_of_scope')),
  section TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(spec_id, requirement_key)
);
CREATE INDEX IF NOT EXISTS idx_spec_requirements_spec ON spec_requirements(spec_id, classification);

CREATE TABLE IF NOT EXISTS spec_versions (
  id TEXT PRIMARY KEY,
  spec_id TEXT NOT NULL REFERENCES specifications(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  title TEXT NOT NULL,
  idea TEXT NOT NULL,
  status TEXT NOT NULL,
  sections_json TEXT NOT NULL,
  requirements_json TEXT NOT NULL,
  changed_by TEXT NOT NULL DEFAULT 'owner',
  change_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(spec_id, version)
);
CREATE TRIGGER IF NOT EXISTS spec_versions_no_update BEFORE UPDATE ON spec_versions
BEGIN SELECT RAISE(ABORT, 'spec_versions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS spec_versions_no_delete BEFORE DELETE ON spec_versions
BEGIN SELECT RAISE(ABORT, 'spec_versions is append-only'); END;
CREATE INDEX IF NOT EXISTS idx_spec_versions_spec ON spec_versions(spec_id, version);
