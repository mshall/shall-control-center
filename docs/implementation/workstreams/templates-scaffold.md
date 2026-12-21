# V5 Startup Templates — deterministic starter scaffold file map

**Status:** BUILT · FIXTURE_TESTED (scoped tests only; not merged, no HTTP/UI wiring in this workstream)
**Branch:** `swarm/templates-scaffold` · **Base:** `bbd4fc4`
**Scope files:** `packages/shall-product/src/templates.js`, `packages/shall-product/test/templates.test.js`, `docs/implementation/workstreams/templates-scaffold.md`

## Gap closed

Startup Templates previously produced a project plus a draft specification, but no starter repository content. `TemplateService` now produces a **deterministic, validated starter file map** from a template/version. It is data only: **nothing is written to disk**, no repository is initialized, no dependency is installed, no CI is run and nothing is deployed.

## API (additive)

### `TemplateService.scaffold(id, { projectName } = {})`

Returns the starter file-map preview for one template row (and therefore one template version):

```js
{
  format: 'shall-template-scaffold-v1',
  template: { id, name, version, category },
  projectName,                 // normalized single-line text, max 160 chars; defaults to template name
  packageName,                 // lowercase npm-style slug derived from projectName
  deterministic: true,
  files: [{ path, content, bytes }],   // canonical path order
  validation: { ok: true, fileCount, totalBytes },
  limits: { maxFiles: 64, maxFileBytes: 262144, maxTotalBytes: 1048576, maxPathLength: 160 },
  contentDigest,               // sha256 over sorted path + UTF-8 byte length + content
  writes: 'none',
  sideEffects: 'none',
  note                         // explicit no-repository/no-write boundary
}
```

Unknown template id throws `template not found` (HTTP mapping: 404 via existing `productError`). A blank or >160-character `projectName` throws a 400-style message. `projectName` is normalized (control characters and repeated whitespace collapsed to one line).

### `TemplateService.exportScaffold(id, { projectName } = {})`

Returns the same descriptor as `scaffold()` so it can be serialized as a deterministic JSON download. It deliberately has **no `exportedAt` timestamp** (unlike template-config export), making the export and `contentDigest` reproducible. It is JSON, not a zip/archive, and has no filesystem or extraction step.

### Existing methods

- `preview(id)` still has `sideEffects: 'none'` and its existing fields. It now also returns `scaffold: { format, projectName, packageName, fileCount, totalBytes, contentDigest, files: [{ path, bytes }], writes, sideEffects }` (a content-free summary) and `wouldCreate.starterFileCount`.
- `instantiate(id, …)` still creates only one project row and one DRAFT specification row. Its result now also contains `scaffold` (the same descriptor for the project name) and its note explicitly says the file map is preview/export only and no repository files were written.
- `exportTemplate(id)` / `importTemplate(...)` keep the existing `shall-template-v1` contract unchanged. Imported templates start at version 1, so their scaffold is regenerated at version 1 from the imported config. Use `exportScaffold()` for a reproducible starter artifact.
- `createVersion(id, …)` versions the scaffold along with the template: content includes the template version and config, and the old row keeps producing its original bytes. `duplicate()` and custom names also regenerate from their own name/config.
- No database migration or config-schema change is needed.

### Pure helpers (exported through `src/index.js`'s existing `export * from './templates.js'`)

- `SCAFFOLD_FORMAT` = `'shall-template-scaffold-v1'`
- `SCAFFOLD_LIMITS` = `{ maxFiles: 64, maxFileBytes: 262144, maxTotalBytes: 1048576, maxPathLength: 160 }`
- `validateScaffoldFiles(files, limits?)` → `{ ok: true, fileCount, totalBytes, limits }` or throws.
- `isSafeScaffoldPath(path, limits?)` → boolean.

## Generated files (fixed allowlist; never derived from template or project names)

| Path | Purpose |
| --- | --- |
| `README.md` | Project overview, brief/objectives/criteria/requirements, starter file map and first steps |
| `AGENTS.md` | Working agreement for AI-assisted contributors from engineering standards/testing/documentation guidance |
| `docs/decisions/0001-architecture.md` | ADR marked **Proposed — owner review required** (not an approved decision) |
| `docs/operations/README.md` | Environment, CI/CD, data/recovery, testing, cost and release notes |
| `config/README.md` | Configuration rules and environment structure |
| `.github/workflows/ci.yml` | Node 22 CI skeleton: install then `npm test`; template CI/CD expectations as comments |
| `.gitignore` | Ignores dependencies, build output, `.env*` (except `.env.example`), logs and OS files |
| `.env.example` | Comments only; no invented variables or secrets |
| `package.json` | Minimal dependency-free ESM Node package (`private: true`, `test: node --test`) |
| `src/index.js` | Explicit placeholder entry exporting starter metadata |
| `test/smoke.test.js` | Runnable `node:test` smoke test for package/source consistency |

The starter is a **Node.js default skeleton**. Other stacks should replace it; the template layer itself remains technology-neutral. Missing optional config values use explicit fallback text and never render `undefined`.

## Determinism

Inputs are only: template name, template category, template version, normalized config and normalized `projectName`. Output uses no timestamps, random ids, locale-dependent sorting or environment facts. Files are sorted by path (code-unit order) and the sha256 digest is computed over that sorted map. The same inputs give byte-identical files, digest and export across independent service/database instances. Template `id` appears only in descriptor metadata, not in file contents.

