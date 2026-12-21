# V6.4 / V6.5 final gap review — 2026-12-22 (at `bfb8c24`)

**What this is:** the current evidence judgement and row crosswalk at integration tip `bfb8c24`. It supersedes, for status purposes, `V6_ACCEPTANCE_AUDIT_2026-12-22.md` (written at `85732fe`) and `V6_REGISTER_RECONCILIATION_2026-12-22.md` (written at `01fabc8`); both remain historical records at their own baselines.

- **Repo:** ShallControlCenter · **branch:** `swarm/v65-register-refresh` · **worktree:** `.worktrees/worker-99-register-refresh`
- **HEAD:** `bfb8c248ccb236e342f817e5286a91705578d720` (`bfb8c24`) · **Timeline:** tree `tree-4f4d64d567ae884a`, task `v65-register-refresh`
- **As of:** 2026-12-22 03:01 Asia/Dubai
- **Scope:** documentation only — this new file plus edits to `V6_4_ACCEPTANCE_REGISTER.md`, `V6_5_ACCEPTANCE_REGISTER.md` and `V6_OWNER_REPORT.md`. No code, test, evidence, migration or `CURRENT_CHECKPOINT.md` change.
- **Inputs:** both registers, the owner report, `CURRENT_CHECKPOINT.md` CP-239–CP-244, the w89/w90/w92/w94/w95/w96/w97/w98 workstream handoffs, the evidence JSONs/screenshots under `reports/`, the test files at HEAD, and fresh default-suite plus nine opt-in E2E runs at `bfb8c24` (this review).

## 1. Verdict at a glance

**Not complete — 8/79 rows meet their full requirement unconditionally, plus D01 as Passed\*.** V6.4 now has **3 Passed rows** (A06 sharing, O03 repairs, O04 emergency), D01 stays Passed\* with its caveats, and V6.5 still has **0 fully Passed categories**. The plugin matrix is unchanged: 5/40 live verified (this machine only), 35 configuration required.

| Scope | Rows | Passed | Passed* (conditional) | Partial | Pending | Blocked |
|---|---:|---:|---:|---:|---:|---:|
| V6.4 acceptance (A/D/U/O) | 30 | 3 | 1 (D01) | 16 | 7 | 3 |
| V6.5 acceptance categories | 9 | 0 | 0 | 7 | 2 | 0 |
| V6.5 plugin matrix | 40 | 5 (machine-local) | 0 | 0 | 35 | 0 |
| **Total** | **79** | **8** | **1** | **23** | **44** | **3** |

- **V6.4 by area:** A 1 Passed / 6 Partial / 1 Pending / 2 Blocked; D 1 Passed\* / 4 Partial / 3 Pending; U 4 Partial / 2 Pending; O 2 Passed / 2 Partial / 1 Pending / 1 Blocked. That is 3 + 1 + 16 + 7 + 3 = 30.
- **V6.5 categories:** 0 Passed, 0 Passed\*, **7 Partial** (Inline queue, Goals, Plugin inventory, Browser authentication, Local tools, Isolation, Navigation and appearance) + **2 Pending** (Concurrency, Recovery).
- **Plugins:** **5 Live verified (machine-local)** — Docker, Git, Playwright, SQLite, Ollama — plus **35 Configuration required** (33 SaaS fixture-only, Kubernetes with no current context, Blender with no executable). `ICON_PACK.bundled=false`.
- **Changes this review:** three evidence-backed promotions — **A06 Pending → Passed**, **O03 Partial → Passed**, **O04 Partial → Passed** — and one **V6.5 Isolation Pending → Partial**. **A05 stays Partial** with refreshed text. No downgrades; every other status is unchanged from the w91 reconciliation.

**Why A05 is still Partial and not Passed:** explicit account shares now gate workspaces, projects, conversations, prompts and goals end to end (B sees only the granted workspace/project; unshared and cross-tenant reads are 404; write/execute require their granted actions), but the remaining resource families still fall to the instance-owner-only default deny and there is no complete per-principal matrix over reads/writes/search/counts/files/conversations/games/queues/audit/exports/events or a similar-name same-org/provider-account matrix. Per-user execution isolation (A09) is still unbuilt.

**What still blocks full acceptance (unchanged):** real Google OAuth client + account (A02), physical phone/cellular (A10, O05), owner-proof/link HTTP+UI (A04), per-user execution isolation (A09), the remaining native lifecycle/permission/accessibility surfaces, real app-bundle update/install, and 35 plugin configurations. Details in §4.

