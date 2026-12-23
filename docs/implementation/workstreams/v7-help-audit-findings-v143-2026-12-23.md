# V7.1 Help SW-611 — Help source v1.4.3 fixes for the SW-607 audit findings (F01–F07)

> **Status:** **BUILT · FIXTURE_TESTED (targeted keychain-free help/package lane) · HELP UNREVIEWED · coverage RED.** Help source v1.4.3 is 544,947 bytes / `aab487ec…`, semantic `5c014b49…`; **29 articles / 18 critical / 150 EN + 150 AR sections / 58 examples / 62 interactive entries / 72 errorCodes**. `reviewed:false`, every `verifiedAt`/`verifiedBaseline` null, 18 critical pending / **0/18 independent**, benchmark unreviewed, coverage gate structural blockers 0 / RED. No review, no GO.
>
> **Task:** SW-611 / H01-H08 / P1 · **Branch:** `swarm/v7-help-audit-findings-v143` · **Worktree:** `.worktrees/worker-611-help-v143` · **Base:** `fc419ba80c48c75f25083ffebbf6efcb23e60c00`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** `reports/evidence/v7-help-audit-findings-v143-2026-12-23.json` · **New test:** `apps/local-runtime/test/v7-help-audit-findings-v143.test.js`

## 1. What changed (Help source v1.4.2 → v1.4.3)

**Edited in scope:** `docs/help/shall-help.v1.json`; `packages/shall-product/src/contextualHelp.js`; affected help tests, two existing help evidence files (+ this new evidence JSON), this document. **NOT edited:** `apps/local-runtime/src/v3-client.js`, `apps/local-runtime/src/app.js`, any route/migration/package/lockfile, the H08 UI inventory. H08 evidence stays 975 controls / 937 hooked / 38 missing / 96.10% RED / 119 `?` triggers.

### 1.1 W607-F01 (high) — rich responses host wiring is live
- `rich-responses` EN+AR `views`, `copy-export`, `bidi-accessibility`, `limits` sections and both synthetic examples rewritten: the app loads `rich.css` and binds a delegated `createRichController` when a response renders; Table is the default; Table / Original persists under `shall.rich.views.v1`; copy table (TSV), copy cell, expand, Copy Markdown and Export `.md` work; no extra model call.
- Removed the stale `pending`, `inert`, `not loaded by the app yet`, `rich.css … not loaded` wording in both locales.
- `contextualHelp.js` `rich-responses` content (`plainAnswer`, `when`, `how`, `prerequisites`, `recovery`, example) rewritten in EN+AR; all five `rich.response*` helpIds resolve to the live-wiring answer.

### 1.2 W607-F02 (medium) — Steer error code + lookup rows
- `steer-and-delivery-lifecycle` EN+AR now says a running/claimed prompt is refused with **`409 steer/claimed`** (and revision conflicts use `steer/revision-conflict`); no `claimed-conflict` remains.
- Added **9 shipped `steer/*` errorCodes** (EN+AR summaries) and listed them in the article's `errorCodes`: `steer/claimed`, `steer/revision-conflict`, `steer/cancelled`, `steer/invalid-state`, `steer/deleted`, `steer/owner-only`, `steer/invalid-input`, `steer/not-found`, `steer/command-conflict`. ErrorCodes 60 → 69.

### 1.3 W607-F03 (medium) — V7 pairing challenges, TTL, lockout, rate limits, UI
- Added `remote-device-loss#pairing-challenges` EN+AR: Settings → Remote Control `Create pairing challenge` / `Bridged desktop claim` / `Pairing challenges (N)` / `Paired devices & credentials`; short-lived single-use challenge, default **5-minute TTL** (30 s–15 min config); claim then explicit desktop confirm; scopes may only shrink, Full Admin never grantable, no credential before confirm; **5 failed manual-code attempts lock** the challenge; **20 pairing claims / 10 min per client key**, **60 commands / min per device**, **10 approvals / min per device** (emergency-stop bypasses the ordinary command limit); cancel; TTL/limits are config, not a Settings field.
- `limits` no longer claims there is no rate limiter; scope to the documented V7 defaults. EN+AR aliases added.

### 1.4 W607-F04 (medium) — isolated restore
- Added `backup-restore#isolated-restore` EN+AR: Settings → V7 Data & Memory owner-only flow `Check isolated restore readiness` → `Preview isolated restore` → `Apply isolated restore…` over `/api/v1/v7/restore/readiness|preview|apply`; readiness is read-only; preview authenticates the archive and preflights the target without writing and returns a single-use `previewDigest`; apply needs the explicit tick, `confirm:true`, the unexpired single-use digest, archive path, passphrase (request body only, never stored, cleared) and a brand-new target dir outside live data; restored target is isolated and never replaces/promotes/merges live data, no runtime/scheduler/server starts, restored copy is not activated; restored-DB hardening neutralises active schedules/runs/occurrences/devices/approvals/grants/spending auths/worker credentials/outbox dispatch; verdict pass only with zero blockers; nothing sent on page load.

