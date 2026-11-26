-- §103: prompt attachments. Any file type (prompt files, pictures, PDFs, …).
-- Bytes live on disk under data/attachments/; this table is the durable index
-- with integrity hash (§163 evidence discipline).
CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  initiative_id TEXT REFERENCES work_items(id),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_attachments_initiative ON attachments(initiative_id);