## File-map validation and limits

`scaffold()` runs its own generated map through `validateScaffoldFiles()` before returning. The validator rejects:

- absolute paths, `..`/`.` segments, empty segments, backslashes, drive-letter paths, control characters including NUL, `.git/*`, Windows-reserved names, trailing-dot segments, >16 segments, paths over `maxPathLength`;
- non-string path/content or NUL in content (text only; no binary entries);
- duplicate and case-colliding paths, and file/directory prefix conflicts in either order;
- per-file bytes over `maxFileBytes`, total bytes over `maxTotalBytes`, more than `maxFiles` entries, or invalid limits.

Paths allowed by the validator use only `[A-Za-z0-9._-]` segments. Oversized output is rejected with an explicit `exceeds …` error rather than truncated. Template/project names never select a path: a hostile-looking template name still produces exactly the fixed 11 safe paths, and its text is confined to content (newlines collapsed in single-line comments/headings).

## HTTP / UI wiring proposal (NOT implemented here; `app.js` / `v3-client.js` are outside this worker's scope)

Suggested additive routes next to the existing template preview/export routes in `apps/local-runtime/src/app.js`:

```js
app.get('/api/v1/templates/:id/scaffold', (c) => {
  try { return c.json(templates.scaffold(c.req.param('id'), { projectName: c.req.query('projectName') || undefined })); }
  catch (error) { return productError(c, error); }
});
app.get('/api/v1/templates/:id/scaffold/export', (c) => {
  try {
    const payload = templates.exportScaffold(c.req.param('id'), { projectName: c.req.query('projectName') || undefined });
    c.header('content-disposition', `attachment; filename="${payload.packageName}.scaffold.json"`);
    return c.json(payload);
  } catch (error) { return productError(c, error); }
});
```

`productError` maps `template not found` to 404 and validation messages to 400. `packageName` is an already-safe slug for the filename. Existing `/preview`, `/export`, `/versions`, `/duplicate` and `/instantiate` routes need no changes; instantiate already returns the file-map preview.

Suggested UI (`apps/local-runtime/src/v3-client.js` Templates view, also out of scope):

- Add a per-card **Starter files** button calling the scaffold GET with an optional prompted project name (empty → service default).
- Show a modal with project/package/version, file count/total bytes/digest, a clear **"Preview only — no repository or files were written"** banner, a list of paths with byte sizes, per-file collapsible escaped `<pre>` content, and a **Download scaffold JSON** button using the export GET plus a browser Blob download (`${packageName}.scaffold.json`). Escape all generated content before inserting HTML.
- After `Use template…`, the existing instantiate response now carries `r.scaffold`; optionally show "N starter files planned (not written)" without changing the create-project flow.
- No new database columns, migrations or client state are required.

## Evidence

Run from this worktree:

```text
cd packages/shall-product && node --test test/templates.test.js
  5 tests, 5 pass, 0 fail
cd packages/shall-product && node --test test/*.test.js
  82 tests, 82 pass, 0 fail
cd apps/local-runtime && node --test test/v5-templates-api.test.js
  1 test, 1 pass, 0 fail (existing template HTTP regression)
```

Additional manual check: the generated 11-file map was extracted to a throwaway `mkdtemp` directory outside the repository, and `node --test` there passed 1/1 (`test/smoke.test.js`); the temp directory was removed. This is fixture evidence only; no repository was created in the workspace.

New tests cover generated file presence/content, determinism within and across service instances, preview/export/idempotence, `projectName` normalization, custom versions (old version unchanged, new version re-rendered), minimal-config fallbacks, export/import regeneration, instantiate attaching the preview, path traversal/absolute/backslash/drive/control/NUL/.git rejection, duplicate and file/dir collisions, oversized file/total/count rejection, and hostile template/project names keeping the fixed path allowlist.

## Limits / non-claims

- **No writer, no archive extraction, no git init, no install, no CI execution, no commit/push/deploy.** Consumers get validated JSON only and decide separately whether to write files.
- CI YAML is a starter, not an executed workflow: actions are referenced by `@v4` major tags rather than pinned commit SHAs, Node 22 is assumed, there is no lockfile, and fallback `npm install` (not `npm ci`) is used until the consumer commits a lockfile. Review before enabling branch protection.
- Generated docs are generic engineering/architecture guidance, not legal, security, regulatory or production approval. ADR status stays **Proposed**; template requirements stay suggestions and are not owner-approved scope.
- The file map is intentionally 11 small files (Node.js/JS default). No framework-specific app code, dependency graph, lockfile or real product implementation is generated.
- No browser/visual/mobile/Arabic QA was performed for a scaffold view (UI is not part of this workstream). The full monorepo test suite was not run; only the scoped package suite and the existing template API test were run.
- No file outside the three scope paths was edited. No merge/rebase/push was performed.

## Integrator checklist

- [ ] Review this diff and merge `swarm/templates-scaffold` through the normal integration flow.
- [ ] Wire the two suggested routes and UI actions if this increment is to be user-visible.
- [ ] Rebuild the Web client after UI wiring and run browser QA (light/dark/mobile/Arabic as required by the release process).
- [ ] Run the full monorepo suite after merge.
