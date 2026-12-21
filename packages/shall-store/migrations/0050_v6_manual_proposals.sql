-- 0050_v6_manual_proposals — Manual mode reviewable action proposals with
-- one-shot owner approval/rejection. Approval does not bypass policy gates.
CREATE TABLE IF NOT EXISTS permission_proposals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  prompt_id TEXT,
  requested_mode TEXT NOT NULL CHECK (requested_mode IN ('execute','autonomous')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  decision_note TEXT,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_permission_proposals_project ON permission_proposals(project_id, user_id, created_at);
ALTER TABLE prompt_runs ADD COLUMN manual_proposal_id TEXT;
