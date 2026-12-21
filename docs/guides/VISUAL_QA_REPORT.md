# Visual QA Report — Phase 2 synthetic headless pass (2026-12-21)

**Status: SYNTHETIC_TESTED, partial.** This extends the earlier smoke into tablet/mobile/desktop
scenarios, a longer synthetic thread, discovery/save persistence, deep links and injected
loading/error states. **It is not full visual acceptance.** No shell/runtime source was changed
in this pass; findings are reported for the lead.

- Base: `3768321` · branch `swarm/visual-qa-phase2`
- Run: `node scripts/visual-qa.mjs` (2026-12-21, metrics generated `2026-12-21T03:19:03Z`)
- Metrics JSON: [`reports/screenshots/phase2-visual-qa.json`](../../reports/screenshots/phase2-visual-qa.json)
- 35 PNGs under `reports/screenshots/phase2-*.png` (dimensions and bytes in `screenshots[]` of the JSON)

## 1. What was actually run

**Harness.** Headless Google Chrome driven by a temporary `playwright-core@1.66.1` client at
`/tmp/shall-visual/node_modules/playwright-core` (not a `package.json` dependency). The new
reproducible runner is [`scripts/visual-qa.mjs`](../../scripts/visual-qa.mjs); it derives the repo
root from its own path, so it can be run from anywhere. Optional environment: `PLAYWRIGHT_CORE`,
`CHROME_PATH`, `KEEP_QA_DATA=1`.

**Isolation.** Each run creates `/tmp/shall-visual-phase2-<random>` as `SHALL_DATA_DIR`, chooses an
ephemeral loopback port, and removes the data dir afterwards. This run used server port **53479**
then a second server process on **54311** for the restart check. Env: `SHALL_COCKPIT_AUTOSTART=0`,
`SHALL_PROMPT_POLL_MS=50`, `SHALL_OWNER_NAME='QA Synthetic Owner'`,
`SHALL_OWNER_EMAIL='qa-owner@example.test'`. No live Control Center data directory was opened.
Integration discovery necessarily probes the host's installed CLIs (that is the feature under
test); its results are the host's real installed-tool list, not Control Center data.

**Synthetic seed** (created only through public HTTP APIs):

| Project | Id | Contents |
|---|---|---|
| Synthetic Aurora QA | `p_fe4fde53` | 8 fictitious Ask prompts (mixed Arabic/English, Arabic-only, code-fence sample, four numbered “long thread” prompts, a 160-char unbroken-token overflow probe, and an acceptance-check prompt) |
| Synthetic Beacon QA | `p_e079a81d` | no prompts (sidebar/list only) |
| Synthetic Empty QA | `p_877f4bf3` | no prompts (empty-state check) |

All 8 Aurora prompts settled to `status: waiting` with the honest error
`No local conversational model is available; this mode does not escalate to a metered API.`
(no model was called, no output text). `#thread > div` = 8 runs; 8 `waiting for capacity` badges;
8 Cancel buttons; each run had a 4-step collapsed action log. Runs render newest-first. Tiptap
(`.ProseMirror`) loaded at all three widths (editor height 120 px at 1440, 80 px at 768/390 when
Compose is active) with no fallback composer.

**Viewports × themes × scenarios**:

- **Desktop 1440×1000:** Overview light; Command Center light + dark (viewport and full-page);
  Integrations discovery light + dark + full agent grid element; save state; empty project light;
  post-restart light; injected loading/error states.
- **Tablet 768×1024:** Overview light; Command Center light + dark, plus scroll-to-bottom light;
  Integrations discovery light + dark (both after the desktop save, so DeepSeek shows Enabled).
- **Mobile 390×844:** same set as tablet (Overview light; Command Center light + dark + bottom;
  Integrations light + dark), plus mobile deep-link pages for `#compose`, `#integrations`,
  `#outcomes`.
- **20 bounding-box layout audits** (8 desktop, 6 tablet, 6 mobile): document/body scroll width,
  elements outside the viewport (excluding horizontal scrollers), leaf text clipped/overflowing its
  own box, pairwise overlap of visible interactive controls, sidebar/main overlap, active-project
  and active-tab visibility inside their horizontal strips, composer containment, visible
  `/Users/…` path tokens.
