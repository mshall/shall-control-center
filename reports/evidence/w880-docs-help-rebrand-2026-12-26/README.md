# W880 — Docs/Help rebrand evidence (2026-12-26)

Task: FOUNDER rebranding SWARM · worker `w880-docs-help-rebrand` · tree `tree-5b69afa374319480`.
Branch `swarm/vanthor-docs-help-rebrand` at base HEAD `331db10276ce36297301d1df539c1072bb33b6b2` (+ local commit).
Local-only: no push/PR/fetch/`gh`, no network, no credentials, no full L4.

## Result

- **3** active user-facing retired short-name occurrences replaced in `docs/guides/WORKTREE_API_UI.md` (title, opening prose, heading → **Vanthor UI**). No active legacy product copy remains in README or current guides.
- **1** historical brand-era label in `docs/guides/V6_ANDROID_WRAPPER.md` made explicit as legacy compatibility assets.
- **Help source unchanged and already clean**: `docs/help/shall-help.v1.json` raw SHA-256 `0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f`, semantic hash `d6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204`, 624,421 bytes, v1.4.6. Decoded scan of 7,018 strings: 0 visible legacy product-name hits; Vanthor ×11, فانثور ×9. Prior copy rebrand was commit `36c3aed1`.
- **Review honesty unchanged**: source `reviewed:false`, `sourceStatus:baseline-authored-unreviewed`, 30 articles / 18 critical with `verifiedAt:null` and `verifiedBaseline:null`; review store 0 events / 0 decisions / 0 comments; state, prep and review README byte-identical to HEAD. No human review or attestation was fabricated.
- **Guard added** in `apps/local-runtime/test/vanthor-docs-identity.test.js`: active Help content uses Vanthor/فانثور with no unintended visible legacy name, Help review README clean, help source hashes pinned unchanged by state/prep, and review honesty checks.
- **w879 cross-scope Help test follow-up**: `apps/local-runtime/test/v10-h07-packaged-help-search.test.js` expected bundled-node path now derives from `manifest.app.directory` instead of a hardcoded pre-migration Dev app directory.

## Evidence files

| File | Contents |
|---|---|
| `summary.json` | Machine-readable before/after inventory per file, remaining legacy occurrences by category/reason, Help source/review facts and hashes, pins/allowlist reconciliation notes. |
| `tests-help-and-docs.txt` | Raw `node --test apps/local-runtime/test/vanthor-docs-identity.test.js apps/local-runtime/test/branding.test.js apps/local-runtime/test/*help*.test.js` output: **322 tests, 307 pass, 0 fail, 15 skipped, exit 0** (includes docs identity 11/11, Help review API/CLI/promote/UI/store/audit tests, Help runtime/static/packaged/provenance tests). |
| `tests-summary.txt` | Condensed test result lines, opt-in skipped test command, `node --check` result. |
| `diff-check.txt` | `git diff --check` result (exit 0). |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` result (0 findings; run again after staging new files). |
| `brand-guard.txt` | Local legacy-brand guard summary run for this evidence (report-only; no allowlist edits). |
| `r01-known-residual.txt` | Post-commit `v10-r01-real-source-manifest.test.js` check: 5 pass / 1 fail on the expected stale R01 source-manifest pin; Lead/w678 refresh after merge. |

## Intentional remaining legacy references

Exact paths/lines and reasons are in `summary.json` → `legacyOccurrencesPreserved.classification`:
README compatibility section/identifiers; dated V6.3 `MACOS_APP.md` installed-state paths; `LOCAL_DEPLOYMENT.md` stable technical bundle/backup/staging paths and host executable names; `OWNER_QUICK_START.md` literal owner checkout path and compatibility workspace/symlink names; `HANDOFF_EXPORT.md` explicit compatibility note plus verbatim legacy generator output; `SHALL_MARKETPLACE_SKILL.md` legacy display-name note; `SECURITY_AND_PRIVACY.md` naming note; `OPERATIONS_CLI.md` health channel compatibility value; `vanthor-identity.md` canonical compatibility guide; dated `VISUAL_QA_REPORT.md` historical record (2026-12-21); `V6_ANDROID_WRAPPER.md` historical 53B-era artifact note; `BRANDING.md` legacy brand boundary.

## Pins / reconciliation for Lead or w678

- Help source/templates/pins: **unchanged**; review state and prep still pin `0258c2a9…` / `d6a55877…`; no Help hash pin update needed.
- R01 real-source manifest evidence: **refresh required by Lead/w678 after merge** because tracked docs/tests changed; w880 did not edit pins/R01.
- Allowlist not edited; new workstream/evidence text avoids the retired full three-word phrase. Re-review edited-guide allowlist entries per their `reviewCondition` (e.g. BG-387); confirm unchanged-doc entries remain accurate.
- After w879 packaging migration integrates, refresh real installed-app path references in `MACOS_APP.md` / `LOCAL_DEPLOYMENT.md` / `OWNER_QUICK_START.md` if actual install paths change; stable log/data dirs intentionally unchanged.
