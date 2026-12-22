# V10 H05 / H06 / H07 — pure help quality, accessibility and localization audit (SW-306)

> **Status:** BUILT · FIXTURE_TESTED — NEW pure core, tests and this handoff only. **Not merged, not wired** to the Help Center UI, `helpCenter.js`, coverage/CI, search, routes, migrations or packaging. H05/H06/H07 stay incomplete; the real unreviewed help source fails this audit honestly with 100 findings.
>
> **Branch:** `swarm/v10-h05-h06-help-quality` · **Worktree:** `.worktrees/worker-306-help-quality`
> **Base:** `1338e98dd76675babf6c6d8d931da5de997626d0` (`1338e98 merge(v10): QA-01 pure independent evidence gate … from w293 (unwired)`)
> **Task:** SW-306 / H05 / H06 / H07 · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
>
> **Directive anchors:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 H05 (keyboard/screen reader/Escape/focus return/zoom/reduced motion/light-dark/narrow touch/RTL; no hover-only; help never submits; sanitized examples; errors link help), H06 (Arabic+English, explicit translation fallback, technical terms in Arabic, exact IDs), H07 (reviewed benchmark ≥50 queries per primary language, top-3 ≥95%, critical safety query first, no aggregate hiding critical failures). Read with `packages/shall-product/src/helpCenter.js`, `packages/shall-product/test/helpCenter.test.js`, `docs/help/shall-help.v1.json` and `docs/implementation/workstreams/v10-help-core.md`.
>
> **Read boundary:** no Kiorly access, no real account/credential/patient/private project data, no owner environment used as a target. All test data is synthetic and disposable; only `docs/help/shall-help.v1.json` was read as the real baseline source. `docs/help`, `helpCenter.js` and `helpCenter.test.js` were **not** edited. No external service was called.

## 1. Scope files (exactly three, all NEW)

| File | Change |
|---|---|
| `packages/shall-product/src/helpQuality.js` | NEW — pure deterministic help quality/a11y/localization audit. 2,357 lines, one import (`./helpCenter.js`), no fs/network/timer/random/process access. |
| `packages/shall-product/test/helpQuality.test.js` | NEW — 17 tests: green bilingual fixture plus mutation proofs for every required failure class with plain remedies; purity, determinism, real-baseline honesty. |
| `docs/implementation/workstreams/v10-h05-h06-help-quality.md` | NEW — this handoff, API/contract, checks and limits. |

No other file was touched. `node_modules` was copied locally from the repo root only to run tests; it is git-ignored/untracked. No merge, push or main-branch edit. No evidence JSON file was added because the worker scope was limited to these three NEW files.

## 2. Public API

```js
import {
  auditHelpQuality,          // primary: audit(source, options) -> report
  checkHelpQuality,          // alias of auditHelpQuality
  helpTextDirection,         // (locale, rtlLocales?) -> 'rtl' | 'ltr'
  detectUnsafeHelpPatterns,  // (text) -> [{ id, description }] (never the matched value)
  HELP_QUALITY_SCHEMA,       // 'shall.help.quality.v1'
  HELP_QUALITY_VERSION,      // 1
  HELP_QUALITY_POLICY,       // frozen audit floors/defaults
  HELP_QUALITY_DIMENSIONS,   // source, locales, localization, structure, rtl,
                             // accessibility, capability, content, review, links, benchmark
  HELP_RTL_LOCALES,          // ['ar', 'he', 'fa', 'ur']
  HELP_SANITIZER_RULE_IDS,   // frozen sanitizer rule ids
} from './packages/shall-product/src/helpQuality.js';
```

### 2.1 Minimal use

```js
const report = auditHelpQuality(helpSource, {
  now: '2026-12-23T00:00:00Z',   // injected clock; falls back to source.evaluatedAt ?? source.updatedAt
  rendered: renderedMetadata,     // OPTIONAL; see §2.3
  // benchmark: { rows },         // optional evaluated rows; when omitted the audit runs the pure search core
  // thresholds: { top1Rate: 0.95 }, // may RAISE the audit floors, never lower them
  // rtlLocales: ['ar'],          // optional stricter/alternate RTL locale set
  // primaryLocales: ['en', 'ar'],// optional; defaults to source.primaryLocales ?? requiredLocales
});

report.ok;                 // true only when findings[] is empty
report.findings;           // every item has plain message + remedy + dimension/path
report.criticalFailures;   // every finding with critical: true, kept as a separate list
report.benchmark;          // row-level and per-locale rates, critical failures, misses, thresholds
report.summary;            // byCode/byDimension, articles, translations, interactive counts, benchmark
```

