# V10 H08 / H07 — CI help coverage gate (`npm run check:help`)

> **Status:** BUILT · FIXTURE_TESTED · default release gate **RED** by honest design (18 critical articles unreviewed, benchmark unreviewed) · NOT_MERGED (worktree branch only) · **Scope:** new script + new subprocess test + this handoff + one `package.json` script line · **Impact:** Medium (adds the H08 CI gate; no runtime/UI/help-source edits)
>
> **Branch:** `swarm/v10-h08-help-coverage-ci` · **Worktree:** `.worktrees/worker-347-help-ci` · **Base:** `438173a` (`438173a3b736a5bfb8362910bedaa5cc5b71c6b5`)
> **Timeline:** tree `tree-5b69afa374319480` · tasks **SW-347 / H08 / H07** · **Worker:** `w347-help-ci`
> **As of:** 2026-12-23 (Asia/Dubai)

**Read first:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 (H01–H08 / R01–R08), `packages/shall-product/src/helpQuality.js`, `helpBundle.js`, `helpStaticRenderer.js`, `helpCenter.js`, the versioned source `docs/help/shall-help.v1.json`, `docs/implementation/workstreams/v10-help-coverage.md` and `v10-h05-h06-help-quality.md`.

This slice adds the **actual H08 CI gate command**. `npm run check:help` reads the real versioned help source and runs the real product validation code against it. It is strict by default and exits non-zero on the current baseline: the 18 critical articles have no independent verification/review and the 262-query benchmark is unreviewed. Nothing in `docs/help`, `app.js`, `v3-client.js` or any runtime/UI code was changed.

---

## 1. Result at a glance

| Item | Result |
|---|---|
| New command | **`npm run check:help`** → `node scripts/check-help-coverage.mjs` |
| Default run on real source (pinned `--now 2026-12-23T00:00:00Z`) | **exit 1 — release gate RED** (not a crash: all four checks ran) |
| Structural blockers on the real source | **0** (mappings 27/27 screens, 80/80 actions; en+ar; anchors/static OK) |
| Review-gate blockers | **18** critical articles without independent verification/review + unreviewed benchmark |
| `--structural-only` on the real source | exit 0, stdout says **STRUCTURAL-ONLY (NON-RELEASE)** and **NOT RELEASE-READY**, `releaseReady:false` |
| Synthetic fully reviewed/mapped temp fixture | **exit 0 — `releaseReady:true`**, all four checks pass (fixture only; real source untouched) |
| Report evidence | `--report reports/evidence/<name>.json` writes deterministic JSON; path is validated |

The default CI command cannot pass on this baseline. Going green requires real independent review dates/baselines on the critical articles and a reviewed benchmark — not a flag in this script.

---

## 2. Files changed (exactly these four paths)

| File | Change |
|---|---|
| `scripts/check-help-coverage.mjs` | NEW — the CI gate CLI: safe arg parsing, real source read, four checks, concise summary, safe `--report` JSON, exit codes 0/1/2 |
| `apps/local-runtime/test/v10-h08-help-coverage-ci.test.js` | NEW — 7 subprocess tests: real RED exit, honest report, reviewed fixture PASS, structural-only non-release, structural negatives, missing/corrupt source, invalid args, determinism |
| `docs/implementation/workstreams/v10-h08-help-coverage-ci.md` | NEW — this handoff |
| `package.json` | MODIFIED — one new line only: `"check:help": "node scripts/check-help-coverage.mjs"` |

No `docs/help/shall-help.v1.json` edit. No `app.js`, `v3-client.js`, route, migration, UI, workflow or evidence JSON file was added or modified. No merge, push, rebase or main-checkout edit.

---

## 3. Command, flags and exit codes

```bash
npm run check:help
node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z --report reports/evidence/help-gate.json
node scripts/check-help-coverage.mjs --source /tmp/reviewed-fixture.json --now 2026-12-23T12:00:00Z   # fixture verification
```

| Flag | Behaviour |
|---|---|
| `--now <ISO date/time>` | injects the audit clock. Accepts `YYYY-MM-DD` or a full ISO date-time **with timezone**. Default is the current clock (`nowSource:"clock"`); pinning makes stdout/report byte-identical |
| `--report <path.json>` | writes the JSON evidence report. Must be a **repository-relative `.json` path under `reports/`**; absolute paths, `..`/`.`/empty segments, symlink traversal, non-regular targets and the help-source path are rejected with exit 2 before evaluating or writing |
| `--source <path>` | reads another source JSON (synthetic fixture tests). The **same strict gate** runs; nothing is relaxed |
| `--structural-only` | explicit **NON-RELEASE** progress check: the exit code ignores `HELP_REVIEW_GATE_CODES` only (review pending / stale critical verification). Findings stay visible, `releaseReady` stays false while review is pending, and stdout says `STRUCTURAL-ONLY (NON-RELEASE)` + `NOT RELEASE-READY` |
| `--help`, `-h` | prints usage, exit 0 |

