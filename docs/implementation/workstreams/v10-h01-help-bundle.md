# V10 H01/H08 — pure deterministic offline help bundle builder and validator (SW-316)

> **Status:** BUILT · FIXTURE_TESTED — NEW pure module, tests and this handoff only. **Not merged, not wired, not packaged, not a release claim.**
>
> **Branch:** `swarm/v10-h01-help-offline-bundle` · **Worktree:** `.worktrees/worker-316-help-bundle` · **Base:** `4d11481`
> **Task:** SW-316 / H01 (H06/H07/H08 context) · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w316-help-bundle`

**Read for this slice:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 (H01/H06/H07/H08; help is a completion criterion, incorporation ≠ delivery), `docs/implementation/workstreams/v10-help-core.md` (w292 source/search/coverage handoff), `docs/implementation/workstreams/v10-help-coverage.md` (w300 coverage backfill), `docs/help/shall-help.v1.json` (v1.1.0: 23 bilingual articles, 109 sections per locale, 53 error codes, 20 flags), `packages/shall-product/src/helpCenter.js` (pure search/coverage core). `docs/help` and `contextualHelp.js`/`helpCenter.js` were **not** edited; this slice adds no UI, packaging, route, migration, runtime or file-output code.

---

## 1. Scope files (exactly three new files)

| File | Change |
|---|---|
| `packages/shall-product/src/helpBundle.js` | NEW — pure deterministic offline bundle builder, canonical JSON/SHA-256 helpers, bundle validator, stable deep-link resolver. |
| `packages/shall-product/test/helpBundle.test.js` | NEW — 19 tests: baseline shape, round trip, determinism/order stability, tamper detection, asset hashes, missing locale/article/anchor, private path/secret rejection, source drift, review honesty/self-certification, purity. |
| `docs/implementation/workstreams/v10-h01-help-bundle.md` | NEW — this handoff, API contract, validation code list, test results and honest limits. |

No other file was edited. The local git-ignored `node_modules/` copy was used only to run tests.

---

## 2. What landed

### H01 — one deterministic exportable bundle from the versioned help source

`buildHelpBundle(source, options)` is pure: the caller supplies the already-loaded
`docs/help/shall-help.v1.json` object; the module imports only `node:crypto`
(SHA-256) and `./helpCenter.js` (`buildHelpIndex`, `checkHelpCoverage`). It has
no fs/network/clock/random/environment access, never mutates the source, never
triggers an action described in help text and has no executable/action API.

Bundle shape (`schema: shall.help.bundle.v1`, `version: 1.0.0`):

```jsonc
{
  "schema": "shall.help.bundle.v1",
  "version": "1.0.0",
  "generatedFrom": {
    "schema": "shall.help.source.v1",
    "version": "1.1.0",
    "sourceHash": "<sha256 of canonical normalized source>",
    "sourceStatus": "baseline-authored-unreviewed",
    "updatedAt": "2026-12-23",
    "evaluatedAt": "2026-12-23T00:00:00Z",
    "behaviorBaseline": "f1324b8"
  },
  "generatedAt": null,                      // caller-pinned option only, never a clock
  "locale": {
    "defaultLocale": "en", "fallbackLocale": "en",
    "locales": ["ar", "en"], "requiredLocales": ["ar", "en"],
    "localeNames": {}, "uiText": {}, "statusLabels": {}, "categories": {}
  },
  "articles": { "byLocale": { "en": [ /* ... */ ], "ar": [ /* ... */ ] } },
  "navigation": { "byLocale": { "en": [ /* groups */ ], "ar": [ /* groups */ ] } },
  "searchIndex": {
    "schema": "shall.help.bundle.search.v1",
    "documents": [ /* one serializable weighted search document per article+locale */ ],
    "vocab": {}, "docCounts": {}, "stopWords": [], "synonyms": []
  },
  "errorCodes": [ /* code, articleId, anchor, deepLink, localized summary */ ],
  "flags": [ /* id, kind, status, label, articleId, anchor, deepLink, source fields */ ],
  "assets": { "manifest": [], "content": {} },
  "coverage": { /* full checkHelpCoverage(source) report */ },
  "review": { /* honest source review status + blockers */ },
  "manifest": {
    "schema": "shall.help.bundle.manifest.v1",
    "algorithm": "sha256",
    "hashes": { "locale": "...", "articles": "...", "navigation": "...", "searchIndex": "...",
                "errorCodes": "...", "flags": "...", "assets": "...", "coverage": "...", "review": "..." },
    "sourceHash": "...",
    "contentStats": { "articlesPerLocale": { "ar": 23, "en": 23 }, "locales": 2,
                      "errorCodes": 53, "flags": 20, "assets": 0 },
    "exportDigest": "<sha256 of canonical whole export minus this field>"
  }
}
```

- **Articles by locale**: `articles.byLocale[locale]` entries carry `id`, `slug`,
  `locale`, `category`/`categoryLabel`, `criticalSafety`, `labels`, `errorCodes`,
  `screens`, `actions`, `assets`, `anchors`, `version`/`updatedAt`/`sourceStatus`/
  `verifiedAt`/`verifiedBaseline`, `title`, `headings`, `sections` (`{id, heading,
  text}`), `aliases`, `deepLinks` (`{self, sections}`) and an explicit
  `translationFallback` descriptor.
- **Navigation groups**: `navigation.byLocale[locale]` is an array of
  `{id, label, articles:[{id, slug, title, criticalSafety, deepLink}]}`, one
  group per declared category (plus any undeclared category actually used), with
  every article present exactly once.
- **Search-index payload**: a JSON-serializable mirror of the `helpCenter` index
  documents (`title`, headings, anchors, sections, aliases, normalized fields,
  field token sequences/sets, adjacent bigrams, per-term field counts), plus
  per-locale vocabulary/doc counts, sorted stop words and normalized synonym
  groups. It contains no functions, Maps, Sets or references.
- **Error codes / flags**: both carry stable locale-independent `deepLink`s
  (`slug#anchor`, or `slug` when no anchor) and resolve to existing
  articles/anchors.