## 2. What changed since `01fabc8`

All merges below are on the integration tip; each was read in the handoff + tests + evidence at HEAD.

| Merge commit | Workstream | What landed | Evidence | Rows affected |
|---|---|---|---|---|
| `4c35f4a` | w91 | reconciled registers + crosswalk at `01fabc8` (superseded for status by this review) | `V6_REGISTER_RECONCILIATION_2026-12-22.md` | — |
| `edbab1f` | w90 | live Chromium emergency-controls E2E (opt-in) | `v64-emergency-e2e.test.js` 1; `reports/evidence/v64-emergency-e2e-2026-12-22.json` ok, 6 screenshots | O04 |
| `20b70bb` | w89 | repair preview/apply/audit HTTP routes + `repairExecutor` (collector, TOCTOU re-observe, verified backups, separate audit DB, owner-only gate) | `v64-repair-api.test.js` 8 | O03 |
| `ef93928` | w94 | migration `0064_v64_resource_shares.sql` + `ResourceShareService` + bound `shareProvider` | `resourceShares.test.js` 9 | A06, A05 |
| `dc52cf9` | w92 | Diagnostics & safe repairs UI + live Chromium repair E2E | `v64-repair-ui.test.js` 16; `v64-repair-live-e2e.test.js` 1; `reports/evidence/v64-repair-live-e2e-2026-12-22.json` ok, 7 screenshots | O03 |
| `2d5ccdd` | w96 | Settings → **Sharing & access** card (6 shareable types, exact account, actions, expiry, revoke + reason, audit) | `v64-shares-ui.test.js` 10 | A06 |
| `00359e3` | w95 | share routes `GET/POST /api/v1/shares`, `POST /:id/revoke`, `GET /audit`; `ResourceShareService` + `shareProvider` wired into `PrincipalAuthorizationService`; shared workspace read fallback | `v64-shares-api.test.js` 4 | A06, A05 |
| `55fdc88` | w97 | live Chromium two-account (loopback IdP) sharing E2E + fix of the audit response field (`{shareId, events}` vs `{entries}`) | `v64-shares-live-e2e.test.js` 1; `reports/evidence/v64-shares-live-e2e-2026-12-22.json` ok, 5 screenshots | A06, Isolation |
| `ef648ee` | w98 | conversation shared routes; share-action delegation guard (requester must hold the requested actions); shared read/write/execute matrix | `v64-shares-shared-write.test.js` 5 | A06, A05, Isolation |
| `bfb8c24` | w99 | this review + register/owner-report refresh | this file | counts/headers |

**Documentation corrections made in the same pass:** the stale "no HTTP route/collector/executor/UI" text for O03 (it predated w89/w92), the "VM/mocked fetch only" text for O04 (it predated w90), the "Pending — membership isolation UI/streams pending" text for A06 (it predated w94–w98), the old A05 text that said no sharing/membership model existed, and the baseline/header counts in both registers and the owner report.

## 3. Fresh verification at `bfb8c24` (this worktree)

### Default suite

```
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1569 · pass 1558 · fail 0 · skipped 11 · exit 0 · 43.6 s   (Node v24.15.0, macOS 27.0.1 arm64)
```

The 11 skips are the nine opt-in suites listed below (each skipped by default) plus the vendored `cezar` submodule test and the optional legacy Playwright probe. No acceptance-critical opt-in is hidden from this list.

### Nine opt-in E2E suites, re-run green at `bfb8c24`

