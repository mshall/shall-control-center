# V6.5 §5/6 — Plugins → Discover UI module + composer Tools picker

**Status:** BUILT · FIXTURE_TESTED (12 Node tests, all pass) · **not merged, not wired into the client**
**Branch:** `swarm/v65-plugins-ui` · **Base:** `6041055` · **Worktree:** `.worktrees/worker-53-plugins-ui`
**Owner:** worker `w53-plugins-ui` (reports to lead / Integrator; never merges, pushes or edits `main`)
**As of:** 2026-12-21 (Asia/Dubai)

> **Headline:** a dependency-free, browser-safe ESM module renders the whole Plugins → Discover surface from a caller-supplied catalog snapshot + adapter runtime records, and the composer-adjacent Tools picker from the real `registry.discoverTools()` list. It hard-codes **no** provider availability: with only the merged 40-row catalog it shows **4 Ready · No sign-in required** and **36 Configuration required** from the snapshot; live distinctions (`Connected`, `Connected · Limited`, `Missing dependency`, `No credential`, …) appear only from supplied runtime health envelopes. **No existing file was edited** — shell/client wiring is the lead's integration point (§4).

## 1. Files added (new files only)

| File | Purpose |
| --- | --- |
| `apps/local-runtime/src/pluginDiscover.js` | Pure browser-safe UI module: escaped HTML renderers, view-model builders, state reducers, state derivation from catalog snapshot + adapter health/records, search (typo + Arabic), keyboard/ARIA helpers, theme-safe CSS. 0 imports, 0 Node built-ins, 0 DOM/network/storage access. |
| `apps/local-runtime/test/v65-plugins-ui.test.js` | 12 Node tests (no DOM dependencies) covering 40 rows, grouped sections/chips/counts, search parity with `queryCatalog`, filters, detail panel for all 40 rows, all state distinctions, favorites/recents, tools picker, escape/XSS, ARIA/keyboard, CSS hygiene. |
| `docs/implementation/workstreams/v65-plugins-ui.md` | This handoff. |

No changes to `v3-client.js`, `app.js`, `v3-shell.js`, `v3-style.css`, `settingsRegistry.js`, `shortcuts.js`, the catalog/adapters package, package manifests/lockfiles or other docs. No new dependencies. No merge, push or `main` edit.

## 2. What is implemented against V6.5 §5/6

