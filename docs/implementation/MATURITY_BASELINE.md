# Maturity Baseline — 2026-12-21

This baseline was taken before implementation edits on the existing checkout. It records observations, not promotional status.

## Repository and GitHub

- Existing checkout is the authoritative source; no duplicate project directory or second Git repository was created.
- Baseline `HEAD`: `b80405a98d5b22021ed6dd7bf1ab93f842a8e6cb` on `main`, equal to `origin/main` at start.
- Implementation branch: `maturation/safety-foundation-2026-12-21`.
- Remote: `git@github.com:mshall/shall-control-center.git`.
- GitHub CLI authenticated as `mshall`; `mshall/shall-control-center` exists, is **private**, not a fork, default branch `main`, viewer permission `ADMIN`.
- The only pre-existing working-tree change was in submodule `vendor/cezar` (`scripts/dev.mjs`, 2 insertions / 1 deletion). It was preserved and backed up; no upstream source was modified by this work.
- Existing source license declaration is `UNLICENSED`; vendored Cezar is MIT. Public visibility was not changed.

## Machine and installed tools (reverified read-only)

- Apple M5 Pro, arm64 macOS, 18 logical CPUs, 64 GiB unified memory; roughly 23 GiB free disk at baseline (approximately 98% volume use — a real operational constraint for large model artifacts).
- Node v24.15.0; project engine requires Node >= 22.5.
- DeepSeek Harness desktop 0.3.0-rc.3 installed; no unattended programmatic execution interface is configured or claimed.
- Claude Code 2.1.332, Codex CLI 0.172.0, Cursor Agent 2026.11.22, Kimi Code CLI 2.8.1 installed.
- Ollama 0.40.18 installed at the user-space tool location but **not running** during discovery; no live model inference was performed in this baseline.
- A bundled llama.cpp `llama-server` build 1.0.0-dev was detected under the Ollama tool directory.
- Not detected: OpenCode, Gemini CLI, LM Studio, MLX `mlx_lm`.

## Automated baseline

The first sandboxed run produced **186 pass / 1 fail** of 187 tests. The single failure was the attachment upload test receiving HTTP 500 because the source `data/` directory was not writable under the initial sandbox policy. This was an environment/write-location defect, not a passing result, and it motivated moving mutable state out of the iCloud source tree. After the safe data migration and the changes documented in `TEST_EVIDENCE.md`, the suite result is recorded there.

## Confirmed defects before implementation

| Defect | Observation in baseline source |
|---|---|
| P0-001 | `POST /api/v1/prompts` called `personalProject()`; the selected project came from `active_project`, not the request target. |
| P0-002 | `shall-execute` defaulted to `cwd ?? process.cwd()` and did not resolve authorized repositories/worktrees. |
| P0-003 | Local prompt path called Ollama `/api/generate` with plain text; a generated answer was treated as work. |
| P0-004 | `promptQueue` and a single `promptWorker` lived in memory; restart lost queued/running state. |
| P0-005 | Provider exit 0 and local responses directly set `work_items.stage='done'`. |
| P0-006 | Prompt execution called `routeForRole(..., 'backend-engineer', {})` regardless of task/agent/policy. |
| P0-007 | Cancellation accepted only `queued`; running provider children and waiting work could not be cancelled. |
| P0-008 | The HTTP server did not pin loopback binding and had no host/origin/token trust fence. |
| P0-009 | Attachment upload/download and prompt lookup scoped via active project; no explicit ownership check for cross-project IDs; prompt attachments were uploaded but not durably linked to runs. |
| P0-010 | No execution-directory guard distinguished the running source checkout from an authorized self-development worktree. |

## Documentation drift and release constraints

- Older README/registers claim capabilities as complete more broadly than the implementation and tests support; `REQUIREMENTS_TRACEABILITY.md` is the reconciliation for this mission.
- Mutable SQLite/WAL/attachments previously lived under the iCloud-synced repository `data/` directory. A consistent snapshot, integrity check and reversible copy moved live state to `~/Library/Application Support/shall-control-center/data/`; legacy files were left untouched.
- Existing GitHub history contains personal/local-path and operational/government-adjacent project records. The repository must remain **private** until a history-aware privacy and licensing release audit is completed and the owner approves any visibility change.
