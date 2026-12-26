# W841 — Help human review workspace (owner-only, inside Settings)

> **Status:** FIXTURE_TESTED · **Task:** `WIRE-HELP-REVIEW-UI` P0 (tree `tree-5b69afa374319480`; D-02 Help human review 0/18 remains open) · **Branch:** `swarm/wire-help-review-ui` · **Base:** `f4a9d120fa88f0dd064628bcae756ddde7949f94`
> **Worktree:** `.worktrees/worker-841-help-review-ui` · **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Scope:** local-only. No push/PR/fetch/gh; no Kiorly; zero spend/credentials/external network; no full L4; no pins/R01 edits. Owned files: `apps/local-runtime/src/v3-client.js` + `apps/local-runtime/src/v3-style.css` only (new tests/docs/evidence added). No `app.js`/backend edits, no Device B edits.

## 1. What landed

The real w838 owner-only review API and the existing read-only Help article route are
wired into one new **Settings** card (`#v3-help-review`, directly after Account security
in the existing settings grid). No new navigation entry, no new dashboard, no redesign,
no brand changes. The card is full-width inside the existing `.setting-grid`
(`grid-column: 1 / -1`) and deliberately carries **no** `data-settings-section` marker so the
pinned canonical 15-card / 20-nav counts stay intact.

| Piece | Behaviour |
|---|---|
| Access gate | `helpReviewAccess()` reuses `authContentAllowed()` + `ownerOnlyUiAllowed()` (same semantics as the other owner-only Settings cards). Signed-in instance owner and legacy local single owner are allowed; signed-out, locked, pending/checking and signed-in non-owner are blocked and send **no GET and no POST**. |
| Read contract | One `GET /api/v1/v7/help/review` when Settings opens (loader called from the existing `loadCurrentView` settings branch). One more only on explicit **Refresh** or an explicit article selection (`?articleId=...`). No timer/polling. Section-local errors + a working Refresh recovery; a failed GET never takes down the Settings view. |
| Rendered state | Help source `reviewed` + `helpGate.ready` verdict pills: `false` is painted **RED · not ready** / `false · not reviewed` using `hr-verdict--bad`; the good classes/text appear only when the backend actually says `true`. Overall counts for **critical** and **all** (total, approved, rejected, changesRequested, stale, pending, remaining, reviewed), allCriticalApproved, nextArticleId, reviewerOrder, 18 critical + 12 other article rows with text status pills (pending / approved / rejected / changes_requested / stale), store path + writable indicator + read-only store warning, events, and the policy flags (`humanAttestationRequired`, `decisionRequiresHumanFlag`, `doesNotMutateHelpSource`, staleDecisionRule, note). Lists are bounded at 50 rows and say so. |
| Article detail | Selecting a queue button sends `GET /api/v1/v7/help/review?articleId=<id>` and reads the existing read-only `GET /api/v1/help/article?slug=<id>&locale=en|ar`. Shows EN + AR titles/sections, metadata (id/title/category/criticalSafety/status/order/comments/humanChecks), full article digest, decision, comment thread (with stale-digest note). Everything is escaped (`esc`); no unsanitised HTML is inserted. Unavailable content shows an honest per-locale note (HTTP status/code), never invented text. |
| Decision form | Rendered only when `store.writable === true` and the owner gate passes. Native `<fieldset><legend>`, labels tied with `for/id`, `<select id=v3-help-review-decision>` (approve / reject / request-changes), reviewer text input **empty, no placeholder, never auto-filled**, native `input[type=checkbox]` human attestation default **unchecked** with the Arabic phrase 「أنا إنسان راجعت هذا المحتوى بنفسي…」, optional note (maxlength 4000), digest bound from the selected article, explicit type=button Confirm. The button carries `disabled` until reviewer (2–120 chars) + a valid decision + `attestation === true`. No `<form>` wrapper, no auto submit on load/render/change; an unchecked box can never POST. |
| Decision POST | Only on the explicit Confirm click: `POST /api/v1/v7/help/review/decisions` with the exact allowlist `{articleId, decision, reviewer, humanAttestation: true (JSON boolean), note?, expectedArticleDigest?}`. Empty optional fields and invalid/absent digests are omitted; unknown fields are never added. On success the view is replaced by the server response (no optimistic counts), the checkbox/note/decision are reset and the typed reviewer name is kept. On 409/400/403/503 the section shows the error and sends one GET refresh; the POST is never re-sent automatically. |
| Comments | Separate explicit form (`POST /api/v1/v7/help/review/comments`, body `{articleId, reviewer, text, expectedArticleDigest?}` — **no** `humanAttestation`); comments never change status, and a successful response updates the rendered thread. |
| A11y / RTL | AR/EN text table (`HELP_REVIEW_UI_TEXT`), section `lang=ar dir=rtl` in Arabic, EN + AR help blocks each carry their own `lang`/`dir`, logical CSS only (no physical left/right properties), text-labelled status pills (not colour-only), `role=alert` errors, `role=status` notices, `aria-busy`, `aria-describedby`, keyboard-native buttons/checkbox. Mobile ≤620 px stacks counts (2 columns) and queue (1 column); 390 px live check shows zero horizontal overflow. |