**Deterministic & fail-closed:** `options.now` (ISO string) or `source.evaluatedAt`/`source.updatedAt` drives
staleness; with critical articles and no valid clock the audit adds `missing-audit-clock` rather than
skipping the age check. When `options.benchmark` is omitted, the audit builds the pure help index and runs
`searchHelp` for each declared query itself. When evaluated rows are supplied, the audit recomputes
`top1Hit`/`top3Hit` from `row.top` versus `query.expected` and **ignores every supplied aggregate**
(`top1Rate`, `top3Rate`, `critical.allTop1Hit`, even row hit booleans). A missing row or missing critical
result is a finding.

**Purity:** inputs are never mutated; the output is JSON-serializable; the only import is the pure
`./helpCenter.js`; there is no `node:*`, `fs`, network, timer, randomness, `process.env` or `eval`.
The module exposes no dispatch/execute/invoke/trigger/submit/mutate helper and returns only data.

### 2.2 Policy/floors

`HELP_QUALITY_POLICY` (frozen defaults; `options.thresholds` or `source.policy.quality|benchmark` may raise
them but values below the floors are clamped back up):

| Setting | Default/floor | Source |
|---|---|---|
| `staleCriticalAfterDays` | 120 | same default as `helpCenter.checkHelpCoverage`; `source.policy.staleCriticalAfterDays` honoured (minimum 1) |
| `minQueriesPerPrimaryLocale` | **50** | crosswalk H07 |
| `minCriticalQueriesPerPrimaryLocale` | 1 | per-language critical coverage used by this audit |
| `top3Rate` | **0.95** | crosswalk H07 |
| `top1Rate` | **0.90** | predeclared default of this audit (crosswalk names critical-first and top-3 ≥95%, no numeric top-1); may be raised |

`primaryLocales = options.primaryLocales ?? source.primaryLocales ?? requiredLocales` (deduped, must be
declared in `source.locales`). Rates are enforced **per primary locale** as well as reported overall; a
locale with 49 queries fails even if the other locale has 100. Every `critical: true` query must be first
(`top1Hit`); a single critical miss adds `benchmark-critical-miss` with `critical: true` and appears in
`report.criticalFailures` and `report.benchmark.critical.failures` regardless of any aggregate.

### 2.3 Optional rendered metadata contract

`options.rendered` is optional. It carries observed UI/accessibility metadata the audit can check without
touching a DOM. Source-level declarations can also satisfy the checks (see §2.4).

```js
const renderedMetadata = {
  localeDirections: { en: 'ltr', ar: 'rtl' },          // or rendered.locales[locale].dir
  document: { lang: 'ar', dir: 'rtl' },                 // or locales: { ar: { lang, dir } }
  helpCapability: { readOnly: true, noAction: true },
  entries: [{                                            // alias: interactiveEntries
    id: 'help.emergency-stop',
    articleId: 'emergency-stop', anchor: 'stop',         // or slug / helpId -> unique article
    locale: 'ar', lang: 'ar', dir: 'rtl',
    accessibleName: 'مساعدة: إيقاف الطوارئ',
    keyboardTrigger: ['Enter', 'Space'],                 // or keyboard: true
    escapeCloses: true,
    focusReturn: true,                                   // or focusReturnTo: '<trigger id>'
    reducedMotion: 'honor',                              // true / honor / reduce accepted
    hoverOnly: false,
    readOnly: true, noAction: true,
    headingLevels: [1, 2],                               // optional observed outline: 1..6, no skipped level
  }],
};
```

Accepted equivalent fields: accessible name from `accessibleName`/`name`/`ariaLabel`/`label` (a string, or a
per-required-locale map on source entries); keyboard from `keyboardTrigger`/`keyboardTriggers`/
`keyboard.trigger`/`trigger.keyboard`/`keyboardKeys` (an array containing Enter or Space, or `keyboard: true`);
Escape from `escapeCloses`/`keyboard.escapeCloses`; focus from `focusReturn`/`focusReturns`/`keyboard.focusReturn`/
`focusReturnTo`; motion from `reducedMotion`/`motion.reducedMotion`/`honorsReducedMotion`. Hover-only
declarations (`hoverOnly: true`, `trigger: 'hover'`, `triggers: ['hover']`, `interaction: 'hover-only'`,
`reveal: 'hover'`) always fail with a keyboard remedy.

