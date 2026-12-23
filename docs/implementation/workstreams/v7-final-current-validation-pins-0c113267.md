# V7.1 / SW-617 — final current-validation pin batch at 0c113267

> **Status:** PIN REFRESH / FIXTURE_TESTED — no product source edit, no ledger edit. Current validation pins reconciled to stable main **0c113267**. Targeted keychain-free affected set **195 tests: 194 pass / 0 fail / 1 opt-in skip** (with a worktree-local `node_modules` for package resolution, see §5). Broad `*validation*.test.js` sweep: 545 tests, 520 pass, 22 skipped, **2 ledger-owned failures** + **1 intentional RED**. No full `npm test`; no Keychain/SecureStore/credentials test was run.
> **Task:** SW-617/current-validation batch · **Branch:** `swarm/v7-final-current-validation-pins-0c113267` · **Base:** `0c1132672cf3bb7d52c791faf2522634a043c44a`
> **Worktree:** `.worktrees/worker-617-final-pins` · **Timeline:** tree `tree-5b69afa374319480` (parent assignment; no new task id assigned)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.x · macOS arm64

## 1. Current facts at 0c113267

| Item | Value |
|---|---|
| `apps/local-runtime/src/app.js` | **16284 lines · 1003465 bytes** · SHA-256 `4aa56885b82d037a95a74b84209a944c89b5ec6cee5e81a9c6929dd230142d52` (was 16276 / 1001927 / `b364e787…` at W601) |
| `apps/local-runtime/src/v3-client.js` | **33562 lines · 2755499 bytes** · SHA-256 `42308fa9f8b646b7a68d9836e4db751e5db6c879e9e0a59fa8dd709e2f2b2718` (was 33554 / 2754921 / `1d7632fd…` after SW-614; SW-616 changed it) |
| `apps/local-runtime/src/workspaceTree.js` | 844 lines · 37161 bytes · SHA-256 `6a5efc6f…` (SW-616; no test pinned the old hash) |
| `apps/local-runtime/src/workspaceTreeUi.js` | 711 lines · 44981 bytes · SHA-256 `21cc3a50…` (SW-616/596; no stale pin) |
| Migrations | 68 applied files / head 0069 — unchanged, migration-count tests 23/23 pass |

Causes: **SW-614** (Help v1.4.3 sync) grew `app.js` by 8 lines (16276 → 16284) and byte size 1001927 → 1003465; **SW-616** (workspace-tree DnD fixes) changed `v3-client.js` (2754921 → 2755499) while leaving `app.js` untouched.

## 2. Pin reconciliation (all current-provenance layer only)

### 2.1 app.js line-count pins (13 test files) — 16276 → 16284, gate 16277 → 16285

`v7-offline-outbox-http-disk-validation`, `v7-offline-outbox-http-disk`, `v7-a1-06-rich-live-wiring`, `v7-p108-project-graph-route-wired`, `v7-p108-project-graph-route-wired-validation`, `v7-p108-project-health-route-wired-validation`, `v7-p106-plugin-health-route-wired`, `v7-p011-plugin-action-boundary-wired`, `v7-p011-plugin-action-boundary-wiring-validation`, `v7-p010-release-runtime-build-observation`, `v7-p010-release-runtime-build-observation-validation`, `v10-r02-isolated-restore-wiring`, `v7-p012-update-signing-gate-validation`.

Exact line equalities `16284` and budget gates `< 16285` are preserved (strict, never weakened); historical doc-quote assertions in the w481 test are untouched. `v7-p108-project-graph-route-wired-validation` additionally re-pins `BASE_SOURCE_DIGESTS['…/app.js']` `b364e787…` → `4aa56885…`.

### 2.2 R05 chain — `fingerprintRefreshW617` (48 fingerprints recompute; 15 changed, 33 unchanged)

Every basis is the W601 after value; no sealed plan/report digest, count, mapping, observedAt or fail verdict changed.

| Evidence JSON | Changed / total | Changed paths |
|---|---:|---|
| w417 `v10-r05-additional-fault-evidence` | 2 / 9 | own test, `app.js` |
| w434 `v10-r05-watchdog-quota-validation` | 4 / 12 | `app.js`, w417 test, w417 JSON, own test |
| w436 `v10-r05-remaining-fault-scenarios` | 2 / 12 | own test, w417 JSON |
| w480 `v10-r05-evidence-chain-validation` | 7 / 15 | w417/w434/w436 JSONs, four R05 tests |

