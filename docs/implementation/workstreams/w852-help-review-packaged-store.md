# W852 — Help human-review store in packaged apps (per-user data, never the bundle)

> **Status:** FIXTURE_TESTED · **Task:** `HELP-REVIEW-PACKAGED-STORE` P0 (tree `tree-5b69afa374319480`; D-02 Help human review **0/18** remains open) · **Branch:** `swarm/help-review-packaged-store` · **Base/HEAD:** `437ac70538c09d1d4de0fd290a07c91e93305117`
> **Worktree:** `.worktrees/worker-852-help-review-packaged-store` · **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Scope:** local-only. No push/PR/fetch/gh; no Kiorly; zero spend/credentials/external network; no full L4; no pins/R01 edits. Owned files: `apps/local-runtime/src/helpReviewApi.js`, `app.js` wiring, `scripts/build-help-bundle.mjs`, `scripts/v64-package-helpers.mjs`, `scripts/package-macos-dmg.sh`, new tests/docs. No `v3-client.js`/style edit; no real user data or real review-store write.

## 1. Problem (verified on the installed Dev app)

The packaged `.app` runtime only carried `docs/help/shall-help.v1.json`; the review store
`docs/help/review/help-review-state.v1.json` was absent. `scripts/help-review.mjs` resolves
`REPO_ROOT` from its own bundled location, so `helpReviewApi`'s default store resolved inside
`…/Contents/Resources/runtime/docs/help/review/`. Result: GET 200 with `store.writable:false`
(or 503) and POST 503, so the w841 decision form was hidden even though w838 API + w841 UI
were merged. Writing inside a signed `.app` would break its seal and be lost on update.

## 2. What changed

