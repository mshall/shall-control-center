# VANTHOR-BRAND-GUARD — automated legacy-brand regression guard

> **Status:** BUILT (committed locally) · FIXTURE_TESTED (guard 7/7, local pipeline 19/19) · **L0 blocking gate active** (guard exit 0: 3,921 findings, all reviewed allowlisted, 0 unallowed)
> **Scope:** `scripts/branding/check-legacy-branding.mjs`, `scripts/branding/allowlist.json`, `apps/local-runtime/test/vanthor-brand-guard.test.js`, this record; integration edits only in `scripts/local/pipeline.mjs` and `apps/local-runtime/test/v10-local-pipeline.test.js`.
> **Isolation:** local-only; no push, PR, merge, fetch, GitHub call, Kiorly, network, credentials, Keychain, live data, deploy or spend. Base `ceec52326149c96ffb39345fc14c515e673fa40d`, branch `swarm/vanthor-brand-guard`, worktree `.worktrees/worker-707-brand-guard`.
> **Headline:** a dependency-free local guard now detects the retired product identity in tracked text files, requires reviewed exact-path exceptions, and reports the real baseline — **4060 findings in 527 files: 4024 unallowed, 36 allowlisted**. The guard exits 1 on this repository; migration is intentionally incomplete and no broad allowlist was added.
> **Follow-up (2026-12-25):** `VANTHOR-HISTORICAL-ALLOWLIST` added 198 reviewed historical-evidence entries (BG-003..BG-200) under [vanthor-historical-allowlist-policy.md](./vanthor-historical-allowlist-policy.md). `VANTHOR-TESTS-COMPAT` added reviewed test-only `compatibility-fixture` entries (153 originally BG-201..BG-353; after the w722/w723 sync at lead head 592ee201: 154 entries BG-201..BG-354; after the w724 sync at lead head c47ff84c: 155 entries BG-201..BG-355) and migrated 18 test files to canonical Vanthor copy under [vanthor-tests-compat.md](./vanthor-tests-compat.md), leaving 0 unallowed findings under `apps/**/test` + `packages/**/test`. Current guard result after VANTHOR-BASELINE-ALLOWLIST at lead head 26c05f7f: **exit 0**, 3,921 findings — 3,921 allowlisted (466 entries: historical-evidence 224, migration 86, compatibility-fixture 155, guard-self-test 1), **0 unallowed in 0 files**; 0 errors, 0 unused. The baseline below is the original build snapshot and is superseded for counts.
> **Follow-up (2026-12-25) — VANTHOR-GUARD-BLOCKING:** the guard is now an enforced **blocking L0 gate** whenever `scripts/branding/check-legacy-branding.mjs` is present in the candidate checkout (the production repository). Guard exit 0 → verified L0 pass; exit 1 (unallowed findings) and exit 2 (invalid/expired allowlist) → blocking L0 failure. Minimal fixture repositories without the guard keep the non-blocking, never-verified skip. See "Local pipeline integration — blocking L0 gate" below.

## What was added

| Path | Change | Purpose |
|---|---|---|
| `scripts/branding/check-legacy-branding.mjs` | NEW | Deterministic, read-only scanner + allowlist validator + `--json`, `--list`, `--check` CLI. |
| `scripts/branding/allowlist.json` | NEW | Only reviewed, exact-path exceptions (self-artifacts needed by this workstream); schema `shall.legacy-branding-allowlist.v1`. |
| `apps/local-runtime/test/vanthor-brand-guard.test.js` | NEW | 7 offline temp-directory tests: all six variants, false-positive boundaries, reviewed exception categories, broad-wildcard rejection, metadata/expiry fail-closed, tracked-only scan, binary/symlink/walk safety, deterministic JSON. |
| `docs/implementation/workstreams/vanthor-brand-guard.md` | NEW | This evidence and policy record. |
| `scripts/local/pipeline.mjs` | integration only | L0 runs the guard when present as a **blocking** step (`branding-guard`): exit 0 passes into `verifiedChecks`, exit 1/2 fail through `failures` and populate `report.brandGuard`; no L0–L4 definition or other required gate was changed. |
| `apps/local-runtime/test/v10-local-pipeline.test.js` | integration only | Three tests: unallowed fixture findings fail L0; a reviewed allowlist entry makes guard exit 0 and passes L0; expired/malformed allowlist (exit 2) fails L0; a fixture without the guard keeps the non-blocking skip. |

