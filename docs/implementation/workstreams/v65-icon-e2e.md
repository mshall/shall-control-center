# V6.5 §5/6 — plugin icons live E2E: real Chromium pass on the full `/v3` shell (w114)

**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1, Node v24.15.0) · **not merged, not pushed**
**Branch:** `swarm/v65-icon-e2e` · **Base:** `28ff144` · **Worktree:** `.worktrees/worker-114-icon-e2e`
**Worker:** `w114-icon-e2e` (reports to lead / Integrator; never merges, pushes or edits `main`)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-icon-e2e`
**As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** the new opt-in E2E (`SHALL_V65_ICON_E2E=1`) drives the real full `/v3` shell in a temp runtime (normal sidebar → Plugins → Discover, real routes, no fetch mocks) and proves all **40 / 40** `.shall-pd-card` icons render from local `/plugin-icons/<id>.svg` in light, dark, search, group filter, Recents view filter, detail, 404/network-failure fallback and mobile 390. **One real defect was found and fixed**: Discover's internal view tabs (`All plugins` / `Favorites` / `Recently viewed`) were also caught by the app-level `data-view` route switch in `v3-client.js`, so clicking one threw Discover away instead of filtering. The E2E now covers that path. 12 screenshots + evidence JSON were generated from the final passing run.

## 1. Files changed (scope only)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | **Defect fix (4 lines)**: in `handleViewClick`, skip the app-level `data-view` route switch when `state.view === 'plugins'` and the element is a Discover-internal `data-pd-action="set-view"` control; the plugins branch then calls `handlePluginDiscoverClick` → `discoverReducer` `setView`. |
| `apps/local-runtime/test/v65-icon-live-e2e.test.js` | **New** opt-in live E2E (default skipped): full `/v3` shell → Plugins → Discover; 40 local icons; zero external requests; light/dark; search/group/Recents filters; Git + Huawei detail credit; forced 404 + aborted-network fallback; ARIA; console accounting; mobile 390. |
| `reports/evidence/v65-icon-live-e2e-2026-12-22.json` | Evidence JSON from the final passing run (`ok: true`, `defectsFoundAndFixed` included). |
| `reports/screenshots/v65-icon-live-e2e-*.png` | 12 screenshots (listed in §4). |
| `docs/implementation/workstreams/v65-icon-e2e.md` | This handoff. |

**Not edited:** `pluginDiscover.js`, `v3-style.css`, `app.js`, catalog/manifest, the 40 SVGs, other tests/docs, Swift, packaging, dependencies/lockfile. No merge, push or `main` edit. No server/watcher left running.

## 2. Defect found and fixed — Discover view tabs were hijacked by the app-level `data-view` route switch

- **Symptom:** clicking `All plugins`, `Favorites` or `Recently viewed` in Plugins → Discover (or the empty-state `Browse all plugins` action) made Discover/cards disappear instead of filtering. The click matched the generic app route handler at the top of `handleViewClick` (`if (t.dataset.view) { e.preventDefault(); setView(t.dataset.view); return; }`) **before** the `state.view === 'plugins'` branch. `setView('recents' | 'favorites' | 'all')` is not an app route; the view was replaced and `#shall-pd`/`#shall-pd-count` vanished.
- **How it was exposed:** the new live E2E's Recents view-filter check timed out waiting for `#shall-pd[data-pd-view="recents"]`. Existing VM tests called `discoverActionFromDataset`/`discoverReducer` directly, so they never saw the DOM click ordering conflict.
- **Fix (one guard, `apps/local-runtime/src/v3-client.js`):**
  ```js
  if (t.dataset.view && !(state.view === 'plugins' && t.dataset.pdAction === 'set-view')) { e.preventDefault(); setView(t.dataset.view); return; }
  ```
  Discover's internal buttons then fall through to the existing `state.view === 'plugins'` branch → `handlePluginDiscoverClick` → `discoverReducer` `discover.setView`. Only the two `data-view` uses in `pluginDiscover.js` exist and both are `data-pd-action="set-view"`; app-level `data-view` route switching elsewhere is unchanged.
- **Regression proof in this E2E:** click `Recently viewed` → `#shall-pd[data-pd-view="recents"]`, 2 cards (`huawei-cloud`, `git`) with healthy icons; click `All plugins` → `data-pd-view="all"`, 40 cards with healthy icons. The existing `v65-live-ui-e2e` live pass still passes after the fix.

## 3. What the live E2E verifies (final run, numbers from the evidence JSON)

Runtime: temp data dir, `:memory:` DB, loopback port 0, scheduler off; owner `SHALL_*` env cleared for the duration; one seeded project only (no owner data). Browser context light `1440×900`; `#v3-quick-theme` used for dark.

