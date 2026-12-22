# V10 H07 independent help benchmark + H04/H08 cross-checks

> **Status:** INDEPENDENT VERIFICATION ONLY · **H07 search benchmark PASSES** · **H04/H08 contextual-anchor integration FAILS (28/28 anchors missing)** · UNREVIEWED · NOT_MERGED
> **Scope:** new opt-in test, this handoff, new evidence JSON only. No source, help JSON, `helpCenter.js` or `contextualHelp.js` edits.
> **Worker:** `w308-help-benchmark` · **Branch:** `swarm/v10-h07-independent-benchmark` · **Worktree:** `.worktrees/worker-308-help-benchmark` · **Base:** `caa2f2ff60e76bb302a2e869bfe870c89aa041a8`
> **Timeline:** tree `tree-5b69afa374319480` · tasks `SW-308` / `H07`, `H08`, `H04`
> **As of:** 2026-12-23 (Asia/Dubai) · **Evidence generated:** 2026-12-22T22:53:23.690Z

**Read for this slice:** crosswalk §16 (H01–H08/R01–R08, especially H07, H08, H04), `docs/help/shall-help.v1.json` (v1.1.0), `packages/shall-product/src/helpCenter.js` + `packages/shall-product/test/helpCenter.test.js`, the w300 handoff `docs/implementation/workstreams/v10-help-coverage.md`, `packages/shall-product/src/contextualHelp.js` + `test/contextualHelp.test.js` and the w296 handoff `v10-h04-contextual-help.md`. Static/source reads only; no live UI crawl, no external service, no private/workspace content and no Kiorly access.

---

## 1. Files added (exactly three; no existing file modified)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v10-h07-help-benchmark.test.js` | NEW opt-in independent benchmark: default skip; with `SHALL_V10_HELP_BENCHMARK=1` loads the real merged help source, evaluates all 262 queries via `helpCenter.searchHelp`, times cold build and 2620 warm queries, runs `checkHelpCoverage`, and feeds a helpCenter-backed `anchorExists` into `checkContextualHelpRegistry`. |
| `docs/implementation/workstreams/v10-h07-independent-benchmark.md` | NEW — this handoff, including the exact anchor mismatch and recommended mapping. |
| `reports/evidence/v10-h07-help-benchmark-2026-12-23.json` | NEW — measured result, environment, evaluations, missing anchors/helpIds. |

No source edit: `docs/help/shall-help.v1.json`, `packages/shall-product/src/helpCenter.js`, `contextualHelp.js`, their tests, routes, UI, package manifests and other worker files are untouched. No merge, push or main-checkout edit.

---

## 2. Method and opt-in gate

```bash
# default: 1 test, 0 pass, 0 fail, 1 skipped, exit 0
node --test apps/local-runtime/test/v10-h07-help-benchmark.test.js

# opt-in: runs the independent measurements and rewrites the evidence JSON
SHALL_V10_HELP_BENCHMARK=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v10-h07-help-benchmark.test.js
```

The test calls **`helpCenter.searchHelp(index, query, { locale, limit: 5 })` directly for every query** (it does not use `benchmarkHelp` for its numbers). Top-1 = first returned article id is in `expected`; top-3 = an expected id is in the first three returned article ids. The index comes from `buildHelpIndex` on the real merged source. Cold build is 7 fresh `buildHelpIndex` calls on the parsed source, plus a separate 7-sample `readFileSync + JSON.parse + buildHelpIndex` pass. Warm query timing is 262 queries x 10 rounds = 2620 samples after one unmeasured full evaluation pass. Percentile is nearest-rank (`ceil(p*n)-1`), the same definition as `benchmarkHelp`.

Evidence is written **before** assertions, so a failing threshold/mismatch exits non-zero while preserving the full observed result.

---

## 3. Source integrity (measured)

