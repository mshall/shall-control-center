-- 0005_routing — durable routing decisions (spec §44-§46, REQ-012/017/020).
-- Every automated provider/model/device choice is recorded with its rationale
-- so the owner can audit why work went where.
CREATE TABLE routing_decisions (
  id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL REFERENCES work_items(id),
  decision TEXT NOT NULL CHECK (decision IN ('route_local_model','route_provider_cli','queued_handoff','waiting')),
  capacity_json TEXT NOT NULL DEFAULT '{}',
  rationale_json TEXT NOT NULL DEFAULT '[]',
  alternatives_json TEXT NOT NULL DEFAULT '[]',
  actor TEXT NOT NULL DEFAULT 'router',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_routing_work_item ON routing_decisions (work_item_id, created_at);
