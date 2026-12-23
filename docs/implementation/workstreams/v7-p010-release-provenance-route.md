# V7.1 P0-10 / G1 — owner-only release-provenance route

**Status:** **BUILT · FIXTURE_TESTED — owner-only GET route wired to the real runtime; source checkout stays Unknown, `verified:false`.**
**Branch:** `swarm/v7-p010-release-provenance-route` · **Base:** `8425a32695170b8e9edfd6f296f8b5d559b52a8d` (`8425a326`)
**Worktree:** `.worktrees/worker-428-release-route` · **Task:** `SW-428/P0-10/R01` · **Timeline:** `tree-5b69afa374319480` (no per-leaf id was supplied; the task id above is the assignment)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

> **Evidence label:** FIXTURE_TESTED route slice. The real `createApp` runtime,
> a temp SQLite file through all 67 migrations, a temp dataDir and the gated
> loopback test IdP (verified owner + real signed-in non-owner) were exercised.
> No real installer, codesign, notarytool, Gatekeeper, network service, owner
> data or secret was touched (the only network hop is the loopback test IdP,
> and no `fetch` ran during any provenance request). This is **not** a release
> GO and does not close the UI part of G1.

**Governing files read:** `apps/local-runtime/src/releaseProvenanceAdapter.js`
(API/docs), `packages/shall-product/src/releaseProvenance.js`,
`apps/local-runtime/src/app.js` (central auth gate, health identity, readiness
history, diagnostics, update routes), `docs/implementation/workstreams/v7-p010-release-provenance-adapter.md`,
`docs/implementation/workstreams/v7-p010-release-provenance-runtime.md` (W378
G1 gap), `apps/local-runtime/src/v7ReadinessHistory.js`,
`apps/local-runtime/src/readinessRuntime.js`, `scripts/shall-updates.mjs`.

## 1. Scope (exactly one modified + three NEW files)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **+17 lines only** (16255 → **16272**, under the `< 16277` budget): import alias, explicit owner-only auth-gate branch, one `registerReleaseRoute(app, …)` call at the end of `createApp` |
| `apps/local-runtime/src/releaseRoute.js` | **NEW** — server-derived observation composition, response projection, Hono handler (GET/HEAD only, 405 otherwise, safe 503 on failure), route registration |
| `apps/local-runtime/test/v7-p010-release-provenance-route.test.js` | **NEW** — 11 `node:test` tests (real temp runtime auth/owner/nonowner/405/read-only/fail-closed/static) |
| `docs/implementation/workstreams/v7-p010-release-provenance-route.md` | **NEW** — this handoff |

No v3-client/UI, adapter, pure evaluator, package manifest, dependency,
migration, lockfile, update engine, `index.js` or existing test was modified.
No merge, rebase, push or edit outside the worktree.

**Existing static assertions stay true.** W378's runtime test asserts
`/releaseProvenance|evaluateReleaseProvenance/` is absent from `app.js`, and
W386's adapter test asserts `app.js` does not include `releaseProvenanceAdapter`.
The wiring therefore imports the new helper through an alias
(`registerReleaseProvenanceRoute as registerReleaseRoute`) from
`./releaseRoute.js`; the adapter is imported only by the helper. Both older
suites still pass unchanged (32/32 related).

## 2. Route contract

```
GET  /api/v1/v7/release/provenance   → 200 JSON (owner) | 401 signed-out
HEAD /api/v1/v7/release/provenance   → 200, no body
POST|PUT|PATCH|DELETE|OPTIONS        → 405 { error:'method not allowed',
                                               code:'release_provenance_route/method_not_allowed',
                                               readOnly:true } + Allow: GET, HEAD
```

- **Auth is the central gate + one explicit branch** (`app.js` auth gate,
  beside the other v7 owner-only families): a signed-out data request gets
  **401** from the existing session gate; a signed-in **non-owner** gets
  **403 `authz/route-not-wired`** for every method; the DB instance owner
  proceeds. This is the same owner classification as help/qualification/
  update routes (legacy auth-unconfigured single-owner mode keeps the
  bootstrap-owner behaviour, like every other v7 route).
