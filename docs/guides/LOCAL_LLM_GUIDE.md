# Local LLM and Controlled Coding-Agent Guide

## Runtime and inventory

- Ollama 0.40.18 is installed at the user-space path under `~/Library/Application Support/shall-control-center/tools/ollama/ollama`.
- Baseline discovery found Ollama **not running**; `availableModels` was honestly empty. Start with `make inference-start`, then verify with `make inference-status` and the Models/Integrations UI.
- The runtime location, version and model inventory are discovery results, never hardcoded in distributable execution policy.
- A global `PATH` entry is not assumed: discovery checks configured user-space tool locations.

## Controlled local coding loop

`packages/shall-execute/src/codingAgent.js` implements the loop:

1. Model receives a strict single-JSON tool protocol and the authorized working directory only.
2. Tools: `list_files`, `read_file`, `search_code`, `write_file`, `replace_text`, `run_command` (argv allowlist), `finish`.
3. Every path is relative and realpath-checked; symlink escapes, traversal, `.git`, credential/config filenames are refused.
4. No shell command string is executed. Allowed argv are limited to npm/pnpm/yarn test or test/lint/build/typecheck scripts, `node --test|--check`, `python -m pytest|unittest`, `pytest`, `go test`, `cargo test`, read-only git. Eval/require/import flags and destructive subcommands are denied.
5. Limits: iteration/tool-call/time/output budgets; cancellation signal is checked each turn and passed to child processes.
6. `finish` is independently checked: baseline vs current git status/diff/untracked hash must differ, then an allowed verification command must exit 0. No change or failed verification never becomes `verified`.
7. Evidence is written to `checkpoints` (verified / implemented_unverified / failed) with changed files, diff hash/excerpt, commands, exit codes, iterations/tool calls, context hash.

Even a verified local result moves the work item only to `testing`; review/DoD remain required before `done`.

## Current limits

- Live Ollama inference was not run because the runtime was not serving at baseline; verification used deterministic scripted model responses plus real filesystem/git/test children.
- Multi-model marketplace management (pull/remove/load/unload/warm-up, context/size telemetry, tokens/s, TTFT) remains largely backlog in this round.
- Model qualification thresholds and task-specific benchmark promotion are not completed beyond existing repository benchmarking scaffolding.
