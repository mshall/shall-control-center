# V7.1 / V10 P1-06 — SW-464/P1-06 plugin health route trusted-echo scrub (w453 F1/F2)

> **Status:** **FIXED · FIXTURE_TESTED · NOT MERGED / NOT PUSHED** — w453 **F1 (LOW)** fixed in the wire projection; w453 **F2 (doc count)** fixed (15/15). 5 new regressions plus the updated F1 defect probe pass; full verification in §5.
> **Task:** SW-464 / P1-06 · **Branch:** `swarm/v7-p106-plugin-health-route-echo-fix` · **Base:** `3eeb88b39dc11b135865985dc9039d6f64ba639b`
> **Worktree:** `.worktrees/worker-464-plugin-route-low` · **Worker:** `w464-plugin-route-low`
> **Timeline:** `SW-464/P1-06` · tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Labels:** FIXED · FIXTURE_TESTED · SYNTHETIC · READ_ONLY · DEFENSE_IN_DEPTH · NO APP.JS / V3-CLIENT EDIT

**Headline:** `buildPluginHealthWireResponse` now passes both trusted server-side echoes — `scope.workspaceId` and the top-level `asOf` — through `scrubWireText`, closing w453 F1 (LOW). A token or filesystem path in those fields becomes `[redacted]` / `[path redacted]`; valid workspace ids and ISO instants are unchanged; the 200/40-row/auth/405/no-store contract and the one-clock/one-collect call counts are preserved. The route workstream doc now records the actual **15** route tests (F2).

## 1. Files changed — scoped only

| File | Change |
|---|---|
| `apps/local-runtime/src/pluginHealthRoute.js` | F1 fix: `asOf` and `scope.workspaceId` cross `scrubWireText` in `buildPluginHealthWireResponse` (one function changed). |
| `apps/local-runtime/test/v7-p106-plugin-health-route-echo-fix.test.js` | **NEW** — 5 regression tests for the trusted-echo scrub, valid-scope/ISO preservation and the auth/405/no-store contract. |
| `apps/local-runtime/test/v7-p106-plugin-health-route-validation.test.js` | **minimal w453 defect-probe update only** — the F1 probe now asserts the scrubbed behaviour; header comment and `scrubWireText` import updated. The other 11 validation tests are unchanged. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route.md` | F2: test counts 14 → 15 (status line, §1 table, §5 heading + run line, §7 table, closing note), the missing 15th case row added, scrubbing contract now names the top-level fields. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route-echo-fix.md` | **NEW** — this record. |

No changes to `app.js`, `v3-client.js`, `pluginHealthAdapter.js`, `pluginHealth.js`, `pluginConnectionState.js`, manifests, lockfiles, migrations or other tests. The route remains **unwired** (w453 G1 unchanged). The w453 validation audit doc was not edited (historical base record); this file supersedes its F1/F2 status.

## 2. Fixes

### F1 — trusted echoes now cross the same scrub boundary

The source at base `3eeb88b3` built the payload with `asOf: report.asOf` and `scope: { workspaceId: scope.workspaceId }` copied raw, while `report`/`canonical`/`provenance`/`limitations` went through deep scrubbing. `buildPluginHealthWireResponse` now does:

```js
asOf: scrubWireText(report.asOf),
scope: { workspaceId: scrubWireText(scope.workspaceId) },
```

- `scrubWireText` runs `stripLocalPaths` then the shared `redactSecrets` with the 4000-char cap: filesystem-looking paths → `[path redacted]`, credential-shaped text → `[redacted]`.
- **Audit of the remaining top-level fields (no other bypass):** `ok`/`schema`/`version` are constants; `readOnly` is a boolean coercion (`bundle.readOnly === true`); `adapter.schema` already passed `scrubWireText` in `adapterIdentityOf` and `adapter.version` is numeric; `report`, `provenance`, `limitations` and `canonical` all pass `scrubWireValue`. The new direct-helper test also poisons `bundle.schema`, a report row remedy, `provenance.notes`, `canonical.asOf`, `limitations` and extra `scope` fields, and asserts no raw token/path survives.
- **Valid values unchanged:** `scrubWireText` leaves normal workspace ids and ISO instants (e.g. `2026-12-23T00:00:00.000Z`) intact; top-level `asOf` still equals `report.asOf` after the same scrub. The default real-adapter path still emits the exact ISO from the single injected clock read.
- **Non-ISO `asOf`:** we choose **scrub**, not "safe canonical" rewriting. A non-ISO value can only come from the test-only injected `buildBundle` seam; it is not parsed, rewritten or promoted to a validated timestamp — it goes through `scrubWireText` like any other string, so a token/path is replaced by markers. Missing/empty/non-string `asOf` is still rejected as before (generic 500). The real adapter derives its `asOf` with `toISOString()` from the injected clock, so production replies are canonical ISO.
- Both values are still passed **pre-scrub** to `collectSources({ userKey, workspaceId })`; the scrub is wire-only and does not change the validated scope used for collection.

