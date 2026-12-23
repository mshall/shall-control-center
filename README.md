# Shall Control Center

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/shall-53B/shall-53B-logo-dark.svg" />
  <img src="brand/shall-53B/shall-53B-logo-light.svg" alt="Shall" width="238" height="76" />
</picture>

**Personal AI Engineering Operating System** — multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

## Status

**Private development build — V7.1 implementation wave in progress (V7.1–V10 scope incorporated); docs checkpoint 2026-12-23 at base/main `ddafe51d` (CP-337). No release GO; 0 real qualification days; opt-in flags default OFF.**

- **Final integrated full suite is green at `ddafe51d` (fresh private TMPDIR): `npm test` exit 0 — 4661 tests · 4584 pass · 0 fail · 77 skipped · 0 cancelled, 26 workspace blocks.** Test side-effect report churn was restored; tree clean. `node scripts/secret-scan.mjs`: 2003 tracked text files, 0 findings at `ddafe51d`. R01 source-manifest evidence was refreshed on the final clean docs tree after CP-337 (see `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json`; test 6/6); gate remains **valid:false / blocked / releaseReady:false / 8 blocks**, all optional flags false. Historical intermediate baselines: `0c0ee759` — 4602/4521/6/75; `5085e4bf` — 4589/4511/3/75; `c2a23416` — 4563/4485/4/74. **Still no release GO:** R05 strict fail 3/9 scenarios · 11/31 criteria · 20 missing · 40 blockers; R02 exactly 2 `account_manifest_missing` blockers (design only); Help RED 18 critical / 0 independent review (H08 931 controls · 893 hooked · 38 missing · 95.92% RED; missing dedicated Release/Context/Project Health help content); W378-G2/G3 partial at owner update routes only, G4 open; 0 real qualification days; pluginHealth/projectGraph routes unwired.
- Current checkpoint at `1ee68220` (**CP-2026-12-23-336**, superseding CP-335 at `01662fbb`; CP-335 was merged by w508 at `49789f22`): **Project Health UI W491-O1 Low fixed by w504** (`v3-client.js` 6ca115a9…, 2,509,193 bytes; status/severity derived from reasons; 8 tests; live w491 2/2, w478 E2E 8/8) and **w509 independent validation PASS — 13 tests**: exact forged healthy flip refused, **83-case matrix 70/83 pre-fix leaks → 0**, per-dimension 51/51 and summary 23/23 refused; residual Low **W509-O1** (summary classification counts not tied to reasons) and **W509-O2** (freshness counts not tied to evidence arrays); the browser still does not recompute the digest (route recomputes). **w507 H08 validation pins**: all 7 input hashes re-pinned to final `v3-client.js` **6ca115a9… / 2,509,193 bytes**; opt-in live wrapper tolerates only the documented **±1 Git-plugin fixture** variance with **missing=38** and static 931/893/38 strict; **SW-500-F1** doc fixed; default 10 tests → 9 pass / 1 skipped, live 10/10; Help gate still **RED (18 critical unreviewed, 0/18 independent)**. **w510 ledger follow-up 6 at `87cc1ced`**: **70 rows — 53 FIXED_VERIFIED · 12 PARTIAL · 5 OPEN** (High 16/8/1, Medium 35/4/4, Low 2/0/0), no matrix flips; low-only W477-O1/O2, W469-O1, W491-O1, SW-500-F1 fixed; W491-O2/W469-O2 Info, **SW-487-F1 Medium** (no dedicated help content) and **SW-487-F2 Low** (no `?` triggers) stay open. **w511 final ledger-validation pins 10/10 + 7/7**: 164 distinct commits, 814 path references / 215 distinct paths, 117 JSON / 167 Markdown commit tokens. **Carried from CP-335/334:** R05 36 green pins (109 related, 48 fingerprints) with strict **fail 3/9 · 11/31 · 20 missing · 40 blockers**; R02 exactly **2 `account_manifest_missing` blockers** + w489 design only; H08 931/893/38 / 95.92% RED; **0 real qualification days**; **W378-G2/G3 PARTIAL at owner update routes only, G4 OPEN**; pluginHealth/projectGraph routes **unwired**, project-health route+UI wired; opt-in flags default OFF; **no GO**. See the [wave snapshot](docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w504-w512.md).
- Explicit project isolation, fail-closed repository/worktree directories, controlled local coding-agent loop with real diff/test verification, durable leased prompt scheduling/cancellation/recovery, loopback security fence, machine-local runtime state.
- Read-only installed-agent discovery with persisted checkbox onboarding; DeepSeek Harness is an **honest manual handoff**, not an unattended agent.
- Project-scoped worktree lifecycle API/UI, safe loopback operations CLI (`make start|stop|status|doctor`), knowledge governance, custom adapter config loader, loopback-only Ollama runtime management client, encrypted attachment backup/restore evidence, safe rich-response renderer wired for assistant messages, failover policy/routing modules and resource telemetry/scheduler modules.
- Many advanced capabilities remain partial/pending (real Cezar scheduler delegation, full legacy API scoping, automatic quota failover, premium/rich chat UI, RTL/visual QA, worktree/claims, live telemetry, rollback). See [`REQUIREMENTS_TRACEABILITY.md`](docs/implementation/REQUIREMENTS_TRACEABILITY.md), [`RELEASE_READINESS.md`](docs/implementation/RELEASE_READINESS.md) and [`KNOWN_LIMITATIONS.md`](docs/guides/KNOWN_LIMITATIONS.md).
- Repository remains **private**; public distribution is not approved and needs a history/privacy/licensing audit.

Previously documented benchmark observations are historical and machine-specific; they are not universal model rankings and were not rerun in this slice.

See:
- `docs/guides/OWNER_QUICK_START.md` — launch, explicit projects, modes, agent discovery, handoff, recovery
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume (current: CP-2026-12-23-337)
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
