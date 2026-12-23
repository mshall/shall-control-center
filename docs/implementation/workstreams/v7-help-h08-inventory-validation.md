# V7.1 H08 — SW-500 independent validation of the SW-494 refreshed help-hook inventory

> **Status:** INDEPENDENT READ-ONLY VALIDATION · COUNTS REPRODUCED — STATIC + FRESH LIVE CHROMIUM AT HEAD · 1 Low documentation finding (**SW-500-F1**, **FIXED_BY_SW-507**) · **H08 gate RED (unchanged)** · NO source edits, NO self-review, NO release GO
>
> **Task:** SW-500 / H08 / R05 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w500-h08-inventory-audit`
> **Branch:** `swarm/v7-help-h08-inventory-validation` · **Worktree:** `.worktrees/worker-500-h08-inventory-audit` · **Base:** `7afad40eeed40b8a4641d906b3e0d3ef35047a93` (`7afad40e`)
> **Re-pinned by:** SW-507 / H08 / R05 (`w507-h08-validation-pins`, branch `swarm/v7-help-h08-validation-pins`) at final main `112b62b9` — current v3-client hash after w499 + w504, plus the SW-500-F1 wording fix; see `v7-help-h08-validation-pins.md`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Headless Chromium 161.0.8219.4 · darwin arm64

**Scope:** this is a NEW validation-only slice. It validates the SW-494 refresh (`w494-help-inventory-refresh`) of the H08 rendered help-hook inventory and the refreshed w487 Help-anchor audit after the w478 Project Health UI. Files: this handoff, `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js`, and `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` — all new. **No product source, no help content, no existing test/doc/evidence, no review state was edited.** No merge or push. **SW-507 (pin refresh)** then edited this handoff, the validation test and the validation evidence JSON, fixed the one SW-500-F1 sentence in the inventory doc, and added `v7-help-h08-validation-pins.md`; no product source, help content or other existing test/evidence was edited.

---

## 1. Verdict at a glance

| Question | Result |
|---|---|
| Do the refreshed counts reproduce from the raw 931 rows? | **YES** — recomputed from `inventory.items` (not copied from `counts`): **931 controls / 893 hooked / 38 missing / 95.92% / RED**; 74 enumerated surfaces (73 with controls, 69 with any hook); 155 consequential (heuristic) / 19 disabled; sum invariant 893 + 38 = 931 holds. |
| Static hook table at the refreshed base? | **YES** — 18 original specs / 15 original distinct helpIds; **261** expanded specs / **261** unique selectors / **58** trigger specs / **117** distinct helpIds; w478 adds exactly one data-only spec `{ selector: '[data-v7ph-refresh]', helpId: 'diagnostics.check' }`; no spec names the Project Health `<select>`. |
| `?` triggers? | **YES — 98**, independently recomputed two ways with the same record set: 98 rows matching the label regex and 98 rows with a `data-help-trigger=` action (27 distinct trigger helpIds). |
| Project Health refresh hooked / select missing? | **YES** — exactly 2 `data-v7ph-*` rows in `settings:v7-controls`: “Check Project Health” is a `<button>` self-hooked to `diagnostics.check` (`data-help-id`, via self); “Project” is a `<select>` with `helpId:null` / `helpHookKind:null` and `aria-describedby="v3-v7-project-health-note"` (a read-only note, not help). The select is the **only new missing hook** and the only missing control on that surface. `settings:build` still has none. |
| The other 37 missing hooks as documented? | **YES** — missing-by-surface reproduces exactly (appearance 10, themes 9, nav 4, shell:header 3, experience-mode 3, canonical-index 3, sidebar 2, account 1, canonical-registry 1, account-menu 1 = 37); after removing the Project Health select, the surface map equals the w487 snapshot. Missing rows match the documented low-risk action classes; 9 consequential-heuristic rows (local theme/font/migration-rollback links), 0 disabled. |
| Variances? | **Documented and bounded** — w487 prior rerun 928/891/37 (96.01%, 97 `?`) → refresh +3 total / +2 hooked / +1 missing. w478 accounts for +2 total / +1 hooked / +1 missing; the remaining +1 total / +1 hooked / +1 `?` is the documented ±1 plugin-health fixture variance. The other observed run (930/892/38, 97 `?`) is documented only. Our independent HEAD rerun committed-run values 931/893/38 (98 `?`) and showed the plugin-health Available/Unavailable split flipping 4/3 → 3/4 with the set-state row count still 7 (no row-count variance). |
| Help reviewed / independent review? | **NO** — `reviewed:false`, `sourceStatus: baseline-authored-unreviewed`, v1.3.0; 23 articles / **18 criticalSafety**; **0** have `verifiedAt`; `checkHelpCoverage` **ok:false**, 18 `missing-critical-verification` failures; `auditHelpQuality` **independentReview 0/18**, 18 `critical-review-missing`; **benchmark reviewed:false** (262 queries); releaseReady false. No self-review was performed and no `verifiedAt` was set. |
| New Release / Context / Project Health help content? | **ABSENT** — whole help JSON (EN+AR) never contains `provenance`, `release provenance`, `context quality`, `project health`, `v7/release`, `v7/context`, `v7cq`, `v7release`, `v7ph`; `searchHelp('provenance')` total **0**; 0 dedicated contextual entries. All 4 hooked new-UI controls point only at the generic `diagnostics.check` → `errors-troubleshooting#recovery`; the Project select is unhooked. |
| `?` triggers for the new controls? | **NONE** — all 5 new-UI rendered rows (3 w487 + 2 w478) have no `data-help-trigger`; the label/trigger list contains no release/CQ/PH row; `ariaDescribedByHelpControls` is **0** across 9 described controls. w487 **F1 (Medium) and F2 (Low) stay OPEN**; F3 resolved by SW-494. |
| Stale pin updates across help tests? | **YES** — `v10-help-hooks-remaining` pins/accepts 930–931 / 892–893, missing 38, `?` 97–98, adds `data-v7ph-project`; `v10-help-hooks-expansion` metadata → w494/SW-494; `v10-h05-accessibility-audit` live cross-check → 931/893/38/95.92; `v10-help-new-ui-anchors-audit` → 261/261 + refreshed inventory; `v10-h08-help-ui-inventory` metadata → SW-494/45713ed2. No active assertion still expects 925/888/928/891/37/96.00–96.01; only the explicitly labelled `priorLiveRerunAt487Base` history assertions remain (928/891/37/96.01). |
| Findings? | **1 Low documentation finding (SW-500-F1), FIXED_BY_SW-507** — see §5. Counts, gate status and source are unaffected. |

