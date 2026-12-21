# V6.2 Travel Mode — pure readiness engine, serializable checklist, time-limited plan

**Status:** BUILT · FIXTURE_TESTED (isolated pure module; not merged, no runtime/UI wiring in this workstream)
**Branch:** `swarm/v62-travel-mode` · **Base:** `b53ec3d`
**Scope files:**
- `packages/shall-product/src/travelMode.js`
- `packages/shall-product/test/travelMode.test.js`
- `docs/implementation/workstreams/v62-travel-mode.md`

No shared file was edited: no `app.js`, `v3-client.js`, `shell.js`, `src/index.js`, existing docs, or migrations.

## Gap closed

`V6_2_ACCEPTANCE_REGISTER.md` R05 lists “Travel Mode checks not started”. This workstream supplies the decision layer only: a pure function that turns a caller-supplied snapshot of observed host facts into

- a **14-item readiness checklist** where each item is exactly `Ready`, `Needs attention` or `Untested` with a remediation string, and
- a **time-limited, AC-only keep-awake plan** describing optional launch at login, crash recovery, restore-prior-behavior, and the locked-screen / lid / restart limitations.

It does not read the OS, probe the network, change settings, schedule anything, or execute work. The desktop host remains the single execution authority.

## Invariants enforced by the module

1. **Pure and isolated.** No imports, no I/O, no timers, no side effects. Caller supplies the snapshot; `options.now` makes evaluation deterministic. The snapshot and options are never mutated (tested with a deep-frozen snapshot).
2. **Fail closed.** Missing, malformed, unknown, stale, future-dated or loopback-only evidence is never `Ready`.
3. **Overall rollup.** `overall.status` is `Needs attention` if any check needs attention, else `Untested` if any check is untested, else `Ready`. `overall.ready === (overall.status === 'Ready')`. All 14 checks are required.
4. **Localhost never proves external connectivity.** `lastExternalNetworkTest` is `Ready` only with `scope: 'external'`, a passing result, a non-loopback `target`, and a current, unexpired timestamp. A loopback/lan/unknown scope, or an “external” label pointing at `localhost` / `127.*` / `::1` / `0.0.0.0`, is `Untested`. `network.interface === 'loopback'` is `Untested`; a loopback `secureUrl` is `Needs attention`. The report repeats this policy on every evaluation.
5. **Desktop host authority.** Every report and plan carries `authority.execution === 'desktop-host'`; a `hostRuntime.authority` other than `desktop-host` is `Needs attention` (`invalid-authority`). `parseTravelModeReport` rejects a report whose plan claims another executor.
6. **Safe defaults.** Travel Mode is off unless `enabled === true`. Keep-awake is enabled only while AC is confirmed and only for a bounded window (default **60** minutes, 1–240). Launch at login is optional, off by default and explicitly opt-in. Crash recovery and restore-prior-behavior default on. No AC state → keep-awake stays off.
7. **Serializable.** The report is plain JSON data (no `Date`, no functions, no `undefined`); `JSON.parse(JSON.stringify(report))` deep-equals the report and a validated round-trip is tested.
8. **Deterministic error vocabulary.** `TravelModeError.code` is `travel/invalid-input` (bad snapshot/options/now/plan inputs), `travel/invalid-thresholds` (unknown or out-of-range threshold override) or `travel/invalid-report` (parse/validation failure).

## Direct import

`src/index.js` was intentionally not edited. Import the module directly; from `apps/local-runtime/src/app.js` the merge-safe relative import is:

```js
import {
  evaluateTravelMode,
  createTravelModePlan,
  serializeTravelModeReport,
  parseTravelModeReport,
} from '../../../packages/shall-product/src/travelMode.js';
```

After integration, `@shall/shall-product/src/travelMode.js` resolves as well (the package has no `exports` map). Add `export * from './travelMode.js';` to `src/index.js` only during integration.

## API

