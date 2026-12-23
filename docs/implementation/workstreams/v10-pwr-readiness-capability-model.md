# V10 POWER-RECOVERY — pure synthetic capability + readiness model (PWR-01/02/03/04/05/06/07/08/09)

> **Status:** BUILT · FIXTURE_TESTED — pure synthetic model + focused tests only. **NOT WIRED · NOT MERGED.**
> **Branch:** `swarm/v10-pwr-readiness-capability-model` · **Base:** `f7863895`
> **Worktree:** `.worktrees/worker-606-power-recovery-model` · **Task:** `SW-606 / PWR-01/03/05/06/09` (P0 safe prerequisite)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64 · no keychain, no SecureStore, no credentials tests

**Directive anchors read:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §19 (PWR-01…PWR-10
and the predeclared hooks PWR-READY / PWR-STATE / PWR-CMD / PWR-RELAY / PWR-RECOVERY / PWR-MATRIX),
`reports/evidence/v10-power-recovery-incorporation-2026-12-23.json`, and the existing My Devices /
authentication / scoping shapes (`packages/shall-product/src/authIdentity.js`,
`packages/shall-remote/src/remoteControl.js` scopes, `packages/shall-device/src/index.js`,
`apps/local-runtime/src/v7RemoteRuntime.js`).

**No real device, power, battery, network, account, relay, subscription or Kiorly action
was performed. No live probe exists in this module. All fixtures are synthetic.**

---

## 1. Scope — exactly three NEW files, nothing else

| File | Change |
|---|---|
| `packages/shall-product/src/powerRecovery.js` | **NEW** — pure, zero-import, deterministic capability/readiness/state/command/threshold/watchdog/transfer/matrix model (2,018 lines). |
| `packages/shall-product/test/powerRecovery.test.js` | **NEW** — 37 focused `node:test` tests (keychain-free, no runtime/UI/HTTP/SQLite; imports only `node:test`, `node:assert/strict`, `node:fs`, `node:url`). |
| `docs/implementation/workstreams/v10-pwr-readiness-capability-model.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` re-export, no `app.js` / `v3-client.js`, no route,
UI, help article, restore/auth/account code, migration, scheduler or storage was touched.
No dependency or lockfile change. No merge, rebase or push.

Import directly today:

```js
import {
  evaluateRelay,
  evaluatePowerReadiness,
  derivePowerState,
  evaluatePowerCommand,
  createPowerCommandLedger,
  evaluatePowerThresholds,
  planWatchdogRecovery,
  evaluateWorkloadTransfer,
  buildPowerRecoveryMatrix,
} from '@shall/shall-product/src/powerRecovery.js';
```

---

## 2. API

