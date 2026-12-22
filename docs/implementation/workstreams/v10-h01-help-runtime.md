# V10 H01/H06/H08 — read-only local help runtime + owner-gated HTTP wiring (SW-324)

> **Status:** BUILT · FIXTURE_TESTED — local runtime now serves the versioned help source read-only behind the existing owner/session gate. **Not merged, not packaged, not an offline-packaged claim, not H01/H06/H08 completion.**
>
> **Branch:** `swarm/v10-h01-help-runtime-api` · **Worktree:** `.worktrees/worker-324-help-runtime` · **Base:** `e9240a4`
> **Task:** SW-324 / H01 / H06 / H08 · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w324-help-runtime`

**Read for this slice:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 (H01/H06/H08 and the incorporation ≠ delivery boundary), `packages/shall-product/src/helpCenter.js` (index/search/article/deep-link/fallback API), `packages/shall-product/src/helpBundle.js` (`buildHelpBundle` / `validateHelpBundle` / `manifest.exportDigest`), `docs/help/shall-help.v1.json` (v1.2.0, 23 bilingual articles, 18 criticalSafety pending review), and the `app.js` w67 `authGateAuthorizeRequest` / `authIsInstanceOwner` helper pattern.

---

## 1. Scope files (exactly four)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | +27 lines: one import, `helpSourcePath` test seam, explicit owner-only `/api/v1/help` auth-gate branch, runtime creation + route registration, `helpRuntime` in the returned object. |
| `apps/local-runtime/src/helpRuntime.js` | **NEW** — lazy source load, `buildHelpBundle` + `validateHelpBundle` + `buildHelpIndex`, per-process cache, read-only views, GET-only route registration, structured 503. |
| `apps/local-runtime/test/v10-h01-help-runtime.test.js` | **NEW** — 9 focused tests (honesty metadata, pure-search parity, articles, bundle views, owner gate 401/403/200, 503 unavailable paths, cache/version, no network/request path, GET-only wiring). |
| `docs/implementation/workstreams/v10-h01-help-runtime.md` | **NEW** — this handoff/contract. |

**Unchanged:** `docs/help/**`, `helpCenter.js`, `helpBundle.js`, `contextualHelp.js`, `v3-client.js`, `packages/shall-product/src/index.js`, migrations, package manifests. No new feature outside read-only help. w317 owns the parallel `v3-client.js` work; this slice adds no UI.

---

## 2. What landed

### Source → validation → cache → views

1. `helpRuntime.js` resolves the source path **from its own module file**:
   `path.resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/help/shall-help.v1.json')`
   → `<repo>/docs/help/shall-help.v1.json` (exported as `DEFAULT_HELP_SOURCE_PATH`, `HELP_SOURCE_RELATIVE_PATH`).
   HTTP query/body/header fields are never used as a filesystem path. A `createApp({ helpSourcePath })` option exists **only** as an explicit test seam (never env, never a request field).
2. First help request lazily: `readFileSync` → `JSON.parse` → checks `schema === 'shall.help.source.v1'`, non-empty `version` + `articles` → `buildHelpBundle(source)` → **`validateHelpBundle(bundle, { source })` must return `ok === true`** (warnings are allowed and counted) → `buildHelpIndex(source)`.
3. The resulting `{ source, bundle, validation, index }` is cached in memory for the lifetime of that `createApp` runtime: no TTL, no timer, no filesystem watch, **no per-request file read**. Edits to the file on disk are ignored by the running runtime; a new runtime (process restart) reading a new source version builds a new cache (tests prove both: same-runtime digest stays stable after on-disk corruption, new runtime picks up `1.2.1`).
4. Missing/corrupt/invalid/validation-failing source never throws out of `createApp` or a request. The failed load is cached as unavailable and every help route answers **HTTP 503** with a structured body (`ok:false`, `available:false`, `unavailable:true`, `code`, `reason`, `details`, `readOnly:true`, `noAction:true`). `GET /api/v1/help/status` keeps the `shall.help.runtime.status.v1` schema with `available:false`; other routes use `shall.help.runtime.unavailable.v1`.
   Codes: `help/source-unavailable` (reason `source-missing` / `source-unreadable`), `help/source-invalid-json`, `help/source-invalid` (`source-schema-invalid` / `bundle-build-failed`), `help/bundle-invalid` (`bundle-validation-failed` + `details.failureCodes`, or `bundle-validation-threw`), `help/index-invalid`, `help/load-failed`.

### Honesty metadata (every available response carries a `meta` block; status also has these at top level)

| Field | Baseline value | Source of truth |
|---|---|---|
| `reviewed` | `false` | `bundle.review.reviewed` (source `reviewed:false`) |
| `coverageStatus` / `coverageOk` | `'red'` / `false` | `bundle.coverage.ok === false` (18 `missing-critical-verification` failures) |
| `pendingReview` | **18** | `source.reviewQueue.pendingCounts.criticalArticles` (fallback: unreviewed critical articles) |
| `pendingReviewArticles` | `23` | `source.reviewQueue.pendingCounts.articles` |
| `releaseReady` | `false` | `validation.releaseReady` |
| `offlinePackaged` / `packaged` | **`false` / `false`** | this slice reads `docs/help` from the repo at runtime; the bundle is **not in an installed package**. No offline-packaged wording is claimed. |
| `generatedBundleHash` | `4264c14c…5dc608c0` (current source) | `bundle.manifest.exportDigest` (SHA-256 over the canonical validated bundle) |
| `sourceHash` | `bundle.manifest.sourceHash` | canonical source hash |
| `sourceVersion` | `1.2.0` | source `version` |
| `validation` (status) | `ok:true`, `failures:0`, `warnings:20`, `criticalUnreviewed:18`, `coverageOk:false`, `reviewReady:false`, `releaseReady:false` | `validateHelpBundle` summary |

Also `readOnly:true`, `noAction:true`, `writes:false`, `network:false` on every response. The bundle's `coverage` and `review` blocks are returned unchanged inside the bundle view / manifest view, so the response cannot look greener than the pure gate. **This is an unreviewed baseline; green tests are not independent content review and not final qualification.**

### Routes (all **GET only**, all under the existing session gate → **instance owner only**)

| Route | Query | Response (HTTP 200) |
|---|---|---|
| `GET /api/v1/help` | — | `{ schema:'shall.help.runtime.index.v1', readOnly:true, noAction:true, routes:[{method:'GET',path,purpose}], meta }` |
| `GET /api/v1/help/status` | — | `shall.help.runtime.status.v1`: `available`, `ok`, honesty fields above, `source`, `bundle` (exportDigest/sourceHash/contentStats), `validation`, `coverage{status:'red',ok:false,asOf,summary,failureCount}`, `review`, `locales`, `limits`, `routes`, `cache` |
| `GET /api/v1/help/bundle` | `locale?` (`en`/`ar`; default `defaultLocale`; unsupported → default + explicit `fallback`) | `shall.help.runtime.bundleView.v1`: locale-scoped `articles` (23), `navigation` (7 groups), `errorCodes`, `flags`, `assets`, `coverage`, `review`, `manifest`, locale metadata / `localeDirections`, `fallback`, `meta`. **No `searchIndex` documents are exposed** — search is server-side. |
| `GET /api/v1/help/search` | `q`, `locale?`, `limit?` (clamped 1–50, default 5), `category?`, `localeFallback?` (`false`/`0`/`no`/`off` → false) | **Exact `helpCenter.searchHelp(index, q, options)` result** (`schema:'shall.help.search.v1'`, `results` incl. top ranks/snippets/breadcrumbs/deepLinks, `total`, `locale`, `fallback`, `recovery`, `limit`, `filter`) + additive `meta`. `results` is deep-equal to the pure call. |
| `GET /api/v1/help/article` | `slug` (also accepted: `id`, `ref`), `locale?` | **Exact `helpCenter.getHelpArticle(index, ref, locale)` article** (`articleId`, `slug`, `locale`, `translationFallback`, `title`, `body`, `anchors`, `deepLink`, …) + additive `meta`. Missing slug → 400 `help/invalid-request`; unknown → 404 `help/not-found`; unsupported locale → 200 with explicit `translationFallback.used:true`. |
| `GET /api/v1/help/manifest` | — | `shall.help.runtime.manifest.v1`: `manifest` (hashes + `exportDigest` + `contentStats`), `generatedFrom`, `validation` summary, `meta` |
| `GET /api/v1/help/assets` | — | `shall.help.runtime.assets.v1`: `assets` manifest list, `content` map (baseline: both empty), `meta` |

All responses set `cache-control: no-store`. No POST/PUT/PATCH/DELETE handler exists; no prompt/action/settings or other side-effecting API is added. No network call is made (test stubs `globalThis.fetch` to throw and asserts the module text contains no fetch/http/net clients).

### Auth behaviour (uses the existing w67 gate; no new auth system)

A dedicated branch was added to `authGateAuthorizeRequest` for `/api/v1/help` and `/api/v1/help/*`:

- **signed-out** → 401 `auth/not-signed-in` (from the existing session gate; `/api/v1/help` was **not** added to `authPublicApiPaths`);
- **invalid session cookie** → 401 `session/invalid`;
- **signed-in non-owner** → 403 `authz/forbidden` (`help is read-only and restricted to the instance owner`);
- **signed-in instance owner** → 200 on the GET routes;
- **any non-GET method** on the help prefix (even owner) → 403 `authz/forbidden` (fail closed, no write surface);
- when auth is **not configured** the app keeps its documented legacy implicit single-owner local behaviour (the same as every pre-V6.4 route); the 401/403 matrix is exercised with a valid Google client config and DB-minted owner/non-owner sessions.

### Wiring in app.js (minimal)

```js
import { createHelpRuntime, registerHelpRoutes } from './helpRuntime.js';
// createApp option: helpSourcePath = null   (test-only seam)
// inside authGateAuthorizeRequest:
if (path === '/api/v1/help' || path.startsWith('/api/v1/help/')) { ...owner read only... }
// after the auth middleware, before the shell routes:
const helpRuntime = createHelpRuntime({ sourcePath: helpSourcePath });
registerHelpRoutes(app, helpRuntime);
// returned object gains `helpRuntime` (inspection only)
```

`v3-client.js`/UI work remains w317's; this module returns everything a client needs (`bundle`, `search`, `article`, `status`) without exposing internals.

---

## 3. Verification (BUILT · FIXTURE_TESTED)

| Check | Command | Result |
|---|---|---|
| Focused help runtime | `node --test apps/local-runtime/test/v10-h01-help-runtime.test.js` | **9/9 pass** (includes owner 200 / signed-out 401 / invalid 401 / non-owner 403 / write 403, pure-search parity for en+ar queries incl. `restore backup`, `ازاي أوقف الوكيل؟`, `revoke device`, `الفرق بين ستير وكيو`, missing/corrupt/validation-fail 503, cache/version, no-network/request-path) |
| Regression | `node --test apps/local-runtime/test/app.test.js apps/local-runtime/test/v64-auth-route-gate.test.js` | **23/23 pass** |
| Full local-runtime suite | `cd apps/local-runtime && node --test test/*.test.js` | **exit 0 · 1405 tests, 1358 pass, 0 fail, 47 skipped** (172.98s; the 47 are the suite's existing opt-in env-gated tests) |
| Secret scan | `node scripts/secret-scan.mjs` | **passed: 1504 tracked text files, 0 findings** (`EXIT:0`) |
| Pure help tests (read-only check of base) | `node --test packages/shall-product/test/helpBundle.test.js` | **19/19 pass** |
| Pure help center tests (read-only check of base) | `node --test packages/shall-product/test/helpCenter.test.js` | **19/19 pass** |

No real network, no external provider, no real account/data, no repo help-source mutation. Temp files for corruption/version tests live under the OS temp dir and are removed.

The full local-runtime run mutates the pre-existing `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a test side effect; that routine timestamp/digest drift was reverted and is **not** part of this slice's diff. Secret scan after all edits: **passed: 1505 tracked text files, 0 findings**.

---

## 4. Limits / what this slice does NOT claim

- **Not merged**; only the Lead integrates. **Not packaged**; `offlinePackaged:false` is intentional — H01's "bundled in installed build" and H06/H07 packaged offline proof remain pending a packaging slice.
- **Not reviewed**: source `reviewed:false`, all 18 critical articles pending independent review, coverage red (18 missing-critical-verification failures). No self-certification. H07 benchmark stays provisional/unreviewed.
- **No Help Center UI, no contextual `?`, no macOS menu/F1/palette/mobile nav** — w317 owns v3-client; H04/H05 UI wiring and DOM/a11y evidence remain pending. This slice only supplies the local read-only API for that client.
- **No translations, no content changes** (`docs/help/**` untouched). Only the existing en/ar source is served.
- **No new search features**: search is the exact pure `helpCenter.searchHelp`; no AI, external search, embeddings, workspace content, or reranking was added. `/api/v1/help/search` returns the pure result plus `meta`.
- The help source is read from the **repo checkout** at runtime today; an installed build must not be described as having bundled/offline help until a later packaging slice actually includes it. `package.json`/packaging were not changed.
- `/api/v1/help/status` responses are 503 when unavailable (structured `available:false`), consistent with every other help route; the rest of the app (`/api/v1/health`) stays 200.
- Cache is per runtime object only; there is no cross-process invalidation and no file watcher. "Invalidates only restart / source version" = a new runtime reading a newer source version; same-runtime edits are intentionally ignored.
- Only `GET`; no `HEAD` handler was explicitly added (read gate's `read` test still covers GET/HEAD classification).