| Area | Verified |
| --- | --- |
| **HTTP truth** | Node fetched all 40 `/plugin-icons/<id>.svg` from the live route: 40 × 200 `image/svg+xml`, **44,722 bytes total**, served sha256 === catalog `icon.sha256` for all 40. |
| **Light (1440×900)** | Navigate sidebar `[data-sidebar-id="tool:plugins"]` → `view=plugins`; 40 cards / 8 groups; `Showing 40 of 40 plugins.`; **40/40** `data-icon-bundled`; **40/40** computed `mask-image` (and `-webkit-mask-image`) reference `…/plugin-icons/<id>.svg`; **40/40** computed `background-color === slot currentColor` (glyph is `currentColor` mask; light = `rgb(41, 35, 28)`); **40/40** lazy `<img data-icon-img>` probes complete with `naturalWidth 24` after scrolling; glyph boxes 22×22 (`display:block`), fallback `display:none`; `aria-hidden="true"`; 80 icon responses (40 unique URLs) all 200 `image/svg+xml; charset=utf-8`; 83 image requests total, **0 external image requests, 0 external requests of any kind**. |
| **Dark** | Click `#v3-quick-theme` → `data-theme="dark"`; all **40/40** still bundled, same local masks; glyph background = slot currentColor = `rgb(241, 233, 220)` (changed from light), 0 failed. |
| **Search** | `#shall-pd-search` = `git` → 4 cards (`digitalocean`, `github`, `gitlab`, `git`), all 4 icons healthy (mask + probe), count `4 of 40 plugins match “git”.`; clear → 40 healthy again. |
| **Group filter** | `local-tools` chip → 5 cards (`git`, `playwright`, `sqlite`, `blender`, `ollama`), all icons healthy, `Showing 5 of 40 plugins in Local tools.`; back to `all` → 40. |
| **View filter** | `Recently viewed` → 2 cards (`huawei-cloud`, `git`), both icons healthy; `All plugins` → 40 healthy. (This is the path that exposed the defect in §2.) |
| **Git detail** | 44px large slot `data-icon-src="/plugin-icons/git.svg"`, computed mask includes it, probe `naturalWidth 24`, glyph 24×24; credit text: `Bundled local icon: /plugin-icons/git.svg · Simple Icons 16.41.0 · CC-BY-3.0 · Git Logo by Jason Long. Served from this device only; no external request.`; links `CC-BY-3.0 → https://creativecommons.org/licenses/by/3.0/` and `Git Logo by Jason Long → https://git-scm.com/community/logos`. |
| **Huawei Cloud detail** | Title `Huawei Cloud`, 44px local `huawei-cloud.svg` icon with mask; credit: `Simple Icons 16.41.0 (parent Huawei mark) · CC0-1.0 · Simple Icons contributors … Parent Huawei mark only. No Huawei Cloud product glyph is bundled: …` (catalog `parentBrandOnly:true` note verbatim). No “Artwork is not bundled” text. |
| **Forced 404** (new context, `serviceWorkers:"block"`, route fulfils 404 for `**/plugin-icons/**`) | 100 intercepted icon requests, all 40 icon URLs hit 404; Git slot → `data-icon-failed`, mask glyph `display:none`, fallback `G` `display:block` and a visible box (11×15), slot stays `aria-hidden="true"`, card `aria-labelledby` still resolves to `Git`, open button accessible name `Git`, `role=button[name="Git"]` exists. After `#shall-pd-search` = `git` re-render: 4/4 cards marked failed, Git fallback still visible. In detail: 44px slot failed, glyph hidden, fallback `G` visible, `Git` title / `role=region` / `aria-labelledby=shall-pd-detail-title` intact. Accounting: 100 console entries, every one `Failed to load resource: the server responded with a status of 404 (Not Found)`; 100 HTTP 404 responses, all just the 40 `/plugin-icons/…` URLs; 0 page errors; 0 failed-request entries. |
| **Forced network failure** (`route.abort('failed')`, same isolated context) | 72 intercepted aborted requests; 16 slots failed after scrolling Huawei Cloud into view; Huawei slot → `data-icon-failed`, glyph hidden, fallback `H` visible (11×15), `aria-hidden` intact, card/button name `Huawei Cloud`. 72 console entries, every one `Failed to load resource: net::ERR_FAILED`; 72 request failures all `/plugin-icons/…` `net::ERR_FAILED`; 0 server responses (aborted), 0 page errors. |
| **Console accounting** | Normal desktop pass + light/dark/filters/detail: 0 console errors, 0 page errors, 0 HTTP ≥400, 0 failed requests. Mobile: same 0/0/0/0. Only the deliberately injected 404 / aborted-request passes log the browser's standard resource entries (counted, every one matched to the injected failure). |
| **Mobile 390×844 @2×** | Drawer `#v3-menu` → sidebar `[data-sidebar-id="tool:plugins"]` closes drawer and opens Discover; 40 cards; **40/40** bundled, masks, probes loaded (after scroll), currentColor `rgb(41, 35, 28)`; `innerWidth 390 === document.documentElement.scrollWidth 390`; 0 console/page/server errors, 0 external requests. |

### Screenshots (all regenerated from the final run)

