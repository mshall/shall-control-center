-- Workforce extension: departments, role catalogue (versioned), team templates,
-- routing preferences, workload targets, structured agent events.
-- Roles are never coupled to a provider; bindings live in routing_prefs (soft).

CREATE TABLE departments (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mission TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE agent_roles (
  id TEXT PRIMARY KEY,
  department_id TEXT NOT NULL REFERENCES departments(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '🤖',
  summary TEXT NOT NULL DEFAULT '',
  responsibilities TEXT NOT NULL DEFAULT '',
  skills TEXT NOT NULL DEFAULT '[]',        -- JSON array incl. tech specializations
  prompt_template TEXT NOT NULL DEFAULT '', -- role-specific instruction (rich text)
  permissions_json TEXT NOT NULL DEFAULT '{}',
  quality_json TEXT NOT NULL DEFAULT '{}',  -- review requirements, DoR/DoD extras
  escalation_json TEXT NOT NULL DEFAULT '{}',
  max_concurrency INTEGER NOT NULL DEFAULT 2,
  exec_budget_json TEXT NOT NULL DEFAULT '{}',
  project_eligibility TEXT NOT NULL DEFAULT 'all', -- all | list JSON
  enabled INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  cloned_from TEXT REFERENCES agent_roles(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Immutable history so previous role configurations can be restored.
CREATE TABLE agent_role_versions (
  id TEXT PRIMARY KEY,
  role_id TEXT NOT NULL REFERENCES agent_roles(id),
  version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  changed_by TEXT NOT NULL DEFAULT 'owner',
  changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(role_id, version)
);

CREATE TABLE team_templates (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  role_slugs TEXT NOT NULL DEFAULT '[]', -- JSON array of agent_roles.slug
  editable INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE project_teams (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  template_id TEXT REFERENCES team_templates(id),
  role_id TEXT NOT NULL REFERENCES agent_roles(id),
  shared INTEGER NOT NULL DEFAULT 0, -- shared across projects, contexts stay isolated
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, role_id)
);

-- Soft provider/model preferences per role (never hard-coupled).
CREATE TABLE routing_prefs (
  id TEXT PRIMARY KEY,
  role_id TEXT NOT NULL REFERENCES agent_roles(id),
  preferred TEXT,                 -- provider kind or NULL (automatic)
  alternatives TEXT NOT NULL DEFAULT '[]', -- JSON array of provider kinds
  local_only INTEGER NOT NULL DEFAULT 0,
  routing_mode TEXT NOT NULL DEFAULT 'automatic', -- automatic|local_only|max_quality|fast|cost|balanced|manual_*
  min_benchmark REAL,             -- NULL = unknown, never invented
  max_cost_class TEXT,            -- free | subscription | NULL
  max_classification TEXT,        -- highest data class this role may receive
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(role_id)
);

-- Workload distribution targets; scope: global|project|department|role|technology|complexity
CREATE TABLE workload_targets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'global',
  scope_id TEXT NOT NULL DEFAULT '*',
  provider TEXT NOT NULL,         -- local | kimi-cli | claude | cursor-agent | codex
  pct REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(scope, scope_id, provider)
);

-- Structured cross-agent events (§9): durable, deduplicated, versioned.
CREATE TABLE agent_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,             -- TASK_CREATED … POST_DEPLOYMENT_VERIFIED
  version INTEGER NOT NULL DEFAULT 1,
  project_id TEXT REFERENCES projects(id),
  work_item_id TEXT REFERENCES work_items(id),
  actor_role_id TEXT REFERENCES agent_roles(id),
  actor_kind TEXT NOT NULL DEFAULT 'system', -- system|agent|human
  correlation_id TEXT NOT NULL,
  causation_id TEXT,              -- event this one replies to
  delegation_depth INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL DEFAULT '{}',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  dedup_key TEXT UNIQUE,          -- idempotency
  delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_agent_events_item ON agent_events(work_item_id);
CREATE INDEX idx_agent_events_corr ON agent_events(correlation_id);

-- Collaboration guardrails (configurable limits, §9).
CREATE TABLE collab_limits (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  max_delegation_depth INTEGER NOT NULL DEFAULT 4,
  max_events_per_item INTEGER NOT NULL DEFAULT 200,
  max_retries INTEGER NOT NULL DEFAULT 3,
  max_event_seconds INTEGER NOT NULL DEFAULT 86400
);
INSERT INTO collab_limits (id) VALUES ('default');

-- Workforce settings: concurrency, scheduler defaults (§7), automation toggles (§17).
CREATE TABLE workforce_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
