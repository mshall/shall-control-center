// Branded shell renderer — premium first-run experience (spec §17, §79, §127).
// Light theme default; dark via prefers-color-scheme. No fabricated metrics:
// numbers come from /api/v1/state/summary at runtime.
export function renderShell({ brand }) {
  const c = brand.colors;
  return /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${brand.appName}</title>
<meta name="description" content="${brand.tagline}" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" content="${c.light.accent}" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<style>
  :root {
    --bg: ${c.light.background}; --surface: ${c.light.surface}; --text: ${c.light.text};
    --muted: ${c.light.muted}; --accent: ${c.light.accent}; --border: ${c.light.border};
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: ${c.dark.background}; --surface: ${c.dark.surface}; --text: ${c.dark.text};
      --muted: ${c.dark.muted}; --accent: ${c.dark.accent}; --border: ${c.dark.border};
    }
  }
  * { box-sizing: border-box; margin: 0; }
  body { font-family: ${brand.typography.fontFamily}; background: var(--bg); color: var(--text); min-height: 100vh; }
  header { display: flex; align-items: center; gap: 12px; padding: 20px 28px; border-bottom: 1px solid var(--border); }
  header h1 { font-size: 18px; font-weight: 650; letter-spacing: -0.01em; }
  header .tag { color: var(--muted); font-size: 13px; margin-left: auto; }
  main { max-width: 1080px; margin: 0 auto; padding: 32px 28px 64px; }
  .hero h2 { font-size: 30px; letter-spacing: -0.02em; margin-bottom: 6px; }
  .hero p { color: var(--muted); font-size: 15px; max-width: 640px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; margin-top: 28px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 16px 18px; }
  .card .n { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; }
  .card .l { color: var(--muted); font-size: 12.5px; margin-top: 2px; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 28px; }
  .btn { display: inline-flex; align-items: center; gap: 8px; padding: 10px 16px; border-radius: 10px;
         border: 1px solid var(--border); background: var(--surface); color: var(--text);
         font-size: 14px; font-weight: 550; text-decoration: none; cursor: pointer; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .policy { margin-top: 30px; font-size: 12.5px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 16px; line-height: 1.7; }
  .policy code { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 1px 6px; }
  #status { margin-top: 22px; font-size: 13px; color: var(--muted); }
  .badge { display: inline-block; font-size: 11.5px; font-weight: 650; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
  .badge.ok { color: #0a7d3b; border-color: #0a7d3b55; background: #0a7d3b14; }
  .badge.warn { color: #b25e00; border-color: #b25e0055; background: #b25e0014; }
  .badge.info { color: var(--accent); }
  details.steps { margin-top: 8px; font-size: 13px; }
  details.steps summary { cursor: pointer; font-weight: 600; color: var(--accent); }
  details.steps ol { margin: 8px 0 0 18px; line-height: 1.8; }
  .int-card code, details.steps code { background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 1px 6px; font-size: 12.5px; }
  .int-card .vendor { color: var(--muted); font-size: 12px; }
  .int-card .title-row { display: flex; align-items: flex-start; gap: 8px; justify-content: space-between; }
  .int-card .n { font-size: 15.5px; font-weight: 650; }
  .int-card .l { margin-top: 6px; line-height: 1.6; }
  .int-card .refresh { margin-top: 10px; padding: 5px 12px; font-size: 12.5px; }
  .int-card a { color: var(--accent); }
</style>
</head>
<body>
<header>
  ${brand.logoSvg}
  <h1>${brand.appName}</h1>
  <span class="tag">${brand.tagline}</span>
</header>
<main>
  <section class="hero">
    <h2>Welcome back.</h2>
    <p>Local-first engineering orchestration across your AI subscriptions, local models and connected devices. Zero additional spending by default.</p>
  </section>
  <div class="grid" id="metrics"></div>
  <div class="actions">
    <a class="btn primary" id="cockpit" href="#">Open Engineering Cockpit</a>
    <a class="btn" href="/api/v1/state/summary" target="_blank" rel="noopener">Platform State (JSON)</a>
    <a class="btn" href="/api/v1/readiness" target="_blank" rel="noopener">Readiness</a>
  </div>
  <div id="status">Loading verified platform state…</div>
  <div class="card" id="onboarding" style="margin-top:22px;display:none;">
    <div style="font-size:14px;font-weight:650;margin-bottom:8px;">Setup checklist</div>
    <ul id="onboarding-list" style="list-style:none;padding:0;font-size:13.5px;line-height:2;"></ul>
  </div>
  <h3 style="margin-top:36px;font-size:16px;">Command Center</h3>
  <div class="card" style="margin-top:14px;">
    <div id="toolbar" style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">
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
    <div id="editor" style="min-height:120px;border:1px solid var(--border);border-radius:10px;padding:12px;font-size:14px;line-height:1.6;outline:none;"></div>
    <div style="display:flex;align-items:center;gap:12px;margin-top:12px;">
      <button class="btn primary" id="submit-initiative">Submit as draft initiative</button>
      <span id="composer-status" style="font-size:12.5px;color:var(--muted);"></span>
    </div>
  </div>
  <div id="initiatives" style="margin-top:14px;"></div>
  <h3 style="margin-top:36px;font-size:16px;">Local Models</h3>
  <div class="grid" id="models" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr));"></div>

  <h3 style="margin-top:40px;font-size:16px;">Integrations — AI Providers</h3>
  <p style="color:var(--muted);font-size:13px;margin-top:6px;">Connect your commercial LLM subscriptions. Status is live-checked against the actual CLIs — nothing is assumed.</p>
  <div class="grid" id="llm-providers" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));margin-top:14px;"></div>

  <h3 style="margin-top:40px;font-size:16px;">Integrations — Cloud Providers</h3>
  <div class="grid" id="cloud-providers" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));margin-top:14px;"></div>

  <h3 style="margin-top:40px;font-size:16px;">Remote Access</h3>
  <div class="card int-card" id="remote-access" style="margin-top:14px;"></div>

  <h3 style="margin-top:40px;font-size:16px;">Storage Integrations</h3>
  <div class="grid" id="storage" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));margin-top:14px;"></div>

  <section class="policy" id="policy"></section>
