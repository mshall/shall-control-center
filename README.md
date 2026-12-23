# Shall Control Center

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/shall-53B/shall-53B-logo-dark.svg" />
  <img src="brand/shall-53B/shall-53B-logo-light.svg" alt="Shall" width="238" height="76" />
</picture>

**Personal AI Engineering Operating System** — multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

## Status

**Private development build — V7.1 implementation wave in progress (V7.1–V10 scope incorporated); verified 2026-12-23 at main `0c0ee759`. No release GO.**

- **4602 tests: 4521 pass, 6 fail, 75 skipped** (`npm test`, 26 workspaces at `0c0ee759`). Failures: **two w487 Help-audit pins** now see 261 expanded help-hook specs against 260 at their base after w478's Project Health UI added `[data-v7ph-refresh]` (w494 active); the `v10-r01` evidence branch guard (expects `main`; run was on a topic branch) and its recorded source manifest is **stale** after later source merges (final refresh pending); and **three stale `v10-r05` provenance pins** where `app.js` bytes are 997382 vs actual 998704 after w484 (w496 active). No other test failed. None of this is release-qualified.
- Current wave at `0c0ee759` (CP-2026-12-23-333, supersedes CP-332 at `5085e4bf`): **w484 update signing gate** merged — detached Ed25519 envelope with trust/signer/team/channel/expiry/artifact binding before update check/preview/apply; 7 new + 129 related tests; no production key is bundled, so missing trust is **503 fail-closed**; **W378-G2 mitigated at owner content-update routes only** (CLI/direct engine and W378-G3/G4 remain open; `app.js` 16276 lines / 998704 bytes). **w488 R05 timestamp fix** merged — W480-F1/F2 fixed with strict stored replay and doc supersession (36/36 + 109 related at its base; pins stale after w484 → w496). **w487 Help-anchor audit** merged (6 tests) — new UI anchors are real/offline, but dedicated Release Provenance / Context Quality help content is missing (Medium), the new controls have no `?` triggers (Low), and the committed H08 inventory is stale (925/888/37 vs fresh 928/891/37 at its pre-health-UI base; w478's health UI then added another hook → 261 specs; w494 active). w493 merged the CP-332 record (docs only). **Wired:** Project Health route + UI, Context Quality route/UI, plugin action boundary (flag ON), release provenance UI; **unwired:** plugin-health route and project graph route (0 references in `app.js`). **Blocked:** R05 fault-lab strict verdict `fail` (3/9 scenarios, 11/31 criteria, 20 missing, 40 blocking blockers), R02 restore exactly 2 account blockers, help coverage gate RED (0/18 critical articles reviewed), 0 real qualification days, opt-in flags default off, W378-G2 residual and signing/live/external validation undelivered. The 69-row HIGH_FINDINGS ledger is unchanged at `3dd1b201` — 52 fixed-verified / 10 partial / 7 open (w490/w492 audits active; it still records W378-G2 OPEN). See the [wave snapshot](docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w494-w497.md).
- Explicit project isolation, fail-closed repository/worktree directories, controlled local coding-agent loop with real diff/test verification, durable leased prompt scheduling/cancellation/recovery, loopback security fence, machine-local runtime state.
- Read-only installed-agent discovery with persisted checkbox onboarding; DeepSeek Harness is an **honest manual handoff**, not an unattended agent.
- Project-scoped worktree lifecycle API/UI, safe loopback operations CLI (`make start|stop|status|doctor`), knowledge governance, custom adapter config loader, loopback-only Ollama runtime management client, encrypted attachment backup/restore evidence, safe rich-response renderer wired for assistant messages, failover policy/routing modules and resource telemetry/scheduler modules.
- Many advanced capabilities remain partial/pending (real Cezar scheduler delegation, full legacy API scoping, automatic quota failover, premium/rich chat UI, RTL/visual QA, worktree/claims, live telemetry, rollback). See [`REQUIREMENTS_TRACEABILITY.md`](docs/implementation/REQUIREMENTS_TRACEABILITY.md), [`RELEASE_READINESS.md`](docs/implementation/RELEASE_READINESS.md) and [`KNOWN_LIMITATIONS.md`](docs/guides/KNOWN_LIMITATIONS.md).
- Repository remains **private**; public distribution is not approved and needs a history/privacy/licensing audit.

Previously documented benchmark observations are historical and machine-specific; they are not universal model rankings and were not rerun in this slice.

See:
- `docs/guides/OWNER_QUICK_START.md` — launch, explicit projects, modes, agent discovery, handoff, recovery
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume (current: CP-2026-12-23-333)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w494-w497.md` — CP-333 wave snapshot at main `0c0ee759` (merged state, blockers, limits)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w480-w493.md` — previous CP-332 wave snapshot at main `5085e4bf` (historical)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w461-w479.md` — previous CP-331 wave snapshot at main `63834e99` (historical)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w406-w466.md` — previous CP-330 wave snapshot at main `20ae087a` (historical)
- `docs/implementation/REQUIREMENTS_TRACEABILITY.md` — reconciled evidence/status for this mission
- `docs/implementation/TEST_EVIDENCE.md` — automated/live/simulated evidence
- `docs/implementation/V6_MASTER_REQUIREMENTS.md` — V6.0 unified workspace + Game Studio requirements (merged after V5)
- `docs/implementation/V6_IMPLEMENTATION_ROADMAP.md` — V6 phases and current partial status
- `docs/implementation/V6_ACCEPTANCE_REGISTER.md` — 45 V6 acceptance/branding rows with scoped status and caveats (latest snapshot in the owner report)
- `docs/guides/PRIVATE_REMOTE_ACCESS.md` — phone/tablet access setup
- `brand/shall-53B/` — owner-approved 53B logo originals, versioned manifest, shared ShallLogo component and deterministic icon derivatives
- `docs/guides/BRANDING.md` — sanitized branding guide, placement matrix, build command, evidence and rollback
- `docs/guides/V6_PERMISSIONS.md` — Auto/Manual/Full Admin grant enforcement, expiry/revocation/audit and explicit model selection boundaries
- `docs/guides/V6_GAME_STUDIO_FOUNDATION.md` — GDD approval/traceability, isolated design workspace, creative catalogue and non-charging budget/cost checks
- `docs/guides/V6_REFERENCE_GAME.md` — playable Lantern Meadows web slice: controls, levels, save/restore, audio, EN/AR, variants, offline/FPS evidence and build boundaries
- `docs/guides/V6_CREATIVE_STUDIOS.md` — deterministic Character/World/Animation studios, safe SVG import and generated asset boundaries
- `docs/guides/V6_MONETIZATION_SANDBOX.md` — local virtual-sparks sandbox, fail-closed real payments/ads and authenticated remote game review
- `docs/guides/V6_SHELL_CONTINUITY.md` — per-tab drafts, selected conversation/tab persistence and active-work continuity
- `docs/guides/V6_BUILD_JOBS.md` — durable checkpointed web/iOS-simulator build jobs and interruption recovery boundaries
- `docs/guides/V6_ANDROID_WRAPPER.md` — prepared offline Android WebView wrapper source, bundled assets and honest missing-toolchain/APK boundary
- `docs/guides/V6_GAME_WORKFORCE.md` — 12 game production planning roles, per-game assignments and planning-only boundary
- `docs/implementation/V6_OWNER_REPORT.md` — living V6 owner report: acceptance snapshot, delivered evidence, honest gaps and owner decisions
- `reports/evidence/v6-brand-icon-derivative-fix-2026-12-21.json` — CP-130 blank-icon root cause, pixel counts, rebuilt artifact hashes
- `DELIVERY.md` — delivery record and known limitations

## Quick start

```bash
make doctor   # environment diagnostics (read-only)
make setup    # install dependencies (user-space, no admin)
make dev      # start local app at http://localhost:3985
make start    # detached runtime through safe PID/health-verified operations CLI
make status   # managed runtime status
make stop     # stop only the managed runtime
make test     # automated tests (all suites)
make backup   # encrypted backup (set SHALL_BACKUP_PASSPHRASE first)
```

Mutable SQLite/WAL, attachments and logs live at `~/Library/Application Support/shall-control-center/data/` by default (`SHALL_DATA_DIR` overrides). Legacy `data/` files were left untouched by the verified migration.

## Principles (non-negotiable)

- **$0.00 additional spending** — paid APIs, cloud AI platforms, cloud workers and cloud GPU are disabled until explicitly authorized through a scoped, expiring confirmation.
- **Local-first** — fully operational standalone; AWS relay and private networking are optional remote-access modes.
- **Provider independence** — Kimi, Claude, Cursor, Codex, OpenCode and local models are replaceable execution engines; authoritative state lives in Shall Control Center.
- **No fabrication** — nothing is reported complete without verification evidence.
- **Privacy** — private, invitation-only; tenant/project isolation enforced in the data layer, not the frontend.
