# W881 — remaining runtime/CLI/remote-mobile/marketplace product-facing brand copy

> **Status:** BUILT · FIXTURE_TESTED (focused Node/real-git tests only) · committed local only, **not merged**, no full L4, no live runtime/server/browser run.
> **Task:** FOUNDER rebranding SWARM — remaining active product-facing/technical strings outside `app.js`/`v3-client` in the exclusive worker scope. · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w881-runtime-cli-rebrand` · **Branch:** `swarm/vanthor-runtime-cli-rebrand` · **Worktree:** `.worktrees/worker-881-runtime-cli-rebrand`
> **Base HEAD verified:** `331db10276ce36297301d1df539c1072bb33b6b2` (clean) · **As of:** 2026-12-26 (GST) · Node v24.15.0
> **Evidence:** [`reports/evidence/w881-runtime-cli-rebrand/summary.json`](../../../reports/evidence/w881-runtime-cli-rebrand/summary.json)
> **Local-only:** no push/PR/fetch/`origin`/`gh`, no Kiorly, zero spend/credentials/external network, no full L4, no allowlist/R01/pins/evidence-history edits.

## 1. Answer first

The earlier Vanthor slices had already canonicalised most of this scope at `331db102` (CLI help/version/status/doctor copy, remote-mobile page/manifest/service worker, marketplace package description, identity constants and health/log compatibility). This pass swept the remaining active copy in the exclusive scope and fixed every unintended current legacy brand reference it found:

- **13 product/source files** updated: runtime helper modules (integrations label, three automated-git identities, settings-registry visible-control copy, data-compat informational surface, server header) and the two printed HTML report generators (owner report + Smart Spec report now embed the approved inline Vanthor lockup and canonical icon routes instead of legacy 53B artwork).
- **4 package source files** updated: Vanthor Backups display label, onboarding audit note/comment, Codex provider rate-limit copy, and canonical `Vanthor Marketplace` source headers while keeping package ids/imports unchanged.
- **Tests:** new [`apps/local-runtime/test/w881-runtime-cli-rebrand.test.js`](../../../apps/local-runtime/test/w881-runtime-cli-rebrand.test.js) (7 tests; canonical brand + compatibility aliases on CLI/remote-mobile/marketplace/runtime copy/reports/git identities/data-compat) and updated module-specific [`v6-owner-report.test.js`](../../../apps/local-runtime/test/v6-owner-report.test.js) assertions for the canonical report lockup. Existing identity, data, guard, marketplace, provider, onboarding, settings and real-git tests stay green.
- **Guard delta:** 4320 → **4316 findings** (4 spaced legacy strings removed: 2 active copy strings in the initial sweep + 2 retired template-path reads in the existing data-compat test follow-up), **0 unallowed**, 660/660 allowlist entries still matched, **0 unused/errors**. Allowlist untouched.
- **Remaining in-scope literal brand references:** **6** occurrences, all in four compatibility places (listed in §4). No unintended active legacy product copy remains in the exclusive scope.

## 2. Changes

| Surface | File | Change |
|---|---|---|
| Integrations | `apps/local-runtime/src/integrations.js` | Browser sign-in comment names Vanthor. Google Drive backup folder **display label** → `Vanthor Backups`; the Drive folder URL and backups repository URL are unchanged stable identifiers. |
| Automated git identities | `apps/local-runtime/src/lifecycleIntegration.js` | Commit author → `Vanthor Lifecycle Integration`; reserved-domain email → `lifecycle-integration@vanthor.invalid`. |
| Automated git identities | `apps/local-runtime/src/localCIMergeGateIntegrator.js` | Commit author → `Vanthor Local CI Gate`; email → `local-ci-gate@vanthor.invalid`. |
| Automated git identities | `apps/local-runtime/src/localMergeTrainGit.js` | Commit author → `Vanthor Local Merge Train`; email → `local-merge-train@vanthor.invalid`. |
| Printed owner report | `apps/local-runtime/src/ownerReport.js` | Header renders the shared `renderVanthorLockup()` inline SVG (approved Collective symbol + Custom Futuristic wordmark) instead of two legacy logo `<img>` routes; canonical `/assets/vanthor/...` favicon/PWA icon links; footer no longer calls the old 53B assets current. |
| Printed Smart Spec report | `apps/local-runtime/src/specReport.js` | Same canonical inline lockup and canonical `/assets/vanthor/...` icon links; legacy 53B logo image routes removed. |
| Runtime entry header | `apps/local-runtime/src/server.js:1` | Canonical-first header: `Vanthor — local runtime entry point (spec §161). Legacy name (compatibility alias): …` (literal kept only as the explicitly labelled alias; allowlist entry stays matched). |
| Settings registry copy | `apps/local-runtime/src/settingsRegistry.js:659` | Visible-control `current` copy says `#v3-diagnose runs live diagnostics from the Settings view.`; no legacy-named internal function in product copy. Label already `Diagnose Vanthor`. |
| Data-compat map | `apps/local-runtime/src/vanthorDataCompat.js:1477` | `bundle-id.stable.surfaces` now points at `packaging/macos/Vanthor.app/Contents/Info.plist` per w879's rename interface. Stable bundle id `com.shall.controlcenter.personal` and all data/Keychain identifiers unchanged. |
| Marketplace source headers | `packages/shall-marketplace/src/index.js`, `access.js` | Headers now `Vanthor Marketplace — …` (matching `providers.js`/`fixture-adapter.js`); package id `@shall/shall-marketplace` and every registry/provider/id contract unchanged. |
| Onboarding copy | `packages/shall-onboard/src/index.js` | Header comment and audit provenance note (`onboard.repo_imported`) name the Vanthor UI. Existing legacy workspace default name and the stable seeded onboarding project/repository ids remain for existing data compatibility; `projectName` was already `Vanthor`. |
| Provider compliance copy | `packages/shall-providers/src/index.js` | Codex adapter `rateLimitRespect` now says `… and Vanthor backs off`. Adapter kinds, capability and compliance semantics unchanged. |
| Tests | `apps/local-runtime/test/v6-owner-report.test.js`, `apps/local-runtime/test/w881-runtime-cli-rebrand.test.js` | Updated report assertions to canonical inline lockup/canonical icon routes; added new unique rebrand surface test (fragment-built legacy literal so the new file adds zero guard findings). |

