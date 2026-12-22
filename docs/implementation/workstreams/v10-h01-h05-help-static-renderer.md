# V10 H01/H05 — Pure deterministic offline help static export renderer

**Status:** **BUILT · FIXTURE_TESTED — pure renderer only. NOT wired, NOT packaged UI, NOT H01/H05 complete.**
**Branch:** `swarm/v10-h01-h05-help-static-renderer` · **Base:** `e02156bbdb5fc82565677ef04f7fb5cc9a6cc51b`
**Worktree:** `.worktrees/worker-323-help-renderer` · **Task:** SW-323 / H01 / H05 · **Tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Evidence label:** FIXTURE_TESTED — pure module + `node:test` fixtures only. No UI, browser, route, runtime, package, app.js or v3-client change was made or exercised.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `packages/shall-product/src/helpStaticRenderer.js` | **NEW** — pure deterministic standalone offline help export renderer + manifest verifier |
| `packages/shall-product/test/helpStaticRenderer.test.js` | **NEW** — 18 focused `node:test` tests including a DOM-shim execution of the embedded local search script |
| `docs/implementation/workstreams/v10-h01-h05-help-static-renderer.md` | **NEW** — this handoff |

**No existing file was modified.** No `index.js` re-export, no `helpCenter.js`/`helpBundle.js` change, no `docs/help/**` change, no `app.js` / `v3-client.js` / route / runtime / packaging change. The module never reads/writes real files, never reads a clock, never touches the network and never dispatches a product action. `renderHelpStaticSite` returns strings; the caller owns any file writing.

Import until the Lead adds a re-export:

```js
import {
  renderHelpStaticSite,
  renderHelpStaticPage,
  verifyHelpStaticExport,
  escapeHtml,
  helpStaticDirection,
  HELP_STATIC_SCHEMA,
  HELP_STATIC_MANIFEST_SCHEMA,
  HELP_STATIC_CAPABILITIES,
} from '@shall/shall-product/src/helpStaticRenderer.js';
```

## 2. Governing text and inputs read

- `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` **§16** — H01/H05 acceptance rows (and H03/H04/H06/H08 context) read in full.
- `packages/shall-product/src/helpBundle.js` — `buildHelpBundle`, `validateHelpBundle`, `helpSourceHash`, `canonicalJson`, `sha256Hex`, bundle manifest/digest shapes, secret and private-path detectors.
- `packages/shall-product/src/helpCenter.js` — stable `<slug>#<anchor>` deep-link convention, locale fallback and article/search shapes.
- `packages/shall-product/src/helpUiController.js` — `helpUiDirection` (rtl for Arabic-family bases) and its read-only capability wording.
- Base `docs/help/shall-help.v1.json` — schema v1.2.0: 23 bilingual articles, 7 categories, 60 error codes, 20 flags, 45 contextual `?` interactive entries, 23 synthetic examples per locale.

Source input is `shall.help.source.v1` (`articles` array) **or** a validated `shall.help.bundle.v1` built by `buildHelpBundle`. A bundle can be accompanied by `options.source` (hash-checked with `helpSourceHash`) to restore source-only synthetic examples and contextual `?` entries. Without it, bundle input still renders all bundle content, indexes, search, semantics and manifest.

## 3. API surface

| Export | Purpose |
|---|---|
| `renderHelpStaticSite(input, options?)` | Render one HTML page per locale plus `manifest.json`; returns files + manifest + validation |
| `renderHelpStaticPage(input, locale, options?)` | Render one standalone locale page/file descriptor (does not generate a manifest) |
| `verifyHelpStaticExport(exportResult)` | Recompute every hash and re-run content/safety checks against an export or tampered copy; never throws on malformed input |
| `escapeHtml(value)` | Escapes `& < > " '`; the renderer uses a double-quote attribute escape internally |
| `helpStaticDirection(locale)` | `rtl` for Arabic/Hebrew-family bases, else `ltr` (delegates to `helpUiDirection`) |
| `HELP_STATIC_SCHEMA` / `HELP_STATIC_PAGE_SCHEMA` / `HELP_STATIC_VERSION` | `shall.help.static.export.v1`, `shall.help.static.page.v1`, `1.0.0` |
| `HELP_STATIC_MANIFEST_SCHEMA` / `HELP_STATIC_VALIDATION_SCHEMA` / `HELP_STATIC_SEARCH_SCHEMA` | manifest / validation / embedded search schemas |
| `HELP_STATIC_MANIFEST_FILE` | `manifest.json` |
| `HELP_STATIC_CAPABILITIES` | Frozen read-only capability statement (all action/network booleans false; `actionTaken:'none'`, `sideEffects:'none'`) |
| `HELP_STATIC_UI_TEXT` | Frozen en/ar UI strings; other locale bases fall back to English chrome (content still uses the requested locale) |
| `HelpStaticRendererError` | Typed error with `.code` and `.details`; fail closed before returning unsafe output |

