# V6.5 — Living 53B mascot (logo motion) workstream

**Status:** module + tests complete (new files only). Shell/client/style wiring is **not applied** — those existing files are out of this worker's scope and are lead-owned integration points below.
**Branch:** `swarm/v65-logo-motion` · **Base:** `fd92cfb` · **Worktree:** `.worktrees/worker-50-logo-motion`

| New file (only changes on this branch) | Purpose |
|---|---|
| `apps/local-runtime/src/logoMotion.js` | Pure trusted component/helpers: SVG transform + deterministic CSS/JS, client runtime, settings + quick-control state helpers. |
| `apps/local-runtime/test/v65-logo-motion.test.js` | 15 Node tests (no third-party deps): masters read-only, IDs/refs, geometry, motion contract, reduced motion, timers/loops, quick controls. |
| `docs/implementation/workstreams/v65-logo-motion.md` | This handoff. |

**Scope compliance:** no existing file was edited. `apps/local-runtime/src/v3-client.js`, `v3-shell.js`, `v3-style.css`, `app.js`, the `brand/shall-53B` masters and other docs are untouched. The owners of those files should apply §5 below. No raw untrusted SVG markup, remote asset, font, `@import` or CDN is introduced; the module only accepts the local owner-approved 53B master XML (or a trusted master-shaped string) and validates it before rewriting.

---

## 1. What is implemented against V6.5 item 6 / §8

