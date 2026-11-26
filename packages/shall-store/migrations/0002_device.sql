-- Schema v2: device pairing tokens + durable task leases (spec §21, §25)
CREATE TABLE IF NOT EXISTS pairing_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Durable execution leases with fencing tokens: prevents duplicate execution
-- after device disconnect/reconnect (spec §25).
CREATE TABLE IF NOT EXISTS task_leases (
  id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL REFERENCES work_items(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  fencing_token INTEGER NOT NULL,
  operation_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held','released','expired','fenced')),
  acquired_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  UNIQUE (work_item_id, fencing_token)
);
CREATE INDEX IF NOT EXISTS idx_leases_work_item ON task_leases(work_item_id, state);

-- Monotonic fencing sequence per work item
CREATE TABLE IF NOT EXISTS fencing_counters (
  work_item_id TEXT PRIMARY KEY REFERENCES work_items(id),
  next_token INTEGER NOT NULL DEFAULT 1
);
