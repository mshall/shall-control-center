# Shall Control Center V6.4 — Acceptance Register (30 scenarios)

Baseline: integration `f5e00a6`. No V6.4 row is Passed yet. Mock provider may establish logic only; live Google login requires observed real account + client configuration. Physical iPhone/Dock manual actions remain honestly separate.

| ID | Expected proof (short) | Status | Evidence / dependency |
|---|---|---|---|
| A01 | Fresh signed-out launch shows no work; profile/Settings/Google sign-in; collapsed/expanded/mobile/keyboard paths | Partial | w47 UI + CP-214 combined real runtime/loopback IdP Chromium smoke: signed-out welcome/Sign in button, flow completes to signed-in /v3 with org_owner principal, 0 errors; real Google config/account and full native/physical keyboard matrix still pending |
| A02 | Actual Google login on intended native host: system auth, returning session, repeat launch, sign-out | Blocked | Needs owner Google Cloud OAuth client IDs/registered redirects + real account; w42 core only |
| A03 | Cancellation/timeout/denied/offline/missing config/expired/mismatched/late callback no disclosure | Partial | w42 core + w46 runtime routes (11 tests): loopback IdP start/callback/me/logout, denial/expiry/replay/mismatch, unknown identity refused; no live Google config/real account; UI w47 pending |
| A04 | New user cannot claim old owner; authorized migration preserves counts, idempotent/recovery | Partial | w43 0062+AccountMigrationService merged (12 tests): one-time local owner proof + injected verified exact issuer+subject, transactional idempotent link/rollback/collision; no HTTP/IdP/UI wiring; pre-migration owner backup verified in isolation (CP-201) |
| A05 | A/B see only own work across reads/writes/search/counts/files/conversations/games/queues/audit/exports/events | Partial | w67 auth gate + w58 authz wired for workspaces/projects/prompts/goals lists & subtrees; second org-owner denied owner reads 17 attempts + own-org control; other APIs owner-only default-deny; cross-org/same-org/shared scope not complete |
| A06 | Share one synthetic workspace with B only; remove access while open enforces immediately; C excluded | Pending | Membership isolation UI/streams pending |
| A07 | Switch user mid-stream with draft/detached/pending/job; no flash/stale events/badges/credential inheritance | Partial | w47 UI auth epoch clears DOM/memory/late responses; w67 server principal gate; real mid-stream/detached/job multi-account test not done |
| A08 | Lock/local unlock/sign out here/everywhere/device revoke/provider removal/recovery/re-auth | Partial | w54 server lock durable revocation+reauth rotate/5min freshness/account binding, logout all revokedAll, sessions list/revoke 5 tests; w47 UI lock overlay not restored from server locked status after reload; no device/provider removal UI |
| A09 | Agent execution cannot inherit another user’s repo/credentials/shell/privileges/budget; safe blocked states | Pending | Requires per-user execution isolation |
| A10 | Same identity via authorized phone; pairing required; revocation; other Google account denied | Blocked | Physical phone/cellular + identity-bound remote session pending |
| D01 | Stable staging install cold-launch with checkout unavailable and no system Node in PATH | Passed* | w56 real Stable DMG mounted/cold app in temp HOME, port 58869, PATH no node, clone deleted, one host+bundled Node+runtime, /v3/auth UI rendered, quit clean; *ad-hoc signed only/no notarization; headless Chrome render not WKWebView capture |
| D02 | Real pinned Dock path: Cmd+Q wait, click pin, one window/runtime | Partial | packaged Stable app installed ~/Applications; quit→host/runtime down→LaunchServices cold reopen one host+bundled runtime verified; actual Dock pin still old Chrome shortcut, manual re-pin required |
| D03 | Rapid clicks + CLI/relay startup/healthy/stale/occupied/unrelated service: no duplicate/kill | Partial | Runtime profile/single-runtime CLI + native tests; full Dock/relay combo pending |
| D04 | Red close/hide/minimize/reopen/active-task quit/cancel/checkpoint/full quit with background settings | Pending | Native static/isolated quit smoke; physical Cmd+W/Cmd+Q + active-task dialogs not verified |
| D05 | Login startup enabled/disabled/approval pending/minimized/manual launch; real login separate | Pending | Startup policy pure model exists; no host/SMAppService wiring; no real sign-in test |
| D06 | Stable/Dev isolation DB/port/Keychain/resource/preferences/pins/scheduler | Partial | w70 verified simultaneous Stable+Dev packaged apps/DMGs in one temp HOME: distinct ports/profiles/configs/DBs/pid/logs/processes, synthetic cross-channel 404, independent quit/restart, owner app untouched; Keychain/pins/login/scheduler sharing not verified |
| D07 | Isolated crash recovery/bounded failures/no duplicate/resume uncertain effects | Pending | Recovery pure policy only; host auto-recovery not wired |
| D08 | Successful staged upgrade/incompatible refusal/failed migration/rollback/channel consent | Partial | w45 local update engine merged (18 tests): staging/sha256/channel/consent/gates/backup/rollback/crash recovery/failure quarantine; no app UI/HTTP/host wiring, no real app-bundle update install |
| U01 | Quick Chat hotkey works, conflicts, focus/lock/user/workspace/privacy/permission respected | Pending | Not built |
| U02 | Dock actions + menu-bar commands with realistic jobs/locked/no-account | Pending | w40 native menu-bar worker active; Dock actions not built |
| U03 | Native notifications auth/refusal/actions/grouping/quiet hours/stale/account switch | Partial | w64 policy 36 tests + w79 Swift host opt-in wiring (7 tests, compiled): explicit permission request only, generic title-only payload, existing timer poll, same-window click, withdraw; no live permission/banner/lock-screen/click; policy not wired to host |
| U04 | Finder selection, screenshot preview/cancel/redaction/denial; no passive capture | Pending | Not built; macOS OS permissions manual |
| U05 | Four isolated project windows with split/detach/restore/safe drag-drop/unchanged target | Pending | Native single window only |
| U06 | Settings via profile/gear/shortcut/mobile; Arabic/English/light/dark/large text/search/defaults | Partial | w47 merged: profile/gear/Cmd+, opens Account & Login, 390x844 mobile smoke; V6.2 registry not wired, new account content English only, no full light/dark/Arabic/large-text matrix |
| O01 | Local-only offline work, expired session, interrupted upload, reconnect/outbox dedupe/privacy | Pending | Partial V6.2 queue; auth/outbox/offline pending |
| O02 | Resource pressure/battery/game compile on-demand/cooldown/unrelated process safety | Partial | w65 pure resourceProfiles 16 tests: 8 profiles, caps/hysteresis/cooldown, owned idle model release, AC keep-awake; not wired scheduler/model/OS, no live power facts |
| O03 | Safe diagnostic faults/repair preview/safe repairs/bounded errors/unchanged data/redacted output | Partial | w85 real Chromium update apply/rollback; w88 pure repair planner 34 tests: allow-listed preview/fingerprint/confirmation/backup, protected/root/symlink refusal, redaction, idempotency, bounded actions; no HTTP/executor/UI/live fault injection yet |
| O04 | Emergency stop each scope: dispatch freeze/in-flight reconciliation/resume/other users untouched | Pending | Not built |
| O05 | Remote background use/Wi-Fi cellular/offline after quit/wake/trusted device | Blocked | Physical phone/cellular; V6.2 QR relay wired but identity-bound remote pending |
| O06 | Re-run V6.2 editor/nav/keyboard/queue/progress/workspace + Game Studio/branding regressions | Partial | Full suite 958 green baseline; V6.4 work must preserve; 7-viewport/native matrix pending |

## Honest release questions (baseline answers)

1. Pinned Dock icon after Cmd+Q without Terminal? **Not yet for actual pin** — native app works via LaunchServices cold reopen; old Chrome pin requires manual re-pin.
2. Stable without checkout/system Node? **No**, currently configured to development checkout + `/usr/local/bin/node`; w44 packaging in progress.
3. Sign in with Google from launch/user menu? **Not yet**; identity architecture in progress, real Google credentials pending.
4. Profile click shows Settings/Account & Login? **Not yet**; no account UI wired.
5. Original work survived linking; another account cannot see it? **Not yet**; migration/isolation in progress, do not modify live owner data until verified backup/dry-run.
6. Background work after closing window and phone reconnect? Partial native close design; remote/identity not verified.
7. Restore working version after bad update? **Not yet**; w45 workflow in progress.
