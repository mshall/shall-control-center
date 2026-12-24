# VANTHOR-HISTORICAL-ALLOWLIST — reviewed historical-evidence allowlist policy

> **Status:** BUILT (local commit) · POLICY_TESTED (new policy test 5/5; existing guard test 7/7) · guard still exits 1 — migration baseline NOT clean.
> **Scope:** `scripts/branding/allowlist.json` (BG-003..BG-200), this new policy record, `docs/implementation/workstreams/vanthor-brand-guard.md` (ledger addendum), `apps/local-runtime/test/vanthor-historical-allowlist.test.js` (new). Guard script unchanged.
> **Base:** `origin/main` `6b9a410003aa75172e3852b7235c0bcdc6a0eaf1` · branch `swarm/vanthor-historical-allowlist` · worktree `.worktrees/worker-712-historical-allowlist`. Local-only: no push/PR/merge/fetch/gh; no network, credentials, Keychain, live data, deploy or spend.
> **Timeline:** tree `tree-5b69afa374319480` · task `vanthor-integration-validation`.
> **Headline:** 198 new exact-file `historical-evidence` entries (BG-003..BG-200) cover 2,855 previously unallowed findings. The allowlist now holds 200 entries, all matched, with 0 errors, 0 unused and 0 expired. The guard still exits 1: **1,234 unallowed findings in 326 files** remain for migration.

## Design decision — a single allowlist file

The guard validates one allowlist document per run: `scripts/branding/allowlist.json` by default, or a single `--allowlist` override; it does not merge multiple files. The schema (`shall.legacy-branding-allowlist.v1`) already supports `category: "historical-evidence"`, so no guard change and no second allowlist file are needed. Every new entry addresses one exact repo-relative regular file path. No directory, glob, variant restriction or expiry is used; `expires` is omitted and the mandatory `reviewCondition` covers periodic review.

## Reviewed historical scope (198 entries / 2,855 findings)

| Scope | Exact-file rule | Files | Findings now allowlisted | IDs |
|---|---|---:|---:|---|
| Evidence artifacts | `reports/evidence/**` | 82 | 2,158 | BG-118..BG-199 |
| Dated top-level reports | `reports/*.md` only (never a subdirectory) | 4 | 8 | BG-114..BG-117 |
| Historical visual-QA JSON | `reports/screenshots/phase2-visual-qa.json` (dated 2026-12-21; lead-approved) | 1 | 9 | BG-200 |
| Dated implementation audit/evidence records | 21 named records directly under `docs/implementation/*.md` | 21 | 56 | BG-003..BG-023 |
| Historical workstream logs | 90 dated records under `docs/implementation/workstreams/*.md` | 90 | 624 | BG-024..BG-113 |
| **Total new** | | **198** | **2,855** | **BG-003..BG-200** |

- The 82 `reports/evidence/**` files are 80 JSON artifacts / 2,153 findings plus 2 Markdown evidence records / 5 findings (same reviewed dated-evidence directory).
- `reports/screenshots/phase2-visual-qa.json` is outside the two reports path patterns; the lead explicitly approved it as historical QA evidence (file metadata `generatedAt` 2026-12-21).
- The 21 dated implementation records are `LIVE_LOCAL_AGENT_EVIDENCE.md`, `MATURITY_BASELINE.md`, `TEST_EVIDENCE.md`, `V5_QA_REPORT.md`, `V6_ACCEPTANCE_AUDIT_2026-12-22.md`, the 12 `V6_FINAL_GAP_REVIEW_2026-12-22` snapshots (`*.md` plus ROUND 67, 69, 72, 75, 79, 80, 81, 82, 83, 85, 92), and the 4 `V6_REGISTER_RECONCILIATION_2026-12-22_ROUND` snapshots (51, 56, 60, 64).
- `BG-001` (guard self-test) and `BG-002` (`docs/implementation/workstreams/vanthor-brand-guard.md`, migration) are preserved unchanged at the head of the entries array. `BG-002`'s file is already a historical migration workstream record; it is not counted among the 198 new entries.

## Entry schema actually used

