# V10 H03 / H07 / H08 — bilingual help coverage backfill: 14 screens, 13 actions, 12 more high-risk controls

> **Status:** BUILT · FIXTURE_TESTED · PARTIAL · NOT_MERGED (worktree branch only) · **Scope:** `docs/help/shall-help.v1.json`, test count fixtures, this handoff, new evidence JSON · **Impact:** Medium (help content + coverage expectations; no runtime route, UI, packaging or `app.js`/`v3-client.js` change)
>
> **Branch:** `swarm/v10-help-coverage` · **Worktree:** `.worktrees/worker-300-help-coverage` · **Base:** `f1324b8` (`f1324b868412dd4e8c87c63248d082b996002c5e`)
> **Timeline:** tree `tree-5b69afa374319480` · tasks `SW-300` / `H03`, `H07`, `H08`
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w300-help-coverage`

**Read for this slice:** the authoritative `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 (H01–H08 / R01–R08), `docs/implementation/workstreams/v10-help-core.md` (w292 handoff), `docs/help/shall-help.v1.json`, `packages/shall-product/src/helpCenter.js` and its test. The private 55-line V10 steer brief is not present in this worktree; per the lead's instruction this slice proceeds against §16 + the w292 handoff and does not copy any private brief into the repository. Static source reads were at `f1324b8`; no live UI crawl, no external service, no workspace/private content indexed, no Kiorly access.

---

## 1. Files changed (exactly four in scope)

| File | Change |
|---|---|
| `docs/help/shall-help.v1.json` | MODIFIED — source 1.0.0 → 1.1.0; +11 bilingual articles; +12 H03 high-risk inventory actions; +16 real error codes; +9 flags; +18 synonym groups; benchmark 154 → 262 queries; review queue; baseline `f1324b8`. |
| `packages/shall-product/test/helpCenter.test.js` | MODIFIED only for stale count fixtures: article ID set/count, coverage summary counts, critical-verification counts. Negative failure-class tests are unchanged and still assert every class. No test removed, skipped or weakened. |
| `docs/implementation/workstreams/v10-help-coverage.md` | NEW — this handoff. |
| `reports/evidence/v10-help-coverage-2026-12-23.json` | NEW — before/after coverage, benchmark, tests, scan and review state. |

No changes to `apps/local-runtime/src/app.js`, `v3-client.js`, `v3-shell.js`, `helpCenter.js`, routes, migrations, package manifests or other worker files. `node_modules` was copied into this worktree only for the full suite (git-ignored, not committed). The full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as w292 also observed; it was reverted with `git checkout --` and is not part of this diff. No merge, push or main-checkout edit.

---

## 2. Coverage before → after (deterministic gate at `now=2026-12-23T00:00:00Z`)

| Metric | w292 baseline | This slice |
|---|---|---|
| Articles (all fully localized en+ar) | 12 | **23** (+11) |
| CriticalSafety articles | 9 | **18** (+9) |
| Localized sections | 52 en + 52 ar | **109 en + 109 ar** |
| Screens mapped / total | 13 / 27 | **27 / 27** |
| Actions mapped / total | 55 / 68 | **80 / 80** (68 original + 12 H03 additions) |
| `missing-help-mapping` failures | 27 | **0** |
| `missing-critical-verification` failures | 9 | **18** |
| Coverage `ok` | false | **false** (honest: critical review is still pending) |
| Error codes / flags | 37 / 11 | **53 / 20** |
| Benchmark queries | 154 (76 en / 78 ar; 12 critical) | **262 (130 en / 132 ar; 30 critical)** |

The gate is still red **only** for the 18 critical articles with no independent verification date. This is deliberate: `verifiedAt` and `verifiedBaseline` stay `null` for every critical article, `source.reviewed=false`, `source.reviewQueue.status="pending-independent-review"`, and `benchmark.reviewed=false`. No self-certification.

### 2.1 The 14 screens that were RED are now mapped

| Screen | Article |
|---|---|
| `home`, `chat` | `home-and-chat` |
| `code`, `game`, `files` | `code-game-files` |
| `knowledge`, `memory` | `knowledge-and-memory` |
| `backlog`, `progress`, `actions` | `backlog-progress-actions` |
| `missions` | `missions-lifecycle` |
| `agents`, `artifacts` | `agents-and-artifacts` |
| `automations` | `automations-and-schedules` |

### 2.2 The 13 actions that were RED are now mapped