| Check | Measured | Result |
|---|---|---|
| Source schema / version | `shall.help.source.v1` / `1.1.0` | PASS |
| Articles | **23**, of which **18** `criticalSafety`, 23 fully localized (en+ar) | PASS |
| Benchmark queries | **262** | PASS |
| Queries by primary language | **en 130 / ar 132** (both >= 50) | PASS |
| Query ids | 262 unique ids / 262 rows | PASS |
| `(locale, query)` pairs | 262 unique / 262 rows | PASS |
| Per-locale query texts | en 130 unique / 130; ar 132 unique / 132 | PASS |
| Literal query texts globally | 252 unique; **10** duplicate groups, all **en+ar bilingual pairs** with identical expected ids | PASS (recorded, not hidden) |
| Critical queries | **30** (en 16 / ar 14) | PASS |
| Critical classification | all 30 critical queries target a `criticalSafety` article; 0 misclassified | PASS |
| Critical-article query coverage | 14 of 18 critical articles have a `critical=true` query; 4 do not: `queue-actions`, `goals-pause-resume-delete`, `models-privacy-budget`, `backup-restore` | recorded observation |
| Unknown expected article ids | 0 | PASS |
| Named required queries | all 9 exact strings present; every match ranked **1** | PASS |

The 10 duplicate query strings are exactly the cross-locale pairs for: `queue/revision-conflict`, `queue/lane-busy`, `queue/undo-expired`, `goals/hard-delete-forbidden`, `goals/resume-blocked`, `permission/grant-revoked-in-flight`, `model/not-found`, `workspace/default-protected`, `restore backup`, `revoke device`. These are intentional per-locale coverage, not duplicate ids.

Exact named queries confirmed (all top-1):

| Required query | Match(es) |
|---|---|
| `ازاي أوقف الوكيل؟` | ar `ar-stop-agent` (critical) |
| `الفرق بين ستير وكيو` | ar `ar-steer-vs-queue` |
| `أرجع التعديلات إزاي؟` | ar `ar-undo-edits` |
| `الموبايل ضاع` | ar `ar-phone-lost` (critical) |
| `ليه الموديل اتغير؟` | ar `ar-model-changed` |
| `restore backup` | en `en-backup-restore`, ar `ar-backup-en` |
| `revoke device` | en `en-revoke-device` (critical), ar `ar-revoke-device-en` |
| `queue/revision-conflict` | en `en-code-revision`, ar `ar-code-revision` |
| `workspace/default-protected` | en `en-code-ws-default`, ar `ar-code-ws-default` |

---

## 4. H07 search results (actual `searchHelp`, provisional)

| Metric | Result |
|---|---|
| Top-1 overall | **262 / 262** (100%) |
| Top-3 overall | **262 / 262** (100%) — threshold >= 95% **PASS** |
| Critical top-1 | **30 / 30** (100%) — threshold 100% **PASS** |
| en | 130 / 130 top-1, 130 / 130 top-3, 16 / 16 critical top-1 |
| ar | 132 / 132 top-1, 132 / 132 top-3, 14 / 14 critical top-1 |
| Misses | 0 |
| Fallback used / locale mismatch / wrong result schema | 0 / 0 / 0 |

This is a fixture/search-quality measurement, **not** independent content review. `source.reviewed=false`, `benchmark.reviewed=false`, `reviewedBy=null`, `reviewedAt=null`, `benchmark.status=provisional-fixture-benchmark`.

---

## 5. Latency (documented host, in-process only)

Host: Node **v24.15.0** (V8 13.6.233.17-node.48), `darwin` **27.0.0**, `arm64`, **Apple M5 Pro**, 18 logical CPUs (availableParallelism 18), 64 GiB memory.

| Measurement | Samples | min | p50 | p95 | max | mean |
|---|---|---|---|---|---|---|
| Cold index build (`buildHelpIndex`, parsed source in memory) | 7 | 116.6206 | **164.1689** | **192.6276** | 192.6276 | 158.8981 ms |
| Cold load+parse+build (`readFileSync+JSON.parse+buildHelpIndex`) | 7 | 83.5440 | 152.6620 | 287.6963 | 287.6963 | 168.6066 ms |
| Warm query (`searchHelp`, limit 5) | **2620** (262 x 10) | 0.4692 | **3.6910** | **8.7680** | 98.5799 | 4.5029 ms |
| Warm en | 1300 | 0.4905 | 3.3635 | 6.7958 | 98.5799 | 4.0567 ms |
| Warm ar | 1320 | 0.4692 | 4.0510 | 10.1295 | 78.5809 | 4.9423 ms |

