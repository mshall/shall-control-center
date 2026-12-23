# V7.1 H01–H08 — SW-487 independent Help-anchor audit: Release Provenance (w439) + Context Quality (w457)

> **Status:** **INDEPENDENT READ-ONLY AUDIT · STATIC + VM + FRESH LIVE INVENTORY RERUN · FINDINGS (3 open help/evidence gaps; 2 inherited low/info a11y observations) — NO source edits, NO self-review, NO release GO**
>
> **Task:** SW-487 / H01–H08 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w487-help-new-ui-audit`
> **Branch:** `swarm/v7-help-new-ui-anchors-audit` · **Worktree:** `.worktrees/worker-487-help-new-ui-audit`
> **Base:** `3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Chromium 161.0.8219.4

**Scope:** three NEW files only (`v10-help-new-ui-anchors-audit.test.js`, this handoff, `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json`). No product source, no help source, no existing test/evidence edited. No merge/push.

---

## 1. Verdict at a glance

| Question | Result |
|---|---|
| Do the new controls have rendered selector hooks? | **YES** — 3 controls in `settings:build` / `settings:v7-controls`, all in `HELP_HOOK_SPECS_EXPANDED` → `data-help-id="diagnostics.check"` (`self`, `data-help-id`) |
| Are the anchored articles real (no dead anchor)? | **YES** — `diagnostics.check` → `errors-troubleshooting#recovery` exists EN+AR; all 117 distinct expanded helpIds resolve to real entries+anchors |
| Does contextual help work without external network? | **YES for the embedded entry** — resolves/renders in a VM whose `fetch` throws (0 calls); no external URL; Help block only calls the 4 relative local `/api/v1/help/*` routes |
| Are the recorded H08 inventory counts current? | **NO — committed inventory is stale by 3 controls.** Committed **925 / 888 / 37** at base `13b44d5` (w388) has 0 new-UI controls; fresh live rerun at this base is **928 / 891 / 37 (96.01%, RED)** with exactly the 3 new controls added |
| Is the new UI documented by Help content? | **NO** — 0 articles/sections/contextual entries mention Release Provenance or Context Quality; the only anchor is the generic `diagnostics.check` (read-only diagnostics), which does not describe them |
| Help content reviewed / release ready? | **NO** — `reviewed:false`, 18 criticalSafety articles pending, **0/18 verified**, `verifiedAt` null for all 23 articles, coverage RED, benchmark unreviewed. This audit performed **no** content review and claims **no** release readiness |
| Contextual help reachable from the new controls? | **NO** — data-only hooks: no `?` trigger is injected, no `aria-describedby`→help; `data-help-id` has no ARIA semantics |

**Bottom line:** the three hooks are real and resolve to a real anchor (the mechanical requirement holds), but they point at a generic diagnostics answer and the two features are undocumented in Help. Contextual help for them is embedded/offline but not directly reachable; recorded inventory counts are stale by 3.

---

## 2. What the audit verified

### 2.1 The 3 new controls and their hooks

`HELP_HOOK_SPECS_EXPANDED` (v3-client.js:28596) has exactly two specs touching the two new UIs
(v3-client.js:28721–28722):

```js
{ selector: '[data-v7-readiness-refresh], [data-v7-refresh], [data-v7q-refresh], [data-v7release-refresh], [data-v7release-open]', helpId: 'diagnostics.check' },
{ selector: '[data-v7cq-refresh]', helpId: 'diagnostics.check' },
```

| UI | Surface | Control (live inventory row) | Selector | helpId | Hook |
|---|---|---|---|---|---|
| Release Provenance (w439) | `settings:build` | button “Open Release Provenance (owner only)”, action `data-v7release-open=1` | `[data-v7release-open]` | `diagnostics.check` | data-help-id, self, no `?` |
| Release Provenance (w439) | `settings:v7-controls` | button “Check release provenance”, id `v3-v7-release-refresh` | `[data-v7release-refresh]` | `diagnostics.check` | data-help-id, self, no `?` |
| Context Quality (w457) | `settings:v7-controls` | button “Check Context Quality”, id `v3-v7-context-quality-refresh` | `[data-v7cq-refresh]` | `diagnostics.check` | data-help-id, self, no `?` |

