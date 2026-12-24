# VANTHOR-VISUAL-A11Y — rendered visual + automated accessibility acceptance (25 Dec 2026)

**Status: PASS_WITH_FINDINGS** · **Owner:** w713-vanthor-visual-a11y · **Branch:** `swarm/vanthor-visual-a11y` · **Worktree:** `.worktrees/worker-713-vanthor-visual-a11y` · **Base:** `6b9a410003aa75172e3852b7235c0bcdc6a0eaf1` (origin/main, L4-green)
**Evidence label:** FIXTURE_TESTED (synthetic temp runtime only, real headless Chromium) · **Not merged, not pushed.**

**One-line result:** the VANTHOR identity is rendered correctly on the real v3 surfaces (title, palette tokens, exact symbol/wordmark geometry, no visible legacy copy, keyboard/labels/RTL/390/reduced-motion/nav all pass) with **4 pre-existing product findings recorded and not fixed** (VVA-F1/F2 title layout, VVA-F3 legacy aria names, VVA-F4 lockup bidi nit).

Local-only: no push/PR/merge/fetch/gh, no Kiorly, no spend, no credentials/Keychain/live data, no external network, no deploy, no full L4, **no product source edits**. Only this workstream's three new paths were added.

## What ran

| Layer | What | Command / opt-in | Result |
|---|---|---|---|
| Deterministic (always runs) | 8 node:test tests: shell metadata, 4-ink palette token map, exact geometry constants + renderers, app-icon master/PNG/PWA manifest, legacy-copy census, static a11y affordances, reduced-motion guards, palette contrast pairs | `node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js` | **8 / 8 pass** |
| Live Chromium (opt-in) | 1 node:test test, **80 internal checks**, 18 measured surface states, 26 real screenshots | `SHALL_VANTHOR_VISUAL_A11Y=1 node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js` | **1 / 1 pass (80 / 80 checks)** |

Run: **2026-12-25 02:11:46–02:12:16 GST** (`2026-12-24T22:11:46.207Z`–`22:12:16.194Z`). Node v24.15.0 · headless Chromium 161.0.8219.4 · playwright-core 1.66.1 · one in-process runtime on dynamic loopback port 57595 (re-created each run) · temp SQLite + temp data dir + temp initialized 1.0.0 update root · `SHALL_MARKETPLACE=1` · gated loopback test IdP only (fake `.invalid` owner) · one synthetic project `Vanthor Synthetic Atlas`, one synthetic goal + queued prompt.
Live run was **30.0 s**, single server/browser, closed at the end; temp dir removed. Diagnostics across the whole session: **0 page errors, 0 console errors, 0 HTTP ≥400, 0 external network requests**.

Artifacts: [`reports/evidence/vanthor-visual-a11y-acceptance/audit.json`](../../../reports/evidence/vanthor-visual-a11y-acceptance/audit.json) (`ok: true`, `verdict: PASS_WITH_FINDINGS`, 80/80 checks) + [`screenshots/`](../../../reports/evidence/vanthor-visual-a11y-acceptance/screenshots) (26 PNGs).

### Verdict policy (in audit.json)

`ok` is true only when the live flow completed and **every entry in `checks[]` is `ok`**. `PASS_WITH_FINDINGS` = all acceptance checks passed **and** pre-existing product defects are listed in `findings[]` (not waived, not fixed here). Any failed check or flow error = `FAIL`. The 4 findings are observations outside the passing assertions — they were **not** converted into passing checks and not weakened. This report does not claim full WCAG conformance, screen-reader, human, physical-device or native WKWebView coverage (see Limitations).

## Surfaces + screenshots (real rendered Chromium, 26 files)

