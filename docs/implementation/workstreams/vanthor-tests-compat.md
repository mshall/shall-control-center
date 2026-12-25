# VANTHOR-TESTS-COMPAT — test-suite brand compatibility pass

> **Status:** BUILT (local commit only) · FIXTURE_TESTED (guard 7/7, historical allowlist policy 5/5, new tests-compat policy 5/5, focused updates 193 pass / 0 fail / 3 opt-in skips) · **overall guard still exits 1** (non-test scope remains) · **Date:** 2026-12-25
> **Branch:** `swarm/vanthor-tests-compat` · **Base:** `origin/main` `5b545ebabad9eec435e2e1a1004b5deba920b3dd` · **Worktree:** `.worktrees/worker-720-tests-compat` · **Task:** `VANTHOR-TESTS-COMPAT` · **Timeline tree:** `tree-5b69afa374319480`
> **Scope:** `apps/**/test/**`, `packages/**/test/**`, `scripts/branding/allowlist.json`, `docs/implementation/workstreams/vanthor-brand-guard.md` (ledger addendum), this record and the new policy test. Local-only: no push, PR, merge, fetch, gh, Kiorly, network, spend, credentials, Keychain, live data or deploy; no pins/R01/ledger/evidence edits.
> **Headline:** 18 test files were updated to assert the canonical **Vanthor** copy (70 retired-identity occurrences migrated, mostly `appName`/`product`/health/display-artifact fixtures). The remaining 613 test-only findings in 153 files are reviewed exact-path `compatibility-fixture` entries (BG-201..BG-353). **Unallowed findings under `apps/**/test` + `packages/**/test`: 683 in 155 files → 0.** The repository-wide guard still exits 1: 354 unallowed findings in 109 files remain outside this pass's scope (unchanged).

> **Follow-up — lead head `592ee201` (w722/w723 merged, 2026-12-25):** fast-forwarded to lead head `592ee20114af69557be18a2936da3e7bdbb741f5` (our `cccb7008` was merged at `4da26af9`). The new `vanthor-migration-e2e.test.js` contributed 13 legacy data-path/DB-basename findings; they are covered by exact-file `compatibility-fixture` entry `BG-342` (following compat ids renumbered +1: block now **BG-201..BG-354**, **154 entries**, **626 findings**). `vanthor-rebrand-security-independent-audit.test.js` has 0 guard findings (no entry needed). Ledger at that sync: **3,862 findings / 3,517 allowlisted / 345 unallowed in 107 files; 354 entries; 154 compatibility-fixture; 0 unused/errors/expired; test-only 655 findings all allowlisted (0 unallowed in 155 files)**; guard exit 1. The snapshot tables below describe the original pass at `cccb7008`; see the Follow-up section at the end for current counts.

> **Follow-up — lead head `c47ff84c` (w724 About/deploy merged, 2026-12-25):** fast-forwarded to `c47ff84c39217e63b2e39922b41e8714889b6056` (includes `3017ea02`). The new `vanthor-about-deploy.test.js` contributed 16 legacy bundle/profile/SQLite/Dock-label fixture findings; covered by exact-file `compatibility-fixture` inserted at `BG-339` (following compat ids renumbered +1: block now **BG-201..BG-355**, **155 entries**, **642 findings**). Ledger at that sync: **3,921 findings / 3,533 allowlisted / 388 unallowed in 111 files; 355 entries; 155 compatibility-fixture; 0 unused/errors/expired; test-only 671 findings all allowlisted (0 unallowed in 156 files)**; guard exit 1. Non-test unallowed 388 in 111 files.

