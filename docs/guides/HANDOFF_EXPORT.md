# Vanthor — handoff export and status: manual DeepSeek handoff API

> **Status: service API + HTTP routes + UI export wired.** `HandoffService.exportMarkdown/summary/importResult(replace)` live in `packages/shall-providers/src/discovery.js` with tests in `packages/shall-providers/test/discovery.test.js`. `apps/local-runtime/src/app.js` exposes `GET /api/v1/handoffs/summary?projectId=…`, `GET /api/v1/handoffs/:id/export?projectId=…` (JSON or `download=1` Markdown), and passes `replace` on import; the handoff UI has **Export Markdown** and explicit replacement. No migration is required. Handoffs remain **manual and owner-initiated** — export and summary never claim or perform automated provider execution.

## What is in scope

| Method | Purpose |
| --- | --- |
| `HandoffService.exportMarkdown(id, { projectId })` | Build a bounded, project-scoped, portable Markdown export of one handoff, with filename, MIME type, byte count and SHA-256. |
| `HandoffService.summary(projectId)` | Project-scoped status counts and latest stored timestamps over **all** handoffs of that project. |
| `HandoffService.importResult(id, { projectId, resultText, replace })` | Existing import rules, plus idempotent identical re-import and an explicit `replace: true` guard for changed text. |

Unchanged: `create`, `get`, `list`, `cancel`. There is deliberately **no** reopen/reprepare method: an imported handoff stays terminal (`cancel` still refuses it), and a cancelled handoff stays closed to result import. `create` and `get`/`list` keep their existing shapes and limits.

## `exportMarkdown(id, { projectId })`

```js
import { HandoffService, HANDOFF_EXPORT_MIME, HANDOFF_EXPORT_MAX_BYTES } from '@shall/shall-providers/discovery';

const svc = new HandoffService(db);
const {
  filename,   // 'shall-handoff-<id>.md' (unsafe filename characters replaced with '_')
  mime,       // HANDOFF_EXPORT_MIME === 'text/markdown; charset=utf-8'
  markdown,   // the complete Markdown document
  bytes,      // Buffer.byteLength(markdown, 'utf8')
  sha256,     // lowercase hex SHA-256 of the UTF-8 markdown bytes
} = svc.exportMarkdown(handoffId, { projectId });
```

- **Explicit ownership check.** `projectId` is required. The handoff must exist **and** have `project_id === projectId`, otherwise the call throws `handoff not found in the explicit project`. A missing `projectId` throws `projectId is required to export a handoff`.
- **Any status exports.** `ready`, `imported` and `cancelled` handoffs can be exported; the current status is written into the document.
- **Deterministic.** The document contains only stored record fields and stored timestamps — no export-time stamp. Exporting an unchanged record twice returns an identical result (same `markdown`, `bytes` and `sha256`). `sha256` lets a caller detect post-export changes to the record: any status/result/timestamp change produces a new hash.
- **Read-only.** Export performs no writes and records no audit event.
- **Bounded, never truncated.** If the finished document would exceed `HANDOFF_EXPORT_MAX_BYTES` (`1_000_000` bytes of UTF-8), the call throws `handoff export exceeds the 1000000 byte limit (<bytes> bytes)`. The stored handoff is untouched. An imported result can be up to 500,000 characters, so result-heavy exports stay inside the limit in normal use; a very large task prompt can exceed it and is refused rather than cut off.

### Document layout

1. H1 title beginning `# Manual handoff —`, followed by the handoff id in an inline code span.
2. A blockquote notice: **“Manual handoff — no automation.”** It states that the runtime did not execute the task in the provider, does not claim automated access, and that the owner carries the task over by hand and imports the result explicitly.
3. **Details** — handoff id, format (`shall-handoff-v1`), status, provider, mode, project id, project name, created at, updated at, imported at. Missing stored values read `not recorded`; no value is invented. An unimported handoff reads `Imported at: not imported`.
4. **Task** — the owner-authored task, verbatim, in a fenced code block.
5. **Instructions** — numbered list; each instruction is rendered as an inline code span. If the stored package has none, the section says so.
6. **Scope warning** — the stored scope warning, verbatim, in a fenced code block.
7. **Imported result** — present only when a result is stored: a short provenance sentence and the result text verbatim in a fenced code block. Otherwise the section says `No result has been imported for this handoff.`
8. A closing note describing what the exporter did and did not add.

