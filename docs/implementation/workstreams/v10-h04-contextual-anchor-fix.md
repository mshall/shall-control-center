# V10 H04/H08 — contextualHelp merged-source anchor fix + Steer availability wording

> **Status:** FIXTURE_TESTED · **28/28 contextual anchors resolve** · **45/45 helpIds resolve** · **Steer wording reconciled** · UNREVIEWED · NOT_MERGED
> **Task:** SW-311 / H04 / H08 · **Branch:** `swarm/v10-h04-contextual-anchor-fix` · **Worktree:** `.worktrees/worker-311-help-anchor-fix`
> **Base:** `07797f9a910cfb6745b4ea940740e763858b521c` · **Timeline tree:** `tree-5b69afa374319480`
> **Worker:** `w311-help-anchor-fix` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
> **Read for this slice:** w308 `v10-h07-independent-benchmark.md` §7/§8/§9, w296 `v10-h04-contextual-help.md`, `docs/help/shall-help.v1.json` (v1.1.0, 23 articles — read only), `helpCenter.js`, `contextualHelp.js` + its test, `apps/local-runtime/test/v10-h07-help-benchmark.test.js`.

---

## 1. Defect fixed

w308 measured `checkContextualHelpRegistry({ anchorExists }).ok === false` with **28 `anchor_missing` errors** covering all **45 helpIds**, because the contextual registry declared **9 article ids** (`backup-and-recovery`, `chat-and-steer`, `emergency-stop-and-recovery`, `models-and-routing`, `permissions-and-access`, `plugins-and-permissions`, `queue-and-execution`, `remote-control`, `workspaces-and-isolation`) and 28 anchors that do not exist in the real 23-article `docs/help/shall-help.v1.json`.

After this fix, using the actual helpCenter resolver as the injected `anchorExists`:

| Check | Before (w308) | After |
|---|---|---|
| `checkContextualHelpRegistry({ anchorExists }).ok` | `false` | **`true`** |
| errors | 28, all `anchor_missing` | **0** |
| missing anchors | 28 / 28 | **0 / 28** |
| declared articleIds found in source | 0 / 9 | **all exist** |
| affected helpIds | 45 / 45 | **0 / 45** |
| content sets / helpIds / localized blocks | 28 / 45 / 56 | **28 / 45 / 56 (unchanged)** |
| required-section strings / examples / scanned fields | 672 / 56 / 896 | **672 / 56 / 896 (unchanged)** |

No `docs/help/**` or `helpCenter.js` edit was made; the fix maps the contextual registry to the merged source as it stands (w309 read-only audit untouched). Content was not weakened: all 12 required sections per content set and both `en` + `ar` remain. `readOnly: true` / `noAction: true` capability data, explicit locale fallback, deep links, Full Admin boundaries mirrored from `executionPolicy.js`, and the 45 helpIds / 7 topics / 7 surfaces / 2 disabled variants are preserved.

## 2. Files changed (scope only)

| File | Change |
|---|---|
| `packages/shall-product/src/contextualHelp.js` | Map 28 content-set defaults to real merged article anchors; add `CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS` (7 entry-specific real-anchor overrides) and validate them through the same injected `anchorExists`; apply the effective ref to `answer.articleRef`, `articleAnchor`, `deepLink`, `listContextualHelpEntries`; reconcile Steer + Chat wording (en + ar) with current-build availability. |
| `packages/shall-product/test/contextualHelp.test.js` | Update anchor expectations to real ids; assert override behavior, 35 validator calls, and availability wording. Existing 12-section/locale/readOnly/Full Admin tests unchanged. |
| `packages/shall-product/test/contextualHelp.helpSource.test.js` | **NEW** integration test: loads real merged source, builds real helpCenter index, injects `anchorExists` built from `getHelpArticle` + `resolveHelpDeepLink`, asserts `ok === true` for 28 content sets + 7 overrides and that all 45 helpIds answer `ok: true` with resolvable deep links in en and ar. |
| `apps/local-runtime/test/v10-h07-help-benchmark.test.js` | Minimal update required by the override layer: include override articleIds in the declared-id check and assert `anchorExists` is called for all 28 content-set defaults **plus** 7 entry-specific refs = 35. Search/latency/source/review/coverage assertions untouched. Notes about the old anchor failure updated to the fixed state. |
| `docs/implementation/workstreams/v10-h04-contextual-anchor-fix.md` | **NEW** — this handoff. |

