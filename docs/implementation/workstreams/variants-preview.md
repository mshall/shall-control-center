# V5 Variants — deterministic preview / diff / adoption-groundwork handoff

**Worker:** w3-variants · **Branch:** `swarm/variants-preview` · **Worktree:** `.worktrees/worker-3-variants-preview`
**Date:** 2026-12-21 · **Code commit:** `daa1e626f96e6d4c987679439cbe8d50ace43c56`
**Scope files:** `packages/shall-product/src/variants.js`, `packages/shall-product/test/variants.test.js`, this handoff.
**Status:** service implementation + unit tests complete on the swarm branch. **No HTTP route, UI, migration or V5 roadmap/traceability edits were made** (out of scope; Lead integration required).

## 1. What this closes (and what it does not)

Documented V5 Variants gap (from `V5_ROADMAP.md`, `V5_ADDENDUM_TRACEABILITY.md`, `NEXT_ACTIONS.md`): no automatic worktree creation/previews/diffs, side-by-side rendering, adoption/merge or conflict workflow.

This slice adds **deterministic, read-only groundwork** on `VariantService`:

| Method | Capability delivered | Writes / side effects |
|---|---|---|
| `candidatePreview(groupId, options?)` | Structured candidate evidence cards from recorded metadata/measurements with explicit gap codes | none |
| `diffSummary(groupId, options?)` | Structured base→candidate diff of recorded measurements + metadata artifacts with explicit missing/incomparable states | none |
| `adoptionReadiness(groupId, options?)` | Boolean readiness gate + checks/blockers/warnings + manual-only step plan + SHA-256 plan digest | none |
| `worktreeLinkPlan(groupId, options?)` | Deterministic sanitized branch/worktree-path/link metadata with recorded collision checks | none |

Every method returns `capabilities` (all false action flags except `readOnly: true`) and a `policy` string; none runs git, reads the filesystem, fetches a URL or writes to SQLite. No method returns a "now" timestamp, so two calls over unchanged recorded data are deep-equal (asserted in tests). The service only imports `createHash` (already-available `node:crypto`) and `basename`/`dirname` (`node:path`); the existing `export * from './variants.js'` in `packages/shall-product/src/index.js` already exposes the updated class, so `index.js` needs no change.

**Caps that remain true:** no real browser preview/rendering, no screenshot/runtime evidence, no URL fetch, no source/file-level diff, no git inspection, no merge-conflict detection, no worktree/branch/directory creation, no relink write, no adoption/merge/deploy execution, no approval persistence, no two-step confirm endpoint. `previewUrl`, `branch`, `commitRef` and evidence text are recorded metadata, not verified facts. The gate is "ready for human-led adoption", not an automated merge approval.

## 2. `candidatePreview(groupId, { variantId = null, requiredMetrics = null } = {})`

- Throws `variant group not found` for an unknown group, `variant not found in this group` for an unknown filter, and `requiredMetrics must be an array of known variant metrics` / `invalid required metric: X` for bad input. Works on selected/archived groups (read-only).
- `variantId` restricts output to one candidate; otherwise all candidates in existing `getGroup` order.
- `requiredMetrics` is canonicalised to `VARIANT_METRICS` key order and de-duplicated.
- Returns: `{ groupId, title, variantType, status, selectedVariantId, generatedFrom: 'recorded_metadata_and_measurements', requiredMetrics, variants[], capabilities, policy }`.
- Each `variants[]` card:
  - `id, label, status, agentName, providerName`
  - `source: { branch, commitRef, worktreeId }`
  - `worktree`: `{ linked, exists, id, state, active, branch, branchMatches, projectMatches, path, repositoryId, repositoryName }` from `worktrees`+`repositories` (nullable fields when unlinked/missing).
  - `preview: { url, recorded, runtimeChecked: false }` — **never fetched/rendered**.
  - `evidence`: `{ measurementCount, recordedMetrics[], missingMetrics[], subjectiveMetrics[], requiredMetrics[], missingRequiredMetrics[], evidenceComplete }`. `recordedMetrics`/`missingMetrics` use canonical metric order; `measurements[]` keeps the existing repository order (metric ASC, alphabetical: e.g. `test_coverage` before `usability`).
  - `measurements[]`: `{ id, metric, value, unit, higherIsBetter, subjective, evidence, measuredAt }`.
  - `gaps[]`: `{ code, message, metric? }` with codes
    `branch_missing`, `commit_ref_missing`, `worktree_not_linked`, `worktree_not_found`, `worktree_wrong_project`, `worktree_not_active`, `preview_not_recorded`, `no_measurements`, `required_metric_missing` (carries `metric`).
