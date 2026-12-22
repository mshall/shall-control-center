-- 0065_v64_ownership_columns — V6.4 A05 follow-up: additive ownership attribution
-- for previously owner-only event feeds (owner prefix: v64 ownership columns).
--
-- Additive only: nullable columns + indexes + ownership-only triggers. No existing
-- row is rewritten or deleted and no existing column is changed. Rows that predate
-- this migration keep NULL ownership and stay visible only on the instance-owner
-- legacy path (NULL = owner-only, never "public").
--
-- Ownership semantics (all nullable; NULL means owner-only):
--   * account_id      — shall_accounts.id of the verified session principal that
--                       caused the row. Deliberately not a FOREIGN KEY on the
--                       append-only event tables: attribution is written once from
--                       the session and the event tables forbid DELETE/UPDATE.
--   * tenant_id       — tenants.id tenant of that principal (commercial_events
--                       already has a NOT NULL tenant_id; no new tenant column).
--   * project_id      — projects.id when the mutation request explicitly named a
--                       project scope (NULL = no project context).
--   * organization_id — organizations.id scope (commercial_events only).
--
-- Writes: the existing services keep their INSERT column lists and therefore leave
-- ownership NULL (legacy unconfigured behaviour is unchanged). app.js stamps the
-- verified session actor onto the row(s) created by an authenticated mutation. To
-- allow exactly that one-time stamp, the append-only UPDATE trigger on
-- model_promotion_events / commercial_events is recreated so the ownership columns
-- may be set once from NULL while every payload column stays immutable. After an
-- ownership column is set, no UPDATE is allowed. plugin_events gets the same
-- one-time attribution guard (it previously had none).
--
-- Deliberately NOT changed (documented in docs/implementation/workstreams/
-- v64-owner-columns.md): game_engine_registry and game_creative_providers. They
-- are instance-global catalogues with global UNIQUE keys (adapter_key+install_path,
-- name), built-in rows mixed with owner-entered rows, and no per-row ownership
-- predicate that could be filtered without changing registry semantics. Plugins /
-- plugin_versions / plugin config remain instance-global and owner-only; only
-- plugin_events rows receive attribution. The commercial editions / plan /
-- overrides routes remain instance-owner-only; only the event feed is scoped.

ALTER TABLE model_promotion_events ADD COLUMN account_id TEXT;
ALTER TABLE model_promotion_events ADD COLUMN tenant_id TEXT;
ALTER TABLE model_promotion_events ADD COLUMN project_id TEXT;

ALTER TABLE plugin_events ADD COLUMN account_id TEXT;
ALTER TABLE plugin_events ADD COLUMN tenant_id TEXT;

ALTER TABLE commercial_events ADD COLUMN account_id TEXT;
ALTER TABLE commercial_events ADD COLUMN organization_id TEXT;
ALTER TABLE commercial_events ADD COLUMN project_id TEXT;

CREATE INDEX IF NOT EXISTS idx_model_promotion_events_account ON model_promotion_events(account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_model_promotion_events_tenant ON model_promotion_events(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_model_promotion_events_project ON model_promotion_events(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_plugin_events_account ON plugin_events(account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_plugin_events_tenant ON plugin_events(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_commercial_events_account ON commercial_events(account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_commercial_events_org ON commercial_events(organization_id, created_at);
CREATE INDEX IF NOT EXISTS idx_commercial_events_project ON commercial_events(project_id, created_at);

-- An attribution pair must be present or absent together. NULL/NULL is the legacy
-- owner-only row and is accepted for pre-0065 writers.
CREATE TRIGGER IF NOT EXISTS model_promotion_events_ownership_pair_insert
BEFORE INSERT ON model_promotion_events
WHEN (NEW.account_id IS NULL) <> (NEW.tenant_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'model_promotion_events account_id and tenant_id must be set together');
END;

CREATE TRIGGER IF NOT EXISTS plugin_events_ownership_pair_insert
BEFORE INSERT ON plugin_events
WHEN (NEW.account_id IS NULL) <> (NEW.tenant_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'plugin_events account_id and tenant_id must be set together');
END;

-- Recreate the 0028 append-only UPDATE guard: the ONLY permitted update is the
-- one-time NULL -> attributed transition of the three ownership columns, with every
-- payload column byte-identical. Error text keeps the `append-only` wording used
-- by existing direct-SQL tests.
DROP TRIGGER IF EXISTS model_promotion_events_no_update;
CREATE TRIGGER model_promotion_events_append_only_ownership
BEFORE UPDATE ON model_promotion_events
WHEN NOT (
  OLD.account_id IS NULL
  AND OLD.tenant_id IS NULL
  AND OLD.project_id IS NULL
  AND NEW.account_id IS NOT NULL
  AND NEW.tenant_id IS NOT NULL
  AND NEW.id IS OLD.id
  AND NEW.task_category IS OLD.task_category
  AND NEW.type IS OLD.type
  AND NEW.from_identifier IS OLD.from_identifier
  AND NEW.to_identifier IS OLD.to_identifier
  AND NEW.review_id IS OLD.review_id
  AND NEW.actor IS OLD.actor
  AND NEW.evidence IS OLD.evidence
  AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'model_promotion_events is append-only: only one-time ownership attribution is allowed');
END;

-- Recreate the 0036 append-only UPDATE guard for commercial_events. tenant_id and
-- every payload column stay immutable; only the three new ownership columns can
-- be attributed once.
DROP TRIGGER IF EXISTS commercial_events_no_update;
CREATE TRIGGER commercial_events_append_only_ownership
BEFORE UPDATE ON commercial_events
WHEN NOT (
  OLD.account_id IS NULL
  AND OLD.organization_id IS NULL
  AND OLD.project_id IS NULL
  AND NEW.account_id IS NOT NULL
  AND NEW.id IS OLD.id
  AND NEW.tenant_id IS OLD.tenant_id
  AND NEW.type IS OLD.type
  AND NEW.actor IS OLD.actor
  AND NEW.detail_json IS OLD.detail_json
  AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'commercial_events is append-only: only one-time ownership attribution is allowed');
END;

-- plugin_events previously had no UPDATE guard. Allow only the same one-time
-- attribution; all payload columns remain immutable and attributed rows lock.
DROP TRIGGER IF EXISTS plugin_events_ownership_only_update;
CREATE TRIGGER plugin_events_ownership_only_update
BEFORE UPDATE ON plugin_events
WHEN NOT (
  OLD.account_id IS NULL
  AND OLD.tenant_id IS NULL
  AND NEW.account_id IS NOT NULL
  AND NEW.tenant_id IS NOT NULL
  AND NEW.id IS OLD.id
  AND NEW.plugin_id IS OLD.plugin_id
  AND NEW.type IS OLD.type
  AND NEW.details_json IS OLD.details_json
  AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'plugin_events allows only one-time ownership attribution');
END;