> **Latest follow-up — lead head `26c05f7f` (remaining non-test baseline, 2026-12-25):** audited all **388 unallowed findings in 111 non-test files** and added **111 exact-path reviewed entries BG-356..BG-466** (85 `migration`, 26 `historical-evidence`) under [vanthor-baseline-allowlist.md](./vanthor-baseline-allowlist.md). No unintended visible legacy copy was found; no product/doc content changed. Current ledger: **3,921 findings / 3,921 allowlisted / 0 unallowed in 0 files; 466 entries** (historical-evidence 224, migration 86, compatibility-fixture 155, guard-self-test 1); **guard exit 0**; 0 unused/errors/expired.

## Classification rule used

(a) **Current product display copy → migrated.** `appName`, `product`, `health.app`, manifest/artifact display names and current-label expectations now assert the canonical English channel names **Vanthor / Vanthor Dev / Vanthor Beta** (the canonical Arabic name **فانثور** stays owned by the identity layer; these English fixture labels do not introduce translated UI copy). Coverage is kept: the same assertions now check canonical values, and no assertion was removed or loosened.

(b) **Intentional compatibility fixture / stable identifier → reviewed exact-path allowlist.** This covers: legacy SQLite basename, application-support/profile/data-directory paths, macOS bundle/log paths (`appFileName`, host log), Windows state root/mutex, bundle IDs, Keychain channels, `SHALL_*` env aliases, the legacy CLI alias, old health-label upgrade fallback, legacy package/repo identifiers, schema/audit/build fixture IDs, the v3-client.js parser anchor comment, negative legacy-brand regression assertions, and the existing explicit backward-compat/legacy-data acceptance tests. No wildcard, directory, variant or expiry is used.

The policy test pins the boundary: legacy display-label fixtures may remain only in the three explicit compatibility files (`v64-windows-package.test.js` old-config upgrade fallback; `vanthor-data-cli.test.js` and `vanthor-data-compat.test.js` legacy `brand.json` payload fixtures). A value in a test that asserts current product display copy is never allowlisted.

## Counts (guard JSON, deterministic)

Command: `node scripts/branding/check-legacy-branding.mjs --json` (exits 1 in all three snapshots — migration is not claimed clean).

| Measure | Before this pass | After display edits | After allowlist |
|---|---:|---:|---:|
| total findings | 3,928 | 3,858 | 3,858 |
| allowlisted | 2,891 | 2,891 | 3,504 |
| unallowed | 1,037 | 967 | 354 |
| files with unallowed findings | 264 | 262 | 109 |
| allowlist entries | 200 | 200 | 353 |
| compatibility-fixture entries | 0 | 0 | 153 |
| test findings (`apps/**/test` + `packages/**/test`) | 712 | 642 | 642 |
| test allowlisted | 29 (BG-001) | 29 (BG-001) | 642 (29 guard-self-test + 613 compatibility-fixture) |
| **test unallowed findings** | **683** | **613** | **0** |
| test files with unallowed findings | 155 | 153 | 0 |

- After: allowlist 353 entries, 353 matched, 0 unused, 0 errors, 0 expired. Variants: spaced 1,963 · pascal 251 · kebab 1,628 · snake 10 · camel 2 · upper-snake 4 = 3,858.
- The 70 removed occurrences are `spaced`/`pascal`/`kebab` display fixture labels replaced by Vanthor. 154 test files still have findings; all are allowlisted (153 new entries + the pre-existing guard self-test BG-001).
- Non-test unallowed residual is still **354 findings in 109 files** (apps/local-runtime/src, docs, scripts, packaging, root metadata, etc. — untouched, outside ownership). The guard exits 1 and no brand-completion claim is made.

## (a) Canonical display-copy updates — 18 files, 70 occurrences

