import { renderVanthorLockup, vanthorBrandCss } from './logoMotion.js';
import { createPromptEditorCore } from './editor/prompt-editor-core.js';
// Branded shell renderer — tabbed single-page experience (spec §17, §79, §127).
// Themes: light / dark / dark navy / sand / forest, persisted in localStorage;
// default is dark. No fabricated metrics: every number
// comes from the live API at runtime.

const THEME_CSS = {
  light:  { bg: '#F4F3EF', surface: '#DADCE5', text: '#141614', muted: '#292B32', accent: '#141614', accentStrong: '#141614', ok: '#06703a', warn: '#995000', err: '#b0172a', border: 'color-mix(in srgb, #292B32 22%, #F4F3EF)' },
  dark:   { bg: '#141614', surface: '#292B32', text: '#F4F3EF', muted: '#DADCE5', accent: '#F4F3EF', accentStrong: '#292B32', ok: '#57d58d', warn: '#f0a44a', err: '#ff8b95', border: 'color-mix(in srgb, #DADCE5 22%, #292B32)' },
  navy:   { bg: '#0a1628', surface: '#10203a', text: '#e3ecf7', muted: '#8fa5c2', accent: '#4da3ff', accentStrong: '#285fbd', ok: '#57d58d', warn: '#f0a44a', err: '#ff8b95', border: '#1e3452' },
  sand:   { bg: '#f4f0e8', surface: '#fdfbf6', text: '#2c2620', muted: '#7a6f60', accent: '#9a6b1f', accentStrong: '#785012', ok: '#356b1f', warn: '#8a4b00', err: '#a5162c', border: '#e0d8c8' },
  forest: { bg: '#0f1a14', surface: '#16241c', text: '#e2efe6', muted: '#8fae9a', accent: '#3fbf7f', accentStrong: '#247a50', ok: '#62d694', warn: '#f0b05a', err: '#ff8f98', border: '#24402f' },
};