| Requirement | Implementation | Test evidence |
| --- | --- | --- |
| Plugins → Discover grouped catalog | `buildDiscoverModel({catalog, adapters, state})` → 8 groups in catalog order; each `<section aria-labelledby>` holds cards; `renderDiscover(...)` returns the whole surface as an HTML string. | `all 40 catalog rows render grouped…` (40 cards, 8 sections, section counts = card counts) |
| Search (typo, Arabic), category chips, counts | `matchPluginEntries(entries, query)` mirrors `catalog.queryCatalog` scoring (Damerau–Levenshtein typo budget, NFKD + Arabic diacritic/hamza/ta-marbuta folding, all-token AND, phrase bonuses). Chips (`All` + 8 groups) carry counts before the group filter; result summary + `aria-live` count; search input keeps the raw query. | `typo, Arabic and alias search matches catalog queryCatalog ranking` — parity for `githbu`, `ملفات`, `سحابة`, `tickets`, `docker`, `DOCKER`, `Cloud Run`, `أمازون`, `قاعدة بيانات`, `zzzzqq`, `""`; `category chips, view tabs…` |
| Cards: icon slot / name / publisher / status / access / cost / primary action | `model.cards[]` + `renderPluginCard`: escaped icon **slot** (no SVG/URL; `data-icon-slot`, `data-icon-reference`, `data-icon-slug`, letter fallback), name (button opens detail), publisher, state chip (`data-pd-state`), `Read-only`, cost label + note, state-driven CTA with `data-pd-intent` (`invoke`, `setup`, `enable`, `check`, `retry`, `blocked`). | 40-row test asserts every field for all 40; `4` snapshot `invoke` CTAs + `36` `setup` CTAs |
| Detail panel: requirements / data destination / actions / scopes / limitations / last operation / verification / disconnect | `buildDiscoverModel().detail` + `renderPluginDetail`: prerequisites, auth methods, environments, data destination, every action (title, description, access, risk, params, Run button enabled only when state is `ready`/`connected`/`limited` and not blocked), scopes, limitations, cost, last operation (from supplied runtime only), verification snapshot (label, asOf, evidence, liveVerified), disconnect (button only when supplied/derived `canDisconnect`; otherwise honest reason text), https-only docs links, icon credit. | `detail panel covers … for all 40 rows`; checks configuration-required GitHub (2 disabled Run buttons, no account), snapshot-ready Git (Run buttons enabled), connected GitHub (last operation, checked-at, Disconnect, invoke CTA), detail survives when row filtered out |
| States: Ready / Connected / Limited / Configuration required / Missing dependency / No credential | `PLUGIN_UI_STATE_DEFS` + `derivePluginState(entry, record)` (see §3). Labels: `Ready · No sign-in required`, `Connected`, `Connected · Limited`, `Configuration required`, `Missing dependency`, `No credential` + `Disabled`, `Not enabled`, `Blocked`, `Connection error`, `Simulated only — not a working integration`, `Not checked`. `primaryCtaFor` changes intent per state. | `ready/connected/limited/configuration-required/missing-dependency/no-credential … are distinct` — every state via its health envelope/record path; runtime-mix model counts 4 runtime reports |
| Favorites / recents / list–grid / empty states | `createDiscoverState` + `discoverReducer` (`toggleFavorite`, `select` records recent newest-first de-duped capped, `hydrate`, `reset`, `setView`, `setLayout`, `clearQuery`, `clearFilters`, `clearAllFilters`, `clearRecents`); view tabs `All plugins / Favorites / Recently viewed` with counts and `aria-pressed`; `data-pd-layout="list|grid"` + CSS grid auto-fill; empty states for no-catalog, no-query-match (with suggestions + clear actions), hidden-by-filter, empty favorites, empty recents, empty group. | `category chips, view tabs, list/grid layout …`; `favorites/recents reducers are pure, bounded and JSON-serializable` |
| Tools picker near composer with inclusion/exclusion + workspace/project/agent restriction summaries | `createToolsPickerState` + `toolsPickerReducer` (`open/close/toggleOpen`, query, include, exclude, resetTool, setRestrictions merge, clearRestrictions, reset); `buildToolsPickerModel({tools, adapters, state, catalog})`; `renderToolsPicker`. Tools are **only** the supplied discovered list (`registry.discoverTools()`) or `adapters.tools`; catalog metadata is never turned into a tool list. Exclusion wins; an explicit inclusion list limits availability to included tools; disabled adapters' tools are dropped. `summarizeToolRestrictions` builds `Applies to any workspace, any project and any agent.` or `Restricted: Workspace: … · Project: … · Agent: …` from canonical or flat restriction input. Trigger has `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls`; panel is `role="dialog"`, `hidden` until open, with Search, live count, restriction parts, per-tool Include/Exclude `aria-pressed` buttons and an honest no-tools empty state. | `Tools picker uses real discovered tools, inclusion/exclusion, search and restriction summaries` — real `createCatalogAdapters()` registry, `git`+`github` enabled → 4 tools; include/exclude/reset/search/restrictions/disabled-filter/no-tools all asserted |
| Accessible labels / keyboard / ARIA | Native `button type="button"`, `label for`, search `role="search"` + `aria-describedby`/`aria-controls`, `role="status" aria-live="polite"`, groups with `aria-label`, `aria-pressed`, `aria-expanded`, `aria-controls`, `role="region" aria-labelledby`, `role="dialog"`, all dynamic labels escaped. Pure keyboard helpers: `discoverKeydown` (`/` → search, Escape closes detail → clears query → clears filters, Arrow/Home/End move selection, grid-only Left/Right), `toolsPickerKeydown` (Escape closes, `/` focuses tools search). `discoverActionFromDataset` / `toolsActionFromDataset` map `data-pd-*` datasets to reducer actions (host-owned `primary`/`run-action`/`disconnect` → `null`). | `accessible labels/ARIA, keyboard helpers and dataset→action mapping` |
| Theme-safe CSS, escaped HTML, no raw untrusted SVG | `pluginDiscoverCss()`: only `currentColor`, `inherit`, `transparent` and `rgba(127,127,127,…)` translucent tokens; no hex/hsl colours, no `url()`, no `@import`, no fixed positioning; `:focus-visible`, reduced-motion media query, 860px/520px responsive breakpoints, auto-fill grid, `overflow-wrap:anywhere`. Every dynamic value goes through `escapeHtml`; only `https:` doc URLs become `href`; icon slot is text/data attributes only (no SVG/img). | `hostile catalog values are escaped …` (hostile name/publisher/description/labels/evidence/docs/tool fields → no `<script>/<svg>/<img>/<iframe>` or event-handler attributes, no `javascript:` href); `CSS is theme-safe…` (no hex/rgb-except-neutral/hsl/url/@import; balanced tags, unique ids) |