| Export | Input | Returns |
| --- | --- | --- |
| `evaluateTravelMode(snapshot = {}, options = {})` | snapshot (see below); `options = { now?, thresholds?, plan? }` | Travel Mode report (14 checks + overall + plan + authority + limitations + policy) |
| `createTravelModePlan(input = {})` | `{ enabled?, keepAwakeMinutes?, launchAtLogin?, crashRecovery?, restorePriorBehavior?, power?, now? }` | Plan object (JSON) |
| `serializeTravelModeReport(report)` | valid report | JSON string (validates first) |
| `parseTravelModeReport(text)` | JSON string | Validated report (throws `travel/invalid-report`) |
| `assertTravelModeReport(report)` | any | The same report; throws `travel/invalid-report` if structure/consistency is wrong |
| `TravelModeError` | — | `Error` with `name = 'TravelModeError'`, stable `code` |
| `TRAVEL_CHECK_STATUS` | — | `{ READY: 'Ready', NEEDS_ATTENTION: 'Needs attention', UNTESTED: 'Untested' }` |
| `TRAVEL_MODE_CHECKS` / `TRAVEL_MODE_CHECK_KEYS` | — | Frozen canonical list of `{ key, title }` / its keys (the order below) |
| `TRAVEL_MODE_THRESHOLDS` | — | Frozen default thresholds (below) |
| `TRAVEL_MODE_LIMITS` | — | `{ minKeepAwakeMinutes: 1, defaultKeepAwakeMinutes: 60, maxKeepAwakeMinutes: 240, futureSkewMs: 120000 }` |
| `TRAVEL_MODE_LIMITATIONS` | — | Frozen list of `{ key, title, detail }` limitations |
| `TRAVEL_MODE_REPORT_FORMAT` / `_VERSION`, `TRAVEL_MODE_PLAN_FORMAT` / `_VERSION` | — | `'shall-travel-mode-report'` v1, `'shall-travel-mode-plan'` v1 |

`options.now` accepts an ISO string, epoch milliseconds or `Date` (default `Date.now()`).
`options.thresholds` accepts a partial override: `{ minBatteryPercentOnAc?, minFreeDiskBytes?, futureSkewMs?, maxAgeMs?: { <checkKey>?: ms } }`. Unknown keys are rejected (`travel/invalid-thresholds`) so typos cannot pass silently.
`options.plan` is the plan input **without** `now`/`power`: the snapshot's `power` is passed through so an enabled plan only activates on confirmed AC. With no `options.plan` the embedded plan is the safe default (`requested: false`).

## Snapshot input contract

Top-level keys are the same as the check keys, plus `capturedAt`. All sections are optional: an absent section produces `Untested`, not an exception. Facts inside a present section that are missing or malformed also degrade to `Untested` (`missing`, `invalid`, `invalid-timestamp`). Unknown extra fields are ignored.

**Observation time (staleness).** A section may carry its own `observedAt` (or `checkedAt` for `workerHealth`, `queueDurability`, `providerAvailability`; or `lastHeartbeatAt` for `hostRuntime`). Otherwise the snapshot's `capturedAt` is used; otherwise the snapshot is treated as observed at `now`. A timestamp older than the check's `maxAgeMs` → `Untested` (`stale`); more than `futureSkewMs` (2 min) in the future → `Untested` (`future-timestamp`); unparseable → `Untested` (`invalid-timestamp`). `lastBackup.completedAt` and `lastExternalNetworkTest.testedAt` are inherently historical and are used as those checks' own clocks; they also accept an optional absolute `expiresAt`.