**Exit codes:** `0` = strict release gate passed (`releaseReady:true`); `1` = gate failed, source unreadable/corrupt/invalid shape, or report write failed; `2` = invalid arguments (no evaluation, no file written, stdout empty, usage on stderr). The npm script uses the **strict default**, never `--structural-only`.

`now` is always injected into `checkHelpCoverage` and `auditHelpQuality`; the source `evaluatedAt` is never used as a substitute clock. The script never evaluates help text, never performs an external call, and never mutates the help source.

---

## 4. What the gate actually runs (real code, not a reimplementation)

| Check key | Product call | Covers |
|---|---|---|
| `bundle` | `buildHelpBundle(source,{now})` + `validateHelpBundle(bundle,{source,requireCoverage:true,requireReviewed:true})` | hashes/export digest/manifest, locale + per-locale article coverage, anchors/deep links, navigation, search index, error-code/flag refs, assets, unsafe paths/secrets; **coverage + review promoted to failures** |
| `coverage` | `checkHelpCoverage(source,{now})` | every screen/action mapped, anchor order vs localized body, required locales/translations, status labels, stale or missing critical verification, error-code/flag anchors |
| `quality` | `auditHelpQuality(source,{now})` | all audit dimensions (source, locales, localization, structure, RTL, accessibility, capability, content, review, links) + in-process benchmark of 262 queries incl. critical top-1 |
| `static` | `renderHelpStaticSite(source,{})` + `verifyHelpStaticExport(...)` | renders `en`/`ar` pages + manifest and re-verifies hashes, HTML/anchors/links, manifest consistency |

A missing/unreadable/corrupt/invalid-shape source returns a concise `error` with `checks.*.status:"not-run"`, exit 1, and still writes the `--report` file when requested (no stack trace; no source content echoed). An exception inside any check becomes a structural blocker (`check-error`) instead of a crash.

---

## 5. Baseline evidence — pinned run on the real source

Command: `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z --report reports/evidence/<run>.json` (report written at runtime; no evidence JSON is committed by this slice).

```
help coverage gate — V10 H08 — RELEASE gate (strict, default)
source: docs/help/shall-help.v1.json v1.3.0 sha256=18287b969f140cf4… asOf=2026-12-23T00:00:00Z (flag)
bundle: FAIL (strict) — failures=38 warnings=20 coverageOk=false reviewReady=false criticalUnreviewed=18 codes=benchmark-unreviewed×1, critical-unreviewed×18, missing-critical-verification×18, source-unreviewed×1
coverage: FAIL — failures=18 screens=27/27 actions=80/80 locales=en,ar codes=missing-critical-verification×18
quality: FAIL — findings=37 criticalFindings=36 codes=benchmark-unreviewed×1, critical-review-missing×18, missing-critical-verification×18 articles=23 critical=18 independentReview=0/18 localized=23 missingTranslations=0
benchmark: FAIL — 262 queries top1=100.0% top3=100.0% critical-top1=30/30 reviewed=false
static export: PASS — locales=ar,en pages=2 files=3 failures=0 warnings=20
RESULT: FAIL (exit 1) — release gate RED: structural blockers=0; review-gate findings=93 across checks (not deduplicated); critical independent review=0/18; benchmark reviewed=false; codes=benchmark-unreviewed×2, critical-review-missing×18, critical-unreviewed×18, missing-critical-verification×54, source-unreviewed×1
```

How to read it honestly:

- **The RED reason is review only.** coverage has 18 failures, all `missing-critical-verification`; the audit has 37 findings = 18 `missing-critical-verification` + 18 `critical-review-missing` + 1 `benchmark-unreviewed`. Search quality itself is 262/262 top-1/top-3 (30/30 critical top-1) but `reviewed:false`, so the benchmark is FAIL. Mappings (27/27 screens, 80/80 actions), anchors, locales (`en`,`ar`), translations and the static export pass.
- **bundle strict** promotes the coverage + review warnings to failures: 38 = 18 `missing-critical-verification` + 20 review warnings (`source-unreviewed`×1, `critical-unreviewed`×18, `benchmark-unreviewed`×1); `coverageOk:false`, `reviewReady:false`, `releaseReady:false`.
- **review-gate findings 93 is per-check, not deduplicated** (`blocking.note` in the report says so): coverage/bundle/quality each report the same missing critical verification. `blocking.structural.count` is the number that must be 0 for structure; it is **0** here.
- The report records `sha256` of the exact source bytes, canonical source hash, `version` (`1.3.0`), `now`, `nowSource`, all four check summaries, `blocking` (structural vs review-gate with by-code counts), normalized `blockers`, and `limits`.

Pinned `--structural-only` on the same source: **exit 0**, `mode:"structural-only"`, `structuralOk:true`, `releaseReady:false`, stdout `STRUCTURAL-ONLY (NON-RELEASE)` / `RESULT: STRUCTURAL PASS ... NOT RELEASE-READY`.

