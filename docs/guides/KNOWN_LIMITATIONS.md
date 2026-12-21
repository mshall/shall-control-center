# Known Limitations — current, honest register

1. Durable prompt scheduler is canonical-store backed but does not yet delegate claims to the vendored Cezar scheduler; avoid calling Cezar integration complete.
2. Cross-project scoping is verified for prompts, attachments, agents and handoffs; legacy knowledge/flow/outcomes/notifications/collab APIs still need explicit project ownership enforcement.
3. Local coding agent was verified with scripted local-model responses and real filesystem/git/test child processes; Ollama was installed but not running, so live local-model execution is unverified.
4. DeepSeek Harness has honest manual handoff only; no authorized unattended execution interface is configured; direct-open action was not actually launched in tests.
5. Self-development guard blocks the running checkout unless a registered non-main worktree is used, but worktree creation/cleanup/claims/conflict prevention and rollback UI are not implemented.
6. Automatic subscription quota failover, normalized capacity states, backoff/circuit breakers and recovery probes are incomplete; paid fallback remains disabled.
7. Full intelligent routing matrix/task-specific measured quality and cost budgets hierarchy are incomplete.
8. Premium design, rich tables/code/diagrams/math, streaming resume, RTL/mixed-language, accessibility, mobile/desktop visual QA and performance measurements remain backlog.
9. Resource-aware scheduling currently uses scheduler limits/leases, not live CPU/memory/thermal/model-load telemetry.
10. Live monitoring/SSE replay, PWA offline/remote enrollment polish, installer/menu-bar/launch-at-login, self-update candidate/rollback are partial or missing.
11. Public release is blocked by private history-sensitive data and unresolved license decision; repository must stay private.
12. Current-tree secret scan is not a full-history secret scan and does not replace GitHub secret scanning/independent audit.
