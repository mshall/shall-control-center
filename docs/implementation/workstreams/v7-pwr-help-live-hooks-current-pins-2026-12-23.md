# SW-627 / PWR-10 / H08 / H04 — live Help v1.4.4 embeds + PWR hooks + current validation pins

> **Status:** BUILT · TARGETED_TESTS_PASS (keychain-free) · **Help stays RED / reviewed:false** — no release qualification or GO claimed.
> **Task:** `SW-627 / PWR-10 / H08 / H04 / current-validation`
> **Branch:** `swarm/v10-pwr-help-live-hooks-final-pins` · **Base:** `5f847405`
> **Worktree:** `.worktrees/worker-627-pwr-live-help-pins`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

## 1. Current facts

| Item | Value |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **33,223 lines · 2,823,579 bytes** · SHA-256 `915129a9c9001e6cf6c223ccf602f4ee1c46cb62b85d3c71a3f81cd6ba6b0a8f` |
| `apps/local-runtime/src/app.js` | **16,284 lines · 1,003,917 bytes** · SHA-256 `bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51` (w620 route wiring; line count unchanged) |
| `docs/help/shall-help.v1.json` | **601,828 bytes** · SHA-256 `c4a50834d08819a8161b25aced3d0c2f43744c5eb8ff892a93e7dad8e9705181` · semantic `12a655a39e68ce2a9b000ce8be3f135588d95cfb31133a399a93fae5e07f1c27` · v1.4.4 (untouched) |
| Help source counts | 30 articles / 18 critical / 160 EN + 160 AR sections / 60 examples / 101 interactive entries / 72 errorCodes / 20 flags / 262 queries |
| Review state | **reviewed:false**, 18 critical pending / 0 independent, coverage **RED**, benchmark unreviewed (unchanged) |
| H08 inventory (live Chromium) | **1,039 controls · 997 hooked · 42 missing · 95.96% — RED** · 164 `?` triggers · 79 enumerated surfaces (78 with controls) |
| H08 inventory SHA-256 | `5b275cfa7b6b2caac83e712d1a330fe536998e922514fbd3936b64073de8a48c` |
| H08 validation evidence SHA-256 | `082af595ffea5f553a78ddc77f9fc2548c7a04aae67c52f90a06d7a868258c81` |
| Static hook table | 18 original specs / **384 expanded specs** / 384 unique selectors / **132 trigger specs** / **176 distinct expanded helpIds** |

## 2. Live embed sync — v3-client HELP_CONTEXTUAL = all 101 pure v1.4.4 helpIds

- `HELP_CONTEXTUAL` was regenerated from `packages/shall-product/src/contextualHelp.js`
  (`listContextualHelpEntries()` + `answerContextualHelp()` in EN+AR): **62 → 101 helpIds**
  (adds all **39 PWR-10 ids**: `surface.power-recovery`, `power-recovery.panel`, readiness (12),
  capabilities (9), states (7), thresholds, transfer, account-isolation, relay, matrix, matrix.intel).
- Every embedded entry equals the pure answer for slug, anchor, tier, EN/AR title and EN/AR plainAnswer.
- `HELP_EXTRA_ENTRIES` (114 legacy client-only entries) is **unchanged**; it is not the pure registry.
- `docs/help/shall-help.v1.json` bytes/content were **not edited** (no help-content edit).
- **Known content gap (not fixed — no content edits in this batch):** the pure v1.4.4 PWR answers
  still say the panel/route are “not wired” (e.g. `power-recovery.panel`, `surface.power-recovery`,
  `power-recovery.readiness`). After w620/this slice those sentences are stale; the live embed now
  faithfully mirrors the unreviewed pure source. A follow-up help-content slice should correct the
  wording and re-review it; this batch does not claim the content is reviewed.

## 3. Device Power & Recovery hooks (My Devices → Remote Control view)

Added 60 `HELP_HOOK_SPECS_EXPANDED` specs (37 with `trigger:true`), all resolving to the synced
101-id embed and the real v1.4.4 anchors. Per-control, never a panel ancestor hook:

- `#v3-power-recovery-title` → `power-recovery.panel` (`?`)
- `[data-power-recovery-owner-note]` → `surface.power-recovery` (data-only)
- readiness heading + each of the 12 `[data-power-recovery-check="<id>"]` rows (`<id>` deep object
  already carries a row data-help-id; its `> strong` label gets the sibling `?` trigger)
  → `power-recovery.readiness[.<id>]`
- capabilities heading + each of the 9 `[data-power-recovery-capability="<id>"]` rows
  → `power-recovery.capabilities` / `power-recovery.capability.<id>`
- states heading + the 7 `[data-power-recovery-state="<value>"]` value targets
  → `power-recovery.states` / `power-recovery.state.<value>` (only the current state renders)
