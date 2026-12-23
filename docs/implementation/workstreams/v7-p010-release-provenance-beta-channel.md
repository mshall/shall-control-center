# V7.1 P0-10 / W378-G4 phase 1 — beta channel in releaseProvenance

**Status:** **FIXTURE_TESTED (pure evaluator only)** — beta is now a modelled channel alongside stable and development; **W378-G4 stays OPEN/PARTIAL** because runtime build/commit/channel/artifact observation is still absent. No release GO.
**Task:** `SW-539/P0-10/W378-G4-phase1` · **Branch:** `swarm/v7-p010-release-provenance-beta-channel` · **Base:** `5ff0e8eef2f505a790afccfcfed7eb75502b310d` (`5ff0e8ee`) · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Worktree:** `.worktrees/worker-539-release-beta`

## 1. Problem

The update center already accepts `stable|beta|development` (`UPDATE_CENTER_CHANNELS`), but `releaseProvenance` modelled only `stable|development`:

- a `beta` candidate was normalized to `null` and reported `channel_unsupported` (Mismatched);
- the report/policy channel plan snapshot only carried stable/development;
- a caller-provided `policy.channelPlan` override could make channels share a bundle id, profile name or port, and that collision was only noticed when two roles happened to use the value.

## 2. Change (strictly scoped)

| File | Change |
|---|---|
| `packages/shall-product/src/releaseProvenance.js` | `RELEASE_CHANNELS` = stable, beta, development; beta plan `com.shall.controlcenter.beta` / `shall-control-center-beta` / port `3999` / app name `Shall Control Center Beta`; `normalizeChannel` accepts beta (trimmed, case-insensitive); `buildChannelPlan` rejects any bundleId/profileName/port shared by two channels with `release-provenance/invalid-policy`; report policy and check evidence snapshots include all three channels; channel messages mention Beta; one new limitations line states the beta model is a declaration, not an observation, and W378-G4 is open. |
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | Limitation text only: evaluator models `stable|beta|development`; adapter never observes running build/commit/channel/artifact so W378-G4 remains open. No mapping/logic change. |
| `apps/local-runtime/test/v7-p010-release-provenance-beta-channel.test.js` | **NEW** — 9 pure-evaluator tests (below). |
| `packages/shall-product/test/releaseProvenance.test.js` | Beta default plan assertions; the old colliding-override test now expects `invalid-policy`; a separate valid-plan placement collision still asserts `cross_channel_collision`. |
| `apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js` | Beta fixture/placement; beta path is Verified with beta placement and Mismatched (placement codes, not `channel_unsupported`) with stable placement. |
| `apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js` | C08b beta block now asserts a complete beta attestation is Verified with beta placement, and beta+stable placement is Mismatched without `channel_unsupported`. |
| `apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js` | Static residual assertion updated: `RELEASE_CHANNELS` now includes beta; the runtime observation gap stays open. |

Not touched: `app.js`, v3 client, help, update center, packaging scripts, ledger/checkpoint docs, other provenance docs.

Stable (`com.shall.controlcenter.personal` / `shall-control-center` / `3995`) and development (`com.shall.controlcenter.dev` / `shall-control-center-dev` / `3996`) identities and ports are byte-for-byte unchanged. Beta values are the **evaluator's channel model**; `scripts/v64-package-helpers.mjs` CHANNELS still defines only stable/development and does not produce a beta artifact.

## 3. Behaviour after the change

| Situation | Result |
|---|---|
| complete beta records (installed/running/available/tested/receipt all beta placement) | `Verified` (synthetic caller attestations; `channel_unsupported` never appears) |
| available beta candidate vs installed beta (newer version/build/commit/artifact) | `update.kind = upgrade`, `Limited` pending exact-candidate test — not a channel change |
| same version different beta artifact | `Mismatched` `same_version_different_artifact` |
| beta channel claim with stable/development bundle/profile/port | `Mismatched` `bundle_id_channel_mismatch` / `profile_channel_mismatch` / `port_channel_mismatch`; channel stays `beta` (was `channel_unsupported` with channel `null`) |
| available candidate on another channel (beta↔stable, beta↔development) | `Mismatched` `channel_change` / `available_channel_mismatch` (unchanged) |
| unknown channel (e.g. `nightly`) | `Mismatched` `channel_unsupported` (unchanged) |
| `beta`, `BETA`, ` Beta ` | normalize to `beta` |
| plan override shares bundleId/profileName/port across channels | throws `ReleaseProvenanceError` code `release-provenance/invalid-policy` naming the field and channels |
| distinct plan override (e.g. custom beta values) | still evaluates; `report.policy.channelPlan` / check evidence echo all three channels |
| missing channel/build attestation | stays `Unknown`; never inferred, never Verified |