- **Deep links** (fresh pages, 1280×900): `#compose`, `#integrations`, `#models`, `#kanban`,
  `#outcomes`, `#cost`, `#workforce`, `#fleet`.
- **Request-intercepted states** (Playwright routes; no product edits): held `/api/v1/state/summary`;
  held `/api/v1/prompts?projectId=…`; HTTP 500 thread; aborted thread request; HTTP 500 discovery.
  Contexts using route interception set `serviceWorkers: 'block'` so interception is deterministic.
- **Save/restart:** ticked DeepSeek in the real UI → `Save selected agents` → checked status/API →
  killed the server (clean exit 0) → started a new server process with the same data dir and a new
  port → re-discovered in a fresh browser context.
- Test-only DOM touch: a `data-qa-bubble` attribute was set on two user bubbles to take element
  screenshots. It has no visual effect.

### Privacy/path check

Across all 20 audits the **visible** page text contained **0** `/Users/…` tokens. Agent-card paths
render as `~/…` (and `/Applications/DeepSeek Harness.app` for the app bundle). The only
`/Users/…` string in page HTML is the shell's hidden import-dialog placeholder
`/Users/you/projects/my-repo`; it is not visible in any screenshot and is recorded sanitized as
`/Users/<user>` in the JSON. The committed JSON was checked for the real user name (0 occurrences).

## 2. Observed results

### 2.1 Layout, overflow and overlap audit

| Viewport | Audits | Max horizontal page overflow | Elements outside viewport* | Leaf text clipped/overflowing | Interactive overlaps at scroll top | After scroll-to-bottom |
|---|---:|---:|---:|---:|---:|---:|
| Desktop 1440 | 8 | 0 px (`scrollWidth === 1440`) | 0 | 0 | 0 | n/a |
| Tablet 768 | 6 | 0 px (`scrollWidth === 768`) | 0 | 0 | 2 (light + dark, one each) | 0 |
| Mobile 390 | 6 | 0 px (`scrollWidth === 390`) | 0 | 0 | 8 (4 per theme) | 0 |

\* Excludes elements inside an ancestor with `overflow-x: auto/scroll` (e.g. the scrollable
`#tabs` and `#project-list` strips).

- All audits: `sidebarMainOverlap: null`, `composer` inside the viewport on every Compose audit,
  sidebar/main correctly stacked at ≤860 px; both light and dark themes applied
  (`data-theme` matched the requested theme in every audit). No clipped leaf text was detected.
- **The top-of-page overlaps are the sticky composer covering thread content behind it**, not
  overlapping controls in the composer itself: at 768 the compositor editor (`.ProseMirror`)
  intersects a preceding run's Cancel button (59.7×16.3 px); at 390 the composer controls
  (attach `+`, mode, priority, send) intersect the preceding run's `Action log (4 steps)`
  summary (e.g. 95×15 px for mode). The bottom audits have 0 overlaps and the composer then sits
  in flow after the last run (tablet top 824.1 / bottom 976.1 of 1024; mobile top 643.9 /
  bottom 795.9 of 844). Content is reachable by scrolling, so this is **not counted as a defect**;
  it is a UX consideration for a sticky composer over a page-scrolled thread.
- `-full` PNGs are full-page captures; Chromium draws the sticky composer mid-thread (around the
  first viewport boundary). That is a capture artifact — use the viewport and `-bottom` captures
  for layout judgement. They are kept to show the complete thread content.
- Long unbroken token probe wrapped inside the user bubble at 390 and 1440; no horizontal page
  overflow and no clipped bubble text (`word-break: break-word`).
- The thread uses literal text in the user bubble: the fenced TypeScript snippet displays as
  literal triple-backtick text (expected for a user prompt, not rendered as code).
- Mobile project strip / deep-link findings are in §3. Measurements: `#project-list` at 390 is
  645 wide vs 366 client width; `#tabs` is 992 wide vs 366 client width.

