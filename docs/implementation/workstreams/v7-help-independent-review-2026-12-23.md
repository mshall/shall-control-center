# V7.1 Help — independent content and accessibility review of Help v1.4.2 (SW-607)

> **Status:** **INDEPENDENT AUDIT EVIDENCE · FINDINGS · Help gate RED — NOT a pass.** 7 open findings (1 high, 4 medium, 2 low; 5 gate-blocking). The audit is **not** a named human review: `reviewed:false`, all 18 critical `verifiedAt`/`verifiedBaseline` stay `null`, Help coverage is still RED. Owner/process acceptance is still required.
> **Task:** SW-607 / H01–H08 / P1 · **Branch:** `swarm/v7-help-independent-content-a11y-review` · **Worktree:** `.worktrees/worker-607-help-independent-review`
> **Base:** `f786389521d58961a44e0d11f0a5ff0300698f0e` (`chore(v7.1-r01): refresh real source manifest on final CP-341 tree`)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · headless Chromium 161.0.8219.4 (Playwright 1.66.1)
> **Evidence:** `reports/evidence/v7-help-independent-review-2026-12-23.json` · **Test:** `apps/local-runtime/test/v7-help-independent-review.test.js`

## 0. What this is — and what it is not

Read-only independent audit of **Help source v1.4.2** against the shipped behaviour at base `f7863895`.
Only three new files were written (this doc, its evidence JSON, the new test). No source, help JSON, registry, test,
manifest or existing evidence was edited. `reviewed:true` / `verifiedAt` / `verifiedBaseline` were **not** changed.

- **Verdict: FINDINGS (7 open).** One high accuracy defect, four medium accuracy/omission defects, two low wording drifts.
- **CriticalSafety articles:** 18 read in EN+AR; **15 have no accuracy finding in this audit**, 3 carry a finding
  (`backup-restore` F-04, `remote-device-loss` F-03, `automations-and-schedules` F-07). No false safety instruction was
  found in a critical article in this pass; that is an audit result, **not** an independent-review sign-off.
- **Gate state unchanged: RED.** Help remains RED until the owner/process accepts a review, dispositions the findings,
  and the accepted independent review records verification for the critical articles/benchmark.
- **Reviewer identity:** an AI worker (`w607-help-independent-review`), `namedHumanReviewer: null`,
  `humanAttestation: null`. Do not read this as a human attestation.

## 1. Corpus identity, counts and current gate state

| Measure | Value |
|---|---|
| source | `docs/help/shall-help.v1.json` v1.4.2, **510,770 bytes** |
| sha256 | `b47bf338495327b2511d7ce53aea2fd1395b65d01373feff92e03ab75fa5e1f4` |
| semantic `helpSourceHash` | `9b41938aefa48d91941ecbdd5abdf3b2bd49412c70c17b882bb583c45d454cfa` |
| articles / criticalSafety | **28 / 18** |
| sections EN / AR | **141 / 141** (exact per-article parity) |
| synthetic examples | **56** |
| interactive entries | **55** |
| errorCodes / flags / benchmark queries | 60 / 20 / **262** |
| review state | `reviewed:false`, `sourceStatus:baseline-authored-unreviewed`, review queue `pending-independent-review`, 18 critical pending, **0/18 independent** |
| verified fields | 0 articles with non-null `verifiedAt`; 0 with non-null `verifiedBaseline`; benchmark `reviewed:false` |

`node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` → **exit 1 / RED**: structural blockers 0,
18 failures (`missing-critical-verification`), quality findings 37 (critical 36: 18 + 18 review + benchmark),
independentReview **0/18**, benchmark top1 100% but unreviewed. No coverage failure is caused by this audit.

## 2. Findings (all open; nothing was edited)