| Field | Value | Guard rule satisfied |
|---|---|---|
| `id` | `BG-003`..`BG-200` (198 sequential ids in sorted path order) | unique uppercase ids, 2–48 chars |
| `path` | one exact repo-relative existing regular file | no wildcard, directory, traversal, symlink or absolute path |
| `category` | `historical-evidence` for all 198 new entries | one of the allowed categories |
| `reason` | group-specific reviewed rationale (evidence artifact / dated report / audit snapshot / workstream log), explaining that the retired identity is the then-current name and is not current identity or guidance | ≥8 non-whitespace chars |
| `owner` | `Lead` | ≥2 chars |
| `risk` | `low: historical documentation or evidence only; not shipped runtime identity or current product guidance.` | ≥8 non-whitespace chars; wording states low risk |
| `migrationStrategy` | `preserve historical evidence; do not rewrite` | ≥8 non-whitespace chars |
| `reviewCondition` | `retain until archived/deprecated under records policy; re-review if the record is edited or moved.` | ≥8 non-whitespace chars |
| `variant`, `expires` | omitted | optional fields only |

The exact literal `low` cannot be the `risk` value because the guard requires at least 8 non-whitespace characters there; the value starts with `low:` and states why the exception is bounded.

## Explicitly kept unallowed

The lead's boundary instruction was applied before writing any entry: **no current active product, status, spec, index, register or plan document is allowlisted**, and uncertain records stay unallowed as residual. The following 38 implementation documents remain flagged (167 findings):

- **34 top-level `docs/implementation/*.md` files (161 findings):** `ACCEPTANCE_REGISTER.md`, `ARCHITECTURE_DECISIONS.md`, `CURRENT_CHECKPOINT.md`, `HIGH_FINDINGS_REMEDIATION_LEDGER.md`, `IMPLEMENTATION_BACKLOG.md`, `IMPLEMENTATION_PROGRESS.md`, `MASTER_SPECIFICATION.md`, `NEXT_ACTIONS.md`, `REQUIREMENTS_REGISTER.md`, `SWARM_TASK_BOARD.md`, `UNIFIED_PRODUCT_ARCHITECTURE.md`, `V3_ADDENDUM_TRACEABILITY.md`, `V4_ADDENDUM_TRACEABILITY.md`, `V5_ADDENDUM_TRACEABILITY.md`, `V5_ROADMAP.md`, `V6_2_ACCEPTANCE_REGISTER.md`, `V6_2_ROADMAP.md`, `V6_3_ACCEPTANCE_REGISTER.md`, `V6_3_ROADMAP.md`, `V6_4_ACCEPTANCE_REGISTER.md`, `V6_4_ROADMAP.md`, `V6_5_ACCEPTANCE_REGISTER.md`, `V6_5_ROADMAP.md`, `V6_ACCEPTANCE_REGISTER.md`, `V6_IMPLEMENTATION_ROADMAP.md`, `V6_MASTER_REQUIREMENTS.md`, `V6_OWNER_REPORT.md`, `V7_1_AUTHORITATIVE_CROSSWALK.md`, `V7_1_TO_V8_REQUIREMENTS_REGISTER.md`, `V7_BASELINE_AND_PROGRESS_MATRIX.md`, `V7_OWNER_HANDOVER_BILINGUAL.md`, `V7_REQUIREMENTS_REGISTER.md`, `WORKFORCE_EXTENSION_SPEC.md`, `WORKSPACE_ISOLATION.md`.
- **4 workstream documents (6 findings):** `v10-local-first-steer-2026-12-24.md` (binding steer), `v8-shall-marketplace-ia-entry-decision-2026-12-24.md` (decision memo), `v8-shall-marketplace-phase0-audit-2026-12-24.md` (draft audit + roadmap, uncertain), `v8-shall-marketplace-phase1-status-2026-12-25.md` (status + user guide).

Some older traceability/register documents in the list above are historical by content but were deliberately left unallowed because their status as live guidance was uncertain; a later lead decision can reclassify them only with new reviewed entries. They, and the rest of the list, need rebrand or migration — the allowlist does not hide them.

Never allowlisted by this policy: `docs/guides/**` (12 files / 50 findings), `docs/help/**` (1 / 4), `docs/evaluation/**` (1 / 2), root documents (`README.md`, `AGENTS.md`, etc.), product source or tests, scripts, packaging, infrastructure, brand assets, patches, or any other non-historical file. The only files under `apps/` in the allowlist are the pre-existing guard self-test entry BG-001.