- relay heading → `power-recovery.relay` (`?`)
- matrix heading + the 4 non-Intel model rows → `power-recovery.matrix` (`?`); the
  `macbook-pro-16-2019-intel` row label → `power-recovery.matrix.intel` (`?`)
- `[data-power-recovery-refresh]` → `power-recovery.readiness` (`?`); `[data-power-recovery-limits] > summary`
  → `power-recovery.panel` (data-only)
- `paintPowerRecoveryPanel()` now calls `syncHelpHooks()` synchronously after its async `innerHTML`
  repaint (the body MutationObserver sweep remains the fallback for first render), mirroring the
  account-security card pattern. No inputs/labels are trigger targets; existing `aria-describedby`
  notes are untouched.
- **Not rendered in this slice:** `power-recovery.thresholds`, `power-recovery.transfer`,
  `power-recovery.account-isolation` have no UI control here, so 3 of the 39 ids stay embedded but
  unmapped. That is honest; the other 36 ids are wired.

## 4. H08 rendered-UI inventory — fresh Chromium run

Command: `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js`

The harness now also opens the routed owner-only `view=remote` page (not linked from the default
simple sidebar) and scrapes it as `view:remote`; no PWR action exists or is clicked, and the panel
made its single on-open GET. Live Chromium run: **2 tests passed** (negative control + live).

| Count | Before (w614) | After (w627) |
|---|---:|---:|
| total controls | 995 | **1,039** |
| with help hook | 957 | **997** |
| missing hooks | 38 | **42** |
| coverage | 96.18% | **95.96%** |
| `?` triggers | 128 | **164** |
| surfaces (enumerated / with controls) | 78 / 77 | **79 / 78** |
| consequential | 177 | **179** |
| disabled | 20 | **20** |

- New surface `view:remote`: 44 controls, 40 hooked, **4 missing** — the 4 pre-existing legacy
  controls with no PWR help metadata: `v3-relay-base`, `v3-pair-profile`, `v3-save-relay`,
  `v3-new-pairing`. No PWR control is unhooked: 37 rendered remote-view records carry a PWR
  helpId (35 PWR `?` trigger buttons + the refresh button + the Limits summary data-only hook);
  29 distinct PWR helpIds render in the current state; 36 PWR ids are wired in specs and 3
  (thresholds/transfer/account-isolation) have no rendered control in this slice.
- 38 pre-existing missing hooks unchanged + 4 legacy remote-view gaps = 42.
- Plugin discovery fixture (Git/Ollama health) can vary by up to 2 controls between runs; this
  run's committed counts above are the evidence. Negative control: baseline 1039/997/42 RED →
  one synthetic hook 1039/998/41 RED → all synthetic 1039/1039/0 GREEN.
- All rendered helpIds are known (101 pure + 114 legacy + help.center); `dataHelpIdElementsInFinalDom`
  443; aria-describedby controls 18; `ariaDescribedByHelpControls` 0; source-scan occurrences unchanged.
- H08 gate remains **RED** (42 missing low-risk controls) — never a green claim.

## 5. Qualification evidence UI (w625 stale copy fixed)

- Replaced the hardcoded first-slice “only the lifecycleEvidenceAdapter → evidenceGate path is
  wired … the other four pure cores are reported not wired” prose in
  `v7QualificationEvidenceHtml` with copy read from the response `cores[]`: wired cores and
  unwired/not-evaluated cores are derived per response (a wired core can still be blocked/not_run;
  wiring is not a pass). The panel note no longer hardcodes “other four pure cores not wired”.
- Added `v7QualificationOwnerReadinessHtml` display of the top-level API `ownerReadiness` summary:
  wired state, status, statusReasons, source.planCount, qualificationDays, defectRecordCount,
  verdict (NO-GO/LIMITED/GO), report verified flag, blocker/missing/issue/limitation counts, blocker
  codes and missing input names, with `data-v7qo-*` attributes. It fails closed to empty when the
  optional block is absent and never invents inputs. No route/write/action is added; the read stays
  one on-demand owner GET.
- `v7-p012-qualification-ui.test.js` now feeds the w625-shaped response (ownerReadinessReport
  wired:true, NO-GO, report verified) and asserts the summary/verdict rendering, plus a data-driven
  flip assertion that changing `cores[].wired` changes the copy.

## 6. Current-validation pin reconciliation (non-ledger only)

**No ledger edits.** Current validation tests/evidence only; historical refresh blocks, sealed
plan/report digests, counts and fail verdicts are preserved.

