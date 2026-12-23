# V7.1 H01–H08 — SW-525-F1 Context Quality Help KPI wording refresh (help source v1.4.1)

> **Status:** **FIXED + TESTED — Context Quality Help EN+AR body and both synthetic examples now match the shipped KPI (`Current requirements observed` / `not observed`, reported count only in the sub-line). Help source v1.4.0 → v1.4.1; all pins/tests/evidence refreshed; focused help suite 113 tests · 102 pass · 0 fail · 11 opt-in skipped; shall-product 1463/1463. Help stays `reviewed:false`, 18 critical / 0 independent, benchmark unreviewed, coverage RED; H08 remains 935/898/37 / 96.04% RED / 102 `?` triggers; v3-client stays `6430b63c…`. No content review and no release claim.**
>
> **Task:** SW-538 / H01–H08 / SW-525-F1 (Low, Context Quality documentation wording)
> **Branch:** `swarm/v7-help-context-kpi-wording` · **Worktree:** `.worktrees/worker-538-help-wording` · **Base:** `5ff0e8eef2f505a790afccfcfed7eb75502b310d` (`5ff0e8ee`)
> **Timeline:** tree `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Superseded pin note (SW-551 after w548):** this w538 record stays historical — it did not touch `v3-client.js` (then `6430b63c…`, 2,522,725 B); w548 (`3181aa43`, merged `b38e336c`) later moved it to `1d14cca5…` (2,526,888 B) with no help/hook change. Current pins are in `v7-help-pins-after-w548.md`.

## 1. Scope (modified files only; one new doc)

| File | Change |
|---|---|
| `docs/help/shall-help.v1.json` | **v1.4.0 → v1.4.1**. Fixed the `context-quality` `current-requirements` body in EN and AR and both synthetic examples to the shipped w499 UI KPI: label **`Current requirements observed`**, value **`not observed`**, reported count (e.g. `reported 0`) only in the sub-line. Removed the stale `current prompt requirements observed` / `stays at zero` / `بيفضل صفر` / `shows 0 current prompt requirements observed` wording. Appended the w538 note to `reviewNote`. `updatedAt` stays 2026-12-23; `reviewed:false`; every `verifiedAt`/`verifiedBaseline` stays null. |
| `apps/local-runtime/test/v10-help-new-ui-content-validation.test.js` | v1.4.1 source/bundle/static digest + byte pins (source, semantic hash, bundle, exportDigest, static manifest, en/ar pages, help-package.json); the SW-525-F1 test now asserts the fixed wording, the shipped label/value and the absence of the stale phrases in both locales/examples. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | `HELP_SOURCE.version`/`helpReview.version` → 1.4.1; `pinnedInputs.helpSourceSha256` → `fbe11368…`; added `pinRefreshW538` assertions (before/after, unchanged inputs, counts, hook table, review, finding status, test records). w522/w527/w534 historical blocks untouched. |
| `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | live `HELP_SOURCE.version` 1.4.0 → 1.4.1 (the archived w487 audit evidence/snapshot stays historical). |
| `apps/local-runtime/test/v10-h03-help-reaudit.test.js` | live `HELP.version` and the corpus test title 1.4.0 → 1.4.1. |
| `apps/local-runtime/test/v10-h07-packaged-help-search.test.js` | opt-in packaged-help expected source version 1.4.0 → 1.4.1 (all 14 literals; suite skipped by default). |
| `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json` | w516 evidence current pins refreshed (source version/sha/bytes/semantic; bundle/static/package/artifact hashes; Context Quality body word counts); added `pinRefreshW538` with before/after values. Counts/search/review/gate facts unchanged. |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | top-level `pinnedInputs.helpSourceSha256`/`helpSourceVersion`, `helpReview.version` → v1.4.1; added `pinRefreshW538` and `verdict.pinsRefreshedByW538` + `sw525F1Status`; past pin blocks stay historical. |
| `reports/evidence/v7-help-new-ui-dedicated-content-validation-2026-12-23.json` | added `pinRefreshW538` addendum (historical w525 subject block not rewritten); SW-525-F1 finding flipped to `FIXED_BY_W538` with fields. |
| `docs/implementation/workstreams/v7-help-context-kpi-wording.md` | **NEW** — this handoff. |

