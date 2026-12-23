# Shall Control Center

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/shall-53B/shall-53B-logo-dark.svg" />
  <img src="brand/shall-53B/shall-53B-logo-light.svg" alt="Shall" width="238" height="76" />
</picture>

**Personal AI Engineering Operating System** — multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

## Status

**Private development build — V7.1 implementation wave in progress (V7.1–V10 scope incorporated); docs checkpoint 2026-12-23 at base/main `01662fbb` (CP-335). No release GO; 0 real qualification days; opt-in flags default OFF.**

- **Full suite last run at `0c0ee759`: 4602 tests — 4521 pass, 6 fail, 75 skipped** (`npm test`, 26 workspaces); CP-332 at `5085e4bf`: 4589 tests — 4511 pass, 3 fail, 75 skipped. **No full suite was run at `01662fbb`; it is not claimed green.** Known red there: `v10-r01-real-source-manifest` fails its main-generated branch guard on a topic branch and its recorded source manifest is stale after all merges (recorded 1521 files / 49,761,445 B at `af52946e` vs a read-only probe of 1673 files / 54,809,044 B now; 152 added, 32 changed), and `v10-h08-help-ui-inventory-validation` has one stale `v3-client.js` hash pin after w499 (recorded `394c5969…` vs current `dc12b5cc…`; w507 active). Focused at `01662fbb`: ledger validation 10/10 + ledger consistency 7/7, w495 8/8, w503 8/8, w487 anchors 6/6, w491 default 1 pass + 1 opt-in skip; w503's local-runtime package run at `bccf034e` was 2505 tests — 2422 pass, 10 fail, 73 skipped (9 ledger-validation pins since fixed by w498/w505, plus the R01 guard).
- Current checkpoint at `01662fbb` (**CP-2026-12-23-335**, superseding CP-334 at `4dc52504`; CP-334 was merged by w501 at `428696fa`): **final HIGH_FINDINGS ledger** — w502 follow-up 5 at `063a40b6` records **70 rows — 53 FIXED_VERIFIED · 12 PARTIAL · 5 OPEN** (High 16/8/1, Medium 35/4/4, Low 2/0/0); W378-G2/G3 OPEN → PARTIAL, W480-F1 OPEN → FIXED_VERIFIED, the only open High is W350-R02-RESIDUAL; w492 follow-up 4 (70/52/10/8, W490-F1..F4 fixed) preceded it. **w498/w505 ledger-validation pins** are final at **10/10 + 7/7** (139 distinct commits, 793 path references / 206 distinct files; 3 of 11 inputs re-pinned). **w495 update signing-gate independent validation PASS 8 tests** (owner update routes only; no trust → 503; 24-case tamper matrix; direct engine still ungated; G2/G3 PARTIAL, G4 OPEN). **w499 UI low cleanup** (unverified-package contradiction, unique non-empty check ids, CQ KPI "not observed") plus **w503 independent PASS 8 tests** (30-row matrix, pre-fix 11/19 → 0). **w491 Project Health UI audit PASS 2 live tests** with Low W491-O1 (status-vs-blockers not cross-checked; w504 active) and Info W491-O2. **w500 H08 inventory validation** reproduced 931 controls / 893 hooked / 38 missing / 95.92% RED (261 specs, 98 `?` triggers, 9 always-on + 1 opt-in live test), Low SW-500-F1 doc field; help gate RED (18 critical unreviewed, 0/18 independent), SW-487-F1/F2 open. **Carried from CP-334:** w489 R02 design only (exactly 2 `account_manifest_missing` blockers; 3 tables + 13 owner decisions), w496 R05 final pins 36/36 · 109 related · 48 fingerprints · W480-F1/F2 fixed (R05 still `fail` 3/9 · 11/31 · 20 missing · 40 blockers), w494 H08 931/893/38/95.92% RED, w490 ledger audit fixed by w492. **Active pending:** w504 health UI status consistency fix · w507 H08 validation pin/doc refresh · w508 docs. **Still blocked:** R02 exactly 2 account blockers · help gate RED · 0 real qualification days · W378-G2/G3 PARTIAL at owner update routes only, G4 OPEN · pluginHealth/projectGraph routes unwired (0 `app.js` references), project-health route+UI wired · opt-in flags default OFF · no release GO. See the [wave snapshot](docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w495-w508.md).
- Explicit project isolation, fail-closed repository/worktree directories, controlled local coding-agent loop with real diff/test verification, durable leased prompt scheduling/cancellation/recovery, loopback security fence, machine-local runtime state.
- Read-only installed-agent discovery with persisted checkbox onboarding; DeepSeek Harness is an **honest manual handoff**, not an unattended agent.
- Project-scoped worktree lifecycle API/UI, safe loopback operations CLI (`make start|stop|status|doctor`), knowledge governance, custom adapter config loader, loopback-only Ollama runtime management client, encrypted attachment backup/restore evidence, safe rich-response renderer wired for assistant messages, failover policy/routing modules and resource telemetry/scheduler modules.
- Many advanced capabilities remain partial/pending (real Cezar scheduler delegation, full legacy API scoping, automatic quota failover, premium/rich chat UI, RTL/visual QA, worktree/claims, live telemetry, rollback). See [`REQUIREMENTS_TRACEABILITY.md`](docs/implementation/REQUIREMENTS_TRACEABILITY.md), [`RELEASE_READINESS.md`](docs/implementation/RELEASE_READINESS.md) and [`KNOWN_LIMITATIONS.md`](docs/guides/KNOWN_LIMITATIONS.md).
- Repository remains **private**; public distribution is not approved and needs a history/privacy/licensing audit.

Previously documented benchmark observations are historical and machine-specific; they are not universal model rankings and were not rerun in this slice.

See:
- `docs/guides/OWNER_QUICK_START.md` — launch, explicit projects, modes, agent discovery, handoff, recovery
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume (current: CP-2026-12-23-335)
- `docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w495-w508.md` — CP-335 wave snapshot at base/main `01662fbb` (merged state, known red, blockers, limits)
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
