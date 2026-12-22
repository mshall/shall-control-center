# V7.1 P0-07 / P0-12 — Execution Readiness pure evaluator

**Status:** BUILT · FIXTURE_TESTED (pure core only; **not wired** to HTTP/UI/storage/runtime status routes)
**Branch:** `swarm/v7-p007-readiness` · **Base:** `1b32a62` · **Task:** `v71-p0-07` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-273-readiness` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directive read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` rows **P0-07** and **P0-12**; merged handoffs `v7-runtime-enforcement.md`, `v7-hardware-unload.md`, `v7-nightshift-execution.md`, `v7-p011-egress-runtime.md`; existing status shapes in `apps/local-runtime/src/v7Runtime.js` (`status()`, `enforcementStatus()`) and `app.js` routes `/api/v1/v7/status`, `/api/v1/v7/enforcement`, `/api/v1/v7/hardware`, `/api/v1/auth/status`, `/api/v1/permissions/status`, `/api/v1/v7/egress/status`, `/api/v1/v7/night-shift/status`.

> **Evidence label:** BUILT · FIXTURE_TESTED · **NOT MERGED · NOT WIRED**. Synthetic observations only. No real qualification window (P0-12) is claimed or fabricated by this slice.

## 1. Scope (only three new files)

| File | Change |
|---|---|
| `packages/shall-product/src/executionReadiness.js` | **NEW** — pure deterministic evaluator, policy, `recheckExecutionReadiness`, `executionReadinessNeedsRecheck`, two pure shape adapters. No imports, no fs/network/env/timers/randomness/wall clock. |
| `packages/shall-product/test/executionReadiness.test.js` | **NEW** — 13 deterministic tests (see §6). |
| `docs/implementation/workstreams/v7-p007-readiness.md` | **NEW** — this handoff. |

No edits to `app.js`, no API/UI wiring, no package index export, no migration, no dependency/lockfile change, no v3 client/style. No other workstream files touched. The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this change.

## 2. What the evaluator answers

`evaluateExecutionReadiness(input)` returns one deeply frozen snapshot:

```jsonc
{
  "schema": "shall.executionReadiness.snapshot.v1", "version": 1,
  "evaluatedAt": "2026-12-23T10:00:00.000Z", "evaluatedAtMs": 1797981600000,
  "evidenceValidUntil": "…", "evidenceValidUntilMs": 1797981900000,
  "unattendedAllowed": false, "unattendedReasonCode": "required_controls_unknown",
  "supervisedReady": true,
  "requiredForUnattended": ["SHALL_V7_HARDWARE_ENFORCEMENT", "…"],
  "statusByFlag": { "SHALL_V7_BUDGET_ENFORCEMENT": "Enabled", "…": "…" },
  "checks": [ /* 12 entries, fixed order: 6 flags then hostPressure, backup, identity, leases, permissions, stopPath */ ],
  "activeLeases": [ /* shown even while readiness is blocked */ ],
  "backups": { "lastBackupAt": "…", "lastVerifiedRestoreAt": "…", "backupAgeMs": 0, "verifiedRestoreAgeMs": 0, "verifiedRestoreOk": true },
  "overall": {
    "status": "Unknown", "ready": true,
    "supervised": { "ready": true, "status": "Unknown", "blockers": [], "warnings": [/* id,status,reasonCode */] },
    "unattended": { "allowed": false, "status": "Unknown", "required": ["…"], "blockers": [/* id,status,reasonCode,remedy */],
                    "unknown": ["hostPressure"], "blocked": [], "disabled": [], "degraded": [],
                    "primaryBlocker": { "id": "…" }, "reasonCode": "required_controls_unknown" },
    "optional": [ /* id,status,reasonCode,remedy for non-required controls */ ]
  },
  "policy": { /* normalized effective policy */ },
  "inputs": { /* JSON-cloned normalized basis used by recheck */ }
}
```

Each `checks[]` entry is:

```jsonc
{ "id": "backup", "kind": "control", "label": "…", "status": "Degraded",
  "effective": false, "effectiveValue": false, "effectiveSource": null,
  "requiredForUnattended": true,
  "reasonCode": "backup_stale", "reason": "The last completed backup is … ms old, beyond maxBackupAgeMs=…",
  "remedy": { "code": "backup_stale", "action": "Run a fresh backup and update lastBackupAt, then recheck readiness." }, // exactly ONE object, null only when Enabled
  "evidence": { "summary": "…", "observedAt": "…", "ageMs": 0, "stale": false, "future": false, /* per-check facts + findings[] */ } }
```

**Statuses** (`READINESS_STATUSES`): `Enabled | Disabled | Unknown | Degraded | Blocked`.
`effective` is `status === 'Enabled'`.

Semantics (fail-closed):

| Situation | Status |
|---|---|
| Effective flag true with trusted provenance; healthy observation in thresholds | `Enabled` |
| Effective flag explicitly false (trusted source) | `Disabled` |
| No effective value, code-default-only value, untrusted source, stale/future/untimed evidence, missing telemetry | `Unknown` |
| Soft pressure: backup stale/missing/unverified, disk 5–10 % free, thermal fair, memory 10–20 % free or pressure warning, lease contention, unresolved stop acknowledgement, manual permission mode | `Degraded` (or `Disabled` for manual) |
| Hard failure: host unavailable, disk below minimum/reserve, thermal serious/critical, memory critical, zero hardware cap, expired lease, failed restore verification, missing/expired Full Admin grant, identity unconfigured/locked/unauthenticated/expired, stop path unavailable or stop freeze engaged, Full Admin without grant | `Blocked` |

### 2.1 Overall readiness

- **`unattendedAllowed`** = every check in `policy.requiredForUnattended` is `Enabled`. Any required `Unknown`, `Disabled`, `Degraded` or `Blocked` blocks it; `overall.unattended.unknown/blocked/disabled/degraded` lists ids and `blockers[]` carries the one remedy per blocker. `unattendedReasonCode` is one of `required_controls_blocked | required_controls_unknown | required_controls_disabled | required_controls_degraded` (priority in that order).
- **`supervisedReady`** = no required check is `Blocked`. Required `Unknown`/`Disabled`/`Degraded` stay visible as warnings (status `Unknown`/`Degraded`) but do not hard-block a supervised run. `supervised.status` is `Ready | Degraded | Unknown | Blocked`.
- **Optional controls** are reported in `overall.optional` (id, status, remedy) and never affect either readiness flag unless added to `policy.requiredForUnattended`.

### 2.2 Default mandatory / optional policy

Default required (`EXECUTION_READINESS_DEFAULT_REQUIRED`): `SHALL_V7_HARDWARE_ENFORCEMENT`, `SHALL_V7_BUDGET_ENFORCEMENT`, `SHALL_V7_WATCHDOG_ADMISSION_BLOCK`, `hostPressure`, `backup`, `identity`, `leases`, `permissions`, `stopPath`.

Default optional: `SHALL_NIGHT_SHIFT_EXECUTOR` (capability, not a safety control), `SHALL_V7_HARDWARE_UNLOAD` (optimization), `SHALL_V7_EGRESS_ENFORCEMENT`.

> **Note — egress policy choice:** the P0-07 directive's mandatory parenthetical did not include egress, so egress is **not** required by default here (its disabled flag is reported as an optional `Disabled`). A caller that can send unattended work off-machine should add `SHALL_V7_EGRESS_ENFORCEMENT` to `policy.requiredForUnattended`; a disabled/unknown egress flag then blocks unattended. A test proves both directions. The evaluator never silently decides that remote egress is impossible.

Policy overrides (`input.policy`, all validated, invalid → `ExecutionReadinessError` `execution-readiness/invalid-policy`):

