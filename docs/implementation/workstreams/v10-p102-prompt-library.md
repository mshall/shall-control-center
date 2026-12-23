# V7.1 P1-02 — Prompt Library pure core (templates, versions, branching, drafts, scoped search)

> **Status:** **BUILT · FIXTURE_TESTED — pure in-memory module and tests only. No runtime, UI, HTTP route, persistence, scheduler or `index.js` export. Not wired. P1-02 remains Partial.**
> **Branch:** `swarm/v10-p102-prompt-templates` · **Base:** `ca45ae987d1f1e3a9fadbada551f551aa44a1624` · **Worktree:** `.worktrees/worker-349-prompt-templates`
> **Task:** `SW-349/P1-02` · **Parent tree reference:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
> **Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-02; `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` V7-A2-08 (Prompt Library and conversation branching), V7-A2-09 (Universal Search with authorization, filters and reasons); `docs/implementation/V7_REQUIREMENTS_REGISTER.md` V7-A2-08.

This slice supplies the deterministic core a future Prompt Library UI/runtime can wire to: reusable templates with typed-ish variables and a plain-text preview, append-only versions with content hashes and parent lineage, edit/diff/branch/fork/restore-as-new, autosaved draft snapshots that survive a serialization round trip, and a lexical universal prompt search that is workspace-authorized. It does **not** touch the existing `prompt_revisions` concept (different tables/columns), the queue, Goals, the scheduler, the DB, the API or any client UI.

> **Import now:** `import { createPromptLibrary } from '@shall/shall-product/src/promptLibrary.js';`
> **Not wired:** no file imports this module. No `index.js` re-export was added (new files only).

---

## 1. Scope files (exactly three NEW files, nothing else)

| File | Change |
|---|---|
| `packages/shall-product/src/promptLibrary.js` | NEW — pure deterministic prompt library core: built-in + owner templates, content normalization/validation, literal render/preview, immutable content-addressed versions, deterministic diff, branch/fork/restore-as-new, lineage tree, autosave drafts, snapshot restore with hash verification, scoped universal prompt search (English/Arabic/typo), injected clock, credential heuristic |
| `packages/shall-product/test/promptLibrary.test.js` | NEW — 19 top-level tests: built-ins, normalization/preview, validation, secret rejection, render/no-execution/defaults, missing variables, immutable versions + clock, diff, restore-as-new, branch/fork lineage, English search, Arabic search, typos, authorization scope, pure search helper, draft autosave + snapshot/restart, snapshot tamper rejection, clock/error handling, purity/determinism |
| `docs/implementation/workstreams/v10-p102-prompt-library.md` | NEW — this handoff |

No existing file was modified. No `index.js`, route, OpenAPI, migration, scheduler, client, package manifest, test harness or other doc changed. No merge, push or main-branch edit.

---

## 2. Model

The library is an in-memory deterministic object built by `createPromptLibrary(options)`; the caller supplies an injected clock and owns the instance. `snapshot()` produces a JSON-safe frozen record for persistence/restart and `restorePromptLibrary` / `createPromptLibrary({ snapshot })` rebuilds the same state.

| Record | Shape (all deeply frozen when returned) |
|---|---|
| Template identity | `{ schema: 'shall.promptLibrary.template.v1', templateId, workspaceId, ownerId, builtin, currentVersionId, versionCount, createdAt, updatedAt, createdBy, updatedBy, forkedFrom }`; read views add `currentVersion` |
| Version (immutable content snapshot) | `{ schema: 'shall.promptLibrary.version.v1', versionId, templateId, workspaceId, versionNumber, parentVersionId, origin, contentHash, title, body, variables, category, tags, aliases, preview, createdAt, createdBy, message, restoredFromVersionId, forkedFrom }` |
| Variable definition | `{ name, label, required, description, defaultValue, example }` (`label` defaults to the name, `required` defaults to `true`, nullable `defaultValue`/`example` are `null`) |
| Draft (mutable autosave snapshot) | `{ schema: 'shall.promptLibrary.draft.v1', draftId, templateId, workspaceId, ownerId, baseVersionId, title, body, variables, category, tags, aliases, contentHash, revision, createdAt, savedAt, cursor }` |
| Snapshot | `{ schema: 'shall.promptLibrary.snapshot.v1', version: 1, capturedAt, templates: [...], versions: [...], drafts: [...] }` — sorted deterministically |