**No Help source or gate mutation:** this UI never sets `reviewed:true`, `verifiedAt` or
`verifiedBaseline`, never edits the Help source and never marks the Help gate green.
Approving one article updates only the separate review store through w838's API and the
gate stays RED in the live evidence.

## 2. Tests

### 2.1 New VM/pure tests — `apps/local-runtime/test/w841-help-review-ui.test.js` (28 pass)

Slices the real marked W841 block (pure) + drives the real v3-client.js through the shared
`_v3-client-harness.js` VM with a mocked fetch boundary.

Covers: owner single GET on Settings open + one on Refresh + no polling; signed-out / non-owner /
pending / locked blocked with zero GET/POST; legacy local owner and older signed-in runtime
(no `isInstanceOwner`) allowed; zero/in-progress/stale/approved progress counts rendered verbatim;
`writable:false` hides forms + warning + forced submit sends no POST; no auto-submit; Confirm
disabled until reviewer+decision+attestation; attestation false never POST; exact POST allowlists
(no unknown fields; boolean true; optional note/digest omitted/admitted); 409 stale → error +
one GET refresh + no retry; 400 placeholder reviewer error displayed; successful decision renders
server response; comment POST has no `humanAttestation`, never changes status; article selection
+ EN/AR help content; unavailable help content honest; hostile escaping; Arabic RTL; no green
when ready=false; 403 section-local recovery; Settings re-render does not re-fetch.

```
node --test --test-reporter=spec apps/local-runtime/test/w841-help-review-ui.test.js
# tests 28 · pass 28 · fail 0
```

### 2.2 Opt-in live Chromium smoke — `apps/local-runtime/test/w841-help-review-ui-live-e2e.test.js`

Default skipped. Run with:

```
SHALL_W841_HELP_REVIEW_UI_E2E=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_W841_HELP_REVIEW_UI_E2E_SCREENSHOT_DIR=reports/evidence/help-review-ui-r241/screenshots \
SHALL_W841_HELP_REVIEW_UI_E2E_EVIDENCE=reports/evidence/help-review-ui-r241/live-smoke.json \
node --test apps/local-runtime/test/w841-help-review-ui-live-e2e.test.js
# tests 1 · pass 1
```

Live scope: temp file SQLite + fresh temp dataDir + dynamic loopback port + loopback test IdP
signed-in instance owner; **temp COPIES** of `docs/help/shall-help.v1.json` and
`docs/help/review/help-review-state.v1.json` passed through `createApp({ helpSourcePath,
helpReviewStorePath })`. The real source and real review store are only hashed, never written.
The reviewer/note/comment are **synthetic test fixtures in a temp store** and are explicitly
labelled so; this is **NOT a real human review decision** and not a full L4 run.

Live checks (all asserted): exactly one real 200 GET on Settings open (no query); no polling;
RED gate/source reviewed false; 18/18 pending; 18+12 rows; no form before selection;
selecting `emergency-stop` → one GET `?articleId=emergency-stop` + two real
`/api/v1/help/article` GETs (EN/AR), content rendered; reviewer empty/no placeholder, checkbox
unchecked, Confirm disabled; checkbox gates enable; 400 ms after checking does not POST;
unchecking disables + no POST; explicit click → exactly one decision POST with exact body
`{articleId:'emergency-stop', decision:'approve', reviewer:'W841 Synthetic Reviewer',
humanAttestation:true, note:'Synthetic live smoke — temp store only',
expectedArticleDigest:'53c500d2…'}`, response 200, counts 1 approved / 17 pending (critical),
article approved, gate still `false` and source `reviewed:false`, checkbox/note reset; comment
form → POST with `{articleId, reviewer, text, expectedArticleDigest}` and **no**
`humanAttestation`, thread rendered, status/count unchanged; Refresh → one more GET with
`articleId`; Arabic reload → `html dir=rtl`, section `lang=ar dir=rtl`, Arabic labels,
no green; 390 px Arabic + English → no horizontal overflow; signed-in non-owner session →
`data-help-review-blocked="non_owner"`, zero new review requests; zero external network
requests (the only other loopback port is the loopback test IdP); real source+store bytes
identical before/after; only the temp store copy hash changed; 8 screenshots + SHA-256.

