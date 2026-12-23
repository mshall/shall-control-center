# CP-2026-12-23-344 — CI remediation delivered, PWR Help v1.4.5, ledger unchanged, no GO

> **Status:** active · main wave base `4fddf9a2` (PR #6 merge `462b253c`; PWR Help v1.4.5 merge `4fddf9a2`) · **no release GO** · 0 real qualification days · optional flags default OFF.
> **Task:** CI remediation follow-through + SW-633 PWR-HELP-V145 + CP-344.
> **As of:** 2026-12-23 (Asia/Dubai). Targeted keychain-free checks only; macOS full `npm test` remains stopped.

## 1. GitHub Actions remediation — merged and actually verified

PR #6 (`ci/ci-usage`) merged to `main` at **`462b253ce20d0c28980823c008b65835960b1e75`**.

| Evidence | Result |
|---|---|
| PR run `51382678786` (`ed65f0f4`) | **success** — classify-changes 10s, secret-scan 15s, Linux Node 24 test job 7m38s; trigger-to-completion 11m59s including shared-runner queue |
| Main run `51385852041` (`462b253c`) | **success** — exactly one `ci` run, no duplicate `security`; classify 13s, secret-scan 16s, Linux test 8m04s; total 10m15s |
| Linux suite (`ci.yml`) | **5363 tests · 5211 pass · 0 fail · 0 cancelled · 152 skipped** (opt-in live / macOS-only real host-probe skips); budget status `passed` |
| Before, recovery snapshot | Incident window 14:30–15:25 UTC: **22 runs for 11 main pushes** (11 ci + 11 security; all 11 ci cancelled); at 15:24 **13 active ci/security runs** queued/in-progress; 10 cancelled manually to recover capacity. Older failing main CI `51323965716` failed 55 tests |

Controls now on `main`:

- **Change-aware CI:** `scripts/ci/classify-changes.mjs` skips test work only for docs-only changes (`README`, `LICENSE`, `CHANGELOG`, plain `docs/**/*.md` excluding `docs/help` and scripts/tests/workflows/data). Empty/forced/missing-base is full tests.
- **Bounded jobs:** job timeouts in every workflow; Linux test stage wrapped by `scripts/ci/run-budgeted-tests.mjs` with a **900 s** wall-clock budget, process-group termination and JSON + job-summary result.
- **Safe concurrency:** superseded per-ref PR/main CI runs cancel; release uses `cancel-in-progress: false`; releases/deployments are never cancelled by CI controls.
- **Capacity controls:** Node 24 pinned; npm cache; Playwright browser cache and OS deps on cache miss; `test-concurrency=2`; hourly stale-run audit allowlisted to `mshall/shall-control-center` and only `ci`/`security`, dry-run unless explicitly applied; no release/deployment in the allowlist.
- **Dependabot:** npm minor/patch group + GitHub Actions minor/patch group.
- **Linux/current-main repairs:** zombie PID liveness; host-independent discovery/handoff/A05 fixtures; deterministic `git init -b main`; portable Chrome resolution with honest missing-browser skip; W356-D1 candidate filter compatible with the widened scheduler SELECT; backup 0069 fixture and migration-count expectations; current token/RTL/R03/ledger validation pins; R01 detached-PR branch fallback and host-aware provenance comparison.
- After the merge, four Dependabot-triggered PR CI runs were cancelled to release shared capacity; no Shall `ci`/`security` run was active at closure. Old Dependabot PRs remain open (not modified/closed). No Kiorly repository was touched.

## 2. PWR Help v1.4.5 — content matches the read-only wired state

Worker **w633 / PWR-HELP-V145**, commit `05b78d82`, merged at `4fddf9a2`.

- `docs/help/shall-help.v1.json`: **v1.4.5**, **605,764 B**, raw SHA-256 **`d5ea50aa8d5f654503d7a0e9ce0b371de7adce160571c918f781e3f36f40a7d2`**, semantic **`2565a68376a0ff772fd7c894cb799667f519d5f50505d8f94fdf87ce1a522d0c`**.
- Counts unchanged: **30 articles / 18 critical / 160 EN + 160 AR sections / 60 examples / 101 interactive entries / 72 errorCodes / 20 flags / 262 benchmark queries**.
- `packages/shall-product/src/contextualHelp.js`: PWR sets (`power-panel`, `power-readiness`, `power-capabilities`) and the power-recovery article EN/AR now describe the **owner-only read-only `GET /api/v1/v7/power-recovery/readiness` route + My Devices read-only Device Power & Recovery panel wired by w620**, on-open GET + explicit Refresh re-reading the same route, **server-injected facts only**, default all-untested, **no polling, probes, commands, actions or real device/battery/relay/Intel execution**. Stale “model-only / not wired” and “موديل بس ومش موصول” wording was removed.
- Current wiring truth: **101 embedded pure helpIds**, **39 PWR ids**, **36 PWR ids wired in hooks**, **3 embedded but unmapped** (`thresholds`, `transfer`, `account-isolation`). H08 live inventory remains **1,039 controls / 997 hooked / 42 missing / 95.96% RED / 164 ? triggers**, 79 surfaces (78 with controls).
- Generated `HELP_CONTEXTUAL` embed in `apps/local-runtime/src/v3-client.js` regenerated from pure EN/AR answers: **33,225 lines / 2,828,948 B**, SHA-256 **`aa84a9219459d24b3dd082d63f519b0f512173e3fc799161e81ab9b03f6cb755`**. `app.js` unchanged (`16,284` lines / `1,003,917 B` / `bcfa2169…`).
- New evidence: `reports/evidence/v7-help-pwr-v145-2026-12-23.json`; new workstream `docs/implementation/workstreams/v7-help-pwr-v145-2026-12-23.md`. Historical v1.4.4 PWR evidence stays frozen; current Help pins refreshed with `pinRefreshW633` in H08/new-UI validation evidence.
- **Help gate remains RED / NOT reviewed:** `reviewed:false`, 18 critical pending, **0/18 independent**, no post-v1.4.5 independent re-audit/human acceptance, benchmark unreviewed. Content correction is not review approval. No GO.

## 3. Ledger and validation state

- Ledger remains **70 rows — 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN** (High 23/2/0, Medium 41/2/0, legacy Low 2/0/0), snapshot source **`580ab2c7`** via w632; no row added/removed/flipped by CI or Help v1.4.5.
- Remaining partial rows: High `W378-G1`, `W378-G2`; Medium `W378-G4`, `SW-357-F2` (2 of 5 pure cores wired: `evidenceGate` w564 + `ownerReadinessReport` w625; verificationDossier, permissionRehearsal, faultLab still unwired).
- Targeted checks on merged Help + ledger + CI: **62 tests — 61 pass / 0 fail / 1 opt-in skip** (PWR Help, H03 re-audit, H08 static validation, ledger 7, ledger validation 10, CI governance 7).
- w633 targeted Help/pure/ledger/CI bundle: **238 tests — 233 pass / 0 fail / 5 skipped** (opt-in browser only). No Keychain/SecureStore/credentials test; no full macOS `npm test`.
- GitHub Linux main CI run `51385852041` (before Help v1.4.5/CP docs) was green **5363 / 5211 / 0 / 152**. A final main CI run on the CP-344/Help/evidence tree is the closing gate; do not claim it before its result.

## 4. R01 and remaining gates

- R01 refreshed before CI closure at `c050e5ee` on the PR #6 tree: **1912 files / 62,584,554 B / `sha256:fa30e7a5792811f78c3a54734a44920dd961a14c3b1fe17384f8e6240b38a4eb`**; validation digest valid, gate **valid:false / blocked / releaseReady:false**, 5 errors / 3 pending / 0 info, 6 block codes, six effective flags false. It predates Help v1.4.5 and this CP docs commit, so it is stale for the new tree.
- Final evidence-only R01 refresh follows this CP-344/Help docs commit on the clean tree; the final response must report the new digest. CP-344 itself never claims the post-docs refresh is already in place.
- Not delivered / honest gaps: W378-G1/G2/G4 + SW-357-F2 partial; no production signing/keys/producer/beta artifact; R02/C4 not qualified (unkeyed seals, column-name-only scan, metadata rows, legacy blocked exactly 2); R05 evidence-level only with faultLab pure/unwired; Help RED with 18 critical unreviewed and 0/18 independent; PWR read-only + synthetic only, no real hardware/power/relay actions, Intel x86_64 untested; **0 real qualification days; no release GO**.
