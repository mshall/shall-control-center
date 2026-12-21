# Rich Renderer Core — safe message blocks, parser and HTML renderer

Status: **BUILT + unit-tested** in `packages/shall-render` (`@shall/shall-render`, schema version `1`).
This is a pure, dependency-free core package. It is **now wired as the server-side pre-renderer for completed assistant
output**: `GET /api/v1/prompts` returns `output_html` rendered by `renderMarkdownSafe`, and the shell displays it with
matching styles; user bubbles remain escaped plain text. This does not provide streaming DOM resume, interactive table
tools, full provider normalization, or actual Mermaid/Math rendering — those remain roadmap gaps. Nothing here claims
more than the safe HTML contract described.

## What this package is

- A typed, versioned message-block schema with runtime validation (`validateBlocks`,
  `validateMessageDocument`, `MessageBlockError`).
- A deterministic, line-based Markdown → blocks parser for a GFM subset (headings, paragraphs, nested
  lists and task items, tables, fenced code, blockquotes/callouts, display math, mermaid, thematic breaks).
- A safe HTML renderer for block arrays, versioned documents, or Markdown directly, plus the stateless
  streaming helper `renderMarkdownSafe(markdown, options)`.
- 45 unit tests under `packages/shall-render/test/` (parser, renderer, security, schema).

## What this package is not (yet)

| Area | State |
| --- | --- |
| Wiring into `shell.js` / chat UI / server | **Not done** — lead integration |
| CSS/theme, syntax highlighting, copy buttons, line selection | Not included (class hooks only; see below) |
| Mermaid rendering | **Deferred** — escaped source placeholder with `data-renderer="deferred"` |
| Math / LaTeX rendering | **Deferred** — escaped source placeholder with `data-renderer="deferred"` |
| Table search/filter/sort/expand, CSV/XLSX export, formula-injection prevention | Not included |
| Incremental DOM patching, scroll anchoring, reconnection/resume | Not included; `renderMarkdownSafe` is a full stateless snapshot render |
| Provider normalization | Not included; providers can produce blocks/documents directly |
| Images, galleries, artifact previews, citations/footnotes, definition lists, setext headings, indented code blocks, reference links, autolinks | Not supported |
| Interactive task toggles / server actions | Not included — checkboxes are always disabled and read-only |

No action or structured UI may rely on this renderer for authorization: **all AI-generated actions stay
subject to server-side authorization**, as before.

## Security model

- The parser **never emits raw HTML** and never interprets HTML from Markdown. `<script>`, `<img onerror>`,
  `<svg onload>`, `<iframe>` and entities in the input remain literal text and are HTML-escaped on output.
- A `rawHtml` block can only come from hand-built/provider blocks. The renderer still does not interpret it:
  it is shown as escaped source inside `<pre class="raw-html" data-renderer="escaped">`.
- Every text node and every attribute value passes through `escapeHtml` (`& < > " '`). The only tags in
  output are fixed tags constructed by the renderer; no input can choose a tag or attribute name.
- Inline links use a strict allow-list: **`http://`, `https://`, `mailto:` only**. Everything else
  (`javascript:`, `data:`, `vbscript:`, relative URLs, protocol-relative URLs, other schemes, URLs with
  whitespace/control characters/backslashes) loses its link and renders as plain label text. Allowed
  anchors get `rel="noopener noreferrer"`; `http(s)` links also get `target="_blank"`.
- Code language tokens are normalised to `[a-z0-9][a-z0-9_+#.-]{0,31}` (otherwise `text`), used for both
  the label and the `language-*` class; filenames, code and diff lines are escaped.
- Table alignment comes from a fixed set (`left`, `center`, `right`, `null`); anything else is rejected by
  validation before rendering.
- Task-list checkboxes always render as `<input type="checkbox" ... disabled readonly>`; there is no option
  to enable them (`readOnly:false` is deliberately ignored).
- `MAX_NESTING_DEPTH = 24`: validation rejects deeper manual trees (`nesting_too_deep`); the parser caps
  recursion and degrades deeper input to a paragraph instead of overflowing the stack.