### `options`

| Key | Meaning |
|---|---|
| `locales` | Optional subset/order of declared bundle locales. Default: `bundle.locale.locales` order. Undeclared/empty throws `help-static/unknown-locale` or `invalid-options`. |
| `generatedAt` | Optional caller-pinned string. No clock is read; if omitted the bundle's `generatedAt` or `null` is used. It is recorded in the manifest/footer only. |
| `source` | Optional source matching a bundle input (`helpSourceHash` must equal `bundle.generatedFrom.sourceHash`); enables source-only examples and `?` entries. Mismatch throws `help-static/source-mismatch`. |

### `renderHelpStaticSite` return shape

```js
{
  schema: 'shall.help.static.export.v1', version: '1.0.0',
  locales: ['en', 'ar'], defaultLocale: 'en', generatedAt: null,
  helpCapability: HELP_STATIC_CAPABILITIES,
  files: [
    { name: 'en/index.html', mediaType: 'text/html; charset=utf-8', locale: 'en', direction: 'ltr', bytes, sha256, content },
    { name: 'ar/index.html', mediaType: 'text/html; charset=utf-8', locale: 'ar', direction: 'rtl', bytes, sha256, content },
    { name: 'manifest.json', mediaType: 'application/json; charset=utf-8', bytes, sha256, content },
  ],
  manifest: { schema: 'shall.help.static.manifest.v1', version, algorithm: 'sha256', generatedAt,
              locales, defaultLocale, fallbackLocale, source: {schema, version, sourceHash, sourceStatus, updatedAt, behaviorBaseline},
              bundleExportDigest, helpCapability, files: [descriptors], counts,
              validation: {schema, ok, checks, failures, warnings, summary} },
  validation: verifyHelpStaticExport(result),
}
```

- File order is locale order, then `manifest.json`. Each HTML file and the manifest are byte-deterministic (no clock/random/environment).
- `manifest.files` lists the HTML file descriptors only; it deliberately does **not** list itself (self-hash recursion). The export envelope's `files[]` contains `manifest.json` with its own `bytes`/`sha256`; verification checks the parsed manifest content equals `export.manifest`.
- `manifest.files[].name`/`sha256`/`bytes` are always present; `mediaType` and HTML `locale`/`direction` are also included.
- `renderHelpStaticPage` returns `{schema:'shall.help.static.page.v1', version, locale, direction, name, mediaType, bytes, sha256, content, validation}`.

## 4. HTML contract (per locale)