Cascade (same provenance only): **w560** evidence 2/9 fingerprints; **w570** 8/22 referenced + 4/5 source-evidence fingerprints + 3 historical file SHA-256 pins (w417/w436/w560); **w573** underTest 2 of 3 file hashes + historicalEvidence w417/w436/w560 (`amendmentW617`/`amendmentW601` retained). Historical `fingerprintRefreshW426…W601` blocks and all earlier pin snapshots are unchanged. The committed w570 evidence was regenerated with `W570_WRITE_EVIDENCE=1` from the updated builder; its sealed plan/report digests are unchanged.

### 2.3 w543 graph validation, w549 runtime build observation

- **w543**: only the `app.js` entry in `BASE_SOURCE_DIGESTS` / `observed.source.baseSourceDigests` (`b364e787…` → `4aa56885…`) and `observed.source.appLines` 16276 → 16284; `provenanceRefreshW617` added to the test builder and evidence. 64 evaluations and verdict unchanged; 16/16 tests pass.
- **w549**: app.js lines 16284 / bytes 1003465 / SHA-256 `4aa56885…`; `provenanceRefreshW617` added. Its evidence `underTest` hashes were also stale after W601 (later legitimate merges): `releaseProvenanceAdapter.js`, `releaseRoute.js`, `releaseProvenanceCore.js`, the W549 test and this validation test = **6 changed underTest hashes**. 14/14 tests pass.

### 2.4 Help pin (plain current pin only)

SW-616 moved only the v3-client current hash. `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` `pinnedInputs.v3ClientSha256` `1d7632fd…` → `42308fa9…`, `pinRefreshW617` added; help source, H08 inventory 995/957/38, hook table, review state and counts unchanged. The two asserting help tests were updated (`v10-h08-help-ui-inventory-validation.test.js`, `v10-help-new-ui-triggers.test.js`). No other help content/doc edited; the s614 snapshot evidence is left as history.

### 2.5 SW-586 stale scroll-source assertion (not a count change)

`v7-a1-06-rich-live-wiring.test.js` asserted the pre-SW-596 source literal `else el.scrollTop = scrollBefore;`. SW-596 (W594-F2) replaced it with `setTranscriptScroll(el, scrollBefore)` (two call sites). The assertion now checks the current literal plus the helper's `behavior: 'instant'` and both call sites — not weakened.

## 3. Verification (all targeted, keychain-free)

| Check | Result |
|---|---:|
| All modified test files (`git status` test paths, 21 files) | **195 tests · 194 pass · 0 fail · 1 opt-in skip · exit 0** |
| R05 chain set (faultLab + w417/w434/w436/w480 + w560 + w561 + runWatchdog.quotaRetry + w570 + w573) | **86 tests · 86 pass · 0 fail · 0 skipped** |
| Restore w563/w575/w581 + migration 68/0069 set (7 files) | **46 tests · 46 pass · 0 fail · 0 skipped** |
| All workspace-tree tests (`v7-a1-06-workspace-tree-*.test.js`) | 58 tests · 50 pass · 0 fail · 8 opt-in skip |
| All help tests (`*help*.test.js`, 25 files) | 147 tests · 134 pass · 0 fail · 13 opt-in skip |
| Broad `*validation*.test.js` (56 files) | 545 tests · 520 pass · 22 skipped · **3 fail: 2 ledger-owned + 1 intentional W356-D1 RED** |

Residual failures **not** in this batch: `v10-high-findings-ledger-validation` 2 (ledger follow-up 11, **w618 owns**); `v7-p009-stop-independent-validation` 1 intentional RED (documented defect W356-D1). Environmental-only failures (worktree had no local `node_modules`): `v7-a1-06-rich-live-wiring` CSS path and `v7-p003-egress-consume-once-validation` W518 — both pass with a worktree-local `node_modules` (see §5). `v10-r01-real-source-manifest.test.js` fails its main-branch guard on this swarm branch (lead-owned stale R01 manifest; not changed here). No full `npm test`.

## 4. Limits

- Provenance repair only: no product/source behaviour, gate, mapping truth, observation timestamp, count, sealed plan/report digest or verdict changed. R05 remains evidence-level only; no qualification or release GO claimed.
- Fingerprint equality is exact for this commit only; any later edit to a fingerprinted file requires another chained refresh.
- Historical W601 and earlier blocks, docs and frozen evidence snapshots were left intact; no sealed report/plan digest was rewritten.
- Help stays RED / reviewed:false; ledger state unchanged (w618).
- No full-suite green claim beyond the targeted keychain-free checks above.

## 5. Environment note (worktree-only, not committed)

This worktree inherits the main checkout's `node_modules` via ancestor resolution, so `@shall/shall-render` resolved to the main checkout path and failed the path equality in the SW-586 CSS test. A temporary untracked worktree-local `node_modules` (top-level entries linked to the main store, `@shall/*` linked to the worktree's own `packages/*`) was used only for verification; it was removed before commit. No lockfile/package change.