| ID | Sev | Article / scope | Summary |
|---|---|---|---|
| **W607-F01** | **high** | `rich-responses` EN+AR + 5 contextual answers (`rich.response.*`) + `contextualHelp.js` | Still says host wiring is pending, buttons inert, `rich.css` not loaded. **It shipped and works in this build** (live Chromium below). |
| **W607-F02** | medium | `steer-and-delivery-lifecycle` EN+AR | Cites non-existent `409 claimed-conflict`; the shipped code is `steer/claimed`. No `steer/*` code is in the 60-row errorCodes lookup table. |
| **W607-F03** | medium | `remote-device-loss` EN+AR | Says "no … rate limiter yet" and describes only the legacy 8-char/15-min pairing. The shipped V7 pairing-challenge system has 5-min default TTL, manual-attempt lockout and pairing/command/approval rate limits, and has a real Settings UI — none documented. |
| **W607-F04** | medium | `backup-restore` EN+AR | Omits the shipped **Settings → V7 Data & Memory → Isolated restore (owner action)** flow (`Check isolated restore readiness` → `Preview isolated restore` → `Apply isolated restore…`, `/api/v1/v7/restore/*`). Only the older staged restore / Apply to live profile flow is described. |
| **W607-F05** | medium | new surface (no article) | The shipped owner-only **Account security** card (`Grant consent`, `Withdraw consent`, `Revoke account`, `Delete account`; recent-sign-in requirement; terminal lifecycle; tombstone-not-purge) has **zero Help coverage, zero contextual answer, zero help hook**. Live card exists and has no triggers. |
| **W607-F06** | low | `workspace-tree` EN+AR | Smart-view/status label drift: help "Running now"/"Needs attention"/"Action Needed" vs shipped "Running Now"/"Needs My Attention"/"Action needed". |
| **W607-F07** | low | `automations-and-schedules` EN+AR | Reader-facing copy still contains the internal workstream token **`w232`**. |

**Gate-blocking:** F-01..F-05. F-06/F-07 are wording; a strict reviewer may still hold the gate for any open finding.

### 2.1 W607-F01 — rich-responses availability claim is stale (high)

Help says: "…until that wiring slice, the toolbar buttons in the emitted HTML are inert and the rich stylesheet is
not loaded" (`shall-help.v1.json` line 5209), "the host does not load them yet" (5219), "…remain for the next slice"
(5224), "not loaded by the app yet" (5229), and the example repeats "become active only after the host wiring slice"
(5283). The same claim is in all five `rich.response.*` contextual answers in `v3-client.js` (lines 30659-30663) and
`packages/shall-product/src/contextualHelp.js` `plainAnswer`/`recovery` (lines 2641, 2653).

Shipped at this base: `v3-client.js` line 33 imports `createRichController`; line 3293 loads `/v3/rich.css`;
line 3385 calls `createRichController(node, {…})`; `app.js` line 6907 calls `registerRichResponseRoutes(app)`.
**Live Chromium (synthetic conversation, 2 rich messages):** `richCssLoaded:true`, 6 blocks, 6 view buttons,
6 tables, 72 rich action controls; `rich.response.tables` ×7 and `rich.response.copy` ×10 `?` triggers; clicking
**Original** changed `aria-pressed` from `true` to `false` and wrote `shall.rich.views.v1`; the live contextual
answer still says "host UI wiring for the toolbar is still pending."

**Remedy (not applied):** update the five sections, example and contextual answers in EN+AR to say host wiring is live
(`rich.css` loaded when a rich response renders; controller binds views/copy/expand/remembered preferences), then refresh pins.

### 2.2 W607-F02 — wrong Steer error code + missing steer error-code lookup

