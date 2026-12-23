# V7.1 H01–H08 — SW-516 dedicated EN+AR Help content for Release Provenance, Context Quality and Project Health

> **Status:** **BUILT · FIXTURE_TESTED (static + VM tests) — dedicated EN+AR Help content added for the three new UIs; help source v1.4.0 rebuilt/validated as a bundle + static site in temp; focused help 97 tests (86 pass / 11 opt-in skipped / 0 fail), shall-product 1463/1463. Help stays `reviewed:false`, 18 critical pending / 0 independent, benchmark unreviewed, coverage gate RED, releaseReady false. No self-review, no release-ready claim.**
>
> **Task:** SW-516 / H01–H08 / **SW-487-F1** (content slice only)
> **Branch:** `swarm/v7-help-new-ui-dedicated-content` · **Worktree:** `.worktrees/worker-516-help-content` · **Base:** `139107d5c5914a062ddc7c894fad35c39a73b165`
> **Timeline:** tree `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json`

## 1. Scope (17 modified + 2 new files)

| File | Change |
|---|---|
| `docs/help/shall-help.v1.json` | **v1.3.0 → v1.4.0**. Added 3 dedicated articles (6 sections each EN + AR = 18 sections per locale), EN+AR search aliases, 2 synthetic examples per article. `reviewed:false`, `sourceStatus` unchanged, `verifiedAt`/`verifiedBaseline` null for all. Review queue appends the 3 ids (`pendingArticles` 23→26, `pendingCounts.articles` 26); critical stays 18. Explicitly says the new content is unreviewed. |
| Help tests (13 files under `apps/local-runtime/test/`) | Count/version pins and **live** assertions updated from the pre-content snapshot: article counts 23→26, sections 109/109→127/127 (218→254), examples 46→52, `pendingReviewArticles` 23→26, search docs/localized 46→52, help API path inventory 15→18. The w487 and w500 audit tests now assert the **new content + search top hits** instead of absence, and continue to assert `reviewed:false` / 18 critical / 0 independent / benchmark unreviewed / gate RED. The w321 h03 and w500 historical evidence snapshots are **frozen** (their old v1.3.0 hash 18287b96…) and not rewritten. |
| Package help tests (3 files under `packages/shall-product/test/`) | Article/section/example count pins updated (26 / 127 / 52); `REQUIRED_ARTICLE_IDS` adds the 3 new ids. |
| `docs/implementation/workstreams/v7-help-new-ui-dedicated-content.md` | **NEW** — this handoff. |
| `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json` | **NEW** — machine-readable content / digest / search / test / gate evidence. |

**Not edited:** `apps/local-runtime/src/v3-client.js`, `apps/local-runtime/src/app.js`, any route/service/product source, any package build script, help runtime/static renderer/bundle logic, H08 inventory evidence, the w487 audit evidence or the w500 validation evidence, any manifest/migration, any other doc.

## 2. The 3 new Help articles (EN + AR)

| id / slug | Category | Anchors (6 per locale) | EN title |
|---|---|---|---|
| `release-provenance` | `safety` | `what`, `read`, `statuses`, `checks`, `remedies`, `limits` | Release Provenance: read the server verdict and never call a source checkout Verified |
| `context-quality` | `data-and-recovery` | `what`, `read`, `report`, `current-requirements`, `corrections`, `limits` | Context Quality: read persisted state, never auto-apply a correction |
| `project-health` | `queue-and-goals` | `what`, `read`, `report`, `dimensions`, `actions`, `limits` | Project Health: read the server report for one project — Unknown is not healthy |

Each article is `criticalSafety:false`, `sourceStatus:'baseline-authored-unreviewed'`, `verifiedAt:null`, `verifiedBaseline:null`, `labels:['available']`, has EN+AR sections with identical anchors/order, EN+AR aliases, and one synthetic EN + one synthetic AR example. All new content is content-only: no new screen/action inventory row, no new error code or flag, no external URL (0 `http(s)://` anywhere in the help source).

**Required truth points covered in both locales:**

