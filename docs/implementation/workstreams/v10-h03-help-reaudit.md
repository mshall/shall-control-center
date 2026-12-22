# V10 H03 / H05 / H07 — independent help content-accuracy re-audit (SW-321)

> **Status:** PASS (no open critical/high documentation-accuracy defects) · **BUILT / FIXTURE_TESTED / NOT_MERGED** · independent review still pending (18 critical articles) · benchmark still unreviewed
> **Branch:** `swarm/v10-h03-help-reaudit` · **Worktree:** `.worktrees/worker-321-help-reaudit`
> **Base:** `ee102f632ac1cb74d892ca4beed21ad5937a06b7` (`merge(v10): help metadata/accuracy remediation …; critical independent review still pending from w315`)
> **Task:** SW-321 / H03 / H05 / H07 · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
> **Audited source:** `docs/help/shall-help.v1.json` v1.2.0, sha256 `9445b0b4f1947d8321d7e1945afa9c69970f8fcb840393a6e45cdac613b0a27a`

## 0. What this slice is

An independent, read-only **re-audit** of the remediated bilingual help source. It checks the
SW-315 remediation claims (the w309 F-001..F-008 accuracy fixes) against the help source and the
real shipped source, scans all 23 articles / 218 localized sections again, re-runs the help-grade,
coverage and 262-query benchmark, and records what is still open. It edits **no source, docs, help
JSON or existing test** and certifies **no independent review**.