### 2.2 Mixed Arabic/English and Arabic-only bubbles

- Mixed bubble (1440): 877×67 px, no overflow; Arabic-only: 649×46 px, no overflow.
- Computed `direction` is **`ltr`** for both; `dir` attribute is `null`; `white-space: pre-wrap`,
  `word-break: break-word`, `overflow-wrap: normal`.
- Visual inspection of both element screenshots: the Arabic sentences, the embedded Latin
  `Ask`/`Execute` runs and the Arabic question mark read acceptably in these two samples. No
  visible misordering was observed; the missing `dir="auto"` is a residual bidi risk (see §3 D5).
- At 390 the mixed bubble wraps over five lines and stays inside its 78%-max-width bubble; the
  Arabic-only bubble wraps inside the bubble too.

### 2.3 Integrations discovery, save and restart persistence

- `Discover installed agents` rendered **11** cards: DeepSeek Harness, Claude Code, OpenAI Codex
  CLI, Cursor Agent CLI, Kimi Code CLI, OpenCode, Gemini CLI, Ollama, LM Studio, MLX runtime,
  llama.cpp. Initial status: `Read-only discovery complete · 7 installed · 0 enabled. Tick agents,
  then Save selected agents.` Four checkboxes were disabled as not installed (`opencode`,
  `gemini-cli`, `lm-studio`, `mlx`). Installed paths are redacted (`~/.local/bin/claude`,
  `~/Library/Application Support/shall-control-center/tools/ollama/ollama`, …).
- Ticking `[data-agent-key="deepseek"]` and clicking `#agents-save` produced
  `Saved and verified · 1 selected · 1 enabled. Selections persist across restarts; registration
  and execution permission are separate.` The card showed the `Enabled` badge and a `Disable` +
  `Create handoff` button set; `GET /api/v1/agent-integrations` reported
  `{selected: true, enabled: true, installed: true, status: "handoff_ready"}` for `deepseek`.
- **Restart:** after a clean SIGTERM (exit code 0) and a new server process with the same temp data
  dir (port 54311), `/api/v1/agent-integrations` still reported `deepseek` selected+enabled; the
  active project was still `Synthetic Aurora QA`; all 3 projects and all 8 `waiting` prompt runs
  were present. After clicking Discover in a fresh browser context, the checkbox was still
  checked, the badge still `Enabled`, and the status was
  `Read-only discovery complete · 7 installed · 1 enabled…`.
- Layout shift observation (low): the card grid reorders after saving (DeepSeek moved from first
  card to third in the light screenshots) because the response order differs. Not counted as a
  functional defect, but it is a visible unexplained reorder.

### 2.4 Tab loaders and deep links

Each hash was loaded in a fresh page (no click). “Ready” means the panel was active **and** its
loader content existed. No page errors or console errors occurred except the `/api/v1/cost` 500
(D1).

| Hash | Ready | First content | Marker observed |
|---|---|---:|---|
| `#compose` | yes | 308 ms | `#thread > div` = 8 |
| `#integrations` | yes | 10 050 ms | `#llm-providers .card` = 5 |
| `#models` | yes | 437 ms | empty-catalog card present |
| `#kanban` | yes | 188 ms | 7 `.col` columns |
| `#outcomes` | yes | 257 ms | 4 `#dora-cards .card` |
| `#cost` | yes (error content) | 3 896 ms | 1 card, text `Cost data unavailable.` — see D1 |
| `#workforce` | yes | 289 ms | 7 `#wf-overview .card` |
| `#fleet` | yes | 245 ms | 1 empty-state card (`No agents yet — bootstrap the standard org.`) |

Timing varies between runs (the previous run: integrations 6.6 s, cost 2.7 s). These two panels
have no loading placeholder while their fetches run.

**Mobile deep links (390×844)** — correct panel/content loads, but the active tab is not scrolled
into view: `#tabs` `scrollLeft = 0`, `scrollWidth 992 / clientWidth 366`.
`#compose` active-tab visible fraction **0.94** (8 px clipped); `#integrations` **0**;
`#outcomes` **0**. See D4.