| Export | Purpose |
|---|---|
| `POWER_RECOVERY_MODELS` | Frozen per-architecture catalog: Intel MacBook Pro 16-inch 2019 (`MacBookPro16,1`, `x86_64`, **secondary-worker-candidate**), M5 Pro (`arm64`, primary), Mac mini / Linux / Windows **future** profiles. |
| `POWER_RECOVERY_CAPABILITIES` | 9 capability definitions: `wake`, `ac_restore`, `keep_awake`, `lock`, `sleep`, `restart`, `shutdown`, `diagnostics`, `workload_transfer` — scope, allowed states, step-up, drain, AC need, workspace scoping, rate limit, max TTL, required readiness checks. |
| `POWER_RECOVERY_CHECK_DEFINITIONS` | The 12 read-only wizard checks with bilingual `en`/`ar` labels + help ids. |
| `POWER_RECOVERY_STATES` | The 7 honest states: `unreachable`, `sleep`, `wake_requested`, `booting`, `login_or_filevault_required`, `ready`, `confirmed_off`. |
| `POWER_RECOVERY_WAKE_PROGRESSION` | `sleep → wake_requested → booting → login_or_filevault_required → ready` (observation, never a promise). |
| `POWER_RECOVERY_SCOPES` | `device.power.read`, `device.power.wake`, `device.power.ac_restore`, `device.power.keep_awake`, `device.power.lock`, `device.power.sleep`, `device.power.restart`, `device.power.shutdown`, `device.power.diagnostics`, `workspace.power.transfer`. |
| `POWER_RECOVERY_THRESHOLDS` / `POWER_RECOVERY_WATCHDOG_POLICY` | Validated defaults for battery/thermal thresholds and the bounded watchdog. |
| `POWER_RECOVERY_LIMITS` | Machine-readable limits: `syntheticOnly`, `probesPerformed:false`, zero real power/network actions, synthetic evidence never promotes hardware, WoL ≠ cold boot, no boot promise without power, no public ports / delayed destructive commands / forced power cuts / security bypass. |
| `evaluateRelay(relay, options?)` | Relay status `supported|unsupported|untested`; public ports, non-independent / not-always-on / untrusted / unavailable / stale heartbeat are refused; `usableForWake` only for a trusted independent always-on relay. |
| `evaluatePowerReadiness(input, options?)` | Read-only wizard report from **injected** host facts + injected evidence. 12 checks, 9 capability rows, verdict `ready|limited|untested|unsupported`, heartbeat / active work / power / last successful test / restrictions / bilingual help ids. |
| `derivePowerState(observation, options)` | Honest state from injected relay/host/heartbeat/health/wake-request/off facts. `ready` requires a fresh `authenticated:true, ok:true` health check. `confirmed_off` requires fresh confirmation. Reports `boot.canWakeFromSleep`, `boot.canColdBoot`, `wolIsColdBoot:false`, `guaranteesBoot:false`. |
| `evaluatePowerCommand(request, context)` | Pure capability gate returning `allowed`/`refused` + reasons, expiring single-use immediate-only `grant`, `audit` and next bounded `ledger`. |
| `createPowerCommandLedger()` | Serialisable `{ known schema, seen, rate, audit }` ledger; the evaluator never mutates the caller's ledger. |
| `evaluatePowerThresholds(input, options?)` | Configurable battery/thermal ladder `ok → notify → throttle → drain → checkpoint → exhausted`; strongest trigger wins; AC/charging suspends battery thresholds; `untested` when no facts. |
| `planWatchdogRecovery(input, options?)` | Bounded reconnect/restart/safe-resume plan with sliding window, exponential backoff, budget exhaustion, checkpoint + power + reconciliation requirements. |
| `evaluateWorkloadTransfer(input)` | Portable-work handoff eligibility: same issuer+subject account, eligible + authorized + ready target, newer writer fencing epoch, uncertain-effect reconciliation block, idempotency keys, skip already-applied, stop/revoke respected; `executed:false`. |
| `buildPowerRecoveryMatrix(input?)` | 5 models × 14 scenarios = 70 rows; all untested with null timings/data-loss until matching **hardware** evidence exists; architecture-mismatched evidence is rejected. |
| `accountIsolationKey(account)` / `isSameAccount(a, b)` | Strict issuer+subject key helpers (email is never an identity key). |
| `PowerRecoveryError` | Typed `code` (`powerRecovery/now-required`, `powerRecovery/invalid-thresholds`, …) for bad shapes/options. Policy refusals are returned, not thrown. |

Every returned report is deep-frozen JSON-safe plain data and carries `syntheticOnly:true`
(`probesPerformed:false` where relevant).

### 2.1 Readiness input (all fields injected; omission stays `untested`)

```js
evaluatePowerReadiness({
  modelId: 'macbook-pro-16-2019-intel',        // must be in POWER_RECOVERY_MODELS
  facts: {
    architecture: { platform: 'macos', architecture: 'x86_64', modelIdentifier: 'MacBookPro16,1' },
    os: { supported: true, securitySupported: true },
    agents: [{ id: 'shall-agent', installed: true, compatible: true }],
    tools: [{ id: 'git', installed: true, compatible: true }],
    battery: { present: true, health: 'normal' },
    power: { present: true, acConnected: true, batteryPercent: 80 },
    thermal: { pressure: 'nominal', temperatureC: 50 },
    resource: { memoryFreePercent: 40, diskFreePercent: 30 },
    network: { adapters: [{ type: 'wifi', connected: true }] },
    wake: { wolSupported: true, acRestoreSupported: true },
    lid: { closed: false, clamshellMode: false, externalDisplayConnected: true },
    login: { fileVaultEnabled: true, loginRequiredAfterSleep: true, autoLoginEnabled: false },
    relay: { kind: 'independent-lan-relay', independent: true, alwaysOn: true,
             trusted: true, available: true, publicPortsExposed: false, lastHeartbeatAt },
    heartbeat: { at, state: 'ready' },
    activeWork: [{ id: 'job-1', state: 'running' }],
    lastSuccessfulTest: { at, kind: 'synthetic', passed: true },
  },
  evidence: [{ kind: 'hardware', modelId: 'macbook-pro-16-2019-intel', architecture: 'x86_64',
               buildArchitecture: 'x86_64', passed: true }],
}, { now, language: 'en' | 'ar' });
```