- **Release Provenance** — owner-only, read-only report in Settings → V7 Controls → Release Provenance (also the About "This build" owner-only entry). Exactly one bare on-demand `GET /api/v1/v7/release/provenance` per owner click (not part of V7 load / 15-second poll; no query/body), fail-closed loading/error, owner block for non-owners. Authoritative statuses Verified / Limited / Unknown / Mismatched / Blocked. **A source checkout is `runtimeKind: source-checkout`, status Unknown, `verified:false` and can never be Verified**; no evidence never becomes a pass. Checks + missing evidence + remedies list are text only (no sign/install/approve/apply control). Limits: evaluator only — no writes, network, codesign/notarytool/Gatekeeper calls, no app/DMG hashing, injected clock, content-free output; unit/fixture green is not release qualification.
- **Context Quality** — owner-only, read-only report of **persisted** ContextManager state in Settings → V7 Controls → Context Quality; one bare on-demand `GET /api/v1/v7/context/quality` (no query/body/input), fail-closed clearing, owner block. Report fields, issue counts, provenance, limitations; token estimates are approximations and 0 can mean unknown. **`currentRequirements` is not observed** (the "current prompt requirements observed" KPI is 0 because it is not observed), route-supplied requirements/retrieval/coverage are ignored, requirement-override contradictions not assessed. **Owner correction suggestions and correction-route hints are text only — `requiresOwnerAction:true`, `autoApply:false`, `applied:false`; never auto-applied/no link/button/form/fetch**; owner must explicitly call the existing context API. Unkeyed SHA-256 digest is integrity only, not signature; one point-in-time load without snapshot lock.
- **Project Health** — owner-only, read-only **Project picker** from the already-loaded owner project list (current project preselected when listed, no free-text id) then on-demand bare `GET /api/v1/v7/projects/<encoded listed id>/health` (no query/body/clock/workspace), fail-closed per read, picker change clears the report, owner block; project-read route authorization noted. Report contents + all **8 dimensions** (ci, checks, risks, delivery, dependencies, ownership, coverage, security). **Unknown dimensions are expected and never healthy**: CI, dependency inventory, coverage, security posture are not persisted and stay unknown; prompt-run outcomes are not CI. **Next actions are descriptors only; no repairs** — no apply/approve/schedule/execute/repair control; limits (no snapshot lock, unknown trend absent prior snapshot, SELECT-only, content-free, digest not a signature).
- **Search** — exact local terms are in titles/headings/aliases and are also present in AR: `provenance`, `release provenance`, `context quality`, `project health`, `جودة السياق`, `صحة المشروع`, `مصدر الإصدار`.

## 3. Content stats and real local search results

| Measure | Before | After (v1.4.0) |
|---|---:|---:|
| Articles | 23 | **26** |
| criticalSafety articles (all `verifiedAt:null`) | 18 | **18** (unchanged) |
| EN sections / AR sections | 109 / 109 | **127 / 127** |
| Examples | 46 | **52** |
| localizedArticles / searchDocuments | 46 / 46 | **52 / 52** |
| `pendingArticles` / `pendingCriticalArticles` | 23 / 18 | **26 / 18** |
| errorCodes / flags / interactiveEntries | 60 / 20 / 45 | **60 / 20 / 45** (unchanged) |
| screens / actions (help inventory) | 27 / 80 | **27 / 80** (unchanged) |
| benchmark queries | 262 | **262** (unchanged; unreviewed) |
| help source bytes / sha256 | 406425 / `18287b96…` | **454661 / `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a`** |
| semantic helpSourceHash | — | **`e57a242492b507371214592133330e74a9d675867b61c8deaebf8a880ce2b370`** |

Search through the real `packages/shall-product/src/helpCenter.js` helpers (`buildHelpIndex` / `searchHelp`, locale = en/ar, default index):

| Locale | Query | total | Top result |
|---|---|---:|---|
| en | `provenance` | 3 | `release-provenance#what` (233.71) |
| en | `release provenance` | 7 | `release-provenance#what` (345.52) |
| en | `context quality` | 10 | `context-quality#what` (370.94) |
| en | `project health` | 14 | `project-health#what` (312.79) |
| ar | `جودة السياق` | 4 | `context-quality#what` (223.19) |
| ar | `صحة المشروع` | 16 | `project-health#what` (199.50) |
| ar | `مصدر الإصدار` | 21 | `release-provenance#statuses` (185.47) |

