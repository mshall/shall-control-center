# V6.2 rich prompt editor reliability

> **Status:** BUILT · UNIT_TESTED (deterministic helper + shell wiring + prompt API round-trip; no browser-driven E2E)
> **Scope:** `apps/local-runtime/src/shell.js`, new `apps/local-runtime/src/editor/prompt-editor-core.js`, new `apps/local-runtime/test/v62-rich-editor.test.js`, this handoff
> **Branch:** `swarm/v62-rich-editor` · **Worker:** worker-25-rich-editor · **Base:** `57cd51b` · **As of:** 2026-12-21 (Asia/Dubai)

## What changed

| Area | Before | After |
| --- | --- | --- |
| Prompt text in normal send | `editor.getText()` dropped list markers, ordered numbers and nesting (TipTap plain text returns only the item text). | `serializePromptDoc(editor.getJSON())` walks the TipTap document and emits `- item` / `1. item` markers, indentation, nesting, ordered `start` values and soft line breaks. |
| Text getter | `editorText()` read TipTap or `innerText`; the watchdog had its own separate `ed.innerText` getter and POST. | One `window.shallPromptEditor.getText()` bridge is the only getter. `sendPrompt`, fallback Enter/button and the watchdog legacy send read it. |
| Fallback when TipTap/CDN is unavailable | ContentEditable + separate click/keydown POST (hard-coded `priority: 'medium'`, no attachments, lost list syntax). | Plain `<textarea>` fallback in `#editor`; same `sendPrompt` when the module is alive, with a self-contained `legacySend` only if the module script never runs. Values stay raw structural text. |
| Enter in editor | Enter always sent, including inside a list. | Enter outside a list sends; Enter inside a non-empty list item creates the next item (`splitListItem`); Enter on an empty item exits/outdents the list (`liftListItem`); Shift+Enter inserts a hard break; IME composition Enter is ignored. |
| Fallback Enter | Enter always sent. | Same semantics over structural text: continues `-`/`*`/`+`/`•`/ordered markers, preserves indentation, increments ordered numbers, exits empty items, preserves indentation after Shift+Enter and turns Enter on an indented continuation into the next sibling item. |
| Unsaved drafts | Lost on project switch/reload. | Per-project `localStorage` draft (`shall:prompt-draft:v1:<projectId>`, `no-project` scope before selection) stores `{ v, mode, html, text, updatedAt }`; saved on rich `update`, fallback `input` and `pagehide`; restored on reload, tab navigation and project switch; cleared after a successful send or when empty. Projects are swapped without saving project A's text into project B. |
| TipTap loading | Top-level CDN import with an immediate catch fallback; watchdog could race a late rich boot. | Same CDN modules (`@tiptap/core@2`, `@tiptap/starter-kit@2`) are still loaded. The 3s watchdog activates the textarea fallback only if no `.ProseMirror` exists; the late rich boot checks `isFallback()` and does not replace an active fallback. Import failure activates fallback immediately. |
| Handoff reading composer text | Classic script could not see module-scoped `editorText`. | Uses `window.shallPromptEditor?.getText?.()` so handoff prompts also carry structural text. |

## Design notes