Evidence rules (PWR-02):

* `kind:'synthetic'` is always rejected as hardware evidence (`synthetic_evidence_not_hardware`).
* The evidence `modelId` + `architecture` + `buildArchitecture` must match the target model profile;
  Apple Silicon evidence is rejected for Intel (`evidence_model_mismatch` / `architecture_mismatch`).
* Intel x86_64 requires its own compatible build (`x86_64` or `universal`) and its own passing
  hardware test evidence; `inheritsAppleSiliconStartupBehavior` is always `false`.
* A failed matching hardware test makes the model `unsupported`; absent evidence leaves it `untested`.
* Untested model → every capability stays `untested` (never `supported`) so commands stay closed.

### 2.2 Command request/context (PWR-01, PWR-04)

Request: `{ commandId, capability, deviceId, workspaceId?, account:{issuer,subject}, explicitOptIn:true,
expiresAt, confirmation?:{kind:'step_up', commandId, confirmedAt, expiresAt?} }`.

Context: `{ now, authorization:{ issuer|account, subject, deviceId, scopes, workspaceIds?, pairing, unlinkedAt?, revokedAt?, stoppedAt? }, target?, readiness, state, power?, wake?, relay?, drain?, ledger?, stop?, revoked? }`.

`authorization.pairing` is the inherited one-time pairing input:
`{ id, kind:'qr'|'manual', oneTime:true, consumedAt, expiresAt, deviceId?, account?, replayed?, redeemedCount? }`.
`authorization.unlinkedAt` / `revokedAt` (and `context.stop`/`context.revoked`) close the gate
immediately, including offline unlink without any online ack.

Refusal codes (all returned in `reasons[].code`, and the attempt is audited in the next ledger):

| Area | Codes |
|---|---|
| opt-in / identity | `explicit_opt_in_required`, `command_id_required`, `authorization_required`, `account_isolation_required`, `account_mismatch`, `device_id_required`, `device_mismatch`, `pairing_required`, `pairing_not_one_time`, `pairing_not_redeemed`, `pairing_consumed_after_expiry`, `pairing_replayed`, `pairing_device_mismatch`, `pairing_account_mismatch`, `device_unlinked`, `device_revoked`, `stopped` |
| scope | `missing_scope`, `workspace_id_required`, `workspace_scope_missing` |
| confirmation / timing | `request_expiry_required`, `request_expired`, `request_expiry_too_far`, `step_up_confirmation_required`, `step_up_confirmation_mismatch`, `step_up_confirmation_stale`, `step_up_confirmation_in_future`, `step_up_confirmation_expired`, `delayed_commands_not_allowed`, `security_bypass_not_allowed` |
| replay / rate | `replay_duplicate`, `rate_limited` (`retryAfterMs`) |
| capability / state | `readiness_required`, `capability_readiness_missing`, `capability_untested`, `capability_unsupported`, `state_required`, `state_invalid`, `state_not_allowed`, `wol_is_not_cold_boot`, `login_or_filevault_required_no_bypass`, `no_power_source`, `power_state_untested`, `wake_not_supported`, `wake_support_untested`, `relay_unavailable`, `relay_untested`, `ac_restore_not_supported`, `ac_restore_untested`, `ac_restore_requires_ac`, `ac_required`, `drain_required`, `drain_incomplete` |

Drain is mandatory for `sleep` / `restart` / `shutdown` (`context.drain = { completed:true, remainingJobs:0 }`).
Every capability is an immediate, single-use, expiring grant (`executeImmediately:true`, `maxUses:1`);
any `notBefore` / `executeAt` / `scheduledAt` / `schedule` / `delayMs` / `delay` / `recurring` /
`execute:'delayed'` is refused. `force`, `forcePowerCut`, `bypassLogin`, `bypassFileVault`,
`skipSecurity`, `ignoreLid` are refused. Rate limits are per capability per sliding hour
(wake 6, ac_restore 4, keep_awake 12, lock 30, sleep 4, restart 4, shutdown 4, diagnostics 30,
workload_transfer 10). Step-up is required for all but `diagnostics`.