| # | Check key | Input fields (section) | Ready when | Needs attention codes | Untested when |
| --- | --- | --- | --- | --- | --- |
| 1 | `power` | `onAc:boolean`, `lowPowerMode?:boolean` | `onAc === true` and not low power mode | `on-battery`, `low-power-mode` | missing/non-boolean `onAc`; stale |
| 2 | `battery` | `present?:boolean`, `percent:number`, `charging?:boolean` | `present === false` (desktop host) or `percent >= minBatteryPercentOnAc` (default 30) | `low-battery` | missing/out-of-range percent; stale |
| 3 | `expectedSleepLidBehavior` | `keepAwakeActive:boolean`, `keepAwakeExpiresAt?:ISO`, `lidClosed:boolean`, `lidCloseSleeps?:boolean`, `expectedSleepAt?:ISO\|null` | keep-awake active and unexpired, no future `expectedSleepAt`, and lid is open or the host is confirmed to stay awake with the lid closed | `keep-awake-inactive`, `sleep-scheduled`, `lid-would-sleep` | unknown keep-awake/lid state, `keep-awake-expired`, `lid-behavior-unknown` |
| 4 | `network` | `connected:boolean`, `interface?:string`, `externallyReachable?:boolean` | connected, interface not `loopback`, `externallyReachable !== false` | `disconnected`, `external-probe-failed` | missing; `loopback-only` |
| 5 | `secureUrl` | `url:string`, `certificateValid?:boolean` | parses, `https:`, hostname is not `localhost`/`127.*`/`::1`/`0.0.0.0`/`*.localhost`, certificate not false | `invalid-url`, `insecure-url`, `loopback-url`, `certificate-invalid` | missing url |
| 6 | `currentDeviceEnrollment` | `deviceId:string`, `enrolled:boolean`, `revoked?:boolean` | non-empty device id, enrolled, not revoked | `not-enrolled`, `revoked` | missing device id/enrolled |
| 7 | `hostRuntime` | `running:boolean`, `hostId?:string`, `authority?:string`, `lastHeartbeatAt?:ISO`, `version?:string` | running, authority absent or `desktop-host`, fresh heartbeat if provided | `host-not-running`, `invalid-authority` | missing `running`; stale/future heartbeat |
| 8 | `workerHealth` | `total:integer`, `healthy:integer`, `checkedAt?:ISO` | `total >= 1` and `healthy === total` | `no-workers`, `workers-unavailable`, `workers-degraded` | invalid/inconsistent counts; stale |
| 9 | `queueDurability` | `durable:boolean`, `writable:boolean`, `pending?:integer`, `checkedAt?:ISO` | durable and writable | `not-durable`, `read-only` | either flag missing; stale |
| 10 | `diskSpace` | `freeBytes:number`, `totalBytes?:number` | `freeBytes >= minFreeDiskBytes` (default 5 GiB) | `low-disk` | missing/negative/non-numeric |
| 11 | `recoverySettings` | `crashRecovery:boolean`, `restorePriorBehavior:boolean`, `launchAtLogin?:boolean` | both true (`launchAtLogin` is optional and never gated) | `crash-recovery-off`, `restore-prior-off` | either flag missing |
| 12 | `lastBackup` | `completedAt:ISO`, `verified:boolean`, `offDevice:boolean`, `expiresAt?:ISO` | completed within `maxAgeMs.lastBackup` (7 days), not expired, verified, stored off-device | `verification-failed`, `on-device-only` | missing/invalid; `stale`, `expired`, `future-timestamp`, `unverified`, `off-device-unknown` |
| 13 | `providerAvailability` | `providers:[{id:string, available:boolean}]`, `checkedAt?:ISO` | at least one provider with `available === true` | `no-providers`, `providers-unavailable` | missing/malformed list; stale |
| 14 | `lastExternalNetworkTest` | `testedAt:ISO`, `result:'passed'\|'failed'`, `scope:'external'\|'loopback'\|'lan'\|'unknown'`, `target?:string`, `expiresAt?:ISO` | `scope === 'external'`, `result === 'passed'`, non-loopback target, within `maxAgeMs.lastExternalNetworkTest` (24 h), not expired | `failed` (with `scope: 'external'`) | missing/invalid; `not-external`, `loopback-target`, `expired`, `future-timestamp`, `missing-result` |

Common codes added by the staleness helper: `stale`, `future-timestamp`, `invalid-timestamp`.