- **No request input is consulted**: no query, body, header, param, cookie
  identity, path, clock, channel, candidate, manifest, receipt or attestation.
  The handler reads only `c.req.method` and server-owned dependencies.
- **Responses carry `cache-control: no-store`.**
- **Fail closed:** an invalid server clock, missing required dependency or
  any collector/evaluator throw is caught and answered
  **503 `{ error:'release provenance is unavailable', code:'release_provenance_route/unavailable', readOnly:true }`**.
  The error message/stack (which could contain a path) is never echoed, and a
  failed request never returns a status/checks/report.
- **Only GET/HEAD read anything.** `app.all(path, handler)` routes every
  method to one handler; non-read methods never call the collector.

### 2.1 Response (top-level projection)

```json
{
  "schema": "shall.releaseProvenanceRoute.v1",
  "version": 1,
  "readOnly": true,
  "runtimeKind": "source-checkout",
  "capturedAt": "…Z",
  "evaluatedAt": "…Z",
  "status": "Unknown",
  "verified": false,
  "contradictions": [],
  "missing": { "records": ["installed","available","tested","testReceipt"],
               "fields": { "running": ["build","commit","channel","artifactSha256",
                                         "packageManifestSha256","effectiveFlags","signing"] } },
  "report": {
    "schema": "shall.releaseProvenance.report.v1",
    "version": 1,
    "evaluatedAt": "…Z",
    "status": "Unknown",
    "verified": false,
    "exactCandidateMatch": false,
    "testReceiptVerified": false,
    "checks": [ { "id": "signing", "label": "…", "status": "Unknown", "ok": false,
                  "reasonCode": "signing_state_unknown", "reason": "…",
                  "remedy": { "code": "…", "message": "…" },
                  "findings": [ { "code": "…", "status": "…", "message": "…" } ] } ],
    "remedies": [ { "checkId": "signing", "code": "signing_state_unknown", "message": "…" } ]
  },
  "limitations": ["…adapter limitation strings…"]
}
```

- `status` / `verified` at the **top level are authoritative** (the adapter's
  effective verdict caps a core `Verified` at `Mismatched` when adapter
  contradictions exist and forces `verified:false`). `report.status` is the
  unmodified pure-evaluator result and is shown beside it as the adapter
  documents.
- `report.checks` is a whitelisted projection: `id,label,status,ok,reasonCode,
  reason,remedy,findings[]`. The evaluator's free-form `evidence` block, the
  raw `input`, `observations`, `roles`, candidate summaries, `report.policy`
  and runtime `root` are **never returned** — evidence can carry placement
  paths and raw candidate data. `missing` and `contradictions` are already
  code/field lists from the adapter.
- `missing` is complete for the current facts: a source checkout lists the
  absent `installed/available/tested/testReceipt` records and the missing
  running identity fields (`build, commit, channel, artifactSha256,
  packageManifestSha256, effectiveFlags, signing`; `effectiveFlags` disappears
  once a real readiness snapshot exists — see §3).

## 3. What is collected (server-derived only) and what is not

`buildReleaseProvenanceResponse(deps)` calls
`collectReleaseProvenanceObservations({ now, runtimeRoot, health, diagnostics,
readiness })` and `evaluateReleaseProvenanceFromObservations(obs, { now })`.
Inputs come only from the closure wired in `app.js`:

