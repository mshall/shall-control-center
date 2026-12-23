# V7.1 / V10 P1-06 — SW-472/P1-06/R05 independent validation of the plugin health route trusted-echo scrub (w453 F1/F2)

> **Status:** **VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · PASS — NO FINDING** — at base `8206a1a4`, SW-464's fix holds: the top-level `scope.workspaceId` and `asOf` echoes are scrubbed with token/path markers, valid ids/ISO instants are unchanged, deep fields and `report.asOf` agree after scrub, and the 200/40-row/auth/405/no-store/one-clock contract is unchanged. **8/8 new tests pass**; focused route files **40/40 pass**; full local-runtime **2376 tests / 2303 pass / 3 unrelated failures / 70 skipped**; root workspace suite and secret scan in §7. **No source edited.**
> **Task:** SW-472 / P1-06 / R05 · **Branch:** `swarm/v7-p106-plugin-health-route-echo-fix-validation`
> **Base:** `8206a1a4bd5c272785c9598c3b057aa7e575c3e4` (merge of SW-464 `d3174faa` onto V7.1)
> **Worktree:** `.worktrees/worker-472-plugin-route-low-audit` · **Worker:** `w472-plugin-route-low-audit`
> **Timeline task ID:** `SW-472/P1-06/R05` (tree `tree-5b69afa374319480`)
> **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · SYNTHETIC · INJECTED_RESOLVER · INJECTED_BUILDBUNDLE · REAL_DEFAULT_ADAPTER · READ_ONLY · NO_SOURCE_EDIT

**Headline:** the SW-464 fix at `apps/local-runtime/src/pluginHealthRoute.js:177-178` (`asOf: scrubWireText(report.asOf)`, `scope: { workspaceId: scrubWireText(scope.workspaceId) }`) is independently confirmed from outside the handler: hostile resolver workspace ids and an injected-bundle forged `report.asOf` reach the wire only as scrubbed values with both `[redacted]` and `[path redacted]`, while valid values round-trip exactly, `report.asOf === top-level asOf` after scrub, every other allowed field family stays deep-scrubbed, and the existing HTTP/auth/clock contract is untouched. w453 **F1 (LOW)** and **F2 (INFO)** are verified fixed; **0 new findings**.

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p106-plugin-health-route-echo-fix-validation.test.js` | **NEW** — 8 independent `node:test` cases: real Hono handler + real default adapter, injected resolver/buildBundle seams, leak detector, contract, doc-count and negative controls. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route-echo-fix-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p106-plugin-health-route-echo-fix-validation-2026-12-23.json` | **NEW** — machine-readable evidence: source hashes, observations, negative controls, verification counts, findings/limits. |

**No source or existing-test edit.** No edits to `pluginHealthRoute.js`, `pluginHealthAdapter.js`, `pluginHealth.js`, `pluginConnectionState.js`, `app.js`, `v3-client.js`, the w464 tests/docs, manifests, lockfiles or fixtures. `git diff HEAD --stat` of tracked files is empty; the scoped commit adds only the three new files in this table.

Read-only reviewed: `apps/local-runtime/src/pluginHealthRoute.js` (full, 361 lines, incl. lines 171-180), `apps/local-runtime/src/pluginHealthAdapter.js`, `apps/local-runtime/test/v7-p106-plugin-health-route-echo-fix.test.js` (5 cases), `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` (15 cases), `apps/local-runtime/test/v7-p106-plugin-health-route-validation.test.js` (12 cases), `docs/implementation/workstreams/v7-p106-plugin-health-route-echo-fix.md`, `docs/implementation/workstreams/v7-p106-plugin-health-route-validation.md` (w453 F1/F2), `docs/implementation/workstreams/v7-p106-plugin-health-route.md`, `packages/shall-product/src/pluginHealth.js`, `scripts/secret-scan.mjs`.

## 2. Fix under validation (base `8206a1a4`)

