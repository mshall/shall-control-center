-- 0066_v64_template_ownership — V6.4 A05 custom startup-template ownership.
--
-- Additive only: nullable columns, indexes and ownership-integrity triggers. No
-- existing row is rewritten and no existing column is changed.
--
-- Ownership semantics:
--   * builtin = 1 rows are shared static guidance for every signed-in session and
--     keep account_id/tenant_id NULL. Their mutations stay instance-owner-only.
--   * Custom rows created through an authenticated session record the verified
--     creator account (shall_accounts.id) and its tenant (users.tenant_id).
--     created_by stays the legacy free-text provenance column and is NEVER an
--     ownership predicate.
--   * Custom rows that predate this migration keep NULL ownership. NULL is a
--     fail-closed "legacy, instance-owner-only" marker, never "public": only the
--     instance-owner session (or the session-free legacy runtime) may read or
--     manage them.
--   * account_id and tenant_id are either both present or both NULL (the
--     trigger rejects a half-attributed row).
--   * Ownership is written once at INSERT and never changed afterwards; an
--     UPDATE cannot attribute a legacy row or move a template to another
--     account/tenant.

ALTER TABLE startup_templates ADD COLUMN account_id TEXT;
ALTER TABLE startup_templates ADD COLUMN tenant_id TEXT;

CREATE INDEX IF NOT EXISTS idx_startup_templates_account ON startup_templates(account_id, name);
CREATE INDEX IF NOT EXISTS idx_startup_templates_tenant ON startup_templates(tenant_id, name);

CREATE TRIGGER IF NOT EXISTS startup_templates_ownership_pair_insert
BEFORE INSERT ON startup_templates
WHEN (NEW.account_id IS NULL) <> (NEW.tenant_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'startup_templates account_id and tenant_id must be set together');
END;

CREATE TRIGGER IF NOT EXISTS startup_templates_ownership_immutable_update
BEFORE UPDATE OF account_id, tenant_id ON startup_templates
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.tenant_id IS NOT OLD.tenant_id
BEGIN
  SELECT RAISE(ABORT, 'startup_templates ownership is immutable');
END;