- **Assets manifest + content**: `options.assets` accepts an array of
  `{id, path, mediaType, alt, content, articleId?, anchor?, status?}`; the bundle
  stores manifest entries (`bytes`, `sha256`, relative `path`, `alt`, link
  fields) plus `assets.content[id]`. The baseline source has no assets, so the
  manifest is `[]` and `content` is `{}`. An optional source article `assets`
  array declares asset ids; each must exist in the manifest.
- **Coverage**: the exact `checkHelpCoverage` result for the versioned source is
  embedded, so the bundle cannot look greener than the pure gate. It remains
  honestly RED on the baseline: `ok=false`, 18 `missing-critical-verification`
  failures (18 critical articles, 18 unreviewed).
- **Review status**: derived from source evidence, never self-certified.
  Baseline: `reviewed=false`, `selfCertified=false`, `qualifies=false`,
  `status="unreviewed"`, `critical {total:18, verified:0, unreviewed:[18 ids],
  stale:[]}`, blockers = `source-unreviewed` + 18 `critical-unreviewed` +
  `benchmark-unreviewed`. Review `blockers`/`qualifies` also account for stale
  critical verification, wrong `verifiedBaseline`, missing benchmark review and
  any `reviewQueue` state copied for reference.

### Stable deep links

`getHelpBundleArticle(bundle, ref, locale)` and `resolveHelpBundleLink(bundle,
link, locale)` accept an article id or slug. Links are locale-independent
(`slug#anchor`); unknown article/anchor returns `null`. A missing requested
locale or missing translation returns the fallback entry with an **explicit**
`translationFallback {used:true, requestedLocale, resultLocale, reason}`
(`unsupported-locale` or `missing-translation`) — never a silent substitution.

### Determinism / canonical JSON

- `canonicalJson(value)` emits compact JSON with object keys sorted (UTF-16 code
  units), array order preserved, `undefined` object fields omitted, `undefined`
  array items as `null`, `-0` as `0`; non-finite numbers, non-plain objects and
  cycles throw `HelpBundleError`.
- `sha256Hex(text)` is lowercase SHA-256 hex.
- `helpSourceHash(source)` is the **canonical semantic source hash**:
  `sha256(canonicalJson(source))` after order-normalizing only the
  order-insensitive top-level collections (`articles` by id, `locales`/
  `requiredLocales`, `errorCodes` by code, `flags` by id). Reordering those does
  not change the hash. Section text and its array order are untouched.