### 2.5 Loading and error states (injected requests)

| State | Injection | Observed |
|---|---|---|
| Overview loading | hold `GET /api/v1/state/summary` | `#status` = `Loading verified platform state…`, 0 metric cards, no spinner / `aria-busy`; recovered after release. Setup checklist is already visible. |
| Command Center loading | hold `GET /api/v1/prompts?projectId=…` | `#thread` shows the **wrong** “Select or create a project to open its conversations…” card and `#composer-status` says `Select a project first.` while the active project is visibly selected. No loading indicator / `aria-busy`. After release: 8 runs. |
| Thread HTTP 500 | route fulfils 500 `{error:'Synthetic QA error: conversation store unavailable (fabricated).'}` | Error string renders in `#thread`; `#composer-status` still says `Select a project first.`; **no retry control** (`#thread button` = 0). Console records the 500; no pageerror. |
| Thread network failure | `route.abort('failed')` for `/api/v1/prompts?projectId=…` | **`pageerror: Failed to fetch`** (unhandled rejection); `#thread` still shows the wrong “Select or create a project…” card; no failure message. |
| Discovery HTTP 500 | fulfil 500 on `/api/v1/agent-integrations/discover` | `#agents-onboard-status` = `Discovery failed: Synthetic QA discovery failure (fabricated).`; 0 cards; console 500; no page error. |
| Cost HTTP 500 | real fresh-install failure (no injection) | see D1: `#cost-policy` = `Cost data unavailable.`, `#cost-aws` and `#cost-providers` empty. |

Console/page errors across normal flows (desktop, tablet, mobile, after-restart, mobile deep
links): **0 console errors, 0 page errors**. Errors from the injected states above and the real
`/api/v1/cost` 500 are recorded separately in `buckets[]` (with normalized URLs).

## 3. Defects found (not fixed; exclusive scope forbids app edits)

### D1 — HIGH (fresh install): `GET /api/v1/cost` returns 500 when the data dir is new

- **Reproduction:** start the runtime with a fresh `SHALL_DATA_DIR`, then `GET /api/v1/cost`
  (or deep-link `/#cost`). Returns **500**. Server log: `Error: no such table: cloud_connections`
  at `apps/local-runtime/src/app.js:346`. Browser console records the 500.
- **UI:** the Cost heading and intro stay; `#cost-policy` contains only `Cost data unavailable.`;
  `#cost-aws` and `#cost-providers` stay empty (their headings are left dangling). Screenshot:
  [`phase2-desktop-error-cost.png`](../../reports/screenshots/phase2-desktop-error-cost.png).
- **Evidence:** `buckets[label="deep-link"].httpErrors`, `states.errorCost`,
  `serverRuns[0].logHead`, `deepLinks[tab=cost]`, `phase2-desktop-error-cost.png`.
- **Cause pointer:** `packages/shall-cloud/src/index.js:143` creates `cloud_connections` lazily
  (when a connection is recorded); `app.js:346` queries it unconditionally. `integrations.js:200`
  guards the same table with a try/catch.
- **Note:** the UI does not crash; it degrades to “Cost data unavailable.”, so this is a
  data/feature failure on a fresh install rather than a blank page.

### D2 — MEDIUM: Command Center loading/error states are misleading; network failure is unhandled

- **D2a — loading race.** With an active project, delay (Playwright route hold) `GET
  /api/v1/prompts?projectId=…` and open `/#compose`. During the wait `#thread` displays
  `Select or create a project to open its conversations. No prompt is sent until a project is
  explicitly chosen.` and `#composer-status` = `Select a project first.` even though
  `.proj.active` is `Synthetic Aurora QA 0`. After release the 8 runs appear. This reproduces in
  a normal context (no service-worker block). Root timing: the module-scope `loadThread()` runs
  before the classic async `loadProjects()` resolves `.proj.active`; `loadProjects()` later calls
  `loadInitiatives()` again. There is no loading placeholder/`aria-busy`.
  Evidence: [`phase2-desktop-loading-thread.png`](../../reports/screenshots/phase2-desktop-loading-thread.png),
  `states.loadingThread`.