### Default thresholds (`TRAVEL_MODE_THRESHOLDS`)

| Threshold | Default |
| --- | --- |
| `minBatteryPercentOnAc` | `30` |
| `minFreeDiskBytes` | `5 * 1024 ** 3` (5 GiB) |
| `futureSkewMs` | `120000` (2 min) |
| `maxAgeMs.power`, `.battery` | 5 min |
| `maxAgeMs.expectedSleepLidBehavior` | 15 min |
| `maxAgeMs.network`, `.hostRuntime` | 2 min |
| `maxAgeMs.secureUrl` | 60 min |
| `maxAgeMs.currentDeviceEnrollment`, `.recoverySettings` | 24 h |
| `maxAgeMs.workerHealth`, `.queueDurability` | 5 min |
| `maxAgeMs.diskSpace` | 10 min |
| `maxAgeMs.providerAvailability` | 15 min |
| `maxAgeMs.lastBackup` | 7 days |
| `maxAgeMs.lastExternalNetworkTest` | 24 h |

## Report shape

```json
{
  "format": "shall-travel-mode-report",
  "version": 1,
  "generatedAt": "2026-12-21T18:00:00.000Z",
  "overall": {
    "status": "Needs attention",
    "ready": false,
    "counts": { "ready": 1, "needsAttention": 1, "untested": 12, "total": 14 },
    "blockers": ["power"],
    "untestedChecks": ["battery", "expectedSleepLidBehavior", "…"],
    "summary": "1 of 14 checks need attention before Travel Mode is Ready: power; 12 more are untested."
  },
  "checklist": [
    {
      "key": "power",
      "title": "Power",
      "status": "Needs attention",
      "code": "on-battery",
      "summary": "The host is running on battery.",
      "remediation": "Plug the desktop host into AC power. Time-limited keep-awake is enabled only while on AC.",
      "observedAt": "2026-12-21T18:00:00.000Z",
      "evidence": { "onAc": false, "lowPowerMode": null }
    }
  ],
  "plan": { "format": "shall-travel-mode-plan", "version": 1, "…": "…" },
  "authority": { "execution": "desktop-host", "note": "…" },
  "limitations": [{ "key": "locked-screen", "title": "Locked screen", "detail": "…" }],
  "policy": {
    "desktopHostIsExecutionAuthority": true,
    "localhostTestsNeverProveExternalConnectivity": true,
    "readyRequiresAllChecks": true,
    "failClosed": true,
    "note": "…"
  }
}
```

- `checklist` always has exactly the 14 items in canonical order above.
- `remediation` is a non-empty actionable string for every non-`Ready` check and `null` for `Ready`.
- `observedAt` is an ISO string for a check with observations, `null` for a missing one.
- `evidence` holds only sanitized, JSON-safe facts (booleans/numbers/strings/nulls; `secureUrl` stores the origin, not a full URL with a path or query).
- `overall.counts` is derived from the checklist; `blockers` = keys with `Needs attention`, `untestedChecks` = keys with `Untested`.
- `parseTravelModeReport` re-checks format, version, all 14 keys and order, status vocabulary, remediation rules, `observedAt`, count consistency, overall status consistency, plan authority and the limitations list.

## Plan shape (`createTravelModePlan`)

Input (all optional): `enabled` default `false`; `keepAwakeMinutes` default `60` (integer 1–240); `launchAtLogin` default `false`; `crashRecovery` default `true`; `restorePriorBehavior` default `true`; `power` `{ onAc }`; `now`.

