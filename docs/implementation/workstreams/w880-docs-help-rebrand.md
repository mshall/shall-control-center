# W880 — Docs / Help rebrand to Vanthor

> **Status:** COMPLETE (local-only) · **Task:** FOUNDER rebranding SWARM · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w880-docs-help-rebrand` · **Branch:** `swarm/vanthor-docs-help-rebrand`
> **Worktree:** `.worktrees/worker-880-docs-help-rebrand` · **Base HEAD:** `331db10276ce36297301d1df539c1072bb33b6b2` (verified; branch/worktree/tree clean at start)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/w880-docs-help-rebrand-2026-12-26/`](../../../reports/evidence/w880-docs-help-rebrand-2026-12-26/README.md)
> **Scope:** README.md, active `docs/guides/**`, active `docs/help/**` content/review README, docs-identity/Help tests as needed, and only this new workstream file plus the new evidence directory. Local-only. No push/PR/fetch/`gh`; no Kiorly; zero spend/credentials/external network; no full L4; no edits to `scripts/branding/allowlist.json`, existing pins/R01 evidence, existing `docs/implementation/**` files, or human review state/prep/decisions/events.

## 1. Answer first

**No active user-facing legacy product copy remains in README, the current guides, or the Help source after this change.**

- **Help source was already clean at the base HEAD.** Commit `36c3aed1` (prior docs localization work) had already rebranded the active Help copy (4 full-name and 22 short-form visible strings, EN+AR; IDs/keys kept). A fresh decoded scan of all **7,018 strings** in `docs/help/shall-help.v1.json` found **0** visible legacy product-name occurrences. Help already carries canonical **Vanthor** (11 string occurrences) and Arabic **فانثور** (9). No Help source/template/bundle edit was needed or made, so its hashes and every pinned Help hash are **unchanged**.
- **README.md** already had no active legacy copy: its matches are the explicit *Naming and compatibility* section, stable identifiers and the accepted legacy health channel value. Left as written (no content edit).
- **One current guide still presented the retired short name as current UI copy:** `docs/guides/WORKTREE_API_UI.md` used it in the document title, the opening prose and the `## … UI` heading. All **3** occurrences are now **Vanthor UI** (no other link/anchor references this title or heading existed).
- **One historical brand-era label was unlabelled:** `docs/guides/V6_ANDROID_WRAPPER.md` now says the built debug APK's then-approved `53B`-era mark/icon derivatives are legacy compatibility assets, not current Vanthor identity.
- **Guard strengthened:** `apps/local-runtime/test/vanthor-docs-identity.test.js` now also scans the active Help source / Help review README for unintended legacy names, asserts the canonical Vanthor/فانثور names in Help, and asserts Help human-review honesty (source `reviewed:false`, 18 critical articles with `verifiedAt:null`/`verifiedBaseline:null`, 0 review-store events, 0 decisions, 0 comments, unchanged source hash pins).
- **Cross-scope Help follow-up from w879 applied:** `apps/local-runtime/test/v10-h07-packaged-help-search.test.js` no longer hardcodes the pre-migration Dev app directory name; the expected bundled-node path is derived from `manifest.app.directory`, so it works both on this base and after w879's `Vanthor Dev.app` packaging migration.

## 2. What changed

| File | Change |
|---|---|
| `docs/guides/WORKTREE_API_UI.md` | Title `# Worktree API & Vanthor UI`, opening prose `plus the Vanthor UI that drives it`, heading `## Vanthor UI` (**3** retired short-name occurrences replaced). No code/route/API content changed. |
| `docs/guides/V6_ANDROID_WRAPPER.md` | Historical CP-115/116 build record: `then-approved 53B-era mark/icon derivatives (legacy compatibility assets; not current Vanthor identity)` — makes the legacy boundary explicit without changing the recorded artifact facts. |
| `docs/guides/vanthor-identity.md` | *Applying this guide*: documents that the deterministic guard now also covers active Help content and the unreviewed Help state (0 human decisions, unchanged source hashes). Compatibility table and identifiers untouched. |
| `docs/guides/BRANDING.md` | *Verification*: states the guard now also covers active Help content and unreviewed Help state. Legacy brand boundary and asset rules untouched. |
| `apps/local-runtime/test/vanthor-docs-identity.test.js` | `LEGACY_VISIBLE` also catches bare `Control Center` in current prose/headings; dated historical guide `VISUAL_QA_REPORT.md` is explicitly excluded from the visible-name scan (still covered by the link check); new test for Help copy + review honesty + Help hash pins. |
| `apps/local-runtime/test/v10-h07-packaged-help-search.test.js` | Manifest-driven expected bundled-node path (`<tempBase>/out/${manifest.app.directory}/Contents/Helpers/node`) instead of the retired hardcoded Dev bundle directory; Help-owned path fix requested by w879. Opt-in test unaffected structurally; `node --check` passes and normal run stays opt-in skipped. |
| `docs/implementation/workstreams/w880-docs-help-rebrand.md` | This workstream record (new file only). |
| `reports/evidence/w880-docs-help-rebrand-2026-12-26/` | New evidence directory: machine-readable inventory/summary, test logs, diff/secret checks. |