- R05: `v10-r05-additional-fault-evidence` (w417), `v10-r05-watchdog-quota-validation` (w434),
  `v10-r05-remaining-fault-scenarios` (w436), `v10-r05-evidence-chain-validation` (w480), and
  cascades `v10-r05-watchdog-stall-exhaustion-evidence` (w560), `v10-r05-strict-nine-scenario-validation`
  (w570), `v10-r05-strict-unified-report-independent-validation` (w573).
  Each evidence's **current (latest) refresh block** (`fingerprintRefreshW617` /
  `provenanceRefreshW617` / `amendmentW617`) was re-pinned in place: `changedFingerprints[].after`
  / referenced fingerprints now equal the actual bytes (`app.js` 1003917 / `bcfa2169…`), and the
  block records `reconciledByW627` plus `priorAfterAtW617` where an after value moved. Earlier
  W601 and older blocks are untouched; plan/report digests, counts and fail verdicts unchanged.
  `w570` historical file SHA pins for w417/w436/w560 and its w434 pin updated; `w573`
  `underTest`/`historicalEvidence` hashes updated. `w570` changed-referenced count 8→7 (the w436
  test itself did not change this round); source-evidence changed 4, historical file SHA refreshed 3.
- R05 app byte/hash literals updated in w417/w434/w570/w480 tests; w573 test comment/HISTORICAL_PINS
  updated; p010/w549 validation test app.js 16284 / 1003917 / `bcfa2169…`; w543/w108 project-graph
  validation `BASE_SOURCE_DIGESTS` app.js digest and `provenanceRefreshW617` block reconciled.
  p010 validation evidence `underTest` app/test hashes updated; w543 evidence base digest updated.
  No plan/report digest or count changed.
- Help: H08 inventory evidence regenerated (new hash/counts above); H08 validation evidence
  `pinnedInputs` (v3-client `915129a9…`, inventory `5b275cfa…`), counts, missing map, action list,
  static table, trigger stats, `pinRefreshW627` and verdict marker updated; all current help test
  pins moved from 62→101 embed and 995/957/38→1039/997/42; w621's metadata-only test rewritten to
  the live-hook reality (and the w621 evidence records a current `pinRefreshW627` block while its
  historical w621 snapshot fields stay recorded). H05 accessibility cross-check pins updated.
- No `app.js` source edit in this batch; no help content edit; no ledger files.

## 7. Verification (targeted, keychain-free; full `npm test` NOT run)

| Check | Result |
|---|---:|
| All local-runtime help tests (`apps/local-runtime/test/*help*.test.js`) | **154 tests · 141 pass · 0 fail · 13 opt-in skip** |
| Pure product help tests (7 files) | **114 tests · 114 pass · 0 fail** |
| All R05 tests (`v10-r05-*.test.js`) | **108 tests · 105 pass · 0 fail · 3 opt-in skip** |
| All `*validation*.test.js` (56 files) | **545 tests · 520 pass · 3 fail · 22 skipped** — 2 ledger-owned failures (w628 owns `v10-high-findings-ledger-validation.test.js`: its gate row and negative-control byte pin still reference pre-w627 evidence) + 1 intentional documented W356-D1 RED (`v7-p009-stop-independent-validation.test.js`); all non-ledger stale pins resolved |
| PWR + qualification + workspace-tree + restore + rich-live + synthetic journey group | **134 tests · 124 pass · 0 fail · 10 skip** |
| H08 live Chromium inventory (temp runtime/loopback IdP; no real data) | **2 tests pass**, produced evidence 1039/997/42 RED |
| `node scripts/secret-scan.mjs` | **secret scan passed: 2269 tracked text files, 0 findings (current tree only)** |

**Not run:** full `npm test`, any workspace-wide `npm test`, any Keychain/SecureStore/credentials
test. No real device, power, battery, relay, network, account, browser-to-internet or production
action was performed.

## 8. Limits

- **Help gate stays RED**; `reviewed:false`, 18 critical pending / 0 independent, benchmark
  unreviewed, 262 unreviewed queries. No independent review or release claim was fabricated.
- **No help-content edits:** the pure v1.4.4 PWR wording still says the panel/route are not wired;
  it is now served by the live embed until a reviewed content fix lands. This is recorded, not hidden.
- **H08 stays RED** at 42 missing (38 prior + 4 legacy remote-view controls). Coverage dropped from
  96.18% to 95.96% because the new remote-view denominator adds 44 controls and only 40 are hooked.
- **3 PWR ids** (`thresholds`, `transfer`, `account-isolation`) stay embedded only because this
  slice renders no control for them; 36 of 39 PWR ids are wired to rendered hooks.
- H08 fixture variance: Git/Ollama plugin-health rows can shift the total by up to 2 across runs;
  committed counts are this run's; validation tolerates ±2 only for live re-runs (never stored).
- Ledger files (owned by w628) still show pre-w627 H08/evidence byte pins; not edited here.
- w617 refresh blocks are updated in place for current pins (with prior-after history recorded);
  earlier blocks/history docs stay frozen. No merge/rebase/push was performed.

**Evidence:** `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`,
`reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`,
`reports/evidence/v7-help-pwr-v144-2026-12-23.json`, and the R05/p010/w543 evidence JSONs noted above.
