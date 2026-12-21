# Test Evidence — 2026-12-21

## Full automated suite

Command (same as CI):

```bash
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
```

Recorded result: **215 tests, 215 pass, 0 fail, 0 skipped** (duration about 5.6 s on the owner's Mac; Node v24.15.0).

Key new regression files:

- `apps/local-runtime/test/safety.test.js` — P0-001/002/003/005/007/008/009, crash-recovery checkpoint dedupe.
- `apps/local-runtime/test/agents-discovery.test.js` — checkbox discovery persistence/restart, DeepSeek handoff open/import/cancel/isolation.
- `packages/shall-execute/test/safety-units.test.js` — scheduler concurrency/fairness/lease recovery/cancel, provider runner abort, explicit context, self-dev guard, controlled coding-agent tools/path safety/verification.
- `packages/shall-router/test/roleSelection.test.js` — explicit/agent/project-policy/inferred role selection.
- `packages/shall-providers/test/discovery.test.js` — read-only discovery, selection persistence/enable gating, handoff semantics.
- `packages/shall-onboard/test/workspace.test.js` — idempotent Shall workspace/project reuse.

Updated expectations in existing store/backup/app tests for migrations through `0012_agent_discovery_handoff`.

## Real vs simulated execution

| Evidence | Real or simulated |
|---|---|
| Local coding agent writes `calc.js`, runs real `npm test`, real `node --test` child, real Git diff/checkpoint | **Real child processes/filesystem/git**; model responses were scripted/injected because Ollama server was not running. |
| Local coding agent returns “Done” without change → failed, no verified checkpoint | Scripted model response + real filesystem/git snapshot comparison. |
| Provider runner abort kills detached child group | Real `/bin/sh sleep` child process, signal-aborted; measured prompt settlement ~122 ms in test. |
| Role routing, scheduler, context, discovery/handoff unit/app tests | Automated/simulated providers and temp fixtures. |
| Live runtime smoke | Real server bound 127.0.0.1:3995, real migrated app-support DB, real HTTP discovery; no prompts executed against live DB. |
| Real discovery inventory | Real installed commands/apps: DeepSeek Harness 0.3.0-rc.3 (handoff), Claude 2.1.332, Codex 0.172.0, Cursor 2026.11.22, Kimi 2.8.1, Ollama 0.40.18 installed-not-running, bundled llama-server; no real inference call. |
| Direct open DeepSeek | Injected opener tested; actual desktop app not opened. |
| Cezar / real commercial provider live task dispatch | **Not performed in this round.** |

## Shell and static checks

- `node --check` passed on modified runtime/execute/router/onboard/provider modules.
- Rendered HTML script extraction: classic scripts + module script all passed `node --check` after fixing a template-literal quote defect and exposing module tab loaders to the classic tab switcher.
- `node scripts/secret-scan.mjs` passed on the tracked + non-ignored untracked tree (current-tree scan; not history scan). See final output for exact file count.
- SQLite `PRAGMA integrity_check` ok before/after live data migration; table counts matched; 33 attachments hash-verified.
- Synthetic headless Chrome smoke (Playwright-core temp client, isolated `/tmp` DB): desktop light/dark overview/Command Center/Integrations discovery, mobile 390×844 discovery+save+Command Center; 0 console/page errors; mobile horizontal overflow fixed to 390/390; screenshots and metrics in `reports/screenshots/maturation-*`. See `VISUAL_QA_REPORT.md` — this is a subset, not full visual acceptance.

## Not yet evidenced

- Full screenshot-based visual acceptance (tablet, long conversations, full RTL, tables/code/diagrams, accessibility) — synthetic smoke only; see `VISUAL_QA_REPORT.md`.
- Real Ollama model coding run on a synthetic repo.
- Real subscription exhaustion/failover, real DeepSeek automated session, real PR/CI merge, live rollback, accessibility/performance measurements.