`origin` values: `create` (v1), `edit` (new version from the current head), `branch` (new version from any existing version in the same template), `restore` (new version copying an older version), `fork` (version 1 of a new template, with `parentVersionId` pointing at the source version in the source template). `PROMPT_VERSION_ORIGINS` is exported.

**Parent lineage is append-only.** `parentVersionId` is never rewritten. A fork's version 1 has an external parent in another template and `forkedFrom: { templateId, versionId }`; `restoredFromVersionId` records what a restore copied. Every edit/branch/restore/fork creates a new version; older versions stay in `history()` byte-for-byte unchanged and frozen.

**Content hash.** `contentHash` is lowercase SHA-256 hex over canonical JSON (object keys sorted at every level, array order kept) of `{ title, body, variables, category, tags, aliases }` only — never timestamps, ids, messages, parent links or the derived preview. `tags` and `aliases` are normalized/sorted; `variables` keep declared order. `verifyPromptVersionContentHash(version)` recomputes it.

**Ids.** Auto template ids are `pt_` + 16 hex from a deterministic seed (workspace, owner, clock time, title; collision retry); version ids are `pv_` + 16 hex from `(templateId, versionNumber, contentHash, createdAt)`; default draft ids are `pd_` + 16 hex from `(workspaceId, ownerId, templateId | 'new')`. With the same call sequence and same injected clock, ids, hashes, snapshots and search results are identical. Callers may supply stable `templateId`/`draftId` values (validated identifier charset).

---

## 3. Public API

### Constants / errors

- Schema strings: `PROMPT_LIBRARY_SCHEMA` (`shall.promptLibrary.v1`), `PROMPT_LIBRARY_VERSION` (`1`), `PROMPT_TEMPLATE_SCHEMA`, `PROMPT_VERSION_SCHEMA`, `PROMPT_DRAFT_SCHEMA`, `PROMPT_RENDER_SCHEMA`, `PROMPT_DIFF_SCHEMA`, `PROMPT_SEARCH_SCHEMA`, `PROMPT_TREE_SCHEMA`, `PROMPT_SNAPSHOT_SCHEMA`.
- `BUILTIN_WORKSPACE_ID = 'builtin'`, `BUILTIN_PROMPT_CREATED_AT = '2026-01-01T00:00:00.000Z'`, `BUILTIN_PROMPT_TEMPLATES` (frozen definitions for 4 templates), `PROMPT_VERSION_ORIGINS`, `PROMPT_CONTENT_FIELDS`.
- `PROMPT_CATEGORIES` — suggested categories (`general`, `writing`, `engineering`, `planning`, `research`, `communication`, `translation`); validation accepts any lowercase slug-shaped category, the list is not a closed enum.
- `PROMPT_LIBRARY_LIMITS` — title 160, body 12,000 chars, 24 variables, variable name 48, value/default/example 4,000, label 80, description 240, 12 tags (32 chars), 12 aliases (120), message 240, actor/ids 80, query 300, default search limit 20, max 50, preview 240.
- `PROMPT_SEARCH_FIELD_WEIGHTS` — `{ title: 5, aliases: 3.5, tags: 3, body: 1 }`; `PROMPT_SEARCH_TYPO_TOLERANCE` — `{ minLengthForTypo: 4, lengthForTwoEdits: 8 }`.
- `PromptLibraryError` — `.name === 'PromptLibraryError'`, `.code`, `.details`.

### Factory / instance

```js
const lib = createPromptLibrary({
  clock: () => new Date(),   // OR now: '2026-12-23T00:00:00.000Z' | epochMs | Date
  // builtins: true (default) — omit/true seeds the read-only built-ins; false = empty library
  // snapshot: <snapshot from snapshot()> — restore instead of seeding built-ins
});
```

`createPromptLibrary` / `restorePromptLibrary(snapshot, options)` **require** an injected clock: missing → `missing_clock`; invalid value/throw/non-function → `invalid_clock`. With both `clock` and `now`, `clock` wins. The clock is read exactly once per mutating operation and per `snapshot()`; never for reads. If the clock throws or returns an invalid date the error is `invalid_clock`. `options.builtins: false` yields an empty library.