### F2 — route doc test-count drift

`docs/implementation/workstreams/v7-p106-plugin-health-route.md` now says **15/15** (status line, §1 file table, §5 heading and run line, §7 verification row, closing note), adds the missing §5 row 15 (SW-441 expiry honesty) so the table matches the 15 `test(` cases, and its §4 scrubbing text now states that top-level `asOf` / `scope.workspaceId` also pass `scrubWireText`.

## 3. Tests

- **NEW** `apps/local-runtime/test/v7-p106-plugin-health-route-echo-fix.test.js` — **5 tests / 5 pass**:
  1. **F1a fixed:** hostile resolver `workspaceId` (runtime-built synthetic `ghp_…` token + synthetic `/Users/...` path) → 200, no-store, 40 rows, implementation 7/8/25; no raw token/path in the JSON; `scope.workspaceId === scrubWireText(hostile)` with both markers; `scope` has only `workspaceId` and the owner id is absent; `report`/`canonical`/`provenance` deep-equal a clean request; the collector still receives the exact pre-scrub validated scope; one resolve and one clock call.
  2. **Preserved contract:** valid workspace id and ISO `asOf` are unchanged exactly in top-level/report/canonical/provenance; 40 rows; 7/8/25; one owner/resolve/collect/now call.
  3. **F1b fixed:** injected `buildBundle` with a forged `report.asOf` (path + token) → 200, no-store, top-level `asOf === scrubWireText(forged) === report.asOf`, markers present, no raw token/path, 40 rows; the default real-adapter path still emits the exact ISO.
  4. **Direct helper / all trusted echoes:** poisoned `scope.workspaceId`, `asOf`, `bundle.schema`, report row remedy, `provenance.notes`, `canonical.asOf`, `limitations` → all scrubbed with markers, no raw token/path/file URL; scope extra fields (`userKey`, `token`) are not copied; valid bundle/scope unchanged.
  5. **Preserved contract:** missing auth 401, non-owner 403, POST/PUT/PATCH/DELETE/OPTIONS/HEAD 405 + `Allow: GET`, every reply no-store; denied requests make zero owner/scope/source/clock calls; the following GET is 200 with 40 rows and exactly one owner/resolve/collect/now call.
- `v7-p106-plugin-health-route-validation.test.js`: **only** the w453 F1 defect probe changed — title/assertions now expect scrubbing, `scrubWireText` imported, header comment notes F1/F2 are fixed. The other 11 validation tests are unchanged and green.
- The 15 owner route tests (`v7-p106-plugin-health-route.test.js`) were not modified and pass.
- Focused plugin-health/canonical set (route echo-fix + route + route-validation + adapter + adapter-fixes + adapter-validation + plugin-health + runtime + product `pluginHealth` + `pluginHealthStateAlignment` + `pluginConnectionState` + `v65-connection-lifecycle`): **158 tests / 158 pass / 0 fail / 0 skipped**, exit 0.

## 4. Preserved contract (asserted)

- 200 body: `ok` / `schema` / `version` / `readOnly`; **40 rows**; implementation counts **7/8/25**; `asOf` from the single injected clock instant; exactly one owner check / scope resolve / collect / clock read per successful request.
- 401 missing auth; 403 non-owner; **405 + `Allow: GET`** for non-GET; **`cache-control: no-store`** on every reply; denied methods/auth do no work.
- Scrubbing remains heuristic (filesystem path shapes + shared credential redactor, 4000-char cap); no new secret detector is claimed.

