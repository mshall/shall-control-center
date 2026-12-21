-- 0027_startup_templates — reusable startup/company templates with versions,
-- preview/export/import and project instantiation. Built-ins contain generic
-- engineering guidance only, never private company data.

CREATE TABLE IF NOT EXISTS startup_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('healthcare_platform','banking_fintech','saas','marketplace','ecommerce','mobile_app','enterprise_app','ai_product','internal_platform','personal_app','custom')),
  description TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0,1)),
  config_json TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(name, version)
);
CREATE INDEX IF NOT EXISTS idx_startup_templates_category ON startup_templates(category, name, version);

ALTER TABLE projects ADD COLUMN template_id TEXT;
ALTER TABLE projects ADD COLUMN template_version INTEGER;