| Requirement | Implementation | Test evidence |
|---|---|---|
| Inspect actual master IDs/groups | Actual IDs from all three masters are required/validated: mascot `mascot-s`, `pill-top`, `pill-bottom`, `eyes`, `eye-left`, `eye-right`, `pupil-left`, `pupil-right`; wordmark `hall`, `letter-h`, `letter-a`, `a-stem`, `a-eye`, `a-pupil`, `letter-l1`, `letter-l2`. `viewBox` must match the variant (`-8 -6 238 76` light/dark, `-8 -6 88 76` mark). | `53B masters are byte-intact…`, `renderLogoMotionSvg…unique prefixed ids` |
| Unique ID prefixes + safe reference rewrite | All `id` attributes become `<prefix>-<id>`; `url(#id)`, `href="#id"`, `xlink:href="#id"` and ARIA idref lists are rewritten and resolved. Missing prefix, duplicate master IDs, missing required IDs, dangling refs, external hrefs, unsafe tags (`script`, `foreignObject`, `style`, `image`, SMIL…), event attributes, `javascript:`/`data:` URIs and DOCTYPE/ENTITY are rejected with `LogoMotionError`. | `…rewrites url/href/xlink:href/aria references…`, `…rejects missing/unsafe/malformed…` |
| Wordmark stays still | Motion classes go only to `mascot-s` → `shall-lm-mascot`, `eyes` → `shall-lm-eyes`, `pupil-left/right` → `shall-lm-pupil`. The `hall` group gets only the inert `shall-lm-wordmark` marker; `a-eye`/`a-pupil` inside the wordmark get no class. Generated CSS never targets the wordmark or letter shapes. | Same test; `logoMotionCss …` (no wordmark / `a-eye` / `letter-` / `hall` selectors) |
| Slow continuous breathing 1–2px over 5–7s | `.shall-lm-mascot` uses `@keyframes shall-lm-breathe` 6.2s `ease-in-out infinite`: `scale(1,1)` → `scale(1.016,1.055)` with `transform-box:fill-box; transform-origin:50% 100%`. At the brand row's 30px logo height this lifts the top of the mascot **≈1.13 rendered px** (computed in the test from master geometry: 52 user units tall, viewBox 76). | `logoMotionCss … motion contract` |
| Natural varied blinking 4–9s, 120–180ms | One pending timer per active root; seeded PRNG (FNV-1a + mulberry32) keyed by the instance prefix makes each instance deterministic but varied. Blink start-to-start interval is drawn from 4000–9000ms; closure duration 120–180ms is put in the `--shall-lm-blink-duration` custom property and `data-lm-blink="true"` triggers the 0.08 scaleY keyframe for `eyes` (white + pupil together). | `client runtime: one deterministic loop…`, `logoMotionCss …` |
| Occasional small synchronized pupils contained in eyes | `data-lm-glance="left|right|up|down|up-left|down-left|up-right|down-right"` translates both `.shall-lm-pupil` elements identically (same selector + one root attribute). Glance dwell 900–1600ms every 5200–11000ms. Offsets are ≤0.65–1.0 user units. A test recomputes `distance(pupil centre + offset, eye centre) + pupil r ≤ eye r` for both pupils on every direction using the master's actual `cx/cy/r` values. | `client runtime: one deterministic loop…`, `logoMotionCss …` |
| Resting shapes preserved | The transform only changes/creates `id`, `class`, `data-*`, `role`/`aria-*`; geometry/paint attributes and element order are untouched. Inline output strips the embedded C2PA `<metadata>` block; the masters themselves (and their C2PA metadata) stay byte-identical. `logoGeometrySnapshot()` (ids/classes/aria/data/xmlns ignored; everything else exact) equals the master for all three variants and decorative mode. | `…preserves all master geometry`, `transforming every master leaves the brand directory byte-identical` |
| `prefers-reduced-motion` from first paint + System policy | (1) `logoMotionHeadScript()` sets `data-logo-motion` (`system|on|off`) on `<html>` in `<head>` before paint. (2) CSS has `@media (prefers-reduced-motion: reduce)` that disables animation/transition unless `html[data-logo-motion="on"]`; `html[data-logo-motion="off"]` unconditionally disables. (3) Runtime listens to `matchMedia('(prefers-reduced-motion: reduce)')` changes. No-JS fallback still respects the media query (default system semantics). | `reduced-motion policy…`, `logoMotionCss…`, `first paint…` + Chrome smoke |
| Explicit On/Off, default gentle when allowed | Stored key `shall.v3.logoMotion`, default `system`. `system` → animate iff OS does not prefer reduce; `on` → explicit opt-in, always animates; `off` → never. `isLogoMotionEnabled()` / `resolveLogoMotionEffectivePreference()` are the shared policy helpers. | `reduced-motion policy…`, `visibility, reduced motion, On/Off preference…` |
| Pause when hidden, stop timers on unmount | `visibilitychange`/`document.hidden` pauses via `data-lm-paused="true"` (CSS `animation-play-state: paused`), clears the timeout and blink/glance attributes. Optional IntersectionObserver + `getClientRects()` pausing handles display:none/collapsed/theme-hidden logo slots. `destroy()` clears timer, observer, listeners and root attributes. | `client runtime: visibility…`, `idempotent install…` |
| No duplicate loops after navigation/theme/login | `installLogoMotion(window)` stores a singleton on `window.__shallLogoMotionRuntime__`; repeated calls/script loads reuse it. A `MutationObserver` reconciles roots after re-render: old roots are destroyed, new ones get one controller. Reconcile is keyed by root node; `refresh()` is idempotent. | `idempotent install…`, `logoMotionClientScript…` (evaluated in `vm` twice) |
| Theme/language quick-control state helpers | `themeQuickControlState`, `languageQuickControlState`, `quickControlState`, `cycleThemePreference`, `logoMotionSettingState`; English + Arabic accessible labels; System/Light/Dark theme cycle; System/en/ar (+ any extra `languages`) with RTL direction and navigator-language resolution. | `theme quick control…`, `language quick control…`, `quickControlState convenience…` |

---

## 2. API (all exports are pure ESM, browser + Node safe)