---

## 6. `--report` JSON (top-level shape)

`schema:"shall.help.coverage-gate.v1"`, `version:1`, `mode` (`release` | `structural-only`), `now`, `nowSource`, `source{path, sha256, bytes, schema, version, updatedAt, evaluatedAt, sourceStatus, reviewed, articles, criticalArticles, benchmarkReviewed, canonicalHash}`, `report{path}`, `ok` (= gate outcome / exit 0), `gatePassed`, `releaseReady` (strict full-gate truth, independent of `mode`), `structuralOk`, `exitCode`, `error`, `checks{bundle, coverage, quality, static}`, `summary{articles, screens, actions, locales, errorCodes, flags, review, benchmark}`, `blocking{structural, reviewGate, note}`, `blockers[]` (code/gate/articleId/message/reviewGate), `limits[]`.

The report is deterministic for identical source + `--now` + args (tested). It contains no absolute repository paths for the default source and never echoes unsafe help text. `--report` is the script's only write and is confined to `reports/**` inside the repository.

---

## 7. Verification (this worktree, Node v24.15.0)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-h08-help-coverage-ci.test.js` | **7 tests, 7 pass, 0 fail, 0 skipped** |
| `node --test packages/shall-product/test/helpCenter.test.js packages/shall-product/test/helpQuality.test.js packages/shall-product/test/helpBundle.test.js packages/shall-product/test/helpStaticRenderer.test.js` | **75 tests, 75 pass, 0 fail, 0 skipped** |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | exit **1** (expected RED; baseline output in §5) |
| `npm run check:help -- --now 2026-12-23T00:00:00Z` | exit **1** (the npm script is the same strict gate) |
| `node --check scripts/check-help-coverage.mjs` | OK |
| full workspace suite `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **3462 tests, 3409 pass, 0 fail, 53 skipped, exit 0** (includes the 7 new tests; skips are the suite's pre-existing opt-in skips) |
| `node scripts/secret-scan.mjs` | passed: **1571 tracked/untracked text files, 0 findings** (current tree only) |

The new subprocess test covers: the package script entry; real-source default exit 1 with an honest report (18 unreviewed criticals, benchmark unreviewed, structural 0, `releaseReady:false`); a fully reviewed/mapped synthetic fixture in the OS temp dir passing the **same strict gate** (`releaseReady:true`) with byte-identical stdout/report on a second run; `--structural-only` passing structure on a pending-review fixture while printing **NOT RELEASE-READY** and keeping `releaseReady:false`; `--structural-only` **failing** exit 1 when a fixture has a broken anchor, missing ar translation and unmapped screen; missing and corrupt sources exiting 1 with `source-missing` / `source-invalid-json` and `checks.*:"not-run"` (no stack trace); invalid args exiting 2 with empty stdout and no file written; and the real `docs/help` source SHA-256 being unchanged after fixture runs.

### 7.1 Full-suite / scan record

- `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` → `tests 3462`, `pass 3409`, `fail 0`, `cancelled 0`, `skipped 53`, `exit 0`, `duration_ms 241904` (run at this worktree on 2026-12-23; the 53 skips are pre-existing opt-in skips such as the Playwright UI inventory, unchanged by this slice). No existing test was edited.
- `node scripts/secret-scan.mjs` → `secret scan passed: 1571 tracked text files, 0 findings (current tree only)`.
- `node --check scripts/check-help-coverage.mjs` → OK; `node --check apps/local-runtime/test/v10-h08-help-coverage-ci.test.js` → OK.

---

## 8. Limits and next actions

- **Not proven here:** packaged/offline installation, rendered UI/`data-help-id` wiring, screen-reader/keyboard behavior, live runtime routes, cold-start latency and real-device behavior. This gate validates source-level coverage/anchors/locales, bundle/static integrity and the in-process benchmark only.
- **Not a review substitute:** the real source still has 18 critical articles with `verifiedAt:null` / no independent review and `source.reviewed:false`, `benchmark.reviewed:false`. No flags were flipped and no dates invented. The synthetic PASS fixture is a gate self-test only.
- **No bypass:** default `npm run check:help` exits 1 on the baseline. `--structural-only` is explicit, labeled NON-RELEASE, keeps all findings visible and `releaseReady:false`; it is not used by the npm script or any CI wiring.
- **Next:** independent reviewers verify each critical article against the current behavior baseline and record real `verifiedAt`/`verifiedBaseline`/`review`; a named independent reviewer records `benchmark.reviewed`; add the `npm run check:help` invocation to the CI job (no workflow file was in this slice's scope); then rerun with a pinned `--now` and keep the generated `--report` JSON as evidence.
- **Test fixture note:** the reviewed and pending-review fixtures are derived from the compact `helpQuality` fixture helper (2 articles, 100 queries) and are written to the OS temp dir only; `docs/help/shall-help.v1.json` was read, never written, and its SHA-256 is asserted unchanged.
