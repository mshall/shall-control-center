# V10 E4 — owner-only read-only owner-readiness diagnostics (w737 POWER-SLICE pivot)

**Status:** BUILT · FIXTURE_TESTED — owner-only GET route over synthetic temp
SQLite + loopback IdP; new focused tests 8/8, existing power/qualification
focused tests 71/71. **No UI, no v3-client, no power/device probe or action,
no qualification tick/defect/review, no migration, no persistence, no network,
no Keychain, no credentials, no push/PR/merge/fetch/gh.**
**Branch:** `swarm/power-recovery-slice` · **Base:** `5f00e8e0930f857bce2024661109710043b34f6c`
**Worktree:** `.worktrees/worker-737-power-slice` · **Tree:** `tree-5b69afa374319480`
· **Objective:** POWER-RECOVERY STEER · **Task:** POWER-SLICE (E4 pivot confirmed by lead)
**As of:** 2026-12-25 (Asia/Dubai), Node v24.15.0

## 1. Why the pivot — the existing power endpoint already covers the example

The first candidate was an owner-only read-only power-recovery
readiness/eligibility/blocker projection. It already exists:

| Existing owner-only surface | What it already answers |
|---|---|
| `GET /api/v1/v7/power-recovery/readiness` (`v7PowerRecoveryWiring.js`, wired in `app.js`) | readiness verdict; 12 checks; 9 capabilities with fixed reason/blocker codes; `powerState`; relay; 70-row per-model matrix; models; `states`; `limits` |
| `POST /api/v1/v7/power-recovery/readiness` | **not registered**; owner non-GET is rejected by the explicit `405` + `Allow: GET` handler (owner/non-owner gates run first) |
| wiring guards in tests | request query/header/body/params ignored; reader called with zero arguments; trusted server-injected `powerRecoveryInput` only (absent default = all untested); `actionsAvailable:false`, `probesPerformed:false`, `syntheticOnly:true`; no probes, no action, no scheduler, no persistence |

The route already returns the blocker reason codes on each check/capability, so
adding a second "readiness/eligibility/blocker diagnostics" power route would
be a duplicate. **No power route, pure model, test or UI was changed in this
slice.** `packages/shall-product/src/powerRecovery.js`,
`apps/local-runtime/src/v7PowerRecoveryWiring.js`, `apps/local-runtime/src/v3-client.js`
and every power/readiness test are byte-unchanged.

## 2. What was not exposed before (E4 owner readiness)

`GET /api/v1/v7/qualification/evidence` already returns the compact
`ownerReadiness.report` summary (verdict, counts, fixed blocker codes, missing
field list, qualification days, defect counts). What no owner route answered is
a focused, bounded **"why is this NO-GO and what is the next safe step for each
blocker?"** view: the summary returns fixed codes only, with no per-code
explanation or advisory, and it is nested inside the large five-core evidence
bundle.

This slice adds one owner-only read-only projection over that same already
verified evidence summary: for each fixed composer blocker code a fixed
catalogue `explanation` + `nextSafeStep` with `automaticAction: 'none'`, plus
exact counters and the missing-field list. It adds no facts, no verdict, no
input and no action; the verdict remains whatever the existing composer said.

## 3. Route contract

`GET /api/v1/v7/owner-readiness/diagnostics`

* **Auth** — the existing central auth gate runs first (no new auth path):
  signed-out → `401 auth/not-signed-in`; signed-in non-owner → `403 authz/route-not-wired`;
  instance owner → `200`. Only `app.get` is registered, so an owner
  `POST`/`PUT`/`PATCH`/`DELETE` reaches Hono's `404` (verified for all four).
* **No request-selected facts** — query accepts only a single optional
  `limit`; body, headers, params cannot choose owner, tenant, path, clock or
  facts. The only query use is `new URL(c.req.url).searchParams`.
* **Strict query** — `limit` must match `^[1-9]\d{0,2}$` and be an integer
  `1..50` (default `20`). Any unknown key, duplicated key or malformed value
  answers `400` with a fixed code/message; the raw value is not echoed.
  `cache-control: no-store` is set on every response.

| Fixed code | HTTP | Meaning |
|---|---:|---|
| `owner_readiness_diagnostics/invalid_query` | 400 | query may contain only a single optional limit parameter |
| `owner_readiness_diagnostics/invalid_limit` | 400 | limit must be an integer from 1 to 50 |
| `owner_readiness_diagnostics/unavailable` | 500 | invalid injected clock, unreadable evidence read or unexpected failure (generic; no raw error text) |

