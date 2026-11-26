# §153 Live Multi-Provider Pilot — 2026-11-26


## 1. Synthetic repos created (isolated, disposable): /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-pilot-nApUCq/synthetic-todo-api · /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-pilot-nApUCq/synthetic-math-lib (+worktree /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-pilot-nApUCq/synthetic-math-lib-wt)


## 2. Project prj_4646673e created with rich-text requirement (HTML stored verbatim).


## 3. Backlog: 4 items (2 implement, 1 provider-failure case, 1 cost-protection case).


## 4. Agents: standard org bootstrapped (6 roles incl. coordinator, single-coordinator rule). Model: qwen3-coder:30b (verified 83/100, ~94 tok/s). Device: local-host (arm64 64 GiB).


## 5. Kanban: backlog → to_do → in_progress (guarded transitions, audit-trailed).


## 6. Dispatching in parallel: codex → repo A … local qwen3-coder → repo B worktree …

   codex: completed in 29s (output sha256 076cc7cdd079…)

   local: index.js written to worktree (94.4 tok/s)


## 7. Automated tests: repoA module loads in clean node process OK · repoB fib(0n)=0n, fib(1n)=1n, fib(10n)=55n OK


## 8. Both items committed in their isolated repos and moved to done with recorded evidence.

9a. Provider failure case: opencode dispatch → blocked (provider 'opencode' is not authenticated (see BLOCKERS))

9b. Cost protection case: category C dispatch → waiting_for_authorized_execution_capacity (additional budget is $0 — task waits for authorized execution capacity (no automatic paid fallback))

- Execution audit events: 8
- Synthetic tree: /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-pilot-nApUCq (disposable; not an owner project)
- Not demonstrated tonight (recorded honestly): mobile device flows (§154), real PR creation (§153.18 — no remote on synthetic repos), memory-pressure simulation.