No `docs/help/**` edit; no `reports/evidence/**` change committed (the opt-in benchmark was run with `SHALL_V10_HELP_BENCHMARK_EVIDENCE` pointing at `/tmp`; the full suite's rewrite of `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted).

## 3. Anchor mapping applied (28 content sets)

Each content definition's `articleId` / `slug` / `anchor` now names a real merged source article and a real anchor found by `getHelpArticle` + `resolveHelpDeepLink` in both locales. Chosen by closest semantic match from the w308 §8 recommendation; where the source has no dedicated anchor, the closest real anchor is used (noted in §5).

| contentId | new real article#anchor | helpIds using this content set |
|---|---|---|
| `permission-mode` | `full-admin-access#what` | `confirm.permission-mode`, `settings.permissions.mode` |
| `full-admin` | `full-admin-access#boundaries` | `settings.permissions.full-admin` |
| `model-destination` | `models-privacy-budget#destination` | `confirm.model-destination`, `chat.model`, `settings.models.default-model`, `settings.models.routing` |
| `plugin-grant` | `plugin-permissions-oauth#permissions` | `confirm.plugin-grant`, `settings.plugins.grant`, `settings.plugins.allow-unverified`, `settings.plugins.revoke` |
| `workspace-boundary` | `workspace-create#what` | `confirm.workspace-boundary`, `workspace.switch`, `workspace.isolation` |
| `queue-action` | `queue-actions#send-now` | `confirm.queue-action` |
| `remote-access` | `remote-device-loss#pairing` | `confirm.remote-access`, `remote.scopes`, `remote.pair`, `remote.revoke-device` |
| `destructive-recovery` | `backup-restore#restore` | `confirm.destructive-recovery`, `workspace.delete`, `backup.restore` |
| `steer` | `steer-and-delivery-lifecycle#steer-vs-queue` | `chat.steer` |
| `steer-submission` | `steer-and-delivery-lifecycle#submission` | `chat.steer.stage.submission` |
| `steer-delivery` | `steer-and-delivery-lifecycle#delivery` | `chat.steer.stage.delivery` |
| `steer-incorporation` | `steer-and-delivery-lifecycle#incorporation` | `chat.steer.stage.incorporation` |
| `steer-completion` | `steer-and-delivery-lifecycle#completion` | `chat.steer.stage.completion` |
| `steer-disabled` | `steer-and-delivery-lifecycle#steer-vs-queue` | `chat.steer.disabled` |
| `queue-overview` | `queue-actions#not-running` | `surface.queue` |
| `queue-send-now` | `queue-actions#send-now` | `queue.send-now` |
| `queue-send-now-disabled` | `queue-actions#send-now` | `queue.send-now.disabled` |
| `queue-pause-resume` | `goals-pause-resume-delete#pause` | `queue.pause`, `queue.resume` |
| `queue-cancel` | `home-and-chat#cancel` | `queue.cancel` |
| `queue-delete` | `queue-actions#delete` | `queue.delete` |
| `queue-edit-retry-reorder` | `queue-actions#edit` | `queue.edit`, `queue.retry`, `queue.reorder` |
| `chat-overview` | `home-and-chat#send` | `surface.chat` |
| `permissions-overview` | `full-admin-access#what` | `surface.settings.permissions` |
| `plugins-overview` | `plugin-permissions-oauth#permissions` | `surface.settings.plugins` |
| `remote-overview` | `remote-device-loss#pairing` | `surface.remote` |
| `workspace-overview` | `workspace-create#what` | `surface.workspace` |
| `backup-overview` | `backup-restore#create` | `surface.backup` |
| `emergency-stop` | `emergency-stop#controls` | `chat.emergency-stop` |

### 3.1 Entry-specific overrides (7) — same 28 content sets, more exact deep links

One content set can feed several controls whose best matching source section differs. `CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS` (exported, frozen) overrides the default for those helpIds only. Each override is validated through the same injected `anchorExists` (the validator receives the existing content descriptor plus `helpId`), so the true reference count is **28 + 7 = 35** and must all resolve.

| helpId | entry-specific real article#anchor |
|---|---|
| `chat.model` | `models-privacy-budget#model-selection` |
| `settings.models.default-model` | `models-privacy-budget#model-selection` |
| `settings.models.routing` | `models-privacy-budget#model-selection` |
| `settings.plugins.revoke` | `plugin-permissions-oauth#revoke` |
| `workspace.delete` | `workspace-deletion#what` |
| `remote.revoke-device` | `remote-device-loss#lost-device` |
| `queue.resume` | `goals-pause-resume-delete#resume` |

`answerContextualHelp`, `articleAnchor`, `deepLink`, `articleRef.slug`, and `listContextualHelpEntries` all now use the effective (override or content-default) reference. No content set, helpId, selector, or 12-section block was added or removed.

## 4. Steer wording reconciliation (en + ar)

The merged source `steer-and-delivery-lifecycle` §`steer-vs-queue` states: **"In this build Steer is unavailable — there is no Steer button, route, command or hidden keyword"**, and typing steer + text is just a new prompt. The old contextualHelp (`steer`, `steer-submission`, `steer-delivery`, `steer-incorporation`, `steer-completion`, `steer-disabled`, plus `chat-overview` mentions) described an active Steer control as if it were shipped, e.g. "Type the correction in the composer and choose Steer".

Rewritten (both `en` and `ar`, all 12 sections + example kept truthful):

- Product semantics are still taught precisely: **submission** = client request accepted/stored as a prompt run with id and queue status, nothing executed yet, not delivery; **delivery** = durable scheduler claimed the run with a lease and started a worker, not incorporation; **incorporation** = the active turn consumed the instruction and is acting on it, delivery is not incorporation, silence after delivery is not incorporation; **completion** = terminal run state after the worker returns, not proof of verification. Submission/delivery/incorporation are not completion.
- Availability is stated in every Steer answer and in the titles: **this build has no Steer button, route, command or hidden keyword**; typing steer + text is just a new prompt; there is no enabled Steer state to wait for.
- Alternatives are truthful and actionable: use **Queue** to add/reorder/edit work that has not started; **Send now** to move a waiting prompt ahead or fork; cancel the run and submit a new prompt, or queue a follow-up for a later turn.
- Disabled state: "disabled does not mean your text was sent", nothing is charged/sent, no claim that it becomes enabled.
- `chat-overview` no longer says Chat can "steer or stop active runs"; it says stop active runs and explicitly states Steer is unavailable.

`chat.steer` remains tier `consequential` and `presentation.showBeforeConfirm: true` is unchanged.

## 5. Honest mapping limits (no dedicated source anchor → closest real anchor)

These helpIds have no verbatim section in the merged source; the closest real anchor was used, no source edit was made:

- `confirm.queue-action` → `queue-actions#send-now` (no generic "queue confirmation" anchor).
- `queue-overview` → `queue-actions#not-running` (no queue overview anchor).
- `queue-send-now-disabled` → `queue-actions#send-now` (no disabled-state anchor).
- `queue-pause-resume` / `queue.resume` → `goals-pause-resume-delete#pause` / `#resume` (queue article has no pause/resume anchor; goal anchors are closest).
- `queue-edit-retry-reorder` → `queue-actions#edit` (source documents Edit/Delete/Send now; no retry or reorder anchor).
- `workspace-boundary` / `workspace-overview` / `workspace.switch` / `workspace.isolation` → `workspace-create#what` (no dedicated isolation-boundary anchor).
- `permissions-overview` → `full-admin-access#what` (no general permissions overview article).
- `chat-overview` → `home-and-chat#send` (no chat overview anchor).
- `plugin-grant` controls → `plugin-permissions-oauth#permissions`; `revoke` is overridden to `#revoke`.
- `destructive-recovery` → `backup-restore#restore`; `workspace.delete` is overridden to `workspace-deletion#what`.

A content owner should confirm these closest-match choices in the normal help review. The help source remains **unreviewed**: `source.reviewed=false`, 0 critical articles verified, **coverage gate still honestly `ok=false` with 18 `missing-critical-verification`**. This fix does not review content or set any `verifiedAt`; no `docs/help/**` change.

## 6. Verification actually run

Run from the worktree at base `07797f9` (`node v24.15.0`):

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/contextualHelp.test.js` | **20 tests, 20 pass, 0 fail** (19 prior + 1 new override test) |
| `node --test packages/shall-product/test/contextualHelp.helpSource.test.js` | **4 tests, 4 pass, 0 fail** (new real-source integration; 35 validator calls; 45 helpIds × en/ar deep links) |
| `node --test packages/shall-product/test/helpCenter.test.js packages/shall-product/test/contextualHelp.test.js packages/shall-product/test/contextualHelp.helpSource.test.js` | **43 tests, 43 pass, 0 fail, 0 skipped** |
| `node --test packages/shall-product/test/*.test.js` | **981 tests, 981 pass, 0 fail, 0 skipped** |
| `npm test` (full workspace, 26 workspace suites) | **2981 tests, 2933 pass, 0 fail, 48 skipped, exit 0** (generated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` rewrite reverted) |
| `node --test apps/local-runtime/test/v10-h07-help-benchmark.test.js` (default) | **1 test, 0 pass, 0 fail, 1 skipped, exit 0** |
| `SHALL_V10_HELP_BENCHMARK=1 SHALL_V10_HELP_BENCHMARK_EVIDENCE=/tmp/w311-fixed-evidence.json node --test --test-reporter=spec apps/local-runtime/test/v10-h07-help-benchmark.test.js` | **7 tests, 7 pass, 0 fail, 0 skipped, exit 0** — 6 subtests pass including `contextualHelp`; failedEvaluations=[] |
| `node scripts/secret-scan.mjs` | **passed — 1472 tracked text files, 0 findings** (current tree) |

### 6.1 w308 benchmark rerun — exact numbers (evidence `/tmp/w311-fixed-evidence.json`, not committed)

| Metric | Value |
|---|---|
| source | schema `shall.help.source.v1` v1.1.0, 23 articles, 262 queries, 18 critical articles |
| search top-1 / top-3 (actual `helpCenter.searchHelp`) | **262 / 262**, **262 / 262** |
| critical top-1 | **30 / 30** |
| warm p50 / p95 / max (2620 samples) | 2.8749 ms / **4.3279 ms** / 13.5456 ms (threshold <200 ms PASS) |
| cold index build p50 / p95 (7 samples) | 46.0896 ms / 67.7875 ms |
| coverage | **`ok=false`, 18 failures, all `missing-critical-verification`**; screens 27/27, actions 80/80 — expected honest red, unchanged |
| review | source unreviewed, benchmark provisional, 0 critical verified / 18 pending — unchanged |
| contextualHelp | **`ok=true`, 0 errors, 0 missing anchors, 0 affected helpIds; anchorValidatorCalls 35 = 28 content-set defaults + 7 entry overrides; 45 entries / 45 helpIds / 28 contents / 56 localized blocks / 672 section strings** |
| evaluations / failed | 42 / **0** |

The benchmark test was updated only where the fix required it (override articleIds included in the declared-id check; validator-call expectation is now 28 content defaults + 7 overrides = 35; stale failure notes replaced). Search, latency, source, review and coverage assertions are unchanged. All source/review/coverage values above match w308's baseline measurements (search 262/262; coverage red 18), so the benchmark remains honest; the contextual-anchor subtest is what flipped from fail to pass.

## 7. Limits / not delivered

- Pure contract/data + tests only. No UI wiring, focus/keyboard live run, route, app.js/v3-client change, or packaged-app proof. H04 UI and H05 behaviour remain unbuilt here.
- No `docs/help/**` edit and no independent content review. The help source is still unreviewed and the coverage gate is still honestly red (18 critical articles pending independent verification).
- Anchors are the closest real merged-source sections (see §5); where the source has no dedicated section, the contextual text may be broader than the linked anchor. A content owner should confirm.
- Translations are authored in-repo (en + ar), not native/owner reviewed. Arabic Steer wording was rewritten alongside English but no localization QA claim is made.
- `reports/evidence/**` was not committed (out of scope; w308 owns the benchmark evidence). The opt-in run wrote to `/tmp`; the default evidence path is `/reports/evidence/v10-h07-help-benchmark-2026-12-23.json` and the Lead may re-run the benchmark to refresh it on the integration branch.
- The benchmark's attribution metadata (`worker: w308-help-benchmark`, branch/base of the benchmark authoring) was left intact as provenance of the original independent benchmark; only its anchor-fix assertions/notes were updated.
- No merge, rebase, push, main-checkout edit, or edit outside the assigned worktree.

## 8. Handoff

Commit on `swarm/v10-h04-contextual-anchor-fix` (base `07797f9`), scoped to the 5 files in §2. Lead: integrate and re-run the opt-in w308 benchmark; expected result is 7/7 pass, `contextualHelp.ok=true` with 35 validated refs, while `coverage.ok=false` (18 `missing-critical-verification`) stays honestly red. No prior claims are upgraded beyond the fixture-tested anchor fix.
