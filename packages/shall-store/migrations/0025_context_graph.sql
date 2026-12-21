-- 0025_context_graph — project-scoped graph of canonical project records and
-- explicit links. Observed/inferred provenance, confidence and evidence are
-- stored; stale observed nodes/edges are flagged rather than silently deleted.

CREATE TABLE IF NOT EXISTS context_nodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  label TEXT NOT NULL,
  summary TEXT,
  source_ref TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  observed INTEGER NOT NULL DEFAULT 1 CHECK (observed IN (0,1)),
  stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0,1)),
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, node_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_context_nodes_project ON context_nodes(project_id, node_type, stale);

CREATE TABLE IF NOT EXISTS context_edges (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_node_id TEXT NOT NULL REFERENCES context_nodes(id) ON DELETE CASCADE,
  to_node_id TEXT NOT NULL REFERENCES context_nodes(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK (relation IN ('depends_on','implements','supersedes','conflicts_with','verified_by','changed_by','related_to','regressed_by','approved_by','blocked_by','assigned_to','contains','part_of')),
  provenance TEXT NOT NULL DEFAULT 'observed' CHECK (provenance IN ('observed','inferred')),
  confidence REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0 AND confidence <= 1),
  evidence TEXT,
  source_ref TEXT,
  stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0,1)),
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  verified_at TEXT,
  UNIQUE(project_id, from_node_id, to_node_id, relation, provenance)
);
CREATE INDEX IF NOT EXISTS idx_context_edges_project ON context_edges(project_id, stale);
CREATE INDEX IF NOT EXISTS idx_context_edges_from ON context_edges(from_node_id);
CREATE INDEX IF NOT EXISTS idx_context_edges_to ON context_edges(to_node_id);
