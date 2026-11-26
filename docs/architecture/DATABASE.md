# Canonical Store — SQLite Schema v1 (Phase 2)

**ADR refs:** ADR-001 (single scheduler; SQLite is the canonical cross-cutting store, Cezar's task engine stays the task hot-store), ADR-004 (deterministic $0 policy).

**Engine:** SQLite, WAL mode, foreign keys ON. Runtime: Node 24 built-in `node:sqlite` (no native dependency) with a thin migration runner in `packages/shall-store`.

**Authority boundaries (spec §95):** Cezar file store = live task execution state. This schema = identity, tenancy, devices, providers, models, approvals, financial governance, knowledge metadata, audit. No duplicated task lifecycle records — only references (`task_ref`) to Cezar task IDs.

## Tables

### Identity & tenancy (spec §35–37)
- `tenants(id, slug, name, created_at)`
- `users(id, tenant_id → tenants, email, display_name, role, status, created_at)` — roles: platform_admin, org_owner, org_admin, engineering_director, project_admin, engineer, reviewer, deployment_approver, observer
- `organizations(id, tenant_id, name, created_at)`
- `org_members(org_id, user_id, org_role, UNIQUE(org_id, user_id))`
- `workspaces(id, org_id, name, created_at)`
- `sessions(id, user_id, created_at, expires_at, revoked_at, device_info)`
- `invites(id, org_id, email, role, token_hash, expires_at, accepted_at, created_by)` — invitation-only registration

### Projects & repositories (spec §79–85)
- `projects(id, workspace_id, name, product_name, description, domain, kind CHECK(kind IN ('existing','greenfield')), status, created_at)`
- `repositories(id, project_id, provider, owner, name, url, default_branch, local_path, created_at)`
- `project_devices(project_id, device_id, permissions_json, UNIQUE(project_id, device_id))` — authorized execution devices

### Devices (spec §20–26)
- `devices(id, user_id, name, os, arch, agent_version, state CHECK(state IN ('pending_enrollment','online','busy','resource_constrained','draining','offline','disconnected','restricted','update_required','revoked')), last_heartbeat_at, capabilities_json, public_key, enrolled_at, revoked_at)`
- `device_policies(device_id, allowed_paths_json, allowed_providers_json, exec_limits_json)`
- `device_telemetry(device_id, ts, cpu, mem_used, mem_pressure, gpu, disk_free)` — time-series, live vs stale distinguished by `ts`

### Providers & models (spec §38–68)
- `providers(id, user_id, kind, display_name, auth_status, eligibility_json, privacy_status CHECK(privacy_status IN ('verified','unverified','deferred','restricted','approved','rejected')), created_at)` — spec §133: bootstrap rows = `deferred` ("User Authorized — Formal Verification Pending")
- `models(id, provider_id NULL, source, identifier, publisher, family, params_total, params_active, arch, quantization, context_window, license, commercial_eligible, lifecycle CHECK(...13 states...), discovered_at, verified_at, provenance_json)`
- `model_scores(model_id, level CHECK(level IN ('preliminary','verified','operational')), weights_profile, total, categories_json, evidence_json, evidence_coverage, confidence, scored_at)`
- `model_installations(model_id, device_id, engine, path, disk_bytes, measured_mem_bytes, state, installed_at)`
- `benchmark_definitions(id, name, version, tech_category, definition_json)`
- `benchmark_runs(id, model_id, device_id, definition_id, config_json, metrics_json, status, started_at, finished_at)`

### Virtual organization & agents (spec §74–78)
- `agent_definitions(id, org_id, name, role, responsibilities, hierarchy_parent_id, provider_policy, model_policy, device_policy, instructions, scopes_json, budgets_json, lifecycle_status, created_at)`
- `agent_assignments(id, agent_id, task_ref, provider_id, model_id, device_id, status, assigned_at)`

### Work items & orchestration references (spec §106–110)
- `work_items(id, project_id, parent_id, kind, title, description, acceptance_json, priority, severity, stage, classification, provider_policy, model_policy, device_policy, context_version, created_at, started_at, completed_at)` — stage per the 13-state Kanban + exception states
- `work_item_deps(work_item_id, depends_on_id, UNIQUE(work_item_id, depends_on_id))`
- `stage_transitions(id, work_item_id, from_stage, to_stage, evidence_json, actor, ts)` — evidence-based transitions, audited

### Financial governance (spec §28–34, §42–47)
- `spending_policies(scope, scope_id, monthly_additional_budget_cents DEFAULT 0, categories_enabled_json DEFAULT '["A","B"]')`
- `spending_authorizations(id, scope, scope_id, category, provider, service, max_amount_cents, expires_at, approved_by, created_at, revoked_at)` — dedicated explicit confirmation only; never inferred
- `cost_records(id, ts, source, category, amount_cents, kind CHECK(kind IN ('actual','estimated')), note)` — never fabricated; source required

### Approvals, audit, checkpoints (spec §93, §138)
- `approvals(id, kind, scope, scope_id, payload_hash, status, requested_by, decided_by, decided_at, expires_at)` — bound to exact release/plan/scope; invalidated on material change
- `audit_events(id, ts, tenant_id, user_id, device_id, project_id, work_item_id, action, payload_json)`
- `checkpoints(id, work_item_id, agent_id, provider_id, model_id, device_id, context_version, status, milestone, git_rev, branch, worktree, changed_files_json, snapshot_ref, summary_json, created_at)` — no hidden model reasoning (spec §93)

### Engineering intelligence (spec §86–96)
- `knowledge_records(id, project_id, repository_id, category, content, source_uri, git_rev, doc_version, content_hash, classification, approval_status, verification_status, created_at, updated_at, verified_at)`
- `context_packages(id, project_id, version, manifest_json, created_at)`

### Backups (spec §142–147)
- `backups(id, ts, destination, manifest_json, size_bytes, integrity_hash, status)`
- `recovery_tests(id, backup_id, started_at, finished_at, result_json)`

## Migrations
`packages/shall-store/migrations/0001_init.sql` applies the above; runner records `schema_migrations(version, applied_at)`. All tables carry explicit ownership columns; isolation enforced at the query layer + tested with two synthetic users (spec §37).