- `policy` starts: "Deterministic summary of recorded variant metadata and measurements only. No browser preview, URL fetch, source diff, merge, branch or worktree operation is performed."

## 3. `diffSummary(groupId, { baseVariantId, candidateVariantId = null, requiredMetrics = null } = {})`

- `baseVariantId` is required; `candidateVariantId` defaults to `group.selectedVariantId` **only**. Errors: `baseVariantId is required`, `base variant not found in this group`, `candidateVariantId is required unless the group has a selected variant`, `candidate variant not found in this group`, `base and candidate variants must be different`, plus the shared `requiredMetrics` validation.
- Evaluated metrics = canonical-order union of metrics recorded by base or candidate, plus any explicitly requested `requiredMetrics` (which can therefore produce `missing_both` rows). `requiredMetrics: []` gives the recorded union only.
- Returns: `{ groupId, title, variantType, groupStatus, base:{id,label,status}, candidate:{id,label,status}, requiredMetrics, metricDiffs[], summary, missingEvidence:{base[],candidate[]}, metadataDiff[], previews, sourceDiff, capabilities, policy }`.
- `metricDiffs[]` row: `{ metric, status, comparable, delta, better, higherIsBetter, unit, subjective, base, candidate }`
  - `status ∈ 'compared' | 'missing_base' | 'missing_candidate' | 'missing_both' | 'unit_mismatch' | 'direction_mismatch'`.
  - `delta = candidate.value - base.value` and `better ∈ 'candidate' | 'base' | 'tie'` are computed **only** when `status === 'compared'`; otherwise both are `null`. Unit mismatch (e.g. points vs hours) and direction mismatch (different `higherIsBetter`) never declare a winner.
  - `base`/`candidate` side: `{ id, value, unit, higherIsBetter, subjective, evidence, measuredAt }` or `null`.
  - `summary`: counts `{ compared, missingBase, missingCandidate, missingBoth, unitMismatch, directionMismatch }`.
- `missingEvidence.base` / `.candidate`: metric names missing on that side within the evaluated scope.
- `metadataDiff[]`: `{ field, base, candidate, changed }` for `status, agentName, providerName, branch, commitRef, worktreeId, previewUrl, notes`. This is string/metadata comparison only, not a code diff.
- `previews`: `{ base:{url,recorded,runtimeChecked:false}, candidate:{...}, runtimeCheck:'not_performed' }`.
- `sourceDiff`: `{ performed:false, changedFiles:null, reason:'No source snapshots or file-level diff artifacts are recorded for variants; no git diff was executed.' }`.

## 4. `adoptionReadiness(groupId, { variantId = null, requiredMetrics = null } = {})`

- Unknown group throws `variant group not found`; explicit unknown `variantId` throws `variant not found in this group`. If no `variantId` is given, the target is the recorded `selectedVariantId` (or `target: null` when nothing is selected). It never throws merely because selection/evidence is missing — it returns a blocked plan.
- **Required metrics:** `requiredMetricsSource` is `'explicit'` when the argument is non-null, else `'group_union'` where the default required set is every metric recorded on **any** candidate in the group (canonical order; a like-for-like completeness gate). Pass an explicit array (including `[]`) to narrow/waive. There is no persisted requirement policy.
- **Readiness:** `ready = blockers.length === 0`; `status = 'ready_for_manual_adoption' | 'blocked'`; `manualOnly: true`. Warnings never block.
- **`checks[]`** rows `{ id, status: 'pass'|'warn'|'block', message }`, in this order where applicable:
  - always: `group_not_archived`, `variant_selected`; after target resolution: `selection_decision_recorded`, `variant_eligible`, `measurements_recorded`, `required_metrics_recorded`, `measurement_evidence_present`, `commit_ref_recorded`, `branch_recorded`, `linked_worktree_state`, `preview_evidence`, `subjective_metrics_flagged`; always at end: `merge_conflicts_unverified` (warn), `preview_runtime_unverified` (warn).
  - `linked_worktree_state`: pass for an active linked worktree in the same project; warn when unlinked or when the linked worktree's branch differs from the recorded variant branch; block when the linked worktree is missing, belongs to another project, or is `released`/`abandoned`. `preview_evidence`: pass only for a recorded URL (still not fetched), warn when absent. `subjective_metrics_flagged`: warn listing subjective metrics. `measurement_evidence_present`: blocks if any recorded evidence text is blank.