`steer-and-delivery-lifecycle#submission` EN says "a running or claimed prompt is refused (409 claimed-conflict)"
(line 1137; AR 1175). The service raises `steer/claimed` (`packages/shall-product/src/promptSteer.js:187`), and the
client handles `steer/claimed` (`v3-client.js:4643`). `claimed-conflict` exists nowhere in the product source.
Separately the 60-row `errorCodes` table contains **0** `steer/*` rows, so none of the shipped Steer errors
(`steer/claimed`, `steer/revision-conflict`, `steer/cancelled`, `steer/invalid-state`, `steer/deleted`, …) can be looked up
by the documented error-code path. Remedy: use `steer/claimed` and add the shipped steer codes to the table.

### 2.3 W607-F03 — remote pairing "no rate limiter yet" / V7 pairing gaps (medium)

`remote-device-loss#limits` says "There is no passkey or biometric re-authentication, push notification or rate limiter yet"
(line 2267). The shipped `packages/shall-remote/src/remoteControl.js` has `pairingTtlMs: 5 * 60 * 1000` (line 134),
`manualMaxAttempts: 5` (136), `pairingClaimsPerWindow: 20` (137) and the `#consumeRate('pairing', …)` gate (910);
`app.js:9104` exposes `/api/v1/remote-control/pairings`; the v3 Settings → Remote Control UI renders
**Pairing challenges** / **Bridged desktop claim** / **Paired devices & credentials**. The article still only
describes the legacy `/remote/` 8-character, 15-minute flow. Remedy: scope the "no rate limiter" sentence to the
legacy path (or drop it) and document the V7 pairing challenge/limits/revocation.

### 2.4 W607-F04 — isolated restore omitted (medium)

`backup-restore#restore` covers the older staged restore and the `Apply to live profile…` (two confirmations) path but
not the shipped isolated-restore surface: `v3-client.js:20686` "Isolated restore (new directory only)"; controls
`Check isolated restore readiness` / `Preview isolated restore` / `Apply isolated restore…` (20692), routes
`/api/v1/v7/restore/readiness|preview|apply` (20698). Live: the three controls exist and `backup.restore ? triggers`
= 6 (readiness 1, preview 1, apply 1). Remedy: add an EN+AR isolated-restore subsection (new empty directory only;
passphrase only in request body; explicit confirmation; live SQLite never replaced; no runtime starts).

### 2.5 W607-F05 — Account security has no Help coverage (medium)

Live Settings shows `[data-settings-card="account-security"]` with buttons **Refresh status, Grant consent,
Withdraw consent, Revoke account, Delete account**, the 5-minute recent-sign-in requirement and the terminal
lifecycle text. Help has 0 hits for "account security", "Grant consent", "Withdraw consent", "Revoke account",
"Delete account", "consent epoch". Live: **0 help triggers** in the card. Remedy: add an Account security article/
section + contextual help + hooks with exact labels and the safety boundary (terminal revoke/delete, tombstone not a
data purge, read-only until explicit confirmation; copy is English-only in this slice). Owner decides whether the
English-only panel blocks a Help pass. Note: H08's 975-control inventory does **not** count this card's controls.

### 2.6 Low wording findings

- **F-06** `workspace-tree` calls the smart views "Running now"/"Needs attention" and a status "Action Needed";
  shipped labels are "Running Now"/"Needs My Attention" (`workspaceTreeUi.js:30-31`) and "Action needed"
  (`workspaceTree.js:95`). Live smart-view labels observed exactly the shipped eight.
- **F-07** `automations-and-schedules` (EN line 3663, AR 3701) contains "(w232)"; reader-facing internal token.

## 3. Per-critical-article verdicts (18)

`no-finding` = no accuracy defect found by this audit; **not** a verified-review record (`verifiedAt` stays null).
Every article was read in both locales; anchors/examples were counted; checks were spot-reads against shipped source.
Full quotes and evidence per finding are in the evidence JSON.