- **D2b — HTTP 500 leaves stale composer status and offers no retry.** Fulfil the prompt GET with
  500 JSON `{error: "Synthetic QA error: conversation store unavailable (fabricated)."}`:
  `#thread` correctly shows that error string, but `#composer-status` still says
  `Select a project first.` and the thread has no retry button. Evidence:
  [`phase2-desktop-error-thread-http.png`](../../reports/screenshots/phase2-desktop-error-thread-http.png),
  `states.errorHttp`.
- **D2c — network failure is an unhandled rejection.** `route.abort('failed')` on the prompt GET
  produces `pageerror: Failed to fetch`; `#thread` remains on the wrong “Select or create a
  project…” card, with no failure message. Evidence:
  [`phase2-desktop-error-thread-network.png`](../../reports/screenshots/phase2-desktop-error-thread-network.png),
  `states.errorNetwork`.
- **Selectors:** `#thread`, `#thread .card`, `#thread button`, `#composer-status`, `#project-list .proj.active`.
- **Suggested direction (lead):** await/guard project readiness before the first `loadThread`, add
  try/catch plus a visible retry action, clear `composer-status` when a project is found, and use
  `aria-busy`/a loading skeleton.

### D3 — MEDIUM (mobile): the active project is off-screen in the horizontal project strip

- **Reproduction:** at 390×844 with three projects and `Synthetic Aurora QA` active (it is the
  oldest, and the list is newest-first), the project strip is scrolled to the start:
  `#project-list` `scrollWidth 645` / `clientWidth 366` / `scrollLeft 0`. The active
  `.proj.active` sits at the far right: **visible fraction 0**. The visible strip shows
  `Synthetic Empty QA` and a clipped `Synthetic Beacon QA`; the selected project is nowhere in
  view. Present in every 390 audit (Overview, Command Center, Integrations); tablet (768) and
  desktop show fraction 1.
- **Evidence:** [`phase2-mobile-overview-light.png`](../../reports/screenshots/phase2-mobile-overview-light.png),
  [`phase2-mobile-command-center-light.png`](../../reports/screenshots/phase2-mobile-command-center-light.png);
  `audits[viewport=mobile].projectList`.
- **Selectors:** `#project-list`, `#project-list .proj.active`.
- **Suggested direction:** scroll the active project chip into view after list render, or keep
  the active project first in the strip.

### D4 — MEDIUM-LOW (mobile): deep links load the panel but leave its nav tab out of view

- **Reproduction:** at 390×844 open `/#integrations` or `/#outcomes` in a fresh page. The active
  panel and loader content are correct, but `#tabs` stays at `scrollLeft 0`
  (`scrollWidth 992 / clientWidth 366`): the active tab is at x=763–860 (integrations) or
  864–950 (outcomes) while the nav is 12–378 → **visible fraction 0**. `/#compose` is 0.94 (8 px
  clipped). A user click scrolls the tab into view, which is why the click-path screenshots look
  fine.
- **Evidence:** [`phase2-mobile-integrations-deeplink-light.png`](../../reports/screenshots/phase2-mobile-integrations-deeplink-light.png),
  [`phase2-mobile-compose-deeplink-light.png`](../../reports/screenshots/phase2-mobile-compose-deeplink-light.png);
  `scenarios.mobileDeepLinks[]`.
- **Selectors:** `#tabs`, `#tabs button.active`.
- **Suggested direction:** on `showTab`, bring the active tab into view inside `#tabs` without
  scrolling the page.

### D5 — LOW / i18n observation: user bubbles do not set `dir="auto"`

- Both the mixed and the Arabic-only bubble inherit `direction: ltr` with no `dir` attribute
  (`scenarios.bubbles.*`: `direction: "ltr"`, `dirAttribute: null`). The tested samples rendered
  readably (see the two bubble screenshots), so this is **not** a confirmed visual misrender —
  but neutral punctuation, leading/trailing punctuation or mixed numbers in other RTL prompts
  would rely on bidi against an LTR paragraph direction. Adding `dir="auto"` to the user-bubble
  div is the small fix.