- Every selector attribute is a rendered `<button>` attribute in the real client (`v3-client.js:13250`, `14413`, `14806`); no section/container is hooked.
- The release selector list also names 3 pre-existing controls (`data-v7-readiness-refresh`, `data-v7-refresh`, `data-v7q-refresh`) — all button attributes; only 3 new controls are added by the delta.
- No `trigger:true` on either spec → no sibling help-q button (`helpApplyExpandedHooks`). `aria-describedby` on the two check buttons points at the read-only note (`v3-v7-release-note` / `v3-v7-context-quality-note`), not at help content.
- Static registry at this base: 18 original hook specs; **260** expanded specs / 260 unique selectors / **58** trigger specs / **117** distinct helpIds; original 15 distinct helpIds intact.
- **Loaded-state disclosures are not hooked and not in the 928 snapshot:** release `data-v7release-findings` + `data-v7release-limitations`; CQ `data-v7cq-items` (incl. duplicates), `data-v7cq-route-detail`, `data-v7cq-provenance-notes`, `data-v7cq-provenance-entries`. They render only after the owner clicks Check; the H08 inventory never activates the read.

### 2.2 The anchor is real (no dead anchor)

- `HELP_EXTRA_ENTRIES['diagnostics.check']` is an embedded contextual entry: `slug: errors-troubleshooting`, `anchor: recovery`, `tier: routine`, EN + AR title/answer, and it does not shadow a pure contextual id.
- `getHelpArticle(index, 'errors-troubleshooting', 'en'|'ar')` returns a real article with a real `recovery` section in both locales. EN heading: “Run read-only diagnostics”; it says to use Settings Diagnose Shall and runtime diagnostics for read-only checks.
- Independent sweep: **all 117 distinct helpIds** in the expanded hook table resolve to a contextual entry with EN+AR and a real source section; **0** missing entry, **0** missing locale, **0** missing anchor. The legacy 15 ids also resolve.

### 2.3 Contextual help is embedded/offline — no external

- `HELP_EXTRA_ENTRIES` is embedded in `v3-client.js` (no network): the registry slice has **0** `http(s)://`, **0** `fetch(`/XHR/WebSocket.
- Node VM with the real client source and a `fetch` that always throws: `helpContextualEntry('diagnostics.check')` resolves, and `openHelpContextual('diagnostics.check')` with Help already open moves state to `{view:'contextual', slug:'errors-troubleshooting', anchor:'recovery'}` with **0 fetch calls**.
- `helpContextualHtml()` renders the exact reference `errors-troubleshooting#recovery`, the EN/AR title from embedded data, and the real anchor link `data-help-context-article="errors-troubleshooting#recovery"`; **0** external URLs. Locale switch to `ar` made **0** further network calls.
- The whole Help UI block has exactly **4** `api()` call sites, all relative same-origin local routes: `/api/v1/help/status`, `/api/v1/help/bundle`, `/api/v1/help/article`, `/api/v1/help/search`; **0** external URL.
- Note: opening the Help Center itself still reads the local runtime's help source (not offline-packaged, source checkout); “offline” here means no external network, not a packaged help bundle. This audit does not change packaging.

### 2.4 Inventory counts current — committed is stale, fresh live rerun at this base

