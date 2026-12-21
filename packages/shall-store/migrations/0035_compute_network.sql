-- 0035_compute_network — authorized engineering worker nodes separate from
-- mobile remote-control devices, plus expiring work leases. One coordinator
-- (the authoritative host runtime); no duplicate execution engine is created.

CREATE TABLE IF NOT EXISTS compute_nodes (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  cpu_cores INTEGER,
  memory_gb REAL,
  gpu TEXT,
  local_runtimes_json TEXT NOT NULL DEFAULT '[]',
  installed_models_json TEXT NOT NULL DEFAULT '[]',
  supported_tools_json TEXT NOT NULL DEFAULT '[]',
  available_storage_gb REAL,
  network_health TEXT NOT NULL DEFAULT 'unknown' CHECK (network_health IN ('online','degraded','offline','unknown')),
  supported_classifications_json TEXT NOT NULL DEFAULT '["project_internal"]',
  execution_permissions_json TEXT NOT NULL DEFAULT '{}',
  availability_schedule TEXT,
  max_concurrent_leases INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrent_leases > 0 AND max_concurrent_leases <= 32),
  status TEXT NOT NULL DEFAULT 'enrolled' CHECK (status IN ('enrolled','paused','revoked')),
  last_heartbeat_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(owner_user_id, name)
);
CREATE INDEX IF NOT EXISTS idx_compute_nodes_owner ON compute_nodes(owner_user_id, status);

CREATE TABLE IF NOT EXISTS compute_leases (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  worker_id TEXT NOT NULL,
  task_ref TEXT NOT NULL,
  classification TEXT NOT NULL DEFAULT 'project_internal',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','expired','completed')),
  lease_expires_at TEXT NOT NULL,
  last_heartbeat_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_compute_leases_node ON compute_leases(node_id, status, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_compute_leases_project ON compute_leases(project_id, status);