```
SHALL_V64_REPAIR_E2E=1        node --test apps/local-runtime/test/v64-repair-live-e2e.test.js      → 1/1 pass ·  3.3 s · 7 screenshots
SHALL_V64_EMERGENCY_E2E=1     node --test apps/local-runtime/test/v64-emergency-e2e.test.js        → 1/1 pass ·  4.8 s · 6 screenshots
SHALL_V64_SHARES_E2E=1        node --test apps/local-runtime/test/v64-shares-live-e2e.test.js       → 1/1 pass ·  2.3 s · 5 screenshots
SHALL_V65_QUEUE_E2E=1         node --test apps/local-runtime/test/v65-queue-browser-e2e.test.js     → 1/1 pass · 11.9 s · 13 screenshots
SHALL_V64_UPDATES_E2E=1       node --test apps/local-runtime/test/v64-updates-apply-e2e.test.js     → 3/3 pass ·  5.9 s · 9 screenshots
SHALL_V65_CONNECTIONS_E2E=1   node --test apps/local-runtime/test/v65-connections-live-e2e.test.js  → 1/1 pass ·  4.1 s · 7 screenshots
SHALL_V65_LIVE_UI_E2E=1       node --test apps/local-runtime/test/v65-live-ui-e2e.test.js           → 1/1 pass · 13.5 s
SHALL_V64_CHANNEL_ISOLATION=1 node --test apps/local-runtime/test/v64-channel-isolation.test.js     → 3/3 pass · 58.8 s
SHALL_V64_COLD_GUI=1          node --test apps/local-runtime/test/v64-stable-package-cold.test.js   → 2/2 pass · 35.9 s
```

- Evidence/screenshot output for these fresh runs was redirected to `/tmp/w99-e2e/` (not to tracked paths); no committed evidence JSON or screenshot was overwritten. The committed evidence JSONs remain the workstream-run artifacts (w90/w92/w97 etc.) and are cited below.
- The fresh repair run again observed preview `c88798ae…` → real 409 stale → fresh apply `043c5fde…` applied+verified, 4 backups verified, owner DB byte-identical. The fresh emergency run again drove `stop_current_task requested→confirmed→resumed` + `pause_workspace confirmed→resumed`, a 700 ms queue freeze with 31 `scheduler.tick_failed` ticks. The fresh shares run again drove owner UI create read share + audit + revoke, B's shared-only sidebar, and B's access loss on the next request.
- These fresh runs establish that the merged tip `bfb8c24` (not only the worker branches) passes every opt-in suite on this machine. They do **not** expand any claim below (no real Google, no real vendor OAuth, no physical phone, no native WKWebView/notification/screen-reader observation, no Dock-pin click).

## 4. Claims the evidence still does not support

1. **Real Google OAuth has never been exercised.** Every auth/share/connection live run uses the gated loopback test IdP (`SHALL_AUTH_TEST_IDP`, `SHALL_AUTH_TEST_DATA`); `SHALL_GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI` remain placeholders. A02 is **Blocked**; A01/A03/A07/A08 and Browser authentication rest on loopback-IdP evidence. A06's new Passed status is for exact-account sharing under the gated loopback IdP; it is **not** a real-Google sign-in claim.
2. **Plugin live coverage is still 5/40 and machine-local.** Docker (server 29.9.3) and Ollama (127.0.0.1:11434 answering) are environment-dependent; Playwright needs cached Chromium 1260; git/sqlite are local read-only probes. The 33 SaaS rows have no live credential or live call (fixtures only). Icons are not bundled.
3. **No actual Dock pin was clicked.** D02 stays Partial: the evidence is a LaunchServices cold reopen (`open -n`) / CP-233 text, not a pinned-Dock click; the actual Dock target is still the owner's old Chrome shortcut and needs a manual re-pin.
4. **No real native permission, screen-reader or WKWebView observation exists.** No live macOS notification prompt/banner/lock-screen/click; no VoiceOver run; no captured native WKWebView window; no real Finder/screenshot permission flow. U03 Partial, U04 Pending, U06/Navigation Partial.
5. **No full execution HTTP coverage for shared accounts.** `/api/v1/execute/:workItemId` remains instance-owner-only. Shared `execute` is proven by `assertExecutionTarget` at the service layer plus a real HTTP `POST /api/v1/prompts/:id/send-now` claim (controlled worker, no model call). Legacy shared writes still attribute `initiatingUserId`/goal owner to the instance owner, not B.
6. **Recipient "Shared with me" API/UI merged w100 (8 tests; VM UI, no live Chromium for the new tab); no in-place share edit, no list pagination.** Share changes are revoke + create; expiry is query-time (no sweeper); share ids are not bearer tokens and there are no public links.
7. **Updates are still a temp managed install with a local candidate directory** and compatible schema 1→1: no downloader/signature verification/network, no real app-bundle updater/install built; active-task gate seeds a temp DB row with the scheduler off. D08 Partial.
8. **Repair has no automatic/background path.** The owner calls preview then apply; the live E2E drives real filesystem fixtures, routes, executor, backups and audit DB but takes diagnostics from the `createApp` seam (one synthetic allow-listed port-conflict manual guidance) and PID liveness from an injected probe; auth is unconfigured single-owner local mode; 1440×900 only. TOCTOU is narrowed (re-observe + per-mutation lstat/realpath checks), not mathematically eliminated. The `rotate-log` fingerprint is name-only (executor re-observes; recorded observation, not a stale-plan trigger).
9. **Emergency live coverage drove two controls end to end.** `stop_current_task` and `pause_workspace` were driven in the live browser; the other five controls/scopes are covered by the UI matrix (labels/scopes/warnings) plus the w71 API suite (each control/scope, tenant isolation, idempotency). The live browser used the deterministic gate worker and unconfigured single-owner auth; no physical mobile device (390×844 emulation only).
10. **Sharing live browser coverage is a read-only workspace share to B.** Shared `write`/`execute` and cross-tenant C exclusion are HTTP-level (w98 5-test matrix; w95 API), not browser-driven. The live browser is 1440×900 headless; a read-only recipient's page still makes optional workspace-scoped background requests that return 403 (not part of the shared read path; recorded as a limit).
11. **V6.5 gaps unchanged:** no stream/transcript assertion or real-model run for Inline queue; complete/archive/history route missing for Goals; no cross-mode/workspace restriction or disable-pending-call for Local tools; no similar-name matrix over search/notifications/tools/history/drafts for Isolation; no screen-reader/high-zoom/idle/native WKWebView matrix; Concurrency and Recovery are still Pending.
12. **D01 stays Passed\*:** ad-hoc signed / no notarization; temp HOME not `/Applications`; separate headless-Chrome DOM evidence not a native WKWebView capture; one arch.