No existing benchmark top-1/top-3 was displaced: the unchanged 262-query fixture is still **262/262 top-1**, **262/262 top-3**, **30/30 critical top-1**. The benchmark remains `reviewed:false` (no new queries added; this slice did not add or review the fixture benchmark).

## 4. Version, digests, bundle/static build

- Source version bumped **1.3.0 → 1.4.0**; `updatedAt` stays 2026-12-23; `reviewNote` appends the v7.1 dedicated content note (unreviewed).
- `node scripts/build-help-bundle.mjs --output /tmp/w516-help-payload --now 2026-12-23T00:00:00Z` → exit 0; `--verify` → `{ok:true, problems:[]}` (temp output, **not committed**; no tracked generated bundle/static file exists in this repo).
- Bundle: `shall.help.bundle.v1` v1.0.0, **1,720,015 B**, sha256 `bfaf9076ca7b290b81cb444a1f17c11ae2903c9d0e885900c1dec2aa3e230dde`, exportDigest `7a018fc4a2016fcd33990d2d60bd786834841800109ad751d1ce446f41e4bc7e`.
- Static manifest: sha256 `d27bdff6ccf13961d00b86ce43503a76cf9d6ee9a330ed114dd3d2a71cf78faa`; `en/index.html` 355577 B sha `3fd74e9cec1f06ca9456a88f7fb9a0274d0103f2c2c32e52ff45775dd146a2a6`, `ar/index.html` 441046 B sha `455fee31d1b17496a9268845e3ef9df73549dbf3f097876a4b281ad83191c4fd`.
- Bundle validation: `ok:true`, failures 0, warnings 20 (`source-unreviewed`×1, `critical-unreviewed`×18, `benchmark-unreviewed`×1); `criticalUnreviewed:18`, `coverageOk:false`, `reviewReady:false`, `releaseReady:false`, `reviewed:false`, `selfCertified:false`.
- Package metadata (`help/help-package.json`) 5386 B sha `bb006ca270b4ea550b9e6f47e43961c3e86c3f372f841e84acb526a62614bd21`; counts `articlesPerLocale {en:26, ar:26}`, `sectionsPerLocale {en:127, ar:127}`, articleCount 26, localizedArticles 52, searchDocuments 52, screens 27, actions 80, staticPages 2, staticFiles 3.
- Help tests updated so their real assertions match v1.4.0: `helpSourceHash`, export digest, `sourceSha256`, metadata counts etc. are computed by the tests from the real source; no digest was faked. Pinned literals were updated only where they reflected current counts.
- **Historical evidence snapshots are not rewritten:** w321 h03 evidence still says v1.3.0 / 23 articles / 109+109 sections / sha `18287b96…`; w500 VALIDATION pinned `helpSourceSha256` remained `18287b96…` and its `newUiHelpContent` absence fields remained its historical snapshot **at w516 time**. **Superseded by SW-522 (final pin refresh):** the validation evidence now re-pins `helpSourceSha256` to v1.4.0 `b86a0bc1…` and flips `newUiHelpContent` to the positive 3-article state; the w500/w507 historical values stay in `pinRefreshFinal.historicalPins`. The tests assert history vs live separately (same pattern as SW-507 v3-client divergence). The w321 h03 evidence and the w487 audit's F1 OPEN gap snapshot stay history; see `v7-help-h08-validation-pins-final.md`.

## 5. Review state and gate (unchanged RED — no self-review)

| Field | Value |
|---|---|
| `reviewed` / `sourceStatus` | **false** / `baseline-authored-unreviewed` |
| articles / criticalSafety | 26 / **18** |
| critical verified / any `verifiedAt` | **0 / 0** (all null; `verifiedBaseline` null) |
| independent critical review | **0/18** |
| reviewQueue | `pending-independent-review`, pendingArticles 26, pendingCriticalArticles 18 |
| benchmark | `reviewed:false`, reviewedBy/At null, 262 queries |
| `checkHelpCoverage` | `ok:false`, **18 failures** = `missing-critical-verification` (screens 27/27, actions 80/80) |
| `auditHelpQuality` | 37 findings / 36 critical findings; same byCode set (18 + 18 + 1); independentReview **0/18** |
| coverage gate strict | **exit 1 / RED**; structural blockers **0** |
| structural-only | exit 0 / STRUCTURAL PASS / explicitly **NON-RELEASE** |
| releaseReady | **false** |

