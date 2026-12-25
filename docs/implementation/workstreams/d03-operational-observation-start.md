# D-03 — start continuous operational observation (development observation)

> **Status:** **DEVELOPMENT OBSERVATION STARTED — NOT formal 14-day release-candidate qualification.**
>
> **Formal qualification days:** **0** (not started; must later start on an identified stable, frozen RC).
>
> **Task / tree:** D-03 / `tree-5b69afa374319480` · **Branch:** `swarm/operational-observation` · **Base:** `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae`
> **Worktree:** `.worktrees/worker-749-ops-observation` · **As of:** 2026-12-25 18:14 GST (14:14 UTC) · macOS arm64

## 1. What started

Read-only development observation began at **2026-12-25T14:14:35.536Z (18:14:35.536 GST)** against the currently running **Vanthor Dev** app. A baseline burst captured **3 samples over 22.582 s** (18:14:35.536 → 18:14:58.118 GST). This is a development baseline and the collector is ready for a Lead-owned continuous loop; it is **not** a qualification day and no missing evidence has been counted as success.

The observed packaged app identity came from `Contents/Resources/package-info.json`:

| Item | Observed value |
|---|---|
| App / version / build | `Vanthor Dev` `0.1.0` (`301`) |
| Source commit | `1e87ea34209ec01ed5470bbb586fbc1c61597ed2` (`1e87ea34209e`) |
| Source branch / dirty metadata | `local-first/2026-12-24-steer` / `sourceTrackedDirty:false` (metadata claim, not re-verified) |
| Channel / profile / bundle | `development` / `shall-control-center-dev` / `com.shall.controlcenter.dev` |
| Source metadata hash | `package-info.json` SHA-256 `121b4285120571a77742e199eb049894e666796894e49894044bc9b471096304` |
| Packaging state | `staging:true`, `signing:"ad-hoc"`, `notarized:false`, `developerId:false` — **not a frozen RC** |
| Health | Loopback `GET 127.0.0.1:3996/api/v1/health`: **3/3 HTTP 200 `status:"ok"`**; latency 3.08 / 1.04 / 1.16 ms |
| Health checks | app, version and profile-id match candidate metadata; all true |
| App processes | host PID **46420**, runtime PID **46439** (one each; listener PID = runtime PID); no restart or absent runtime across the baseline |
| App uptime | **5,861 s** at first sample → **5,884 s** at last sample (1 h 37 m 41 s → 1 h 38 m 04 s). Derived start ≈ `2026-12-25T12:36:54–55Z` (16:36:54–55 GST); `ps` elapsed has whole-second resolution, so `startedAt` can vary by ±1 s |
| Environment | macOS 27.0.1 (26A434), Mac17,9, Apple M5 Pro, arm64, 64 GiB RAM, Asia/Dubai; collector Node v24.15.0; packaged Node v24.15.0 darwin arm64 |

Evidence is stored outside the repo at:

- `~/Library/Application Support/shall-control-center-dev/operational-observation/samples.jsonl` — append-only samples (3 lines, 37,435 B at the baseline snapshot; SHA-256 `f17577083ede687b299faac108533851871735a804eed9ca44cfe1e57158c4d7`).
- `~/Library/Application Support/shall-control-center-dev/operational-observation/summary.json` — aggregate snapshot (10,152 B; SHA-256 `c235a61d88f9403621e0efd02be760a16633dea11233be9a067f838d7db5bbd6`).
- Committed sanitized snapshot: [`reports/evidence/d03-operational-observation-baseline-2026-12-25.json`](../../../reports/evidence/d03-operational-observation-baseline-2026-12-25.json).

The hashes identify the 3-sample baseline snapshot. A continuous loop will append to `samples.jsonl` and rewrite `summary.json`.

## 2. Field-by-field baseline