## 4. Source read (SELECT only; no request facts)

The route reuses the **existing** `createV7QualificationEvidenceReader({ db, now })`
from `v7QualificationWiring.js` — the same verified composition behind
`GET /api/v1/v7/qualification/evidence` — and projects only `ownerReadiness`.
That reader re-verifies the persisted v7.1 qualification state
(`workforce_settings['v7.qualification.state.v1']`, schema/version/digests via
the existing qualification runtime), then composes the `ownerReadinessReport`
summary from the persisted qualification days and defect severity/status.

* SELECT only. Nothing in this module calls `db.prepare()` directly, executes
  a write or DDL statement, creates a table, starts a qualification plan/tick,
  records or resolves a defect, runs a review/test/benchmark/build/sign, or
  repairs a corrupt state.
* No file, filesystem path, network, socket, child process, timer, randomness,
  Keychain, credential or environment read is imported or used.
* The existing reader also evaluates the other persisted qualification cores
  to build its evidence bundle (read-only). This route copies **only** the
  `ownerReadiness` summary; nothing else from the bundle is returned.
* A missing state → `state.status: 'not_run'`, `statusReasons: ['no_qualification_plans']`,
  verdict/report null. A corrupt state → fixed `qualification_state_unreadable`
  plus a short safe `corruptionReason` code (`state_parse`, `state_schema`,
  `state_integrity`, ...), `report: null`, no blockers; state is never repaired
  or rewritten and its raw content is never echoed.
* Only the injected runtime clock is used: `evaluatedAt` comes from the
  existing reader's `now()` (createApp `v7Now`); changing the clock changes
  `asOf`/`nowMs` without writing a row.

## 5. Projection shape (`shall.ownerReadinessDiagnostics.v1`)

Top level: `schema`, `version`, `route:{method:'GET',path}`, `readOnly:true`,
`advisoryOnly:true`, `actionsAvailable:false`, `automaticActions:[]`, `asOf`,
`nowMs`, `limits`, `state`, `verdict`, `report`, `blockerDiagnostics`,
`recommendedOwnerActions`, `limitations`.

* **state** — `wired`, `status` (`not_run|blocked|pass`), `statusReasons`
  (safe fixed codes), `verdict` (`NO-GO|LIMITED|GO|null`), `reportVerified`,
  `statePresent`, `planCount`, `qualificationDays`, `defectRecordCount`,
  `corruptionReason|null`, `stateKey`, `stateSchema`.
* **report** (null when absent/corrupt) — `reportId`, `asOf`, `verdict`,
  `status`, `reportVerified`, `blockerCount`, `blockerCodes` (full fixed-code
  list), `missingCount`, `missing` (safe field codes), `issueCount`,
  `limitationCount`, numeric `qualification` (`present`, `elapsedDays`,
  `requiredDays`, `met`) and numeric `defects` counts (severity/status, never a
  title, detail or resolution). The report digest is **not** copied.
* **blockerDiagnostics** — up to `limit` entries, in the composer's sorted
  `blockerCodes` order, each:
  `{ code, area, field|null, title, explanation, nextSafeStep, automaticAction:'none' }`.
  Every text is a fixed catalogue literal; no message from the composer/DB,
  no defect text, no run/build/owner id is copied.
* **recommendedOwnerActions** — de-duplicated `nextSafeStep` texts of the
  returned diagnostics: `{ code, area, text, automatic:false }`.
* **limits** — `limit` (1..50), `maxLimit:50`, exact `blockerCount`,
  `returnedBlockerCount`, `truncated`, `truncatedLists`
  (`['blockerDiagnostics']` when cut). Counters and the full code list stay
  exact while the diagnostic list is bounded.
* **limitations** — fixed list including: read-only persisted-state projection;
  fixed-code catalogue only; only qualification days + defect severity/status
  are persisted so the report stays NO-GO; not a pass verdict/qualification/
  approval/release GO; the existing qualification/evidence route stays the
  authoritative full surface; the existing power-recovery readiness route
  stays the separate authoritative power surface (no hardware/power probe or
  action here); no Kiorly access is authorized.

