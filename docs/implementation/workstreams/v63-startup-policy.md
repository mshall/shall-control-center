# V6.3 Startup & Background — pure recommended-defaults, launch and crash-recovery policy

**Status:** BUILT · UNIT_TESTED (isolated pure module; **not merged**; no HTTP/UI/OS/scheduler wiring)
**Branch:** `swarm/v63-startup-policy` · **Base:** `d67639b` · **Date:** 2026-12-21
**Worktree:** `.worktrees/worker-36-startup-policy`

**Scope files (only these three added):**
- `packages/shall-product/src/startupPolicy.js` (1392 lines)
- `packages/shall-product/test/startupPolicy.test.js` (1152 lines)
- `docs/implementation/workstreams/v63-startup-policy.md` (this file)

No shared file, existing doc, migration, route, UI, host launcher or settings store was edited. `packages/shall-product/src/index.js` is intentionally untouched — see **Integration notes**.

---

## Gap closed

V6.3 needs a Settings → General → Startup & Background model and a recovery policy that can be trusted before the native host is wired. At base `d67639b` there is no startup/background policy, no login-item intent/actual comparison, no launch-trigger distinction, no crash-recovery state machine, no crash-loop breaker and no safe interruption/resume classification. Acceptance register rows 11 and 12 are Pending with "not built yet".

This workstream adds the pure policy layer the Lead/host can render, persist and drive:

- recommended defaults for all ten V6.3 Startup & Background controls, with explicit owner overrides and an audit trail;
- Launch at Login **intent** separate from the last observed macOS login-item **status** (`disabled | enabled | approval-required | unsupported`);
- launch decisions that keep **explicit app/Dock launch** distinct from **login launch** and **crash-recovery restart** ("Start Minimized at Login" affects login launch only; explicit launch always shows a window);
- a **safe-eligible-only** interrupted-task classifier (external/unknown effects → owner review, never automatic replay);
- a bounded crash-recovery reducer: 2s / 4s / 8s exponential backoff, three automatic restarts inside a ten-minute crash window, then a **crash-loop breaker** that requires explicit **manual repair**; intentional stop/quit cancels any pending restart and is never restarted;
- bounded, redacted, visible last error + crash counts; an owner **review queue** for uncertain effects; `replayUncertainEffects: false` on every start action;
- strict serialization validation (exact keys, types, enums, ranges, cross-field invariants) plus a keyless checksum that detects editing/corruption.

This is a **policy module only**. It does not register a login item, persist anything, start a runtime, schedule a real timer, show a window or touch the owner's current preferences. No OS or UI behaviour is claimed as verified by these unit tests.

---

## Recommended defaults (Settings → General → Startup & Background)

Definitions are exported as `STARTUP_SETTING_DEFINITIONS`; effective defaults as `STARTUP_DEFAULTS`; keys in display order as `STARTUP_SETTING_KEYS`.

| # | Key | UI title | Recommended default | Semantics |
|---|---|---|---|---|
| 1 | `startRuntimeOnOpen` | Start Runtime Automatically on Open | **On** (`true`) | Opening Shall starts the one authoritative local runtime and waits for readiness. When off, the window still opens and runtime start is explicit. |
| 2 | `launchAtLogin` | Launch at Login | **Off, opt-in** (`false`) — recommended but opt-in | Stores only the owner's intent. The OS status is observed separately and can disagree. |
| 3 | `startMinimizedAtLogin` | Start Minimized at Login | **On** (`true`) | Applies only when a login launch is active. Explicit app/Dock launches still show the window, even when this is on. |
| 4 | `keepRunningInBackground` | Keep Running in Background | **On** (`true`) | Closing the window keeps the runtime/queue/running tasks alive. A full Quit is always intentional. |
| 5 | `restorePreviousSession` | Restore Previous Session | **On** (`true`) | An explicit launch restores previous workspace/conversation/window state. |
| 6 | `resumeInterruptedTasks` | Resume Interrupted Tasks | **`safe-eligible`** (options: `safe-eligible`, `never`) | Only checkpointed tasks with known, local/no effects are auto-resumed. Uncertain/external → review, never replay. |
| 7 | `automaticCrashRecovery` | Automatic Crash Recovery | **On** (`true`) | Bounded backoff + breaker; intentional stops never restart. |
| 8 | `localAiRuntimeStart` | Start Local AI Runtime on Demand | **`on-demand`** (options: `on-demand`, `manual`) | Local AI runtime starts only for actual AI work, never at login/app open or via launch decisions. |
| 9 | `showMenuBarIcon` | Show Menu Bar Icon | **On** (`true`) | Menu-bar status item for background state, runtime health, reopen and quit. |
| 10 | `confirmFullQuitDuringActiveTasks` | Confirm Full Quit During Active Tasks | **On** (`true`) | Cmd+Q/Quit with active tasks asks for explicit confirmation before the intentional full stop. |