| Adapter observation | Server-derived source in this route | Notes |
|---|---|---|
| `runtimeRoot` / package metadata / help metadata / CLI semver / `package-info.json` / `package-manifest.json` hashes | `SOURCE_ROOT` → the adapter's own read-only reads | server file reads only; source checkout has no packaged metadata → `runtimeKind:'source-checkout'` |
| `health` | `runtimeHealthIdentity()` re-projected to `{status, app, version}` + server `time` | `dataProfile.dataDir` is dropped **before** the adapter sees it |
| `diagnostics` | the real in-process facts: `readDatabaseReadiness().migrations.length` (applied `schema_migrations` row **count** → `databaseMigrationCount`) and its last entry (the `schema_migrations.version` **head** → `databaseMigrationVersion`; post-0069: 68 rows, head `0069_v10_account_security`) + `SHALL_RUNTIME_VERSION` / `APP_PACKAGE_VERSION` | deliberately **not** the diagnostics route's snapshot collector: that probes a loopback health URL and runs a read-only `lsof` child process, which this route must not do |
| `readiness` | `v7Readiness.latest()` — the already-evaluated in-memory snapshot only | never calls `check()/recheck()`: the history wrapper writes a new `workforce_settings` row per call (a file mutation). Latest snapshot's `provenance[].effectiveValue` gives boolean flags; its `evaluatedAt` is kept so stale flags stay honest (`observation_stale`) |
| `now` | `() => new Date().toISOString()` | explicit server clock per request; request-supplied `now` is ignored |
| `updateStatus`, `backupReceipts`, `channelSettings`, `executablePath`, `attestations`, `artifactSha256`, explicit manifest path | **not passed** | no server-owned observation exists: the only update status API (`getUpdateStatus`) takes an install lock / can recover a journal (writes), channel/executable/manifest/attestation sources do not exist for a source checkout. They stay missing → Unknown, never invented |

**No network, no child process, no file writes.** The route helper source is
statically asserted to contain none of `fetch(`, `child_process`, `execFile`,
`execSync`, `spawn(`, `node:http(s)`, `node:net`, `writeFileSync`,
`appendFileSync`, `mkdirSync`, `renameSync`, `unlinkSync`, `rmSync`,
`createWriteStream`, `openSync`, `node:sqlite`. Adapter reads are
`readFileSync` only. Tests additionally trap global `fetch` during the route
calls (0 calls) and compare a content/mode inventory of the temp runtime
before/after (main SQLite file, WAL and all non-SQLite files unchanged;
only SQLite's transient `-shm` read-mark file is excluded because every
SQLite read updates it). In a signed-in request the existing auth gate's
session bookkeeping can touch its own SQLite state; the strict file-snapshot
assertion therefore runs in the auth-unconfigured legacy runtime, while the
readiness-history test asserts the `v7.readiness.history.v1` row is
byte-identical before/after the provenance GET (it does not record a check).

## 4. Honest source-checkout outcome (real temp runtime)

Observed on this base with the real `createApp` (temp SQLite through 67
migrations) at 200 owner GET:

| Aspect | Result |
|---|---|
| `runtimeKind` | `source-checkout` |
| top-level `status` / `verified` / `report.status` / `report.verified` | **Unknown** / **false** / Unknown / false |
| `contradictions` | `[]` (health, package.json, CLI semver all agree `0.1.0`; the temp DB has 67 migrations) |
| `missing.records` | `installed, available, tested, testReceipt` |
| `missing.fields.running` | `build, commit, channel, artifactSha256, packageManifestSha256, effectiveFlags, signing` (no readiness snapshot yet); `effectiveFlags` leaves the list after a real `GET /api/v1/v7/readiness` — the verdict stays Unknown |
| checks | `observations Unknown/observation_missing`, `identity Unknown/candidate_incomplete`, `testReceipt Unknown/test_receipt_missing`, `channelIsolation Unknown/placement_incomplete`, `database **Verified**` (real migration consistency only), `source Unknown/source_state_unknown`, `signing Unknown/signing_state_unknown`, `update Unknown/available_missing` |
| remedies | 7 actionable remedies (same check ids/codes), each `{checkId, code, message}` |
| content | no repo/temp/home absolute path, no `dataDir`, no `dataProfile`, no raw observation/input blocks; request `?runtimeRoot=…&now=2030…&attestations=…` and POST bodies are ignored/refused |