**Not edited:** `apps/local-runtime/src/v3-client.js` (stays `6430b63ca83896aef3abed25ee748ea4e41a99c734c286688406fd23d4e48536`, 2,522,725 B), `apps/local-runtime/src/app.js`, any product source, any hook/trigger/inventory file, the H08 inventory evidence (`reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`), the w487 audit evidence, the R01 real-source-manifest evidence, any ledger/checkpoint doc. No generated help payload is committed (this repo has no tracked bundle/static path).

## 2. The wording fix (EN + AR, body + synthetic examples)

The shipped `apps/local-runtime/src/v3-client.js:14772` renders the KPI as:

- label **`Current requirements observed`**
- value **`<strong>not observed</strong>`**
- sub-line: `Route does not observe currentRequirements (reported ${currentRequirements}) · ignored ${...} · provenance.requirements.total ${...}`

`context-quality#current-requirements` — EN now:

> “This route supplies no current prompt requirements, retrieval metadata or coverage. The KPI is labelled Current requirements observed and its value is not observed because none are observed — not because there are none. Any reported count (for example reported 0) appears only in the sub-line under that value; it is what the route reported, not an observation of the current prompt. currentRequirements is not observed; … Do not read the reported count as proof that the current prompt has no requirements. …”

`context-quality#current-requirements` — AR now:

> “الـ route ده ما بيوفّرش current prompt requirements ولا retrieval metadata ولا coverage. سطر KPI عنوانه Current requirements observed وقيمته not observed لأنها مش متشافّة — مش لأنها مش موجودة. أي عدد متبلّغ عنه (مثلاً reported 0) بيظهر بس في السطر الفرعي تحت القيمة دي؛ ده اللي الـ route رجّعه، مش رصد للطلب الحالي. … ما تقرأش العدد المتبلّغ عنه كدليل إن الطلب الحالي مالهوش requirements. …”

Both synthetic examples now say the report **labels** its requirements KPI `Current requirements observed` with the value `not observed`, with `reported 0` only in the sub-line (EN `ex-context-quality-en`, AR `ex-context-quality-ar`).

The substantive truth point is unchanged in both locales: `currentRequirements` is not observed, request-supplied requirements/retrieval/coverage are ignored, requirement-override contradictions are not assessed, and a reported count is not proof of no requirements. No section ids/headings/anchors/aliases/examples were added or removed.

## 3. Counts unchanged (asserted)

| Measure | Before (v1.4.0) | After (v1.4.1) |
|---|---:|---:|
| Articles | 26 | **26** |
| criticalSafety (all `verifiedAt:null`) | 18 | **18** |
| EN / AR sections | 127 / 127 | **127 / 127** |
| Examples | 52 | **52** |
| localizedArticles / searchDocuments | 52 / 52 | **52 / 52** |
| errorCodes / flags / interactiveEntries | 60 / 20 / 45 | **60 / 20 / 45** |
| screens / actions | 27 / 80 | **27 / 80** |
| benchmark queries | 262 | **262** (unreviewed) |

Search top hits and scores are byte-for-byte unchanged from w516/w525 (`provenance` 3 top `release-provenance#what`; `context quality` EN 10 / AR 3 top `context-quality#what` 370.9411; all 11 w525 rows keep totals/top section/top score; no locale fallback).

Review state unchanged: `reviewed:false`, `baseline-authored-unreviewed`, all 26 `verifiedAt:null`, 0/18 independent critical review, `checkHelpCoverage` `ok:false` (18 `missing-critical-verification`), `auditHelpQuality` 37 findings / 36 critical, benchmark `reviewed:false`, `releaseReady:false`. **Help gate stays RED.**

H08 unchanged (not re-run; no UI/hook/inventory file touched): **935 controls / 898 hooked / 37 missing / 96.04% / RED**, **102 `?` triggers**; 74 surfaces; hook table 18 original specs / 15 distinct ids, 264 expanded specs / 264 unique selectors / 63 triggers / 122 distinct ids. v3-client `6430b63c…`.

## 4. New source identity + rebuilt bundle/static digests (temp rebuild, not committed)