```js
import {
  SHALL_LOGO_MOTION_VERSION, LogoMotionError,
  LOGO_MOTION_SETTING_KEY,               // 'shall.v3.logoMotion'
  LOGO_MOTION_PREFERENCES, LOGO_MOTION_DEFAULT_PREFERENCE,
  LOGO_MOTION_VARIANTS, LOGO_MOTION_MASTER_FILES, LOGO_MOTION_VIEWBOXES,
  LOGO_MOTION_REQUIRED_IDS, LOGO_MOTION_TIMING, LOGO_MOTION_GLANCE,
  LOGO_MOTION_GLANCE_DIRECTIONS,

  normalizeLogoMotionPreference, resolveLogoMotionEffectivePreference, isLogoMotionEnabled,
  logoMotionHeadScript,
  assertLogoMotionIdPrefix, makeLogoMotionPrefix,
  logoGeometrySnapshot,
  renderLogoMotionSvg,                    // (masterSvg, { idPrefix, variant, decorative?, label? }) -> inline SVG
  logoMotionCss,                          // deterministic global CSS for .shall-logo-motion
  LOGO_MOTION_LIGHT_THEMES, LOGO_MOTION_DARK_THEMES, logoMotionVariantCss, // optional light/dark display switcher
  installLogoMotion,                      // (window) -> singleton runtime (idempotent)
  logoMotionClientScript,                 // deterministic IIFE string that calls installLogoMotion(window)

  QUICK_CONTROL_STORAGE_KEYS, QUICK_THEME_VALUES, SUPPORTED_LANGUAGES, SUPPORTED_LANGUAGE_CODES,
  cycleThemePreference, themeQuickControlState, languageQuickControlState, quickControlState,
  logoMotionSettingState,
} from './logoMotion.js';
```

### `renderLogoMotionSvg` / prefix rules