The stored `shall-handoff-v1` package is the source for task, instructions, scope warning, format, provider, mode, project name and package `createdAt`; the `agent_handoffs` row is the source for status and `created_at`/`updated_at`/`imported_at`. If `package.createdAt` is absent the row `created_at` is used.

### Markdown safety and content boundaries

- **Only allow-listed fields are rendered.** The exporter reads the task-package object and row fields explicitly listed above. It never renders `projects.repo_path`, `repo_url`, workspace ids/names, filesystem or user paths, provider session data or credentials. It does not dump the raw package JSON.
- **Code fences grow around embedded backticks.** Verbatim task, scope warning and result text are wrapped in a fence of ``max(3, longest backtick run inside the text + 1)`` backticks, with the closing fence on its own line. Text containing triple-backtick or longer runs therefore cannot close the block and inject Markdown, links or HTML into the document.
- **Single-line metadata is neutralised.** Project name, provider, mode, ids and timestamps are rendered inside inline code spans whose delimiter is also longer than any embedded backtick run. Newlines and repeated whitespace collapse to one space and control characters are stripped, so a stored project name cannot open a heading, link, table or HTML block. The tests cover a project name containing a backtick, a newline and `## injected`.
- **No automatic secret redaction.** The task, instructions, scope warning and imported result are exported **as stored**. If the owner or the provider pasted a secret, token, cookie or personal path into that text, it appears in the export. The exporter adds no host, credential or session data of its own, but it cannot reliably detect secrets inside owner-supplied text: review the document before sharing it. Auto-redaction is not claimed.
- **No automation claim.** The only provider-related assertion is the manual workflow notice. Export does not contact a provider, open an app or run a model.

### Example

```js
const exported = svc.exportMarkdown('ho_1234abcd-5', { projectId: 'proj_alpha' });
// exported.filename -> 'shall-handoff-ho_1234abcd-5.md'
// exported.mime     -> 'text/markdown; charset=utf-8'
// exported.markdown starts with '# Manual handoff — `ho_1234abcd-5`'
```

Excerpt of the generated Markdown:

> **Compatibility note (stable identifiers).** The generator emits the canonical product name **Vanthor** in its manual-handoff notice. The notice and field layout below match the current `HandoffService.exportMarkdown` output; the handoff id and timestamps are illustrative. The stored format keeps the stable `shall-handoff-v1` identifier, and the `shall-handoff-*.md` filename prefix is unchanged. These are stable compatibility identifiers, not legacy display copy; changing the wire format or filename prefix needs a code-owner migration.

`````
# Manual handoff — `ho_1234abcd-5`

> **Manual handoff — no automation.** This document records an owner-initiated, interactive handoff exported from Vanthor. Vanthor did not execute this task in the provider and does not claim automated access to it. The owner opens the provider, carries the task over by hand and imports the result explicitly.

## Details

- **Handoff id:** `ho_1234abcd-5`
- **Format:** `shall-handoff-v1`
- **Status:** `imported`
- **Provider:** `deepseek`
- **Mode:** `ask`
- **Project id:** `proj_alpha`
- **Project name:** `Alpha`
- **Created at:** `2026-01-01T10:00:00.000Z`
- **Updated at:** `2026-01-01T10:05:00.000Z`
- **Imported at:** `2026-01-01T10:05:00.000Z`

## Task

The owner-authored task is reproduced verbatim below.

````
Review the architecture.
```js
const sample = "embedded fence";
```
````

## Instructions

1. `Open the provider application and start a new conversation in the intended project context.`
2. `…`
`````

If the task or result contains plain lines equal to the generated fence, the fence is longer than that line, so it cannot close the block.

## `summary(projectId)`

```js
svc.summary('proj_alpha');
// {
//   projectId: 'proj_alpha',
//   total: 3,
//   counts: { ready: 1, imported: 1, cancelled: 1 },
//   latest: {
//     createdAt: '2026-01-02T00:00:00.000Z',
//     updatedAt: '2026-01-06T00:00:00.000Z',
//     importedAt: '2026-01-04T00:00:00.000Z',
//   },
// }
```

- `projectId` is required (`projectId is required for a handoff summary`).
- `counts` always has the three keys `ready`, `imported`, `cancelled`, each starting at `0`.
- `total` counts **all** stored handoffs for the project. Unlike `list()`, which returns at most the latest 100, the summary aggregates every row (tested above 100).
- `latest.createdAt`, `latest.updatedAt` and `latest.importedAt` are `MAX()` of the stored ISO timestamps over that project's rows, or `null` when no row has that timestamp. They are never filled with the current time or any placeholder. An empty or unknown project returns zero counts and three `null` timestamps — the method does not validate project existence (consistent with `list()`; the HTTP layer can decide to return 404).
- Project-scoped: rows of other projects never affect counts or timestamps.
- Read-only: no writes, no audit events.