No generated brand assets, UI source, other workstream docs, pins, R01, ledger or package manifest were edited.

## Detection contract (directive §26)

- **Tracked-only input:** paths come from `git ls-files -z`; untracked files, `.git` and `node_modules` cannot contribute findings (covered by a git-fixture test). For non-git temp fixtures, a deterministic sorted directory walk skips `.git` and `node_modules` and never follows symlinks; JSON marks `scan.source = "directory-walk"` and `trackedOnly = false` so the difference is never hidden.
- **Identity pattern:** case-insensitive match of the three contiguous identity words with zero or more space, tab, hyphen or underscore separators between them. No newline crossing; alphanumeric boundaries on both sides. It does not match the words when anything else appears between them.
- **Variants covered** (shape ids used in JSON and allowlist `variant`):

| Variant id | Canonical example covered |
|---|---|
| `spaced` | `Shall Control Center` (any whitespace-separated casing, e.g. `SHALL CONTROL CENTER`) |
| `pascal` | `ShallControlCenter` |
| `kebab` | `shall-control-center` |
| `snake` | `shall_control_center` |
| `camel` | `shallControlCenter` |
| `upper-snake` | `SHALL_CONTROL_CENTER` |
| `other` | other casing combinations of the same three-word identity, e.g. all-lower joined |

- **Abbreviations:** none were enabled. `SCC` is already used in this repository for strongly connected components (project-graph code/docs), so it is not confidently a legacy product identity; `Shall` alone is generic and can be a founder name. Adding an ambiguous abbreviation would create false positives, so "plus product-specific abbreviations only where confidently legacy" resolves to **no abbreviation rule** at this revision.
- **Not flagged (tested boundaries):** standalone `Shall`, founder-name prose (`Founder note: Shall Ahmed ...`), possessives/ordinary prose (`Shall's notebook; shall we open the control center?`), generic `control`, `control center`, `Shall`, unrelated `Open Control Center` / `Kubernetes Control Center`, graph term `SCC cycles`, prefix/suffix compounds `ShallControlCenterClone`, `MyShallControlCenter`, `ShallControlCenterX`, and `Shallow Control Center`.
- **Safe file handling:** binary extensions, NUL-byte content, symlinks, non-regular entries (the `vendor/cezar` submodule), files above 8 MiB and missing/unreadable files are skipped and **counted** in `scan.skipped`. Baseline had no large/unreadable findings to hide. Binary assets are out of scope of this text guard by design.

## Allowlist policy — reviewed, exact, fail-closed

`scripts/branding/allowlist.json` is `{ "schema": "shall.legacy-branding-allowlist.v1", "entries": [...] }`. Every entry is validated; a single invalid entry makes the whole command exit **2** and invalid entries never allow anything (remaining valid entries still do not make the exit clean).

| Field | Required | Rule |
|---|---|---|
| `id` | yes | unique uppercase id such as `BG-001` (2–48 chars). |
| `path` | yes | one exact repo-relative existing regular file. **Rejected:** `* ? [ ] { }` wildcards, directory paths/trailing slash, absolute paths, `..`/`.`/blank segments, backslashes, symlinks, and the allowlist file itself. |
| `category` | yes | one of `historical-evidence`, `migration`, `security-exception`, `compatibility-fixture`, `guard-self-test`, `other-reviewed`. |
| `reason` | yes | reviewed explanation, at least 8 non-whitespace characters. |
| `owner` | yes | accountable owner, at least 2 characters. |
| `risk` | yes | why the exception is bounded / low-risk, at least 8 characters. |
| `migrationStrategy` | yes | what replaces it / how it is retired, at least 8 characters. |
| `reviewCondition` | yes | when it must be re-reviewed (always required), at least 8 characters. |
| `expires` | optional | real `YYYY-MM-DD`; an expired date is an allowlist error (exit 2) and the entry cannot allow a finding. |
| `variant` | optional | one of the seven shape ids above; narrows the exception to that shape in that exact file. Omit only when the file genuinely needs all shapes (e.g. regression fixtures). |