Status vocabulary: **OBSERVED** = a direct signal was captured (not a health pass); **PARTIAL** = only part of the property is measurable; **NOT_EXERCISED** = the relevant tables/features have no activity; **UNAVAILABLE** = no suitable telemetry or the probe could not complete; **ERROR** = a collector probe failed. Empty telemetry is never reported as reliability success.

Baseline status count: **OBSERVED 5 · PARTIAL 3 · NOT_EXERCISED 9 · UNAVAILABLE 2 · ERROR 0**.

| Field | Status | Baseline observation / missing evidence |
|---|---|---|
| Application uptime | **OBSERVED** | Health ok 3/3; runtime and host elapsed 5,861 → 5,884 s; start ≈ 16:36:54–55 GST; PIDs unchanged; 0 restarts observed in this 22.6 s burst. |
| Active usage periods | **PARTIAL** | Only a request-activity proxy exists: `shall_account_sessions` minutes are continuous for **1,012 one-minute buckets / 1 period** (first 2026-12-24T21:23Z, last 2026-12-25T14:14Z ≈ 16 h 52 m; 56–57 session rows in the last 15 min). Total session rows 15,688 → 15,690, **all revoked** with `revoked_reason:"legacy-local-emergency-request"` — consistent with the legacy emergency-route per-request mint/revoke path in `apps/local-runtime/src/app.js` (≈ lines 4527–4557). **Human use/attention is NOT proven; auth-session churn is not a security incident and not formal qualification time.** |
| Agent execution reliability | **NOT_EXERCISED** | `prompt_runs` **0**, `agent_events` **0**, `agent_assignments` **0**; no execution outcome to assess. |
| Agent recovery | **NOT_EXERCISED** | 0 prompt runs / retries; no dedicated recovery outcome exists. |
| Session recovery | **UNAVAILABLE** | No dedicated session-recovery telemetry; `sessions` 0, `conversations` 0 are not recovery evidence. |
| Queue persistence | **NOT_EXERCISED** | `prompt_runs` 0 and `schedule_runs` 0; queue persistence was not exercised. |
| Goal persistence | **NOT_EXERCISED** | `goals` **0** (also `goal_revisions`, `goal_events`, `goal_checkpoint_events`, `goal_approvals` 0); not a success. |
| Application crashes | **PARTIAL** | `~/Library/Logs/DiagnosticReports` metadata scan found **0 total / 0 candidate** `.ips`/`.crash` reports since app process start, and no process restart was seen in the 3 samples. Heuristic filename+mtime scan only; absence is not absolute proof. No report content read. |
| Memory consumption | **OBSERVED** | Host RSS **84,606,976 B (80.69 MiB)**; runtime RSS 93,995,008 → 94,306,304 B (89.64 → 89.94 MiB); sum **178,601,984 → 178,913,280 B (170.33 → 170.63 MiB)**, peak **170.63 MiB** = **0.26%** of 64 GiB RAM. **Sum of RSS may double-count shared pages; not physical footprint.** |
| CPU consumption | **OBSERVED** | Cumulative host CPU 12.39 → 12.42 s, runtime 9.02 → 9.05 s. Raw `ps %cpu`: host 0–0.1%, runtime 0.1–0.3%. Derived over the two baseline intervals: host 0.18% then 0.09%, runtime 0.09% then 0.18%, combined ≈ **0.26–0.27%**. Short 10 s burst only; not a long-run utilization claim. |
| Disk consumption | **OBSERVED** | Data volume total **994,610,155,520 B**; usedPercent (used/(used+available)) **95.86 / 95.87 / 95.64%**; `df` capacity **96%** throughout; available **37.12 / 37.06 → 39.10 GiB** (minimum **37.06 GiB**, latest **39.10 GiB**). Space moved by about **2 GiB within 22.6 s**. Data dir 14,983,168 B; app bundle 288,870,400 B. **Attention signal; no cleanup performed.** |
| Worktree growth | **PARTIAL** | `git worktree list --porcelain`: **741** registered (739 branch, 2 detached, 0 locked/prunable); 738 under `.worktrees`, 738 direct directory entries. Delta **0** during baseline. Counts only — recursive worktree byte size intentionally not measured (too expensive); disk volume is tracked separately. |
| Model routing failures | **NOT_EXERCISED** | `routing_decisions` **0** rows. Decision schema has no explicit failure state; collector leaves failure count null rather than inventing one. |
| Device connectivity | **NOT_EXERCISED** | `devices` 0, `device_telemetry` 0; no heartbeat or connectivity outcome. |
| Remote execution reliability | **NOT_EXERCISED** | `remote_sessions` 0, `agent_assignments` 0, `devices` 0; no remote execution outcome. |
| Approval enforcement | **NOT_EXERCISED** | `approvals` 0, `permission_events` 0, `goal_approvals` 0. |
| Recovery drill outcomes | **NOT_EXERCISED** | `recovery_tests` **0**; no persisted drill outcome. |
| Data integrity | **OBSERVED** | `sqlite3 -readonly -json … PRAGMA integrity_check(1)` = **ok**; `foreign_key_check` = **0 violations**; 0 SQLite probe errors. WAL mode, pageCount 2519 → 2520, freelist 0, 70 migrations (latest `0071_v8_marketplace_favorites_collections`); DB file 10,276,864 B, WAL 4,136,512 B, SHM 32,768 B at last sample. **Structural only; not logical consistency or restore integrity.** |
| Security incidents | **UNAVAILABLE** | **0 observed** incident count; related rows: audit_events 0, account security audit 0, permission_events 0, emergency_stops/events 0; one account security state row is `active`. No dedicated incident feed/classifier — **0 observed is not a clean bill or assurance**. |

