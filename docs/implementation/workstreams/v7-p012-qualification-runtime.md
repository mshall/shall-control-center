# V7.1 P0-12 — durable owner-controlled qualification runtime

**Status:** BUILT · FIXTURE_TESTED (temp SQLite, fake `v7Now` clock, loopback IdP owner, deterministic host/backup fixtures) — **NOT MERGED · NOT RUN FOR REAL**.
**Branch:** `swarm/v7-p012-qualification-runtime` · **Base:** `f2ba1a5` · **Task:** `v71-p0-12` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-276-qualification-runtime` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive:** P0-12 (real wall-time autonomy qualification) + P0-07 readiness surface rows in `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md`; prerequisite handoffs `v7-p012-qualification-runner.md` (pure core, w275) and `v7-p007-readiness-runtime.md` (readiness snapshot, w274).

> **Evidence label:** BUILT · FIXTURE_TESTED · **NOT MERGED**. **0 real qualification days exist.** No real 30m/2h/8h/24h/7d/14d window was run by this slice; all tests inject a fake clock and the 14d test is a fixture, not elapsed-time evidence. Default state is honest: `qualificationDays: 0`, `currentStatus: 'not_started'`.

## 1. Files (scoped only)

| File | Change |
|---|---|
| `apps/local-runtime/src/qualificationRuntime.js` | **NEW** — durable runtime around the merged pure `packages/shall-product/src/qualificationRunner.js`: synthetic-scope guard, effective-readyness-flag validation, sealed `workforce_settings` state, real-clock transitions, owner views. |
| `apps/local-runtime/src/app.js` | Owner-only `/api/v1/v7/qualification/*` routes; live effective-flag derivation; opt-in auto-tick inside the **existing** `runScheduleTick` closure; `v7Qualification` returned from `createApp`. |
| `apps/local-runtime/test/v7-p012-qualification-runtime.test.js` | **NEW** — 9 fixture tests (temp SQLite with all migrations, fake clock, loopback IdP owner/non-owner, deterministic host/backup fixtures, timer flag). |
| `docs/implementation/workstreams/v7-p012-qualification-runtime.md` | This handoff. |

No edit to the pure core, readiness runtime/UI, `v3-client.js`, `v3-style.css`, migrations, package indexes, dependencies/lockfile or other tests. **No migration**: state lives in the existing `workforce_settings` KV row `v7.qualification.state.v1`.

## 2. Persistence and tamper evidence

One row: `workforce_settings[key = 'v7.qualification.state.v1']`. Runtime envelope schema `shall.v7QualificationRuntime.state.v1`, version 1:

```jsonc
{ "schema": "shall.v7QualificationRuntime.state.v1", "version": 1,
  "plans": [ { "runId": "…", "createdAt": "…", "createdAtMs": 0, "updatedAt": "…", "updatedAtMs": 0,
               "snapshot": { /* pure shall.qualificationRunner.run.v1, itself SHA-256 sealed */ } } ],
  "activeRunId": "…", "createdAt": "…", "createdAtMs": 0, "updatedAt": "…", "updatedAtMs": 0,
  "integrity": { "algorithm": "sha256", "digest": "…" } }