## 5. Row crosswalk — V6.4 acceptance (30)

| ID | At `01fabc8` | At `bfb8c24` | Evidence at `bfb8c24` / remaining limit |
|---|---|---|---|
| A01 | Partial | Partial | w47 UI 18 + loopback-IdP Chromium smoke; w97 adds a fresh two-account loopback sign-in (owner + recipient). Real Google absent; no full native/physical keyboard matrix. |
| A02 | Blocked | Blocked | No live Google evidence; `SHALL_GOOGLE_*` placeholders; needs owner OAuth client + redirect + real account + native observation. |
| A03 | Partial | Partial | authIdentity 14, auth runtime 11, route gate 4; loopback verifier only; no real Google/offline live path. |
| A04 | Partial | Partial | Migration 0062 + AccountMigrationService 12; pre-migration backup evidence. **Still no HTTP owner-proof/link route or UI**, no live-IdP migration, no real owner data migrated. |
| A05 | Partial | **Partial** (text refreshed) | Auth gate 4 + principalAuthorization 15 + w98 conversation routes; sharing now exists end to end: w95 4, w97 live 1/1 (B sees only the shared workspace/project/prompt; unshared 404; write 404; shares 403), w98 5 (read/write/execute/revoke/expiry/cross-tenant C). **Still missing:** per-principal matrix over search/counts/files/games/queues/audit/exports/events; workspaces/projects/conversations/prompts/goals/shares are the wired families, the rest stay instance-owner-only fallthrough; no similar-name same-org matrix; A09 execution isolation unbuilt. |
| A06 | Pending | **Passed** (was Pending) | w94 migration 0064 + ResourceShareService 9; w95 share routes + shareProvider 4; w96 Sharing & access UI 10; **w97 live two-account Chromium 1/1 pass** (`v64-shares-live-e2e-2026-12-22.json` ok, 5 screenshots): A creates exact-account read share + expiry via UI, audit create, B sees only shared workspace/project/prompt and cannot write/read unshared or manage shares, A revokes with reason, B loses access on the very next request; w98 5-test matrix adds shared read/write/execute, revoke/expiry immediate, cross-tenant C 404, share-action escalation refused. Fresh re-run at bfb8c24 1/1. **Limits:** loopback test IdP only (not real Google); browser covers the read-only workspace share; write/execute/C exclusion are HTTP-level; no my-shares recipient view (w100 pending), no in-place edit. |
| A07 | Partial | Partial | w47 auth-epoch UI 18, server gate; no real two-account mid-stream/detached/job browser test; real Google absent. |
| A08 | Partial | Partial | w54 lock/re-auth/sessions 5; w47 UI 18; connection UI/live E2E; device revoke + provider disconnect UI exist. No single real-browser lock→reload→re-auth/recovery E2E; no real Google re-auth. |
| A09 | Pending | Pending | No per-user execution isolation; gate covers HTTP resources only. |
| A10 | Blocked | Blocked | Remote-relay pairing tests 26; physical phone/cellular + identity-bound session pending; no real Google account for denial. |
| D01 | Passed* | Passed* | Cold GUI 2/2 pass at bfb8c24 (35.9 s); `v64-stable-package-cold-2026-12-21.json` pass; ad-hoc only, no notarization, temp HOME, headless DOM evidence, one arch. |
| D02 | Partial | Partial | CP-233 quit→LaunchServices cold reopen text; no evidence JSON; **actual Dock pin is still the old Chrome shortcut; never clicked**. |
| D03 | Partial | Partial | ops-cli 6, runtime profile 3, native/menu statics 9+9, quick-chat 9 static, remote-relay 26; no combined rapid-click/Dock+relay run. |
| D04 | Pending | Pending | Static host contracts; D01 full-quit → LaunchServices reopen; no interactive Cmd+W/hide/minimize/active-task dialog/checkpoint-at-quit observation. |
| D05 | Pending | Pending | startupPolicy 15 pure; no SMAppService/login-item wiring; no real sign-in start. |
| D06 | Partial | Partial | w70 channel isolation 3/3 pass, re-run at bfb8c24 in 58.8 s; distinct profiles/ports/DBs/PIDs/logs, cross-channel 404, independent restart, owner 3995 untouched; `v64-channel-isolation-2026-12-21.json`. Keychain/pins/login items/scheduler/prefs/WKWebView stores not verified. |
| D07 | Pending | Pending | startupPolicy 15 pure; host auto-recovery not wired; no crash-loop test. |
| D08 | Partial | Partial | Updates apply/rollback E2E 3/3 pass, re-run at bfb8c24 in 5.9 s; `v64-updates-apply-e2e-2026-12-22.json` ok, 9 screenshots; temp managed install + local candidate + schema 1→1 only; no real app-bundle updater/downloader/signature. |
| U01 | Partial | Partial | quick-chat 9 static/source-contract; Swift compiled to temp bundle; no live hotkey/conflict/focus observation. |
| U02 | Partial | Partial | menubar 9 static + Dock menu 9 static; no live Dock/menu click. |
| U03 | Partial | Partial | notificationPolicy 36 pure; Swift opt-in wiring 7; no live macOS permission/banner/click/lock-screen; policy not wired to host. |
| U04 | Pending | Pending | capturePolicy 22 pure; not referenced from runtime/native; no UI/host wiring; no real Finder/screenshot permission flow. |
| U05 | Pending | Pending | Single WKWebView only; no multi-window/split/detach/restore. |
| U06 | Partial | Partial | w47 UI 18, sidebar UI 10, RTL/settings search 5, quick controls 6; fresh live UI 1/1 at bfb8c24 includes sidebar/theme/RTL/search incl. Sharing & access (16 sections with sharing). V6.2 registry not wired; account content English only; no full light/dark/Arabic/large-text matrix; no screen-reader. |
| O01 | Pending | Pending | No outbox/offline reconnect/dedupe implementation; V6.2 queue tests only. |
| O02 | Partial | Partial | resourceProfiles 16 pure; not wired to scheduler/model/OS; no live power facts. |
| O03 | Partial | **Passed** (was Partial) | Diagnosis read-only 5; prior health repairs 2; w88 `repairPlanner.js` 34 pure; **w89 repair API/executor 8 tests** (preview/apply/audit, 64-hex fingerprint + confirm, TOCTOU re-observe → 409, exclusive SHA-256 verified backups, allow-listed planner actions, separate `repair-audit.sqlite`, owner-only gate); **w92 repairs UI 16 VM tests + live Chromium E2E 1/1** (`v64-repair-live-e2e-2026-12-22.json` ok, 7 screenshots): preview → real 409 stale → fresh apply 5 actions all verified, 4 backups, owner DB+WAL byte-identical, audit 2 rows, 0 page errors; fresh re-run at bfb8c24 1/1. **Limits:** no automatic/background repair; live E2E uses the synthetic diagnostics seam for manual guidance + injected PID liveness; unconfigured single-owner auth; 1440 only; TOCTOU bounded; `rotate-log` fingerprint name-only. |
| O04 | Partial | **Passed** (was Partial) | w63 core 17 + w71 API 12 (7 controls/scopes, DB freeze triggers, pending→confirmed→resume, idempotency, tenant isolation); w86 UI 13 VM tests; **w90 live Chromium E2E 1/1** (`v64-emergency-e2e-2026-12-22.json` ok, 6 screenshots): real scheduler/gate worker, stop_current_task requested→409→ack→confirmed→resume, pause_workspace preserves queued and freezes dispatch 700 ms, goal stays paused after resume, banner/effects/audit match API, all 7 control/scope labels, mobile 390×844 no overflow; fresh re-run at bfb8c24 1/1. **Limits:** live browser drove 2 controls end-to-end (rest via UI matrix + API tests); deterministic gate worker (no model); live auth is single-owner local mode (tenant isolation API-level); 390 emulation only. |
| O05 | Blocked | Blocked | Remote-relay pairing 26; physical phone/cellular + identity-bound remote session pending. |
| O06 | Partial | Partial | Default suite at bfb8c24: **1561 tests / 1550 pass / 0 fail / 11 skipped** (41.7 s; V6.2 suites included). All nine opt-in E2E suites re-run green at bfb8c24 (§3). No 7-viewport/native matrix; no full native re-verification. |

