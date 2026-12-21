# Shall Control Center V6.5 — In-chat queue, Goals, connected plugins and navigation

**Status:** active cumulative program merged at integration `fd92cfb` (after CP-206), branch `maturation/safety-foundation-2026-12-21`. Preserve V2–V6.4 work, owner data and ongoing workers. Private paths/prompt text excluded from this distributable summary.

## Required product increments (priority order)

1. **Same-window live prompt queue** — compact tray above composer inside current thread (Chat/Code/Game Studio assistant), running/queued counts, expandable rows with order/preview/attachments/Goal/model/blocking reason, direct Edit/Delete/Send now on desktop and reachable on mobile, rich inline edit with revision/optimistic concurrency; atomic delete/tombstone/Undo; real Send now semantics (run parallel with independent context snapshot, stop current with confirmed cancellation, run next) respecting dependencies, paused Goals, claims, caps, policies; draft/stream preserved; idempotency/reconnect/races.
2. **First-class prompt Goals** — optional Goal in composer/prompt detail/queue/conversation/Progress; create/choose/edit/pause/resume/detach/delete/view progress/proof; immutable revisions, measurable acceptance criteria, weighted verified progress (no fake completion), dependencies/checkpoints/evidence, pause freezes dispatch, resume revalidates, delete preserves history and never auto-restarts.
3. **40-plugin searchable catalog + real adapters** — offline versioned catalog grouped by category, typo-tolerant search (incl. localized), details, icons with source/license, favorites/recents; stable adapter contract; 40 distinct entries each with own icon and at least one working operation; state clearly Live verified vs Implemented/simulated only vs Configuration required vs Blocked vs Missing. Mock responses never count as verified. Start with real local tools (Git, Playwright, SQLite, Blender, Ollama, etc.) and honest credential-gated cloud adapters.
4. **Connected plugin lifecycle** — enable → system-browser auth (PKCE/state/nonce) → return to originating window → verified identity/scope → Connected/Connected Limited → useful read; token storage Keychain/backend, no secrets in logs/URLs/prompts; multiple accounts/partial grants; disconnect/revoke; login-free tools ready once across modes; permissions rechecked at execution; tool picker near composer; per-workspace/project/agent restrictions; disabled tools block queued calls.
5. **Unified sidebar IA** — brand row with animated logo + language/theme quick controls; workspace/project; exactly Chat/Code/Game Studio; quick create/search; Goals/Queue/Backlog/Progress/Needs action; pinned/projects/recents; mode tools; Agents & Models/Plugins/Automations/Knowledge/Artifacts; account footer; one route/selection state; scroll/responsive/collapsed rail/mobile; no duplicate destinations.
6. **Living 53B mascot** — subtle breathing/blink/pupil glance only in navigation brand; preserve master SVG geometry/colors/wordmark; unique IDs; no raw untrusted SVG; pause hidden/unmount; reduced-motion first paint; Settings Logo motion System/On/Off; instant language/theme controls beside logo; retire redundant sidebar theme buttons.
7. **Verification** — baseline full suite; unit/storage/API/scheduler/adapter/UI tests; inspect built desktop/mobile; synthetic fixtures; acceptance categories Inline queue, Concurrency, Goals, Plugin inventory, Browser authentication, Local tools, Isolation, Navigation/appearance, Recovery; 40-plugin per-row matrix; honest final answer for live verified count out of 40.

## Baseline

- Current main integration `fd92cfb`; V6.5 merged on top of V6.2–V6.4 in-progress work. Active V6.4 workers at dispatch: w44 standalone DMG packaging, w46 runtime Google auth routes/sessions, w47 profile/account Settings UI. w42 auth core merged as CP-206; w43 migration 0062 + AccountMigrationService merged CP-203; w45 local updates merged CP-205; w41 Diagnose API/UI merged CP-204; native installed app V6.3 menu-bar build smoke verified, Dock pin manual pending.
- Existing prompt endpoints support edits/revisions/priority/release/pause/retry/cancel, but inline tray/Edit/Delete/Send now real semantics not implemented; Goals first-class not present (existing Missions broader); plugin registry has validated manifests but not 40 real adapters/catalog; sidebar has tabs/workspace picker but V6.5 grouped IA/logo motion/language-theme quick controls pending; account/Google auth runtime/UI w46/w47 active.
- No V6.5 acceptance category is Passed yet; none of 40 plugins is claimed Live verified out of 40 until adapter test evidence is merged.

Goals w48 merged `52a4f1a` (`55f96ab`); logo motion w50 merged `026c453` (`2c35b6b`) + shell wiring `15b445a`.

Plugins w49 merged `6dd606b`/`c06a5d8` (`9fd9d35`): 4/40 live verified, 36 configuration required, 0 simulated-only; UI/tool picker/icon asset wiring pending.

Goals/queue backend w51 merged `12bbf74` via `e5f3459` (CP-213); UI wiring pending.