### Fixed blocker catalogue

`OWNER_READINESS_BLOCKER_CATALOG` (exported, frozen) covers every blocker /
missing code the composed report emits from the wired inputs:

| Area | Blocker codes |
|---|---|
| build | `missing:build` |
| provenance | `missing:provenance` |
| tests | `missing:tests` |
| help | `missing:help.coverage`, `missing:help.search` |
| performance | `missing:performance` |
| scope | `missing:scopeVerdicts`, `missing:scope:sandbox`, `missing:scope:general`, `scope_missing:sandbox`, `scope_missing:general` |
| owner decisions | `missing:nextDecisions`, `missing:safeActions`, `missing:prohibitedActions`, `missing:ownerActions` |
| rollback | `missing:rollback` |
| evidence | `missing:evidencePaths` |
| defects | `open_blocking_defects` |

An unknown safe blocker code keeps only the code and a generic fixed 'other'
advisory (no raw message); a code that fails the safe ASCII regex is dropped.
The only route to fill the missing facts named in the catalogue is an explicit
server-side producer (none exists for most of them); no request field can add
a fact, and nothing is executed here. The `open_blocking_defects` safe step
names the **existing** owner-only `POST /api/v1/v7/qualification/defects/resolve`
route; this endpoint never calls it.

## 6. Verification (local-only, synthetic)

* **New focused suite** — `node --test apps/local-runtime/test/v10-e4-owner-readiness-diagnostics.test.js`
  — **8 tests, 8 pass, 0 fail, 0 skipped**:
  1. pure projection over the real persisted qualification state: schema/flags,
     exact 17 blocker / 15 missing counts, catalogue coverage, fixed text,
     `automaticAction:'none'`, sentinel/digest absence, determinism, no input
     mutation, DB footprint unchanged;
  2. bounded limit: `limit=1` truncates with exact counters, query/limit parser
     strictness (unknown/duplicate/malformed all fixed codes);
  3. builder arg validation (TypeError/RangeError);
  4. honest absent / corrupt (`state_parse`, never repaired, raw state never
     echoed) / open high defect (`open_blocking_defects`, defect title/detail/
     id sentinels absent) states;
  5. unknown blocker code → safe fixed-code 'other' advisory (unsafe code dropped);
  6. real `createApp` + loopback IdP HTTP: signed-out 401, non-owner 403,
     owner non-GET 404 ×4, owner GET 200 + `no-store`, no-plan not_run,
     strict query 400 codes with no body, seeded plan NO-GO 17 blockers,
     determinism, unchanged DB/audit footprint, `limit=1`, injected clock
     moves `asOf`/`nowMs` without writes, open-defect blocker appears without
     title/detail echo, tampered state fails closed without repair;
  7. static safety scan of the module (no fs/env/child-process/network/timer/
     randomness, one `app.get`, no other method helper, no SQL write keyword,
     no `.run`/`.exec`, only injected clock default, reader-only access);
  8. app.js wiring guard: exactly 16374 lines, one import, one registration,
     one existing power registration untouched, no write owner-readiness route.
* **Existing power + qualification focused batch (unchanged, all pass)** — 7 files,
  **71 tests, 71 pass, 0 fail**:
  `v10-pwr-readonly-wiring` 12, `v10-pwr-readonly-http` 3,
  `v10-pwr-evidence-shape-regression` 4, `v7-p012-qualification-runtime` 9,
  `v7-p012-qualification-fixes` 5, `v10-qa01-qualification-evidence-wiring` 14,
  `packages/shall-product/test/ownerReadinessReport` 24.
* **More existing power/readiness/focused tests (unchanged, all pass)** — 5 files,
  **50 tests, 48 pass, 0 fail, 2 opt-in skips**: `v10-pwr-readonly-ui` 8 (7+1),
  `v10-pwr-readonly-wiring-validation` 14 (13+1), `v7-p007-readiness-runtime`
  13, `v7-p007-readiness-fixes` 7, `v10-c4-recovery-diagnostics` 8.
* `node scripts/secret-scan.mjs` — **passed** (0 findings).
* `node scripts/local/pipeline.mjs L0 --files apps/local-runtime/src/ownerReadinessDiagnostics.js apps/local-runtime/test/v10-e4-owner-readiness-diagnostics.test.js apps/local-runtime/src/app.js`
  — **L0 PASSED (verified)** in 11.9 s: syntax ×3, manifests,
  workflow-triggers, secret-scan, blocking branding-guard (3926 findings /
  3926 allowlisted / 0 unallowed / 0 expired) all pass; advisory privacy-scan
  reported 3872 pre-existing findings with 0 credential findings.