| Method | Behaviour |
|---|---|
| `createTemplate(input)` | New owner template + immutable version 1. `input`: `{ templateId?, workspaceId, ownerId, title, body, variables?, category?, tags?, aliases?, createdBy?, message? }`. `variables` omitted → derived in placeholder order from title+body; an explicit `[]` allows a variable-free prompt. Returns a template view. Rejects `workspaceId: 'builtin'` (`workspace_reserved`), duplicate id (`duplicate_template_id`). |
| `editTemplate(templateId, patch = {}, meta = {})` | Append a new version from the current head with any subset of the six content fields; `meta`: `{ by?, message? }`. Unknown patch field → `invalid_patch`. Built-in → `builtin_read_only`. Returns the updated view. |
| `branchVersion(templateId, fromVersionId, patch = {}, meta = {})` | Append a new version whose `parentVersionId` is `fromVersionId` (any version of the same template, not only the head); it becomes the current head, the old branch remains in history. |
| `forkTemplate(templateId, fromVersionId, overrides = {}, meta = {})` | Create a **new owner template** whose version 1 has `parentVersionId = fromVersionId` and `forkedFrom` set. Overrides: content fields + `templateId`, `workspaceId`, `ownerId`. Forking a built-in requires an owner `workspaceId` (`workspace_required`) and an `ownerId` or `meta.by` (`owner_required`). |
| `restoreVersion(templateId, versionId, meta = {})` | Append a new version copying the target's content. `parentVersionId` = previous current head, `restoredFromVersionId` = target, `origin = 'restore'`. Does not rewrite or delete anything. Built-in → `builtin_read_only`. |
| `compareVersions(fromVersionId, toVersionId)` | Returns `diffPromptVersions(from, to)` (see below). Missing version → `version_not_found`. |
| `getTemplate(templateId, { authorizedWorkspaceIds? })` | View or `null`. When `authorizedWorkspaceIds` is supplied, owner templates from other workspaces return `null`; built-ins remain visible. |
| `getVersion(versionId, { authorizedWorkspaceIds? })` | Frozen version or `null` (same authorization behavior). |
| `history(templateId)` | Frozen array of all versions for the template, ordered by `versionNumber` ascending. |
| `lineage(versionId)` | Root → leaf array of `{ versionId, templateId, versionNumber, parentVersionId, origin, contentHash, createdAt }` following `parentVersionId` across templates. |
| `versionTree(templateId)` | `{ schema, templateId, currentVersionId, rootVersionIds, leafVersionIds, nodes: [{ versionId, versionNumber, parentVersionId, externalParentVersionId, origin, contentHash, title, createdAt, isCurrent, isLeaf, childVersionIds }], edges: [{ fromVersionId, toVersionId, kind }] }`. Same-template edges only; a fork root exposes its source via `externalParentVersionId`. |
| `listTemplates({ authorizedWorkspaceIds?, workspaceId?, ownerId?, category?, tag?, includeBuiltin? })` | Deterministically sorted (`createdAt`, then `templateId`) frozen views. With `authorizedWorkspaceIds`, other owner workspaces are excluded. `includeBuiltin` defaults true. `workspaceId` narrows owner templates but built-ins remain unless `includeBuiltin:false`. |
| `search(query, options)` | Scoped universal prompt search — `options.authorizedWorkspaceIds` is **required** (see §6). |
| `autosaveDraft(input)` | Save/update a draft snapshot (see §7). |
| `getDraft(draftId, { authorizedWorkspaceIds? })` | Draft or `null`; optional workspace authorization check. |
| `listDrafts({ authorizedWorkspaceIds?, workspaceId?, ownerId?, templateId? })` | Frozen drafts sorted by `savedAt` desc then `draftId`. |
| `discardDraft(draftId, { authorizedWorkspaceIds? })` | `true` if removed, else `false` (idempotent, auth-aware). |
| `snapshot()` | Frozen JSON-safe snapshot of templates, versions and drafts; `capturedAt` from the injected clock. |
| `verifyIntegrity()` | `{ ok, errors: [{ code, ...id }] }`: recomputes version content hashes + previews, checks parent/template references and draft hashes. |

### Pure exports

