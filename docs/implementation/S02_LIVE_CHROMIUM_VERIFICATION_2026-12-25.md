# S-02 live Chromium verification — dedicated Approvals view

> **Status:** PASS (live, synthetic) · **Tree:** `tree-5b69afa374319480` · **Task:** S-02 LIVE BROWSER VERIFY · **Worker:** `w760-s02-live`
> **Branch:** `swarm/s02-live-browser-verify` · **Worktree:** `.worktrees/worker-760-s02-live`
> **Base (verified):** `origin/main` at `676ea6d4fc12d171b95a03b35113fcf3bfda35cc` · **Run:** 2026-12-25 19:29:38–19:30:29 GST (`15:29:38Z`–`15:30:29Z`)
> **Result:** 1 live test, **1 pass / 0 fail**, 17 evidence groups, 16 screenshots. No product code or existing tracked evidence/test file was edited.

S-02's dedicated `view=approvals` panel was driven in real headless Chromium against the v3 shell and a temp in-memory runtime: signed-in owner session, seeded approval rows, real `GET /api/v1/approvals` reads and real `POST /api/v1/approvals/:id/decide` writes. All functional checks passed; one **low, non-blocking accessibility observation** is recorded below.

## What was verified

| Area | Live result | Evidence key |
|---|---|---|
| Deep link `?workspaceId=…&view=approvals` | Approvals view loaded, `h2` "Approvals", all 10 seeded rows, statuses equal `GET /api/v1/approvals`; KPI strip and chip counts equal API truth; `All 10`. No document overflow at 1440×900. | `checks.deepLinkLoad` |
| Statuses / filters | Clicked All, Pending, Approved, Rejected, Expired, Invalidated; each filtered row set, `aria-pressed`, and count matched API truth; chip counts stay global across status filters. | `checks.statusFilters` |
| Keyboard chip navigation | ArrowRight `all→pending→approved`, ArrowLeft back, End→invalidated, Home→all; focus and rows followed the chip. | `checks.keyboardChipNavigation` |
| Search / redaction search | Search matched by text (`42 with token` → the approve row only); searching the raw synthetic secret yielded the no-match state (0 rows, pending chip 0) while KPI strip stayed global; Escape cleared and kept focus; "redacted" matched the redacted operation text. | `checks.search` |
| Workspace / scope filters | Workspace select includes both real workspaces (`S02 Live Secondary Workspace` named) plus the "Workspace not recorded" bucket; selecting secondary returned 2 rows; `scope\|step\|crit_b` returned 1; Clear restored all filters and disabled itself. | `checks.workspaceScopeFilters` |
| Detail modal | `#v3-modal-box` `role=dialog` + `aria-modal=true`; app inert; focus starts on the modal box; operation detail/kind/requester/workspace/scope/permission not-recorded risk/environment/cost/alternatives/rollback/digest/revision/criterion hash/binding/timeline (4 items) all present; digest equals the create response. | `checks.detailModal` |
| Redaction | Rendered list + detail + confirm contain `token=[redacted]`, `password: [redacted]`, `[redacted email]`; raw synthetic token/password/email and the payload-only secret are absent from the rendered DOM. | `checks.detailModal`, `checks.approveFlow` |
| Focus trap + Escape | Shift+Tab from modal box wraps to the last focusable (`v3-approval-detail-close`); Tab wraps to the first (`v3-approval-reason`); Escape closes and restores focus to the row opener; app `inert`/`aria-hidden` cleared. | `checks.detailModal` |
| Approve flow | Detail → `Approve…` → confirm names operation/scope/digest/revision, reason `none entered` → `Confirm approve`; real decide returned approved; notice "Decision recorded for …: approved → approved"; API row `approved`, `decided_by = owner`, `decided_at` set; focus lands on the row's opener; counts update (pending 5, approved 2, actionable 4). | `checks.approveFlow` |
| Reject + reason flow | Filled the reason textarea → `Reject…` → confirm shows the exact reason → `Confirm reject`; API row `rejected` with owner actor; audit rows `approval.decision_note.reason` equals the reason and `approval.rejected` exists; notice names the rejected row; counts update (pending 4, rejected 2, actionable 3). | `checks.rejectReasonFlow` |
| `canDecide` gating | Pending `schedule.run_now` row owned by another schedule owner: UI row "Pending — this account cannot decide it."; detail has **0** decide buttons and the exact blocked reason. Direct API decision refused **403 `approval/owner-only`** and the row stayed pending. | `checks.gating.canDecideFalse` |
| Expired row | Short-TTL row swept to `expired` by the real list read; badge/status expired; detail has **0** decide buttons and "Expired — no decision is offered." | `checks.gating.expired` |
| Polling | While visible, a background `GET /api/v1/approvals` poll was observed (13.17 s interval after earlier reads). With `document.hidden`/`visibilityState` overridden + `visibilitychange` dispatched (see limit): 16 s → **0** fetches. On visible: **1** re-read. After leaving the view to Action Required: 16 s → **0** fetches. | `checks.polling` |
| Action Required integration | `Review in Approvals` links equal the real `/api/v1/inbox` approval-source items (4); no bare resolve button on approval-source rows; clicking `Review in Approvals` routes to `view=approvals` and opens that approval's detail; header "Approval inbox" also routes to the loaded list. | `checks.actionRequiredIntegration` |
| 390×844 mobile | `document`/body/view horizontal overflow **0**; toolbar stacks to 1 column; max card right 378 ≤ 390; action buttons min-height 38 px. Detail modal box 20–370 (350 px), 2 decide buttons (40 px), close 40 px; confirm modal fits, submit 40 px; backing out via "Back to details" changed nothing. | `checks.mobile390` |
| Light/dark tokens | `dataset.theme=dark` (same attribute the app theme switch sets): body background `rgb(244,243,239)` → `rgb(20,22,20)`, card background changes, `--surface`, `--surface-2`, `--line`, `--muted` all resolve differently; dark list + approved detail screenshots captured; detail of approved row exposes no decision buttons. | `checks.themeTokens` |
| Error / network audit | `pageErrors 0`, `consoleErrors 0`, `serverErrors 0`, `requestFailures 0`, non-loopback requests blocked **0**; final live API counts `all 10 / pending 4 / approved 2 / rejected 2 / expired 1 / invalidated 1 / actionable 3`. | `checks.finalAudit` |