- **w453 F1 (LOW):** at base `ebee5aab`, `buildPluginHealthWireResponse` copied the trusted server-side echoes `scope.workspaceId` (always) and top-level `asOf` (when an injected `buildBundle` returned a non-ISO `report.asOf`) raw, bypassing the recursive scrub used for `report`/`canonical`/`provenance`/`limitations`. Source: `apps/local-runtime/src/pluginHealthRoute.js:171-180`.
- **SW-464 fix:** both slots now pass `scrubWireText` before the payload is built (lines 177-178); `report`/`canonical`/`provenance`/`limitations` keep `scrubWireValue`; `adapter.schema` stays behind `scrubWireText`; `adapter.version` numeric; `ok`/`schema`/`version` constants; `readOnly` boolean. Valid workspace ids and ISO instants are claimed unchanged by `scrubWireText`; a non-ISO `asOf` from the test-only injected seam is scrubbed, not rewritten.
- **w453 F2 (INFO):** route workstream doc claimed 14 tests for 15 cases. At base `8206a1a4` it says **15/15** and the §5 table has 15 rows (including SW-441 expiry honesty); `v7-p106-plugin-health-route.test.js` has 15 `^test(` cases.
- Source hashes at validation: `pluginHealthRoute.js` `3613add1…` (SHA-256 `3613add1367d872da5ce0862a0222356abe372f46f2f047765d55e7914cce2cf`), `pluginHealthAdapter.js` `8baed560…`, `pluginHealth.js` `bde44633…`, route test `ebf37a20…`, route doc `0d4a6d04…`.

## 3. Method — independent harness, real handler, real default adapter

| Area | How |
|---|---|
| Handler | `registerPluginHealthRoute(new Hono(), deps)` then real `app.request()`; the `GET /api/v1/plugins/:id → 404` catch-all is registered after `/health` (route must win). |
| Auth | Fake header-selected `getAuthContext` (`owner` / `other` / missing) + fake `isInstanceOwner` with call counter; 401/403 and no-store. |
| Resolver | Injected counting `resolveScope(c, authContext)`. Main path returns the owner scope; hostile path returns `workspaceId = 'ws_' + <synthetic ghp_ token> + ' ' + <synthetic /Users/… path>` plus extra scope fields (`token`, `ownerId`, `extra`) that must not be copied. A query-string echo (`?workspaceId=…&userKey=OTHER`) is sent and must be ignored. |
| Collector | Counting `collectSources(scope)` returning `{}` and recording the exact scope; proves the collector receives the **pre-scrub** validated scope. |
| Default adapter | `buildBundle` is **omitted** in the main path: the real `buildPluginHealthBundle` runs → **40 rows**, catalogCount 40, implementation `7/8/25`, `adapter.schema:'shall.pluginHealthAdapter.v1'`, `version:1`. Only forged/deep-poison/500 controls inject `buildBundle` (counted). |
| Clock | Counting `now()` returning `2026-12-23T00:00:00.000Z`; asserts exactly one read per successful request and none on denials. |
| Poison | Synthetic `ghp_…` token (built at runtime, never a literal in this file) + `/Users/w472-synthetic/private/echo-fixture.json`; leak detector scans `JSON.stringify(body)` and the response headers for token, `ghp_`, full path, `/Users/w472-synthetic`, `echo-fixture.json`, `file://`. |
| Negative controls | Detector sensitivity on a raw poisoned bundle and a constructed pre-fix echo projection; single-marker controls; clean reply has no markers; missing/empty/null/number `asOf` still 500; denials do zero work. See §5. |

## 4. Verified requirements — required checks → evidence

