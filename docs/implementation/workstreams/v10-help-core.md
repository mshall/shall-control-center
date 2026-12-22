# V10 H01 / H06 / H07 / H08 — versioned bilingual help source, offline search core, provisional benchmark and coverage gate

> **Status:** BUILT · FIXTURE_TESTED (new files only, worktree branch, **not merged**) · **Scope:** help content/source + pure search/coverage core · **Impact:** Medium (help foundation; no runtime route, UI or `app.js`/`v3-client.js` change)
>
> **Branch:** `swarm/v10-help-core` · **Worktree:** `.worktrees/worker-292-help-core` · **Base:** `706e94a` (`706e94a329c6704eb7cb9321d4c95ad6be79cce7`)
> **Timeline:** tree `tree-5b69afa374319480` · tasks `v10-h01`, `v10-h06`, `v10-h08` (H07 benchmark delivered as fixture in the same change)
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w292-help-core`

**Read first:** `Shall_V10_Help_and_Kiorly_Readiness_Steer.md` (55 lines, full), `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 (H01–H08/R01–R08), `docs/implementation/CURRENT_CHECKPOINT.md`, and the existing guides named in §3. This change does **not** touch Kiorly or any real project, account, credential or private data. All source text and examples are synthetic/instructional. No external service was called.

---

## 1. Scope files (exactly five new files, nothing else)

| File | Change |
|---|---|
| `packages/shall-product/src/helpCenter.js` | NEW — pure offline help search, article/deep-link resolution, error lookup, coverage gate, provisional benchmark runner. No imports (no fs/network); data injected. |
| `packages/shall-product/test/helpCenter.test.js` | NEW — 19 tests: schema/inventory, normalization, Arabic/English variants, Egyptian phrasing, typos, synonyms, exact IDs/error codes, ranking, filters, top-K, snippets/highlights, deep links, explicit locale fallback, determinism, no external/no workspace content/no action, coverage failures and benchmark targets. |
| `docs/help/shall-help.v1.json` | NEW — versioned source `shall.help.source.v1` v1.0.0: 12 bilingual articles (en/ar, 52 sections each language), 37 error codes, 11 flags, 27-screen/68-action baseline inventory, 154 provisional benchmark queries, stop words/synonyms. |
| `docs/implementation/workstreams/v10-help-core.md` | NEW — this handoff + H01 inventory/contradictions/gaps. |
| `reports/evidence/v10-help-core-2026-12-23.json` | NEW — machine-readable evidence: tests, benchmark, coverage, scan, limits. |

No edits to `app.js`, `v3-client.js`, routes, migrations, `src/index.js`, other tests, package manifests or docs. `node_modules` was copied locally from the repository root only to run tests; it is git-ignored/untracked. No merge, push or main-branch edit.

---

## 2. What landed

### H01 — one versioned structured help source (bundled-ready, not yet bundled)

`docs/help/shall-help.v1.json` is the single source for in-app articles and exportable offline docs. Every article has:
`id`, `slug`, `category`, `criticalSafety`, `version`, `updatedAt`, `sourceStatus`, `verifiedAt`, `verifiedBaseline`, `labels`, `errorCodes`, `screens`, `actions`, `anchors`, and `locales.en` / `locales.ar` with `locale`, `title`, `headings` and `body[]` (`{id, heading, text}`).