### 2.3 Battery / thermal thresholds + watchdog (PWR-06)

```js
evaluatePowerThresholds({ battery:{percent, onAc}, thermal:{temperatureC, pressure} },
  { thresholds: { battery:{notifyPercent:20, throttlePercent:15, drainPercent:10, checkpointPercent:7, stopPercent:5},
                  thermal:{notifyC:80, throttleC:90, drainC:100, checkpointC:105, criticalC:110} } });
```

* Ordered, validated; invalid ordering / unknown keys throw `powerRecovery/invalid-thresholds`.
* Stage `checkpoint` ⇒ `checkpointRequired:true`, `checkpointBeforeExhaustion:true`, `actions.checkpoint:true`,
  `actions.stopStartingNewWork:true`. Stage `exhausted` (≤ stop / ≥ critical) adds `stopAllWork:true`.
* Battery thresholds are suspended on AC/charging; thermal still applies.
* No facts ⇒ `assessed:false`, `stage:'untested'`, `rank:-1`, all actions false (never "ok").

```js
planWatchdogRecovery({ now, state, history:[{at, action:'restart'|'reconnect'}], checkpoint:{id,complete},
  reconciled, power:{acConnected,batteryPercent}, stalled?, bootStartedAt?, stopped?, revoked? },
  { policy? } });
```

* `unreachable` → bounded `reconnect` with exponential backoff (base 30s, max 5min), max 6 per 30min window,
  then `exhausted` with `nextEligibleAt` when the oldest attempt leaves the window.
* `booting` + stalled → bounded `restart` only with a complete checkpoint and a present power source,
  max 3 per 30min window, same backoff.
* `ready` → `safe_resume` only with a complete checkpoint and `reconciled:true`; otherwise `wait`.
* `login_or_filevault_required`, `sleep`, `confirmed_off`, `wake_requested` → wait (never bypass/restart).
* `stopped`/`revoked` → `stop`. Every plan has `requiresReevaluation:true` (no pre-authorized delayed
  destructive command; re-evaluate at `nextEligibleAt`).

### 2.4 Portable transfer (PWR-07)

`evaluateWorkloadTransfer({ work:{id, kind:'portable', fencingToken, checkpoint?, effects?}, source, target, reconciled?, stop?, revoked? })`

* Only `kind:'portable'` (or `portable:true`); target must be a different host, `eligible:true`,
  `authorized:true`, same issuer+subject account, `state:'ready'`, workload-transfer scope, and
  `target.readiness.capabilities[workload_transfer].status === 'supported'`.
* Always allocates a strictly newer `fencing.epoch` (max of all supplied tokens/epochs + 1) and reports
  `staleWriterFenced:true`; stale tokens below the epoch must be refused by the caller.
* Effects:
  * `confirmed_applied` → skipped (`already_applied`), never re-run;
  * `uncertain`/`unknown`/unrecognized → `reconcile_uncertain_effects_first`; the transfer is refused
    until reconciled and listed in `reconciliation.uncertainEffects`;
  * `confirmed_not_applied`/`pending` → runnable, but `push` / `deploy` / `migration` need an
    `idempotencyKey` (`idempotency_key_required`);
  * `target.appliedEffectIds` matches are skipped (`already_applied_on_target`).
* `input.reconciled === false` adds `reconcile_uncertain_effects_before_retry`.
* `stop` / `source.stopped` → `stop_respected`; any revocation → `revoked`.
* `executed:false` always (this is an authorization model, not an executor).

### 2.5 Per-model matrix (PWR-08)

`buildPowerRecoveryMatrix({ evidence?: [{ modelId, caseId, architecture, kind:'hardware', passed, recoveryMs?, dataLoss?, buildArchitecture? }] })`

* 5 models (`macbook-pro-16-2019-intel` x86_64, `macbook-pro-m5-pro` arm64, `mac-mini-future`,
  `linux-host-future`, `windows-host-future`) × 14 scenarios = **70 rows**, all `untested` by default,
  `recoveryMs:null`, `dataLoss:null` (never inferred).
* Scenarios cover AC/battery, lid open/closed, Wi-Fi/Ethernet, sleep/deep-sleep, charger return,
  mobile off-LAN, relay-down, both-asleep, lost-power-network, locked-boot, stale-reconnect.
