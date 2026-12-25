# Vanthor

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/vanthor/svg/vanthor-horizontal-dark.svg" />
  <img src="brand/vanthor/svg/vanthor-horizontal-light.svg" alt="Vanthor — Collective symbol and Custom Futuristic wordmark" width="320" height="84" />
</picture>

**The Unified AI Operating Platform**

**Intelligence. Under Your Command.**

Vanthor is the unified AI operating platform for multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

**العربية:** **فانثور** — the Arabic product name. See [Vanthor identity and RTL usage](docs/guides/vanthor-identity.md).

## Brand and identity

- **Name:** Vanthor · **Arabic:** فانثور · **Positioning:** The Unified AI Operating Platform · **Tagline:** Intelligence. Under Your Command.
- **Symbol:** the [Collective symbol](brand/vanthor/svg/vanthor-symbol.svg) · **Wordmark:** the [Custom Futuristic wordmark](brand/vanthor/svg/vanthor-wordmark.svg). Horizontal/vertical lockups, light/dark variants and app icons live under [`brand/vanthor/`](brand/vanthor/README.md).
- **Authority:** visuals and placement rules are defined in [`brand/vanthor/brand-guidelines.md`](brand/vanthor/brand-guidelines.md); approved palette and semantic tokens are defined once in [`brand/vanthor/design-tokens.json`](brand/vanthor/design-tokens.json). Do not duplicate or override those values in docs.
- **Language/RTL and compatibility:** see [`docs/guides/vanthor-identity.md`](docs/guides/vanthor-identity.md). English **Vanthor**; Arabic-localized copy **فانثور**; legacy names are compatibility aliases only; stable identifiers (including security settings) are unchanged.

## Status

**Development build — Vanthor Dev+Stable 0.1.0 (301), commit `75f59c67`; L4 PASSED 6811 tests /6639 pass /0 fail /172 skip /1239170ms; R01 e59a43ec blocked/releaseReady:false; guard exit0 4106 allowlisted/0 unallowed/528 entries; Device B 4 real gated+integrated commits (last 81035bf0 change-impact); w808 real merge-train provider wired (trusted CI config + composed owner review; governed IMM-02 composed precheck still fail-closed); app.js 16459 lines; persistent heartbeat LaunchAgent running; Device B initial dev only NOT sustained qualified; no GitHub Actions; commercial NO-GO.**