`node scripts/build-help-bundle.mjs --output <temp> --now 2026-12-23T00:00:00Z` → exit 0; `--verify` → `ok:true`, `problems:[]`; validation `ok:true`, `failures:0`, `warnings:20` (`source-unreviewed`×1, `critical-unreviewed`×18, `benchmark-unreviewed`×1), `criticalUnreviewed:18`, `coverageOk:false`, `reviewReady:false`, `releaseReady:false`.

| Artifact | v1.4.0 | v1.4.1 |
|---|---|---|
| `docs/help/shall-help.v1.json` bytes / sha256 | 454661 / `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a` | **455747 / `fbe11368d12ed703bb32badf544cd072ea2d0e05bb38dd8a4d9825ee3a4802ad`** |
| semantic `helpSourceHash` | `e57a242492b507371214592133330e74a9d675867b61c8deaebf8a880ce2b370` | **`607cd49e59177237473504f35f30ceb65519113d250415e1dc7683143bce7acf`** |
| `help/help-bundle.json` bytes / sha256 | 1720015 / `bfaf9076ca7b290b81cb444a1f17c11ae2903c9d0e885900c1dec2aa3e230dde` | **1723106 / `22dffae8d8be34a35ca3f3342df9e8d38ae92a2216e1844d02913c2dcf66e188`** |
| bundle `exportDigest` | `7a018fc4a2016fcd33990d2d60bd786834841800109ad751d1ce446f41e4bc7e` | **`8f42cc113829526d8d313f04512715da65bbcc766745e2f8c7abd08a9b79401f`** |
| `help/help-package.json` bytes / sha256 | 5386 / `bb006ca270b4ea550b9e6f47e43961c3e86c3f372f841e84acb526a62614bd21` | **5386 / `541876a32105fb9f6a9794c0cb5bb3081e10b6e9abd32e4df28460f714e139b5`** |
| `help/static/manifest.json` sha256 | `d27bdff6ccf13961d00b86ce43503a76cf9d6ee9a330ed114dd3d2a71cf78faa` | **`3257119d4737d616eb07b4e1d620597e3e416d5be4e8784f48b9b7ba4fa3b93d`** |
| `help/static/en/index.html` bytes / sha256 | 355577 / `3fd74e9cec1f06ca9456a88f7fb9a0274d0103f2c2c32e52ff45775dd146a2a6` | **356095 / `a880778e61179bcf841efd84ac3804ada559ffa8eee202a2221f22b10189ad95`** |
| `help/static/ar/index.html` bytes / sha256 | 441046 / `455fee31d1b17496a9268845e3ef9df73549dbf3f097876a4b281ad83191c4fd` | **441696 / `2194702128dbc92f12e81ca8aa40598ce48f09636d535ad141e36c6c5ee0b040`** |

`help/static/manifest.json` / `help-package.json` bytes stay 2942 / 5386. Bundle counts: 26 articles/locale, 127 sections/locale, 52 localized articles, 52 search documents, 60 errorCodes, 20 flags, 27 screens, 80 actions, 2 static pages, 3 static files. The temp directory is under `os.tmpdir()` and removed; **no generated artifact is committed** (not tracked in this repo).

## 5. Pins / evidence refreshed

| Evidence | Refreshed current pins | History retained |
|---|---|---|
| `v7-help-h08-inventory-validation-2026-12-23.json` | `pinnedInputs.helpSourceSha256` → `fbe11368…`, `helpSourceVersion` → `1.4.1`, `helpReview.version` → `1.4.1`, new `pinRefreshW538`, verdict flags, test records | w507 `pinRefresh`, w522 `pinRefreshFinal` (keeps help source v1.4.0 `b86a0bc1…`), w527 `pinRefreshW527`, w534 `pinRefreshW534` untouched; v3-client `6430b63c…` and the other six input hashes unchanged |
| `v7-help-new-ui-dedicated-content-2026-12-23.json` | current source (version/sha/bytes/semantic), bundle/static/package/artifact digests, Context Quality body word counts (EN 625, AR 617), new `pinRefreshW538` before/after | content counts, search rows (scores unchanged), review/coverage facts unchanged |
| `v7-help-new-ui-dedicated-content-validation-2026-12-23.json` | new `pinRefreshW538` addendum; SW-525-F1 finding state `OPEN` → `FIXED_BY_W538` with resolution pointer | historical w525 subject block (`1.4.0` / `b86a0bc1…`) not rewritten |