## 3. State derivation contract (no fake availability)

`adapters` is the caller-supplied adapter data: either a records map/array keyed by catalog id, or a bundle `{ records, tools }` (`tools` = `registry.discoverTools()` output for **enabled** adapters).

Per-plugin record fields (all optional; supplied by host):

```js
{
  enabled?: boolean, installed?: boolean,            // enabled:false → Disabled (installed:true) / Not enabled
  health?: { ok:true, data:{...} }                   // adapter.healthCheck() envelope, unchanged
         | { ok:false, error:{ code, message, remedy } },
  checkedAt?: string, credential?: 'present'|'missing',
  connectedAs?: string, limitations?: string[], limited?: boolean,
  blockedActionIds?: string[], canDisconnect?: boolean,
  lastOperation?: { status, title, actionId, summary, at, remedy },
  state?: <a PLUGIN_UI_STATE_DEFS id>, detail?, remedy?, source?, liveVerified?
}
```

Derivation order in `derivePluginState(entry, record)`:

1. explicit `record.state` (host override);
2. `record.health.ok === true` → `ready` when the entry's auth kinds are only `none`; `limited` when `record.limited` or `record.limitations` / `data.limitations` is non-empty; else `connected`. `health.data.account/username/login/email/name` or `version` becomes the detail, `checkedAt` is kept, source = `adapter-health`;
3. `record.health.ok === false` → `error.code` map:
   - `configuration_required` → `no-credential` when `record.credential === 'missing'` or (credential unstated **and** every declared auth kind is credential-only: `oauth`/`token`/`app`), else `configuration-required` (e.g. kubeconfig context, missing project/region);
   - `missing_tool` / `missing_dependency` → `missing-dependency`;
   - `unauthorized` → `no-credential`; `forbidden` → `limited`; `disabled` → `disabled`;
   - `policy_denied` / `blocked` → `blocked`; everything else → `error`.
   `error.message` is the detail, `error.remedy` the next step;
4. record without health: `enabled:false` → `disabled`/`not-enabled`; `credential:'missing'` → `no-credential`; `installed:false`/`available:false` → `not-enabled`;
5. no runtime result → catalog verification snapshot: `live-verified` → `ready` (no sign-in) or `connected`; `configuration-required` → `configuration-required`; `implemented-simulated` → `simulated-only`; `blocked` → `blocked`; `missing` → `missing-dependency`; otherwise `unknown`. Source is explicitly `catalog-snapshot` and the card detail says `Catalog snapshot (2026-12-21): …`.

**Honest snapshot result (real catalog only):** 4 `ready` (git, sqlite, docker, ollama) + 36 `configuration-required`; `counts.runtimeReported === 0`; footer says *"No adapter runtime health check reported — card status reflects the catalog snapshot, not a live check."* After the host supplies `healthCheck` envelopes, the 33 credential-gated rows with no credential become `no-credential`, Playwright/Blender `missing_tool` → `missing-dependency`, Kubernetes `configuration_required` → `configuration-required`, and the four live local tools → `ready`. No provider was contacted by this workstream; runtime-health tests use the documented envelope shape with fixture values.

## 4. Integration notes for the lead (no existing file was edited)

### 4.1 Serve the module

