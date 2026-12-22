# V10 H05 / H06 / H07 — help metadata remediation and accuracy corrections (SW-315)

> **Status:** BUILT · FIXTURE_TESTED · **NOT_MERGED** · **RED only for pending independent review (36 critical findings) and the unreviewed benchmark (1)**
> **Branch:** `swarm/v10-h05-help-metadata-remediation` · **Worktree:** `.worktrees/worker-315-help-metadata`
> **Base:** `b645847` (`merge(v10): H05/H06 pure help quality/a11y/localization/RTL auditor — 17 tests, honest baseline 100 findings/18 critical from w306 (unwired)`)
> **Task:** SW-315 / H05 / H06 / H07 (+ w309 accuracy remediation F-001..F-008) · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0

## 0. What this slice is

Remediation of the **non-review** gaps found by the unordered help-quality audit against the real
source at this base, plus the content-accuracy findings from the independent w309 static audit
(F-001..F-008). It edits **only** `docs/help/shall-help.v1.json` and two new regression tests in
`packages/shall-product/test/helpQuality.test.js`. No `helpQuality.js`, `helpCenter.js`,
`contextualHelp.js`, `helpUiController.js`, UI, runtime, coverage gate or benchmark code was changed.

**Do not read this as independent review or release readiness.** Every critical article still has
`verifiedAt: null`, `verifiedBaseline: null`; `reviewQueue.status` is `pending-independent-review`;
`benchmark.reviewed` is `false` with `reviewedBy`/`reviewedAt` null. The audit still fails closed with
36 critical findings and one benchmark finding.

## 1. Scope files (exactly four)

| File | Change |
|---|---|
| `docs/help/shall-help.v1.json` | MODIFIED — metadata remediation + accuracy fixes + safe synthetic examples + bidi isolation; `version` 1.1.0 → 1.2.0 |
| `packages/shall-product/test/helpQuality.test.js` | MODIFIED — two added tests lock the remediated baseline and the accuracy fixes. Existing 17 tests unchanged (no negative test weakened). |
| `docs/implementation/workstreams/v10-h05-help-metadata.md` | NEW — this handoff. |
| `reports/evidence/v10-h05-help-metadata-2026-12-23.json` | NEW — before/after audit counts, hashes, metadata counts, test results, limits |

No source JS, route, UI, coverage gate, schema, migration or manifest was edited. No merge, push or
main-branch change. `contextualHelp.js` and the w311 worktree were read only to reuse the current
H04 `helpId` → article/anchor contract for `interactiveEntries`; they were not edited.

## 2. Honest before/after audit (real source, `now = 2026-12-23T00:00:00Z`)

The w306 handoff recorded **100 findings / 18 critical** on the then-current **12-article / 154-query**
source. This worktree's base already contains w300's coverage expansion (**23 articles, 18 critical,
262 queries**), so the real "before" on this branch is **181 findings / 36 critical**, not 100/18.

| | Before | After |
|---|---:|---:|
| findings | **181** | **37** |
| criticalFailures | **36** | **36** |
| `missing-locale-direction` | 2 | 0 |
| `bidi-identifier-not-isolated` | 118 | 0 |
| `missing-example` | 23 | 0 |
| `missing-help-capability` | 1 | 0 |
| `missing-critical-verification` | 18 | 18 |
| `critical-review-missing` | 18 | 18 |
| `benchmark-unreviewed` | 1 | 1 |
| articles fully localized | 23/23 | 23/23 |
| articles with independent review | 0/18 critical | 0/18 critical |
| source interactiveEntries | 0 | 45 |
| benchmark top-1 / top-3 | 1 / 1 | 1 / 1 |
| benchmark critical first-hit | 30/30 | 30/30 |
| benchmark reviewed | false | false |

By dimension after: **review 36, benchmark 1** (rtl, content, capability and accessibility findings are
zero). `auditHelpQuality(HELP_SOURCE, { now }).ok === false` and it must stay false until an independent
named review is recorded.

`checkHelpCoverage(HELP_SOURCE, { now })` remains **ok:false with 18 failures**, all
`missing-critical-verification`. `helpForError` now resolves all seven previously-unmapped codes.
The 262-query unfiltered benchmark still returns top-1/top-3 1.0 with 30/30 critical queries first.

## 3. Metadata added to `docs/help/shall-help.v1.json`