`launchAtLogin` is the one **opt-in** control: `recommendedDefault: false`, `optIn: true` in the definition, and the UI should say "Recommended, opt-in" rather than showing it as already enabled.

### Policy document

```js
{
  schema: 'shall-startup-policy',
  version: 1,
  overrides: { launchAtLogin: true },   // ONLY deviations from the recommended default
  explicitChanges: [
    { key: 'launchAtLogin', previousValue: false, value: true, at: '2026-12-21T18:00:00.000Z', actor: 'owner' },
  ],
  updatedAt: '2026-12-21T18:00:00.000Z',
}
```

- Effective settings = recommended defaults merged with `overrides`. An explicit change equal to the recommended default is not stored as an override; turning an overridden setting back to its default removes the override and appends a reset row `{ previousValue: <old override>, value: null, ... }`.
- `explicitChanges` is chronological, capped at the last **200** rows (`STARTUP_POLICY_MAX_CHANGES`), and is validated against `overrides` (last change per key must match; overrides without an audit row are rejected).
- `actor` is `owner`; operation timestamps must not move backwards (equal is allowed).

### Policy API

| Function | Result |
|---|---|
| `createStartupPolicy({ now?, changes? })` | New document. `changes` is a plain map of initial explicit values; non-default values become overrides + audit rows. |
| `effectiveStartupSettings(policy)` | `{ [key]: value }` effective map. |
| `describeStartupPolicy(policy)` | UI view: `{ schema, version, updatedAt, settings: [{ key, title, description, type, options, value, recommendedDefault, explicit, isRecommended, appliesWhen, optIn }], values, explicitChanges }`. |
| `updateStartupPolicy(policy, patch, { now? })` | Applies explicit choices in canonical key order; returns the same reference when nothing changes. |
| `setStartupSetting(policy, key, value, { now? })` | One explicit choice; same-value is a no-op; returning to the default resets + audits. |
| `resetStartupSetting(policy, key, { now? })` | Return one setting to its recommended default. |
| `resetStartupPolicy(policy, { now? })` | Return every overridden setting to its recommended default. |
| `assertStartupPolicy(policy)` | Throws `StartupPolicyError` (`startup/invalid-policy`, …) when anything is malformed. |
| `isStartupSettingValue(key, value)` | Boolean helper for UI validation. |

---

## Launch at Login: intent vs actual OS status

`evaluateLoginStatus(policy, actualStatus)` accepts only the four observed statuses in `LOGIN_REGISTRATION_STATUSES` and returns:
`{ intended, actualStatus, actualEnabled, effectiveAtLogin, outcome, intentSatisfied, consistent, needsAction, actionRequired, message, manualStep }`.
`effectiveAtLogin`/`actualEnabled` are the **actual OS behaviour** (true only for `enabled`); `intended` is the owner's setting. The caller supplies the observed status; the module never registers/removes anything.