**Optional benchmark rows:** `options.benchmark` may be an array of rows or `{ rows }`; each usable row needs
`id` and `top` (array of ranked article ids). The audit re-scores from `top`/`expected`; row booleans and any
aggregate fields are ignored. A supplied critical row whose `top` is wrong still fails. Rows returned by
`helpCenter.benchmarkHelp(...).rows` include `top`, so they can be passed directly.

### 2.4 Source additions this audit requires (not yet in the baseline source)

The pure contract is intentionally explicit; the baseline source predates it and therefore fails
(§4). Names below are the canonical shape; equivalent fields listed in §2.3 are accepted for the `rendered`
path, and the core only reads these fields.

```js
localeDirections: { en: 'ltr', ar: 'rtl' },
helpCapability: { readOnly: true, noAction: true },
policy: { behaviorBaseline: '<build/baseline id>', staleCriticalAfterDays: 120 },
articles: [{
  // criticalSafety: true articles only:
  verifiedAt: '2026-12-23T00:00:00Z',
  verifiedBaseline: '<must equal policy.behaviorBaseline>',
  sourceStatus: 'independently-reviewed',   // not unreviewed/draft/self while verifiedAt is set
  review: { status: 'reviewed', independent: true, reviewer: '<different named person>',
            reviewedAt: '2026-12-23T00:00:00Z', evidenceRef: 'review-001' },
  examples: [{ id: 'ex-1', locale: 'en', synthetic: true, text: '<safe invented example>' },
             { id: 'ex-2', locale: 'ar', synthetic: true, text: '<safe invented example>' }],
}],
interactiveEntries: [{
  id: 'help.emergency-stop', articleId: 'emergency-stop', anchor: 'stop',
  accessibleName: { en: 'Help: Emergency stop', ar: 'مساعدة: إيقاف الطوارئ' },
  keyboardTrigger: ['Enter', 'Space'], escapeCloses: true, focusReturn: true,
  reducedMotion: 'honor', hoverOnly: false, readOnly: true, noAction: true,
}],
benchmark: { reviewed: true, reviewedBy: '<independent reviewer>',
             reviewedAt: '2026-12-23T00:00:00Z', authoredBy: '<author>', queries: [/* … */] },
```

- **Review:** a critical article needs a dated independent record. `independent: true`, a non-empty
  `reviewer`/`reviewedBy`, a valid `reviewedAt`, status reviewed/approved/verified, reviewer different from
  `article.author`/`source.author`, and no `selfReviewed`/`method: 'self…'`. A top-level `source.reviewed: true`
  without those records is itself `self-certified-review`. Review must not predate `article.updatedAt`;
  verification must not predate `article.updatedAt` or be older than the stale limit or bound to another
  baseline. There is no way for `source.reviewed` alone to pass.
- **Benchmark review:** `benchmark.reviewed: true` needs a named reviewer (not `authoredBy`/`source.author`)
  and a valid `reviewedAt`; otherwise `benchmark-self-certified`. An unreviewed benchmark adds
  `benchmark-unreviewed`.
- **Examples:** every article needs at least one example covering every required locale (a string example is
  language-neutral; object `locale: 'all'`/missing also covers all). Object examples must be marked
  `synthetic: true`. All example strings and all localized help text are scanned by the sanitizer.
- **Capability:** source or rendered `helpCapability`/`capability` must declare `readOnly: true` and
  `noAction: true`; entry/capability executable fields (`action`, `submit`, `execute`, `onClick`, `handler`,
  `command`, `callback`, …) fail as `help-capability-actionable`.

### 2.5 Check catalogue (all failures are `severity: 'error'` and carry a plain `remedy`)

