-- 0058_v6_workforce_agent_link — optionally link a planned game production
-- role to an existing AgentOrg agent in the same organization. Still planning
-- metadata; linking does not assign work items or execute the agent.
ALTER TABLE game_workforce_assignments ADD COLUMN agent_id TEXT;
CREATE INDEX IF NOT EXISTS idx_game_workforce_agent ON game_workforce_assignments(agent_id);