```json
{
  "format": "shall-travel-mode-plan",
  "version": 1,
  "generatedAt": "2026-12-21T18:00:00.000Z",
  "requested": true,
  "active": true,
  "keepAwake": {
    "requested": true, "enabled": true, "onAcOnly": true,
    "durationMinutes": 60, "maxDurationMinutes": 240,
    "startedAt": "2026-12-21T18:00:00.000Z",
    "expiresAt": "2026-12-21T19:00:00.000Z",
    "reason": null,
    "restoreOn": ["manual-stop", "expiry", "ac-power-loss", "error", "crash-recovery"],
    "note": "…"
  },
  "launchAtLogin": { "optional": true, "enabled": false, "requiresExplicitOptIn": true, "note": "…" },
  "crashRecovery": { "enabled": true, "restoreAfterRestart": true, "note": "…" },
  "restorePriorBehavior": {
    "enabled": true,
    "restores": ["keepAwake", "launchAtLogin"],
    "triggeredBy": ["manual-stop", "expiry", "ac-power-loss", "error", "crash-recovery"],
    "note": "…"
  },
  "authority": { "execution": "desktop-host", "note": "…" },
  "limitations": [{ "key": "locked-screen", "title": "Locked screen", "detail": "…" }],
  "limitationsSummary": "…"
}
```

- `active = requested && power.onAc === true`. `keepAwake.enabled = active`; `keepAwake.reason` is `not-requested`, `ac-power-required` or `ac-power-unknown` otherwise. `startedAt` / `expiresAt` are non-null only when active.
- `keepAwake.enabled` is **AC-only** and **time-limited**: `expiresAt = now + durationMinutes`, hard maximum 240 minutes; an enabled plan without a confirmed AC source never enables keep-awake.
- `launchAtLogin.enabled = active && launchAtLogin === true` — optional, opt-in only, never turned on by default and never applied when the plan is not active.
- `crashRecovery.enabled` (default true) and `restorePriorBehavior.enabled` (default true) are always present; they can only be turned off by an explicit boolean.
- Limitations (also exported as `TRAVEL_MODE_LIMITATIONS`): `locked-screen`, `closed-lid`, `restart`, `ac-power-loss`, `sleep-and-offline`, `remote-execution`, `os-can-still-stop-the-host`.
  - **Locked screen:** keep-awake prevents idle sleep but does not unlock the screen; some OS policies still sleep a locked host.
  - **Closed lid:** most laptops sleep on lid close even with keep-awake active; keep the lid open unless the host is configured and tested otherwise.
  - **Restart:** a restart ends keep-awake and running work; crash recovery re-applies the saved plan only after the app starts with the user logged in (enable launch at login for that case).
  - **AC loss:** keep-awake is released and prior sleep behaviour restored; the host may sleep on its normal timer.
  - **Sleep/offline:** queued prompts wait in the durable queue; remote status may be stale until the host is reachable.
  - **Authority:** the desktop host executes; remote controllers only request work.
- This function only returns the plan; it never applies it. Applying/reverting keep-awake, login-item changes and saved state belongs to the host runtime integration (below).

## Tests / evidence

Run from this worktree:

```text
node --test packages/shall-product/test/travelMode.test.js
→ tests 12, pass 12, fail 0, skipped 0

node --test packages/shall-product/test/*.test.js
→ tests 198, pass 198, fail 0, skipped 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 777, pass 776, fail 0, skipped 1 (pre-existing skip), exit 0
```

The 12 new tests (pure in-memory fixtures, fixed clock `2026-12-21T18:00:00Z`, synthetic ids only):