- **CI remediation delivered and verified in actual GitHub Actions (PR #6, merged `462b253c`):** PR run `51382678786` success (Linux Node 24 test 7m38s), main run `51385852041` success (exactly one `ci` run, no duplicate `security`; test 8m04s; total 10m15s); main run `51405102872` on `ec9bbc61` success (test 10m10s; **5383 tests · 5231 pass · 0 fail · 0 cancelled · 152 skipped**); earlier main run `51397534081` 5364/5212/0/152. Linux suite on these runs skipped only opt-in live / macOS-only host-probe tests. Before: 22 runs for 11 main pushes in 14:30–15:25 UTC window, 13 active ci/security runs at 15:24. Controls now on main: change-aware classifier, job timeouts, 900s test wall budget with process-group kill, npm + Playwright caches/Node 24 pin, safe per-ref concurrency (release never cancelled), hourly allowlisted stale-run audit, Dependabot npm minor/patch + GitHub Actions minor/patch groups. Four Dependabot-triggered PR CI runs were cancelled after merge to release shared capacity; old Dependabot PRs remain open. macOS Keychain STOP stands: no full macOS `npm test`; last full macOS suite remains **CP-339 at `6e40b048`** (4873 tests · 4795 pass · 1 fail · 77 skipped).
- **PWR Help v1.4.6 + independent audit** (w634 audit `848c59e7`, w635 fixes `f215a91a`/`10124856`): AI independent static/wired audit **PASS_WITH_FINDINGS** (not human review) corroborated the read-only wired GET + My Devices/Remote Control panel behavior and found 3 Low docs-accuracy issues (W634-F1 false “deep-frozen JSON reports” for HTTP transport; W634-F2 wrong wayfinding “My Devices” vs rendered **Remote Control**; W634-F3 absolute Refresh-only claim). **All three fixed in v1.4.6:** read-only JSON reports with frozen pure server sub-reports vs unfrozen HTTP/browser JSON; **Remote Control → Device Power & Recovery** EN+AR; GET on open, explicit Refresh, and current-view reload — no timer/polling. No runtime capability/hook/route/UI logic change. Source **607,089 B / raw `cda7202d…` / semantic `dd7342f6…`**; counts unchanged 30 articles / 18 critical / 160+160 sections / 60 examples / 101 interactive entries / 72 errorCodes. `v3-client.js` **33,229 lines / 2,829,343 B / `6c3bc6b6…`**; `app.js` `bcfa2169…` unchanged. H08 still **1,039 controls / 997 hooked / 42 missing / 95.96% RED / 164 triggers**; 39 PWR ids (36 hooked, 3 embedded-unmapped: thresholds/transfer/account-isolation). **Help still RED: `reviewed:false`, 18 critical pending, 0/18 independent human review, no post-v1.4.6 re-audit/human acceptance.** w634 audit 19/19 (311 related: 304 pass/0 fail/7 opt-in skip); w635 targeted 43 files/390 tests (375 pass/0 fail/15 opt-in skip); ledger 7+10 + CI governance 7/7 green. Evidence: `reports/evidence/v7-help-pwr-v146-2026-12-23.json`, `reports/evidence/v10-help-pwr-v145-independent-audit-2026-12-23.json`; v1.4.4/v1.4.5 evidence frozen.
- **Ledger unchanged (w632 snapshot source `580ab2c7`): 70 rows — 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN** (High 23/2/0, Medium 41/2/0); remaining PARTIAL High `W378-G1/G2`, Medium `W378-G4`, `SW-357-F2` (2 of 5 pure cores wired); no matrix flip. **R01** was last refreshed at `a7619b42` for CP-344 (1914 files / 62,606,718 B / `sha256:e68c1bf1…`; gate **valid:false / blocked / releaseReady:false**, 5 errors / 3 pending / 6 block codes); it is stale after the w634 audit + w635 Help v1.4.6 + CP-345 docs, and the final evidence-only refresh follows this clean docs commit, never claimed before it runs. R02/C4 not qualified; R05 evidence-level only; PWR read-only synthetic only, Intel untested; **0 real qualification days; no release GO.** Current snapshot: `docs/implementation/workstreams/v7-cp345-round130-help-audit.md` (+ CP-344 history); acceptance register `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` (CP-345).
- Explicit project isolation, fail-closed repository/worktree directories, controlled local coding-agent loop with real diff/test verification, durable leased prompt scheduling/cancellation/recovery, loopback security fence, machine-local runtime state.
- Read-only installed-agent discovery with persisted checkbox onboarding; DeepSeek Harness is an **honest manual handoff**, not an unattended agent.
- Project-scoped worktree lifecycle API/UI, safe loopback operations CLI (`make start|stop|status|doctor`), knowledge governance, custom adapter config loader, loopback-only Ollama runtime management client, encrypted attachment backup/restore evidence, safe rich-response renderer wired for assistant messages, failover policy/routing modules and resource telemetry/scheduler modules.
- Many advanced capabilities remain partial/pending (real Cezar scheduler delegation, full legacy API scoping, automatic quota failover, premium/rich chat UI, RTL/visual QA, worktree/claims, live telemetry, rollback). See [`REQUIREMENTS_TRACEABILITY.md`](docs/implementation/REQUIREMENTS_TRACEABILITY.md), [`RELEASE_READINESS.md`](docs/implementation/RELEASE_READINESS.md) and [`KNOWN_LIMITATIONS.md`](docs/guides/KNOWN_LIMITATIONS.md).
- **Repository visibility:** the GitHub repository is currently **public**; this is a hosting setting and does **not** change product or release status (still no release GO). A history/privacy/licensing audit remains required before any release approval.

Previously documented benchmark observations are historical and machine-specific; they are not universal model rankings and were not rerun in this slice.

See:
- `docs/guides/OWNER_QUICK_START.md` — launch, explicit projects, modes, agent discovery, handoff, recovery
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume (current: CP-2026-12-23-343)
- `docs/implementation/R02_OWNER_DECISIONS_BRIEF_AR.md` — Arabic brief: the 13 R02 owner decisions OD-1…OD-13, recommendations, implications and genuine consent blockers
- `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` — CP-343 delivery-review acceptance register: gates at `580ab2c7` (ledger snapshot `580ab2c7`), independent evidence, honest gaps and Arabic milestone table
- `docs/implementation/workstreams/v7-cp343-round129.md` — CP-343 round-129 wave snapshot at main `580ab2c7` (w620–w630 + w632 ledger/drift)
- `docs/implementation/workstreams/v7-cp342-round128.md` — previous CP-342 round-128 wave snapshot at main `2229dd41` (w604–w618; historical)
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
- [`brand/vanthor/`](brand/vanthor/README.md) — canonical Vanthor identity: Collective symbol, Custom Futuristic wordmark, lockups, palette tokens (`design-tokens.json`), guidelines and app icons
- [`docs/guides/vanthor-identity.md`](docs/guides/vanthor-identity.md) — canonical name, Arabic/RTL usage, compatibility and migration rules
- [`docs/guides/BRANDING.md`](docs/guides/BRANDING.md) — Vanthor branding guide and legacy asset boundary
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

The canonical direct CLI is `vanthor` (`vanthor --help`, `vanthor status`, `vanthor start`, …); `shall-control-center` is its deprecated compatibility alias and `node scripts/shall.mjs …` still works. See [Operations CLI](docs/guides/OPERATIONS_CLI.md) for the full command reference, including the explicit opt-in `vanthor migrate-data` command: a read-only `--plan` is the default, `--apply` requires explicit absolute `--source` and `--target` paths plus `--yes`, and it never runs automatically or changes the default data directory.

Mutable SQLite/WAL, attachments and logs live at `~/Library/Application Support/shall-control-center/data/` by default (`VANTHOR_DATA_DIR` overrides for CLI-managed runs; legacy fallback `SHALL_DATA_DIR`; a directly launched server reads `SHALL_DATA_DIR`). Legacy `data/` files were left untouched by the verified migration.

## Naming and compatibility

**Vanthor** is the current product name; **فانثور** is the Arabic-localized name. Legacy names — **“Shall Control Center”**, **“Shall”**, and legacy surface names such as “Shall Marketplace” or “Shall Design System” — are **compatibility aliases only**, retained for historical records and stable technical identifiers. They are not current product names.

The naming migration uses canonical `vanthor` spellings for the CLI and its six CLI configuration variables, with the legacy forms kept as fallback. It does not rename data, routes or security boundaries:

- canonical command: `vanthor` (the command shown by `--help`); `shall-control-center` is a deprecated compatibility alias and `node scripts/shall.mjs …` still works. Script paths `scripts/shall.mjs` and `scripts/ensure-shall-workspace.mjs` are unchanged.
- canonical CLI configuration variables (legacy fallback): `VANTHOR_DATA_DIR` → `SHALL_DATA_DIR`, `VANTHOR_STATE_DIR` → `SHALL_STATE_DIR`, `VANTHOR_RUN_DIR` → `SHALL_RUN_DIR`, `VANTHOR_LOG_DIR` → `SHALL_LOG_DIR`, `VANTHOR_HOST` → `SHALL_HOST`, `VANTHOR_PROFILE_CONFIG` → `SHALL_PROFILE_CONFIG`. A canonical variable wins when present, even when empty; the legacy fallback applies only when the canonical variable is absent. These six are the only aliased variables.
- security identifiers, explicitly unchanged and legacy-only: `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `x-shall-token` / `X-Shall-Api-Token`, `x-shall-runtime`. No `VANTHOR_*` security aliases are implemented.
- legacy-only config/profile names: `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT` (profile file keys), `PORT`, `SHALL_COCKPIT_AUTOSTART`, and the other non-aliased `SHALL_*` variables (e.g. `SHALL_MARKETPLACE`, `SHALL_AGENT_ADAPTERS_FILE`).
- workspace packages and imports: `@shall/*`, `packages/shall-*`; the root package name is `vanthor`, with `bin` names `vanthor` and deprecated `shall-control-center`
- storage and formats: `~/Library/Application Support/shall-control-center/`, `shall.v3.*` browser keys, `shall-handoff-v1`, `shall-context-package`
- app identity: `Shall Control Center.app`, `ShallHost`, `Shall.icns`, bundle id `com.shall.controlcenter.personal`
- repository, flags and skill ids: `mshall/shall-control-center`, `SHALL_MARKETPLACE`, `shall-marketplace` (display name Vanthor Marketplace)
- runtime health `app` field: the CLI accepts canonical `Vanthor` and the legacy `Shall Control Center` channel value

No database or data migration is required for the name change: the data directory, database name, localStorage keys and wire formats stay as they are. Historical records (dated audits, evidence, changelog and archived workstreams) are preserved verbatim. Full rules, language/RTL guidance and the legacy asset boundary: [`docs/guides/vanthor-identity.md`](docs/guides/vanthor-identity.md).

## Principles (non-negotiable)

- **$0.00 additional spending** — paid APIs, cloud AI platforms, cloud workers and cloud GPU are disabled until explicitly authorized through a scoped, expiring confirmation.
- **Local-first** — fully operational standalone; AWS relay and private networking are optional remote-access modes.
- **Provider independence** — Kimi, Claude, Cursor, Codex, OpenCode and local models are replaceable execution engines; authoritative state lives in Vanthor.
- **No fabrication** — nothing is reported complete without verification evidence.
- **Privacy** — private, invitation-only; tenant/project isolation enforced in the data layer, not the frontend.