**Bottom line:** the SW-494 refreshed evidence is an honest, reproducible **931 / 893 / 38 (95.92%, RED)** snapshot. Help is still unreviewed; the new UIs are still undocumented in Help and have no contextual `?` path. One Low doc-only field-name error was recorded and fixed by SW-507. **No release readiness, no self-review, no GO.**

---

## 2. What was independently recomputed (static, always-on)

The validation test re-reads the real inputs and recomputes from them instead of trusting SW-494's own test assertions:

- **Rows:** re-derives each item's hook kind from `helpId` / `ariaDescribedByHelpIds`, recomputes every `inventory.surfaces[]` count and the whole `counts` object, the 74 surfaces (73 with controls, 69 with any hook), `surfacesAllMissing` (experience-mode, appearance, themes, canonical-registry), `missingHelpHookSurfaceIds` (11 ids), the kind-family table (shell 4/59/54, view 25/413/413, settings 28/347/315, dialog 16/99/98, inline 1/13/13), consequential (155) and disabled (19). It also checks the evidence metadata (SW-494, w494, base `45713ed2`, tree, timestamps, port 61687, headless Chromium 161.0.8219.4, 1440×900 light, temp SQLite/dataDir, scheduler off, synthetic fixture) and the negative control (931/893/38 RED → 931/894/37 RED → 931/931/0 GREEN).
- **Triggers:** 98 = rows whose label/aria-label/title match the inventory's `?`/Help regex **and** 98 = rows with a `data-help-trigger=` action (same record set via set equality; 27 distinct trigger helpIds). `aria-describedby` controls = 9, of which 0 map to help. `data-help-id` elements in the final DOM = 384 (recorded measurement; not re-measured statically). Source scan = 12 `data-help-id` / 42 Help Center name occurrences in the five supporting client files.
- **Missing 38:** exact per-surface map + exact 38 rendered action list; the 37 non-Project-Health rows match the documented low-risk classes (theme/ appearance presets, font scale, logo motion, experience-mode, settings nav, registry index, canonical registry summary, account-menu settings, migration rollback); 9 carry the verb-based `consequential` heuristic, 0 are disabled. `settings:v7-controls` has 21 controls / 20 hooked / 1 missing (`data-v7ph-project`); `settings:build` has 0 missing.
- **Static hook table:** parses the real `HELP_HOOK_SPECS` (18, 15 distinct helpIds) and `HELP_HOOK_SPECS_EXPANDED` (261, 261 unique selectors, 58 triggers, 117 distinct helpIds) directly from `apps/local-runtime/src/v3-client.js`; checks the w478 spec, the 2 w487 new-UI specs (data-only, `diagnostics.check`) and that the Project Health select is not in the selector map. The refreshed w487 audit evidence pins the same static counts and the same two Project Health rows.
- **Help review state:** reads `docs/help/shall-help.v1.json` (sha256 `18287b96…`, unchanged since the w487 pin) and runs the real product helpers: `checkHelpCoverage` → `ok:false`, 18 failures `missing-critical-verification`, 23 articles / 18 critical / 27 of 27 screens / 80 of 80 actions mapped; `auditHelpQuality` → independent review **0/18**, 18 `critical-review-missing`, 1 `benchmark-unreviewed`, 262-query benchmark unreviewed, releaseReady false. The w487 review status block in the audit evidence matches and records no self-review.
- **New-UI help content / reachability:** whole-help-JSON absence sweep, `searchHelp('provenance')=0` (loose `context quality` / `project health` term searches return 7 / 12 generic term hits only — the phrase itself is absent), no dedicated entries, all 5 new-UI rows have no trigger and no aria-describedby→help; 4 hooked rows only map to generic `diagnostics.check`; F1/F2 stay OPEN and F3 is resolved.
- **Stale pins:** the five help test files carry the refreshed current pins; a line-level scan over their active `assert`/`check` lines finds no old-count (925/888/928/891/37/96.00–96.01) expectation except the two explicitly labelled prior-history assertions in `v10-help-new-ui-anchors-audit.test.js` (lines 403–404).

