# V10 QA-01 / SW-357-F2 — qualification evidence status wiring (SW-564)

> **Status:** BUILT · TARGETED_TESTS_PASS (keychain-free) · **SW-357/F2 partially addressed — the evidenceGate path is now wired; four pure cores remain not wired.**
>
> **Task:** `SW-564/P0/SW-357-F2` · **Branch:** `swarm/v10-qa01-qualification-evidence-wiring` · **Base:** `d1a4d5c3`
> **Worktree:** `.worktrees/worker-564-sw357-qa-wiring`

## 1. What the finding said

`SW-357/F2` (Medium, in `v10-r05-synthetic-runtime-journey.md` §4.2) found that no runtime
module imported `evidenceGate`, `verificationDossier`, `faultLab`, `permissionRehearsal` or
`ownerReadinessReport`; `lifecycleEvidenceAdapter.js` imported `evidenceGate`, but only tests
imported the adapter. The journey produced HTTP receipts only: no sealed plan, candidate-bound
evidence, independent review, negative-control evaluation or dossier report.

This change wires the ONE existing adapter (`lifecycleEvidenceAdapter` → `evidenceGate`) to the
real persisted lifecycle records and exposes a read-only, owner-only status surface. It does not
pretend the other four cores became wired.

## 2. Changes

| File | Change |
|---|---|
| `apps/local-runtime/src/v7QualificationWiring.js` **(new)** | Reader (`createV7QualificationEvidenceReader`), framework-free handler (`createV7QualificationEvidenceRouteHandler`) and Hono registration (`registerV7QualificationEvidenceRoute`). Read-only SQLite SELECTs on `workforce_settings`; zero-argument reader; owner/session validation; honest status aggregation; core wiring descriptors; limitations. |
| `apps/local-runtime/src/app.js` (minimal) | ONE new import + ONE registration line (`registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });`) in the qualification route block before `/qualification/status`. Two blank lines removed to keep the exact **16,276-line** base. |
| `apps/local-runtime/src/v3-client.js` | On-demand `Check QA evidence` panel in the Autonomy Qualification section: new `qualificationEvidencePath`, state fields, payload guard, read-only renderer and click handler. It is its own button; the pinned four-route load/poll contract and the qualification status/windows loader are unchanged. |
| `apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js` **(new)** | 9 tests: reader (empty/real persisted lifecycle run/corrupt/omitted), handler auth/method/zero-arg/fail-closed, REAL createApp owner/non-owner/signed-out, spoofing, read-only, static wiring guards. |
| `apps/local-runtime/test/v7-p012-qualification-ui.test.js` | One new VM test for the evidence panel (on-demand single GET, no query, blocked/not_run, unwired cores, invalid payload/error fail-closed, non-owner sends zero requests) + the new functions exposed on the existing VM test API. Existing 5 tests unchanged. |

No runtime/backup/account/restore/engine module was edited. No accounts were created and no
external network was used (loopback test IdP only, in temp dirs).

## 3. The surface

### `GET /api/v1/v7/qualification/evidence`

- **Owner-only, verified session.** Central auth gate: signed-out → `401 auth/not-signed-in`,
  signed-in non-owner → `403 authz/route-not-wired`. The handler re-validates the verified session
  context and requires `isOwner(authContext) === true` (`authIsInstanceOwner`).
  Auth-unconfigured legacy local mode has no session context and receives
  `401 auth/not-signed-in` (the same contract as the other owner-only read routes).
- **GET only.** The registration uses `app.all`; an authenticated owner's POST/PUT/PATCH/DELETE/
  OPTIONS/HEAD → `405 qualification_evidence_route/method_not_allowed` with `Allow: GET`.
- **Cannot be spoofed.** The handler accepts only `{ method, authContext }` and calls
  `readEvidence()` with **zero arguments**. Query (`ownerId`, `runId`, `status=pass`, `now`,
  `databasePath`, `maxRuns`, `inputsByRunId`), headers (`x-qualification-status`, `x-run-id`,
  `x-database-path`) and body fields are never read. `x-owner-id` / `x-workspace-id` are already
  refused with `400 principal/self-asserted-identity` by the existing w58 guard.
- **Read-only.** It only reports; no INSERT/UPDATE/DELETE, no network, no child process, no test
  run, no plan seeding, no review approval. Tests snapshot `workforce_settings` before/after.
- **No input trust.** Clock is the injected runtime clock (`v7NowFn`); no `Date.now()` fallback.
  `maxRuns` is a bounded constant (50); omitted runs force `blocked`.