### 1.5 W607-F05 (medium) — Account security article + metadata-only contextual answers
- New EN+AR **`account-security`** article, 7 sections each, 2 synthetic examples, search aliases EN+AR; category `safety`, `criticalSafety:false` (critical count stays 18).
- Controls covered with exact labels: `Grant consent`, `Withdraw consent`, `Revoke account`, `Delete account`, `Refresh status`, `Re-authenticate with Google`, recent-auth requirement (default 5 min), terminal `Account revoked`/`Account deleted` signed-out landing (`You have been signed out. Sign-in is disabled for this account.`, disabled `Sign-in disabled` button), tombstone-not-a-data-purge, consent/revocation epoch and append-only audit.
- Added **7 metadata-only helpIds** with full EN+AR contextual content sets, 12 required sections + example each, and 7 `interactiveEntries`:
  `settings.account-security`, `.grant-consent`, `.withdraw-consent`, `.revoke`, `.delete`, `.recent-auth`, `.terminal`.
  Contextual registry: 62 helpIds / 37 content sets / 74 localized blocks / 74 examples / 21 entry-specific article refs.
- **No DOM `?` trigger hooks were added** (forbidden `v3-client.js` edit); H08 inventory is not rerun. That is the next slice.

### 1.6 W607-F06/F07 (low) — labels and internal token
- `workspace-tree` EN+AR now uses the shipped labels exactly: **Running Now**, **Needs My Attention**, **Action needed** (was Running now / Needs attention / Action Needed).
- Removed the internal **w232** workstream token from `automations-and-schedules` EN and AR.

### 1.7 Errors-troubleshooting additions and metadata
- Added 3 shipped account-security lookup rows so prose identifiers resolve: `account-security/recent-auth-required`, `account-security/stale-state`, `principal/inactive` → `account-security` (**errorCodes 69 → 72**).
- Review queue: pendingArticles 29, pendingCriticalArticles 18; `reviewed:false`; benchmark unreviewed. `reviewNote` records the source changes and still says no review was fabricated.

## 2. Identity, counts, hashes

| Measure | v1.4.2 | **v1.4.3** |
|---|---:|---:|
| source bytes | 510770 | **544947** |
| source sha256 | `b47bf338…` | **`aab487ec5be0c074fad8f74c382d7cbe7cbb1c31f5fb7e2bc1cfe09013590ae7`** |
| semantic `helpSourceHash` | `9b41938a…` | **`5c014b491c0e130745c2ad57af697aa7d5dfe6f11965398e9605174eeb9e912e`** |
| articles / critical | 28 / 18 | **29 / 18** |
| sections EN / AR | 141 / 141 | **150 / 150** |
| examples | 56 | **58** |
| interactiveEntries / contextual entries | 55 / 55 | **62 / 62** |
| contextual contents / blocks / examples / refs | 30 / 60 / 60 / 15 | **37 / 74 / 74 / 21** |
| errorCodes / flags / benchmark queries | 60 / 20 / 262 | **72 / 20 / 262** |

Temp bundle rebuild (not committed; `scripts/build-help-bundle.mjs --output /tmp/w611-help-payload --now 2026-12-23T00:00:00Z`):
- `help/help-bundle.json` — 2,127,202 bytes, sha256 `b8b303cb0d952cfb968fa36d2161f55385c21c6ffa6dfb9a7806bab35f50124b`, exportDigest `5de5d4c2d9f9550eacc2c59b486726c3f141c09edfd3423ab0a6b692b3d69133`
- `help/help-package.json` — 5386 bytes, sha256 `8227dbc93355b99fb00cf11375e1fd02e604a3abfcf716b96ff1b22162d1c6b0`
- `help/static/manifest.json` — sha256 `608cbc002edb32288e07fab9972aabc4eec19173572d29ba7085ccf5f216d6ab`
- `help/static/en/index.html` — 432393 bytes, sha256 `c55134a2401b524fbc48ad9691ee2738580d42ad692fb1819e8aa681d8dc72f1`
- `help/static/ar/index.html` — 538402 bytes, sha256 `707ffd62cb8a479247abf4d225d848e7e1e71a475e7d89539df5d483ce506f4d`
- validation ok, failures 0, warnings 20 (18 critical unreviewed + source + benchmark), review unreviewed, coverage RED; `releaseReady:false`.

## 3. Verification (targeted, keychain-free — no full `npm test`, no Keychain/SecureStore/credentials tests)

