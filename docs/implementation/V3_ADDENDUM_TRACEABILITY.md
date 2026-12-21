# Master Execution Prompt V3.0 — Addendum Traceability

Status legend: **Implemented + verified** · **Partial** (working slice, gaps listed) · **Not implemented** · **External blocker**.
This register is deliberately stricter than product prose: a backend route or static shell without a complete journey is marked Partial.

## Platform and product foundation

| Area | Status | Implemented evidence | Remaining gap |
|---|---|---|---|
| Repository safety | Implemented + verified | Active checkout relocated to `/Users/shall/Documents/Peraonal/Work/ShallControlCenter` (local disk). iCloud checkout retained as a frozen backup; workspace project link now points to local repo. | Old docs may still show the iCloud path historically. |
| Shared authoritative runtime | Implemented + verified | `apps/remote-relay/src/server.js` no longer calls `createApp()`. It authenticates and reverse-proxies to the one local runtime (`SHALL_RUNTIME_URL`, default loopback 3995). Tests assert one prompt queue row and the original runtime reads the relay-submitted prompt. | Relay still needs a live process supervisor for unattended launch. |
| Product records over one queue | Implemented + verified | Migration `0014_v3_product.sql`, `@shall/shall-product` services, API routes and tests: conversations, named backlogs, weighted acceptance scope, action items, prompt revisions. `prompt_runs` remains the single scheduler queue. | No separate prompt history table; history stays in prompt_runs/revisions. |
| Conversation CRUD | Partial | Create/list/search/pin/archive/soft delete/restore/messages in HTTP; sidebar recents and conversation menu in `/v3`. | Branch/duplicate/folders, multi-device read cursors and temporary conversation purge UI are pending. |
| Premium conversation workspace | Partial | `/v3` warm-neutral original shell (light/dark), collapsible sidebar, project/agent selectors, rich output pre-render, auto-growing composer, attachments, draft recovery, stop, queue-next, modes Ask/Think/Plan/Execute/Review/Research/Discuss/Autonomous, Cmd+K palette. | Sidebar drag-resize/favorite reorder, model/provider capability chooser, voice input, templates, full streaming and temporary conversations are pending. |
| Backlog | Partial | Named backlog collections with scope types; API/UI create, filter, search, list/Kanban, move, priority, bulk move/priority/cancel, safe delete re-assignment to General, queue-only waiting items and release. | Timeline/calendar views, drag reorder UI, duplicate/split/merge/convert, edit history UI, saved filters, scheduling UI beyond datetime-local are pending. |
| Progress | Implemented core | Deterministic `100 × verified weight / approved current weight`; evidence mandatory to verify; add/remove scope and reopen transparently recalculate; events; collapsed-by-default parent rows, expand/collapse all/active/blocked/action, live polling preserves expanded set; exact five semantic colors in light/dark. | Full prompt → objective → milestone → deliverable → task tree, task-level current activity, separate phase views, saved filters, natural-language progress commands are pending. |
| Action Required Center | Partial | Persistent orange badge; `action_items` table and HTTP create/list/resolve/reject/defer/reopen; reauthentication gate; `/v3` cards. | Aggregation from existing approvals, missing credentials, subscription renewal and other sources; snooze/slash commands; immutable decision history UI are pending. |
| Scheduler intelligence | Partial | Scheduled prompts are not claimed before due time; finish-to-start dependencies gate claims and unlock only after terminal success; failed parent keeps child queued; resource-aware opt-in scheduler remains; backlog waiting items are durable. | Dependency editing, cycle detection for mutable dependency graphs, duplicate/overlap analysis, priority inheritance and calendar recurrence are pending. |
| Real-time continuity | Partial | Authoritative durable state is re-read by desktop/mobile; polling refreshes active chat/progress; relay reports honest 502 offline state and recovers automatically. | Event sequence numbers, resumable SSE replay, idempotent command IDs, offline outbox, device-specific read cursors and host keep-awake are pending. |
| Remote Control | Partial | Public `/pair` page only for bootstrap; short-lived single-use pairing code; HttpOnly SameSite=Strict, hashed, device-bound browser sessions; profile gates (viewer/operator/reviewer/owner); existing Ed25519 device signatures preserved; QR generation endpoint and host UI; revocation and revoke-all. | Away-from-home real-device test, network provider onboarding, passkeys/biometric reauth, rate limiting, push notification, full PWA offline installation test are pending/external. |
| Plugins | Not implemented | Only the legacy owner-defined agent adapter JSON loader exists (not the general plugin ecosystem). `/v3` Plugins view is an honest empty state. | Manifest/registry/sandbox/lifecycle, discovery, Plugin Studio visual/code/AI, MCP, permissions/update rollback, marketplace. |
| Artifacts | Not implemented | `/v3` shows an honest empty state; attachments remain in the legacy project views. | Versioned artifact storage, previews, isolated interactive rendering, compare/restore/export/open. |
| Automations | Partial | One-time scheduled prompts use the one authoritative queue and a datetime picker; Automations view lists pending scheduled prompts and explains host availability. | Recurring cron/rrule, events/triggers, missed-run policy, natural-language automation creation, run history. |
| Notifications | Not changed | Existing in-app NotificationCenter and project endpoints remain. | Unified V3 notification center, desktop/web push, quiet hours, grouping, snooze, dedupe preferences. |
| Owner briefing / Home | Not implemented | None beyond legacy outcomes/overview dashboard. | Personalized briefing, daily/weekly summaries tied to records and follow-up questions. |
| Desktop application | External / not implemented | Existing PWA manifest + service worker + local launch scripts remain. | No Tauri/native package, menu-bar app, multi-window, launch-at-login, native notifications, background execution policy. Requires a deliberate packaging choice. |
| Command palette | Partial | Cmd+K palette: navigates views, new chat/backlog, blocked/action views, remote, theme toggle, project/conversation switch; keyboard arrows/Enter. Slash commands subset. | Contextual command arguments, full slash list/autocomplete, plugin/artifact commands. |
| Acceptance tests 01–25 | Partial | Added product/API/relay/scheduler tests and browser audit (490 total tests: 489 pass + 1 skipped vendor submodule in local symlink setup). Real screenshots captured for chat/rich/progress/backlog/actions/remote/dark/mobile. | Real separate-network mobile, real push/notifications, plugin tests, desktop tests, 10k prompt scale, real approvals continuation from mobile, real owner journey remain. |

## Honest blockers / external requirements

- Real away-from-home phone verification requires an authorized private network and a physical device; no such verification is claimed from localhost/browser emulation.
- NetBird/Tailscale eligibility for the owner's specific usage must be checked at their current terms before recommending a free plan for commercial work.
- True third-party plugin isolation requires a sandboxing mechanism (child process/container/Tauri sidecar policy) beyond this slice; no arbitrary plugin code is executed or presented as sandboxed.
- Desktop packaging, macOS signing/notarization, external distribution and push notification services require owner decisions/resources.
- The repository remains **PRIVATE**; the V2 privacy audit remains NO-GO for public distribution.

## Migration and runtime facts

- Latest migration: `0014_v3_product` (14 total).
- Live app-support database: migration 0014 is applied on next app boot after a pre-migration backup; repository tests use fresh/in-memory stores.
- V3 workspace route: `/v3`; legacy dashboard remains `/` for compatibility. Both use the same runtime, database, scheduler and APIs — the V3 shell is not a second application backend.
