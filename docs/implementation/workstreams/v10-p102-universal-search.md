# V10 P1-02 / V7-A2-09 — Universal Search pure core

**Status:** BUILT · FIXTURE_TESTED — pure deterministic core and tests only. **No runtime wiring, HTTP route, persistence, `index.js` re-export, UI, embedding/vector index or semantic search.**

**Task:** SW-354/P1-02 · **Timeline tree (assigned):** `tree-5b69afa374319480` (timeline tools unavailable in this worker session; parent owns updates)
**Branch:** `swarm/v10-p102-universal-search` · **Base:** `18d11cf` (`18d11cfd8603742e1ed071cfe2d645b4ca2296bf`) · **Worktree:** `.worktrees/worker-354-universal-search`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-02; `docs/implementation/V7_REQUIREMENTS_REGISTER.md` V7-A2-09; V7.1 architecture reassessment P1-2 area (Chat/Tasks daily path) and lead task brief.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/universalSearch.js` | NEW — pure Universal Search: bilingual folding, authorization before indexing, scoring, groups, snippets/highlights, suggestions, stable digests |
| `packages/shall-product/test/universalSearch.test.js` | NEW — 17 tests covering EN/AR/tashkeel/typo/rank/filters/isolation/recent/empty/redaction/digest/purity |
| `docs/implementation/workstreams/v10-p102-universal-search.md` | NEW — this handoff |

No `app.js`, migration, `index.js`, `package.json`, runtime adapter, UI, scheduler, provider or plugin file was touched. The module is not imported anywhere yet.

> **Import now (direct file, no package export change):**
> `import { buildUniversalSearchIndex, searchUniversalSearch, universalSearch } from '@shall/shall-product/src/universalSearch.js';`

## 2. Public API

```js
import {
  UNIVERSAL_SEARCH_SCHEMA,          // 'shall.universalSearch.result.v1'
  UNIVERSAL_SEARCH_INDEX_SCHEMA,    // 'shall.universalSearch.index.v1'
  UNIVERSAL_SEARCH_VERSION,         // 1
  UNIVERSAL_SEARCH_CATEGORIES,      // projects, chats, tasks, prompts, templates, files, memory, plugins
  UNIVERSAL_SEARCH_CATEGORY_ALIASES,
  UNIVERSAL_SEARCH_CATEGORY_LABELS, // { en, ar } per category
  UNIVERSAL_SEARCH_FIELD_WEIGHTS,
  UNIVERSAL_SEARCH_MATCH_KINDS,     // exact_field, phrase, exact, prefix, token, typo
  UNIVERSAL_SEARCH_SORTS,           // relevance, recent
  UNIVERSAL_SEARCH_DEFAULTS,
  UniversalSearchError,             // error.code is stable, e.g. universalSearch/invalid-index
  normalizeSearchText,              // NFKD + Arabic/English folding; exported for adapter reuse
  tokenizeSearchText,               // normalized tokens
  redactSecrets,                    // bounded pattern redaction; also exported for adapter reuse
  isRecordAuthorizedForUniversalSearch,
  buildUniversalSearchIndex,
  searchUniversalSearch,
  universalSearch,
} from './packages/shall-product/src/universalSearch.js';

const index = buildUniversalSearchIndex({
  records,
  workspaceId: 'ws-1',
  user: 'user-1',                 // string, or { id } / { userId }; or pass userId
  workspaceMembers: ['user-1'],   // OPTIONAL membership fact; when passed, member check fails closed
  now: '2026-12-23T00:00:00Z',    // optional injected clock; OR clock: () => Date.now()
});

const result = searchUniversalSearch(index, 'invoice', {
  categories: ['projects', 'files'], // or category:'project' / filters:{ categories:[...] }
  types: ['project'],                // or type:'project'
  projectIds: ['project-1'],         // or projectId
  tags: ['finance'],                 // or tag
  updatedWithinDays: 7,              // or recentDays; needs injected now/clock (or builtAt)
  sort: 'relevance',                 // 'recent' also supported
  limit: 20, offset: 0,
  now: '2026-12-23T00:00:00Z',       // optional search clock; falls back to index.builtAt only
});