| Test file | Occ. | Change |
|---|---:|---|
| `apps/local-runtime/test/v10-h07-packaged-help-search.test.js` | 3 | expected health/manifest app name → `Vanthor Dev` (bundle path kept) |
| `apps/local-runtime/test/v10-r01-package-version-alignment.test.js` | 4 | manifest fixture appName + Windows launcher/stop/icon display names → `Vanthor*` |
| `apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js` | 1 | `APP_NAME` → `Vanthor Dev`; bundle dir now read from `CHANNELS.development.appFileName` (stable path, no literal) |
| `apps/local-runtime/test/v64-channel-isolation.test.js` | 1 | dev app-name leak marker → `Vanthor Dev` (keeps channel-leak coverage meaningful) |
| `apps/local-runtime/test/v7-p010-release-build-observation-lows.test.js` | 1 | `PLAN.appName` → `Vanthor Beta` |
| `apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js` | 6 | channel-plan appName fixtures, fallback, health app and DMG display filename → Vanthor names |
| `apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js` | 6 | product/appName/health app + DMG filename → Vanthor Beta |
| `apps/local-runtime/test/v7-p010-release-provenance-identity-conflict.test.js` | 7 | product/appName/health app fixtures → Vanthor |
| `apps/local-runtime/test/v7-p010-release-provenance-identity-conflict-validation.test.js` | 7 | product/appName/health app fixtures → Vanthor |
| `apps/local-runtime/test/v7-p010-release-provenance-team-identity.test.js` | 4 | product/appName/health app fixtures → Vanthor |
| `apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js` | 7 | product/appName/health app fixtures → Vanthor |
| `apps/local-runtime/test/v7-p010-release-runtime-build-observation.test.js` | 5 | channel appName + health app fixtures → Vanthor names |
| `apps/local-runtime/test/v7-p010-release-runtime-build-observation-validation.test.js` | 6 | channel appName fixtures (incl. whitespace-normalisation input) + health app → Vanthor names |
| `apps/local-runtime/test/v7-p010-release-route-failclosed.test.js` | 1 | synthetic health app value → `Vanthor` |
| `apps/local-runtime/test/v7-p010-release-route-failclosed-independent.test.js` | 1 | synthetic health app value → `Vanthor` |
| `apps/local-runtime/test/v7-p010-release-route-independent.test.js` | 3 | synthetic health app values → `Vanthor`; file becomes clean (no entry) |
| `packages/shall-product/test/ownerReadinessReport.test.js` | 3 | synthetic DMG artifact-name fixtures/assertion → `Vanthor-1.0.0.dmg`; file becomes clean (no entry) |
| `packages/shall-product/test/sourceToBuildManifest.test.js` | 4 | synthetic artifact name fixtures/assertions → `Vanthor-10.0.0-*.dmg/.zip` |

Only the values that describe current product display copy were changed. Stable identifiers in the same files (legacy profile names, bundle paths under the pre-rename `.app` name, package name fixture, DB basename) were left as-is and are covered by their compatibility-fixture entry.

## (b) Reviewed compatibility-fixture entries — BG-201..BG-353

- **153 exact-path entries**, 613 findings, all `category: "compatibility-fixture"`, `owner: "Lead"`, `risk` starts low, required `reason` / `migrationStrategy` / `reviewCondition` present; no variant/expires/wildcard; sorted by path; ids contiguous `BG-201..BG-353`.
- All 153 paths match `^(apps|packages)/.+/test/` and nothing outside test directories is allowlisted. The allowlist file itself remains free of retired-brand literals (so it adds no self-findings).
- Composition (files): SQLite DB basename 43; v3-client parser anchor only 34; parser anchor + synthetic repository row 17; channel profile + bundle paths 9; bundle/log paths 7; package-name/route fixture 3; profile path 3; opaque build/audit id 2; plus 35 bespoke entries (packaging identity, data compat/CLI, docs identity, runtime identity, UI/a11y negative guards, installer/native host, Windows channel/package, Keychain, channel isolation, build-info/provenance fixtures, data migration, runtime diagnostics, workspace repo URL and integration IDs).
- Two files with only display-copy matches became clean with no entry: `apps/local-runtime/test/v7-p010-release-route-independent.test.js`, `packages/shall-product/test/ownerReadinessReport.test.js`.
- The three files that intentionally mention legacy display labels in backward-compat acceptance tests are `v64-windows-package.test.js` (old runtime-config appName/health-label upgrade fallback), `vanthor-data-cli.test.js` and `vanthor-data-compat.test.js` (legacy brand payload fixtures). They are allowlisted for their full exact finding set and pinned by the policy test.

