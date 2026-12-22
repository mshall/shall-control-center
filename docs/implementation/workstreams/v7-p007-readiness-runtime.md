# V7.1 P0-07 — Execution Readiness runtime wiring + UI

**Status:** BUILT · FIXTURE_TESTED · LIVE_UI_VERIFIED (temp runtime, loopback IdP, deterministic host/backup fixtures; **not merged**)
**Branch:** `swarm/v7-p007-readiness-runtime` · **Base:** `02f0b5c` · **Task:** `v71-p0-07` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-274-readiness-runtime` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` row **P0-07**; `v7-p007-readiness.md` (pure evaluator), `v7-runtime-enforcement.md`, `v7-hardware-unload.md`, `v7-p004-spending-runtime.md`, `v7-p011-egress-runtime.md`; existing V7 Controls UI/settings tests (`v7-controls-ui.test.js`, `v7-controls-live-e2e.test.js`).

> **Evidence labels:** BUILT · FIXTURE_TESTED for the runtime/UI VM suite; LIVE_UI_VERIFIED only for the opt-in temp-runtime Chromium run whose host facts and backup rows are deterministic fixtures. No real host probe claim, no real restore claim, no real provider/paid call, no P0-12 wall-time qualification claim.

## 1. Files (scoped only)

| File | Change |
|---|---|
| `apps/local-runtime/src/readinessRuntime.js` | **NEW** — adapter around the merged pure `packages/shall-product/src/executionReadiness.js`: effective-config builder (values + provenance/timestamps), `createExecutionReadinessRuntime({ now, collect })` which calls `evaluateExecutionReadiness` / `recheckExecutionReadiness` / `executionReadinessNeedsRecheck` and wraps freshness, provenance and collection errors. No fs/env/network/random inside. |
| `apps/local-runtime/src/app.js` | Capture effective option/env provenance ONCE at createApp start; owner-only `GET /api/v1/v7/readiness` + `POST /api/v1/v7/readiness/recheck`; per-source collectors from REAL runtime state (see §3). |
| `apps/local-runtime/src/v3-client.js` | On-demand **Execution Readiness** section inside the existing V7 Controls card: summary KPIs, 12 check cards, effective value/source/provenance, evidence summary, remedy, freshness, active leases, backup evidence, recheck diff, collection errors; `Check readiness` / `Refresh readiness` / `Re-run checks`; fail-closed; no raw JSON. |
| `apps/local-runtime/src/v3-style.css` | Theme-token-only, responsive readiness CSS (2-up KPIs at ≤620px, 1-up at ≤380px, wrapping long evidence, 38px mobile buttons). |
| `apps/local-runtime/test/v7-p007-readiness-runtime.test.js` | **NEW** — 13 tests: pure adapter, real routes on temp SQLite/fixed clock, backup/recheck, enabled flags, unload armed/not armed, env provenance, leases, emergency stop/resume, loopback IdP owner-only, VM UI render/on-demand/recheck/fail-closed. |
| `apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js` | **NEW** opt-in Chromium E2E: two temp runtimes (default OFF; createApp-enabled flags + seeded backup evidence), real loopback IdP, owner UI desktop+mobile screenshots, non-owner 403 (GET+POST), signed-out 401. Default run skips. |
| `reports/evidence/v7-p007-readiness-live-e2e.json` | Live E2E evidence (`ok:true`, Chromium `161.0.8219.4`). |
| `reports/screenshots/v7-p007-readiness-{default-off,enabled-createapp-options}-{desktop,mobile}.png` | 4 screenshots from the live E2E. |
| `docs/implementation/workstreams/v7-p007-readiness-runtime.md` | This handoff. |

No edits to the pure evaluator, `v7Runtime.js`, `spendingRuntime.js`, `egressRuntime.js`, package indexes, migrations, dependency/lockfile, settings registry or existing tests. No new migration.

## 2. API (owner-only, additive)