| Area | Change |
|---|---|
| Store selection (`helpReviewApi.js`) | `resolveHelpReviewPaths` now also computes `storeMode` (`repository` \| `configured` \| `packaged-user-data`) and the packaged template path. Detection is structural: only `<App>.app/Contents/Resources/runtime` with the packager's sibling `Contents/Resources/package-info.json` and `Contents/Info.plist` is packaged. A source checkout always keeps `<repo>/docs/help/review/help-review-state.v1.json`. |
| Packaged store | With no explicit override, the store is `<createApp effective dataDir>/help-review/help-review-state.v1.json`. In the bundled CLI `SHALL_DATA_DIR` is already `<state>/data`, so the exact paths are `~/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json` (Dev) and `…/shall-control-center/data/help-review/help-review-state.v1.json` (Stable). The signed bundle is never a store. |
| First-run seed | If the per-user store is absent, copy the bundled template byte-for-byte after validating schema + `helpSource.sha256`/`semanticHash` against the loaded Help source. Copy is temp-file + fsync + exclusive `linkSync` (EEXIST keeps the other writer's store). Seeded bytes = template bytes (0 events, all decisions null, 18 critical pending); no auto-approve, no invented decision. Existing per-user store always wins on restart/update. |
| Fail-closed errors | Missing/invalid/mismatched template → fixed 503 `help-review/storage-unavailable` with `reason` `store-template-missing` \| `store-template-invalid` \| `store-template-unreadable` \| `store-template-mismatch`; write failure → `store-seed-failed`; packaged without a dataDir → `store-path-invalid`. No fallback write. Explicit store option/env still wins and never falls back. |
| Response metadata | `store` now carries `mode` and, for packaged, `note`: decisions stay in the per-user store and are not copied into the repository store, CLI progress export or coverage gate. `store.path` is the absolute per-user path and `store.writable` reflects the real access check. `helpGate.ready` stays false and `helpSource.reviewed` stays false. |
| `app.js` | Passes the existing `runtimeDataDir` (effective dataDir; env-derived in the bundled server) to `registerHelpReviewRoutes` as `helpReviewDataDir`. This is createApp wiring only, never a request field. No new user-facing option/env is required. |
| Packaging (`v64-package-helpers.mjs` + `build-help-bundle.mjs`) | `assemble-app` copies the repo template to `Contents/Resources/runtime/docs/help/review/help-review-state.v1.json` after the Help payload build, validates its schema + source digests, and requires it in `verifyAppStructure`. `finalize` re-verifies read-only and writes `manifest.reviewStoreTemplate` (`path`, `relativePath`, `bytes`, `sha256`, `schema`, source hashes, `decidedArticles`, `criticalPending/Count`, `events`) + `verification.helpReviewStoreTemplate`. `verify` checks it. The Help-payload file listing excludes `docs/help/review/` (it is not Help-content metadata); the regular unlisted-help-file check still works. `package-macos-dmg.sh` prints a template summary line. PACKAGE-NOTICE records the per-user path. |
| Docs | `docs/help/review/README.md` (store selection, packaged paths, manual export caveat, UI/routing status), `docs/guides/LOCAL_DEPLOYMENT.md` (state-root persistence across deploy). |

## 3. Store selection (fixed at app creation; no HTTP request can choose a path)

1. **Explicit override wins**: `createApp({ helpReviewStorePath })` or `SHALL_HELP_REVIEW_STORE`.
   Invalid/missing explicit store fails closed (existing 503 semantics) — no fallback.
2. **Source checkout**: `docs/help/review/help-review-state.v1.json` (same file the CLI uses).
3. **Packaged macOS app**: `<dataDir>/help-review/help-review-state.v1.json`, seeded once from the bundled template.

`isPackagedRuntimeRoot` is exported and tested with a temp simulated bundle plus a negative fake
`runtime` directory. The simulated packaged tests dynamically import a copied `helpReviewApi.js`
from a temp `.app/Contents/Resources/runtime` so `REPO_ROOT` is genuinely the temp runtime root.

## 4. Tests / evidence

- New: `apps/local-runtime/test/w852-help-review-packaged-store.test.js` — **7/7 pass**.
  Covers: repo checkout keeps CLI store + explicit option wins + invalid option fails closed;
  simulated packaged layout selects `<dataDir>/help-review`, missing dataDir 503 `store-path-invalid`
  with no write; explicit option wins and does not seed the default; first-run seed is exact
  template bytes, 0 events / 18 critical pending, owner-only mode, bundle tree hash unchanged,
  repeat GET/restart reads same store; synthetic decision persists in per-user store across
  reopen while bundled template + runtime tree + repo store/source stay byte-identical and
  `helpGate.ready:false`/`source.reviewed:false`; missing/invalid-json/invalid-schema/mismatch
  template + failed seed → fixed 503 and nothing seeded; packager install/verify of template
  (source-digest + schema checks; payload verifier still passes with the review directory
  present); `SHALL_HELP_REVIEW_STORE` env override wins in `createApp` and does not seed a default.
- Existing: `help-review-api.test.js` **9/9 pass**; `w841-help-review-ui.test.js` **28/28 pass**.
- Packaging: `v10-help-package.test.js` **5/5 pass**; the four pure `v64-package.test.js`
  contract tests pass (`channel plan`, `package scripts`, `Development transformation`,
  `channel plist`).
- Packaging E2E (offline npm cache; `SHALL_V64_NPM_OFFLINE=1`): the full macOS Development
  `v64-package.test.js` test **pass** (29.3s; temp app + DMG + bundled-Node runtime; includes the
  new packaged review GET/POST assertions) and the Stable staging test **pass** (11.3s).
  Help CLI + packaged provenance: `help-review-prep-cli.test.js` + `v10-h01-packaged-help-provenance.test.js`
  **18/18 pass**. `node_modules` was installed only from the local npm cache (no network); no
  lockfile change.
- Real source/store hashes after tests: source `0258c2a9…` (624421 B) and review store
  `ce055f51…` (7728 B) unchanged; real store **0 events / 0 decisions / 18 critical pending**.
  Template sha256 = `ce055f515e72c442e2c53984bc2cc1454aeba5a56dd668f29be23040adee2beb`.
- Syntax: `node --check` on helpReviewApi.js, app.js, build-help-bundle.mjs,
  v64-package-helpers.mjs, both new/edited tests; `bash -n scripts/package-macos-dmg.sh`.
- `v64-package.test.js` also gained assertions in the macOS end-to-end Dev package test:
  bundled template exists + manifest hash, packaged GET reports `store.mode:'packaged-user-data'`,
  `writable:true`, exact per-user path, 18 pending, and a synthetic fixture POST persists to the
  per-user store only (template unchanged, gate/source still false). It runs only where swiftc +
  npm and a populated npm cache exist.

## 5. Limits / caveats

- **D-02 human review remains 0/18.** No real human decision was recorded; every decision in
  tests is a synthetic temp fixture. No real user data directory was touched.
- **Manual export only.** Packaged in-app decisions are real review evidence in the per-user
  store, but they do NOT propagate to `docs/help/review/` or the repo coverage gate. Copy the
  per-user `help-review-state.v1.json` into the repo store (or inspect it with
  `node scripts/help-review.mjs progress --store "<per-user path>"`) as a reviewed manual change.
  The coverage gate still needs the independent-review source fields (`reviewed`,
  `verifiedAt`, `verifiedBaseline`, benchmark review) and remains red.
- No UI source edit was made: the existing w841 store panel already shows the absolute
  `store.path` + writable state and gate-not-ready note. Optional follow-up wording for the UI
  owner: for `store.mode === 'packaged-user-data'`, show "Decisions save in this per-user
  store; copy it to the repo review store to record it there" (the API already returns
  `store.note`). This is a display suggestion, not required for the form to work.
- No change was made to Windows portable packaging (still outside this macOS package change).
- No deploy was performed; the Lead will deploy the Dev app after integration. Expected Dev
  per-user path after first GET: `~/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json`.
- No push, PR, fetch, `gh`, Kiorly, external network, credentials or full L4.