### Honest release questions (updated answers at `bfb8c24`)

1. **Pinned Dock icon after Cmd+Q without Terminal?** No observed pinned-Dock click; actual Dock pin is still the old Chrome shortcut (D02 Partial).
2. **Stable without checkout/system Node?** Yes, locally staged cold launch (ad-hoc signed, not notarized; headless DOM evidence) (D01 Passed*).
3. **Sign in with Google from launch/user menu?** UI + loopback IdP only; real Google never observed (A02 Blocked; A01/A03/A07/A08 Partial).
4. **Profile click shows Settings/Account & Login?** Yes; plus Settings → **Sharing & access** (w96/w97); V6.2 settings registry not wired; account content English only (U06 Partial).
5. **Original work survived linking; another account cannot see it?** Explicit exact-account sharing is now live-verified (A06 Passed) with immediate revoke and C excluded; **owner-proof/link migration HTTP+UI is still missing** (A04 Partial), and A05 lacks the full cross-surface matrix. Do not modify live owner data until verified backup/dry-run.
6. **Background work after closing window and phone reconnect?** Not verified (O05/A10 Blocked).
7. **Restore working version after bad update?** In a temp managed install only (D08 Partial): apply 1.0.0→1.1.0 → rollback restores 1.0.0; no real app-bundle updater/downloader/signature, no cross-schema rollback.