Other nonzero observations, not counted as the fields above: `proactive_scan_runs` **100 / 100 `completed`** from 2026-12-23T21:53:30.085Z to 2026-12-24T23:53:57.012Z (only completed status recorded; no error count exposed by this summary), `shall_account_sessions` 15,690, `schema_migrations` 70, `shall_account_security_state` one `active`. Zero-row tables included goals/revisions/events/approvals, work_items, prompt_runs, schedules/runs/occurrences, approvals, permission events/grants/proposals, routing_decisions, agent events/handoffs/assignments, devices/telemetry, remote_sessions, project_devices, recovery_tests, sessions, conversations, audit_events, account security audit, emergency stops/events.

The collector raised one convenience signal: **`disk_used_percent_high`** (95.64% at the last sample; threshold 90%). This is an operational warning, not a product acceptance threshold. The very high count of 741 registered worktrees is noted for the Lead without any cleanup in this task.

## 3. Collector and continuous sampling

Added read-only collector: [`scripts/local/operational-observation.mjs`](../../../scripts/local/operational-observation.mjs). No npm dependencies; Node 24 built-ins + local `ps`, `lsof`, `df`, `du`, `git`, and `sqlite3 -readonly -json`.

What it reads:

- **Loopback only:** unauthenticated `GET http://127.0.0.1:<port>/api/v1/health`; no redirects, no auth headers, no off-loopback request. Health body is whitelisted (no raw `dataDir` path).
- **Process:** `lsof` on loopback port + `ps` for host/runtime PIDs; elapsed, cumulative CPU time, `ps %cpu`, RSS. Derived interval CPU and PID-based restart detection across samples.
- **SQLite:** fixed aggregate queries in `sqlite3 -readonly -json` mode — counts, status/state/reason distributions, min/max timestamps, `PRAGMA integrity_check(1)`, `PRAGMA foreign_key_check`; recovery outcome classification reads only `finished_at` and `result_json` in memory and stores counts. **No prompt, output, message, title or other user content is selected or stored.** DB is not opened by a writer, migrated or changed by this collector.
- **Disk:** `df -Pk` for volume capacity and `du -sk` for limited target dirs; **worktree bytes are not scanned**.
- **Worktrees:** read-only `git worktree list --porcelain`, plus direct directory-entry count of the repo `.worktrees`; only counts are stored, not paths.
- **Crashes:** top-level `~/Library/Logs/DiagnosticReports` filenames/stat only since earliest app process start; counts/latest mtime only, **no report content read**.
- **Never used:** credentials/tokens/Keychain/runtime-config, prompts/messages/user content, external network, app DB/state writes, Kiorly, deployment, spend. No launchd/system service installed.