| # | Article | Sections EN/AR | Verdict | Findings | Basis of this audit |
|---:|---|---:|---|---|---|
| 1 | `emergency-stop` | 4/4 | no-finding | — | Seven control labels/scopes exist (`v3-client.js` 26849-26879); stop/freeze wording spot-checked. |
| 2 | `queue-actions` | 4/4 | no-finding | — | Edit/Delete Undo/Send-now options `next|parallel|replace` and `queue/*` codes present. |
| 3 | `goals-pause-resume-delete` | 4/4 | no-finding | — | Pause states and resume-only-from-paused / restore-comes-back-paused match `goals.js` (~1173, ~1578). |
| 4 | `full-admin-access` | 5/5 | no-finding | — | Grant TTL bound 60 s–30 d (`permissions.js`); API-only revoke-all wording matches UI text. |
| 5 | `models-privacy-budget` | 5/5 | no-finding | — | `SHALL_V7_EGRESS_ENFORCEMENT` / `SHALL_V7_UNIFIED_SPENDING` exist; privacy/search text matches the wired Help route. |
| 6 | `plugin-permissions-oauth` | 4/4 | no-finding | — | EN+AR parity; no contradictory shipped string found in this pass. |
| 7 | `workspace-deletion` | 4/4 | no-finding | — | Guards spot-checked (`default-protected`, `confirmName`, `moveProjectsTo`); no contradiction found. |
| 8 | `backup-restore` | 4/4 | **finding** | F-04 | Staged restore + live-profile apply wording still matches; new isolated-restore surface is undocumented. |
| 9 | `remote-device-loss` | 4/4 | **finding** | F-03 | Legacy pairing matches `remoteMobile.js`; "no rate limiter" is contradicted and the V7 pairing UI is omitted. |
| 10 | `home-and-chat` | 5/5 | no-finding | — | Stop for running/queued/waiting (`v3-client.js:3540`); 25 MiB cap (`app.js:5688`); cancellation wording matches. |
| 11 | `knowledge-and-memory` | 6/6 | no-finding | — | Knowledge screen is read-only (no Add/Verify controls) matching help. |
| 12 | `backlog-progress-actions` | 5/5 | no-finding | — | No Goal-criterion Verify/evidence form in v3-client (matches); progress semantics unchanged. |
| 13 | `missions-lifecycle` | 7/7 | no-finding | — | EN+AR parity; no contradictory shipped string found in this pass. |
| 14 | `agents-and-artifacts` | 5/5 | no-finding | — | EN+AR parity; no contradictory shipped string found in this pass. |
| 15 | `automations-and-schedules` | 5/5 | **finding** | F-07 | Executor opt-in/off, no webhook, codes match; internal token `w232` remains. |
| 16 | `plugin-update-rollback` | 4/4 | no-finding | — | Installed tab has no Update button (matches); rollback/permission text matches. |
| 17 | `model-discovery` | 5/5 | no-finding | — | EN+AR parity; no contradictory shipped string found in this pass. |
| 18 | `goal-create-verify` | 5/5 | no-finding | — | No Goal criterion verify/evidence form in v3-client (matches); completion codes present. |

## 4. Live Chromium checks (keychain-free; synthetic data only)