Committed `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (w388, base `13b44d5`, 2026-12-23T02:34Z):
**74 surfaces, 925 controls, 888 hooked, 37 missing, 96%, RED**, 97 `?` triggers, 380 data-help-id elements in final DOM. Its 925 items contain **0** of `data-v7release-open=1`, `data-v7release-refresh`, `data-v7cq-refresh` → it predates w439 (merge `dd407526`) and w457 (merge `3dc3f85c`).

Fresh live re-run of the **unmodified** opt-in H08 inventory at base `3dd1b201` (temp SQLite/dataDir, loopback test IdP, synthetic fixture, Headless Chromium 161.0.8219.4 at 1440×900 light; 2026-12-23T06:26:02Z → 06:27:04Z; `tests 2, pass 2, fail 0`):

| Measure | Committed (13b44d5/w388) | Fresh live at 3dd1b201 | Delta |
|---|---:|---:|---:|
| Surfaces enumerated | 74 | 74 | 0 |
| Surfaces with controls / any hook | 73 / 69 | 73 / 69 | 0 |
| **Visible controls** | **925** | **928** | **+3** |
| **Controls with data-help-id** | **888** | **891** | **+3** |
| **Missing hooks** | **37** | **37** | **0** |
| Coverage | 96.0% | **96.01%** | +0.01 pt |
| `?` triggers | 97 | 97 | 0 |
| data-help-id elements in final DOM | 380 | 383 | +3 |
| Consequential / disabled (heuristic) | 154 / 18 | 154 / 18 | 0 |
| Status | RED | RED | unchanged |

The +3 are exactly the three new controls; live rows show `helpId:"diagnostics.check"`, `helpHookKind:"data-help-id"`, `helpHookVia:"self"` for all three. Negative controls still hold (one synthetic hook 892/36/RED; all hooked 928/0/GREEN). `withHelpHook + missingHelpHooks = 928`.

The 37 missing controls are unchanged and all outside the new UI: appearance 10, themes 9, settings nav 4, shell header 3, experience-mode 3, canonical-index 3, sidebar 2, account 1, canonical-registry 1, account-menu 1. **settings:v7-controls and settings:build have no missing hook.**

**Help-source inventory** is self-consistent but a static baseline with explicit scope `not the exhaustive shipped surface list`: `inventory` has 27 screens / 80 actions (checkHelpCoverage maps 27/27 screens and 80/80 actions), method static read at `f1324b8`; it contains no Release Provenance / Context Quality screen or action.

### 2.5 Help content review status (unchanged, honest)

| Field | Value |
|---|---|
| `reviewed` / `sourceStatus` | `false` / `baseline-authored-unreviewed` |
| articles / criticalSafety | 23 / 18 |
| critical with `verifiedAt` / any article with `verifiedAt` | **0 / 0** |
| reviewQueue | `pending-independent-review`; pending 23 articles, **18 critical** |
| `checkHelpCoverage` | `ok:false`, **18 failures = missing-critical-verification** (articles 23, screens 27/27 mapped, actions 80/80 mapped, errors 60, flags 20) |
| benchmark | `reviewed:false` |
| releaseReady / self-review | **false / none** — this audit set no `verifiedAt` and reviewed no copy |

---

## 3. Findings

| ID | Severity | State | Finding |
|---|---|---|---|
| **SW-487-F1** | **Medium** | **OPEN** — help coverage/docs | **No Help Center article, section, contextual entry or search term documents Release Provenance or Context Quality.** Whole help JSON (EN+AR, 23 articles) never contains `provenance`, `release provenance`, `context quality`, `v7/release`, `v7/context`; `searchHelp('provenance')` total **0**. The only mapped anchor is the generic `diagnostics.check` → `errors-troubleshooting#recovery`, whose text covers permission/workspace/emergency/model errors and says only “read-only checks … fix the named error code”. No dead anchor, but **no feature documentation**: statuses/verified meaning, on-demand GET, currentRequirements not observed, digest caveats are all absent from Help. |
| **SW-487-F2** | **Low** | **OPEN** — a11y/help reachability | **New controls are `data-help-id`-only:** the two new-UI specs have no `trigger:true` (no `?` sibling), and the only contextual opener is the `data-help-trigger` click handler. Both refresh buttons’ `aria-describedby` targets are the read-only notes, not help (`ariaDescribedByHelpControls: 0`). `data-help-id` has no ARIA semantics. There is also no `diagnostics.check.disabled` entry for the `aria-disabled` loading state (contrast: the Stop Control `ui.stopControl.*.disabled` pattern). Impact: contextual help is not discoverable from these controls; Help Center search/contents do not document them (F1). |
| **SW-487-F3** | **Low** | **OPEN** — evidence freshness | **Committed H08 inventory 925/888/37 predates the two new UIs.** Fresh live Chromium rerun at base 3dd1b201 gives **928/891/37 (96.01%, RED)**, with the 3 new controls self-hooked to `diagnostics.check`; `v10-help-hooks-remaining.test.js` still pins the stale committed 925..926 / 888..889. Loaded-state `<details>` summaries are not in the 928 denominator and are not hooked. |
| SW-487-O1 | Info (Low in source) | INHERITED OPEN | **W469-O1** — Context Quality requirements KPI reads “Current prompt requirements observed” above a bold 0 while the route does not observe current requirements. From `reports/evidence/v71-p108-context-quality-ui-validation-2026-12-23.json`; source unchanged. Not a new finding. |
| SW-487-O2 | Info | INHERITED OPEN | **W469-O2** — RTL mixed-direction numeric phrases reorder (layout-only proof, no overflow). From the same w469 evidence. Not a new finding. |

Not claimed: no functional, auth, read-only or fail-closed defect was re-audited here for the two UIs (existing w439/w469 evidence covers that: w439 PASS with the low nested-report finding later fixed by w468 and verified by w477; w469 PASS with the two observations above).

---

## 4. Accessibility notes

- The 3 new controls are real `<button type="button">` with readable names (“Open Release Provenance (owner only)”, “Check release provenance”, “Check Context Quality”), confirmed by the live inventory at this base.
- `aria-describedby` on the 2 check buttons → read-only notes (not help); `ariaDescribedByHelpControls = 0`. Inventory: 7 `aria-describedby` controls, 0 map to help.
- No `?` trigger is injected for the new controls (data-only specs); contextual help has no assistive-technology path from them. See **SW-487-F2**.
- Prior live measurements (cited, **not** re-run here): w439 validation recorded 195 light text nodes / 0 contrast failures, 0 nameless controls, 0 unresolved aria refs, no overflow at 1440/390, 0 targets under 24 (9 under 44 advisory); w469 CQ validation passed contrast/a11y/responsive with 2 open low/info observations. No screen-reader, physical-device or WCAG certification is claimed; no new live a11y pass was run by this audit.
- The older Help Center a11y findings are previously fixed-verified (w351/w368/w371 refresh); this audit did not re-measure Help Center a11y.