```

- **Two seals**: the outer runtime envelope is SHA-256 sealed over canonical JSON; every stored pure snapshot carries its own pure `integrity` seal and is verified with `verifyQualificationSnapshot` on every read. Editing a snapshot and/or re-sealing only the outer envelope is rejected (`details.reason: 'snapshot_integrity'`); editing the row without re-sealing is rejected (`state_integrity`); a parse/schema/plan mismatch also rejects.
- **Fail closed**: any corruption or unreadable state source returns **503** `qualification_runtime/state_corrupt` for status/plans/summary/mutations. The row is never auto-reset, overwritten or repaired. After restoring the original bytes the exact prior state (revision, 4m elapsed) is served again. A persist write error returns 503 `qualification_runtime/persist_failed`; because the mutation is applied to a cloned state first and only saved once, nothing is changed.
- **Restart**: the runtime reads from SQLite on every operation (no in-memory authority cache). A rebuild `createApp` on the same DB restores the exact sealed snapshot (no duplicate checkpoints, same revision). It does not auto-tick: the next observation is a real tick (manual or opt-in timer) and any silence over `maxObservationGapMs` becomes a pure `observation_gap`.
- **Not a secret boundary**: SHA-256 is unkeyed/tamper-evident only. A local actor who can rewrite SQLite and recompute every digest can forge a consistent snapshot; snapshots are not encrypted. Single process / single SQLite writer, no cross-process lock.

## 3. API — all owner-only under `/api/v1/v7/qualification/*`

The existing central v7 auth gate enforces owner-only (tested via loopback IdP): signed-out **401** `auth/not-signed-in`, signed-in non-owner **403** `authz/route-not-wired`, owner **200**. Legacy auth-unconfigured mode keeps bootstrap-owner behaviour like the other v7 routes. No route accepts `ownerId`/`actor` as authority: the owner/actor/operator is derived server-side from the request (`ownerIdForRequest(c)`); no route accepts an `at` timestamp.

| Route | Purpose / notable body |
|---|---|
| `GET .../status` | Health, schema, `tickEnabled`, `currentStatus` (`not_started` when no plan), `counts`, plan list, active plan, `qualificationDays` + accounting, `effectiveFlags`, `buildIdHint`. 503 on corrupt. |
| `GET .../windows` | The six fixed pure windows (+checkpoint schedules/conditions), ten cases, pure policy defaults. Static, no state read. |
| `GET .../plans` | Plan summaries + `qualificationDays` accounting. |
| `GET .../plans/:runId` | `{ plan, snapshot, summary, startReadiness }` (sealed snapshot + morning summary; startReadiness only for `not_started`). |
| `GET .../summary?runId=…` | `{ runId, plan, summary, startReadiness }` from `buildQualificationMorningSummary`; default = active/single plan. |
| `POST .../plans` | Create a not-started plan. Requires `windowId`, `buildId`, `flags`, synthetic `scope`; readiness snapshot is captured **server-side now** with `v7Readiness.check` (auth context = this owner request). 201 returns plan view. |
| `POST .../start` | `{ runId, explicit: true, note? }`. Refreshes the not-started snapshot with the current readiness snapshot + live effective flags, then pure `startQualification`. Any failed precondition (incl. missing `explicit`) is **409** `start-blocked` with `blockers[]` + `details.blockers`; state is unchanged. |
| `POST .../tick` | `{ runId, note?, buildId? }`. Real-clock observation (`v7NowFn`). Compares live effective flags; optional stated build. Material change invalidates (409 later because terminal). |
| `POST .../pause` | `{ runId, reason?, note? }` pure manual pause (409 unless running/checkpoint_due). |
| `POST .../resume` | `{ runId, note? }` pure manual resume from paused **or** interrupted (this is also the manual wake after an observation gap). |
| `POST .../observe` | `{ runId, checkpointId, note?, evidence? }` pure checkpoint validation: 409 `checkpoint-not-due`, `checkpoint-already-observed`, `run-paused`; late observation is recorded `late:true`. |
| `POST .../outcomes` | `{ runId, caseId, outcome, evidence?, note? }` pure outcome validation (ten cases; `safeguards_held` stays unfinished). |
| `POST .../incidents` / `POST .../incidents/resolve` | `{ runId, type, severity?, detail?, caseId?, id? }` / `{ runId, id, resolution? }`. |
| `POST .../defects` / `POST .../defects/resolve` | `{ runId, title, severity?, caseId?, detail?, id? }` / `{ runId, id, resolution? }`. |
| `POST .../daily-log` | `{ runId, note }` pure daily log (strictly increasing times, snapshot accounting); operator = owner. |

Error payloads: `{ error, code, details?, blockers? }`. Pure `QualificationError` codes are preserved and mapped: validation errors 400; order/state/checkpoint/timestamp/start errors 409; `snapshot-tampered` 503. Mutation responses are the same plan view `{ schema, plan, snapshot, summary, startReadiness }` so the owner sees status + accounting.

### Create-plan validation (fail closed)

- **Scope**: object with `synthetic: true` **and** `disposable: true`, a non-empty target (`workspaceId`/`projects`/`label`/…); any `realCustomerData`/`customerData`/`productionData`/`liveCustomerData` true marker is rejected (400 `qualification_runtime/scope_not_synthetic`). This is an explicit acknowledgement gate, not a technical proof about the data.
- **Flags**: non-empty record of booleans (or readiness `{value}` entries), **must equal** the effective protection flags of the server-captured readiness snapshot (`qualification_runtime/flags_mismatch` 409 with expected/received). The runtime never lets the caller supply its own "ready" snapshot.
- **Window/build**: valid pure window id/name; non-empty buildId; optional `runId` matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$` and unique (409 `plan_exists`); otherwise the pure default is generated and suffixed on collision.
- **Policy**: pure defaults (5m maxObservationGapMs, 15m checkpointGraceMs, 5m maxReadinessAgeMs) are sealed into the snapshot. HTTP clients cannot change policy. A createApp-only `v7QualificationPolicy` option (not env/HTTP) is used only by tests/embedders to set a different cadence honestly.

## 4. Real-clock + live effective flags (how material changes are caught)

- All transitions use `v7NowFn` (createApp `v7Now` test seam; production `Date.now`). The `at` field in a request body is ignored. On start/tick the pure `advanceDraft` accumulates exclusive buckets; the existing pure clock-rollback guard rejects a backward clock (409 on manual routes).
- **Live effective flags** are derived from `v7ReadinessFlags()` on every start/tick (and in `/status`), so an effective flag change (e.g. owner-persisted egress state flips `SHALL_V7_EGRESS_ENFORCEMENT`) makes the next tick's pure flags comparison differ → `invalidated` with `reasons: ['protection_flags_changed']`. A manual tick refuses fail-closed 503 `qualification_runtime/flags_unavailable` if the effective flags cannot be derived.
- **Build id**: there is no invented build identity. Current build is what the owner states on `POST .../tick` (`buildId`) or the createApp option / `SHALL_V7_QUALIFICATION_BUILD_ID` env (`v7QualificationBuildId`); if neither is set, no build comparison is made. A different stated build at tick invalidates (`build_id_changed`). Build comparison is owner-attested, not read from an OS/bundle identity (none exists here).
- **Gap detection**: each tick is a real-clock observation. Silence over the snapshot's `maxObservationGapMs` (default 5m) is recorded by the pure core as `observation_gap`: whole gap → `sleepGapMs`/`sleepGaps[]`, status `interrupted`, checkpoints due/missed (15m grace), never active time. `resume` + late `observe` are manual. A paused run's time is the paused bucket (a long tick while paused is not a gap).
- **No dedicated host sleep/wake bridge is wired.** The pure `reportHostSleep`/`reportHostWake` functions remain unwired because there is no trustworthy host sleep notification here. A host that slept while the OS clock advanced is detected by the next tick's elapsed-time gap; a host sleep that freezes the clock (no elapsed time observed) is **not detectable** by this design. No external attestation / trusted hardware clock.
- **Restarts**: the runtime never auto-ticks on boot. The opt-in timer's existing schedule tick handles an active plan. A short restart silence shorter than `maxObservationGapMs` is not distinguishable from normal operation and counts as active by the pure policy; a longer silence becomes an observation gap at the next tick. This is a documented policy limit, not an invented observation.

## 5. Auto-tick flag — existing timer only

- **Default OFF**: `SHALL_V7_QUALIFICATION_TICK === '1'` or createApp option `v7QualificationTick: true`. The flag is reported as `status.tickEnabled`.
- No new timer is added. When ON, the existing `runScheduleTick` closure (started only when `autoStartScheduler` is true, on the existing `scheduleTickMs` interval; minimum 1000ms) calls `v7Qualification.tickActive({ effectiveFlags, buildId? })` at the end of its normal tick. It ticks **only** plans with pure status `running` or `checkpoint_due`; it never starts, resumes, observes a checkpoint or fabricates elapsed time. A gap > policy still turns into `interrupted` — the timer never auto-resumes.
- Test proves default OFF (an existing restart schedule tick does not advance an active plan) and opt-in ON (the immediate startup schedule tick with 6m fake-clock silence records a 6m observation gap and status interrupted; active stays 4m). The timer's interval is the existing `scheduleTickTimer` only.
- Other options: `v7QualificationPolicy` (createApp-only test/embed policy override, no env/HTTP), `v7QualificationBuildId` / `SHALL_V7_QUALIFICATION_BUILD_ID` (optional current build hint).

## 6. Honest accounting

- `GET .../status.qualificationDays` = sum of `durationMs` of **completed** runs only / 86,400,000; `completedRuns` + `completedWindowMs` shown. No plan default: `0`; an in-flight run adds nothing; failed/invalidated/interrupted/partial runs add nothing. A completed 30m fixture window is 0.020833… qualification days — never rounded to a claimed day.
- `summary.complete` is true only when the pure snapshot status is `completed` (wall **and** active ≥ duration and all required checkpoints observed). Outcomes/incidents/defects never complete a window. `safeguards_held` stays in `outcomes.unfinished` and `fullyVerified` false until separately verified by the owner.
- No real days, outcomes, incidents, defects, daily logs, backups or readiness values are seeded by the runtime. Tests seed synthetic backup/recovery rows only inside their temp DB. No `new Date()`-based default elapsed; no time is derived from counts.
- **0 real qualification days remain the truthful status.** Passing the 14d fixture test does not mean a 14-day window ran.

## 7. Tests (9, `node --test apps/local-runtime/test/v7-p012-qualification-runtime.test.js`)

1. **Pure guards + default**: synthetic/disposable scope guard + real-data rejection label; flag normalisation/effective extraction; fresh createApp status `not_started`, `qualificationDays:0`, `statePresent:false`, `tickEnabled:false`, zero state rows; windows = 6 / cases = 10 / defaults 5m+15m.
2. **Create validation + blocked start**: bad scope 400, flags mismatch 409, missing build 400, bad window 400, duplicate 409, default runId de-dupe; server-captured not-ready readiness (auth unconfigured identity Blocked); start without `explicit` 409 + blockers, explicit still 409 on not-ready readiness, still `not_started` + zero elapsed; missing plan 404; summary zero.
3. **Owner-only via loopback IdP**: signed-out GET/POST 401; non-owner GET/POST 403 `authz/route-not-wired`; owner 200; non-owner created nothing; owner reaches validation (scope 400); no session cookie echoed.
4. **30m explicit start + real-clock ticks + no early completion**: readiness ready via loopback owner + flags/backups fixtures; missing explicit refused; explicit start sets `startedAtMs` = clock; too-early checkpoint 409 `checkpoint-not-due`; tick ignores a body `at` 10 days in future; wall/active = 4 real minutes; ten outcomes (9 verified + publish_gate `safeguards_held` → unfinished, then verified) never complete; incident/defect/daily-log record + resolve + re-resolve 409 + missing note 400; tick cadence every ≤5m; **29m59s with all ten verified is still running**; at 30m checkpoint due → observe → completed, elapsed wall=active=30m, accounting holds; status `qualificationDays = 30m/DAY < 1`; post-completion tick 409 `run-terminal`.
5. **14d not early**: test-only createApp policy lets daily ticks be observations; 14d plan/start; all ten verified at day 0; days 1..13 tick+observe; at day 13 `running`, complete false, outcomes.fullyVerified true, checkpoints 13/14, wall/active 13d, blockers `wall_time_remaining` + `checkpoints_outstanding`; day 14 tick → `checkpoint_due`, observe cp-14 → completed; day-14 status `qualificationDays:14`.
6. **Pause/resume + gap**: pause at 4m; 10m tick while paused stays paused (pausedMs 10m, no gap); resume at 14m is `checkpoint_due` (cp1 due); tick at 18m; 6m silence tick at 24m → `interrupted`, `observation_gap`, one sleepGap 6m, active remains 8m, accounting holds, checkpoints due 2; manual resume; late cp1 (lateBy 14m) + cp2 (lateBy 4m) recorded; active time only accumulates again; completes at wall 46m with active 30m, paused 10m, sleep 6m, interrupted 0, accounting holds.
7. **Restart + tamper/fault fail-closed**: start + 4m tick; close DB + recreate createApp same file → same revision/wall/4m, checkpoints 3, no auto-tick; tamper outer row → 503 `state_integrity`, tick 503, row not reset; mutate snapshot activeMs and re-seal outer envelope (outer verifies) → 503 `snapshot_integrity`; restore original bytes → exact revision recovers; next tick after 6m outage → observation gap, active 4m, wall 10m, accounting holds; rename `workforce_settings` table → 503 `state_unreadable` and recover after rename back.
8. **Material change**: build B stated at tick → `invalidated`, reasons `build_id_changed`, terminal tick 409; new plan; persist existing egress policy (owner route) flips live effective `SHALL_V7_EGRESS_ENFORCEMENT` false→true → next tick `invalidated`, reasons `protection_flags_changed`.
9. **Auto-tick flag**: default OFF app (`tickEnabled false`); an existing schedule tick on restart with 6m fake time does not advance revision/wall (`autoStartScheduler:true`, existing timer); opt-in ON app: immediate startup schedule tick detects the 6m gap → interrupted, wall 10m, active 4m, sleep gap 6m; the one existing `scheduleTickTimer` exists.

Commands / results (this worktree, 2026-12-23):

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p012-qualification-runtime.test.js
# 9 tests · 9 pass · 0 fail

node --test apps/local-runtime/test/v7-p007-readiness-runtime.test.js apps/local-runtime/test/v7-controls-ui.test.js
# 20 tests · 20 pass (13 readiness runtime + 7 controls UI) — pinned four-route UI preserved

node --test apps/local-runtime/test/v66-schedules.test.js
# 12 tests · 12 pass — existing schedule tick unchanged

npm test
# 26 workspace blocks · tests 2629 · pass 2584 · fail 0 · skipped 45 · cancelled 0 · exit 0
npm run secret-scan
# secret scan passed: 1379 tracked text files, 0 findings (current tree only)
```

> The full suite has a known pre-existing behaviour that rewrites the unrelated
> `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; if it changed it is
> restored with `git checkout --` and is not part of this commit (same note as
> the w274/w275 handoffs). It was restored after this run and is not part of the
> commit.

## 8. Limits / explicitly NOT done

- **Not merged.** Lead owns integration, full-suite on the integration branch,
  register/timeline status, and any UI/client slice. **No v3-client UI**: this
  slice is API/runtime only (no new settings/qualification card). No new
  migration, no new dependency/lockfile, no package index export.
- **Zero real qualification days.** All nine tests use a fake `v7Now` clock and
  fixtures. The 14d test is a fixture with a createApp-only policy cadence; it is
  not evidence of a real 14-day window. No real provider/model/host/phone call.
- **Build identity is owner-attested** (`tick.buildId` or `v7QualificationBuildId`);
  absent means no build-change comparison. There is no automatic bundle/git SHA
  capture here.
- **Policy is fixed via createApp** (pure defaults 5m gap / 15m grace / 5m
  readiness age). HTTP clients cannot loosen it. `v7QualificationPolicy` is a
  createApp-only option; changing it requires restart and it is sealed in the
  plan snapshot.
- **Host sleep/wake bridge not wired**: only tick-silence gap detection. A host
  sleep with a frozen clock (no elapsed time) cannot be detected; a short restart
  under the gap threshold is indistinguishable from normal activity (pure policy).
  The pure `reportHostSleep`/`reportHostWake` stay unwired. Clock rollback is
  rejected by the pure core; the auto-tick catches and skips such a tick.
- **Default tick OFF**: absent `SHALL_V7_QUALIFICATION_TICK=1` / createApp
  option, a running plan only advances when the owner calls `tick` (manual
  heartbeat). With no calls, time simply remains unobserved; nothing becomes
  active or complete. When enabled, auto-tick uses only the existing schedule
  tick timer and only `running`/`checkpoint_due` plans — never auto-start or
  auto-resume.
- **Create plan captures the current readiness server-side** using the request's
  owner auth context. Start re-captures it (so a plan can wait for remedies) and
  updates its not-started flags to the live effective flags. There is no
  persisted readiness history; the snapshot captured at start is sealed in the
  plan.
- **Integrity is unkeyed SHA-256** (tamper-evident, not a secret/MAC); no
  encryption. Snapshot/event arrays grow with every tick (no retention/pruning).
  Single process/single SQLite writer only; no multi-tenant isolation.
- **Owner-only via the central v7 gate**; legacy auth-unconfigured mode keeps
  bootstrap-owner behaviour. The readiness snapshot's identity check is honest
  (unconfigured → Blocked → start refused by readiness); unattended windows
  require unattendedAllowed true (all mandatory protections + fresh backup /
  verified-restore evidence).
- **Scope acknowledgement is not proof** that data is synthetic; the runtime
  enforces the explicit labels and rejects real-data markers but cannot inspect
  the owner's workspace contents. No qualification UI/route exists in v3-client.
