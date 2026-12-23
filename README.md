# Shall Control Center

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/shall-53B/shall-53B-logo-dark.svg" />
  <img src="brand/shall-53B/shall-53B-logo-light.svg" alt="Shall" width="238" height="76" />
</picture>

**Personal AI Engineering Operating System** — multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

## Status

**Private development build — V7.1 implementation wave in progress (V7.1–V10 scope incorporated); docs checkpoint 2026-12-23 at base/main `4dc52504` (CP-334). No release GO; 0 real qualification days; opt-in flags default OFF.**

- **Full suite last run at `0c0ee759`: 4602 tests — 4521 pass, 6 fail, 75 skipped** (`npm test`, 26 workspaces). CP-333's owning fixes have since landed: w494 refreshed the two stale Help pins (focused help lane 81 tests: 70 pass, 0 fail, 11 skipped) and w496 refreshed the three stale R05 pins (focused R05 36/36; related 109/109; 48 fingerprints). **No full suite was run at `4dc52504`; it is not claimed green.** Known red there: `v10-r01-real-source-manifest` has a stale recorded source manifest (1521 files / 49,761,445 B at `af52946e`, already stale at `0c0ee759` against a read-only probe of 1653 files / 54,106,774 B) and its main-generated branch guard fails on a topic branch; `v10-high-findings-ledger-validation` NC-7 also has three stale R05 evidence-input pins after w488/w496 (w498 active).
- Current checkpoint at `4dc52504` (**CP-2026-12-23-334**, superseding CP-333 at `0c0ee759`; CP-333 was merged by w497 and CP-332 by w493): **w489 R02 account-model analysis** — still exactly **2 `account_manifest_missing` blockers**; proposed 3-table security ledger and 13 owner decisions, **no code/migration**. **w490 ledger accuracy audit** merged (`3d82d077`) — 69 rows / 52 fixed-verified / 10 partial / 7 open, 108 commits and 734 path references verified; four open findings: W490-F1 Medium bad R05 progress prose (w417 is 1/9; w436/w442 pass `process_loss_during_write`, `network_interruption`, `disk_pressure`), F2 Medium stale active entries, F3 Low snapshot-date mismatch, F4 Low missing W359 caveat; w492 active. **w496 final R05 pin refresh** merged (`1ce9bd79`) — 36/36, 48 fingerprints, app.js 16276 lines / 998704 bytes, W480-F1/F2 fixed; R05 still `fail` 3/9 · 11/31 · 20 missing · 40 blockers. **w494 H08 inventory refresh** merged (`7afad40e`) — 931 controls / 893 hooked / 38 missing / 95.92% RED, 261 specs, 98 `?` triggers; the Project Health `<select>` is the 38th missing; SW-487-F3 resolved, F1 Medium missing dedicated Release Provenance / Context Quality help content and F2 Low no `?` triggers remain open. **w497 CP-333 docs** merged. **Active pending:** w491 Project Health UI audit · w492 ledger follow-up 4 · w495 signing-gate audit · w498 ledger validation pins · w499 UI low cleanup · w500 H08 inventory audit · w501 docs. **Still blocked:** R02 exactly 2 account blockers · help gate RED (18 critical unreviewed, 0/18 independent) · 0 real qualification days · W378-G2 mitigated only on owner update routes (not fully closed; CLI/direct ungated; w495 audit pending) · pluginHealth/projectGraph routes unwired (0 `app.js` references) · opt-in flags default OFF · no release GO. The 69-row HIGH_FINDINGS ledger is unchanged at `3dd1b201` — 52 fixed-verified / 10 partial / 7 open — and still records W378-G2 OPEN. See the [wave snapshot](docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w489-w501.md).
- Explicit project isolation, fail-closed repository/worktree directories, controlled local coding-agent loop with real diff/test verification, durable leased prompt scheduling/cancellation/recovery, loopback security fence, machine-local runtime state.
- Read-only installed-agent discovery with persisted checkbox onboarding; DeepSeek Harness is an **honest manual handoff**, not an unattended agent.
- Project-scoped worktree lifecycle API/UI, safe loopback operations CLI (`make start|stop|status|doctor`), knowledge governance, custom adapter config loader, loopback-only Ollama runtime management client, encrypted attachment backup/restore evidence, safe rich-response renderer wired for assistant messages, failover policy/routing modules and resource telemetry/scheduler modules.
- Many advanced capabilities remain partial/pending (real Cezar scheduler delegation, full legacy API scoping, automatic quota failover, premium/rich chat UI, RTL/visual QA, worktree/claims, live telemetry, rollback). See [`REQUIREMENTS_TRACEABILITY.md`](docs/implementation/REQUIREMENTS_TRACEABILITY.md), [`RELEASE_READINESS.md`](docs/implementation/RELEASE_READINESS.md) and [`KNOWN_LIMITATIONS.md`](docs/guides/KNOWN_LIMITATIONS.md).
- Repository remains **private**; public distribution is not approved and needs a history/privacy/licensing audit.

Previously documented benchmark observations are historical and machine-specific; they are not universal model rankings and were not rerun in this slice.

See:
- `docs/guides/OWNER_QUICK_START.md` — launch, explicit projects, modes, agent discovery, handoff, recovery
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume (current: CP-2026-12-23-334)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w489-w501.md` — CP-334 wave snapshot at base/main `4dc52504` (merged state, known red, blockers, limits)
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