- Unknown fields, duplicate ids, missing/short review metadata, bad dates, missing/malformed allowlist JSON are errors: **exit 2**, listed in `errors` / `allowlist.errors`, and never count as clean. Unused valid entries are reported in `allowlist.unusedEntryIds` (not auto-deleted; reviewers should prune them).
- **No broad wildcard/allowlist exists.** Initial repository entries are only the two self-artifacts this workstream needs; nothing in the ~<525> unallowed baseline files was allowlisted to force a clean result.

| Id | Exact path | Category | Reviewed reason |
|---|---|---|---|
| `BG-001` | `apps/local-runtime/test/vanthor-brand-guard.test.js` | `guard-self-test` | Test-only literals inside temp-dir fixtures prove detection and exception rules; never shipped. 29 baseline matches, all this file. |
| `BG-002` | `docs/implementation/workstreams/vanthor-brand-guard.md` | `migration` | This historical migration record must name the retired identity and its baseline. |

Historical/audit/changelog/migration/compatibility/security exceptions are supported by the schema and verified with synthetic temp fixtures (no such existing repository file is allowlisted here; future exceptions need their own reviewed entry). No `expires` value is set for the two permanent self-artifacts; `reviewCondition` is still mandatory. Expired-entry behavior is tested with a past date.

## CLI and deterministic JSON

```bash
node scripts/branding/check-legacy-branding.mjs                 # summary; exit 1 on any unallowed finding
node scripts/branding/check-legacy-branding.mjs --check         # explicit strict CI/local gate
node scripts/branding/check-legacy-branding.mjs --json          # machine JSON; exit 1 on unallowed
node scripts/branding/check-legacy-branding.mjs --list          # list every finding; report-only unless --check
node scripts/branding/check-legacy-branding.mjs --root <dir> --allowlist <path>
```

| Exit | Meaning |
|---|---|
| 0 | no unallowed findings (allowlisted findings may remain — this is not a migration-clean claim); or plain `--list` inspection without `--check`. |
| 1 | unallowed retired-brand findings remain. |
| 2 | usage error, or missing/invalid/expired/unreadable allowlist (fail closed). |

JSON top-level: `schema` (`shall.legacy-branding-guard.v1`), `scan` (`source`, `trackedOnly`, `listed`, `scanned`, `skipped`), `summary` (counts, `variants`, `allowlistedByVariant`, allowlist totals/categories), `allowlist` (`path`, `sha256`, counts, unused ids, errors), `findings` (`path`, 1-based `line`/`column`, `variant`, `match`, `allowlisted`, `allowlistId`), `errors`. Findings are sorted by path, line, column, variant, match; keys are constructed in fixed order; output contains no clock timestamp and no absolute root path. A repeated run and a second identical temp tree were byte-identical in tests. `--json` includes all findings (not a sample).

## Local pipeline integration — blocking L0 gate (VANTHOR-GUARD-BLOCKING)

- **Stage:** L0 (the cheap fast stage), step id `branding-guard`, after secret-scan/privacy-scan and before lint/type detection. It runs whenever the candidate checkout ships `scripts/branding/check-legacy-branding.mjs` (the production repository does).
- **Blocking contract (enforced since VANTHOR-GUARD-BLOCKING):** the step is a normal, non-advisory L0 check. It is no longer in `report.advisory`; its command record has `advisory: false`.
  - guard exit `0` (no unallowed findings; reviewed allowlisted findings may remain) → step `passed`, `branding-guard` enters `verifiedChecks`, `report.brandGuard` has `blocking: true`, `status: "clean"`.
  - guard exit `1` (unallowed findings) → step `failed`, a `report.failures` entry `{ stepId: "branding-guard", exitCode: 1, message: "<n> unallowed legacy-brand finding(s) remain; blocking" }`, L0 exits `1`.
  - guard exit `2` (invalid, expired or unreadable allowlist) → step `failed`, the same blocking failure with exit code `2`, `report.brandGuard.status = "error"` with `allowlistErrors` / `expiredEntries` exposed; L0 exits `1`.
  - any other non-zero exit (spawn error, crash, missing JSON) is also a blocking `failed` step with an explicit message.
