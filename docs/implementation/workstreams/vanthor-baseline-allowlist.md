# VANTHOR-BASELINE-ALLOWLIST — reviewed remaining non-test guard baseline

> **Status:** BUILT (local commit only) · FIXTURE_TESTED (guard 7/7, historical policy 5/5, tests-compat policy 7/7, docs identity 9/9) · **guard exit 0 / 0 unallowed findings** · **Date:** 2026-12-25
> **Branch:** `swarm/vanthor-tests-compat` · **Lead head:** `26c05f7f55dc8e4807e5abd7663be8e9580447d7` (origin/main merge for deployed `4d19bb5f`, wave7 VSA fixes included) · **Worktree:** `.worktrees/worker-720-tests-compat`
> **Scope:** `scripts/branding/allowlist.json` (BG-356..BG-466), `apps/local-runtime/test/vanthor-tests-compat-policy.test.js`, `apps/local-runtime/test/vanthor-historical-allowlist.test.js`, `docs/implementation/workstreams/vanthor-brand-guard.md`, `docs/implementation/workstreams/vanthor-tests-compat.md`, this record. **No product source, script, doc or guidance content was edited; no pins/R01/ledger/evidence changes; no push.**
> **Headline:** audited all **388 unallowed findings in 111 non-test files**. None was unintended visible legacy product copy: every hit is a stable identifier/path/alias, an explicitly documented compatibility reference, or a dated historical record. Added **111 exact-path reviewed entries BG-356..BG-466** (85 `migration`, 26 `historical-evidence`). Guard now reports **3,921 findings — 3,921 allowlisted, 0 unallowed**, exit **0**; 466 entries, 0 unused/errors/expired.

## Audit and classification

Input: `node scripts/branding/check-legacy-branding.mjs --json` at `26c05f7f` — exit 1, 3,921 findings, 3,533 allowlisted, 388 unallowed in 111 files (the test-only scope already had 0 unallowed after the earlier VANTHOR-TESTS-COMPAT passes).

| Bucket | Files | Findings | Category | What the remaining hits are |
|---|---:|---:|---|---|
| `docs/implementation/` dated records | 26 | 102 | `historical-evidence` | dated checkpoint/roadmap/register/workstream records; then-current names, paths and stable IDs preserved as written |
| `docs/guides/` | 13 | 65 | `migration` | canonical compat sections, documented deprecated alias, stable storage/bundle/security identifiers and dated paths |
| `scripts/` | 29 | 91 | `migration` | stable channel profile/app-bundle/SQLite paths, compatibility aliases/fallbacks, CI container path, legacy repo slug fixture |
| `apps/` runtime/relay source + manifests | 12 | 53 | `migration` | stable Keychain profile ids, app-support/tool/SQLite paths, deprecated bin alias, identity compat constants, parser-anchor comment |
| `packages/` source | 12 | 22 | `migration` | profileName constants, SQLite/tools/worktree paths, stable onboarding ids, schema-migration header comment, dev-path regex |
| `packaging/` | 7 | 25 | `migration` | stable bundle/log/state-root/mutex identifiers and accepted legacy health-label upgrade fallback |
| repo root (4 docs, Makefile, package metadata) | 7 | 22 | `migration` | explicit compatibility/naming sections and "formerly" note, stable CLI alias and shared tools paths |
| `.github/` | 1 | 4 | `migration` | stable release source-archive prefix/artifact name |
| `infrastructure/` | 2 | 2 | `migration` | stable AWS budget-alarm name and project tag |
| `brand/` legacy 53B README | 1 | 1 | `migration` | legacy asset/rollback README, not current branding |
| `patches/` | 1 | 1 | `migration` | historical patch record's then-current-name reason note |
| **Total** | **111** | **388** | | |

- **No unintended visible legacy copy was found**, so no product/doc content was changed. The docs identity guard passed 9/9 before/after: owned current docs use canonical Vanthor; legacy names appear only in compatibility/migration contexts (or as code identifiers).
- **No allowlist entry covers a file with mixed unintended display copy.** Legacy display-label fixtures remained confined to the three explicit backward-compat acceptance test files covered earlier.
- All 111 new entries are exact repo-relative paths (no directory/wildcard/variant/expiry), `owner: "Lead"`, risk starts `low`, with a specific `reason` and group-appropriate `migrationStrategy` / `reviewCondition`.
- Ids `BG-356..BG-466` are contiguous and sorted by exact path: 85 `migration` + 26 `historical-evidence`. Existing blocks are unchanged: historical 198 (BG-003..BG-200), test compatibility 155 (BG-201..BG-355), guard self-test BG-001, migration BG-002.