</main>
<script>
fetch('/api/v1/state/summary').then(r => r.json()).then(s => {
  document.getElementById('cockpit').href = s.cockpit;
  const items = [
    ['Projects', s.projects], ['Devices', s.devices], ['Providers', s.providers],
    ['Models', s.models], ['Work items', s.workItems], ['Pending approvals', s.pendingApprovals],
  ];
  document.getElementById('metrics').innerHTML = items.map(([l, n]) =>
    '<div class="card"><div class="n">' + n + '</div><div class="l">' + l + '</div></div>').join('');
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

fetch('/api/v1/models').then(r => r.json()).then(({ models }) => {
  const el = document.getElementById('models');
  if (!models.length) { el.innerHTML = '<div class="card"><div class="l">No models in the catalog yet. Discovery lands with Phase 13.</div></div>'; return; }
  el.innerHTML = models.map(m => {
    const inst = (m.installations || []).map(i => i.engine + ' on ' + i.device_id).join(', ');
    const meta = [m.source, m.quantization, m.context_window ? (m.context_window / 1024) + 'k ctx' : null].filter(Boolean).join(' · ');
    const score = m.latestScore && m.latestScore.total != null ? 'score ' + m.latestScore.total.toFixed(1) : 'not yet benchmarked';
    return '<div class="card"><div class="n" style="font-size:17px;">' + m.identifier + '</div>' +
      '<div class="l">' + meta + '</div>' +
      '<div class="l" style="margin-top:6px;">lifecycle <strong>' + m.lifecycle + '</strong> · ' + score + (inst ? '<br>' + inst : '') + '</div></div>';
  }).join('');
}).catch(() => { document.getElementById('models').innerHTML = '<div class="card"><div class="l">Model catalog unavailable.</div></div>'; });

// --- Integrations Center ---
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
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
      : '<details class="steps"><summary>How to connect</summary><ol>' + p.loginSteps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol></details>') +
    (p.note ? '<div class="l" style="font-size:12px;color:var(--muted);margin-top:8px;">' + esc(p.note) + '</div>' : '') +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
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
  panel.innerHTML = '<div class="l" style="font-size:12.5px;color:var(--muted);">Launching the provider\'s sign-in flow…</div>';
  const render = (s) => {
    if (s.status === 'idle' || !s.status) { panel.innerHTML = ''; return; }
    if (s.status === 'waiting') {
      panel.innerHTML = '<div class="card" style="background:var(--bg);padding:12px 14px;">' +
        '<div style="font-size:13px;font-weight:600;">1. ' + (s.authUrl
          ? 'Open the sign-in page: <a href="' + esc(s.authUrl) + '" target="_blank" rel="noopener">' + esc(s.authUrl.slice(0, 70)) + '…</a>'
          : 'Waiting for the provider to print its sign-in link…') + '</div>' +
        (s.deviceCode ? '<div style="font-size:13px;margin-top:6px;">2. Enter this device code: <code style="font-size:16px;font-weight:700;">' + esc(s.deviceCode) + '</code></div>' : '') +
        '<div class="l" style="font-size:12px;color:var(--muted);margin-top:6px;">' + esc(s.hint ?? '') + '</div></div>';
    } else if (s.status === 'done') {
      panel.innerHTML = '<div class="l" style="font-size:13px;color:#0a7d3b;font-weight:600;">Sign-in completed — verifying…</div>';
    } else {
      panel.innerHTML = '<div class="l" style="font-size:12.5px;color:#b25e00;">Sign-in flow ended without success. You can try again or use the manual steps above.' +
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
loadIntegrations();

// PWA service worker (offline shell; API calls always live).
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Onboarding checklist — hidden when everything is done.
fetch('/api/v1/onboarding/status').then(r => r.json()).then(({ complete, checks }) => {
  if (complete) return;
  const box = document.getElementById('onboarding');
  box.style.display = 'block';
  document.getElementById('onboarding-list').innerHTML = checks.map(x =>
    '<li>' + (x.done ? '✅' : '⬜') + ' ' + x.label +
    (x.done ? '' : ' <span style="color:var(--muted);">— ' + x.evidence + '</span>') + '</li>').join('');
}).catch(() => {});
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
    // Offline first-run fallback: contenteditable plane, same submit path.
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
    ? initiatives.map(i => '<div class="card" style="margin-top:10px;"><div style="font-size:14px;font-weight:600;">' + i.title +
      '</div><div class="l">stage <strong>' + i.stage + '</strong> · priority ' + i.priority + ' · ' + i.created_at + '</div></div>').join('')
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