- **Machine fields:** `report.brandGuard` exists on every L0 report: `{ blocking, status, exitCode, schema, findings, allowlisted, unallowed, filesScanned, allowlistEntries, allowlistUnusedEntries, allowlistErrors, expiredEntries }`. `status` is `clean | findings | error | unavailable | skipped`. The same counts are on the `branding-guard` step.
- **Missing guard (minimal/external fixture repositories):** no guard file → no step, `report.brandGuard = { blocking: false, status: "skipped", ... }`, and a non-blocking `skips` entry (`blocking: false`). It is never in `verifiedChecks` and never counted as verified. The production repository ships the guard, so its L0 is blocking; the skip path exists only for minimal fixtures.
- **Read-only/offline:** the same `node scripts/branding/check-legacy-branding.mjs --json` command; no network, credentials, Keychain, interactive prompt or live data. The guard only reads tracked files and validates the allowlist.
- **No other gates changed:** L0 syntax/manifest/workflow/secret/privacy checks and L1–L4 definitions, flags and exit semantics are untouched; the privacy scan stays advisory. `--no-privacy` never skips the brand guard.
- No `package.json` npm script was added (not in granted ownership); invoke the script directly or via the L0 step.

## Baseline (honest, NOT clean)

Measured locally on `ceec5232` with this workstream's files staged; command:

```bash
node scripts/branding/check-legacy-branding.mjs --json > /tmp/vanthor-brand-guard-baseline.json
echo $?   # 1
```

| Measure | Baseline |
|---|---|
| tracked paths listed (`git ls-files -z`) | 3410 |
| text files scanned | 2461 |
| skipped binary / large / symlink / non-regular / missing / unreadable / outside-root | 948 / 0 / 0 / 1 / 0 / 0 / 0 |
| **total findings** | **4060** |
| allowlisted (self-artifacts only) | 36 |
| **unallowed findings** | **4024** |
| files with any finding | 527 |
| files with unallowed findings | 525 |

### By variant

| Variant | Total | Allowlisted | Unallowed |
|---|---:|---:|---:|
| spaced | 2265 | 12 | 2253 |
| pascal | 235 | 7 | 228 |
| kebab | 1544 | 8 | 1536 |
| snake | 10 | 3 | 7 |
| camel | 2 | 2 | 0 |
| upper-snake | 4 | 4 | 0 |
| other | 0 | 0 | 0 |
| **total** | **4060** | **36** | **4024** |

### By top-level path (total / allowlisted / unallowed / files with findings)

| Path bucket | Total | Allowlisted | Unallowed | Files |
|---|---:|---:|---:|---:|
| `reports/` | 2175 | 0 | 2175 | 87 |
| `docs/` | 816 | 7 | 809 | 159 |
| `apps/` | 700 | 29 | 671 | 181 |
| `packages/` | 139 | 0 | 139 | 47 |
| `scripts/` | 113 | 0 | 113 | 29 |
| `packaging/` | 91 | 0 | 91 | 10 |
| repo root | 17 | 0 | 17 | 9 |
| `.github/` | 4 | 0 | 4 | 1 |
| `infrastructure/` | 3 | 0 | 3 | 2 |
| `brand/` | 1 | 0 | 1 | 1 |
| `patches/` | 1 | 0 | 1 | 1 |
| **total** | **4060** | **36** | **4024** | **527** |

The largest unallowed buckets are `reports/` evidence (historical/audit JSON and screenshots references), then `docs/`, `apps/`, `packages/`, `scripts/` and packaging/root metadata. They remain unallowed: no reviewed exception has been recorded for them yet and no wildcard covers them. A later migration may fix them or add narrow, individually reviewed entries.

## Verification run