| `launchAtLogin` intent | OS status | `outcome` | `intentSatisfied` | `needsAction` | `actionRequired` |
|---|---|---|---|---|---|
| on | `enabled` | `enabled` | true | `none` | false |
| on | `disabled` | `registration-required` | false | `register` | true |
| on | `approval-required` | `approval-required` | false | `approve` | true |
| on | `unsupported` | `unsupported` | false | `unsupported` | true |
| off | `enabled` | `stale-registration` | false | `unregister` | true |
| off | `disabled` | `off` | true | `none` | false |
| off | `approval-required` | `stale-pending-registration` | false | `cancel-registration` | true |
| off | `unsupported` | `off` | true | `none` | false |

- Intent on + approval pending is **not** treated as enabled; no login launch is predicted until the OS reports `enabled`.
- Intent off + OS `enabled` is reported as stale so the host can actually remove the registration. Intent off + pending approval asks to cancel it.
- `manualStep` is `null` when no action is needed; otherwise it names the System Settings → General → Login Items step. The host must re-read the OS status after any registration/approval action.
- Invalid status → `startup/invalid-login-status`.

**macOS mapping note (for the host; not implemented here):** for macOS 13+ `SMAppService.mainApp.status`, map `.enabled` → `enabled`, `.requiresApproval` → `approval-required`, `.notRegistered` → `disabled`, `.notFound` / missing API / unsupported platform → `unsupported` or `disabled` as the host's evidence dictates. Do not infer `enabled` from `launchAtLogin === true`.

---

## Launch decisions

`decideLaunch({ trigger, policy, loginRegistration = 'disabled', runtimeRunning = false })`

Returns `{ trigger, active, suppressed, startRuntime, reuseRunningRuntime, showWindow, minimized, presentation, waitForReadiness, restorePreviousSession, showMenuBarIcon, startLocalAiRuntime, reason }`.

| Trigger | Gate | `startRuntime` | Presentation |
|---|---|---|---|
| `explicit` (app icon, Dock click, Open Shall) | none — always active | `startRuntimeOnOpen === true && !runtimeRunning` | **always `showWindow: true`, `minimized: false`, `presentation: 'window'`**, even if `startMinimizedAtLogin` is on. `restorePreviousSession` follows its setting. |
| `login` | `launchAtLogin === true` **and** `loginRegistration === 'enabled'` | `startRuntimeOnOpen === true && !runtimeRunning` | `startMinimizedAtLogin === true` → `showWindow: false`, `minimized: true`, `presentation: 'menu-bar'`; otherwise window. |
| `recovery` | `automaticCrashRecovery === true` (and runtime not running) | `true` when active | background only: `showWindow: false`, `minimized: false`, `presentation: 'none'`. |

- Warm explicit launch (`runtimeRunning: true`) returns `startRuntime: false`, `reuseRunningRuntime: true`, still shows the window.
- Login suppression reasons: `launch-at-login-off`, `login-registration-disabled`, `login-registration-approval-required`, `login-registration-unsupported`. Suppressed launches start nothing and show nothing.
- Recovery suppression reasons: `automatic-crash-recovery-disabled`, `runtime-already-running`.
- `startLocalAiRuntime` is always `false` at launch. Use `decideLocalAiRuntime({ policy, needsAi })` → `{ mode, start, reason }`: `on-demand` + `needsAi: true` starts it; `manual` never auto-starts it; no need → no start.
- `decideFullQuit({ policy, activeTasks })` → `{ requiresConfirmation, activeTasks, intentional: true, reason }`. With the default on and `activeTasks > 0`, `requiresConfirmation` is true; after confirmation the host must dispatch the `intentional-stop` recovery event.
- `decideWindowClose({ policy, activeTasks })`: background on → `hide-window` (keep running). Background off + active tasks → `confirm-full-quit`; background off + no active tasks → `close-window-and-stop`. Advisory policy for the host; the module performs no window action.
- Invalid trigger → `startup/invalid-launch-trigger`; invalid count → `startup/invalid-count`.