- `blockers[]` / `warnings[]` are `{ code: check id, message }` copies of the corresponding checks. `requiredMetrics` (canonical) and `requiredMetricsSource` are returned.
- `manualSteps[]`: four ordered `{ order, action, performedBy: 'human', executed: false }` steps: clear blockers/re-evaluate; review decision + measurements + subjective flags; confirm isolated worktree at the recorded commit, run tests and inspect source diff manually; obtain explicit human approval and perform merge/adoption outside this service.
- `planDigest`: SHA-256 hex (`planDigestAlgorithm: 'sha256'`) over deterministic JSON of `groupId`, `groupStatus`, `selectedVariantId`, `targetId`, `requiredMetrics`, full worktree info (or null), all group decisions (`id, variantId, action, reason, actor, createdAt`), and target `status, branch, commitRef, worktreeId, previewUrl` + measurements (`id, metric, value, unit, higherIsBetter, subjective, evidence, measuredAt`). It changes when selection/decision/evidence/worktree state or required metrics change. **It is an integrity aid for detecting stale evidence, not a signature, capability token or authorization**; a future confirm endpoint must recompute readiness + digest and compare, not trust the client value.
- `target`: `{ id, label, status, branch, commitRef, worktreeId, previewUrl, measurementCount }` or `null`.
- **No mutation:** tests snapshot `getGroup`, `worktrees` and `decisions` around readiness calls and assert equality; `capabilities.mergePerformed`, `mergeConflictChecked`, `branchOperationsPerformed`, `worktreeCreated` are all false.
- **Freeze caveat:** existing behavior freezes a group once selected (`recordMeasurement`/`addVariant` reject); if the selected variant lacks metrics that others have, the default gate stays blocked because no service path can add evidence after selection. No reopen/unlock was added (out of scope).

## 5. `worktreeLinkPlan(groupId, { variantId = null, repositoryId = null, worktreeRoot = null } = {})`