```bash
node --test --test-concurrency=1 apps/local-runtime/test/vanthor-brand-guard.test.js
# 7 tests, 7 pass, 0 fail

node --test --test-concurrency=1 apps/local-runtime/test/v10-local-pipeline.test.js
# 17 tests, 17 pass, 0 fail

node scripts/branding/check-legacy-branding.mjs --json > /tmp/vanthor-brand-guard-baseline.json
# exit 1, 4060 findings: 4024 unallowed / 36 allowlisted

node scripts/secret-scan.mjs
# secret scan passed: 2459 tracked text files, 0 findings (current tree only); exit 0

node scripts/local/pipeline.mjs L0 --json --no-privacy
# exit 0 / status passed / verified true; failures []; verifiedChecks does NOT include branding-guard;
# advisory ["branding-guard"]; report.brandGuard = { advisory:true, status:"findings", exitCode:1,
#   findings:4060, allowlisted:36, unallowed:4024, filesScanned:2461, allowlistEntries:2,
#   allowlistErrors:0 }; step branding-guard status "reported"; wall ~2.1 s

git diff --cached --check
# exit 0 (no whitespace errors); node --check passes for guard, pipeline and new test
```

Combined run of both focused test files: **24 tests, 24 pass, 0 fail**. The baseline JSON was byte-identical across repeated runs (`sha256 1159e798…`), and `--list` showed 4024 `UNALLOWED` lines / 36 `ALLOWLISTED:` lines with exit 0, while `--list --check` exited 1. The change is local-only and was not pushed, PR'd or merged.

## Residual / explicit non-claims

> **Historical snapshot (initial build).** The counts in this section predate the reviewed baseline allowlist; the current ledger is in the follow-up sections below.

- **Not migrated:** 4024 unallowed legacy-brand occurrences remain; the guard is not clean and no claim of brand completion is made.
- **No abbreviation rule:** `SCC` and bare `Shall` are deliberately not flagged; see boundaries above.
- **Text-only and tracked-only:** binary assets and untracked files are outside scope; skipped counts are reported. The non-git fallback walk is for synthetic fixtures only (`trackedOnly:false`).
- **Exception scope:** an allowlist entry is exact-file (+ optional variant shape), not line-range scoped; reviewers must prefer migration and should never allowlist a whole large file to hide partial migration.
- **No auto-fix**, no baseline write, no CI workflow change, no push/PR/merge, no network/credentials/Keychain/live data/deploy/spend.
- Promotion of the L0 step to a blocking gate was deferred at that point until the baseline was drained; it is now done by VANTHOR-GUARD-BLOCKING (below). `--check` remains the standalone strict gate.

## Follow-up — VANTHOR-HISTORICAL-ALLOWLIST (2026-12-25)

Reviewed historical-evidence entries were added under [vanthor-historical-allowlist-policy.md](./vanthor-historical-allowlist-policy.md). The baseline above is the original build snapshot; the current ledger is:

| Measure | After follow-up |
|---|---:|
| allowlist entries | 200 (BG-001, BG-002 preserved; BG-003..BG-200 historical-evidence) |
| matched / unused / errors / expired | 200 / 0 / 0 / 0 |
| findings / allowlisted / unallowed | 4,125 / 2,891 / 1,234 |
| files with unallowed findings | 326 |
| guard exit code | 1 |

- **New scope (198 files / 2,855 findings):** `reports/evidence/**` (82 files), `reports/*.md` (4), `reports/screenshots/phase2-visual-qa.json` (1, lead-approved), 21 dated `docs/implementation/*.md` audit/evidence snapshots (56 findings), and 90 historical `docs/implementation/workstreams/*.md` logs (624 findings). All are `category: historical-evidence`, `owner: Lead`, low-risk wording, `migrationStrategy: preserve historical evidence; do not rewrite`, exact path only, no variant/expires.
- **Kept unallowed:** 38 current/uncertain implementation docs (167 findings) plus guides/help/evaluation, product/source/tests/scripts/packaging/root metadata. In particular `CURRENT_CHECKPOINT.md` and `MASTER_SPECIFICATION.md` are NOT allowlisted and still need migration. Full exclusions are listed in the policy record.
- No guard-script or schema change was required; no product, guide or source file was allowlisted. Verification and residual bucket counts are in the policy record.

