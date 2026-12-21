# Release Audit — 2026-12-21

**Status: NO-GO for public visibility or public distribution.** The repository is still private, and no visibility, remote, license, or history change was made by this audit. The audit is read-only.

## Scope and method

- Branch: `swarm/release-privacy-audit`, HEAD `3768321d6a9ed4439a2ea7633ffbe0768af8cf15` (69 commits on HEAD, 0 tags), default branch `main`.
- New dependency-free scanner: `scripts/privacy-scan.mjs`. It reads tracked plus non-ignored untracked files and, on request, git history reachable from HEAD.
- Rule families: absolute home paths, private-key/token shapes, email addresses, cloud account/ARN identifiers, private-network IPv4 addresses, private project/reference markers, restricted-content markers, tracked runtime artifact paths, and image paths for manual review.
- Current-tree scan: **199 files listed, 189 text files scanned, 8 binary files skipped without opening, 1 submodule path skipped, 1 scanner source skipped**. 0 large-file skips, 0 symlink skips, 0 missing-file skips.
- Configured private-token run: two owner-known private project/personal-namespace tokens were supplied at runtime via `--private-token`; their values are deliberately not recorded here. The same rule is available through options only, so no token values live in the scanner source.
- Output is redacted by construction: only rule ids, categories, counts, sanitized relative paths, commit SHAs, and non-sensitive git/license facts are printed. Matched values, line contents, commit messages, author emails, and raw credential material are never printed. Binary files are skipped by extension without opening; unknown files are skipped after a NUL check.
- Example commands:

```bash
node scripts/privacy-scan.mjs
node scripts/privacy-scan.mjs --json --report-only
node scripts/privacy-scan.mjs --history=all --json
PRIVACY_SCAN_PRIVATE_TOKENS="<owner-supplied-token-a>,<owner-supplied-token-b>" \
  node scripts/privacy-scan.mjs --json --report-only
node scripts/privacy-scan.mjs --json --history=25
```

`--json` selects JSON output; the default is a redacted Markdown summary. `--report-only` makes findings exit 0 after a successful scan; otherwise findings exit 1 and usage/runtime errors exit 2. `--allow RULE:GLOB` is an explicit synthetic-fixture allowlist (used by tests, never for real findings). `--no-gh` skips the optional read-only GitHub metadata lookup. The tool does not require `gh`; when available it only calls `gh repo view` read-only.

## Current-tree findings

Command basis: `node scripts/privacy-scan.mjs --json --report-only --private-token <redacted> --private-token <redacted>` with the two configured tokens above.

**119 findings in 52 files across 8 rules.** Category totals:

| Category | Matches |
| --- | ---: |
| personal-path | 7 |
| personal-identity | 37 |
| cloud-identifier | 8 |
| network-identifier | 7 |
| private-reference | 52 |
| manual-review | 8 |

| Rule | Category | Matches (files) | Sample paths (repo-relative) |
| --- | --- | ---: | --- |
| `home-path` | personal-path | 7 (6) | `docs/guides/OWNER_QUICK_START.md`; `apps/local-runtime/src/shell.js` |
| `email-address` | personal-identity | 37 (19) | `packages/shall-identity/test/identity.test.js`; `packages/shall-store/test/store.test.js` |
| `aws-arn` | cloud-identifier | 3 (2) | `packages/shall-cloud/test/cloud.test.js`; `reports/aws-cost-assessment-2026-11-26.md` |
| `cloud-account-id` | cloud-identifier | 5 (4) | `packages/shall-cloud/test/cloud.test.js`; `apps/local-runtime/src/app.js` |
| `private-network-ip` | network-identifier | 7 (4) | `packages/shall-remote/test/remote.test.js`; `packages/shall-remote/src/index.js` |
| `content-marker` *(exact id in `--help`)* | private-reference | 35 (17) | `docs/implementation/MASTER_SPECIFICATION.md`; `packages/shall-classification/test/classification.test.js` |
| `private-project-token` | private-reference | 17 (8) | `reports/aws-cost-assessment-2026-11-26.md`; `docs/implementation/CURRENT_CHECKPOINT.md` |
| `screenshot-review` | manual-review | 8 (8) | `reports/screenshots/maturation-desktop-agents-dark.png`; `reports/screenshots/maturation-desktop-agents-light.png` |

The content-marker rule id is abbreviated above so this audit note does not match its own marker pattern; `node scripts/privacy-scan.mjs --help` and `--json` print the exact rule id.

Zero current-tree matches were found for the credential cases below after excluding only exact synthetic fixtures already allowlisted by `scripts/secret-scan.mjs`: `private-key`, `aws-access-key`, `github-token`, `slack-token`, `google-api-key`, `openai-style-key`, `bearer-token`, `npm-token`. Also zero: `env-file`, `runtime-db`, `backup-file`, `log-file`, `secret-file`. That is not proof of no secrets; pattern scanners are heuristic and history is not covered here.

Some email and other findings are synthetic test fixtures or documentation examples; they still require case-by-case review before any public release. The home-path, cloud-identifier, network-identifier, private-project-token, content-marker, and image findings include operational and private-project material in `docs/`, `reports/`, and runtime code/tests.

## History coverage — bounded and incomplete