- Evidence: [`phase2-mixed-bubble-light.png`](../../reports/screenshots/phase2-mixed-bubble-light.png),
  [`phase2-arabic-bubble-light.png`](../../reports/screenshots/phase2-arabic-bubble-light.png).

## 4. Remaining gaps — what this pass does NOT verify

- **No full visual acceptance.** Only headless Chrome on macOS at 1440, 768, 390 (plus 1280 for
  the desktop deep-link pass). No Safari/Firefox, no touch input, keyboard-only flow, screen
  reader, contrast/WCAG, zoom, reduced motion/high contrast. Only the light/dark themes were
  exercised (not navy/sand/forest).
- **Visual inspection was representative**, not every screen: Overview/Command Center/
  Integrations were inspected at all three widths; `#models`, `#kanban`, `#outcomes`, `#cost`,
  `#workforce`, `#fleet` were only checked for loader readiness via deep link (cost also
  screenshotted). Structure, Cockpit, Kanban, Models, Workforce, Outcomes, Fleet were not
  visually audited at breakpoints.
- **No real assistant answer was rendered.** All 8 Ask runs end `waiting`; `output_text` is empty.
  Assistant-output features (markdown tables, citations, Mermaid/architecture, code diff, test
  report, nested task lists, approval/recovery UI) remain unverified. The user-bubble code fence
  is literal text.
- **No composer interaction via the UI:** prompts were seeded through the API. Send, attachments,
  Cancel, editor fallback, queue behavior, and restart during an in-flight run were not exercised
  (nor virtualization/performance of a very large thread). The thread is 8 runs.
- Loading/error states were simulated with Playwright route holds/fulfil/abort — not real server
  timeouts. Offline/PWA behavior was not tested (service worker blocked in intercepted contexts).
- Integration discovery is host-dependent (7 installed in this environment); expected lists can
  legitimately differ on another machine. The AWS budget/host cost probes were not audited beyond
  the fresh-install 500 in D1.
- RTL checking is limited to two synthetic bubbles; no layout-wide Arabic/RTL pass.
- The prior smoke's open checklist (financial tables, Mermaid, citations, handoff/approval/
  recovery UI, contrast/WCAG, reduced motion, etc.) is **not closed by this pass**.

## 5. Reproduce

```sh
# one-time temporary client (no repo dependency added)
npm install --prefix /tmp/shall-visual playwright-core

# from the repository root (isolated /tmp data dir, ephemeral ports)
node scripts/visual-qa.mjs

# optional
PLAYWRIGHT_CORE=/path/to/playwright-core CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/visual-qa.mjs
```

The script writes `reports/screenshots/phase2-*.png` and `reports/screenshots/phase2-visual-qa.json`
(`complete: true` only when every scenario finished). Set `KEEP_QA_DATA=1` to retain the temp
data dir. It never edits app code; the only runtime mutation is the two `data-qa-bubble` test
attributes described above.

## 6. Screenshot inventory (all `reports/screenshots/`, prefix `phase2-`)

**Desktop** (1440×1000 except error-cost at 1280×900; full-page heights noted):
[overview light](../../reports/screenshots/phase2-desktop-overview-light.png) ·
[command center light](../../reports/screenshots/phase2-desktop-command-center-light.png) ·
[command center light full (1716 h)](../../reports/screenshots/phase2-desktop-command-center-light-full.png) ·
[command center dark](../../reports/screenshots/phase2-desktop-command-center-dark.png) ·
[command center dark full (1716 h)](../../reports/screenshots/phase2-desktop-command-center-dark-full.png) ·
[integrations light](../../reports/screenshots/phase2-desktop-integrations-light.png) ·
[integrations grid light (1124×1627)](../../reports/screenshots/phase2-desktop-integrations-grid-light.png) ·
[integrations dark](../../reports/screenshots/phase2-desktop-integrations-dark.png) ·
[integrations saved light](../../reports/screenshots/phase2-desktop-integrations-saved-light.png) ·
[empty project](../../reports/screenshots/phase2-desktop-empty-light.png) ·
[error cost (1280×900)](../../reports/screenshots/phase2-desktop-error-cost.png) ·
[loading overview](../../reports/screenshots/phase2-desktop-loading-overview.png) ·
[loading thread](../../reports/screenshots/phase2-desktop-loading-thread.png) ·
[error thread HTTP 500](../../reports/screenshots/phase2-desktop-error-thread-http.png) ·
[error thread network](../../reports/screenshots/phase2-desktop-error-thread-network.png) ·
[error discovery](../../reports/screenshots/phase2-desktop-error-discovery.png) ·
[integrations after restart](../../reports/screenshots/phase2-desktop-integrations-after-restart-light.png)

