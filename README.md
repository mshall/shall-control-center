# Shall Control Center

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/shall-53B/shall-53B-logo-dark.svg" />
  <img src="brand/shall-53B/shall-53B-logo-light.svg" alt="Shall" width="238" height="76" />
</picture>

**Personal AI Engineering Operating System** — multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

## Status

**Development build — V7.1 implementation wave in progress (V7.1–V10 scope incorporated); docs checkpoint 2026-12-23 at docs/base/main `115717d2` (CP-341). No release GO; 0 real qualification days; opt-in flags default OFF.**

- **Last full integrated suite remains CP-339 at `6e40b048` (fresh private TMPDIR): 26 workspace blocks — 4873 tests · 4795 pass · 1 fail · 77 skipped · 0 cancelled.** The only failure was the expected stale R01 source-manifest evidence. **No full suite ran after CP-339:** w556's unfiltered local-runtime run was stopped/skipped after a real macOS Keychain prompt; all post-wave checks are targeted, keychain-free only. R01 manifest last refreshed at `ac8a380f` (**6/6**; **1740 files / 56,762,384 B / sha256 `84dff464…`**; still **valid:false / blocked / releaseReady:false / 8 blocks**, all six effective flags false) and is now **stale, pending lead refresh after the CP-341 merge** — no refresh claimed here. Final ledger (w600, source snapshot `3aa3f402`) **70 rows — 66 fixed-verified / 4 partial / 0 open** (High 23/2/0, Medium 41/2/0, legacy Low 2/0/0); remaining partial High `W378-G1`, `W378-G2`; partial Medium `W378-G4`, `SW-357-F2`; new **W598-F1 Medium** and **W598-F2 Low** recorded OPEN outside the matrix. R02 genuine model pass 0 blockers (**NOT R02/C4 qualified**; legacy blocked exactly 2; unkeyed seals, column-name-only scan, metadata rows; W598-F1/F2 open); R05 strict **evidence-level PASS 9/9 · 31/31 · 31/31 negative controls** (not qualification; `faultLab` pure/unwired); Help source v1.4.2, H08 **975/937/38 · 96.10% RED · 119 triggers**, 18 critical / 0 independent review, RED; 0 real qualification days; no GO.
- Current checkpoint at `115717d2` (**CP-2026-12-23-341**, superseding CP-340 at `d1a4d5c3`): delivery-review wave w560–w602 — R02 account model w562, hardening w574/w582, owner restore/account API+UI w575/w585/w592, independent w581 `6 tests / 95 matrix` and w598 `10/10 incl. 4 Chromium`; R05 strict unified report w570 + independent w573 `9/9`; watchdogRecovery w568 + independent w572 `14/14`; queue/HTTP/Steer w577/w583 + independent w590 `4 HTTP + 1 Chromium`; workspace tree w578/w580 + independent w591 `4/4`; rich responses w579/w586 + independent w594 `6 Chromium`; Help v1.4.2 w588/w596 + w599 pins `125 tests / 114 pass / 0 fail / 11 skip`; ledger follow-up 10 w600 `70 rows 66/4/0`; w601 R05/runtime pins `116/116`; w602 migration-0069 release-provenance identity fix `180/180`. **No full suite after CP-339; R01 stale pending lead refresh.** Acceptance register: `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` (final CP-341 gates + Arabic milestone table).
- Explicit project isolation, fail-closed repository/worktree directories, controlled local coding-agent loop with real diff/test verification, durable leased prompt scheduling/cancellation/recovery, loopback security fence, machine-local runtime state.
- Read-only installed-agent discovery with persisted checkbox onboarding; DeepSeek Harness is an **honest manual handoff**, not an unattended agent.
- Project-scoped worktree lifecycle API/UI, safe loopback operations CLI (`make start|stop|status|doctor`), knowledge governance, custom adapter config loader, loopback-only Ollama runtime management client, encrypted attachment backup/restore evidence, safe rich-response renderer wired for assistant messages, failover policy/routing modules and resource telemetry/scheduler modules.
- Many advanced capabilities remain partial/pending (real Cezar scheduler delegation, full legacy API scoping, automatic quota failover, premium/rich chat UI, RTL/visual QA, worktree/claims, live telemetry, rollback). See [`REQUIREMENTS_TRACEABILITY.md`](docs/implementation/REQUIREMENTS_TRACEABILITY.md), [`RELEASE_READINESS.md`](docs/implementation/RELEASE_READINESS.md) and [`KNOWN_LIMITATIONS.md`](docs/guides/KNOWN_LIMITATIONS.md).
- **Repository visibility:** the GitHub repository is currently **public**; this is a hosting setting and does **not** change product or release status (still no release GO). A history/privacy/licensing audit remains required before any release approval.

Previously documented benchmark observations are historical and machine-specific; they are not universal model rankings and were not rerun in this slice.

See:
- `docs/guides/OWNER_QUICK_START.md` — launch, explicit projects, modes, agent discovery, handoff, recovery
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume (current: CP-2026-12-23-341)
- `docs/implementation/R02_OWNER_DECISIONS_BRIEF_AR.md` — Arabic brief: the 13 R02 owner decisions OD-1…OD-13, recommendations, implications and genuine consent blockers
- `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` — CP-341 final delivery-review acceptance register: gates at `115717d2`, independent evidence, honest gaps and Arabic milestone table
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