| Field | Default | Meaning |
|---|---|---|
| `requiredForUnattended` | list above | Any subset of `READINESS_CHECK_IDS`; duplicates deduped; **empty or unknown ids throw**. |
| `maxObservationAgeMs` | 300 000 | Max age of any `observations.*` snapshot (`observedAt`). Older → invalidated `Unknown`. |
| `maxConfigAgeMs` | 300 000 | Max age of the effective-config snapshot / per-flag `observedAt`. |
| `futureSkewMs` | 60 000 | Timestamps more than this in the future are rejected. |
| `maxBackupAgeMs` | 7 days | Backup freshness boundary (same 7-day boundary as `health.diagnose`). |
| `maxVerifiedRestoreAgeMs` | 30 days | Last-verified-restore recency boundary. |
| `memoryFreeCautionPercent` / `memoryFreeCriticalPercent` | 20 / 10 | Memory free % thresholds (same as hardware intelligence). |
| `diskMinFreePercent` / `diskWarnFreePercent` | 5 / 10 | Disk free % thresholds. |

## 3. Input contract

`now` is **required** — epoch ms, `Date`, or an ISO-8601 string **with an explicit zone** (`Z` or `±hh:mm`). Zone-less strings are rejected so results never depend on the host timezone. No call reads `Date.now()`.

### 3.1 Effective runtime configuration (not code defaults)

```jsonc
"effectiveConfig": {
  "observedAt": "2026-12-23T10:00:00.000Z",  // required at snapshot or per-flag level
  "source": "installed",                     // or "env" | "createApp" | "runtime" | …
  "values": {
    "SHALL_V7_BUDGET_ENFORCEMENT": true,      // boolean → inherits snapshot source/observedAt
    "SHALL_V7_EGRESS_ENFORCEMENT": { "value": false, "source": "env", "observedAt": "…" },
    "SHALL_V7_HARDWARE_UNLOAD": { "value": true, "source": "code-default" }   // trust rejected
  }
}
```

- `READINESS_FLAG_IDS`: `SHALL_V7_HARDWARE_ENFORCEMENT`, `SHALL_V7_BUDGET_ENFORCEMENT`, `SHALL_V7_WATCHDOG_ADMISSION_BLOCK`, `SHALL_NIGHT_SHIFT_EXECUTOR`, `SHALL_V7_HARDWARE_UNLOAD`, `SHALL_V7_EGRESS_ENFORCEMENT`.
- Trusted effective sources (case-insensitive; `createApp` → `createapp`): `installed`, `env`, `environment`, `createapp`, `create-app`, `runtime`, `effective`, `process-env`, `process.env`, `cli`, `owner`, `config`. Anything else, missing source, `code-default`/`default`/`assumed`/`documented`/`unknown`, or `codeDefault: true` is **not** an effective observation → `Unknown` (`flag_source_not_effective`), with `effectiveValue: null`. A `true` from the code default is never `Enabled`.
- A flag **missing from `values`** → `Unknown` (`flag_unobserved`); a missing `effectiveConfig`/`values` → `Unknown` (`flag_effective_config_unobserved`); not a boolean → `Unknown` (`flag_value_unreadable`); stale/future/untimed → `Unknown` with `evidence.stale`/`future` and the specific `flag_observation_*` code.
- An explicit trusted `false` → `Disabled` (with remedy naming the flag). No value is inferred from the code default.

### 3.2 Observations

Keys: `host`, `backup`, `identity`, `leases`, `permissions`, `stopPath` (check ids differ only for host: check id `hostPressure`). Every observation requires a zone-qualified `observedAt`; missing/old/future → that check is `Unknown` with `evidence.stale: true` and code `<prefix>_observation_stale|observation_time_missing|observation_in_future|unobserved`. Observations are **replaced whole** by recheck; they are never merged field-by-field.