The scanner implements `--history` (recent N commits, default 50) and `--history=all` (every commit reachable from HEAD). It scans added diff lines only (removed values are found at the commit that introduced them), changed file paths, commit messages, and author/committer emails. The temp-repository tests below pass for removed content, commit-message matches, author-email metadata, and `--history=1` limiting.

**Full repository history is not audited in this report.** The full `--history=all` run did not complete in the available window because this worktree's Git object store lives on iCloud-backed storage and loose-object reads were extremely slow (for example, `git rev-list --objects HEAD` took about 7 minutes). The run was stopped and the temporary output file was removed from the worktree.

A bounded probe of the newest 2 of 69 commits completed while the object cache was warm: **26 findings across 2 commits**, covering 20 path/location labels. Rule counts were `home-path` 6, `email-address` 7, the content-marker rule 5, `screenshot-review` 6, and `commit-author-email` 2. That probe was run without the two configured private-token options, so it does not include `private-project-token`; a later repeat attempt timed out at 60 seconds. History must be treated as containing more sensitive data. Run `--history=all` from a local clone or CI before considering public visibility.

No history rewrite, commit removal, or force-push was performed.

## Public-visibility blockers

1. **Repository visibility and release approval:** read-only `gh repo view` reports visibility `PRIVATE`, `isPrivate=true`, `isArchived=false`, default branch `main`, viewer permission `ADMIN`. There are 0 tags and no public-release candidate or owner approval in this branch; `RELEASE_READINESS.md` is NO-GO for public distribution. Changing visibility requires an explicit owner decision; this audit made no remote or visibility change.
2. **License is `UNLICENSED`:** `package.json` declares `UNLICENSED`; `LICENSE` is present and contains restrictive terms (2 content-marker matches). There is no open-source/public-distribution grant. Owner license approval plus compatibility/attribution review (including third-party notices) are required before any public release.
3. **Personal identity and local paths:** 37 email-address matches in 19 files and 7 home-path matches in 6 files in the current tree; the bounded history probe also found author-email metadata and email addresses in commit content. These span docs, runtime code, scripts, and tests and need removal, replacement, or an explicit owner decision.
4. **Operational and private-project material:** 8 cloud identifiers (3 ARN, 5 account IDs) in 2 and 4 files respectively; 7 private-network IPs in 4 files; 17 configured private-project-token matches in 8 files; 35 restricted-content-marker matches in 17 files. Samples include `reports/aws-cost-assessment-2026-11-26.md`, `docs/implementation/CURRENT_CHECKPOINT.md`, `docs/implementation/ACCEPTANCE_REGISTER.md`, and runtime code/tests. Public release needs these docs and values sanitized or excluded.
5. **Screenshots need manual review:** 8 tracked image files are flagged by `screenshot-review`. They were not opened or OCRed. Screenshots can reveal absolute paths, account/network details, or private project data.
6. **Git history is not clean and not fully audited:** the bounded probe already found personal/operational content in the newest 2 commits; the remaining 67 commits were not completed. A public distribution requires an owner-approved history sanitation/clean-clone plan (or explicit acceptance of disclosed history), then a full `--history=all` pass to zero findings.
7. **No public release:** there is no tag, release candidate, license decision, or owner approval recorded for public visibility. Keep the repository private until items 1–6 are resolved.

## Tool verification and caveats

- Targeted tests: `node --test apps/local-runtime/test/privacy-scan.test.js` → **5 tests, 5 pass, 0 fail**. They spawn the scanner against temporary Git repositories and cover: clean fixture pass; synthetic email/home path/token/cloud/network/path-rule findings; value redaction in JSON and Markdown; binary-content non-reading; `--report-only`; explicit synthetic `--allow RULE:GLOB`; removed-value history lookup; commit-message/author-email findings; recent-history limits; and exit codes 0/1/2. `node --check` passes on the scanner.
- Full-suite verification was not run from this worker; the lead owns integration verification.
- The scanner is a detection aid, not a security guarantee. It skips binary files by extension, skips text files over 2 MiB (none here), skips the scanner's own source, and ignores the exact synthetic fixture spans already allowlisted by `scripts/secret-scan.mjs`. It does not OCR screenshots or prove that no secret exists.
- No matched values, author emails, commit messages, or raw credentials are reproduced in this report or in scanner output.

## Final fresh-clone recheck (lead integration, HEAD 2983462)

Command: `node scripts/privacy-scan.mjs --report-only` in a clean local clone of the pushed branch (no iCloud object stalls, no private tokens passed).

- Scanned **258 text files**; **46 binary/image paths skipped without opening** and flagged for manual screenshot review.
- Current tree: **211 findings across 7 rules** (home paths, email addresses, AWS ARNs, cloud account IDs, private network IPs, proprietary markers, screenshot review). With the two owner-known private tokens supplied in the initial worker run, that earlier run reported 119 findings in 52 files across 8 rules; token-rule findings are therefore under-counted in this final no-token run.
- Metadata: repository **PRIVATE**, default branch `main`, `UNLICENSED`, no tags, HEAD `2983462` on the maturation branch.
- History remains **not fully scanned** (`--history=all` stopped in the iCloud checkout); run from this local clone/CI before any visibility change.
- Verdict unchanged: **NO-GO for public distribution**; repository must remain private pending owner license/visibility approval, content cleanup or public-release extraction, screenshot manual review, and complete history audit.