---

## 5. Scope files and what was not changed

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | **NEW** — 6 always-on static + Node-VM tests (no browser, no network). |
| `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | **NEW** — this audit handoff. |
| `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | **NEW** — machine-readable audit evidence (pins, counts, findings, limits). |

**Not changed:** `v3-client.js`, `app.js`, `helpRuntime.js`, `docs/help/shall-help.v1.json`, `v3-style.css`, manifests/migrations, the committed H08 inventory evidence, existing tests, any other doc. No source edit, no merge/push.

H01–H08 coverage touched by this audit: **H04** contextual mapping/anchor validity, **H08** rendered hook inventory freshness, **H05/H06** honest a11y/help observations, **H03** content accuracy/review status recorded (not reviewed). **H01** runtime/bundle, **H02** walkthrough and **H07** benchmark were read only, not re-run.

---

## 6. Tests and commands

| Run | Command | Result |
|---|---|---|
| New audit test | `node --test --test-reporter=spec apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | **6 tests · 6 pass · 0 fail · exit 0** |
| Focused existing help + new-UI suite (14 files) | `node --test --test-reporter=spec apps/local-runtime/test/v10-help-ui-wire.test.js apps/local-runtime/test/v10-help-hooks-expansion.test.js apps/local-runtime/test/v10-help-hooks-remaining.test.js apps/local-runtime/test/v10-h08-help-ui-inventory.test.js apps/local-runtime/test/v10-h08-help-coverage-ci.test.js apps/local-runtime/test/v10-stop-control-help-hooks.test.js apps/local-runtime/test/v10-h03-help-reaudit.test.js apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js apps/local-runtime/test/v10-help-a11y-residual.test.js apps/local-runtime/test/v10-h05-accessibility-audit.test.js apps/local-runtime/test/v10-p010-release-provenance-ui.test.js apps/local-runtime/test/v10-p108-context-quality-ui.test.js apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js` | **75 tests · 64 pass · 0 fail · 11 skipped (opt-in) · exit 0** |
| Combined focused suite incl. this audit (15 files) | same 14 files + `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | **81 tests · 70 pass · 0 fail · 11 skipped (opt-in) · exit 0** (~7.4 s) |
| Fresh live H08 inventory rerun | `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=/tmp/w487-inventory-current.json node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **2 tests · 2 pass · 0 fail · exit 0** — **928 / 891 / 37 / 96.01% / RED**; 74 surfaces; 97 `?`; negative controls intact |
| Help coverage gate | `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — coverage FAIL failures=18; quality FAIL critical-review-missing×18; independentReview=0/18; benchmark reviewed=false |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1946 tracked text files (1945 pre-stage), 0 findings (current tree only)** |

---

## 7. Limits (honest)

1. **No content review.** This is a read-only anchor/hook/inventory audit, not independent review. 18 critical articles stay pending, 0 verified; the audit does not set `verifiedAt`, does not certify accuracy, and does not claim release readiness.
2. **Fresh inventory rerun is the unmodified existing opt-in test** with evidence redirected to `/tmp`; it never clicks the Release Provenance / Context Quality read buttons → loaded-state disclosures are not in the 928 denominator. Its counts are a snapshot at this base (the fixture has a documented ±1 plugin-health variance; this run was 928/891/37).
3. **No new live a11y pass.** Existing w439/w469 live measurements are cited, not re-measured; no screen reader, physical device, WKWebView or Arabic bidi-copy audit.
4. The docs-coverage gap is derived from the help source JSON + local `searchHelp`/`buildHelpIndex`; it is not a copy-accuracy review.
5. **H02/H07/H03** content/walkthrough/benchmark not re-run. H08 inventory is the only live measurement taken here (plus the always-on suite).
6. The old committed H08 evidence file was **not** updated (new-files-only scope); F3 records the stale counts and leaves the owner of that evidence to re-run it.

---

## 8. Next actions for the lead (no work invented here)

- Treat **SW-487-F1** as an open help-coverage/docs gap: add a real article section + dedicated contextual entry for Release Provenance and Context Quality describing the read-only/on-demand/currentRequirements honesty; needs independent review before any claim.
- Treat **SW-487-F2** as an open low a11y/help reachability gap: add a narrowly-scoped contextual `?` trigger (or equivalent accessible path) and a disabled-state entry for the check buttons once real copy exists.
- Treat **SW-487-F3** as an evidence-freshness fix for the inventory owner: commit the 928/891/37 rerun and update the stale pinned 925/888 assertions; hooks themselves need no source change.
- Keep help status **RED / unreviewed / 18 critical pending / not release ready**; do not cite 925/888 or 100% coverage.