- Baseline high-risk surfaces (12): `launch-close-quit`, `emergency-stop`, `queue-actions`, `steer-and-delivery-lifecycle`, `goals-pause-resume-delete`, `full-admin-access`, `models-privacy-budget`, `plugin-permissions-oauth`, `workspace-deletion`, `backup-restore`, `remote-device-loss`, `errors-troubleshooting`.
- All 12 are fully bilingual (en + ar), same anchor list and section count in both languages, ascii kebab-case anchor IDs shared across locales; `52 + 52 = 104` localized sections.
- **Status labels** (`source.statusLabels`): `available`, `disabled`, `simulated`, `experimental`, `unavailable`. Articles use them honestly: Steer `unavailable`; paid categories `disabled`; OAuth connections / egress and unified-spending flags `experimental`; workspace delete UI control `unavailable` while the API is `available`; in-place restore `disabled`.
- 37 `errorCodes` map to `{articleId, anchor}` and have en/ar summaries. 11 `flags` carry `{kind, env?, status, articleId, anchor}` for real env flags (`SHALL_V7_EGRESS_ENFORCEMENT`, `SHALL_V7_UNIFIED_SPENDING`, `SHALL_V7_EXECUTION_POLICY`) and capability flags.
- `source.reviewed=false` and every article has `sourceStatus: baseline-authored-unreviewed`, `verifiedAt: null`, `verifiedBaseline: null`. No invented review; critical articles deliberately fail the coverage gate until independently verified.
- Steer is documented honestly: a source scan at `706e94a` finds no Steer control/route/command. The Steer article explains submission → delivery → incorporation → completion and tells the reader what to do instead (cancel and resubmit, or queue a follow-up).
- No secrets, no real user paths, no URLs, no email addresses, no HTML/scripts, no real project content. Test-enforced.

### H06 — pure local offline full-text search

`buildHelpIndex(source)` and `searchHelp(index, query, options)`:

- **Normalization** (`normalizeText`): NFKD + combining-mark removal; Arabic tashkeel/diacritics and tatweel stripped; alef variants (`أ إ آ ٱ`) → `ا`; alef maqsura/farsi ya → `ي`; ta marbuta → `ه`; hamza carriers; kehef → kaf; Arabic-Indic/Persian digits → ASCII; English lowercase/accents; curly quotes; whitespace collapse. Original text is never changed.
- **Tokens with original spans** (`tokenizeWithSpans`) for snippets/highlights; preserves identifiers such as `queue/revision-conflict` and `queue.edit`, plus parts (`queue`, `revision`, `conflict`).
- **Fields and weights**: `identifiers` 18, `title` 10, `errorCodes` 9, `aliases` 7, `headings` 5, `uiLabels` 4, `body` 1.2. Exact article ID / slug / error-code/action-ID hits get explicit bonuses; title/alias/heading coverage and adjacent bigrams add relevance; IDF and weight coverage are deterministic.
- **Matching**: exact, Arabic definite-article variant, prefix, bounded Damerau-Levenshtein typo (`≤1` for len 4–6, `≤2` for len ≥7), synonym-group expansion from `search.synonyms` (incl. Arabic groups), stop-word removal from `search.stopWords`.
- **Results**: `top-K` (`limit`, default 5, max 50), `total`, `rank`, `score`, `articleId`, `slug`, `locale`, `category`, `categoryLabel`, `criticalSafety`, `labels`, `section {id, heading}`, `deepLink` (`slug#anchor`), `breadcrumbs[4]` (`Help Center → category → article → section`), `snippet {text, highlights[{start,end}]}` around the best match. `total` counts scored docs; results sorted score desc then source order.
- **Filters**: `locale` (en/ar, default en) and `category` (any category id; unknown category returns empty with no related topics).
- **Explicit locale fallback**: `fallback {used, requestedLocale, resultLocale, reason}`; reasons are `no-results` or `unsupported-locale`. `options.localeFallback=false` disables it. `getHelpArticle` reports `translationFallback` (`missing-translation`) instead of silently substituting. Never falls back to external data.
- **Recovery on no results**: `recovery.suggestions` (near vocabulary terms with a wider hint threshold than search) and `recovery.relatedTopics` (bounded, localized, deep-linked).
- **Deep links**: locale-independent `slug#anchor`; `buildHelpDeepLink` rejects unknown articles/anchors; `resolveHelpDeepLink` returns article/section and explicit translation fallback; `getHelpArticle` returns localized body or explicit fallback.
- **Error lookup**: `helpForError(index, code, locale)` maps any top-level code to its article, section, localized summary and deep link.
- **Purity / safety**: zero imports in the module (no fs/net/crypto/process). Data is injected. No external call, no workspace content, no writes; `searchHelp`/`benchmarkHelp` never mutate the source or index (tested by snapshot equality and a throwing `globalThis.fetch`). The module exports no dispatch/execute/invoke/submit helper; results have no executable fields; inventory actions are documentation references only. Help never triggers the described action.

### H07 — provisional benchmark (fixture only; reviewed=false)