| Observation | Fields read | Notes |
|---|---|---|
| `host` | `available`, `factsComplete?`, `failSafeActive?`, `missingMetrics?`, `thermal`, `memoryFreePercent` (or `memory.freePercent`/bytes), `memoryPressure?`, `diskFreeBytes`, `diskTotalBytes`, `diskReserveBytes?`, `maxConcurrency?`, `pressure?` | `available:false` → Blocked; `failSafeActive:true`/`factsComplete:false` → Unknown; missing thermal/memory/disk → Unknown; `thermal fair` → Degraded; `serious|critical` → Blocked; memory free < critical → Blocked, < caution → Degraded; memory pressure warning → Degraded, critical → Blocked; disk < reserve or `< diskMinFreePercent` → Blocked, `< diskWarnFreePercent` → Degraded; `maxConcurrency <= 0` → Blocked; aggregate pressure `caution|warning|constrained` → Degraded, `critical` → Blocked. `evidence.findings[]` keeps all findings; `reasonCode`/`remedy` are the single primary. |
| `backup` | `lastBackupAt`, `lastBackupStatus?` (`failed`/`error` → Degraded), `lastVerifiedRestoreAt`, `verifiedRestoreOk?` (`false` → Blocked) | `lastBackupAt:null` → Degraded `backup_missing`; age > `maxBackupAgeMs` → Degraded `backup_stale`; no verified restore → Degraded `restore_never_verified`; age > `maxVerifiedRestoreAgeMs` → Degraded `restore_verification_stale`; invalid/future timestamps → Unknown. `evidence.findings[]` lists all. |
| `identity` | `authenticated` (or `signedIn`), `configured?`, `locked?`, `reauthRequired?`, `ownerBound?`, `sessionValid?`, `expiresAt?` | `available` equivalent: `authenticated:false` → Blocked `identity_unauthenticated`; `configured:false` → Blocked `identity_not_configured`; locked/reauth → Blocked; expired (`expiresAt <= now`) → Blocked; session invalid / not owner bound → Blocked; no positive auth → Unknown. |
| `leases` | `observable?`, `active` (array or count), `activeCount?`, `stale?[]`, `expired?[]`, `capacity?`, `contention?` | Active entries are normalised and returned top-level in `snapshot.activeLeases` (`id,index,owner,kind,expiresAt`, null-safe). An active entry whose `expiresAt <= now`, or any listed `stale`/`expired` id → Blocked `lease_expired`. `contention:true` or `activeCount >= capacity` (or capacity 0) → Degraded `lease_contention`. `observable:false` or missing list → Unknown. |
| `permissions` | `mode`/`effectiveMode`/`permissionMode` (`auto|manual|full_admin`), `activeGrants?[]`, `projectId?`, `userId?` | `auto` → Enabled (policy-bounded); `manual` → Disabled (`permission_mode_manual_read_only`); `full_admin` → Enabled only with ≥1 unrevoked, active, unexpired grant (`status:'active'`, `active !== false`, no `revokedAt`, `expiresAt > now`, `mode` absent or `full_admin`); no grants → Blocked `full_admin_grant_missing`, all inactive → `full_admin_grant_inactive`; missing grant list → Unknown. Unknown mode → Unknown. |
| `stopPath` | `available`/`healthy`/`ready`, `control?`, `dispatchFrozen?`/`engaged?`, `pendingAcknowledgements?`, `unresolved?` | Any false availability → Blocked `stop_path_unavailable` (never shown as ready/stopped); `dispatchFrozen:true`/`engaged:true` → Blocked `stop_freeze_engaged`; pending acknowledgement or `unresolved:true` → Degraded `stop_path_unresolved` (a requested stop is not shown as confirmed); no positive availability → Unknown; missing observation → Unknown. |

Pure adapters for two existing runtime shapes (nothing invented — absent fields stay null and the check goes Unknown):

- `hostObservationFromHardwareReport(report, {observedAt?})` maps `evaluateHardwareIntelligence()` output (`evaluatedAt`, `factsComplete`, `failSafe.active`, `host.{thermal,memory,disk,}`, `limits.maxConcurrency`, `pressureLevel`, `missingRequiredMetrics`). Returns `null` when the report is not a record or has no valid timestamp.
- `identityObservationFromAuthStatus(authStatus, {observedAt, ownerBound?, sessionValid?, expiresAt?})` maps `{configured, signedIn, locked?, reauthRequired?}` from `GET /api/v1/auth/status` (signedIn + configured + not locked ⇒ `authenticated:true`). Returns `null` without a valid `observedAt`.