**Warm p95 8.768 ms < 200 ms — PASS** (threshold is the H07 warm p95 target). Cold build timing is reported, not gated by a cold threshold. "Cold" means a fresh in-memory index build (plus a separate read+parse+build pass), **not** a packaged app process start; OS page cache is warm, no persisted index exists. Timings vary with host load and are recorded from the single opt-in run.

**Limits:** in-process Node only; not packaged app, not cold-start UI, not clean-install/upgrade/offline-target proof, no memory/CPU/battery measurement, no real UI search latency.

---

## 6. Review / coverage state (honest, current)

- `source.sourceStatus = baseline-authored-unreviewed`; `source.reviewed=false`.
- `source.reviewQueue.status = pending-independent-review`; `reviewed=false`; 11 submitted articles, 9 submitted critical articles.
- Critical articles: **0 verified / 18 pending** (`verifiedAt` and `verifiedBaseline` null for every critical article).
- `checkHelpCoverage(source, { now: '2026-12-23T00:00:00Z' })` (equals `source.evaluatedAt`): **`ok=false`**, schema `shall.help.coverage.v1`.

| Coverage summary | Value |
|---|---|
| Articles | 23 total / 18 critical / 23 fully localized |
| Screens mapped | **27 / 27**, missing 0 |
| Actions mapped | **80 / 80**, missing 0 |
| Error codes / flags | 53 / 20 |
| Failures | **18**, all `missing-critical-verification` |

Failed article ids (all 18 critical): `emergency-stop`, `queue-actions`, `goals-pause-resume-delete`, `full-admin-access`, `models-privacy-budget`, `plugin-permissions-oauth`, `workspace-deletion`, `backup-restore`, `remote-device-loss`, `home-and-chat`, `knowledge-and-memory`, `backlog-progress-actions`, `missions-lifecycle`, `agents-and-artifacts`, `automations-and-schedules`, `plugin-update-rollback`, `model-discovery`, `goal-create-verify`.

**This is the expected honest red state, not a regression:** mapping/anchors/locales are clean; independent review of critical content is the remaining blocker. This benchmark did **not** review content or set any `verifiedAt`.

---

## 7. H04/H08 integration defect — contextualHelp anchors do not exist in the merged help source

The injected validator was exactly:

