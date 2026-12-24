# VANTHOR-VISUAL-A11Y — rendered visual + automated accessibility acceptance (25 Dec 2026; re-audited after VANTHOR-VVA-FIXES)

**Status: PASS** (post-fix re-audit) · **Owner:** w713-vanthor-visual-a11y · **Branch:** `swarm/vanthor-visual-a11y` · **Worktree:** `.worktrees/worker-713-vanthor-visual-a11y` · **Base:** `d045dbaa6e7cb8a751ecc196430a0aca4fe0bf42` (lead head; previous audit commit `f6590729`, base `6b9a4100`)
**Evidence label:** FIXTURE_TESTED (synthetic temp runtime only, real headless Chromium) · **Not merged, not pushed.**

**One-line result:** the VANTHOR identity and the four w713 findings are fixed and independently re-measured on the real v3 surfaces — **PASS, 12/12 tests, 92/92 live checks, 20 measured surface states, 27 real screenshots, 0 open findings.** The earlier audit (commit `f6590729` / base `6b9a4100`) was `PASS_WITH_FINDINGS` with VVA-F1..F4; w715 fixed them in `5d867afe` (merged `d045dbaa`), this branch fast-forwarded to `d045dbaa` and re-ran the live acceptance. The four findings are now regression assertions (3 new deterministic tests + 12 new live checks), not weaker passes.