**Not edited:** `README.md`, active `docs/help/**` files (including `docs/help/review/README.md`, `help-review-state.v1.json`, `help-review-prep.v1.json`), existing implementation docs, packaging/CLI/runtime source, `scripts/branding/allowlist.json`, R01/pin evidence.

## 3. Inventory — before / after

Scan scope: `README.md` + all `docs/guides/*.md` for the retired full three-word name, legacy surface names, and bare retired short name; active Help source scanned structurally as decoded JSON strings. Machine-readable per-file line/count evidence is in [`summary.json`](../../../reports/evidence/w880-docs-help-rebrand-2026-12-26/summary.json).

| Metric (README + docs/guides) | Before | After |
|---|---:|---:|
| Retired full three-word product name occurrences | 33 | 33 (all in allowed contexts below) |
| Legacy surface-name occurrences (`Shall Marketplace`, `Shall Design System`, `Shall 53B`) | 6 | 6 (all in explicit legacy notes/history) |
| Bare retired short name used as current UI copy | 3 (`WORKTREE_API_UI.md`) | **0 active** (2 remaining are the dated VISUAL_QA_REPORT historical record) |
| Active user-facing copy replacements by w880 | — | **3** (title, opening prose, heading) |
| Active Help source visible legacy product-name occurrences | 0 | 0 (already rebranded by `36c3aed1`; no source edit) |

### 3.1 Remaining legacy occurrences — intentional and allowed

All remaining occurrences (exact paths/lines in `summary.json`) fall into the allowed categories from `docs/guides/vanthor-identity.md`: explicit compatibility/legacy note, stable technical identifier/path, or dated historical record.

| Path(s) | Category / reason |
|---|---|
| `README.md` (95, 105, 107) | Explicit *Naming and compatibility* section defines legacy names as aliases only; lines 105/107 list stable app-identity identifiers and the accepted legacy health-channel value. |
| `docs/guides/MACOS_APP.md` (3, 7–12, 28, 30, 39, 40) | Dated V6.3 installed-state record; real installed/backup/Chrome bundle paths, host executable name and log directory are stable technical identifiers. Top note labels them compatibility identifiers, not current branding. |
| `docs/guides/LOCAL_DEPLOYMENT.md` (20, 131, 150, 191, 194, 234, 236) | Stable technical bundle filenames/backup/staging/failed paths and host executable used by the guarded deployment script. Visible/Dock labels are already **Vanthor Dev** / **Vanthor**. |
| `docs/guides/OWNER_QUICK_START.md` (10, 33) | Literal owner checkout path in a code block; stored DSH workspace and project symlink names already described in prose as compatibility names. |
| `docs/guides/HANDOFF_EXPORT.md` (68, 73) | Explicit compatibility note plus verbatim excerpt of the current generator's manual-handoff notice. The generator and stable `shall-handoff-v1` wire format are code-owner migrations, not docs rewrites. |
| `docs/guides/SHALL_MARKETPLACE_SKILL.md` (3) | Explicit compatibility note for legacy display name only; current display name **Vanthor Marketplace**, stable skill id `shall-marketplace`. |
| `docs/guides/SECURITY_AND_PRIVACY.md` (3) | Explicit naming compatibility note; security identifiers stay legacy-only and unchanged. |
| `docs/guides/OPERATIONS_CLI.md` (289) | Stable health `app` channel compatibility value (canonical `Vanthor` or legacy channel). |
| `docs/guides/vanthor-identity.md` (86–88, 148–151, 155, 168) | Canonical compatibility guide defining legacy names as aliases only and listing unchanged identifiers/paths. |
| `docs/guides/VISUAL_QA_REPORT.md` (25, 27) | Dated 2026-12-21 historical QA record (Phase 2 synthetic pass); historical dated records are preserved, not rewritten. Excluded from the visible-name guard for that reason. |
| `docs/guides/V6_ANDROID_WRAPPER.md` (25–26) | Historical CP-115/116 build record; `53B`-era derivatives now explicitly labelled legacy compatibility assets, not current identity. |
| `docs/guides/BRANDING.md` (58, 69, 82, 97) | Explicit legacy brand boundary, stable `brand/shall-53B/` asset paths and legacy asset integrity checks; current Vanthor identity remains canonical. |

## 4. Help source, hashes, templates, review honesty