- **Locale directions** — top-level `localeDirections: { "en": "ltr", "ar": "rtl" }` (explicit per locale).
- **Help capability** — top-level `helpCapability` with `readOnly: true`, `noAction: true`,
  `invokesDescribedAction: false`, `submitsPrompts: false`, `writes: false`, `mutates: false`,
  `network: false`, a scope statement and a plain note. Every one of the 23 articles also carries
  `helpCapability: { readOnly: true, noAction: true }`; every one of the 45 `interactiveEntries`
  also carries `readOnly: true, noAction: true`. These are source declarations, not observed DOM facts.
- **Safe synthetic examples** — 46 new example objects: one `en` and one `ar` per article
  (23 × 2), each `synthetic: true`, each following a symptom → steps → expected result shape with
  invented demo objects only. All are scanned by the audit sanitizer and Arabic examples have their
  technical identifiers isolated.
- **Interactive entries** — 45 entries (one per current H04 contextual `helpId`) with:
  `id`, `helpId`, `contentId`, `kind`, resolved existing `articleId` + `anchor`, localized
  `accessibleName.en` / `.ar`, `keyboardTrigger: ["Enter","Space"]`, `escapeCloses: true`,
  `focusReturn: true`, `reducedMotion: "honor"`, `hoverOnly: false`, `readOnly: true`, `noAction: true`.
  The article/anchor mapping was validated against the real `shall-help.v1.json` anchors; every
  entry resolves. It mirrors the w311 contextual-help anchor fix (read-only reference; no w311 file
  was edited here). A global Help Center launcher was **not** invented because no article target for
  it exists in the source.
- **Bidi isolation** — 153 technical-identifier occurrences in Arabic localized strings/examples are
  wrapped in paired Unicode LRI (`U+2066`) … PDI (`U+2069`); no deprecated override/embedding control
  was introduced (count 0). Latin identifiers remain byte-identical inside the isolates so preserved-ID
  checks stay green and search tokenization/ranking is unchanged (benchmark 1/1/30/30 after).
- **Review queue** — kept `status: "pending-independent-review"`, `reviewed: false`; added
  `pendingArticles` (23), `pendingCriticalArticles` (all 18 critical, including the 9 baseline ones),
  `pendingCounts` and an honest note. `submittedArticles`/`submittedCriticalArticles` (the w300 batch)
  are unchanged. **No `verifiedAt`, `verifiedBaseline`, `review` or `reviewed` was set.**
- **Benchmark** — untouched: `reviewed: false`, `reviewedBy: null`, `reviewedAt: null`, 262 queries.
  No independent-benchmark review is claimed.

## 4. Accuracy remediation (w309 static audit, same owned JSON file)

All changes are in both `en` and `ar` where the finding covers both.

| ID | Severity | Fix |
|---|---|---|
| **F-001** | critical | `automations-and-schedules` `schedules` + `recovery` now say the w232 `ScheduleExecutor` **exists but is opt-in and default OFF** (`SHALL_SCHEDULE_EXECUTOR=1`), ticks from the existing schedule timer, consumes only queued safe (`requires_approval=0`) runs of an active/non-deleted/non-expired schedule, materializes them as ordinary prompts, leaves `external_write` queued for explicit owner approval, and has **no UI toggle**. The `recurring-schedules-executor` flag changed `unavailable` → `experimental` with `env: "SHALL_SCHEDULE_EXECUTOR"`; its label no longer promises a webhook. `inventory.actions[schedules.create].note` no longer says no executor exists and keeps "no webhook field". Example updated to match. |
| **F-002** | high | `errors-troubleshooting` `how`, `no-results` (and its heading), `plugin-permissions-oauth` `revoke`, `models-privacy-budget` `privacy` no longer tell owners to use a Help search UI that is not wired. They state the pure offline search core exists but is **not wired into this build** and point to reading the bundled source directly. No result triggers no external search/model call. |
| **F-003** | high | `backup-restore` `restore` + `limits` (and heading) now document the staged restore's separate **`Apply to live profile…`** commit (two confirmations), allow-listed profile files only, refuses virtual snapshot entries, **never overwrites the live SQLite database**, and keeps the isolated-profile recommendation for DB restore/strongest safety. Removed "never over live data" and "not an in-place restore"; kept the honest manifest/per-file limits and no production restore claim. |
| **F-004** | medium | Added the 7 missing `help.errorCodes` rows with article/anchor + en/ar summaries: `goals/approval-required`, `goals/checkpoint-unmet`, `goals/incomplete`, `goals/no-criteria`, `goals/predecessor-incomplete` → `goal-create-verify#complete`; `models/not-found` → `model-discovery#recovery`; `workspace/invalid-input` → `workspace-create#guards`. Added each to its article's `errorCodes` array. Count 53 → 60; all 60 resolve via `helpForError`. |
| **F-005** | medium | Seven API-only inventory actions now carry `apiOnly: true` plus an explicit API-only `note` and de-buttonized labels: `knowledge.create`, `knowledge.verify`, `plugin.update`, `workspace.create`, `workspace.delete`, `goal.verify`, `automation.create`. `automation.create` is now "Schedule prompt for later (API)" → `POST /api/v1/prompts` with `scheduledFor`; the "New automation" button label is gone. `availability` remains `available` for the capability (the separate `apiOnly` field records the UI/API distinction). |
| **F-007** | medium | `full-admin-access` `revoke` now says the all-grants path is API-only `POST /api/v1/permissions/revoke-all` (owner-only) and there is no client revoke-all button; the UI paths are the Settings Permissions card `Revoke access` and the composer. |
| **F-008** | low | Label drift corrected: `V7 Data and Memory` → **V7 Data & Memory** (4 occurrences), `Mission title` → **Mission**, `Baseline/current/target` → **Baseline / Current state / Target state**, `Skip next` → **Skip next…**, `Cancellation requested — check the row again` → **Cancellation requested.**, and `Settings, trusted devices` → **Remote Control → Trusted devices** (plus `Settings → Remote Control` / `Revoke device…`). |