---

## Interrupted tasks (`Resume Interrupted Tasks: safe-eligible`)

`classifyInterruptedTask(task, policy)` with task shape:
`{ id, checkpointed: boolean, sideEffects: 'none'|'local'|'external', effectOutcome: 'none'|'completed'|'unknown', idempotent: boolean }`.

| Condition (evaluated in order) | `decision` | `reason` |
|---|---|---|
| `resumeInterruptedTasks === 'never'` | `skip` | `resume-disabled` |
| `checkpointed === false` | `skip` | `no-checkpoint` |
| `sideEffects === 'external'` (any outcome) | `needs-review` | `external-effects-require-review` |
| `effectOutcome === 'unknown'` (local) | `needs-review` | `effect-outcome-unknown` |
| local + completed + `idempotent === false` | `skip` | `non-idempotent-completed-effect` |
| otherwise (no effects, or local with nothing attempted / completed idempotent) | `resume` | `safe-checkpointed-task` or `idempotent-local-checkpoint` |

- Returns `{ taskId, decision, reason, automaticResume, needsReview, replayExternalEffects: false }`.
- `needsReview` is true for unknown outcomes **and** any external effect, even when the policy is `never` or the task lacks a checkpoint, so review items stay visible without any resumption.
- `planInterruptedTaskResume(tasks, policy)` → `{ decisions, counts: { resume, skip, 'needs-review' }, requiresReview: [taskId…] }`.
- External effects are never automatically resumed and are never replayed. Invalid task shape → `startup/invalid-task` (including `sideEffects: 'none'` with a non-`none` outcome).

---

## Crash recovery state machine

`createRecoveryState({ now? })` → state. `reduceRecovery(state, event, { now? })` → `{ state, action }` (pure; never performs I/O).
`recoverySummary(state)` → UI view: status/label, `automaticRecoveryArmed`, `manualRepairRequired`, `canAutoRestart`, `totalCrashes`, `consecutiveCrashes`, `recoveryAttemptsInWindow`, `maxRecoveryAttempts`, timers, `lastError` copy, `lastIntentionalStopAt/Reason`, `repairCount`, `needsReview` copy, `reviewCount`, `replayUncertainEffects: false`.

### Limits (`RECOVERY_LIMITS`)

| Limit | Value |
|---|---|
| `baseDelayMs` / `maxDelayMs` | 2000 / 30000 |
| `maxRecoveryAttempts` | **3** automatic restarts inside one crash window |
| `crashWindowMs` | 10 minutes |
| `stableAfterMs` | 5 minutes of running clears the crash streak |
| `maxErrorCodeLength` / `maxErrorMessageLength` | 64 / 300 |
| `maxRecentCrashes` | 10 |
| `maxReviewItems` | 50 |

### Statuses

`idle` → `running` → on crash `backoff` → tick → `running`; a 4th crash in the window (or a crash while the breaker is already open) → `repair-required`; `stopped` is an intentional stop from any state.

### Events