### 3.3 Existing status/enforcement shapes (for the later wiring slice, not wired here)

- `GET /api/v1/v7/enforcement` returns `enabled {hardware,budget,watchdogAdmissionBlock}` (derived from the effective createApp/env flags), `hardware.gate`/`lastError`/`release`, `budget`, `watchdog`, `scheduler`; `GET /api/v1/v7/status` (`v7Runtime.status()`) returns budget/watchdog/hardware summaries only; it does **not** expose the opt-in flags (use `/enforcement`). `SHALL_V7_EGRESS_ENFORCEMENT`/state is visible in `/api/v1/v7/egress/status` (`enabled`, `enforcement`). `SHALL_NIGHT_SHIFT_EXECUTOR` is the `autoRunNightShift` createApp option/env; the `/night-shift/status` body is the pure controller view (no flag field). A future adapter must capture these as **effective observed values with `observedAt`/source**; passing a bare `false` code default is Unknown by design, not Disabled.
- `hostObservationFromHardwareReport(GET /api/v1/v7/hardware)`.
- `GET /api/v1/permissions/status?projectId=` returns `{modes, activeGrants, note}` — it lists modes, so the wiring must select the **effective mode for the target execution** (and its scoped grant), not blindly pass `modes[0]`.
- `/api/v1/compute/leases` / prompt scheduler running leases are the lease sources for `active`; `/api/v1/auth/status` + the owner session's `ownerBound`/expiry are the identity source.
- Backup evidence today has `facts.lastBackupAt` (health diagnose) and completed `recovery_tests`; there is **no existing last-verified-restore timestamp** field to read. A wiring slice must add/record real verification evidence (or leave the check Unknown/Degraded) — it must not fabricate `lastVerifiedRestoreAt`/`verifiedRestoreOk`.
- No existing endpoint exposes a single "stop path available" flag; wiring must derive it from the emergency-control/dispatch-freeze state honestly and leave it Unknown when it cannot.

## 4. Recheck, staleness and wake

- Every snapshot has `evidenceValidUntilMs` / `evidenceValidUntil` = earliest expiry among (config `observedAt + maxConfigAgeMs`), (each observation `observedAt + maxObservationAgeMs`), (backup `lastBackupAt + maxBackupAgeMs`), (verified restore `+ maxVerifiedRestoreAgeMs`). When no evidence is present it is `now`.
- `executionReadinessNeedsRecheck(snapshot, now?)` is true when `now >= evidenceValidUntilMs`, the clock moved backwards, the snapshot is malformed/foreign, or (inside the validity window) a required check is `Unknown`. Call it before resume/work and call `recheckExecutionReadiness` when true.
- `recheckExecutionReadiness(previous, patch)`:
  - `patch.now` (new clock), `patch.observations` (whole per-key replacement), `patch.effectiveConfig` (shallow merge; `values` merges per flag; a timestamp-only patch preserves values), `patch.policy` (shallow merge).
  - Returns a fresh frozen snapshot **plus** `recheck { previousEvaluatedAt(Ms), checkedAt(Ms), changed:[{id,from,to,fromReasonCode,toReasonCode}], unchanged, invalidated:[ids that became Unknown with stale evidence], previousUnattendedAllowed, becameUnattendedAllowed, lostUnattendedAllowed, previousSupervisedReady, becameSupervisedReady, lostSupervisedReady }`.
  - Advancing `now` without refreshing evidence flips every stale check to `Unknown` with `evidence.stale:true` and lists it in `recheck.invalidated`; a wake after a gap cannot stay `Enabled` on pre-sleep evidence.
- `readinessTimeMs(value)` / `readinessIso(ms)` are exported for adapters/tests; they never read the clock.

## 5. Design notes / guarantees