- The renderer returns an HTML string; the host should still apply a CSP and mount it in a controlled
  container. This is not a generic HTML sanitizer — it only renders the closed schema below.

## Schema version 1

A message **document** is `{ "version": "1", "blocks": Block[] }` (`MESSAGE_BLOCKS_VERSION = '1'`).
`parseMarkdownToBlocks(md)` returns `Block[]`; `parseMarkdownDocument(md)` returns the versioned wrapper.
`renderBlocksToHtml` accepts a Markdown string, a `Block[]`, or a document, and rejects a document whose
`version` is not `'1'` (`unsupported_schema_version`).

| `type` | Fields (parser output; optional fields may be omitted in hand-built blocks) |
| --- | --- |
| `heading` | `level` 1–6, `text` (raw inline Markdown) |
| `paragraph` | `text` (raw inline Markdown; lines joined with `\n`) |
| `list` | `ordered`, `start` (ordered lists; parser always sets it), `items: [{ text, checked: boolean \| null, children: Block[] }]` |
| `table` | `header: string[]` (parser; `string[][]` = multiple header rows allowed for hand-built blocks), `alignments: ('left'\|'center'\|'right'\|null)[]`, `rows: string[][]`, `caption: string \| null` |
| `code` | `language`, `filename: string \| null`, `code`, `diff: boolean`, `incomplete: boolean` |
| `blockquote` | `blocks: Block[]` (parser); `{ blockquote, text }` also accepted for hand-built blocks |
| `callout` | `kind`: `note`\|`info`\|`warning`\|`error`\|`success`; `title: string \| null`, `blocks: Block[]`; `{ callout, text }` also accepted (`blocks` wins if both given) |
| `math` | `text`, `display: true` (block placeholder), `incomplete: boolean`; hand-built `display:false` renders an inline placeholder |
| `mermaid` | `source`, `incomplete: boolean` |
| `thematicBreak` | no other fields |
| `rawHtml` | `html` — **escaped, never interpreted** |

List `children` hold nested blocks (normally a nested `list`). A `callout`/`blockquote` wraps recursively
parsed blocks. All parser-produced fields are deterministic; no ids/timestamps are generated.

Validation (`validateBlocks(blocks)`, `validateMessageDocument(doc)`) returns `true` or throws
`MessageBlockError` carrying `.code` and a JSON-path-style `.path` (e.g. `blocks[2].rows[0][1]`).
Useful codes: `invalid_block`, `invalid_blocks`, `invalid_list_item`, `invalid_list_start`,
`invalid_table`, `invalid_table_alignment`, `invalid_callout_kind`, `invalid_heading_level`,
`unsupported_schema_version`, `nesting_too_deep`, `unknown_block_type`.

## Supported inline Markdown

Processed inside headings, paragraphs, list item text, table cells/captions, callout titles, blockquote
content and link labels:

