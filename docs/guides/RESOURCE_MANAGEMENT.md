# Resource-Aware Execution

## Currently enforced

- Scheduler-level concurrency: global `SHALL_PROMPT_CONCURRENCY` (default 2) and per-project `SHALL_PROJECT_CONCURRENCY` (default 1); per-project limit counts active leased runs in SQLite.
- Fair ordering: priority band first, then least-recently-dispatched project (`projects.queue_last_dispatched_at`), then creation order; per-project limit prevents monopolization.
- Durable leases/heartbeats: 15 s default lease, 5 s heartbeat, 250 ms cancellation monitor (test-overridable); expired leases recover to queued.
- Local tool/process limits: max iterations 8, max tool calls 24, timeout 600 s, output 200 KB defaults; per-tool command timeout and child process cleanup.
- Context policy values are validated and frozen into the context; caller cannot pass unbounded limits.

## Not yet implemented/verified

- CPU/memory pressure/swap/thermal telemetry-driven concurrency; model load/unload management; GPU/unified-memory estimates; measured runtime memory (not file size). Existing 64 GiB Apple M5 Pro machine has roughly 23 GiB free disk; large model downloads are deliberately not triggered.
- Profiles Quiet/Balanced/Performance/Maximum Throughput/Custom and graceful model warm/cool management.
- Heartbeat/lease UI in execution monitor and multi-process worker tests beyond the single-process scheduler unit cases.