`v10-r01-real-source-manifest-2026-12-23.json` was **not** refreshed (R01 main-branch refresh, as in prior slices); its test fails only at the pre-existing main-branch guard (`v10-r01-real-source-manifest.test.js:467`). After merge to `main`, the normal R01 manifest refresh must re-hash the tree and the new help source `fbe11368…` / semantic `607cd49e…`.

## 6. Tests (worktree root, Node v24.15.0)

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` | **20 files · 113 tests · 102 pass · 0 fail · 11 skipped (opt-in) · exit 0** |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 9 pass · 0 fail · 1 opt-in skip · exit 0** |
| Content-validation + H08 validation + triggers + anchors-audit + h03 re-audit | **52 tests · 51 pass · 0 fail · 1 skipped · exit 0** |
| `node --test --test-reporter=spec packages/shall-product/test/*.test.js` | **1463 tests · 1463 pass · 0 fail · 0 skipped · exit 0** |
| Non-help tests referencing the help source (`v10-p010-release-provenance-ui`, `v10-p108-context-quality-ui`, `v10-r01-packaged-release-adapter-validation`, `v64-package`, `v64-windows-package`) | **30 tests · 26 pass · 0 fail · 4 skipped · exit 0** |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — source v1.4.1 `fbe11368…`; structural blockers 0; coverage failures 18; quality 37/36; independent 0/18; benchmark unreviewed; `releaseReady:false` |
| same with `--structural-only` | **exit 0 — STRUCTURAL PASS / NON-RELEASE** |
| Temp build + `--verify` | exit 0 / `ok:true` / `problems:[]` (see §4) |
| `node scripts/secret-scan.mjs` | **passed — 2051 tracked text files, 0 findings (current committed tree)** |
| `git diff --check` | clean |

`v10-r01-real-source-manifest.test.js` runs 6 tests / 5 pass / **1 fail** at `:467` (`main-generated evidence must be checked on that main branch`) — pre-existing on this swarm branch (evidence manifest repo.branch = `main`, current branch is the feature branch); not caused by this slice.

## 7. Findings / status

- **SW-525-F1 (Low, documentation wording) → FIXED by w538** in help source v1.4.1: EN+AR body and both synthetic examples now match the shipped KPI label `Current requirements observed`, value `not observed`, and place the reported count (e.g. `reported 0`) only in the sub-line. No phrase says the KPI stays at zero or shows zero. Tests assert the fixed text, the absence of the stale phrases, and the shipped UI strings.
- No other finding was changed. **Help gate stays RED / unreviewed**: `reviewed:false`, source `baseline-authored-unreviewed`, 18 critical pending / 0 independent, benchmark unreviewed (262), coverage RED, `releaseReady:false`. `SW-487-F2`, `W469-O2`, `W491-O2` etc. are unchanged.

## 8. Limits (honest)

1. This is a documentation wording fix + pin/test/evidence refresh only. **No independent content review was performed or claimed**; help remains unreviewed and the gate RED.
2. No product source (`v3-client.js` `6430b63c…` unchanged, `app.js`), UI, route, hook, trigger or inventory file changed; H08 was not re-run — its 935/898/37 (96.04%, RED), 102 `?` triggers come from the unchanged committed inventory and are re-asserted.
3. Bundle/static digests come from a temp rebuild + `--verify` only; no tracked generated artifact exists to commit. No live browser/WKWebView/screen-reader/mobile/dark/bidi run was performed in this slice.
4. The R01 real-source-manifest evidence was not refreshed (pre-existing main-branch guard failure at `:467`; normal main refresh needed after merge to re-hash the changed tree/help source).
5. Historical pin blocks and docs (w487/w507/w516/w522/w525/w527/w534 snapshots) were not rewritten; only current pins/evidence fields and the SW-525-F1 finding state were refreshed with explicit before/after records.

## 9. Next actions for the lead

- Integrate the scoped commit; after merge to `main`, run the normal R01 source-manifest refresh for the new help-source/tree hashes.
- Keep **Help RED / unreviewed** — this wording fix is not an independent content review and does not change the 18-critical / 0-independent / benchmark-unreviewed / coverage-RED gate or `releaseReady:false`.