| Dimension | Finding codes |
|---|---|
| locales | `missing-required-locales`, `required-locale-undeclared`, `missing-default-locale`, `missing-explicit-fallback`, `invalid-primary-locale` |
| localization | `missing-translation`, `translation-locale-mismatch`, `translation-section-mismatch` |
| structure | `heading-hierarchy`, `invalid-section`, `duplicate-heading`, `duplicate-anchor`, `invalid-anchor`, `duplicate-article`, `duplicate-slug`, `invalid-article` |
| rtl | `missing-locale-direction`, `wrong-locale-direction`, `bidi-identifier-not-isolated`, `bidi-identifier-not-preserved`, `bidi-control-unbalanced`, `bidi-override-control` |
| accessibility | `missing-accessible-name`, `missing-keyboard-trigger`, `hover-only-help`, `missing-escape-close`, `missing-focus-return`, `missing-reduced-motion`, `duplicate-interactive-entry`, `invalid-interactive-entry` |
| capability | `missing-help-capability`, `help-capability-not-readonly`, `help-capability-actionable` |
| content | `missing-example`, `example-not-marked-synthetic`, `unsafe-example`, `unsafe-content`, `invalid-example` |
| review | `missing-critical-verification`, `stale-critical-instruction` (`reason`: age/future/behavior-baseline/verified-before-update/reviewed-before-update), `critical-review-missing`, `self-certified-review`, `review-status-contradiction`, `missing-behavior-baseline`, `missing-audit-clock` |
| links | `broken-help-link` (`kind`: error-code/error-code-anchor/flag/screen/action/interactive-entry), `error-code-article-mismatch`, `duplicate-error-code`, `invalid-error-code` |
| benchmark | `benchmark-missing`, `benchmark-invalid-query`, `benchmark-missing-coverage`, `benchmark-critical-coverage-missing`, `benchmark-top1-below-threshold`, `benchmark-top3-below-threshold`, `benchmark-critical-miss`, `benchmark-result-missing`, `benchmark-compute-failed`, `benchmark-unreviewed`, `benchmark-self-certified` |
| source | `invalid-source` (returned as a report, never thrown) |

**Locales/fallback:** `locales` and `requiredLocales` must be declared; each required locale must be in
`locales`; `defaultLocale` and `fallbackLocale` must be explicit and declared. Every locale-keyed map
(article locales, aliases, error-code summaries, flag/inventory/category/status labels, UI text) must have a
non-empty value for every required locale; a missing article translation, summary, heading array, empty
title/body is `missing-translation`. All locale section ids must match `article.anchors` in order and
`headings` must match section headings; a mismatch fails even if English is complete.

**Heading hierarchy / semantics:** source articles have one implicit h1 from `title`; section `level` (when
any section declares it, every section must) must be an integer ≥2 and may rise by at most one from the
previous level (h2→h3 allowed, h2→h4 fails). Default missing level is h2. Duplicate heading text fails
`duplicate-heading`; missing id/heading/text fails `invalid-section`; anchors/slugs must be lowercase ascii
kebab-case. Rendered entry `headingLevels` must be integers 1–6 with no skipped level.

**RTL / bidi:** `HELP_RTL_LOCALES` defaults to ar/he/fa/ur (`options.rtlLocales`/`source.rtlLocales` may
override). Every declared locale needs a direction declaration (source `localeDirections`, locale content
`dir`, or rendered `localeDirections`/`locales`/`document`/entry `locale+dir`); `ar` must be `rtl`, any wrong
direction fails with the expected value. In RTL text every mixed Latin technical identifier must be
isolated by **Unicode isolates** (LRI/RLI/FSI … PDI), `<bdi>`, `<code>`, or inline backticks; unpaired
isolate openers fail `bidi-control-unbalanced`; U+202A–U+202E/U+206A–U+206F override/embedding controls fail
`bidi-override-control`. Every definite technical identifier in the default-locale article text must appear
verbatim in each RTL translation (`bidi-identifier-not-preserved`). Definite identifiers = source error
codes, action ids, hyphenated article ids, flag env names, ENV_STYLE/snake_case tokens, and
camelCase/PascalCase tokens of length ≥8 (short product prose such as `macOS` is not treated as a code
identifier). The checks are heuristics, not a Unicode bidi-conformance engine or a visual RTL proof.

**Examples sanitizer:** `jwt-token`, `bearer-token`, `private-key-block`, `github-token`,
`openai-style-key`, `aws-access-key`, `google-api-key`, `slack-token`, `private-absolute-path` (user
home/root paths, Windows user paths), `owner-real-env-marker` (`SHALL_OWNER_*`, `OWNER_*_EMAIL`/HOME/PROFILE,
`REAL_OWNER_ENV`, …), `real-profile-marker` (owner profile/worktree paths), `real-email` (example.com/
example.org/example.net/example.invalid allowed), `secret-assignment`. Examples get `unsafe-example`; the
same rules on other user-facing text get `unsafe-content`. Findings carry only the rule id and a sanitizing
remedy — the matched value is never echoed. This is a deterministic pattern scan, not a general DLP.

