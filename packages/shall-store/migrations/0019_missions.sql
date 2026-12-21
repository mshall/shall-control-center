-- 0019_missions — missions are strategic objectives with a lifecycle, bounded
-- autonomy metadata and an append-only change history. No second strategic
-- objective store is introduced; mission fields extend objectives in place.

ALTER TABLE objectives ADD COLUMN mission_status TEXT NOT NULL DEFAULT 'draft'
  CHECK (mission_status IN ('draft','assessing','planning','ready','active','monitoring','waiting','blocked','reviewing','verified','completed','suspended','cancelled'));
ALTER TABLE objectives ADD COLUMN baseline TEXT;
ALTER TABLE objectives ADD COLUMN current_state TEXT;
ALTER TABLE objectives ADD COLUMN target_state TEXT;
ALTER TABLE objectives ADD COLUMN autonomy_level TEXT NOT NULL DEFAULT 'L1'
  CHECK (autonomy_level IN ('L0','L1','L2','L3','L4','L5','L6'));
ALTER TABLE objectives ADD COLUMN workforce_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE objectives ADD COLUMN authorized_workspaces_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE objectives ADD COLUMN authorized_repositories_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE objectives ADD COLUMN risk_appetite TEXT;
ALTER TABLE objectives ADD COLUMN verification_policy TEXT;
ALTER TABLE objectives ADD COLUMN stop_conditions TEXT;
ALTER TABLE objectives ADD COLUMN escalation_policy TEXT;
ALTER TABLE objectives ADD COLUMN resource_limits_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE objectives ADD COLUMN last_planned_at TEXT;

UPDATE objectives SET mission_status = CASE status
  WHEN 'active' THEN 'active' WHEN 'blocked' THEN 'blocked' WHEN 'completed' THEN 'completed'
  WHEN 'cancelled' THEN 'cancelled' ELSE 'draft' END;

CREATE TABLE IF NOT EXISTS mission_events (
  id TEXT PRIMARY KEY,
  objective_id TEXT NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('created','updated','status_changed','scope_changed','requirement_changed','state_changed','plan_changed','replanned','milestone_changed','note','migrated')),
  summary TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  actor TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_mission_events_objective ON mission_events(objective_id, created_at);

-- The history is immutable at the storage layer, not only by convention.
CREATE TRIGGER IF NOT EXISTS mission_events_no_update BEFORE UPDATE ON mission_events
BEGIN SELECT RAISE(ABORT, 'mission_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS mission_events_no_delete BEFORE DELETE ON mission_events
BEGIN SELECT RAISE(ABORT, 'mission_events is append-only'); END;

INSERT INTO mission_events (id,objective_id,type,summary,detail_json,actor,created_at)
SELECT 'me_migrated_' || id, id, 'migrated',
  'Existing strategic objective retained; mission lifecycle fields initialized.',
  '{"from":"V4 objective register","missionStatus":"' || mission_status || '"}',
  'migration:0019', updated_at
FROM objectives
WHERE NOT EXISTS (SELECT 1 FROM mission_events e WHERE e.objective_id = objectives.id);