## Synthetic runtime and data (no real accounts, no spend)

- **Runtime:** `createApp({ dbPath: ':memory:', dataDir: <fresh tmp dir>, autoStartScheduler: false, authTestIdp })`, **70 migrations** applied, served on a dynamic `127.0.0.1` port. Node `v24.15.0`, darwin arm64.
- **Browser:** `playwright-core 1.66.1` → headless Chromium `161.0.8219.4` (cached `chromium-1260`). `node_modules` was cloned (APFS copy, ignored) from the sibling `lead-local-first` worktree after confirming both `package-lock.json` files share SHA-256 `a1dea3f4…`; no install/network was performed.
- **Auth:** the real `/v3` landing → `[data-auth-action="signin"]` → gated loopback test IdP (`startLoopbackTestIdentityProvider`, `SHALL_TEST_ONLY_IDP=1` only around IdP start) → signed-in owner route carries `workspaceId`; a loopback session cookie was used for the direct API truth reads/seeds. Owner name/email are synthetic (`S02 Approvals Live E2E Owner`, `…@shall.test`).
- **Isolation:** the browser context blocks every non-loopback request (audit `externalRequests: []`); the runtime receives no live credentials or real data. No approval executor exists or ran — decisions only update `approvals` + audit rows.
- **Seed:** 10 approvals created via the real `POST /api/v1/approvals` with synthetic context, bound to a synthetic workspace/project/goal (`crit_a`, `crit_b`): pending×6 (5 decidable, 1 `schedule.run_now` owned by another schedule owner), approved×1 (seeded via decide), rejected×1 (seeded via decide), expired×1 (25 ms TTL swept by the real list read), invalidated×1 (real decide with wrong digest → 409 `approval/digest-mismatch`). The only DB fixture tweak flipped `requested_by` of the `schedule.run_now` row to `usr_s02_other_schedule_owner` to exercise the server's own canDecide rule. `counts before: pending 6 / approved 1 / rejected 1 / expired 1 / invalidated 1 / actionable 5`.

## Low, non-blocking observation (not fixed here — read-only task)

**Keyboard chip Arrow indexing uses the active filter, not the focused chip.** `handleApprovalsKeydown` computes the next index from `state.approvalsStatus`. If a keyboard user Tabs to a non-active chip (e.g. Pending while All is active) and presses ArrowRight, the filter moves to Pending (after All) rather than Approved (after the focused Pending). Observed live and recorded as `checks.keyboardFocusIndexObservation` (`severity: low / non-blocking accessibility polish`). Normal flow from the active chip works (ArrowRight/Left/Home/End verified). No product edit was made; a follow-up might index from `target.dataset.approvalStatus`.

## Artifacts

- Live test: [`apps/local-runtime/test/s02-approvals-live-e2e.test.js`](../../apps/local-runtime/test/s02-approvals-live-e2e.test.js) — opt-in via `SHALL_S02_APPROVALS_LIVE_E2E=1`; default run reports **1 skipped** (`# opt-in S-02 approvals live Chromium E2E…`).
- Evidence JSON: [`reports/evidence/s02-approvals-live-e2e-2026-12-25.json`](../../reports/evidence/s02-approvals-live-e2e-2026-12-25.json) — `ok: true`, `gitHead: 676ea6d4…`, 17 checks, 16 screenshots.
- Screenshots: [`reports/screenshots/s02-approvals-live-2026-12-25/`](../../reports/screenshots/s02-approvals-live-2026-12-25/) (new directory, 16 PNGs, 3.3 MB):