Local-only: no push/PR/merge/fetch/gh, no Kiorly, no spend, no credentials/Keychain/live data, no external network, no deploy, no full L4, **no product source edits in this re-audit** (product fixes are w715's `5d867afe`).

## What ran (re-audit, after fast-forward to d045dbaa)

| Layer | What | Command / opt-in | Result |
|---|---|---|---|
| Deterministic (always runs) | **11** node:test tests: shell metadata, 4-ink palette token map, exact geometry constants + renderers, app-icon master/PNG/PWA manifest, legacy-copy census, static a11y affordances, reduced-motion guards, palette contrast pairs, **plus w715's 3 VVA regression tests** (F3 accessible names EN+AR, F4 `dir="ltr"`, F1/F2 topbar CSS contract) | `node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js` | **11 / 11 pass** |
| Live Chromium (opt-in) | 1 node:test test, **92 internal checks**, 20 measured surface states, 27 real screenshots | `SHALL_VANTHOR_VISUAL_A11Y=1 SHALL_VANTHOR_VISUAL_A11Y_OUT=reports/evidence/vanthor-visual-a11y-acceptance node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js` | **1 / 1 pass (92 / 92 checks)** |

Re-audit run: **2026-12-25 02:27:48–02:28:22 GST** (`2026-12-24T22:27:48.741Z`–`22:28:22.014Z`). Node v24.15.0 · headless Chromium 161.0.8219.4 · playwright-core 1.66.1 · one in-process runtime on dynamic loopback port 55199 (re-created each run) · temp SQLite + temp data dir + temp initialized 1.0.0 update root · `SHALL_MARKETPLACE=1` · gated loopback test IdP only (fake `.invalid` owner) · one synthetic project `Vanthor Synthetic Atlas`, one synthetic goal + queued prompt.
Live run was **33.3 s**, single server/browser, closed at the end; temp dir removed. Diagnostics across the whole session: **0 page errors, 0 console errors, 0 HTTP ≥400, 0 external network requests**.

Artifacts: [`reports/evidence/vanthor-visual-a11y-acceptance/audit.json`](../../../reports/evidence/vanthor-visual-a11y-acceptance/audit.json) (`ok: true`, `verdict: PASS`, `findings: []`, 92/92 checks, `reauditOf: VVA-F1..F4 fixed in 5d867afe, merged at d045dbaa`) + [`screenshots/`](../../../reports/evidence/vanthor-visual-a11y-acceptance/screenshots) (**27 PNGs**).

### Verdict policy (in audit.json)

`ok` is true only when the live flow completed and **every entry in `checks[]` is `ok`**. `PASS` = all acceptance checks passed and `findings[]` is empty. `PASS_WITH_FINDINGS` = a non-waived product defect is still recorded. `FAIL` = any acceptance check failed or the flow errored. The old findings are now checked as assertions (see "Re-audit: fixes verified") — none was weakened. This report does not claim full WCAG conformance, screen-reader, human, physical-device or native WKWebView coverage (see Limitations).

## Re-audit: VVA-F1..F4 fixes independently verified (fixed in 5d867afe, merged d045dbaa)

| Old finding | What changed | Independently measured after (this run) | Regression checks |
|---|---|---|---|
| **VVA-F1** (medium) 1440×900 title h1 shrunk/painted over subtitle: Code 43/47, Game Studio 111/121, Marketplace 95/117, Goals 44/53, Progress 71/83, Remote Control 104/149 | topbar title is content-sized (`flex:0 0 auto`, wraps); subtitle elastic & wraps; topbar block appended in `v3-style.css` | All **14** 1440×900 topbar states: h1 clientWidth == scrollWidth (Code 47/47, Game Studio 121/121, Marketplace 117/117, Goals 53/53, Progress 83/83, Remote Control 149/149); no h1/subtitle/control rect intersection; subtitle scrollWidth == clientWidth; `offViewportCount` 0; `topbar1440Bad: []` | `topbar:1440x900TitleAndSubtitleFitWithoutOverlap` (+ `topbar:1440x900KeepsFullControlSet`; full control set still present at 1440) |
| **VVA-F2** (high) 1024×700 title clientWidth 0/43, subtitle 0, `.topbar-controls` right 1056 > 1024, help header off-screen; 1280 title 26/43 | container-query compact topbar: title/subtitle wrap; hides mode-select, agent-select, panel-toggle at ≤1100 container; hides the header help duplicate at ≤560; project select, palette & Help remain | 1024×700 Chat: header 748 wide / **72 tall**, h1 43/43, subtitle 269/269, controls **607→1000** (inside 1024), off-viewport 0, doc scroll 1024. 1024×700 **Remote Control**: h1 149/149, subtitle wraps (295/295, 44 high), controls 607→1000, no intersections. 1280×700 Chat controls 863→1256; 1280 Remote Control 149/149, subtitle 349/349. Kept controls at 1024/1280: `v3-project-select`, `v3-palette-open`, `v3-help-open-header`; hidden: `v3-mode-select`, `v3-agent-select`, `v3-panel-toggle`; 1440 keeps all six | `topbar:1024x700TitleSubtitleReadableAndControlsFit`, `topbar:1280x700TitleSubtitleReadableAndControlsFit`, `topbar:1024x700LongTitleWrapsWithoutOverlap`, `topbar:1280x700LongTitleWrapsWithoutOverlap`, `topbar:1024KeepsEssentialControls`, `topbar:1280KeepsEssentialControls` (screens 21, 21b) |
| **VVA-F3** (medium) legacy accessible names: sidebar brand `aria-label="Shall Control Center"`; Marketplace `aria-label`/`title="Shall Marketplace experience"` | `experienceRoute.js` accessibleLabel → `Marketplace experience`; sidebar model canonical brand accessible label (EN `Vanthor`, AR `فانثور`) | legacy attribute hits = **0** on all 20 states; brand labels measured `['Vanthor','فانثور']`; Marketplace aria label/title = `Marketplace experience`; innerText visible legacy still 0 | `a11y:noLegacyBrandInAccessibleNamesOrTitleAttributes`, `a11y:sidebarBrandAccessibleNameIsCanonicalVanthor`, `a11y:marketplaceAccessibleNameIsCanonical` (+ deterministic VVA-F3 test) |
| **VVA-F4** (low) brand lockup inherited `direction:rtl` in Arabic, no explicit `dir=ltr` | `dir="ltr"` on all four Vanthor SVG renderers + `.vanthor-logo { direction: ltr; }`; geometry untouched | AR sidebar lockup computed `direction: ltr` **and** `dirAttr='ltr'`; transform still `none` (not mirrored); viewBox/geometry unchanged; heading `المحادثة`, document dir rtl | `rtl:brandLockupExplicitLtrDirection` (+ deterministic VVA-F4 test) |

Scope of the fix commit (for the record, **not edited here**): `apps/local-runtime/src/experienceRoute.js`, `logoMotion.js`, `v3-client.js`, `v3-style.css`, `apps/local-runtime/test/v62-experience-route.test.js`, `vanthor-ui-brand.test.js`, `vanthor-visual-a11y-acceptance.test.js` (w715 authored the +269-line test updates: 3 deterministic regressions, 4 findings inverted to 12 live assertions). This re-audit only refreshed metadata (`baseCommit` → d045dbaa, `reauditOf`, previous commit pointers), the evidence JSON/screenshots and this doc.

## Surfaces + screenshots (real rendered Chromium, 27 files)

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
| `21b-chat-1024x700-remote-control-topbar.png` | chat-1024x700-remote-control | 1024×700 |
| `22-vanthor-app-icon-dark-1024.png` | vanthor-app-icon-rendered-dark | 1024×1024 |
| `23-vanthor-app-icon-light-1024.png` | vanthor-app-icon-rendered-light | 1024×1024 |

20 measured states now (adds `chat-1024x700-remote-control`, `chat-1280x700-remote-control` to the previous 18). Also measured without a separate screenshot: `chat-1280x700-finding` (Chat topbar after fix) and the signed-out `Account & Login settings` state (shot 02). Chat light/dark/AR/390 were captured after the synthetic goal + queued prompt were seeded (tray/composer show the queued prompt; Goals/Queue/Progress show real semantic statuses).

## What passed (92 live checks by group)

| Group | Checks | Evidence highlights |
|---|---:|---|
| auth | 4/4 | signed-out Welcome landing (`<h1>Welcome</h1>`, title Vanthor, 4-shape symbol); owner signed in through loopback IdP (`/api/v1/auth/me` 200, email matches); signed-out Account & Login settings shows "Not signed in" with 0 HTTP errors (see observation below) |
| fixture | 2/2 | synthetic goal POST 201 → activate 200; queued prompt POST 201 (`queued`) |
| chat / brand | 3/3 + 4/4 | light body = `rgb(244, 243, 239)` / text `rgb(20, 22, 20)`; exactly one route-derived `aria-current` (`mode:chat`); dark body = `rgb(20, 22, 20)` / text `rgb(244, 243, 239)`; sidebar horizontal lockup is exact; 4-shape symbol present; lockup accessible name = Vanthor |
| tokens | 2/2 | computed `--shall-color-*` / `--shall-focus-*` equal the canonical light and dark maps (values below) |
| surfaces | 4/4 | document.title = `Vanthor` on all 20 measured states; 0 visible legacy `Shall Control Center` text; exactly one h1 on every acceptance surface + welcome; no skipped heading levels |
| a11y | 9/9 | prior 6 + 3 new: every visible control has an accessible name; every visible form field is labelled; main + navigation landmarks on every signed-in surface; 0 duplicate ids; legacy attribute hits 0; sidebar brand name canonical (EN/AR); Marketplace accessible name canonical |
| topbar | 8/8 | new VVA-F1/F2 regression assertions at 1440 (all states), 1024, 1280, 1024 long title, 1280 long title, essential controls (1024/1280), full control set (1440) — pass (numbers in the re-audit table above) |
| contrast | 1/1 | **5158** text/background pairs computed from real DOM colours → **0 failures**; 2 disabled (opacity .55) controls excluded as WCAG 1.4.3 inactive-control exempt and listed (`Withdraw consent`, `Refresh`); non-text: focus ring 16.38:1 both themes, control boundary 12.73:1 light / 13.29:1 dark (≥3:1) |
| layout | 2/2 | all 1440×900 states and all 390×844 states: `documentElement.scrollWidth ≤ innerWidth`, `#v3-view.scrollWidth ≤ clientWidth`, 0 visible off-viewport elements outside scroll containers/inert drawers |
| rtl / mobile390 | 5/5 + 5/5 | `dir=rtl lang=ar`, Arabic h1 `المحادثة`, sidebar left=1164→right=1440 (right edge), lockup `transform:none` and now computed `direction:ltr` + `dir="ltr"` attribute; mobile drawer closed = inert + aria-hidden; opens inside 390 (menu aria-expanded true, main inert), closes via scrim and restores inert; AR and EN 390 no overflow; 0 legacy attrs |
| focus | 3/3 | 60 real Tab stops: every focused element shows a 2px solid outline `rgb(20, 22, 20)`; first stop = `.skip-link`; all stops on-screen; composer reached |
| help | 3/3 | F1 opens `role=dialog aria-modal=true` Help Center (app inert, focus inside, accessible name Help Center, content loaded); Escape closes it |
| nav | 18/18 | 9 real sidebar clicks (mode:code, mode:game, mode:marketplace, mode:chat, work:goals, work:queue, work:progress, tool:agents, mode:chat) each change view/view title, leave exactly one `aria-current` on the clicked id and match the URL view; 0 broken destinations; no console errors |
| settings / devices | 1/1 + 1/1 | Settings renders its brand header + "Intelligence. Under Your Command." and initialized 1.0.0 update state; Remote Control view has Trusted devices + Device Power & Recovery (2 shots) |
| reducedMotion | 3/3 | emulated `prefers-reduced-motion: reduce` matches; 0 transitions >50 ms, 0 animations >50 ms, 0 smooth-scroll elements; content still visible (screenshot 19) |
| remoteMobile / pwa | 2/2 + 2/2 | `/remote/` title `Vanthor Remote — paired device`, Vanthor Remote text, 390 no overflow; manifest name/short_name Vanthor, theme `#141614` bg `#F4F3EF`, all 6 icons resolve 200 with bytes |
| appIcon | 3/3 | SVG master geometry: viewBox 0 0 1024 1024, tile 1024×1024 rx=224 `#141614`, group `fill=#F4F3EF transform="translate(218 218) scale(7)"`, 3 symbol rects + keystone path; rendered PNG 1024×1024 (dark + light) from the approved SVG; dark render vs approved `vanthor-app-icon-dark-1024.png` mean abs diff **0.072**, fraction pixels >16 = **0.0017** (antialias-only) |
| diagnostics / localOnly / evidence | 3/3 + 1/1 + 1/1 | 0 page/console/HTTP errors; 0 external requests; 27 screenshots ≥ 18 |

### Computed token map (measured, not just source)

- Light: bg `#F4F3EF`, surface `#DADCE5`, text `#141614`, muted `#292B32`, border-control `#292B32`, accent `#141614`, accent-ink `#F4F3EF`, focus `#141614`, focus-ring `2px solid #141614`.
- Dark: bg `#141614`, surface `#292B32`, text `#F4F3EF`, muted `#DADCE5`, border-control `#DADCE5`, accent `#F4F3EF`, accent-ink `#141614`, focus `#F4F3EF`, focus-ring `2px solid #F4F3EF`.
- All are the four approved inks (Obsidian `#141614`, Warm Ivory `#F4F3EF`, Graphite `#292B32`, Platinum `#DADCE5`); the stylesheet's VANTHOR block literals are all from that set. Status tokens were not recoloured.

### Brand geometry verified in the live DOM (not only the renderer)

Sidebar horizontal lockup: `viewBox="0 0 320 84"`; symbol rects `2,2,38,38,19` · `44,2,38,38,19` · `2,44,38,38,19`; keystone `M44 44 H82 V63 A19 19 0 0 1 44 63 Z`; O rect `185,123,19,22,7`; the 11 Custom Futuristic stroked paths in order (V, A, A-bar, N, T, T-stem, H, H, H-bar, R, R-leg); wordmark group `transform="translate(76 -92)"`; no `<text>` in the horizontal lockup; `role="img"`, title/aria-label `Vanthor`; `dir="ltr"`. Welcome + sidebar symbol = 3 rects rx 19 + the keystone path. Screenshot 01/03/04/05 show it on the Warm Ivory, Obsidian and RTL surfaces.

### Checks where the brief's expectations were not reproduced

- **"unauth Settings 401"** — did **not** reproduce on the signed-out paths in this fixture. Clicking the real "Account & Login settings" button shows the Account & Login / "Not signed in" state with **0 HTTP errors** (not 401); a direct signed-out `/v3?view=settings` falls back to the Welcome landing. Screenshot 02. Recorded as observation, not a pass for any other path.
- **"Swarm" surface** — no view, route, label, nav entry or source string named Swarm exists at this base (searched `v3-client.js`, `v3-shell.js`, `sidebarModel.js`, `experienceRoute.js`). Nearest existing surfaces covered instead: `tool:agents` → Agents & Models/Agents view (screenshot 15) and Game Studio's Workforce mode-views. Recorded in `observations.swarmSurface`; no fake pass.
- Marketplace needs `SHALL_MARKETPLACE=1` (set for the run); without it the view honestly says the API is not enabled. The run's marketplace screen shows its real form/empty state.

### Other measured observations (not findings)

- **Settings gear scroll:** clicking `#v3-account-gear` invokes `focusAccountSettingsSection()` → `scrollIntoView`, leaving this run `window.scrollY = 61`, `#v3-view.scrollTop = 53` (previous run 91); as-delivered scrolled state is shot `16-settings-account-login-scrolled-1440x900.png`; scroll was reset to 0 for the top-of-page shot `16-settings-1440x900.png`. No correctness impact; recorded for Lead awareness.
- With the temp update root initialized, Settings → Updates & Versions is healthy (installed 1.0.0, no 503/`update_root_not_configured`); without it the documented no-root 503 appears. The test always initializes the temp root.
- On 390 the closed drawer is `inert` + `aria-hidden=true`; the off-canvas twin is excluded from overflow metrics (no visible off-viewport elements after that filter).
- Contrast method: every visible element with direct text nodes, computed `color` × inherited opacity composited over the alpha-composited ancestor background chain; WCAG ratio vs 4.5:1 normal / 3:1 large (≥24px or ≥18.66px@700+). This is an automated sample, not a certified audit.
- Settings `aria-current` count is still 0 (recorded `observations.settingsAriaCurrent: []`, consistent with the earlier documented Settings exception: settings route is outside the model IA).

## Findings

**None open.** `audit.json.findings` is empty. VVA-F1..F4 are fixed by w715 (`5d867afe`, merged `d045dbaa`) and re-asserted as regression checks (see table above); this re-audit independently reproduced all four fixes from live Chromium DOM measurements and the refreshed screenshots (09/18/21/21b/05).

## Limitations (no over-claim)

- Headless Chromium only — **no VoiceOver/NVDA screen-reader pass, no human visual review, no physical phone, no native WKWebView/iOS/Android pass**.
- Synthetic temp runtime only: temp SQLite, temp data dir, temp initialized update root, gated loopback test IdP, one synthetic project + goal + queued prompt. No real account/model/network/credential/Keychain/live data.
- Automated computed-colour contrast sample of visible text (disabled controls excluded as WCAG exempt, counted separately); hover/active/focus text states and non-text states only partially covered (focus ring + control-boundary tokens measured).
- No full L4 run and no all-suite run. In this re-audit only this test file was executed (11 deterministic + 1 opt-in live = 12/12). Product fixes belong to w715's `5d867afe` and are verified here; this slice did not edit product source/pins/R01.
- PWA install prompt (`beforeinstallprompt`) did not fire in headless Chromium: PWA evidence is the live `/manifest.webmanifest` + icon fetches, not an install prompt.
- "Swarm" absent at this base; nearest existing surfaces covered (Agents & Models; Game Studio workforce mode-views listed in `observations.swarmSurface`).

## Files (this re-audit commit)

- `apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js` — base from d045dbaa (w715's 3 deterministic + 12 live regression checks) + this re-audit's metadata refresh (`baseCommit` → d045dbaa, `reauditOf`, previous commit pointers, header note).
- `reports/evidence/vanthor-visual-a11y-acceptance/audit.json` — refreshed: `ok: true`, `verdict: PASS`, 92 checks, 20 surfaces, 27 screenshots, `findings: []`, `fixes` measurements.
- `reports/evidence/vanthor-visual-a11y-acceptance/screenshots/**` — refreshed 27 PNGs (adds `21b-chat-1024x700-remote-control-topbar.png`; 20 changed after the topbar fix; hash list in audit.json).
- `docs/implementation/workstreams/vanthor-visual-a11y-acceptance.md` — this document (now PASS re-audit).

No edits to pins, R01, historical evidence, product source, package files or lockfiles from this slice; `git status` clean after commit. Worktree `node_modules` came from `npm ci --ignore-scripts --offline` (local npm cache; gitignored).

## Re-run

```bash
# deterministic only (no browser needed)
node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js

# full: deterministic + live Chromium (writes the evidence dir above)
SHALL_VANTHOR_VISUAL_A11Y=1 SHALL_VANTHOR_VISUAL_A11Y_OUT=reports/evidence/vanthor-visual-a11y-acceptance node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js
```

Optional env: `SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core`, `SHALL_VANTHOR_VISUAL_A11Y_OUT=reports/evidence/vanthor-visual-a11y-acceptance`. Requires Node ≥22 (tested v24.15), `playwright-core@1.66.1` (worktree `node_modules` or `/tmp/w47-pw/...`) and the cached Chromium 1260 under `~/Library/Caches/ms-playwright`. The live run is self-contained: dynamic 127.0.0.1 port, temp dirs, loopback IdP (`SHALL_TEST_ONLY_IDP=1` around the IdP start only), single browser/server, cleaned up in `finally` (temp dir removed, SHALL_* env restored).