`apps/local-runtime/src/app.js` already serves pure sibling modules (`/v3/experienceRoute.js`, `/v3/settingsRegistry.js`, `/v3/shortcuts.js`). Add the same pattern for `pluginDiscover.js`:

```js
const V3_PLUGIN_DISCOVER = readFileSync(new URL('./pluginDiscover.js', import.meta.url), 'utf8');
app.get('/v3/pluginDiscover.js', (c) => c.body(V3_PLUGIN_DISCOVER, 200, {
  'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache',
}));
```

Then in `v3-client.js`: `import { pluginDiscoverCss, buildDiscoverModel, renderDiscover, … } from './pluginDiscover.js';`

The module has **zero imports**, so serving the file as-is is sufficient (no bundler step). `pluginDiscoverCss()` should be injected once (append a `<style>` or extend `v3-style.css` via the existing CSS collection) and `pluginDiscoverClientScript` is not needed — the host wires DOM events (below).

### 4.2 Data inputs

- **catalog**: pass the merged snapshot from `packages/shall-plugins/src/catalog.js` — either `CATALOG` (`{schemaVersion, catalogVersion, asOf, iconPack, groups, entries}`), the module namespace (`{entries, groups, asOf, …}`), the `getCatalogSnapshot()` JSON, or just an entry array. The module validates/normalizes it (`normalizeDiscoverCatalog`).
- **adapters runtime records**: build per-plugin records from the host's real state only:
  - `enabled` / `installed` from the adapter registry (`registry.isEnabled(id)`), and/or the existing `PluginService` enable state (`GET /api/v1/plugins` / `pluginService.list()`);
  - `health` = the raw result of `await adapter.healthCheck(ctx)` from `createCatalogAdapters()` (envelope `{ok,data}` / `{ok:false,error:{code,message,remedy}}`), with `checkedAt` = ISO time; do not check a provider without a credential; pass `credential:'missing'` when no credential exists so mixed-auth entries (AWS/GCP) read as `No credential`;
  - `lastOperation` = the last invoke envelope summarised by the host (`{status:'ok'|'error', title, actionId, summary, at, remedy}`);
  - `canDisconnect` = whether a stored credential exists; `limitations` / `limited` = host-supplied partial-access facts;
  - an optional explicit `state` override when the host has a more precise truth.
  - `tools` = `registry.discoverTools()` (only enabled adapters); `createAdapterRegistry({adapters:createCatalogAdapters(), permissionCheck: pluginServiceGate(pluginService)})` is the merged contract from w49.