// Same as build + search, with the optional clock resolved once for both phases.
const oneShot = universalSearch({
  records, workspaceId: 'ws-1', user: 'user-1', query: 'invoice', categories: ['projects'],
});
```

### 2.1 Index input contract

`buildUniversalSearchIndex({ records, workspaceId, user|userId, workspaceMembers?, workspaceMemberIds?, now?, clock? })`

- `records` must be an array. Non-object rows are skipped. Rows are read only through the closed field allowlist in §4 and the ACL fields in §3.
- `workspaceId` and a user id are required; invalid/missing values throw `universalSearch/invalid-workspace` / `invalid-user`.
- Unknown index options throw `universalSearch/invalid-options`.
- `now` and `clock` are optional and mutually exclusive. A `clock` function is called once per build; the resolved instant becomes `index.builtAt`. With neither, `builtAt` is `null`.
- `workspaceMembers` / `workspaceMemberIds` is optional. When supplied it is an array of user-id strings or `{ id }`/`{ userId }` objects; if it does not contain the principal user, the returned index is empty (zero entries, zero counts, empty vocabulary) — fail closed. When omitted, the caller is asserting the workspace membership fact.
- Authorized active records are validated (id, category, duplicate `category+id`). An unsupported category, missing id or duplicate id throws `universalSearch/invalid-record` / `universalSearch/duplicate-record`. Unauthorized/deleted records are skipped before this validation, so they cannot break or reveal anything.

### 2.2 Search option contract

`searchUniversalSearch(index, query, options?)` takes a string `query` (default `''`); a non-string throws `universalSearch/invalid-query`. Empty, whitespace-only and punctuation-only queries return an empty result (`total: 0`) without dumping records or recent items.

Allowed filters (top-level or inside `options.filters`, not both for the same filter/alias):

| Filter | Values | Semantics |
|---|---|---|
| `categories` / `category` | category name or array; aliases accepted (`project`, `chat`, `file`, `memories`, `plugin`, …) | OR within the list; unknown category throws `universalSearch/invalid-category` |
| `types` / `type` | string or array | OR; case-folded equality against record `type` (default: singular category) |
| `projectIds` / `projectId` | string or array | OR; records without a matching `projectId` are excluded |
| `tags` / `tag` | string or array | OR; normalized tag must exist on the record (tags + keywords) |
| `updatedWithinDays` / `recentDays` | integer 1..3650 | record `updatedAt` (fallback `createdAt`) must be ≥ `now − days`; records without a valid timestamp are excluded |

- Supplying both alias forms or both a top-level filter and the same filter in `filters` throws `universalSearch/invalid-filter`.
- `limit` integer 1..100 (default 20), `offset` integer 0..1,000,000 (default 0). Invalid values throw `invalid-limit` / `invalid-offset`.
- `sort` is `relevance` (default) or `recent`; other values throw `invalid-sort`.
- Unknown top-level/filter option names throw `universalSearch/invalid-options`.
- Optional `user`/`userId`/`workspaceId` on the search call re-checks the bound principal. A mismatch returns an empty result with `denied: true`: zero counts, no groups/results, no suggestions. The index itself is bound to the principal built into it.
- `now`/`clock` are optional for ordinary search. They are **required** for `updatedWithinDays` unless the index was built with a clock (in which case `index.builtAt` is the fixed reference time); otherwise it throws `universalSearch/missing-clock`. Supplying both, or an invalid value, throws `universalSearch/invalid-clock`.

### 2.3 Result shape (`shall.universalSearch.result.v1`)

```
{
  schema, version, query, normalizedQuery, queryTruncated,
  workspaceId, userId, denied,
  filters: { categories, types, projectIds, tags, updatedWithinDays },
  sort, limit, offset,
  total, returned, hasMore,
  categoryCounts: { projects, chats, tasks, prompts, templates, files, memory, plugins },
  groups: [ { key, labels:{en,ar}, count, total, results:[ranked result] } ],
  results: [ ranked result ],
  suggestions: [ { term, suggestions: [authorized vocabulary terms] } ],
  empty, generatedAt, digest
}
```

A ranked result contains `rank`, `id`, `category`, `type`, `title`, `workspaceId`, `projectId`, `score`, `matchType`, `coverage`, `matchedTokenCount`, `queryTokenCount`, `matchedFields`, `reasons[]`, `snippet`, `highlights`, `tags`, `createdAt`, `updatedAt`, and only the present optional display fields `path`, `publisher`, `mimeType`, `extension`, `model`, `scope`, `url`.

- `reasons[]`: `{ field, kind, queryTerm, matchedTerm, weight }` — exact evidence for why the item matched. Kinds: `exact_field`, `phrase`, `exact`, `prefix`, `token`, `typo`.
- `total` counts **authorized, filtered** matches before pagination. `categoryCounts` counts the same authorized set by category. `returned` is the page size; `hasMore = offset + returned < total`.
- `groups` are built from the ranked page in first-appearance order; each group has `count` (page items in that group) and `total` (all authorized matches in that category). Group labels are `{en, ar}`.
- `snippet`: `{ field, text, highlights: [{start,end,term}], truncatedStart, truncatedEnd }`. `text` is redacted, original-cased field text with a bounded context window (160 chars plus ellipses); `highlights` offsets index into `snippet.text`.
- `highlights` (top-level): title token hit offsets into `result.title`; `term` is the normalized matched token.
- Offsets are JS UTF-16 code units — the same unit as `String.prototype.slice`.
- `query` is the redacted, trimmed query. `normalizedQuery` is folded with surrounding punctuation trimmed. `queryTruncated` is true when the 500-char / 16-token cap applied.
- `digest` is `sha256:<64 hex>` over canonical sorted-key JSON of the result without `digest`; it is a reproducibility aid, not a keyed/MAC authenticity seal.
- The index and result are deeply frozen; inputs are never mutated.

### 2.4 Index shape (`shall.universalSearch.index.v1`)

`{ schema, version, builtAt, principal:{workspaceId,userId}, workspaceId, userId, recordCount, counts, entries, vocabulary, digest }`

- `entries` are sorted by fixed category order then id; they contain only authorized, non-deleted/non-revoked records with sanitized/redacted `fields` (`{ text, norm, tokens }`) and safe metadata.
- `counts` and `recordCount` count only authorized entries. No skipped/denied/deleted count exists.
- `vocabulary` is the sorted set of normalized authorized tokens (id field excluded) used for suggestions.
- `digest` is `sha256:<64 hex>` over canonical sorted-key JSON of the index core; record-list order does not change it.

### 2.5 Error codes

`UniversalSearchError.code` ∈ `invalid-options`, `invalid-workspace`, `invalid-user`, `invalid-workspace-members`, `invalid-clock`, `invalid-query`, `invalid-index`, `invalid-record`, `duplicate-record`, `invalid-category`, `invalid-limit`, `invalid-offset`, `invalid-sort`, `invalid-filter`, `missing-clock`. All errors are thrown, never returned; none contain an unauthorized record's content.

## 3. Authorization boundary (fail closed, before index/return)

`buildUniversalSearchIndex` applies, in order, workspace id → deleted/revoked → user ACL → category/record validation → tokenization/indexing. `searchUniversalSearch` additionally re-checks the optional principal identity against `index.principal` and returns `denied: true` with an empty result on mismatch.

**ACL fields read from a record** (all optional unless stated):

- `workspaceId` must equal the index `workspaceId`. There is no cross-workspace index or wildcard.
- **Deleted/revoked** if `deleted === true` or `revoked === true`, `deletedAt`/`revokedAt` is non-empty, or `status` is `deleted|revoked|trashed|purged|removed` (case-insensitive).
- **Deny list:** `deniedUserIds`, `blockedUserIds`, `deniedUsers` — a match always denies.
- **Allow list:** `allowedUserIds`, `authorizedUserIds`, `sharedWithUserIds`, `sharedWith`, `allowedUsers` (string or array of ids or `{id}`/`{userId}`). If the property is present, the principal must be in the list; an empty array denies everyone.
- **`restricted: true`** denies unless the principal was explicitly matched by the allow list (owner alone is not enough).
- **`visibility`** (default workspace when missing/null): `workspace|team|shared|organization|public` → workspace visible subject to the allow/deny lists; `private|personal` → owner or allow list; `restricted|confidential|secret` → allow list only; any other or non-string value → deny.
- **Owner ids:** `ownerUserId`, `ownerId`, `createdByUserId`, `createdBy`, `userId`.
- `workspaceMembers` (build option) is an additional membership gate; when supplied without the user the index is empty.

**No-leak invariants (tested):**

- Unauthorized, restricted, private, other-workspace, deleted and revoked records never enter `entries`, `counts`, `recordCount`, `vocabulary`, suggestions or the digest — their ids, titles, bodies and existence/counts are absent from `JSON.stringify(index)`.
- The result's `total`, `categoryCounts`, groups, suggestions and digest count only authorized matches. A denied principal call gets zero counts and no suggestions.
- Raw bodies from unauthorized records are never read/indexed. Only `fields.text` (redacted) is kept; the raw record object is never returned or embedded.
- Files are metadata-only: `content`, `body`, `text` on a `files` record are never read or indexed. Fields for files are exactly id/title/description/tags/path/mimeType/extension.
- Secret-like display text is redacted **before** tokenization/index storage; snippets/highlights/reasons/digest therefore cannot echo the raw value. Patterns include PEM private keys, Bearer/Basic/Authorization values, OpenAI/Stripe-like keys, GitHub/Slack/Google/AWS token shapes, JWTs, URL userinfo, and `password|secret|token|api_key|credential=…` assignments. Query echo is redacted with the same function. Records whose id looks secret-like are skipped rather than indexed in clear.

## 4. Fields, normalization and scoring

### 4.1 Categories and allowed fields

| Category | Fields (after the always-present `id`) | Default type | Labels en/ar |
|---|---|---|---|
| `projects` | title, description, tags, body, path | project | Projects / المشاريع |
| `chats` | title, description, tags, body | chat | Chats / المحادثات |
| `tasks` | title, description, tags, body | task | Tasks / المهام |
| `prompts` | title, description, tags, body, model | prompt | Prompts / المطالبات |
| `templates` | title, description, tags, body, model | template | Templates / القوالب |
| `files` | title, description, tags, path, mimeType, extension (metadata only) | file | Files / الملفات |
| `memory` | title, description, tags, body, scope | memory | Memory / الذاكرة |
| `plugins` | title, description, tags, body, capabilities, publisher | plugin | Plugins / الإضافات |

Raw key aliases: title←`title|name|label`; description←`description|summary|subtitle`; tags←`tags` + `keywords` (string or string array); path←`path|filePath|relativePath|fileName|filename`; body←`body|content|text|markdown` plus category extras (chats: `lastMessage|lastMessagePreview|messagePreview|preview`; prompts: `prompt|instructions`; templates: `prompt|instructions|template`; tasks: `details|notes`; memory: `value|fact`); mimeType←`mimeType|mime`; model←`model|modelId`; scope←`scope|scopeRef` (string); publisher←`publisher|packagePublisher`; capabilities from string/string array. `title` falls back to `id`. `type` defaults to the singular category (lower-cased); filters compare that string. `projectId` accepts string/number `projectId` or a string `project`. Unknown record keys are never read or copied. Extra record fields (raw `body`, `content`, `token`, `metadata`, …) never appear in a result or index field.

Dates: `createdAt|created_at|created`; `updatedAt|updated_at|updated|modifiedAt|lastActivityAt|last_active_at` (falls back to created). Valid ISO/epoch/Date inputs become canonical ISO; invalid/missing becomes `null` (missing timestamps sort last and are excluded by the recency filter). Display field text is redacted, control-char/whitespace normalized and capped at 4,000 chars. Tags are redacted; tag filter keys are folded.

### 4.2 Folding (English + Arabic, no translation)

`normalizeSearchText`: Unicode NFKD; remove Arabic tashkeel/diacritics, Quranic marks, tatweel and invisible bidi/zero-width marks; unify alef variants (`أ إ آ ٱ` → ا), alef maqsura/farsi ya → ي, ta marbuta → ه, hamza carriers, keheh → ك; Arabic-Indic (٠–٩) and Persian (۰–۹) digits → ASCII; lowercase; strip combined marks/accent folds; normalize curly quotes; collapse whitespace. English accents fold (`Résumé` → `resume`). Tokenization keeps internal `. / : - _` identifiers and also exposes word parts (so `approval` matches `approval-workflow` with kind `token`). This is folding/matching in either script — **not** query translation or a morphological stemmer beyond the named variants/Arabic `ال` article handling.

### 4.3 Weights and match qualities

Field weights: id 8, title 12, description 4, tags 7, body 2, path 5, mimeType 2, extension 3, model 2, scope 1, capabilities 5, publisher 2.

Match qualities against a normalized term (or its document/query part):

| Kind | Rule | Quality |
|---|---|---|
| exact | equal whole token, or equal after symmetric Arabic `ال` stripping | 1.0 / 0.93 |
| prefix | doc token starts with query (query-prefix), or query starts with doc (query-longer) | 0.72 / 0.50 |
| token | exact/prefix via a token part (e.g. query `workflow` vs `approval-workflow`) | pair quality × 0.8 query part × 0.85 doc part |
| typo | bounded restricted Damerau-Levenshtein: query length 4–6 allows 1 edit, ≥7 allows 2 | 0.55 (1 edit) / 0.42 (2 edits) |
| phrase | quoted phrase, or the whole multi-token query, appears as a contiguous token/part sequence | bonus `fieldWeight × 0.75` |
| exact_field | normalized field equals normalized query | bonus `fieldWeight × 2` |
| prefix (field) | normalized field starts with query (≥3 chars) | bonus `fieldWeight × 0.6` |

- Query tokens are normalized, de-duplicated, and capped at 16 unique tokens (500-char cap; `queryTruncated`). Matching is OR across query tokens: any match returns the record; ranking rewards full coverage.
- For each query token the token score uses that token's **best field contribution** (best field weight × quality); phrase/field bonuses are added, then multiplied by `0.5 + 0.5 × coverage` where `coverage = matchedUniqueQueryTokens / queryTokens`. `score` is rounded to 6 decimals.
- `matchType`: `exact_field` if any; else `phrase` if any; else the heaviest `reason.weight` (ties by kind priority exact > prefix > token > typo). All contributing kinds remain listed in `reasons`.
- Quoted phrases add a phrase bonus; they do **not** exclude partial-token matches (OR semantics). Multi-token unquoted queries also get the whole-sequence phrase candidate. Hyphenated tokens are compared by their parts for phrase contiguity.
- Stability/tie-break: `relevance` = score desc → `updatedAt` desc (missing last) → fixed category order → id asc → type asc. `recent` = `updatedAt` desc → score desc → same stable tie-break. String comparison is code-unit order, not locale-dependent. Reversing the input records yields the same ordered results and digests.
- Suggestions use only the authorized index vocabulary: for each query token absent from the vocabulary, up to 3 terms are chosen by normalized article/prefix/bounded-typo similarity then lexical order. Empty query and denied results return no suggestions. Id-field tokens are excluded from the suggestion vocabulary.
- Snippets pick the best matched non-title/id field (by field weight), then title, then id; the window is 160 chars with word-boundary trimming and ellipses. Highlight terms are normalized matched tokens, offsets are into the returned text. `highlights` holds title hits only; snippet hits live in `snippet.highlights`.

## 5. Tests and verification

**Commands (all run in the assigned worktree, cwd scoped):**

```bash
node --test test/universalSearch.test.js                       # 17 pass / 0 fail
npm test                                                       # shall-product package: 1380 pass / 0 fail
npm test --workspaces --if-present                             # 26 workspaces; 3547 tests, 3492 pass, 0 fail, 55 skipped; exit 0
npm run secret-scan                                            # passed: 1592 tracked text files, 0 findings
node --check packages/shall-product/src/universalSearch.js
```

**New test file: 17 tests, 17 pass, 0 fail** — covers: bilingual normalization (Arabic tashkeel/letter variants/digits/English accents); empty/blank/punctuation queries; English score ordering with exact-field/title/description/body and reasons; prefix/compound-token/phrase scoring; bounded EN/AR typo tolerance and authorized vocabulary suggestions; Arabic/Arabic-digit grouping labels; category/type/project/tag filters and pagination; bounded snippets/highlight offsets; authorization before indexing with unauthorized/restricted/private/denied/deleted/revoked sentinels and zero counts; deleted/revoked exclusion even for the owner; files metadata-only non-searchability; secret redaction across index/snippet/highlights/reasons/query echo/digest; recent sort and `updatedWithinDays` with injected clock and missing-clock error; stable tie-break/digests/frozen outputs/input non-mutation; one-shot API + clock called once; invalid input error codes; source-purity scan (no wall clock, randomness, fs, network, env, timers, require; only `node:crypto` import).

**Verification result log:**

| Check | Result | Evidence |
|---|---|---|
| `node --test test/universalSearch.test.js` | PASS 17/17 | Node v24.15.0, duration ~0.2s |
| `npm test` (packages/shall-product) | PASS 1380/1380 | `ℹ tests 1380`, `ℹ pass 1380`, `ℹ fail 0` |
| `npm test --workspaces --if-present` | PASS — exit 0 | 26 workspaces, 3547 tests, 3492 pass, **0 fail**, 55 skipped (opt-in/conditional); package `shall-product` 1380 pass |
| `npm run secret-scan` | PASS | 1592 tracked text files, 0 findings (current tree only) |
| `node --check packages/shall-product/src/universalSearch.js` | PASS | syntax |

## 6. Limits and explicit non-goals

- **Pure core only.** Not wired into `apps/local-runtime`, no route, no UI/search palette, no store table, no persistence or migration, no index.js export, no authentication proof. The caller supplies records and ACL facts; the module does not identify or authenticate a principal.
- **Authorization snapshot.** The index is built for one workspace + user. ACL/revocation changes after build need a rebuild; token matching cannot revalidate live grants. `searchUniversalSearch` only rechecks the optional identity against the bound principal.
- **Caller-owned data contract.** No loader/adapter is included; records must be mapped into the documented shape. The closed allowlist means fields outside it (e.g. arbitrary metadata) are not searchable. Nested chat messages/attachments are not enumerated (only the record's indexed body/title/description/tags).
- **Files are metadata-only.** File content is never read/indexed; metadata fields only (title/description/tags/path/mime/extension).
- **Lexical only.** No embeddings, vector index, semantic similarity, LLM/ranking model, synonyms, stop-word removal or cross-language translation. Folding matches English and Arabic scripts, but an English query does not translate to Arabic (and vice-versa).
- **Fuzzy/OR behavior.** Any query token may match; typo tolerance is bounded (query len 4–6 → 1 edit, ≥7 → 2; no typo below 4) and can yield lower-ranked partial matches. Quoted phrases boost, not gate. Scores are fixed heuristics, not calibrated probabilities. Query dedupe/16-token/500-char caps apply.
- **Secret redaction is pattern-based best effort, not DLP.** Unrecognized secret shapes can pass; do not send secrets to the index. Secret-looking ids are skipped. The plain `sha256:` digest is for reproducibility/equality, not tamper-proof authentication.
- **Recency has no implicit wall clock.** Without an injected now/clock (or a clock-built index), recency filtering throws; `generatedAt`/`builtAt` are `null`. With no search clock but a clock-built index, the index's `builtAt` is the fixed reference. `recent` sorting is timestamp-based and works without a clock. No "recent items for empty query" behavior: empty query returns zero.
- **Bounded sizes/limits:** field 4,000 chars, query 500 chars/16 tokens, snippet 160 chars, limit max 100, offset max 1,000,000, updatedWithinDays 1..3650, id max 200 chars. Suggestion vocabulary is the authorized index only. Large corpora are scanned linearly per query; no pagination index/cursor or cache is persisted.
- **Not a revocation fan-out or audit log.** No analytics, audit events, telemetry, filesystem, network, timers, randomness, environment or process reads. Only `node:crypto` (SHA-256) is imported. Tests prove source purity and input immutability.

## 7. Recommended integration path (not done here)

1. Add an adapter that maps existing products (projects, chats/tasks, prompts/templates, files metadata, memory, plugins) onto records with workspaceId + ACL fields (or a fail-closed mapping from existing list authorization).
2. Reuse `normalizeSearchText` / `redactSecrets` only if a shared helper is desired later (additive change outside this slice).
3. Wire a runtime projection/route that builds the per-user index from authorized rows, exposes category/type filters and the reasons/snippet/highlight fields, and rebuilds/purges on ACL/deletion/revocation changes.
4. Add a UI palette consuming `groups`, `reasons`, `snippet`, `highlights`, `suggestions`; add E2E for RTL Arabic and empty-state.