* Only matching model + architecture + `kind:'hardware'` evidence upgrades its own row; synthetic
  evidence never promotes; architecture-mismatched evidence is recorded in `reasons` and the row
  stays `untested`; failed hardware evidence → `unsupported`.

---

## 3. What the tests cover (37 tests, all pass)

* **Purity:** the module source has zero `import` statements and no OS/network/process APIs; reports are
  JSON-safe and deep-frozen.
* **Catalog:** Intel x86_64 secondary candidate; M5 Pro; future Mac mini / Linux / Windows; distinct
  startup-behaviour isolation; Intel needs its own build + hardware tests.
* **Readiness:** no facts/evidence ⇒ untested; fully injected matching Intel fixture ⇒ `ready` (12/12
  checks, 9/9 capabilities); Apple Silicon evidence rejected for Intel; wrong-arch build rejected;
  universal build accepted; synthetic evidence never promotes; failed hardware ⇒ unsupported; explicit
  unsupported facts ⇒ reasons; bilingual labels/help ids; heartbeat/active work/power/last test.
* **Relay:** missing ⇒ untested; public ports forbidden; unavailable/untrusted/not-independent refused;
  stale heartbeat untested.
* **States:** all 7 states; relay-down/both-asleep honest; wake_requested → booting → login/FileVault →
  ready requires fresh authenticated health; confirmed_off needs fresh confirmation; WoL ≠ cold boot;
  no boot promise without power; stale heartbeat unreachable; injected clock required.
* **Commands:** all 9 capabilities allowed only in a fully proven fixture with opt-in/scope/step-up/
  state/drain; every refusal code group exercised; one-time pairing/offline unlink/revocation; replay
  dedupe + per-capability rate limits through a pure ledger (caller ledger unchanged); request expiry
  bound; readiness requirement; diagnostics exempt from step-up only.
* **Thresholds:** full battery ladder; AC suspends battery but not thermal; thermal temperature/pressure
  triggers; strongest wins; custom thresholds validated; no facts ⇒ untested.
* **Watchdog:** bounded reconnect + backoff + window rollover; stalled-boot restart needs checkpoint +
  power and is bounded; safe resume needs checkpoint + reconciliation; login/sleep/off wait; stop/revoke.
* **Transfer:** portable/eligible/authorized/same-account/ready only; readiness must be proven; newer
  fencing epoch; uncertain effects block; applied effects skipped; non-idempotent kinds need
  idempotency keys; already-applied-on-target skipped; stop/revocation respected.
* **Matrix:** 70 untested rows with null timings; hardware evidence upgrades only its own model+arch
  row; Apple Silicon never fills Intel; synthetic never promotes; failed hardware unsupported.

---

## 4. Verification (targeted, keychain-free)

```bash
node --test packages/shall-product/test/powerRecovery.test.js
# tests 37 | pass 37 | fail 0 | cancelled 0 | skipped 0 | todo 0

node scripts/secret-scan.mjs
# secret scan passed: 2224 tracked text files, 0 findings (current tree only)
```

**Not run:** full `npm test`, any workspace-wide `npm test`, and any Keychain / SecureStore / credential
test — forbidden by the task's critical keychain stop. Only the one new keychain-free test file above
(imports `node:test`, `node:assert/strict`, `node:fs`, `node:url` only) and the read-only tracked-tree
secret scan were executed. No test touched a real device, power state, network, account, relay or
browser.

---

## 5. Limits (honest gaps — not claimed as delivered)

* **Not wired:** no route, UI (`My Devices → Device Power & Recovery`), scheduler, runtime, persistence,
  app.js/v3-client/help/restore/auth changes, no `index.js` export. The model is importable directly.
* **No live probes and no live actions:** every fact/observation/clock is injected. No real hardware,
  power, relay, battery, network or account state was observed or changed. `evaluatePowerCommand`
  returns a grant object only; nothing executes it.
* **No real hardware evidence:** all 70 matrix rows and every model are `untested` until separate
  explicit-permission hardware evidence exists; synthetic fixtures/test passes never promote hardware
  or claim a successful real power action.
* **No bilingual help articles/contextual `?` UI (PWR-10)**: only embedded bilingual check/capability
  labels and help ids are supplied; no help content was added.
* **No account/pairing implementation**: account isolation, one-time pairing, scopes, offline
  unlink/revocation are **inputs** (inherited shape) consumed by the gate; the auth/device registry code
  was not modified.
* **Not a scheduler/executor:** record the returned audit/ledger via the caller; the model itself
  persists nothing (the pure ledger is returned as new data).
