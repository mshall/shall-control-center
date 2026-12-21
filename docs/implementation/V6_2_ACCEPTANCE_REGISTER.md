# Shall Control Center V6.2 — Acceptance Register

Baseline: branch `maturation/safety-foundation-2026-12-21`, HEAD `57cd51b`. Statuses follow the V6.2 brief; proof means observed test/UI/evidence, not documentation or builds alone.

| ID | Required proof (short) | Status | Evidence / next |
|---|---|---|---|
| W01 | Create/rename/duplicate-settings/archive/restore/export/import/soft-delete workspace; repos unchanged | Partial | w23 lifecycle + w31 HTTP + w39 explicit create; no workspace management UI/export/import/duplicate-settings yet |
| W02 | Independent desktop/mobile/second-window contexts, upload switch, target/attachment/draft isolation | Planned | Requires view-state model, pairing/mobile |
| W03 | Reject missing/mismatched execution targets; isolate search/memory/attachments/events/exports/costs/approvals | Partial | w39 merged (`a96f13e`): POST projects/templates now require explicit active workspaceId (no fallback); project workspace move with expectedWorkspaceId guard; classic UI select; full isolation audit pending |
| W04 | Nested folders, move/duplicate, cycle rejection, restore, provenance | Planned | Folder/conversation organization not started |
| W05 | Authorized All Workspaces totals and explicit targets; permission changes | Planned | All Workspaces aggregate not started |
| N01 | Reach all destinations from sidebar/header/palette/keyboard/search/progress/deep link/history; one active | Partial | w28 route model + w35 `/v3` UI merged (`4393ee9`, 15 tests): sidebar workspace picker, sidebar/header tabs from one selector, URL/popstate; live smoke Game tab/workspace switch passed. Palette/keyboard/search/progress deep-link matrix pending |
| N02 | Switch experiences during streaming/build/editing/draft; no stop/cross-context | Partial | w35 merged: drafts/retained per-experience state and history verified headless; real streaming/build switching not driven |
| E01 | Bilingual nested lists/checklist/code/links; Tab/Shift+Tab/Enter/send/undo/redo/copy safe | Partial | w25 merged (`af4d1a5`, 18 tests): structural rich/fallback serialization, list Enter/outdent, Shift+Enter hard break, IME guard, draft persistence; live browser E2E/Tab/undo/code checks pending |
| E02 | Structure survives draft/provider/storage/render/export/reopen/mobile | Planned | Versioned editor doc + deterministic Markdown pending |
| E03 | IME/voice/menu/offline/editor-failure/slow boot produce at most one prompt | Partial | w25 merged: single getter, double-submit guard, fallback and late-rich watchdog tests; live slow-boot/voice/menu checks pending |
| Q01 | Rapid A/B/C then D during upload: visible counts/order/edit/draft protection/attachments | Partial | w24 merged (`4cd7539`): monotonic position + live queuePosition + API paging; queue tray UI/upload ordering not built |
| Q02 | Reorder/pause/cancel/retry/branch; dependency/stale/parallel semantics | Planned | Queue controls pending |
| Q03 | Lost ack/reconnect/restart/mobile: no lost accepted prompt or duplicate execution | Planned | Requires idempotent acceptance tests + relay |
| Q04 | >200 then 10,000 seeded runs: recent/pending/cursor/counts/filter responsive | Partial | w24 newest-edge offset paging + total/hasMore/5 tests; keyset cursor, 10k benchmark and UI responsive filtering pending |
| K01 | Remap/clear/reset/export/import conflicts, live hints/platform/device | Partial | w26 merged (`c397c09`, 30 tests): pure registry/defaults/conflicts/import-export/device overrides/cheat sheet; no UI/key listener/live hints/Settings yet |
| K02 | No accidental send/stop from terminal/code/preview/game/modal/IME/screen reader | Planned | w26 pure scope guards exist; global listener/old-handler reconciliation and E2E tests not wired |
| S01 | Settings relocation audit/canonical destination/migration/deep links/restore/defaults | Partial | w30 merged (`4f1892d`, 17 tests): 15 sections/59 defs/39 controls inventory + search/deep links/scope restrictions/reset; no Settings UI, HTTP persistence or migration; `/classic#settings` broken link found |
| R01 | iPhone QR scan → Mac approve → PWA resume; phone no compute privileges | Blocked | w38 wired relay (26 relay tests + 3 v3-remote-relay); actual PAIR_PAGE flow VM tested; physical iPhone/cellular manual step remains |
| R02 | Manual pairing, expiry, regenerate, reuse/denied requests, revocation, no pre-enrollment data | Partial | w38 legacy browser pair now 410; claim→approval→complete wired and tests pass; runtime `/api/v1/remote/qr` still external qrcode and no physical device |
| R03 | Leave Wi‑Fi, cellular, reconnect, resolve decision, same host execution | Blocked | Requires iPhone + cellular/private overlay; no verified external run yet |
| R04 | Desktop + relay restarts: one scheduler and one execution per accepted command | Planned | Architecture audit/integration required |
| R05 | Sleep/offline, stale status, queued draft, expired permission, recovery, Travel Mode restore | Partial | w29 pure engine merged (`9db4e5b`, 12 tests): 14 checks/statuses/remediation/plan, localhost cannot Ready external; not wired to host facts or OS controls; no live restore evidence |
| P01 | Collapsed hierarchical progress, exact status colors, verified weights/actions desktop+mobile | Partial | V6.1 Progress exists; V6.2 mobile/verification audit pending |
| V01 | Fresh/upgraded light/dark, Arabic/English at 7 viewports + 200% zoom | Partial | Prior V6.1 visual smokes exist; V6.2 full matrix not run |

## Baseline limitations and honesty

- No V6.2 case is marked Passed yet; worker branches are in progress and unmerged.
- Real iPhone/cellular acceptance cannot be claimed from desktop emulation; will remain Blocked until owner performs the precise manual step and observed evidence is recorded.
- Existing V6.1 Partial rows (#35 release/device, BR-09 real screen reader) remain separately tracked in `V6_ACCEPTANCE_REGISTER.md`.
