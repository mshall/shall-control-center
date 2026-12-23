# V7.1 P0-10 / G1 — W477 independent validation of the W468 nested-report forgery fix

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS — W454-F1 fix independently confirmed.** A new independent payload matrix over the real `v3-client.js` source (72 rows: 13 accepted, 59 rejected, 0 failures) and an opt-in real-Chromium gate over a real temp runtime + loopback IdP + real signed-in owner/non-owner both pass. No source edits. Two **low residual boundary notes** (W477-O1/O2) are recorded for the owner; they are defense-in-depth observations, not W468 regressions. Not a release qualification.
**Branch:** `swarm/v7-p010-release-ui-nested-forgery-validation` · **Base:** `b93e035b1aee61d46d9322d8727f34b4bb68caad` · **Worktree:** `.worktrees/worker-477-release-forgery-audit`
**Task:** `SW-477/P0-10/H05/R05` · **Timeline tree:** `tree-5b69afa374319480` (no leaf id supplied)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · Chromium 161.0.8219.4 (Playwright `playwright-core`, headless)

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED — Node VM over the real client source + real temp in-memory SQLite `createApp` runtime + loopback test IdP + real headless Chromium. Forgery payloads are emulated Playwright `route.fulfill` responses, explicitly labelled. No real packaged candidate, signature, notarisation, installer, credential, owner data, external network or release GO is involved.

## 1. Verdict