The central auth gate already enforces owner-only for `/api/v1/v7/*`: signed-out **401** `auth/not-signed-in`, signed-in non-owner **403** `authz/route-not-wired`, owner **200**. In legacy auth-unconfigured mode bootstrap-owner behaviour is kept (as for the other V7 routes); identity then reports honestly **Blocked `identity_not_configured`**.

### `GET /api/v1/v7/readiness[?promptId=…|?projectId=…]`

Fresh read every call (no cached snapshot served as current). Body:

```jsonc
{ "readiness": {
  "schema": "shall.executionReadiness.snapshot.v1", ...all pure evaluator fields...,
  "viewSchema": "shall.v7ExecutionReadiness.view.v1",
  "adapterSchema": "shall.v7ExecutionReadiness.runtime.v1",
  "needsRecheck": false,                 // executionReadinessNeedsRecheck(snapshot, now)
  "recheck": null,                       // only on POST recheck (or null on first evaluation)
  "checkNumber": 1,
  "provenance": [ { "id": "SHALL_V7_HARDWARE_ENFORCEMENT", "effectiveValue": false, "source": "runtime",
                    "detail": "…", "envVar": "…", "option": "…", "flagValue": false, "note": null,
                    "observedAt": "…", "capturedAt": "…" } ],
  "sources": [ { "id": "host", "basis": "…", "observedAt": "…" } ],
  "collectionErrors": []
} }
```

The 12 pure checks (`checks[]`) and overall `supervisedReady` / `unattendedAllowed` / `unattendedReasonCode` / `overall` / `statusByFlag` / `activeLeases` / `backups` / `policy` / `inputs` are passed through unchanged from `evaluateExecutionReadiness`.

### `POST /api/v1/v7/readiness/recheck`

Re-collects the same evidence with the same clock, calls `recheckExecutionReadiness(previous, { now, effectiveConfig, observations })` and returns the new snapshot **plus `recheck`** (`changed`, `unchanged`, `invalidated`, `previousUnattendedAllowed`, `becameUnattendedAllowed`, `lostUnattendedAllowed`, previous/became/lost supervised). First call (no previous snapshot) is a normal evaluation with `recheck:null`. Same owner gate as GET.

## 3. Effective configuration (observed, never hardcoded)

Captured **once at createApp boot**, after the destructured option defaults were evaluated, using `arguments[0]` to distinguish a supplied option from an env default:

| Readiness flag | Runtime input | Effective rule |
|---|---|---|
| `SHALL_V7_HARDWARE_ENFORCEMENT` | `v7HardwareEnforcement` (`SHALL_V7_HARDWARE_ENFORCEMENT`) | actual option value given to `createV7Runtime` |
| `SHALL_V7_BUDGET_ENFORCEMENT` | `v7BudgetEnforcement` **OR** `v7UnifiedSpending` (`SHALL_V7_UNIFIED_SPENDING`) | `app.js` turns the legacy gate OFF when unified spending is ON; readiness reports the actual combined protection (`unifiedOn || legacyOn`) and provenance names the unified option/env (`flagValue` still records the legacy flag) |
| `SHALL_V7_WATCHDOG_ADMISSION_BLOCK` | `v7WatchdogAdmissionBlock` | actual option value |
| `SHALL_NIGHT_SHIFT_EXECUTOR` | `autoRunNightShift` | actual option value |
| `SHALL_V7_HARDWARE_UNLOAD` | `v7HardwareUnload` + `v7Runtime.hardwareUnloadStatus()` | **armed** only (`enabled && typeof unloadModel === 'function'`); requested-but-not-armed is `Disabled` with provenance note `flag on but no armed unload runtime — effective value false` |
| `SHALL_V7_EGRESS_ENFORCEMENT` | `v7EgressEnforcement` + `v7Egress.status().enabled` | actual enforcement state = flag OR owner-persisted egress state (corrupt state fails ON); provenance source `runtime` for persisted-state-only activation |

