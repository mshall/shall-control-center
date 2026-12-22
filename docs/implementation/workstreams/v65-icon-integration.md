# V6.5 §5/6 — Bundled plugin icons wired: local HTTP route + Discover icon slot

**Status:** BUILT · TESTED (Node + in-process HTTP + headless Chromium smoke) · **not merged, not pushed**
**Branch:** `swarm/v65-icon-integration` · **Base:** `1900fab` · **Worktree:** `.worktrees/worker-111-icon-integration`
**Worker:** `w111-icon-integration` (reports to lead / Integrator; never merges, pushes or edits `main`)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-icon-integration`
**As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** the 40 bundled SVGs from the generated icon manifest are now live end to end. `GET /plugin-icons/:file` serves **only** allowlisted manifest basenames with SVG-safe headers; `catalog.js` now states the real bundled truth (40 bundled, **37 CC0-1.0 + 1 CC-BY-3.0 + 2 MIT**, the 7 references absent from Simple Icons 16.41.0 named honestly, Huawei Cloud = parent Huawei mark only); and the Discover cards/detail render a theme-aware `currentColor` mask glyph with a local `<img>` load probe plus an escaped letter fallback that is shown when the image fails. No external network request is made.

## Files changed (scope only)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/app.js` | Import generated manifest; build a module-level Map/Set allowlist of manifest basenames (resolved once under `packages/shall-plugins/assets/icons`); add `GET /plugin-icons/:file`; add exact manifest icon URLs to the auth-gate public set. |
| `apps/local-runtime/src/pluginDiscover.js` | `iconView` accepts only `icon.bundled === true` and `icon.url === /plugin-icons/<entry.id>.svg` (manifest URLs from `getPluginIconUrl`); `iconSlot` renders local probe `<img>` + `currentColor` CSS mask + escaped fallback; truthful icon credit (bundled attribution/licence) and icon CSS. |
| `apps/local-runtime/src/v3-client.js` | Capture-phase `error` listener on `#v3-view` marks the slot `data-icon-failed`; `markFailedPluginIcons` sweeps already-failed images after paint; no inline handler / no network. |
| `packages/shall-plugins/src/catalog.js` | Imports `icon-manifest.js`; `ICON_PACK` is now the bundled pack (counts, licences, sources, note) and every entry icon carries `bundled:true`, `url` via `getPluginIconUrl`, file, sha256, source id/version/URLs, licence + attribution; Huawei `parentBrandOnly`/note; 7-alternate source labels. |
| `apps/local-runtime/test/v65-icon-integration.test.js` | **New** — 6 tests: all-40 HTTP serve/headers/bytes/304, missing + traversal refusals, auth-gate/token behaviour, catalog honesty + HTTP catalog payload, real-catalog UI src/fallback/credit, untrusted URL rejection + fallback wiring. |
| `apps/local-runtime/test/v65-plugins-ui.test.js` | Updated the 40-row expectation from `bundled:false` to bundled truth and added URL/src assertions; hostile catalog now carries `bundled:true` + a `javascript:` URL that must still be rejected. |
| `packages/shall-plugins/test/v65-catalog.test.js` | Icon test now asserts bundled flags, local URLs from `getPluginIconUrl`, licence counts 37/1/2, honest 7-alternate sources, git CC-BY-3.0 attribution, Huawei parent mark. |
| `packages/shall-plugins/test/v65-plugin-icons.test.js` | Final "additive overlay / reference-only" test replaced with the reconciled bundled-truth test (lead-authorized). The other seven tests (manifest coverage, SVG shape, sizes/hashes, licences, alternate sources, Huawei, provenance) are unchanged. |
| `docs/implementation/workstreams/v65-plugin-icons.md` | Lead-authorized addendum: catalog overlay is now merged/wired. |
| `docs/implementation/workstreams/v65-icon-integration.md` | This handoff (new). |

**Not edited:** `v3-style.css` (the icon CSS lives in `pluginDiscoverCss()`, which the client already injects), `icon-manifest.js`, the 40 SVGs, build script, dependencies/lockfile, other docs, Swift, `main`. No merge/push. No dev server or watcher left running.