- **W454-F1 is fixed and independently confirmed.** A source-checkout payload whose top level stays `Unknown`/`verified:false` while the nested evaluator report is flipped to `Verified`/`verified:true` with all 8 checks `Verified`/`ok:true` is refused (`kind:'invalid'`, `code:'ui/unexpected-shape'`). In Chromium the forged 200 clears the previous live view and paints only the invalid alert, with 0 badges, 0 check rows, empty KPI text, the read button back to "Check release provenance", and focus still on the read control.
- **The whole consistency matrix is enforced.** check `ok`/`status` mismatch, `report.status` not the worst check status, `verified:true` without `exactCandidateMatch` or `testReceiptVerified`, contradiction-cap violations (both missing and invented caps), and top-level status/verified inconsistency are all rejected (59/59); all 13 consistent baselines are accepted unchanged.
- **Pre-fix sensitivity:** the same matrix was evaluated against the pre-fix validator (`b6d4f358^:apps/local-runtime/src/v3-client.js`). **49 of the 59 expected-reject rows were accepted before the fix and 0 after**; the 10 rows already rejected pre-fix (existing shape/source guards) stayed rejected.
- **No over-rejection / prior UI unaffected.** A pure self-consistent packaged `Verified`/`true` payload is accepted in the browser (10 "Verified" badges) and a real read restores the source `Unknown`/`false` view. The real source route still renders 8 checks (only `database` Verified), 7 remedies, 0 action controls; the read is on demand (0 release requests before the owner's keyboard activation), one exact GET, focus returns. Light/dark contrast, target sizes, accessible names, ARIA refs, heading order, details, and mobile/RTL overflow stay clean.
- **Non-owner:** the real route answers 403 `authz/route-not-wired`; the real signed-in non-owner browser sees no Release section/read control and sends **0** release and **0** V7 requests (including after clicking the owner-only About entry link).
- **Residual boundary notes (low, not fixed, no source change):** W477-O1 `unverified-package` + self-consistent all-Verified payload is accepted by the client shape validator (the real adapter always records `help_packaging_unverified`); W477-O2 check count/id uniqueness is not validated (zero/duplicate-id checks pass). Both require a dishonest same-origin response, the same residual class as any fully self-consistent fabricated payload. See §6.

## 2. Scope — exactly three NEW files, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js` | **NEW** — 7 always-run VM/static tests + 1 opt-in real-Chromium gate. |
| `docs/implementation/workstreams/v7-p010-release-ui-nested-forgery-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v7-p010-release-ui-nested-forgery-validation-2026-12-23.json` | **NEW** — live-run evidence written by the opt-in gate (`ok:true`, matrix rows, pre-fix sensitivity, browser observations, findings, limits). |

No `v3-client.js`, route, adapter, evaluator, app.js, style, w439/w454/w468 test or evidence file is modified. Screenshots were written to the OS temp dir (default `os.tmpdir()/w477-p010-release-nested-forgery-validation`) and are not committed. `git status` after the runs shows only the three new files (up to the commit).

## 3. Method — independent of the W468 fixtures and of the w439/w454 tests

The new file does **not import or call** the w439/w454/w468 tests. Its payloads are built from the evaluator/route contract itself:

- `check.ok === (status === 'Verified')`;
- `report.status` is the severity-max of `report.checks[].status` with the real evaluator rank `Verified 0 < Limited 1 < Unknown 2 < Mismatched 3 < Blocked 4` (cross-checked against `packages/shall-product/src/releaseProvenance.js` STATUS_RANK and against `v7ReleaseWorstStatus` on singles/pairs);
- `report.verified === true` requires `report.status === 'Verified'` **and** `exactCandidateMatch === true` **and** `testReceiptVerified === true`;
- top-level `status`/`verified` are `report.status`/`report.verified`, capped at `Mismatched`/`false` when adapter `contradictions` are non-empty (only when Mismatched is more severe than the report status);
- a `source-checkout` stays `Unknown`/`false` at both the top level and the nested report and can never be `Verified`.

**Node VM matrix (always run).** The real `apps/local-runtime/src/v3-client.js` is sliced and executed in a Node VM with a minimal mock `fetch`/DOM boundary (no browser) and exercises `v7CheckedReleasePayload`, `v7ReleaseViewHtml`, `v7ReleaseSectionHtml`, `loadSettingsV7Release` and `settingsV7Ui` state. 72 rows in 8 groups:

| Group | Rows | Expected |
|---|---:|---|
| `valid-baseline` (source Unknown/false 8 checks; packaged Verified/Limited/Unknown/Mismatched/Blocked; all-Unknown source variant) | 8 | accept |
| `contradiction-cap-valid` (capped Mismatched from Verified/Limited/Unknown; Mismatched-with-contradiction; Blocked-with-contradiction keeps Blocked) | 5 | accept |
| `forged-nested-report` (source top Unknown/false + report Verified/Limited/Mismatched/Blocked; packaged top downgrade) | 10 | reject |
| `check-ok-status` (Unknown/Limited/Mismatched/Blocked ok:true; Verified ok:false; all-Verified checks under an Unknown report) | 8 | reject |
| `report-worst` (report less severe than worst check; report more severe than worst check; source variants) | 9 | reject |
| `verified-evidence` (missing exactCandidateMatch / testReceiptVerified; report.verified true under non-Verified report; top verified true under non-Verified status) | 10 | reject |
| `contradiction-cap` (forged report stays Verified/true; top Mismatched/true; invented cap without contradictions; cap not applied; cap too severe / source cap) | 10 | reject |
| `top-level-verdict` (top upgrade/downgrade vs report; source top Verified/Limited/Blocked/verified-true) | 12 | reject |

The authoritative matrix tally is `total:72 expectedAccept:13 expectedReject:59`, asserted by the test and recorded in evidence.

**State-machine test.** Every one of the 59 rejected rows is loaded through the real `loadSettingsV7Release()` after a valid source view is re-established: it must return false, make exactly one GET (`/api/v1/v7/release/provenance`, no body), clear `ui.release`/`releaseLoadedAt`, set `releaseError.kind='invalid'`/`code:'ui/unexpected-shape'`, paint `data-v7release-error="1"` + `role="alert"` + `data-v7-error-kind="invalid"`, and leave no `data-v7release-view`, no status badge, no check row, no "Checks Verified", no "Evaluator report status", no "Verified by server", no stale `signing_state_unknown` text and no "Captured at". A later real source payload recovers.

**Pre-fix sensitivity.** The same 72 rows are run against `git show b6d4f358^:apps/local-runtime/src/v3-client.js` (parent `25413db8…`) in a second VM harness. Pre-fix: 49/59 expected-reject rows accepted; post-fix: 0/59 accepted. The test asserts the original W454-F1 row and sentinels for each W468 boundary class were accepted pre-fix, that the fix introduces no new rejection of a previously rejected row, and skips gracefully if git history is unavailable.

## 4. Independent live Chromium gate (opt-in)

Command:

```sh
SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1 \
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js
```

**Result: 8 tests · 8 pass · 0 fail · 0 skipped** (~14.1 s). Evidence JSON `ok:true`, Chromium 161.0.8219.4, run `2026-12-23T06:19:57.150Z → 06:20:10.646Z`, tested commit `b93e035b…`.

**Setup:** own temp in-memory SQLite `createApp` (all migrations, fresh temp dataDir, dynamic loopback port), gated loopback test IdP, real owner session and real signed-in second account, own request guard that aborts non-loopback requests. Real node-level oracle: owner GET 200 `cache-control:no-store`, `source-checkout` `Unknown`/`false` at both levels, 8 checks (only `database` Verified/ok:true, 7 Unknown/ok:false), 7 remedies, missing records `installed,available,tested,testReceipt`, missing running fields `build,commit,channel,artifactSha256,packageManifestSha256,effectiveFlags,signing`; non-owner GET 403 `authz/route-not-wired` with no report.

| Live check | Observed |
|---|---|
| Zero requests before owner click | release requests `0` after real sign-in + boot, after Settings open/pinned V7 load, after V7 nav. Idle state: empty panel, button "Check release provenance". |
| First owner read (keyboard Enter on focused `#v3-v7-release-refresh`) | exactly **1** request, `GET http://127.0.0.1:<port>/api/v1/v7/release/provenance`, empty search, no postData, response 200; no V7 write request. |
| Rendered real source payload | `status=Unknown`, `verified=false`, `runtimeKind=source-checkout`; **8** checks matching server ids/status/ok; **7** check remedies + **7** remedy list items with server checkId/code/message; `Checks Verified 1 of 8`; `Remedies — 7`; `Checks — 8`; missing records match; captured/evaluated timestamps equal the browser response; `honesty` "Source checkout … can never be Verified"; caveat present; **0** action controls in the verdict; the section has exactly one button (the read control); focus returns to `#v3-v7-release-refresh`; **1** Verified badge (the database check). |
| Forged fulfilled 200s (6 classes) | **W454-F1 nested report**; **check.ok mismatch** (real payload, first Unknown check ok:true); **report status not worst** (all checks Verified, report Unknown); **verified:true without exactCandidateMatch**; **source top-level Verified/true**; **contradiction-cap violation** (packaged Verified + contradiction, top stays Verified/true). Each: request 200, `view:false`, `rejected:true`, `errorKind:invalid`, role=alert "Unexpected runtime response…", **0 Verified badges / 0 badges / 0 check rows**, empty status/state/checks/report KPI text, button "Check release provenance", focus returns to the read control, stale real check text and "Captured at" gone, "Verified by server" absent. After **every** forged case, a real read (handler removed) restored `Unknown`/`false`, 8 checks, 1 Verified badge. |
| Control: pure packaged Verified/true fulfilled | accepted (no over-rejection): `status=Verified`, `verified=true`, 8 checks all Verified/ok:true, **10** Verified badges (8 checks + top status + report status), "Verified by server". Then a real read restored source `Unknown`/`false` with 1 Verified badge. |
| Release request hygiene | all 15 owner release requests across the flow were exact-path GETs, no query, no postData; no V7 write request. |
| Non-owner | settings V7 body shows owner-only blocked alert; no `[data-v7-section="release"]`, no `[data-v7release-refresh]`; **0** release requests, **0** V7 requests; clicking the owner-only About `[data-v7release-open]` entry leaves it blocked, no heading/section, still 0 requests. |
| Prior a11y / responsive | light contrast **195** text nodes, **0** failures; dark 195 / 0; details open (8 details) 0 failures; targets **9** measured, **0** under 24px, 0 nameless, 0 unresolved aria refs, 0 duplicate ids; headings 4,5,5,5; status badges text ("Unknown", "Verified"); desktop overflow false; RTL desktop overflow false; mobile 390 overflow false, 0 targets <24, 0 contrast failures, 0 nameless. |
| Network/error hygiene | external requests 0, page errors 0, request failures 0; origins only loopback; 2 expected baseline errors: owner 503 `/api/v1/updates/status` (pre-existing temp-runtime Settings read) and non-owner 403 `/api/v1/auth/migration/status` (documented auth gate); console errors are exactly those two "Failed to load resource" entries. The forged responses are 200 by design, so no release 503 appears in this run. |

Screenshots (not committed; recorded by name in evidence): idle, desktop-light, mobile-390, forged-rejected, recovered.

## 5. Commands and results

Run from the worktree root (Node v24.15.0).

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js` | **8 tests · 7 pass · 0 fail · 1 skipped** (opt-in live gate skipped) · ~0.3 s. |
| `SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1 node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js` | **8 tests · 8 pass · 0 fail · 0 skipped** · ~14.1 s · evidence JSON `ok:true`. |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-ui-nested-forgery.test.js apps/local-runtime/test/v10-p010-release-provenance-ui.test.js apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js` | **20 tests · 17 pass · 0 fail · 3 skipped** (w468 4/4, w439 5 runnable + 1 live skipped, w454 1 static pass + 1 live skipped, w477 7 runnable + 1 live skipped) · ~0.6 s. |
| `npm test --workspace @shall/local-runtime` | See §5.1. |
| `npm test` (root, all workspaces) | See §5.2. |
| `npm run secret-scan` | See §5.2. |

### 5.1 Local-runtime package suite

`npm test --workspace @shall/local-runtime` (`node --test test/*.test.js`):
**2410 tests · 2334 pass · 5 fail · 71 skipped · 0 cancelled · exit 1** (~158 s, `/tmp/w477-local-runtime-tests.log`).
All 7 runnable W477 tests passed inside this run (the opt-in live gate stayed skipped as designed).

The 5 failures do not touch the changed files (this slice only adds a test, doc and evidence JSON):

- `v10-r01-real-source-manifest` — branch guard requires `main`; this is the feature branch (`swarm/v7-p010-release-ui-nested-forgery-validation`), the same known feature-branch guard w468 reported.
- `v63-runtime-profile` ("duplicate start must not spawn another local-runtime process") — **passed 3/3 when re-run in isolation**; flaky under the parallel package run.
- `v7-p108-project-health-route-wired-validation` — 3 tests that *assert the still-open W458 findings* F1/F2, F3 and F4 (they fail by design while those findings remain open; documented in `docs/implementation/workstreams/v71-p108-project-health-route-wired-validation.md` as "will fail when fixed, requiring an evidence refresh"). This test file was added after w468's base; the 3 failures reproduce in isolation (`13 pass / 3 fail`) with no W477 file involved.

No failure names or exercises `v3-client.js`, the release provenance validator, or the W477 test file.

### 5.2 Full workspace suite and secret scan

`npm test` from the worktree root: **26 workspace summaries · 4533 tests · 4456 pass · 4 fail · 73 skipped · 0 cancelled · exit 1** (`/tmp/w477-npm-test.log`). The only failing workspace is `@shall/local-runtime`; its 4 failures are the same unrelated baseline ones listed in §5.1: the feature-branch `v10-r01` main-only guard and the 3 `v7-p108-project-health-route-wired-validation` tests that assert the still-open W458 findings F1/F2, F3, F4. The `v63-runtime-profile` flake from the package run **passed in the full run** (confirming it is load-related). The new W477 test file passed inside the full run (its live gate stayed skipped as designed). No failure references the W468 fix, `v3-client.js` or the new files.

The full suite touched one tracked timestamp-churn file (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`); it was restored with `git checkout --` so the commit contains only the three scoped new files.

`npm run secret-scan`: **passed: 1927 tracked text files, 0 findings (current tree only), exit 0** after the new files were staged (the same three files only; re-run after staging includes the new test/doc/evidence).

## 6. Residual boundary observations (low, open note — not W468 regressions; not fixed)

Both are client-side **shape** validation limits of the same defense-in-depth family. They require a dishonest same-origin response and do not change the honest source verdict:

- **W477-O1 — `unverified-package` + self-consistent `Verified`/`true` is accepted.** The real adapter always records `help_packaging_unverified` (a contradiction) for `runtimeKind:'unverified-package'`, which would cap the effective verdict at `Mismatched`/`false`; the client validator has no runtimeKind-implied contradiction rule and accepts a hand-crafted payload with `contradictions:[]`, all checks Verified, `exactCandidateMatch:true`, `testReceiptVerified:true`, top-level and report `Verified`/`true`. The real route cannot emit it.
- **W477-O2 — check count / check id uniqueness is not validated.** The pure evaluator emits 8 checks (9 with a `dockPin` check) with unique ids; `v7CheckedReleasePayload` requires only an array. A packaged `Verified`/`true` payload with zero checks, 7 checks, 9 checks or duplicated ids passes and renders (e.g. "Checks Verified 0 of 0" with "Verified by server"). A fully self-consistent fabricated payload (e.g. a packaged all-Verified 8-check payload) is likewise indistinguishable from an honest one at this client boundary; the validator is consistency defense-in-depth, not payload authentication.

Neither is a regression from W468 and neither affects the honest source-checkout result (`Unknown`/`verified:false`). Recorded for the owner/Lead; no source edit was made by this validation slice. The always-run test carries a documentation-only assertion pinning the current accepted behaviour and a diagnostic, so a future fix will update the doc/evidence intentionally.

## 7. Limits / not claimed

- **Defense in depth only.** No server route/adapter/evaluator change and no server-side forgery detection is claimed. The client validator is a consistency check, not payload authentication.
- **Live proof uses emulated responses for the forgeries and for the packaged Verified control.** They are Playwright `route.fulfill` responses explicitly labelled in evidence. The owner/non-owner identities, source-checkout payload, route auth (200/403) and IdP are real loopback runtime. No real packaged candidate, signature, receipt, installer or release GO exists in this audit.
- **Chrome gate only.** Headless Chromium; no physical device, native WKWebView, screen-reader certification or Arabic translation audit. RTL is a layout-direction check.
- **Contrast is a computed-colour audit** over alpha-composited ancestor backgrounds for visible direct text in the Release section (closed `<details>` excluded); no screenshot pixel audit.
- **Pre-fix source comes from local git history** (`b6d4f358^`); the pre-fix sensitivity test skips gracefully if history is unavailable.
- **W477-O1/O2 remain open low notes**; not fixed here.
- **Baseline failures remain** in unrelated suites; see §5.1/§5.2.
- **Not a release qualification.** G1's packaged candidate/signature/receipt/real release verification remains outside this slice.