- **Single shared pure core.** `apps/local-runtime/src/editor/prompt-editor-core.js` exports `createPromptEditorCore()`. `shell.js` injects the exact factory source with `createPromptEditorCore.toString()`; the same function is imported by tests. It is self-contained (no imports / module-scope references), so browser and tests execute the same serializer, Enter classifier, fallback list editor and draft validators.
- **Structure serialization.** Top-level paragraphs are separated by `\n`; bullets use `- `; ordered lists use `attrs.start` (default 1) and increment per item; nested lists get two spaces per depth; a list item's continuation lines (hard breaks / extra blocks) align under the item text; code blocks keep inner newlines; blockquotes are `> ` prefixed; horizontal rules are `---`. Empty documents serialize to `''`.
- **Structural text → TipTap doc.** `promptTextToDoc` rebuilds nested bullet/ordered lists for restoring a fallback-authored draft when the rich editor becomes available again. It is intentionally list/paragraph oriented rather than a full Markdown parser.
- **Draft restore into rich mode.** Rich drafts restore `html` exactly; a fallback-only draft restores from `text` via `promptTextToDoc`. Bad/old draft JSON is ignored, and `localStorage` access is guarded so private-mode/quota errors never block typing.
- **Project switching.** Every `loadThread()` (initial load, project switch, polling) calls `syncDraftForActiveProject()`. On an id change it saves the current editor content under the old project, then applies the new project's draft. `loadThread()` polling is a no-op once ids match.
- **Send serialization / re-entry.** `sendPrompt` guards with `promptSending` so a fast second Enter cannot double-post. Draft is only cleared after a 2xx prompt POST; attachment or block failures leave the draft/text intact. Fallback legacy send is only used when `promptBridge.send` is unset (module never executed) and now sends the selected mode and priority, not a hard-coded one.

## Files

| File | Change |
| --- | --- |
| `apps/local-runtime/src/editor/prompt-editor-core.js` | New pure factory: `serializePromptDoc`, `promptTextToDoc`, `getEnterBehavior`, `listEnterEdit`, `listSoftBreakIndent`, `nextListMarker`, draft key/record/parse/empty helpers. |
| `apps/local-runtime/src/shell.js` | Injects the core into the classic script; adds the `window.shallPromptEditor` bridge, textarea fallback + watchdog, draft persistence, rich Enter handling (`enterActionForView`), unified getter usage, handoff getter. No `app.js`, `v3-client.js` or other client file changes. |
| `apps/local-runtime/test/v62-rich-editor.test.js` | New deterministic tests for serializer, parser round-trip, Enter behavior, fallback list editing, drafts, source injection safety, shell wiring, plus a prompt-API round-trip. |

## Verification

Run from the repo root (or the worktree root):

```bash
node --test apps/local-runtime/test/v62-rich-editor.test.js
cd apps/local-runtime && node --test test/*.test.js
```

Observed on 2026-12-21:

- `node --test apps/local-runtime/test/v62-rich-editor.test.js` — **18 tests, 18 pass, 0 fail**. Covers pure helpers, a VM-stub bridge harness (fallback textarea Enter/draft/send paths, watchdog gating, late-rich guard, rich HTML draft save/restore on project switch) and a prompt-API round-trip.
- Full `apps/local-runtime` suite — **185 tests, 185 pass, 0 fail** (includes the existing `rendered shell scripts parse with node --check` test and the existing UI-wiring tests).
- Generated `/classic` shell scripts were also syntax-checked separately with `node --check` (classic scripts + module script).

## Limits / not claimed

- **No browser-driven E2E** was run in this worker (no Playwright/jsdom in the repo); TipTap DOM keyboard/selection behavior is asserted through the shared pure decision helper and static wiring checks, not through a live browser session. Manual browser smoke on `/classic` with network available and blocked is still the recommended next verification.
- TipTap is still loaded from the existing `https://esm.sh` CDN modules. There is no bundled/vendored TipTap; when the CDN is unavailable the plain-text textarea fallback is used (so rich WYSIWYG editing, e.g. bold/italic, is unavailable, though structural list text, Enter rules and drafts still work).
- The text getter intentionally serializes structure + plain inline text; rich marks (bold, italic, links) are not sent as markup. That matches the prompt-text contract and keeps list structure explicit.
- Drafts live only in this browser's `localStorage` per project. They are not server-side, cross-device, encrypted, or synced; attachments are not part of drafts. Drafts are keyed by project id (not by tab), so two tabs on the same project share the latest saved draft.
- `promptTextToDoc` is a list/paragraph reconstructor for fallback drafts, not a general Markdown parser (e.g. pasted Markdown headings/bold stay literal text; blockquote/code round-trip from serializer is not re-parsed into TipTap nodes).
- The API round-trip test confirms the backend stores multiline list text verbatim; it does not claim how downstream agents render that text.
- Not merged, not pushed; only scoped files were committed on `swarm/v62-rich-editor`.