| Export | Purpose |
|---|---|
| `normalizePromptTemplateContent(input)` | Validate/normalize content → frozen `{ title, body, variables, category, tags, aliases }`; throws `PromptLibraryError`. |
| `validatePromptTemplateContent(input)` | Non-throwing `{ ok, errors: [{ code, field, message }], value }` (value is `null` when invalid). |
| `extractPromptVariables(text)` | Ordered unique `{{name}}` placeholder names. |
| `renderPromptTemplate(templateLike, values = {}, options = {})` | Literal render result (see §4). |
| `previewPromptTemplate(...)` | Same render result, always non-strict (missing variables return an honest `ok:false` result). |
| `buildPromptPreview(content)` | Bounded plain-text preview (≤240 chars, `…` when truncated). |
| `computePromptContentHash(content)` / `verifyPromptVersionContentHash(version)` | Content addressing and verification. |
| `diffPromptVersions(fromVersion, toVersion)` | Deterministic field + LCS line diff (see §5). |
| `normalizePromptSearchText(value)` / `tokenizePromptSearchText(value)` | English/Arabic matching normalization and word tokens. |
| `searchPromptIndex(entries, query, options)` | The pure scoped scorer underneath `lib.search` (hydrated current heads). |
| `detectPotentialSecrets(value)` | Returns credential pattern kinds found (`openai_key`, `github_token`, `aws_access_key`, `google_api_key`, `slack_token`, `jwt`, `private_key`, …) — never the matched value. |
| `createPromptLibrary(options)` / `restorePromptLibrary(snapshot, options)` | Factory and restore. |

`searchPromptIndex` entry shape: `{ templateId, versionId, workspaceId, builtin, title, body, category, tags, aliases, preview, variables, createdAt, updatedAt }`.

---

## 4. Render and preview — literal only, never executed

`renderPromptTemplate(templateView | version | content, values, { strict? })` returns a frozen DTO:

```js
{
  schema: 'shall.promptLibrary.render.v1',
  ok: true | false,
  title: string | null,
  text: string | null,
  variables: { used: [...], missing: [...], unused: [...], unknown: [...] },
  errors: [{ code: 'missing_variable' | 'invalid_variable_value' | 'variable_value_too_long', variable?, message }],
  preview: true,
  executed: false
}
```

Rules:

- Placeholders are `{{name}}` in **title and body**; names are Unicode letters/digits/underscore, starting with a letter or underscore. Malformed placeholder syntax → `malformed_placeholder` at content validation.
- Declared variables not present in title/body are listed in `variables.unused` (still valid; no error). Values keys that are not declared are listed in `variables.unknown` and ignored.
- Value resolution: supplied value (string/number/boolean only) → else `defaultValue` → else missing. Required missing or blank-after-trim → `missing_variable`; optional missing becomes the empty string; optional blank is allowed. Objects/functions/getters are rejected as `invalid_variable_value` **without invoking their methods**. Value allocation is capped at 4,000 chars (`variable_value_too_long`).
- If any error: `ok:false`, `text:null`, `title:null`; no partial/fabricated output. With `{ strict: true }` a `PromptLibraryError` with `.code === 'render_failed'` is thrown and `.details.errors` / `.details.missingVariables` are populated.
- Substitution is one literal pass by a replacer function: `$&`, `` $` ``, `${...}`, backticks, `{{other}}` inside a supplied value are inserted verbatim and never re-expanded. Nothing is passed to `eval`, `Function`, a shell, a model, a tool, a renderer or a network. The DTO's `preview:true`, `executed:false` marks this explicitly. There is no conditional/loop template language.
- `preview` stored on a version is derived at creation: `example` else `defaultValue` else the literal placeholder, whitespace collapsed, ≤ 240 chars with a trailing `…`. It is not part of the content hash and is verified on snapshot restore.
- All DTOs returned by the module are deeply frozen; inputs are never mutated.

---

## 5. Versions, diff, branch / fork / restore

- **create** → version 1 (`origin:'create'`, `parentVersionId:null`).
- **edit** → next `versionNumber`, parent = previous head, `origin:'edit'`.
- **branch** → next `versionNumber`, parent = chosen `fromVersionId` (must belong to the same template), `origin:'branch'`; the source branch's later versions stay in history. `versionTree` reports both leaves; only the last-created version is `isCurrent`.
- **restore** → next `versionNumber`, parent = current head, `origin:'restore'`, `restoredFromVersionId` = old version, content hash equals the old version's hash. History grows by one; nothing prior changes.
- **fork** → a new template with its own v1 (`origin:'fork'`, `versionNumber:1`) whose parent is the source version in another template; `forkedFrom` set on template and version. `lineage()` walks across templates; `versionTree()` reports it as a root with `externalParentVersionId`.

Built-ins (`builtin === true` / workspace `builtin`) reject edit, branch and restore with `builtin_read_only`; fork is the supported copy-on-write path. Template/version lookups return `null` for unknown ids; mutations and `compareVersions`/`lineage`/`versionTree` throw `template_not_found` / `version_not_found` / `version_template_mismatch` / `lineage_broken` / `lineage_cycle` as applicable.

`diffPromptVersions(from, to)` (also `lib.compareVersions(fromId, toId)`) returns:

```js
{
  schema: 'shall.promptLibrary.diff.v1',
  from: { versionId, templateId, versionNumber, contentHash, createdAt },
  to:   { …same fields… },
  identical, changedFields,                    // order: title, body, variables, category, tags, aliases
  fields: {
    title: { changed, from, to },
    body: { changed, ops: [{ op: 'equal'|'delete'|'insert', text, fromLine|null, toLine|null }], stats: { added, removed, unchanged } },
    variables: { changed, added: [def], removed: [def], changedDefinitions: [{ name, from, to }], before, after },
    category: { changed, from, to },
    tags: { changed, added, removed, before, after },
    aliases: { changed, added, removed, before, after }
  },
  stats: { changedFields, addedLines, removedLines, unchangedLines },
  summary
}
```

The body diff is a deterministic LCS line diff over `\n`-split lines (ties delete first); `stats.addedLines/removedLines` count body lines. Identical versions give `identical:true`, `changedFields:[]` and summary `No content changes.`.

---

## 6. Scoped universal prompt search

`lib.search(query, options)` / `searchPromptIndex(entries, query, options)`:

**Mandatory scope:** `options.authorizedWorkspaceIds` must be an array of non-empty strings; absent/non-array → `authorization_scope_required`. It is the **only** source of allowed owner workspaces. Scope filtering happens before query tokens, scoring, `total`, `facets` and `limit`:

1. Owner templates in workspaces not in the set are removed from `visible` and are never scanned.
2. Built-ins (`builtin === true` or workspace `builtin`) are shared and visible unless `includeBuiltin:false`.
3. Optional `workspaceId` narrows owner content to that workspace. If it is not authorized (and not `builtin`), the query returns `scope.denied:true`, `reason:'workspace_not_authorized'`, `total:0`, empty `results` and empty `facets` — no count, alias, category or tag leaks. A built-in shares its visibility across authorized workspaces; when `workspaceId` is set, built-ins remain visible unless `includeBuiltin:false`.
4. `facets.categories` / `facets.tags` are computed from the authorized visible scope (before text/category/tag filters); they never mention an unauthorized workspace's content.
5. `getTemplate`/`getVersion`/`getDraft` and `listTemplates`/`listDrafts` accept the same optional `authorizedWorkspaceIds` and filter/return `null` accordingly.

> **Trust boundary:** the core does not authenticate a user. The host must pass the viewer's actual authorized workspace ids (from its authorization layer) and must not expose the raw `authorizedWorkspaceIds`-less admin reads to untrusted callers. Within that contract the search path is strictly scoped.

**Fields searched:** current version's `title`, `body`, `tags`, `aliases` (body is indexed for matching; search results never include full body, only the stored bounded `preview`). Field weights: title 5, aliases 3.5, tags 3, body 1.

**Normalization** (`normalizePromptSearchText`, applied to query and fields only — displayed titles keep their original form): NFKD; remove Arabic tashkeel/tatweel and all combining marks; unify alef variants (أ/إ/آ/ٱ → ا), alef maqsura/farsi ya → ي, ta marbuta → ه, ؤ → و, ئ → ي, farsi keheh → ك; Arabic-Indic and Persian digits → ASCII; lowercase English; unify curly quotes; collapse whitespace. Tokens are `[\p{L}\p{N}]+`. Arabic query tokens get light definite-article/`و` prefix forms (e.g. `الكود` ↔ `كود`).

**Matching (per query token, all tokens must match):** exact token > prefix (either direction, ≥3 chars) > Damerau-Levenshtein typo with a bounded tolerance (1 edit for tokens ≥4 chars, 2 edits for ≥8 chars; short tokens exact only). Matches add `weight × factor` (`exact 1`, `prefix 0.7`, `typo 0.55`, slightly less for distance 2). Bonus: normalized query phrase in title +6 / aliases +3 / tags +2 / body +1; exact normalized title equality +4. Query is trimmed/capped at 300 chars; empty/whitespace query returns `total:0`, `reason:'empty_query'`.

**Options:** `authorizedWorkspaceIds` (required), `workspaceId?`, `includeBuiltin?` (default true), `category?` (string or array, OR), `tags?` (string or array, all must be present), `limit?` (clamped 1..50; default 20).

**Result:** `{ schema:'shall.promptLibrary.search.v1', query, normalizedQuery, tokens, scope:{authorizedWorkspaceIds, workspaceId, includeBuiltin, denied}, filters:{category, tags, limit}, total, limit, results, facets:{categories:[{value,count}], tags:[{value,count}]}, reason }`. Each result: `{ rank, templateId, versionId, workspaceId, builtin, title, category, tags, aliases, preview, score, matchedFields, matchedTokens:[{ token, field, kind:'exact'|'prefix'|'typo', distance }], updatedAt }`. Ordering: score desc → `updatedAt` desc → `templateId` asc → `versionId` asc; deterministic. `total` counts all matched authorized entries before `limit`. Frozen DTOs; no entries are mutated.

This is the prompt-template slice of Universal Search only; it does not search messages, files, goals or any other entity and it never selects, opens or executes a template.

---

## 7. Draft autosave, snapshot, restart

`lib.autosaveDraft(input)` accepts incomplete content so typing is never lost:

```js
input = {
  draftId?, templateId?, workspaceId, ownerId, baseVersionId?,
  title?, body?, variables?, category?, tags?, aliases?,
  cursor?: { field: string | null, offset: integer >= 0 }
}
```

- With no `draftId`, the id is deterministic for `(workspaceId, ownerId, templateId ?? 'new')` — the same owner/template autosaves into the same draft. Explicit `draftId` is allowed (validated identifier).
- First save: `revision:1`, `createdAt === savedAt` (injected clock), `baseVersionId` defaults to the template's current head (or `null` for a new-template draft). Template drafts must match the template's workspace (`workspace_mismatch`); an explicit `baseVersionId` must belong to the template.
- Subsequent saves: `revision + 1`, `savedAt` updated, `createdAt` kept, `contentHash` recomputed. Omitted content fields keep the previous snapshot value; `cursor` is stored if provided. Older state is only available via earlier snapshot/files; this method overwrites the current draft snapshot.
- Blank title/body is allowed; body newlines are normalized (`\r\n` → `\n`); title collapses whitespace; tags/aliases/variables are validated. `contentHash` = SHA-256 of the canonical draft content (same function as template content).
- Ownership is enforced: an existing `draftId` can only be updated with the same workspaceId+ownerId (`draft_owner_mismatch`) and cannot change `templateId` (`draft_template_mismatch`).
- `listDrafts`/`getDraft`/`discardDraft` accept `authorizedWorkspaceIds` and filter accordingly.
- **Autosave + restart:** `snapshot()` includes drafts; JSON serialization then `restorePromptLibrary(snapshot, { clock })` (or `createPromptLibrary({ snapshot, clock })`) restores templates, versions, drafts, hashes and structural integrity; `getDraft(id)` deep-equals the pre-restart draft and the next `autosaveDraft` continues at `revision + 1`. `restorePromptLibrary` ignores `builtins` — the snapshot is authoritative.

Draft content is not secret-scanned (so autosave never rejects user typing); templates are. Do not store credentials in prompts or drafts. Draft → published version is not a separate method: the caller takes the draft fields and calls `createTemplate`/`editTemplate` (or `branchVersion`), which apply validation.

---

## 8. Snapshots, integrity, determinism

- `snapshot()` = frozen `{ schema:'shall.promptLibrary.snapshot.v1', version:1, capturedAt, templates, versions, drafts }`; arrays sorted deterministically (templates by createdAt/templateId, versions by templateId/versionNumber, drafts by draftId). `capturedAt` comes from the injected clock. Two identical runs/clock → deep-equal snapshots.
- Restore validates schema/version, unique template/version/draft ids, template→version references, `versionCount` vs history, contiguous version numbers from 1, parent/restored references, origin membership, content/preview hashes, draft content hashes, and draft template references. Tampered content or preview → `snapshot_hash_mismatch`; malformed shape/reference → `invalid_snapshot`. On success the new library passes `verifyIntegrity()`.
- Restore is verified for integrity, **not** signed: a party who can rewrite a snapshot and recompute all hashes can forge it. Snapshots carry no secret and are not an authorization credential. Do not treat content hashes as MACs.
- `verifyIntegrity()` re-checks the live in-memory state without mutating it.
- No IO: no wall clock, timers, randomness, filesystem, network, `process.env`, database, UI. The module's only import is `node:crypto` (SHA-256); the purity test enforces this statically and by identical-run comparison.

---

## 9. Built-in templates (read-only, shared)

`BUILTIN_PROMPT_TEMPLATES` has 4 synthetic-content templates in workspace `builtin`, owner `builtin`, `createdAt = 2026-01-01T00:00:00.000Z` (independent of the caller clock); all have English + Arabic aliases where useful:

| templateId | Title | Category | Variables | Tags |
|---|---|---|---|---|
| `builtin.summarize` | Summarize a document | writing | source, audience, length (optional, default) | summary, reading, writing |
| `builtin.code-review` | Review a code change | engineering | language, diff | code-review, review, quality |
| `builtin.plan-outline` | Draft a plan | planning | goal, constraints (default), horizon (default) | plan, outline, planning |
| `builtin.ar-email-draft` | صياغة رسالة إلى جهة | communication | language (default العربية), recipient, purpose | email, صياغة, كتابة |

Built-ins can be read/searched/forked, never edited/branched/restored. Built-in content uses only synthetic examples (no real people, companies, documents or credentials). The `builtin` workspace id is reserved for callers (`workspace_reserved`).

---

## 10. Validation and limits (selected error codes)

`PromptLibraryError.code` values: `missing_clock`, `invalid_clock`, `invalid_options`, `invalid_template`, `invalid_title`, `invalid_body`, `invalid_variables`, `undeclared_variable`, `malformed_placeholder`, `invalid_category`, `invalid_tags`, `invalid_aliases`, `potential_secret`, `invalid_templateId`, `invalid_workspaceId`, `invalid_ownerId`, `workspace_reserved`, `workspace_required`, `owner_required`, `duplicate_template_id`, `template_not_found`, `version_not_found`, `version_template_mismatch`, `builtin_read_only`, `invalid_patch`, `invalid_values`, `render_failed`, `invalid_draft`, `invalid_draftId`, `draft_owner_mismatch`, `draft_template_mismatch`, `workspace_mismatch`, `authorization_scope_required`, `invalid_version`, `invalid_content`, `invalid_state`, `lineage_cycle`, `lineage_broken`, `invalid_snapshot`, `snapshot_hash_mismatch`.

Notable rules: title 1..160 chars after whitespace collapse; body 1..12,000 chars (newlines normalized, NUL rejected, trimmed); variables ≤24, unique, each declared placeholder must exist in title or body; an unused declaration is allowed; category defaults to `general`; tags lowercase/dedupe/sorted, aliases trimmed/dedupe/sorted; template content (title/body/variable fields/tags/aliases) that matches a high-confidence credential pattern is rejected with `potential_secret` and the error never echoes the matched value. The detector is a heuristic (7 patterns), not a vault or a replacement for secret scanning.

`search` limit is clamped; unknown/absent limit uses default 20; invalid `authorizedWorkspaceIds` list or non-array → `invalid_options` (missing → `authorization_scope_required`). `parse` of unknown fields is strict for patches (reject), permissive for extra `meta` keys (ignored).

---

## 11. Tests and verification (evidence)

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/promptLibrary.test.js` | **19 tests, 19 pass, 0 fail** |
| `npm test -w packages/shall-product` | **1369 tests, 1369 pass, 0 fail, 0 skipped** |
| `npm test` (all workspaces) | **3510 tests, 3457 pass, 53 skipped, 0 fail** |
| `npm run secret-scan` | **passed: 1578 tracked text files, 0 findings** (run after staging the three new files) |

