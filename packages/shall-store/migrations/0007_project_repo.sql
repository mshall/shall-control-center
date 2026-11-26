-- 0007_project_repo — link a project to its git repository (Phase 15).
ALTER TABLE projects ADD COLUMN repo_url TEXT;
ALTER TABLE projects ADD COLUMN repo_path TEXT;