`chat.send`, `chat.attach`, `chat.cancel`, `goal.create`, `goal.verify`, `knowledge.create`, `plugin.update`, `automation.create`, `memory.approve`, `artifact.share`, `workspace.create`, `model.discover`, `mission.create`.

### 2.3 Additional H03 high-risk controls added to the inventory (12)

`game.new-project`, `artifact.create`, `artifact.restore`, `memory.create`, `memory.reject`, `memory.delete`, `knowledge.verify`, `mission.authorize`, `mission.stop`, `plugin.rollback`, `schedules.create`, `share.revoke`.

All are documentation references (inventory entries still carry no handler/url/route/command fields). Sources: static read at `f1324b8` of `v3-client.js` (VIEW_META labels, forms, handlers), `v3-shell.js` (composer), `app.js` route names and the plugin/knowledge/workspace services. No App/UI/route behavior was changed.

---

## 3. What the source now says: verification and honesty notes

The new articles use exact IDs, API paths, UI labels and real error codes; they also record where the shipped v3 UI has **no** control so the help does not invent one:

- **Knowledge create/verify is API-only in this build.** The Knowledge view is a read-only list with no Add/Edit/Verify button; `POST /api/v1/knowledge` and `/api/v1/knowledge/:id/verify` are the runtime paths. V7 Data & Memory is a separate context-entry store, not this knowledge list.
- **Goal criterion verify (API) vs prompt-criterion Verify… (Progress UI).** Goal detail and Progress & proof show Verified/Unverified/Rejected and the proof trail but expose no evidence-entry/criterion-verify button. The visible `Verify…` button in Progress belongs to prompt acceptance criteria. `goal.verify` is documented as the guarded Goal verification path without self-certification.
- **Plugin update is API-only.** The Installed tab has Enable/Disable/Suspend, Configure, Rollback… and Remove, but no Update button. `POST /api/v1/plugins/:id/update` is documented; permission changes disable the plugin and require explicit re-review; rollback does not re-enable and can restore older permissions, so review before enabling.
- **Automations.** The Automations view is a read-only list of scheduled prompts (no New automation button). The composer scheduling row exists in `v3-shell.js` but is `hidden` at `f1324b8` with no visible control found; one-time scheduling is documented through `POST /api/v1/prompts` with `scheduledFor` (the durable scheduler refuses to claim before `scheduled_for`). Recurring rules live in **Settings → Schedules** (`/api/v1/schedules`), owner-only, with preview/pause/resume/skip/soft-delete/history; the runtime has **no schedule executor and no webhook** in this slice, so a queued run stays queued. This is recorded as `unavailable`/`experimental`, not as a working recurring automation.
- **Workspace create is API-only.** No Create workspace control in the v3 client; `POST /api/v1/workspaces` requires an owned `organizationId` and a unique 1–120-char name, creates non-default workspace, and returns real guard codes. It is separate from archive/delete/default-protected.
- **Artifact sharing** is reached through Settings → Sharing & access: exact account id, artifact resource id, allowed actions read/write/delete/share/export, optional future expiry. No public link, share token, wildcard or email invite; revocation is explicit with a reason and audit; `Shared with me` is read-only.
- **Model discovery** is the owner-only Settings → Models card (`Auto-detect installed models`), plus enable/disable switches and the curated marketplace. Offline/unavailable Ollama fails closed; discovery never re-enables a disabled model; model does not grant network/privacy/budget changes.
- **Memory** approval applies only in declared scope; reject/delete need explicit choices; delete is soft and keeps versions; import is dry-run preview + explicit confirm and never overwrites; lexical retrieval is not semantic search.
- **Chat send/attach/cancel** carries the real limits (25 MiB per file, attachments not queued offline, 202 cancelling not confirmed); Home is read-only briefing.
- **Code / Game Studio / Files** say exactly what is not claimed: GDD project record is not a playable build; engine detection is filesystem inspection only; Files is repository/worktree metadata with no full file browser.
- **Missions** record lifecycle/replanning and a state-only, $0-bounded execution ledger; no autonomous agent/tool/provider/payment/destructive action is run from it.

The above is the H03 "every shipped workflow / honest availability" backfill for the v3 surface that w292's inventory left RED. It does **not** claim exhaustive H03 coverage; see §6.

---

## 4. Review state and remaining blockers

- All 11 new articles: `sourceStatus: "baseline-authored-unreviewed"`, `verifiedAt: null`, `verifiedBaseline: null`, `reviewStatus: "pending-independent-review"`.
- `source.reviewQueue.submittedArticles` lists the 11; `submittedCriticalArticles` lists the 9 new critical ones:
  `home-and-chat`, `knowledge-and-memory`, `backlog-progress-actions`, `missions-lifecycle`, `agents-and-artifacts`, `automations-and-schedules`, `plugin-update-rollback`, `model-discovery`, `goal-create-verify`.
