-- 0042_preview_blocked_requests — retain the URLs denied by the CDP Fetch
-- authorized-host guard on preview actions and script runs for audit visibility.
ALTER TABLE preview_actions ADD COLUMN blocked_json TEXT;
ALTER TABLE preview_script_runs ADD COLUMN blocked_json TEXT;