Requirements → tests map:

| Requirement | Covering test(s) |
|---|---|
| built-in + owner templates; title/body/variables/category/tags/preview | `built-in templates are deterministic, read-only and shared from every authorized scope`; `template creation normalizes title/body/variables/category/tags/aliases and builds a bounded preview` |
| render variables, missing variable, preview never executes | `render substitutes title and body literally once, applies defaults, reports unknowns and never executes`; `render reports missing required variables honestly and strict mode throws render_failed` |
| validation / no secret content | `validation rejects malformed content with structured PromptLibraryError codes`; `secret-like template content is rejected defensively without echoing the credential` |
| immutable versions, contentHash/parentVersionId/createdAt, injected clock | `versions are immutable content-addressed records created from the injected clock` |
| edit creates new revision + compare diff | `diff reports field changes and a deterministic body line diff` |
| restore older as new revision, never rewrite | `restore older version appends a new revision; no existing version is rewritten` |
| branch/fork lineage | `branching from an older version preserves parent lineage; forks create new templates with lineage` |
| search English / Arabic / typos | `search covers English title, body, tags and aliases with reasons and deterministic order`; `search normalizes Arabic diacritics, alef forms, ta marbuta and light prefixes`; `search tolerates bounded English typos and transpositions but rejects distant gibberish` |
| authorized workspace scope, never unauthorized content | `search authorizes by workspace before scoring, totals, facets, list and lookup`; `pure search helper enforces scope and does not mutate entries` |
| draft autosave snapshot/restart | `draft autosave snapshots increment revisions and survive a JSON snapshot restart` |
| snapshot integrity / tamper | `snapshot restore verifies content hashes and rejects tampered or malformed snapshots` |
| clocks, invalid inputs, determinism/purity | `clock is mandatory and invalid inputs fail closed with structured error codes`; `the module is pure: no ambient clock, filesystem, network, randomness, timers or process access` |