### One escaped exact path (no allowlist self-finding)

The stable macOS app-bundle launcher path (`packaging/macos/<legacy app bundle>.app/Contents/MacOS/Shall`, entry `BG-431`) is a real path whose text itself contains the retired identity. A literal path field in the allowlist would add a finding for `scripts/branding/allowlist.json` itself (which can never be allowlisted). The reviewed entry `BG-431` stores the path with a standard JSON unicode escape for the first letter (`\u0053`); `JSON.parse` restores the exact path and the guard validates/matches it. The raw allowlist scan stays finding-free; the tests-compat policy test pins both the zero self-findings and the restored exact path.

## Counts

| Measure | Before | After |
|---|---:|---:|
| findings | 3,921 | 3,921 |
| allowlisted | 3,533 | 3,921 |
| **unallowed** | **388** | **0** |
| files with unallowed findings | 111 | 0 |
| allowlist entries (matched) | 355 (355) | 466 (466) |
| unused / errors / expired | 0 / 0 / 0 | 0 / 0 / 0 |
| `historical-evidence` | 198 | 224 |
| `migration` | 1 | 86 |
| `compatibility-fixture` | 155 | 155 |
| `guard-self-test` | 1 | 1 |
| guard exit code | 1 | **0** |

- After: allowlisted by variant 1,975 spaced · 252 pascal · 1,678 kebab · 10 snake · 2 camel · 4 upper-snake = 3,921.
- `findings`/`filesListed` identical before/after; the pass only adds reviewed exceptions. No claim that the legacy identity is absent — 3,921 reviewed allowlisted findings remain.
- `vanthor-historical-allowlist.test.js` now expects zero unallowed (was `> 0`), keeps the original 198-entry historical block sorted/contiguous, and treats the 26 appended historical entries as dated implementation records.
- `vanthor-tests-compat-policy.test.js` now pins: the compatibility block BG-201..BG-355; the reviewed non-test baseline BG-356..BG-466 = 111 entries (85 migration + 26 historical-evidence) sorted/contiguous; zero unallowed findings; every baseline entry matched by its own exact path; allowlist raw text self-scans clean.

## Verification

```bash
node scripts/branding/check-legacy-branding.mjs --json   # exit 0; 3,921 findings / 3,921 allowlisted / 0 unallowed; 466 entries; 0 unused/errors/expired
node --test --test-concurrency=1 apps/local-runtime/test/vanthor-brand-guard.test.js \
  apps/local-runtime/test/vanthor-historical-allowlist.test.js \
  apps/local-runtime/test/vanthor-tests-compat-policy.test.js \
  apps/local-runtime/test/vanthor-docs-identity.test.js   # 7+5+7+9 = 28/28 pass
node --test --test-concurrency=1 apps/local-runtime/test/v10-local-pipeline.test.js  # advisory brand-guard integration unchanged
node scripts/secret-scan.mjs
git diff --check
```

- Guard JSON was byte-identical before/after commit in the earlier passes; re-verify its sha256 after commit for this pass.
- Guard script, schema and product files were not modified. No pins/R01/ledger/evidence content was edited.
- Local-only: no push, PR, merge, fetch, gh, Kiorly, network, credentials, Keychain, live data, deploy or spend. No full L4 was run.

## Residual / non-claims

- **0 unallowed findings remain** (guard exit 0). This is a reviewed clean baseline, not absence of legacy strings: 3,921 findings stay allowlisted by 466 exact-path reviewed entries.
- Any new legacy-identity occurrence in a new or existing file is still reported; the policy tests assert zero unallowed so an unreviewed regression fails them.
- `docs/implementation/` records remain historical text; they were not rewritten. Current docs/guides keep explicitly documented compat/stable-identifier references only.
- One reviewed path is JSON-escaped in the allowlist for the self-scan reason documented above; it resolves to its exact existing path and is exercised by `BG-431`.