**Tablet** (768×1024; full page 768×2069):
[overview light](../../reports/screenshots/phase2-tablet-overview-light.png) ·
[command center light](../../reports/screenshots/phase2-tablet-command-center-light.png) ·
[command center light full](../../reports/screenshots/phase2-tablet-command-center-light-full.png) ·
[command center light bottom](../../reports/screenshots/phase2-tablet-command-center-light-bottom.png) ·
[command center dark](../../reports/screenshots/phase2-tablet-command-center-dark.png) ·
[integrations light](../../reports/screenshots/phase2-tablet-integrations-light.png) ·
[integrations dark](../../reports/screenshots/phase2-tablet-integrations-dark.png)

**Mobile** (390×844; full page 390×2685):
[overview light](../../reports/screenshots/phase2-mobile-overview-light.png) ·
[command center light](../../reports/screenshots/phase2-mobile-command-center-light.png) ·
[command center light full](../../reports/screenshots/phase2-mobile-command-center-light-full.png) ·
[command center light bottom](../../reports/screenshots/phase2-mobile-command-center-light-bottom.png) ·
[command center dark](../../reports/screenshots/phase2-mobile-command-center-dark.png) ·
[integrations light](../../reports/screenshots/phase2-mobile-integrations-light.png) ·
[integrations dark](../../reports/screenshots/phase2-mobile-integrations-dark.png) ·
[compose deep-link](../../reports/screenshots/phase2-mobile-compose-deeplink-light.png) ·
[integrations deep-link](../../reports/screenshots/phase2-mobile-integrations-deeplink-light.png)

**Bubble detail:** [mixed Arabic/English](../../reports/screenshots/phase2-mixed-bubble-light.png) ·
[Arabic-only](../../reports/screenshots/phase2-arabic-bubble-light.png)

## 8. Post-fix addendum (lead integration)

The defect fixes for D1–D5 were implemented and merged (cost route guarded read; loading/error/retry states; active project/tab reveal; `dir="auto"`). A post-fix headless-Chrome audit on an isolated synthetic DB (`reports/evidence/visual-fixes-2026-12-21.json`) rechecked a completed assistant response with the now-wired safe rich renderer (table, diff code, callout, task list, safe/blocked links, mixed Arabic/English) and the modal:

- Semantic rich blocks present; no `<script>` under `.rich-response`; `javascript:` link not emitted as href; `dir="auto"` preserved; 0 desktop page overflow.
- Axe WCAG2AA-style scan on the rendered light page: **0 violations** after explicit `--accent-strong`/status tokens and diff contrast background fixes.
- Modal: `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `#app.inert=true`, focus moved inside; Escape closes, clears inert and restores focus to trigger.
- Mobile 390 dark with rich table: `scrollWidth === innerWidth` (390), table wrapper present, active tab visible.
- Fresh DB `GET /api/v1/cost`: **200**, `aws.connections: []`, `connectionsUnavailable: true` (honest unavailable state, no invented rows).
- 0 console/page errors desktop and mobile.

Screenshots: `reports/screenshots/maturation-rich-command-center-light.png`, `maturation-rich-command-center-dark.png`, `maturation-rich-command-center-mobile-dark.png`.

Remaining gap: this is a single synthetic rich-response fixture, not the full tablet/dark/RTL/tables/diagrams/keyboard/touch matrix; Mermaid/math are deferred source placeholders and streaming DOM resume is not implemented.