## 6. Row crosswalk — V6.5 acceptance categories (9)

| Category | At `01fabc8` | At `bfb8c24` | Evidence at `bfb8c24` / remaining limit |
|---|---|---|---|
| Inline queue | Partial | Partial | w81 live Chromium + real `DurablePromptScheduler`/gate worker: 1 running + 3 queued, edit 409 conflict → retry rev3, delete/Undo, send-now → Parallel fork, Goal Draft→Activate→Pause→Resume, 50% verified; 1/1 pass, 13 screenshots, re-run at bfb8c24 11.9 s. **Missing:** stream/transcript assertion; draft retention VM-only; deterministic gate worker (no model/network); 1440 desktop only. |
| Concurrency | Pending | Pending | API idempotency/revision guards exist; no double-click, mobile-vs-desktop race, restart-dispatch, reconnect or ambiguous-outcome E2E. |
| Goals | Partial | Partial | Goal path in the live queue E2E; goals API 9, goals 17, goals UI 15; 50% progress/proof rendered. No complete/archive/history route; no real model round. |
| Plugin inventory | Partial | Partial | Catalog 11 (40 entries), SaaS adapters 13, local adapters 10; fresh live UI 1/1 at bfb8c24 (40 cards/8 groups; 5 ready / 34 configuration-required / 1 missing-dependency). 5/40 live verified (machine-local); 35 configuration required; icons not bundled; no per-plugin workspace restriction/disable-pending proof. |
| Browser authentication | Partial | Partial | w84 live Chromium + gated loopback IdP: sign-in → PKCE → Connected → Disconnect/revocation, denied return banner, replay/wrong-state, binding-only; 18 secret values absent; re-run at bfb8c24 4.1 s. w97 adds two-account loopback-IdP browser sign-in (owner + recipient). **No real vendor OAuth or login Keychain**; two-simultaneous flows / reconnect beyond memory not verified. |
| Local tools | Partial | Partial | `v65-playwright-live` 4/4 (default runtime, pinned 1.66.1, cached Chromium 1260), local adapters 10; fresh live UI 1/1 at bfb8c24 incl. the tools picker with 2 real git tools. Full cross-mode/workspace restriction and disable-pending-call not verified; 35 config-required plugins. |
| Isolation | Pending | **Partial** (was Pending) | **New end-to-end two-account proof:** w97 live two-account Chromium (A loopback owner, B recipient): B's sidebar lists only the shared workspace/project/prompt; unshared workspace/project 404; write 404; share management 403; revoke → next request loses access; w98 5-test HTTP matrix (read/write/execute boundaries, cross-tenant C 404, body-actor fields ignored, self-asserted identity headers rejected) + w95 4; route gate 4 + principalAuthorization 15 + plugin owner-scope tests. **Still missing:** similar-name account/workspace/provider-account matrix across search/notifications/tools/history/drafts. |
| Navigation and appearance | Partial | Partial | Sidebar model 16, sidebar UI 10, RTL/settings search 5, logo motion 15, quick controls 6; fresh live UI 1/1 at bfb8c24 (sidebar groups/aria-current, theme/locale, reduced motion, mobile 390 drawer); Settings search now finds **Sharing & access** — `sharing` → `1 of 16 sections` — while the canonical 15 `data-settings-section` ids are unchanged (w96 satisfied by a separate sharing card + search entry). **Missing:** screen-reader/VoiceOver, native WKWebView, idle usage, high zoom; body copy English. |
| Recovery | Pending | Pending | Adjacent only: provider-persist 9; D01 LaunchServices cold launch (not pinned Dock); w70 channel quit/restart. No combined full quit → Dock-pinned reopen restoring user/window/workspace/mode/drafts/queue/Goals/verified connection state with one runtime/no duplicate callbacks. |