**Scope (new files only, exactly three):**

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h03-help-reaudit.test.js` | NEW — 20 default-run `node:test` checks (static, no browser/server/network/writes) |
| `docs/implementation/workstreams/v10-h03-help-reaudit.md` | NEW — this handoff |
| `reports/evidence/v10-h03-help-reaudit-2026-12-23.json` | NEW — machine-readable verdict, findings, benchmark, coverage, scan and test results |

Read-only inputs: w309 audit doc + evidence (branch `swarm/v10-h03-h07-help-accuracy-audit`,
`d2b6f4b`, not merged into this base); w315 remediation handoff/evidence (merged in `ee102f6`);
`docs/help/shall-help.v1.json` v1.2.0; `packages/shall-product/src/helpCenter.js`,
`helpQuality.js`, `schedules.js`; `apps/local-runtime/src/v3-client.js`, `v3-shell.js`, `app.js`,
`scheduleExecutor.js`, `v7ContextBackup.js`. The w311/w317 worktrees were inspected read-only for
status only and not edited or copied.

## 1. Verdict

**PASS re-audit at `ee102f6`.** Every critical/high item from w309 (F-001, F-002, F-003) is
accurately fixed in the help source (en + ar), and the medium/low items F-004, F-005, F-007, F-008
are also fixed. No new critical/high documentation-accuracy defect was found.

- **Resolved (7):** F-001 (critical), F-002 (high), F-003 (high), F-004 (medium), F-005 (medium),
  F-007 (medium), F-008 (low).
- **Still open (3, recorded, not silently closed):** F-006 (medium), F-009 (low), F-010 (warning).
- **New low observations (2):** R-001 internal workstream token `w232` in reader-facing schedules
  text; R-002 the disabled flag label "In-place restore and rollback" is narrower than the new
  live-profile apply wording. Neither is a critical/high accuracy defect.
- **Not fixed here / separately pending:** stale **UI copy** in `v3-client.js` (w317's slice) — see
  §5. Counted separately from help-docs accuracy.

This is **not** independent review: all 18 critical articles remain `verifiedAt: null`,
`verifiedBaseline: null`, `reviewQueue.status: pending-independent-review`, the quality audit stays
RED with 36 gate failures, and the benchmark stays unreviewed.

## 2. What the test verifies (20 tests, all pass)

### Corpus / parity / scan

| Check | Result |
|---|---|
| Corpus | v1.2.0, 23 articles, 18 criticalSafety, **109 en + 109 ar = 218 sections**, 60 errorCodes, 20 flags, 27 screens, 80 actions, 45 interactiveEntries, 46 examples, 262 queries |
| Exact en/ar parity | 23/23 locale sets, titles, heading arrays, anchors, identical section id order and count; no duplicate id/anchor; Arabic title present |
| Untranslated scan | every Arabic section has ≥20 Arabic chars and is not identical to English; non-Arabic headings equal the English UI label; 23 ar examples have Arabic; all error summaries/flags/categories/statuses/inventory labels/interactive accessible names are Arabic |
| Secrets / real data | 12 secret rules + 6 restricted terms (Kiorly, patient, Clinic, Ahmed, Aesthetics, iCloud) → **0** hits across the full JSON text; only loopback IP is `127.0.0.1`; per-section scan of all 218 sections also 0 |
| Placeholders | TODO/TBD/FIXME/lorem ipsum/placeholder/coming soon/TBA/N/A/U+FFFD → **0** across all 218 sections |
| Availability spot checks | Steer still absent from local-runtime source and labelled unavailable (article + flag + inventory); no Agent Studio / V9 / Widget / WhatsApp / Add Device / device enrollment / Night Shift / Auto Team claim; 14/14 help API paths exist in runtime source; schedules service has no `webhook` field |

### w309 fixes re-checked against the actual source

| ID | Check | Result |
|---|---|---|
| **F-001** | en+ar `schedules`/`recovery`: opt-in, default OFF, `SHALL_SCHEDULE_EXECUTOR=1`, existing schedule timer, `requires_approval=0` / safe queued runs, `external_write` stays queued pending explicit approval, no UI toggle; old "no schedule executor" wording gone. Flag `recurring-schedules-executor` is `experimental` + env `SHALL_SCHEDULE_EXECUTOR`; inventory `schedules.create` is `experimental` with the corrected note + "no webhook field". Runtime: app imports/constructs `ScheduleExecutor`, calls `scheduleExecutor.tick()` only under `autoRunSchedules`, default is `SHALL_SCHEDULE_EXECUTOR === '1'`; executor SQL restrict `queued`, `requires_approval=0`, `action_safety=safe`, active/non-deleted/non-expired and keeps `external_write`/approval runs queued. | **PASS** |
| **F-002** | local-runtime source imports no `helpCenter` / `helpUiController` / `contextualHelp`; `errors-troubleshooting` how/no-results and `models-privacy-budget` privacy say the search core is **not wired into this build** (en+ar); old affirmative "paste it into Help search"/locale-filter wording absent; `help.search-error` remains `experimental` ("Help Center UI wiring pending"). | **PASS** |
| **F-003** | `backup-restore` en+ar `restore` + `limits`: `Apply to live profile…`, two confirmations, allow-listed profile files, virtual snapshot entries refused, live SQLite database never overwritten, isolated-profile recommendation kept; old "never over live data"/"not an in-place restore" wording gone. Source: `v7ContextBackup.js` target `live`, `v7/backup/virtual-file-not-live`, `v7/backup/live-database-refused`, `livePathForLogical` allow-list; client live-apply handler has two confirmations. | **PASS** |
| **F-004** | 7 previously unmapped codes now have rows (53 → 60) and `helpForError(index, code, 'en'|'ar')` resolves each with the expected article/anchor: `goals/approval-required`, `goals/checkpoint-unmet`, `goals/incomplete`, `goals/no-criteria`, `goals/predecessor-incomplete` → `goal-create-verify#complete`; `models/not-found` → `model-discovery#recovery`; `workspace/invalid-input` → `workspace-create#guards`. All 60 codes resolve and exist in runtime source; code-like prose token scan over 218 sections → 0 unmapped. | **PASS** |
| **F-005** | exactly the 7 actions (`knowledge.create`, `knowledge.verify`, `plugin.update`, `workspace.create`, `workspace.delete`, `goal.verify`, `automation.create`) have `apiOnly: true`, API-scoped `(API)` labels and API-only notes with `/api/v1/` routes; `automation.create` = "Schedule prompt for later (API)" with `POST /api/v1/prompts` + `scheduledFor` and "no New automation button"; the 5 help-called-absent button labels are still not client button text. | **PASS** |
| **F-007** | `full-admin-access` en+ar `revoke` says the all-grants path is API-only `POST /api/v1/permissions/revoke-all` (owner-only), no revoke-all button in the client; UI paths stay Settings Permissions card + composer; app route exists. | **PASS** |
| **F-008** | old drift strings gone (V7 Data and Memory, Mission title, Baseline/current/target, Skip next without ellipsis, "Cancellation requested — check the row again", "Settings, trusted devices"); corrected labels exist in the decoded client source and help: V7 Data & Memory, Baseline / Current state / Target state, Skip next…, Cancellation requested., Remote Control → Trusted devices, Revoke device…, Apply to live profile…. | **PASS** |

### Pending review, coverage and benchmark

| Check | Result |
|---|---|
| No self-certification | `reviewed=false`, `sourceStatus=baseline-authored-unreviewed`; all 23 articles `verifiedAt=null` / `verifiedBaseline=null`; `reviewQueue.status=pending-independent-review`, `reviewed=false`, pending 23 / critical 18; benchmark `reviewed=false`, `reviewedBy=null`, `reviewedAt=null`, `status=provisional-fixture-benchmark` |
| Coverage gate (`checkHelpCoverage`, now=2026-12-23T00:00:00Z) | `ok:false`, **18 failures, all `missing-critical-verification`**; screens **27/27** mapped, actions **80/80** mapped, articles 23/23 fully localized, errorCodes 60, flags 20. The 27/80 numbers are relative to the curated inventory — see F-006. |
| Quality audit (`auditHelpQuality`) | after = **37 findings / 36 critical gate failures**, only `missing-critical-verification` 18 + `critical-review-missing` 18 + `benchmark-unreviewed` 1; review 36, benchmark 1; content/rtl/accessibility/capability findings 0; `ok:false` |
| 262-query benchmark (re-run through actual `helpCenter.searchHelp`) | **262/262 top-1, 262/262 top-3**, **30/30 critical top-1**; en 130/130, ar 132/132; `benchmarkHelp` agrees and reports `misses:0`, `reviewed:false`, reviewer null |