## 1. HTTP contract — `GET /plugin-icons/:file`

Implementation is in `apps/local-runtime/src/app.js` (module constants near the V3 static assets; route beside the other V3 static routes).

- **Allowlist is the generated manifest, not a path expression.** At module load, for each `ICON_MANIFEST` record: require `file` to match `/^[a-z0-9][a-z0-9-]*\.svg$/`, require `icon.url === ICON_URL_PREFIX + file`, resolve once under `resolve(SOURCE_ROOT, ICON_ASSETS_DIR)` (`packages/shall-plugins/assets/icons`), reject anything whose dirname is not that assets dir, require a regular file, read bytes once into a `Map<basename, { bytes, sha256 }>`. A request filename is only a `Map.get(...)` lookup; it is never joined/resolved/read. Only files present on disk at boot are served (missing manifest assets fall back to the UI letter; no throw).
- **Unknown / wrong-case / suffix / subdirectory / encoded traversal** → JSON `404 {"error":"not found"}`. No directory listing, no alternate extension, no path echo. Hono's single `:file` segment also refuses `/` and decoded-slash input before the handler.
- **Headers on 200 / 304:**

| Header | Value |
| --- | --- |
| `content-type` | `image/svg+xml; charset=utf-8` |
| `x-content-type-options` | `nosniff` |
| `content-security-policy` | `default-src 'none'; sandbox` |
| `cache-control` | `public, max-age=3600` |
| `etag` | `"sha256-<first 32 hex of the manifest sha256>"` |

- **Validated caching:** matching `If-None-Match` returns `304` with empty body and the same cache/CSP headers; any other tag returns `200`. The filename is not content-addressed, so this is deliberately not `immutable`; a regenerated SVG changes its digest/ETag (max age 1 h).
- **Auth:** `authPublicPaths` is still an exact-path set. The middleware additionally admits `path ∈ PLUGIN_ICON_PUBLIC_PATHS` (exactly the 40 manifest URLs whose file was read). So with the V6.4 auth gate on, `/plugin-icons/git.svg` is 200 without a session while `/api/v1/plugins/catalog`, `/api/v1/plugins/adapters/status`, any unknown `/plugin-icons/*` path and traversal attempts still get 401. `SHALL_API_TOKEN` only fences `/api/*`, so icons are also available to plain `<img>`/CSS-mask loads without a bearer header. Host/origin/cross-site/identity-header fences are unchanged.
- Tests observed all 40: status 200, exact bytes = disk = manifest sha256, headers above, conditional 304. Traversal probes (`..%2f`, `%2e%2e%2f`, backslash, `%2F`, NUL, suffix, wrong case, nested paths) never returned 200/SVG and never leaked repo/manifest source text.

## 2. Catalog truth (replacing the stale "reference only" snapshot)

`packages/shall-plugins/src/catalog.js` imports `ICON_PACK`, `ICON_SOURCES`, `getPluginIcon`, `getPluginIconUrl` from the generated `icon-manifest.js`:

- `CATALOG.iconPack` / exported `ICON_PACK`: `bundled:true`, `count:40`, `bundledCount:40`, `fallbackCount:0`, `urlPrefix:'/plugin-icons/'`, `licenseCounts {CC0-1.0:37, MIT:2, CC-BY-3.0:1}`, `bySource {simple-icons-16.41.0:33, simple-icons-12.0.0:5, boxicons-brands-1.2.4:1, tabler-icons-1.2.53:1}`, full attribution + `sources`. The catalog export overrides only the generated pack's now-stale "not wired" note.
- Every entry icon: `bundled:true`, `url === getPluginIconUrl(entry.id) === /plugin-icons/<id>.svg`, `file`, `bytes`, `sha256`, `reference`, `slug`, `source` (human label), `sourceId/package/version/slug/url`, `license`, `licenseUrl`, `attribution`, `attributionUrl`, `status:'bundled'`.
- **Accurate 7 alternate sources:** `aws`, `microsoft-azure`, `azure-devops`, `slack`, `playwright` → Simple Icons 12.0.0; `microsoft-teams` → Boxicons Brands 1.2.4 (MIT); `onedrive` → Tabler Icons 1.2.53 (MIT). No `16.41.0` source string remains on those 7; the other 33 are Simple Icons 16.41.0.
- **Licence truth:** `git` = **CC-BY-3.0**, attribution `Git Logo by Jason Long` with link to git-scm logos; `microsoft-teams` / `onedrive` = **MIT**; the other 37 = CC0-1.0.
- **Huawei Cloud:** `reference:'simple-icons:huawei'`, `bundled:true`, `status:'parent-brand-reference'`, `parentBrandOnly:true`, and the manifest note "Parent Huawei mark only. No Huawei Cloud product glyph is bundled…". No product glyph was invented. It is the only entry with `parentBrandOnly`.
- `getCatalogSnapshot()` and `GET /api/v1/plugins/catalog` carry the same icon URLs/bundled flags (the API route was not changed; it already returns `CATALOG_ENTRIES`).

