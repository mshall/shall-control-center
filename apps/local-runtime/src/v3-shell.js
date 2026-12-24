import {
  renderVanthorLockup, renderVanthorSymbol, vanthorBrandCss,
  logoMotionHeadScript, logoMotionClientScript, themeQuickControlState, languageQuickControlState,
} from './logoMotion.js';

function escapeAttribute(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// V6.5 quick controls live in the sidebar brand row (never in the topbar or the
// native titlebar strip). The rules ship with the shell so the shared v3 style
// sheet stays untouched; the collapsed desktop rail becomes a 2x2 grid (72px
// wide) that holds the mark, collapse button, theme button and language button
// without horizontal spill. Mobile drawers always use the wide brand-row layout.
const QUICK_CONTROL_CSS = `
/* V6.5 brand-row quick controls (theme / language). */
.side-head { flex-wrap: wrap; row-gap: 6px; padding-top: 2px; padding-top: max(2px, env(safe-area-inset-top, 0px)); }
.brand-cluster { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; flex-wrap: wrap; row-gap: 6px; }
.brand-quick-controls { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; max-width: 100%; }
.icon-btn.brand-quick { display: inline-grid; place-items: center; flex: 0 0 36px; width: 36px; min-width: 36px; height: 36px; min-height: 36px; padding: 0; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--text); line-height: 1; }
.icon-btn.brand-quick:hover { background: var(--surface-2); border-color: var(--line-strong); color: var(--text); }
.icon-btn.brand-quick:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.brand-quick-glyph { display: block; font-size: 16px; line-height: 1; }
@media (min-width: 981px) {
  .v3-app.collapsed .sidebar { width: 72px; flex-basis: 72px; padding-inline: 2px; }
  .v3-app.collapsed .side-head { position: relative; display: block; padding: 2px 0 6px; }
  .v3-app.collapsed .brand-cluster { display: grid; grid-template-columns: 32px 32px; grid-template-rows: 32px 32px; gap: 4px 3px; justify-content: center; align-items: center; }
  .v3-app.collapsed .brand { grid-column: 1; grid-row: 1; justify-self: center; }
  .v3-app.collapsed .brand-compact .vanthor-logo { height: 28px; width: 28px; }
  .v3-app.collapsed .brand-quick-controls { grid-column: 1 / -1; grid-row: 2; display: flex; flex-direction: row; justify-content: center; gap: 3px; }
  .v3-app.collapsed .icon-btn.brand-quick { flex: 0 0 32px; width: 32px; min-width: 32px; height: 32px; min-height: 32px; border-radius: 9px; }
  .v3-app.collapsed #v3-collapse { position: absolute; top: 2px; right: 0; }
}
`;

// The logo-motion helper cycles System -> Light -> Dark. The shell quick
// control is the requested immediate light/dark toggle, so its dark label
// names Light as the next state while keeping the helper's localized labels.
function themeQuickState(theme, locale) {
  const state = themeQuickControlState({ preference: theme, locale });
  if (theme !== 'dark') return state;
  const group = locale === 'ar' ? 'المظهر' : 'Theme';
  const label = state.options.find((option) => option.value === 'dark')?.label ?? state.label;
  const nextLabel = state.options.find((option) => option.value === 'light')?.label ?? state.nextLabel;
  return {
    ...state,
    next: 'light',
    nextLabel,
    ariaLabel: locale === 'ar' ? `${group}: ${label}. التبديل إلى ${nextLabel}.` : `${group}: ${label}. Activate to switch to ${nextLabel}.`,
    title: `${group}: ${label}`,
  };
}

// Vanthor — V3.0 premium conversation workspace shell.
// Static skeleton; the same authenticated runtime APIs power this shell and
// the legacy dashboard at "/". Styles/client are served from separate files
// so the browser script can be checked independently with node --check.
export function renderV3Shell({ brand, locale = 'en', theme = 'light' } = {}) {
  const name = brand?.appName ?? 'Vanthor';
  const lang = locale === 'ar' ? 'ar' : 'en';
  const initialTheme = theme === 'dark' ? 'dark' : 'light';
  const brandLabel = lang === 'ar' ? 'فانثور' : 'Vanthor';
  // The canonical product title is exactly Vanthor; custom runtime brand
  // overrides (data/brand.json) keep their existing "— Workspace" suffix.
  const documentTitle = name === 'Vanthor' ? 'Vanthor' : `${name} — Workspace`;
  const description = name === 'Vanthor' ? 'Vanthor — The Unified AI Operating Platform' : (brand?.tagline || 'Vanthor — The Unified AI Operating Platform');
  const quickTheme = themeQuickState(initialTheme, lang);
  const quickLocale = languageQuickControlState({ preference: lang, locale: lang });
  const quickGroupLabel = lang === 'ar' ? 'المظهر واللغة' : 'Appearance and language';
  return `<!doctype html>
<html lang="${lang}" data-theme="${initialTheme}"${lang === 'ar' ? ' dir="rtl"' : ''}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
<meta name="color-scheme" content="light dark" />
<meta name="description" content="${escapeAttribute(description)}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${escapeAttribute(name)}" />
<meta property="og:title" content="${escapeAttribute(name)}" />
<meta property="og:description" content="${escapeAttribute(description)}" />
<meta property="og:image" content="/assets/vanthor/social/og-1200x630.png" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escapeAttribute(name)}" />
<meta name="twitter:description" content="${escapeAttribute(description)}" />
<meta name="twitter:image" content="/assets/vanthor/social/og-1200x630.png" />
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#F4F3EF" />
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141614" />
<title>${escapeAttribute(documentTitle)}</title>
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="icon" href="/assets/vanthor/favicon/favicon.ico" sizes="any" />
<link rel="icon" type="image/png" sizes="32x32" href="/assets/vanthor/favicon/favicon-32.png" />
<link rel="apple-touch-icon" sizes="180x180" href="/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png" />
<link rel="stylesheet" href="/v3/style.css" />
<style>${vanthorBrandCss()}</style>
<style>${QUICK_CONTROL_CSS}</style>
<script>${logoMotionHeadScript()}</script>
<script>
(function () {
  try {
    const saved = localStorage.getItem('shall.v3.theme');
    const allowed = ['light','dark','system','midnight','high-contrast'];
    const pref = saved && allowed.includes(saved) ? saved : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const resolved = pref === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : pref;
    document.documentElement.dataset.themePreference = pref;
    document.documentElement.dataset.theme = resolved;
    const color = resolved === 'midnight' ? '#0b1020' : resolved === 'high-contrast' ? '#000000' : resolved === 'dark' ? '#141614' : '#F4F3EF';
    let themeMetas = [];
    try { themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')]; } catch { /* minimal test harness */ }
    if (!themeMetas.length) { const meta = document.querySelector('meta[name="theme-color"]'); if (meta) themeMetas = [meta]; }
    for (const meta of themeMetas) meta.setAttribute('content', color);
  } catch { document.documentElement.dataset.theme = 'light'; }
})();
</script>
</head>
<body>
<a class="skip-link" href="#v3-view" data-i18n="skipToContent">Skip to content</a>
<div id="v3-app" class="v3-app">
  <aside id="v3-sidebar" class="sidebar" aria-label="Workspace navigation">
    <div class="side-head">
      <div class="brand-cluster">
        <a class="brand" href="/v3">
          <span class="brand-wordmark">${renderVanthorLockup({ layout: 'horizontal', title: brandLabel, className: 'brand-lockup' })}</span>
          <span class="brand-compact">${renderVanthorSymbol({ title: brandLabel, decorative: true, className: 'brand-symbol' })}</span>
        </a>
        <div id="v3-quick-controls" class="brand-quick-controls" role="group" aria-label="${escapeAttribute(quickGroupLabel)}">
          <button type="button" class="icon-btn brand-quick" id="v3-quick-theme" data-quick-theme aria-label="${escapeAttribute(quickTheme.ariaLabel)}" title="${escapeAttribute(quickTheme.title)}"><span class="brand-quick-glyph" aria-hidden="true">◐</span></button>
          <button type="button" class="icon-btn brand-quick" id="v3-quick-locale" data-quick-locale aria-label="${escapeAttribute(quickLocale.ariaLabel)}" title="${escapeAttribute(quickLocale.title)}"><span class="brand-quick-glyph" aria-hidden="true">ع</span></button>
        </div>
      </div>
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
      <span id="v3-theme-toggle" hidden aria-hidden="true"></span>
    </div>
  </aside>
  <div id="v3-scrim" class="scrim" hidden></div>
  <main id="v3-main" class="main">
    <header id="v3-header" class="topbar">
      <button class="icon-btn mobile-only" id="v3-menu" aria-label="Open navigation" aria-controls="v3-sidebar" aria-expanded="false">☰</button>
      <span class="topbar-mobile-logo">${renderVanthorSymbol({ title: brandLabel, decorative: true, className: 'mobile-brand-symbol' })}</span>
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
        <button class="icon-btn" id="v3-palette-open" title="Command palette (⌘K)" aria-label="Open command palette (⌘K)">⌘K</button>
      </div>
    </header>
    <section id="v3-view" class="view" aria-live="polite"></section>
    <div id="v3-composer-wrap" class="composer-wrap">
      <div class="composer" id="v3-composer">
        <div id="v3-attach-chips" class="attach-chips"></div>
        <textarea id="v3-input" rows="1" placeholder="Message Vanthor…  / for commands, ⇧↵ for a new line" data-i18n-placeholder="composerPlaceholder" aria-label="Message Vanthor" autocapitalize="sentences"></textarea>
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
      <div class="composer-note">Vanthor keeps execution and evidence on this Mac. Local-first · zero additional spend by default.</div>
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
<noscript>Vanthor requires JavaScript. The legacy dashboard remains available at <a href="/">/</a>.</noscript>
<script>${logoMotionClientScript()}</script>
<script type="module" src="/v3/client.js"></script>
</body>
</html>`;
}