## 5. Verification

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route-echo-fix.test.js` | **5 tests / 5 pass / 0 fail / 0 skipped**, exit 0 |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route-validation.test.js` | **12 tests / 12 pass / 0 fail / 0 skipped**, exit 0 (updated F1 probe) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route.test.js` | **15 tests / 15 pass / 0 fail / 0 skipped**, exit 0 (unmodified) |
| the three route files together | **32 tests / 32 pass / 0 fail / 0 skipped**, exit 0 |
| focused plugin-health/canonical set (§3) | **158 tests / 158 pass / 0 fail / 0 skipped**, exit 0 |
| `npm test` from `apps/local-runtime` | **exit 1 — 2336 tests / 2261 pass / 7 fail / 68 skipped** (~401 s). All plugin-health/canonical tests passed. 3 failures are pre-existing at base `3eeb88b3`: `v10-r01-real-source-manifest.test.js:390` (evidence must be checked on `main`; this is a swarm branch), `v10-r05-additional-fault-evidence.test.js:1006` and `v10-r05-watchdog-quota-validation.test.js:689` (`runWatchdog.js` fingerprint expected 44741 bytes, live 45352 bytes — base includes `7e35e6f6` SW-459's runWatchdog change). The other 4 failed only under concurrent load and pass standalone: `v63-runtime-profile.test.js` 3/3, `v64-owner-migration.test.js` 14/14, `v7-p001-integration.test.js` 4/4, `v7-p007-readiness-independent.test.js` 7 pass + 1 opt-in skipped. |
| root `npm test --workspaces --if-present` | **exit 1 — 26 workspace summaries, 4445 tests / 4356 pass / 19 fail / 70 skipped**. Same 7 local-runtime failures plus 12 failures from one shared `before()` hook in `v10-r03-runtime-isolation.test.js`: leftover `shall-v10-r03-sw361-*` temp dirs from other concurrent full runs made `remainingSamePrefixEntries` nonzero. After those temp roots were gone, the standalone rerun was **14 tests / 14 pass**. The other 25 workspaces were green. |
| `node scripts/secret-scan.mjs` | **passed: 1893 tracked text files, 0 findings** (current tree including the new files), exit 0 |
| `git diff --check` / `git status --short` | clean; only the 5 scoped files (2 new). The full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored from HEAD and is not committed. |

None of the local-runtime full-suite failures touches plugin health: the branch assertion cannot pass on a worker branch, the two `runWatchdog.js` evidence fingerprints were already stale at base, and the four load-sensitive tests plus the runtime-isolation `before()` hook pass when rerun standalone without concurrent full-suite temp roots. No test file or evidence file from this slice is involved.

## 6. Limits

- **Defense in depth, not a new request-reachable authorization boundary.** The resolver and injected `buildBundle` are server-owned dependencies; the fix stops a buggy/mis-wired resolver scope or injected bundle echo from putting a token/path on the wire. It does not validate that a `workspaceId` belongs to the owner tenant — `resolveScope` remains responsible for that (same rule as `pluginConnectionScope`). Production wiring must omit `buildBundle`.
- **Scrub heuristics apply.** Unusual path spellings/encodings not matched by `stripLocalPaths`, or credential shapes not matched by `redactSecrets`, are not detected; this is an output display safeguard on top of the adapter's own redaction, not a substitute for never persisting credentials. Non-ISO `asOf` is scrubbed but is not a validated date (see §2).
- **No wiring / client change.** `app.js` and `v3-client.js` still do not register or consume the route (w453 G1/G2 remain open); tests are handler-level and in-process (Hono `app.request()`) with fake auth/owner/scope/clock and synthetic in-memory sources — no real IdP, session, SQLite/store, network or vendor call.
- **The validation audit record is not edited.** `v7-p106-plugin-health-route-validation.md` remains the historical base record (it still shows F1/F2 open); only its executable defect probe was updated, per the scoped task.
- Full-suite environment results are listed in §5; pre-existing unrelated failures are not caused by this slice.

## 7. Handoff

- Lead/integrator may merge this slice; it touches only the route source, the new regression test, the minimal F1 probe update, the route doc and this record.
- No merge, rebase, push or edits outside this worktree were performed.
