# V10 H01/H05 — Real-browser validation of the offline static help export

**Status:** **VERIFIED_TEST — opt-in real Chromium validation of the pure static export. NOT wired, NOT packaged, NOT H01/H05 complete.**
**Branch:** `swarm/v10-h01-h05-help-static-browser-validation` · **Base:** `af6ecc7e3130ea4f5ed47f3e6ba0fe1462c81c76`
**Worktree:** `.worktrees/worker-334-help-static-browser` · **Task:** SW-334 / H01 / H05 · **Tree:** `tree-5b69afa374319480`
**Tested implementation commit:** `72e36b0865fc30b0e329a8a339479a4980e25682` (test file only; evidence and this handoff are the following commit)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64 · playwright-core 1.66.1 · Chrome for Testing 161.0.8219.4
**Evidence label:** VERIFIED_TEST for the standalone static export in headless Chromium. Source behaviour, packaging and H01/H05 delivery remain **UNVERIFIED**.

## 1. Scope — seven NEW files only

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h01-help-static-browser.test.js` | **NEW** — opt-in real headless Chromium validation; default `node --test` skips it |
| `docs/implementation/workstreams/v10-h01-help-static-browser.md` | **NEW** — this handoff |
| `reports/evidence/v10-h01-help-static-browser-2026-12-23.json` | **NEW** — 126-check machine evidence, hashes, query results, probes, limits |
| `reports/evidence/v10-h01-help-static-browser-en-desktop.png` | **NEW** — 1440×900 English desktop viewport screenshot |
| `reports/evidence/v10-h01-help-static-browser-ar-desktop.png` | **NEW** — 1440×900 Arabic RTL desktop viewport screenshot |
| `reports/evidence/v10-h01-help-static-browser-en-mobile.png` | **NEW** — 780×1688 PNG (390×844 CSS, DPR 2) English mobile |
| `reports/evidence/v10-h01-help-static-browser-ar-mobile.png` | **NEW** — 780×1688 PNG (390×844 CSS, DPR 2) Arabic mobile |

**No existing file was modified.** No renderer, help source, runtime route, product UI, package, config or lockfile change. The test reads the merged `docs/help/shall-help.v1.json` (v1.2.0), writes only OS-temp files plus the evidence/screenshots above, and never merges, pushes or changes the main checkout.

## 2. Command and default gate

```bash
SHALL_V10_HELP_STATIC_BROWSER=1 \
node --test --test-reporter=spec apps/local-runtime/test/v10-h01-help-static-browser.test.js
```

- Opt-in result: **tests 1, pass 1, fail 0**; evidence reports **126/126 checks passed**.
- Default (`node --test` with no env): **tests 1, skipped 1** — the opt-in gate is `SHALL_V10_HELP_STATIC_BROWSER=1`.
- No env is needed when root `playwright-core` 1.66.1 and its Chromium 1260 cache are installed. Overrides:
  - `SHALL_PLAYWRIGHT_CORE_PATH=<module dir>` (same convention as the v10-h08 inventory test)
  - `SHALL_V10_HELP_STATIC_BROWSER_EVIDENCE=<path>` (default: the evidence JSON above)
  - `SHALL_V10_HELP_STATIC_BROWSER_SCREENSHOT_DIR=<dir>` (default: the evidence file's directory)
  - `SHALL_V10_HELP_STATIC_BROWSER_COMMIT=<sha>` (recorded as the tested commit)
- The test writes/overwrites its evidence JSON and four screenshots at the end of every live run, including a failing run (`result:"fail"`, failed check names, error message).

## 3. What the test actually does

1. **Pure export** — imports `renderHelpStaticSite`, `verifyHelpStaticExport` and `escapeHtml` from
   `packages/shall-product/src/helpStaticRenderer.js` (the merged renderer; unchanged) and reads the
   merged source `docs/help/shall-help.v1.json` (schema `shall.help.source.v1`, version `1.2.0`,
   source SHA-256 `9445b0b4f1947d8321d7e1945afa9c69970f8fcb840393a6e45cdac613b0a27a`).
2. **Determinism** — renders twice and compares every file byte/hash and the manifest.
3. **Export facts** — 3 files: `ar/index.html` 382,909 B, `en/index.html` 310,883 B,
   `manifest.json` 2,942 B; 2 pages / 2 locales; 23 articles per locale; 46 search documents;
   60 error codes; 20 flags; 23 synthetic examples and 45 contextual entries per locale (source extras).
4. **Integrity** — `verifyHelpStaticExport(exportResult)` is `ok:true`, `valid:true`, 0 failures,
   all 13 validation groups true; a repeat verification is also `ok:true`. The manifest preserves the
   20 pre-existing bundle review warnings (the help source is `baseline-authored-unreviewed`; not marked reviewed).
5. **Tamper negative controls** on `structuredClone` copies (the live export is not mutated):
   - changed HTML title bytes without touching the descriptor → verification `ok:false` with
     `file-hash-mismatch`, `file-size-mismatch`, `manifest-entry-mismatch` (group `hash`);
   - changed the HTML and recomputed the file descriptor's own `sha256`/`bytes` but left the manifest stale
     → verification `ok:false` with `manifest-entry-mismatch` (group `hash`).
   - Live export verification still passes after both controls. Hash integrity is not authenticity.
6. **Temp files + loopback-only server** — writes exactly the three export files under
   `<os tmpdir>/shall-help-static-browser-*/`, checks on-disk bytes/hashes, then starts a Node
   `http.createServer` bound to `127.0.0.1` on an ephemeral port. The handler accepts only GET/HEAD for the
   three allow-listed export names and reads only those files from that temp dir; everything else is 404/405.
   A Node-side probe fetches the exported `manifest.json` (200, hash matches) and `/not-an-exported-file.txt` (404).
7. **Real headless Chromium** via `playwright-core` 1.66.1 (`chromium.launch({headless:true})`) with a context
   route on `**/*`: any non-`http://127.0.0.1:<port>` request is recorded and aborted, any non-allow-listed local
   path is recorded and aborted, and only allow-listed export paths are continued. No browser request carried a
   query string. A separate blocker-control context deliberately navigates to `https://example.invalid/...`
   and confirms the same mechanism aborts/records it (`ERR_BLOCKED_BY_CLIENT`); that control is not page traffic.
8. **DOM checks** for English and Arabic, the real relative locale-switch link (en → ar), TOC click navigation,
   `slug#section` deep links for `backup-restore#restore` and `emergency-stop#what`, contextual `?` link click,
   text-input search for the named benchmark queries, clear/Escape, skip-link keyboard focus and Enter,
   reduced-motion emulation, mobile 390×844, offline `file://` loads, CSP probe, and rendered-DOM XSS probe.

## 4. Evidence summary (actual run)

| Area | Observed |
|---|---|
| Source / renderer | v1.2.0, source SHA-256 above; renderer SHA-256 recorded in evidence; no source edit |
| Export | 3 files; manifest counts `{files:2, pages:2, locales:2, articlesPerLocale:{ar:23,en:23}, searchDocuments:46, errorCodes:60, flags:20}` |
| Integrity | `verifyHelpStaticExport` ok, 0 failures, 0 failed groups, 20 warnings, repeated verification ok |
| Negative controls | both deliberate HTML modifications fail verification (`ok:false`, hash group); live export unchanged |
| HTTP server | loopback `127.0.0.1:<ephemeral>`; 9 browser requests (en/ar pages), all 200; browser request paths only `en/index.html` and `ar/index.html`; unknown path 404 |
| Non-local requests | **0** page attempts, **0** blocked page requests, **0** disallowed local paths; blocker control did abort+record its deliberate `example.invalid` attempt |
| Console | normal errors **0**, page errors **0**, warnings 0, dialogs 0; CSP probe's one expected blocked-script console error is recorded separately in `probeConsoleErrors` |
| CSP (normal) | **0** `securitypolicyviolation` events across desktop/mobile/offline normal interaction |
| CSP meta | exact strict policy, hash-only script/style, `default-src 'none'`, `connect-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `object-src 'none'`; DOM script/style SHA-256 hashes match the meta |
| CSP probe | after normal checks, an un-hashed inline `<script>` did not execute; violation `{effectiveDirective:"script-src-elem", disposition:"enforce", blockedURI:"inline"}`; one expected console error in the separate probe bucket |
| Languages | en `lang=en dir=ltr body direction=ltr`; ar `lang=ar dir=rtl body/toc direction=rtl`; one h1, title = h1; Arabic h1/title differ from English; locale switch link carries `lang`/`dir`/`hreflang`/`aria-current` and navigates en → ar |
| TOC / anchors | 23 TOC links = 23 articles, all unique, every `#…` link resolves; en click → `#backup-restore`, ar click → `#emergency-stop`, target scrolled to top (~32–36 px after smooth scroll); deep links `#backup-restore#restore` / `#emergency-stop#what` resolve `:target`, carry matching `data-help-deep-link`, and scroll |
| Read-only contextual help | 45 links in both locales; all `data-help-readonly="true"`, `data-help-no-action="true"`, fragment-only and resolve; 0 buttons/role=button inside; English click only changed the hash (still `/en/index.html`), marker intact, 0 submit events |
| Search form surface | only 2 buttons, both inside `#help-search-form`; one `role=search` form without `action`; 0 `role=button`, 0 product `data-action` attributes; input `type=search`, real label, `aria-describedby` resolves, status `role=status aria-live=polite` |
| Search safety | typing fired no navigation/network; Enter (`submit`) events all `defaultPrevented=true` with formId `help-search-form`; URL/marker/`performance` navigation entry count=1 unchanged; no cookies/localStorage/sessionStorage; result links are fragment-only and resolve; clear button empties results/status and focuses input; Escape empties input/results and keeps focus |
| Keyboard | first Tab lands on `.skip-link` with `:focus-visible`, 3px solid outline; Enter → hash `#main` and `document.activeElement` is MAIN |
| Reduced motion | baseline `prefers-reduced-motion: reduce` false + `scroll-behavior: smooth`; emulated reduce → matches true, computed `scroll-behavior: auto`, CSS rule present |
| Mobile 390×844 (DPR 2) | both locales: `innerWidth=390`, `clientWidth=390`, `documentElement.scrollWidth=390`, `body.scrollWidth=390`, 0 out-of-viewport body elements; narrow media matches, `.index-table` display block, thead absolute, row border radius 10px, 60 rows; style rules 71; screenshot PNG 780×1688 |
| Offline (`offline:true`, file://) | en + ar exported HTML load from the same temp dir with `navigator.onLine=false`; 23 articles/style rules 71/CSP intact; en `restore backup` → `#backup-restore#create`, ar `ازاي أوقف الوكيل؟` → `#emergency-stop#what`; 0 external attempts; only the two exported file URLs requested |
| XSS | `escapeHtml` escapes `<img … onerror>`, quotes, `</script>`; a synthetic copy of the source with hostile title/heading/body/alias renders through the real renderer/validation, and Chromium shows it as literal text (h2 + section text match the payload, 0 img/svg/iframe/object/embed, 0 article scripts, 2 total scripts = 1 JSON + 1 hashed executable, `window.__xssExecuted` undefined, CSP violations 0) |
| Screenshots | 4 viewport PNGs at scrollY 0: en/ar desktop 1440×900, en/ar mobile 780×1688; PNG signature `89504e470d0a1a0a`; paths/hashes in evidence |

### Named-query search results (text input → live results list; 5/5 first result matches)

| Locale | Query | Expected article | First result | Results |
|---|---|---|---|---:|
| en | `restore backup` | `backup-restore` | `#backup-restore#create` | 2 |
| en | `revoke device` | `remote-device-loss` | `#remote-device-loss#pairing` | 4 |
| ar | `ازاي أوقف الوكيل؟` | `emergency-stop` | `#emergency-stop#what` | 1 |
| ar | `restore backup` | `backup-restore` | `#backup-restore#create` | 1 |
| ar | `revoke device` | `remote-device-loss` | `#remote-device-loss#lost-device` | 1 |

These five cases are selected from the source `benchmark.queries` for the three named query strings: the
Arabic stop-agent query exists in the ar benchmark only, while `restore backup` and `revoke device` exist
in **both** locales. Search quality beyond these named cases and latency are out of scope.

## 5. Test runs on this branch

| Command | Result |
|---|---|
| `SHALL_V10_HELP_STATIC_BROWSER=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h01-help-static-browser.test.js` | **pass 1 / fail 0** (126 evidence checks) |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-h01-help-static-browser.test.js` (no env) | **skipped 1** (opt-in gate) |
| `npm test --workspace @shall/shall-product` | **1288 pass / 0 fail / 0 skipped** |
| `npm test` (all workspaces) | **3345 tests: 3294 pass, 1 fail, 50 skipped** — all workspaces ran; the one failure is pre-existing on base, see below |
| `npm run secret-scan` | **passed: 1534 tracked text files, 0 findings** before the new evidence was staged; rerun after staging is in the final worker report |

**Pre-existing full-suite failure (not caused by this branch).** The single failing test is
`apps/local-runtime/test/v10-h03-help-reaudit.test.js:440` — “F-002 re-audit: help search is described as
an unwired offline core…”. Its line 442 asserts that `helpCenter|helpUiController|contextualHelp` does not
occur anywhere in `apps/local-runtime/src/**`; the merged base `af6ecc7` already contains the comment
“cached in-memory helpCenter index” in `apps/local-runtime/src/app.js:121` (introduced by the H01/H06/H08
help runtime merge), so the check is stale. It reproduces standalone with
`node --test --test-name-pattern="F-002 re-audit" apps/local-runtime/test/v10-h03-help-reaudit.test.js`
and the branch diff from base for source is empty (`git diff af6ecc7..HEAD --name-status` at the tested
commit lists only the new test file). This validation was not allowed to edit source tests, so the
failure is reported, not fixed or waived.

The full-suite run modified the pre-existing tracked evidence file
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamps/digests; the same known side effect
documented by the renderer worker); it was restored with `git restore --` before the final scoped commit.
This test itself writes only the new evidence/screenshot files above.

## 6. Limits — not claimed

- **Static export only; not wired/packaged.** No runtime route, product Help Center, menu, `?` trigger,
  installer, clean-install/offline package proof or H01/H05 completion. The renderer remains pure and the
  help source/version is unchanged.
- **One browser engine, one host.** Headless Chromium (Chrome for Testing 161.0.8219.4) on macOS arm64;
  no Firefox, WebKit/Safari, physical mobile device, screen reader/voice control, 200% zoom matrix or
  high-contrast/forced-colors test. Dark-scheme and print CSS were not screenshot-audited.
- **Offline is emulated.** `offline: true` sets `navigator.onLine=false`; the offline load uses the same
  temp-export `file://` pages, because an emulated offline network also blocks loopback HTTP. Online flow
  used the temp loopback HTTP server; all non-local attempts were routed/blocked and recorded.
- **CSP is a meta policy, not an HTTP header.** Enforcement was probed with one deliberately un-hashed inline
  script after all normal checks; that probe produced the only console error, stored separately. No live
  `connect-src`/`form-action` exploit battery beyond the submit-prevention and zero-request observations.
- **Read-only evidence is observational.** No product backend exists in the static page; the test proves no
  URL change/reload, no requests, dialogs, storage or product action controls, and that submit events were
  prevented. It cannot prove absence of every possible side effect in some future host wrapper.
- **Hash integrity is not authenticity/signature.** Deliberate tampering after recomputing all hashes would
  need a signer; the manifest only detects accidental/naive inconsistency.
- **XSS probe uses a synthetic source copy**, not hostile content in the merged help source (which does not
  contain it). It exercises the renderer escaping boundary in a real DOM; it is not a full browser exploit suite.
- **Named-query coverage only** (5 benchmark cases); no latency/H07 benchmark or full 154-query quality claim.
- The opt-in test is skipped by default; the full suite's green result does not itself exercise the browser
  flow. Evidence JSON records the exact tested source/renderer/test hashes and commit.
- No Kiorly/real project/patient data, no credentials, no external service was used; all help content is the
  in-repo synthetic source.

## 7. Next steps for the Lead / integrator

1. Review and merge this branch through the normal single-integrator flow (this worker does not merge/push).
2. Treat this as **browser-validation evidence for the pure static export**, not H01/H05 closure; packaged
   offline clean-install, product wiring and the full H01/H05 acceptance matrix remain open.
3. If the renderer or help source changes, re-run the opt-in command with a fresh
   `SHALL_V10_HELP_STATIC_BROWSER_COMMIT=<sha>`; the evidence pins both hashes so stale evidence is visible.
4. Do not treat the sha256 manifest as a signature or waive the pre-existing 20 bundle-review warnings.