| Screenshot file | Surface | Pixels |
|---|---|---:|
| `01-welcome-auth-signed-out-1440x900.png` | welcome-signed-out | 1440×900 |
| `02-account-login-settings-signed-out-1440x900.png` | unauth-account-settings | 1440×900 |
| `03-chat-light-en-1440x900.png` | chat-light-en-1440 | 1440×900 |
| `04-chat-dark-en-1440x900.png` | chat-dark-en-1440 | 1440×900 |
| `05-chat-ar-rtl-1440x900.png` | chat-ar-rtl-1440 | 1440×900 |
| `06-chat-ar-rtl-390x844.png` | chat-ar-rtl-390 | 390×844 |
| `07-mobile-drawer-ar-rtl-390x844.png` | mobile-drawer-ar | 390×844 |
| `08-chat-en-390x844.png` | chat-en-390 | 390×844 |
| `09-code-1440x900.png` | code-light-en-1440 | 1440×900 |
| `10-game-studio-1440x900.png` | game-studio-light-en-1440 | 1440×900 |
| `11-marketplace-1440x900.png` | marketplace-light-en-1440 | 1440×900 |
| `12-goals-1440x900.png` | goals-light-en-1440 | 1440×900 |
| `13-queue-1440x900.png` | queue-light-en-1440 | 1440×900 |
| `14-progress-1440x900.png` | progress-light-en-1440 | 1440×900 |
| `15-agents-models-1440x900.png` | agents-light-en-1440 | 1440×900 |
| `15b-chat-return-1440x900.png` | chat-return-light-en-1440 | 1440×900 |
| `16-settings-account-login-scrolled-1440x900.png` | settings-light-en-1440 | 1440×900 |
| `16-settings-1440x900.png` | settings-light-en-1440 | 1440×900 |
| `17-help-dialog-1440x900.png` | help-dialog | 1440×900 |
| `18-remote-control-devices-1440x900.png` | remote-control-light-en-1440 | 1440×900 |
| `18b-remote-control-devices-section-1440x900.png` | remote-control-devices-section | 1440×900 |
| `19-chat-reduced-motion-1440x900.png` | chat-reduced-motion | 1440×900 |
| `20-remote-mobile-390x844.png` | remote-mobile-390 | 390×844 |
| `21-chat-1024x700-topbar-finding.png` | chat-1024x700-finding | 1024×700 |
| `22-vanthor-app-icon-dark-1024.png` | vanthor-app-icon-rendered-dark | 1024×1024 |
| `23-vanthor-app-icon-light-1024.png` | vanthor-app-icon-rendered-light | 1024×1024 |

Also measured but without a separate screenshot: `chat-1280x700-finding` (topbar title still shrunk) and the signed-out `Account & Login settings` state (shot 02). Chat light/dark/AR/390 were captured after the synthetic goal + queued prompt were seeded (tray/composer show the queued prompt; Goals/Queue/Progress show real semantic statuses).

## What passed (80 live checks by group)