**Error-code/help link integrity:** every `errorCodes[]` entry must map to an existing article, a non-empty
existing anchor, and the mapped article must list the code (`error-code-article-mismatch` otherwise); every
article `errorCodes` reference must exist and agree with the mapping; `screens`/`actions` must exist in
`inventory`; flags must point at a known article and existing anchor when present; interactive entries must
resolve their article/anchor via `articleId`/`slug`/`helpId`. Duplicate error codes fail.

## 3. Result shape

```js
{
  schema: 'shall.help.quality.v1', version: 1,
  ok: false, asOf: '<clock>', sourceVersion, sourceSchema,
  requiredLocales: ['en','ar'], locales: ['en','ar'], primaryLocales: ['en','ar'],
  policy: { staleCriticalAfterDays, behaviorBaseline, minQueriesPerPrimaryLocale,
            minCriticalQueriesPerPrimaryLocale, top1Rate, top3Rate },
  summary: {
    findings, criticalFindings, byCode, byDimension,
    articles: { total, critical, fullyLocalized, criticalWithIndependentReview },
    missingTranslations,
    interactiveEntries: { source, rendered },
    benchmark: { ok, total, top1Rate, top3Rate, criticalTotal, criticalTop1Hit, criticalAllTop1Hit },
  },
  benchmark: {
    ok, primaryLocales, thresholds, total, evaluated, top1Hit, top3Hit, top1Rate, top3Rate,
    coverage: { en: { total, valid, critical }, ar: { … } },
    byLocale: { en: { total, evaluated, top1Hit, top3Hit, top1Rate, top3Rate,
                      criticalTotal, criticalTop1Hit }, ar: { … } },
    critical: { total, evaluated, top1Hit, allTop1Hit, failures: [{ id, locale, query, expected, top }] },
    misses: [...], rows: [...], reviewed, reviewer, reviewedAt,
  },
  findings: [{ severity:'error', code, dimension, message, remedy, path, articleId, locale,
               critical, …code-specific locators (identifier, pattern, kind, reason, queryId, …) }],
  criticalFailures: [ /* every findings[] item with critical: true, same references */ ],
  audit: { readOnly: true, noAction: true, deterministic: true, externalCalls: false },
}
```

`report.ok` is `findings.length === 0`; `report.criticalFailures` keeps critical findings visible separately
so an aggregate can never hide one. `report.benchmark.ok` is true only when the benchmark produced **no**
benchmark-dimension findings (coverage, thresholds, per-critical first hit and review all together).

## 4. Baseline audit (real, unchanged `docs/help/shall-help.v1.json`)

`auditHelpQuality(HELP_SOURCE, { now: '2026-12-23T00:00:00Z' })` — this is honest gap output, not a content
edit:

| Result | Value |
|---|---|
| `ok` | **false** |
| findings | **100** |
| criticalFailures | **18** |
| articles | 12 total, 9 critical, 12 fully localized, 0 with independent review |
| benchmark | 154 queries; top-1 154/154 (1), top-3 154/154 (1); critical 12/12 first; `ok: false` (unreviewed) |

| Finding code | Count |
|---|---:|
| `missing-locale-direction` | 2 (en + ar direction metadata absent) |
| `bidi-identifier-not-isolated` | 66 (Arabic body has raw mixed identifiers) |
| `missing-example` | 12 (no safe example per article) |
| `missing-critical-verification` | 9 |
| `critical-review-missing` | 9 |
| `missing-help-capability` | 1 |
| `benchmark-unreviewed` | 1 |
| **total** | **100** |

By dimension: rtl 68, review 18, content 12, capability 1, benchmark 1. The baseline has no missing
translation, broken anchor, unsafe-content or heading-hierarchy findings in this audit; the gaps are the
new explicit metadata and Arabic bidi isolation. The benchmark thresholds pass, but its reviewed status does
not — the audit does not let the 100% fixture rates hide the missing review or the 18 critical gaps.

Why it fails by design: the baseline was authored before these explicit fields existed. To go green, the
help content owner must add the §2.4 metadata (or have rendered metadata supply it), isolate Arabic technical
identifiers, add safe synthetic examples per locale, declare capability, and obtain independent reviews.
This worker did not touch `docs/help`; w300 or later content work owns those edits.

## 5. Verification

Commands from this worktree (Node v24.15.0, 2026-12-23):