* `git diff --check` — clean.
* Offline `npm ci --offline --ignore-scripts` hit `ENOTCACHED` for
  `simple-icons-12.0.0.tgz`; **no dependency/lockfile change** was made. The
  worktree's gitignored `node_modules` was assembled from the existing local
  install (parent `node_modules` copy plus the two missing workspace symlinks
  `@shall/shall-marketplace`, `@shall/shall-commercial-terms`); all runs are
  Node's built-in `node:test` only. No install script, network, Keychain,
  credential, live data or full L4 run.
* No full L4; no push/PR/merge/fetch/gh; no Kiorly; zero spend; synthetic only.

## 7. app.js registration and residual pin failures

Same-line additive edits keep the exact **16374-line** budget (0 lines added,
2 lines edited, +294 bytes):

| | bytes | sha256 |
|---|---:|---|
| `apps/local-runtime/src/app.js` before (5f00e8e0) | 1012070 | `8976bd118e124ad697bb721d4bbfae3bc17429a0551a6c13572a2844e293ab49` |
| `apps/local-runtime/src/app.js` after | 1012364 | `f421a967c5cb5d5491e1278dc283af6d4d43edf8768f632360e73c0599f8411e` |

* one appended import on the existing context-governance import line:
  `registerV7OwnerReadinessDiagnosticsRoute` from `./ownerReadinessDiagnostics.js`;
* one appended registration on the existing power-recovery registration line:
  `registerV7OwnerReadinessDiagnosticsRoute(app, { db, now: v7NowFn })`.

**Pins and R01 were NOT edited (per assignment).** The app.js byte/sha pin bumps
are left for the lead's pin-refresh chain. Residual pin failures measured in
this tree — **7 files, 87 tests, 77 pass, 10 fail**, every failure an app.js
bytes/sha literal or an evidence-JSON fingerprint of app.js
(`1012070→1012364`, `8976bd11…→f421a967…`); no assertion was weakened:

| Pinned test file | tests | pass | fail |
|---|---:|---:|---:|
| `v10-r05-additional-fault-evidence.test.js` | 8 | 7 | 1 |
| `v10-r05-watchdog-quota-validation.test.js` | 13 | 12 | 1 |
| `v10-r05-evidence-chain-validation.test.js` | 9 | 8 | 1 |
| `v10-help-pwr-v145-independent.test.js` | 19 | 17 | 2 |
| `v7-help-pwr-v144.test.js` | 8 | 6 | 2 |
| `v7-p010-release-runtime-build-observation-validation.test.js` | 14 | 13 | 1 |
| `v7-p108-project-graph-route-wired-validation.test.js` | 16 | 14 | 2 |

Also still passing individually after this change: `v10-r05-strict-nine-scenario-validation`
8/8, `v10-r05-strict-unified-report-independent-validation` 9/9,
`v10-high-findings-ledger-validation` 10/10, `v10-r05-watchdog-stall-exhaustion-evidence`
5/5, `v10-r05-remaining-fault-scenarios` 6/6, `v10-r05-partial-backup-stop-evidence`
5/5. The R01 real-source manifest was not regenerated (stale).

## 8. What remains

* Lead: app.js pin refresh chain + R01 real-source manifest regeneration; no
  pin/R01 file in this branch was touched.
* No UI/panel, help article, v3-client, route inventory or i18n change; the
  existing `/api/v1/v7/qualification/evidence` UI and the power-recovery panel
  are unchanged.
* No new owner-readiness facts are produced: build, provenance, tests, help,
  performance, scope verdicts, decisions, actions, rollback and evidence
  paths are still not persisted by the v7.1 qualification runtime, so every
  real composition remains **NO-GO**. The verified persisted qualification
  state still yields only elapsed days + defect severity/status.
* The power-recovery domain is unchanged: read-only synthetic-only, no real
  hardware/power/relay evidence, no real qualification day; no wake, AC
  restore, keep-awake, lock, sleep, restart, shutdown, pmset/caffeinate/
  osascript or device probe exists here or was invoked.