| Screenshot | Shows |
|---|---|
| `01-desktop-light-approvals-list.png` | Deep-linked Approvals view at 1440×900, 10 seeded rows, KPI + chip counts |
| `02-desktop-light-status-pending.png` | Pending filter active (6 rows before decisions) |
| `03-desktop-light-search-redacted.png` | Text search narrows to one row; redacted context visible on card |
| `04-desktop-light-detail-pending.png` | Pending detail modal: full fields, redacted operation detail, digest, timeline |
| `05-desktop-light-confirm-approve.png` | Approve confirmation naming operation/scope/expiry/risk/digest |
| `06-desktop-light-after-approve.png` | Approved state + notice + updated counts |
| `07-desktop-light-confirm-reject-reason.png` | Reject confirmation with the typed reason |
| `08-desktop-light-after-reject.png` | Rejected state + notice + updated counts |
| `09-desktop-light-nondecidable-detail.png` | canDecide=false detail, no decision controls |
| `10-desktop-light-expired-detail.png` | Expired detail, no decision controls |
| `11-desktop-light-action-required.png` | Action Required approval-source rows with "Review in Approvals" |
| `12-mobile-390-approvals-list.png` | 390×844 list, one-column toolbar/KPIs, no overflow |
| `13-mobile-390-detail.png` | 390×844 detail modal fits viewport, 2 decide buttons |
| `14-mobile-390-confirm.png` | 390×844 approve confirmation reached from mobile detail (then backed out via "Back to details") |
| `15-desktop-dark-approvals-list.png` | Dark tokens on the same view |
| `16-desktop-dark-detail-approved.png` | Dark detail of an approved row; no decision buttons |

## Reproduce

```bash
cd .worktrees/worker-760-s02-live
SHALL_S02_APPROVALS_LIVE_E2E=1 \
SHALL_S02_APPROVALS_LIVE_E2E_SCREENSHOT_DIR=reports/screenshots/s02-approvals-live-2026-12-25 \
SHALL_S02_APPROVALS_LIVE_E2E_EVIDENCE=reports/evidence/s02-approvals-live-e2e-2026-12-25.json \
node --test --test-reporter=spec apps/local-runtime/test/s02-approvals-live-e2e.test.js
```

## Supporting checks at the same HEAD

- `node --test apps/local-runtime/test/s02-approval-panel-ui.test.js` → **12 pass / 0 fail** (VM/static S-02 suite).
- Default run of the new live file → **1 skipped** (opt-in gate works; no live browser started).
- `node --check apps/local-runtime/test/s02-approvals-live-e2e.test.js` → pass.
- Existing `v7-approvals-ui-live-e2e.test.js` (with evidence/screenshots written under `/tmp` only) → **1 pass** in 3.2 s before the S-02 live run; confirms the older Mission Control approvals live lane still works on this HEAD.
- `git diff --check` → pass (see commit handoff). No pin/R01/Help manifest or existing evidence files were refreshed or changed.

## Limitations

- Headless Chromium desktop 1440×900 + 390×844 viewport emulation only: no physical phone, real screen-reader/assistive-technology pass, or real touch input is claimed.
- **Visibility was simulated**: headless Chromium kept every page `visible` across pages (verified with a two-page probe and `Page.setWebLifecycleState`). The test overrides `document.hidden`/`document.visibilityState` and dispatches a real `visibilitychange`, exercising the app's real handler and timer clear/re-arm path; a physical tab switch is not claimed.
- Redaction is verified at the rendered-DOM/search boundary (raw synthetic secrets absent from list/detail/confirm HTML and raw-secret search returns no match). No claim is made about JS heap/process memory, since the API still returns the decorated context text to the client and the normalizer stores it before render-time redaction.
- Light/dark theme was exercised by setting the same `documentElement.dataset.theme` attribute the app switch writes; the Settings → Appearance UI path was not clicked.
- No pixel-diff baseline is asserted; screenshots are evidence only. Error/retry banner and backend-refusal-after-confirm flows are covered by the S-02 VM suite, not re-driven live here. Unknown/`other` status buckets cannot be produced through the real `approvals` CHECK constraint. `revoked` is intentionally a disabled "not recorded" chip.
- Real accounts, Keychain, external network, paid providers, deployment, full L4, pins/R01 edits and w759's branch were not touched. Existing pinned-digest tests were not refreshed; this lane does not claim they are green.