- The builder sorts locales, articles within a locale (by id), navigation groups
  (category id) and nav articles (id). Output is byte-identical for a rebuilt
  identical source, and `assert.deepEqual` + `JSON.stringify` equal for a source
  whose article/locale/error-code/flag order was reversed.
- `manifest.hashes[section] = sha256Hex(canonicalJson(bundle[section]))` for the
  nine sections in `HELP_BUNDLE_HASH_SECTIONS`.
- `manifest.exportDigest = computeHelpBundleExportDigest(bundle)` = SHA-256 of
  canonical JSON of the whole bundle **except `manifest.exportDigest`** (covers
  schema/version, `generatedFrom`, `generatedAt`, locale metadata, all content
  sections and manifest hashes). A locale metadata change (for example a
  `localeNames` value) changes the digest but leaves article hashes and deep
  links stable; an article-order change leaves the digest equal.
- `options.generatedAt` is a caller-supplied string only. If omitted,
  `generatedAt` is `null`; no clock is read. `options.now` is an optional
  caller-pinned evaluation time passed only to coverage/review staleness.

### Validation — `validateHelpBundle(bundle, options)`

Returns `{schema:"shall.help.bundle.validation.v1", ok, valid, failures,
warnings, summary{failures,warnings,byCode,criticalUnreviewed},
exportDigest, sourceVersion, coverageOk, reviewReady, releaseReady}`.

`ok`/`valid` is **structural integrity only**: schema/version; manifest
`hashes` recomputed from content; `exportDigest` recomputed; source hash
consistency; declared/required locales and per-locale article coverage; anchor
order/parity and deep links; navigation; search-index documents/anchors;
error-code/flag references and localized summary/labels; assets manifest/content
hashes/sizes/references/alt; asset path safety; private-path and secret-pattern
scanning; review honesty. `failures` make `ok=false`. `warnings` carry review
gaps; `coverageOk` reflects `bundle.coverage.ok`; `reviewReady` means no review
warnings; `releaseReady = ok && coverageOk && reviewReady`.

Honesty and strictness:

- Baseline validation: **`ok=true`, 0 failures, 20 warnings** (`source-unreviewed`,
  18 `critical-unreviewed`, `benchmark-unreviewed`), `coverageOk=false`,
  `reviewReady=false`, `releaseReady=false`. Unreviewed critical instructions are
  visible in both `bundle.review` and validation warnings; they do not silently
  pass.
- `requireReviewed:true` promotes review warnings to failures (baseline:
  `ok=false`, 18 `critical-unreviewed` + `source-unreviewed` +
  `benchmark-unreviewed`). `requireCoverage:true` promotes coverage failures
  (baseline: `ok=false`, 18 `missing-critical-verification`).
- With a synthetic source that has a named independent review and fresh
  `verifiedAt`/matching `verifiedBaseline` for every critical article plus a
  reviewed benchmark, coverage and review can qualify: validation returns
  `ok=true`, no warnings, `releaseReady=true`. This is a fixture test of the
  logic, **not** a claim that the real baseline was reviewed.
- Self-certification is rejected: a bundle claiming `review.reviewed=true` (or
  `qualifies=true`) while critical evidence is missing fails
  `self-certified-review` even after its hashes are resealed; a
  `selfCertified:true` flag and `review-status-inconsistent` counts also fail.
- Source expectations: pass `{source}` to compare schema, version and
  `helpSourceHash` (both a version change `source-version-mismatch` and
  same-version content change `source-hash-drift` fail). Also supported:
  `expectedSourceVersion`, `expectedSourceHash`, `expectedExportDigest`
  (`export-digest-unexpected`).
- Validation never echoes a matched secret or private path: findings carry only
  `{code, pattern, path}`.

Stable failure codes (selected):