- Target defaults to the recorded selection; otherwise `variantId` is required (`variantId is required unless the group has a selected variant`). Unknown target/repo errors: `variant not found in this group`, `repository not found in the explicit project` (repository must belong to the group's project). `worktreeRoot` must be an absolute POSIX path without `..` segments: `worktreeRoot must be an absolute path without parent segments`. It does not touch the filesystem.
- **Existing link path** (`target.worktreeId` set): returns `alreadyLinked:true`, `existingWorktree`, `repository` (from the worktree's repository or null), `branch.suggested = target.branch ?? existing.branch`, `worktreePath.suggested = existing.path`, `action:'none'` when active/same-project, else `'resolve_existing_link'` with blocker `linked_worktree_not_found | linked_worktree_not_active | linked_worktree_wrong_project`; `ready = blockers.length === 0`, `readyForManualCreation:false`.
- **No link path:** returns
  `{ groupId, projectId, variantId, label, alreadyLinked:false, action:'create_isolated_worktree', ready, readyForManualCreation,
     existingWorktree:null, repository:{id,projectId,name,defaultBranch,localPath}|null, repositoryOptions:[{id,name}],
     branch:{ suggested, source:'generated'|'recorded_variant_branch', collision, conflicts:{variants:[{id,label}],worktrees:[{id,state}]} },
     worktreePath:{ suggested|null, root|null, rootSource, collision, conflicts:[{id,state}], checkedOnFilesystem:false },
     commitRef, preview:{url,recorded,runtimeChecked:false,createsPreview:false}, blockers, warnings, capabilities, policy }`.
  - **Generated branch** (no recorded variant branch): `variant/<groupSlug>-<variantSlug>-<hash8>` where slugs are lowercase ASCII `[a-z0-9-]`, each truncated to 24 chars (fallback `variant` when empty/non-Latin after NFKD), and `hash8 = sha256(`${groupId}:${variantId}`).slice(0,8)`. If the variant already records a branch it is reused (`recorded_variant_branch`) and only validated.
  - **Branch collision:** recorded variants (same project, excluding target) and worktrees (repositories of the same project) with the same suggested branch → blocker `branch_collision` + `branch.conflicts` details. **Path collision:** any `worktrees.path` equal to the suggestion (DB UNIQUE) → blocker `worktree_path_collision` + `worktreePath.conflicts`. Path checks are store-only.
  - **Suggested path root:** explicit `worktreeRoot` (trailing slashes trimmed) → `rootSource:'explicit_worktreeRoot'`; else derived from the selected repository's `local_path`: `<dirname(local_path)>/.worktrees/<basename(local_path)>` → `rootSource:'derived_from_repository_local_path'`. `suggested = root/<groupSlug>-<variantSlug>-<hash8>`. If no repository is chosen yet (`repository_not_selected`) or `local_path` is missing/non-absolute and no root is supplied → blocker `worktree_root_unavailable` and `worktreePath.suggested:null`.
  - If `repositoryId` is omitted and the project has exactly one repository it is used; multiple repositories → `repository:null` + blocker `repository_not_selected` + `repositoryOptions`; none → blocker `no_repository`.
  - Other blockers: `unsafe_branch_name` (conservative subset of `git check-ref-format` rules: rejects control/space and special characters, `..`, `@{`, `//`, leading/trailing slash, leading `-`, dot-leading/`.lock` components and trailing dot). Warnings: `commit_ref_missing`, `preview_not_recorded`, always `not_checked_against_filesystem_or_git`.
- `ready`/`readyForManualCreation` are true iff `blockers.length === 0`. **Nothing is created, checked out, persisted or relinked**; `variants.worktree_id` is never updated and no worktree/branch row is inserted.

## 6. Suggested HTTP wiring for Lead (`apps/local-runtime/src/app.js`) — NOT implemented here

Follow the existing variants route style (explicit-group existence check, explicit-project check, `try/catch → productError`; `productError` maps `/not found/i` to 404 else 400):

```js
// helper for query metrics: 'usability,test_coverage' -> ['usability','test_coverage'] (null when absent)
app.get('/api/v1/variants/groups/:id/preview', (c) => {
  const g = variants.getGroup(c.req.param('id')); const projectId = c.req.query('projectId') ?? null;
  if (!g || (projectId && g.projectId !== projectId)) return c.json({ error: 'variant group not found in the explicit project' }, 404);
  try { return c.json(variants.candidatePreview(g.id, { variantId: c.req.query('variantId') || null, requiredMetrics: parseMetrics(c.req.query('requiredMetrics')) })); } catch (e) { return productError(c, e); }
});
app.get('/api/v1/variants/groups/:id/diff', /* baseVariantId, candidateVariantId?, requiredMetrics? → variants.diffSummary */);
app.get('/api/v1/variants/groups/:id/adoption-readiness', /* variantId?, requiredMetrics? → variants.adoptionReadiness */);
app.get('/api/v1/variants/groups/:id/worktree-plan', /* variantId?, repositoryId?, worktreeRoot? → variants.worktreeLinkPlan */);
```

- All four read-only methods are safe as GETs. **Do not add a POST "adopt/merge" route** from this slice; no such service method exists. Keep the existing POST `/select` and `note` saying selection is recorded only.
- Remember `requiredMetrics` must be an **array**; parse a comma-separated/repeated query param server-side, and treat empty string as absent. `worktreeRoot` is user-supplied display metadata only; pass it through `decodeURIComponent` via query parsing and expect a 400 for relative/`..` roots.
- Suggested API regression additions (in `apps/local-runtime/test/v5-variants-api.test.js`, Lead-owned): 200 for each route; 400 for missing `baseVariantId`, invalid metric, bad `worktreeRoot`; 404 for unknown group / project mismatch / foreign variant; snapshot `getGroup` + `worktrees` before/after GETs to prove no mutation; assert no adopt route is registered.

## 7. Suggested UI wiring for Lead (`apps/local-runtime/src/v3-client.js`) — NOT implemented here

- In `loadVariants()`, add per-group buttons next to **Compare**: `Preview`, `Diff`, `Readiness`, `Worktree plan` (same small-button row), with click delegation in the `state.view === 'variants'` handler. Fetch the new GET routes with `encodeURIComponent(groupId)` and render inside `openModal(...)` like `compareVariants()` or as a panel; existing modals/toasts must remain unchanged.
- **Preview modal:** per-candidate card showing label/status, `gaps[]`, worktree state, preview recorded/runtimeChecked, evidence counts / missing required metrics; callout "Recorded evidence only — no browser preview was executed or verified".
- **Diff modal:** base/candidate `<select>`s from `group.variants` (candidate default = selected variant), optional required metrics; render per-metric status pill (`compared`, `missing_*`, `unit_mismatch`, `direction_mismatch`), base/candidate values + units, `delta`/`better` only when `status==='compared'`, missing-evidence lists, `sourceDiff.performed === false` notice. Never compute an aggregate winner client-side.
- **Readiness modal:** status badge (`ready_for_manual_adoption` vs `blocked`), `checks` table, `blockers`/`warnings`, `requiredMetrics` + `requiredMetricsSource`, `manualSteps` with "human · not executed" labels, monospace `planDigest`. **No Adopt/Merge button**; text must state human-led only / no conflicts checked.
- **Worktree plan modal:** branch/path suggestion, `branch.source`, conflicts, blockers/warnings, repository select when `repositoryOptions.length > 1` (re-fetch with `repositoryId`), optional `worktreeRoot` input, copy-only affordance. Label "Suggestion only — nothing created; filesystem/git not checked".
- Accessibility: keep modal focus/Escape/return behavior used by existing `openModal`; announce async errors via existing `toast`. No HTML was changed in this task, so no browser/axe/UI QA was performed for these surfaces yet.

## 8. Tests and evidence (run in the assigned worktree)

| Command (cwd) | Result |
|---|---|
| `node --check packages/shall-product/src/variants.js` (worktree root) | OK |
| `node --test packages/shall-product/test/variants.test.js` (worktree root) | **9 tests, 9 pass, 0 fail** — 2 pre-existing + 7 new |
| `node --test test/*.test.js` (`packages/shall-product`) | **86 tests, 86 pass, 0 fail** |
| `node --test test/v5-variants-api.test.js` (`apps/local-runtime`) | **1 test, 1 pass, 0 fail** (existing API regression unchanged) |

Node v24.15.0. No migration/schema change, no new dependency, no change to `index.js`, `app.js`, `v3-client.js`, or shared docs.

New tests in `packages/shall-product/test/variants.test.js`:
1. `candidate preview summarises recorded evidence and labels every gap without executing anything`
2. `diff summary reports recorded deltas, missing evidence and incomparable measurements explicitly`
3. `adoption readiness blocks a draft or unmeasured candidate and exposes the manual-only plan`
4. `adoption readiness passes only after reasoned selection with measurements, commit and branch, and stays read-only`
5. `adoption readiness blocks inactive linked worktrees and archived groups while unlinked worktrees only warn`
6. `worktree link plan generates deterministic sanitized metadata and checks recorded collisions only`
7. `worktree link plan handles repository choice, explicit roots and existing links`

Coverage highlights: canonical metric ordering; all six diff statuses incl. unit/direction mismatch; `missing_both` via explicit required metrics; default candidate from selection; missing metadata gaps; selection/decision/measurements/commit/branch blockers; required-metric default (`group_union`) vs explicit override; subjective warning; inactive/released worktree block; unlinked warning; archived block; deterministic deep-equality and DB/read-only snapshots; digest changes with requirements/selection/evidence; generated slug sanitization and non-Latin fallback; recorded branch reuse + unsafe branch rejection; DB collision detection (variant branch in same project only, path, worktree branch); repository ambiguity/choice/foreign rejection; explicit root validation; existing active/released links; selected-default target.

## 9. Lead integration checklist

1. Merge/cherry-pick `swarm/variants-preview` (code commit `daa1e626f96e6d4c987679439cbe8d50ace43c56` plus this handoff commit).
2. Wire the four GET routes in `app.js` + API tests; wire the Variants view buttons/modals in `v3-client.js`.
3. Run full suite + browser/axe/responsive QA for new modals (not done here).
4. Update shared V5 docs only to the honestly wired level, e.g. "deterministic recorded-evidence preview summaries, measurement diffs with missing/uncomparable states, read-only adoption readiness gate, worktree link metadata plan — real preview rendering, source diffs, worktree creation, conflict resolution, merge/adoption still not implemented." Update test counts in README only from the integrated suite.
5. Optional follow-ups (outside this slice): persisted required-metric policy; reopen/unlock path for frozen groups; real git diff/worktree creation behind approval; two-step confirm consuming `planDigest`; UI rendering of previews/screenshots; Arabic labels and manual a11y for new modals.

## 10. Remaining limits / honest gaps

- Still no real browser preview execution, rendering, screenshot evidence or runtime URL availability check; `previewUrl` is metadata only and is never fetched.
- No source/filesystem diff, git inspection, merge-conflict detection, conflict resolution, component merge or automatic execution.
- No worktree/branch/directory creation and no write-back/relink; `worktreeLinkPlan` is metadata only, checks collisions against SQLite rows only (not the filesystem/git refs/remotes), and uses a conservative branch-name subset, not full `git check-ref-format`.
- `adoptionReadiness` does not verify tests passed, commits exist, previews are live, or evidence is true/current; subjective metrics are only warned. It cannot make a frozen selected group gain missing measurements.
- `planDigest` is deterministic SHA-256 integrity metadata, not signed/authenticated authorization; no confirm/approval endpoint or persistence exists.
- No HTTP/API/route changes, no UI/DOM changes, no migration, no browser QA, no Arabic localisation, no shared roadmap/register/README updates in this worker scope.