| Event | Effect / action |
|---|---|
| `{ type: 'launch', origin: 'explicit' \| 'login' }` | From any non-running status → `status: 'running'`, `lastStartAt`, `lastStartOrigin`; action `start-runtime { origin, at, automaticRecoveryArmed, replayUncertainEffects: false, pendingReviewIds }`. While already running → `action: none` (`already-running`). Explicit launch is allowed from `repair-required`, but the breaker stays open (`automaticRecoveryArmed: false`) until manual repair. |
| `{ type: 'tick' }` | Backoff before `nextRestartAt` → `none` (`restart-not-due`). At/after → `start-runtime { origin: 'recovery', attempt, replayUncertainEffects: false, pendingReviewIds }`, status `running`, `lastStartOrigin: 'recovery'`. Running for at least `stableAfterMs` with a crash streak → `crash-streak-reset` (clears `recentCrashTimes`, `consecutiveCrashes`, `restartAttempt`; sets `lastStableAt`). Otherwise `none`. |
| `{ type: 'crash', error: { code?, message }, uncertainEffects? }` | Only while `running`. Prunes crashes older than 10 minutes, appends `now`, increments lifetime `totalCrashes`, sets `lastCrashAt`, `lastError`, `consecutiveCrashes`. If the window count ≤ 3 → `schedule-restart { attempt, delayMs, nextRestartAt, replayUncertainEffects: false, pendingReviewIds }` with delay `min(2000 × 2^(count−1), 30000)` = **2s, 4s, 8s**. If the count > 3 or `manualRepairRequired` is already true → status `repair-required`, `manualRepairRequired: true`, `lastBreakerAt`, action `manual-repair-required { reason: 'crash-loop-breaker' \| 'breaker-already-open', crashesInWindow, totalCrashes, error, replayUncertainEffects: false, pendingReviewIds }`. Crash while not `running` → `action: none` with `ignored: true` and no counter change (`intentional-stop-never-restarts` when stopped). |
| `{ type: 'intentional-stop', reason?: 'quit' \| 'user-stop' \| 'close' }` | From any status → `stopped`; clears crash streak, `restartAttempt`, `nextRestartAt` (cancels pending backoff); records `lastIntentionalStopAt/Reason`. Action `{ type: 'none', reason: 'intentional-stop-never-restarts', cancelledRestart }`. `manualRepairRequired`, `totalCrashes`, `lastError` and `needsReview` are preserved. No tick after this ever returns a start action. |
| `{ type: 'manual-repair' }` | Clears `manualRepairRequired`, crash streak and `restartAttempt`, cancels any backoff; increments `repairCount`, sets `lastManualRepairAt`. From `repair-required`/`backoff` → `idle`; from `stopped` stays `stopped` (repairing does not launch); from `running` stays running. Action `recovery-rearmed`. Retains lifetime counts, last error and the review queue. |
| `{ type: 'acknowledge-review', id }` | Explicit owner acknowledgement of one review item only; removes it and returns `review-acknowledged`; never replays it. Unknown id → `startup/unknown-review-item`. |

### `lastError` and review items

- Crash error: `{ code: 1–64 chars of [A-Za-z0-9._:-], message, at }`; missing code → `unknown-error`. `message` goes through `redactSensitiveText` (Bearer tokens, `api_key=`/`token=`/`password=`/`authorization:` pairs, `sk-…`-style keys, URL userinfo, PEM private-key blocks) and is truncated to 300 characters. `redactSensitiveText(text, maxLength?)` is exported and unit-tested.
- `lastError` remains visible through backoff, breaker, repair and stop until a later crash replaces it; `recoverySummary` always exposes it alongside `totalCrashes`, `consecutiveCrashes` and `recoveryAttemptsInWindow`.
- `uncertainEffects` on a crash: `[{ id, kind: 'prompt-delivery'|'external-action'|'local-write'|'unknown', summary }]` (no other fields allowed). Items are redacted, deduplicated against existing pending ids, capped at 50, and stored in `needsReview` with `recordedAt`. They survive restarts, breaker, stop and manual repair. Every start/schedule/repair/review action carries `replayUncertainEffects: false`; pending ids are listed in `pendingReviewIds`.
- Duplicate id → `startup/duplicate-review-id`; >50 items → `startup/review-limit`.
- Time must be monotonically non-decreasing across events; backwards time → `startup/time-backwards`. Unknown events/fields → `startup/invalid-recovery-event`. Tampered in-memory state → `startup/invalid-recovery-state`.

### Host loop example (illustrative; not wired here)