## Follow-up — VANTHOR-TESTS-COMPAT (2026-12-25)

Test-suite compatibility pass recorded in [vanthor-tests-compat.md](./vanthor-tests-compat.md): 18 test files updated to canonical Vanthor display copy (70 occurrences), 153 exact-path test-only `compatibility-fixture` entries (BG-201..BG-353) for 613 remaining test-only stable identifiers/compat fixtures. All entries matched; 0 errors, 0 unused, 0 expired.

| Measure | Before | After |
|---|---:|---:|
| allowlist entries | 200 | 353 |
| compatibility-fixture entries | 0 | 153 |
| findings / allowlisted / unallowed | 3,928 / 2,891 / 1,037 | 3,858 / 3,504 / 354 |
| files with unallowed findings | 264 | 109 |
| unallowed under apps/**/test + packages/**/test | 683 in 155 files | 0 |
| guard exit code | 1 | 1 |

- New entries: BG-201..BG-353, all `category: compatibility-fixture`, `owner: Lead`, exact test path, no variant/expires/wildcard. All 153 paths are under `apps/**/test` or `packages/**/test`; no product source, current doc or guide is allowlisted.
- New policy test: `apps/local-runtime/test/vanthor-tests-compat-policy.test.js` (5/5 pass) pins test-only scope, contiguity, zero unallowed test findings and the three explicit backward-compat display-label files; `vanthor-historical-allowlist.test.js` was adjusted to account for the new category (historical ids/shape unchanged).
- Residual: 354 unallowed findings in 109 non-test files remain; the guard still exits 1 and this pass does not claim repository-wide migration complete. No guard script, schema, pin, R01, ledger or evidence file changed.

### Follow-up sync — lead head 592ee201 (w722/w723)