1. **Empty snapshot** → 14 `Untested`, never Ready, canonical order, every check has remediation/code/summary; `evaluateTravelMode()` with no args equals `{}`.
2. **Ready path** → a fully observed, current snapshot makes all 14 `Ready`, counts `{14,0,0,14}`, remediation `null`.
3. **Each check is required** → breaking any one of the 14 turns exactly that check `Needs attention` (`counts {13,1,0,14}`, `blockers [key]`, remediation present).
4. **Localhost false Ready** → loopback-scoped passing test, `scope:'external'` with localhost/127/::1 target, `lan` scope, loopback network interface, loopback secure URLs all never Ready; policy flags asserted.
5. **Expired tests** → external test >24 h, explicit `expiresAt` in the past, tightened `maxAgeMs` override, old/expired backup, future timestamps, stale `capturedAt` → `Untested` (never Ready).
6. **Remediation** → non-Ready checks have actionable text, Ready has `null`; mixed Needs attention + Untested rolls up to Needs attention and lists both; missing-only stays Untested.
7. **Safe defaults** → default plan requested/active false; on battery or unknown power keep-awake stays off with reason; launch at login off unless explicitly requested and active; default 60 min, min 1, max 240; 0/-5/241/1.5/'60'/null/NaN rejected; report plan disabled unless `options.plan.enabled`; enabled report plan follows snapshot power.
8. **Plan safety** → crash recovery, restore-prior-behavior, restore triggers, authority, limitations for locked screen/closed lid/restart; explicit false toggles both fields and the recoverySettings check becomes `Needs attention`.
9. **Sleep/lid semantics** → lid closed + sleeping host → `Needs attention`; lid closed + confirmed awake → Ready; unknown lid-close behaviour → `Untested`; expired keep-awake → `Untested`; scheduled sleep → `Needs attention`; keep-awake inactive → `Needs attention`.
10. **Serialization** → report JSON round-trip deep-equals; `serialize`/`parse`/`assert` accept valid reports and reject tampered status/remediation/order/count/version/format/plan-authority, invalid JSON and non-string input.
11. **Malformed facts fail closed** → wrong types, out-of-range battery, inconsistent worker counts, invalid URLs, unknown provider ids, bad/expired test timestamps, revoked device, bad runtime authority, missing fields → `Untested`/`Needs attention`, never throw; invalid arguments and thresholds throw the documented `TravelModeError` code; threshold overrides move boundaries.
12. **Determinism** → deep-frozen snapshot/options evaluate twice identically without mutation; `now` accepts ISO, ms, Date; exported defaults are frozen.

**Limits of evidence:** pure unit-level evaluation of synthetic snapshots and plan objects only. No live OS power/battery/lid read, no real keep-awake assertion, no real launch-at-login change, no live network/relay probe, no HTTP/UI wiring, no live database, no screenshot, no physical-device or cellular test. Not claimed as acceptance for R05 (needs integration + observed evidence).

## Integration notes for Lead (NOT implemented here)

1. **Construct the snapshot in the host runtime, never from request body.** The readiness claim is only as honest as the facts. Add a server-side `collectTravelSnapshot()` in `apps/local-runtime/src/app.js` (or a small new module imported there) that reads the sources below and passes the object to `evaluateTravelMode(snapshot, { now: new Date(), thresholds?, plan })`. Do not let a client post a snapshot and have the server echo it as Ready.
2. **Proposed additive routes (next to the existing devices/remote routes):**
   ```text
   GET  /api/v1/travel-mode/readiness          → report (JSON)
   POST /api/v1/travel-mode/plan               { enabled, keepAwakeMinutes?, launchAtLogin? } → plan + report
   ```
   The plan route must require an explicit owner action; do not auto-enable from readiness. Return `TravelModeError.code` with 400 for invalid inputs.