### Printed report residual check

`ownerReport.js` and `specReport.js` no longer reference `/assets/brand/*` or legacy 53B logo artwork; the asset/route loader (`branding.js`, `brand.js`, `logoMotion.js` legacy engine) stays untouched for installed-client compatibility and existing tests per the prior UI-brand slice.

## 3. Verified canonical surfaces that needed no edit at this HEAD

| Surface | Evidence |
|---|---|
| CLI `scripts/shall.mjs` | `--help` prints `Vanthor operations CLI`, canonical tagline + positioning, `vanthor <command>`, and the deprecated alias notice; `--version` prints `Vanthor operations CLI 0.1.0`; isolated temp-dir `doctor`/`status` human copy is Vanthor. No source edit needed. |
| Identity/health/log compatibility | `vanthorIdentity.js` `productName/displayName/tagline/positioning/arabic` canonical; legacy `oldName`, command alias, `SHALL_*` prefix and accepted health app labels intact; `server.js` log labels use `brand.appName`; CLI parser accepts both families. |
| Remote-mobile UI | `remote-mobile/index.html` title/description/application-name/og/title/vanthor favicon/icon routes, `manifest.webmanifest` `name`/`short_name`/`description`/`tagline`/`/remote/` scope+id+/assets/vanthor icons, `app.js` header, `sw.js` Vanthor cache `vanthor-remote-shell-v2` and offline copy all canonical. Stable device-pairing URI scheme (`shall-remote://pair…`), `shall.remote.*` storage keys and legacy cache-prefix eviction retained. |
| Marketplace | `packages/shall-marketplace/package.json` name `@shall/shall-marketplace` preserved with description `Vanthor Marketplace — …`; provider ids/labels (21st.dev, UI8, HorizonX, UberDesigner, Spline, Forge by UI8) unchanged; `docs/guides/SHALL_MARKETPLACE_SKILL.md` is canonical and keeps stable skill id `shall-marketplace` with display name **Vanthor Marketplace**. |
| Owner/spec report escaping | New test asserts report titles/SVG lockup escaping and canonical accessible names (`role="img" aria-label="Vanthor"` / custom `Vanthor Dev`). |