- `idPrefix` is **required** and validated: `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`, 3–64 chars. Use one distinct prefix per mounted SVG instance (e.g. `makeLogoMotionPrefix('brand-light', 1)` → `shall-lm-brand-light-1`).
- `variant`: `'light' | 'dark' | 'mark'` (must match the master's viewBox). Throws `LogoMotionError` on mismatch.
- `decorative: true` adds `aria-hidden="true"` and removes `role`/`aria-label`; `label: 'Shall'` overrides the root `aria-label`. Both keep geometry identical.
- Output keeps the master's `viewBox`, size, colours, `stroke-*`, `d`, `cx/cy/r`, etc. and strips `<metadata>` + `xmlns:c2pa`.
- Motion hooks in output: root `class="shall-logo-motion shall-logo-motion--<variant>"`, `data-shall-logo-motion="<prefix>"`, `data-logo-motion-variant="<variant>"`; `shall-lm-mascot` on `mascot-s`; `shall-lm-eyes` on `eyes`; `shall-lm-pupil` on both pupils; inert `shall-lm-wordmark` on `hall`.

### DOM contract

| Where | Attribute / value | Meaning |
|---|---|---|
| `<html>` | `data-logo-motion="system|on|off"` | Stored preference (head script/runtime). Default `system`. CSS uses it for Off + explicit-On override. |
| SVG root | `data-shall-logo-motion="<prefix>"` | Instance identity + PRNG seed. Selector for runtime. |
| SVG root | `data-lm-paused="true|false"` | Runtime sets true while hidden/offscreen/reduced/off; CSS pauses `animation-play-state`. |
| SVG root | `data-lm-blink="true"` | Present for the blink duration only. `eyes` gets the blink animation. |
| SVG root | `data-lm-glance="<direction>"` | Present for the glance dwell; both pupils translate identically. |
| SVG root style | `--shall-lm-blink-duration: <120–180>ms` | Per-blink duration driving the blink keyframe. |

The root CSS sets `height: var(--shall-logo-height, 30px); width:auto; display:block; overflow:visible`. Override `--shall-logo-height` per wrapper (or target the wrapper's `.shall-logo-motion`).

### `installLogoMotion(window)` runtime object

`{ version, settingKey, refresh(), destroy(), setPreference(value), getPreference(), isEnabled(), controllerCount(), activeCount() }`.

- Stores itself at `window.__shallLogoMotionRuntime__` (same object for repeated installs; old-version runtimes are destroyed and replaced).
- Reads `data-logo-motion` from `<html>`; if absent uses `localStorage['shall.v3.logoMotion']` (default `system`) and writes the attribute.
- Delegates clicks on `[data-logo-motion-set]` (`system|on|off`) to persist + apply + set `aria-pressed`; listens to `storage` events for cross-tab sync.
- One `MutationObserver` + one `visibilitychange` listener + one media-query `change` listener + one `click` listener (all removed by `destroy()`). One pending `setTimeout` per active root.
- Optional IntersectionObserver; when absent, document-hidden pausing still works and CSS handles reduced motion.

### Settings / labels (`logoMotionSettingState(preference, locale) → 'en'|'ar'`)

Returns `{ key, value, label, description, options:[{value:'system'|'on'|'off', label, accessibleLabel, selected}] }` with English and Arabic labels ("System / On / Off", "النظام / تشغيل / إيقاف") and full accessible labels. Default and invalid values normalize to `system`.

### Quick-control state helpers

`themeQuickControlState({ preference='system', prefersDark=false, locale='en' })` returns:

```
{ type:'theme', storageKey:'shall.v3.theme', preference, resolvedTheme, next, label, nextLabel,
  ariaLabel, title, options:[{value,label,accessibleLabel,selected}],
  button:{ text, ariaLabel, title, value:next, dataset:{ themeSet: next } } }
```

- Cycle: `system → light → dark → system` via `cycleThemePreference` (existing extended themes `midnight`/`high-contrast` are labelled and return to `system` first).
- Accessible labels always include the current and target theme: e.g. `"Theme: System. Activate to switch to Light."`, `"المظهر: تلقائي. التبديل إلى فاتح."`
- All three option labels exist: System, Light, Dark with per-option accessible labels; tests assert the accessible strings in both locales.

`languageQuickControlState({ preference='en', locale='en', languages=SUPPORTED_LANGUAGES, navigatorLanguages=[], includeSystemInCycle=false })` returns:

```
{ type:'language', storageKey:'shall.v3.locale', preference, language, dir, next, nextWithSystem,
  label, currentDisplay, nextLabel, ariaLabel, title,
  options:[{value:'system'|'en'|'ar'|…, label, accessibleLabel, dir, selected}],
  button:{ text, ariaLabel, title, value:next, dataset:{ localeSet: next }, lang, dir } }
```

- `preference` accepts `'system'`, `'en'`, `'ar'`, or any code from the `languages` array (strings or `{code,label,nativeLabel,dir}` objects). Extra existing languages are preserved in `options` and the cycle.
- `'system'` resolves the first supported base language from `navigatorLanguages` (e.g. `['ar-AE'] → 'ar'`), fallback `en`.
- `next` toggles among languages (en → ar → en, or ar → fr → en with extras); `nextWithSystem` cycles `system → first → … → system`. `dir` is `rtl` for `ar`.
- English UI aria e.g. `"Language: English. Activate to switch to العربية."`; Arabic UI uses Arabic strings (`اللغة: … التبديل إلى …`). Language names remain native.

`quickControlState({ themePreference, languagePreference, prefersDark, locale, ... })` returns `{ theme, language }` for a single shell render. Storage keys mirror existing settings (`shall.v3.theme`, `shall.v3.locale`, `shall.v3.logoMotion`).

---

## 3. Motion contract

| Motion | Numbers | Notes |
|---|---|---|
| Breathing | 6.2s (5–7s), `ease-in-out`, infinite; scale `(1.016, 1.055)` from bottom-centre | 1.13 rendered px lift at 30px; CSS only (runs first paint, no JS needed). |
| Blink | starts every 4000–9000ms (start-to-start); closure 120–180ms; `scaleY(0.08)` on `eyes` | Driven by per-root seeded scheduler; `--shall-lm-blink-duration` set inline. Initial blink 4–9s after activation. |
| Glance | dwell 900–1600ms; start-to-start 5200–11000ms; simultaneous both pupils | 8 directions, offsets in `LOGO_MOTION_GLANCE`; center is the resting state (no attribute). Transition 520ms. |
| Pause | `document.hidden`/visibilitychange, or root offscreen/no client rects | `data-lm-paused="true"`; pending timer cleared; blink/glance attrs removed. Resume reschedules from now. |
| Reduced motion | CSS media query pauses by default; explicit On overrides; Off always off | See policy table below. |

### Reduced-motion policy (preference × OS)

| Preference | OS `prefers-reduced-motion: reduce`? | Animates? | CSS source |
|---|---|---|---|
| `system` (default) | yes | **No** | `@media … { html:not([data-logo-motion="on"]) … { animation:none; transition:none; transform:none } }`; runtime `isEnabled()` false → no timers. |
| `system` | no | **Yes** | default animation declarations; runtime enabled. |
| `on` | yes | **Yes** (explicit opt-in) | media rule excludes `[data-logo-motion="on"]`. |
| `on` | no | **Yes** | same. |
| `off` | either | **No** | `html[data-logo-motion="off"] … { animation:none; transition:none; transform:none }`; runtime no timers. |

No-JS/first-paint: CSS alone implements the `system`/reduce and `off` rows; `logoMotionHeadScript()` writes the stored preference before paint so `off`/`on` are correct on first paint. Default (no attribute, no JS) = gentle motion allowed only when the OS does not request reduce.

> **Note:** explicit `on` is intentionally an opt-in override of the OS reduce preference (the System option remains the default and respects it). If product policy later requires OS reduce to always win, change the `:not([data-logo-motion="on"])` selectors + add a runtime test for that rule.

---

## 4. Verification run on this worktree

No `node_modules` exist in this isolated worktree, so the full repo suite could not run here (lead runs `make test` after integration). The new test file uses only `node:` builtins and the new module, so it runs standalone.

```bash
node --check apps/local-runtime/src/logoMotion.js
cd apps/local-runtime && node --test test/v65-logo-motion.test.js
# ℹ tests 15 · pass 15 · fail 0
```

Evidence covered by the 15 tests:

1. Master SHA-256/bytes equal `brand/shall-53B/manifest.json`; actual ids/groups match the required set; mark has no wordmark ids.
2. Brand directory file list/size/sha before and after all transforms is identical (masters not modified).
3. All three variants: deterministic output, same ID count as master, unique prefixed IDs, no bare master IDs, `logoGeometrySnapshot(transformed) === logoGeometrySnapshot(master)`, C2PA metadata stripped only from inline output; decorative + escaped label cases; wordmark letter eye unaffected; only mascot/eyes/pupils get motion classes.
4. Reference fixture: `url()`, quoted url, `href`, `xlink:href`, `aria-labelledby`, `aria-describedby`, style url all rewritten; two prefixes never overlap ids; every reference resolves inside its own instance; duplicate ID, missing required ID/hall, invalid prefix, mismatched viewBox, unresolved ref, external href/url, script, onload, DOCTYPE all throw.
5. CSS deterministic/local-only; exact breathing keyframe 6.2s & 1.13px lift at 30px; blink keyframe 145ms fallback within 120–180; all glance selectors target both pupils; wordmark/letter selectors absent; pause/off/reduce selectors exact; pupil containment from actual master cx/cy/r; optional variant CSS theme buckets.
6. Policy matrix (`system/on/off` × reduce) and head script in `vm` for `on`, `off`, `system`, missing, invalid and throwing `localStorage`.
7. Fake-clock/fake-DOM runtime: 120s of events — blink intervals 4000–9000 & durations 120–180 (multiple distinct values), glance intervals 5200–11000 & dwell 900–1600 (multiple directions); same seed reproduces exact schedule, different seed differs; exactly one pending timeout.
8. Idempotent install: repeat install/refresh doesn't add listeners/controllers/timers; retired root cleaned & frozen; new roots get scheduled; two visible slots = two independent timers; `destroy()` clears timers/listeners/attributes/observer; reinstall works.
9. Runtime visibility/reduced/preference: hidden pauses timers & sets paused; visible resumes with first blink 4–9s later; `system`+reduce pauses; `on` overrides reduce; `off` stays off; offscreen pauses; `[data-logo-motion-set]` click persists/applies & updates `aria-pressed`; storage event syncs; first paint with reduce/stored-off schedules zero timers.
10. `logoMotionClientScript()` is deterministic, self-contained (evaluated in a fresh `vm` context with only `window`), installs the singleton, and a second execution reuses the same runtime/loop.
11. Theme & language quick-control helpers: labels/accessible labels in en/ar, cycle values, resolved system theme, `midnight`/`high-contrast`, system-language resolution with `navigatorLanguages`, RTL, extra languages, option lists, settings labels.

### Real-browser smoke (temporary page in `/tmp`, not committed)

Headless Google Chrome (`--headless=new --disable-gpu --virtual-time-budget=2500 --dump-dom`) loaded a temp page with `logoMotionCss()+logoMotionVariantCss()`, `logoMotionHeadScript()`, inline light/dark/mark SVGs, and `logoMotionClientScript()`:

- 41 element ids, 41 unique, all prefixed (`shall-lm-brand-light-*` etc.); runtime installed (`controllerCount=3` = light + dark + mark; `activeCount=2` because the theme-hidden dark master is paused by the display:none/IntersectionObserver check).
- `getComputedStyle(mascot).animationName = "shall-lm-breathe"`, `animationDuration = "6.2s"`, `animationPlayState = "running"`, root height `30px`; `lightDisplay=block`, `darkDisplay=none`.
- Setting `data-lm-blink="true"` + `--shall-lm-blink-duration:150ms` → `eyes` computed `animationName="shall-lm-blink"`, duration `"0.15s"`.
- `data-lm-glance="left"` (with transition disabled for the synchronous read) → both pupils computed `matrix(1,0,0,1,-1,0)` (identical/synchronized).
- `document.documentElement.dataset.theme='dark'` → dark SVG `display=block`, light `display=none`.
- With `--force-prefers-reduced-motion`: `matchMedia(...).matches === true`, mascot `animationName="none"`, `activeCount=0`, root `data-lm-paused="true"`.
- A 760×260 screenshot confirmed the light master renders as the normal orange `Shall` wordmark + mascot at 30px; mark renders below as expected.

These smoke checks are evidence for this handoff only; they are not a committed browser test (the repo has no Playwright dependency installed in this worktree).

---

## 5. Integration notes (lead-owned edits to existing files — not done here)

### 5.1 `apps/local-runtime/src/v3-shell.js` — render trusted inline SVG instead of `<img>` for the brand row

```js
import { readFileSync } from 'node:fs';
import {
  renderLogoMotionSvg, logoMotionCss, logoMotionVariantCss,
  logoMotionHeadScript, logoMotionClientScript,
} from './logoMotion.js';

const motionMaster = (file) => readFileSync(new URL(`../../../brand/shall-53B/${file}`, import.meta.url), 'utf8');
const MOTION_MASTER = {
  light: motionMaster('shall-53B-logo-light.svg'),
  dark: motionMaster('shall-53B-logo-dark.svg'),
  mark: motionMaster('shall-53B-mark.svg'),
};
// One prefix per rendered slot; distinct on the page. Deterministic across requests.
const BRAND_MOTION = {
  light: renderLogoMotionSvg(MOTION_MASTER.light, { idPrefix: 'shall-lm-brand-light', variant: 'light' }),
  dark: renderLogoMotionSvg(MOTION_MASTER.dark, { idPrefix: 'shall-lm-brand-dark', variant: 'dark' }),
  mark: renderLogoMotionSvg(MOTION_MASTER.mark, { idPrefix: 'shall-lm-brand-mark', variant: 'mark', decorative: true }),
  mobile: renderLogoMotionSvg(MOTION_MASTER.mark, { idPrefix: 'shall-lm-mobile-mark', variant: 'mark', decorative: true }),
};
```

In `renderV3Shell`:

```html
<!-- <head> -->
<style>${shallLogoCss()}${logoMotionCss()}${logoMotionVariantCss()}</style>
<script>${logoMotionHeadScript()}</script>   <!-- before first paint; after/in head is fine -->

<!-- brand row: keep the anchors/wrappers -->
<a class="brand" href="/v3">
  <span class="brand-wordmark">${BRAND_MOTION.light}${BRAND_MOTION.dark}</span>
  <span class="brand-compact">${BRAND_MOTION.mark}</span>
</a>
<!-- line 67 mobile topbar logo: replace the renderShallLogo(...) call with -->
<span class="topbar-mobile-logo">${BRAND_MOTION.mobile}</span>

<!-- end of body, before <script type="module" src="/v3/client.js"></script> -->
<script>${logoMotionClientScript()}</script>
```

Keep `shallLogoCss()` because other views still call `renderShallLogo`. Choose either to render inline SVGs for the brand or leave the existing `<img>` branding for non-nav surfaces; the task only requires the nav brand mascot.

`apps/local-runtime/src/v3-style.css` additions (existing file — lead edit):

```css
.brand-wordmark .shall-logo-motion { --shall-logo-height: 30px; }
.brand-compact .shall-logo-motion { --shall-logo-height: 28px; }
.topbar-mobile-logo .shall-logo-motion { --shall-logo-height: 24px; }
```

`logoMotionVariantCss()` hides light/dark by default and shows the right one for the existing `html[data-theme]` buckets (`light`/`sand` → light; `dark`/`midnight`/`high-contrast`/`navy`/`forest` → dark); the mark variant is always left visible. The old `.brand-wordmark` / `.brand-compact` display rules in `v3-style.css` continue to work.

The inline `<script>` before the module uses the tested `logoMotionClientScript()` IIFE; no route/import is needed for the motion loop itself. It installs before the body's module script, then reconciles via `MutationObserver` after any SPA re-render. Because the install is keyed on `window.__shallLogoMotionRuntime__`, repeated script evaluation/navigation/login cannot create duplicate loops.

### 5.2 Quick controls beside the logo (theme / language)

Server-side initial markup (defaults; client sync below overwrites for stored state). Use the helper for accessible labels:

```js
import { themeQuickControlState, languageQuickControlState } from './logoMotion.js';
const themeQuick = themeQuickControlState({ preference: 'system', locale: 'en' });
const localeQuick = languageQuickControlState({ preference: 'en', locale: 'en' });
```

```html
<button type="button" class="icon-btn brand-quick" data-quick-theme
  data-theme-set="${themeQuick.next}" aria-label="${themeQuick.ariaLabel}" title="${themeQuick.title}">
  <span aria-hidden="true">◐</span>
</button>
<button type="button" class="icon-btn brand-quick" data-quick-locale
  data-locale-set="${localeQuick.next}" aria-label="${localeQuick.ariaLabel}" title="${localeQuick.title}">
  <span aria-hidden="true">ع</span>
</button>
```

To update labels/next values in the browser, serve the pure module and import the helpers in `v3-client.js`:

```js
// app.js
const V3_LOGO_MOTION = readFileSync(new URL('./logoMotion.js', import.meta.url), 'utf8');
app.get('/v3/logo-motion.js', (c) => c.body(V3_LOGO_MOTION, 200, {
  'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache',
}));
```

```js
// v3-client.js (top)
import { themeQuickControlState, languageQuickControlState } from './logo-motion.js';

function syncBrandQuickControls() {
  const root = document.documentElement;
  const locale = root.lang === 'ar' ? 'ar' : 'en';
  const themeButton = document.querySelector('[data-quick-theme]');
  if (themeButton) {
    const state = themeQuickControlState({
      preference: root.dataset.themePreference || root.dataset.theme || 'system',
      prefersDark: matchMedia('(prefers-color-scheme: dark)').matches,
      locale,
    });
    themeButton.setAttribute('data-theme-set', state.next);
    themeButton.setAttribute('aria-label', state.ariaLabel);
    themeButton.setAttribute('title', state.title);
  }
  const languageButton = document.querySelector('[data-quick-locale]');
  if (languageButton) {
    const state = languageQuickControlState({ preference: locale, locale });
    languageButton.setAttribute('data-locale-set', state.next);
    languageButton.setAttribute('aria-label', state.ariaLabel);
    languageButton.setAttribute('title', state.title);
  }
}
```

Important: the existing `data-theme-set` / `data-locale-set` delegated handler is inside `if (state.view === 'settings')` (v3-client.js around the settings branch), so brand-row buttons need their own global handler:

```js
document.addEventListener('click', (event) => {
  const themeButton = event.target.closest?.('[data-quick-theme]');
  if (themeButton) { applyTheme(themeButton.dataset.themeSet); syncBrandQuickControls(); return; }
  const languageButton = event.target.closest?.('[data-quick-locale]');
  if (languageButton) { applyLocale(languageButton.dataset.localeSet, { persist: true }); syncBrandQuickControls(); return; }
});
```

Call `syncBrandQuickControls()` once after `initTheme(); applyLocale(...)` at boot, and after `applyTheme`/`applyLocale` (including the `matchMedia('(prefers-color-scheme: dark)')` listener). It only touches the two brand-row buttons; remove/retire the redundant sidebar `#v3-theme-toggle` per the unified-sidebar work.

### 5.3 Settings → Logo motion (System / On / Off)

In `renderSettings()` (v3-client.js, next to the Appearance card):

```js
import { logoMotionSettingState } from './logo-motion.js';
const motionState = logoMotionSettingState(document.documentElement.getAttribute('data-logo-motion') || 'system', currentLocale());
```

```html
<div class="card setting-card">
  <h3>${esc(motionState.label)}</h3>
  <p>${esc(motionState.description)}</p>
  <div class="row" role="group" aria-label="${esc(motionState.label)}">
    ${motionState.options.map((option) => `<button type="button" class="btn ${option.selected ? 'primary' : ''}" data-logo-motion-set="${option.value}" aria-pressed="${option.selected ? 'true' : 'false'}" aria-label="${esc(option.accessibleLabel)}">${esc(option.label)}</button>`).join('')}
  </div>
</div>
```

`installLogoMotion` already delegates `[data-logo-motion-set]` clicks: it writes `localStorage['shall.v3.logoMotion']`, sets `data-logo-motion` on `<html>`, updates `aria-pressed` on all such buttons, and refreshes all controllers. A new settings render should use `logoMotionSettingState(currentPreference, currentLocale)` so the `primary`/`aria-pressed` classes are right; no extra listener is required. You can style `.setting-card .btn[aria-pressed="true"]` instead of re-rendering on click if preferred.

### 5.4 Checks after wiring

- Page source: every SVG id unique & prefixed; light/dark generated markup has `role="img"`; no `<img>` logo left in brand row; all `<script>` blocks inline (no new CDN).
- Reduced motion: OS reduce → no `shall-lm-breathe` computed animation & zero pending timers until user chooses On; reload after choosing Off stays still from first paint.
- Navigation/route changes, theme toggle, language toggle, login/account switch, settings save: `window.__shallLogoMotionRuntime__.controllerCount()` stays equal to the number of logo SVGs in the DOM; no extra controllers.
- Tab hidden/visible: `data-lm-paused` toggles, no blink/glance attr changes while hidden.
- Quick controls: click cycles theme System → Light → Dark with visible focus; `aria-label` contains current + target theme (English/Arabic); language button toggles `lang`/`dir` and RTL; keyboard reachable; screen-reader name not "button".
- Settings radios/buttons: System/On/Off labels + accessible labels from helper in both locales.

---

## 6. Limits / notes

- **Existing UI untouched.** This worker did not edit `v3-shell.js`, `v3-client.js`, `v3-style.css`, `app.js`; until the lead applies §5 the animated logo/quick controls/settings are not visible in the running app. The module and tests are the deliverable.
- **Browser runtime is tested in Node with a fake DOM + fake clock + `vm` self-containment**, plus the temporary headless-Chrome smoke §4. There is no committed cross-browser/e2e test in this worktree (no `node_modules` here).
- **Inline output strips C2PA `<metadata>`** (and the c2pa namespace) from the SVG string placed in the page; the three masters and manifest remain byte-identical with metadata intact. Re-embedding provenance in rendered DOM is not done.
- **Reduced-motion semantics:** explicit `on` overrides OS reduce by design; `system` is default and follows OS from first paint. See the note in §3.
- **Unique prefixes are the caller's responsibility per mounted SVG.** The module enforces syntax, uniqueness within one instance, and fails loudly on duplicate master ids; `makeLogoMotionPrefix(slot, sequence)` produces deterministic safe prefixes. Reusing the same prefix for two simultaneously mounted SVGs would duplicate DOM ids.
- **Blink/glance need JS** (the client runtime) — with JS disabled only the CSS breathing runs; reduced-motion and Off CSS still hold. The first-paint head script is required for stored On/Off correctness before JS runtime install.
- **Theme-hidden logo variants** (`display:none` light/dark) are paused via `getClientRects()`/IntersectionObserver where supported; if a browser lacks IntersectionObserver, their CSS animations are not visible anyway and timers may keep running while hidden until the document is hidden. Document-hidden pause uses `visibilitychange` and works without IntersectionObserver.
- **Extra languages** must be passed explicitly via `languages`; `SUPPORTED_LANGUAGES` is the existing `en`/`ar` pair from `general.language` in `settingsRegistry.js`. No new language strings were added to the shell's translation tables (lead-owned).
- **No change to existing theme storage keys or event attribute names:** helpers return `data-theme-set` / `data-locale-set` compatible with the existing settings controls.
- **Rollback:** delete the three new files (no existing file or master was changed). Nothing to migrate.