3. **Existing fact sources found (use them, do not re-invent):**
   - `currentDeviceEnrollment` — `devices` table / `DeviceService`: `id`, `state` (`online`, `busy`, `resource_constrained`, `draining`, `offline`, `pending_enrollment`, `revoked`), `revoked_at`, `enrolled_at`. The device id must come from the authenticated caller (device signature / remote session), not a body field. `enrolled: state !== 'pending_enrollment'` and `revoked: state === 'revoked'`.
   - `hostRuntime` — this local-runtime process: `running: true` while serving; `authority: 'desktop-host'`; there is no existing stable `hostId` column, so derive one (e.g. data-dir/device id) or omit it. Do not invent a heartbeat timestamp; omit `lastHeartbeatAt` if there is none (it is optional).
   - `workerHealth` — `scheduler.snapshot()` currently exposes `started`, `active`, `concurrency`, `effectiveConcurrency`, `perProjectConcurrency`, `pollMs`, `resource`; there is **no explicit healthy-workers count**. Only build `{ total, healthy }` from real worker state (e.g. local worker slots/started state) — otherwise leave the section absent so the check stays `Untested` instead of claiming health.
   - `queueDurability` — `prompt_runs` lives in the SQLite store (already durable across restarts). `pending` from `SELECT COUNT(*) FROM prompt_runs WHERE status IN ('queued','waiting')`; `writable` needs a real write/`PRAGMA` check; do not hard-code `true` without checking.
   - `diskSpace` — `statfsSync(...).free` is already used in app.js for model-fit checks; point it at the data volume.
   - `lastBackup` — `backups` table (`ts`, `destination`, `manifest_json`, `size_bytes`, `integrity_hash`, `status`) and `recovery_tests` (`backup_id`, `finished_at`, `result_json`). `verified` should come from a passing recovery test / health check, not from the row merely existing. There is no existing off-device marker: `offDevice` must be derived from `destination` (e.g. configured backupDir on another volume) and left unknown when it is not provable.
   - `providerAvailability` — `providers` (`kind`, `auth_status`, `eligibility_json`) plus existing provider eligibility/discovery helpers; `available: true` only from a current eligibility/auth read, not from “configured”. A local model may count if its health is actually checked.
   - `lastExternalNetworkTest` — must be recorded from a real test performed **outside** the host loopback/LAN (e.g. the phone on cellular opening the HTTPS URL, or the relay reporting the phone fetch). Persist `{ testedAt, result, scope: 'external', target, expiresAt? }`; a server-side localhost `fetch` must be recorded with `scope: 'loopback'` (or not recorded at all). This is the check most likely to be faked by a localhost probe — do not do that.
   - `power`, `battery`, `expectedSleepLidBehavior` — there is **no existing platform power adapter** in the repo (no Electron `powerMonitor` usage found). The desktop shell / host runtime must collect AC state, battery percent, whether keep-awake is active, lid state and lid-close sleep behavior (macOS: `pmset -g batt`, `pmset -g`, keep-awake assertion state). Until then these sections stay absent → `Untested`, which is the honest result.
   - `recoverySettings` — read from the settings the integration introduces for crash recovery and restore-prior-behavior; no existing key was found. Default the plan to both on.
4. **Applying the plan is out of scope and unimplemented.** The host must actually enable OS keep-awake (e.g. `caffeinate`/power API) only when `plan.active` and only for `plan.keepAwake.expiresAt`; turn on launch at login only when `plan.launchAtLogin.enabled`; persist the plan for crash recovery; and restore the prior sleep/login-item state on expiry, manual stop, AC loss, error or crash recovery. A lightweight timer/AC-power listener in the host runtime is required — this module supplies no timers and no OS calls.
5. **Settings/UI suggestions (out of scope).** Add a Settings → Travel Mode section: overall status chip, 14 checklist rows with status + summary + remediation, and an explicit “Enable for 60 minutes on AC” control, a duration picker bounded to 1–240 minutes, an optional “Launch at login” checkbox (off), read-only crash-recovery/restore markers, and the limitations list. Show `overall.ready` only when all 14 are Ready; never hide `Untested` behind a green summary. Re-evaluate on demand (no polling needed by this module).
6. **Persistence/versioning.** Store a report only via `serializeTravelModeReport` / read via `parseTravelModeReport` (format `shall-travel-mode-report` v1, plan `shall-travel-mode-plan` v1). Treat unknown versions/formats as invalid; do not migrate silently. No database table, migration or `workforce_settings` key is added by this workstream.
7. **Acceptance.** This only provides the R05 check/plan layer. R05 also needs wiring, a real external-network test recorded from a non-loopback path, and observed sleep/offline/recovery evidence; leave R05 non-Passed until that exists. Keep physical-device/cellular claims Blocked/manual as the register already states.
8. **No shared exports added.** `src/index.js` is unchanged; use the direct import above, then add the `export *` line during integration.