```js
import {
  createRecoveryState, reduceRecovery, decideFullQuit,
} from './packages/shall-product/src/startupPolicy.js';

let recovery = createRecoveryState();

// explicit launch / login launch from the host:
let out = reduceRecovery(recovery, { type: 'launch', origin: 'explicit' }, { now });
recovery = out.state;
if (out.action.type === 'start-runtime') host.startRuntime(out.action.origin);

// runtime exits unexpectedly:
out = reduceRecovery(recovery, {
  type: 'crash',
  error: { code: 'ERR_RUNTIME_EXIT', message: sanitizedSummary },
  uncertainEffects: supervisor.collectUncertainEffects(), // may be []
}, { now });
recovery = out.state;
if (out.action.type === 'schedule-restart') host.scheduleTimer(out.action.nextRestartAt);
if (out.action.type === 'manual-repair-required') host.showManualRepair(out.action);

// timer fires:
out = reduceRecovery(recovery, { type: 'tick' }, { now });
recovery = out.state;
if (out.action.type === 'start-runtime') host.startRuntime(out.action.origin);

// user presses Cmd+Q:
const quit = decideFullQuit({ policy, activeTasks: supervisor.activeTaskCount() });
if (!quit.requiresConfirmation || await host.confirmQuit(quit)) {
  out = reduceRecovery(recovery, { type: 'intentional-stop', reason: 'quit' }, { now });
  recovery = out.state;
  host.cancelTimer(); host.stopRuntimeIntentionally();
}
```

---

## Serialization and validation

- `serializeStartupPolicy(policy)` / `deserializeStartupPolicy(text)`; `serializeRecoveryState(state)` / `deserializeRecoveryState(text)`.
- Envelope: `{ format, version: 1, payload, digest }` with formats `shall-startup-policy-envelope` / `shall-startup-recovery-envelope`.
- Digest: canonical JSON (recursively sorted object keys) → FNV-1a 64-bit → `fnv1a64:<16 hex>`.
- **Trust note:** the checksum is keyless. It detects accidental edits/corruption and naive tampering; it is **not authentication**. Strict schema validation still runs after the checksum passes. Callers must not treat a valid checksum as proof of origin.
- Strict validation: exact keys at every level (unknown/tampered fields such as `token`, `extra`, `replay` are rejected); boolean/enum types; ISO timestamps; enum membership; numeric ranges; chronological audit entries; audit ↔ overrides consistency; `consecutiveCrashes === recentCrashTimes.length`; lifecycle invariants (`backoff` needs `nextRestartAt` and `restartAttempt ≥ 1`; `repair-required` needs `manualRepairRequired`; `nextRestartAt` null unless backoff; etc.).
- Exported helpers `startupPolicyChecksum(policy)` / `recoveryStateChecksum(state)` validate first and return the digest (used by tests to re-sign tampered payloads so schema rejection, not just checksum mismatch, is exercised).
- Errors are `StartupPolicyError` with `name === 'StartupPolicyError'` and `code` (see `startup/*` codes in the source). Serialization errors include `startup/invalid-json`, `startup/invalid-envelope`, `startup/unsupported-envelope`, `startup/unsupported-version`, `startup/tampered`, `startup/invalid-recovery-envelope`, `startup/unsupported-recovery-envelope`, `startup/unsupported-recovery-version`, `startup/recovery-tampered`.
- No secrets: the policy document has no credential fields; unknown secret-shaped keys are rejected, not stored; crash text is redacted and bounded; tests assert serialized policy/state contain none of the fixture secrets and that the module has no imports/I/O/network/timer APIs.

---

## Verification

Run from the worktree root:

```bash
node --test packages/shall-product/test/startupPolicy.test.js
node --test packages/shall-product/test/*.test.js
```

Observed on 2026-12-21 (Node v24.15.0):

- **New suite: 15 tests, 15 pass, 0 fail** (`startupPolicy.test.js`).
- **Full `shall-product` package: 213 tests, 213 pass, 0 fail.**