| # | Required check | Result / evidence |
|---|---|---|
| 1 | top-level `scope.workspaceId` scrubbed for token/path markers via injected resolver | **PASS** — 200/no-store; `body.scope.workspaceId === scrubWireText(HOSTILE_WORKSPACE_ID)` (contains both `[redacted]` and `[path redacted]`); `scope` deep-equals `{workspaceId}`; owner id/extra scope fields absent; collector got the exact pre-scrub scope; `report`/`canonical`/`provenance` deep-equal a clean 200 body. |
| 2 | top-level `asOf` scrubbed for token/path markers via injected `buildBundle` | **PASS** — forged `report.asOf = '/Users/… <token>'` → `body.asOf === scrubWireText(forged)` with both markers, 200/40 rows, no raw leak. |
| 3 | valid IDs / ISO instants unchanged | **PASS** — clean: `scope.workspaceId === 'ws_w472_owner'`; `asOf === report.asOf === canonical.asOf === provenance.asOf === '2026-12-23T00:00:00.000Z'`; valid reply has **no** `[redacted]`/`[path redacted]` marker. Injected-bundle valid-ISO control unchanged too. |
| 4 | deep-scrubbed other fields | **PASS** — adapter `schema`, `report.rows[0].summary`, `remedy.steps[0]`, `report.sources[0].error`, `provenance.notes[0]`, `canonical.schema`/`asOf`, `canonical.providers[0].reason`, `limitations[0]` all equal `scrubWireText(poisoned)` and carry both markers; 40 rows / 7-8-25 preserved. |
| 5 | `report.asOf` matches top-level `asOf` after scrub | **PASS** — `body.report.asOf === body.asOf` for the forged-`asOf` request, the deep-poison request, the fixed-control request, and the valid request. |
| 6 | no raw token/path anywhere in the response | **PASS** — response text and headers contain none of the six leak needles in hostile workspaceId, forged `asOf`, deep-poison and fixed-control requests; owner `userKey` also absent. |
| 7 | 200 / 40 rows / implementation counts preserved | **PASS** — every 200 in tests 1-5: `ok:true`, schema `shall.pluginHealthRoute.v1`, version 1, `readOnly:true`, 40 rows, catalogCount 40, summary total 40, 7 local-adapter / 8 oauth-flow / 25 credential-gated, adapter schema/version; `report.rows.length === 40` in tests 1-4 & 7. |
| 8 | auth 401 / 403 unchanged | **PASS** — missing auth → 401 `auth/not-signed-in`, no-store, zero owner/resolve/collect/clock; non-owner → 403 `authz/route-not-wired`, no-store, owner 1 only. |
| 9 | non-GET 405 + `Allow: GET` + no-store unchanged | **PASS** — POST/PUT/PATCH/DELETE/OPTIONS/HEAD → 405, `allow: GET`, no-store; no auth/scope/source/clock work; a following GET evaluates normally. |
| 10 | clock read once per successful request, none on denial | **PASS** — all successful requests `calls.now === 1` (owner 1, resolve 1, collect 1); after the denial sequence the GET shows `{owner:2,resolve:1,collect:1,now:1,build:0}` — denials read nothing. |
| 11 | doc count 15 (w453 F2) | **PASS** — `v7-p106-plugin-health-route.test.js` has exactly **15** `^test(` cases; route doc contains `15/15`, `## 5. Tests — 15 cases`, and its §5 table enumerates 1..15; stale `14/14` / `Tests — 14 cases` / `14 cases` absent; doc names the fixed top-level fields. |
| 12 | negative controls | **PASS** — see §5. Also `asOf` missing/empty/null/number from an injected bundle still fails closed: 500 generic body, no-store, one clock/collector call. |
| 13 | valid fix not degrading `asOf` validation | **PASS** — missing/empty/null/42 `report.asOf` all 500 with exactly the six-key generic body (no token/path/stack), one clock read. |

Observed hostile `scope.workspaceId` wire value: `[redacted] [path redacted]`; forged `asOf`: `[path redacted] [redacted]`; both differ from the injected raw value and equal `scrubWireText(raw)`.

## 5. Negative controls (all asserted)

- **Leak-detector sensitivity:** the clean adapter bundle has no synthetic token/path; a poisoned bundle is flagged; a constructed **pre-fix projection** (`{...validBody, asOf: rawForged, scope:{workspaceId: rawHostile}}`) is flagged for both token and path by the same detector that passes the fixed reply — the no-leak assertion is not vacuous.
- **Single-marker controls:** token-only → `[redacted]` and **no** `[path redacted]`; path-only → `[path redacted]` and **no** `[redacted]`.
- **No over-redaction:** a valid reply contains neither marker; valid workspace id / all four ISO asOf fields exact.
- **Fail-closed shape still enforced:** injected bundle with missing/empty/null/number `asOf` → 500 generic six-key body, no-store, exactly one clock/owner/resolve/collect call; no raw token/path.
- **Denial paths:** 401/403/405 do zero scope/source/clock work (counters above); non-owner cannot reach the resolver.
- **Spoofed query:** `?workspaceId=<hostile>&userKey=OTHER` does not alter the server-derived scope or reply; collector receives the resolver's pre-scrub validated scope.
- **Extra scope fields:** resolver-returned `token`/`ownerId`/`extra` are not copied; `scope` has only `workspaceId`, owner id absent from JSON.

## 6. Findings — none new

| ID | Status at base `8206a1a4` |
|---|---|
| w453 **F1** (LOW, trusted top-level echo bypass) | **FIXED — independently verified** by tests 1, 3, 4, 7, 8. |
| w453 **F2** (INFO, route doc 14 vs 15 tests) | **FIXED — independently verified** by test 6. |

**No new finding in scope. No severity raised.** Residual limits (not findings):

