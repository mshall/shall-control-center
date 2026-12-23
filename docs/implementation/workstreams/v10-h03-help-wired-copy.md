# V10 H03 / H07 / H08 — F-002 wired Help Center search copy (SW-337)

> **Status:** BUILT · FIXTURE_TESTED · full suite green · **not merged** — 18 critical articles still pending independent review, coverage gate still RED, benchmark still unreviewed
> **Branch:** `swarm/v10-h03-help-wired-copy` · **Worktree:** `.worktrees/worker-337-help-wired-copy` · **Base:** `7a4a719` (`7a4a71904fb061bac23fc30a5afe5924afaee7fc`)
> **Task:** SW-337 / H03 / H07 / H08 — F-002 · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · **Worker:** `w337-help-wired-copy`
>
> **Read for this slice:** `docs/implementation/workstreams/v10-h01-help-runtime.md` (w324 owner-only local GET routes),
> `docs/implementation/workstreams/v10-h01-h04-help-ui-wire.md` (w330 Help Center UI), `docs/implementation/workstreams/v10-h03-help-reaudit.md`
> (w321 F-002 finding), and `apps/local-runtime/test/v10-h03-help-reaudit.test.js`.

---

## 1. Scope files

| File | Change |
|---|---|
| `docs/help/shall-help.v1.json` | **Source version 1.2.0 → 1.3.0.** F-002 copy refreshed in `errors-troubleshooting` `how` + `no-results` (en + ar, heading included) and `models-privacy-budget` `privacy` (en + ar); `reviewNote` and the `help.search-error` inventory note updated. No structural/content additions beyond those spots. |
| `apps/local-runtime/test/v10-h03-help-reaudit.test.js` | **F-002 premise/assertions rewritten** to verify the now-wired Help runtime + UI and the accurate wired copy; version literals 1.2.0 → 1.3.0; help-prose API path count 14 → 15 (`/api/v1/help/search` added). All other tests, counts and negative controls preserved. |
| `apps/local-runtime/test/v10-h01-help-runtime.test.js` | **Premise only (lead-approved):** the three hard-coded `1.2.0` pins now use `SOURCE.version`; the cache-bump fixture uses `` `${SOURCE.version}-cache-test` `` instead of `1.2.1`. No assertions weakened. |
| `packages/shall-product/test/helpQuality.test.js` | **Premise only (lead-approved):** the stale `/not wired into this build/` assertion became positive wired/route/owner-only/no-external assertions plus a negative old-wording check; the original "no paste into Help search" negative stays. |
| `reports/evidence/v10-h03-help-reaudit-2026-12-23.json` | **Refreshed:** new source sha256/version/bytes, F-002 resolution + evidence, scan note, `refresh` block and current test results. |
| `docs/implementation/workstreams/v10-h03-help-wired-copy.md` | **NEW** — this handoff. |

**Not changed:** `app.js`, `helpRuntime.js`, `v3-client.js`, `helpCenter.js`, `helpBundle.js`, `helpQuality.js`, routes, migrations,
manifests, other tests. No merge, rebase, push or main-branch edit.

---

## 2. What changed

### F-002 premise was inverted by the w324/w330 wiring

w321 resolved F-002 when Help search had no UI; its test asserted
`/helpCenter|helpUiController|contextualHelp/.test(APP_SRC) === false` and the help copy said the search core was "not wired
into this build". At base `7a4a719`, w324 serves the owner-only read-only `/api/v1/help*` routes and w330 wires the in-app
Help Center (header/sidebar/footer openers, command palette entry, F1, search via `GET /api/v1/help/search`, owner-only 403
copy, honest unreviewed/red/not-offline-packaged banner). The F-002 premise and wording had to become true again in the
other direction: **verify the wiring exists and the copy describes it**, without overclaiming review or packaging.

### Source version: 1.2.0 → 1.3.0

Old/new structural comparison is identical: 23 articles, 18 critical, 109 en + 109 ar sections, 60 errorCodes, 20 flags,
27 screens, 80 actions, 45 interactiveEntries, 46 examples, 262 benchmark queries; article ids/titles/anchors, error-code
rows, flag labels/statuses and inventory labels unchanged. The only count that moves is the derived help-prose
`/api/v1/...` path inventory (14 → 15) because `GET /api/v1/help/search` is now cited; the re-audit test checks the new
count and that the path exists in runtime source.

### Help copy (en + ar)

| Spot | Before | After |
|---|---|---|
| `errors-troubleshooting` `how` (en+ar) | "pure offline Help Center search core exists, but it is not wired into this build… read this source directly"; "bundled source" | Instance owner opens Help Center from the **header or sidebar Help Center button, command palette, or F1**, then searches in the in-app box. Search calls only the local runtime's **owner-only, read-only `GET /api/v1/help/search`** route; **no external search or model call**; en+ar source. "This guide is not offline-packaged yet: the local runtime reads the help source from its checkout." |
| `errors-troubleshooting` `no-results` heading + text (en+ar) | heading "… (search UI not in this build yet)"; "not in this build yet (pure offline core only)" | Heading plain "When Help search finds no results"; text says Help Center search **is wired in this build, local and owner-only**, sends the query to `GET /api/v1/help/search`, shows results or recovery suggestions; **no external search, web lookup or model call**; keeps the coverage-gap reporting guidance. |
| `models-privacy-budget` `privacy` (en+ar) | "search core is local-only, and no Help search UI is wired into this build yet" | In-app, local-only, instance owner / owner-only read-only `GET /api/v1/help/search`; no external search/web/embedding/model call; no workspace content; **not offline-packaged yet**, source read from the checkout. |
| `inventory.actions[help.search-error]` note | "Pure offline search core exists (helpCenter.js); Help Center UI wiring pending." | "Help Center UI is wired: search uses the owner-only local `GET /api/v1/help/search` route; no external search; not offline-packaged yet." `availability` deliberately stays `experimental` (content unreviewed, not packaged). |
| `reviewNote` | "Help search marked as not wired in this build" | Wired Help Center search documented (owner-only local route, openers, no external search, not offline-packaged) and explicitly tied to w324/w330; pending-review + unreviewed-benchmark statements kept. |

