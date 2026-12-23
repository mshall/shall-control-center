# V10 QA-01 / SW-357-F2 — qualification evidence wiring, second slice (SW-625)

> **Status:** BUILT · TARGETED_TESTS_PASS (keychain-free) · **SW-357-F2 remains PARTIAL — two of five pure cores are now wired from real persisted inputs; verificationDossier, permissionRehearsal and faultLab remain not wired.**
>
> **Task:** `SW-625/P0/SW-357-F2` (second wiring slice) · **Branch:** `swarm/v10-qa01-qualification-cores-second-slice` · **Base:** `e630bbb3`
> **Worktree:** `.worktrees/worker-625-qualification-extension`
> **Date:** 2026-12-23 (Asia/Dubai)

## 1. What this slice changes

The first slice (SW-564) wired `lifecycleEvidenceAdapter -> evidenceGate` over persisted
lifecycle runs and exposed the owner-only, read-only
`GET /api/v1/v7/qualification/evidence`. This slice wires one more pure core,
`ownerReadinessReport`, to the verified persisted v7.1 qualification state and makes the
overall status stop claiming a pass unless every wired core is evaluated and passes.

Files changed (only these three; `app.js` and `v3-client.js` untouched — w620 owns them):

| File | Change |
|---|---|
| `apps/local-runtime/src/v7QualificationWiring.js` | New `evaluateOwnerReadiness()` composition + compact sanitized summary; overall status over two wired cores; per-response `wired`; updated limitations/gaps/provenance; new export `V7_QUALIFICATION_EVIDENCE_SCOPE = 'wired_qualification_cores_read_only'`. |
| `apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js` | Updated W564 expectations for the new per-response `wired`/status semantics and added W625 coverage (real temp-file DB, real completed 30m qualification runtime state, real defects, absent/corrupt/tampered state, both persisted sources together, real `createApp` route, spoofing, sanitization, read-only). |
| `docs/implementation/workstreams/v10-qa01-qualification-evidence-wiring-second-slice.md` | This handoff. |

Unchanged: route registration in `app.js` (`registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner })`),
`v3-client.js`, the route path/method, response schema/version, zero-argument reader, owner-only auth
contract, and the no-request-inputs rule.

## 2. What is now wired

### 2.1 `ownerReadinessReport` (new)

`evaluateOwnerReadiness(db, nowMs, evaluatedAt)` in `v7QualificationWiring.js`:

1. Creates the real `createV7QualificationRuntime({ db, now: () => nowMs, tickEnabled: false })`
   and calls `readState()` — that is the runtime's own integrity verification (outer
   envelope SHA-256 + every sealed pure snapshot). Nothing is trusted unverified.
2. If no `v7.qualification.state.v1` row or zero plans exist: `wired: false`, `status: 'not_run'`,
   reason `no_qualification_plans`, `report: null`. Nothing is composed.
3. If the state is corrupt/tampered: `wired: false`, `status: 'blocked'`, reason
   `qualification_state_unreadable`, a fixed `corruptionReason` code (e.g. `state_integrity`,
   `state_parse`) and `report: null`. The row is never reset/repaired; raw state is never echoed.
4. Otherwise calls `status()` for the runtime's **real** qualified-interval-union accounting
   (`qualificationDays`) and copies persisted qualification defects as **only**
   `{ severity, status }` (`open` → open, `fixed` → closed; anything else is skipped; titles,
   details and resolutions are never copied).
5. Calls `composeOwnerReadinessReport({ reportId, asOf, elapsedQualificationDays, defects, limitations }, { now: nowMs })`
   and `verifyOwnerReadinessReport(report)`.

Only real persisted facts are supplied: elapsed qualification days from completed windows
(union of qualified active intervals), and recorded qualification defect severity/status.
The following required owner-readiness inputs are **not persisted by the qualification runtime**,
so they stay missing (never invented): `scopeVerdicts` (sandbox/general), `build`, `provenance`,
`tests`, `help.coverage`, `help.search`, `performance`, `nextDecisions`, `safeActions`,
`prohibitedActions`, `rollback`, `ownerActions`, `evidencePaths`. A fixed limitation is also
added. Result: every real composition is **NO-GO** (missing mandatory inputs block GO); a
`LIMITED`/`GO` verdict is handled honestly (LIMITED → blocked; GO → pass for that core).