## (c) Policy tests and verification

New policy test: `apps/local-runtime/test/vanthor-tests-compat-policy.test.js` — 5/5 pass:
1. compatibility-fixture entries are exact-path, reviewed and confined to test directories;
2. ids are contiguous BG-201..BG-353 and sorted by path;
3. no unallowed legacy-brand findings remain under `apps/**/test` or `packages/**/test` and every test finding is correctly attributed (via the real `evaluateGuard`);
4. every compatibility-fixture entry is matched by findings of its own exact path;
5. legacy `appName`/`product` display-label fixtures remain only in the three explicit backward-compat acceptance files.

`apps/local-runtime/test/vanthor-historical-allowlist.test.js` was updated (same ownership scope) only to account for the new category: historical-evidence ids remain BG-003..BG-200 sorted, the two self-artifacts stay BG-001/BG-002, and the "product src/docs/guides never allowlisted" assertion now permits only `compatibility-fixture` entries under `apps|packages/**/test/` (product prefixes remain excluded).

Verification commands and results:

```bash
node scripts/branding/check-legacy-branding.mjs --json   # exit 1; 3,858 findings: 3,504 allowlisted / 354 unallowed in 109 files; 353 entries; 0 errors; 0 unused; 0 expired
node --test --test-concurrency=1 apps/local-runtime/test/vanthor-brand-guard.test.js \
  apps/local-runtime/test/vanthor-historical-allowlist.test.js \
  apps/local-runtime/test/vanthor-tests-compat-policy.test.js   # 17/17 pass (7 + 5 + 5)
node --test --test-concurrency=2 <18 edited test files>          # 193 pass, 0 fail, 3 opt-in skips
node scripts/secret-scan.mjs                                    # 0 findings
git diff --check                                                # clean
```

- The 3 skips are the opt-in packaged/Browser validation tests (`v10-h07-packaged-help-search`, `v10-r01-packaged-release-adapter-validation`, and one pre-existing opt-in case in another changed file); they were not run live (no packaging/Chromium/network in this pass). Their display-name updates are static-consistent with current `CHANNELS`/`RELEASE_CHANNEL_PLAN` values.
- Focused test files include all 18 edited files plus the 3 guard/policy files; no full L4 pipeline was run.
- `secret-scan.mjs` was run over the current tree; `git diff --check` clean before commit.
- No guard script, schema, package manifest, pin, R01 artifact, evidence file or ledger was modified.

## Residual / non-claims

- Guard exit is **1**; 354 unallowed findings in 109 non-test files remain (product src/docs/guides/scripts/packaging/root metadata). This pass does not claim repository-wide migration complete.
- No product source, current doc or guide is allowlisted. All new allowlist entries are test-only and exact-path.
- No assertion was weakened: display assertions moved to canonical names; compat assertions remain; negative brand guards remain; the two policy tests read the real guard without network.
- No push, PR, merge, fetch, gh, Kiorly, network, credentials, Keychain, live data, deploy or spend occurred.

## Follow-up — sync to lead head 592ee201 (merged w722/w723 tests)