| Area | Codes |
|---|---|
| bundle/manifest | `invalid-bundle`, `unsupported-schema`, `unsupported-version`, `missing-manifest`, `invalid-manifest`, `unsupported-hash-algorithm`, `missing-manifest-hash`, `manifest-hash-mismatch`, `missing-export-digest`, `export-digest-mismatch`, `export-digest-unexpected`, `missing-generated-from`, `invalid-generated-from`, `source-hash-manifest-mismatch`, `invalid-bundle-content` |
| locales/articles | `missing-locale`, `missing-locale-content`, `missing-article-locale`, `missing-article`, `invalid-locale`, `undeclared-locale`, `invalid-article`, `duplicate-article`, `article-locale-mismatch`, `invalid-slug`, `duplicate-slug`, `slug-locale-mismatch` |
| anchors/links | `missing-anchor`, `unexpected-anchor`, `anchor-order-mismatch`, `duplicate-anchor`, `anchor-mismatch`, `anchor-locale-mismatch`, `heading-count-mismatch`, `broken-deep-link` |
| navigation/search | `missing-navigation`, `invalid-navigation`, `duplicate-navigation-entry`, `missing-navigation-entry`, `navigation-category-mismatch`, `missing-search-index`, `invalid-search-document`, `duplicate-search-document`, `missing-search-document`, `search-document-mismatch` |
| error codes/flags | `missing-error-codes`, `invalid-error-code`, `duplicate-error-code`, `missing-error-code-locale`, `missing-flags`, `invalid-flag`, `duplicate-flag`, `missing-flag-locale` |
| assets | `missing-assets`, `invalid-asset`, `duplicate-asset`, `missing-asset`, `missing-asset-content` (builder), `asset-hash-mismatch`, `asset-size-mismatch`, `unexpected-asset`, `unsafe-asset-path`, `missing-asset-alt` |
| privacy | `unsafe-private-path` (`posix-user-home`, `macos-private`, `macos-temp`, `windows-user-home`, `file-uri`, `tilde-home`, `unc-share`), `secret-pattern` (`private-key-block`, `aws-access-key`, `github-token`, `openai-style-key`, `stripe-live-key`, `slack-token`, `google-api-key`, `jwt`, `bearer-token`, `credential-assignment`) |
| source/review | `source-version-mismatch`, `source-schema-mismatch`, `source-hash-drift`, `invalid-expected-source`, `missing-review`, `self-certified-review`, `review-status-inconsistent`, warnings `source-unreviewed`, `critical-unreviewed`, `critical-stale`, `benchmark-unreviewed` |

Asset paths must be relative POSIX-style paths with no empty/`.`/`..` segment, no
leading `/`/`~`/drive/scheme and no backslash. Normal help API paths such as
`/api/v1/prompts` in article text are allowed (the baseline validates clean).
Assets require non-empty `alt` for each required locale. An asset `path` is
metadata only: the module never reads or writes files.

Public constants: `HELP_BUNDLE_SCHEMA`, `HELP_BUNDLE_VERSION`,
`HELP_BUNDLE_MANIFEST_SCHEMA`, `HELP_BUNDLE_SEARCH_SCHEMA`,
`HELP_BUNDLE_VALIDATION_SCHEMA`, `HELP_BUNDLE_HASH_SECTIONS`,
`HELP_BUNDLE_SECRET_PATTERNS`, `HELP_BUNDLE_PRIVATE_PATH_PATTERNS`.

## 3. Baseline build evidence (real source, synthetic/test-only callers)

`buildHelpBundle(docs/help/shall-help.v1.json)`:

| Measure | Result |
|---|---|
| Source | `shall.help.source.v1` v1.1.0; 23 articles; 18 critical; 109 sections in each of en/ar; 53 error codes; 20 flags; 27 screens / 80 actions |
| Source content hash (`helpSourceHash`) | `a7d432c38ea481005e14eaac19c10ac9701f7fadf903ab2e81090d2557945bbb` |
| Baseline `manifest.exportDigest` | `775f9f96fa42fa45ea07539812d0f8e1aee10b2e6218ba746354715e5a8b60df` |
| Bundle JSON size | ~1.19 MB (search payload included) |
| Locales / articles | `["ar","en"]`; 23 entries per locale; 7 navigation groups per locale |
| Search payload | 46 documents (23 en + 23 ar), vocab/doc counts per locale |
| Assets | manifest `[]`, content `{}` (baseline source has no assets) |
| Coverage | `ok=false`; `missing-critical-verification: 18`; all screens/actions mapped |
| Review | `reviewed=false`, `selfCertified=false`, `qualifies=false`, `critical.unreviewed=18`, 20 blockers |
| Validation (default) | `ok=true`, 0 failures, 20 warnings, `coverageOk=false`, `reviewReady=false`, `releaseReady=false` |
| Validation (`requireReviewed:true`) | `ok=false` (18 `critical-unreviewed`, `source-unreviewed`, `benchmark-unreviewed`) |
| Validation (`requireCoverage:true`) | `ok=false` (18 `missing-critical-verification`) |

