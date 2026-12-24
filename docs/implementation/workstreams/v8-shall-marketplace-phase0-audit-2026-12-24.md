# Shall Marketplace — Phase 0 audit and roadmap (2026-12-24)

Owner: DeepSeek (Shall Control Center is DeepSeek-owned). Status: Phase 0 audit DRAFT — no code, no provider calls. Evidence label: CODE-READ on shall-control-center main `e5c0628d` + the creative-integrations completion report (24 Dec 2026, 17:47 GST, 6/6 MCP verified live).

## 1. Existing infrastructure (measured in the repo)
- Layout: `packages/shall-*` (agents, artifacts, backlog, backup, benchmarks, classification, cloud, collab, device, execute, flow, identity, inference, knowledge, model-discovery, onboard, outcomes, plugins, policy, product, providers, remote, render, router, store, workforce) + `apps/local-runtime`, `apps/remote-relay`; tests in `packages/*/test` and `apps/local-runtime/test`; CI `ci.yml`, `ci-hygiene`.
- `apps/local-runtime/src/settingsRegistry.js` — the only "registry" today (settings only, not assets).
- `packages/shall-plugins` — plugin icons/assets (attribution/licence files present) and icon build.
- `packages/shall-knowledge` — knowledge governance module.
- `packages/shall-artifacts`, `shall-store` — storage-related building blocks.
- NO asset registry, NO template registry, NO MCP registry, NO skill registry, NO marketplace UI, NO download/import pipeline found in this pass.
- Creative integrations exist at the DSH level (6/6 hosted MCP + local Skills); NOT inside Shall Control Center.

## 2. Gaps (Phase 1–4)
| Capability | Today | Needs |
|---|---|---|
| Asset registry + metadata | absent | new (extensible category/metadata schema per directive §4/§8) |
| Search / filter / recommendation | absent | new (reuse existing routing/classification where suitable) |
| Provider integration layer | absent in shallow | adapter interface over the 6 MCP namespaces; on-demand calls only |
| Preview engine | absent | sandboxed preview; never execute untrusted code in privileged context |
| Import/install/rollback | absent | compatibility + dependency checks; no overwrite without safeguards |
| Contribution engine | absent | Discovery → Candidate → Duplicate → Classification → Compatibility → Security → Preview → Approval → Publish |
| Visibility / isolation | not defined | global / workspace / project / user / shared scopes; strict Kiorly/Aesthetics/Shall/Game Studio separation |
| Entitlement + quota tracking | absent | per-provider quotas, used downloads, cached-asset reuse |
| Versioning / dependency mgmt | absent | immutable versions, constraints, rollback |
| Multi-device sync | device package exists | metadata sync + on-demand download; content-addressed storage |
| Analytics | absent | real counts only; no speculative time-savings |

## 3. Proposed architecture (logical capabilities, not services)
One `shall-marketplace` package behind a small adapter interface (`ProviderAdapter {list, get, preview, fetch}`) with the six providers as adapters + a future provider slot. Registry is a store-backed metadata table set; artifacts stay in the existing storage; access control derives from existing workspace/project/user identity. All external calls go through a single quota-aware client; no provider-specific code outside its adapter. Feature-flagged OFF until Phase 1 passes.

## 4. Phased roadmap (directive §22)
- Phase 1 foundation: navigation entry, asset registry, categories, metadata, search/filter, asset detail, favorites, collections, visibility scopes, local asset management.
- Phase 2 provider integration: six adapters, external catalog references, on-demand retrieval, auth-aware access, previews, entitlement-aware downloads.
- Phase 3 project/agent integration: Chat/Code/Game Studio entry points, compatibility checks, install workflows, marketplace Skill, smart recommendations.
- Phase 4 contribution/reuse: candidate discovery, contribution workflow, duplicate detection, validation, approval policies, version management.
- Phase 5 advanced: 3D/shader previews, multi-device sync, analytics, storage optimisation, more adapters.

## 5. Security and isolation (non-negotiable)
- All provider responses/code untrusted until validated; sandboxed previews; no execution in the privileged app context.
- Project isolation: never publish Kiorly/Aesthetics/confidential assets globally; private by default; public export needs founder approval.
- No automatic bulk downloads; no purchases; no extra subscriptions; use existing entitlements only.
- Never send patient data / credentials / confidential source to providers.
- Light/dark, keyboard, mobile, WCAG 2.2 AA for the marketplace UI; reuse the existing design system.

## 6. Coordination and immediate-next
- Coordination: this doc; the DSH creative-integrations report; the coordinator mailbox (ACK sent). No Claude work required.
- Next (Phase 1 slice 1): define the asset metadata schema + store; a registry module + tests; the navigation entry (flag off). No provider calls in phase 1.
- Founder decisions needed: default visibility policy; auto-approval threshold for routine contributions; which project may publish to the shared scope.
