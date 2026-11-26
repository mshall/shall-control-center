// Branded shell renderer — tabbed single-page experience (spec §17, §79, §127).
// Themes: light / dark / dark navy / sand / forest, persisted in localStorage;
// default is dark. No fabricated metrics: every number
// comes from the live API at runtime.

const THEME_CSS = {
  light:  { bg: '#f7f7f9', surface: '#ffffff', text: '#1a1d23', muted: '#5b6270', accent: '#2f5fe0', border: '#e3e5ea' },
  dark:   { bg: '#101318', surface: '#181c23', text: '#e8eaf0', muted: '#9aa1b0', accent: '#5b83f0', border: '#2a2f3a' },
  navy:   { bg: '#0a1628', surface: '#10203a', text: '#e3ecf7', muted: '#8fa5c2', accent: '#4da3ff', border: '#1e3452' },
  sand:   { bg: '#f4f0e8', surface: '#fdfbf6', text: '#2c2620', muted: '#7a6f60', accent: '#9a6b1f', border: '#e0d8c8' },
  forest: { bg: '#0f1a14', surface: '#16241c', text: '#e2efe6', muted: '#8fae9a', accent: '#3fbf7f', border: '#24402f' },
};

export function renderShell({ brand }) {
  const themeVars = Object.entries(THEME_CSS).map(([name, v]) =>
    `[data-theme="${name}"] { --bg:${v.bg}; --surface:${v.surface}; --text:${v.text}; --muted:${v.muted}; --accent:${v.accent}; --border:${v.border}; }`).join('\n');
  return /* html */ `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${brand.appName}</title>
<meta name="description" content="${brand.tagline}" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" content="#2f5fe0" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<style>
  ${themeVars}
  * { box-sizing: border-box; margin: 0; }
  body { font-family: ${brand.typography.fontFamily}; background: var(--bg); color: var(--text); min-height: 100vh; transition: background .2s, color .2s; }
  header { display: flex; align-items: center; gap: 12px; padding: 16px 28px; border-bottom: 1px solid var(--border); }
  header h1 { font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
  header .tag { color: var(--muted); font-size: 12.5px; }
  header .spacer { margin-left: auto; }
  select#theme { background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; font-size: 13px; }
  nav#tabs { display: flex; gap: 4px; padding: 0 28px; border-bottom: 1px solid var(--border); overflow-x: auto; }
  nav#tabs button { background: none; border: none; color: var(--muted); font-size: 14px; font-weight: 600; padding: 12px 16px; cursor: pointer; border-bottom: 2px solid transparent; white-space: nowrap; }
  nav#tabs button.active { color: var(--accent); border-bottom-color: var(--accent); }
  main { max-width: 1180px; margin: 0 auto; padding: 28px 28px 64px; }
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
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .btn:disabled { opacity: .55; cursor: default; }
  h3 { font-size: 16px; margin-top: 28px; }
  .sub { color: var(--muted); font-size: 13px; margin-top: 6px; }
  .badge { display: inline-block; font-size: 11.5px; font-weight: 650; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
  .badge.ok { color: #0a9d4b; border-color: #0a9d4b55; background: #0a9d4b14; }
  .badge.warn { color: #c26a00; border-color: #c26a0055; background: #c26a0014; }
  .badge.info { color: var(--accent); }
  .badge.err { color: #c2202f; border-color: #c2202f55; background: #c2202f14; }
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
  .kanban { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(230px, 1fr); gap: 12px; overflow-x: auto; margin-top: 16px; padding-bottom: 12px; }
  .kanban .col { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 10px; min-height: 120px; }
  .kanban .col h4 { font-size: 12.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin-bottom: 8px; }
  .kanban .wi { background: var(--bg); border: 1px solid var(--border); border-radius: 9px; padding: 9px 11px; margin-bottom: 8px; font-size: 13px; }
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
</style>
<script>
// Theme init (before paint): stored choice wins; default is dark.
(function () {
  const stored = localStorage.getItem('shall-theme');
  document.documentElement.dataset.theme = stored ?? 'dark';
})();
</script>
</head>
<body>
<header>
  ${brand.logoSvg}
  <h1>${brand.appName}</h1>
  <span class="tag">${brand.tagline}</span>
  <span class="spacer"></span>
  <select id="theme" title="Theme">
    <option value="light">☀️ Light</option>
    <option value="dark">🌙 Dark</option>
    <option value="navy">🌌 Dark Navy</option>
    <option value="sand">🏜️ Sand</option>
    <option value="forest">🌲 Forest</option>
  </select>
</header>
<nav id="tabs">
  <button data-tab="overview" class="active">Overview</button>
  <button data-tab="cockpit">Cockpit</button>
  <button data-tab="compose">Command Center</button>
  <button data-tab="kanban">Kanban</button>
  <button data-tab="models">Models</button>
  <button data-tab="fleet">Agents & Devices</button>
  <button data-tab="integrations">Integrations</button>
</nav>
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

  <!-- COCKPIT -->
  <section class="panel" id="tab-cockpit">
    <h3 style="margin-top:0;">Engineering Cockpit</h3>
    <p class="sub">The Cezar orchestration cockpit, embedded here instead of a separate page. Start it on demand — nothing runs until you ask.</p>
    <div style="display:flex;gap:10px;align-items:center;margin-top:14px;">
      <span id="cockpit-badge" class="badge warn">checking…</span>
      <button class="btn primary" id="cockpit-start">Start cockpit</button>
      <button class="btn" id="cockpit-stop">Stop</button>
    </div>
    <div id="cockpit-wrap" style="margin-top:16px;display:none;"><iframe id="cockpit-frame" title="Engineering Cockpit"></iframe></div>
  </section>

  <!-- COMMAND CENTER -->
  <section class="panel" id="tab-compose">
    <h3 style="margin-top:0;">Command Center</h3>
    <div class="card" style="margin-top:14px;">
      <div id="toolbar">
        <button class="btn" data-cmd="bold" style="padding:4px 10px;font-weight:700;">B</button>
        <button class="btn" data-cmd="italic" style="padding:4px 10px;font-style:italic;">I</button>
        <button class="btn" data-cmd="code" style="padding:4px 10px;font-family:monospace;">&lt;/&gt;</button>
        <button class="btn" data-cmd="codeBlock" style="padding:4px 10px;">Code block</button>
        <button class="btn" data-cmd="bulletList" style="padding:4px 10px;">• List</button>
        <button class="btn" data-cmd="orderedList" style="padding:4px 10px;">1. List</button>
        <button class="btn" data-cmd="blockquote" style="padding:4px 10px;">❝ Quote</button>
        <select id="priority" class="btn" style="padding:4px 10px;">
          <option value="low">low</option><option value="medium" selected>medium</option>
          <option value="high">high</option><option value="critical">critical</option>
        </select>
      </div>
      <div id="editor"></div>
      <div style="display:flex;align-items:center;gap:12px;margin-top:12px;">
        <button class="btn primary" id="submit-initiative">Submit as draft initiative</button>
        <span id="composer-status" style="font-size:12.5px;color:var(--muted);"></span>
      </div>
    </div>
    <div id="initiatives" style="margin-top:14px;"></div>
  </section>

  <!-- KANBAN -->
  <section class="panel" id="tab-kanban">
    <h3 style="margin-top:0;">Kanban</h3>
    <p class="sub">Guarded workflow — forward moves into review require evidence, enforced in code.</p>
    <div class="kanban" id="kanban-board"></div>
  </section>

  <!-- MODELS -->
  <section class="panel" id="tab-models">
    <h3 style="margin-top:0;">Local Models</h3>
    <div class="grid" id="models" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr));"></div>
    <h3>Discover open-source LLMs</h3>
    <p class="sub">Live HuggingFace search, compared against this machine's memory and the 11 eligibility gates. Fit is an estimate until benchmarked — benchmark scores are never estimated.</p>
    <div style="display:flex;gap:10px;margin-top:12px;">
      <input type="search" id="discover-q" placeholder="e.g. qwen3 coder, deepseek, llama…" style="flex:1;max-width:420px;" />
      <button class="btn primary" id="discover-go">Search</button>
    </div>
    <div id="discover-status" class="sub" style="margin-top:8px;"></div>
    <div id="discover-results"></div>
  </section>

  <!-- AGENTS & DEVICES -->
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
    <h3 style="margin-top:0;">Integrations — AI Providers</h3>
    <p class="sub">Connect your commercial LLM subscriptions. Status is live-checked against the actual CLIs — nothing is assumed. Unconnected cards have a complete in-UI sign-in action.</p>
    <div class="grid" id="llm-providers" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));"></div>
    <h3>Integrations — Cloud Providers</h3>
    <div class="grid" id="cloud-providers" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));"></div>
    <h3>Remote Access</h3>
    <div class="card int-card" id="remote-access" style="margin-top:14px;"></div>
    <h3>Storage Integrations</h3>
    <div class="grid" id="storage" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));"></div>
  </section>
</main>

<script>
// ---------- tabs ----------
const tabs = document.querySelectorAll('nav#tabs button');
const loaded = {};
function showTab(name) {
  tabs.forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
  if (!loaded[name]) { loaded[name] = true; ({ cockpit: loadCockpit, kanban: loadKanban, models: loadModels, fleet: loadFleet, integrations: loadIntegrations })[name]?.(); }
  location.hash = name;
}
tabs.forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
if (location.hash) showTab(location.hash.slice(1));

// ---------- theme ----------
const themeSel = document.getElementById('theme');
themeSel.value = document.documentElement.dataset.theme;
themeSel.addEventListener('change', () => {
  document.documentElement.dataset.theme = themeSel.value;
  localStorage.setItem('shall-theme', themeSel.value);
});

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
        '<div class="card"><div class="title-row" style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">' +
        '<div class="n" style="font-size:16px;">' + esc(p.name) + '</div><span class="badge info">' + esc(p.kind) + '</span></div>' +
        '<div class="l">id <code>' + esc(p.id) + '</code> · created ' + esc(String(p.created_at ?? '').slice(0, 10)) + '</div>' +
        '<div class="l" style="margin-top:6px;"><strong>' + p.work_items + '</strong> work items · <strong>' + p.open_items + '</strong> open</div>' +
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
        const score = m.latestScore && m.latestScore.total != null ? 'score ' + m.latestScore.total.toFixed(1) : 'not yet benchmarked';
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
      const { stages } = await fetch('/api/v1/flow/board-full').then(r => r.json());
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
        '<div style="margin-top:10px;display:flex;gap:8px;">' +
        '<button class="btn primary" data-action="decide" data-id="' + esc(a.id) + '" data-decision="approved">Approve</button>' +
        '<button class="btn" data-action="decide" data-id="' + esc(a.id) + '" data-decision="rejected">Reject</button></div></div>').join('');
    },
  },
};

let detailSeq = 0;
async function openDetail(kind) {
  const d = DETAILS[kind];
  if (!d) return;
  document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
  tabs.forEach((b) => b.classList.remove('active'));
  document.getElementById('tab-detail').classList.add('active');
  document.getElementById('detail-title').textContent = d.title;
  document.getElementById('detail-sub').textContent = d.sub;
  const body = document.getElementById('detail-body');
  body.innerHTML = '<div class="card"><div class="l">Loading…</div></div>';
  const seq = ++detailSeq;
  try {
    const html = await d.load();
    if (seq === detailSeq) body.innerHTML = html;
  } catch {
    if (seq === detailSeq) body.innerHTML = emptyCard('Details are unavailable right now.');
  }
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
  if (!btn) return;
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
});

// ---------- cockpit ----------
async function loadCockpit() {
  const badge = document.getElementById('cockpit-badge');
  const wrap = document.getElementById('cockpit-wrap');
  const s = await fetch('/api/v1/cockpit/status').then(r => r.json()).catch(() => null);
  const running = s?.running;
  badge.className = 'badge ' + (running ? 'ok' : 'warn');
  badge.textContent = running ? '● running' : 'stopped';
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
  const { stages } = await fetch('/api/v1/flow/board-full').then(r => r.json()).catch(() => ({ stages: {} }));
  const cols = STAGE_LABELS.filter((s) => (stages[s] ?? []).length || ['backlog','to_do','in_progress','code_review','testing','done'].includes(s));
  document.getElementById('kanban-board').innerHTML = cols.map((stage) =>
    '<div class="col"><h4>' + esc(stage.replaceAll('_', ' ')) + ' · ' + (stages[stage] ?? []).length + '</h4>' +
    (stages[stage] ?? []).map((w) =>
      '<div class="wi"><div>' + esc(w.title) + '</div><div class="meta">' + esc(w.kind) + ' · ' + esc(w.priority) + '</div>' +
      '<select data-wi="' + esc(w.id) + '"><option value="">move to…</option>' +
      STAGE_LABELS.filter((x) => x !== stage).map((x) => '<option value="' + x + '">' + x.replaceAll('_', ' ') + '</option>').join('') +
      '</select></div>').join('') + '</div>').join('');
}
document.getElementById('kanban-board').addEventListener('change', async (e) => {
  const id = e.target.dataset?.wi, to = e.target.value;
  if (!id || !to) return;
  let evidence = null;
  if (['code_review','testing','done'].includes(to)) {
    evidence = prompt('Evidence is required to enter ' + to + ' (spec §163):');
    if (!evidence) { loadKanban(); return; }
  }
  const res = await fetch('/api/v1/flow/' + id + '/transition', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, evidence }) });
  if (!res.ok) { const b = await res.json().catch(() => ({})); alert('Transition refused: ' + (b.error ?? res.status)); }
  loadKanban();
});

// ---------- models ----------
async function loadModels() {
  fetch('/api/v1/models').then(r => r.json()).then(({ models }) => {
    const el = document.getElementById('models');
    const installed = models.filter((m) => m.source === 'ollama' || m.lifecycle !== 'discovered');
    if (!installed.length) { el.innerHTML = '<div class="card"><div class="l">No models in the catalog yet — use discovery below.</div></div>'; return; }
    el.innerHTML = installed.slice(0, 12).map(m => {
      const inst = (m.installations || []).map(i => i.engine + ' on ' + i.device_id).join(', ');
      const meta = [m.source, m.quantization, m.context_window ? (m.context_window / 1024) + 'k ctx' : null].filter(Boolean).join(' · ');
      const score = m.latestScore && m.latestScore.total != null ? 'score ' + m.latestScore.total.toFixed(1) : 'not yet benchmarked';
      return '<div class="card"><div class="n" style="font-size:17px;">' + esc(m.identifier) + '</div>' +
        '<div class="l">' + esc(meta) + '</div>' +
        '<div class="l" style="margin-top:6px;">lifecycle <strong>' + esc(m.lifecycle) + '</strong> · ' + esc(score) + (inst ? '<br>' + esc(inst) : '') + '</div></div>';
    }).join('');
  }).catch(() => { document.getElementById('models').innerHTML = '<div class="card"><div class="l">Model catalog unavailable.</div></div>'; });
}
document.getElementById('discover-go').addEventListener('click', async () => {
  const q = document.getElementById('discover-q').value.trim();
  if (!q) return;
  const st = document.getElementById('discover-status');
  const out = document.getElementById('discover-results');
  st.textContent = 'Searching HuggingFace and evaluating against this machine…';
  out.innerHTML = '';
  const res = await fetch('/api/v1/models/discover', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) });
  const body = await res.json();
  if (!res.ok) { st.textContent = 'Search failed: ' + (body.error ?? res.status); return; }
  st.textContent = body.comparison.length + ' candidates · ' + body.ingested.inserted + ' new ingested into the catalog · device memory ' + body.deviceGiB + ' GiB';
  const fitBadge = (f) => {
    const good = ['excellent_fit','suitable','suitable_with_optimized_quantization'].includes(f);
    const mid = ['suitable_with_reduced_concurrency','heavyweight_exclusive_execution'].includes(f);
    return '<span class="badge ' + (good ? 'ok' : mid ? 'warn' : 'err') + '">' + esc(f.replaceAll('_',' ')) + '</span>';
  };
  out.innerHTML = '<table class="cmp"><thead><tr><th>Model</th><th>License</th><th>Params</th><th>Fit on this Mac</th><th>Gates</th><th>Install</th></tr></thead><tbody>' +
    body.comparison.map((m) => '<tr>' +
      '<td><a href="' + m.officialUrl + '" target="_blank" rel="noopener">' + esc(m.identifier) + '</a><br><span style="color:var(--muted);font-size:12px;">' + esc(m.publisher ?? '') + '</span></td>' +
      '<td>' + esc(m.license) + '</td>' +
      '<td>' + (m.paramsBillions ? m.paramsBillions + 'B (~' + m.estimatedWeightsGiB + ' GiB q4, est.)' : '?') + '</td>' +
      '<td>' + fitBadge(m.hardwareFit) + '<br><span style="color:var(--muted);font-size:11.5px;">' + esc(m.hardwareReason) + '</span></td>' +
      '<td>' + m.gatesPassed + '/' + m.gatesTotal + (m.blockedBy.length ? '<br><span style="color:var(--muted);font-size:11.5px;">blocked: ' + esc(m.blockedBy.join(', ')) + '</span>' : '') + '</td>' +
      '<td><code>ollama pull ' + esc(m.identifier.split('/').pop()) + '</code></td>' +
      '</tr>').join('') + '</tbody></table>';
});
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
function renderLlm(p) {
  return '<div class="card int-card"><div class="title-row"><div><div class="n">' + esc(p.name) + '</div>' +
    '<div class="vendor">' + esc(p.vendor) + '</div></div>' + llmBadge(p) + '</div>' +
    '<div class="l" style="color:var(--muted);font-size:13px;">' + esc(p.blurb) + '</div>' +
    (p.connected
      ? '<div class="l" style="font-size:12.5px;">Unattended execution: <strong>' + (p.unattendedEligible ? 'eligible' : 'not verified') + '</strong></div>'
      : '<details class="steps"><summary>Manual steps (or use the Connect button)</summary><ol>' + p.loginSteps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></details>') +
    (p.note ? '<div class="l" style="font-size:12px;color:var(--muted);margin-top:8px;">' + esc(p.note) + '</div>' : '') +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">' +
    (p.connected ? '' : '<button class="btn primary refresh" data-connect="' + esc(p.kind) + '">Connect — sign in via browser</button>') +
    '<button class="btn refresh" data-kind="' + esc(p.kind) + '">Refresh status</button></div>' +
    '<div class="connect-panel" id="connect-' + esc(p.kind) + '" style="margin-top:10px;"></div></div>';
}
async function loadIntegrations() {
  try {
    const data = await fetch('/api/v1/integrations').then((r) => r.json());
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
      panel.innerHTML = '<div class="l" style="font-size:12.5px;color:#c26a00;">Sign-in flow ended without success. Try again or use the manual steps above.' +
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
</script>
<script type="module">
// TipTap rich-text composer (spec §101 — no basic textarea as primary composer).
let editor = null;
const status = (msg) => { document.getElementById('composer-status').textContent = msg; };
async function initEditor() {
  try {
    const [{ Editor }, { default: StarterKit }] = await Promise.all([
      import('https://esm.sh/@tiptap/core@2'), import('https://esm.sh/@tiptap/starter-kit@2'),
    ]);
    editor = new Editor({ element: document.getElementById('editor'), extensions: [StarterKit], content: '<p></p>' });
  } catch {
    const el = document.getElementById('editor'); el.contentEditable = 'true'; status('Rich editor unavailable offline — plain editing active.');
  }
}
initEditor();
const editorText = () => editor ? editor.getText() : document.getElementById('editor').innerText;
const editorDoc = () => editor ? editor.getJSON() : null;
document.getElementById('toolbar').addEventListener('click', (e) => {
  const cmd = e.target.dataset?.cmd;
  if (!cmd || !editor) return;
  const chain = editor.chain().focus();
  ({ bold: () => chain.toggleBold().run(), italic: () => chain.toggleItalic().run(), code: () => chain.toggleCode().run(),
     codeBlock: () => chain.toggleCodeBlock().run(), bulletList: () => chain.toggleBulletList().run(),
     orderedList: () => chain.toggleOrderedList().run(), blockquote: () => chain.toggleBlockquote().run() })[cmd]?.();
});
async function loadInitiatives() {
  const { initiatives } = await fetch('/api/v1/initiatives').then(r => r.json());
  document.getElementById('initiatives').innerHTML = initiatives.length
    ? initiatives.map(i => '<div class="card" style="margin-top:10px;"><div style="font-size:14px;font-weight:600;">' + esc(i.title) +
      '</div><div class="l">stage <strong>' + esc(i.stage) + '</strong> · priority ' + esc(i.priority) + ' · ' + esc(i.created_at) + '</div></div>').join('')
    : '<div class="card"><div class="l">No initiatives yet — draft the first one above.</div></div>';
}
document.getElementById('submit-initiative').addEventListener('click', async () => {
  const promptText = editorText().trim();
  if (!promptText) { status('Write a requirement first.'); return; }
  status('Classifying and storing…');
  const res = await fetch('/api/v1/initiatives', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ promptText, promptDoc: editorDoc(), priority: document.getElementById('priority').value }) });
  const body = await res.json();
  if (!res.ok) { status('Blocked: ' + (body.error ?? res.status)); return; }
  status('Draft initiative stored · classification: ' + body.dataClass);
  if (editor) editor.commands.clearContent(true); else document.getElementById('editor').innerText = '';
  loadInitiatives();
});
loadInitiatives();
</script>
</body>
</html>`;
}