`docs/help/shall-help.v1.json` → `benchmark.queries`: **154** fixture queries — **76 en / 78 ar**, **12 critical**, with expected article IDs (`expected[0]` primary; additional acceptable IDs allowed). All required named queries are present exactly: `"ازاي أوقف الوكيل؟"`, `"الفرق بين ستير وكيو"`, `"أرجع التعديلات إزاي؟"`, `"الموبايل ضاع"`, `"ليه الموديل اتغير؟"`, `"restore backup"`, `"revoke device"`, plus real error codes such as `queue/revision-conflict`, `queue/lane-busy`, `goals/hard-delete-forbidden`, `permission/grant-revoked-in-flight`, `workspace/confirmation-required`.

`benchmarkHelp(index, queries, {iterations})` returns top-1/top-3 hits, per-locale buckets, critical top-1, rank misses, and an optional in-process warm latency sample set. Result on 2026-12-23 (Apple M5 Pro, 18 cores, 64 GiB, macOS darwin 27.0.0 arm64, Node v24.15.0):

| Metric | Result |
|---|---|
| Queries (fixture) | 154 (en 76, ar 78) |
| Top-1 | 154/154 = 100% (en 76/76, ar 78/78) |
| Top-3 | 154/154 = 100% (target ≥95%) |
| Critical top-1 | 12/12 (en 7/7, ar 5/5) |
| Rank misses | 0 |
| Warm in-process latency (1540 samples = 154 queries × 10) | p50 **3.3494 ms** · p95 **5.5437 ms** · min 0.3503 ms · max 24.3764 ms |
| `reviewed` / reviewer | **false / null** |

**Limits:** this is a self-authored fixture benchmark, **not an independent review**; `reviewed` stays false and `benchmarkHelp` cannot be turned true without an explicitly supplied reviewer. Latency is **in-process `searchHelp` on the warm index only** — not cold start, not the packaged app, not an installed/offline-target claim, no memory measurement. Access-boundary proof and clean-install/upgrade offline proof remain pending packaged qualification (R01–R08).

### H08 — pure coverage gate and honest baseline

`checkHelpCoverage(source, {now})` — deterministic, CI-friendly `{schema, ok, asOf, requiredLocales, summary, failures[]}` with stable failure codes:

- `missing-help-mapping` (screen/action not referenced by any article),
- `missing-critical-verification` (criticalSafety article has no `verifiedAt`),
- `stale-critical-instruction` (age > `policy.staleCriticalAfterDays`, default 120 and/or `verifiedBaseline !== policy.behaviorBaseline`),
- `broken-anchor` (error-code/flag anchor, locale anchor parity, heading count, duplicate/invalid anchor),
- `missing-required-locale`, `missing-article`, `missing-article` for flag refs,
- `unknown-screen`, `unknown-inventory-item`, `invalid-status-label`, `missing-status-label`,
- `duplicate-article-id`, `duplicate-slug`, `invalid-slug`, `invalid-article`, `invalid-inventory-item`, `duplicate-inventory-item`.

It checks anchors against article-level `anchors` in every required locale and validates inventory references; `asOf`/`now` is injectable for deterministic CI. Missing bundled **assets** and real UI link validation are explicitly out of this pure core (needs package/fs/UI qualification, see limits).

**Baseline report at `now=2026-12-23T00:00:00Z`:** `ok=false`.

| Area | Total | Mapped/Good | Gap |
|---|---|---|---|
| Articles | 12 | 12 fully localized; 9 critical | 9 `missing-critical-verification` (no `verifiedAt`, no self-certification) |
| Screens | 27 | 13 | **14** `missing-help-mapping` |
| Actions | 68 | 55 | **13** `missing-help-mapping` |
| Error codes / flags | 37 / 11 | all refs valid | 0 |
| Failures | 36 | — | 27 missing mapping + 9 missing critical verification |

Uncovered screens (labels from `v3-client.js` VIEW_META): `home`, `chat`, `code`, `game`, `knowledge`, `files`, `backlog`, `progress`, `actions`, `memory`, `missions`, `agents`, `artifacts`, `automations`.
Uncovered actions: `chat.send`, `chat.attach`, `chat.cancel`, `goal.create`, `goal.verify`, `knowledge.create`, `plugin.update`, `automation.create`, `memory.approve`, `artifact.share`, `workspace.create`, `model.discover`, `mission.create`.