- **No fabricated Enabled:** absent/unknown/code-default/stale/future/untimed evidence never yields `Enabled`; `effectiveValue` is `null` for every Unknown. A code-default `true` is explicitly rejected (`flag_source_not_effective`). `evaluateExecutionReadiness({now})` with no config yields all 12 checks `Unknown`.
- **One remedy:** each check's `remedy` is a single `{code, action}` (never an array), `null` only when `Enabled`. When several findings coexist, `evidence.findings[]` retains all of them and `reasonCode`/`remedy` are the single highest-severity primary.
- **Determinism/purity:** no imports at all (no `node:crypto`, no fs/network/db/env/timers/randomness); `now` is required; identical inputs at the same `now` produce byte-identical JSON; inputs are JSON-cloned (never frozen/mutated); the returned snapshot is deeply frozen. A source-scan test asserts there is no import, env read, `Date.now`, `Math.random`, timer or fetch.
- **Contention:** active leases are always shown (`snapshot.activeLeases` + `checks[leases].evidence`), at-capacity is `Degraded` (`lease_contention`) and blocks unattended; expired/stale leases are `Blocked` and block both modes; unobservable lease state is `Unknown`.
- **Wake/resume:** old evidence is invalidated by time; `recheck` on fresh evidence restores `Enabled` and reports `changed`/`becameUnattendedAllowed`; stale-only recheck does not.
- **P0-12 honesty:** this module reports *current* readiness from observed evidence only. It does not run or claim the ten-case real wall-time qualification (30m/2h/8h/24h/7d/14d), does not store elapsed time, and "safeguards held" is reported as **not ready for unattended** rather than as task success. A real qualification runner/log remains outstanding.

## 6. Tests — `packages/shall-product/test/executionReadiness.test.js` (13 tests)

Run from the worktree:

```bash
node --test packages/shall-product/test/executionReadiness.test.js
# tests 13 · pass 13 · fail 0 · cancelled 0 · skipped 0 · todo 0 (Node v24.15.0)

node --test packages/shall-product/test/*.test.js
# tests 712 · pass 712 · fail 0 · cancelled 0 · skipped 0 · todo 0

npm test    # all 26 workspace blocks
# tests 2561 · pass 2517 · fail 0 · cancelled 0 · skipped 44 · todo 0 · exit 0
```

