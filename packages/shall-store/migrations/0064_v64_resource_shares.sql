-- 0064_v64_resource_shares — V6.4 §5 explicit per-resource account shares (owner prefix: v64 resource shares).
--
-- Additive only: new tables/indexes/triggers; no existing table is altered, copied or
-- rewritten. A share grants exactly ONE existing account access to ONE resource with an
-- explicit action list. There is no public link, bearer token, email invite, wildcard or
-- role target: the grantee is a shall_accounts(id) foreign key. The same tenant boundary
-- is enforced by the service (target account and resource must belong to the same tenant).
--
-- "Append-only-ish": a share row can never be deleted or have its target/resource/actions/
-- expiry rewritten. The only permitted mutation is a single forward-only revocation that
-- sets revoked_at (NULL -> non-NULL). Revocation is permanent. Audit rows are append-only.
--
-- The service (packages/shall-product/src/resourceShares.js) is the only intended writer;
-- these constraints/triggers are defence in depth for direct SQL as well:
--   * resource_type is restricted to the shareable AUTHZ types known at this migration;
--   * actions_json must be a non-empty JSON array of unique strings, each one of the
--     AUTHZ_ACTIONS known at this migration (the enum is repeated in the insert trigger
--     because SQLite CHECK constraints cannot contain subqueries / json_each);
--   * rows are born unrevoked with expires_at after created_at;
--   * account_id <> created_by (no self-share);
--   * at most one unrevoked share per (account_id, resource_type, resource_id), because
--     PrincipalAuthorizationService dedupes grants by resourceType+resourceId;
--   * DELETE is rejected; UPDATE is rejected unless it is the one-way revoked_at change;
--   * audit rows reject UPDATE and DELETE.
--
-- Every statement is IF NOT EXISTS / CREATE ... IF NOT EXISTS so re-running this file is a
-- no-op. The only DML is none.

CREATE TABLE IF NOT EXISTS shall_resource_shares (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  account_id TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE RESTRICT,
  resource_type TEXT NOT NULL CHECK (resource_type IN
    ('workspace','project','conversation','prompt','queue','game','artifact','memory','device')),
  resource_id TEXT NOT NULL CHECK (length(trim(resource_id)) > 0),
  actions_json TEXT NOT NULL CHECK (
    json_valid(actions_json)
    AND json_type(actions_json) = 'array'
    AND json_array_length(actions_json) >= 1
  ),
  expires_at TEXT,
  revoked_at TEXT,
  created_by TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK (account_id <> created_by),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  CHECK (
    expires_at IS NULL
    OR (julianday(expires_at) IS NOT NULL
        AND julianday(created_at) IS NOT NULL
        AND julianday(expires_at) > julianday(created_at))
  )
);

-- One unrevoked share per grantee+resource. Revoked rows are kept for the audit trail, so
-- they are excluded from the uniqueness constraint.
CREATE UNIQUE INDEX IF NOT EXISTS uq_shall_resource_shares_unrevoked
  ON shall_resource_shares(account_id, resource_type, resource_id)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_shall_resource_shares_account
  ON shall_resource_shares(account_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_shall_resource_shares_resource
  ON shall_resource_shares(resource_type, resource_id, created_at);
CREATE INDEX IF NOT EXISTS idx_shall_resource_shares_tenant
  ON shall_resource_shares(tenant_id, created_at);

-- Defense in depth: the insert-side action/type/enum validation that SQLite CHECK can't
-- express (json_each is a subquery). The action enum matches AUTHZ_ACTIONS in
-- packages/shall-product/src/principalAuthorization.js at migration 0064.
CREATE TRIGGER IF NOT EXISTS trg_shall_resource_shares_valid_actions
BEFORE INSERT ON shall_resource_shares
WHEN NOT (
  json_valid(NEW.actions_json)
  AND json_type(NEW.actions_json) = 'array'
  AND json_array_length(NEW.actions_json) BETWEEN 1 AND 9
  AND NOT EXISTS (
    SELECT 1 FROM json_each(NEW.actions_json) e
    WHERE e.type <> 'text'
       OR e.value NOT IN ('read','write','delete','execute','approve','manage','share','export','cost')
  )
  AND (SELECT COUNT(DISTINCT value) FROM json_each(NEW.actions_json)) = json_array_length(NEW.actions_json)
)
BEGIN
  SELECT RAISE(ABORT, 'shall_resource_shares.actions_json must be a non-empty JSON array of unique allowed actions');
END;

CREATE TRIGGER IF NOT EXISTS trg_shall_resource_shares_insert_unrevoked
BEFORE INSERT ON shall_resource_shares
WHEN NEW.revoked_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'shall_resource_shares rows must be inserted unrevoked');
END;

CREATE TRIGGER IF NOT EXISTS trg_shall_resource_shares_no_delete
BEFORE DELETE ON shall_resource_shares
BEGIN
  SELECT RAISE(ABORT, 'shall_resource_shares is append-only: revoke (set revoked_at) instead of deleting');
END;

-- The ONLY allowed UPDATE is setting revoked_at exactly once from NULL to a non-NULL value.
CREATE TRIGGER IF NOT EXISTS trg_shall_resource_shares_revoke_only
BEFORE UPDATE ON shall_resource_shares
WHEN OLD.revoked_at IS NOT NULL
  OR NEW.revoked_at IS NULL
  OR NEW.id IS NOT OLD.id
  OR NEW.tenant_id IS NOT OLD.tenant_id
  OR NEW.account_id IS NOT OLD.account_id
  OR NEW.resource_type IS NOT OLD.resource_type
  OR NEW.resource_id IS NOT OLD.resource_id
  OR NEW.actions_json IS NOT OLD.actions_json
  OR NEW.expires_at IS NOT OLD.expires_at
  OR NEW.created_by IS NOT OLD.created_by
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'shall_resource_shares allows only one-way revocation (revoked_at set once)');
END;

CREATE TRIGGER IF NOT EXISTS trg_shall_resource_shares_revoke_after_created
BEFORE UPDATE ON shall_resource_shares
WHEN NEW.revoked_at < OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'shall_resource_shares.revoked_at must not precede created_at');
END;

-- Append-only share audit: every create/revoke writes one row here and mirrors an event to
-- the global audit_events table (action resource_share.created / resource_share.revoked).
CREATE TABLE IF NOT EXISTS shall_resource_share_audit (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  at TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('share_created','share_revoked')),
  share_id TEXT NOT NULL REFERENCES shall_resource_shares(id) ON DELETE RESTRICT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  account_id TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE RESTRICT,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  actor_account_id TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE RESTRICT,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json))
);
CREATE INDEX IF NOT EXISTS idx_shall_resource_share_audit_share ON shall_resource_share_audit(share_id, at);
CREATE INDEX IF NOT EXISTS idx_shall_resource_share_audit_account ON shall_resource_share_audit(account_id, at);
CREATE INDEX IF NOT EXISTS idx_shall_resource_share_audit_tenant ON shall_resource_share_audit(tenant_id, at);

CREATE TRIGGER IF NOT EXISTS trg_shall_resource_share_audit_no_update
BEFORE UPDATE ON shall_resource_share_audit
BEGIN
  SELECT RAISE(ABORT, 'shall_resource_share_audit is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_shall_resource_share_audit_no_delete
BEFORE DELETE ON shall_resource_share_audit
BEGIN
  SELECT RAISE(ABORT, 'shall_resource_share_audit is append-only');
END;
