# V7.1 H01–H08 — SW-487 independent Help-anchor audit: Release Provenance (w439) + Context Quality (w457)

> **Status:** **INDEPENDENT READ-ONLY AUDIT · STATIC + VM + FRESH LIVE INVENTORY RERUN · FINDINGS (F1 Medium OPEN, F2 Low OPEN; F3 evidence-freshness RESOLVED by SW-494 refresh; 2 inherited low/info a11y observations) — NO source edits, NO self-review, NO release GO**
>
> **Task:** SW-487 / H01–H08 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w487-help-new-ui-audit`
> **Branch:** `swarm/v7-help-new-ui-anchors-audit` · **Worktree:** `.worktrees/worker-487-help-new-ui-audit`
> **Base:** `3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Chromium 161.0.8219.4
> **Refreshed by SW-494 / H08** (`w494-help-inventory-refresh`, base `45713ed2`, 2026-12-23): inventory counts, static hook-table pins and F3 state only — no re-audit, no content review, F1/F2 stay OPEN.

**Original scope (w487):** three NEW files only (`v10-help-new-ui-anchors-audit.test.js`, this handoff, `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json`). No product source, no help source, no existing test/evidence edited. **SW-494 refresh:** the same three files were updated in place for the refreshed counts after the w478 Project Health UI merged; no product source or help content was touched. No merge/push.

---

## 1. Verdict at a glance

