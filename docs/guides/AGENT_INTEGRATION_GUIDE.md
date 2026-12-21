# Agent Integration Guide

## Adapter model

Discovery lives in `packages/shall-providers/src/discovery.js`. An adapter declares a key, vendor, icon/category, cost category, locality, capabilities, execution modes, optional binary/version command, optional read-only auth status command, and optional loopback local endpoint. Scheduling/project logic is not changed when an adapter is added.

Discovery uses only documented commands, known user-space tool locations, `PATH`, and `/Applications` or `~/Applications`. It does not scan arbitrary home folders, read credential files, run inference prompts, or enable anything automatically.

## Owner flow

1. Integrations → **Discover installed agents** (`GET /api/v1/agent-integrations/discover`, read-only).
2. Tick compatible/desired agents.
3. **Save selected agents** (`POST /api/v1/agent-integrations/save`).
4. Receive verification metadata immediately; selected-but-unready agents remain registered but disabled.
5. Test/enable/disable/remove with the card actions; selections survive restart in `agent_integrations`.

Registration (`selected`) is separate from execution permission (`enabled`). A newly discovered agent starts with both false; an agent whose health is not ready cannot be enabled.

## Current guidance per agent

- **DeepSeek Harness**: manual handoff only (see `DEEPSEEK_INTEGRATION.md`).
- **Claude Code / Codex CLI**: read-only auth status probes only; execution remains governed by the existing provider eligibility/policy path and explicit project/repo context.
- **Cursor Agent / Kimi Code CLI**: discovery reports installed/version/auth as available; unattended eligibility is not asserted by discovery.
- **Ollama / LM Studio / MLX / llama.cpp**: local-runtime cards report installed/running and available model names where exposed on loopback; no account or cost is invented.
- **OpenCode / Gemini CLI**: discovery is supported when the documented CLI exists; not installed on the baseline machine.

## Planned extensions

Owner-defined compatible adapters are now supported through an explicit JSON file (`SHALL_AGENT_ADAPTERS_FILE`; schema/security in `CUSTOM_AGENT_ADAPTERS.md`) and are wired into the discover API with clear 400 config errors; a dedicated adapter editor UI is still pending. Update/re-authentication/diagnose actions beyond test connection, per-workspace/project availability overrides, and automatic update checks remain incomplete. `project_agent_availability` exists in migration 0012 for future per-project restriction but is not yet wired to routing/UI.