- Combined critical pending = **18**: the 9 from w292 (`emergency-stop`, `queue-actions`, `goals-pause-resume-delete`, `full-admin-access`, `models-privacy-budget`, `plugin-permissions-oauth`, `workspace-deletion`, `backup-restore`, `remote-device-loss`) + the 9 new.
- **Remaining gate blockers: 18 `missing-critical-verification`; 0 mapping, anchor, locale, status-label or inventory failures.** No `verifiedAt` was set and no `reviewed` flag was flipped. An independent reviewer must read each critical article against the shipped behavior and record a real date/baseline; the fixture test `makeCoveredSource()` proves the gate goes green only after that.

---

## 5. Verification (recorded 2026-12-23, this worktree, Node v24.15.0, Apple M5 Pro arm64, macOS 27.0.0, 18 cores, 64 GiB)

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/helpCenter.test.js` | **19 tests, 19 pass, 0 fail, 0 skipped** |
| `node --test packages/shall-product/test/*.test.js` | **842 tests, 842 pass, 0 fail, 0 skipped** |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **2796 tests, 2749 pass, 0 fail, 47 skipped** (w292 recorded 2795 at base `706e94a`; the 47 are pre-existing opt-in/uninitialized skips; no test file was added by this slice) |
| `node scripts/secret-scan.mjs` | **passed: 1434 tracked text files, 0 findings** (current tree only) |
| Benchmark (10 iterations, in-process warm index) | **262/262 top-1, 262/262 top-3, 30/30 critical top-1, 0 misses**; en 130/130, ar 132/132; reviewed=false |
| Warm latency (2620 samples) | p50 **7.9085 ms** · p95 **18.5943 ms** · min 0.4865 ms · max 130.3432 ms (still < 200 ms warm target; **not** packaged/cold-start proof) |
| Coverage gate at `2026-12-23T00:00:00Z` | `ok=false`; 23 articles, 18 critical, 27/27 screens, 80/80 actions, 53 error codes, 20 flags, 18 failures all `missing-critical-verification` |

Test-count edits in `helpCenter.test.js` only:
- required article ID set + `SOURCE.articles.length` 12 → 23;
- baseline coverage summary (articles 12→23, critical 9→18, screens 13/27→27/27, actions 55/68→80/80, failures 36→18, `byCode` now only `missing-critical-verification: 18`);
- replaced the old "home/chat.send gap exists" assertions with the stronger "no `missing-help-mapping` remains and every baseline failure is pending critical verification";
- fully localized 12→23 and aged-stale count 9→18.

All negative failure-class tests are untouched: missing mapping, broken anchors, missing locale, stale by age, stale by baseline, missing verification, invalid label, missing article, unknown screen, unknown inventory item, duplicate slug and bad flag anchor still assert their failure codes. The deterministic/no-external/no-action/secret checks still pass.

Evidence: `reports/evidence/v10-help-coverage-2026-12-23.json`.

---

## 6. Limits and next actions

- **Not delivered here:** Help Center UI / navigation / macOS Help menu / palette / mobile nav / F1 / contextual `?` / `data-help-id` hooks / packaged bundling / UI link or asset validation. H01/H04/H05 remain out of this content-only slice. No independent review; benchmark remains provisional and unreviewed; no clean-install/upgrade/offline-target or cold-start latency proof.
- **H03 remaining gaps:** this slice closes the w292 RED inventory mappings plus 12 high-risk controls; the inventory is still not exhaustive. Not covered/validated here: install/update/migration flows, identity/account switch and full auth matrix, every approval/dependency/reorder surface, Agent Studio (no Agent Studio surface in this v3 client at this base), approved V9 flows, every remote/QR/device/diagnostics variant already owned by other articles, and packaged behavior.
- **Next:** independent critical review against a named baseline, then set `verifiedAt`/`verifiedBaseline` only with evidence; wire the Help Center UI and contextual `?` with stable `data-help-id` hooks and bundle `shall-help.v1.json`; validate packaged links/assets; add the still-uncovered H03 workflows in risk order; rerun the benchmark with a named reviewer and record clean-install/upgrade offline evidence; continue R01–R08 after integration.
- No real project/account/credential/private data read, copied, indexed or contacted; help text is synthetic/instructional. Unresolved critical review remains the only coverage-gate blocker.