No `verifiedAt` was written, no article marked reviewed, no benchmark reviewed, no release-ready claim, no self-review. `SW-487-F1` is **ADDRESSED by this content slice only** (dedicated articles + search); independent content review is still required. **SW-487-F2 remains OPEN**: the new controls are still `data-help-id`-only with no `?` trigger / no `aria-describedby`→help (that needs v3-client.js, owned by parallel w515 and explicitly out of this slice). `SW-500-F1` remains fixed.

## 6. Tests (commands run from the worktree root)

| Run | Result |
|---|---|
| 18-file focused help suite: `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` | **97 tests · 86 pass · 0 fail · 11 skipped (opt-in)** · exit 0 |
| 35-file wider help-related suite (help + h0* + release/context/project-health UI + files referencing shall-help) | **190 tests · 168 pass · 1 fail · 21 skipped** · exit 1 — the 1 failure is the pre-existing `v10-r01-real-source-manifest.test.js:467` main-branch guard (“main-generated evidence must be checked on that main branch”) on this swarm branch. Excluding that file: **184 tests · 163 pass · 0 fail · 21 skipped · exit 0** |
| All `packages/shall-product/test/*.test.js` | **1463 tests · 1463 pass · 0 fail · 0 skipped** · exit 0 |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — gate output in evidence; structural blockers **0**; 18 critical pending; 0/18 independent; benchmark reviewed=false |
| same with `--structural-only` | **exit 0 (STRUCTURAL PASS / NON-RELEASE)** |
| `node scripts/build-help-bundle.mjs --output /tmp/w516-help-payload --now 2026-12-23T00:00:00Z` + `--verify /tmp/w516-help-payload` | exit 0, `ok:true`, problems `[]`, validation ok, failures 0, warnings 20 |
| `node scripts/secret-scan.mjs` | **passed — 2005 tracked text files, 0 findings (current tree only)** |
| `git diff --check` | clean |

Opt-in live Chromium/packaging tests were not run (skipped) in this slice; no new browser rerun/claim. The new `h08` inventory evidence was not regenerated: no UI/client file changed, counts stay **931 / 893 / 38 / 95.92% / RED, 98 `?` triggers**.

## 7. Limits / honest notes

1. No independent review: all 26 articles (18 critical) remain baseline-authored and unreviewed; benchmark unreviewed; coverage gate RED; releaseReady false.
2. Content + pins/tests/evidence only. No v3-client/app.js/product source edit; no contextual `?` trigger, no aria-describedby→help, no new UI/hook (SW-487-F2 open); no search/route behavior change.
3. The generated bundle/static payload exists only in temp output and was verified; no generated artifact is committed because this repo has no tracked help bundle/static path.
4. The w321 h03 and w500 validation evidence JSON are historical snapshots and were not rewritten; tests freeze their v1.3.0 hash/counts and assert live v1.4.0 separately. The archived w487 audit still records F1 OPEN at its base.
5. `v10-r01-real-source-manifest.test.js` fails by its pre-existing non-main branch guard. After merge into main, the R01 real-source manifest evidence (it pins the old help source hash `18287b96…`) will need the normal R01 main refresh; this slice does not own R01 evidence.
6. Search verification is pure in-process `buildHelpIndex`/`searchHelp` (en/ar) over the real source; no live Help Center browser search/render was re-run. No screen-reader/WKWebView/mobile/dark/Arabic bidi UI audit claimed.
7. No new benchmark queries; 262-query fixture unchanged/unreviewed, top-1/top-3 still 100%.

## 8. Next actions for the lead

- Integrate this help content slice; then run the normal main R01 source-manifest refresh (help source hash changed).
- Keep **SW-487-F1** as content-addressed but still pending independent content review; keep **SW-487-F2** open for the separate v3-client accessibility/reachability slice.
- Re-run the H08 inventory after any v3-client hook change; keep counts 931/893/38 and the help gate RED / unreviewed until independent review.