| Fact | Value |
|---|---|
| Source | `docs/help/shall-help.v1.json` — **unchanged** (624,421 bytes, v1.4.6, updatedAt 2026-12-23) |
| Raw SHA-256 | `0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f` (unchanged) |
| Semantic source hash | `d6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204` (unchanged) |
| Content | 30 articles / 18 critical; 7,018 decoded strings scanned; **0** visible legacy product-name hits; `Vanthor` ×11; `فانثور` ×9 |
| Review status | `sourceStatus: baseline-authored-unreviewed`, `reviewed:false`, `reviewedBy/reviewedAt` absent; `reviewQueue.reviewed:false`; benchmark `reviewed:false`; all 30 articles unreviewed with `verifiedAt:null` and `verifiedBaseline:null` (18/18 critical) |
| Review store (`help-review-state.v1.json`) | Unchanged (SHA-256 `ce055f515e72c442e2c53984bc2cc1454aeba5a56dd668f29be23040adee2beb`); pins raw `0258c2a9…` + semantic `d6a55877…`; **0 events, 0 decisions, 0 comments**; all 30 articles pending; counters `{nextCommentId:1,nextEventSeq:1}` |
| Review prep (`help-review-prep.v1.json`) | Unchanged (SHA-256 `0efab6def1c000d58679fbf88853bacdaf8417b0f86409b94c6fc99fa24ca4c8`); pins the same source hashes; explicitly "NOT a human review and NOT approval" |
| Help-review README | Unchanged (SHA-256 `cb5cb5a8de70a8c022928f9696c36aaf3422071fa34583a590999f985549b8e0`); prose scan clean |
| Templates / bundle | No template or bundle rebuild needed: source bytes unchanged; no generated help template edited |
| Prior copy rebrand | `36c3aed1` — 4 full-name + 22 short-form visible strings, EN+AR; IDs/keys kept (context only, not w880's delta) |

**No human review was fabricated or claimed.** Automation/agents did not pass `--human-attestation` and did not write the review store, prep notes or source review fields. The state/prep/README files are byte-identical to HEAD.

## 5. Verification

Focused commands run in the worktree (Node v24.15.0; offline; local `node_modules` symlink farm only):

```bash
node --test apps/local-runtime/test/vanthor-docs-identity.test.js
node --check apps/local-runtime/test/v10-h07-packaged-help-search.test.js
node --test apps/local-runtime/test/v10-h07-packaged-help-search.test.js   # opt-in skipped on this host
node --test apps/local-runtime/test/vanthor-docs-identity.test.js apps/local-runtime/test/branding.test.js apps/local-runtime/test/*help*.test.js
git diff --check
```

Results are recorded in [`tests-help-and-docs.txt`](../../../reports/evidence/w880-docs-help-rebrand-2026-12-26/tests-help-and-docs.txt) (summary/exit in `tests-summary.txt`). The docs-identity guard is **11/11 pass** including the new Help/review-honesty test; the help-and-docs suite result is quoted in the evidence README. `tests-help-and-docs.txt` is the raw output of the combined run. A separate post-commit check of `v10-r01-real-source-manifest.test.js` returns 5 pass / 1 fail on `real evidence source must match the current checkout` — the expected pin residual recorded in `r01-known-residual.txt` and §6, not a w880 regression.

## 6. Pins / allowlist / reconciliation (Lead or w678 after merge)

- **Help source / review pins:** **no reconciliation needed** — source raw SHA-256 and semantic hash are unchanged from the base HEAD and still match the pins in the review state, prep notes and tests.
- **R01 real-source manifest:** **Lead/w678 refresh required after merge.** `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` re-hashes the current tracked tree against the committed manifest evidence; verified post-commit it reports **5 pass / 1 fail** (`real evidence source must match the current checkout`; fresh fileCount 2596 vs recorded 2595) because this branch changes tracked docs/tests. Evidence must be regenerated/refreshed by the owner after integration; see `r01-known-residual.txt`. w880 did not edit R01/pins/evidence.
- **Branding allowlist:** not edited. New workstream/evidence text intentionally avoids the retired full three-word phrase in its own prose/JSON (the guard's scanned literal is absent), so no new allowlist entry is required for those files. Existing entries whose reason references guides edited here (for example BG-387 `vanthor-identity.md`) carry `reviewCondition: re-review when … this guide is edited`; Lead/w678 should confirm that re-review. Entries for unchanged docs remain accurate.
- **Packaging migration (w879):** the Help-owned packaged-search test path was made manifest-driven. `docs/guides/MACOS_APP.md`, `LOCAL_DEPLOYMENT.md` and `OWNER_QUICK_START.md` still record the pre-migration real installed/backup paths as stable technical identifiers; refresh them after w879's `Vanthor.app` / `Vanthor Dev.app` migration is integrated if the actual install paths change. Stable log/data directories intentionally stay unchanged per w879.
- **Generator notice (`HANDOFF_EXPORT.md`):** the manual-handoff generator still emits the legacy product notice by design until the code owner migrates it; docs keep the verbatim excerpt under an explicit compatibility note. No docs-only rewrite of generated output was made.

## 7. Limits / not claimed

- No full L4 suite, no opt-in live Chromium/packaged-app runs, no external network, no push/PR/merge/fetch/`gh`, no Kiorly, no spend/credentials.
- No claim that packaging/CLI/runtime/UI code surfaces are already migrated; those belong to the other rebrand workstreams.
- No claim of human review, approval or release readiness for Help: source stays `reviewed:false`, 18 critical articles pending, 0 decisions.