---

## 3. Live Chromium rerun at HEAD (opt-in, temp evidence only)

The existing unmodified opt-in harness was re-run at HEAD `7afad40e` with the evidence path redirected to a temp file:

```bash
SHALL_V10_HELP_UI_INVENTORY=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=/tmp/w500-h08-inventory-live-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

Result: **tests 2 · pass 2 · fail 0 · exit 0** (49.5 s, 2026-12-23T06:47:45.277Z → 06:48:34.553Z, Chromium 161.0.8219.4 headless 1440×900 light, dynamic loopback port 55117, temp SQLite/dataDir, loopback test IdP only, synthetic fixture, scheduler off). Temp evidence sha256 `3473b0c3…`; **not committed**. The tracked H08 evidence sha256 `28d8e033…` was **unchanged before and after** (`git status` clean for it).

**Comparison with the committed SW-494 snapshot:**

| Measure | Committed (base 45713ed2) | Independent HEAD rerun | Equal |
|---|---:|---:|---|
| Controls / hooked / missing | 931 / 893 / 38 | **931 / 893 / 38** | YES |
| Coverage / status | 95.92% / RED | **95.92% / RED** | YES |
| Enumerated surfaces | 74 | **74** | YES (surface array deep-equal) |
| Surfaces with controls / any hook | 73 / 69 | **73 / 69** | YES |
| `?` triggers | 98 | **98** | YES |
| data-help-id elements in final DOM | 384 | **384** | YES |
| aria-describedby controls / → help | 9 / 0 | **9 / 0** | YES |
| Consequential / disabled | 155 / 19 | **155 / 19** | YES |
| Negative control | RED → 894/37 RED → 931/0 GREEN | **identical** | YES |

The per-row hook/class vector equals as a multiset. The 30 rows that differ textually are only per-run fixture nonces/timestamps (goal/prompt/conversation ids, revision time) and the plugin-health Available/Unavailable split labels (4/3 → 3/4; set-state row count still 7). **No hook, helpId, missing-hook or surface count changed.** The committed H08 run recorded `ok:true` at 45713ed2; the w500 HEAD run at 7afad40e records `ok:true` with the same counts (then only the w484 server-side update-signing gate files differed from 45713ed2, and the v3-client hash equalled the w487 pin).

**SW-507 re-pin after w499 + w504:** w499 (commit `1cec2c5e`, merged `bccf034e`) changed `v3-client.js` by 14 lines (12+/2−) of low UI cleanup — fail-closed release-payload validation (unverified-package must carry `help_packaging_unverified`; report checks must be non-empty with unique ids) and the Context Quality requirements KPI wording (`not observed`) — producing `dc12b5cc…`. w504 (commit `14cd727a`, merged `112b62b9`) then changed `v3-client.js` by 74 lines (73+/1−) for Project Health UI W491-O1 status/severity honesty (`v7PhCheckedPayload` derives/cross-checks reasons, dimensions and summary/freshness counters), producing the final `6ca115a9…` (2,509,193 bytes). Neither change added/removed a DOM control or changed a hook spec, help id or the help source. The w487 audit evidence keeps its historical `394c5969…` pin (not rewritten). SW-507 fast-forwarded to `112b62b9`, re-pinned `VALIDATION.pinnedInputs` to current actual (all seven recorded input hashes), kept counts/hook table unchanged (931/893/38; 18/15/261/261/58/117), made the opt-in live wrapper variance-aware for the documented ±1 Git-plugin fixture variance only, and re-ran it — **10/10 pass**.

The validation test also contains an opt-in wrapper (`SHALL_H08_INVENTORY_VALIDATION_LIVE=1`) that runs this same unmodified harness against a fresh `mkdtempSync` evidence path, compares it to the committed snapshot and asserts the tracked evidence sha is unchanged. Default runs skip it with an explicit opt-in reason.

---

## 4. Variances and the measured gaps (not findings)

- **±1 fixture plugin-health variance:** documented in the w494 handoff (§3 measurement limits), the H08 inventory doc (§7 limit 3) and accepted ranges in `v10-help-hooks-remaining.test.js` (total 930–931, hooked 892–893, `?` 97–98, missing 38). The other observed run (930/892/38, 97 `?`) has no separate committed artifact. Our HEAD rerun produced the committed 931/893/38 (98 `?`); it reproduced only its mechanism (plugin-health Available/Unavailable split flipped 4/3 → 3/4, total 7 unchanged). Missing stays 38 in all recorded runs.
- **Loaded-state content is out of scope of the denominator:** the harness never clicks Release Provenance / Context Quality / Project Health "Check" buttons; loaded report/limitations/<details> content is not in the 931 snapshot (covered by the respective UI tests). Headless only; no screen reader, physical display, WKWebView, mobile, dark or Arabic pass; bounded dialog set; `consequential` is heuristic; source scan is supporting only.
- **No help content review:** this validation does not certify copy; 18 critical articles remain pending independent review, 0 verified, coverage RED, benchmark unreviewed.

---

## 5. Finding

| ID | Severity | State | Finding |
|---|---|---|---|
| **SW-500-F1** | **Low** | **FIXED_BY_SW-507** — documentation accuracy | The refreshed H08 inventory doc `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` §1 (line 35) said the 38 missing hooks “are listed by surface in `counts.missingHelpHookSurfaceIds` and `counts.missingBySurface`”. The committed H08 evidence has `counts.missingHelpHookSurfaceIds` (11 ids) but **neither `counts.missingBySurface` nor `inventory.coverage.missingBySurface`**. Per-surface missing counts exist as `inventory.surfaces[].missingHelpHooks` (sum 38, reproduces the documented table exactly); only the w487 audit evidence separately carries a derived `inventory.currentLiveRerun.missingBySurface`. **Impact:** a reader looks up a field absent from the evidence; **counts and gate status are unaffected**. **Fixed (doc-only):** SW-507 now points that sentence at `inventory.surfaces[].missingHelpHooks`; the validation test asserts the absent `counts.missingBySurface` reference is gone. |

No product, help, auth, fail-closed or gate defect was found in this slice; the counts and static tables reproduce. The only other w487 items are inherited open observations (W469-O1/O2, not re-audited here).

---

## 6. Files and verification

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **NEW** — 9 always-on static validation tests (plus 1 opt-in live wrapper, skipped by default). No source edit; reads the real evidence/help/client inputs. SW-507: all seven recorded input hashes are recomputed, the AUDIT-vs-VALIDATION v3-client divergence is asserted with the w499 + w504 notes, the SW-500-F1 case asserts the doc fix, and the opt-in live wrapper accepts only the documented ±1 Git-plugin fixture variance (missing fixed at 38, all other surfaces/rows strict). |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | **NEW** — machine-readable validation evidence: pinned input hashes, recomputed counts, missing table, Project Health rows, static pins, help-review state, live-rerun comparison, stale-pin result, finding SW-500-F1, limits. SW-507: `pinRefresh` block (w499 → w504 commit sequence); v3-client and inventory-doc pins refreshed to final actual; SW-500-F1 `FIXED_BY_SW-507`; `headDelta` records the w499 + w504 changes. |
| `docs/implementation/workstreams/v7-help-h08-inventory-validation.md` | **NEW** — this handoff (SW-507 addendum and corrected §3/hash claim). |
| `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | SW-507 fixed the one SW-500-F1 sentence at line 35 to name the real `inventory.surfaces[].missingHelpHooks` location. |
| `docs/implementation/workstreams/v7-help-h08-validation-pins.md` | **NEW** — SW-507 pin-refresh record: stale pin, w499 + w504 diffs, AUDIT-vs-VALIDATION cross-pin, live variance, verification, limits. |