## 4. New test file — 9/9 pass

`apps/local-runtime/test/v7-p010-release-provenance-beta-channel.test.js`

1. beta is a first-class channel with distinct bundle/profile/port; stable/development identities unchanged and all three plans frozen.
2. complete beta attestation with beta placement is `Verified`; report and channel check echo the full three-channel plan.
3. available beta candidate compares with installed beta (`upgrade` → Limited exact-candidate test; same-version different artifact → Mismatched), no `channel_unsupported`.
4. beta channel claim with stable placement is `Mismatched` placement findings, not `channel_unsupported`.
5. available candidate on another channel stays `Mismatched` `channel_change` in both directions.
6. unknown channel stays `channel_unsupported`; beta aliases normalize.
7. colliding plan overrides (port, bundleId, profileName, case-insensitive bundleId) are rejected with `invalid-policy`.
8. distinct plan overrides still evaluate and appear in the report policy.
9. missing channel/build attestation stays `Unknown`; evaluator and adapter limitation text keep W378-G4 explicitly open.

## 5. Verification (actual commands)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p010-release-provenance-beta-channel.test.js` | **9 pass, 0 fail** |
| `node --test packages/shall-product/test/releaseProvenance.test.js` | **33 pass, 0 fail** |
| `node --test apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js` | **17 pass, 0 fail** |
| `node --test apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js` | **11 pass, 0 fail** |
| `node --test apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js` | **8 pass, 0 fail** |
| 13 related provenance/UI/route/signing suites | **102 tests: 99 pass, 3 skipped (opt-in), 0 fail**, exit 0 |
| `npm test -w packages/shall-product` | **1464 pass, 0 fail** |
| `npm test -w apps/local-runtime` | **2674 tests: 2597 pass, 2 fail, 75 skipped.** Both failures are branch/worktree environment facts unrelated to this change: `v10-r01-real-source-manifest` requires branch `main` (actual `swarm/v7-p010-release-provenance-beta-channel`), and the W518 pre-fix sensitivity test requires the main checkout's `node_modules` for its temp child. Every provenance/update/help/signing test in the package suite passed. |
| `npm run secret-scan` | **2052 tracked text files, 0 findings** (current tree only), exit 0 |
| `git diff --check` | clean |

The full-suite run rewrote the timestamp/digest of `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a test side effect; it was restored with `git checkout --` and is not part of this change.

## 6. Fixes made while implementing

- The prior policy test expected a colliding custom plan to be *evaluated* and only flagged if roles used both channels. That contradicts fail-closed plan validation, so it now asserts `invalid-policy` at policy time; `cross_channel_collision` remains covered by a valid-plan case where a stable candidate carries the development port and an available development candidate uses it.
- Adapter/runtime/C08b tests asserted the old beta-unsupported boundary; they now pin beta placement Mismatched and the valid beta path.
- The signing-gate validation static assertion pinned `RELEASE_CHANNELS` without beta; it now requires beta while keeping its runtime-observation residual assertions.
- New adapter assertion uses the check's `evidence` field (`buildCheck` output), not `details`.

## 7. Limits — W378-G4 remains OPEN, not closed by this slice

- **No runtime build/commit/channel/artifact observation exists.** Health/diagnostics still report version `0.1.0` only; no route calls `releaseProvenance`; a same-version rebuilt binary is still indistinguishable. The beta logic operates solely on caller-supplied attestations. This is the remaining W378-G4 gap.
- **Beta is modelled, not produced.** The macOS/Windows V6.4 packaging helpers still emit only stable/development; no beta app bundle, beta profile, beta port or beta artifact has been built or run. `3999` is the evaluator's declared value (not a packaging-script constant).
- No real code signing, notarization, codesign, notarytool, Gatekeeper or Windows Authenticode verification; signing remains caller-attested and synthetic in tests.
- No real installed app, packaged UI smoke, test receipt, update route or owner data was exercised for beta. A `Verified` beta result in tests is a pure synthetic-attestation result, not a release GO.
- Ledger/checkpoint/previous workstream docs still say `beta channel_unsupported` / W378-G4 OPEN; this slice does not edit them. The ledger's G4 wording and any pins that assert the old channel list need the integrator's follow-up.
