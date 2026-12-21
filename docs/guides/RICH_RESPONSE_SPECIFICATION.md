# Rich Response Rendering — specification vs delivered

This document is the normative target; it is **not** a claim that all items are delivered.

## Delivered in baseline/this round

- Small Markdown-ish renderer in the shell for headings, bullets, inline code/bold, fenced code blocks; user/assistant bubbles; collapsible action log; safe HTML escaping before rendering.
- Run statuses and step action stream persisted in `steps_json`; cancellation and stream errors surfaced in UI.

## Backlog / not delivered

- Typed/versioned message-block schema and provider normalization.
- Full Markdown tables (alignment, numeric/currency/status cells, sticky headers, search/filter/sort/expand, CSV/XLSX export with formula-injection prevention), task lists, definition lists.
- Rich code blocks (syntax highlighting, line selection/copy, diffs side-by-side, file/commit links, apply-through-review), citations/trusted links.
- Mermaid/diagrams/charts/math/LaTeX/image galleries/artifact previews with isolated rendering.
- Streaming incremental rendering, reconnection resume without duplication, stable scroll/follow behavior, robust partial-fence/table handling.
- Arabic RTL/mixed-direction isolation and code LTR handling; full accessibility verification.

All AI-generated structured actions must remain subject to server-side authorization regardless of renderer capabilities.
