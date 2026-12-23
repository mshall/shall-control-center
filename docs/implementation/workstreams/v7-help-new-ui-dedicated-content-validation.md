# V7.1 H01–H08 — SW-525 independent validation of SW-516 dedicated EN+AR Help content

> **Status:** **VALIDATED — independent static/helper re-derivation + temp bundle rebuild. 11/11 new SW-525 tests pass; all 1463 shall-product package tests pass; focused help suite 108 tests / 96 pass / 1 fail / 11 skipped, where the 1 failure is a pre-existing v3-client pin drift at base cea42fb1 (SW-525-F2, not caused by SW-516 or this validation). Help remains `reviewed:false`, 18 critical pending / 0 independent, coverage gate RED, benchmark unreviewed, `releaseReady:false`. One Low wording finding (SW-525-F1). No help/source edits, no self-review, no release-ready claim.**
>
> **Task:** SW-525 / H01–H08 / R05 (independent validation only)
> **Branch:** `swarm/v7-help-new-ui-dedicated-content-validation` · **Worktree:** `.worktrees/worker-525-help-content-audit` · **Base:** `cea42fb1`
> **Timeline:** tree `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Subject:** SW-516 help source `docs/help/shall-help.v1.json` v1.4.0, its w516 handoff and evidence, plus the shipped V7.1 Read-only UIs in `apps/local-runtime/src/v3-client.js`
> **Evidence:** `reports/evidence/v7-help-new-ui-dedicated-content-validation-2026-12-23.json`
> **Superseded pin note (SW-551, after w548):** the pre-existing SW-525-F2 v3-client pin drift recorded at base `cea42fb1` was resolved by the later pin-refresh slices (SW-522, SW-527, SW-534, SW-551). Current `v3-client.js` is `1d14cca5…` (2,526,888 B) and all help tests are green (122 tests, 111 pass, 0 fail, 11 opt-in skipped). This file stays the historical SW-525 validation record.

## 1. Scope (3 new files only)

| File | Role |
|---|---|
| `apps/local-runtime/test/v10-help-new-ui-content-validation.test.js` | **NEW** — 11 independent tests (source counts, structure, EN+AR truth points, real search top hits, review/coverage gate, w516 evidence reproduction, temp bundle parity, H08 counts, SW-525-F1) |
| `docs/implementation/workstreams/v7-help-new-ui-dedicated-content-validation.md` | **NEW** — this handoff |
| `reports/evidence/v7-help-new-ui-dedicated-content-validation-2026-12-23.json` | **NEW** — machine-readable validation result/finding/limit evidence |

**Not edited:** `docs/help/shall-help.v1.json`, `apps/local-runtime/src/v3-client.js`, `apps/local-runtime/src/app.js`, any `packages/shall-product/src/*`, any existing test/pin/evidence, any route. This validation adds files only; it does not set `reviewed`, `verifiedAt`, `verifiedBaseline`, benchmark review, or release readiness.

## 2. Independent verification matrix

| Requirement | Independent result |
|---|---|
| Help source v1.4.0 counts | **PASS** — `version: "1.4.0"`, **26** articles, **18** `criticalSafety`, **127 EN / 127 AR** sections, **52** examples; schema `shall.help.source.v1`; bytes **454661**; sha256 **`b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a`**; semantic `helpSourceHash` **`e57a2424…`**. Re-derived from source by the test, not copied from w516. |
| 3 new articles present in EN+AR, slug and section structure | **PASS** — `release-provenance`, `context-quality`, `project-health`: `slug === id` (lowercase kebab), category `safety` / `data-and-recovery` / `queue-and-goals`, `criticalSafety:false`, `version:"1.0.0"`, `labels:["available"]`, `verifiedAt:null`, `verifiedBaseline:null`, `sourceStatus:"baseline-authored-unreviewed"`. Each locale has **6** sections aligned with `headings` and with its declared anchors, **6** EN + **6** AR aliases, one synthetic EN + one synthetic AR example, and no external URL. `getHelpArticle()` resolves by id and slug in EN/AR with no translation fallback; all **6 anchors × 2 locales** resolve via `resolveHelpDeepLink()`. |
| Release Provenance truth points EN+AR | **PASS** — both locales contain read-only/owner-only language, `runtimeKind`, `source-checkout`, `Unknown`, `verified:false`, **“never … Verified”**, all five authoritative statuses (Verified/Limited/Unknown/Mismatched/Blocked), text-only remedies with **no sign/verify/install/update/approve/apply control**, injected clock and content-free limits. |
| Context Quality truth points EN+AR | **PASS** — both locales contain read-only/owner-only, persisted-state-only, `currentRequirements` **not observed** (EN “not observed”, AR “مش متشاف”), `requiresOwnerAction true`, `autoApply false`, `applied false`, correction text-only with **no link/button/form/fetch**, unkeyed SHA-256 digest, and “never auto-apply …” wording. |
| Project Health truth points EN+AR | **PASS** — both locales contain read-only/owner-only, **listed-project picker** (current project preselected when listed; no free-text project-id), URL-encoded listed id, **“Unknown is not healthy”** (AR `Unknown مش معناها healthy`), all **8** dimensions (ci, checks, risks, delivery, dependencies, ownership, coverage, security), `nextActions` descriptors only with no apply/approve/schedule/execute/repair control, and missing CI/dependency/coverage/security evidence **not persisted** and never a pass. |
| No external URL | **PASS** — no `http(s)://`, `ftp://`, `mailto:`, `www.<host>`, or markdown link in the help source; all 3 new articles/examples also checked. |
| `searchHelp` top hit EN + AR for provenance / context quality / project health | **PASS** — all **11** re-derived query rows keep the requested locale (no fallback) and return the expected new article/section at rank 1. See §3. |
| Review honesty | **PASS** — `reviewed:false`, source `baseline-authored-unreviewed`; reviewQueue `pending-independent-review`; **26** pending articles, **18** pending critical; all 26 `verifiedAt:null` and `verifiedBaseline:null`; no article marked reviewed; **0/18** critical with independent review. |
| Coverage gate RED / benchmark unreviewed | **PASS** — `checkHelpCoverage` `ok:false`, **18** failures, all `missing-critical-verification`; screens 27/27, actions 80/80; `auditHelpQuality` `ok:false`, **37** findings / **36** critical (`missing-critical-verification`×18, `critical-review-missing`×18, `benchmark-unreviewed`×1); critical independent 0/18; benchmark 262 queries, top1/top3 100% (fixture), **reviewed:false**. Strict CLI exit **1**; structural-only exit **0 / NON-RELEASE**. |
| w516 evidence consistency | **PASS** — w516 counts, source hash/bytes, 3 article metadata, all 7 w516 search rows (total/top article/top section/top score), review state and gate numbers reproduce from the live source/helpers. SHA of w516 evidence: `e29e2413…`. |
| Generated bundle/static rebuild parity | **PASS (temp only)** — `build-help-bundle.mjs --output <temp> --now 2026-12-23T00:00:00Z` exit 0; `--verify` exit 0, `ok:true`, `problems:[]`; bundle/static/metadata hashes match w516. See §4. |
| H08 controls unchanged | **PASS** — committed H08 inventory sha256 `28d8e033…` equals the w500 pin; raw rows independently recompute **931 controls / 893 withHelpHook / 38 missing / 95.92% / RED** and **98** `?` triggers. No UI/client/inventory file was edited by w516; H08 was not re-run. |
| No self-review | **PASS** — no `verifiedAt`/`verifiedBaseline`, no reviewed status or independent-review flag; w516 evidence `selfReviewed:false`, `selfCertified:false`, `releaseGoClaimed:false`, `releaseReady:false`; this validation also sets no review state. |

## 3. Real `searchHelp()` top hits (in-process `buildHelpIndex` + `searchHelp`)

| Locale | Query | total | Top result | Score |
|---|---|---:|---|---:|
| en | `provenance` | 3 | `release-provenance#what` | 233.7143 |
| en | `release provenance` | 7 | `release-provenance#what` | 345.515 |
| en | `context quality` | 10 | `context-quality#what` | 370.9411 |
| en | `project health` | 14 | `project-health#what` | 312.7898 |
| ar | `provenance` | 3 | `release-provenance#what` | 233.7143 |
| ar | `release provenance` | 5 | `release-provenance#what` | 361.6848 |
| ar | `context quality` | 3 | `context-quality#what` | 370.9411 |
| ar | `project health` | 6 | `project-health#what` | 354.7712 |
| ar | `جودة السياق` | 4 | `context-quality#what` | 223.1853 |
| ar | `صحة المشروع` | 16 | `project-health#what` | 199.4987 |
| ar | `مصدر الإصدار` | 21 | `release-provenance#statuses` | 185.469 |

All 11 rows: `result.locale === requestedLocale`, `fallback.used === false`; top result has a non-empty title/snippet and matching `deepLink`. The 7 rows that appear in w516 evidence reproduce its `total`, `topArticleId`, `topSection` and `topScore` exactly.

## 4. Temp bundle/static parity (not committed)

Run from the worktree root:

```bash
node scripts/build-help-bundle.mjs --output <temp dir> --now 2026-12-23T00:00:00Z
node scripts/build-help-bundle.mjs --verify <temp dir>
```

Both exit 0; `ok:true`, `problems:[]`, validation `failures:0`, `warnings:20`
(`source-unreviewed`×1, `critical-unreviewed`×18, `benchmark-unreviewed`×1),
`criticalUnreviewed:18`, `coverageOk:false`, `reviewReady:false`, `releaseReady:false`.

| Artifact | bytes | sha256 |
|---|---:|---|
| `help/help-bundle.json` | 1720015 | `bfaf9076ca7b290b81cb444a1f17c11ae2903c9d0e885900c1dec2aa3e230dde` (exportDigest `7a018fc4…`) |
| `help/help-package.json` | 5386 | `bb006ca270b4ea550b9e6f47e43961c3e86c3f372f841e84acb526a62614bd21` |
| `help/static/manifest.json` | 2942 | `d27bdff6ccf13961d00b86ce43503a76cf9d6ee9a330ed114dd3d2a71cf78faa` |
| `help/static/en/index.html` | 355577 | `3fd74e9cec1f06ca9456a88f7fb9a0274d0103f2c2c32e52ff45775dd146a2a6` |
| `help/static/ar/index.html` | 441046 | `455fee31d1b17496a9268845e3ef9df73549dbf3f097876a4b281ad83191c4fd` |
| `docs/help/shall-help.v1.json` | 454661 | `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a` |

Bundle counts: 26 articles / locale, 127 sections / locale, 52 localized articles, 52 search documents, 60 errorCodes, 20 flags, 27 screens, 80 actions, 2 static pages, 3 static files. The temp directory is created under `os.tmpdir()` and removed; no generated artifact is committed.

## 5. Tests (worktree root, Node v24.15.0)

| Run | Result |
|---|---|
| **New SW-525 validation file**: `node --test --test-reporter=spec apps/local-runtime/test/v10-help-new-ui-content-validation.test.js` | **11 tests · 11 pass · 0 fail · 0 skipped · exit 0** |
| **Focused help suite**: `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` | **19 files · 108 tests · 96 pass · 1 fail · 11 skipped · exit 1** — only failure is the pre-existing pin drift below; the 11 new tests pass |
| Focused help suite excluding the pre-existing failing pin file | **18 files · 98 tests · 88 pass · 0 fail · 10 skipped · exit 0** |
| **Package tests**: `node --test --test-reporter=spec packages/shall-product/test/*.test.js` | **1463 tests · 1463 pass · 0 fail · 0 skipped · exit 0** |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — structural blockers 0; bundle failures 38 warnings 20; coverage failures 18; quality 37/36; independent review 0/18; benchmark unreviewed |
| same with `--structural-only` | **exit 0 — STRUCTURAL PASS / NON-RELEASE**, release gate remains RED |
| Temp bundle build + verify | **exit 0 / `ok:true` / `problems:[]`** (see §4) |
| `node scripts/secret-scan.mjs` | **passed — 2021 tracked text files, 0 findings** (current tree only, rerun after staging the three new files) |
| `git diff --check` | clean |

## 6. Findings

### SW-525-F1 — Low, OPEN: Context Quality Help wording lags the shipped KPI

`docs/help/shall-help.v1.json`:
- EN (line 4611): “The KPI line labelled current prompt requirements observed stays at zero because none are observed — not because there are none.”
- AR (line 4655): same claim (`current prompt requirements observed` / `بيفضل صفر`).
- Both synthetic examples (lines 4679, 4685) also say the report shows `0 current prompt requirements observed`.

The shipped `apps/local-runtime/src/v3-client.js:14772` (after **SW-499**, commit `1cec2c5e`; the UI change predates the w516 content commit `872b8e9e`) now renders the label **“Current requirements observed”**, the value **`not observed`**, and shows the reported count only in the sub-line (`reported ${...}`). The Help wording is stale.

**Impact:** Low / documentation accuracy only. The substantive truth point — `currentRequirements` is not observed and a zero is not proof of no requirements — remains correct in both locales; no gate or release claim changes. **Not edited here** (new-files-only validation); a content-owner follow-up should update EN+AR body text and both examples.

### SW-525-F2 — pre-existing at base, OPEN: stale v3-client pin in H08 validation test

`apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js:901` asserts `VALIDATION.pinnedInputs.v3ClientSha256` equals the current `v3-client.js`. On base `cea42fb1` it expects `6ca115a9e846420a050811e020f08a72b37bcdd7b3695c0f1e5bf46564cf75cf` while the actual file is `fd841b1791633aa24dfd7e93c5eacefd2c104192541becdbc1f50d889975de74`. `v3-client.js` changed after the SW-507 re-pin in SW-504 (`14cd727a`) and W509 (`bd70f7da`).

**Impact:** Low / test hygiene — this is the single failure in the focused help suite and exists without the new SW-525 file. It is **not** caused by SW-516 content or this validation; the H08 inventory itself is byte-identical to the w500-pinned snapshot (931/893/38). It is likely in parallel **w522 help validation pins** scope and was not fixed here because existing tests/evidence are outside the SW-525 scope.

**Not a finding / out of scope:** SW-487-F2 (new controls still have no contextual `?` trigger / no `aria-describedby`→help) remains open and unchanged; this content slice/validation does not claim it.

## 7. Limits

1. This is independent re-derivation, **not** a named human independent content review and **not** self-review: `reviewed:false`, `verifiedAt:null`, 18 critical pending / 0 independent, coverage gate RED, `releaseReady:false`.
2. No live browser/WKWebView/Chromium rendering of the new articles and no screen-reader/mobile/dark/Arabic-bidi UI audit. Search is the real in-process `buildHelpIndex`/`searchHelp` only; the bundle build is a temp script run only.
3. Validation is against base `cea42fb1` and committed w516 content. Parallel w519 (release), w521 (app.js), w522 (help validation pins), w524 (PH test) were not merged/considered; no merges/rebase/push.
4. H08 was not re-run; unchanged counts come from re-deriving the committed snapshot and matching its w500-pinned hash, not a new browser inventory.
5. The focused help suite exits 1 because of the pre-existing SW-525-F2 pin drift; package tests and the new validation file pass. No wider R01/source-manifest refresh is claimed.

## 8. Next actions for the lead

- Keep the help gate **RED / unreviewed**; do not use this validation as independent content review or a release qualification.
- Route **SW-525-F1** to the content owner for an EN+AR wording fix (body + both examples); it was intentionally not edited here.
- Coordinate **SW-525-F2** with parallel **w522 help validation pins** before expecting the focused help suite to exit 0.
- Review/integrate only the three new SW-525 files if accepted. No further SW-525 work is pending in this slice.