Old not-wired wording is absent from the whole help source in both locales. The old negative claims that preceded w321
(`paste it into Help search`, locale-filter instructions, Arabic equivalents) stay absent too.

### Test updates, no weakening

- **F-002 re-audit now verifies the actual wiring:** `helpRuntime.js` registers `app.get('/api/v1/help/search' …)`; `app.js`
  imports/creates it and the `/api/v1/help*` branch runs `if (read && authIsInstanceOwner(ctx)) return null;` else the
  owner-only 403; `v3-client.js` has `openHelpCenter`, the three opener IDs, the palette entry, the F1 handler, the
  `/api/v1/help/search?${params.toString()}` call and the owner-only 403 message. Both locales must say Help Center,
  header/sidebar, command palette, F1, `GET /api/v1/help/search`, owner-only, no external search, not offline-packaged.
  Old not-wired / pure-core-only / wiring-pending strings are asserted absent (both locales), the pre-w321 `oldClaims`
  negative list is unchanged, and the inventory row note checks the new wired text. All F-001/F-003/F-004/F-005/F-007/F-008,
  the original `oldClaims`, availability/Steer and benchmark gates remain intact.
- **Version pins:** re-audit corpus + evidence asserts 1.3.0. `v10-h01-help-runtime.test.js` no longer hard-codes the current
  source version (uses `SOURCE.version`; the cache test bumps to `${SOURCE.version}-cache-test`). `helpQuality.test.js`
  now asserts the wired en text and the route/owner-only/no-external terms, keeps a negative for the old wording and the
  existing no-"paste it into Help search" negative.
- **Evidence binding:** `auditedSource` sha256
  `18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753`, version 1.3.0, bytes 406425; F-002 resolution and
  evidence refreshed; a `refresh` block records this branch/base and that review/benchmark flags were not touched.
  18 critical articles stay pending (`verifiedAt:null`, `verifiedBaseline:null`), coverage stays **RED** (18
  `missing-critical-verification`), `auditHelpQuality` stays 37 findings / 36 critical gate failures, and benchmark
  `reviewed:false` (262/262 top-1/top-3, 30/30 critical).

---

## 3. Verification (this worktree, Node v24.15.0, 2026-12-23)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-h03-help-reaudit.test.js` | **20 tests: 20 pass, 0 fail, 0 skipped** |
| Affected help harness: `node --test apps/local-runtime/test/v10-h03-help-reaudit.test.js packages/shall-product/test/helpQuality.test.js packages/shall-product/test/helpCenter.test.js packages/shall-product/test/helpBundle.test.js packages/shall-product/test/helpUiController.test.js apps/local-runtime/test/v10-help-ui-wire.test.js apps/local-runtime/test/v10-h01-help-runtime.test.js apps/local-runtime/test/v10-h03-ui-copy-accuracy.test.js` | **113 tests: 112 pass, 0 fail, 1 skipped** (the skipped one is the opt-in live Chromium Help UI test, `SHALL_V10_HELP_UI_LIVE`) |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **3368 tests: 3318 pass, 0 fail, 0 cancelled, 50 skipped, exit 0** (114.2 s). One unrelated full-suite side effect, `reports/evidence/v64-app-bundle-updater-2026-12-22.json`, was reverted and is not in this diff. |
| `node scripts/secret-scan.mjs` | **passed: 1540 tracked text files, 0 findings** |
| old/new JSON count + label comparison | structural counts equal; 0 article title/anchor changes; same 23 IDs; same error codes; 0 flag label/status changes; 0 inventory label changes; only the derived API path set is 14 → 15 |

---

## 4. Limits / remaining

- **Not independent review.** `reviewed:false`, all 18 critical articles remain `verifiedAt:null` / `verifiedBaseline:null`,
  `reviewQueue.status: pending-independent-review`; coverage gate stays RED (18 `missing-critical-verification`); quality
  audit stays 37 findings / 36 critical gate failures. Passing tests do not certify content accuracy or review.
- **Not offline-packaged.** `offlinePackaged:false`; the runtime reads the help source from its checkout. The copy says
  so explicitly and makes no installed-bundle claim. There is no external search, web lookup, embedding or model call.
- **Not merged.** Remains on `swarm/v10-h03-help-wired-copy` for the Lead/integrator; no review or benchmark flag changed.
- **Help Center coverage remains partial** (w330: 27/844 controls hooked, inventory gate RED; H04 partial). This slice
  changes copy + re-audit evidence only; it adds no UI, route or behaviour.
- **Still-open older findings untouched:** F-006 (medium), F-009 (low), F-010 (warning), R-001/R-002 (low observations).
- **Static proof only here.** No browser/live UI run was repeated; the live Help Center evidence is w330's. This slice
  asserts source wiring and documentation against the actual shipped source in the default tests.
- **Lead-approved scope extension:** only the five source-version literals in the cache test of `v10-h01-help-runtime.test.js` and the one stale
  wording assertion in `helpQuality.test.js` were changed; both were outside the initial listed scope and would otherwise
  fail after the correct help copy/version update.