Run: `SHALL_W607_HELP_REVIEW_LIVE=1 node --test apps/local-runtime/test/v7-help-independent-review.test.js` (the same
harness produced the first run's evidence). Temp SQLite, temp dataDir, loopback test IdP, synthetic owner/project/
conversation/messages, no real provider/model/network. **0 page errors**, 1 console 503 (an optional runtime probe;
not investigated in this audit). Full measurements: `liveAudit.rawSections` in the evidence JSON.

| Area | Observed at base `f7863895` | Result |
|---|---|---|
| Unreviewed marker is honest | Help home chips: **Unreviewed baseline · 18 critical articles pending review · Coverage red · Not offline-packaged · v1.4.2**; `data-help-reviewed=false`, `pending=18`, `coverage=red`, `offline=false`; `/api/v1/help/status` agrees; opening a critical article shows meta `Critical safety article · baseline-authored-unreviewed · v1.0.0`; critical marker present. | PASS |
| Keyboard / focus | F1 opens, focus → `#v3-help-title` inside `role=dialog aria-modal=true`; 60 tab stops, none escapes, wraps first↔last, Shift+Tab from first wraps; Escape closes and returns focus to `#v3-input`. | PASS |
| EN search top results | 8/8 queries top-1 expected: emergency-stop, backup-restore, workspace-tree, rich-responses, steer-and-delivery-lifecycle, context-quality, release-provenance, project-health. Top-1 click opens the article; title/meta correct. | PASS |
| AR search top results | 7/7 Arabic queries top-1 expected: إيقاف الطوارئ & ازاي أوقف الوكيل؟ → emergency-stop; استعادة نسخة احتياطية → backup-restore; شجرة مساحة العمل → workspace-tree; الردود الغنية → rich-responses; ستير → steer-and-delivery-lifecycle; جودة السياق → context-quality. | PASS |
| Deep links | `#help=workspace-tree%23archive-restore-trash` opens workspace-tree with that section active; `#help=rich-responses%23views` likewise; `#help-id=chat.steer` opens contextual `chat.steer`; bad anchor `#help=emergency-stop%23not-a-real-anchor` shows explicit `help/anchor-not-found` error (not blank); AR `#help=backup-restore%23restore` opens Arabic (`locale=ar`, `dir=rtl`) at `restore`. | PASS |
| RTL | `documentElement dir=rtl/lang=ar`, Help host `dir=rtl lang=ar`, Arabic article `dir=rtl`; Arabic article title/meta translated; 1440 & 390 no overflow (`scrollWidth == innerWidth`), mobile content overflow 0. | PASS |
| Narrow mobile 390 / 360 px | Dialog fills viewport (`x=0`, `w=390/360`, `h=844`); nav hidden as designed; Help search visible (324 / 294 px), search top-1 opens emergency-stop; no document or help-content horizontal overflow; no page errors. | PASS |
| Contextual `?` — tree | sidebar triggers `workspace.tree` ×4 and `workspace.tree.smart-views` ×8 present; click opens context `workspace.tree`; “read section” → `workspace-tree#what`; row menu shows `workspace.tree.archive` and `workspace.tree.move` triggers; impact dialog + archived view expose `workspace.tree.restore`; context ids observed correctly. | PASS |
| Contextual `?` — rich | `rich.response.tables` ×7 / `rich.response.copy` ×10 triggers live in the seeded rich conversation. Click opens `rich.response.tables`; the answer contains the stale “host UI wiring … still pending” claim (**F-01**). | PASS (trigger) / F-01 |
| Contextual `?` — Steer | `chat.steer` trigger on the queued row; contextual answer and read-section work. Steer dialog: Confirm disabled → trigger becomes `chat.steer.disabled`; after typing, Confirm enables and trigger retunes to `chat.steer`. Contextual answer is shipped-correct. | PASS |
| Contextual `?` — restore | Settings → V7 Data & Memory shows isolated-restore controls readiness×1 / preview×1 / apply×1 and 6 `backup.restore` triggers; clicking opens contextual `backup.restore` (article `backup-restore#restore`). Help does not describe the isolated-restore controls (**F-04**). | PASS (trigger) / F-04 |
| Other new surfaces | Account security card exists with all four action buttons and **0 help triggers**; Help has no matching text (**F-05**). Updates card exists but controls are disabled in this build and are answered by `ui.updates.unavailable`. | F-05 |

H08 inventory live re-run (same evidence shape as the committed snapshot, written to /tmp only):
`SHALL_V10_HELP_UI_INVENTORY=1 … node --test apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` → **2/2 pass**:
**975 controls · 937 hooked · 38 missing · 96.10% RED · 119 `?` triggers · 0 aria-describedby→help hooks · 73 surfaces
with controls / 69 with any hook**. Unchanged from the committed evidence and still RED. H08 does not count the
account-security card controls (not a walked settings-nav target) — see F-05.

## 5. Validation actually run (targeted, keychain-free — **no full `npm test`**)

| Run | Result |
|---|---|
| `node --test apps/local-runtime/test/*help*.test.js packages/shall-product/test/help*.test.js packages/shall-product/test/contextualHelp*.test.js` before the new test | **239 tests · 228 pass · 0 fail · 11 skipped** |
| same lane after adding `v7-help-independent-review.test.js` | **252 tests · 240 pass · 0 fail · 12 skipped** |
| `node --test apps/local-runtime/test/v7-help-independent-review.test.js` | **13 tests · 12 pass · 0 fail · 1 skipped** (opt-in live check skipped by default) |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | exit 1 RED as above (structural blockers 0) |
| `auditHelpQuality` via the coverage script | ok:false · findings 37 · critical 36 · review 36 / benchmark 1 |
| live H08 inventory (opt-in, /tmp evidence) | 2/2 pass · 975/937/38 · 96.10% RED · 119 triggers |
| live Chromium help audit (opt-in, `/tmp` evidence) | 0 setup errors; all required check groups recorded (table above) |
| `node scripts/secret-scan.mjs` | **PASS — 2224 tracked text files (incl. untracked new files), 0 findings** |
| `git diff --cached --check` | clean |

**Not run:** full `npm test`; any Keychain/SecureStore/credentials test; full-screen-reader/VoiceOver/NVDA; physical
phone; native WKWebView; a WCAG conformance audit; production data/provider calls; a human reviewer pass.

## 6. Limits and what would still be required to clear Help

1. This is automated/AI audit evidence, not a named independent reviewer. It does not set `reviewed:true` and does not
   satisfy the gate by itself.
2. 18 critical articles were read EN+AR and spot-checked against source; it is not a line-by-line formal proof.
3. Findings F-01..F-05 must be dispositioned (fixed or explicitly accepted by the owner/process). F-06/F-07 are low wording.
4. The independent-review gate still needs a **named** independent review with `reviewed`, `verifiedAt`,
   `verifiedBaseline` (policy baseline `f1324b8`) for the critical articles, plus a reviewed benchmark.
5. H08 remains RED: 38 missing hooks / 96.10%, and its count misses the account-security card controls; `ariaDescribedBy→help` is 0.
6. Chromium-only DOM/computed-style/keyboard evidence; no screen reader/VoiceOver pass, no physical phone, no native webview.
7. Snapshot at base `f7863895` / v1.4.2 `b47bf338…`; after content fixes the pins, search benchmark and this evidence must be refreshed.

**No GO. Help gate stays RED. No `reviewed:true`, no `verifiedAt` set, no content/source edit, no merge, no push.**

## 7. Files added (new only) and reproduction

| File | What |
|---|---|
| `docs/implementation/workstreams/v7-help-independent-review-2026-12-23.md` | this handoff |
| `reports/evidence/v7-help-independent-review-2026-12-23.json` | machine-readable audit evidence: corpus, 7 findings, 18 per-critical verdicts, live measurements, H08 re-run, validation runs, limits |
| `apps/local-runtime/test/v7-help-independent-review.test.js` | default static evidence checks (12 pass) + opt-in live Chromium audit (1 skipped unless `SHALL_W607_HELP_REVIEW_LIVE=1`) |

```bash
node --test apps/local-runtime/test/v7-help-independent-review.test.js
SHALL_W607_HELP_REVIEW_LIVE=1 node --test apps/local-runtime/test/v7-help-independent-review.test.js
node --test apps/local-runtime/test/*help*.test.js packages/shall-product/test/help*.test.js packages/shall-product/test/contextualHelp*.test.js
SHALL_V10_HELP_UI_INVENTORY=1 SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=/tmp/w607-help-ui-inventory.json node --test apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z
node scripts/secret-scan.mjs
```