- **Handler-level only / route still unwired.** `app.js` and `v3-client.js` still do not register/consume the route (w453 G1/G2 remain open). This is not an end-to-end proof and no real auth/session/store/vendor was touched.
- **Fakes + injected seams.** Auth/owner/resolver/collector/clock are counting fakes; sources are empty synthetic inputs (real default adapter still emits the full 40-row catalog); `buildBundle` is the documented test-only seam (production wiring must omit it). w453 G2–G4 unchanged.
- **Scrub is heuristic**, unchanged: filesystem-shape paths + shared `redactSecrets`, 4000-char cap; no new detector claimed. A non-ISO `asOf` from an injected bundle is scrubbed-and-accepted if it remains a non-empty string; it is not parsed or validated as a date. The real adapter's `asOf` is `toISOString()` from the injected clock.
- **Full-suite failures are unrelated** to this slice (branch-sensitive assertion, two stale `runWatchdog.js` fingerprints pre-existing at base, and a concurrent-temp-dir-sensitive r03 pair that passes standalone 20/20). None touches plugin health; all 8 new tests passed in the full runs.

## 7. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-route-echo-fix-validation.test.js` | **8 tests / 8 pass / 0 fail / 0 skipped**, exit 0 (~0.4 s) |
| the four route test files together (`v7-p106-plugin-health-route.test.js`, `-validation.test.js`, `-echo-fix.test.js`, `-echo-fix-validation.test.js`) | **40 tests / 40 pass / 0 fail / 0 skipped**, exit 0 |
| `npm test` from `apps/local-runtime` (`node --test test/*.test.js`) — final run on the finalized tree | **exit 1 — 2376 tests / 2303 pass / 3 fail / 70 skipped** (~183 s). All 8 new tests passed inside this run. Failures: `v10-r01-real-source-manifest.test.js:467` branch-name `main` assertion (cannot pass on a worker branch); `v10-r05-additional-fault-evidence.test.js:1006` and `v10-r05-watchdog-quota-validation.test.js:689` stale `runWatchdog.js` fingerprint (`44741 !== 45352`). Standalone reruns: r05 pair 19 pass/2 fail, r01 5 pass/1 fail. An earlier full run (and the root run's local block) also hit the `v10-r03-synthetic-portfolio-rehearsal.test.js:2797`/`:2818` `remainingSamePrefixEntries: 1` concurrent-temp pair; r03 passes **20/20** standalone and passed in this final run. |
| root `npm test --workspaces --if-present` | **exit 1 — 26 workspace summaries, 4499 tests / 4422 pass / 5 fail / 72 skipped / 0 cancelled** (~305 s summed). Same five local-runtime failures as above (v10-r01 branch, r03 concurrent-temp pair, r05 stale fingerprint pair); the other 25 workspaces are green, and all 8 new tests passed in the local-runtime block. |
| `node scripts/secret-scan.mjs` | **passed: 1916 tracked text files, 0 findings** (after staging the three new files), exit 0 |
| `git diff --check` / `git status --short` | no whitespace error; only the three new scope files (the full-suite rewrite of `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored from HEAD and is not committed) |

> **Note:** the full local-runtime suite is **not green at this base**, but none of the three final-run failures touches this slice: all are fixed, pre-existing conditions (one branch-sensitive assertion that cannot pass on a worker branch; two stale `runWatchdog.js` fingerprints). The root run's two extra r03 failures are a concurrent-temp-directory condition that passes 20/20 standalone; r03 passed in the final local run. The route's 40 tests and all 8 new validation tests are green.

## 8. Limits

- New tests are in-process handler-level tests (Hono `app.request()`) with fake auth/owner/resolver/collector/clock and synthetic in-memory sources — no SQLite, filesystem, network, spawn, vendor credential, real user data or browser.
- The route remains **unwired**; this validation does not prove an end-to-end session/IdP path or client consumption.
- Scrubbing is heuristic and bounded at 4000 chars; unusual encodings/path spellings not matched by `stripLocalPaths` or credential shapes not matched by `redactSecrets` are not detected. This is a display safeguard, not a secret-storage guarantee.
- `buildBundle` remains a trusted test seam; the production default was the main path here, but production wiring was not inspected live beyond the text-level unwired note.
- Timings vary with machine load; test counts do not.

## 9. Handoff

- Lead/integrator may accept this independent validation. Commit on `swarm/v7-p106-plugin-health-route-echo-fix-validation` adds exactly the three new files; no merge, rebase, push or source edit was performed.
- w453 F1/F2 are verified fixed; no follow-up fix is requested by this validation.