> **Installed-skill residual:** the desktop session's installed skill copy under `~/.dsh/skills/shall-marketplace/SKILL.md` still presented the retired surface name in its catalog description during this session. It is outside this git worktree and was not edited; the repo-side guide is canonical. Lead / w880 should sync the installed copy if in scope.

## 4. Remaining legacy-brand literals in exclusive scope (compatibility exceptions)

Guard after: **60 in-scope findings**, all reviewed/allowlisted compatibility identifiers or the labelled exceptions below. The only `spaced` legacy-name occurrences left in the exclusive scope are **6 lines in 4 files**:

| File:line | Role |
|---|---|
| `apps/local-runtime/src/server.js:1` | Explicitly labelled legacy name (compatibility alias) in the entry-point header comment. |
| `apps/local-runtime/src/vanthorIdentity.js:34` | `oldName` compatibility alias value (kept; legacy alias values must not change). |
| `apps/local-runtime/src/vanthorIdentity.js:67` | Compatibility explanation comment for accepted health labels. |
| `scripts/shall.mjs:751` | Compatibility explanation comment for the legacy health-label family. |
| `scripts/shall.mjs:755` | The single packaging-anchor legacy health predicate literal kept for w879's Development-channel rewrite (existing identity test pins exactly one occurrence). |
| `scripts/shall.mjs:950` | Compatibility comment for parsing startup logs written by older builds. |

Other reviewed non-copy exceptions kept: `@shall/*` packages/imports and `packages/shall-*` paths; `SHALL_*` security/legacy env names; `VANTHOR_*` precedence; `shall.v3.*` browser keys and schema/action ids; app-support/DB/tool/worktree paths and bundle/profile ids; `com.shall.controlcenter.*`; the legacy macOS app-bundle/executable paths; `SHALLBACKUP1` / `SHALLENC1` / `.shallbak` backup magic/extension and the `packages/shall-backup/src/index.js:229` + `encryptedBackup.js:831` archive-format error wording; `owner: 'shall'` local-model ownership marker; `shall-remote://pair…` URI scheme; legacy remote shell cache prefix eviction; legacy image/53B loader in `branding.js`/`brand.js`/`logoMotion.js`; repo/account names `mshall`; `apps/local-runtime/src/vanthorDataCompat.js` legacy profile/path constants.

## 5. Follow-up outside this exclusive scope (for the Lead / w876 / w877)

At base HEAD `331db102`, guard findings in the UI-owner files are:

| File | Guard findings | Variant / exact lines | Assessment |
|---|---|---|---|
| `apps/local-runtime/src/app.js` | **12 findings** | `kebab` only; lines **258, 262, 288, 289, 294, 295, 296, 297, 299, 987** | All stable paths / Keychain profile ids / database basename. **No spaced legacy brand copy.** Other capital-word lines 280, 327, 328, 9615 are stable Info.plist key names, Keychain reads and the `markLoadedByShall` identifier. One prose residual for w876: line **9566** internal comment still says "the Control Center". |
| `apps/local-runtime/src/v3-client.js` | **1 finding** | `spaced` only; line **39** | Harness slice marker comment kept verbatim (54 UI test harnesses slice from it). Other capital-word lines 51, 55, 60, 12969, 35560, 35622, 35904, 36141, 36716 are internal identifiers, the legacy `renderShallLogo` test-fallback stub, or `diagnoseShall`/`lockShall` names; not user-visible legacy copy. |
| `apps/local-runtime/src/v3-style.css` | **0 findings** | — | Clean. |

Also outside the exclusive scope: `apps/remote-relay/src/server.js:1` header comment still says "Shall Remote Relay (V3.0)" — not edited here (not in w881 exclusive scope; recommend a small follow-up by its owner). Historical records/migration SQL comments and tests were intentionally not rewritten.

## 6. Verification

All commands executed inside the assigned worktree with Node v24.15.0 and a worktree-local untracked `node_modules/@shall/*` symlink shim for workspace imports (no external network). Full counts are in [`summary.json`](../../../reports/evidence/w881-runtime-cli-rebrand/summary.json).

