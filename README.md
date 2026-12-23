# Shall Control Center

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/shall-53B/shall-53B-logo-dark.svg" />
  <img src="brand/shall-53B/shall-53B-logo-light.svg" alt="Shall" width="238" height="76" />
</picture>

**Personal AI Engineering Operating System** — multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

## Status

**Private development build — V7.1 implementation wave in progress (V7.1–V10 scope incorporated); docs checkpoint 2026-12-23 at docs/base `d1a4d5c3` (CP-340; source/main verified through `939638b0`). No release GO; 0 real qualification days; opt-in flags default OFF.**

- **Last full integrated suite remains CP-339 at `6e40b048` (fresh private TMPDIR): 26 workspace blocks — 4873 tests · 4795 pass · 1 fail · 77 skipped · 0 cancelled.** The only failure was the expected stale R01 source-manifest evidence. **No full suite ran after w548–w556:** w556's unfiltered local-runtime run was stopped/skipped after a real macOS Keychain password prompt; only keychain-free targeted tests ran since round 127 (see CP-340). R01 manifest last refreshed at `ac8a380f` (**6/6**; still **valid:false / blocked / releaseReady:false / 8 blocks**, all six effective flags false) and is **not yet refreshed for CP-340**; the refresh follows on the final clean docs tree. Ledger at source `939638b0` (docs `d1a4d5c3`, w557) **70 rows — 56 fixed-verified / 12 partial / 2 open** (High 16/8/1; only open High `W350-R02-RESIDUAL`; only open Medium `SW-357-F2`); W378-G4 partial (server-owned runtime build observation; no producer, unsigned, no beta artifact); Help source v1.4.1, H08 **935/898/37 · 96.04% RED · 102 triggers**, 18 critical / 0 independent review, RED; R05 fail 3/9 · 11/31 · 20 missing · 40 blockers; R02 exactly 2 `account_manifest_missing` blockers; 0 real qualification days; no GO.
- Current checkpoint at `d1a4d5c3` (**CP-2026-12-23-340**, superseding CP-339 at `6e40b048`): round-127 wave w548–w557 — W541-O1 CI current/latest + delivery freshness tally fixed-verified (w548 + independent w553 `12/12`, 59/59 forged probes refused); W378-G4 server-owned runtime build observation added (w549 + independent w554 `14/14`) and W554-F1/F2 lows fixed (w556, 6 tests; no independent post-fix audit yet); new Low W553-O1 / Info W553-O2 recorded; Help 122 tests (111 pass / 0 fail / 11 skip) and pin refreshes w550–w552; w557 ledger refresh 70 rows 56/12/2 unchanged, 7/7 ledger test. **No full suite after CP-339; R01 refresh pending.** New docs: `docs/implementation/R02_OWNER_DECISIONS_BRIEF_AR.md` and `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md`.
- Explicit project isolation, fail-closed repository/worktree directories, controlled local coding-agent loop with real diff/test verification, durable leased prompt scheduling/cancellation/recovery, loopback security fence, machine-local runtime state.
- Read-only installed-agent discovery with persisted checkbox onboarding; DeepSeek Harness is an **honest manual handoff**, not an unattended agent.
- Project-scoped worktree lifecycle API/UI, safe loopback operations CLI (`make start|stop|status|doctor`), knowledge governance, custom adapter config loader, loopback-only Ollama runtime management client, encrypted attachment backup/restore evidence, safe rich-response renderer wired for assistant messages, failover policy/routing modules and resource telemetry/scheduler modules.
- Many advanced capabilities remain partial/pending (real Cezar scheduler delegation, full legacy API scoping, automatic quota failover, premium/rich chat UI, RTL/visual QA, worktree/claims, live telemetry, rollback). See [`REQUIREMENTS_TRACEABILITY.md`](docs/implementation/REQUIREMENTS_TRACEABILITY.md), [`RELEASE_READINESS.md`](docs/implementation/RELEASE_READINESS.md) and [`KNOWN_LIMITATIONS.md`](docs/guides/KNOWN_LIMITATIONS.md).
- Repository remains **private**; public distribution is not approved and needs a history/privacy/licensing audit.

Previously documented benchmark observations are historical and machine-specific; they are not universal model rankings and were not rerun in this slice.

See:
- `docs/guides/OWNER_QUICK_START.md` — launch, explicit projects, modes, agent discovery, handoff, recovery
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume (current: CP-2026-12-23-340)
- `docs/implementation/R02_OWNER_DECISIONS_BRIEF_AR.md` — Arabic brief: the 13 R02 owner decisions OD-1…OD-13, recommendations, implications and genuine consent blockers
- `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` — CP-340 delivery-review acceptance register: task-tree reconciliation through `939638b0`, owners, first concrete deliveries, decision blockers and Arabic milestone table
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w504-w512.md` — CP-336 wave snapshot at base/main `1ee68220` (historical)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w495-w508.md` — CP-335 wave snapshot at base/main `01662fbb` (historical)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w489-w501.md` — previous CP-334 wave snapshot at main `4dc52504` (historical)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w494-w497.md` — previous CP-333 wave snapshot at main `0c0ee759` (historical)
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
