-- 0004_soft_delete — owner-managed soft delete for work items (spec §79).
-- Deletion never destroys the record: the row, its classification and its
-- transition history stay intact for audit (§163); deleted items simply leave
-- the active board and appear in a separate, restorable column.

ALTER TABLE work_items ADD COLUMN deleted_at TEXT;
ALTER TABLE work_items ADD COLUMN deleted_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_work_items_deleted ON work_items (deleted_at);