| Group | Command (files) | Tests | Result |
|---|---|---:|---|
| Rebrand surface (new) | `w881-runtime-cli-rebrand.test.js` | 7 | 7 pass |
| Identity + data compat | `vanthor-runtime-identity.test.js`, `vanthor-data-compat.test.js` | 47 | 47 pass |
| Marketplace | `packages/shall-marketplace/test/{marketplace,providers,access}.test.js` | 15 | 15 pass |
| Brand guard + policy | `vanthor-{brand-guard,historical-allowlist,tests-compat-policy,docs-identity}.test.js` | 81 | 81 pass |
| Providers + onboarding | `packages/shall-{providers,onboard}/test/*.test.js` | 14 | 14 pass |
| Settings registry | `v62-settings-registry.test.js`, `v65-settings-registry.test.js` | 22 | 22 pass |
| Local git gate + merge train | `local-ci-merge-gate-real-git.test.js`, `local-merge-train-real-git.test.js` | 30 | 30 pass |
| Lifecycle integration evidence gate | `v7-p108-lifecycle-evidence-gate.test.js` | 14 | 14 pass |
| CLI data + packaging identity | `vanthor-data-cli.test.js`, `vanthor-packaging-identity.test.js` | 13 | 13 pass |
| **Total focused** | 18 test files across the rows above | **243** | **243 pass / 0 fail / 0 skipped** |

- Brand guard: `node scripts/branding/check-legacy-branding.mjs --json` → exit **0**; before `4320 findings / 4320 allowlisted / 0 unallowed / 660 entries / 0 unused`; after initial commit `4318 / 4318 / 0 / 660 / 0`; after data-compat test path follow-up **`4316 / 4316 / 0 / 660 / 0`**; active source scope findings `62 → 60`; new test/doc/evidence contribute **0** findings.
- CLI smoke (read-only, isolated temp state dir): `node scripts/shall.mjs --version` → `Vanthor operations CLI 0.1.0`; `--help` canonical banner/usage; `doctor`/`status` human copy canonical Vanthor.
- `git diff --check` clean; `node scripts/secret-scan.mjs` exit 0, **0 findings**.
- **Follow-up path alignment (after initial commit):** `apps/local-runtime/test/vanthor-data-compat.test.js` lines 209/224 now read `packaging/macos/Vanthor.app/Contents/Info.plist`. Without w879's renamed template on this branch: 32 pass / 1 fail (only that path read). With w879's template rename simulated by a temporary untracked symlink: 33/33 pass; symlink removed. See `postFollowUpVerification` in `summary.json`.
- **Not run:** `v6-owner-report.test.js` app-level test (imports `app.js`; external packages `hono`/`@hono/node-server` absent and offline `npm ci` failed `ENOTCACHED` on `simple-icons`), so its pure assertions were mirrored in the new passing test and its file was updated for canonical output. No full L4, no live Chromium/browser or PDF visual capture, no real server start/stop run, no live data/Keychain/network.

## 7. Protected / non-claims

- No `scripts/branding/allowlist.json`, R01, pins, ledger, historical evidence, CHANGELOG, docs/guides or packaging edits. No `app.js`, `v3-client.js`, `v3-style.css`, `scripts/v64-package-helpers.mjs` or test files owned by w876/w877/w879/w880 changed.
- `vanthorDataCompat.js` surface path depends on w879 renaming the macOS template to `packaging/macos/Vanthor.app`. Per w879's status notice, w879 made the approved path-only edits in `branding.test.js`, `v64-*` updater tests, `vanthor-packaging-identity.test.js` and `vanthor-tests-compat-policy.test.js`, but did not edit `vanthor-data-compat.test.js` (compat scope). **W881 follow-up** updates the two template-path reads in `vanthor-data-compat.test.js` (lines 209 and 224) to `packaging/macos/Vanthor.app/Contents/Info.plist`; assertion values are unchanged (bundle id remains stable). On this branch alone the strict path read is the only expected failure of that file (32/33 pass) because the renamed template arrives with w879; with the renamed template present via a temporary untracked symlink simulation the file passes **33/33**, and the symlink was removed. The integrated tree must include w879's template rename for this assertion to pass.
- Git identities are metadata for new automated commits only; existing commits/history are unchanged. No data migration, identifier rename, route/header/env/secret change, signing/bundle-id change, or provider/CLI behaviour change.
- Evidence labels: **BUILT** (local commit only), **FIXTURE_TESTED** (Node tests; real-git tests on throwaway temp repos). Not deployed, not merged, not live-verified.