- **Document**: `<!doctype html>`, `<html lang="<locale>" dir="ltr|rtl">`, UTF-8 meta, responsive viewport, `color-scheme`, `referrer=no-referrer`, title, one `h1`, article `h2`, section/index `h3`, `<nav>`, `<main id="main" tabindex="-1">`, labelled landmarks, `<a class="skip-link" href="#main">`, `dir="auto"` on text content.
- **Direction**: en page root `lang="en" dir="ltr"`; ar page root `lang="ar" dir="rtl"`; locale switch links carry their own `lang`/`hreflang`/`dir` and `aria-current="page"`. Identifiers/error codes use `dir="ltr"` + `unicode-bidi: isolate`.
- **Grouped table of contents**: approved categories in bundle navigation order (empty groups skipped), localised label, one `#<slug>` link per article, exactly once, critical-safety badge where applicable.
- **Anchors / deep links**: article element `id="<slug>"`; each section `id="<slug>#<anchor>"` (the exact `helpCenter` locale-independent deep-link string), a visible permalink anchor, and `data-help-anchor` / `data-help-deep-link`. Safe identifier regexes (`^[a-z0-9][a-z0-9-]*$`) fail closed; section anchors are unique within an article.
- **Error-code index**: one row per bundle error code (`<code dir="ltr">`), localised summary, localised recovery-topic title linked to the exact `deepLink` target.
- **Capability/status index**: all 20 flags with localised label/status and a deep link to the topic with a localised title.
- **Contextual `?` index (source available)**: 45 read-only links, each with `data-help-id`, `data-help-kind`, `data-help-readonly="true"`, `data-help-no-action="true"`, `?` marker and a link to its exact article section. No button, no action dispatch; the page also carries a role=`note` read-only statement and body `data-help-semantics="read-only"`, `data-help-no-action="true"`, `data-help-invokes-described-action="false"`.
- **Synthetic examples**: source examples with `synthetic: true` for that locale are rendered as labelled list items with `data-example-id`; bundle-only input omits them (use `options.source`).
- **Actions**: the only `<button>` elements are inside the help search `<form id="help-search-form">` (`search` submit + clear); there is no product action button, `formaction`, `role="button"`, inline handler or product form. Source `actions`/`screens` are not rendered as controls.
- **Accessibility/CSS**: skip link, focus-visible outlines, `:target` highlight/scroll margins, reduced-motion media query, light/dark variables, logical properties (RTL-safe), contrast, responsive mobile table cards, print fallback. No hover-only interaction; the search input has a real `<label>` and `aria-describedby` status (`role="status"`, `aria-live="polite"`).

## 5. Search: embedded local-only progressive enhancement

- One inert `<script type="application/json" id="help-search-index">` per locale contains the localised documents (`id/slug/title/category/label/headings/sections/aliases/errorCodes/labels/examples`), UI strings and read-only capability flags. It contains no other locale's documents and no product actions.
- JSON is escaped for `<`, `>`, `&`, U+2028, U+2029 (`\u003c` …) so model text cannot close the script element.
- One fixed inline `<script>` (returned/executed only by the browser) reads that JSON via `textContent`/`JSON.parse`, folds Arabic diacritics/alef variants, AND-matches terms across title/headings/aliases/error codes/category/labels/examples/body, ranks by field weight, writes results with `createElement` + `textContent` (no `innerHTML`), links only to `#slug` / `#slug#section` targets, updates the polite status, intercepts submit (`preventDefault`), supports input/clear/Escape.
- With JavaScript disabled, all articles/TOC/indexes remain navigable and a `<noscript>` message explains search needs JavaScript.
- Client script avoids `fetch`, XHR, WebSocket, EventSource, `sendBeacon`, `importScripts`, `window.open`, storage, cookies, `eval`, `document.write` and HTML sinks.
- **CSP meta** (all pages): `default-src 'none'; script-src 'sha256-<script hash>'; style-src 'sha256-<style hash>'; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`. No `'unsafe-inline'`, `'unsafe-eval'`, wildcard, host or `'self'` source; the one `<style>` and one executable `<script>` are pinned by exact SHA-256 base64 hashes. No external CDN/font/image/CSS/JS, no `url()`, no `@import`, no `<link>`, no inline style attribute.
- Source text containing `http(s)://` (or ftp/ws/wss/file schemes) is rejected (`help-static/validation-failed` → `external-url`) instead of being made active; all non-fragment links are only the generated relative locale pages (`../<locale>/index.html`).

## 6. Validation and manifest integrity

`renderHelpStaticSite` runs content validation before returning and again via `verifyHelpStaticExport`, throwing `HelpStaticRendererError('help-static/validation-failed', …)` on any failure. Checks (grouped `checks`):

