-- 0013_knowledge_governance — additive engineering-memory governance.
--
-- Adds pinning, soft delete/restore, retention windows and an automatic
-- in-place version history to knowledge_records. All new columns are
-- nullable, so existing rows keep their meaning and the existing
-- upsert/verify/list/export/import flows in KnowledgeService are untouched.

ALTER TABLE knowledge_records ADD COLUMN pinned_at TEXT;
ALTER TABLE knowledge_records ADD COLUMN retention_until TEXT;
ALTER TABLE knowledge_records ADD COLUMN deleted_at TEXT;
ALTER TABLE knowledge_records ADD COLUMN deleted_reason TEXT;
ALTER TABLE knowledge_records ADD COLUMN updated_by TEXT;

-- One row per superseded state of a knowledge record. Snapshot rows are
-- written by the trigger below whenever a tracked field changes; the
-- snapshot_json column holds the complete OLD row as JSON (nulls preserved).
CREATE TABLE IF NOT EXISTS knowledge_record_versions (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES knowledge_records(id) ON DELETE CASCADE,
  doc_version TEXT,
  snapshot_json TEXT NOT NULL,
  changed_by TEXT,
  changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_knowledge_record_versions_record
  ON knowledge_record_versions(record_id, changed_at);

-- Project-scoped governance lookups: pinned, soft-deleted and retention due.
CREATE INDEX IF NOT EXISTS idx_knowledge_project_pinned
  ON knowledge_records(project_id, pinned_at);

CREATE INDEX IF NOT EXISTS idx_knowledge_project_deleted
  ON knowledge_records(project_id, deleted_at);

CREATE INDEX IF NOT EXISTS idx_knowledge_project_retention
  ON knowledge_records(project_id, retention_until);

-- Snapshot the OLD row on every real change to content, source_uri,
-- classification or doc_version. `IS NOT` (not `<>`) is used so a NULL
-- source_uri that becomes non-NULL (or vice versa) still snapshots correctly.
-- changed_by records the NEW.updated_by value (the actor of the change).
CREATE TRIGGER IF NOT EXISTS trg_knowledge_records_version_au
AFTER UPDATE OF content, source_uri, classification, doc_version ON knowledge_records
FOR EACH ROW
WHEN OLD.content IS NOT NEW.content
  OR OLD.source_uri IS NOT NEW.source_uri
  OR OLD.classification IS NOT NEW.classification
  OR OLD.doc_version IS NOT NEW.doc_version
BEGIN
  INSERT INTO knowledge_record_versions (
    id, record_id, doc_version, snapshot_json, changed_by, changed_at
  ) VALUES (
    'krv_' || lower(hex(randomblob(8))),
    OLD.id,
    OLD.doc_version,
    json_object(
      'id', OLD.id,
      'project_id', OLD.project_id,
      'repository_id', OLD.repository_id,
      'category', OLD.category,
      'content', OLD.content,
      'source_uri', OLD.source_uri,
      'git_rev', OLD.git_rev,
      'doc_version', OLD.doc_version,
      'content_hash', OLD.content_hash,
      'classification', OLD.classification,
      'approval_status', OLD.approval_status,
      'verification_status', OLD.verification_status,
      'created_at', OLD.created_at,
      'updated_at', OLD.updated_at,
      'verified_at', OLD.verified_at,
      'pinned_at', OLD.pinned_at,
      'retention_until', OLD.retention_until,
      'deleted_at', OLD.deleted_at,
      'deleted_reason', OLD.deleted_reason,
      'updated_by', OLD.updated_by
    ),
    NEW.updated_by,
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  );
END;

-- Governance only ever soft-deletes. This cleanup keeps history from being
-- orphaned by legacy hard-delete maintenance paths (the project-delete flow
-- temporarily disables foreign_keys, so ON DELETE CASCADE alone would miss it).
CREATE TRIGGER IF NOT EXISTS trg_knowledge_records_versions_ad
AFTER DELETE ON knowledge_records
FOR EACH ROW
BEGIN
  DELETE FROM knowledge_record_versions WHERE record_id = OLD.id;
END;