`generatedAt` was `null` for the digest above; a caller-pinned `generatedAt`
changes the export digest by design. No Date/clock was used.

## 4. Tests and checks

| Command (from worktree root) | Result |
|---|---|
| `node --test packages/shall-product/test/helpBundle.test.js` | **19 tests, 19 pass, 0 fail, 0 skipped** |
| `node --test packages/shall-product/test/*.test.js` | **1082 tests, 1082 pass, 0 fail, 0 skipped** |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **3069 tests, 3021 pass, 0 fail, 48 skipped** (second run; first run had 2 unrelated flaky runtime failures — `v63-runtime-profile` duplicate-start race, `v64-owner-migration` fetch ECONNRESET — and those two files passed on isolated rerun 17/17). |
| `node scripts/secret-scan.mjs` | **passed: 1486 tracked text files, 0 findings** (current tree only) |

Test coverage includes: baseline shape/counts; build→validate round trip and
manifest hash recomputation; canonical JSON behavior; reversed article/locale/
index order same digest; locale metadata change new digest with stable article
hash/deep links; pinned `generatedAt` determinism; article tamper
`manifest-hash-mismatch` + `export-digest-mismatch`; half-resealed tamper still
caught; asset round trip + content tamper (`asset-hash-mismatch`,
`asset-size-mismatch`); missing referenced asset / missing content / unsafe
asset path (`..`, absolute user path) / missing alt; missing locale, missing
localized article, declared-required locale missing; missing anchor, broken
article deep link, broken error-code link, search-document anchor mismatch;
private POSIX/Windows/file-URI paths rejected while normal API paths pass;
secret patterns rejected without echo; source version mismatch / same-version
drift / expected-hash/digest; unreviewed critical warnings and strict gate;
reviewed synthetic source qualifies; resealed self-certification, selfCertified
flag and inconsistent review count fail; locale-independent deep links and
explicit fallback; module purity (imports, no fs/network/clock/env, source not
mutated, fetch/Date.now traps never hit).

---

## 5. Limits, evidence labels and next steps

- **BUILT / FIXTURE_TESTED:** new pure `helpBundle.js`, 19 tests, this handoff.
  **PARTIAL** on H01: one versioned source can now be exported as a deterministic
  offline bundle with manifest/search/assets/coverage/review metadata, but it is
  **not bundled into an installed build, not wired to Help Center UI, not
  packaged, and not independently reviewed**.
- **Not claimed:** H01/H06/H07/H08 complete; packaged offline search; UI links/
  assets validated against a real screen; executable bundle emission; file
  output; signing/authenticity. Manifest hashes + export digest are integrity
  checks for accidental/naive tamper detection only — an attacker who can
  rewrite the bundle can recompute them; real provenance needs a signer outside
  this pure module.
- **Review state stays honest:** the real source is `reviewed=false` with 18
  unreviewed critical articles and a provisional benchmark. Validation reports
  these as warnings and never makes `releaseReady=true` on the baseline.
  `validateHelpBundle` default `ok=true` is structural validity only.
- **No UI/package/runtime/route change; no docs/help or contextualHelp/
  helpCenter edit; no external service, Kiorly access, real project/patient
  data, credentials or private content was read, copied, indexed or contacted.**
  Tests use only the repository's versioned help source and synthetic fixtures.
- **Next:** wire `buildHelpBundle` output into the installed/offline help UI and
  packaged export (separate H01/H04/H05 lane); have an independent reviewer set
  critical `verifiedAt`/`verifiedBaseline` and benchmark review evidence; keep
  coverage gate and bundle validation in CI once the source is reviewed; add
  real asset definitions (with synthetic safe examples) and verify their
  packaged links; then recheck H06/H07/H08 and R01–R08 (still deferred).