### Composition (real persisted/runtime facts)

1. `SELECT key FROM workforce_settings WHERE key LIKE 'v7.lifecycle.run.%' ORDER BY updated_at DESC LIMIT 50`
   (plus a `COUNT(*)` and the persisted `v7.lifecycle.integration.state` row read by the adapter).
2. For each run: `loadLifecycleEvidenceSources(db, runId)` →
   `evaluateLifecycleEvidenceGate(doc, { now, integrationState })` — the existing
   `lifecycleEvidenceAdapter` maps the persisted run into the pure `evidenceGate` input/report.
3. The response carries a compact summary per run: `runId`, `verdict`, `gateVerdict`,
   `lifecycleStatus`, `planRevision`, `planDigest`, `criterionCount`, `deliveryVerified`,
   `negativeControlCount`, `blockerCount`, `blockerCodes`, `missingFacts`, `reportDigest`,
   `provenance` — never the raw plan input or criterion statements (tests assert a sentinel
   statement and the recorded command text are not echoed).
4. A corrupt/unreadable run stays visible as a blocked row with a typed `errorCode`
   (`lifecycle_evidence/invalid_json`, …) — it is never hidden.

### Honest status

`evidence.status` is one of `not_run | blocked | pass`.

- `not_run` — no persisted lifecycle run exists (`statusReasons: ['no_lifecycle_runs']`).
- `blocked` — any evaluated run is not `pass`, or a run is unreadable, or a run was omitted by the
  50-run bound. `statusReasons` includes `lifecycle_evidence_blocked` /
  `lifecycle_run_unreadable` / `lifecycle_runs_omitted`.
- `pass` — only when every evaluated run's pure `evidenceGate` verdict is `pass` with zero adapter
  blockers (which the pure core only produces for a sealed predeclaration, independent review,
  exact candidate/binding and recorded negative controls) and no run was omitted.

The route supplies no negative controls, binding facts, test versions, dependencies or dataset.
The lifecycle runtime does not persist them, so a persisted run stays `blocked`; the adapter
reports the missing facts (`missingFacts: ["negativeControls:…"]`). A server-side
`inputsByRunId` seam exists in the reader for tests/future wiring only — `app.js` does not pass it
and no request field can reach it.

### Pure cores after this change

| Core | Wired? | Surface status |
|---|---|---|
| `evidenceGate` via `lifecycleEvidenceAdapter` | **yes** (persisted lifecycle runs only) | `not_run` / `blocked` / `pass` as above; 10 domains, 7 binding fields |
| `verificationDossier` | no | `not_run`; 10 areas; no persisted plan/attestation/recheck input wired |
| `ownerReadinessReport` | no | `not_run`; no build/qualification/defect/help/performance inputs composed (the existing `/api/v1/v7/readiness` is a different supervised readiness check) |
| `permissionRehearsal` | no | `not_run`; 68 scenarios need live scoped authorization evidence + negative controls |
| `faultLab` | no | `not_run`; 9 scenarios / 31 critical criteria / 9 invariants need injected fault runs |

`cores[]` carries these ids, `wired` boolean, `status`, sizes (the real counts read from the pure
cores) and a note. `gaps[]` restates them. Every response repeats the fixed limitations, including
“this is NOT a QA-01, R04, R05 or R07 pass and it is not a release qualification.”

### UI

`Settings → V7 Controls → Autonomy Qualification → QA qualification evidence` has its own
**Check QA evidence** button (on demand; not part of the pinned four-route load/poll). It renders
the server status (`Not run` / `Blocked` / `Passed — lifecycle evidence gate only`), reason codes,
summary counts, the five core wiring rows (wired/not wired, `not_run`), persisted runs with
blocker codes and missing facts, honest limits and the limitations list. Invalid/error payloads
fail closed and clear the previous snapshot; a non-owner sends zero requests.

## 4. Verification (keychain-free; full `npm test` NOT run per critical keychain stop)

Run from `apps/local-runtime`:

```
node --test test/v10-qa01-qualification-evidence-wiring.test.js
node --test test/v7-p012-qualification-ui.test.js
node --test test/v7-p012-qualification-runtime.test.js test/v7-p108-lifecycle-evidence-gate.test.js test/v7-p108-context-quality-route-wired.test.js
```

| Suite | Result |
|---|---|
| `test/v10-qa01-qualification-evidence-wiring.test.js` (new) | **9 tests · 9 pass · 0 fail** |
| `test/v7-p012-qualification-ui.test.js` (existing 5 + new evidence panel test) | **6 tests · 6 pass · 0 fail** |
| Existing qualification runtime + lifecycle evidence adapter + context quality route-wired (31 tests) | **31 pass · 0 fail** |