### Remaining / new findings (recorded, non-blocking)

| ID | Severity | Status | Summary |
|---|---|---|---|
| **F-006** | medium | **open** | 27/27 screen coverage is relative to a curated 27-row inventory. VIEW_META declares 47 views; **22 still unmapped** after `code-files→files` and `game-*→game` (code-changes, code-tests, intelligence, reality, autopilot, handoffs, specs, graph, challenger, templates, modelevolution, variants, synthetic, outcomes, market, design, previews, compute, commercial, objectives, verify, traceability). `backup-recovery` still has the non-shipped label "Backup & recovery"; `app-launch` is a docs screen. Not addressed by w315. |
| **F-009** | low | **open** | `remote-device-loss` pairing/limits still describe only the legacy 8-character / 15-minute flow and say "no … rate limiter yet"; the V7 Settings → Remote Control pairing-challenge subsystem (`/api/v1/remote-control/pairings`, 5-min default TTL, claim/command rate limits) exists and is undocumented; the rate-limiter sentence is unscoped. Not addressed by w315. |
| **F-010** | warning | **open** | H03 coverage gaps remain for Agent Studio, V9 device enrollment / Add Device, Widgets, WhatsApp, Night Shift, Auto Team / routing-team UI, install/update/migration/identity flows and the remaining F-006 views. These are absent from help (never claimed working), so gaps not content errors. |
| **R-001** | low | new/open | Reader-facing `automations-and-schedules` text says "A schedule executor exists (w232)" in en and ar — internal workstream token in help copy. Accuracy-neutral. |
| **R-002** | low | new/open | The disabled flag label "In-place restore and rollback" (`backup-restore-in-place`) is narrower than the new live-profile apply wording; article limits explain the true boundary. Wording ambiguity, not a false availability claim. |

## 3. UI copy pending — reported separately, NOT a help-docs accuracy defect

`apps/local-runtime/src/v3-client.js` at `ee102f6` still carries the stale schedule-executor copy
that w309 flagged: "does not execute schedule runs in this slice" (**line 17359**), "no executor
here; a queued run stays queued" (**17439**), and "This API has no executor … nothing here
dispatches a prompt" (**17449**). This is **UI copy**, not the help source, and is owned by the
parallel **w317** slice (`swarm/v10-h03-ui-copy-accuracy`, worktree `.worktrees/worker-317-ui-copy`).
At audit time w317's fixes were uncommitted in its own worktree and not in this base; they were
**not edited or copied here**. No "Help search" UI copy claim was found in v3-client at this base.
**Re-run this re-audit after w317 lands** and refresh `uiCopyPending` in the evidence report.
The evidence records this as `status: pending`, `countedAsDocsAccuracyDefect: false`.

## 4. Reproduction and results

```bash
node --test apps/local-runtime/test/v10-h03-help-reaudit.test.js
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
node scripts/secret-scan.mjs
```

| Command | Result |
|---|---|
| `v10-h03-help-reaudit.test.js` | **20 tests, 20 pass, 0 fail, 0 skipped** (Node v24.15.0, ~6 s) |
| full suite `apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **3096 tests, 3047 pass, 0 fail, 49 skipped, 0 cancelled** (exit 0; includes the new 20-test re-audit; skips are pre-existing opt-in/uninitialized tests) |
| `node scripts/secret-scan.mjs` | **passed: 1496 tracked text files, 0 findings** (current tree only; includes the three new files) |

Test commands were run from this worktree. No browser/server/network was started.

## 5. Limits and next steps

- Static source read only: no browser/UI crawl, no live provider/OAuth/Ollama/remote-device/network
  test, no packaged or signed-app proof.
- **NOT independent review.** 18 critical articles stay `verifiedAt=null`; a named independent
  review and reviewed benchmark remain blocking. The audit flips no review flag and claims no GO
  verdict.
- Coverage **27/27 screens and 80/80 actions are inventory-relative** (F-006: 22 VIEW_META views
  unmapped). Do not treat them as exhaustive H03 coverage.
- 262/262 benchmark is the fixture query set via in-process `helpCenter.searchHelp`; provisional and
  unreviewed, not a packaged latency or independent-review claim.
- Secret/placeholder/real-data/untranslated/availability checks are deterministic
  lexical/structural heuristics over the 218 sections and full JSON text, not a semantic proof of
  every claim. Independent human-style reading remains required.
- w309's audit test/evidence pin their old source and are **not merged** into this base; if merged,
  its old expectations (53 error codes, old F-001/F-003 claims, 13 API paths, 7-unmapped-code scan)
  need the owner to refresh them. This re-audit replaces none of the w300/w315 regression tests.
- F-006/F-009/F-010 + R-001/R-002 remain recorded in the evidence JSON at their severities; they
  are not silently closed.
- **Next:** let w317 UI copy land; obtain the named independent review + reviewed benchmark (never
  self-certify); address F-006/F-009/F-010 separately; refresh hashes/evidence after any help change.