| Group | Examples of failure codes |
|---|---|
| `structure` | `missing-doctype`, `missing-html-root`, `missing-style`, `missing-files`, `invalid-file`, `invalid-export` |
| `manifest` | `invalid-manifest`, `manifest-file-mismatch`, `missing-file`, `unlisted-file`, `duplicate-file`, `unsafe-file-name`, `missing-validation`, `counts-mismatch` |
| `hash` | `file-hash-mismatch`, `file-size-mismatch`, `manifest-entry-mismatch` |
| `locale` | `lang-mismatch`, `direction-mismatch`, `missing-lang`, `missing-dir` |
| `csp` | `missing-csp`, `weak-csp`, `csp-hash-mismatch` |
| `external` | `external-url`, `remote-script`, `forbidden-link-element`, `forbidden-element`, `meta-refresh`, `protocol-relative-url`, `css-import`, `css-url` |
| `handlers` | `inline-handler`, `inline-style-attribute`, `unsafe-url-scheme` |
| `actions` | `action-button`, `unexpected-form`, `form-action`, `formaction-attribute`, `role-button`, `missing-search-form` |
| `links` | `broken-internal-link`, `broken-locale-link`, `duplicate-id`, `unexpected-link` |
| `semantics` | `missing-skip-link`, `missing-main`, `missing-nav-label`, `h1-count`, `missing-h2`, `missing-focus-styles`, `missing-reduced-motion`, `missing-search-status` |
| `search` | `missing-search-index`, `invalid-search-index`, `search-locale-mismatch`, `search-document-count`, `unsafe-search-index` |
| `script` | `script-count`, `unsafe-client-script`, `client-script-inert`, `csp-hash-mismatch` |
| `secrets` | `secret-pattern`, `private-path` (reuses helpBundle detectors; findings carry detector id + file, never the matched value) |

- URLs in source text are rejected before any output is returned; secrets/private paths are already rejected by `validateHelpBundle` (error code `help-static/invalid-bundle`) and never echoed. The renderer validates only against these detectors — no claim of complete secret discovery.
- `verifyHelpStaticExport` does not trust `exportResult.validation`/`manifest.validation.ok`; it recomputes hashes, manifest-file equality, HTML contract/CSP hash, internal links, search index and secrets. Tamper tests cover content change, recomputed descriptor with stale manifest, manifest object change, manifest.json change, missing file and malformed inputs.
- **Integrity is not authenticity.** Hashes detect accidental/naive tampering only; a signer would be required outside this pure module for adversarial provenance.
- `manifest.validation.warnings` preserves honest bundle review warnings from `validateHelpBundle` (base source is unreviewed: 20 warnings); it does not silently mark the help content reviewed.

## 7. Test coverage and evidence (final tree, 2026-12-23, Node v24.15.0)

`packages/shall-product/test/helpStaticRenderer.test.js` — **18 tests, 18 pass, 0 fail**:

1. manifest file names/sha256/bytes/counts/validation; manifest.json equals manifest object.
2. tampered content / descriptor / manifest object / manifest.json / missing file / malformed export all fail verification.
3. both locales deterministic valid-ish standalone HTML, exactly one h1, h2/h3, landmarks, labels, skip link, focus/reduced-motion CSS, unique ids and resolving internal links.
4. source and reversed/reordered source produce identical files/manifest; source input not mutated; pinned `generatedAt` deterministic; page helper agrees with site page.
5. grouped TOC covers every article once; every article/section anchor and deep link exists; section anchors stable `<slug>#<anchor>`.
6. every error code/summary/recovery deep link localised and target exists.
7. capability index labels/statuses/deep links localised and targets exist.
8. embedded search schema/locale/document completeness, no product action fields, JSON `<` escaping, client script has no network/HTML-sink API.
9. DOM-shim execution of embedded client script: en query finds Backup topic, result links resolve, no-results message, submit `preventDefault`, clear resets + focus, Escape resets, Arabic benchmark query `ازاي أوقف الوكيل؟` returns a local result.
10. XSS payloads in title/heading/body/alias/category/flag/error summary/example are escaped in HTML; JSON data keeps original strings via `\u003c`; only 2 script elements and 2 closing tags remain.
11. no http/ftp/ws/file URLs, `<link>`, remote `<script src>`, iframe/object/embed/base, `@import`, `url(`, inline handlers/style attrs, `javascript:`/`data:` href, product form, formaction, role=button or action buttons outside search; every href is local fragment/relative locale page.
12. source URL text fails closed (`help-static/validation-failed`, `external-url`).
13. fake GitHub token / `/Users/...` private path fail closed without echoing the value; base output contains none.
14. CSP strict directives and SHA-256 hash match for the exact style/client script; script-text tamper produces `csp-hash-mismatch`.
15. contextual `?` entries: 45 links, all resolve, read-only/no-action data attributes, no buttons; English accessibility name and Arabic title present.
16. synthetic examples count/localisation; bundle-only omits extras; bundle+source equals source render; source hash mismatch throws.
17. `locales:['en']` produces a valid one-page export with no locale nav; unknown/invalid locale options throw.
18. module purity scan (no fs/network/clock/random/env/timers), frozen UI/capability exports, en/ar UI strings.