## `importResult(id, { projectId, resultText, replace })` — audit-safe re-import

Existing rules are unchanged: explicit `projectId` ownership, `cancelled` handoffs refuse import, non-empty `resultText` is required, and text over 500,000 characters is rejected.

| Situation | Result |
| --- | --- |
| First import | Stores text, sets `status='imported'`, sets `imported_at`/`updated_at`, writes audit event `handoff.result_imported` with `{ id, projectId, chars, sha256, replaced: false }`. |
| Already imported, **identical** `resultText` | Returns the existing view. No update, no new audit event; `imported_at`/`updated_at` stay unchanged. |
| Already imported, **different** text, no `replace: true` | Throws `handoff already has an imported result; pass replace: true to replace it`; stored result and audit trail are unchanged. |
| Already imported, different text, `replace: true` | Replaces the text, refreshes `imported_at`/`updated_at`, writes `handoff.result_imported` with `{ id, projectId, chars, sha256, replaced: true, previousSha256 }`. |
| Cancelled, with or without `replace: true` | Throws `cannot import a cancelled handoff` (unchanged). |

`replace` must be the boolean `true`; any other value leaves the guard in place.

> **Integration note for the HTTP layer (not yet done):** the existing `POST /api/v1/handoffs/:id/import` route passes only `{ projectId, resultText }`, so a second import with **different** text now returns an error instead of silently overwriting the stored result. Once the lead wires it, forward `replace: body.replace === true` to restore an explicit replacement path. Identical re-imports keep working without changes.

## HTTP / UI wiring — NOT done in this increment

There are **no new HTTP endpoints and no UI controls** for export or summary yet; only `HandoffService` methods and unit tests exist. `apps/local-runtime/src/app.js` and `apps/local-runtime/src/shell.js` are untouched. Suggested wiring for the lead, to be implemented there:

- `GET /api/v1/handoffs/summary?projectId=…` → `handoffs.summary(projectId)`. Register it before the existing `GET /api/v1/handoffs/:id` route (or pick a non-colliding path) so `summary` is not captured as an id.
- `GET /api/v1/handoffs/:id/export?projectId=…` → either JSON `handoffs.exportMarkdown(id, { projectId })`, or `text/markdown; charset=utf-8` with `Content-Disposition: attachment; filename="<filename>"` and the returned `markdown`/`sha256`. Map missing `projectId` to 400 and `not found in the explicit project` to 404; the size-limit error maps to 400 or 413.
- Forward `replace: body.replace === true` on the import route.

Until that wiring lands, treat export/summary as a **service API** and keep the existing HTTP/UI behavior statements unchanged.

## Verification

```bash
node --test packages/shall-providers/test/*.test.js
```

Result: **42 tests, 42 pass, 0 fail** (38 pre-existing tests + 4 new tests in `packages/shall-providers/test/discovery.test.js`). New coverage:

- export is project-scoped (missing/wrong/unknown id errors), complete (title, format, status, provider, mode, project id/name, timestamps, task, instructions, scope warning, result), deterministic, `bytes` from UTF-8, `sha256` matches the returned Markdown, and read-only (audit count unchanged);
- export omits `repo_path`/`/Users` data; fences grow to 5 backticks around a task containing a 4-backtick run and 4 backticks around result text containing ```; extracted fenced block bodies equal the stored text exactly; a project name with a backtick, newline and `## injected` cannot open a heading;
- ready, imported and cancelled exports; result appears only after import; changed result changes the hash;
- summary: empty project zeros/nulls, missing `projectId` throws, counts across all three statuses, project isolation, latest timestamps from stored values only, aggregation beyond the 100-row `list()` limit;
- import: identical re-import is a no-op (audit count and timestamps unchanged), different text without `replace` throws and preserves the stored result, `replace: true` succeeds with `replaced`/`previousSha256` audit payload, wrong project still throws, cancelled remains terminal;
- export over `HANDOFF_EXPORT_MAX_BYTES` throws instead of truncating and leaves the stored task intact.

Not verified here: HTTP routes, browser download, and UI — they are not wired in this increment.
