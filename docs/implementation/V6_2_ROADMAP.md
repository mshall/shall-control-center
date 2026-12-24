# Vanthor V6.2 — Workspaces, navigation, writing, queues and mobile control

**Status:** active program merged at baseline `57cd51b` (after CP-184), branch `maturation/safety-foundation-2026-12-21`. V6.2 governs the interactions below; compatible V2–V6.1 requirements and acceptance evidence remain authoritative. Private owner brief paths and personal paths are deliberately excluded; this is the distributable roadmap summary.

## Priority order

1. **Reliability foundation first** — explicit workspace targets and lifecycle, workspace/project authorization, immutable execution context, durable ordering/acceptance for prompts, idempotent retry, no duplicate scheduler/runtime.
2. **Daily usability vertical slice** — one navigation model (sidebar + header/route sync) across Chat / Code / Game Studio; workspace picker; structural rich prompt editor; visible live prompt queue; compact composer remains usable while work runs.
3. **Configuration** — one command registry and configurable keyboard shortcuts; searchable centralized Settings that moves persistent configuration while keeping quick in-context controls.
4. **Mobile and continuity** — QR controller pairing with single-use expiring challenge and safe pre-auth bootstrap, thin relay to the single running host, iPhone/PWA continuity, Travel Mode readiness and time-limited keep-awake.
5. **Preserve and verify** — earlier V6.1 gaps, cross-surface tests, visual review at required viewports/themes/languages, honest blocked/manual-device evidence.

## Baseline review (HEAD 57cd51b, dirty tracked files none at baseline)

- Repo identity and remote verified (`origin git@github.com:mshall/shall-control-center.git` — repository since renamed `mshall/vanthor`); branch above; one pre-existing uninitialized submodule entry `vendor/cezar`; no submodule modifications made.
- `apps/local-runtime/src/app.js` project creation currently falls back to first owner workspace when `workspaceId` omitted; engineering execution still requires explicit `projectId`. V6.2 requires explicit workspace for project creation/moves and rejection of conflicting workspace/project identifiers.
- `apps/local-runtime/src/v3-client.js` has primary Chat/Code/Game Studio tabs and view navigation; shell/sidebar/header/deep-link state must be unified into one route model (no drifting active flags).
- `apps/local-runtime/src/shell.js` loads rich editor dependencies from external esm.sh; Enter/getText/fallback/watchdog send paths need structural text, list and composition safety (worker slice in progress).
- `GET /api/v1/prompts` uses ascending creation order with fixed LIMIT 200; prompt queue/history needs stable cursor ordering and current/pending visibility independent of page size (worker slice in progress).
- Current relay/device flow has local device command and pairing UI; V6.2 must verify single scheduler authority and provide QR controller pairing that requires no terminal/Node on phone.
- V6.1 status remains in `V6_ACCEPTANCE_REGISTER.md`: #35 and BR-09 Partial unless the corresponding acceptance row and evidence say otherwise. CP-180/181/182/184 added local signed AAB, emulator QA and real Godot macOS desktop export; no Play upload/physical-device/Developer ID-notarized claim.

## Workstreams / exclusive swarm branches

| ID | Workstream | Exclusive ownership | Status |
|---|---|---|---|
| `w23` | Workspace lifecycle service | new `workspaceLifecycle.js` + tests | merged `5a3b3c6`; HTTP/UI wiring pending |
| `w24` | Durable prompt queue ordering/API | exclusive `app.js` + new test | merged `4a3a646` as `4cd7539`; UI tray + explicit-workspace policy pending |
| `w25` | Structural rich prompt editor | exclusive `shell.js` + editor helpers/tests | merged `f9642aa` as `af4d1a5`; live browser QA pending |
| `w26` | Shortcut command registry | new `shortcuts.js` + tests | merged `9eb7d77` as `c397c09`; UI/key listener/Settings wiring pending |
| `w27` | QR mobile pairing bootstrap | new remote-relay module/tests | merged `a5a0716` as `ad67959`; relay wiring/legacy gate pending |
| `w35` | /v3 navigation UI + workspace picker | exclusive `v3-client.js` + new test | merged `4512d53` as `4393ee9`; live smoke verified |
| Lead | Baseline, integration, unified nav, settings, mobile/Travel Mode, docs/evidence | main integration checkout | active (w35 nav UI + w39 strictness merged; settings/shortcuts/mobile wiring pending) |

No worker edits shared docs or merges; Lead integrates sequentially, runs full suite, inspects UI and records evidence.

## Implementation sequence

1. Baseline/repro tests + backups of mutable state; preserve existing channels. **Baseline docs committed; workers dispatched.**
2. Merge/evaluate workspace lifecycle and prompt queue fixes; wire workspace routes + explicit project validation; end-to-end release-journey smoke.
3. Merge structural editor and route/navigation model; verify E01–E03 and N01–N02.
4. Shortcut registry + Settings consolidation; verify K01–K02/S01.
5. QR pairing, relay/host single-scheduler integration, iPhone continuity, Travel Mode; mark physical-device/cellular rows Blocked (manual handoff) instead of claiming them.
6. Cross-surface regression, screenshots at required sizes/themes/languages, docs/requirements/evidence final sync.

## Acceptance cases

`V6_2_ACCEPTANCE_REGISTER.md` tracks W01–W05, N01–N02, E01–E03, Q01–Q04, K01–K02, S01, R01–R05, P01, V01. Only Passed with observed evidence; simulated, blocked and not-applicable must be labeled explicitly.