| Run | Result |
|---|---|
| `node --test apps/local-runtime/test/*help*.test.js packages/shall-product/test/help*.test.js packages/shall-product/test/contextualHelp*.test.js` | **257 tests · 242 pass · 3 fail · 12 skipped** — the 3 failures are the pre-existing **v3-client hash-pin drift** in `v10-h08-help-ui-inventory-validation` (2) and `v10-help-new-ui-triggers` (1); evidence pins `8def27…`, actual `23beb216…`. **Not repinned** (w610 may still change it). |
| `node --test apps/local-runtime/test/v7-help-audit-findings-v143.test.js` | **5 tests · 5 pass · 0 fail** |
| `node --test apps/local-runtime/test/v7-help-independent-review.test.js` | static audit-evidence checks updated: historical v1.4.2 snapshot + v1.4.3 remediation; opt-in live Chromium still skipped |
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 tests · 6 pass · 0 fail** (temp Dev+Stable build; help status 29 pending articles / 18 critical / RED) |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 expected — RED**; structural blockers 0; coverage failures 18; quality findings 37 (critical 36); independentReview 0/18; benchmark 262 top1 100%, 30/30 critical, unreviewed; bundle failures 38 warnings 20 |
| `node scripts/secret-scan.mjs` | see evidence JSON (recorded at final run) |
| `git diff --check` | see evidence JSON (clean) |

**Not run:** full `npm test`; any Keychain/SecureStore/credentials test; a live Chromium/browser rerun; screen-reader pass; H08 inventory rerun; production data/provider calls.

## 4. Review state and evidence refreshed
- `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`: current `pinnedInputs.helpSourceSha256`/`helpSourceVersion`/`helpReview` updated to v1.4.3; **new `pinRefreshW611` block**; v3-client and H08 inventory pins NOT repinned; historical blocks untouched.
- `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json`: source identity/counts/search totals/scores/gate + temp bundle/static hashes refreshed to v1.4.3; new `pinRefreshW611` block. Search totals `context quality` en 12→13, ar 4→5; top scores refreshed.
- `reports/evidence/v7-help-independent-review-2026-12-23.json`: **left as the historical v1.4.2 audit snapshot** (7 findings remain recorded as `open` at their audit base; no self-review).
- Tests updated for new counts/pins and for the fixed findings; `v7-help-independent-review.test.js` now proves the audit snapshot's v1.4.2 bytes from git (`ec1ee3a9`) and asserts the v1.4.3 remediation.

## 5. Honest remaining gaps
1. **v3-client embedded contextual answers (next slice, after w610):** the live Help UI's contextual `?` answers read `HELP_EXTRA_ENTRIES` / `HELP_CONTEXTUAL` inside `apps/local-runtime/src/v3-client.js` (there is no server contextual-help route). That embedded copy still carries the old `rich.response*` “host UI wiring … still pending” plain answers, and it does not embed the 7 new `account-security` helpIds. The pure `packages/shall-product/src/contextualHelp.js` registry and the help source ARE fixed; `v3-client.js` was not edited per instruction (w610 owns it). **F01 article/example/pure contextual answers are fixed; the live embedded rich contextual answer text is still stale.**
2. **Account security DOM hooks not wired:** no `?` triggers / `HELP_HOOK_SPECS_EXPANDED` entries were added for the 7 new helpIds (v3-client.js not edited). H08 inventory stays 975/937/38, 96.10% RED, 119 `?` triggers (unchanged; does not count this card's controls).
3. **18 critical articles remain pending independent review; 0/18 independent; benchmark unreviewed; coverage RED.** No `reviewed:true`, no `verifiedAt`, no human attestation.
4. **v3-client pin drift:** 3 pre-existing help tests fail for this reason; not repinned. `v3-client` actual sha256 at this slice is `23beb2163f296adb50114e348ed9d73d1c1953a9fd798c398707b48bdca578f0`; evidence pins `8def27…`.
5. No live browser rerun, no screen-reader/human review, no H08 inventory rerun, no packaged-app rerun; the temp bundle build only.

## 6. Files
| File | What |
|---|---|
| `docs/help/shall-help.v1.json` | source v1.4.3 content/metadata (F01–F07) |
| `packages/shall-product/src/contextualHelp.js` | live rich-responses contextual content + 7 account-security content sets/entries/refs |
| `apps/local-runtime/test/v7-help-audit-findings-v143.test.js` | NEW — 5 static v1.4.3 fix/evidence checks |
| `apps/local-runtime/test/v7-help-independent-review.test.js` | audit evidence kept historical; v1.4.3 remediation assertions |
| other help tests + `v64-package.test.js` | counts/hash pins refreshed (no v3-client repin) |
| `reports/evidence/v7-help-audit-findings-v143-2026-12-23.json` | NEW — fixes/gaps/tests/evidence |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | help source pin + `pinRefreshW611`; v3client untouched |
| `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json` | v1.4.3 source/counts/search/bundle hashes + `pinRefreshW611` |

```bash
node --test apps/local-runtime/test/v7-help-audit-findings-v143.test.js
node --test apps/local-runtime/test/*help*.test.js packages/shall-product/test/help*.test.js packages/shall-product/test/contextualHelp*.test.js
node --test apps/local-runtime/test/v64-package.test.js
node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z
node scripts/secret-scan.mjs
```