- The module never calls `healthCheck`, `invoke`, the network or storage. `discoverActionFromDataset`/`toolsActionFromDataset` return `null` for host-owned controls (`primary`, `run-action`, `disconnect`) — the host executes them.
- **State**: keep `createDiscoverState()` / `createToolsPickerState()` in memory; persist `favorites`, `recents`, `layout` (and the tools picker's `included`/`excluded`/`restrictions` if it should survive reloads) via the existing settings store. `discoverReducer`/`toolsPickerReducer` are pure and JSON-serializable.

### 4.3 Minimal wiring sketch

```js
import {
  pluginDiscoverCss, createDiscoverState, createToolsPickerState,
  discoverReducer, toolsPickerReducer, buildDiscoverModel, buildToolsPickerModel,
  renderDiscover, renderToolsPicker, discoverKeydown, toolsPickerKeydown,
  discoverActionFromDataset, toolsActionFromDataset,
} from './pluginDiscover.js';

// once
document.head.appendChild(Object.assign(document.createElement('style'), { textContent: pluginDiscoverCss() }));

let discover = createDiscoverState(loadPersistedDiscover()); // {favorites, recents, layout}
let picker = createToolsPickerState({ included: …, excluded: …, restrictions: { workspace, project, agent } });
let catalog = CATALOG;        // or JSON snapshot from the host
let adapters = { records: adapterRuntimeRecords(), tools: registry.discoverTools() };

function paintDiscover() {
  const host = document.getElementById('plugin-discover-host');
  host.innerHTML = renderDiscover({ catalog, adapters, state: discover });
  if (discover.selectedId) { /* host: record recent was already applied by reducer */ }
  persistDiscover({ favorites: discover.favorites, recents: discover.recents, layout: discover.layout });
}
function paintTools() {
  document.getElementById('composer-tools-host').innerHTML = renderToolsPicker({ tools: adapters.tools, adapters, catalog, state: picker });
}

document.getElementById('plugin-discover-host').addEventListener('click', async (event) => {
  const el = event.target.closest('[data-pd-action]'); if (!el) return;
  const action = discoverActionFromDataset(el.dataset);
  if (action) { discover = discoverReducer(discover, action); paintDiscover(); return; }
  // host-owned controls:
  if (el.dataset.pdAction === 'primary' || el.dataset.pdAction === 'run-action') {
    if (el.dataset.pdIntent && el.dataset.pdIntent !== 'invoke') { /* route to setup/enable/check/retry flow */ return; }
    await invokeWithApprovals(el.dataset.pluginId, el.dataset.actionId); // then update adapters record.lastOperation → repaint
  }
  if (el.dataset.pdAction === 'disconnect') { await disconnectFlow(el.dataset.pluginId); paintDiscover(); }
});
document.getElementById('plugin-discover-host').addEventListener('input', (event) => {
  if (event.target.id === 'shall-pd-search') { discover = discoverReducer(discover, { type: 'discover.setQuery', query: event.target.value }); paintDiscover(); /* restore focus + caret */ }
});
document.getElementById('plugin-discover-host').addEventListener('keydown', (event) => {
  const model = buildDiscoverModel({ catalog, adapters, state: discover });
  const r = discoverKeydown(discover, event.key, { visibleIds: model.visibleIds, grid: discover.layout === 'grid', isEditable: event.target.matches('input, textarea, [contenteditable]') });
  if (r.handled) {
    event.preventDefault(); discover = r.state; paintDiscover();
    if (r.focus === 'search') document.getElementById('shall-pd-search')?.focus();
    else if (r.focus?.startsWith('card:')) document.querySelector(`[data-pd-action="open"][data-plugin-id="${CSS.escape(r.focus.slice(5))}"]`)?.focus();
  }
});
// Tools picker: same delegation with toolsActionFromDataset + {type:'tools.setQuery'} on input; host executes selection via adapter.invoke
```

> The sketch is illustrative; the host owns focus restoration after re-render (search input keeps `value` from state). Do not auto-invoke on `primary` unless `data-pd-intent="invoke"`; `setup`/`enable`/`check`/`retry`/`blocked`/`none` are not invocation requests.

### 4.4 DOM / data-attribute contract

| Selector / attribute | Meaning |
| --- | --- |
| `#shall-pd` (`data-pd-root`, `data-pd-layout`, `data-pd-view`, `data-pd-group`) | Discover root |
| `#shall-pd-search`, `#shall-pd-count` | search input; `role="status" aria-live="polite"` summary |
| `[data-pd-action="set-group"]` + `data-group` | category chip → `discover.setGroup` |
| `[data-pd-action="set-view"]` + `data-view` | All/Favorites/Recently viewed → `discover.setView` |
| `[data-pd-action="set-layout"]` + `data-layout` | list/grid → `discover.setLayout` |
| `[data-pd-action="open"]` + `data-plugin-id` | card title → `discover.select` (opens detail + records recent) |
| `[data-pd-action="close-detail"]`, `favorite` + `data-plugin-id` | close detail; toggle favorite |
| `[data-pd-action="clear-query" | "clear-filters"]`, `set-view` in empty state | empty-state remedies |
| `[data-pd-action="primary"]` + `data-plugin-id`, `data-pd-intent`, `data-action-id` | host-owned CTA; invoke only when intent = `invoke` |
| `[data-pd-action="run-action"]` + `data-plugin-id`, `data-action-id` | host-owned per-action Run (button `disabled` unless the state allows it) |
| `[data-pd-action="disconnect"]` + `data-plugin-id` | host-owned disconnect (only rendered when `canDisconnect`) |
| `#shall-pd-tools`, `#shall-pd-tools-trigger`, `#shall-pd-tools-panel`, `#shall-pd-tools-search`, `#shall-pd-tools-count` | composer Tools picker |
| `[data-pd-action="tools-toggle" | "tools-close" | "tools-include" | "tools-exclude" | "tools-reset-tool" | "tools-reset" | "tools-clear-restrictions"]` | picker controls → `toolsActionFromDataset` |
| `[data-pd-restriction-part="workspace" | "project" | "agent"]` | restriction summary slot (host can add its own editor hooks) |
| `data-icon-slot`, `data-icon-reference`, `data-icon-slug`; the slot's text content is the escaped letter fallback | provider icon slot for a licensed local icon set (no bundled art) |
| `data-pd-state` on `.shall-pd-card` / `.shall-pd-detail` / status chip | canonical UI state id |

### 4.5 Exports (all pure, `pluginDiscover.js`)

```js
// constants
PLUGIN_DISCOVER_VERSION, PLUGIN_UI_STATE_DEFS, PLUGIN_UI_STATE_IDS, DISCOVER_VIEWS, DISCOVER_LAYOUTS,
DISCOVER_DEFAULT_MAX_RECENTS, DISCOVER_IDS

// utilities / search / data normalization
escapeHtml, safeHttpsUrl, normalizeDiscoverText, discoverEditDistance,
scorePluginEntry, matchPluginEntries, searchPluginEntries,
normalizeDiscoverCatalog, normalizeAdapterRecords

// state derivation / restrictions
derivePluginState, primaryCtaFor, normalizeRestrictions, mergeToolRestrictions, summarizeToolRestrictions

// state containers
createDiscoverState, discoverReducer, createToolsPickerState, toolsPickerReducer

// view models + renderers
buildDiscoverModel({catalog, adapters?, state?}) → { version, unavailable, asOf, state, query, counts, chips,
  viewTabs, layouts, sections, cards, visibleIds, detail, empty, summary, snapshotNote }
buildToolsPickerModel({tools?, adapters?, state?, catalog?}) → { open, query, state, tools, allToolNames,
  counts:{discovered,visible,included,excluded,available}, restrictions, empty, trigger }
renderDiscover({catalog, adapters?, state?}) | renderDiscover({model}) → HTML string
renderToolsPicker({tools?, adapters?, state?, catalog?}) | renderToolsPicker({model}) → HTML string
renderPluginCard(card), renderPluginDetail(detail)
pluginDiscoverCss() → CSS string

// keyboard + DOM dataset mapping
discoverKeydown(state, key, {visibleIds, grid?, isEditable?}) → {state, handled, focus}
toolsPickerKeydown(state, key, {isEditable?}) → {state, handled, focus}
discoverActionFromDataset(dataset), toolsActionFromDataset(dataset)
```

`buildDiscoverModel` result fields: `counts = {total, beforeGroup, catalogTotal, byGroup, byStatus, catalogByStatus, favorites, recents, runtimeReported}`; each card `{id, catalogId, name, shortName, publisher, description, group, groupLabel, icon, state, verificationState, verificationLabel, access, cost, costLabel, costNote, primaryAction, favorite, recent, selected}`; detail adds `verification, checkedAt, requirements, authMethods, environments, dataDestination, actions, scopes, limitations, riskNote, lastOperation, disconnect, docs`.

## 5. Verification evidence (this worktree, 2026-12-21)

```bash
node --check apps/local-runtime/src/pluginDiscover.js   # ok
node --test --test-reporter=spec apps/local-runtime/test/v65-plugins-ui.test.js
# tests 12 · suites 0 · pass 12 · fail 0 · cancelled 0 · skipped 0 · duration ≈150 ms
```

- Search parity test compares against the real `catalog.queryCatalog` for 13 queries (typo `githbu` → github; `ملفات` → google-drive, onedrive, dropbox, notion; `سحابة` → aws, google-cloud, microsoft-azure, huawei-cloud, cloudflare, digitalocean, google-drive; `tickets` → jira, linear, asana, trello).
- Tools tests use the real adapter contract: `createAdapterRegistry({adapters: createCatalogAdapters()})`, `enable('git')`, `enable('github')`, `discoverTools()` → 4 tools (`github.repos.list`, `github.pulls.summary`, `git.status`, `git.diff`) — no mocks, no provider call.
- All 40 catalog rows: detail panel content checked for every row; card/state/CTA checked for every row; only the 4 snapshot-live local tools get an invocable CTA, the other 36 get `Set up to …`.
- Full local-runtime suite (same worktree): `cd apps/local-runtime && node --test test/*.test.js` → **tests 403 · pass 402 · fail 1**; the one failure is `test/ops-cli.test.js` "port conflict: the server selects the next free port…" (`exited-during-start` while many parallel test servers run). It **passes in isolation** (`node --test test/ops-cli.test.js` → 6/6 pass), and the same suite **without** this new test also fails one live-server test (different one: `v63 runtime diagnostics live`). Treat the parallel-suite failure as environment flake, not a regression from this module (the module is not imported by the runtime server and starts no process/port).
- `node scripts/secret-scan.mjs` → `secret scan passed: 785 tracked text files, 0 findings (current tree only)` after commit (784 before the new files were tracked; the module contains no credential strings).
- `git status --short` before commit: only the three new scoped files. No existing file touched.

Re-run:

```bash
cd apps/local-runtime
node --test --test-reporter=spec test/v65-plugins-ui.test.js
node --test test/*.test.js        # full suite; see parallel live-server flake note above
cd ../.. && node scripts/secret-scan.mjs
```

## 6. Remaining work / limits (honest)

1. **Not wired**: no existing file was edited. `app.js` does not serve the module yet; `v3-client.js` does not import/render it; `v3-shell.js`/`v3-style.css` do not inject the CSS; there is no Plugins route mounted, no composer trigger wired, no event listeners, no persistence hook. All of §4 is the lead's integration point.
2. **No live browser evidence**: tests are Node string/model assertions (no DOM, no screenshot, no Playwright run). Accessibility attributes/roles, keyboard helpers and CSS were verified statically and in unit tests only; real screen-reader/keyboard/zoom/browser checks remain.
3. **No icon artwork**: the card uses a provider icon **slot** (`data-icon-reference="simple-icons:<slug>"`, escaped letter fallback). The Simple Icons 16.41.0 set / official vendor artwork was not bundled (w49 scope left this to UI integration). Huawei Cloud still only references the parent `huawei` mark (product glyph unconfirmed). Host must resolve the slot from a licensed local icon set and keep `aria-hidden`/visible name intact.
4. **Host-owned flows**: OAuth / token acquisition, Keychain storage, credential selection/switching, health checks, approved-root selection, invoking actions, disconnect execution and policy approval are **not implemented here**. The UI only renders supplied state and emits data attributes/intents; `primary`/`run-action`/`disconnect` map to `null` in the dataset helpers on purpose.
5. **Runtime state is only as truthful as the supplied records**: the module cannot verify health itself. With only the catalog snapshot it shows 4 Ready + 36 Configuration required (snapshot dated 2026-12-21); `no-credential`/`missing-dependency`/`limited`/`connected` require host-provided `healthCheck` envelopes/records. The tests' health envelopes are fixtures for UI state logic, not provider verification; no SaaS provider was contacted.
6. **Search parity is a mirror**: the module re-implements `queryCatalog`'s matcher over the caller-supplied entries (needed to stay dependency-free/browser-safe). The parity test guards drift for the listed queries; if w49's catalog scoring changes, update `pluginDiscover.js` and the parity fixtures together.
7. **English-only UI copy**: Arabic keywords/aliases are searchable (Arabic normalization tested), but labels, empty states, ARIA strings and date strings are English. No RTL/dir handling or i18n dictionary was added; CSS uses logical properties where practical.
8. **No pagination / no server calls**: all matching rows are rendered (max 40 in this catalog; query bounded to 200 chars; recents capped at 8 by default). Tool search is substring-based (not typo-tolerant). Full catalog re-render is expected on each state change via `innerHTML` (host should restore focus/caret; see sketch).
9. **Verification snapshot is copied, not refreshed**: the detail panel shows the catalog's `verification.asOf/evidence` unchanged and separately shows the runtime `checkedAt`; if the host runs health checks and wants a different verification label it should pass an explicit state/detail override.
10. **Parallel suite flake**: see §5 — a live-server test can fail when the whole local-runtime suite runs concurrently in this multi-worker environment; it passes in isolation and is not caused by this module.