```js
const anchorExists = ({ articleId, slug, anchor }) => {
  const resolvedById = getHelpArticle(index, articleId, 'en');
  const resolvedByLink = resolveHelpDeepLink(index, `${slug}#${anchor}`, 'en');
  return Boolean(resolvedById && resolvedByLink
    && resolvedById.articleId === resolvedByLink.articleId
    && resolvedByLink.anchor === anchor
    && resolvedById.anchors.includes(anchor));
};
const report = checkContextualHelpRegistry({ anchorExists });
```

**Actual result (measured): `report.ok === false`, 28 errors, all `anchor_missing`; `anchorExists` called 28 times (once per referenced content set).**

- Structure otherwise validates: 45 entries, 45 helpIds, 28 contents, 56 localized blocks, 672 required-section strings, 56 examples, 896 scanned fields, 2 disabled state variants (28/28 anchors are the only failures; no `anchor_validator_error`).
- **28 / 28** contextual anchors missing; **0 / 28** resolve.
- **9 / 9** declared contextual `articleId`s are absent from the 23 real source articles (0 match); declared slugs are also absent.
- **45 / 45** contextual `helpId`s are affected; 0 unaffected.
- No contextualHelp/helpCenter/help-source file was edited. The registry's own unit tests still pass because without `anchorExists` they only validate anchor syntax.

### 7.1 Missing declared articleIds (all 9)

`backup-and-recovery`, `chat-and-steer`, `emergency-stop-and-recovery`, `models-and-routing`, `permissions-and-access`, `plugins-and-permissions`, `queue-and-execution`, `remote-control`, `workspaces-and-isolation`.

Actual merged article ids for comparison: `launch-close-quit`, `emergency-stop`, `queue-actions`, `steer-and-delivery-lifecycle`, `goals-pause-resume-delete`, `full-admin-access`, `models-privacy-budget`, `plugin-permissions-oauth`, `workspace-deletion`, `backup-restore`, `remote-device-loss`, `errors-troubleshooting`, `home-and-chat`, `code-game-files`, `knowledge-and-memory`, `backlog-progress-actions`, `missions-lifecycle`, `agents-and-artifacts`, `automations-and-schedules`, `plugin-update-rollback`, `workspace-create`, `model-discovery`, `goal-create-verify`.

### 7.2 Exact 28 missing anchors (contentId, declared articleId, declared anchor, affected helpIds)

| contentId | declared articleId | declared anchor | affected helpIds |
|---|---|---|---|
| `backup-overview` | `backup-and-recovery` | `overview` | `surface.backup` |
| `chat-overview` | `chat-and-steer` | `overview` | `surface.chat` |
| `destructive-recovery` | `backup-and-recovery` | `destructive-actions` | `confirm.destructive-recovery`, `workspace.delete`, `backup.restore` |
| `emergency-stop` | `emergency-stop-and-recovery` | `overview` | `chat.emergency-stop` |
| `full-admin` | `permissions-and-access` | `full-admin-boundaries` | `settings.permissions.full-admin` |
| `model-destination` | `models-and-routing` | `model-destination` | `confirm.model-destination`, `chat.model`, `settings.models.default-model`, `settings.models.routing` |
| `permission-mode` | `permissions-and-access` | `permission-mode` | `confirm.permission-mode`, `settings.permissions.mode` |
| `permissions-overview` | `permissions-and-access` | `overview` | `surface.settings.permissions` |
| `plugin-grant` | `plugins-and-permissions` | `plugin-grants` | `confirm.plugin-grant`, `settings.plugins.grant`, `settings.plugins.allow-unverified`, `settings.plugins.revoke` |
| `plugins-overview` | `plugins-and-permissions` | `overview` | `surface.settings.plugins` |
| `queue-action` | `queue-and-execution` | `queue-confirmation` | `confirm.queue-action` |
| `queue-cancel` | `queue-and-execution` | `cancel` | `queue.cancel` |
| `queue-delete` | `queue-and-execution` | `delete` | `queue.delete` |
| `queue-edit-retry-reorder` | `queue-and-execution` | `edit-retry-reorder` | `queue.edit`, `queue.retry`, `queue.reorder` |
| `queue-overview` | `queue-and-execution` | `overview` | `surface.queue` |
| `queue-pause-resume` | `queue-and-execution` | `pause-resume` | `queue.pause`, `queue.resume` |
| `queue-send-now` | `queue-and-execution` | `send-now` | `queue.send-now` |
| `queue-send-now-disabled` | `queue-and-execution` | `send-now-disabled` | `queue.send-now.disabled` |
| `remote-access` | `remote-control` | `remote-access` | `confirm.remote-access`, `remote.scopes`, `remote.pair`, `remote.revoke-device` |
| `remote-overview` | `remote-control` | `overview` | `surface.remote` |
| `steer` | `chat-and-steer` | `steer` | `chat.steer` |
| `steer-completion` | `chat-and-steer` | `steer-completion` | `chat.steer.stage.completion` |
| `steer-delivery` | `chat-and-steer` | `steer-delivery` | `chat.steer.stage.delivery` |
| `steer-disabled` | `chat-and-steer` | `steer-disabled` | `chat.steer.disabled` |
| `steer-incorporation` | `chat-and-steer` | `steer-incorporation` | `chat.steer.stage.incorporation` |
| `steer-submission` | `chat-and-steer` | `steer-submission` | `chat.steer.stage.submission` |
| `workspace-boundary` | `workspaces-and-isolation` | `workspace-boundaries` | `confirm.workspace-boundary`, `workspace.switch`, `workspace.isolation` |
| `workspace-overview` | `workspaces-and-isolation` | `overview` | `surface.workspace` |

Declared slugs differ from the table's articleId for `remote-control` (slug `remote-control-and-devices`), `emergency-stop-and-recovery`, and the others (slugs equal declared articleId). None of the nine declared slugs exists in the merged source. The evidence JSON lists each missing anchor with its `slug` and `helpIds`.

### 7.3 All 45 affected helpIds

`backup.restore`, `chat.emergency-stop`, `chat.model`, `chat.steer`, `chat.steer.disabled`, `chat.steer.stage.completion`, `chat.steer.stage.delivery`, `chat.steer.stage.incorporation`, `chat.steer.stage.submission`, `confirm.destructive-recovery`, `confirm.model-destination`, `confirm.permission-mode`, `confirm.plugin-grant`, `confirm.queue-action`, `confirm.remote-access`, `confirm.workspace-boundary`, `queue.cancel`, `queue.delete`, `queue.edit`, `queue.pause`, `queue.reorder`, `queue.resume`, `queue.retry`, `queue.send-now`, `queue.send-now.disabled`, `remote.pair`, `remote.revoke-device`, `remote.scopes`, `settings.models.default-model`, `settings.models.routing`, `settings.permissions.full-admin`, `settings.permissions.mode`, `settings.plugins.allow-unverified`, `settings.plugins.grant`, `settings.plugins.revoke`, `surface.backup`, `surface.chat`, `surface.queue`, `surface.remote`, `surface.settings.permissions`, `surface.settings.plugins`, `surface.workspace`, `workspace.delete`, `workspace.isolation`, `workspace.switch`.

---

## 8. Recommended mapping (for the Lead's H04/H08 fix lane; NOT applied here)

This is a proposal based on the merged article anchor headings, not a semantic review. A content owner must confirm wording, especially where the actual article has no equivalent anchor or says the capability is unavailable.

| contentId | recommended merged-source anchor | notes / splits |
|---|---|---|
| `permission-mode` | `full-admin-access#what` | "The three permission modes". |
| `full-admin` | `full-admin-access#boundaries` | Hard boundaries. |
| `model-destination` | `models-privacy-budget#destination` | Split `chat.model`, `settings.models.default-model`, `settings.models.routing` to `models-privacy-budget#model-selection`. |
| `plugin-grant` | `plugin-permissions-oauth#permissions` | `settings.plugins.revoke` should point to `plugin-permissions-oauth#revoke`. |
| `workspace-boundary` | `workspace-create#what` | Closest (what a workspace is); no dedicated isolation-boundary anchor in source. |
| `queue-action` | `queue-actions#send-now` | No generic queue-confirmation anchor; split by action (`#edit`, `#delete`, `#send-now`). |
| `remote-access` | `remote-device-loss#pairing` | `remote.revoke-device` → `remote-device-loss#lost-device`. |
| `destructive-recovery` | `backup-restore#restore` | `workspace.delete` → `workspace-deletion#what`/`#what-is-kept`; split content per action. |
| `steer` | `steer-and-delivery-lifecycle#steer-vs-queue` | See semantic flag in §9. |
| `steer-submission` | `steer-and-delivery-lifecycle#submission` | |
| `steer-delivery` | `steer-and-delivery-lifecycle#delivery` | |
| `steer-incorporation` | `steer-and-delivery-lifecycle#incorporation` | |
| `steer-completion` | `steer-and-delivery-lifecycle#completion` | |
| `steer-disabled` | `steer-and-delivery-lifecycle#steer-vs-queue` | No disabled-state anchor; see §9. |
| `queue-overview` | `queue-actions#not-running` | No queue overview anchor; closest. |
| `queue-send-now` | `queue-actions#send-now` | |
| `queue-send-now-disabled` | `queue-actions#send-now` | No disabled-state anchor; review content. |
| `queue-pause-resume` | `goals-pause-resume-delete#pause` / `#resume` | Actual queue article has no pause/resume anchor; goal anchors are the closest match, split if needed. |
| `queue-cancel` | `home-and-chat#cancel` | Cancel a prompt. |
| `queue-delete` | `queue-actions#delete` | Delete and Undo. |
| `queue-edit-retry-reorder` | `queue-actions#edit` | No retry/reorder anchor in source; review. |
| `chat-overview` | `home-and-chat#send` | No chat overview anchor; closest. |
| `permissions-overview` | `full-admin-access#what` | No general permissions overview article in source. |
| `plugins-overview` | `plugin-permissions-oauth#permissions` | |
| `remote-overview` | `remote-device-loss#pairing` | |
| `workspace-overview` | `workspace-create#what` | |
| `backup-overview` | `backup-restore#create` | |
| `emergency-stop` | `emergency-stop#what` | For the stop control's helpId, `emergency-stop#controls` is the more specific target. |