## Guard result before and after

Command: `node scripts/branding/check-legacy-branding.mjs --json` (exit code shown separately because the shell redirect leaves the command's 1).

| Measure | Before | After |
|---|---:|---:|
| files listed / text files scanned | 3,495 / 2,508 | 3,497 / 2,510 (includes the 2 new non-matching files) |
| files with any finding | 526 | 526 |
| files with unallowed findings | 524 | **326** |
| total findings | 4,125 | 4,125 |
| allowlisted findings | 36 | **2,891** |
| unallowed findings | 4,089 | **1,234** |
| allowlist entries (valid) | 2 | **200** |
| matched / unused entries | 2 / 0 | **200 / 0** |
| allowlist errors / expired entries | 0 / 0 | **0 / 0** |
| guard exit code | 1 | **1** |

Allowlist categories after: `historical-evidence` 198, `migration` 1 (BG-002), `guard-self-test` 1 (BG-001); all other categories 0. The post-change allowlist file SHA-256 reported by the guard is `a0787ba6925aeadfd94a402a308d462517380e8c02a9ecde40cdfba8742e1ef3`.

## Residual unallowed findings after this change (1,234 findings / 326 files)

| Top-level bucket | Unallowed findings | Files with unallowed |
|---|---:|---:|
| `apps/` | 718 | 179 |
| `docs/` | 223 | 52 |
| `packages/` | 135 | 46 |
| `scripts/` | 94 | 29 |
| `packaging/` | 29 | 7 |
| repo root | 26 | 8 |
| `.github/` | 4 | 1 |
| `infrastructure/` | 3 | 2 |
| `brand/` | 1 | 1 |
| `patches/` | 1 | 1 |
| **Total** | **1,234** | **326** |

`reports/` now has 0 unallowed findings. Within `docs/`, the 223 findings are: 38 excluded implementation documents above (167), `docs/guides/` (50), `docs/help/` (4) and `docs/evaluation/` (2). The other 1,011 findings are product/source/script/packaging/root metadata that still need migration.

## Verification

```bash
node scripts/branding/check-legacy-branding.mjs --json > /tmp/w712-after.json
echo $?                                  # 1 — unallowed product findings remain (expected)
node --test --test-concurrency=1 \
  apps/local-runtime/test/vanthor-brand-guard.test.js \
  apps/local-runtime/test/vanthor-historical-allowlist.test.js
# 12 tests, 12 pass, 0 fail (guard 7 + policy 5)
node scripts/secret-scan.mjs             # secret scan passed: 2508 tracked text files, 0 findings (current tree only); exit 0
git diff --check                         # exit 0 (no whitespace errors)
node --check apps/local-runtime/test/vanthor-historical-allowlist.test.js
```

The new policy test reads the real allowlist and calls the guard's `evaluateGuard` read-only. It asserts: the two original entries are preserved (first-wins self-test and migration); every new entry is `historical-evidence` with owner `Lead`, low-risk wording, the exact migration strategy/review condition, no variant/expiry and an exact path in reviewed scope; new entries are path-sorted with contiguous ids; current product/status/spec/guide paths are not allowlisted; the real guard reports 0 errors, 0 unused entries, all entries matched and unallowed findings still > 0; every historical entry matches its findings and `reports/` is fully covered while `CURRENT_CHECKPOINT.md` and `MASTER_SPECIFICATION.md` remain flagged.

## Review, retention and non-claims

- **Additions:** a new historical record needs its own reviewed exact-file entry; never add a directory, glob, or a current guidance/status/spec/product file. `allowlistUnusedEntries` must stay 0 — prune an entry when the record is archived/deprecated or no longer contains the retired identity.
- **Review:** re-review when the record is edited or moved, when the records archive/deprecation policy retires it, or when the guard schema/detected variants change. No `expires` date is set; `reviewCondition` is mandatory and present on every entry.
- **Scope is historical evidence only:** this change does not rebrand any product surface and does not claim migration completion. It does not deny the retired identity remains in source, guides, current status/spec documents, or other unallowed records.
- **Local-only:** no push, PR, merge, fetch, gh, Kiorly, network, credentials, Keychain, live data, deploy or spend; guard logic, detectors and product/source/guides were not edited.
