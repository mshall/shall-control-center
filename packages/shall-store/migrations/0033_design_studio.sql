-- 0033_design_studio — design systems, tokens, component inventory and visual
-- annotations. Review checks are explicit; no automatic source changes,
-- component reuse edits or protected asset publication.

CREATE TABLE IF NOT EXISTS design_systems (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  direction TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','archived')),
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, name)
);
CREATE INDEX IF NOT EXISTS idx_design_systems_project ON design_systems(project_id, status);

CREATE TABLE IF NOT EXISTS design_tokens (
  id TEXT PRIMARY KEY,
  system_id TEXT NOT NULL REFERENCES design_systems(id) ON DELETE CASCADE,
  token_type TEXT NOT NULL CHECK (token_type IN ('color','typography','spacing','radius','motion','shadow','other')),
  name TEXT NOT NULL,
  value TEXT,
  light_value TEXT,
  dark_value TEXT,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(system_id, token_type, name)
);
CREATE INDEX IF NOT EXISTS idx_design_tokens_system ON design_tokens(system_id, token_type);

CREATE TABLE IF NOT EXISTS design_components (
  id TEXT PRIMARY KEY,
  system_id TEXT NOT NULL REFERENCES design_systems(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  purpose TEXT,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','implemented','reviewed')),
  accessibility_notes TEXT,
  rtl_notes TEXT,
  source_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(system_id, name)
);
CREATE INDEX IF NOT EXISTS idx_design_components_system ON design_components(system_id, status);

CREATE TABLE IF NOT EXISTS design_annotations (
  id TEXT PRIMARY KEY,
  system_id TEXT NOT NULL REFERENCES design_systems(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  page_url TEXT,
  component_name TEXT,
  selector TEXT,
  viewport TEXT,
  theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light','dark','system','other')),
  language TEXT NOT NULL DEFAULT 'en',
  comment TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','resolved','rejected')),
  evidence TEXT,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_design_annotations_system ON design_annotations(system_id, status);