| Question | Result |
|---|---|
| Do the new controls have rendered selector hooks? | **YES** — 3 controls in `settings:build` / `settings:v7-controls`, all in `HELP_HOOK_SPECS_EXPANDED` → `data-help-id="diagnostics.check"` (`self`, `data-help-id`) |
| Are the anchored articles real (no dead anchor)? | **YES** — `diagnostics.check` → `errors-troubleshooting#recovery` exists EN+AR; all 117 distinct expanded helpIds resolve to real entries+anchors |
| Does contextual help work without external network? | **YES for the embedded entry** — resolves/renders in a VM whose `fetch` throws (0 calls); no external URL; Help block only calls the 4 relative local `/api/v1/help/*` routes |
| Are the recorded H08 inventory counts current? | **YES after the SW-494 refresh** — committed inventory at base `45713ed2` is **931 / 893 / 38 (95.92%, RED)** with **98** `?` triggers; it includes the 3 w487-audited controls and the 2 w478 Project Health controls. The earlier 925/888/37 (w388) and 928/891/37 (w487 rerun at 3dd1b201) snapshots are superseded history |
| Is the new UI documented by Help content? | **NO** — 0 articles/sections/contextual entries mention Release Provenance or Context Quality; the only anchor is the generic `diagnostics.check` (read-only diagnostics), which does not describe them. **Project Health (w478, base 45713ed2) is also absent from the help source** (observed by the refresh; not re-scoped into F1) |
| Help content reviewed / release ready? | **NO** — `reviewed:false`, 18 criticalSafety articles pending, **0/18 verified**, `verifiedAt` null for all 23 articles, coverage RED, benchmark unreviewed. This audit performed **no** content review and claims **no** release readiness |
| Contextual help reachable from the new controls? | **NO** — data-only hooks: no `?` trigger is injected, no `aria-describedby`→help; `data-help-id` has no ARIA semantics (Project Health's Check button is the same pattern; `ariaDescribedByHelpControls` is still 0 with 9 described controls) |

**Bottom line:** the three w487 hooks (and the w478 Project Health Check hook) are real and resolve to a real anchor (the mechanical requirement holds), but they point at a generic diagnostics answer and the new features are undocumented in Help. Contextual help is embedded/offline but not directly reachable. The stale-inventory finding (F3) is resolved by the SW-494 refresh; F1 (Medium) and F2 (Low) stay open.

---

## 2. What the audit verified

### 2.1 The 3 new controls and their hooks

`HELP_HOOK_SPECS_EXPANDED` (v3-client.js:28596) has exactly two specs touching the two new w487-audited UIs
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

- Every selector attribute is a rendered `<button>` attribute in the real client; no section/container is hooked.
- The release selector list also names 3 pre-existing controls (`data-v7-readiness-refresh`, `data-v7-refresh`, `data-v7q-refresh`) — all button attributes; only 3 new controls are added by the w487 delta.
- No `trigger:true` on either spec → no sibling help-q button (`helpApplyExpandedHooks`). `aria-describedby` on the two check buttons points at the read-only note (`v3-v7-release-note` / `v3-v7-context-quality-note`), not at help content.
- **Static registry at the refreshed base `45713ed2`:** 18 original hook specs; **261** expanded specs / 261 unique selectors / **58** trigger specs / **117** distinct helpIds; original 15 distinct helpIds intact. (w487's base had 260 expanded specs; w478 added the single data-only spec `{ selector: '[data-v7ph-refresh]', helpId: 'diagnostics.check' }`.)
- **w478 Project Health (added after the w487 audit):** 2 rendered controls in `settings:v7-controls`: `data-v7ph-refresh` (“Check Project Health”) is self-hooked to the same generic `diagnostics.check`; `data-v7ph-project` (Project `<select>`, role combobox) is **unhooked** — `aria-describedby="v3-v7-project-health-note"` (a read-only note, not help). The select is the 38th missing hook.
- **Loaded-state disclosures are not hooked and not in the 931 snapshot:** release `data-v7release-findings` + `data-v7release-limitations`; CQ `data-v7cq-items` (incl. duplicates), `data-v7cq-route-detail`, `data-v7cq-provenance-notes`, `data-v7cq-provenance-entries`; Project Health report/unknowns/provenance/limitations content. They render only after the owner clicks Check; the H08 inventory never activates the read.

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

### 2.4 Inventory counts — refreshed and current at `45713ed2`

Committed `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` is now the **SW-494 refresh** (worker `w494-help-inventory-refresh`, branch `swarm/v7-help-h08-inventory-refresh`, base `45713ed2`, run 2026-12-23T06:39:04.687Z → 06:39:53.347Z):
**74 surfaces, 931 controls, 893 hooked, 38 missing, 95.92%, RED**, 98 `?` triggers, 384 `data-help-id` elements in final DOM. The 931 items include all 3 w487-audited controls and both w478 Project Health controls.

| Measure | w388 snapshot (`13b44d5`) | w487 rerun (`3dd1b201`) | **SW-494 refreshed (`45713ed2`)** |
|---|---:|---:|---:|
| Surfaces enumerated | 74 | 74 | **74** |
| Surfaces with controls / any hook | 73 / 69 | 73 / 69 | **73 / 69** |
| **Visible controls** | **925** | **928** | **931** |
| **Controls with data-help-id** | **888** | **891** | **893** |
| **Missing hooks** | **37** | **37** | **38** |
| Coverage | 96.00% | 96.01% | **95.92%** |
| `?` triggers | 97 | 97 | **98** |
| data-help-id elements in final DOM | 380 | 383 | **384** |
| `aria-describedby` controls / → help | 7 / 0 | 7 / 0 | **9 / 0** |
| Consequential / disabled (heuristic) | 154 / 18 | 154 / 18 | **155 / 19** |
| Status | RED | RED | **RED** |

Why the refresh moves 928/891/37 → 931/893/38: the w478 Project Health UI adds 2 controls (+1 hooked `data-v7ph-refresh` → `diagnostics.check`, +1 unhooked `<select data-v7ph-project>`), plus the documented ±1 fixture plugin-health row variance (also +1 `?`, 97→98). Missing goes 37→38 (the Project Health select only; breakdown: appearance 10, themes 9, nav 4, shell:header 3, experience-mode 3, canonical-index 3, sidebar 2, account 1, **v7-controls 1**, canonical-registry 1, account-menu 1). **settings:v7-controls now has exactly 1 missing hook**; `settings:build` has none.

Fresh run result: `tests 2, pass 2, fail 0`. Negative controls intact (baseline RED 931/893/38 → one synthetic hook 931/894/37 RED → all hooked 931/931/0 GREEN). `withHelpHook + missingHelpHooks = 931`.

**Help-source inventory** is self-consistent but a static baseline with explicit scope `not the exhaustive shipped surface list`: `inventory` has 27 screens / 80 actions (checkHelpCoverage maps 27/27 screens and 80/80 actions), method static read at `f1324b8`; it contains no Release Provenance / Context Quality screen or action (and no Project Health text).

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
| **SW-487-F1** | **Medium** | **OPEN** — help coverage/docs | **No Help Center article, section, contextual entry or search term documents Release Provenance or Context Quality.** Whole help JSON (EN+AR, 23 articles) never contains `provenance`, `release provenance`, `context quality`, `v7/release`, `v7/context`; `searchHelp('provenance')` total **0**. The only mapped anchor is the generic `diagnostics.check` → `errors-troubleshooting#recovery`, whose text covers permission/workspace/emergency/model errors and says only “read-only checks … fix the named error code”. No dead anchor, but **no feature documentation**: statuses/verified meaning, on-demand GET, currentRequirements not observed, digest caveats are all absent from Help. **Observed at 45713ed2:** the same holds for the w478 Project Health UI (no help text, generic `diagnostics.check` hook, unhooked select). |
| **SW-487-F2** | **Low** | **OPEN** — a11y/help reachability | **New controls are `data-help-id`-only:** the two new-UI specs have no `trigger:true` (no `?` sibling), and the only contextual opener is the `data-help-trigger` click handler. Both refresh buttons’ `aria-describedby` targets are the read-only notes, not help (`ariaDescribedByHelpControls: 0` across 9 described controls). `data-help-id` has no ARIA semantics. There is also no `diagnostics.check.disabled` entry for the `aria-disabled` loading state (contrast: the Stop Control `ui.stopControl.*.disabled` pattern). Impact: contextual help is not discoverable from these controls; Help Center search/contents do not document them (F1). The w478 Project Health Check button is the same pattern and its select is not hooked at all. |
| **SW-487-F3** | **Low** | **RESOLVED — SW-494 refresh** — evidence freshness | The committed H08 inventory is now refreshed at `45713ed2`: **931/893/38 (95.92%, RED)**, 98 `?`, with all 3 w487-audited controls and both w478 Project Health controls. The old 925/888/37 snapshot and the stale 925..926 / 888..889 test pins are superseded. The w487 rerun at `3dd1b201` (928/891/37) is kept as history in the evidence. See `docs/implementation/workstreams/v7-help-h08-inventory-refresh.md`. |
| SW-487-O1 | Info (Low in source) | INHERITED OPEN | **W469-O1** — Context Quality requirements KPI reads “Current prompt requirements observed” above a bold 0 while the route does not observe current requirements. From `reports/evidence/v71-p108-context-quality-ui-validation-2026-12-23.json`; source unchanged. Not a new finding. |
| SW-487-O2 | Info | INHERITED OPEN | **W469-O2** — RTL mixed-direction numeric phrases reorder (layout-only proof, no overflow). From the same w469 evidence. Not a new finding. |

**SW-494 observation (not a new SW-487 finding, no review):** Project Health (w478) is absent from the help source; its hooked button uses the generic `diagnostics.check`, its `<select>` is unhooked (`data-v7ph-project`), and `aria-describedby` only references the read-only note. Recorded in the refreshed audit evidence as `articleCoverageGap.projectHealthNotDocumented`.

Not claimed: no functional, auth, read-only or fail-closed defect was re-audited here for the new UIs (existing w439/w469/w478 evidence covers that). No content review was performed.

---

## 4. Accessibility notes

- The 3 new controls are real `<button type="button">` with readable names (“Open Release Provenance (owner only)”, “Check release provenance”, “Check Context Quality”), confirmed by the live inventory at this base. The w478 “Check Project Health” button is also a readable `<button type="button">`; the Project `<select>` is a combobox with a label.
- `aria-describedby` on the 2 w487 check buttons and on the Project Health button/select → read-only notes (not help); `ariaDescribedByHelpControls = 0` (9 described controls, 0 map to help).
- No `?` trigger is injected for the new controls (data-only specs); contextual help has no assistive-technology path from them. See **SW-487-F2**.
- Prior live measurements (cited, **not** re-run here): w439 validation recorded 195 light text nodes / 0 contrast failures, 0 nameless controls, 0 unresolved aria refs, no overflow at 1440/390, 0 targets under 24 (9 under 44 advisory); w469 CQ validation passed contrast/a11y/responsive with 2 open low/info observations; w478 Project Health UI validation is in its own evidence. No screen-reader, physical-device or WCAG certification is claimed; no new live a11y pass was run by this audit/refresh.
- The older Help Center a11y findings are previously fixed-verified (w351/w368/w371 refresh); this audit did not re-measure Help Center a11y.

---

## 5. Scope files and what was not changed

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | **w487 NEW** — 6 always-on static + Node-VM tests. **SW-494 refresh** — static pins 261/261 + Project Health spec assertion; inventory test rewritten for 931/893/38 (`freshness.committedIsStale:false`, F3 resolved). |
| `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | **w487 NEW** — this audit handoff. **SW-494 refresh** — counts/static pins/F3 refreshed. |
| `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | **w487 NEW** — machine-readable audit evidence. **SW-494 refresh** — refreshed counts, hashes, `refreshedBy`, F3 resolution, Project Health observation. |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` + its test + pinned help tests + `v10-h08-help-ui-inventory.md` | Updated by the SW-494 refresh only (see its handoff). |

**Not changed:** `v3-client.js`, `app.js`, `helpRuntime.js`, `docs/help/shall-help.v1.json`, `v3-style.css`, manifests/migrations, any other source/test/help content. No source edit, no merge/push.

H01–H08 coverage touched by this audit: **H04** contextual mapping/anchor validity, **H08** rendered hook inventory freshness, **H05/H06** honest a11y/help observations, **H03** content accuracy/review status recorded (not reviewed). **H01** runtime/bundle, **H02** walkthrough and **H07** benchmark were read only, not re-run.

---

## 6. Tests and commands

| Run | Command | Result |
|---|---|---|
| Audit test | `node --test --test-reporter=spec apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | **6 tests · 6 pass · 0 fail · exit 0** |
| Focused existing help + new-UI suite (14 files) | see w487 handoff command | **75 tests · 64 pass · 0 fail · 11 skipped (opt-in) · exit 0** |
| Combined focused suite incl. this audit (15 files) | same 14 files + `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | **81 tests · 70 pass · 0 fail · 11 skipped (opt-in) · exit 0** (~3.6 s) |
| Fresh live H08 inventory (SW-494 refresh) | `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **2 tests · 2 pass · 0 fail · exit 0** — **931 / 893 / 38 / 95.92% / RED**; 74 surfaces; 98 `?`; negative controls intact |
| Default inventory test | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **1 pass · 0 fail · 1 skipped** (live is opt-in) |
| Help coverage gate | `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — coverage FAIL failures=18; quality FAIL critical-review-missing×18; independentReview=0/18; benchmark reviewed=false |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1960 tracked text files, 0 findings (current tree only)** |

---

## 7. Limits (honest)

1. **No content review.** This is a read-only anchor/hook/inventory audit, not independent review. 18 critical articles stay pending, 0 verified; the audit does not set `verifiedAt`, does not certify accuracy, and does not claim release readiness.
2. **The refreshed inventory is the unmodified existing opt-in test**; it never clicks the Release Provenance / Context Quality / Project Health read buttons → loaded-state `<details>` / report disclosures are not in the 931 denominator. Its counts are a snapshot at `45713ed2`; the fixture has a documented ±1 plugin-health variance (the other observed run was 930/892/38, 97 `?`).
3. **No new live a11y pass.** Existing w439/w469/w478 live measurements are cited, not re-measured; no screen reader, physical device, WKWebView or Arabic bidi-copy audit.
4. The docs-coverage gap is derived from the help source JSON + local `searchHelp`/`buildHelpIndex`; it is not a copy-accuracy review.
5. **H02/H07/H03** content/walkthrough/benchmark not re-run. H08 inventory is the only live measurement taken here (plus the always-on suite).
6. The SW-494 refresh edited the committed H08 inventory evidence and the w487 audit files in place; it did not change product source, help content, or any review state.

---

## 8. Next actions for the lead

- Treat **SW-487-F1** as an open help-coverage/docs gap: add a real article section + dedicated contextual entry for Release Provenance and Context Quality describing the read-only/on-demand/currentRequirements honesty (and a Project Health entry); needs independent review before any claim.
- Treat **SW-487-F2** as an open low a11y/help reachability gap: add a narrowly-scoped contextual `?` trigger (or equivalent accessible path) and a disabled-state entry for the check buttons once real copy exists. Wire the Project Health select/report sections too, or leave them honestly counted as missing.
- **SW-487-F3 is resolved** by the SW-494 refreshed inventory (931/893/38): do not cite 925/888 or 928/891 as current, and keep H08 **RED** (38 missing).
- Keep help status **RED / unreviewed / 18 critical pending / 0 verified / not release ready**; do not self-review or claim readiness.
