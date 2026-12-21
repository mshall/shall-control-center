-- 0016_command_idempotency — idempotent prompt submission keys.
-- The key lives in prompt_runs.metadata_json.commandId; the expression index
-- makes duplicate mobile/relay submissions race-safe without a second queue.

CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_runs_command_id
  ON prompt_runs(project_id, json_extract(metadata_json, '$.commandId'))
  WHERE json_extract(metadata_json, '$.commandId') IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_prompt_runs_updated ON prompt_runs(project_id, updated_at DESC);
