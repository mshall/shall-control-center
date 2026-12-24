# Vanthor — DeepSeek integration: accurate capability statement

## What is verified

- DeepSeek Harness desktop is detected read-only at `/Applications/DeepSeek Harness.app`; version `0.3.0-rc.3` was read from the app bundle metadata.
- It is registered as an agent candidate with `localOrRemote: local-app`, cost category `existing-subscription`, execution mode **handoff**, and no fabricated model list (`availableModels: []`).
- `POST /api/v1/handoffs` creates a durable, project-scoped `shall-handoff-v1` package with the task, instructions and scope warning.
- `GET /api/v1/handoffs?projectId=...` lists only that project's handoffs.
- `POST /api/v1/handoffs/:id/open` (macOS) opens the provider app explicitly; tests use an injected opener.
- `POST /api/v1/handoffs/:id/import` stores authorized result text only when the explicit project matches and the handoff is not cancelled.
- The Integrations UI exposes discovery, selection/test, **Create handoff**, copy task package, open, cancel and result import.

## What is not claimed

- No authorized unattended DeepSeek programmatic execution interface is configured. The system does **not** label DeepSeek integration as fully automated.
- Vanthor does not extract browser cookies, API keys, session tokens or provider credentials; it does not bypass subscription controls or silently enable a paid DeepSeek API.
- DeepSeek model discovery/session management/live streaming/usage are not integrated unless a supported interface becomes available and is explicitly configured.
- Direct-open test coverage uses an injected function; opening the real desktop app was intentionally not performed to avoid changing desktop focus.

When a supported authorized interface becomes available, add it as an execution mode behind the same provider adapter and eligibility gates rather than special-casing scheduling/project logic.
