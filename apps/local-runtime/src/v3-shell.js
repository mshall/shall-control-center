import { readFileSync } from 'node:fs';
import { renderShallLogo, shallLogoCss } from '../../../brand/shall-53B/shall-logo.js';
import { renderLogoMotionSvg, logoMotionCss, logoMotionVariantCss, logoMotionHeadScript, logoMotionClientScript } from './logoMotion.js';
const SHALL_LOGO_LIGHT_SVG = readFileSync(new URL('../../../brand/shall-53B/shall-53B-logo-light.svg', import.meta.url), 'utf8');
const SHALL_LOGO_DARK_SVG = readFileSync(new URL('../../../brand/shall-53B/shall-53B-logo-dark.svg', import.meta.url), 'utf8');
const SHALL_LOGO_MARK_SVG = readFileSync(new URL('../../../brand/shall-53B/shall-53B-mark.svg', import.meta.url), 'utf8');
// Shall Control Center — V3.0 premium conversation workspace shell.
// Static skeleton; the same authenticated runtime APIs power this shell and
// the legacy dashboard at "/". Styles/client are served from separate files
// so the browser script can be checked independently with node --check.
export function renderV3Shell({ brand } = {}) {
  const name = brand?.appName ?? 'Shall Control Center';
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#f6f2eb" />
<title>${name} — Workspace</title>
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="icon" type="image/png" sizes="32x32" href="/assets/brand/favicon-32.png" />
<link rel="icon" type="image/png" sizes="16x16" href="/assets/brand/favicon-16.png" />
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon-180.png" />
<link rel="stylesheet" href="/v3/style.css" />
<style>${shallLogoCss()}${logoMotionCss()}${logoMotionVariantCss()}</style>
<script>${logoMotionHeadScript()}</script>
<script>
(function () {
  try {
    const saved = localStorage.getItem('shall.v3.theme');
    const allowed = ['light','dark','system','midnight','high-contrast'];
    const pref = saved && allowed.includes(saved) ? saved : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.dataset.themePreference = pref;
    document.documentElement.dataset.theme = pref === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : pref;
  } catch { document.documentElement.dataset.theme = 'light'; }
})();
</script>
</head>
<body>
<a class="skip-link" href="#v3-view" data-i18n="skipToContent">Skip to content</a>
<div id="v3-app" class="v3-app">
  <aside id="v3-sidebar" class="sidebar" aria-label="Workspace navigation">
    <div class="side-head">
      <a class="brand" href="/v3">
        <span class="brand-wordmark">${renderLogoMotionSvg(SHALL_LOGO_LIGHT_SVG, { idPrefix: 'shall-lm-brand-light', variant: 'light', label: 'Shall' })}${renderLogoMotionSvg(SHALL_LOGO_DARK_SVG, { idPrefix: 'shall-lm-brand-dark', variant: 'dark', decorative: true })}${renderLogoMotionSvg(SHALL_LOGO_DARK_SVG, { idPrefix: 'shall-lm-brand-dark', variant: 'dark', decorative: true })}<span hidden aria-hidden="true" data-shall-logo-static-fallback>${renderShallLogo({ variant: 'full', size: 'md', height: 30, theme: 'light', customAssets: brand?.logo?.assets })}</span></span>
        <span class="brand-compact">${renderLogoMotionSvg(SHALL_LOGO_MARK_SVG, { idPrefix: 'shall-lm-brand-mark', variant: 'mark', decorative: true })}</span>
      </a>
      <button class="icon-btn" id="v3-collapse" title="Collapse sidebar (⌘B)" aria-label="Collapse sidebar (⇤)">⇤</button>
    </div>
    <nav id="v3-primary-tabs" class="primary-tabs" aria-label="Primary experience"></nav>
    <button class="new-chat" id="v3-new-chat"><span aria-hidden="true">＋</span> <span data-i18n="newChat">New chat</span> <kbd>⌘N</kbd></button>
    <button class="side-search" id="v3-search-open"><span aria-hidden="true">⌕</span> <span data-i18n="search">Search</span> <kbd>⌘K</kbd></button>
    <nav id="v3-nav" class="side-nav" aria-label="Primary"></nav>
    <div class="side-section">
      <div class="side-label" data-i18n="projects">Projects</div>
      <div id="v3-projects" class="project-list"></div>
    </div>
    <div class="side-section grow">
      <div class="side-label" data-i18n="recents">Recents</div>
      <div id="v3-conversations" class="conversation-list" role="navigation" aria-label="Recent conversations" tabindex="0"></div>
    </div>
    <div class="side-foot">
      <div class="avatar" aria-hidden="true">O</div>
      <div class="side-user"><strong>Owner</strong><span id="v3-host-state" data-i18n="localWorkspace">Local workspace</span></div>
      <button class="icon-btn" id="v3-theme-toggle" title="Toggle theme" aria-label="Toggle theme (◐)">◐</button>
    </div>
  </aside>
  <div id="v3-scrim" class="scrim" hidden></div>
  <main id="v3-main" class="main">
    <header id="v3-header" class="topbar">
      <button class="icon-btn mobile-only" id="v3-menu" aria-label="Open navigation">☰</button>
      <span class="topbar-mobile-logo">${renderLogoMotionSvg(SHALL_LOGO_MARK_SVG, { idPrefix: 'shall-lm-mobile-mark', variant: 'mark', decorative: true })}</span>
      <div class="topbar-title">
        <h1 id="v3-view-title">Chat</h1>
        <div id="v3-view-subtitle" class="subtitle">Think, delegate and verify in one calm workspace</div>
      </div>
      <div class="topbar-controls">
        <label class="sr-only" for="v3-mode-select">Experience mode</label>
        <select id="v3-mode-select" class="soft-select mode-select" title="Experience mode">
          <option value="simple">Simple</option>
          <option value="professional">Professional</option>
          <option value="command">Command Center</option>
        </select>
        <label class="sr-only" for="v3-project-select">Project</label>
        <select id="v3-project-select" class="soft-select" title="Project"></select>
        <label class="sr-only" for="v3-agent-select">Agent</label>
        <select id="v3-agent-select" class="soft-select" title="Agent"><option value="">Automatic agent</option></select>
        <button class="icon-btn" id="v3-panel-toggle" title="Toggle context panel" aria-label="Toggle context panel (◧)">◧</button>
        <button class="icon-btn" id="v3-palette-open" title="Command palette (⌘K)">⌘K</button>
      </div>
    </header>
    <section id="v3-view" class="view" aria-live="polite"></section>
    <div id="v3-composer-wrap" class="composer-wrap">
      <div class="composer" id="v3-composer">
        <div id="v3-attach-chips" class="attach-chips"></div>
        <textarea id="v3-input" rows="1" placeholder="Message Shall…  / for commands, ⇧↵ for a new line" data-i18n-placeholder="composerPlaceholder" aria-label="Message Shall" autocapitalize="sentences"></textarea>
        <div class="composer-bar">
          <div class="composer-left">
            <label class="tool-btn" title="Attach files">
              <span aria-hidden="true">＋</span><span class="sr-only">Attach files</span>
              <input id="v3-files" type="file" multiple hidden />
            </label>
            <select id="v3-mode" class="plain-select" title="Execution mode" aria-label="Execution mode">
              <option value="ask">Ask</option><option value="think">Think</option><option value="plan">Plan</option>
              <option value="execute">Execute</option><option value="review">Review</option><option value="research">Research</option>
              <option value="discuss">Discuss</option><option value="autonomous">Autonomous</option>
            </select>
            <select id="v3-model" class="plain-select" title="Model" aria-label="Model">
              <option value="">AUTO — Recommended automatic routing</option>
            </select>
            <select id="v3-permission" class="plain-select permission-select" title="Permissions" aria-label="Permissions">
              <option value="auto">Auto</option>
              <option value="manual">Manual</option>
              <option value="full_admin">Full Admin Access</option>
            </select>
            <span id="v3-permission-status" class="permission-status small muted" role="status" aria-live="polite"></span>
            <button type="button" class="btn small ghost" id="v3-permission-revoke" hidden>Revoke</button>
          </div>
          <div class="composer-right">
            <span id="v3-composer-status" class="composer-status" role="status"></span>
            <button class="send-btn" id="v3-send" title="Send (↵)" aria-label="Send">↑</button>
          </div>
        </div>
        <div id="v3-schedule-row" class="schedule-row" hidden>
          <label>Run <select id="v3-queue-mode" class="plain-select"><option value="now">now</option><option value="backlog">add to backlog</option><option value="schedule">schedule for later</option></select></label>
          <input id="v3-schedule-at" type="datetime-local" aria-label="Schedule date and time" />
        </div>
      </div>
      <div class="composer-note">Shall keeps execution and evidence on this Mac. Local-first · zero additional spend by default.</div>
    </div>
  </main>
  <aside id="v3-panel" class="context-panel" aria-label="Context panel" hidden>
    <div class="panel-head"><strong>Context</strong><button class="icon-btn" id="v3-panel-close" aria-label="Close context panel">✕</button></div>
    <div id="v3-panel-body" class="panel-body"></div>
  </aside>
</div>
<nav id="v3-bottom" class="bottom-nav" aria-label="Mobile navigation">
  <button data-view="chat" class="active"><span aria-hidden="true">◌</span><span>Chat</span></button>
  <button data-view="backlog"><span aria-hidden="true">☰</span><span>Backlog</span></button>
  <button data-view="progress"><span aria-hidden="true">◔</span><span>Progress</span></button>
  <button data-view="actions"><span aria-hidden="true">◉</span><span>Actions</span><i id="v3-bottom-action-dot" class="dot" hidden></i></button>
  <button data-view="more"><span aria-hidden="true">…</span><span>More</span></button>
</nav>
<div id="v3-modal" class="modal-overlay" hidden>
  <div id="v3-modal-box" class="modal" role="dialog" aria-modal="true" aria-labelledby="v3-modal-title" tabindex="-1"></div>
</div>
<div id="v3-palette" class="palette-overlay" hidden>
  <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
    <div class="palette-input-row"><span aria-hidden="true">⌕</span><input id="v3-palette-input" placeholder="Search actions, views, conversations…" aria-label="Search commands" autocomplete="off" aria-controls="v3-palette-list" aria-autocomplete="list" /><kbd>esc</kbd></div>
    <div id="v3-palette-list" class="palette-list"></div>
    <div id="v3-palette-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
  </div>
</div>
<div id="v3-toast" class="toast" role="status" aria-live="polite" aria-atomic="true" hidden></div>
<noscript>Shall requires JavaScript. The legacy dashboard remains available at <a href="/">/</a>.</noscript>
<script>${logoMotionClientScript()}</script>
<script type="module" src="/v3/client.js"></script>
</body>
</html>`;
}