`v65-icon-live-e2e-light.png` · `v65-icon-live-e2e-dark.png` · `v65-icon-live-e2e-search.png` · `v65-icon-live-e2e-group-local-tools.png` · `v65-icon-live-e2e-detail-git.png` · `v65-icon-live-e2e-detail-git-credit.png` · `v65-icon-live-e2e-detail-huawei.png` · `v65-icon-live-e2e-detail-huawei-credit.png` · `v65-icon-live-e2e-fallback-404.png` · `v65-icon-live-e2e-fallback-404-detail.png` · `v65-icon-live-e2e-fallback-network.png` · `v65-icon-live-e2e-mobile-390.png`

(Desktop 1440×900; mobile 780×1688 = 390×844 @2×. Detail-credit screenshots are scrolled to the credit line so the CC-BY / parent-mark attribution is visible.)

## 4. Verification commands and observed results (this worktree, 2026-12-22)

```bash
# default mode: skips (no browser, no evidence written)
node --test apps/local-runtime/test/v65-icon-live-e2e.test.js
# tests 1 · pass 0 · fail 0 · skipped 1 (opt-in live GUI)

# live pass (final run): writes the evidence JSON + 12 screenshots
SHALL_V65_ICON_E2E=1 \
SHALL_V65_ICON_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V65_ICON_E2E_EVIDENCE=reports/evidence/v65-icon-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-icon-live-e2e.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · ~25.0 s · browser 161.0.8219.4
# diagnostic: 40 local icons; light rgb(41, 35, 28) → dark rgb(241, 233, 220); 404 fallback G; abort fallback H; mobile 390 40/40

# live UI E2E regression (ran with only SHALL_V65_LIVE_UI_E2E=1 so its tracked evidence was not rewritten)
SHALL_V65_LIVE_UI_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js
# tests 1 · pass 1 · fail 0 · ~15.6 s

# related unit suites
node --test apps/local-runtime/test/v65-plugins-ui.test.js apps/local-runtime/test/v65-icon-integration.test.js \
  apps/local-runtime/test/v65-sidebar-ui.test.js apps/local-runtime/test/v65-ui-integrations.test.js
# tests 37 · pass 37 · fail 0

# full local-runtime suite (from apps/local-runtime)
node --test --test-concurrency=1 test/*.test.js
# tests 734 · pass 721 · fail 0 · skipped 13 · ~172.6 s · exit 0
# (skips are the existing env-gated live/packaged probes incl. this new opt-in test)
```

## 5. Limits / not claimed

1. **Headless Chromium only** (desktop 1440×900 light/dark + mobile 390×844 emulation). No physical phone, screen reader, VoiceOver, native WKWebView or real OS pointer/keyboard pass.
2. **Fault injection needs service workers blocked** on the two isolated fault contexts (`serviceWorkers:"block"`), because Playwright `page.route` does not intercept requests handled by the app service worker. The normal light/dark/filter/detail/mobile passes keep the app service worker enabled. No fetch mocks are used: only `/plugin-icons/*` is forced to 404 / aborted.
3. The deliberate 404 / aborted-request contexts necessarily emit the browser's standard `Failed to load resource` console entries (100 and 72 respectively, counted; every entry matches the injected failure). The normal passes assert zero console errors. `pageerror` is 0 in all passes.
4. **Zero external request** is a live-run observation (all request types asserted against the loopback origin; 83 image requests, 0 external), not a CSP guarantee. `v3-shell` has no restrictive CSP for assets.
5. Screenshots are viewport captures of the real `#v3-view` scroll container (no pixel-diff baseline or visual-regression threshold is claimed). Detail-credit screenshots are scrolled to the credit paragraph.
6. Attribution/licence truth is asserted against the live `/api/v1/plugins/catalog` payload plus explicit Git CC-BY-3.0 (`Git Logo by Jason Long`) and Huawei parent-mark specifics; not a legal opinion. Brand marks remain their owners' trademarks.
7. The product change is only the `handleViewClick` guard for Discover's `data-pd-action="set-view"` controls. Other app-level `data-view` consumers outside Discover were not re-audited; `pluginDiscover.js` has only those two `data-view` usages. A future Discover-internal `data-view` control without `data-pd-action="set-view"` would need the same treatment.
8. Not exercised here: the icon detail "close" button click (Escape is used), favorites view (Recents is used for the view filter), grid layout with icons, reduced motion, RTL/Arabic, high-contrast/midnight themes, and the root `npm test --workspaces` aggregate. The pre-existing `v65-icon-integration` and `v65-plugins-ui` suites cover HTTP auth/304/traversal and reject untrusted icon URLs.

## 6. Rollback

`git revert <commit>` (or drop the changed `v3-client.js` guard, the new test, the evidence JSON, the 12 screenshots and this doc). The only product-code change is the one guarded condition in `handleViewClick`; no other source, config or dependency changed.

## 7. Re-run (from the worktree root)

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-114-icon-e2e
SHALL_V65_ICON_E2E=1 \
SHALL_V65_ICON_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V65_ICON_E2E_EVIDENCE=reports/evidence/v65-icon-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-icon-live-e2e.test.js
```