## 3. Discover UI icon slot

`pluginDiscover.js` stays a zero-import, browser-safe module (the w53 purity test still passes). The URL comes from the catalog entry's manifest-derived `icon.url` (`getPluginIconUrl`), so no manifest import is needed in the browser module.

- `iconView(entry)` adds `url`, `src`, `file`, `licenseUrl`, `attributionUrl`; it sets `bundled` to **true only when** `icon.bundled === true`, the entry id matches `/^[a-z0-9][a-z0-9-]*$/`, and `icon.url === '/plugin-icons/' + entry.id + '.svg'`. Anything else (https, protocol-relative, `data:`, `javascript:`, another entry's icon, `..`, query/suffix, crafted `url()` text, bundled:false) yields no image and keeps the original escaped letter slot. `icon.initial` is always computed (fallback preserved).
- `iconSlot(icon)`:
  - no valid src → original `<span data-icon-slot data-icon-reference data-icon-slug aria-hidden="true">G</span>` text slot;
  - valid src → slot gets `data-icon-bundled data-icon-src`; renders
    `<img class="shall-pd-icon-img" src="<local>" alt="" width="24" height="24" loading="lazy" decoding="async" data-icon-img>` (load probe, visually hidden 1×1),
    `<span class="shall-pd-icon-glyph" style="--shall-pd-icon-url:url(&quot;<local>&quot;)" data-icon-glyph></span>` (visible glyph = `background-color: currentColor` + `mask-image: var(--shall-pd-icon-url)` so it follows the host theme, including dark/midnight/high-contrast),
    `<span class="shall-pd-icon-fallback" data-icon-fallback>G</span>` (hidden while the bundled icon is healthy).
  - All icon layers are `aria-hidden` inside the slot; the visible plugin name is the accessible label. Only the same-entry strict local URL can populate `src` or the style attribute; every dynamic string goes through `escapeHtml`.
- **CSP / sanitization:** the rendered HTML contains no raw `<svg>`, no inline event handlers, no remote img src. The SVG response carries `default-src 'none'; sandbox` + `nosniff`; docs-source/licence/attribution links only become anchors through `safeHttpsUrl`. The `style` attribute only carries a strict `/plugin-icons/<id>.svg` URL.
- **Image-failure fallback:** `v3-client.js` adds one capture-phase `error` listener to `#v3-view` (`img` error events do not bubble), plus `markFailedPluginIcons(host)` after every innerHTML paint for images that already failed. On failure the slot gets `data-icon-failed`; CSS hides the mask glyph and shows the escaped fallback letter (`display` is blockified by the flex slot in Chromium, which is expected). No inline `onerror` is emitted, so no handler-attribute sanitization bypass.
- **Detail credit** is now truthful: bundled icons say `Bundled local icon: <url> · source · licence · attribution … Served from this device only; no external request.` (CC-BY-3.0 git attribution included) instead of "Artwork is not bundled"; the non-bundled fallback branch keeps the old wording.

## 4. Verification evidence (this worktree, 2026-12-22; Node v24.15.0 / npm 11.12.1)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v65-icon-integration.test.js
# tests 6 · pass 6 · fail 0 · skipped 0 · duration ≈ 0.5 s

node --test apps/local-runtime/test/v65-plugins-ui.test.js
# tests 12 · pass 12 · fail 0

cd packages/shall-plugins && node --test test/v65-catalog.test.js test/v65-plugin-icons.test.js
# tests 19 · pass 19 · fail 0 (includes the provenance test, not skipped here)

cd packages/shall-plugins && node --test test/*.test.js
# tests 70 · pass 69 · fail 0 · skipped 1 (pre-existing optional live Playwright probe)

cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js
# tests 732 · pass 721 · fail 0 · skipped 11 · duration ≈ 175.5 s (exit 0)
```

The 11 local-runtime skips are the existing environment-optional probes (live browser/updater tests); no new test is skipped. No port-binding test servers are used by the new test file: it uses `createApp({dbPath:':memory:',autoStartScheduler:false})` + `app.request()`, and the only env switches are restored with a `finally` (`SHALL_GOOGLE_*` auth gate on, `SHALL_API_TOKEN`).

### Headless Chromium smoke (scratch, not committed)

Ran Playwright Chromium against a loopback-only `http.createServer` page mounting the real `pluginDiscoverCss()` + `renderDiscover({catalog: CATALOG})` and forwarding `/plugin-icons/*` through the real Hono app:

- normal: **40/40** slots have `data-icon-bundled`, computed `mask-image` references `/plugin-icons/<id>.svg` for **40/40**; no non-200 icon response; theme-colored mask background computed `rgb(244,240,232)` on a dark page; no `data-icon-failed`. 16/40 probe images had loaded when measured (the rest are `loading="lazy"` offscreen; masks are still applied from CSS).
- forced failure (route `git.svg` → 404, scroll the git card into view, with the same capture listener v3-client registers): slot becomes `data-icon-failed=true`, fallback text `G`, fallback `display:block` (visible, blockified flex item), glyph `display:none`. No screenshot committed; evidence is the console output from this smoke plus the unit/HTTP assertions.

## 5. Limits / not claimed

1. **Not merged/pushed.** Base `1900fab`; the Integrator must review and merge `swarm/v65-icon-integration`. Working tree contains only the scoped changes above. `v3-style.css` was intentionally left untouched.
2. **Browser smoke is scratch, not a committed E2E test.** It exercised a minimal HTML page using the real renderer/CSS/server, not the full signed-in `/v3` app shell or the real Discover navigation. No visual-regression baseline or screen-reader pass was added. The DOM fallback is verified in Chromium with the same listener logic; the shipped `v3-client` wiring is asserted statically (`viewEl.addEventListener('error', handlePluginIconLoadError, true)`, handler/marker strings) and by the existing VM tests.
3. **Cache is not content-addressed by filename.** `max-age=3600` + digest ETag; rebuilds within an hour may show the old cached glyph until revalidation. No service-worker precache list was changed (the existing NW-first SW caches responses at runtime).
4. **Auth decision:** icons are intentionally public (static, data-free) for exact manifest URLs even when the V6.4 auth gate is on; `/api/v1/plugins/catalog` and adapter status still need a session, and unknown icon paths also need one. If the product wants icons session-gated, that is a one-line removal from the public path predicate but would break plain CSS-mask/img loads when auth is configured.
5. **Icon artwork/licence provenance is inherited from w110's manifest** (37 CC0-1.0, 1 CC-BY-3.0 git with attribution, 2 MIT Teams/OneDrive; 7 refs not in Simple Icons 16.41.0 come from the declared alternates). It is not a legal opinion; brand marks remain their owners' trademarks. Huawei Cloud is still only the parent Huawei mark.
6. **Documentation debt outside scope:** the older w53 (`v65-plugins-ui.md`) and w60 (`v65-plugin-update-api.md`) handoffs still describe their original "not wired / no icon art" state. This handoff and the addendum to `v65-plugin-icons.md` are the current integration truth; those two older docs were not edited.

## Re-run

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-111-icon-integration
node --test --test-reporter=spec apps/local-runtime/test/v65-icon-integration.test.js
node --test apps/local-runtime/test/v65-plugins-ui.test.js
(cd packages/shall-plugins && node --test test/*.test.js)
(cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js)
```