**Not addressed in this slice** (not in the Lead's F-001..F-008 fix list): **F-006** (inventory screen
coverage is relative to the curated 27-row inventory; 22 VIEW_META views unmapped; get backup label
destination), **F-009** (document the V7 remote-control pairing-challenge subsystem and scope the
legacy "no rate limiter" sentence), **F-010** (uncovered workflow warnings). They stay open for the
Lead. The v3-client copy was explicitly left to another worker.

## 5. Tests (commands from this worktree)

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/helpQuality.test.js` | **19 tests, 19 pass, 0 fail** (17 original + 2 added) |
| `node --test packages/shall-product/test/helpCenter.test.js` | **19 tests, 19 pass, 0 fail** |
| `node --test packages/shall-product/test/*.test.js` | **1030 tests, 1030 pass, 0 fail** |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **3017 tests, 2969 pass, 0 fail, 48 skipped** (exit 0; skips are pre-existing opt-in/uninitialized tests) |
| `node scripts/secret-scan.mjs` | **passed: 1482 tracked text files, 0 findings** |

The two added `helpQuality` tests are:
- `remediation: shipped metadata closes non-review findings while critical review stays pending` —
  locks the after-report (37 findings / 36 critical; only the 3 review/benchmark codes), 23/18/23
  article counts, 45 interactive entries, per-article capability/examples, null verification,
  pending review queue and unreviewed benchmark.
- `accuracy remediation: shipped claims match the opt-in executor, live-file restore, help UI state
  and code map` — locks F-001/F-003/F-002/F-004/F-005 facts against the shipped source.

Existing negative mutation tests (unsafe examples, missing a11y metadata, self-review, broken links,
benchmark critical miss, etc.) were not modified or weakened.

## 6. Limits, evidence labels, next steps

- **BUILT / FIXTURE_TESTED / NOT_MERGED.** No merge, push, packaged build, clean-install or release
  readiness claim. Do not mark H05/H06/H07 complete or claim a GO verdict.
- **Metadata is a source declaration**, not rendered evidence: no DOM/browser/screen-reader/RTL visual
  proof, no measured zoom/light-dark/narrow-touch checks, and no independent review. `interactiveEntries`
  drive nothing by themselves; they are inert data.
- **No independent review:** 18 critical articles stay `verifiedAt: null`; `verifiedAt`/`verifiedBaseline`
  and independent review remain blocking. `benchmark.reviewed=false`, `reviewedBy=null`.
- **Bidi isolation is a heuristic check** (LRI/PDI around Latin identifiers in ar localized strings),
  not a Unicode bidi-conformance engine or a visual RTL proof. Identifier preservation and search
  ranking were re-run and stayed green.
- **Accuracy fixes are static-source claims** based on the w309 evidence, not a new runtime/UI E2E.
  The Lead's other-worker v3-client copy fix is still required; w309's audit test/evidence pin the
  old source hash and old diagnostic expectations and must be refreshed by its owner when integrating.
- **w311 dependency:** `interactiveEntries` mirrors w311's in-progress contextual-help anchor mapping
  read-only; after integration, re-run the quality audit and confirm the same 45 helpIds still exist.
- **Next:** have w311's anchor fix and the v3-client copy land; obtain named independent review and a
  reviewed benchmark (never self-certify); re-run the full audit/coverage and refresh the evidence
  hash; address the open F-006/F-009/F-010 accuracy/coverage items separately.