- `**bold**` / `__bold__`, `*italic*` / `_italic_`, `***bold italic***`
- `~~strikethrough~~`
- code spans with one or more backticks (`` `code` ``, ```` ``a ` b`` ````); content is literal and escaped
- explicit links `[label](https://example.com "optional title")`; target allow-list as above
- inline math `$...$` → escaped `<code class="math math-inline" data-renderer="deferred" dir="ltr">`;
  ordinary currency like `$5 and $10` stays text
- backslash escapes of ASCII punctuation (`\*`), and a newline inside a text container → `<br />`
- everything else is literal, HTML-escaped text (including raw HTML tags and entity-looking text)

Not part of the inline subset: autolinks (`<https://…>` stays literal), reference-style links, images
(`![alt](url)` renders `!` plus a normal link — never an `<img>`), embedded HTML, citation/footnote syntax.

## Markdown subset parsed into blocks

Line endings are normalised (`\r\n`/`\r` → `\n`), a leading BOM is stripped. Parsing is line-based and
stateless; identical input always yields identical blocks.

- **ATX headings** `#`…`######` followed by whitespace or end of line. Optional closing `#` run is removed.
  `####### Seven` and `#hashtag` are paragraphs.
- **Paragraphs** are consecutive non-blank lines not starting another block, trimmed per line and joined with
  `\n` (the renderer turns newlines into `<br />`). A blank line ends the paragraph.
- **Fenced code** uses 3+ backticks or tildes and a closing fence of the same character with at least the
  opening length. An **unclosed fence at EOF still produces a code block with `incomplete:true`** and all
  remaining lines as content. `code` includes a trailing newline after the last content line.
  - Info string: first token = language (lower-cased/sanitised); `filename="app.js"` / `filename=app.js`
    / `title="app.js"` sets `filename`; a `diff` token (or language `diff`) sets `diff:true`.
  - A backtick fence whose info string contains a backtick is not a fence (it stays inline-code text).
- **Mermaid** fenced blocks are emitted as `{ type:'mermaid', source, incomplete }`, never as `code`.
- **Lists** support `-`, `+`, `*` bullets and `1.` / `1)` ordered markers, nesting by indentation (a tab in
  leading whitespace advances to the next 4-column stop, like a tab stop), ordered `start`, and task items
  `[ ]` / `[x]` / `[X]` (`checked` is `true`/`false`; plain items get `null`).
  - Indented continuation lines become `children` blocks (nested list, paragraph, fenced code, …) after one
    content-indent level is stripped.
  - Blank lines between same-type items keep one loose list. Switching ordered ↔ unordered starts a new
    list. A non-blank line at the list's base indentation that is not the same list type ends the list;
    lazy (unindented) continuation lines are not merged into the item.
- **Tables** are GFM-style pipe tables: a header row plus a delimiter row
  (`| :--- | :---: | ---: |`; at least one `-` per cell), then body rows until a blank line, a pipe-less
  line, or another block start. Header and delimiter cell counts must match. Leading/trailing pipes are
  optional, but each table line needs at least one unescaped `|`.
  - Alignments map `:---` left, `---:` right, `:---:` center, `---`/`null`.
  - `\|` is a literal pipe inside a cell; this also applies inside inline code spans (GFM rule).
    Backslash runs before a pipe follow the usual odd/even escape rule.
  - Short body rows are padded with empty cells; extra cells are dropped to the header column count.
  - **Caption extension**: a line `Table: caption text` immediately before a valid table header becomes
    `caption` (inline Markdown allowed). Hand-built blocks may set `caption` directly.
  - A table missing its delimiter row is just paragraph text until the delimiter row arrives.
- **Blockquotes** are consecutive lines starting with `>` (up to 3 leading spaces; one optional space after
  `>` is stripped). Content is parsed recursively, so nesting works. Lazy continuation lines are not
  included. First stripped line of a callout may be `[!NOTE]`, `[!INFO]`, `[!WARNING]`, `[!ERROR]`,
  `[!SUCCESS]` (case-insensitive); GFM aliases `TIP`/`IMPORTANT` → `info`, `CAUTION` → `warning`. Text after
  the marker on that line is the optional `title`. Remaining quoted lines are the `blocks`. Unknown markers
  stay plain blockquote text. Every quoted line carries its own `>`; lazy quote continuation lines without
  `>` are not merged.
- **Display math** starts with a line beginning `$$` (up to 3 leading spaces). `$$E = mc^2$$` on one line
  is closed; otherwise lines are collected until one ends with `$$`. Unclosed at EOF →
  `incomplete:true`. Inline `$...$` is handled by the inline renderer instead.
- **Thematic breaks** `---`, `***`, `___` (3+ of the same character, optional spaces between) become
  `{ type:'thematicBreak' }`; they are recognised before list items (`- - -` is an hr). No setext headings.
- **Raw HTML** is never parsed as HTML and never becomes a `rawHtml` block: `<div>…</div>` etc. stays
  paragraph text (escaped at render time). An HTML-looking line can still end a paragraph as another
  supported block construct or a blank line, but its characters are kept as text.
- **Indented code blocks** (4 spaces) are not supported; leading indentation is trimmed in paragraph text.
- **Depth**: blockquote/list/callout recursion is capped at `MAX_NESTING_DEPTH`; at the cap, remaining lines
  become a single paragraph. Output still validates and renders.

## Public API

```js
import {
  MESSAGE_BLOCKS_VERSION, MAX_NESTING_DEPTH, BLOCK_TYPES, CALLOUT_KINDS, TABLE_ALIGNMENTS,
  parseMarkdownToBlocks, parseMarkdownDocument,
  renderBlocksToHtml, renderMarkdownSafe, renderInlineMarkdown,
  validateBlocks, validateMessageDocument, MessageBlockError,
  escapeHtml, sanitizeLinkUrl, isSafeLinkUrl, normalizeLanguage,
} from '@shall/shall-render';

const blocks = parseMarkdownToBlocks('## Hi\n\n- **one**\n- [x] two');
const doc = parseMarkdownDocument('## Hi');            // { version: '1', blocks: [...] }
validateBlocks(blocks);                                 // true, or throws MessageBlockError
const html = renderBlocksToHtml(blocks);                // same as renderBlocksToHtml(doc) / renderMarkdownSafe(md)
const streamed = renderMarkdownSafe('```js\nlet a = 1', { wrap: true });
```

| Function | Behaviour |
| --- | --- |
| `parseMarkdownToBlocks(markdown)` | Markdown → `Block[]`. Throws `TypeError` only for non-string input; malformed Markdown never throws. |
| `parseMarkdownDocument(markdown)` | Markdown → `{ version: '1', blocks }`. |
| `validateBlocks(blocks, { maxDepth? })` | Returns `true` or throws `MessageBlockError` (`code`, `path`). |
| `validateMessageDocument(document, { maxDepth? })` | Version + blocks validation; wrong/missing version → `unsupported_schema_version`. |
| `renderBlocksToHtml(input, options?)` | Accepts Markdown text, a blocks array, or a versioned document. Validates block inputs; returns safe HTML. |
| `renderMarkdownSafe(markdown, options?)` | Parse + render a full Markdown snapshot. Stateless; safe to call on every streamed chunk. |
| `renderInlineMarkdown(text)` | Inline subset alone → safe HTML (for callers that already have block text). |
| `escapeHtml(value)` | Escape `& < > " '` for text/attribute contexts. |
| `sanitizeLinkUrl(value)` / `isSafeLinkUrl(value)` | Apply the http/https/mailto allow-list; return the trimmed URL or `null` (boolean for the `is…` form). |
| `normalizeLanguage(value)` | Lower-case, restrict to a safe class token; returns `''` when unsafe. |

### Render options

| Option | Default | Effect |
| --- | --- | --- |
| `wrap` | `false` | Wrap output in `<div class="message-blocks" data-schema-version="1" dir="auto">…</div>`. Without it, block elements are concatenated (like the existing shell renderer). |
| `numericAlignment` | `false` | In tables, add `cell-numeric`/`data-cell-kind="numeric"` to body cells that look numeric (`1,234.50`, `$3.00`, `(1,200)`, `42 kg`, `-3.2%`); right-align them with `align-right`/`style="text-align: right"` **only when the column has no explicit alignment**. Explicit alignment always wins. |
| `readOnly` | ignored | Checkboxes are always disabled/read-only; there is no opt-out. |
| `maxDepth` is **not** a render option | — | Depth is capped by `MAX_NESTING_DEPTH = 24`; deeper trees fail validation. |

### Error handling

`MessageBlockError` has `name`, `code`, `path` and a message like
`table alignment must be left, center, right or null (at blocks[0].alignments[0])`.
Unknown input types to `renderBlocksToHtml` (`42`, `null`, …) throw `invalid_input`;
non-string Markdown to `parseMarkdownToBlocks`/`renderMarkdownSafe` throws `TypeError`.
The parser itself never throws for malformed/incomplete Markdown.

## HTML output contract (stable hooks)

- Every block element carries `data-block="<type>"` (value `thematic-break` for `thematicBreak`).
- **Direction**: text containers (`h1`–`h6`, `p`, `ul`/`ol`, `li` text span, `th`/`td`, `caption`,
  `blockquote`, callout title/body, wrapper) carry `dir="auto"` so Arabic/mixed content picks its
  direction per container. Code/pre and math/mermaid source carry `dir="ltr"`:
  `<pre dir="ltr"><code class="language-js">…</code></pre>`, inline `<code dir="ltr">…</code>`.
- **Lists**: `<ul|ol class="message-list list-unordered|list-ordered [task-list]" data-block="list" dir="auto" [start="N"]>`,
  `<li class="list-item [task-item]" [data-checked="true|false"]>`, text in
  `<span class="list-item-text" dir="auto">`, checkboxes
  `<input type="checkbox" class="task-checkbox" disabled readonly [checked] aria-label="…" />`.
  Nested lists are rendered inside the parent `<li>`.
- **Tables**:
  `<div class="table-wrap" data-block="table" role="region" aria-label="Table" tabindex="0">` →
  `<table class="message-table">` with optional `<caption dir="auto">`, `<thead>` with
  `<th scope="col" …>`, and `<tbody>` (`<td …>`). Cells with alignment get
  `class="align-left|align-center|align-right"`, `data-align="…"`, and `style="text-align: …"`.
  Numeric opt-in adds `cell-numeric` + `data-cell-kind="numeric"`.
- **Code**: `<figure class="code-block [is-diff] [is-incomplete]" data-block="code" data-language="…" [data-diff="true"] [data-incomplete="true"]>`
  → `<figcaption class="code-header" dir="ltr">` containing optional
  `<span class="code-filename" dir="auto">…</span>` and `<span class="code-language">…</span>` →
  `<pre dir="ltr"><code class="language-…">…</code></pre>`.
  Diff mode emits one `<span class="diff-line diff-add|diff-del|diff-meta|diff-hunk|diff-context">` per
  line (meta = `+++`/`---`/`diff `, hunk = `@@`), joined by `\n`.
- **Blockquote**: `<blockquote data-block="blockquote" dir="auto">…blocks…</blockquote>`.
- **Callout**: `<aside class="callout callout-<kind>" data-block="callout" data-callout="<kind>" role="note" aria-label="<Kind> callout">`
  → `<p class="callout-title" dir="auto">title-or-default-kind-label</p>` →
  `<div class="callout-body" dir="auto">…blocks or a paragraph…</div>`. The default title is the capitalised
  kind (`Note`, `Info`, `Warning`, `Error`, `Success`) when `title` is absent.
- **Math**: `<pre class="math math-block" data-block="math" data-renderer="deferred" [data-incomplete="true"] dir="ltr" aria-label="Math source (rendering deferred)"><code>…escaped source…</code></pre>`.
  Inline: `<code class="math math-inline" data-renderer="deferred" dir="ltr">…escaped source…</code>`.
- **Mermaid**: `<figure class="mermaid-block" data-block="mermaid" data-renderer="deferred" [data-incomplete="true"]>`
  → `<figcaption class="mermaid-label" dir="ltr">Mermaid source (diagram rendering deferred)</figcaption>`
  → `<pre class="mermaid-source" dir="ltr"><code>…escaped source…</code></pre></figure>`.
  No diagram renderer runs; do not describe this as rendered Mermaid.
- **Thematic break**: `<hr data-block="thematic-break" />`.
- **Raw HTML**: `<pre class="raw-html" data-block="raw-html" data-renderer="escaped" dir="ltr" aria-label="Raw HTML source (not rendered)"><code>…escaped…</code></pre>`.
- **Wrapper (opt-in)**: `<div class="message-blocks" data-schema-version="1" dir="auto">…</div>`.

The package ships no CSS. A host can style these hooks (`.table-wrap { overflow-x:auto }`,
`.diff-add { … }`, `.callout-warning { … }`, etc.) without any HTML from the renderer containing
presentation logic.

## Streaming behaviour

`renderMarkdownSafe` is stateless: call it with the accumulated Markdown for each streamed chunk and
replace the container's content with the returned complete HTML string. There is no internal buffer, so
the same prefix is never emitted twice by this package; the host must replace, not append.

| Partial state | Result |
| --- | --- |
| Unclosed code fence at EOF | code block with `incomplete:true` → complete closed HTML, `data-incomplete="true"` |
| Unclosed mermaid fence | mermaid block with `incomplete:true`, deferred placeholder |
| Unclosed display math `$$` | math block with `incomplete:true` |
| Table header before its delimiter row | ordinary escaped paragraph (no table yet) |
| Delimiter row present, trailing cells missing | table with short final row padded; complete HTML |
| Unclosed inline code/emphasis/link | literal text (no half-built tag) |
| Partial markdown is later completed | re-parse from scratch: no duplicated content |

Not included: DOM diffing/patching, scroll anchoring/follow, reconnection/resume, cancellation state.

## Tests and evidence

```bash
node --test packages/shall-render/test/*.test.js
# or, from the package directory: npm test  (node --test test/*.test.js)
```

Current result: **45 tests, 45 pass, 0 fail** (Node v24.15.0). Files and coverage:

- `test/parse.test.js` (16) — schema exports, headings, paragraphs, code fences/filename/diff/unclosed,
  mermaid, nested/ordered/task lists, tables (alignment, escaped pipes, caption, padding), blockquotes and
  callout kinds/aliases/titles, display math and unclosed math, thematic breaks, raw HTML as text,
  CRLF/BOM/tabs, determinism, depth-cap robustness.
- `test/render.test.js` (16) — heading/paragraph/inline HTML, emphasis nesting and escapes, code/pre/
  language/filename, diff line classes, nested lists/start, disabled task checkboxes with `readOnly:false`,
  semantic tables/caption/alignments, multi-row headers/extra columns/numeric alignment option, blockquote/
  callout HTML and text-or-blocks content, deferred math/mermaid placeholders, inline math vs currency,
  `dir="auto"`/`dir="ltr"` with Arabic, input forms (`markdown`/blocks/document/`wrap`), rawHtml escaping,
  hr, stable snapshot/determinism, streaming incomplete fence/table.
- `test/security.test.js` (8) — scheme blocking, allow-listed anchors/rel/target, href/title attribute
  escaping, raw HTML in paragraphs/headings/callouts/tables/lists, language/filename injection, table
  caption/cell escaping + invalid alignment rejection, `rawHtml` and entity double-escaping, nested-link
  syntax inert.
- `test/schema.test.js` (5) — valid shape for every type, stable error codes/paths, invalid list/table/
  callout/flag shapes, version and input-type rejection, nesting-depth limit.

An ad-hoc 4,000-document random Markdown fuzz pass during development also produced no validation,
renderer, anchor-scheme or tag-balance failure (not part of the committed test count).

## Integration notes for the lead

- Worktree branch: `swarm/rich-render-engine` (base `0dab79f`). **New files only**:
  `packages/shall-render/package.json`, `packages/shall-render/src/{index.js,index.d.ts,escape.js,inline.js,
  parse.js,render.js,schema.js}`, `packages/shall-render/test/*.test.js`, and this document.
  Root `package.json`, `shell.js` and `app.js` were **not** changed.
- The root `workspaces: ["packages/*", "apps/*"]` pattern already picks the package up; the lead can add a
  dependency reference and use `import { renderMarkdownSafe } from '@shall/shall-render'` (or a direct
  relative import in shell tests). No npm install is needed for the package's own tests.
- Minimal shell swap later: `renderMarkdown(md)` → `renderMarkdownSafe(md)` (same concatenated-block
  contract; pass `{ wrap: true }` if a single root with `data-schema-version`/`dir="auto"` is preferred).
- Backlog items from `docs/guides/RICH_RESPONSE_SPECIFICATION.md` not covered here remain backlog: UI
  styling/integration, syntax highlighting, line selection/copy, table tooling and export, real Mermaid/
  math rendering, images/galleries, citations/trusted links, incremental streaming DOM and accessibility
  verification beyond the `dir`/`role`/`aria-*` attributes described above.