- Source values are trusted evaluator sources: `createApp` (option supplied), `env` (env var was the default), `runtime` (effective runtime default false / persisted egress state). Never `code-default` truthy.
- `inputs.effectiveConfig.values[id] = { value, source, observedAt }` with `observedAt` = the readiness read time and `capturedAt` = createApp boot time in `provenance[]`.
- Required list is the pure evaluator default (9 required; Night Shift, unload and egress optional). Egress remains optional by the pure core default, as documented in `v7-p007-readiness.md` §2.2; a caller that remote-egresses must add it to `policy.requiredForUnattended`.
- Default OFF flags are **Disabled** (trusted effective false), not Unknown. Unknown is reserved for missing/untrusted/stale evidence.

## 4. Observations from real runtime state

| Check | Source (what is read) |
|---|---|
| `hostPressure` | `v7Runtime.evaluateHardware()` (the same live report as `GET /api/v1/v7/hardware`) mapped by the pure `hostObservationFromHardwareReport(report, { observedAt: nowIso })`. Missing/failsafe/incomplete telemetry stays Unknown/Blocked. |
| `identity` | Gate-verified owner session (`c.get('authContext')` / `authSession`) + `authConfigured`, mapped by pure `identityObservationFromAuthStatus`; ownerBound = `authIsInstanceOwner`, sessionValid, earliest of idle/absolute session expiry. Auth-unconfigured legacy runtime → Blocked `identity_not_configured` (never claimed signed-in). |
| `leases` | `computeNetwork.listLeases({ status: 'active' })` + running `prompt_runs` rows with `lease_owner`/`lease_expires_at` + outstanding legacy v7 budget reservations (`v7Runtime.budget.outstanding()`) + unified-spending outstanding calls (`v7Spending.status().outstandingCalls`) when enabled. Active entries appear in `activeLeases`. `contention` = scheduler concurrency reached while queued/waiting prompt work exists. Expired active lease → Blocked `lease_expired`. Any unreadable lease source → `observable:false` (Unknown). |
| `permissions` | Effective mode for the next execution: the server's default for new prompts is `auto` (policy-bounded) — per-prompt overrides are not silently generalised. Passing `?promptId=` reads that run's real `permission_mode` and its project grants; `?projectId=` scopes the default to a project's active grants. `full_admin` requires active grants (evaluator re-checks expiry/revocation). |
| `stopPath` | The real `EmergencyControlService.listStops({ context, limit:500 })` for the owner context: any active stop ⇒ `dispatchFrozen/engaged` ⇒ Blocked `stop_freeze_engaged`; pending in-flight acknowledgements ⇒ Degraded, never a confirmed stop. In auth-unconfigured legacy mode a short-lived DB-derived context is minted and revoked in `finally` (same pattern as the emergency routes). Service/list failure → no observation (Unknown). |
| `backup` | `backups` table: latest completed backup `ts` for `lastBackupAt`, latest row status for `lastBackupStatus`; `recovery_tests`: newest completed row whose `result_json` has a boolean `ok` and is **not** `synthetic:true`. `ok:true` → `lastVerifiedRestoreAt` + `verifiedRestoreOk:true`; `ok:false` → `verifiedRestoreOk:false` (Blocked). Absent/invalid evidence stays null → `restore_never_verified` Degraded + remedy (the pure evaluator's semantics), never a made-up timestamp. |

Every source is wrapped: a throw/missing snapshot is simply not passed, so the pure evaluator marks the check Unknown/Blocked and the payload's `collectionErrors[]` names the source/code. No source can fall through to Enabled.

`now` for evaluation is the same `v7Now` seam used by the v7 runtime (`Date.now()` production).

## 5. UI (inside the existing V7 Controls card)

- Additive section **Execution Readiness** (`data-v7-section="readiness"`) after the toolbar, before Runtime overview. Still inside `#v3-settings-v7-controls` / `#v3-settings-v7-body`, owner-only note unchanged.
- **On demand** — `Check readiness` (GET) / `Refresh readiness` (GET) / `Re-run checks` (POST recheck). It deliberately does **not** add a fifth request to the pinned four-route load/poll (existing V7 Controls tests assert exactly four GETs). State: `settingsV7Ui.readiness`, `readinessLoading`, `readinessError`, `readinessLoadedAt`.
- Renders: Unattended Allowed/Not allowed + evaluator reason; Supervised Ready/Not ready; overall status + Enabled/Disabled/Degraded/Unknown/Blocked counts; evidence-valid-until + evaluated timestamp + recheck recommendation; all 12 check cards (`data-v7-readiness-check` / `data-v7-readiness-status`) with label, status badge, Required/Optional, Effective value + source + provenance detail, evidence summary, reason, remedy, freshness/age/stale; active leases/reservations list; backup evidence (last backup / last verified restore); recheck diff; collection errors; readable "Evidence basis" disclosure (no JSON).
- Fail-closed: any 401/403/404/503/unexpected payload clears the previous snapshot, stores `readinessError` and renders an error box with no checks; non-owner (`state.auth.phase='signed_in'`, `user.isInstanceOwner=false`) sends no readiness request at all. Main V7 Refresh keeps its four routes and does not clear an already-loaded readiness view.
- Mobile: token-only CSS, `minmax(0,1fr)`/2-up phone KPIs, 38px buttons, `overflow-wrap:anywhere`; live E2E asserts zero horizontal overflow at 390×844.

## 6. Tests / evidence

```bash
node --test apps/local-runtime/test/v7-p007-readiness-runtime.test.js
# 13 tests · 13 pass · 0 fail (node v24.15.0)

SHALL_V7_P007_READINESS_UI_E2E=1 \
SHALL_V7_P007_READINESS_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V7_P007_READINESS_UI_E2E_EVIDENCE=reports/evidence/v7-p007-readiness-live-e2e.json \
node --test --test-reporter=spec apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js
# 1 test · 1 pass (Chromium 161.0.8219.4; default skipped without the env flag)
```

New test coverage (`v7-p007-readiness-runtime.test.js`, 13):
1. `buildReadinessEffectiveConfig` provenance/timestamps, non-flag/non-boolean skipped (→ Unknown), zone-qualified clock parsing;
2. adapter `evaluate → recheck diff → stale invalidation` via pure evaluator;
3. default createApp: six flags Disabled with runtime provenance/timestamps, host Enabled from the real hardware report, backup Degraded + remedy with null lastVerifiedRestoreAt, identity Blocked (auth unconfigured), leases/permissions/stopPath Enabled, unattended false, needsRecheck false, recheck POST shape;
4. recheck after seeding `backups`+`recovery_tests`: backup Degraded→Enabled diff; synthetic recovery ignored; failed restore Blocked; stale backup Degraded;
5. createApp options all six true (with unload runtime): flags Enabled/source createApp, budget provenance names unified spending while legacy `enforcementStatus().enabled.budget === false`, still not unattended (no fabricated ready);
6. requested-but-unarmed unload: Disabled + truthful provenance note;
7. env-enabled flag: source env + exact detail;
8. real running prompt lease shown in activeLeases; expired lease Blocked;
9. real EmergencyControlService stop → stopPath Blocked; resume → Enabled;
10. loopback IdP: 401 signed-out (GET+POST), owner 200 with identity Enabled/ownerBound/sessionValid, non-owner 403 `authz/route-not-wired` GET+POST, no cookie echo;
11. UI static contracts (+ token-only CSS, mobile breakpoint);
12. UI on-demand: four pinned routes unchanged, Check→GET renders 12 checks/all five statuses/remedy/evidence/effective provenance/leases/backups/basis, Re-run→POST renders diff, main Refresh still four GETs;
13. UI fail-closed: 403/404/503/unexpected blanks readiness and shows error; recovery works; non-owner sends no request.

Live Chromium E2E (`v7-p007-readiness-live-e2e.test.js`, evidence `ok:true`, 4 screenshots):
- **default-off**: owner signed in via loopback IdP; UI Check readiness → Unattended `false`, 12 checks, six flags **Disabled**, host/identity/leases/permissions/stopPath Enabled, backup Degraded, remedied; no overflow desktop/mobile; Re-run returns diff; non-owner GET+POST 403, signed-out 401.
- **enabled-createapp-options**: `v7HardwareEnforcement`, `v7UnifiedSpending`, `v7WatchdogAdmissionBlock`, `autoRunNightShift`, `v7HardwareUnload` (+ injected `ollamaRuntime.unloadModel`), `v7EgressEnforcement` via createApp; fresh `backups` + `recovery_tests` seeded in the temp DB. UI shows all 12 checks Enabled, Unattended Allowed / Supervised Ready; same owner-only 401/403 proof.
- **Limits**: host facts are deterministic fixtures; backup/recovery_tests rows are seeded fixture evidence; headless Chromium only; not a real machine/provider/phone.

## 7. Verification (this worktree, Node v24.15.0)

- `node --test apps/local-runtime/test/v7-p007-readiness-runtime.test.js` → **13 tests · 13 pass · 0 fail**.
- `node --test apps/local-runtime/test/v7-controls-ui.test.js` → **7 pass** with the existing test file unchanged (pinned four-route load/poll contract intact).
- Live opt-in Chromium E2E → **1 test · 1 pass** (Chromium `161.0.8219.4`); evidence `reports/evidence/v7-p007-readiness-live-e2e.json` has `ok:true`; 4 screenshots written. Default run without `SHALL_V7_P007_READINESS_UI_E2E=1` is skipped.
- `npm test` (26 workspace blocks) → **tests 2590 · pass 2545 · fail 0 · cancelled 0 · skipped 45 · todo 0 · exit 0**.
- `npm run secret-scan` → `secret scan passed` after staging (see commit note; 0 findings).
- The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (pre-existing suite behaviour); it was restored with `git checkout --` and is not part of this change.

## 8. Limits / explicitly NOT done

- **Not merged.** Lead owns integration, full-suite on the integration branch and merge.
- **Readiness is a view, not enforcement.** The endpoint/UI never starts, stops, unloads, kills or changes scheduler state. `evaluateHardware()` persists the same hardware evaluation state as the existing `/v7/hardware` GET (pre-existing behaviour); `listLeases` expires elapsed compute leases as its existing service does. No new enforcement action is added.
- **Permissions global default = `auto`** (the runtime's default for new prompts, policy-bounded). It is not a global switch; per-prompt `manual`/`full_admin` overrides remain. Use `?promptId=` for a specific execution's real mode + grant.
- **Egress stays optional** per the pure evaluator default (`v7-p007-readiness.md` §2.2). Remote-capable unattended callers must add it to `policy.requiredForUnattended`; this slice does not silently change the pure policy.
- **Backup last-verified-restore** is read only from real completed `recovery_tests` rows with a boolean non-synthetic `ok`. No writer/runner for that evidence is added here; with no row the check remains Degraded `restore_never_verified` + remedy. That is the evaluator's designed behaviour (the task phrase "Unknown + remedy" is honoured as never fake; the pure core returns Degraded with null value for missing evidence).
- **Identity in auth-unconfigured legacy mode** is Blocked (`identity_not_configured`), so `supervisedReady` may be false on a default local runtime — fail-closed, not a claim the UI is broken. With a loopback-IdP owner session identity is Enabled.
- **Lease contention** is derived from scheduler concurrency + queued/waiting prompts; no aggregate capacity is invented for compute/spending stores. Active entries include prompt/compute leases and outstanding v7 budget/unified-spending reservations.
- **Effective config is captured at boot**: changing `process.env` after createApp does not change readiness (matches the already-frozen runtime options). A flag change requires a new runtime.
- **P0-12 not claimed**: no wall-time qualification, no elapsed-time persistence. `needsRecheck`/`recheck` only reflect the pure module's evidence-validity rules.
- **Snapshot history** is in-memory per app instance (one `previous` slot) — not persisted; restart ⇒ next recheck is a first evaluation (`recheck:null`). Single-process only.
- **No real host / provider / phone / restore** was used. Live E2E host/backup observations are deterministic fixtures; this is not production readiness or security certification.