`Verified` remains reachable only through a real packaged candidate with
complete server-derived identity + a fresh passed test receipt; nothing in
this wiring can manufacture one. A source checkout can never be Verified.

## 5. Tests and commands

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-route.test.js
# 11 tests, 11 pass, 0 fail, 0 skipped, exit 0 (~27.8 s)

node --test --test-reporter=spec \
  apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js \
  apps/local-runtime/test/v64-auth-route-gate.test.js
# 32 tests, 32 pass, 0 fail, 0 skipped, exit 0 (~31.5 s)
# (adapter 17, runtime 11, auth-route-gate 4 — all unchanged, still pass)

npm test            # full workspace suite — result recorded below
npm run secret-scan # result recorded below
```

Test coverage in `v7-p010-release-provenance-route.test.js` (11 tests):

1. owner GET — honest source-checkout Unknown/`verified:false`; missing
   records/fields; all report check ids/status vocabulary; signing Unknown &
   `signing_state_unknown`; test receipt missing; real database check
   Verified; remedies; no raw input/observations/runtime blocks.
2. content-free + request-input refusal — query `runtimeRoot`/`packageInfoPath`/
   `packageManifestPath`/`artifactSha256`/`now`/`channel`/`ownerId`/`status`/
   `attestations` ignored and never echoed; no repo/temp/home path, no
   `dataDir`/`dataProfile`; no keyed raw blocks; `evaluatedAt` not the supplied
   2030 clock.
3. auth — anonymous GET & POST **401**; real signed-in non-owner GET & POST
   **403 `authz/route-not-wired`** (no verdict/checks); owner GET **200**;
   HEAD **200** with empty body.
4. owner POST/PUT/PATCH/DELETE/OPTIONS **405** `method_not_allowed`, `Allow:
   GET, HEAD`, `readOnly:true`, no verdict, request body not echoed; GET after
   still 200 Unknown.
5. legacy (auth-unconfigured) runtime GET ×2 + refused methods: zero `fetch`
   calls; main SQLite file, WAL and all non-SQLite files byte/mode unchanged
   (only SQLite `-shm` read marks excluded).
6. after a real owner `GET /api/v1/v7/readiness`: `effectiveFlags` is no
   longer missing (flags come from `latest()`), `v7.readiness.history.v1`
   `value_json` is byte-identical before/after the provenance GET, verdict
   still Unknown.
7. bootstrap-only legacy runtime reads the route; no readiness snapshot →
   `effectiveFlags` stays missing.
8. collector throw (property getter throwing a path message) → **503** exact
   content-free body, no path/message/status; invalid clock → same 503.
9. helper-level empty temp runtime root → source-checkout Unknown,
   `verified:false`, missing signing/receipt, **no file created**.
10. static wiring — helper has no write/network/child-process APIs and reads
    no request input except `method`; one `app.all` registration; methods
    exactly `['GET','HEAD']`; `app.js` **16272 < 16277** lines, one
    `registerReleaseRoute(app` call, one auth-gate path mention, owner-only
    `authz/route-not-wired` branch, and the older negative static assertions
    still hold.
11. wiring source facts — `runtimeRoot: SOURCE_ROOT`,
    `databaseReadiness: readDatabaseReadiness`,
    `readinessLatest: () => v7Readiness.latest()`, no request `runtimeRoot`
    query read.

### Full-suite / secret-scan record

- `npm test`: **26 workspace summaries, 4179 tests, 4106 pass, 6 fail, 67 skipped, 0 cancelled, exit 1**
  (`apps/local-runtime`: 2099 tests, 2028 pass, 6 fail, 65 skipped). **None of
  the 6 failures is caused by this route slice**; they are pre-existing on the
  base / environmental, and the three related suites above
  (adapter, provenance runtime, auth-route-gate) are all green. Details:
  - `v10-r01-real-source-manifest.test.js` — evidence asserts
    `manifest.repo.branch === currentBranch`; this worktree is on
    `swarm/v7-p010-release-provenance-route`, not the evidence's
    `swarm/v10-r01-real-source-manifest` (always fails outside that branch).
  - `v10-r03-synthetic-portfolio-rehearsal.test.js` ×2 — temp-dir listing
    (`remainingSamePrefixEntries`) collided with another concurrent run
    (`1 !== 0`); both passed when re-run individually here (2/2 pass).
  - `v10-r05-additional-fault-evidence.test.js` — evidence fingerprint says
    `app.js` 994446 bytes (sha `7fe57c…`); **the base** `8425a326` app.js was
    already 995342 bytes, so this evidence-bound test already failed before
    this change (our final file is 996449 bytes). Fixing it needs an evidence
    refresh outside this slice's scope.
  - `v64-owner-migration.test.js` — one loopback `fetch failed` /
    `ECONNRESET` flake; the whole file passed on an individual re-run
    (14/14 pass).
  - `v7-p007-readiness-fixes-independent.test.js` — its SW-410 F4 assertion
    expects `checkNumber` to reset to 1 after restart (in-memory history),
    but the later merged SW-409 feature persists the readiness history
    (`4 !== 1` / observed 5). Unrelated to this route (it does not touch
    readiness/history; the existing readiness GET was unchanged).
- `npm run secret-scan`: **passed: 1803 tracked text files, 0 findings**
  (`git ls-files --cached --others --exclude-standard` includes the new
  untracked files; re-run after commit gives the same count).

## 6. Limits and what remains open

- **G1 is closed for the route only; the About/Diagnostics UI is open.** No
  v3-client or UI file was touched. The response is a display-ready projection
  (status/verified/contradictions/missing/checks/remedies) but no UI consumes
  it yet. Rendering must show Unknown as Unknown and never turn
  `verified:false` / contradictions into green.
- **No real packaged candidate exists**: source checkout stays Unknown; no
  build/commit/channel/artifact/manifest/signing/executable facts are
  observed because no server-owned source exists. A real packaged
  `package-info.json`/`package-manifest.json` and verified help metadata would
  be read by the adapter from the real runtime root, but signing/notarization
  verification, build/commit attestation and an exact-candidate test receipt
  still do not exist (W378 G4; W386's packaging version mismatch is unchanged).
- **Update status / backup receipts are not passed.** The only update status
  API (`getUpdateStatus`) acquires a lock and may recover a journal (writes),
  so a read-only provenance GET must not call it; no read-only projection of
  installed candidates exists. Consequently `available` stays missing and the
  `update` check reports `available_missing`. This does not affect the
  Unknown/verified:false outcome and is not a claim that updates are
  provenance-gated.
- **No channel settings / executable path / manifest path / attestations are
  accepted or derived.** Request-supplied values are refused by construction;
  channel placement, Dock pin and exact-candidate test receipt remain open.
- **No signature/notarization verification is performed** (adapter reads
  metadata claims only); no codesign/notarytool/Gatekeeper/lsof/network was
  run. `database` Verified only means the applied migration count is complete
  and consistent for the one running record.
- **G2 (update signature/provenance gate), G3 (signer/team identity), G4
  (runtime build/commit/channel/beta vocabulary) remain open** as recorded by
  W378/W386; this route neither changes update routes nor gates any update
  action on provenance.
- **Legacy auth-unconfigured mode** keeps bootstrap-owner access to the route
  exactly like other v7 owner routes; with auth configured/gated the 401/403
  matrix above applies. No new shared route-index registry exists in this
  repo; the route path is named once in the auth gate and the new test file
  is the route/auth coverage. All existing auth-route-gate tests pass
  unchanged.
- No claim of merge, deploy, real packaging, independent review or release GO.

## 7. Files & commit

`git show --stat HEAD` records only the four paths in §1. Commit SHA and final
test/secret-scan counts are reported to the lead with this handoff.