```bash
cd .worktrees/worker-323-help-renderer

node --test packages/shall-product/test/helpStaticRenderer.test.js
# tests 18, pass 18, fail 0

npm test --workspace @shall/shall-product
# tests 1166, pass 1166, fail 0

npm test
# exit 0; summed workspace summaries: tests 3168, pass 3119, fail 0, skipped 49

npm run secret-scan
# secret scan passed: 1502 tracked text files, 0 findings (current tree only)
```

**Flake note / run history:** the green package/full runs above were taken on this branch during the work; after a final one-line `manifest.validation.summary.warnings` count fix (covered by the 18 renderer tests, which pass on the final tree), reruns during heavy host contention (load average ~50–58 from other workers' concurrent suites) hit unrelated timing/resource flakes: the Godot 4.8 headless selftest (`packages/shall-product/test/godotReference.test.js`), the `SHALL_PORT` duplicate-start check (`apps/local-runtime/test/v63-runtime-profile.test.js:350`) and an `ECONNRESET` in `apps/local-runtime/test/v64-owner-migration.test.js:492`. Each isolated rerun passed (`godotReference` 1/1; the two local-runtime tests 2/2). None imports or exercises the new renderer. Do not treat these environment flakes as renderer evidence or as waived failures.

The full suite modifies the pre-existing tracked evidence report `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamps/digests); it was restored with `git restore --`, and the final diff contains only the three new scoped files.

## 8. Limits — not claimed

- **Pure renderer only; not wired.** No runtime/export endpoint, no actual file writing, no browser rendering/screenshot/DOM audit, no Playwright/Packaged proof, no `index.js` re-export, no Help Center UI/menus/palette/mobile nav.
- **Not H01/H05 complete.** No packaged offline build proof, no full a11y/zoom/screen-reader matrix, no independent review; H08 coverage gate and H07 search benchmark/time measurement were not run. Search execution is proven by a Node DOM shim only, not a real browser.
- **Locale coverage:** UI chrome strings are en/ar; other declared locales would use English chrome with their content locale (bundle currently declares en/ar). No new translations were authored for product locales.
- **Source-only extras:** synthetic examples and the 45 contextual `?` entries are not in the bundle shape; pass `options.source` with a bundle (hash-checked) to include them. Otherwise they are absent. The 45 contextual entries map to the current source only.
- **Strict offline rule:** source prose containing an `http(s)://` URL is rejected rather than rendered as plain text or a link. Future legitimate external references need an explicit policy decision; none exist in the base help source.
- **Manifest is integrity-only**, not signature/authenticity; validation reuses helpBundle's existing secret/private-path detectors and cannot prove absence of all sensitive content.
- Search client script is fixed English/Arabic-aware token folding; no benchmark latency or field-quality claim is made here.
- **No Kiorly access, no real project/patient data, no credentials.** Tests use the synthetic in-repo help source.

## 9. Next steps for the Lead / integrator

1. Review and merge this branch through the normal single-integrator flow (this worker does not merge/push).
2. Add a package re-export if desired (not touched here); call `renderHelpStaticSite(source)` in the offline export/build step and write `result.files` with a caller-owned writer.
3. For contextual `?` entries with bundle input pass `{ source }`; otherwise call with the source directly. Wire `?` triggers in the host UI only as read-only help openings, never action dispatchers.
4. Run a real-browser/a11y audit (keyboard/Escape/focus-visible/zoom/reduced-motion/RTL/mobile), packaged offline clean-install proof and H08 coverage gate before claiming H01/H05 delivery.