| Group | Checks | Evidence highlights |
|---|---:|---|
| auth | 4/4 | signed-out Welcome landing (`<h1>Welcome</h1>`, title Vanthor, 4-shape symbol); owner signed in through loopback IdP (`/api/v1/auth/me` 200, email matches); signed-out Account & Login settings shows "Not signed in" with 0 HTTP errors (see observation below) |
| fixture | 2/2 | synthetic goal POST 201 → activate 200; queued prompt POST 201 (`queued`) |
| chat / brand | 3/3 + 4/4 | light body = `rgb(244, 243, 239)` / text `rgb(20, 22, 20)`; exactly one route-derived `aria-current` (`mode:chat`); dark body = `rgb(20, 22, 20)` / text `rgb(244, 243, 239)`; sidebar horizontal lockup is exact; 4-shape symbol present; lockup accessible name = Vanthor |
| tokens | 2/2 | computed `--shall-color-*` / `--shall-focus-*` equal the canonical light and dark maps (values below) |
| surfaces | 4/4 | document.title = `Vanthor` on all 18 measured states; 0 visible legacy `Shall Control Center` text; exactly one h1 on every acceptance surface + welcome; no skipped heading levels |
| a11y | 6/6 | every visible control has an accessible name; every visible form field is labelled (incl. Settings' 7 labelled textareas); main + navigation landmarks on every signed-in surface; 0 duplicate ids across all 18 states |
| contrast | 1/1 | **4510** text/background pairs computed from real DOM colours → **0 failures**; 2 disabled (opacity .55) controls excluded as WCAG 1.4.3 inactive-control exempt and listed (`Withdraw consent`, `Refresh`); non-text: focus ring 16.38:1 both themes, control boundary 12.73:1 light / 13.29:1 dark (≥3:1) |
| layout | 2/2 | all 1440×900 states and all 390×844 states: `documentElement.scrollWidth ≤ innerWidth`, `#v3-view.scrollWidth ≤ clientWidth`, 0 visible off-viewport elements outside scroll containers/inert drawers |
| rtl / mobile390 | 4/4 + 5/5 | `dir=rtl lang=ar`, Arabic h1 `المحادثة`, sidebar left=1164→right=1440 (moves to right edge), lockup `transform: none` (not mirrored); mobile drawer closed = inert + aria-hidden; drawer opens inside 390 (menu aria-expanded true, main inert), closes via scrim and restores inert; AR and EN 390 no overflow |
| focus | 3/3 | 60 real Tab stops: every focused element shows a 2px solid outline `rgb(20, 22, 20)`; first stop = `.skip-link`; all stops on-screen; composer reached |
| help | 3/3 | F1 opens `role=dialog aria-modal=true` Help Center (app inert, focus inside, accessible name Help Center, content loaded); Escape closes it |
| nav | 18/18 | 9 real sidebar clicks (mode:code, mode:game, mode:marketplace, mode:chat, work:goals, work:queue, work:progress, tool:agents, mode:chat) each change view/view title, leave exactly one `aria-current` on the clicked id and match the URL view; 0 broken destinations; no console errors |
| settings / devices | 1/1 + 1/1 | Settings renders its brand header + "Intelligence. Under Your Command." and initialized 1.0.0 update state; Remote Control view has Trusted devices + Device Power & Recovery (2 shots) |
| reducedMotion | 3/3 | emulated `prefers-reduced-motion: reduce` matches; 0 transitions >50 ms, 0 animations >50 ms, 0 smooth-scroll elements; content still visible (screenshot 19) |
| remoteMobile / pwa | 2/2 + 2/2 | `/remote/` title `Vanthor Remote — paired device`, Vanthor Remote text, 390 no overflow; manifest name/short_name Vanthor, theme `#141614` bg `#F4F3EF`, all 6 icons resolve 200 with bytes |
| appIcon | 3/3 | SVG master geometry: viewBox 0 0 1024 1024, tile 1024×1024 rx=224 `#141614`, group `fill=#F4F3EF transform="translate(218 218) scale(7)"`, 3 symbol rects + keystone path; rendered PNG 1024×1024 (dark + light) from the approved SVG; dark render vs approved `vanthor-app-icon-dark-1024.png` mean abs diff **0.072**, fraction pixels >16 = **0.0017** (antialias-only) |
| diagnostics / localOnly / evidence | 3/3 + 1/1 + 1/1 | 0 page/console/HTTP errors; 0 external requests; 26 screenshots ≥ 18 |

### Computed token map (measured, not just source)

- Light: bg `#F4F3EF`, surface `#DADCE5`, text `#141614`, muted `#292B32`, border-control `#292B32`, accent `#141614`, accent-ink `#F4F3EF`, focus `#141614`, focus-ring `2px solid #141614`.
- Dark: bg `#141614`, surface `#292B32`, text `#F4F3EF`, muted `#DADCE5`, border-control `#DADCE5`, accent `#F4F3EF`, accent-ink `#141614`, focus `#F4F3EF`, focus-ring `2px solid #F4F3EF`.
- All are the four approved inks (Obsidian `#141614`, Warm Ivory `#F4F3EF`, Graphite `#292B32`, Platinum `#DADCE5`); the stylesheet's VANTHOR block literals are all from that set. Status tokens were not recoloured.

### Brand geometry verified in the live DOM (not only the renderer)

Sidebar horizontal lockup: `viewBox="0 0 320 84"`; symbol rects `2,2,38,38,19` · `44,2,38,38,19` · `2,44,38,38,19`; keystone `M44 44 H82 V63 A19 19 0 0 1 44 63 Z`; O rect `185,123,19,22,7`; the 11 Custom Futuristic stroked paths in order (V, A, A-bar, N, T, T-stem, H, H, H-bar, R, R-leg); wordmark group `transform="translate(76 -92)"`; no `<text>` in the horizontal lockup; `role="img"`, title/aria-label `Vanthor`. Welcome + sidebar symbol = 3 rects rx 19 + the keystone path. Screenshot 01/03/04/05 show it on the Warm Ivory, Obsidian and RTL surfaces.

### Checks where the brief's expectations were not reproduced

- **"unauth Settings 401"** — did **not** reproduce on the signed-out paths in this fixture. Clicking the real "Account & Login settings" button shows the Account & Login / "Not signed in" state with **0 HTTP errors** (not 401); a direct signed-out `/v3?view=settings` falls back to the Welcome landing. Screenshot 02. Recorded as observation, not a pass for any other path.
- **"Swarm" surface** — no view, route, label, nav entry or source string named Swarm exists at this base (searched `v3-client.js`, `v3-shell.js`, `sidebarModel.js`, `experienceRoute.js`). Nearest existing surfaces covered instead: `tool:agents` → Agents & Models/Agents view (screenshot 15) and Game Studio's Workforce mode-views. Recorded in `observations.swarmSurface`; no fake pass.
- Marketplace needs `SHALL_MARKETPLACE=1` (set for the run); without it the view honestly says the API is not enabled. The run's marketplace screen shows its real form/empty state.

## Findings (pre-existing defects, recorded not fixed)

| ID | Severity | Finding | Exact refs | Evidence |
|---|---|---|---|---|
| **VVA-F1** | medium | At **1440×900** `.topbar-title` flex-shrinks the h1 below its text width for longer titles and the nowrap glyphs paint over the subtitle: Code 43/47, Game Studio 111/121, Marketplace 95/117, Goals 44/53, Progress 71/83, Remote Control 104/149 (clientWidth/scrollWidth). Chat/Settings/Queue/Agents unaffected. | `apps/local-runtime/src/v3-style.css:410-412`, `:2347-2348` | screenshots 09,10,11,12,14,18; `findings[VVA-F1].measurements` |
| **VVA-F2** | **high** | **The known 1024 topbar blocker, reproduced.** At 1024×700 `#v3-view-title` clientWidth **0** (scrollWidth 43), subtitle 0; `.topbar-controls` right edge **1056** > 1024 and `#v3-help-open-header` (1024→1056) is off-screen (palette control too); `documentElement.scrollWidth` stays 1024 because `.main` is `overflow:hidden`, so a scrollWidth-only check misses it. Also 1280×700: title 26/43. The ≤980px wrap rule does not apply at 1024. | `apps/local-runtime/src/v3-style.css:409-413`, `:2347-2348`, `:2357` | screenshot 21; `surfaces.chat-1024x700-finding`, `chat-1280x700-finding` |
| **VVA-F3** | medium | Visible legacy text is clean everywhere (innerText scan 0 hits over 18 states), **but accessible names leak legacy brand**: sidebar brand link `aria-label="Shall Control Center"`; Marketplace mode `aria-label`/`title="Shall Marketplace experience"`. Sidebar brand aria-label comes from the model's `brand.label` (no `brand.name` override is passed to `createSidebarModel`); Marketplace comes from `EXPERIENCE_META.marketplace.accessibleLabel`. | `sidebarModel.js:79`, `:209`, `:752`; `v3-client.js:2960`, `:3022-3036`, `:2836`; `experienceRoute.js:31` | `findings[VVA-F3].observedAttributes` (the same 3 attr hits on every signed-in surface) |
| **VVA-F4** | low (brand-guideline nit) | In Arabic the brand lockup's computed `direction` is `rtl` (no explicit `dir="ltr"` on the svg); brand guidance says keep artwork `dir="ltr"`. No visual mirroring: computed transform is `none`, paths/viewBox geometry unchanged, screenshot shows VANTHOR reading left→right (lockup has no live text). | `brand/vanthor/brand-guidelines.md` §7; `logoMotion.js:1291-1330`; `v3-shell.js:122` | screenshot 05; `rtl.lockupDirection` |

All 4 are pre-existing at the base (`preexisting: true`, `introducedByThisAcceptanceSlice: false`); none is fixed here because product source is outside this slice's ownership. The relevant CSS shrink rule predates the base (`git log -S` → `aade44b2`, ancestor). No finding was softened into a passing assertion.

### Other measured observations (not findings)

- **Settings gear scroll:** clicking `#v3-account-gear` invokes `focusAccountSettingsSection()` → `scrollIntoView`, which leaves `window.scrollY = 61` and `#v3-view.scrollTop = 91`; the as-delivered scrolled state is shot `16-settings-account-login-scrolled-1440x900.png`. For a readable top-of-page brand shot, scroll was reset to 0 and `16-settings-1440x900.png` was captured. No correctness impact; recorded for Lead awareness.
- With the temp update root initialized, Settings → Updates & Versions is healthy (installed 1.0.0, no 503/`update_root_not_configured`); without it the documented no-root 503 appears. The test always initializes the temp root.
- On 390 the closed drawer is `inert` + `aria-hidden=true`; the off-canvas twin is correctly excluded from overflow metrics (no visible off-viewport elements after that filter).
- Contrast method: every visible element with direct text nodes, computed `color` × inherited opacity composited over the alpha-composited ancestor background chain; WCAG ratio vs 4.5:1 normal / 3:1 large (≥24px or ≥18.66px@700+). This is an automated sample, not a certified audit.

## Limitations (no over-claim)

- Headless Chromium only — **no VoiceOver/NVDA screen-reader pass, no human visual review, no physical phone, no native WKWebView/iOS/Android pass**.
- Synthetic temp runtime only: temp SQLite, temp data dir, temp initialized update root, gated loopback test IdP, one synthetic project + goal + queued prompt. No real account/model/network/credential/Keychain/live data.
- Automated computed-colour contrast sample of visible text (disabled controls excluded as WCAG exempt, counted separately); hover/active/focus text states and non-text states only partially covered (focus ring + control-boundary tokens measured).
- No full L4 run and no all-suite run; only this test file was executed in this slice (8 deterministic + 1 opt-in live).
- PWA install prompt (`beforeinstallprompt`) did not fire in headless Chromium: PWA evidence is the live `/manifest.webmanifest` + icon fetches, not an install prompt.
- "Swarm" absent at this base; nearest existing surfaces covered (Agents & Models, Game Studio workforce views listed in `observations.swarmSurface`).

## Files (only new paths; nothing else touched)

- `apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js` — new: 8 deterministic `node:test` tests + opt-in live test (in-page measurement helpers; no product import other than the real app modules it boots).
- `reports/evidence/vanthor-visual-a11y-acceptance/audit.json` — new: full evidence (`ok: true`, `verdict: PASS_WITH_FINDINGS`, 80 checks, 18 surfaces, 4 findings, 8 limits).
- `reports/evidence/vanthor-visual-a11y-acceptance/screenshots/**` — new: 26 actual Chromium screenshots.
- `docs/implementation/workstreams/vanthor-visual-a11y-acceptance.md` — this document.

No edits to pins, R01, historical evidence, product source, package files or lockfiles. Worktree `node_modules` came from `npm ci --ignore-scripts --offline` (local npm cache; gitignored).

## Re-run

```bash
# deterministic only (no browser needed)
node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js

# full: deterministic + live Chromium (writes the evidence dir above)
SHALL_VANTHOR_VISUAL_A11Y=1 node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js
```

Optional env: `SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core`, `SHALL_VANTHOR_VISUAL_A11Y_OUT=reports/evidence/vanthor-visual-a11y-acceptance`. Requires Node ≥22 (tested v24.15), `playwright-core@1.66.1` (worktree `node_modules` or `/tmp/w47-pw/...`) and the cached Chromium 1260 under `~/Library/Caches/ms-playwright`. The live run is self-contained: dynamic 127.0.0.1 port, temp dirs, loopback IdP (`SHALL_TEST_ONLY_IDP=1` around the IdP start only), single browser/server, cleaned up in `finally` (temp dir removed, SHALL_* env restored).
