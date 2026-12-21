-- 0045_proactive_finding_actions — explicit owner conversion of a proactive
-- finding into an Action Required review item.
ALTER TABLE proactive_findings ADD COLUMN action_item_id TEXT;