* Real-world thresholds/wake timings, relay availability and per-model behaviour remain pending real
  evidence (PWR-08/PWR-09); the Intel x86_64 startup behaviour has no evidence here.
* No merge / rebase / push performed. Lead remains the integrator.

---

## 6. Evidence labels

* **BUILT:** `packages/shall-product/src/powerRecovery.js` (new).
* **FIXTURE_TESTED:** 37/37 targeted tests pass; `node scripts/secret-scan.mjs` passes (0 findings).
* **NOT WIRED / NOT MERGED:** no runtime/UI/help/auth/account wiring; no merge or push.
* **LIMITED:** synthetic-only, injected facts/evidence, no real hardware/power/relay action or evidence.

---

## 7. Addendum — SW-626 fixes for the SW-623 findings (PWR-01/03/05/06/09)

> **Status:** **FIXED · FIXTURE_TESTED (keychain-free)** — W623-F1..F7 fixed in the pure model
> only; still **NOT WIRED**. Base `9e98e82c`. Full details in
> `docs/implementation/workstreams/v10-pwr-model-findings-fixes.md`.

The seven findings in `v10-pwr-model-independent-validation.md` are resolved without changing the
public report shapes:

* **W623-F1 — evidence must be model-bound.** `assessModelSupport` now requires a non-empty
  `evidence.modelId` equal to the selected catalog model (`evidence_model_missing` /
  `evidence_model_mismatch`); architecture/platform/modelIdentifier/build checks still apply.
  Unbound arm64 evidence no longer supports both M5 Pro and Mac mini, and unbound arm64/x86_64
  evidence never makes any model `supported`/`ready`.
* **W623-F2 — state reuses the relay verdict.** `derivePowerState.relayHealthy` is now
  `relayReport.status === 'supported'` from `evaluateRelay`, so `trusted` / `independent` /
  `alwaysOn` / `available` and every public-port alias (`publicPortsExposed`, `publicPort`,
  `portForwarding`, non-empty `publicPorts`) gate state and `relayAvailable`; an untrusted or
  public relay is `unreachable` with `relayAvailable:false`.
* **W623-F3 — target scopes are explicit.** `evaluateWorkloadTransfer` refuses with
  `target_scope_missing` unless `target.scopes` is an array containing
  `workspace.power.transfer`; omitted / `null` / non-array scopes fail closed like an empty list.
* **W623-F4 — one effect id queues at most once.** Identical duplicate effects are de-duplicated
  (`effectsDeduplicated`, reason `duplicate_effect_id`); duplicates that disagree on kind, status
  or idempotency key are refused with `duplicate_effect_id_conflict`; `duplicateGuard.dedupeById`
  and `duplicateGuard.conflictingDuplicateIdsRefused` are `true`.
* **W623-F5 — freshness needs an injected clock and heartbeat.** `evaluateRelay` without a valid
  `now` is `untested` + `relay_clock_missing` (never `supported`); a missing heartbeat is
  `untested` + `relay_heartbeat_missing`; a stale/future/invalid heartbeat is `untested` +
  `relay_heartbeat_stale`; `heartbeatFresh` is reported. Readiness without an injected clock is
  `verdict:'untested'`, `asOf:null`, with restriction `clock_not_injected`.
* **W623-F6 — `ready` requires all mandatory checks.** The verdict is `ready` only when all 12
  readiness checks (battery, AC, thermal/resource, network, wake, lid, login/FileVault, relay,
  architecture, OS/security, agents, tools) are `supported`/fresh **and** all 9 capability rows
  are `supported`; otherwise `limited`/`untested`. Restriction
  `readiness_checks_not_all_supported` is added when a check is not supported.
* **W623-F7 — failed matching hardware evidence is sticky.** Any failed matching hardware test
  makes the model `unsupported` (readiness) and the row `unsupported` with null timings (matrix),
  regardless of pass order; a later pass can never re-promote it. Rejected (non-matching)
  evidence never taints.

Tests: `packages/shall-product/test/powerRecovery.test.js` (37), the independent audit file
`packages/shall-product/test/v10-pwr-model-independent-validation.test.js` (33; the seven finding
tests now assert the fixed contract) and the new
`packages/shall-product/test/v10-pwr-model-findings-regression.test.js` (7) — **77/77 pass**,
targeted keychain-free only.