Evidence: `reports/evidence/help-review-ui-r241/live-smoke.json`,
`reports/evidence/help-review-ui-r241/screenshots/` (8 PNG),
`reports/evidence/help-review-ui-r241/README.md`.

### 2.3 Regression runs

- All 33 pre-existing Help-related test files + the new W841 test were run:
  only the **5 expected v3-client pin tests** fail because `v3-client.js` moved
  (w678 pin refresh required):
  `v10-h08-help-ui-inventory-validation.test.js` (SW-527 validation evidence),
  `v10-help-new-ui-triggers.test.js` (SW-527 pins), `v10-help-pwr-v145-independent.test.js`
  (AUDIT-01 source identity + AUDIT-09 H08 inventory), and `v7-help-pwr-v144.test.js`
  (current v3-client identity).
- Settings/owner-gate regressions passed: `v65-settings-ux`, `v65-settings-registry`,
  `v65-rtl-settings-ui`, `v7-controls-ui`, `v10-p010-release-provenance-ui`,
  `v10-p108-context-quality-ui`, `v10-p108-project-health-ui`, `v10-stop-control-ui`,
  `v10-w761-owner-only-load-gating`, `v10-r02-account-security-owner-api`,
  `w834-token-accounting-ui`, `v10-ux-help-search`, `v10-help-ui-wire`,
  `v10-help-ui-scope-wiring`, `v10-h01-help-runtime`, `help-review-api` (w838, 18 pass).

## 3. Stats / hashes for the w678 pin refresh

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `apps/local-runtime/src/v3-client.js` | **37,728** | **3,130,037** | `5753e06f035d044ba233fb5057950ab705398dd7f9672a2d7ca9e5cf149a9a24` |
| `apps/local-runtime/src/v3-style.css` | **2,630** | **215,442** | `6ee5c03e62096d98b1a1448bed3c2e22a3cd734e2fe864e55ccdf8f1455e38ff` |
| `apps/local-runtime/src/app.js` | unchanged | — | `ba990710edc82766076752ace4e51b125f5f04a23ef5e228ec13b72c0056129b` |
| `docs/help/shall-help.v1.json` | unchanged | 624,421 | `0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f` |
| `docs/help/review/help-review-state.v1.json` | unchanged | 7,728 | `ce055f515e72c442e2c53984bc2cc1454aeba5a56dd668f29be23040adee2beb` |

Before this wave: v3-client was 36,574 lines / 3,061,370 B / `5c9922dd…`.
`git diff --stat`: v3-client.js +1154 lines (insert-only except the modified settings /
input / change / click hook lines), v3-style.css +92 lines (append-only).
No pins/R01 edits made here — w678 must refresh its `v3ClientSha256` / bytes / lines literals.

## 4. Limits and residual

- **D-02 remains open** (0/18 real human reviews). No real review store event was recorded;
  the live smoke wrote only a temp copy, explicitly labelled synthetic. Help source
  `reviewed:false` and `helpGate.ready:false` remain unchanged.
- **Not run:** full L4; H08 live Chromium inventory. The new controls add to the rendered
  control denominator and are intentionally not in the static help-hook table, so H08
  counts change on the next opt-in inventory refresh (w678/H08 follow-up).
- **Pins:** the 5 Help pin assertions above expect old v3-client bytes/hash; they fail
  until w678 refreshes them (not modified here by instruction).
- **Settings search:** the new card is not added to the settingsRegistry search index
  (adding a section would move pinned 15-card counts and registry hashes). It is hidden
  while a settings search filter is active, as other non-indexed panels are.
- **Live filesystem state:** the run copies the real source and store into the temp dir via
  `createApp` seams; it never writes the repo path. The real store's `writable` flag was
  thus not exercised live in read-only mode — `writable:false` is covered by VM tests.
- **Local env only:** untracked `node_modules` symlinks were created in the worktree to
  resolve workspace packages for the live run (`node_modules/` is gitignored; not committed).