### 2.2 Response additions

- `ownerReadiness`: `{ wired, status, statusReasons, source: { key, schema, statePresent, planCount }, corruptionReason, verdict, qualificationDays, defectRecordCount, report }`.
- `report` is a **sanitized compact summary**, never the full composed report/markdown:
  `schema`, `version`, `reportId`, `asOf`, `verdict`, `reportStatus`, `digest`, `reportVerified`,
  `blockerCount`, `blockerCodes`, `missingCount`, `missing`, `issueCount`, `limitationCount`,
  numeric `qualification`, numeric `defects` counts. Only short ASCII core-emitted codes pass a
  defensive filter; no user text, defect title/resolution, build id, scope label or qualification
  run id is copied.
- `cores[ownerReadinessReport]`: `wired` (true only when composed from real persisted data in
  this response), `status`, `via: 'composeOwnerReadinessReport'`, static core `sizes`,
  `statusReasons`, `verdict`, `reportDigest`, `planCount`, `qualificationDays`,
  `defectRecordCount`, `corruptionReason`, honest `note`.
- `cores[evidenceGate]`: `wired` is now **true only when at least one persisted lifecycle run
  was actually evaluated** (`evaluatedRunCount > 0`); zero runs = `wired: false, status: 'not_run'`.
- `provenance` adds `ownerReadinessStateKey: 'v7.qualification.state.v1'` and
  `ownerReadinessStateSchema: 'shall.v7QualificationRuntime.state.v1'`; `source` is
  `'persisted_v7_lifecycle_runs_and_qualification_state'`.
- `statusReasons` now also carries `no_qualification_plans` / `owner_readiness_no_go` /
  `owner_readiness_limited` / `owner_readiness_composition_failed` /
  `qualification_state_unreadable` where applicable.

### 2.3 Overall status (stricter)

`status` is `pass` **only when both wired cores were evaluated from persisted data and both
are `pass`** (the lifecycle evidenceGate verdict pass, which requires sealed predeclaration,
independent review, exact candidate binding and recorded negative controls with nothing omitted,
AND the ownerReadinessReport GO). Anything else with at least one evaluated core is `blocked`;
an empty store (no lifecycle runs, no qualification plan) is `not_run` with
`['no_lifecycle_runs', 'no_qualification_plans']`. A missing other wired-core evaluation is not
silently ignored: e.g. a passing lifecycle gate with no qualification plan is `blocked`
(`no_qualification_plans`).

Consequence today: **no response can be `pass`** — the composed ownerReadinessReport is always
NO-GO because the runtime does not persist its mandatory inputs. This is intentional and honest.

## 3. What is STILL not wired (exact gaps)

| Core | Wired? | Status | Gap |
|---|---|---|---|
| `evidenceGate` via `lifecycleEvidenceAdapter` | yes when ≥1 persisted lifecycle run is evaluated | not_run/blocked/pass | Negative controls, dependency/dataset binding facts and test versions are not persisted by the lifecycle runtime; a persisted run stays blocked until server-side recorded facts are wired. |
| `ownerReadinessReport` | yes when a verified persisted qualification state with ≥1 plan exists | blocked (NO-GO today) | Only elapsed qualification days + defect severity/status are persisted. Build, provenance, test totals, help coverage/search, performance, scope verdicts, actions, rollback and evidence paths are missing (NO-GO); nothing is invented. |
| `verificationDossier` | **no** | not_run | No persisted dossier plan, candidate binding, independent attestation or prior-finding recheck inputs are read. Existing lifecycle evidence alone does not supply the sealed plan/attestation bindings, so no report is composed. |
| `permissionRehearsal` | **no** | not_run | 68 scenarios need live, scoped authorization evidence and detected negative controls; none are recorded or evaluated here. |
| `faultLab` | **no** | not_run | 9 scenarios / 31 critical criteria / 9 invariants need injected fault runs and negative controls; R05 remains NOT COMPLETE. |

Also still open:

1. **UI copy is stale and was NOT edited (w620 owns `v3-client.js`).** The panel's static
   "Honest limits" text at `v3-client.js:18119` still says only the lifecycleEvidenceAdapter path
   is wired and that `ownerReadinessReport` is not wired; the note near the button
   (`v3-client.js:18143`) likewise says the other four cores are not wired. The renderer itself is
   data-driven (it paints whatever `cores[]` says) and its payload validator accepts the new
   fields, so it renders `wired: true` for `ownerReadinessReport`; only the hardcoded prose is
   stale. Needs a w620 follow-up (not done here).