- Fast-forwarded to `592ee20114af69557be18a2936da3e7bdbb741f5` (includes `cccb7008` via `4da26af9` and lead's non-test cleanup).
- New `vanthor-migration-e2e.test.js` (13 legacy data-path/DB-basename findings) reviewed and covered by exact-file `compatibility-fixture` `BG-342`; following compat ids renumbered to `BG-343..BG-354`. New `vanthor-rebrand-security-independent-audit.test.js` has 0 guard findings (no entry).
- Current: 3,862 findings / 3,517 allowlisted / 345 unallowed in 107 files; 354 entries; 154 compatibility-fixture; 0 unused/errors/expired; test-only 655 findings all allowlisted (0 unallowed in 155 files).
- Focused tests: guard 7/7, historical policy 5/5, tests-compat policy 5/5; new migration E2E + security audit 20/20.

### Follow-up sync — lead head c47ff84c (w724 About/deploy)

- Fast-forwarded from `3017ea02` to `c47ff84c39217e63b2e39922b41e8714889b6056` (includes w724 About build SHA + guarded local dev deploy and wave5 pin refresh).
- New `apps/local-runtime/test/vanthor-about-deploy.test.js`: 16 intentional legacy bundle/profile/SQLite/Dock-label fixture findings covered by exact-file `compatibility-fixture` inserted at `BG-339`; following compat ids renumbered to `BG-340..BG-355`.
- Current: 3,921 findings / 3,533 allowlisted / 388 unallowed in 111 files; 355 entries; 155 compatibility-fixture; 0 unused/errors/expired; test-only 671 findings all allowlisted (0 unallowed in 156 files).
- Focused tests: guard 7/7, historical policy 5/5, tests-compat policy 5/5; `vanthor-about-deploy.test.js` 11/11; combined focused set 245 tests, 242 pass, 3 opt-in skips, 0 fail.

### Follow-up — VANTHOR-BASELINE-ALLOWLIST (lead head 26c05f7f)

- Audited all 388 remaining unallowed findings in 111 non-test files; no unintended visible legacy copy found; added exact-file reviewed entries BG-356..BG-466 (85 migration + 26 historical-evidence) → 466 entries total. Full audit table: [vanthor-baseline-allowlist.md](./vanthor-baseline-allowlist.md).
- Guard now exits **0**: 3,921 findings — 3,921 allowlisted, 0 unallowed, 0 files with unallowed findings; 466 entries matched; 0 unused/errors/expired. Categories: historical-evidence 224, migration 86, compatibility-fixture 155, guard-self-test 1.
- Policy tests updated: zero-unallowed baseline, baseline block BG-356..BG-466 sorted/contiguous with 85 migration + 26 historical-evidence, original 198 historical block unchanged; allowlist raw text self-scans clean (the one stable bundle launcher path is JSON-escaped in its reviewed path field).
- Focused verification: guard 7/7, historical policy 5/5, tests-compat policy 7/7, docs identity 9/9 → 28/28. No product source/guidance edit was required; no pin/R01/evidence change.

## Follow-up — VANTHOR-GUARD-BLOCKING (2026-12-25)

Local-only promotion of the existing guard to a blocking L0 gate after VANTHOR-BASELINE-ALLOWLIST made the repository guard exit 0. No guard or allowlist policy was weakened or edited; the allowlist still has 466 reviewed exact-file entries.

| Path | Change |
|---|---|
| `scripts/local/pipeline.mjs` | L0 `branding-guard` step is now a normal blocking step (no `advisory: true`); blocking failures/messages, `brandGuard` JSON fields, human summary line, L0 level description updated. |
| `apps/local-runtime/test/v10-local-pipeline.test.js` | Advisory test replaced by three blocking tests (unallowed findings fail; reviewed allowlist passes and joins `verifiedChecks`; expired + malformed allowlist fail; missing guard fixture stays a non-blocking skip). |
| `scripts/local/README.md` | L0 contract, JSON `brandGuard` fields and human-summary semantics updated. |
| `docs/implementation/workstreams/vanthor-brand-guard.md` | This record. |

- **Unchanged:** `scripts/branding/check-legacy-branding.mjs`, `scripts/branding/allowlist.json`, all L0 syntax/manifest/workflow/secret/privacy checks and L1–L4 definitions/flags; `--no-privacy` never skips the brand guard.
- **Branch/base:** `swarm/vanthor-guard-blocking` in `.worktrees/worker-726-guard-blocking` from `7193a20e92e5b53e88d611ae68921845e27d405a`; local commit only (no push/PR/merge/fetch).

Verification on the worktree:

```bash
node --test apps/local-runtime/test/v10-local-pipeline.test.js apps/local-runtime/test/vanthor-brand-guard.test.js
# 26 tests, 26 pass, 0 fail (19 pipeline + 7 guard)

node scripts/local/pipeline.mjs L0 --json --no-privacy
# exit 0 · status passed · verified true · failures []
# verifiedChecks includes branding-guard and secret-scan; advisory []
# brandGuard = { blocking:true, status:"clean", exitCode:0, schema:"shall.legacy-branding-guard.v1",
#   findings:3921, allowlisted:3921, unallowed:0, filesScanned:2533,
#   allowlistEntries:466, allowlistUnusedEntries:0, allowlistErrors:0, expiredEntries:0 }
# branding-guard step: status passed, exitCode 0, blocking true; command record advisory false

node scripts/secret-scan.mjs
# secret scan passed: 2531 tracked text files, 0 findings (current tree only); exit 0

git diff --check
# exit 0
```

Fixture coverage (synthetic temp repos, no network/live data): unallowed legacy string → guard exit 1 → L0 exit 1, `failures[].stepId = "branding-guard"` and `report.brandGuard.status = "findings"` (1 finding / 0 allowlisted / 1 unallowed); reviewed exact-file allowlist entry → guard exit 0 → L0 exit 0 and `branding-guard` in `verifiedChecks` (1 finding / 1 allowlisted / 0 unallowed); expired allowlist and malformed allowlist JSON → guard exit 2 → L0 exit 1, `brandGuard.status = "error"`; fixture without the guard → non-blocking `skips` entry, `brandGuard.status = "skipped"`, never in `verifiedChecks`.