export function renderShell({ brand }) {
  const themeVars = Object.entries(THEME_CSS).map(([name, v]) =>
    `[data-theme="${name}"] { --bg:${v.bg}; --surface:${v.surface}; --text:${v.text}; --muted:${v.muted}; --accent:${v.accent}; --accent-strong:${v.accentStrong}; --ok:${v.ok}; --warn:${v.warn}; --err:${v.err}; --border:${v.border}; }`).join('\n');
  return /* html */ `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${brand.appName}</title>
<meta name="description" content="${brand.tagline}" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" content="#141614" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<style>
  ${themeVars}
  ${vanthorBrandCss()}
  .side-brand .vanthor-logo { height: 28px; max-width: 190px; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  * { box-sizing: border-box; margin: 0; }
  body { font-family: ${brand.typography.fontFamily}; background: var(--bg); color: var(--text); min-height: 100vh; transition: background .2s, color .2s; }
  #app { display: flex; min-height: 100vh; }
  aside#sidebar { width: 252px; flex: 0 0 252px; border-right: 1px solid var(--border); display: flex; flex-direction: column; padding: 16px 12px; gap: 10px; position: sticky; top: 0; height: 100vh; overflow-y: auto; }
  .side-brand { display: flex; align-items: center; gap: 10px; padding: 2px 8px 10px; border-bottom: 1px solid var(--border); }
  .side-brand .tg { color: var(--muted); font-size: 11px; }
  #new-project-btn { width: 100%; justify-content: center; font-weight: 650; }
  .side-label { color: var(--muted); font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; padding: 4px 10px 0; }
  #project-list { display: flex; flex-direction: column; gap: 2px; max-height: 34vh; overflow-y: auto; }
  .proj { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 9px; cursor: pointer; font-size: 13.5px; border: 1px solid transparent; }
  .proj:hover { background: var(--surface); }
  .proj.active { background: var(--surface); border-color: var(--accent); font-weight: 650; }
  .proj .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--border); flex: 0 0 7px; }
  .proj.active .dot { background: var(--accent); }
  .proj .cnt { margin-left: auto; color: var(--muted); font-size: 11.5px; }
  nav#tabs { display: flex; flex-direction: column; gap: 1px; border: none; padding: 0; overflow: visible; }
  nav#tabs button { background: none; border: none; color: var(--muted); font-size: 13.5px; font-weight: 600; padding: 8px 10px; cursor: pointer; border-radius: 9px; white-space: nowrap; text-align: left; }
  nav#tabs button:hover { background: var(--surface); color: var(--text); }
  nav#tabs button.active { color: var(--accent); background: var(--surface); border-left: 3px solid var(--accent); padding-left: 7px; }
  .side-foot { margin-top: auto; padding-top: 10px; border-top: 1px solid var(--border); }
  #maincol { flex: 1; min-width: 0; }
  main { max-width: 1180px; margin: 0 auto; padding: 24px 28px 64px; }
  select#theme { background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; font-size: 13px; width: 100%; }
  .panel { display: none; }
  .panel.active { display: block; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; margin-top: 20px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 16px 18px; }
  .card .n { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; }
  .card .l { color: var(--muted); font-size: 12.5px; margin-top: 2px; }
  .card.clickable { cursor: pointer; transition: transform .12s, border-color .12s; }
  .card.clickable:hover { border-color: var(--accent); transform: translateY(-2px); }
  .card.clickable .go { color: var(--accent); font-size: 12px; margin-top: 8px; font-weight: 600; }
  .btn { display: inline-flex; align-items: center; gap: 8px; padding: 9px 15px; border-radius: 10px;
         border: 1px solid var(--border); background: var(--surface); color: var(--text);
         font-size: 13.5px; font-weight: 550; text-decoration: none; cursor: pointer; }
  .btn.primary { background: var(--accent-strong); border-color: var(--accent-strong); color: #fff; }
  .btn:disabled { opacity: .55; cursor: default; }
  h3 { font-size: 16px; margin-top: 28px; }
  .sub { color: var(--muted); font-size: 13px; margin-top: 6px; }
  .badge { display: inline-block; font-size: 11.5px; font-weight: 650; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
  .badge.ok { color: var(--ok); border-color: var(--ok); background: transparent; }
  .badge.warn { color: var(--warn); border-color: var(--warn); background: transparent; }
  .badge.info { color: var(--accent); }
  .badge.err { color: var(--err); border-color: var(--err); background: transparent; }
  details.steps { margin-top: 8px; font-size: 13px; }
  details.steps summary { cursor: pointer; font-weight: 600; color: var(--accent); }
  details.steps ol { margin: 8px 0 0 18px; line-height: 1.8; }
  code, .int-card code, details.steps code { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 1px 6px; font-size: 12.5px; }
  .int-card .vendor { color: var(--muted); font-size: 12px; }
  .int-card .title-row { display: flex; align-items: flex-start; gap: 8px; justify-content: space-between; }
  .int-card .n { font-size: 15.5px; font-weight: 650; }
  .int-card .l { margin-top: 6px; line-height: 1.6; }
  .int-card .refresh { padding: 5px 12px; font-size: 12.5px; }
  .int-card a, a { color: var(--accent); }
  .kanban { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(240px, 1fr); gap: 12px; overflow-x: auto; margin-top: 16px; padding-bottom: 12px; align-items: start; }
  .kanban .col { background: var(--bg); border: 1px solid var(--border); border-radius: 12px; padding: 10px; min-height: 120px; transition: border-color .12s, box-shadow .12s; }
  .kanban .col h4 { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; }
  .kanban .col h4 .count { background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 1px 8px; font-size: 11px; }
  .kanban .col.drag-over { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 35%, transparent); }
  .kanban .wi { background: var(--surface); border: 1px solid var(--border); border-radius: 9px; padding: 9px 11px; margin-bottom: 8px; font-size: 13px; box-shadow: 0 1px 2px rgba(0,0,0,.18); cursor: grab; transition: box-shadow .12s, transform .12s; }
  .kanban .wi:hover { box-shadow: 0 3px 8px rgba(0,0,0,.22); transform: translateY(-1px); }
  .kanban .wi.dragging { opacity: .45; cursor: grabbing; }
  .kanban .wi .meta { color: var(--muted); font-size: 11.5px; margin-top: 4px; }
  .kanban .wi select { margin-top: 6px; width: 100%; font-size: 12px; padding: 3px 6px; background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 6px; }
  table.cmp { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 13px; }
  table.cmp th, table.cmp td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  table.cmp th { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .03em; }
  input[type=text], input[type=search] { background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 10px; padding: 9px 14px; font-size: 14px; }
  iframe#cockpit-frame { width: 100%; height: 72vh; border: 1px solid var(--border); border-radius: 12px; background: #fff; }
  #status { margin-top: 18px; font-size: 13px; color: var(--muted); }
  .policy { margin-top: 30px; font-size: 12.5px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 16px; line-height: 1.7; }
  #toolbar { display: flex; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; }
  #editor { min-height: 120px; border: 1px solid var(--border); border-radius: 10px; padding: 12px; font-size: 14px; line-height: 1.6; outline: none; background: var(--bg); }
  #editor:focus-within { border-color: var(--border); box-shadow: none; }
  #editor .ProseMirror { outline: none; }
  #editor .ProseMirror:focus, #editor .ProseMirror:focus-visible, #editor[contenteditable]:focus { outline: none; box-shadow: none; }
  .chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border: 1px solid var(--border); border-radius: 999px; font-size: 12.5px; background: var(--bg); }
  .chip button { background: none; border: none; color: var(--muted); cursor: pointer; font-size: 13px; padding: 0; }
  .chip a { color: inherit; text-decoration: none; }
  .wf-subnav { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 12px; }
  .wf-pane { margin-top: 14px; }
  .bar { height: 10px; border-radius: 5px; background: var(--border); overflow: hidden; display: flex; }
  .bar > span { display: block; height: 100%; }
  .role-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 10px; margin-top: 6px; }
  .role-row .grow { flex: 1; min-width: 0; }
  .org-dep { border: 1px solid var(--border); border-radius: 12px; padding: 12px; margin-top: 10px; }
  .org-dep h4 { margin: 0 0 4px; }
  select.inline, input.inline { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 4px 8px; font-size: 12.5px; }
  .ev { border-left: 3px solid var(--border); padding: 6px 10px; margin-top: 6px; font-size: 13px; }
  .ev.blocker { border-left-color: #e5534b; }
  .ev.review { border-left-color: #d29922; }
  /* Worktrees — project-scoped manager in the Structure tab */
  .wt-form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
  .wt-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); flex: 1 1 180px; min-width: 0; }
  .wt-form select, .wt-form input { width: 100%; min-width: 0; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 13px; }
  .wt-card { background: var(--bg); border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; display: grid; gap: 6px; min-width: 0; }
  .wt-row { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; min-width: 0; }
  .wt-meta { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
  .wt-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-wrap: anywhere; word-break: break-all; color: var(--text); }
  .wt-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .rich-response > :first-child { margin-top: 0; }
  .rich-response p { margin: 8px 0; }
  .rich-response h1, .rich-response h2, .rich-response h3, .rich-response h4, .rich-response h5, .rich-response h6 { margin: 14px 0 6px; line-height: 1.3; }
  .rich-response h1 { font-size: 20px; } .rich-response h2 { font-size: 18px; } .rich-response h3 { font-size: 16px; }
  .message-list { margin: 8px 0 8px 22px; padding-left: 8px; }
  .message-list li { margin: 3px 0; }
  .task-list { list-style: none; margin-left: 4px; padding-left: 0; }
  .task-list .task-item { display: flex; gap: 7px; align-items: flex-start; }
  .table-wrap { overflow-x: auto; margin: 10px 0; border: 1px solid var(--border); border-radius: 10px; }
  .message-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .message-table th, .message-table td { padding: 8px 10px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
  .message-table th { background: var(--bg); font-weight: 650; }
  .message-table tr:last-child td { border-bottom: none; }
  .message-table .align-right, .message-table .cell-numeric { text-align: right; font-variant-numeric: tabular-nums; }
  .message-table .align-center { text-align: center; }
  .rich-response code { font-size: 12.5px; }
  .rich-response :not(pre) > code { background: var(--bg); border: 1px solid var(--border); border-radius: 5px; padding: 1px 5px; }
  .code-block { margin: 10px 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: #0d1117; color: #e6edf3; }
  .code-header { display: flex; gap: 10px; justify-content: space-between; padding: 6px 11px; background: #161b22; font-size: 11.5px; color: #9aa7b8; }
  .code-block pre { margin: 0; padding: 12px 14px; overflow-x: auto; font-size: 13px; line-height: 1.5; }
  .diff-add { color: #7ee787; background-color: #0d1117; } .diff-del { color: #ffa198; background-color: #0d1117; } .diff-hunk { color: #79c0ff; background-color: #0d1117; } .diff-meta { color: #9aa7b8; background-color: #0d1117; }
  .callout { border-left: 4px solid var(--accent); padding: 10px 12px; margin: 10px 0; background: var(--surface); border-radius: 0 8px 8px 0; }
  .callout-warning { border-left-color: var(--warn); } .callout-error { border-left-color: var(--err); } .callout-success { border-left-color: var(--ok); }
  .callout-title { font-weight: 650; margin: 0 0 4px; }
  .math-block, .mermaid-block { margin: 10px 0; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); overflow-x: auto; }
  .mermaid-label { font-size: 11.5px; color: var(--muted); margin-bottom: 6px; }
  @media (max-width: 860px) {
    #app { flex-direction: column; }
    aside#sidebar { width: 100%; flex: none; height: auto; max-height: none; position: static; padding: 10px 12px; border-right: none; border-bottom: 1px solid var(--border); display: block; overflow: visible; }
    .side-brand { padding-bottom: 6px; border-bottom: none; }
    #new-project-btn { width: auto; }
    #project-list { flex-direction: row; max-height: none; overflow-x: auto; gap: 6px; margin-top: 6px; }
    #project-list .proj { flex: 0 0 auto; }
    nav#tabs { flex-direction: row; flex-wrap: nowrap; overflow-x: auto; gap: 4px; margin-top: 6px; padding-bottom: 2px; }
    nav#tabs button { padding: 7px 10px; }
    nav#tabs button.active { border-left: none; border-bottom: 2px solid var(--accent); padding-left: 10px; }
    .side-foot { display: flex; align-items: center; gap: 8px; margin-top: 8px; padding-top: 8px; }
    .side-foot select { width: auto; }
    main { padding: 16px 14px 48px; }
    .grid { grid-template-columns: 1fr !important; }
    .card { padding: 14px; min-width: 0; }
    .int-card .title-row { flex-wrap: wrap; }
    .int-card .l, .int-card .n, .int-card .vendor { overflow-wrap: anywhere; }
    #composer > div { flex-wrap: wrap; }
    #composer #editor { flex: 1 1 100% !important; order: -1; min-width: 0; min-height: 80px; }
    pre, code { max-width: 100%; }
    .wt-form label { flex-basis: 100%; }
  }
</style>
<script>
// Theme init (before paint): stored choice wins; default is dark.
(function () {
  const stored = localStorage.getItem('shall-theme');
  const theme = stored ?? 'dark';
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', ({ light: '#F4F3EF', dark: '#141614', navy: '#0a1628', sand: '#f4f0e8', forest: '#0f1a14' })[theme] || '#141614');
})();
</script>
</head>
<body>
<div id="app">
<aside id="sidebar">
  <div class="side-brand">
    ${renderVanthorLockup({ layout: 'horizontal', className: 'shell-brand' })}
    <div><div class="tg">${brand.tagline}</div></div>
  </div>
  <button class="btn primary" id="new-project-btn">+ New project</button>
  <a href="/" class="btn" style="display:flex;justify-content:center;margin-top:6px;text-decoration:none;">Open conversation workspace →</a>
  <div class="side-label">Projects</div>
  <div id="project-list"></div>
  <div class="side-label">Workspace</div>
  <nav id="tabs">
    <button data-tab="overview" class="active">Overview</button>
    <button data-tab="structure">Structure</button>
    <button data-tab="cockpit">Cockpit</button>
    <button data-tab="compose">Command Center</button>
    <button data-tab="kanban">Kanban</button>
    <button data-tab="models">Models</button>
    <button data-tab="workforce">Workforce</button>
    <button data-tab="fleet">Agents & Devices</button>
    <button data-tab="integrations">Integrations</button>
    <button data-tab="outcomes">Outcomes</button>
    <button data-tab="cost">Cost</button>
  </nav>
  <div class="side-foot">
    <select id="theme" title="Theme">
      <option value="light">☀️ Light</option>
      <option value="dark">🌙 Dark</option>
      <option value="navy">🌌 Dark Navy</option>
      <option value="sand">🏜️ Sand</option>
      <option value="forest">🌲 Forest</option>
    </select>
  </div>
</aside>
<div id="maincol">
<main>
  <!-- OVERVIEW -->
  <section class="panel active" id="tab-overview">
    <div class="grid" id="metrics"></div>
    <div id="status">Loading verified platform state…</div>
    <div class="card" id="onboarding" style="margin-top:22px;display:none;">
      <div style="font-size:14px;font-weight:650;margin-bottom:8px;">Setup checklist</div>
      <ul id="onboarding-list" style="list-style:none;padding:0;font-size:13.5px;line-height:2;"></ul>
    </div>
    <section class="policy" id="policy"></section>
  </section>

  <!-- DETAIL DRILL-DOWN (opened by clicking an Overview card) -->
  <section class="panel" id="tab-detail">
    <button class="btn" id="detail-back">← Overview</button>
    <h3 id="detail-title" style="margin-top:16px;"></h3>
    <div class="sub" id="detail-sub"></div>
    <div id="detail-body" style="margin-top:16px;display:grid;gap:14px;"></div>
  </section>

  <!-- STRUCTURE -->
  <section class="panel" id="tab-structure">
    <h3 style="margin-top:0;">Vanthor Structure</h3>
    <p class="sub">How the whole platform is organized — every box below is real and named after the component that implements it. Nothing aspirational is drawn.</p>
    <div id="structure-platform"></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr));margin-top:14px;">
      <div class="card"><div class="n" style="font-size:14px;">Owner authority</div><div class="l" style="margin-top:4px;">The Founder sits above every layer: final approvals, the $0 spending rule (ADR-004), and scoped expiring authorizations. No layer below can spend, deploy, or publish alone.</div></div>
      <div class="card"><div class="n" style="font-size:14px;">One scheduler</div><div class="l" style="margin-top:4px;">Cezar is the only task store and scheduler. The shell, agents, and providers never create competing queues — they read and submit through it.</div></div>
      <div class="card"><div class="n" style="font-size:14px;">Honest capability</div><div class="l" style="margin-top:4px;">Provider status is live-checked against installed CLIs; model scores come only from verified benchmark runs; cloud adapters are read-only until authorized.</div></div>
    </div>

    <h3>Agent communication and workload distribution</h3>
    <p class="sub">The path every initiative travels, and the rules that decide who works on what.</p>
    <div id="structure-flow"></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr));margin-top:14px;">
      <div class="card"><div class="n" style="font-size:14px;">Single coordinator rule</div><div class="l" style="margin-top:4px;">Exactly one coordinator owns each work item (spec §97): it builds the team, sequences dependencies, and collects results. Parallelism happens across independent work items, never by splitting one item between coordinators.</div></div>
      <div class="card"><div class="n" style="font-size:14px;">Capacity honesty</div><div class="l" style="margin-top:4px;">If no device, provider, or budget authorization can execute an item, it moves to <code>waiting_for_authorized_execution_capacity</code> instead of pretending to progress. Assignment never implies execution capacity — every run passes the execution gates first.</div></div>
      <div class="card"><div class="n" style="font-size:14px;">Review independence</div><div class="l" style="margin-top:4px;">The reviewer and security reviewer are never the author of the work (§42). Forward moves into code review, testing, and done require recorded evidence (§163) — enforced in code, not convention.</div></div>
    </div>

    <h3>Isolated worktrees — active project</h3>
    <p class="sub">Linked git worktrees let an agent work on a fresh branch outside the source checkout. Create, inspect and release them here for the project selected in the sidebar. Releases keep the worktree record as evidence; main and master are refused.</p>
    <div id="worktrees-panel" style="margin-top:12px;display:grid;gap:12px;min-width:0;"><div class="card"><div class="l">Loading worktrees…</div></div></div>
  </section>

  <!-- COCKPIT -->
  <section class="panel" id="tab-cockpit">
    <h3 style="margin-top:0;">Engineering Cockpit</h3>
    <p class="sub">The operations console of the Cezar orchestration engine — the single authoritative task scheduler for this platform — embedded here instead of a separate page.</p>

    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr));">
      <div class="card">
        <div class="n" style="font-size:15px;">What it is</div>
        <div class="l" style="line-height:1.7;margin-top:6px;">Cezar is the orchestration engine underneath Vanthor: it owns the task queues, schedules, and run history for every agent execution. This cockpit is its native console — the place where you watch the engine think. The Kanban board shows <em>what</em> should happen; the cockpit shows <em>how it is actually running</em>.</div>
      </div>
      <div class="card">
        <div class="n" style="font-size:15px;">What happens when you start it</div>
        <div class="l" style="line-height:1.7;margin-top:6px;">1. Vanthor spawns the Cezar dev server from <code>vendor/cezar</code> on <code>localhost:5467</code>.<br>2. The first start builds the web console — expect roughly 30 seconds; later starts take a few seconds.<br>3. The badge flips to <span class="badge ok">● running</span> and the console embeds below.<br>4. Stop shuts the process down cleanly. Nothing runs in the background unless you started it here.</div>
      </div>
      <div class="card">
        <div class="n" style="font-size:15px;">What you can do inside</div>
        <div class="l" style="line-height:1.7;margin-top:6px;">· Inspect live task queues and what each agent is executing right now.<br>· See scheduled and recurring jobs with their next fire times.<br>· Open run history: every execution with its inputs, outputs, and duration.<br>· Trace a work item end-to-end once autonomous execution is enabled.</div>
      </div>
      <div class="card">
        <div class="n" style="font-size:15px;">Safety &amp; structure</div>
        <div class="l" style="line-height:1.7;margin-top:6px;">· Localhost-only (<code>127.0.0.1:5467</code>) — remote access goes through Tailscale, never a public port.<br>· One scheduler rule: Cezar is the only task store; Vanthor never creates a competing one.<br>· The pinned upstream lives in <code>vendor/cezar</code>; Vanthor changes land only via reviewed patches in <code>patches/</code>.<br>· $0 policy applies: starting the cockpit spawns no cloud resources.</div>
      </div>
    </div>

    <div style="display:flex;gap:10px;align-items:center;margin-top:18px;">
      <span id="cockpit-badge" class="badge warn">checking…</span>
      <button class="btn primary" id="cockpit-start">Start cockpit</button>
      <button class="btn" id="cockpit-stop">Stop</button>
      <span id="cockpit-meta" class="sub" style="margin:0;"></span>
    </div>
    <div id="cockpit-wrap" style="margin-top:16px;display:none;"><iframe id="cockpit-frame" title="Engineering Cockpit"></iframe></div>
  </section>

  <!-- COMMAND CENTER -->
  <section class="panel" id="tab-compose">
    <h3 style="margin-top:0;">Command Center</h3>
    <p class="sub">Prompt your workspace — runs queue and execute in order, with every step shown.</p>
    <div id="thread" style="margin-top:16px;display:flex;flex-direction:column;gap:18px;"></div>
    <div id="composer-wrap" style="position:sticky;bottom:14px;margin-top:16px;">
      <div id="attach-menu" style="display:none;position:absolute;bottom:60px;left:10px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:6px;box-shadow:0 8px 28px rgba(0,0,0,.28);z-index:20;min-width:190px;">
        <button class="attach-opt" data-kind="file" style="display:flex;gap:10px;align-items:center;width:100%;background:none;border:none;color:var(--text);padding:9px 11px;border-radius:8px;cursor:pointer;font-size:13.5px;text-align:left;">📄 <span>Upload file<div style="color:var(--muted);font-size:11.5px;">Prompt files, pictures, PDFs — max 25 MB</div></span></button>
        <button class="attach-opt" data-kind="image" style="display:flex;gap:10px;align-items:center;width:100%;background:none;border:none;color:var(--text);padding:9px 11px;border-radius:8px;cursor:pointer;font-size:13.5px;text-align:left;">🖼️ <span>Upload image<div style="color:var(--muted);font-size:11.5px;">PNG, JPG, GIF, SVG</div></span></button>
      </div>
      <div class="card" id="composer" style="padding:10px 12px;border-radius:18px;">
        <div id="attach-chips" style="display:flex;gap:8px;flex-wrap:wrap;"></div>
        <div style="display:flex;align-items:flex-end;gap:8px;">
          <button class="btn" id="attach-btn" title="Attach" style="padding:7px 11px;font-size:17px;line-height:1;border-radius:10px;">+</button>
          <input type="file" id="attach-input" multiple style="display:none;">
          <input type="file" id="attach-image" accept="image/*" multiple style="display:none;">
          <div id="editor" style="flex:1;"></div>
          <select id="mode" class="btn" style="padding:6px 8px;border-radius:10px;" title="Mode — Ask never creates work">
            <option value="ask" selected>Ask</option><option value="plan">Plan</option><option value="execute">Execute</option>
            <option value="review">Review</option><option value="research">Research</option><option value="discuss">Discuss</option>
          </select>
          <select id="priority" class="btn" style="padding:6px 8px;border-radius:10px;" title="Priority">
            <option value="low">low</option><option value="medium" selected>medium</option>
            <option value="high">high</option><option value="critical">critical</option>
          </select>
          <button class="btn primary" id="submit-initiative" title="Send (Enter)" style="width:36px;height:36px;padding:0;border-radius:50%;font-size:16px;display:inline-flex;align-items:center;justify-content:center;">↑</button>
        </div>
        <div id="composer-status" style="font-size:12px;color:var(--muted);margin-top:6px;"></div>
      </div>
    </div>
    <div id="initiatives" style="display:none;"></div>
  </section>

  <!-- KANBAN -->
  <section class="panel" id="tab-kanban">
    <h3 style="margin-top:0;">Kanban</h3>
    <p class="sub">Guarded workflow — drag cards between columns Trello-style, or use the move menu. Forward moves into review require evidence, enforced in code. Click a card for full details.</p>
    <div class="kanban" id="kanban-board"></div>
  </section>

  <!-- MODELS -->
  <section class="panel" id="tab-models">
    <h3 style="margin-top:0;">Local Models</h3>
    <div class="grid" id="models" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr));"></div>
    <h3>Discover open-source LLMs</h3>
    <p class="sub">Live HuggingFace search, ranked for this machine — fit against your 64 GiB Mac, the 11 eligibility gates, license, and a plain-language "best for" recommendation per model. Fit is an estimate until benchmarked; benchmark scores are never estimated.</p>
    <button class="btn primary" id="discover-toggle" style="margin-top:12px;">🔍 Discover open-source LLMs</button>
    <div id="discover-panel" style="display:none;margin-top:14px;">
      <div id="installed-strip"></div>
      <div id="marketplace"></div>
      <div style="display:flex;gap:10px;margin-top:14px;">
        <input type="search" id="discover-q" placeholder="Type a model or family — e.g. qwen3 coder, deepseek r1, llama…" style="flex:1;max-width:460px;" />
        <button class="btn primary" id="discover-go">Search &amp; rank</button>
      </div>
      <div class="sub" style="margin-top:6px;">Quick picks: <a href="#" data-pick="qwen3 coder">qwen3 coder</a> · <a href="#" data-pick="deepseek r1">deepseek r1</a> · <a href="#" data-pick="llama 3.3">llama 3.3</a> · <a href="#" data-pick="mistral small">mistral small</a> · <a href="#" data-pick="phi-4">phi-4</a> · <a href="#" data-pick="gemma 3">gemma 3</a></div>
      <div id="discover-status" class="sub" style="margin-top:8px;"></div>
      <div id="discover-results" style="margin-top:10px;"></div>
    </div>
  </section>

  <!-- AGENTS & DEVICES -->
  <!-- WORKFORCE -->
  <section class="panel" id="tab-workforce">
    <h3 style="margin-top:0;">Agent Workforce</h3>
    <p class="sub">Your configurable AI engineering organization — departments, roles, routing preferences and collaboration. Roles never bind permanently to a provider; every change is versioned.</p>
    <div class="wf-subnav" id="wf-subnav">
      <button class="btn active" data-wf="overview">Overview</button>
      <button class="btn" data-wf="org">Organization</button>
      <button class="btn" data-wf="catalogue">Role Catalogue</button>
      <button class="btn" data-wf="matrix">LLM Assignment Matrix</button>
      <button class="btn" data-wf="distribution">Workload Distribution</button>
      <button class="btn" data-wf="collab">Collaboration Center</button>
    </div>
    <div id="wf-overview" class="wf-pane"></div>
    <div id="wf-org" class="wf-pane" style="display:none;"></div>
    <div id="wf-catalogue" class="wf-pane" style="display:none;"></div>
    <div id="wf-matrix" class="wf-pane" style="display:none;"></div>
    <div id="wf-distribution" class="wf-pane" style="display:none;"></div>
    <div id="wf-collab" class="wf-pane" style="display:none;"></div>
  </section>

  <section class="panel" id="tab-fleet">
    <h3 style="margin-top:0;">Agents</h3>
    <p class="sub">Your virtual engineering org (9 fixed roles, single coordinator per work item).</p>
    <div style="margin-top:12px;display:flex;gap:10px;"><button class="btn" id="agents-bootstrap">Bootstrap standard org</button><button class="btn" id="agents-reload">Reload</button></div>
    <div class="grid" id="agents" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr));"></div>
    <h3>Devices</h3>
    <p class="sub">Enrolled execution devices. Pairing codes are single-use and expire.</p>
    <div style="margin-top:12px;display:flex;gap:10px;"><button class="btn" id="device-pair">New pairing code</button><span id="pair-out" style="font-size:13px;color:var(--muted);align-self:center;"></span></div>
    <div class="grid" id="devices" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr));"></div>
  </section>

  <!-- INTEGRATIONS -->
  <section class="panel" id="tab-integrations">
    <h3 style="margin-top:0;">Settings → AI Agents — Discover Installed Agents</h3>
    <p class="sub">Discover supported tools through documented commands, configured paths and the Applications folder only. Discovery is read-only; newly found agents are never enabled until you tick them and press Save. DeepSeek Harness is offered as an honest manual handoff until an authorized unattended interface is configured.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
      <button class="btn primary" id="agents-discover">Discover installed agents</button>
      <button class="btn" id="agents-save">Save selected agents</button>
      <button class="btn" id="agents-refresh">Refresh discovery</button>
      <span class="l" id="agents-onboard-status" style="font-size:12.5px;color:var(--muted);"></span>
    </div>
    <div class="grid" id="agent-discovery-grid" style="grid-template-columns:repeat(auto-fill,minmax(310px,1fr));margin-top:12px;"></div>
    <div id="agent-handoff-panel" class="card" style="margin-top:12px;display:none;"></div>
    <h3 style="margin-top:24px;">Integrations — AI Providers</h3>
    <p class="sub">Connect your commercial LLM subscriptions. Status is live-checked against the actual CLIs — nothing is assumed. Unconnected cards have a complete in-UI sign-in action.</p>
    <div class="grid" id="llm-providers" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));"></div>
    <h3>Integrations — Cloud Providers</h3>
    <div class="grid" id="cloud-providers" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));"></div>
    <h3>Remote Access</h3>
    <div class="card int-card" id="remote-access" style="margin-top:14px;"></div>
    <h3>Storage Integrations</h3>
    <div class="grid" id="storage" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));"></div>
  </section>

  <!-- OUTCOMES -->
  <section class="panel" id="tab-outcomes">
    <h3 style="margin-top:0;">Outcomes — delivery metrics</h3>
    <p class="sub">Whole-platform view across all projects, computed live from real transition history. A metric with insufficient history says so — it never reports an assumed zero.</p>
    <div class="grid" id="dora-cards" style="grid-template-columns:repeat(auto-fill,minmax(230px,1fr));"></div>
    <h3>Completed work — last 30 days</h3>
    <div id="outcomes-report"></div>
    <h3>Notifications</h3>
    <div class="card" style="padding:14px 18px;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div class="l" id="notif-count">…</div>
        <button class="btn" id="notif-read-all">Mark all read</button>
      </div>
      <div id="notif-list" style="margin-top:10px;display:grid;gap:8px;"></div>
    </div>
  </section>

  <!-- COST -->
  <section class="panel" id="tab-cost">
    <h3 style="margin-top:0;">Cost — $0 spending posture</h3>
    <p class="sub">The platform policy is zero additional spending (ADR-004). This dashboard proves it continuously: what runs free, what is gated, and the live state of the AWS budget alarm. AWS Cost Explorer is deliberately never queried — it costs $0.01 per call, which would violate the very policy being shown.</p>
    <div class="grid" id="cost-policy" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr));"></div>
    <h3>AWS budget alarm — live</h3>
    <div id="cost-aws"></div>
    <h3>Provider spend classes</h3>
    <div id="cost-providers"></div>
  </section>
</main>
</div><!-- /maincol -->
</div><!-- /app -->
<div id="modal-overlay" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:50;align-items:center;justify-content:center;">
  <div id="modal-box" class="card" role="dialog" aria-modal="true" aria-label="Vanthor dialog" tabindex="-1" style="width:min(580px,92vw);max-height:84vh;overflow:auto;padding:22px 24px;"></div>
</div>

<script>
// ---------- tabs ----------
const tabs = document.querySelectorAll('nav#tabs button');
const loaded = {};
// Project-scoped APIs take the explicit active sidebar project as projectId.
// The browser never relies on the server's active_project setting.
function activeProjectId() {
  return document.querySelector('.proj.active')?.dataset.pid ?? null;
}
function scopedUrl(path, pid) {
  const id = pid ?? activeProjectId();
  return id ? path + (path.includes('?') ? '&' : '?') + 'projectId=' + encodeURIComponent(id) : null;
}
// Mobile sidebars become horizontal scrollers. Keep the active chip/tab in
// view by adjusting only that scroller — never the page scroll position.
function revealInScroller(scroller, target) {
  if (!scroller || !target || scroller.scrollWidth <= scroller.clientWidth) return;
  const sRect = scroller.getBoundingClientRect();
  const tRect = target.getBoundingClientRect();
  const pad = 8;
  if (tRect.left < sRect.left + pad) scroller.scrollLeft -= (sRect.left + pad - tRect.left);
  else if (tRect.right > sRect.right - pad) scroller.scrollLeft += (tRect.right - sRect.right + pad);
}
function revealActiveTab() {
  const nav = document.getElementById('tabs');
  revealInScroller(nav, nav?.querySelector('button.active'));
}
function revealActiveProject() {
  const list = document.getElementById('project-list');
  revealInScroller(list, list?.querySelector('.proj.active'));
}
window.revealActiveTab = revealActiveTab;
window.revealActiveProject = revealActiveProject;
function showTab(name) {
  tabs.forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
  revealActiveTab();
  requestAnimationFrame(revealActiveTab);
  if (!loaded[name]) {
    const loaderName = ({ cockpit: 'loadCockpit', kanban: 'loadKanban', models: 'loadModels', fleet: 'loadFleet', integrations: 'loadIntegrations', outcomes: 'loadOutcomes', cost: 'loadCost', workforce: 'loadWorkforce', structure: 'loadWorktrees' })[name];
    const loader = loaderName && window[loaderName];
    if (typeof loader === 'function') { loaded[name] = true; loader(); }
  }
  location.hash = name;
}
tabs.forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
if (location.hash) showTab(location.hash.slice(1));

// ---------- prompt editor core + plain-text fallback (classic script) --------
// The pure helpers come from editor/prompt-editor-core.js and are injected by
// serializing the factory, so the browser and the unit tests execute exactly
// the same list/Enter/draft logic. One stable text getter feeds every send path.
const promptEditorCore = (${createPromptEditorCore.toString()})();
(function installPromptEditorBridge() {
  const root = document.getElementById('editor');
  if (!root) return;
  let richEditor = null;
  let fallbackEl = null;
  let draftProjectId = null;
  let applyingDraft = false;

  function activePid() { return document.querySelector('.proj.active')?.dataset.pid ?? null; }
  function pidKey(pid) { return pid == null || pid === '' ? 'no-project' : String(pid); }

  function currentText() {
    if (richEditor) return promptEditorCore.serializePromptDoc(richEditor.getJSON());
    if (fallbackEl) return fallbackEl.value;
    return root.isContentEditable ? (root.innerText ?? '') : '';
  }

  function readDraft(pid) {
    try { return promptEditorCore.parseDraftRecord(localStorage.getItem(promptEditorCore.draftStorageKey(pid))); }
    catch { return null; }
  }

  function saveDraftFor(pid) {
    if (applyingDraft) return;
    let record = null;
    if (richEditor) record = promptEditorCore.makeDraftRecord({ mode: 'rich', html: richEditor.getHTML(), text: currentText(), updatedAt: Date.now() });
    else if (fallbackEl) record = promptEditorCore.makeDraftRecord({ mode: 'fallback', text: fallbackEl.value, updatedAt: Date.now() });
    else return;
    try {
      const key = promptEditorCore.draftStorageKey(pid);
      if (promptEditorCore.draftIsEmpty(record)) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(record));
    } catch { /* storage may be unavailable (private mode / quota) */ }
  }

  function saveDraft() {
    const pid = draftProjectId ?? pidKey(activePid());
    saveDraftFor(pid);
  }

  function applyDraft(pid) {
    const record = readDraft(pid);
    applyingDraft = true;
    try {
      if (richEditor) {
        if (record && record.html && record.mode === 'rich') richEditor.commands.setContent(record.html, false);
        else if (record && record.text) richEditor.commands.setContent(promptEditorCore.promptTextToDoc(record.text), false);
        else richEditor.commands.setContent('<p></p>', false);
      } else if (fallbackEl) {
        fallbackEl.value = record ? record.text : '';
        try { fallbackEl.setSelectionRange(fallbackEl.value.length, fallbackEl.value.length); } catch { /* not focusable yet */ }
      }
    } catch { /* never let a malformed draft block typing */ }
    finally { applyingDraft = false; }
  }

  function clearEditor() {
    applyingDraft = true;
    try {
      if (richEditor) richEditor.commands.clearContent(true);
      else if (fallbackEl) fallbackEl.value = '';
      else if (root.isContentEditable) root.innerText = '';
    } finally { applyingDraft = false; }
    try { localStorage.removeItem(promptEditorCore.draftStorageKey(draftProjectId ?? pidKey(activePid()))); } catch {}
  }

  function syncDraftForActiveProject() {
    const pid = pidKey(activePid());
    if (draftProjectId === pid) return;
    if (draftProjectId !== null && (richEditor || fallbackEl)) saveDraftFor(draftProjectId);
    draftProjectId = pid;
    applyDraft(pid);
  }

  async function legacySend() {
    const bridge = window.shallPromptEditor;
    if (bridge.sending) return;
    const promptText = bridge.getText().trim();
    if (!promptText) { const st = document.getElementById('composer-status'); if (st) st.textContent = 'Write a prompt first.'; return; }
    const proj = activePid();
    if (!proj) { const st = document.getElementById('composer-status'); if (st) st.textContent = 'Select a project first.'; return; }
    bridge.sending = true;
    try {
      const res = await fetch('/api/v1/prompts', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: proj, mode: document.getElementById('mode')?.value ?? 'ask', promptText,
          priority: document.getElementById('priority')?.value ?? 'medium', attachmentIds: [] }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { const st = document.getElementById('composer-status'); if (st) st.textContent = 'Blocked: ' + (body.error ?? res.status); return; }
      clearEditor();
      location.reload(); // simplest honest refresh of the thread
    } catch (error) {
      const st = document.getElementById('composer-status'); if (st) st.textContent = 'Send failed: ' + (error?.message ?? 'network error');
    } finally { bridge.sending = false; }
  }

  function requestSend() {
    const bridge = window.shallPromptEditor;
    if (typeof bridge.send === 'function') return bridge.send();
    return legacySend();
  }

  function activateFallback() {
    if (richEditor || fallbackEl) return false;
    fallbackEl = document.createElement('textarea');
    fallbackEl.id = 'editor-fallback';
    fallbackEl.setAttribute('aria-label', 'Prompt (plain-text fallback)');
    fallbackEl.placeholder = 'Write your prompt. Lists: - item or 1. item; indent nested items with two spaces.';
    fallbackEl.rows = 1;
    fallbackEl.spellcheck = true;
    fallbackEl.style.cssText = 'display:block;width:100%;box-sizing:border-box;resize:vertical;outline:none;min-height:60px;max-height:180px;overflow-y:auto;font-size:14.5px;line-height:1.5;border:0;background:transparent;color:var(--text);font-family:inherit;padding:0;';
    root.replaceChildren(fallbackEl);
    root.classList.add('prompt-editor-fallback');
    fallbackEl.addEventListener('input', saveDraft);
    fallbackEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.shiftKey) {
        e.preventDefault();
        const value = fallbackEl.value;
        const start = fallbackEl.selectionStart;
        const end = fallbackEl.selectionEnd;
        const insert = '\\n' + promptEditorCore.listSoftBreakIndent(value, start);
        fallbackEl.value = value.slice(0, start) + insert + value.slice(end);
        const caret = start + insert.length;
        fallbackEl.setSelectionRange(caret, caret);
        saveDraft();
        return;
      }
      const edit = promptEditorCore.listEnterEdit(fallbackEl.value, fallbackEl.selectionStart, fallbackEl.selectionEnd);
      if (edit) {
        e.preventDefault();
        fallbackEl.value = edit.value;
        fallbackEl.setSelectionRange(edit.selectionStart, edit.selectionEnd);
        saveDraft();
        return;
      }
      e.preventDefault();
      requestSend();
    });
    if (draftProjectId === null) draftProjectId = pidKey(activePid());
    applyDraft(draftProjectId);
    const st = document.getElementById('composer-status');
    if (st) st.textContent = 'Plain composer active (rich editor unavailable).';
    return true;
  }

  window.shallPromptEditor = {
    core: promptEditorCore,
    sending: false,
    send: null,
    getText: function () { return currentText(); },
    getMode: function () { return richEditor ? 'rich' : fallbackEl ? 'fallback' : 'boot'; },
    isFallback: function () { return !!fallbackEl; },
    hasRichEditor: function () { return !!richEditor; },
    setRichEditor: function (ed) {
      if (fallbackEl) return false;
      richEditor = ed;
      root.classList.add('prompt-editor-rich');
      ed.on('update', function () { saveDraft(); });
      if (draftProjectId === null) draftProjectId = pidKey(activePid());
      applyDraft(draftProjectId);
      return true;
    },
    activateFallback: activateFallback,
    syncDraftForActiveProject: syncDraftForActiveProject,
    saveDraft: saveDraft,
    clearEditor: clearEditor,
    requestSend: requestSend,
    legacySend: legacySend,
  };
  // One click binding for every mode: it dispatches to the module sendPrompt
  // when loaded, or to legacySend if the module script never boots at all.
  document.getElementById('submit-initiative')?.addEventListener('click', function () { window.shallPromptEditor.requestSend(); });
  window.addEventListener('pagehide', saveDraft);
})();

// If the module script (TipTap CDN, thread logic) never boots, the user must
// still be able to type and send — switch to the plain-text fallback after 3s.
setTimeout(() => {
  const bridge = window.shallPromptEditor;
  if (!bridge) return;
  const ed = document.getElementById('editor');
  if (ed && ed.querySelector('.ProseMirror')) return;
  bridge.activateFallback();
}, 3000);

// ---------- theme ----------
const themeSel = document.getElementById('theme');
themeSel.value = document.documentElement.dataset.theme;
themeSel.addEventListener('change', () => {
  document.documentElement.dataset.theme = themeSel.value;
  localStorage.setItem('shall-theme', themeSel.value);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', ({ light: '#F4F3EF', dark: '#141614', navy: '#0a1628', sand: '#f4f0e8', forest: '#0f1a14' })[themeSel.value] || '#141614');
});

// ---------- projects sidebar ----------
async function loadProjects() {
  const el = document.getElementById('project-list');
  let projects;
  try {
    const res = await fetch('/api/v1/projects');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? ('HTTP ' + res.status));
    if (!Array.isArray(data.projects)) throw new Error('projects missing from response');
    projects = data.projects;
  } catch (error) {
    el.innerHTML = '<div class="l" style="padding:4px 10px;color:#c2202f;">Projects could not be loaded: ' + esc(error.message) + ' <button class="btn" data-projects-retry style="padding:2px 8px;font-size:11.5px;">Retry</button></div>';
    el.querySelector('[data-projects-retry]')?.addEventListener('click', () => loadProjects());
    return;
  }
  el.innerHTML = projects.length
    ? projects.map((p) =>
        '<div class="proj' + (p.active ? ' active' : '') + '" data-pid="' + esc(p.id) + '" title="' + esc(p.name) + '">' +
        '<span class="dot"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">' + esc(p.name) + '</span>' +
        '<span class="cnt">' + p.open_items + '</span>' +
        '<button class="proj-del" data-del="' + esc(p.id) + '" data-name="' + esc(p.name) + '" title="Delete project" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:13px;padding:0 2px;">🗑</button></div>').join('')
    : '<div class="l" style="padding:4px 10px;">No projects yet — create one above.</div>';
  el.querySelectorAll('.proj-del').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteProjectModal(b.dataset.del, b.dataset.name);
  }));
  el.querySelectorAll('.proj').forEach((d) => d.addEventListener('click', async () => {
    await fetch('/api/v1/projects/' + d.dataset.pid + '/activate', { method: 'POST' });
    // Drop every cached scoped view so the newly active project is re-fetched.
    Object.keys(loaded).forEach((k) => delete loaded[k]);
    document.getElementById('detail-body').innerHTML = '';
    closeModal();
    await loadProjects();
    loadInitiatives();
    showTab(document.querySelector('nav#tabs button.active')?.dataset.tab ?? 'overview');
  }));
  // Mobile: the active project chip may be off-screen in the horizontal
  // scroller after render — bring it into view without moving the page.
  revealActiveProject();
  requestAnimationFrame(revealActiveProject);
  if (typeof window.loadInitiatives === 'function') window.loadInitiatives();
}

function deleteProjectModal(id, name) {
  openModal(
    '<div class="n" style="font-size:17px;">Delete project "' + esc(name) + '"?</div>' +
    '<div class="l" style="margin-top:6px;">Choose what happens to its data. This cannot be undone.</div>' +
    '<div style="margin-top:14px;display:grid;gap:10px;">' +
    '<label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;"><input type="radio" name="del-mode" value="unlink" checked style="margin-top:3px;">' +
    '<span><strong>Unlink only</strong><br><span class="l">Remove the project and its records from Vanthor. Attached files stay on disk.</span></span></label>' +
    '<label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;"><input type="radio" name="del-mode" value="files" style="margin-top:3px;">' +
    '<span><strong>Delete including files</strong><br><span class="l">Also delete this project&#39;s uploaded attachment files from disk. Linked repositories are never touched — imports are read-only.</span></span></label>' +
    '</div>' +
    '<div style="margin-top:16px;display:flex;gap:10px;justify-content:flex-end;">' +
    '<button class="btn" id="modal-cancel">Cancel</button>' +
    '<button class="btn" id="pd-confirm" style="background:#c2202f;border-color:#c2202f;color:#fff;">Delete project</button></div>');
  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('pd-confirm').addEventListener('click', async () => {
    const mode = document.querySelector('input[name="del-mode"]:checked').value;
    const res = await fetch('/api/v1/projects/' + id + '?mode=' + mode, { method: 'DELETE' });
    if (!res.ok) { return; }
    closeModal();
    Object.keys(loaded).forEach((k) => delete loaded[k]);
    await loadProjects();
    loadInitiatives();
    showTab('overview');
  });
}

function newProjectModal() {
  openModal(
    '<div class="n" style="font-size:17px;">Create a new project</div>' +
    '<div class="l" style="margin-top:6px;">Everything you run in the Command Center lands under the active project.</div>' +
    '<div style="margin-top:14px;display:grid;gap:10px;">' +
    '<input id="np-name" placeholder="Project name" style="padding:10px 12px;border-radius:9px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:14px;" />' +
    '<input id="np-desc" placeholder="Description (optional)" style="padding:10px 12px;border-radius:9px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:13px;" />' +
    '<select id="np-kind" class="inline"><option value="greenfield">Greenfield — start from scratch</option><option value="existing">Existing — has a codebase</option></select>' +
    '<label class="l" for="np-workspace">Workspace (required — choose explicitly)</label>' +
    '<select id="np-workspace" class="inline" aria-label="Workspace"><option value="">Loading workspaces…</option></select>' +
    '</div>' +
    '<div id="np-err" style="color:#c2202f;font-size:12.5px;margin-top:8px;display:none;"></div>' +
    '<div style="margin-top:16px;display:flex;gap:10px;justify-content:flex-end;">' +
    '<button class="btn" id="modal-cancel">Cancel</button>' +
    '<button class="btn primary" id="np-create">Create project</button></div>');
  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('np-name').focus();
  const wsSel = document.getElementById('np-workspace');
  const createBtn = document.getElementById('np-create');
  const showError = (message) => {
    const e = document.getElementById('np-err');
    e.textContent = message;
    e.style.display = 'block';
  };
  // Load the owner's active workspaces from the API. There is no implicit
  // default: the placeholder stays selected until the owner picks a workspace.
  const loadWorkspaces = async () => {
    try {
      const res = await fetch('/api/v1/workspaces');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? ('HTTP ' + res.status));
      if (!Array.isArray(data.workspaces)) throw new Error('workspaces missing from response');
      const workspaces = data.workspaces.filter((w) => w && w.status === 'active' && typeof w.id === 'string' && w.id);
      if (!workspaces.length) {
        wsSel.innerHTML = '<option value="">No active workspaces available</option>';
        wsSel.disabled = true;
        createBtn.disabled = true;
        showError('No active workspace is available. Create or restore a workspace before creating a project.');
        return;
      }
      wsSel.innerHTML = '<option value="">Select a workspace…</option>' + workspaces.map((w) =>
        '<option value="' + esc(w.id) + '">' + esc(w.name) + '</option>').join('');
      wsSel.disabled = false;
      createBtn.disabled = false;
    } catch (error) {
      wsSel.innerHTML = '<option value="">Workspaces could not be loaded</option>';
      wsSel.disabled = true;
      createBtn.disabled = true;
      showError('Workspaces could not be loaded: ' + (error && error.message ? error.message : 'unknown error'));
    }
  };
  loadWorkspaces();
  createBtn.addEventListener('click', async () => {
    const name = document.getElementById('np-name').value.trim();
    if (!name) { showError('A project name is required.'); return; }
    const workspaceId = wsSel.value;
    if (!workspaceId) { showError('Select a workspace before creating the project.'); return; }
    const res = await fetch('/api/v1/projects', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, description: document.getElementById('np-desc').value, kind: document.getElementById('np-kind').value, workspaceId }) });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showError(data.error ?? ('Project could not be created (HTTP ' + res.status + ')'));
      if (res.status === 404 || res.status === 409) await loadWorkspaces();
      return;
    }
    closeModal();
    Object.keys(loaded).forEach((k) => delete loaded[k]);
    await loadProjects();
    loadInitiatives();
    showTab(document.querySelector('nav#tabs button.active')?.dataset.tab ?? 'overview');
  });
}
document.getElementById('new-project-btn').addEventListener('click', newProjectModal);
loadProjects();

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

// ---------- overview ----------
fetch('/api/v1/state/summary').then(r => r.json()).then(s => {
  const items = [
    ['Projects', s.projects, 'projects'], ['Devices', s.devices, 'devices'], ['Providers', s.providers, 'providers'],
    ['Models', s.models, 'models'], ['Work items', s.workItems, 'workItems'], ['Pending approvals', s.pendingApprovals, 'approvals'],
  ];
  document.getElementById('metrics').innerHTML = items.map(([l, n, k]) =>
    '<div class="card clickable" data-detail="' + k + '" role="button" tabindex="0"><div class="n">' + n + '</div><div class="l">' + l + '</div><div class="go">View details →</div></div>').join('');
  document.getElementById('status').textContent =
    'Signed in as ' + s.owner.displayName + ' (' + s.owner.email + ') · role: ' + s.owner.role;
  const p = s.executionPolicies;
  document.getElementById('policy').innerHTML =
    '<strong>Execution policies</strong> — provider <code>' + p.provider + '</code> · model <code>' + p.model +
    '</code> · device <code>' + p.device + '</code> · mode <code>' + p.implementationMode + '</code> · optimization <code>' +
    p.optimization + '</code> · local inference <code>' + p.localInferencePreference + '</code><br>' +
    '<strong>Financial governance</strong> — additional budget <code>$' + (s.spendingPolicy.monthlyAdditionalBudgetCents / 100).toFixed(2) +
    '</code> · enabled categories <code>' + s.spendingPolicy.categoriesEnabled.join(', ') +
    '</code> · paid API fallback <code>' + p.paidApiFallback + '</code> · cloud workers <code>' + p.cloudWorkers + '</code>';
}).catch(() => { document.getElementById('status').textContent = 'Platform state unavailable.'; });

fetch('/api/v1/onboarding/status').then(r => r.json()).then(({ complete, checks }) => {
  if (complete) return;
  const box = document.getElementById('onboarding');
  box.style.display = 'block';
  document.getElementById('onboarding-list').innerHTML = checks.map(x =>
    '<li>' + (x.done ? '✅' : '⬜') + ' ' + x.label +
    (x.done ? '' : ' <span style="color:var(--muted);">— ' + x.evidence + '</span>') + '</li>').join('');
}).catch(() => {});

// ---------- overview drill-down ----------
const emptyCard = (msg) => '<div class="card"><div class="l">' + esc(msg) + '</div></div>';
const DETAILS = {
  projects: {
    title: 'Projects', sub: 'Live rows from the project registry, with open work-item counts.',
    load: async () => {
      const { projects } = await fetch('/api/v1/projects').then(r => r.json());
      if (!projects.length) return emptyCard('No projects yet — submit an initiative in the Command Center.');
      return projects.map((p) =>
        '<div class="card clickable" data-project="' + esc(p.id) + '"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
        '<div class="n" style="font-size:16px;">' + esc(p.name) + '</div><span class="badge info">' + esc(p.kind) + '</span></div>' +
        '<div class="l">id <code>' + esc(p.id) + '</code> · created ' + esc(String(p.created_at ?? '').slice(0, 10)) + '</div>' +
        '<div class="l" style="margin-top:6px;"><strong>' + p.work_items + '</strong> work items · <strong>' + p.open_items + '</strong> open</div>' +
        '<div class="go">Open project workspace →</div>' +
        '<div style="margin-top:10px;display:flex;gap:8px;"><button class="btn" data-goto="kanban">Open Kanban</button><button class="btn" data-goto="compose">New initiative</button></div></div>').join('');
    },
  },
  devices: {
    title: 'Devices', sub: 'Enrolled devices with live heartbeat state — revocation takes effect immediately.',
    load: async () => {
      const { devices } = await fetch('/api/v1/devices').then(r => r.json());
      if (!devices.length) return emptyCard('No devices enrolled yet.');
      return devices.map((d) =>
        '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
        '<div class="n" style="font-size:16px;">' + esc(d.name ?? d.id) + '</div>' +
        '<span class="badge ' + (d.revoked_at ? 'err' : d.heartbeatStale ? 'warn' : 'ok') + '">' + (d.revoked_at ? 'revoked' : d.heartbeatStale ? 'stale heartbeat' : 'online') + '</span></div>' +
        '<div class="l">id <code>' + esc(d.id) + '</code>' + (d.os ? ' · ' + esc(d.os) + (d.arch ? '/' + esc(d.arch) : '') : '') + (d.agent_version ? ' · agent ' + esc(d.agent_version) : '') + '</div>' +
        '<div class="l" style="margin-top:6px;">enrolled ' + esc(String(d.enrolled_at ?? '').slice(0, 19).replace('T', ' ')) +
        (d.last_heartbeat_at ? ' · last heartbeat ' + esc(String(d.last_heartbeat_at).slice(0, 19).replace('T', ' ')) : ' · no heartbeat yet') + '</div>' +
        (d.revoked_at ? '' : '<div style="margin-top:10px;"><button class="btn" data-action="revoke-device" data-id="' + esc(d.id) + '">Revoke device</button></div>') +
        '</div>').join('');
    },
  },
  providers: {
    title: 'AI Providers', sub: 'Commercial LLM subscriptions, live-checked against the installed CLIs.',
    load: async () => {
      const data = await fetch('/api/v1/integrations').then(r => r.json());
      return data.llm.map((p) => {
        const badge = p.status === 'connected' ? '<span class="badge ok">connected</span>'
          : p.status === 'not_installed' ? '<span class="badge err">not installed</span>' : '<span class="badge warn">action required</span>';
        return '<div class="card int-card"><div class="title-row"><div><div class="n">' + esc(p.name) + '</div><div class="vendor">' + esc(p.vendor) + '</div></div>' + badge + '</div>' +
          '<div class="l">' + esc(p.blurb ?? '') + '</div>' +
          '<div class="l" style="margin-top:6px;">' + (p.connectedLabel ? esc(p.connectedLabel) + ' · ' : '') +
          'unattended ' + (p.unattendedEligible ? '<span class="badge ok">eligible</span>' : '<span class="badge warn">not eligible</span>') + '</div>' +
          (p.liveEvidence ? '<div class="l" style="margin-top:6px;">evidence: ' + esc(p.liveEvidence) + '</div>' : '') +
          '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">' +
          '<button class="btn" data-action="refresh-provider" data-kind="' + esc(p.kind) + '">Re-check</button>' +
          (p.connected ? '' : '<button class="btn primary" data-action="connect-provider" data-kind="' + esc(p.kind) + '">Connect</button>') +
          '<button class="btn" data-goto="integrations">Open Integrations</button></div></div>';
      }).join('');
    },
  },
  models: {
    title: 'Models', sub: 'Full catalog — registry metadata plus the latest verified benchmark score per model.',
    load: async () => {
      const { models } = await fetch('/api/v1/models').then(r => r.json());
      if (!models.length) return emptyCard('Model catalog is empty — run discovery from the Models tab.');
      return models.map((m) => {
        const meta = [m.source, m.publisher, m.family, m.params_total ? (m.params_total / 1e9).toFixed(1) + 'B params' : null,
          m.quantization, m.context_window ? Math.round(m.context_window / 1024) + 'k ctx' : null, m.license].filter(Boolean).join(' · ');
        const inst = (m.installations || []).map((i) => i.engine + ' on ' + i.device_id + ' (' + i.state + ')').join(', ');
        const score = m.latestScore && m.latestScore.displayTotal != null ? 'score ' + m.latestScore.displayTotal.toFixed(1) : 'not yet benchmarked';
        return '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
          '<div class="n" style="font-size:16px;">' + esc(m.identifier) + '</div><span class="badge info">' + esc(m.lifecycle) + '</span></div>' +
          '<div class="l">' + esc(meta) + '</div>' +
          '<div class="l" style="margin-top:6px;">' + esc(score) + (inst ? ' · ' + esc(inst) : '') + '</div></div>';
      }).join('') + '<div><button class="btn" data-goto="models">Open Models tab</button></div>';
    },
  },
  workItems: {
    title: 'Work Items', sub: 'Everything on the guarded workflow board, grouped by stage.',
    load: async () => {
      const url = scopedUrl('/api/v1/flow/board-full');
      if (!url) return emptyCard('Select or create a project to see its work items.');
      const { stages } = await fetch(url).then(r => r.json());
      if (!stages) return emptyCard('Select or create a project to see its work items.');
      const names = Object.keys(stages).filter((k) => stages[k].length);
      if (!names.length) return emptyCard('No work items yet — draft one in the Command Center.');
      return names.map((stage) =>
        '<div class="card"><div class="n" style="font-size:15px;">' + esc(stage.replaceAll('_', ' ')) + ' · ' + stages[stage].length + '</div>' +
        stages[stage].map((w) =>
          '<div class="l" style="margin-top:8px;"><strong style="color:var(--text);">' + esc(w.title) + '</strong><br>' +
          esc(w.kind) + ' · ' + esc(w.priority) + ' · <code>' + esc(w.id) + '</code></div>').join('') + '</div>').join('') +
        '<div><button class="btn" data-goto="kanban">Open Kanban</button></div>';
    },
  },
  approvals: {
    title: 'Pending Approvals', sub: 'Decisions are final once made and are enforced in code (spec §45–46).',
    load: async () => {
      const { approvals } = await fetch('/api/v1/approvals').then(r => r.json());
      const pending = approvals.filter((a) => a.status === 'pending');
      if (!pending.length) return emptyCard('Nothing is waiting for your decision.');
      return pending.map((a) =>
        '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
        '<div class="n" style="font-size:15px;">' + esc(a.kind) + '</div><span class="badge warn">pending</span></div>' +
        '<div class="l">scope ' + esc(a.scope) + ' · <code>' + esc(a.scope_id) + '</code> · expires ' + esc(String(a.expires_at ?? '').slice(0, 19).replace('T', ' ')) + '</div>' +
        (a.payload_json ? '<div class="l" style="margin-top:6px;">' + esc(String(a.payload_json).slice(0, 220)) + '</div>' : '') +
        (a.canDecide === true && !(a.expires_at && Date.parse(a.expires_at) <= Date.now())
          ? '<div style="margin-top:10px;display:flex;gap:8px;">' +
            '<button class="btn primary" data-action="decide" data-id="' + esc(a.id) + '" data-decision="approved">Approve</button>' +
            '<button class="btn" data-action="decide" data-id="' + esc(a.id) + '" data-decision="rejected">Reject</button></div>'
          : '<div class="l" style="margin-top:10px;">' + (a.expires_at && Date.parse(a.expires_at) <= Date.now() ? 'This approval has expired.' : 'Waiting for the owner to decide.') + '</div>') + '</div>').join('');
    },
  },
};

let detailSeq = 0;
async function openCustom(title, sub, loader) {
  document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
  tabs.forEach((b) => b.classList.remove('active'));
  document.getElementById('tab-detail').classList.add('active');
  document.getElementById('detail-title').textContent = title;
  document.getElementById('detail-sub').textContent = sub;
  const body = document.getElementById('detail-body');
  body.innerHTML = '<div class="card"><div class="l">Loading…</div></div>';
  const seq = ++detailSeq;
  try {
    const html = await loader();
    if (seq === detailSeq) body.innerHTML = html;
  } catch {
    if (seq === detailSeq) body.innerHTML = emptyCard('Details are unavailable right now.');
  }
}
async function openDetail(kind) {
  const d = DETAILS[kind];
  if (d) await openCustom(d.title, d.sub, d.load);
}

async function openProject(id) {
  await openCustom('Project workspace', 'Context, structure, and domain knowledge for this project.', async () => {
    const d = await fetch('/api/v1/projects/' + id + '/context?projectId=' + encodeURIComponent(id)).then(r => r.json());
    const gh = await fetch('/api/v1/projects/' + id + '/github').then(r => r.json()).catch(() => null);
    if (!d.project) return emptyCard('Project not found.');
    const p = d.project;
    const active = d.workItems.filter((w) => !w.deleted_at);
    const byStage = {};
    for (const w of active) byStage[w.stage] = (byStage[w.stage] ?? 0) + 1;
    const stageLine = Object.entries(byStage).map(([s, n]) => esc(s.replaceAll('_', ' ')) + ' · ' + n).join('  |  ') || 'no active work items';
    const cov = d.coverage.map((c) =>
      '<div class="card" style="padding:12px 14px;"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">' +
      '<div class="n" style="font-size:13px;">' + esc(c.category.replaceAll('_', ' ')) + '</div>' +
      '<span class="badge ' + (c.status === 'verified' ? 'ok' : c.status === 'unverified' ? 'warn' : 'err') + '">' + c.status + '</span></div>' +
      '<div class="l">' + c.records + ' records · ' + c.verified + ' verified</div></div>').join('');
    const recs = d.records.map((r) =>
      '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
      '<div class="n" style="font-size:14px;">' + esc(r.category.replaceAll('_', ' ')) + ' · v' + esc(r.docVersion) + '</div>' +
      '<span class="badge ' + (r.verificationStatus === 'verified' ? 'ok' : 'warn') + '">' + esc(r.verificationStatus) + '</span></div>' +
      '<div class="l" style="margin-top:4px;">classification ' + esc(r.classification) + ' · ' + esc(String(r.createdAt ?? '').slice(0, 10)) + '</div>' +
      '<div class="l" style="margin-top:6px;color:var(--text);">' + esc(r.preview) + (r.preview.length >= 240 ? '…' : '') + '</div></div>').join('');
    return '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
      '<div class="n" style="font-size:18px;">' + esc(p.name) + '</div><span class="badge info">' + esc(p.kind) + '</span></div>' +
      '<div class="l" style="margin-top:4px;">id <code>' + esc(p.id) + '</code> · created ' + esc(String(p.created_at ?? '').slice(0, 10)) +
      ' · ' + active.length + ' active work items · ' + (d.workItems.length - active.length) + ' deleted</div>' +
      '<div class="l" style="margin-top:6px;">' + stageLine + '</div>' +
      '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">' +
      '<button class="btn" data-goto="kanban">Open Kanban</button>' +
      '<button class="btn" data-goto="structure">Manage worktrees</button>' +
      '<button class="btn" data-action="export-context" data-id="' + esc(p.id) + '">Export context package</button></div></div>' +
      '<div class="card"><div class="n" style="font-size:15px;">Import a repository</div>' +
      '<div class="l" style="margin-top:4px;">Type the absolute path of a local git repository. The scan is read-only (structure, languages, manifests, README excerpt, git identity), seeds the knowledge categories below, and your authorization is recorded in the audit trail. Vanthor never discovers or scans projects on its own.</div>' +
      '<div style="margin-top:10px;display:flex;gap:8px;">' +
      '<input type="text" id="import-path" placeholder="/Users/you/projects/my-repo" style="flex:1;" />' +
      '<button class="btn primary" data-action="import-repo" data-id="' + esc(p.id) + '">Scan and import</button></div>' +
      '<div id="import-result" style="margin-top:8px;"></div></div>' +
      (gh && gh.linked
        ? '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;align-items:center;"><div class="n" style="font-size:15px;">GitHub</div>' +
          '<span class="badge ' + (gh.ahead === 0 && gh.behind === 0 ? 'ok' : 'warn') + '">' + (gh.ahead === 0 && gh.behind === 0 ? 'in sync' : 'ahead ' + gh.ahead + ' · behind ' + gh.behind) + '</span></div>' +
          '<div class="l" style="margin-top:6px;">branch <code>' + esc(gh.branch ?? '?') + '</code> · ' + esc(gh.repoUrl ?? 'no remote') + (gh.uncommittedFiles != null ? ' · ' + gh.uncommittedFiles + ' uncommitted file(s)' : '') + '</div>' +
          (gh.commits?.length ? '<table class="cmp" style="margin-top:8px;"><thead><tr><th>Commit</th><th>When</th><th>Message</th></tr></thead><tbody>' +
            gh.commits.map((cm) => '<tr><td><code>' + esc(cm.hash) + '</code></td><td>' + esc(cm.date) + '</td><td>' + esc(cm.message.slice(0, 80)) + '</td></tr>').join('') + '</tbody></table>' : '') + '</div>'
        : '') +
      '<h3 style="margin-top:6px;font-size:15px;">Context coverage — 10 categories</h3>' +
      '<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(190px,1fr));margin-top:0;">' + cov + '</div>' +
      '<h3 style="margin-top:6px;font-size:15px;">Domain knowledge records</h3>' +
      (recs || emptyCard('No knowledge records yet for this project.'));
  });
}

function routingCard(r, workItemId) {
  const head = '<div class="title-row" style="display:flex;justify-content:space-between;align-items:center;"><div class="n" style="font-size:15px;">Routing decision</div>' +
    '<button class="btn" data-action="route-wi" data-id="' + esc(workItemId) + '">' + (r ? 'Re-route' : 'Route this work') + '</button></div>';
  if (!r) return '<div class="card">' + head + '<div class="l" style="margin-top:6px;">No decision yet — routing picks the best live capacity: local models first (free and private), then authenticated subscription tools, then a queued handoff. Paid APIs are never used.</div></div>';
  const badge = r.decision === 'route_local_model' ? 'ok' : r.decision === 'route_provider_cli' ? 'info' : 'warn';
  const cap = r.capacity?.type === 'local_model'
    ? 'Local model <strong>' + esc(r.capacity.identifier) + '</strong>' + (r.capacity.score != null ? ' · score ' + Number(r.capacity.score).toFixed(1) + ' (' + esc(r.capacity.scoreLevel ?? '') + ')' : '')
    : r.capacity?.kind ? 'Provider CLI <strong>' + esc(r.capacity.kind) + '</strong>' : 'No capacity assigned';
  const why = (r.rationale ?? []).map((x) => '<li>' + esc(x) + '</li>').join('');
  const alts = (r.alternatives ?? []).slice(0, 6).map((a) =>
    '<span class="badge info" style="margin:2px 6px 2px 0;">' + esc(a.identifier ?? a.kind ?? '') + (a.score != null ? ' · ' + Number(a.score).toFixed(1) : '') + '</span>').join('');
  return '<div class="card">' + head +
    '<div style="margin-top:8px;"><span class="badge ' + badge + '">' + esc(r.decision.replaceAll('_', ' ')) + '</span> <span class="l">' + cap + '</span></div>' +
    '<ul class="l" style="margin:8px 0 0 18px;">' + why + '</ul>' +
    (alts ? '<div style="margin-top:8px;">' + alts + '</div>' : '') +
    '<div class="l" style="margin-top:8px;opacity:.7;">decided ' + esc(String(r.createdAt ?? '').slice(0, 19).replace('T', ' ')) + ' · audit id ' + esc(r.id) + '</div></div>';
}

async function openWorkItem(id) {
  await openCustom('Work item ' + id, 'Full record, transition history, and assigned team.', async () => {
    const pid = activeProjectId();
    if (!pid) return emptyCard('Select or create a project first.');
    const d = await fetch('/api/v1/flow/' + encodeURIComponent(id) + '?projectId=' + encodeURIComponent(pid)).then(r => r.json());
    if (!d.item) return emptyCard('Work item not found in the active project.');
    const w = d.item;
    const ev = (h) => { try { return JSON.parse(h.evidence_json).evidence ?? ''; } catch { return ''; } };
    const hist = (d.history ?? []).map((h) =>
      '<tr><td>' + esc(String(h.ts ?? '').slice(0, 19).replace('T', ' ')) + '</td><td>' +
      esc((h.from_stage ?? '—').replaceAll('_', ' ')) + ' → ' + esc((h.to_stage ?? '').replaceAll('_', ' ')) + '</td><td>' +
      esc(h.actor ?? '') + '</td><td>' + esc(ev(h)) + '</td></tr>').join('');
    const team = (d.team ?? []).map((t) => '<span class="badge info" style="margin-right:6px;">' + esc(t.role ?? t.name ?? '') + '</span>').join('');
    const deleted = Boolean(w.deleted_at);
    return '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
      '<div class="n" style="font-size:17px;">' + esc(w.title) + '</div>' +
      '<span class="badge ' + (deleted ? 'err' : 'info') + '">' + (deleted ? 'deleted' : esc(w.stage.replaceAll('_', ' '))) + '</span></div>' +
      '<div class="l" style="margin-top:6px;">' + esc(w.kind) + ' · priority ' + esc(w.priority) + ' · classification ' + esc(w.classification ?? 'n/a') +
      ' · created ' + esc(String(w.created_at ?? '').slice(0, 19).replace('T', ' ')) + '</div>' +
      (w.description ? '<div class="l" style="margin-top:10px;color:var(--text);white-space:pre-wrap;">' + esc(w.description) + '</div>' : '') +
      (deleted ? '<div class="l" style="margin-top:8px;">deleted ' + esc(String(w.deleted_at).slice(0, 19).replace('T', ' ')) + (w.deleted_reason ? ' · ' + esc(w.deleted_reason) : '') + '</div>' : '') +
      (team ? '<div style="margin-top:10px;">' + team + '</div>' : '') +
      '<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">' +
      (!deleted && ['initiative', 'epic', 'feature'].includes(w.kind)
        ? '<button class="btn primary" data-action="decompose-wi" data-id="' + esc(w.id) + '">Decompose into backlog</button>'
        : '') +
      (deleted
        ? '<button class="btn primary" data-action="restore-wi" data-id="' + esc(w.id) + '">Restore to board</button>'
        : '<button class="btn" data-action="delete-wi" data-id="' + esc(w.id) + '">Delete</button>') +
      '<button class="btn" data-goto="kanban">Back to Kanban</button></div></div>' +
      routingCard(d.routing, w.id) +
      (d.dod
        ? '<div class="card"><div class="n" style="font-size:15px;">Definition of Done ' +
          (d.dod.complete ? '<span class="badge ok">complete</span>' : '<span class="badge warn">' + d.dod.items.filter((i) => !i.met).length + ' check(s) open</span>') + '</div>' +
          '<div class="l" style="margin-top:4px;font-size:12px;">Moving this item to done is refused while a check fails — an owner override is possible and is written to the audit trail.</div>' +
          '<ul style="list-style:none;padding:0;margin:10px 0 0;">' + d.dod.items.map((i) =>
            '<li class="l" style="margin:6px 0;color:var(--text);">' + (i.met ? '✅' : '⬜') + ' ' + esc(i.label) + (i.detail ? ' <span style="opacity:.7;">(' + esc(i.detail) + ')</span>' : '') + '</li>').join('') + '</ul></div>'
        : '') +
      '<div class="card"><div class="n" style="font-size:15px;">Transition history</div>' +
      (hist ? '<table class="cmp"><thead><tr><th>When</th><th>Move</th><th>Actor</th><th>Evidence</th></tr></thead><tbody>' + hist + '</tbody></table>'
            : '<div class="l" style="margin-top:6px;">No transitions recorded yet.</div>') + '</div>';
  });
}
document.getElementById('metrics').addEventListener('click', (e) => {
  const card = e.target.closest('[data-detail]');
  if (card) openDetail(card.dataset.detail);
});
document.getElementById('metrics').addEventListener('keydown', (e) => {
  const card = e.target.closest('[data-detail]');
  if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDetail(card.dataset.detail); }
});
document.getElementById('detail-back').addEventListener('click', () => showTab('overview'));
document.getElementById('detail-body').addEventListener('click', async (e) => {
  const nav = e.target.closest('[data-goto]');
  if (nav) { showTab(nav.dataset.goto); return; }
  const btn = e.target.closest('[data-action]');
  if (btn) {
  const { action, id, kind, decision } = btn.dataset;
  if (action === 'revoke-device') {
    if (!confirm('Revoke device ' + id + '? It loses access immediately.')) return;
    await fetch('/api/v1/devices/' + id + '/revoke', { method: 'POST' }).catch(() => {});
    openDetail('devices');
  }
  if (action === 'refresh-provider') {
    btn.disabled = true; btn.textContent = 'Checking…';
    await fetch('/api/v1/integrations/providers/' + kind + '/refresh', { method: 'POST' }).catch(() => {});
    openDetail('providers');
  }
  if (action === 'connect-provider') {
    showTab('integrations');
    startConnect(kind);
  }
  if (action === 'decide') {
    btn.disabled = true;
    await fetch('/api/v1/approvals/' + id + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision }) }).catch(() => {});
    openDetail('approvals');
  }
  if (action === 'delete-wi') {
    const title = document.querySelector('#detail-body .card .n')?.textContent ?? '';
    confirmDeleteWi(id, title, () => showTab('kanban'));
  }
  if (action === 'decompose-wi') {
    btn.disabled = true;
    btn.textContent = 'Decomposing…';
    const res = await fetch('/api/v1/flow/' + id + '/decompose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: activeProjectId() }) }).then(r => r.json()).catch(() => null);
    if (res && res.children) {
      showInfoModal('Backlog generated', res.children.length
        ? 'Created ' + res.children.length + ' child items in the backlog (' + (res.mode === 'rules+llm' ? 'rule templates + local model assist' : 'rule templates') + '):<ul style="margin:10px 0 0 18px;">' + res.children.map((ch) => '<li>' + esc(ch.title) + ' <span class="badge info">' + esc(ch.kind) + '</span></li>').join('') + '</ul>'
        : (res.reason || 'Nothing new to add — children already exist for every proposed work stream.'));
      if (res.children.length) loadKanban();
    } else {
      showInfoModal('Decomposition failed', esc((res && res.error) || 'Unknown error.'));
    }
    btn.disabled = false;
    btn.textContent = 'Decompose into backlog';
  }
  if (action === 'route-wi') {
    btn.disabled = true;
    btn.textContent = 'Routing…';
    const res = await fetch('/api/v1/flow/' + id + '/route', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: activeProjectId() }) }).then(r => r.json()).catch(() => null);
    if (res && res.decision) {
      openWorkItem(id);
    } else {
      showInfoModal('Routing failed', esc((res && res.error) || 'Unknown error.'));
      btn.disabled = false;
      btn.textContent = 'Route this work';
    }
  }
  if (action === 'restore-wi') {
    await fetch('/api/v1/flow/' + id + '/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: activeProjectId() }) }).catch(() => {});
    showTab('kanban');
  }
  if (action === 'import-repo') {
    const input = document.getElementById('import-path');
    const out = document.getElementById('import-result');
    const path = input?.value.trim();
    if (!path) { out.innerHTML = '<div class="l" style="color:#c2202f;">Enter an absolute repository path first.</div>'; return; }
    btn.disabled = true;
    btn.textContent = 'Scanning…';
    const res = await fetch('/api/v1/projects/' + id + '/import-repo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) }).then(r => r.json()).catch(() => null);
    btn.disabled = false;
    btn.textContent = 'Scan and import';
    if (res && res.scan) {
      const s = res.scan;
      out.innerHTML = '<div class="card" style="background:var(--bg);margin-top:4px;"><div class="l" style="color:var(--text);">' +
        '<strong>' + esc(s.name) + '</strong> — ' + s.files + ' files · ' + esc(s.languages.map((l) => esc(l.lang) + ' (' + l.files + ')').join(', ') || 'no recognized sources') + '<br>' +
        'branch ' + esc(s.git.branch ?? '?') + ' @ ' + esc((s.git.rev ?? '').slice(0, 10)) + (s.git.remote ? ' · ' + esc(s.git.remote) : '') + '<br>' +
        'Seeded ' + res.seeded.length + ' knowledge records: ' + res.seeded.map((x) => '<span class="badge info">' + esc(x.category) + (x.changed ? '' : ' · unchanged') + '</span>').join(' ') + '</div></div>';
    } else {
      out.innerHTML = '<div class="l" style="color:#c2202f;">' + esc((res && res.error) || 'Import failed.') + '</div>';
    }
  }
  if (action === 'export-context') {
    const pkg = await fetch('/api/v1/projects/' + id + '/context/export?projectId=' + encodeURIComponent(id)).then(r => r.json()).catch(() => null);
    if (pkg) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }));
      a.download = 'context-' + id + '.json';
      a.click();
      URL.revokeObjectURL(a.href);
    }
  }
  return;
  }
  const proj = e.target.closest('[data-project]');
  if (proj) openProject(proj.dataset.project);
});

// ---------- cockpit ----------
async function loadCockpit() {
  const badge = document.getElementById('cockpit-badge');
  const wrap = document.getElementById('cockpit-wrap');
  const s = await fetch('/api/v1/cockpit/status').then(r => r.json()).catch(() => null);
  const running = s?.running;
  badge.className = 'badge ' + (running ? 'ok' : 'warn');
  badge.textContent = running ? '● running' : 'stopped';
  document.getElementById('cockpit-meta').textContent = running
    ? 'Serving ' + s.url + (s.managedPid ? ' · pid ' + s.managedPid : '') + ' · localhost only'
    : 'Not running — start it when you want to watch the engine; nothing runs otherwise.';
  wrap.style.display = running ? 'block' : 'none';
  if (running && !document.getElementById('cockpit-frame').src) document.getElementById('cockpit-frame').src = s.url;
}
document.getElementById('cockpit-start').addEventListener('click', async (e) => {
  e.target.disabled = true; e.target.textContent = 'Starting… (first build can take ~30s)';
  await fetch('/api/v1/cockpit/start', { method: 'POST' }).catch(() => {});
  e.target.disabled = false; e.target.textContent = 'Start cockpit';
  loadCockpit();
});
document.getElementById('cockpit-stop').addEventListener('click', async () => {
  await fetch('/api/v1/cockpit/stop', { method: 'POST' }).catch(() => {});
  document.getElementById('cockpit-frame').src = 'about:blank';
  loadCockpit();
});

// ---------- kanban ----------
const STAGE_LABELS = ['backlog','to_do','in_progress','code_review','testing','done','blocked','waiting_for_authorized_execution_capacity'];
async function loadKanban() {
  const url = scopedUrl('/api/v1/flow/board-full');
  if (!url) {
    document.getElementById('kanban-board').innerHTML = '<div class="card"><div class="l">Select or create a project to open its Kanban board.</div></div>';
    return;
  }
  const { stages, deleted } = await fetch(url).then(r => r.json()).catch(() => ({ stages: {}, deleted: [] }));
  if (!stages) {
    document.getElementById('kanban-board').innerHTML = '<div class="card"><div class="l">Could not load the Kanban board for the active project.</div></div>';
    return;
  }
  const cols = STAGE_LABELS.filter((s) => (stages[s] ?? []).length || ['backlog','to_do','in_progress','code_review','testing','done'].includes(s));
  let html = cols.map((stage) =>
    '<div class="col" data-stage="' + esc(stage) + '"><h4><span>' + esc(stage.replaceAll('_', ' ')) + '</span><span class="count">' + (stages[stage] ?? []).length + '</span></h4>' +
    (stages[stage] ?? []).map((w) =>
      '<div class="wi" data-open="' + esc(w.id) + '" draggable="true" title="Drag to a column to move, click for full details"><div>' + esc(w.title) + '</div><div class="meta">' + esc(w.kind) + ' · ' + esc(w.priority) + '</div>' +
      '<select data-wi="' + esc(w.id) + '"><option value="">move to…</option>' +
      STAGE_LABELS.filter((x) => x !== stage).map((x) => '<option value="' + x + '">' + x.replaceAll('_', ' ') + '</option>').join('') +
      '</select><div style="margin-top:6px;text-align:right;"><button class="btn" data-del="' + esc(w.id) + '" style="padding:3px 9px;font-size:11.5px;">Delete</button></div></div>').join('') + '</div>').join('');
  const del = deleted ?? [];
  html += '<div class="col" style="opacity:.92;"><h4><span>deleted</span><span class="count">' + del.length + '</span></h4>' +
    (del.length ? del.map((w) =>
      '<div class="wi" data-open="' + esc(w.id) + '" style="cursor:pointer;" title="Click for full details"><div style="text-decoration:line-through;">' + esc(w.title) + '</div>' +
      '<div class="meta">was in ' + esc((w.stage ?? '').replaceAll('_', ' ')) + (w.deleted_reason ? ' · ' + esc(w.deleted_reason) : '') + '</div>' +
      '<div class="meta">' + esc(String(w.deleted_at ?? '').slice(0, 10)) + '</div>' +
      '<div style="margin-top:6px;text-align:right;"><button class="btn" data-restore="' + esc(w.id) + '" style="padding:3px 9px;font-size:11.5px;">Restore</button></div></div>').join('')
    : '<div class="meta" style="font-size:12px;color:var(--muted);">Nothing deleted.</div>') + '</div>';
  document.getElementById('kanban-board').innerHTML = html;
}
document.getElementById('kanban-board').addEventListener('click', async (e) => {
  if (e.target.closest('select')) return;
  const delBtn = e.target.closest('[data-del]');
  if (delBtn) {
    const card = delBtn.closest('.wi');
    confirmDeleteWi(delBtn.dataset.del, card?.querySelector('div')?.textContent ?? '', () => loadKanban());
    return;
  }
  const restoreBtn = e.target.closest('[data-restore]');
  if (restoreBtn) {
    await fetch('/api/v1/flow/' + restoreBtn.dataset.restore + '/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: activeProjectId() }) }).catch(() => {});
    loadKanban();
    return;
  }
  const card = e.target.closest('[data-open]');
  if (card) openWorkItem(card.dataset.open);
});
async function moveWorkItem(id, to) {
  if (!id || !to) return;
  let evidence = null;
  if (['code_review','testing','done'].includes(to)) {
    evidence = prompt('Evidence is required to enter ' + to + ' (spec §163):');
    if (!evidence) { loadKanban(); return; }
  }
  const res = await fetch('/api/v1/flow/' + id + '/transition', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, evidence, projectId: activeProjectId() }) });
  if (!res.ok) { const b = await res.json().catch(() => ({})); alert('Transition refused: ' + (b.error ?? res.status)); }
  loadKanban();
}
document.getElementById('kanban-board').addEventListener('change', (e) => {
  const id = e.target.dataset?.wi, to = e.target.value;
  if (id && to) moveWorkItem(id, to);
});

// Drag and drop — Trello-style card moves. Guarded stages still demand evidence.
let dragWi = null;
document.getElementById('kanban-board').addEventListener('dragstart', (e) => {
  const card = e.target.closest('.wi[data-open][draggable]');
  if (!card || e.target.closest('select,button')) { e.preventDefault(); return; }
  dragWi = card.dataset.open;
  card.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragWi);
});
document.getElementById('kanban-board').addEventListener('dragend', () => {
  dragWi = null;
  document.querySelectorAll('#kanban-board .wi.dragging').forEach((c) => c.classList.remove('dragging'));
  document.querySelectorAll('#kanban-board .col.drag-over').forEach((c) => c.classList.remove('drag-over'));
});
document.getElementById('kanban-board').addEventListener('dragover', (e) => {
  const col = e.target.closest('.col[data-stage]');
  if (!col || !dragWi) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('#kanban-board .col.drag-over').forEach((c) => { if (c !== col) c.classList.remove('drag-over'); });
  col.classList.add('drag-over');
});
document.getElementById('kanban-board').addEventListener('dragleave', (e) => {
  const col = e.target.closest('.col[data-stage]');
  if (col && !col.contains(e.relatedTarget)) col.classList.remove('drag-over');
});
document.getElementById('kanban-board').addEventListener('drop', (e) => {
  const col = e.target.closest('.col[data-stage]');
  if (!col) return;
  e.preventDefault();
  col.classList.remove('drag-over');
  const id = e.dataTransfer.getData('text/plain') || dragWi;
  const fromStage = document.querySelector('#kanban-board .wi[data-open="' + id + '"]')?.closest('.col')?.dataset.stage;
  const to = col.dataset.stage;
  if (id && to && fromStage !== to) moveWorkItem(id, to);
});

// ---------- structure diagrams ----------
(function renderStructure() {
  const DEFS = '<defs><marker id="arr" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="var(--muted)"/></marker></defs>';
  const box = (x, y, w, h, title, lines, accent) =>
    '<g><rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="10" fill="var(--bg)" stroke="' + (accent ? 'var(--accent)' : 'var(--border)') + '" stroke-width="' + (accent ? 2 : 1) + '"/>' +
    '<text x="' + (x + 12) + '" y="' + (y + 20) + '" fill="var(--text)" font-size="12.5" font-weight="700">' + title + '</text>' +
    lines.map((l, i) => '<text x="' + (x + 12) + '" y="' + (y + 36 + i * 13.5) + '" fill="var(--muted)" font-size="10.5">' + l + '</text>').join('') + '</g>';
  const arrow = (x1, y1, x2, y2) => '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="var(--muted)" stroke-width="1.4" marker-end="url(#arr)"/>';
  const layerLabel = (x, y, t) => '<text x="' + x + '" y="' + y + '" fill="var(--muted)" font-size="10" font-weight="700" letter-spacing="1">' + t + '</text>';
  const svg = (h, inner) => '<svg viewBox="0 0 1160 ' + h + '" style="width:100%;height:auto;background:var(--surface);border:1px solid var(--border);border-radius:14px;margin-top:14px;" role="img">' + DEFS + inner + '</svg>';

  // --- platform structure ---
  const p =
    layerLabel(15, 14, 'AUTHORITY') +
    box(420, 22, 320, 50, 'Owner / Founder', ['final approvals · $0 budget authority (ADR-004)'], true) +
    arrow(580, 72, 580, 92) +
    layerLabel(15, 96, 'INTERFACE') +
    box(270, 104, 620, 50, 'Vanthor shell — this UI', ['Overview · Structure · Cockpit · Command Center · Kanban · Models · Agents · Integrations']) +
    arrow(580, 154, 580, 174) +
    layerLabel(15, 178, 'GOVERNANCE AND INTAKE SERVICES') +
    box(15, 186, 214, 66, 'Command Center', ['initiative intake', 'classification guard (§135)', 'secrets never leave the device']) +
    box(244, 186, 214, 66, 'Guarded Workflow', ['Kanban stages', 'evidence-gated moves (§163)', 'soft delete with audit trail']) +
    box(473, 186, 214, 66, 'Policy and Approvals', ['$0 default spending', 'final, recorded decisions', 'expiring authorizations']) +
    box(702, 186, 214, 66, 'Model Registry', ['catalog + 11 eligibility gates', 'verified benchmarks only', 'hardware-fit estimates labeled']) +
    box(931, 186, 214, 66, 'Knowledge', ['10 context categories', 'versioned and portable', 'verification status tracked']) +
    arrow(580, 252, 580, 272) +
    layerLabel(15, 276, 'ORCHESTRATION — ONE SCHEDULER') +
    box(220, 284, 720, 52, 'Cezar orchestration engine', ['task queues · schedules · run history · execution traces — the single authoritative task store'], true) +
    arrow(480, 336, 240, 372) + arrow(680, 336, 760, 372) +
    layerLabel(15, 360, 'EXECUTION') +
    box(15, 380, 370, 84, 'Virtual engineering org — 9 roles', ['coordinator (exactly one per work item)', 'architect · backend engineer · frontend engineer', 'reviewer · security reviewer · tester', 'docs writer · sre']) +
    box(425, 380, 340, 84, 'Commercial LLMs — your subscriptions', ['Claude Code · Codex · Cursor', 'Kimi CLI · GitHub Copilot', 'connected via CLI, status live-checked']) +
    box(805, 380, 340, 84, 'Local LLMs — Ollama on this Mac', ['qwen3-coder:30b (83/100 @ 94 tok/s)', 'qwen2.5-coder:7b (70/100 @ 57 tok/s)', 'local-first inference preference']) +
    arrow(385, 422, 425, 422) + arrow(765, 422, 805, 422) +
    layerLabel(15, 492, 'INFRASTRUCTURE') +
    box(15, 500, 270, 64, 'Devices', ['3 enrolled execution devices', 'signed heartbeats', 'instant revocation']) +
    box(305, 500, 270, 64, 'Canonical store', ['SQLite + migrations', 'encrypted weekly backups', 'off-device copy (private repo)']) +
    box(595, 500, 270, 64, 'Cloud adapters', ['AWS connected read-only', 'Azure · GCP · others ready', '$5 zero-spend budget alarm']) +
    box(885, 500, 260, 64, 'Remote access', ['Tailscale + relay :3100', 'owner-activated only', 'no public ports ever']);
  document.getElementById('structure-platform').innerHTML = svg(580, p);

  // --- agent communication flow ---
  const f =
    layerLabel(15, 14, 'THE LIFE OF AN INITIATIVE') +
    box(15, 26, 160, 60, '1 · Initiative', ['drafted in', 'Command Center'], true) +
    box(225, 26, 180, 60, '2 · Classification', ['guard labels data class', 'RESTRICTED is refused']) +
    box(455, 26, 170, 60, '3 · Work item', ['backlog with label', 'and priority']) +
    box(675, 26, 190, 60, '4 · Coordinator', ['single owner per item (§97)', 'builds team and plan']) +
    box(915, 26, 230, 60, '5 · Capacity gate', ['device + provider + budget check', 'fail → waiting column, no fake work']) +
    arrow(175, 56, 225, 56) + arrow(405, 56, 455, 56) + arrow(625, 56, 675, 56) + arrow(865, 56, 915, 56) +
    arrow(1030, 86, 1030, 130) +
    box(915, 130, 230, 60, '6 · Role agents execute', ['provider policy: subscription first', 'model policy: local first']) +
    arrow(915, 160, 865, 160) +
    box(675, 130, 190, 60, '7 · Independent review', ['reviewer + security reviewer', 'never the author (§42)']) +
    arrow(675, 160, 625, 160) +
    box(455, 130, 170, 60, '8 · Testing', ['evidence recorded', 'no evidence, no move']) +
    arrow(455, 160, 405, 160) +
    box(225, 130, 180, 60, '9 · Owner approval', ['only when policy requires', 'decisions are final']) +
    arrow(225, 160, 175, 160) +
    box(15, 130, 160, 60, '10 · Done', ['history and audit kept', 'restorable soft delete'], true) +
    layerLabel(15, 224, 'WORKLOAD DISTRIBUTION') +
    box(15, 234, 360, 64, 'Assignment', ['coordinator binds roles to the work item', 'agents act within scopes and budgets']) +
    box(400, 234, 360, 64, 'Execution gates', ['every run re-checks policy, capacity,', 'and classification before starting']) +
    box(785, 234, 360, 64, 'Overload path', ['no free capacity → waiting_for_authorized', '_execution_capacity — visible, never silent']);
  document.getElementById('structure-flow').innerHTML = svg(314, f);
})();

function confirmDeleteWi(id, title, onDone) {
  openModal(
    '<div style="display:flex;gap:12px;align-items:flex-start;">' +
    '<div style="flex:none;width:40px;height:40px;border-radius:12px;background:#c2202f14;border:1px solid #c2202f55;display:flex;align-items:center;justify-content:center;font-size:18px;">🗑</div>' +
    '<div style="min-width:0;"><div class="n" style="font-size:16px;">Delete this work item?</div>' +
    '<div class="l" style="margin-top:4px;word-break:break-word;">' + esc(title) + '</div></div></div>' +
    '<div class="card" style="margin-top:12px;background:var(--bg);"><div class="l">Nothing is destroyed — the card moves to the <strong>deleted</strong> column with its full history kept, and you can restore it anytime.</div></div>' +
    '<div style="margin-top:12px;"><label class="l" for="delete-reason">Reason (optional — recorded in the audit trail)</label>' +
    '<input type="text" id="delete-reason" placeholder="e.g. duplicate, superseded, out of scope…" style="width:100%;margin-top:6px;" /></div>' +
    '<div style="margin-top:16px;display:flex;gap:10px;justify-content:flex-end;">' +
    '<button class="btn" id="modal-cancel">Cancel</button>' +
    '<button class="btn" id="modal-confirm-delete" style="background:#c2202f;border-color:#c2202f;color:#fff;">Delete card</button></div>');
  document.getElementById('modal-cancel').onclick = closeModal;
  const input = document.getElementById('delete-reason');
  input.focus();
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') document.getElementById('modal-confirm-delete').click(); });
  document.getElementById('modal-confirm-delete').onclick = async (ev) => {
    ev.target.disabled = true; ev.target.textContent = 'Deleting…';
    await fetch('/api/v1/flow/' + id + '/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: input.value.trim() || null, projectId: activeProjectId() }) }).catch(() => {});
    closeModal();
    onDone?.();
  };
}

function showInfoModal(title, html) {
  openModal(
    '<div style="display:flex;gap:12px;align-items:flex-start;">' +
    '<div style="flex:none;width:40px;height:40px;border-radius:12px;background:#2f7d4f14;border:1px solid #2f7d4f55;display:flex;align-items:center;justify-content:center;font-size:18px;">✓</div>' +
    '<div style="min-width:0;"><div class="n" style="font-size:16px;">' + esc(title) + '</div></div></div>' +
    '<div class="card" style="margin-top:12px;background:var(--bg);"><div class="l" style="color:var(--text);">' + html + '</div></div>' +
    '<div style="margin-top:16px;display:flex;justify-content:flex-end;"><button class="btn primary" id="modal-info-ok">OK</button></div>');
  document.getElementById('modal-info-ok').onclick = closeModal;
}

// ---------- outcomes ----------
async function loadOutcomes() {
  const pid = activeProjectId();
  if (!pid) {
    document.getElementById('dora-cards').innerHTML = emptyCard('Select or create a project to see its outcomes.');
    document.getElementById('outcomes-report').innerHTML = '';
    loadNotifications();
    return;
  }
  const d = await fetch('/api/v1/outcomes?projectId=' + encodeURIComponent(pid)).then(r => r.json()).catch(() => null);
  if (!d || !d.dora) { document.getElementById('dora-cards').innerHTML = emptyCard('Outcomes unavailable.'); return; }
  const m = d.dora;
  const fmt = (v, unit) => v == null ? '<span class="badge warn">insufficient history</span>' : '<strong style="font-size:22px;">' + esc(v) + '</strong> <span class="l">' + unit + '</span>';
  const card = (title, value, note) => '<div class="card"><div class="n" style="font-size:13.5px;">' + title + '</div><div style="margin-top:8px;">' + value + '</div><div class="l" style="margin-top:6px;font-size:12px;">' + note + '</div></div>';
  document.getElementById('dora-cards').innerHTML =
    card('Delivery frequency', fmt(m.deploymentFrequency, 'completions / day'), m.completedInWindow + ' items completed in the last ' + m.windowDays + ' days. Completing work is the delivery event on this platform.') +
    card('Lead time', fmt(m.leadTimeHours.mean, 'hours (mean)'), (m.leadTimeHours.samples ?? 0) + ' completed items measured, created → first done.') +
    card('Change fail rate', fmt(m.changeFailRate, '%'), (m.changeFailSamples ?? 0) + ' completed items checked for reopen/failure after done.') +
    card('Time to recover', fmt(m.mttrHours.mean, 'hours (mean)'), m.mttrHours.samples ? m.mttrHours.samples + ' recovered failure(s) measured.' : esc(m.mttrHours.reason ?? 'no data'));
  const rep = d.report;
  document.getElementById('outcomes-report').innerHTML = rep.doneItems.length
    ? '<table class="cmp"><thead><tr><th>Work item</th><th>Kind</th><th>Priority</th><th>Completed</th></tr></thead><tbody>' +
      rep.doneItems.map((w) => '<tr><td>' + esc(w.title) + '</td><td>' + esc(w.kind) + '</td><td>' + esc(w.priority) + '</td><td>' + esc(String(w.done_at).slice(0, 16)) + '</td></tr>').join('') + '</tbody></table>'
    : emptyCard('No work items completed in the window yet — the first real completion appears here automatically.');
  loadNotifications();
}
async function loadNotifications() {
  const pid = activeProjectId();
  const d = pid
    ? await fetch('/api/v1/notifications?projectId=' + encodeURIComponent(pid)).then(r => r.json()).catch(() => ({ notifications: [], unread: 0 }))
    : { notifications: [], unread: 0 };
  document.getElementById('notif-count').innerHTML = '<strong>' + d.unread + '</strong> unread · ' + d.notifications.length + ' total';
  document.getElementById('notif-list').innerHTML = d.notifications.length ? d.notifications.map((n) =>
    '<div class="card" style="padding:10px 14px;background:var(--bg);' + (n.read_at ? 'opacity:.65;' : '') + '">' +
    '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">' +
    '<div class="n" style="font-size:13.5px;"><span class="badge ' + (n.severity === 'critical' ? 'err' : n.severity === 'warning' ? 'warn' : 'info') + '">' + esc(n.severity) + '</span> ' + esc(n.title) + '</div>' +
    (n.read_at ? '' : '<button class="btn" data-notif-read="' + esc(n.id) + '" style="padding:4px 10px;font-size:12px;">Mark read</button>') + '</div>' +
    (n.body ? '<div class="l" style="margin-top:4px;">' + esc(n.body) + '</div>' : '') +
    '<div class="l" style="margin-top:4px;font-size:11.5px;">' + esc(n.type) + ' · ' + esc(String(n.created_at).slice(0, 16)) + '</div></div>').join('')
    : '<div class="l">No notifications yet — platform events (benchmarks, budgets, approvals) appear here in-app. Nothing is ever emailed or pushed without your consent.</div>';
}
document.getElementById('notif-read-all').addEventListener('click', async () => {
  await fetch('/api/v1/notifications/read-all', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: activeProjectId() }) });
  loadNotifications();
});
document.getElementById('tab-outcomes').addEventListener('click', async (e) => {
  const id = e.target.dataset?.notifRead;
  if (!id) return;
  await fetch('/api/v1/notifications/' + id + '/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: activeProjectId() }) });
  loadNotifications();
});

// ---------- cost ----------
async function loadCost() {
  const d = await fetch('/api/v1/cost').then(r => r.json()).catch(() => null);
  if (!d) { document.getElementById('cost-policy').innerHTML = emptyCard('Cost data unavailable.'); return; }
  const pc = (t, v, ok) => '<div class="card"><div class="n" style="font-size:13.5px;">' + t + '</div><div class="l" style="margin-top:6px;color:var(--text);">' + v + '</div>' +
    (ok == null ? '' : '<span class="badge ' + (ok ? 'ok' : 'warn') + '" style="margin-top:8px;">' + (ok ? 'within policy' : 'attention') + '</span>') + '</div>';
  document.getElementById('cost-policy').innerHTML =
    pc('Platform rule', esc(d.policy.rule), true) +
    pc('Local inference', esc(d.policy.localInference), true) +
    pc('Commercial providers', esc(d.policy.subscriptions), true) +
    pc('Paid APIs', esc(d.policy.paidApis), true) +
    pc('AWS Cost Explorer', esc(d.policy.costExplorer), null);
  const aws = d.aws;
  document.getElementById('cost-aws').innerHTML = '<div class="card" style="background:var(--bg);"><div class="l" style="color:var(--text);">Account ' + esc(aws.accountId) + ' is shared: ' + esc(aws.sharedAccount) + '. Vanthor has deployed <strong>zero</strong> resources — any spend shown belongs to the other workload on this account; the alarm exists to catch exactly that.</div></div>' +
    (aws.budgets && aws.budgets.length
    ? aws.budgets.map((b) => '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;align-items:center;"><div class="n" style="font-size:15px;">' + esc(b.name) + '</div>' +
      '<span class="badge ' + (parseFloat(b.actual?.amount ?? 0) <= parseFloat(b.limit?.amount ?? 0) ? 'ok' : 'err') + '">live</span></div>' +
      '<div class="l" style="margin-top:8px;">limit <strong>' + esc(b.limit?.amount ?? '?') + ' ' + esc(b.limit?.unit ?? '') + '</strong> · actual <strong>' + esc(b.actual?.amount ?? '0') + ' ' + esc(b.actual?.unit ?? '') + '</strong> · forecast ' + esc(b.forecast?.amount ?? 'n/a') + '</div>' +
      '<div class="l" style="margin-top:4px;font-size:12px;">type ' + esc(b.type) + ' · ' + esc(b.timeUnit) + ' · account ' + esc(aws.accountId) + ' (read-only describe-budgets — free)</div></div>').join('')
    : '<div class="card"><div class="l">' + (aws.budgetError ? 'Budget query failed: ' + esc(aws.budgetError) : 'No budgets returned by the account.') + ' The alarm <code>shall-control-center-zero-spend</code> was deployed 2026-11-26 — re-check with Refresh.</div></div>');
  document.getElementById('cost-providers').innerHTML = '<table class="cmp"><thead><tr><th>Provider</th><th>Status</th><th>Spend class</th></tr></thead><tbody>' +
    d.providers.map((p) => '<tr><td>' + esc(p.kind) + '</td><td>' + esc(p.auth_status ?? 'unknown') + '</td><td>' + (p.kind === 'ollama-local' ? 'free — local' : 'existing subscription — $0 incremental') + '</td></tr>').join('') + '</tbody></table>' +
    '<div class="l" style="margin-top:10px;font-size:12px;color:var(--muted);">Generated ' + esc(d.generatedAt.slice(0, 19).replace('T', ' ')) + ' · connections on record: ' + d.aws.connections.length + '</div>';
  const inv = await fetch('/api/v1/cloud/inventory').then(r => r.json()).catch(() => null);
  const invEl = document.getElementById('cost-aws');
  if (inv && inv.resources) {
    invEl.innerHTML += '<div class="card"><div class="n" style="font-size:14px;">AWS inventory — live read-only (' + inv.count + ' resources)</div>' +
      '<div class="l" style="margin-top:4px;font-size:12px;">' + esc(inv.gate) + '</div>' +
      '<table class="cmp" style="margin-top:8px;"><thead><tr><th>Type</th><th>ID</th><th>State</th><th>Detail</th></tr></thead><tbody>' +
      inv.resources.map((r) => '<tr><td>' + esc(r.type) + '</td><td><code>' + esc(r.id) + '</code></td><td>' + esc(r.state ?? '') + '</td><td>' + esc(Object.entries(r.raw ?? {}).map(([k, v]) => k + '=' + v).join(' · ')) + '</td></tr>').join('') +
      '</tbody></table><div class="l" style="margin-top:6px;font-size:11.5px;">fetched ' + esc(inv.fetchedAt.slice(0, 19).replace('T', ' ')) + ' — none of these belong to Vanthor</div></div>';
  }
}

// ---------- models ----------
async function loadModels() {
  fetch('/api/v1/models').then(r => r.json()).then(({ models }) => {
    const el = document.getElementById('models');
    const installed = models.filter((m) => m.source === 'ollama' || m.lifecycle !== 'discovered');
    if (!installed.length) { el.innerHTML = '<div class="card"><div class="l">No models in the catalog yet — use discovery below.</div></div>'; return; }
    el.innerHTML = installed.slice(0, 12).map(m => {
      const inst = (m.installations || []).map(i => i.engine + ' on ' + i.device_id).join(', ');
      const meta = [m.source, m.quantization, m.context_window ? (m.context_window / 1024) + 'k ctx' : null].filter(Boolean).join(' · ');
      const score = m.latestScore && m.latestScore.displayTotal != null ? 'score ' + m.latestScore.displayTotal.toFixed(1) : 'not yet benchmarked';
      return '<div class="card"><div class="n" style="font-size:17px;">' + esc(m.identifier) + '</div>' +
        '<div class="l">' + esc(meta) + '</div>' +
        '<div class="l" style="margin-top:6px;">lifecycle <strong>' + esc(m.lifecycle) + '</strong> · ' + esc(score) + (inst ? '<br>' + esc(inst) : '') + '</div></div>';
    }).join('');
  }).catch(() => { document.getElementById('models').innerHTML = '<div class="card"><div class="l">Model catalog unavailable.</div></div>'; });
}
document.getElementById('discover-toggle').addEventListener('click', () => {
  const p = document.getElementById('discover-panel');
  p.style.display = p.style.display === 'none' ? 'block' : 'none';
  if (p.style.display === 'block') { document.getElementById('discover-q').focus(); loadInstalledStrip(); loadMarketplace(); }
});
let lastMarketplace = {};
async function loadMarketplace() {
  const el = document.getElementById('marketplace');
  if (!el) return;
  const [cat, inst] = await Promise.all([
    fetch('/api/v1/models').then(r => r.json()).catch(() => ({ models: [] })),
    fetch('/api/v1/models/installed-local').then(r => r.json()).catch(() => ({ installed: [] })),
  ]);
  const installedList = inst.installed ?? [];
  const models = (cat.models ?? []).map((m) => ({ ...m, installed: installedMatch(m.identifier, installedList) }));
  lastMarketplace = Object.fromEntries(models.map((m) => [m.id, m]));
  const scored = models.filter((m) => m.latestScore?.displayTotal != null);
  const installedUnscored = models.filter((m) => m.latestScore?.displayTotal == null && m.installed);
  const discovered = models.filter((m) => m.latestScore?.displayTotal == null && !m.installed).slice(0, 9);
  const card = (m) => {
    const ls = m.latestScore;
    const scoreBadge = ls?.displayTotal != null
      ? '<span class="badge ok">' + esc(ls.level ?? 'verified') + ' benchmark ' + ls.displayTotal.toFixed(1) + '/100</span>' +
        (ls.coverage != null && ls.coverage < 100 ? '<span class="badge info" style="margin-left:4px;">coverage ' + Math.round(ls.coverage) + '%</span>' : '')
      : '<span class="badge info">not yet benchmarked</span>';
    const cats = ls?.categories
      ? Object.entries(ls.categories).filter(([, v]) => v?.status === 'scored' && v?.value != null).slice(0, 4).map(([k, v]) =>
          '<span class="badge" style="margin-right:4px;">' + esc(k.replaceAll('_', ' ')) + ' ' + esc(String(v.value)) + '</span>').join('')
      : '';
    return '<div class="card"><div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap;">' +
      '<div class="n" style="font-size:14px;word-break:break-all;">' + esc(m.identifier) + '</div>' + scoreBadge + '</div>' +
      '<div class="l" style="margin-top:3px;">' + esc([m.source, m.quantization, m.context_window ? Math.round(m.context_window / 1024) + 'k ctx' : null, m.lifecycle].filter(Boolean).join(' · ')) + '</div>' +
      (cats ? '<div style="margin-top:6px;">' + cats + '</div>' : '') +
      '<div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
      (m.installed
        ? '<span class="badge ok">✓ installed on this Mac' + (m.installed.size ? ' · ' + esc(m.installed.size) : '') + '</span>'
        : '<button class="btn primary" data-madd="' + esc(m.id) + '" style="padding:6px 12px;font-size:12.5px;">Add to Vanthor</button>') +
      '</div></div>';
  };
  el.innerHTML = '<h4 style="margin:16px 0 2px;font-size:14px;">Model marketplace — your catalog</h4>' +
    '<div class="sub" style="margin:0;">Verified benchmark scores only where a real benchmark run exists; everything else is honestly labeled.</div>' +
    '<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr));margin-top:10px;">' +
    (models.length ? [...scored, ...installedUnscored, ...discovered].map(card).join('')
      : '<div class="card"><div class="l">Catalog empty — search below to discover models.</div></div>') + '</div>';
}
document.getElementById('marketplace').addEventListener('click', (e) => {
  const b = e.target.closest('[data-madd]');
  if (!b) return;
  const m = lastMarketplace[b.dataset.madd];
  if (!m) return;
  confirmInstall({
    identifier: m.identifier, license: m.license ?? 'unknown',
    bestFor: bestFor({ identifier: m.identifier, paramsBillions: m.params_total ? m.params_total / 1e9 : null, hardwareFit: 'suitable' }),
    hardwareFit: 'requires_benchmarking', hardwareReason: 'fit is confirmed after install and a verified benchmark run',
    gatesPassed: null, gatesTotal: null, blockedBy: [], estimatedWeightsGiB: null,
  });
});
async function loadInstalledStrip() {
  const d = await fetch('/api/v1/models/installed-local').then(r => r.json()).catch(() => null);
  const el = document.getElementById('installed-strip');
  if (!el) return;
  el.innerHTML = d && d.installed.length
    ? '<div class="card"><div class="n" style="font-size:13.5px;">Installed on this Mac · ' + d.installed.length + '</div>' +
      '<div class="l" style="margin-top:4px;">' + d.installed.map((m) => '<code>' + esc(m.name) + '</code>' + (m.size ? ' ' + esc(m.size) : '')).join(' · ') + '</div></div>'
    : '';
}
document.querySelectorAll('[data-pick]').forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  document.getElementById('discover-q').value = a.dataset.pick;
  document.getElementById('discover-go').click();
}));
const FIT_SCORE = { excellent_fit: 40, suitable: 34, suitable_with_optimized_quantization: 28, suitable_with_reduced_concurrency: 18, heavyweight_exclusive_execution: 8, requires_benchmarking: 5 };
const fitBadge = (f) => {
  const good = ['excellent_fit','suitable','suitable_with_optimized_quantization'].includes(f);
  const mid = ['suitable_with_reduced_concurrency','heavyweight_exclusive_execution'].includes(f);
  return '<span class="badge ' + (good ? 'ok' : mid ? 'warn' : 'err') + '">' + esc(f.replaceAll('_',' ')) + '</span>';
};
const bestFor = (m) => {
  const id = m.identifier.toLowerCase();
  const tags = [];
  if (/coder|code|codestral|starcoder|deepseek-coder/.test(id)) tags.push('Coding & code review');
  if (/r1|reason|think|qwq/.test(id)) tags.push('Deep reasoning & planning');
  if (/vl|vision|pixtral/.test(id)) tags.push('Vision & screenshots');
  if (/embed|bge|e5/.test(id)) tags.push('Embeddings & search');
  if (!tags.length && /instruct|chat|it\b/.test(id)) tags.push('General chat & writing');
  if (m.paramsBillions && m.paramsBillions <= 8) tags.push('Fast everyday use');
  if (m.paramsBillions && m.paramsBillions >= 30 && ['excellent_fit','suitable'].includes(m.hardwareFit)) tags.push('Heavy local workhorse');
  return tags.length ? tags.join(' · ') : 'General purpose';
};
document.getElementById('discover-go').addEventListener('click', async () => {
  const q = document.getElementById('discover-q').value.trim();
  if (!q) return;
  const st = document.getElementById('discover-status');
  const out = document.getElementById('discover-results');
  st.textContent = 'Searching HuggingFace and ranking against this machine…';
  out.innerHTML = '';
  const [res, installedData] = await Promise.all([
    fetch('/api/v1/models/discover', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) }),
    fetch('/api/v1/models/installed-local').then(r => r.json()).catch(() => ({ installed: [] })),
  ]);
  const body = await res.json();
  if (!res.ok) { st.textContent = 'Search failed: ' + (body.error ?? res.status); return; }
  const installedList = installedData.installed ?? [];
  const ranked = body.comparison.map((m) => {
    const gateScore = (m.gatesPassed / m.gatesTotal) * 60;
    const fitScore = FIT_SCORE[m.hardwareFit] ?? 5;
    return { ...m, rankScore: Math.round(gateScore + fitScore), bestFor: bestFor(m), installed: installedMatch(m.identifier, installedList) };
  }).sort((a, b) => b.rankScore - a.rankScore);
  lastRanked = ranked;
  st.textContent = ranked.length + ' candidates · ranked by eligibility gates (60%) + hardware fit on your ' + body.deviceGiB + ' GiB Mac (40%) · ' + body.ingested.inserted + ' new ingested into the catalog';
  const top = ranked.find((m) => ['excellent_fit','suitable','suitable_with_optimized_quantization'].includes(m.hardwareFit) && !m.blockedBy.length);
  const rankCircle = (i, score) =>
    '<div style="flex:none;width:44px;height:44px;border-radius:12px;background:var(--bg);border:1px solid var(--border);display:flex;flex-direction:column;align-items:center;justify-content:center;">' +
    '<div style="font-size:15px;font-weight:800;color:var(--text);">#' + (i + 1) + '</div><div style="font-size:9.5px;color:var(--muted);">' + score + '/100</div></div>';
  const gatesBar = (m) => {
    const pct = Math.round((m.gatesPassed / m.gatesTotal) * 100);
    return '<div style="display:flex;align-items:center;gap:8px;"><div style="flex:1;height:6px;border-radius:4px;background:var(--bg);border:1px solid var(--border);overflow:hidden;">' +
      '<div style="width:' + pct + '%;height:100%;background:' + (pct === 100 ? '#0a9d4b' : pct >= 70 ? 'var(--accent)' : '#c26a00') + ';"></div></div>' +
      '<span style="font-size:11px;color:var(--muted);white-space:nowrap;">gates ' + m.gatesPassed + '/' + m.gatesTotal + '</span></div>';
  };
  const installCell = (m) => m.installed
    ? '<span class="badge ok">✓ installed on this Mac' + (m.installed.size ? ' · ' + esc(m.installed.size) : '') + '</span>'
    : '<button class="btn primary" data-install="' + esc(m.identifier) + '">Add to Vanthor</button>';
  out.innerHTML =
    (top ? '<div class="card" style="border-color:var(--accent);"><div class="n" style="font-size:15px;">🏆 Best overall for this machine: <a href="' + top.officialUrl + '" target="_blank" rel="noopener">' + esc(top.identifier) + '</a></div>' +
      '<div class="l" style="margin-top:4px;">' + esc(top.bestFor) + ' · passes all ' + top.gatesTotal + ' gates · ' + esc(top.hardwareFit.replaceAll('_',' ')) +
      (top.paramsBillions ? ' · ' + top.paramsBillions + 'B params (~' + top.estimatedWeightsGiB + ' GiB q4, est.)' : '') + '</div></div>' : '') +
    ranked.map((m, i) =>
      '<div class="card"><div style="display:flex;gap:14px;align-items:flex-start;">' + rankCircle(i, m.rankScore) +
      '<div style="flex:1;min-width:0;">' +
      '<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;flex-wrap:wrap;">' +
      '<div class="n" style="font-size:15px;word-break:break-all;"><a href="' + m.officialUrl + '" target="_blank" rel="noopener">' + esc(m.identifier) + '</a></div>' +
      fitBadge(m.hardwareFit) + '</div>' +
      '<div class="l" style="margin-top:3px;">' + esc(m.publisher ?? '') + ' · license ' + esc(m.license) +
      (m.paramsBillions ? ' · ' + m.paramsBillions + 'B params · ~' + m.estimatedWeightsGiB + ' GiB q4 (est.)' : ' · size unknown') + '</div>' +
      '<div class="l" style="margin-top:6px;"><strong style="color:var(--text);">Best for:</strong> ' + esc(m.bestFor) + '</div>' +
      '<div style="margin-top:8px;">' + gatesBar(m) + '</div>' +
      (m.blockedBy.length ? '<div class="l" style="margin-top:4px;">blocked: ' + esc(m.blockedBy.join(', ')) + '</div>' : '') +
      '<div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' + installCell(m) +
      '<span class="l" style="font-size:11.5px;">' + esc(m.hardwareReason) + '</span></div>' +
      '</div></div></div>').join('');
});
const normName = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function installedMatch(identifier, installed) {
  const repo = normName(identifier.split('/').pop());
  return installed.find((m) => {
    const base = normName(m.name.split(':')[0]);
    const tag = normName(m.name.split(':')[1] ?? 'latest');
    return repo.includes(base) && (tag === 'latest' || repo.includes(tag));
  }) ?? null;
}
let lastRanked = [];
document.getElementById('discover-results').addEventListener('click', (e) => {
  const b = e.target.closest('[data-install]');
  if (!b) return;
  const m = lastRanked.find((x) => x.identifier === b.dataset.install);
  if (m) confirmInstall(m);
});
function openModal(html) {
  const overlay = document.getElementById('modal-overlay');
  const box = document.getElementById('modal-box');
  const app = document.getElementById('app');
  if (overlay.style.display !== 'flex') modalReturnFocus = document.activeElement;
  box.innerHTML = html;
  overlay.style.display = 'flex';
  const title = box.querySelector('.n, h3, h4');
  if (title) {
    title.id = title.id || 'modal-title';
    box.setAttribute('aria-labelledby', 'modal-title');
    box.removeAttribute('aria-label');
  }
  if (app) { app.inert = true; app.setAttribute('aria-hidden', 'true'); }
  box.focus({ preventScroll: true });
}
function closeModal() {
  const overlay = document.getElementById('modal-overlay');
  const app = document.getElementById('app');
  overlay.style.display = 'none';
  if (app) { app.inert = false; app.removeAttribute('aria-hidden'); }
  if (modalReturnFocus && typeof modalReturnFocus.focus === 'function') {
    try { modalReturnFocus.focus({ preventScroll: true }); } catch { /* element gone */ }
  }
  modalReturnFocus = null;
}
let modalReturnFocus = null;
document.getElementById('modal-overlay').addEventListener('click', (e) => { if (e.target.id === 'modal-overlay') closeModal(); });
document.addEventListener('keydown', (e) => {
  const overlay = document.getElementById('modal-overlay');
  if (overlay.style.display !== 'flex') return;
  if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
  if (e.key !== 'Tab') return;
  const box = document.getElementById('modal-box');
  const focusable = [...box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.getAttribute('aria-hidden') !== 'true' && el.getClientRects().length > 0);
  if (!focusable.length) { e.preventDefault(); box.focus(); return; }
  const first = focusable[0], last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || active === box || !box.contains(active))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (active === last || !box.contains(active))) { e.preventDefault(); first.focus(); }
});
function confirmInstall(m) {
  openModal(
    '<div class="n" style="font-size:17px;">Install this model on your Mac?</div>' +
    '<div class="l" style="margin-top:6px;word-break:break-all;">' + esc(m.identifier) + ' · license ' + esc(m.license) + '</div>' +
    '<div style="margin-top:12px;display:grid;gap:7px;font-size:13px;">' +
    '<div><strong>Best for:</strong> ' + esc(m.bestFor) + '</div>' +
    '<div style="display:flex;gap:8px;align-items:center;"><strong>Fit:</strong> ' + fitBadge(m.hardwareFit) + '<span style="color:var(--muted);">' + esc(m.hardwareReason) + '</span></div>' +
    (m.gatesPassed == null
      ? '<div><strong>Eligibility gates:</strong> re-evaluated during install</div>'
      : '<div><strong>Eligibility gates:</strong> ' + m.gatesPassed + '/' + m.gatesTotal + (m.blockedBy.length ? ' · blocked: ' + esc(m.blockedBy.join(', ')) : ' · all pass') + '</div>') +
    '<div><strong>Download size:</strong> ' + (m.estimatedWeightsGiB ? 'about ' + m.estimatedWeightsGiB + ' GiB (q4 estimate)' : 'unknown until the pull starts') + '</div></div>' +
    '<div class="card" style="margin-top:12px;background:var(--bg);"><div class="l">Vanthor will do this for you:</div>' +
    '<code style="display:block;margin-top:6px;">ollama pull hf.co/' + esc(m.identifier) + '</code>' +
    '<div class="l" style="margin-top:6px;">It runs on this machine with live progress shown here. No cloud spend, nothing leaves your Mac. You can keep working while it downloads.</div></div>' +
    '<div style="margin-top:16px;display:flex;gap:10px;justify-content:flex-end;">' +
    '<button class="btn" id="modal-cancel">Cancel</button>' +
    '<button class="btn primary" id="modal-confirm-install">Confirm and install</button></div>');
  document.getElementById('modal-cancel').onclick = closeModal;
  document.getElementById('modal-confirm-install').onclick = () => startInstall(m);
}
async function startInstall(m) {
  const res = await fetch('/api/v1/models/install', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: m.identifier }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    openModal('<div class="n" style="font-size:16px;">Install not started</div><div class="l" style="margin-top:8px;">' + esc(body.error ?? res.status) + '</div>' +
      '<div style="margin-top:14px;text-align:right;"><button class="btn primary" id="modal-cancel">Close</button></div>');
    document.getElementById('modal-cancel').onclick = closeModal;
    return;
  }
  const jobId = body.jobId;
  const tick = async () => {
    const j = await fetch('/api/v1/models/install/' + jobId).then(r => r.json()).catch(() => null);
    if (!j) return;
    renderInstallProgress(m, j);
    if (j.status === 'running') setTimeout(tick, 2000);
    if (j.status === 'done') {
      loadInstalledStrip();
      const btn = document.querySelector('[data-install="' + m.identifier + '"]');
      if (btn) btn.outerHTML = '<span class="badge ok">✓ installed on this Mac</span>';
      loadModels();
      loadMarketplace();
    }
  };
  tick();
}
function renderInstallProgress(m, j) {
  const pct = j.percent ?? 0;
  openModal(
    '<div class="n" style="font-size:16px;">' + (j.status === 'done' ? 'Installed and ready' : j.status === 'failed' ? 'Install failed' : 'Installing… ' + pct + '%') + '</div>' +
    '<div class="l" style="margin-top:6px;word-break:break-all;">' + esc(m.identifier) + ' · <code>' + esc(j.command) + '</code></div>' +
    (j.status === 'running'
      ? '<div style="margin-top:14px;height:14px;border-radius:8px;background:var(--bg);border:1px solid var(--border);overflow:hidden;">' +
        '<div style="width:' + pct + '%;height:100%;background:var(--accent);transition:width .4s;"></div></div>' +
        '<div class="l" style="margin-top:8px;">Runs on this machine — you can close this and keep working.</div>'
      : '') +
    (j.tail ? '<div class="l" style="margin-top:10px;font-size:11px;word-break:break-all;">' + esc(j.tail.slice(-180)) + '</div>' : '') +
    (j.status !== 'running' ? '<div style="margin-top:16px;text-align:right;"><button class="btn primary" id="modal-cancel">Close</button></div>' : ''));
  const c = document.getElementById('modal-cancel');
  if (c) c.onclick = closeModal;
}
document.getElementById('discover-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('discover-go').click(); });

// ---------- fleet ----------
async function loadFleet() {
  const { agents } = await fetch('/api/v1/agents').then(r => r.json()).catch(() => ({ agents: [] }));
  document.getElementById('agents').innerHTML = agents.length
    ? agents.map((a) => '<div class="card int-card"><div class="title-row"><div class="n">' + esc(a.name) + '</div><span class="badge info">' + esc(a.role) + '</span></div>' +
        '<div class="l" style="font-size:12.5px;color:var(--muted);">' + esc(a.responsibilities ?? '') + '</div></div>').join('')
    : '<div class="card"><div class="l">No agents yet — bootstrap the standard org.</div></div>';
  const { devices } = await fetch('/api/v1/devices').then(r => r.json()).catch(() => ({ devices: [] }));
  document.getElementById('devices').innerHTML = devices.length
    ? devices.map((d) => '<div class="card int-card"><div class="title-row"><div class="n">' + esc(d.name) + '</div>' +
        '<span class="badge ' + (d.state === 'online' ? 'ok' : 'warn') + '">' + esc(d.state) + '</span></div>' +
        '<div class="l" style="font-size:12.5px;color:var(--muted);">' + esc([d.os, d.arch, d.agent_version].filter(Boolean).join(' · ')) + '</div>' +
        '<button class="btn refresh" data-revoke="' + esc(d.id) + '">Revoke</button></div>').join('')
    : '<div class="card"><div class="l">No devices enrolled — create a pairing code and run the device agent.</div></div>';
}
document.getElementById('agents-bootstrap').addEventListener('click', async () => {
  await fetch('/api/v1/agents/bootstrap', { method: 'POST' }).catch(() => {});
  loadFleet();
});
document.getElementById('agents-reload').addEventListener('click', loadFleet);
document.getElementById('device-pair').addEventListener('click', async () => {
  const r = await fetch('/api/v1/devices/pairing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(r => r.json());
  document.getElementById('pair-out').innerHTML = 'code <code style="font-size:15px;font-weight:700;">' + esc(r.code) + '</code> — run: <code>node scripts/shall-device-agent.mjs ' + esc(r.code) + '</code>';
});
document.getElementById('devices').addEventListener('click', async (e) => {
  const id = e.target.dataset?.revoke;
  if (!id || !confirm('Revoke this device?')) return;
  await fetch('/api/v1/devices/' + id + '/revoke', { method: 'POST' });
  loadFleet();
});

// ---------- integrations ----------
const llmBadge = (p) => p.status === 'connected'
  ? '<span class="badge ok">● ' + esc(p.connectedLabel ?? 'Connected') + '</span>'
  : p.status === 'not_installed'
    ? '<span class="badge warn">Not installed</span>'
    : '<span class="badge warn">Action required</span>';
let adapterMap = {};
const ADAPTER_BADGE = {
  ready: '<span class="badge ok">§40 ready</span>',
  handoff: '<span class="badge warn">queued handoff</span>',
  unauthenticated: '<span class="badge warn">login needed</span>',
  unregistered: '<span class="badge warn">not registered</span>',
};
function renderLlm(p) {
  const a = adapterMap[p.kind];
  const caps = a ? ['unattendedExec', 'interactive', 'codeExecution', 'modelSelection', 'streaming']
    .filter((k) => a.capabilities[k]).map((k) => k.replace(/([A-Z])/g, ' $1').toLowerCase()).join(' · ') : '';
  return '<div class="card int-card"><div class="title-row"><div><div class="n">' + esc(p.name) + '</div>' +
    '<div class="vendor">' + esc(p.vendor) + '</div></div>' + llmBadge(p) + '</div>' +
    '<div class="l" style="color:var(--muted);font-size:13px;">' + esc(p.blurb) + '</div>' +
    (a ? '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">' + (ADAPTER_BADGE[a.live.status] ?? '') +
      '<span class="badge info">' + esc(a.costClass) + '</span>' +
      (caps ? '<span class="l" style="font-size:12px;color:var(--muted);">' + esc(caps) + '</span>' : '') + '</div>' +
      '<details class="steps"><summary>Compliance contract (§40)</summary><div class="l" style="font-size:12.5px;margin-top:6px;">' +
      'Rate limits: ' + esc(a.compliance.rateLimitRespect) + '<br>' +
      'Unattended execution: <strong>' + esc(a.compliance.unattended) + '</strong><br>' +
      esc(a.compliance.tosNotes) +
      (a.live.reasons?.length ? '<br><em>' + esc(a.live.reasons.join(' ')) + '</em>' : '') + '</div></details>' : '') +
    (p.connected
      ? '<div class="l" style="font-size:12.5px;">Unattended execution: <strong>' + (p.unattendedEligible ? 'eligible' : 'not verified') + '</strong></div>'
      : '<details class="steps"><summary>Manual steps (or use the Connect button)</summary><ol>' + p.loginSteps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></details>') +
    (p.note ? '<div class="l" style="font-size:12px;color:var(--muted);margin-top:8px;">' + esc(p.note) + '</div>' : '') +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">' +
    (p.connected ? '' : '<button class="btn primary refresh" data-connect="' + esc(p.kind) + '">Connect — sign in via browser</button>') +
    '<button class="btn refresh" data-kind="' + esc(p.kind) + '">Refresh status</button></div>' +
    '<div class="connect-panel" id="connect-' + esc(p.kind) + '" style="margin-top:10px;"></div></div>';
}
// ---------- AI agent discovery + checkbox onboarding ----------
let discoveredAgents = [];
let activeHandoff = null;
const AGENT_STATUS_CLASS = { available: 'ok', healthy: 'ok', running: 'ok', handoff_ready: 'ok', needs_auth: 'warn', installed_not_running: 'warn', installed: 'warn', unavailable: 'info' };
const AGENT_COMPAT_LABEL = { compatible: 'Compatible', handoff_only: 'Handoff only', incompatible: 'Incompatible', not_installed: 'Not installed' };

function renderAgentCard(a) {
  const displayPath = (p) => String(p).replace(/^\\/Users\\/[^/]+/, '~').replace(/^\\/home\\/[^/]+/, '~');
  const badgeClass = a.enabled ? 'ok' : a.selected ? 'info' : AGENT_STATUS_CLASS[a.healthStatus] ?? 'info';
  const badgeText = a.enabled ? 'Enabled' : a.selected ? 'Selected · not enabled' : AGENT_COMPAT_LABEL[a.compatibility] ?? a.compatibility;
  const models = a.availableModels?.length ? a.availableModels.join(', ') : 'none reported';
  const check = '<input type="checkbox" data-agent-key="' + esc(a.key) + '"' + (a.selected ? ' checked' : '') + (a.installed ? '' : ' disabled') + ' aria-label="Select ' + esc(a.name) + '" style="margin-top:4px;">';
  return '<div class="card int-card" data-agent-card="' + esc(a.key) + '">' +
    '<div style="display:flex;gap:10px;align-items:flex-start;">' + check +
    '<div style="flex:1;min-width:0;">' +
    '<div class="title-row"><div class="n">' + esc(a.icon ?? '') + ' · ' + esc(a.name) + '</div>' +
    '<span class="badge ' + badgeClass + '">' + esc(badgeText) + '</span></div>' +
    '<div class="l" style="font-size:12.5px;">' + esc(a.vendor) + ' · ' + esc(a.version ?? 'version unknown') + ' · ' + esc(a.category) + '</div>' +
    '<div class="l" style="font-size:12.5px;">Installed: ' + (a.installed ? 'yes' : 'no') + ' · Runtime: ' + esc(a.runtimeStatus) + ' · Auth: ' + esc(a.authStatus) + '</div>' +
    '<div class="l" style="font-size:12.5px;">Health: ' + esc(a.healthStatus) + ' · Compatibility: ' + esc(a.compatibility) + ' · Cost: ' + esc(a.costCategory) + '</div>' +
    '<div class="l" style="font-size:12.5px;">Local/remote: ' + esc(a.localOrRemote) + ' · Models: ' + esc(models) + '</div>' +
    '<div class="l" style="font-size:12.5px;">Modes: ' + esc((a.executionModes ?? []).join(', ')) + ' · Capabilities: ' + esc((a.capabilities ?? []).join(', ')) + '</div>' +
    '<div class="l" style="font-size:11.5px;">' + esc(a.requiredConfig ?? 'No extra configuration reported.') + '</div>' +
    '<div class="l" style="font-size:11.5px;">Last verified: ' + esc(a.lastVerifiedAt ?? '—') + (a.installPath ? ' · Path: ' + esc(displayPath(a.installPath)) : '') + '</div>' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">' +
    (a.installed ? '<button class="btn agent-test" data-agent-test="' + esc(a.key) + '">Test connection</button>' : '') +
    (a.selected && !a.enabled && a.installed ? '<button class="btn agent-enable" data-agent-enable="' + esc(a.key) + '">Enable</button>' : '') +
    (a.enabled ? '<button class="btn agent-disable" data-agent-disable="' + esc(a.key) + '">Disable</button>' : '') +
    (a.installed && (a.executionModes ?? []).includes('handoff') ? '<button class="btn agent-handoff" data-agent-handoff="' + esc(a.key) + '">Create handoff</button>' : '') +
    '</div></div></div></div>';
}
function renderAgentDiscovery() {
  const grid = document.getElementById('agent-discovery-grid');
  if (!grid) return;
  grid.innerHTML = discoveredAgents.length
    ? discoveredAgents.map(renderAgentCard).join('')
    : '<div class="card"><div class="l">No discovery run yet. Press “Discover installed agents”. Nothing is installed, enabled or sent anywhere by simply opening this tab.</div></div>';
}
function setAgentStatus(message) { const el = document.getElementById('agents-onboard-status'); if (el) el.textContent = message; }
async function loadAgentDiscovery() {
  setAgentStatus('Discovering installed agents read-only…');
  try {
    const res = await fetch('/api/v1/agent-integrations/discover');
    const data = await res.json();
    if (!res.ok) { setAgentStatus('Discovery failed: ' + (data.error ?? res.status)); return; }
    discoveredAgents = data.agents ?? [];
    renderAgentDiscovery();
    const installed = discoveredAgents.filter((a) => a.installed).length;
    setAgentStatus('Read-only discovery complete · ' + installed + ' installed · ' + discoveredAgents.filter((a) => a.enabled).length + ' enabled. Tick agents, then Save selected agents.');
  } catch (error) { setAgentStatus('Discovery failed: ' + error.message); }
}
// Saving returns the catalogue in its own order; keep the cards in the order
// the user just saw so the list does not jump around after Save.
function mergeAgentOrder(next) {
  const incoming = next ?? [];
  const byKey = new Map(incoming.map((a) => [a.key, a]));
  const ordered = [];
  for (const prev of discoveredAgents) {
    const updated = byKey.get(prev.key);
    if (updated) { ordered.push({ ...prev, ...updated }); byKey.delete(prev.key); }
  }
  for (const a of incoming) if (byKey.has(a.key)) ordered.push(a);
  return ordered;
}
async function saveSelectedAgents() {
  const selected = [...document.querySelectorAll('#agent-discovery-grid [data-agent-key]:checked')].map((el) => el.dataset.agentKey);
  setAgentStatus('Saving ' + selected.length + ' selected agent(s) and verifying connections…');
  const res = await fetch('/api/v1/agent-integrations/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected }) });
  const data = await res.json();
  if (!res.ok) { setAgentStatus('Save failed: ' + (data.error ?? res.status)); return; }
  discoveredAgents = mergeAgentOrder(data.agents ?? []);
  renderAgentDiscovery();
  setAgentStatus('Saved and verified · ' + data.summary.selected + ' selected · ' + data.summary.enabled + ' enabled. Selections persist across restarts; registration and execution permission are separate.');
}
function renderHandoff() {
  const panel = document.getElementById('agent-handoff-panel');
  if (!panel || !activeHandoff) return;
  const h = activeHandoff;
  const pkg = h.package;
  panel.style.display = 'block';
  panel.innerHTML = '<div class="title-row"><div class="n">Manual handoff → ' + esc(h.agentKey) + ' · ' + esc(h.status) + '</div><span class="badge info">Manual · not automated</span></div>' +
    '<div class="l" style="font-size:12.5px;">Project ' + esc(h.projectId) + ' · handoff ' + esc(h.id) + ' · stored locally. Opening the provider is your action; Vanthor does not claim unattended execution for this agent.</div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">' +
    '<button class="btn primary" id="handoff-open">Open in DeepSeek Harness</button>' +
    '<button class="btn" id="handoff-copy">Copy task package</button>' +
    '<button class="btn" id="handoff-export">Export Markdown</button>' +
    '<button class="btn" id="handoff-cancel">Cancel handoff</button></div>' +
    '<div class="l" style="font-size:12px;color:var(--muted);margin-top:8px;">Structured task package (format ' + esc(pkg.format) + '):</div>' +
    '<pre style="white-space:pre-wrap;background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:12px;font-size:12.5px;max-height:240px;overflow:auto;">' + esc(pkg.task + '\\n\\n' + pkg.instructions.join('\\n')) + '</pre>' +
    '<div class="l" style="font-size:12px;color:var(--muted);">Authorized result import — paste the provider result below. It is stored only against this explicit project.</div>' +
    '<textarea id="handoff-result" rows="4" placeholder="Paste the result you received from the provider…" style="width:100%;margin-top:6px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:9px;padding:9px;font-size:13px;"></textarea>' +
    '<div style="display:flex;gap:8px;align-items:center;margin-top:8px;"><button class="btn" id="handoff-import">' + (h.status === 'imported' ? 'Replace imported result' : 'Import result') + '</button><span id="handoff-status" class="l" style="font-size:12px;"></span></div>' +
    (h.resultText ? '<div class="l" style="font-size:12px;margin-top:8px;white-space:pre-wrap;">Imported result: ' + esc(h.resultText.slice(0, 4000)) + '</div>' : '');
  const statusEl = document.getElementById('handoff-status');
  const projectId = document.querySelector('.proj.active')?.dataset.pid;
  document.getElementById('handoff-copy')?.addEventListener('click', async () => {
    const text = pkg.task + '\\n\\n' + pkg.instructions.join('\\n');
    try { await navigator.clipboard.writeText(text); if (statusEl) statusEl.textContent = 'Task package copied.'; }
    catch { if (statusEl) statusEl.textContent = 'Clipboard unavailable — select the package text above and copy it manually.'; }
  });
  document.getElementById('handoff-export')?.addEventListener('click', async () => {
    const r = await fetch('/api/v1/handoffs/' + encodeURIComponent(h.id) + '/export?projectId=' + encodeURIComponent(projectId));
    const d = await r.json();
    if (!r.ok) { if (statusEl) statusEl.textContent = 'Export failed: ' + (d.error ?? r.status); return; }
    try {
      const blob = new Blob([d.markdown], { type: d.mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = d.filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (statusEl) statusEl.textContent = 'Markdown exported (' + d.bytes + ' bytes, sha256 ' + d.sha256.slice(0, 12) + '…).';
    } catch (error) { if (statusEl) statusEl.textContent = 'Export failed: ' + error.message; }
  });
  document.getElementById('handoff-open')?.addEventListener('click', async () => {
    const r = await fetch('/api/v1/handoffs/' + encodeURIComponent(h.id) + '/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId }) });
    const d = await r.json();
    if (statusEl) statusEl.textContent = d.opened ? 'DeepSeek Harness was opened. Use the copied task package there — automation is not claimed.' : 'Could not open provider: ' + (d.reason ?? r.status);
  });
  document.getElementById('handoff-import')?.addEventListener('click', async () => {
    const resultText = document.getElementById('handoff-result')?.value ?? '';
    if (!resultText.trim()) { if (statusEl) statusEl.textContent = 'Paste the provider result first.'; return; }
    const r = await fetch('/api/v1/handoffs/' + encodeURIComponent(h.id) + '/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, resultText, replace: h.status === 'imported' }) });
    const d = await r.json();
    if (!r.ok) { if (statusEl) statusEl.textContent = 'Import failed: ' + (d.error ?? r.status); return; }
    activeHandoff = d; renderHandoff();
  });
  document.getElementById('handoff-cancel')?.addEventListener('click', async () => {
    if (h.status !== 'ready') return;
    const r = await fetch('/api/v1/handoffs/' + encodeURIComponent(h.id) + '/cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId }) });
    const d = await r.json();
    if (r.ok) { activeHandoff = d; renderHandoff(); } else if (statusEl) statusEl.textContent = d.error ?? 'Cancel failed';
  });
}
async function createAgentHandoff(agentKey) {
  const projectId = document.querySelector('.proj.active')?.dataset.pid ?? null;
  if (!projectId) { setAgentStatus('Select a project in the sidebar first — a handoff is bound to an explicit project.'); return; }
  const promptText = (window.shallPromptEditor?.getText?.() ?? '').trim();
  if (!promptText) { setAgentStatus('Write the task in the Command Center composer first, then press Create handoff.'); return; }
  const res = await fetch('/api/v1/handoffs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, agentKey, promptText }) });
  const data = await res.json();
  if (!res.ok) { setAgentStatus('Handoff failed: ' + (data.error ?? res.status)); return; }
  activeHandoff = data;
  setAgentStatus('Handoff created for explicit project ' + projectId + ' · manual continuation required.');
  renderHandoff();
  document.getElementById('agent-handoff-panel')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
async function refreshAgentFromResponse(res, fallbackKey) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { setAgentStatus('Agent update failed: ' + (data.error ?? res.status)); return; }
  const updated = data.agent ?? data.agents?.find((a) => a.key === fallbackKey);
  if (updated) discoveredAgents = discoveredAgents.map((a) => a.key === updated.key ? { ...a, ...updated } : a);
  renderAgentDiscovery();
}
document.getElementById('agents-discover')?.addEventListener('click', loadAgentDiscovery);
document.getElementById('agents-refresh')?.addEventListener('click', loadAgentDiscovery);
document.getElementById('agents-save')?.addEventListener('click', saveSelectedAgents);
document.getElementById('agent-discovery-grid')?.addEventListener('click', async (e) => {
  const t = e.target.dataset ?? {};
  if (t.agentTest) await refreshAgentFromResponse(await fetch('/api/v1/agent-integrations/' + encodeURIComponent(t.agentTest) + '/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), t.agentTest);
  else if (t.agentEnable) await refreshAgentFromResponse(await fetch('/api/v1/agent-integrations/' + encodeURIComponent(t.agentEnable) + '/enable', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), t.agentEnable);
  else if (t.agentDisable) await refreshAgentFromResponse(await fetch('/api/v1/agent-integrations/' + encodeURIComponent(t.agentDisable) + '/disable', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), t.agentDisable);
  else if (t.agentHandoff) await createAgentHandoff(t.agentHandoff);
});
async function loadIntegrations() {
  try {
    const data = await fetch('/api/v1/integrations').then((r) => r.json());
    const ad = await fetch('/api/v1/integrations/adapters').then((r) => r.json()).catch(() => ({ adapters: [] }));
    adapterMap = Object.fromEntries((ad.adapters ?? []).map((x) => [x.kind, x]));
    document.getElementById('llm-providers').innerHTML = data.llm.map(renderLlm).join('');
    document.getElementById('cloud-providers').innerHTML = data.cloud.providers.map((p) =>
      '<div class="card int-card"><div class="title-row"><div class="n">' + esc(p.name) + '</div>' +
      '<span class="badge ' + (p.status === 'connected_read_only' ? 'ok' : 'info') + '">' +
      (p.status === 'connected_read_only' ? '● Connected (read-only)' : p.status === 'cli_ready_not_connected' ? 'CLI ready' : 'Adapter ready') + '</span></div>' +
      '<div class="l" style="font-size:13px;color:var(--muted);">' + esc(p.detail) + '</div>' +
      '<div class="l" style="font-size:12px;color:var(--muted);">' + esc(p.note) + '</div></div>').join('') +
      '<div class="card int-card"><div class="n" style="font-size:13.5px;">Cost protection</div>' +
      '<div class="l" style="font-size:12.5px;color:var(--muted);">' + esc(data.cloud.policy) + '<br>Budget alarm: <strong>' + esc(data.cloud.budgetAlarm) + '</strong></div></div>';
    const r = data.remote;
    document.getElementById('remote-access').innerHTML =
      '<div class="title-row"><div class="n">Private remote access (Tailscale + relay)</div>' +
      '<span class="badge ' + (r.tailscaleDetected ? 'ok' : 'warn') + '">' + (r.tailscaleDetected ? 'Tailscale detected' : 'Action required') + '</span></div>' +
      '<div class="l" style="font-size:13px;color:var(--muted);">Relay: port ' + r.relay.port + ' · ' + esc(r.relay.bind) + ' · ' + esc(r.relay.auth) + '</div>' +
      '<details class="steps" ' + (r.tailscaleDetected ? '' : 'open') + '><summary>Activation guide</summary><ol>' +
      r.steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></details>' +
      '<div class="l" style="font-size:12px;color:var(--muted);margin-top:8px;">' + esc(r.note) + '</div>';
    const g = data.storage.googleDrive, b = data.storage.backupsRepo;
    document.getElementById('storage').innerHTML =
      '<div class="card int-card"><div class="title-row"><div class="n">Google Drive</div><span class="badge ok">● Connected</span></div>' +
      '<div class="l" style="font-size:13px;color:var(--muted);">' + esc(g.detail) + '</div>' +
      '<div class="l" style="font-size:12.5px;margin-top:6px;">Folder: <a href="' + g.folder.url + '" target="_blank" rel="noopener">' + esc(g.folder.name) + '</a></div>' +
      '<div class="l" style="font-size:12px;color:var(--muted);margin-top:6px;">' + esc(g.note) + '</div></div>' +
      '<div class="card int-card"><div class="title-row"><div class="n">Encrypted backups (off-device)</div><span class="badge ok">● Active</span></div>' +
      '<div class="l" style="font-size:13px;color:var(--muted);">' + esc(b.detail) + '</div>' +
      '<div class="l" style="font-size:12.5px;margin-top:6px;"><a href="' + b.url + '" target="_blank" rel="noopener">mshall/shall-control-center-backups</a> (private)</div></div>';
  } catch {
    document.getElementById('llm-providers').innerHTML = '<div class="card"><div class="l">Integrations status unavailable.</div></div>';
  }
}
document.getElementById('llm-providers').addEventListener('click', async (e) => {
  const kind = e.target.dataset?.kind;
  if (kind) {
    e.target.disabled = true; e.target.textContent = 'Checking…';
    await fetch('/api/v1/integrations/providers/' + kind + '/refresh', { method: 'POST' }).catch(() => {});
    loadIntegrations();
    return;
  }
  const connectKind = e.target.dataset?.connect;
  if (connectKind) startConnect(connectKind);
});

async function startConnect(kind) {
  const panel = document.getElementById('connect-' + kind);
  panel.innerHTML = '<div class="l" style="font-size:12.5px;color:var(--muted);">Launching the provider sign-in flow…</div>';
  const render = (s) => {
    if (!s || s.status === 'idle') { panel.innerHTML = ''; return; }
    if (s.status === 'waiting') {
      panel.innerHTML = '<div class="card" style="background:var(--bg);padding:12px 14px;">' +
        '<div style="font-size:13px;font-weight:600;">1. ' + (s.authUrl
          ? 'Open the sign-in page: <a href="' + esc(s.authUrl) + '" target="_blank" rel="noopener">' + esc(s.authUrl.slice(0, 70)) + '…</a>'
          : 'Waiting for the provider to print its sign-in link…') + '</div>' +
        (s.deviceCode ? '<div style="font-size:13px;margin-top:6px;">2. Enter this device code: <code style="font-size:16px;font-weight:700;">' + esc(s.deviceCode) + '</code></div>' : '') +
        '<div class="l" style="font-size:12px;color:var(--muted);margin-top:6px;">' + esc(s.hint ?? '') + '</div></div>';
    } else if (s.status === 'done') {
      panel.innerHTML = '<div class="l" style="font-size:13px;color:#0a9d4b;font-weight:600;">Sign-in completed — verifying…</div>';
    } else {
      panel.innerHTML = '<div class="l" style="font-size:12.5px;color:var(--warn);">Sign-in flow ended without success. Try again or use the manual steps above.' +
        (s.tail ? '<br><code style="font-size:11px;">' + esc(s.tail.slice(-200)) + '</code>' : '') + '</div>';
    }
  };
  const initial = await fetch('/api/v1/integrations/providers/' + kind + '/connect', { method: 'POST' }).then((r) => r.json());
  render(initial);
  const timer = setInterval(async () => {
    const s = await fetch('/api/v1/integrations/providers/' + kind + '/connect').then((r) => r.json()).catch(() => null);
    if (!s) return;
    render(s);
    if (s.status === 'done' || s.status === 'failed') {
      clearInterval(timer);
      setTimeout(loadIntegrations, 1200);
    }
  }, 3000);
}

// PWA service worker (offline shell; API calls always live).
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
// ---------- Workforce (AI Engineering Organization) ----------
const PROVIDER_COLORS = { 'ollama-local': '#3fb950', 'kimi-cli': '#a371f7', claude: '#d29922', 'cursor-agent': '#58a6ff', codex: '#f778ba' };
const PROVIDER_OPTIONS = ['ollama-local', 'kimi-cli', 'claude', 'cursor-agent', 'codex'];
function loadWorkforce() {
  document.getElementById('wf-subnav').addEventListener('click', (e) => {
    const k = e.target.dataset?.wf;
    if (!k) return;
    document.querySelectorAll('#wf-subnav .btn').forEach((b) => b.classList.toggle('active', b.dataset.wf === k));
    document.querySelectorAll('.wf-pane').forEach((p) => { p.style.display = p.id === 'wf-' + k ? '' : 'none'; });
    ({ overview: wfOverview, org: wfOrg, catalogue: wfCatalogue, matrix: wfMatrix, distribution: wfDistribution, collab: wfCollab })[k]();
  });
  wfOverview();
}
async function wfOverview() {
  const w = await fetch('/api/v1/workforce').then((r) => r.json());
  const s = w.stats;
  const auto = w.settings.automation ?? {};
  const conc = w.settings.concurrency ?? {};
  document.getElementById('wf-overview').innerHTML =
    '<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr));">' +
    [['Departments', s.departments], ['Engineering roles', s.roles], ['Enabled', s.rolesEnabled], ['Team templates', s.templates], ['Routing prefs', s.routingPrefs]].map(([l, v]) =>
      '<div class="card"><div style="font-size:26px;font-weight:700;">' + v + '</div><div class="l">' + l + '</div></div>').join('') + '</div>' +
    '<div class="card" style="margin-top:12px;"><div class="n">Operating defaults</div><div class="l" style="line-height:1.8;margin-top:6px;">' +
    'Concurrency: initial ' + (conc.initial ?? '?') + ' · target ' + (conc.normalTarget ?? '?') + ' · ceiling ' + (conc.ceiling ?? '?') + '<br>' +
    'Local LLM preference: ' + (auto.localLlmPreference ? 'on' : 'off') + ' · Independent code review: ' + (auto.independentCodeReview ? 'on' : 'off') +
    ' · Paid API fallback: <strong>off</strong> · Production deployment: approval required<br>' +
    'Agent creation: on demand — no agent process runs merely because its role exists.</div></div>' +
    '<div class="card" style="margin-top:12px;"><div class="n">Provider pool status</div><div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">' +
    Object.entries(w.providerStatus).map(([k, v]) => '<span class="chip"><span style="width:8px;height:8px;border-radius:4px;background:' + (PROVIDER_COLORS[k] ?? '#888') + ';display:inline-block;"></span> ' + esc(k) + ' · ' + (v === 'connected' ? 'connected' : 'not connected') + '</span>').join('') +
    '</div></div>';
}
async function wfOrg() {
  const w = await fetch('/api/v1/workforce').then((r) => r.json());
  const o = w.org;
  document.getElementById('wf-org').innerHTML =
    '<div class="card"><div class="n">👤 ' + esc(o.owner.name) + ' — ' + esc(o.owner.note) + '</div>' +
    '<div class="l" style="margin-top:4px;">↓</div>' +
    '<div class="n" style="margin-top:4px;">' + esc(o.orchestrator?.icon ?? '') + ' ' + esc(o.orchestrator?.name ?? 'Chief Orchestration Agent') + '</div>' +
    '<div class="l">Virtual CTO — coordinates engineering across all authorized projects. Deterministic policy engine holds the authority; no LLM has unrestricted control.</div></div>' +
    o.departments.map((d) =>
      '<div class="org-dep"><h4>' + esc(d.name) + ' <span class="badge info">' + d.roles.length + ' roles</span></h4>' +
      '<div class="l">' + esc(d.mission) + '</div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">' +
      d.roles.map((r) => '<span class="chip" title="' + esc(r.summary) + '">' + esc(r.icon) + ' ' + esc(r.name) + '</span>').join('') +
      '</div></div>').join('');
}
async function wfCatalogue(department) {
  const data = await fetch('/api/v1/workforce/roles' + (department ? '?department=' + department : '')).then((r) => r.json());
  const w = await fetch('/api/v1/workforce').then((r) => r.json());
  const deps = w.org.departments;
  document.getElementById('wf-catalogue').innerHTML =
    '<div style="display:flex;gap:10px;align-items:center;margin-bottom:10px;">' +
    '<select class="inline" id="wf-dep-filter"><option value="">All departments</option>' +
    deps.map((d) => '<option value="' + esc(d.slug) + '"' + (department === d.slug ? ' selected' : '') + '>' + esc(d.name) + '</option>').join('') + '</select>' +
    '<button class="btn" id="wf-new-role">+ New role</button>' +
    '<span class="l">' + data.roles.length + ' roles</span></div>' +
    data.roles.map((r) =>
      '<div class="role-row"><span style="font-size:20px;">' + esc(r.icon) + '</span>' +
      '<div class="grow"><div style="font-weight:600;font-size:13.5px;">' + esc(r.name) + ' <span class="l">v' + r.version + (r.enabled ? '' : ' · disabled') + '</span></div>' +
      '<div class="l">' + esc(r.summary) + '</div></div>' +
      '<button class="btn" data-edit="' + esc(r.slug) + '">Edit</button>' +
      '<button class="btn" data-clone="' + esc(r.slug) + '">Clone</button>' +
      '<button class="btn" data-toggle="' + esc(r.slug) + '" data-enabled="' + r.enabled + '">' + (r.enabled ? 'Disable' : 'Enable') + '</button></div>').join('');
  document.getElementById('wf-dep-filter').addEventListener('change', (e) => wfCatalogue(e.target.value || null));
  document.getElementById('wf-new-role').addEventListener('click', () => wfRoleEdit(null, deps));
  document.getElementById('wf-catalogue').onclick = async (e) => {
    const slug = e.target.dataset?.edit ?? e.target.dataset?.clone ?? e.target.dataset?.toggle;
    if (!slug) return;
    if (e.target.dataset.edit) {
      const { role, versions } = await fetch('/api/v1/workforce/roles/' + slug).then((r) => r.json());
      wfRoleEdit(role, deps, versions);
    } else if (e.target.dataset.clone) {
      const news = prompt('Slug for the cloned role (lowercase-kebab):', slug + '-copy');
      if (!news) return;
      await fetch('/api/v1/workforce/roles/' + slug + '/clone', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: news }) });
      wfCatalogue(department);
    } else {
      const enable = e.target.dataset.enabled !== '1';
      await fetch('/api/v1/workforce/roles/' + slug, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: enable }) });
      wfCatalogue(department);
    }
  };
}
function wfRoleEdit(role, deps, versions) {
  const isNew = !role;
  openModal(
    '<div class="n" style="font-size:17px;">' + (isNew ? 'Create role' : 'Edit ' + esc(role.name)) + '</div>' +
    '<div style="display:grid;gap:8px;margin-top:12px;">' +
    (isNew ? '<label class="l">Department<select class="inline" id="wr-dep" style="width:100%;">' + deps.map((d) => '<option value="' + esc(d.slug) + '">' + esc(d.name) + '</option>').join('') + '</select></label>' +
      '<label class="l">Slug<input class="inline" id="wr-slug" style="width:100%;" placeholder="my-role"></label>' : '') +
    '<label class="l">Icon<input class="inline" id="wr-icon" style="width:70px;" value="' + esc(role?.icon ?? '🤖') + '"></label>' +
    '<label class="l">Name<input class="inline" id="wr-name" style="width:100%;" value="' + esc(role?.name ?? '') + '"></label>' +
    '<label class="l">Summary<input class="inline" id="wr-summary" style="width:100%;" value="' + esc(role?.summary ?? '') + '"></label>' +
    '<label class="l">Skills (comma-separated)<input class="inline" id="wr-skills" style="width:100%;" value="' + esc((role?.skills ?? []).join(', ')) + '"></label>' +
    '<label class="l">Role instructions (prompt template)<textarea class="inline" id="wr-prompt" rows="4" style="width:100%;">' + esc(role?.prompt_template ?? '') + '</textarea></label>' +
    (versions && versions.length ? '<div class="l">History: ' + versions.map((v) => '<a href="#" data-restore="' + v.version + '" style="color:#58a6ff;">v' + v.version + '</a>').join(' · ') + ' (click to restore)</div>' : '') +
    '</div><div style="display:flex;gap:10px;margin-top:14px;">' +
    '<button class="btn primary" id="wr-save">' + (isNew ? 'Create' : 'Save (new version)') + '</button>' +
    '<button class="btn" id="wr-cancel">Cancel</button></div>');
  document.getElementById('wr-cancel').onclick = closeModal;
  document.getElementById('modal-box').onclick = async (e) => {
    const v = e.target.dataset?.restore;
    if (v && role) {
      await fetch('/api/v1/workforce/roles/' + role.slug + '/restore/' + v, { method: 'POST' });
      closeModal(); wfCatalogue();
    }
  };
  document.getElementById('wr-save').onclick = async () => {
    const payload = {
      name: document.getElementById('wr-name').value, icon: document.getElementById('wr-icon').value,
      summary: document.getElementById('wr-summary').value,
      skills: document.getElementById('wr-skills').value.split(',').map((s) => s.trim()).filter(Boolean),
      promptTemplate: document.getElementById('wr-prompt').value,
    };
    if (isNew) {
      payload.departmentSlug = document.getElementById('wr-dep').value;
      payload.slug = document.getElementById('wr-slug').value;
      await fetch('/api/v1/workforce/roles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    } else {
      await fetch('/api/v1/workforce/roles/' + role.slug, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    }
    closeModal(); wfCatalogue();
  };
}
async function wfMatrix() {
  const { matrix } = await fetch('/api/v1/workforce/matrix').then((r) => r.json());
  const opt = (cur) => '<option value="">— auto —</option>' + PROVIDER_OPTIONS.map((p) => '<option value="' + p + '"' + (cur === p ? ' selected' : '') + '>' + p + '</option>').join('');
  document.getElementById('wf-matrix').innerHTML =
    '<div style="display:flex;gap:10px;margin-bottom:10px;"><button class="btn" id="wf-restore-defaults">Restore recommended defaults</button>' +
    '<span class="l" style="align-self:center;">' + matrix.length + ' enabled roles · preferences are soft — hard gates (privacy, $0, eligibility) always win.</span></div>' +
    matrix.map((m) =>
      '<div class="role-row"><span style="font-size:18px;">' + esc(m.role.icon) + '</span>' +
      '<div class="grow"><div style="font-weight:600;font-size:13px;">' + esc(m.role.name) + '</div>' +
      '<div class="l">' + esc(m.role.department) + (m.pref?.alternatives?.length ? ' · alts: ' + m.pref.alternatives.map(esc).join(', ') : '') + '</div></div>' +
      '<select class="inline" data-pref="' + esc(m.role.slug) + '">' + opt(m.pref?.preferred ?? null) + '</select>' +
      '<label class="l" style="white-space:nowrap;"><input type="checkbox" data-localonly="' + esc(m.role.slug) + '"' + (m.pref?.localOnly ? ' checked' : '') + '> local only</label>' +
      '<select class="inline" data-mode="' + esc(m.role.slug) + '">' +
      ['automatic', 'balanced', 'max_quality', 'fast', 'cost', 'local_only'].map((mo) => '<option value="' + mo + '"' + (m.pref?.routingMode === mo ? ' selected' : '') + '>' + mo + '</option>').join('') + '</select></div>').join('');
  document.getElementById('wf-restore-defaults').onclick = async () => {
    await fetch('/api/v1/workforce/matrix/restore-defaults', { method: 'POST' });
    wfMatrix();
  };
  document.getElementById('wf-matrix').onchange = async (e) => {
    const el = e.target;
    const slug = el.dataset?.pref ?? el.dataset?.localonly ?? el.dataset?.mode;
    if (!slug) return;
    const body = {};
    if (el.dataset.pref !== undefined) body.preferred = el.value || null;
    if (el.dataset.localonly !== undefined) body.localOnly = el.checked;
    if (el.dataset.mode !== undefined) body.routingMode = el.value;
    await fetch('/api/v1/workforce/matrix/' + slug, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  };
}
async function wfDistribution() {
  const { targets, actual } = await fetch('/api/v1/workforce/targets').then((r) => r.json());
  const global = targets.filter((t) => t.scope === 'global');
  const actualPct = {};
  for (const a of actual.byProvider) actualPct[a.provider] = a.pct;
  document.getElementById('wf-distribution').innerHTML =
    '<div class="card"><div class="n">Global targets vs actual dispatch history</div>' +
    '<div class="l" style="margin-top:4px;">Actuals come from recorded routing decisions only (' + actual.total + ' routed items) — never estimated.</div>' +
    global.map((t) => {
      const a = actualPct[t.provider] ?? 0;
      return '<div style="margin-top:12px;"><div style="display:flex;justify-content:space-between;font-size:13px;"><span><span style="display:inline-block;width:10px;height:10px;border-radius:5px;background:' + (PROVIDER_COLORS[t.provider] ?? '#888') + ';"></span> ' + esc(t.provider) + '</span>' +
        '<span>target <input class="inline" style="width:56px;" data-target="' + esc(t.provider) + '" value="' + t.pct + '"> % · actual ' + a + '%</span></div>' +
        '<div class="bar" style="margin-top:4px;"><span style="width:' + Math.min(100, t.pct) + '%;background:' + (PROVIDER_COLORS[t.provider] ?? '#888') + ';opacity:.45;"></span><span style="width:' + Math.min(100, a) + '%;background:' + (PROVIDER_COLORS[t.provider] ?? '#888') + ';"></span></div></div>';
    }).join('') +
    '<div class="l" style="margin-top:10px;">Bars: dim = target, solid = actual. Edit a target and press Enter to save. Hard gates always override targets.</div></div>';
  document.getElementById('wf-distribution').onchange = async (e) => {
    const p = e.target.dataset?.target;
    if (!p) return;
    await fetch('/api/v1/workforce/targets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: p, pct: Number(e.target.value) }) });
    wfDistribution();
  };
}
async function wfCollab() {
  const pid = activeProjectId();
  const feed = pid ? await fetch('/api/v1/collab/feed?projectId=' + encodeURIComponent(pid)).then((r) => r.json()).catch(() => null) : null;
  if (!feed) {
    document.getElementById('wf-collab').innerHTML = '<div class="card"><div class="l">Select or create a project to see its collaboration feed.</div></div>';
    return;
  }
  const icon = (t) => ({ AGENT_BLOCKED: '🚧', SECURITY_ISSUE_FOUND: '🛡️', REVIEW_REQUESTED: '🔍', REVIEW_APPROVED: '✅', REVIEW_FAILED: '❌', TEST_FAILED: '🧪', CONTRACT_PUBLISHED: '📜', HANDOVER_CREATED: '🤝' })[t] ?? '•';
  document.getElementById('wf-collab').innerHTML =
    '<div class="card"><div class="n">Blockers & escalations</div>' +
    (feed.blockers.length ? feed.blockers.map((b) => '<div class="ev blocker">' + icon(b.type) + ' <strong>' + esc(b.type) + '</strong> · ' + esc(b.work_item_title ?? b.work_item_id ?? '') + ' · ' + esc(b.actor_name) + ' · ' + esc(String(b.created_at).slice(0, 16).replace('T', ' ')) + '</div>').join('') : '<div class="l" style="margin-top:6px;">None — no blocked agents, failed reviews or security issues.</div>') + '</div>' +
    '<div class="card" style="margin-top:12px;"><div class="n">Activity timeline</div>' +
    (feed.events.length ? feed.events.map((e) => '<div class="ev' + (e.type === 'REVIEW_REQUESTED' ? ' review' : '') + '">' + esc(e.actor_icon) + ' <strong>' + esc(e.type) + '</strong> · ' + esc(e.work_item_title ?? '—') + ' · ' + esc(e.actor_name) + ' · depth ' + e.delegation_depth + ' · ' + esc(String(e.created_at).slice(0, 16).replace('T', ' ')) + '</div>').join('') : '<div class="l" style="margin-top:6px;">No events yet — they appear as agents work.</div>') + '</div>';
}

</script>
<script type="module">
// Prompt Center — chat-style composer + run thread with a visible action stream.
let editor = null;
let promptSending = false;
const promptBridge = window.shallPromptEditor;
const status = (msg) => { document.getElementById('composer-status').textContent = msg; };
const EDITOR_STYLE = 'outline:none;min-height:24px;max-height:180px;overflow-y:auto;font-size:14.5px;line-height:1.5;';

// Enter semantics: outside a list Enter sends; inside a list Enter creates the
// next item and an empty item exits the list; Shift+Enter is always a soft
// newline; IME composition Enter is left to the browser.
function enterActionForView(view, event) {
  const core = promptBridge && promptBridge.core;
  if (!core) return 'default';
  const from = view.state.selection && view.state.selection.$from ? view.state.selection.$from : null;
  const inList = !!(from && Array.isArray(from.ancestors) && from.ancestors.some((node) => node.type && (node.type.name === 'listItem' || node.type.name === 'bulletList' || node.type.name === 'orderedList')));
  const listItemEmpty = !!(inList && from.parent && from.parent.isTextblock && from.parent.content.size === 0);
  return core.getEnterBehavior({ key: event.key, shiftKey: event.shiftKey,
    isComposing: event.isComposing || event.keyCode === 229, inList: inList, listItemEmpty: listItemEmpty });
}

async function initEditor() {
  if (!promptBridge) return;
  try {
    const [{ Editor }, { default: StarterKit }] = await Promise.all([
      import('https://esm.sh/@tiptap/core@2'), import('https://esm.sh/@tiptap/starter-kit@2'),
    ]);
    if (promptBridge.isFallback()) return; // watchdog already switched to plain text while loading
    editor = new Editor({
      element: document.getElementById('editor'),
      extensions: [StarterKit],
      content: '<p></p>',
      editorProps: {
        attributes: { style: EDITOR_STYLE },
        handleKeyDown: (view, event) => {
          const action = enterActionForView(view, event);
          if (action === 'send') { event.preventDefault(); sendPrompt(); return true; }
          if (action === 'softNewline') {
            event.preventDefault();
            if (editor && typeof editor.commands.setHardBreak === 'function') editor.commands.setHardBreak();
            else if (editor) editor.commands.insertContent('\\n');
            return true;
          }
          if (action === 'newItem') {
            event.preventDefault();
            if (editor && typeof editor.commands.splitListItem === 'function') editor.commands.splitListItem('listItem');
            return true;
          }
          if (action === 'exitList') {
            event.preventDefault();
            if (editor && typeof editor.commands.liftListItem === 'function') {
              const lifted = editor.commands.liftListItem('listItem');
              if (!lifted && typeof editor.commands.splitListItem === 'function') editor.commands.splitListItem('listItem');
            } else if (editor && typeof editor.commands.splitListItem === 'function') {
              editor.commands.splitListItem('listItem');
            }
            return true;
          }
          return false;
        },
      },
    });
    if (!promptBridge.setRichEditor(editor)) {
      editor.destroy();
      editor = null;
    }
  } catch (error) {
    if (promptBridge && !promptBridge.isFallback() && !promptBridge.hasRichEditor()) promptBridge.activateFallback();
  }
}
initEditor();
// Stable text getter — every send path (Enter, button, fallback, watchdog) reads
// through the bridge instead of asking TipTap/DOM for plain text directly.
const editorText = () => promptBridge ? promptBridge.getText() : '';
const clearEditor = () => { if (promptBridge) promptBridge.clearEditor(); };

// File attachments: staged as chips, uploaded at send time, linked to the run.
const pendingFiles = [];
const fmtSize = (n) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
function renderChips() {
  document.getElementById('attach-chips').innerHTML = pendingFiles.map((f, i) =>
    '<span class="chip">\ud83d\udcc4 ' + esc(f.name) + ' <span style="color:var(--muted);">' + fmtSize(f.size) + '</span>' +
    '<button data-rm="' + i + '" title="Remove">\u2715</button></span>').join('');
}
// "+" opens an upload-options popup (IDE-style); outside click closes it.
const attachMenu = document.getElementById('attach-menu');
document.getElementById('attach-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  attachMenu.style.display = attachMenu.style.display === 'none' ? 'block' : 'none';
});
document.addEventListener('click', (e) => { if (!attachMenu.contains(e.target)) attachMenu.style.display = 'none'; });
attachMenu.querySelectorAll('.attach-opt').forEach((b) => b.addEventListener('click', () => {
  attachMenu.style.display = 'none';
  document.getElementById(b.dataset.kind === 'image' ? 'attach-image' : 'attach-input').click();
}));
const stageFiles = (files) => {
  for (const f of files) {
    if (f.size > 25 * 1024 * 1024) { status(f.name + ' exceeds the 25 MB limit — skipped.'); continue; }
    pendingFiles.push(f);
  }
  renderChips();
};
document.getElementById('attach-input').addEventListener('change', (e) => { stageFiles(e.target.files); e.target.value = ''; });
document.getElementById('attach-image').addEventListener('change', (e) => { stageFiles(e.target.files); e.target.value = ''; });
document.getElementById('attach-chips').addEventListener('click', (e) => {
  const i = e.target.dataset?.rm;
  if (i !== undefined) { pendingFiles.splice(Number(i), 1); renderChips(); }
});

// ---- Project worktrees (Structure tab) --------------------------------------
let worktreeNotice = null;
let worktreeSeq = 0;
let worktreeProjectId = null;
function worktreePanelError(message) {
  return '<div class="card" role="alert"><div class="l" style="color:#c2202f;">' + esc(message) + '</div>' +
    '<div style="margin-top:10px;"><button class="btn" data-wt-action="refresh">Retry</button></div></div>';
}
function worktreeNoticeHtml() {
  if (!worktreeNotice) return '';
  const err = worktreeNotice.kind === 'err';
  return '<div class="card" role="' + (err ? 'alert' : 'status') + '" style="background:var(--bg);' + (err ? 'border-color:#c2202f;' : '') + '">' +
    '<div class="l" style="color:' + (err ? '#c2202f' : 'var(--text)') + ';">' + esc(worktreeNotice.text) + '</div></div>';
}
function worktreeCard(w, repoById) {
  const repo = repoById[w.repository_id];
  const repoLabel = repo ? esc(repo.name) + ' <code>' + esc(repo.id) + '</code>' : '<code>' + esc(w.repository_id) + '</code>';
  const created = esc(String(w.created_at ?? '').slice(0, 19).replace('T', ' '));
  const released = w.released_at ? ' · released ' + esc(String(w.released_at).slice(0, 19).replace('T', ' ')) : '';
  const agent = w.created_by_agent_id ? ' · agent ' + esc(w.created_by_agent_id) : '';
  const badge = w.state === 'active' ? 'ok' : w.state === 'released' ? 'warn' : 'err';
  return '<div class="wt-card" data-worktree-id="' + esc(w.id) + '">' +
    '<div class="wt-row"><span class="badge ' + badge + '">' + esc(w.state) + '</span>' +
    '<strong style="overflow-wrap:anywhere;">' + esc(w.branch ?? '—') + '</strong>' +
    '<span class="wt-meta">repository ' + repoLabel + '</span></div>' +
    '<div class="wt-meta">worktree <code>' + esc(w.id) + '</code> · created ' + created + released + agent + '</div>' +
    '<div class="wt-path">' + esc(w.path) + '</div>' +
    (w.state === 'active'
      ? '<div class="wt-actions"><button class="btn" data-wt-action="release" data-wt-id="' + esc(w.id) + '" data-wt-branch="' + esc(w.branch ?? '') + '">Release worktree</button>' +
        '<span class="wt-meta">Soft release removes the directory and keeps this record.</span></div>'
      : '') +
    '</div>';
}
function renderWorktrees(projectId, repositories, worktrees) {
  const repoById = Object.fromEntries(repositories.map((r) => [r.id, r]));
  const createCard = repositories.length
    ? '<div class="card"><div class="n" style="font-size:15px;">Create an isolated worktree</div>' +
      '<div class="l" style="margin-top:4px;">A fresh branch is checked out in a linked worktree outside the source checkout. main and master are refused, and an existing branch is never reused.</div>' +
      '<div class="wt-form" style="margin-top:10px;">' +
      '<label>Repository<select data-wt-field="repositoryId">' +
      repositories.map((r) => '<option value="' + esc(r.id) + '">' + esc(r.name) + ' · ' + esc(r.id) + '</option>').join('') +
      '</select></label>' +
      '<label>New branch<input type="text" data-wt-field="branch" placeholder="feature/my-change" autocomplete="off" spellcheck="false" /></label>' +
      '<label>Base ref (optional)<input type="text" data-wt-field="baseRef" placeholder="HEAD" autocomplete="off" spellcheck="false" /></label>' +
      '</div>' +
      '<div class="wt-actions" style="margin-top:10px;"><button class="btn primary" data-wt-action="create">Create worktree</button>' +
      '<span class="wt-meta" data-wt-status role="status"></span></div></div>'
    : '<div class="card"><div class="l">No repositories are linked to this project yet. Open the project workspace from Overview → Projects and import a repository first.</div></div>';
  const list = worktrees.length
    ? worktrees.map((w) => worktreeCard(w, repoById)).join('')
    : '<div class="card"><div class="l">No worktrees recorded for this project yet.' + (repositories.length ? ' Create one above.' : '') + '</div></div>';
  return createCard + '<div style="display:grid;gap:10px;min-width:0;">' + list + '</div>' +
    '<div class="wt-meta" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;"><button class="btn" data-wt-action="refresh" style="padding:5px 11px;font-size:12px;">Refresh</button> Showing worktrees for project <code>' + esc(projectId) + '</code>.</div>';
}
function worktreeJson(res) { return res.json().catch(() => null); }
async function loadWorktrees() {
  const panel = document.getElementById('worktrees-panel');
  if (!panel) return;
  const projectId = activeProjectId();
  if (worktreeProjectId !== projectId) { worktreeProjectId = projectId; worktreeNotice = null; }
  if (!projectId) { panel.innerHTML = '<div class="card"><div class="l">Select or create a project to manage its worktrees.</div></div>'; return; }
  const seq = ++worktreeSeq;
  panel.innerHTML = '<div class="card" role="status"><div class="l">Loading repositories and worktrees for this project…</div></div>';
  let repoRes, wtRes, repoData, wtData;
  try {
    [repoRes, wtRes] = await Promise.all([
      fetch('/api/v1/projects/' + encodeURIComponent(projectId) + '/repositories'),
      fetch('/api/v1/projects/' + encodeURIComponent(projectId) + '/worktrees'),
    ]);
    repoData = await worktreeJson(repoRes);
    wtData = await worktreeJson(wtRes);
  } catch (error) {
    if (seq !== worktreeSeq) return;
    panel.innerHTML = worktreePanelError('Could not reach the local runtime to load worktrees: ' + (error?.message ?? 'network error'));
    return;
  }
  if (seq !== worktreeSeq) return;
  if (!repoRes.ok || !repoData || !wtRes.ok || !wtData) {
    const message = !repoRes.ok ? ((repoData && repoData.error) || 'repositories HTTP ' + repoRes.status)
      : !wtRes.ok ? ((wtData && wtData.error) || 'worktrees HTTP ' + wtRes.status) : 'worktrees response was not valid JSON';
    panel.innerHTML = worktreePanelError('Worktrees could not be loaded: ' + message);
    return;
  }
  panel.innerHTML = worktreeNoticeHtml() + renderWorktrees(projectId, repoData.repositories ?? [], wtData.worktrees ?? []);
}
const worktreesPanelEl = document.getElementById('worktrees-panel');
worktreesPanelEl?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-wt-action]');
  if (!btn) return;
  const action = btn.dataset.wtAction;
  const projectId = activeProjectId();
  if (!projectId) return;
  if (action === 'refresh') { worktreeNotice = null; await loadWorktrees(); return; }
  if (action === 'create') {
    const root = document.getElementById('worktrees-panel');
    const field = (name) => root.querySelector('[data-wt-field="' + name + '"]');
    const repositoryId = field('repositoryId')?.value ?? '';
    const branch = (field('branch')?.value ?? '').trim();
    const baseRef = (field('baseRef')?.value ?? '').trim();
    const statusEl = root.querySelector('[data-wt-status]');
    const say = (msg) => { if (statusEl) statusEl.textContent = msg; };
    if (!repositoryId) { say('Choose a repository first.'); return; }
    if (!branch) { say('Enter a new branch name first.'); return; }
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Creating…';
    say('Creating worktree on branch ' + branch + '…');
    try {
      const res = await fetch('/api/v1/projects/' + encodeURIComponent(projectId) + '/worktrees', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, repositoryId, branch, ...(baseRef ? { baseRef } : {}) }),
      });
      const data = await worktreeJson(res);
      if (!res.ok) {
        say((data?.error ?? 'worktree creation failed') + (data?.code ? ' [' + data.code + ']' : ''));
        btn.disabled = false; btn.textContent = label;
        return;
      }
      worktreeNotice = { kind: 'ok', text: 'Created worktree ' + (data?.id ?? '') + ' on branch ' + (data?.branch ?? branch) + '.' };
      await loadWorktrees();
    } catch (error) {
      say('Network error while creating worktree: ' + (error?.message ?? 'unknown'));
      btn.disabled = false; btn.textContent = label;
    }
    return;
  }
  if (action === 'release') {
    const id = btn.dataset.wtId;
    const branch = btn.dataset.wtBranch ?? id;
    if (!id) return;
    if (!confirm('Release worktree ' + branch + '? Its directory will be removed and its record kept as released.')) return;
    const send = (force) => fetch('/api/v1/worktrees/' + encodeURIComponent(id) + '/release', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, force, deleteBranch: false }),
    });
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Releasing…';
    try {
      let res = await send(false);
      let data = await worktreeJson(res);
      if (res.status === 409 && data?.code === 'worktree/dirty') {
        const count = data?.details?.count;
        if (!confirm('This worktree has ' + (count ?? 'uncommitted') + ' uncommitted or untracked change(s). Force-release and permanently discard them?')) {
          btn.disabled = false; btn.textContent = label;
          return;
        }
        res = await send(true);
        data = await worktreeJson(res);
      }
      if (!res.ok) {
        worktreeNotice = { kind: 'err', text: 'Release failed: ' + (data?.error ?? ('HTTP ' + res.status)) + (data?.code ? ' [' + data.code + ']' : '') };
        await loadWorktrees();
        return;
      }
      worktreeNotice = { kind: 'ok', text: 'Released worktree ' + id + ' (' + (data?.branch ?? branch) + '). The record is kept with state ' + (data?.state ?? 'released') + '.' };
      await loadWorktrees();
    } catch (error) {
      worktreeNotice = { kind: 'err', text: 'Network error while releasing worktree: ' + (error?.message ?? 'unknown') };
      await loadWorktrees();
    }
    return;
  }
});
worktreesPanelEl?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.matches?.('[data-wt-field]')) return;
  e.preventDefault();
  worktreesPanelEl.querySelector('[data-wt-action="create"]')?.click();
});

// ---- Run thread -------------------------------------------------------------
const STATUS_STYLE = {
  queued: ['queued', 'info'], running: ['running…', 'info'], completed: ['completed', 'ok'],
  failed: ['failed', 'err'], blocked: ['blocked', 'err'], waiting: ['waiting for capacity', 'warn'], cancelled: ['cancelled', 'warn'],
};
function stepIcon(label) {
  return ({ 'Prompt received': '\u25cf', Classification: '\u25cb', 'Work item created': '\u25a3', Routing: '\u21c4',
    Dispatch: '\u25b8', Completed: '\u2713', 'Dispatch ended': '\u25b8', Error: '\u2717' })[label] ?? '\u00b7';
}
// Minimal markdown → HTML for the assistant reply (ChatGPT-style output):
// code fences, inline code, bold, headings, bullet lines. Input is escaped first.
function renderMarkdown(md) {
  const esc0 = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const blocks = [];
  let inCode = false, code = [];
  const FENCE = String.fromCharCode(96, 96, 96); // triple backtick, literal-safe in this template
  for (const line of String(md).split('\\n')) {
    if (line.trimStart().startsWith(FENCE)) {
      if (inCode) { blocks.push('<pre dir="ltr" style="background:#0d1117;color:#e6edf3;padding:12px 14px;border-radius:10px;overflow-x:auto;font-size:13px;line-height:1.5;margin:10px 0;"><code>' + code.join('\\n') + '</code></pre>'); code = []; inCode = false; }
      else inCode = true;
      continue;
    }
    if (inCode) { code.push(esc0(line)); continue; }
    let h = esc0(line);
    if (/^###\\s/.test(line)) { blocks.push('<div style="font-weight:650;font-size:14px;margin:12px 0 4px;">' + esc0(line.slice(4)) + '</div>'); continue; }
    if (/^##\\s/.test(line)) { blocks.push('<div style="font-weight:700;font-size:15px;margin:14px 0 4px;">' + esc0(line.slice(3)) + '</div>'); continue; }
    if (/^#\\s/.test(line)) { blocks.push('<div style="font-weight:700;font-size:16px;margin:14px 0 6px;">' + esc0(line.slice(2)) + '</div>'); continue; }
    if (/^\\s*[-*]\\s+/.test(line)) { blocks.push('<div style="padding-left:16px;margin:2px 0;">• ' + inlineMd(h.replace(/^\\s*[-*]\\s+/, '')) + '</div>'); continue; }
    if (line.trim() === '') { blocks.push('<div style="height:8px;"></div>'); continue; }
    blocks.push('<div style="margin:2px 0;">' + inlineMd(h) + '</div>');
  }
  if (inCode) blocks.push('<pre dir="ltr" style="background:#0d1117;color:#e6edf3;padding:12px 14px;border-radius:10px;overflow-x:auto;font-size:13px;line-height:1.5;margin:10px 0;"><code>' + code.join('\\n') + '</code></pre>');
  return blocks.join('');
  function inlineMd(h) {
    const BT = String.fromCharCode(96), STAR = String.fromCharCode(92) + String.fromCharCode(42);
    return h.replace(new RegExp(BT + '([^' + BT + ']+)' + BT, 'g'), '<code style="background:var(--bg);border:1px solid var(--border);border-radius:5px;padding:1px 5px;font-size:12.5px;">$1</code>')
            .replace(new RegExp(STAR + STAR + '([^*]+)' + STAR + STAR, 'g'), '<strong>$1</strong>');
  }
}
function renderRun(r) {
  const [label, cls] = STATUS_STYLE[r.status] ?? [r.status, 'info'];
  const steps = (r.steps ?? []).map((s) =>
    '<div style="display:flex;gap:9px;font-size:12.5px;padding:2px 0;color:var(--muted);">' +
    '<span style="flex:0 0 14px;text-align:center;">' + stepIcon(s.label) + '</span>' +
    '<span><strong style="color:var(--text);font-weight:600;">' + esc(s.label) + '</strong>' +
    (s.detail ? ' — ' + esc(s.detail) : '') + '</span></div>').join('');
  const via = r.provider ? ' · via ' + esc(r.provider) : r.model ? ' · local ' + esc(r.model) : '';
  // User bubble (right-aligned, like ChatGPT). dir="auto" lets mixed
  // Arabic/English prompts pick their paragraph direction per message.
  const userBubble =
    '<div style="display:flex;justify-content:flex-end;">' +
    '<div dir="auto" style="max-width:78%;background:var(--surface);border:1px solid var(--border);border-radius:16px 16px 4px 16px;padding:10px 15px;font-size:14.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;">' +
    esc(r.prompt_text) + '</div></div>';
  // Assistant reply (left, plain typography like ChatGPT output)
  let reply = '';
  if (r.output_text) {
    const rendered = r.output_html ?? renderMarkdown(r.output_text);
    reply = '<div class="rich-response" dir="auto" style="font-size:14.5px;line-height:1.65;word-break:break-word;overflow-wrap:anywhere;">' + rendered + '</div>';
  } else if (r.error) {
    reply = '<div dir="auto" style="font-size:13.5px;color:var(--warn);overflow-wrap:anywhere;">' + esc(r.error) + '</div>';
  } else if (r.status === 'running' || r.status === 'queued') {
    reply = '<div dir="auto" style="font-size:13.5px;color:var(--muted);">Working…</div>';
  }
  return '<div style="display:flex;flex-direction:column;gap:8px;">' + userBubble +
    '<div style="max-width:92%;">' +
    '<div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;">' +
    '<span class="badge ' + cls + '">' + label + '</span>' +
    '<span style="color:var(--muted);font-size:11.5px;">' + esc(String(r.created_at).slice(11, 19)) + via + '</span>' +
    ((r.status === 'queued' || r.status === 'running' || r.status === 'waiting') ? '<button class="btn" data-cancel="' + esc(r.id) + '" style="padding:2px 10px;font-size:11.5px;">Cancel</button>' : '') +
    '</div>' + reply +
    (steps ? '<details style="margin-top:6px;"><summary style="font-size:12px;color:var(--muted);cursor:pointer;">Action log (' + r.steps.length + ' steps)</summary><div style="margin-top:6px;border-left:2px solid var(--border);padding-left:10px;">' + steps + '</div></details>' : '') +
    '</div></div>';
}
const threadState = { seq: 0, projectId: null, rendered: false };
function threadErrorHtml(message) {
  return '<div class="card" role="alert"><div class="l" style="color:#c2202f;">' + esc(message) + '</div>' +
    '<div style="margin-top:10px;"><button class="btn" data-thread-retry>Retry</button></div></div>';
}
function bindThreadRetry(el) {
  el.querySelector('[data-thread-retry]')?.addEventListener('click', () => loadThread());
}
async function loadThread() {
  clearTimeout(loadThread._t);
  window.shallPromptEditor?.syncDraftForActiveProject?.();
  const projectId = activeProjectId();
  const el = document.getElementById('thread');
  if (!projectId) {
    threadState.seq++;
    threadState.projectId = null;
    threadState.rendered = false;
    el.innerHTML = '<div class="card"><div class="l">Select or create a project to open its conversations. No prompt is sent until a project is explicitly chosen.</div></div>';
    status('Select a project first.');
    return;
  }
  const seq = ++threadState.seq;
  // Show the loading placeholder immediately whenever the thread does not
  // already show this project's conversations — never leave the old project's
  // thread or the "Select or create a project" copy on screen while loading.
  if (!threadState.rendered || threadState.projectId !== projectId) {
    threadState.rendered = false;
    threadState.projectId = projectId;
    el.innerHTML = '<div class="card" role="status" data-thread-loading><div class="l">Loading conversations for this project…</div></div>';
  }
  let response;
  let data = null;
  try {
    response = await fetch('/api/v1/prompts?projectId=' + encodeURIComponent(projectId));
    data = await response.json().catch(() => null);
  } catch (error) {
    if (seq !== threadState.seq) return;
    threadState.rendered = false;
    el.innerHTML = threadErrorHtml('Could not reach the local runtime to load conversations for this project. Check that it is running, then retry.');
    bindThreadRetry(el);
    status('Could not load conversations — retry.');
    return;
  }
  if (seq !== threadState.seq) return;
  if (!response.ok || !data || !Array.isArray(data.runs)) {
    threadState.rendered = false;
    el.innerHTML = threadErrorHtml((data && data.error) ? String(data.error) : 'Could not load conversations for this project (HTTP ' + response.status + ').');
    bindThreadRetry(el);
    status('Could not load conversations — retry.');
    return;
  }
  threadState.rendered = true;
  threadState.projectId = projectId;
  el.innerHTML = data.runs.length
    ? data.runs.slice().reverse().map(renderRun).join('')
    : '<div class="card"><div class="l">No prompts yet in this project. Write one below — runs queue and execute in order.</div></div>';
  el.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
    await fetch('/api/v1/prompts/' + b.dataset.cancel + '/cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId }) }).catch(() => {});
    loadThread();
  }));
  const active = data.queued > 0 || data.runs.some((r) => r.status === 'running' || r.status === 'queued');
  status(active ? (data.queued ? data.queued + ' in queue' : 'Running…') : '');
  clearTimeout(loadThread._t);
  loadThread._t = setTimeout(loadThread, active ? 1200 : 6000);
}
loadThread._t = null;

async function sendPrompt() {
  if (promptSending) return;
  promptSending = true;
  try {
    const promptText = editorText().trim();
    if (!promptText) { status('Write a prompt first.'); return; }
    const projectId = document.querySelector('.proj.active')?.dataset.pid ?? null;
    if (!projectId) { status('Select a project first — the active sidebar project is the explicit target for this request.'); return; }
    const attachmentIds = [];
    if (pendingFiles.length) {
      status('Uploading ' + pendingFiles.length + ' attachment(s)\u2026');
      for (const f of pendingFiles) {
        const fd = new FormData();
        fd.append('file', f, f.name);
        fd.append('projectId', projectId);
        const up = await fetch('/api/v1/attachments', { method: 'POST', body: fd });
        const ub = await up.json();
        if (!up.ok) { status('Attachment failed: ' + (ub.error ?? up.status)); return; }
        attachmentIds.push(ub.id);
      }
    }
    const res = await fetch('/api/v1/prompts', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId, mode: document.getElementById('mode').value, priority: document.getElementById('priority').value,
        promptText, attachmentIds,
      }) });
    const body = await res.json();
    if (!res.ok) { status('Blocked: ' + (body.error ?? res.status)); return; }
    pendingFiles.length = 0;
    renderChips();
    clearEditor();
    status(body.position > 1 ? 'Queued at position ' + body.position : 'Sent');
    loadThread();
  } finally {
    promptSending = false;
  }
}
if (promptBridge) promptBridge.send = sendPrompt;

// Module-scoped tab loaders must be reachable from the classic tab switcher.
// Expose them explicitly and retry a deep-linked tab once the module is ready.
Object.assign(window, { loadCockpit, loadKanban, loadModels, loadFleet, loadIntegrations, loadOutcomes, loadCost, loadWorkforce, loadWorktrees });
if (location.hash) showTab(location.hash.slice(1));
window.revealActiveTab?.();
window.revealActiveProject?.();
window.addEventListener('load', () => { window.revealActiveTab?.(); window.revealActiveProject?.(); });
window.loadInitiatives = loadThread; // project sidebar (classic script) reloads on project switch
loadThread();
</script>
</body>
</html>`;
}
