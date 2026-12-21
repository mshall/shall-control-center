# Workspace and Project Isolation

## DSH workspace

- Directory: `/Users/shall/Documents/Peraonal/Work/Shall`; README and `.shall-workspace.json` document it.
- Registration record added once to `~/.dsh/storages/workspace.json` with title `Shall`, path canonicalized, and one registry ID. Existing `default-workspace` and `DeepSeek` entries were preserved.
- Project reference: `Projects/Shall Control Center` is a symlink to the existing checkout; no copy, move, or second Git repo.
- `GET`-style live DSH client visibility was not refreshed during this session; restart/reload the DSH window to see the newly registered workspace. The durable registry file is correct.

## Control Center workspace/project

- `scripts/ensure-shall-workspace.mjs` is idempotent and tested.
- Internal workspace `Shall` (`w_shall`) exists; the repo-linked legacy project was reused as `p_fae147ee` (renamed `Shall Control Center`, kind `existing`, moved from the legacy workspace) rather than duplicated.
- Repository row `repo_shall_control_center` links that project to the checkout so explicit execution context can resolve it.
- Second run returned `"changed": false, "idempotent": true`; counts: one workspace named Shall, one project, one repository row.

## Execution isolation

Every prompt requires explicit `projectId`; `createExecutionContext` derives tenant/org/workspace, validates project ownership of repository/worktree/agent, hashes/freeze the context, and persists it. The prompt worker re-checks `ctx.projectId === run.project_id`. Execution directory resolution accepts only the repository local path or a registered active worktree of that repository. Running checkout protection blocks self-modification unless in a registered non-main worktree.

## Boundary gaps

Cross-project checks are verified for prompts, attachments, handoffs, and agent discovery. Legacy knowledge/flow/notifications/collab endpoints are not yet all converted to explicit scoping. No worktree creator/cleaner or claim/conflict coordination service is implemented in this round.