No Keychain / SecureStore / credentials test was run. Secret scan: see §6.

The new tests prove, among others: `not_run` on an empty store; a real `createV7LifecycleRuntime`
run is evaluated by the adapter and stays `blocked` with
`missingFacts: ["negativeControls:lifecycle:task-impl:crit-tests"]` and blocker codes
`negative_control_required` / `dispatch_event_missing` / `run_not_delivered`; the direct adapter
bundle equals the route facts; corrupt run → visible blocked row (`lifecycle_evidence/invalid_json`);
`maxRuns` omission → `blocked` + `lifecycle_runs_omitted`; HEAD/POST 405 with `Allow: GET`;
signed-out 401 / non-owner 403 / owner 200 against the REAL `createApp` with the loopback test
IdP; spoofed query/headers do not change the response; `workforce_settings` is byte-identical
before/after; static guard that the module contains no write SQL / fetch / child process and reads
no `c.req.query|header|json|param`.

## 5. Known pin cascade (needs a pin-refresh follow-up, NOT done here)

The SW-357/F2 wiring edits `app.js` and `v3-client.js`, so recorded size/hash pins are stale:

- `apps/local-runtime/src/app.js`: **16,276 lines (unchanged)** · bytes **999901 → 1000128** ·
  sha256 `f56818bf… → 29c4287ba3369a66b0f0321571b029fefdd4662086de1261d3aece30a4379e3c`.
- `apps/local-runtime/src/v3-client.js`: 30045 → 30178 lines · bytes **2526888 → 2536745** ·
  sha256 `1d14cca5… → 8fce3e6212ca31b03c72681087be8e1516bfa66bc31d3e1da30a70fa7d0a0660`.

Files that still mention the old app.js bytes/hash and will fail until a w550-style refresh:
`v10-r05-additional-fault-evidence.test.js`, `v10-r05-evidence-chain-validation.test.js`,
`v10-r05-remaining-fault-scenarios.test.js`, `v10-r05-watchdog-quota-validation.test.js`,
`v7-p108-project-graph-route-wired-validation.test.js`,
`v7-p010-release-runtime-build-observation-validation.test.js`,
`v10-high-findings-ledger-validation.test.js`, `v10-high-findings-ledger.test.js`, plus the
matching `reports/evidence/*.json` fingerprints and docs.

v3-client hash pins (help/H08) that are now stale:
`v10-help-context-kpi-wording-validation.test.js`, `v10-help-new-ui-triggers.test.js`,
`v10-h08-help-ui-inventory-validation.test.js`, `v10-high-findings-ledger.test.js`,
`v10-p108-project-health-ui-ci-freshness-validation` evidence, plus their evidence JSONs.
Help content (`docs/help/shall-help.v1.json`) was NOT changed and no help source/anchors changed.
A confirmed example: `v7-p010-release-runtime-build-observation-validation.test.js` fails only at
`assert.equal(Buffer.byteLength(appSource), 999901)` (actual 1000128); `appLines === 16276` passes.

This is the same pin-refresh chore previously done as a separate task after w549 (w550) and after
w548 (w551). Do NOT rewrite the historic fingerprint chains in place — add a new refresh block.

## 6. Secret scan

Run: `node scripts/secret-scan.mjs` (repo root) — result recorded on the commit message / final report.

## 7. Remaining gaps (exact)

1. `verificationDossier` — pure only (10 areas, NO-GO/LIMITED/GO). No persisted dossier plan,
   candidate digest, independent attestation, defect recheck or prior-finding inputs wired.
2. `ownerReadinessReport` — pure only. Needs build/qualification/defects/help/performance/
   mandatory input composition; not started.
3. `permissionRehearsal` — pure only, 68 scenarios. Needs live evidence + scoped authorization +
   negative controls; requires real accounts/network (out of this task).
4. `faultLab` — pure only, 9 scenarios / 31 critical criteria / 9 invariants. Needs injected fault
   runs; R05 remains NOT COMPLETE.
5. Negative controls, binding facts and test versions are not persisted by the lifecycle runtime:
   even a real persisted run stays blocked. Wiring recorded (server-side) facts is still needed.
6. No independent review / attestation was performed. No QA-01, R04, R05, R07 or release
   qualification pass is claimed. SW-357/F2 remains partially addressed (the adapter path is
   wired; four cores are not).
7. The 50-run max bound is deliberate; older runs are not evaluated (status blocked).