| Run | Command | Result |
|---|---|---|
| Validation test (default, static) — SW-507 re-run | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 9 pass · 0 fail · 1 skipped (opt-in live) · exit 0** |
| Validation test + live wrapper — SW-507 re-run at `112b62b9` | `SHALL_H08_INVENTORY_VALIDATION_LIVE=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 10 pass · 0 fail · 0 skipped · exit 0** (spawns the real inventory harness; ~63.5 s) — accepts only the documented ±1 Git-plugin fixture variance; missing stays 38 |
| Raw opt-in inventory rerun at `112b62b9` (temp evidence only) | see §3 command | **2 tests · 2 pass · 0 fail · exit 0** — observed variant 930/892/38 (95.91%, 97 `?`); committed snapshot remains 931/893/38 (95.92%, 98 `?`) |
| Focused help suite (the 15 files from the w494 handoff) — SW-507 re-run | `node --test --test-reporter=spec <those 15 paths>` | **tests 81 · pass 70 · fail 0 · skipped 11 (opt-in) · exit 0** |
| Combined focused help suite incl. this validation test — SW-507 re-run | the same 15 files + `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **tests 91 · pass 79 · fail 0 · skipped 12 (opt-in) · exit 0** |
| Help coverage gate | `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — coverage failures=18; independentReview 0/18; benchmark reviewed=false; quality critical findings 36; release gate FAIL |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1996 tracked text files, 0 findings (current tree only)** |

---

## 7. Limits (honest)

1. Static validation is read-only: it recomputes the counts/tables from the committed evidence and re-parses the real client/help sources; it does not re-run help content review or certify copy.
2. The committed inventory is a snapshot at `45713ed2`; the w500 validation base `7afad40e` added the w484 server-side update-signing gate but no change to the five rendered client files. After w499 (`bccf034e`, 14 lines low UI cleanup) and w504 (`112b62b9`, 74 lines Project Health UI status/severity honesty) `v3-client.js` is the only rendered client file changed since `45713ed2`, final sha256 `6ca115a9…`; neither change added/removed a DOM control or changed a hook spec or help id. SW-507 re-pinned its final hash, fast-forwarded to `112b62b9`, and re-ran the live wrapper — **10/10**, accepting only the documented ±1 Git-plugin fixture variance.
3. The live run is headless Chromium 161.0.8219.4 at 1440×900 light only, temp SQLite/dataDir, loopback test IdP only, synthetic fixture — no physical display, WKWebView, screen reader, mobile viewport, dark or Arabic bidi pass; bounded dialog set; `consequential` heuristic; source scan supporting only. Loaded-state report content is not in the 931 denominator.
4. The documented ±1 fixture variance (930/892/38, 97 `?`) was independently reproduced at `112b62b9` (and 932/894/38 was observed once at `725cb77c`). It is the Git connector row in `view:plugins:discover`: “Unavailable for this connection” (disabled, grant help + one extra grant trigger) vs “Retry health check” (enabled, `diagnostics.check` help). Missing stays 38 and all other surfaces/rows match strictly. SW-507 made the opt-in live wrapper variance-aware only for these documented Git-plugin rows; the committed snapshot stays strict at 931/893/38.
5. No help content review was performed; `reviewed:false`, 18 critical pending / 0 independent, coverage RED, benchmark unreviewed; this validation sets no `verifiedAt` and claims no release readiness or self-review.
6. H01–H03/H05–H07 were not re-run; only H08 inventory/count/static/help-review-state checks and the w487 audit facts were validated. No source, help content, existing evidence/test, manifest/migration or review state was changed. SW-507 (pin refresh) edited only this validation's test/evidence/handoff, the inventory doc SW-500-F1 sentence and the new pin-refresh doc. The w487 audit evidence keeps its historical v3-client pin; pins are exact only for `112b62b9` plus the SW-507 commit.

---

## 8. Next actions for the lead

- Treat **931/893/38 (95.92%, RED)** as reproduced and current at HEAD; do not quote 925/888/37 or 928/891/37 as current.
- **SW-500-F1 is fixed** (Low, doc-only, `FIXED_BY_SW-507`): the inventory doc now names `inventory.surfaces[].missingHelpHooks`; the validation test asserts the absent `counts.missingBySurface` reference is gone.
- Keep **SW-487-F1 (Medium, OPEN)**, **SW-487-F2 (Low, OPEN)** and the Project Health docs/reachability gap: add dedicated Help content + accessible contextual `?` triggers in a separate help-content slice, then re-run the inventory.
- Keep help status **unreviewed / 18 critical pending / 0 independent / coverage RED / benchmark unreviewed / releaseReady false**; do not self-review or claim readiness.