Test data is entirely synthetic (template titles/bodies, workspace ids `ws-a/ws-b`, owners `owner-1/owner-2`, fake credential-like token built at runtime only to exercise the rejection heuristic). No real person, company, document, account, secret or medical data is used.

> **Verification side effect noted:** running the full workspace Node test suite rewrote the tracked fixture `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (existing unrelated app-bundle-updater test). It was restored with `git checkout --` before staging and is **not** part of this change. The scoped change is only the three NEW files.

---

## 12. Limits / not done (honest boundaries)

- **Not wired:** no runtime adapter, HTTP route, auth middleware, DB schema/migration/repository, client UI, scheduler pin, `index.js` export, or conversation-branching integration. P1-02 remains **Partial**; V7-A2-08 / V7-A2-09 stay Pending until the host wires and tests the real user path.
- **Authorization is a caller-supplied contract:** the core filters by `authorizedWorkspaceIds` but does not authenticate or authorize users; callers must not expose un-scoped admin reads (`authorizedWorkspaceIds` omitted) to untrusted callers.
- **In-memory, single-instance:** no concurrency control, locking, revision conflict detection (two autosaves simply overwrite in sequence), event log or persistence. `snapshot`/restore is the persistence seam; host must serialize writes.
- **Lexical search only:** normalization + prefix + bounded Damerau-Levenshtein over title/body/tags/aliases; no embeddings, semantic index, cross-entity Universal Search, snippets, highlights or typo suggestions UI. Facets are scope-derived (not query-derived).
- **Draft publish and scheduler pinning** are not separate methods in this slice; the host composes `autosaveDraft` with `createTemplate`/`editTemplate`. Favourites/examples UI, sharing controls and conversation branch-at-message are not in this slice.
- **Hash is not a signature/MAC**, and the credential detector is heuristic only. Templates reject credential-looking text; drafts do not (to avoid losing typing).
- **Performance:** linear in-memory scan over current heads per query; diff is O(linesA × linesB) LCS; limits bound what is stored/searched but no benchmark has been run (not claimed).
- **Templates are immutable content records;** editing a built-in requires fork (by design). No template deletion or garbage collection exists in this slice.
- **No `index.js` re-export** by scope decision (new files only).

---

## 13. Reproduce locally

```bash
# from the worktree root
node --test packages/shall-product/test/promptLibrary.test.js
npm test -w packages/shall-product
npm test
npm run secret-scan
git status --short          # expect only the three NEW files in prompt-library scope
```

Expected `git status --short` for this change:

```text
?? docs/implementation/workstreams/v10-p102-prompt-library.md
?? packages/shall-product/src/promptLibrary.js
?? packages/shall-product/test/promptLibrary.test.js
```

No servers, ports, databases or background jobs were started for this slice.
