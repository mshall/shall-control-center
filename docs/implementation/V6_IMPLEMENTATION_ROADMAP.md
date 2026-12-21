# Shall Control Center V6.0 — implementation roadmap

**Posture:** V6 is **just started** on top of the V5 partial foundation. The three
primary tabs and a first Game Studio foundation are being implemented first;
the rest of V6 remains planned and tracked honestly.

| Phase | Scope | Status |
|---|---|---|
| V6.0 | Preserve V5/repo; merge V6 into register, roadmap, acceptance register; verify current repo/remote | Done — CP-093 |
| V6.1 | Unified premium shell: Chat / Code / Game Studio primary tabs, shared nav, contextual landing pages, light/dark/responsive polish | In progress — primary tabs, Code landing and Game Studio landing added; premium visual audit pending |
| V6.2 | Universal composer: model dropdown (AUTO + catalog), permissions dropdown, persistent drafts/attachments, keyboard/drag/drop/mic | In progress UI foundation; backend enforcement/active invocation pending |
| V6.3 | Permissions engine: Auto/Manual/Full Admin Access mapped to V4/V5 autonomy and enforced at API/tool/project/device/environment scope, revocation, audit | Pending |
| V6.4 | Model selection/routing: honor manual model, strict fallback policies, actual executed model display, provider capacity handling | Pending |
| V6.5 | Game Studio foundation: game projects, GDD drafts/versioning, engine registry/discovery, creative provider registry, cost governance | Partial — projects/GDD/engine discovery done; creative/cost pending |
| V6.6 | Playable vertical slice: original engine-supported reference game, controls, 3 levels, save, UI, audio, tests, build artifact | Pending |
| V6.7 | Creative production studios: Character/World/Asset/Animation/Cinematic/Audio + variants/approvals | Pending |
| V6.8 | Advanced game engineering: AI/NPC, multiplayer/backend, economy, monetization, automated playtesting, performance | Pending |
| V6.9 | Mobile release: Android/iOS builds, device testing, store prep, localization, release verification | Pending |
| V6.10 | Operations: remote Game Studio, Night Shift, analytics, licensing, additional providers, cost optimization | Pending |
| V6.11 | Complete V6 acceptance/visual/regression verification, required docs and final owner report | Pending |
| V6.1 BR | Owner-approved 53B branding across shell, PWA/mobile/remote, shared ShallLogo resolver, deterministic icon derivatives, migration and visual QA | Delivered for web/PWA/remote pairing/macOS icon resource (CP-094); real Dock/Finder, actual installed PWA/device and report-export surfaces pending/unverified |
| V6.1 Permissions | V6 Auto/Manual/Full Admin backend authority, scoped expiring grants, expiry/revocation/audit, explicit local model selection | Prompt/composer/API/worker gate implemented + tested (CP-095); Manual proposal approval workflow, in-flight provider revocation and actual local-model execution run pending |
| V6.1 Game production | GDD approval/traceability, isolated design workspace, creative provider catalogue, $0-default budgets and cost-check denial | Implemented + browser QA (CP-096); actual asset generation/import, engine project/build, paid provider and playable reference game pending |
| V6.1 Reference game | Lantern Meadows playable web slice: 3 levels, keyboard/touch, save/restore, audio, EN/AR, variants, PWA offline, measured FPS | Implemented + Playwright QA (CP-097); engine/native Android/iOS builds, store/monetization and real-device matrix pending |

## Near-term order

1. Finish the V6.1 shell and verify light/dark/mobile/RTL screenshots.
2. Implement server-side three-option permissions enforcement and wire composer.
3. Wire model selection to actual prompt execution and strict fallback.
4. Build Game Studio foundation (engine adapters, GDD editing, creative registry,
   budget service) then a real playable reference game if an engine/tool is installed.
5. Only then expand to creative studios, builds, store prep and live operations.

The existing V5 plan remains in `V5_ROADMAP.md`; unresolved V5 items are still
listed in `NEXT_ACTIONS.md` and `V5_QA_REPORT.md`.