## 7. 40-plugin matrix — unchanged at `bfb8c24`

**5 Live verified (machine-local) / 35 Configuration required / 0 simulated-only.** Catalog dump at HEAD: `byStatus { configuration-required: 35, live-verified: 5 }`; `ICON_PACK.bundled=false`. Environment observed during this review: Node v24.15.0, git 2.54.0, Docker server 29.9.3, Ollama answering on 127.0.0.1:11434, cached Playwright Chromium 1260 (headless 161.0.8219.4). A stopped Docker/Ollama or missing Chromium makes the live branches fall back; those rows remain machine-local claims, not vendor-account integrations.

| Status | Count | Rows |
|---|---:|---|
| Live verified | 5 | #12 Docker, #36 Git, #37 Playwright, #38 SQLite, #40 Ollama |
| Configuration required | 35 | 33 SaaS (fixtures only) + #13 Kubernetes (no current context) + #39 Blender (no executable on PATH; UI renders missing-dependency) |

The 40 per-row descriptions in `V6_5_ACCEPTANCE_REGISTER.md` are unchanged from `01fabc8`; their evidence and limits are still the audit's plugin table (rows 01–40). No new plugin was live-verified by the w89–w98 work.

## 8. Quantified remaining gap and critical path

| Gap | Rows | Notes |
|---|---:|---|
| Passed / Passed* | 9 | 3 V6.4 (A06, O03, O04) + 5 machine-local plugin rows + D01 Passed*. |
| Partial | 23 | 16 V6.4 + 7 V6.5 categories. |
| Pending | 44 | 7 V6.4 (A09, D04, D05, D07, U04, U05, O01) + 2 V6.5 categories (Concurrency, Recovery) + 35 plugin configurations. |
| Blocked | 3 | A02 real Google, A10 and O05 physical phone. |

**Critical path to full acceptance (nothing below is done):**