Coverage in the new suite: recommended defaults & metadata; explicit overrides/audit/reset/bounds; all 8 login intent × OS-status combinations; explicit-vs-login-vs-recovery launch presentation, warm reuse, suppressed logins, on-demand local AI, quit confirmation & window close; interrupted-task eligibility matrix and batch plan; bounded 2s/4s/8s backoff, 4th-crash breaker, manual repair/re-arm, stability reset, crash-window pruning; intentional stop from running/backoff/breaker with ticks and late crash reports; uncertain-effect review queue & no-replay; error redaction/truncation; malformed event/time/state rejection; serialization round-trip, naive tamper, re-signed schema-invalid payloads, envelope errors; purity/no-secret checks.

Not verified (belongs to the native host / Lead acceptance, rows 11–12 and the real sign-in row): OS login-item registration/approval, actual window/minimize behaviour, timers running in the host, Dock cold start, installed-bundle behaviour. Unit tests alone must not mark those acceptance rows Passed.

---

## Integration notes for the Lead

1. **No shared-file changes.** `packages/shall-product/src/index.js` was not edited. After merge, either import directly from `packages/shall-product/src/startupPolicy.js`, or add the one-line re-export `export * from './startupPolicy.js';` as the integrator. No new dependency, no migration, no settings store change.
2. **Policy persistence** (host-owned): store `serializeStartupPolicy(policy)` in existing settings storage; load with `deserializeStartupPolicy`. Keep `deserialize` failures fail-safe (fall back to `createStartupPolicy()` and surface a diagnostic) rather than silently trusting tampered data. Existing preferences are untouched by this module.
3. **Recovery persistence**: store the serialized recovery state beside the runtime supervisor state, and restore before accepting crash events. The breaker (`manualRepairRequired`) and `needsReview` queue are part of the serialized state, so they survive host restarts. Dispatch `manual-repair` only from an explicit owner "Mark repaired / Re-enable automatic recovery" action.
4. **Single authoritative runtime**: call `decideLaunch` first (explicit/Dock vs login) and never start a second runtime when `runtimeRunning` is true; `reuseRunningRuntime` is returned for that. A recovery `start-runtime` action must still pass through the single-runtime owner.
5. **Login at sign-in**: observe actual OS status after registration/approval/removal and feed it to `evaluateLoginStatus`; render `outcome`, `needsAction`, `manualStep`. Only an actual sign-in observation can satisfy acceptance row 12 — this module separates intent from status exactly so that claim is not overstated.
6. **Start Minimized is login-only**: do not use `startMinimizedAtLogin` on Dock/explicit launch; `decideLaunch` already returns `showWindow: true` for explicit triggers. `restorePreviousSession` applies to explicit launches in this model.
7. **Window close / full quit**: call `decideFullQuit` before Cmd+Q (confirm when active tasks exist). A confirmed quit, explicit stop, or close-with-background-off stop must dispatch `intentional-stop` with the right reason so any pending backoff is cancelled and no restart loop can form. The reducer's `tick` after `stopped` never yields `start-runtime`.
8. **Timer ownership**: the module does no timers. The host schedules for `action.nextRestartAt`, then calls `reduceRecovery(state, { type: 'tick' }, { now })`; stop the timer on `intentional-stop`/`manual-repair`/quit. On host resume, call `tick` once with the current clock (a due restart will start, an open breaker will not).
9. **Startup settings UI**: use `describeStartupPolicy` for labels/defaults/"explicit" markers and `evaluateLoginStatus` for the status row. Keep Launch at Login copy opt-in ("Recommended — off until you turn it on"). Reset-to-recommended uses `resetStartupPolicy`/`resetStartupSetting`.
10. **Interrupted-work UI**: feed tasks to `planInterruptedTaskResume`; show `needs-review` items for owner action, never auto-run them. External-effect items always require review; `replayExternalEffects` is always false.
11. **Purity**: tests statically assert the module contains no imports/I/O/network/timer calls (`node:fs`, `fetch(`, `setTimeout(`, etc.). Keep the module pure; do host work in the host.