The clean alternative is to add matching anchors/sections to the 9 real articles; this test accepts either approach because it only checks that the declared articleId+slug+anchor resolve. Whatever is chosen must leave `checkContextualHelpRegistry({ anchorExists }).ok === true`.

---

## 9. Semantic caution for the fix lane (not a measured assertion)

The actual merged `steer-and-delivery-lifecycle#steer-vs-queue` says **"In this build Steer is unavailable — there is no Steer button, route, command or hidden keyword"**, while the w296 contextualHelp content describes Steer as an active run instruction with four stages and does not say it is unavailable. Re-pointing the anchors alone would therefore still attach current contextual wording to a source that says the capability does not exist in this build. The fix lane must reconcile the wording/availability with the help source before re-pointing `chat.steer*` (and review the similarly speculative `queue-pause-resume` / `queue-send-now-disabled` / `steer-disabled` wording). This observation is recorded here only; no assertion was added for it and no content was changed.

---

## 10. Verification actually run

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-h07-help-benchmark.test.js` (default) | **1 test, 0 pass, 0 fail, 1 skipped, exit 0** |
| `SHALL_V10_HELP_BENCHMARK=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h07-help-benchmark.test.js` | **7 tests, 5 pass, 2 fail, 0 skipped, exit 1** — the 5 non-anchor subtests pass; the `contextualHelp` subtest fails (28/28 anchors missing) and the parent test is counted as failed. Evidence JSON is written before the assertion. |
| `node --test packages/shall-product/test/helpCenter.test.js packages/shall-product/test/contextualHelp.test.js` | **38 tests, 38 pass, 0 fail, 0 skipped, exit 0** (existing suites unchanged and still green) |
| `node scripts/secret-scan.mjs` | **passed — 1457 tracked text files, 0 findings** (current tree, after commit) |

Opt-in subtest results (all pass): source shape/counts/uniqueness/critical classification/named queries; search top-3>=95% overall+per locale and critical top-1=100%; latency; review state; coverage state. Failing subtest: `contextualHelp: registry anchors resolve against the actual merged help source` (first assertion failure: `all declared contextual articleIds exist in the merged help source`, with 9 missing ids; the evidence records all 3 failed evaluations).

Evidence: `reports/evidence/v10-h07-help-benchmark-2026-12-23.json`.

---

## 11. Limits and next actions

- **Provisional/unreviewed:** no independent content review; no `verifiedAt`/`verifiedBaseline` set; this test only verifies search behavior, structural counts, coverage state and anchor resolution.
- **Not measured:** packaged app bundle, clean install/upgrade/offline target, UI search latency, cold-start process/UI, memory/CPU/battery, UI navigation, accessibility, or real user queries beyond the fixture set.
- **Timing:** in-process Node on the documented host only; the recorded run is one sample of host conditions; cold build is already-parsed-source build (plus separate read+parse+build pass), OS page cache warm; warm samples are 2620 on that host.
- **Critical query coverage observation:** 30 critical queries cover 14 of 18 critical articles; `queue-actions`, `goals-pause-resume-delete`, `models-privacy-budget`, `backup-restore` have no `critical=true` query (they still have ordinary queries and all hit).
- **H04/H08 blocker:** contextual registry declares 9 nonexistent article ids and 28 nonexistent anchors; all 45 helpIds affected. Keep it as a separate integration defect from the green H07 benchmark.
- **Next:** Lead routes the mapping fix lane (recommended table §8) and the Steer wording reconciliation (§9); then rerun this test and require `checkContextualHelpRegistry({ anchorExists }).ok === true`; separately perform independent content review of the 18 critical articles to clear `missing-critical-verification`; package/offline/UI latency qualification remains later (R01–R08).
- No Kiorly access, no real project/account/credential/private data read or indexed; all help text is synthetic/instructional.
