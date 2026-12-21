# Project Onboarding

## Available

- Explicit project creation via `POST /api/v1/projects` with name, optional description/kind and optional `workspaceId`. If `repoPath` is supplied, the path is validated as a local Git repo and read-only scanned (`scanRepo`), seeded knowledge is idempotent, and `repositories` + project repo link are recorded.
- Explicit existing repo import remains available via `POST /api/v1/projects/:id/import-repo`; it records a repository row.
- `ensureShallWorkspace` handles the owner's self-development workspace/project idempotently and never scans other private projects.
- Sidebar project selection explicitly feeds `projectId` into prompt/attachment/handoff requests. Ask mode performs no work-item creation.

## Required/remaining onboarding modes

- Import existing project configuration, create from approved template, and GitHub connect existing repository (without manual clone) are not full UI flows yet.
- Empty-project and existing-local-path are available through API; import/local path UI currently only name/description/kind, not repo picker.
- Per-project policies for budgets, permissions, automations, deployment, retention, secrets and model preferences remain backlog.
- No automatic discovery/import of unrelated private projects exists by design.