- Fast-forwarded branch to `592ee20114af69557be18a2936da3e7bdbb741f5` (includes our `cccb7008` via merge `4da26af9`, lead's `72f582a3` non-test cleanup, and test merges `2e9896f5`/`32f54c2f`).
- New tests reviewed:
  - `apps/local-runtime/test/vanthor-migration-e2e.test.js`: 13 findings, all intentional legacy data/path fixtures — the legacy profile-data-dir comment, legacy SQLite basename/WAL/SHM path assertions after boot/stop/apply, the manifest-entry basename check, and a synthetic non-database refusal fixture. Added exact-file `compatibility-fixture` entry at `BG-342` (following entries renumbered `BG-343..BG-354`); no test edit required.
  - `apps/local-runtime/test/vanthor-rebrand-security-independent-audit.test.js`: 0 legacy-brand guard findings; reviewed and left unchanged, no allowlist entry.
- Allowlist now 354 entries; compatibility-fixture 154 (626 findings). All matched; 0 unused/errors/expired. Sorted by path with contiguous ids BG-201..BG-354.
- Counts after follow-up (guard JSON): 3,862 findings / 3,517 allowlisted / 345 unallowed in 107 files. Test-only: 655 findings in 155 files, all allowlisted (29 guard-self-test + 626 compatibility-fixture); 0 unallowed. Non-test unallowed residual 345 in 107 files (was 354 in 109 before sync; lead's non-test cleanup accounts for the difference; outside this pass's scope).
- Verification: guard 7/7, historical allowlist policy 5/5, tests-compat policy 5/5 → 17/17; new tests `vanthor-migration-e2e.test.js` + `vanthor-rebrand-security-independent-audit.test.js` → 20/20 pass. `secret-scan` / diff-check run again before commit.
- Lead head 592ee201 changes outside this branch's ownership (non-test cleanup, docs, evidence) were accepted as part of the fast-forward; this follow-up edits only the allowlist, the policy test count/name, and these two workstream records.

## Follow-up — sync to lead head c47ff84c (w724 About/deploy)

- Fast-forwarded from `3017ea02` to `c47ff84c39217e63b2e39922b41e8714889b6056` (includes w724 native About build SHA + guarded local dev deploy, wave5 pin refresh).
- New `apps/local-runtime/test/vanthor-about-deploy.test.js`: 16 findings, all intentional compatibility fixtures — stable pre-rename app bundle directory names (dev/stable paths), legacy channel profileName/bundleId for the dev channel, the stable legacy SQLite basename, the Dock label fixture restored from a pre-deploy backup after rollback, and backup listing of that database. Current About copy stays canonical Vanthor Dev. Added exact-file `compatibility-fixture` entry inserted at `BG-339`; following compat ids renumbered `BG-340..BG-355`; no test edit required.
- Allowlist now 355 entries; compatibility-fixture 155 (642 findings). All matched; 0 unused/errors/expired. Sorted by path with contiguous ids BG-201..BG-355.
- Counts after follow-up (guard JSON): 3,921 findings / 3,533 allowlisted / 388 unallowed in 111 files. Test-only: 671 findings in 156 files, all allowlisted (29 guard-self-test + 642 compatibility-fixture); 0 unallowed. Non-test unallowed residual 388 in 111 files (wave5 added docs/scripts/evidence outside this pass's scope; unchanged by this follow-up).
- Verification: guard 7/7, historical allowlist policy 5/5, tests-compat policy 5/5 → 17/17; `vanthor-about-deploy.test.js` 11/11 pass. Combined focused set (guard/policy + 18 earlier updated tests + migration E2E + security audit + About/deploy): 245 tests, 242 pass, 3 opt-in skips, 0 fail. `secret-scan` / diff-check run before commit.
- Follow-up commit edits only `scripts/branding/allowlist.json`, the policy test count/ids, and these two workstream records; no product edits or pins/R01/ledger/evidence changes.

## Follow-up — remaining non-test baseline at lead head 26c05f7f

All 388 non-test unallowed findings in 111 files were reviewed and covered by exact-file reviewed entries BG-356..BG-466 (85 `migration`, 26 `historical-evidence`); no unintended visible legacy copy was found and no product/source/doc content was edited. Guard now exits 0: 3,921 findings — 3,921 allowlisted, 0 unallowed; 466 entries, 0 unused/errors/expired. Full audit table and policy evidence: [vanthor-baseline-allowlist.md](./vanthor-baseline-allowlist.md).