1. **Owner/external gates:** real Google Cloud OAuth client/redirect + real account (A02 and real-provider checks of A01/A03/A07/A08/A10), physical phone/cellular (A10/O05), 33 SaaS credentials + Kubernetes context + Blender on PATH (35 plugin rows), macOS notification/screen-capture permissions, owner manual Dock re-pin.
2. **Identity completion:** owner-proof/link HTTP+UI and a real owner-data migration (A04); per-user execution isolation (A09); the remaining A05 surface matrix (search/counts/files/games/queues/audit/exports/events); recipient my-shares (merged w100; no live browser for new tab) view (not claimed).
3. **Native lifecycle and surfaces:** D02 pinned Dock click; D04 Cmd+W/hide/minimize/active-task quit; D05 Login Item; D07 crash recovery; U01/U02 live Quick Chat/Dock interactions; U03 live notification; U04 capture UI/host; U05 multi-window; D08 real app-bundle updater.
4. **V6.5 product gaps:** stream/transcript + real-model run for Inline queue; concurrency races; Goals complete/archive/history; real vendor OAuth + login Keychain; local-tools cross-mode/workspace restriction + disable-pending; screen-reader/VoiceOver/native WKWebView/idle/high-zoom; full recovery state restore; per-row plugin live operations + icon artwork.
5. **Re-audit after the above** with the full suite **plus every opt-in**; `CURRENT_CHECKPOINT.md` not touched by this review.

## 9. Evidence pointers

- Registers: `docs/implementation/V6_4_ACCEPTANCE_REGISTER.md`, `docs/implementation/V6_5_ACCEPTANCE_REGISTER.md`; owner snapshot: `docs/implementation/V6_OWNER_REPORT.md`.
- Historical: `V6_ACCEPTANCE_AUDIT_2026-12-22.md` (85732fe), `V6_REGISTER_RECONCILIATION_2026-12-22.md` (01fabc8).
- Evidence JSON (HEAD): `reports/evidence/v64-repair-live-e2e-2026-12-22.json`, `v64-emergency-e2e-2026-12-22.json`, `v64-shares-live-e2e-2026-12-22.json`, `v64-updates-apply-e2e-2026-12-22.json`, `v65-connections-live-e2e-2026-12-22.json`, `v65-queue-browser-e2e-2026-12-22.json`, `v65-live-ui-e2e-2026-12-21.json` (w77 pass, pre-w82, unchanged), `v64-stable-package-cold-2026-12-21.json`, `v64-channel-isolation-2026-12-21.json`, `v64-final-dmg-2026-12-22.json`, `v64-owner-pre-migration-backup-2026-12-21.json`.
- Screenshots: `v64-repair-live-e2e-*.png` (7), `v64-emergency-e2e-*.png` (6), `v64-shares-live-e2e-*.png` (5), `v64-updates-apply-e2e-*.png` (9), `v65-connections-live-e2e-*.png` (7), `v65-queue-browser-e2e-*.png` (13), earlier `v65-live-ui-e2e-*.png` (10).
- Tests: `apps/local-runtime/test/v64-{repair-api,repair-ui,repair-planner,repair-live-e2e,emergency-api,emergency-ui,emergency-e2e,shares-api,shares-ui,shares-live-e2e,shares-shared-write,auth-route-gate,auth-runtime,account-ui,auth-sessions,updates,updates-apply-e2e,channel-isolation,stable-package-cold}.test.js` and `apps/local-runtime/test/v65-*.test.js`; `packages/shall-product/test/{resourceShares,principalAuthorization,authIdentity,accountMigration,notificationPolicy,resourceProfiles,capturePolicy,emergencyControl,goals,startupPolicy}.test.js`; `packages/shall-plugins/test/v65-*.test.js`; `apps/remote-relay/test/*.test.js`.
- Workstream handoffs: `docs/implementation/workstreams/{v64-repair-api,v64-repair-ui,v64-emergency-e2e,v64-resource-shares,v64-shares-api,v64-shares-ui,v64-shares-e2e,v64-shares-shared-write}.md`.
- Fresh-run outputs (this review, not committed): `/tmp/w99-e2e/` (evidence + screenshots).

### Review limits

This is a documentary/code/test review plus fresh suite/opt-in execution in the assigned worktree, not a penetration test, UX review, or full re-execution of every manual/native check. I did not open the native GUI, use a physical phone, provide real vendor credentials, or click a Dock pin. Fresh opt-in outputs were redirected to `/tmp/w99-e2e/`; committed evidence JSONs are the workstream-run artifacts and were not overwritten. Counts, line-level references and test counts refer to `bfb8c24` and were observed during 2026-12-22 02:56–03:01 Asia/Dubai. Passed status does not imply production readiness, security certification, or notarization.