```bash
node --test packages/shall-product/test/helpQuality.test.js
node --test packages/shall-product/test/*.test.js
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
node scripts/secret-scan.mjs
```

| Command | Result |
|---|---|
| `helpQuality.test.js` | **17 tests, 17 pass, 0 fail, 0 skipped** |
| `packages/shall-product/test/*.test.js` | **951 tests, 951 pass, 0 fail, 0 skipped** (includes the 17 new) |
| full `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **2917 tests, 2870 pass, 0 fail, 47 skipped** (47 pre-existing opt-in/uninitialized skips; +17 over base) |
| `node scripts/secret-scan.mjs` | **passed: 1452 tracked text files, 0 findings** (current tree only) |

Tests cover:
- the green bilingual fixture (§2) passes with `ok:true`, zero findings, 100 benchmark rows/rates at 1,
  deterministic repeated reports, JSON round-trip and no input mutation;
- missing required locale/translation/heading anchor parity;
- skipped heading level, malformed section, duplicate heading, bad slug, rendered heading outline;
- wrong/missing Arabic direction, unisolated mixed identifier, unbalanced isolate, altered identifier;
- missing accessible name (string or per-locale), keyboard trigger, Escape closes, focus return, reduced
  motion; hover-only declaration; missing rendered focus semantics;
- missing/readOnly-false/noAction-false capability, executable entry fields;
- unsafe JWT/Bearer/private path/owner env marker/real email with no secret echoed, non-synthetic example,
  missing per-locale example;
- missing `verifiedAt`, stale by age/baseline/update, missing independent review, self-reviewer,
  self-reviewed status, contradiction, top-level self-declaration, missing clock;
- error-code anchor/article mapping, duplicate code, unknown code/screen/action, flag anchor, interactive
  link;
- benchmark 49-query coverage, top-1/top-3 below threshold, missing per-language critical coverage,
  invalid query, benchmark review/self-certification;
- a single failing critical query at high aggregate rates, and a caller-supplied lying aggregate/row that
  claims success while its `top` misses — both fail with `benchmark-critical-miss` and `criticalFailures`;
- purity/import/side-effect checks and honest failing baseline; invalid source never throws.

## 6. Limits, evidence labels, next steps

- **BUILT / FIXTURE_TESTED:** pure audit + tests + handoff. **Not merged**, **not wired** to Help Center
  UI/`helpCenter.js`/coverage/CI/packaging; do not claim H05/H06/H07 complete, release readiness, R01–R08
  progress or a GO verdict.
- **No DOM/browser/screen-reader/RTL visual proof.** `options.rendered` is metadata supplied by a caller
  (or a UI test), not observed by this core. No screenshots, assets, installed bundle, packaging, offline
  clean-install or real hardware checks. Heading hierarchy is checked on declared levels and source section
  fields, not on rendered HTML.
- **Heuristics only:** bidi isolation/identifier detection and the sanitizer are deterministic pattern
  rules, not a Unicode bidi-conformance engine, not exhaustive secret/DLP scanning, not a substitute for
  human accessibility or security review. Short camelCase product words are intentionally not treated as
  identifiers; this may miss brand-like tokens or flag long camelCase prose.
- **Review identity is not authenticated** by pure code: the audit enforces a named independent record,
  `independent:true`, dates, a reviewer different from author, and refuses `source.reviewed` alone; it
  cannot prove the named reviewer exists, is distinct in the real world, or actually reviewed the content.
- **Benchmark scope:** rates are computed in-process from the injected source through the pure
  `helpCenter` search core; no cold/warm latency measurement, packaged/offline proof, benchmark review
  identity proof or external-search boundary check. Score quality is only the fixture query set; 50
  queries/locale is a floor, not a guarantee of representative coverage.
- **Only en + ar are exercised.** Other RTL locales are supported by the direction list, but no other
  locale corpus/rendered state is tested.
- **The baseline source is not fixed by this change** — it still has 100 findings (§4). Adding the metadata
  in §2.4 and fixing Arabic isolation/examples/reviews is content-owner work; then the audit can be wired
  into the coverage gate. w300 may edit `docs/help` concurrently; this worker did not.
- **Next:** have the content owner add metadata and independent reviews; capture real rendered metadata
  from the UI and pass it as `options.rendered`; independently verify reviewer identity and RTL rendering;
  wire this audit into the Help Center coverage/CI path only after the P0/extraction boundaries permit; keep
  the baseline red honest until then.