**Not green by design** — CI would fail on this baseline until mappings are filled and critical instructions are independently verified. An all-mapped, fresh synthetic fixture passes (`ok=true`, 0 failures); the tests mutate it to prove every failure class fires (missing mapping, broken anchors, missing locale, stale-by-age, stale-baseline, missing verification, bad label, bad article ref, unknown screen, unknown inventory ref, duplicate slug, bad flag anchor).

**Inventory honesty:** 27 screens / 68 actions is a **baseline-risk inventory, not the exhaustive shipped surface list**. Labels are real where they came from `v3-client.js` VIEW_META / Settings cards / docs; derived labels are marked `derived label` in the JSON. `queue.steer` is recorded as `unavailable` with a source note; `workspace.delete` as API-only; `help.search-error` as experimental (pure core exists, Help Center UI is not wired).

---

## 3. H01 inventory of existing guides/quick start/runbooks/limitations — paths, contradictions and gaps

Sources read (relative paths; content used only to reconcile help wording, not copied with personal paths):

| Existing path | What it covers | Contradiction / gap found (vs current evidence) |
|---|---|---|
| `docs/guides/OWNER_QUICK_START.md` | start/stop/status, workspaces, chat/execution, agents, local models, approvals/backups | Contains a machine-specific absolute checkout path and an iCloud path (lines 8–10) that cannot be bundled; tells users `http://localhost:3985/` while the installed app uses profile ports 3995/3996 (`docs/guides/MACOS_APP.md`); does not cover queue edit/delete/undo/Send now, Steer, device loss or plugin revocation. |
| `docs/guides/KNOWN_LIMITATIONS.md` | "current, honest register" (14 numbered items) | Stale/undated V6-era snapshot: says local coding was scripted-only and Ollama not running; says installer/menu-bar/launch-at-login, RTL/accessibility remain backlog. Later merged evidence (installed native app, emergency controls, workspace lifecycle, permissions, OAuth lifecycle, queue/Goals UI) supersedes several statements. Needs a scope date/version and reconciliation. |
| `docs/guides/BACKUP_AND_RECOVERY.md` | backup snapshots, data migration, existing backup tests | Says "Encrypted backup of the live migrated DB ... not completed" and restore-in-place/rollback "remain backlog" while later `v64-backup-recovery`, `v7-encrypted-backup`, `v7-context-backup-ui` and `BACKUP_RESTORE_EVIDENCE.md` describe encrypted backup + staged/preview restore. Contains earlier mission backup paths; does not mention the V7 Data & Memory backup card (`Verify`, `Preview restore`, `Stage restore`). |
| `docs/guides/MACOS_APP.md` | installed app, runtime profile, verified launch/quit, Dock re-pin | Says the pinned Dock target is still the old Chrome shortcut and gives manual re-pin steps; checkpoint CP-275 records the Dock target corrected to `com.shall.controlcenter.personal` → installed Stable app. Window-close vs quit is still only native-source/static verified for physical Cmd+W; help marks it `experimental` and says so. |
| `docs/guides/V6_PERMISSIONS.md` | Auto/Manual/Full Admin mapping, grant lifecycle, manual proposals, explicit model | V6 statements are consistent, but it predates V7 opt-in execution policy (`SHALL_V7_EXECUTION_POLICY`), egress (`SHALL_V7_EGRESS_ENFORCEMENT`) and unified spending (`SHALL_V7_UNIFIED_SPENDING`) defaults; "no local Ollama model installed" is historical; reads as the whole permission picture when it is not. Need version scope. |
| `docs/guides/PRIVATE_REMOTE_ACCESS.md` | private relay pairing/profiles/sessions, limitations | Behaviour consistent (single-use 15-min code, viewer/operator/reviewer/owner, revoke invalidates immediately, no physical-phone proof). Label "V3.0" is stale; there is no "device lost" recovery article; only implies revocation. |
| `docs/guides/SECURITY_AND_PRIVACY.md` | loopback binding, trust fence, execution context, classification, known risks | Says no full login/session UI is enforced on loopback and remote web UI enrollment/revocation are incomplete; later V6.4 auth/identity and V6.2/V3 pairing work is not reflected. Stale sections. |
| `docs/guides/COST_GOVERNANCE.md` | $0 default, categories A/B, partial budget UI | Still correct on default, but "budget hierarchy ... only partially represented" is stale against later budget ledger / spending authority / spending runtime modules; needs current status labels. |
| `README.md` | product status/links | Status line still self-describes "V6.0 partial foundation"; does not mention V10 help criteria or a Help Center. |
| `docs/implementation/RELEASE_READINESS.md` | dated 2026-12-21 readiness snapshot ("Full suite green (215/215)") | Test counts and capability list are stale vs `CURRENT_CHECKPOINT.md` (2,776 tests at base); no H01–H08/R01–R08 section. |
| `DELIVERY.md` | dated 2026-11-26, CP-015, 78/78 tests | Very old delivery record; contains a private repo URL (excluded from help content). Not a current owner guide. |
| `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 | governing H01–H08/R01–R08 acceptance criteria | Authority, not user help. Says help is incorporated, not started. |
| `docs/implementation/CURRENT_CHECKPOINT.md` | latest merged state/test counts/limits | Source for shipped-behaviour claims; no help source, search, inventory, error-code mapping or Help Center yet. |
| `docs/implementation/workstreams/v65-queue-browser-e2e.md`, `v65-queue-goals-ui.md`, `v65-goals-lifecycle.md`, `v64-emergency-control.md`, `v64-emergency-ui.md`, `v62-workspace-lifecycle.md`, `v62-workspace-api.md`, `v65-plugin-connections.md`, `v65-plugin-connection-api.md`, `v7-p011-egress-runtime.md`, `v7-p004-spending-runtime.md`, `v7-encrypted-backup.md`, `v7-context-backup-ui.md`, `v64-backup-recovery.md`, `v64-auth-*`, `v7-p106-plugin-health.md` | evidence/workstreams used to verify behaviour | Not owner-facing guides; no single current manual synthesises them. Behaviour wording in the help source is limited to what these (and code) support; unverified paths are called out as limits. |

### Reconciliation decisions written into the help source

1. **Steer does not exist at this base** → article + flag say `unavailable`; queue vs Steer explained honestly; no fake button or workflow.
2. **Queue Edit/Delete/Send now** → exact real behaviours: `expectedRevision`, `queue/revision-conflict` (text preserved), tombstone + Undo window (`undoWindowMs`, default 60 s), `queue/undo-expired`, `queue/lane-busy` with `next`/`parallel`/`replace`, `queue/claimed`, `queue/scheduler-not-running`; `queuePosition` is display rank, not a start promise.
3. **Goals** → pause freezes dispatch/moves held prompts to waiting; resume preflight + `goals/resume-blocked`; delete is soft (`goals/hard-delete-forbidden` for hard delete), restore comes back paused; evidence-based verified progress is not completion count.
4. **Full Admin** → Auto/Manual/Full Admin; 60 s–30 day project-scoped grant; hard boundaries remain (spending, provider policy, classification/RESTRICTED, model constraints, project isolation, deployment gates, remote scopes); revoke in-flight → `permission/grant-revoked-in-flight`; manual one-shot approval.
5. **Model/privacy/budget** → AUTO local fallback vs explicit no silent substitution; `model/not-found`/`model/unsupported`; egress opt-in; classification boundaries; $0 default, C–F disabled; opt-in flags named.
6. **Plugins/OAuth** → installs start disabled; capability review; PKCE/state/nonce; callback alone not success; `Connected · Limited`; `configuration_required`; Disconnect ≠ provider revocation (instructions/URL only); revocation path; no live vendor OAuth claim.
7. **Workspace deletion** → API only (no client delete button found); default protected, exact `confirmName`, mandatory active same-org `moveProjectsTo` when projects exist, no cascade, projects preserved; archive reversible; delete not undoable.
8. **Backup/restore** → `make backup` + `SHALL_BACKUP_PASSPHRASE`, AES-256-GCM + per-file hashes, no plaintext on short passphrase; `make recovery-check` / staged restore into isolated profile, V7 Data & Memory Verify/Preview/Stage; in-place restore/rollback incomplete; manifest breadth limit (nine table counts).
9. **Remote device loss** → single-use 15-min pairing code, HttpOnly/SameSite cookie 30 days, profiles; revoke invalidates immediately, also Revoke Remote Access / Revoke all sessions; revocation can't erase local drafts; re-pair with new code; 502 offline rule; private binds; no physical-phone proof.
10. **Launch/Dock/close/quit** → cold launch starts/reuses one runtime; window close vs quit; `make status` exit 0 only healthy; physical Cmd+W verification gap labelled experimental.
11. **Errors** → by symptom/code; exact code lookup; read-only diagnostics; no-result recovery; caps with `unavailable`/`disabled` (Steer absent, paid disabled, API-only workspace delete).

### Remaining H01/H03/H04/H05 gaps (not delivered in this slice)

- No Help Center UI: grouped navigation entry, macOS Help menu, command palette, mobile navigation, configurable shortcut (F1 where available), focus/scroll/selection/draft preservation, contextual `?` buttons, `data-help-id` hooks, keyboard/screen-reader/RTL UI, sanitized screenshots, packaging the source into the installed build.
- No real coverage of the rest of the shipped surface (screens/actions above); baseline inventory is partial.
- No independent content review; no packaged/installed offline search proof; no cold-start latency; no real workflow validation of every instruction in the packaged UI.
- Search supports en + ar only (the current primary locales); "every supported UI locale" beyond these is unverified.

---

## 4. Reproduce / verify

```bash
# from the worktree root; node_modules is local-only and git-ignored
node --test packages/shall-product/test/helpCenter.test.js
node --test packages/shall-product/test/*.test.js
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
node scripts/secret-scan.mjs
```

Recorded results (2026-12-23, this worktree):

| Command | Result |
|---|---|
| `helpCenter.test.js` | **19 tests, 19 pass, 0 fail, 0 skipped** |
| `packages/shall-product/test/*.test.js` | **842 tests, 842 pass, 0 fail, 0 skip** (823 existing + 19 new) |
| full `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **2795 tests, 2748 pass, 0 fail, 47 skipped** (47 pre-existing opt-in/uninitialized skips; +19 over base 2776/2729/0/47) |
| `node scripts/secret-scan.mjs` | **passed: 1428 tracked text files, 0 findings** (current tree only) |
| Benchmark evidence (see JSON) | top-1 154/154, top-3 154/154, critical top-1 12/12, reviewed=false; warm p50 3.3494 ms / p95 5.5437 ms (1540 samples, in-process) |
| Coverage baseline | `ok=false`, 36 failures: 27 `missing-help-mapping` + 9 `missing-critical-verification`; no broken anchors, no missing locales |

Evidence file: `reports/evidence/v10-help-core-2026-12-23.json`.

---

## 5. Limits, evidence labels and next steps

- **BUILT / FIXTURE_TESTED:** help source, pure search, coverage gate, benchmark runner, tests. **PARTIAL** on H01 (source + inventory only; UI/bundling not wired), H06 (core only, no UI), H07 (provisional, unreviewed, in-process only), H08 (gate implemented; baseline fails honestly; no asset/UI validation).
- **Not claimed:** merged, packaged, installed, independent review, GO for release, full help coverage, cold-start/search UI latency, real provider/OAuth/GitHub verification, physical phone/Dock/Cmd+W verification.
- **No Kiorly access or real project/patient data was read, copied, indexed or contacted.** Help content and fixtures are synthetic; the secret scan is current-tree only.
- **Next:** wire the Help Center UI + `data-help-id` hooks + `?` buttons + menu/palette/mobile/shortcut after extraction boundaries; bundle `shall-help.v1.json` with the installed build; fill the 27 missing mappings in risk order; independently verify critical articles and set `verifiedAt`/`verifiedBaseline`/`sourceStatus`; review the benchmark with a named reviewer; run packaged offline clean-install/upgrade and access-boundary checks; then re-run R01–R08 qualification (unchanged, still deferred).