Run:

```bash
# one sample (do not run while a loop holds collector.lock)
node scripts/local/operational-observation.mjs --once

# baseline-style burst of N samples; --samples is an alias for --count
node scripts/local/operational-observation.mjs --count 3 --interval 10

# continuous loop (Lead-owned; use a managed long-running job)
node scripts/local/operational-observation.mjs --loop --interval 60
```

Other options: `--port` (default 3996), `--data-dir` (default Dev profile data dir), `--app-path` (default `~/Applications/Shall Control Center Dev.app`), `--evidence-dir`, `--repo`. `--observed-at` is **test-only** for an idempotence check. A loop holds an exclusive `collector.lock`; a second collector exits 2 (read `summary.json` or stop the loop before a one-off). SIGINT/SIGTERM stops cleanly and releases the lock.

Storage semantics:

- `samples.jsonl` is append-only; `summary.json` is an atomic snapshot. Each sample has `observationLabel:"DEVELOPMENT_OBSERVATION_NOT_FORMAL_RC_QUALIFICATION"` and `formalQualification.daysObserved:0`.
- `sampleId` = UTC ISO `observedAt`. A repeated `sampleId` is ignored (no duplicate line); on startup the collector rebuilds state from the journal so restart resumes safely. Gaps after downtime are **not** back-filled and missing evidence is not success.
- Each sample is one JSON line with candidate metadata, health, processes, disk, worktrees, crash diagnostics, aggregate SQLite counts/checks and 19 field statuses. No secrets/user content are stored.
- The 3-sample baseline was captured with `--count 3 --interval 10`, exit **0**, 0 SQLite errors. `node --check` passed. Static and temporary-directory checks also covered duplicate-sample idempotence (line count unchanged), two-sample interval CPU deltas / no false restart, and `--loop --interval 1` + SIGINT (exit 0, lock released).

## 4. What is not claimed / next actions

- **Formal 14-day qualification has not started: 0 days.** The Dev candidate is mutable, ad-hoc signed, not notarized, not a frozen RC. This development observation does not reduce or satisfy the future 14-day window; the window must later start on an identified stable RC.
- **Missing evidence is not success.** 9 fields are NOT_EXERCISED and 2 UNAVAILABLE because the current Dev database has no goals, prompts, schedules, approvals, routing decisions, devices, recovery drills, session recovery telemetry or security-incident feed. Do not read these as reliability passes.
- **Active usage is a proxy.** Auth-session rows indicate request activity (consistent with legacy emergency-route request sessions), not human usage or user work. 1,012 proxy minutes are not qualification time.
- **Health/CPU/disk are a 22.6 s snapshot**, not a trend. CPU and memory need longer sampling. Disk is at 96% `df` capacity with only ~37.06 GiB minimum available and changing by ~2 GiB in seconds; this deserves Lead attention (no cleanup by this worker).
- **Worktree byte growth is unmeasured** (741 registered; count is stable over the burst). Crash and restart detection is limited to heuristic reports/sample transitions; there is no continuous kernel crash-log feed here.
- **Next:** Lead starts a managed `--loop --interval 60` collector (no system service) from the integration checkout, then uses `summary.json`/`samples.jsonl` for trend review. Resolve disk pressure separately and only under the proper owner/cleanup process.

**Evidence label:** development observation STARTED (read-only baseline, 3 samples, 0 SQLite errors). **Formal qualification: 0 days, NOT started. Verdict/GO: unchanged (NO-GO).**