| # | Test | Proves |
|---|---|---|
| 1 | baseline: required controls effective → both modes ready | snapshot schema/version/order; 12 checks; deterministic byte-identical JSON; inputs not mutated; deeply frozen; evidence + single remedy/null rules; active leases shown; evidence valid 5 min; required clock; zone-less now rejected; pure source scan; no imports |
| 2 | every flag effective true=false, missing=unknown | for all 6 flags: Enabled/Disabled/Unknown, `effectiveValue`, source, remedy names flag; required flags Disabled/Unknown block unattended (supervised stays ready); optional flags don't block |
| 3 | effective config only: code defaults are not effective | whole-config `code-default` → all flags Unknown, trustedSource false; per-flag `installed`/`env`/`createApp` overrides honored; `default` true → Unknown; stale / future / untimed / absent config → Unknown; no config → all flags Unknown |
| 4 | missing mandatory observation blocks unattended | each of host/backup/identity/leases/permissions/stopPath missing → its check Unknown, unattended false, unknown list + blocker, supervised true; no observation at all → all Unknown; never Enabled |
| 5 | required list configurable | stale backup Degraded blocks by default, allowed when backup removed (still Degraded); egress optional default vs added-to-required blocks when disabled; narrow list; invalid/empty/negative/out-of-range/threshold-inconsistent policy throws; check.requiredForUnattended flags |
| 6 | backup freshness + verified restore | 8-day backup → Degraded `backup_stale`; 31-day restore → Degraded `restore_verification_stale`; never verified → Degraded; `verifiedRestoreOk:false` → Blocked; missing/failed backup → Degraded; stale observation → Unknown; future timestamp → Unknown |
| 7 | host pressure | low disk 7% → Degraded `disk_low`, 4% → Blocked `disk_below_minimum`, reserve breach → Blocked; thermal fair/ serious/critical; memory free 15/5, pressure warning/critical; aggregate pressure constrained/critical; maxConcurrency 0; failSafe/factsComplete/missing telemetry → Unknown; invalid thermal → Unknown; unavailable → Blocked; stale → Unknown; multiple findings + one remedy |
| 8 | stop path + identity | stop unavailable → Blocked `stop_path_unavailable` (both modes blocked, blocker listed); stop freeze → Blocked; pending ack → Degraded; missing stop → Unknown; identity unauthenticated/locked/unconfigured/expired → Blocked; missing identity → Unknown |
| 9 | leases + permissions | active leases shown in `activeLeases` and evidence; 2 of 4 → Enabled; at capacity 2/2 → Degraded `lease_contention` blocks unattended only; expired lease / stale list → Blocked; unobservable / missing list → Unknown; auto Enabled; manual Disabled; full_admin missing grant Blocked; active grant Enabled; expired/revoked grant Blocked; unknown mode/grants Unknown |
| 10 | recheck on resume/work | fixed host flips Blocked→Enabled and `becameUnattendedAllowed`; `changed` lists exactly hostPressure; same-time no-op changed []; advancing past TTL without refresh invalidates all observations/config (Unknown, `invalidated`, `lostUnattendedAllowed`, not hard-blocked); simulated 30-min wake with refreshed observations + config timestamp restores allowed while config values survive the merge |
| 11 | staleness / needsRecheck | `evidenceValidUntilMs = T0+5min`; needsRecheck false before, true at expiry and when clock goes backwards; unknown required forces recheck; evaluating at later now without refresh → all checks Unknown with stale flags; future-dated observation Unknown `host_observation_in_future`; missing observedAt Unknown; post-wake pre-sleep snapshot never reused |
| 12 | remedies singular/factual; no fabricated Enabled | empty input → all checks Unknown, `effectiveValue` null, each has one remedy; multi-problem backup/host keeps `findings[]` + single primary remedy; evidence mirrors observed values (thermal/memory/disk/cap) |
| 13 | pure adapters | `hostObservationFromHardwareReport` maps existing hardware report → Enabled; incomplete report → Unknown `host_telemetry_incomplete`; null/report without timestamp → null; `identityObservationFromAuthStatus` requires configured+signedIn+!locked; locked → Blocked; unconfigured not authenticated; missing observedAt → null |

## 7. Limits / explicitly NOT done

- **No API/UI/wiring.** No route, no response-shape change, no `app.js`/v3 changes, no package index export, no persistence of snapshots. Existing `/api/v1/v7/status|enforcement|hardware|…` shapes are untouched. A later slice must derive observations from real runtime facts (and the missing last-verified-restore / stop-path fields noted in §3.3) and surface this evaluator.
- **Pure core only**: callers own the clock (`now`), observation collection, identity/permission scoping and persistence. The evaluator only reasons about the values handed to it; a forged/incorrect observation yields a result consistent with the input, not ground truth.
- **Host pressure is a readiness view, not a second hardware scheduler.** It reads supplied thermal/memory/disk/pressure facts; it never probes the host, never kills work, unloads models or changes thermal/power settings. `hostObservationFromHardwareReport` is a pure field mapper for an already-computed report.
- **Backup verification**: the evaluator consumes `lastBackupAt`/`lastVerifiedRestoreAt`/`verifiedRestoreOk`; no such verified-restore timestamp exists in current status snapshots, so wiring cannot claim it without adding real evidence. Backup policy thresholds are configurable but default 7 days / 30 days.
- **Egress default-optional:** see §2.2 — callers with remote-capable unattended work must add egress to the required list; this core does not infer remote capability.
- **Not real autonomy qualification (P0-12).** No ten-case rerun, no 30m/2h/8h/24h/7d/14d wall-time windows, no elapsed-time store, no guided runner. Zero real qualification days are claimed. The evaluator only ensures unknown/stale evidence is never reported as Enabled/ready.
- **Fixture-tested only:** synthetic observations, fixed clock, no real host/auth/backup/lease data. No live Chromium, real provider, network or paid call. No claim of production readiness, security certification, merge or deployment. Lead owns timeline, integration, full-suite verification on the integration branch and merge.