2. `SW-357-F2` stays **PARTIAL**: 2 of 5 pure cores wired; three remain unwired and noted above.
3. No overall pass can occur (see §2.3); no QA-01, R04, R05, R07 or release-qualification pass
   is claimed. No real qualification day is claimed (the 30m fixture is synthetic).
4. The 50-run lifecycle listing bound is unchanged; an omitted run forces blocked.
5. `SW-357/F2` evidenceGate facts still need server-side recorded inputs; the `inputsByRunId`
   seam remains test/future-wiring only and is not passed by `app.js`.

Sources considered and deliberately NOT used (honesty boundary): the persisted readiness
history (`v7.readiness.history.v1`) is content-free check result summaries
(status/supervisedReady/unattendedAllowed/counts), and `GET /api/v1/v7/readiness` is a live
supervised execution-readiness evaluation — neither is a persisted owner-readiness scope
verdict/build/test/help/performance input, so mapping either into `scopeVerdicts` would be an
invented semantic. Hardware reports are live (`evaluateHardware()`), not persisted; help
coverage/search lives in the help runtime over the shipped bundle, not in the `db`/`now`
registration deps this helper receives (and `app.js` registration is unchanged). The only
honest persisted owner-readiness inputs reachable here are the v7.1 qualification state facts
listed above.

## 4. Verification (keychain-free; full `npm test` NOT run per critical keychain stop)

Run from `apps/local-runtime`:

```
node --test test/v10-qa01-qualification-evidence-wiring.test.js
node --test test/v7-p108-lifecycle-evidence-gate.test.js test/v7-p012-qualification-runtime.test.js test/v7-p012-qualification-fixes.test.js test/v7-p012-qualification-runtime-independent.test.js test/v7-p012-qualification-ui.test.js ../../packages/shall-product/test/ownerReadinessReport.test.js
```

| Suite | Result |
|---|---|
| `test/v10-qa01-qualification-evidence-wiring.test.js` | **13 tests · 13 pass · 0 fail** (9 updated W564 + 4 new W625) |
| Existing lifecycle evidence gate + qualification runtime/fixes/independent/UI + ownerReadinessReport pure tests | **75 tests · 75 pass · 0 fail** |

No Keychain / SecureStore / credentials test was run. Every DB is a temp SQLite file/in-memory
store; the only socket is the gated loopback test identity provider already used by W564.

New W625 tests prove, among others:

- real temp-file DB + real `createV7QualificationRuntime` completed 30m window (checkpoints observed,
  one open high defect, one resolved medium defect) → `ownerReadinessReport` `wired: true`,
  `verdict: NO-GO`, `reportVerified: true`, `qualification.elapsedDays` equals the runtime's
  qualified-interval-union `qualificationDays`, defect counts `open.high=1 / closed.medium=1`,
  missing mandatory inputs stay missing (`build`, `tests`, `help.*`, `performance`, scopes, …);
- absent qualification state → not_run, `wired: false`, `report: null`;
- tampered envelope → blocked, `wired: false`, `corruptionReason: 'state_integrity'`; malformed
  JSON → `state_parse`; raw corrupt state is never echoed and the row is left untouched;
- both persisted sources → both cores `wired: true`, overall blocked with reasons
  `['lifecycle_evidence_blocked', 'owner_readiness_no_go']`;
- real `createApp` + persisted qualification plan → owner GET `ownerReadinessReport` wired true,
  NO-GO; spoofed query/header cannot change it; direct reader equals route evidence;
- sanitization: defect title/resolution, build id, scope label and qualification run id never
  appear in the serialized response; repeated reads are deterministic and `workforce_settings`
  is byte-identical before/after (read-only);
- static guards: no write SQL / fetch / child_process / node:fs, no `c.req.query|header|json|param`
  reads, `readEvidence()` zero-arg, `composeOwnerReadinessReport` and `verifyOwnerReadinessReport`
  imported/called, verificationDossier/permissionRehearsal/faultLab evaluators not called.

## 5. Secret scan

`node scripts/secret-scan.mjs` (repo root):
`secret scan passed: 2253 tracked text files, 0 findings (current tree only)`.
