// Shall Control Center — V6.2 canonical settings registry (pure module).
//
// This file has no imports and performs no I/O. It can be imported by the local
// runtime, by the v3 browser client (once served as a module) and by tests.
//
// Canonical hash deep links: #settings/<section-id>[/<setting-id>]
// Values live in three explicit scope layers (owner → workspace → project).
// `restrictOnly` settings can never be elevated above their default ceiling:
// narrower scopes may only confirm or tighten the effective value.

export const SETTINGS_SCHEMA_VERSION = 1;

export const SETTINGS_SCOPES = Object.freeze(['owner', 'workspace', 'project']);

export const CANONICAL_SECTION_IDS = Object.freeze([
  'general-desktop',
  'appearance-accessibility',
  'workspaces-projects',
  'chat-composer',
  'keyboard-shortcuts',
  'queue-execution',
  'ai-models-agents',
  'permissions-privacy-security',
  'integrations-plugins',
  'remote-control-devices',
  'notifications-automations',
  'code-game-studio',
  'storage-backup-recovery',
  'usage-costs',
  'about-advanced',
]);

const ALL_SCOPES = ['owner', 'workspace', 'project'];
const OWNER_ONLY = ['owner'];

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Canonical sections
// ---------------------------------------------------------------------------

export const SETTINGS_SECTIONS = deepFreeze([
  {
    id: 'general-desktop',
    title: 'General & Desktop',
    description: 'Language, experience mode, primary workspace tab, sidebar layout and app installation.',
    aliases: ['general', 'desktop', 'general-and-desktop', 'preferences'],
    keywords: ['language', 'locale', 'direction', 'rtl', 'arabic', 'english', 'experience mode', 'sidebar', 'desktop', 'install', 'pwa'],
  },
  {
    id: 'appearance-accessibility',
    title: 'Appearance & Accessibility',
    description: 'Theme, contrast, motion, text size and interface density.',
    aliases: ['appearance', 'accessibility', 'appearance-and-accessibility', 'theme', 'themes', 'a11y'],
    keywords: ['theme', 'color', 'colour', 'dark', 'light', 'contrast', 'motion', 'font', 'text size', 'density', 'accessibility', 'a11y'],
  },
  {
    id: 'workspaces-projects',
    title: 'Workspaces & Projects',
    description: 'Default workspace and project, archived visibility and project safeguards.',
    aliases: ['workspaces', 'projects', 'workspace', 'project', 'workspaces-and-projects'],
    keywords: ['workspace', 'project', 'default', 'archived', 'restore', 'delete', 'confirmation'],
  },
  {
    id: 'chat-composer',
    title: 'Chat & Composer',
    description: 'Composer behaviour, default execution mode and draft handling.',
    aliases: ['chat', 'composer', 'chat-and-composer', 'prompt'],
    keywords: ['chat', 'composer', 'enter', 'submit', 'draft', 'execution mode', 'ask', 'plan', 'execute'],
  },
  {
    id: 'keyboard-shortcuts',
    title: 'Keyboard Shortcuts',
    description: 'Shortcut enablement and presentation. Bindings and command ownership live in the shortcut command registry (w26 shortcuts.js).',
    aliases: ['keyboard', 'shortcuts', 'keyboard-and-shortcuts', 'keybindings', 'hotkeys', 'keys'],
    keywords: ['keyboard', 'shortcuts', 'hotkeys', 'keybindings', 'keys', 'palette', 'hints'],
  },
  {
    id: 'queue-execution',
    title: 'Queue & Execution',
    description: 'Prompt queue defaults, concurrency limits, recovery and parallel execution.',
    aliases: ['queue', 'execution', 'queue-and-execution', 'runs', 'scheduler'],
    keywords: ['queue', 'execution', 'scheduler', 'run now', 'backlog', 'schedule', 'concurrency', 'parallel', 'recovery'],
  },
  {
    id: 'ai-models-agents',
    title: 'AI Models & Agents',
    description: 'Default model, local-model sync, agent discovery and review preferences.',
    aliases: ['ai', 'models', 'agents', 'ai-models-and-agents', 'models-and-agents', 'model', 'agent'],
    keywords: ['ai', 'model', 'models', 'agent', 'agents', 'ollama', 'routing', 'discovery', 'workforce', 'review'],
  },
  {
    id: 'permissions-privacy-security',
    title: 'Permissions Privacy & Security',
    description: 'Effective permission mode and capability ceilings, privacy preferences and auto-lock.',
    aliases: ['permissions', 'privacy', 'security', 'permissions-and-privacy', 'permissions-privacy-and-security', 'permission', 'access'],
    keywords: ['permissions', 'privacy', 'security', 'access', 'capabilities', 'full admin', 'grant', 'network', 'lock', 'audit'],
  },
  {
    id: 'integrations-plugins',
    title: 'Integrations & Plugins',
    description: 'Provider connections, discovery consent and plugin policy.',
    aliases: ['integrations', 'plugins', 'integrations-and-plugins', 'providers', 'extensions'],
    keywords: ['integrations', 'plugins', 'providers', 'connections', 'discovery', 'manifest', 'extensions'],
  },
  {
    id: 'remote-control-devices',
    title: 'Remote Control & Devices',
    description: 'Relay, pairing profile defaults, session expiry and trusted devices.',
    aliases: ['remote', 'devices', 'remote-control', 'remote-and-devices', 'remote-control-and-devices', 'pairing'],
    keywords: ['remote', 'control', 'devices', 'pairing', 'relay', 'qr', 'phone', 'mobile', 'trusted', 'revoke'],
  },
  {
    id: 'notifications-automations',
    title: 'Notifications & Automations',
    description: 'In-app and desktop notifications, completion alerts and automation confirmations.',
    aliases: ['notifications', 'automations', 'notifications-and-automations', 'alerts'],
    keywords: ['notifications', 'automations', 'alerts', 'completion', 'schedule', 'confirm'],
  },
  {
    id: 'code-game-studio',
    title: 'Code & Game Studio',
    description: 'Verification, code isolation, and game engine/platform defaults.',
    aliases: ['code', 'game', 'studio', 'code-and-game-studio', 'game-studio', 'code-studio'],
    keywords: ['code', 'game', 'studio', 'worktree', 'verification', 'engine', 'godot', 'unity', 'unreal', 'platforms'],
  },
  {
    id: 'storage-backup-recovery',
    title: 'Storage Backup & Recovery',
    description: 'Automatic backups, schedule and retention for the canonical store.',
    aliases: ['storage', 'backup', 'backups', 'recovery', 'storage-and-backup-recovery', 'backup-recovery'],
    keywords: ['storage', 'backup', 'backups', 'recovery', 'restore', 'retention', 'schedule', 'archive'],
  },
  {
    id: 'usage-costs',
    title: 'Usage & Costs',
    description: '$0-additional-spend ceiling, paid API gate, budget alerts and cost views.',
    aliases: ['usage', 'costs', 'cost', 'usage-and-costs', 'billing', 'spend', 'budget'],
    keywords: ['usage', 'cost', 'costs', 'budget', 'spend', 'paid', 'money', 'zero', 'billing', 'pricing'],
  },
  {
    id: 'about-advanced',
    title: 'About & Advanced',
    description: 'Diagnostics, build information, logging and advanced options.',
    aliases: ['about', 'advanced', 'about-and-advanced', 'diagnostics', 'build'],
    keywords: ['about', 'advanced', 'diagnostics', 'build', 'version', 'logs', 'debug', 'experimental', 'legacy', 'reload'],
  },
]);

// ---------------------------------------------------------------------------
// Setting definitions
// ---------------------------------------------------------------------------

export const SETTINGS_DEFINITIONS = deepFreeze([
  // General & Desktop
  {
    id: 'general.language', sectionId: 'general-desktop', label: 'Language & direction',
    description: 'Language and text direction for the shell. Navigation and core headings translate; detailed form content may remain English.',
    type: 'enum', options: [{ value: 'en', label: 'English' }, { value: 'ar', label: 'العربية (RTL)' }], defaultValue: 'en',
    allowedScopes: OWNER_ONLY, status: 'current', sources: [{ type: 'localStorage', key: 'shall.v3.locale' }],
    keywords: ['language', 'locale', 'direction', 'rtl', 'arabic', 'english', 'translation'],
    aliases: ['language', 'locale', 'direction', 'settingsLanguage', 'shall.v3.locale'],
  },
  {
    id: 'general.experienceMode', sectionId: 'general-desktop', label: 'Experience mode',
    description: 'Controls how much of the navigation is visible. Never changes tasks, access or conversation state.',
    type: 'enum', options: [{ value: 'simple', label: 'Simple' }, { value: 'professional', label: 'Professional' }, { value: 'command', label: 'Command Center' }],
    defaultValue: 'simple', allowedScopes: ALL_SCOPES, status: 'current', sources: [{ type: 'localStorage', key: 'shall.v3.mode' }],
    keywords: ['experience mode', 'navigation', 'simple', 'professional', 'command center', 'density'],
    aliases: ['experience-mode', 'mode', 'experienceMode', 'shall.v3.mode'],
  },
  {
    id: 'general.primaryTab', sectionId: 'general-desktop', label: 'Primary workspace tab',
    description: 'Last primary workspace opened: Chat, Code or Game Studio.',
    type: 'enum', options: [{ value: 'chat', label: 'Chat' }, { value: 'code', label: 'Code' }, { value: 'game', label: 'Game Studio' }],
    defaultValue: 'chat', allowedScopes: OWNER_ONLY, status: 'current', sources: [{ type: 'localStorage', key: 'shall.v3.primaryTab' }],
    keywords: ['primary tab', 'workspace', 'chat', 'code', 'game studio', 'last tab'],
    aliases: ['primary-tab', 'last-tab', 'primaryTab', 'shall.v3.primaryTab'],
  },
  {
    id: 'general.sidebarCollapsed', sectionId: 'general-desktop', label: 'Sidebar collapsed',
    description: 'Desktop sidebar layout preference; the sidebar control remains available in context.',
    type: 'boolean', defaultValue: false, allowedScopes: OWNER_ONLY, status: 'current', sources: [{ type: 'localStorage', key: 'shall.v3.collapsed' }],
    keywords: ['sidebar', 'collapse', 'layout', 'navigation'],
    aliases: ['sidebar', 'collapsed', 'sidebarCollapsed', 'shall.v3.collapsed'],
  },

  // Appearance & Accessibility
  {
    id: 'appearance.theme', sectionId: 'appearance-accessibility', label: 'Theme',
    description: 'Shell colour theme. "System" follows the operating-system light/dark preference.',
    type: 'enum', options: [
      { value: 'system', label: 'System' }, { value: 'light', label: 'Warm light' }, { value: 'dark', label: 'Refined dark' },
      { value: 'midnight', label: 'Midnight' }, { value: 'high-contrast', label: 'High contrast' },
    ],
    defaultValue: 'system', allowedScopes: OWNER_ONLY, status: 'current', sources: [{ type: 'localStorage', key: 'shall.v3.theme' }],
    keywords: ['theme', 'color', 'colour', 'dark', 'light', 'system', 'midnight', 'contrast', 'appearance', 'palette'],
    aliases: ['theme', 'color-theme', 'theme-preference', 'dark-mode', 'light-mode', 'shall.v3.theme', 'shall-theme', 'data-theme-set'],
  },
  {
    id: 'appearance.reduceMotion', sectionId: 'appearance-accessibility', label: 'Reduce motion',
    description: 'Prefer reduced animation in the shell.',
    type: 'boolean', defaultValue: false, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['reduce motion', 'animation', 'motion', 'accessibility'],
    aliases: ['reduce-motion', 'motion'],
  },
  {
    id: 'appearance.fontScale', sectionId: 'appearance-accessibility', label: 'Text size (%)',
    description: 'Text size scale for the interface, as a percentage. Wired to the Settings text-size/zoom control; 75–150, stored on this device.',
    type: 'integer', defaultValue: 100, min: 75, max: 150, allowedScopes: ALL_SCOPES, status: 'current',
    sources: [{ type: 'localStorage', key: 'shall.v3.fontScale' }],
    keywords: ['font', 'text size', 'zoom', 'scale', 'accessibility'],
    aliases: ['font-size', 'text-size', 'zoom'],
  },
  {
    id: 'appearance.density', sectionId: 'appearance-accessibility', label: 'Interface density',
    description: 'Comfortable or compact spacing for the working surface.',
    type: 'enum', options: [{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }],
    defaultValue: 'comfortable', allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['density', 'compact', 'comfortable', 'spacing', 'layout'],
    aliases: ['density', 'compact-mode'],
  },

  // Workspaces & Projects
  {
    id: 'workspaces.defaultWorkspaceId', sectionId: 'workspaces-projects', label: 'Default workspace',
    description: 'Workspace id selected on launch. Empty means no explicit default; the runtime never guesses a workspace.',
    type: 'string', defaultValue: '', maxLength: 128, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['default workspace', 'workspace', 'startup', 'launch', 'default'],
    aliases: ['default-workspace', 'workspace-default'],
  },
  {
    id: 'workspaces.defaultProjectId', sectionId: 'workspaces-projects', label: 'Default project',
    description: 'Project id selected on launch. Empty means no explicit default.',
    type: 'string', defaultValue: '', maxLength: 128, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['default project', 'project', 'startup', 'launch', 'default'],
    aliases: ['default-project', 'project-default'],
  },
  {
    id: 'workspaces.showArchived', sectionId: 'workspaces-projects', label: 'Show archived workspaces',
    description: 'Include archived workspaces in workspace lists so they can be inspected or restored.',
    type: 'boolean', defaultValue: false, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['show archived', 'archived', 'hidden', 'restore', 'workspace'],
    aliases: ['show-archived', 'archived-workspaces'],
  },
  {
    id: 'projects.confirmDelete', sectionId: 'workspaces-projects', label: 'Confirm before deleting a project',
    description: 'Require an explicit confirmation before a project delete action is submitted.',
    type: 'boolean', defaultValue: true, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['confirm', 'delete', 'project', 'safeguard', 'confirmation'],
    aliases: ['confirm-delete', 'project-delete-confirmation'],
  },

  // Chat & Composer
  {
    id: 'chat.sendOnEnter', sectionId: 'chat-composer', label: 'Send with Enter',
    description: 'Enter sends the prompt; Shift+Enter inserts a newline.',
    type: 'boolean', defaultValue: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['enter', 'send', 'newline', 'shortcut', 'composer'],
    aliases: ['send-on-enter', 'enter-to-send'],
  },
  {
    id: 'chat.defaultExecutionMode', sectionId: 'chat-composer', label: 'Default execution mode',
    description: 'Initial mode for a new prompt. Execute and autonomous require broader authority and are capped by the default; an explicit per-prompt choice is still authoritative.',
    type: 'enum', options: [
      { value: 'discuss', label: 'Discuss' }, { value: 'ask', label: 'Ask' }, { value: 'think', label: 'Think' }, { value: 'plan', label: 'Plan' },
      { value: 'research', label: 'Research' }, { value: 'review', label: 'Review' }, { value: 'execute', label: 'Execute' }, { value: 'autonomous', label: 'Autonomous' },
    ],
    defaultValue: 'ask', ranks: { discuss: 0, ask: 0, think: 0, plan: 0, research: 0, review: 0, execute: 1, autonomous: 2 },
    restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['execution mode', 'ask', 'think', 'plan', 'execute', 'review', 'research', 'discuss', 'autonomous', 'permission'],
    aliases: ['execution-mode', 'default-execution-mode', 'chat-mode'],
  },
  {
    id: 'chat.autosaveDrafts', sectionId: 'chat-composer', label: 'Save drafts automatically',
    description: 'Persist unsent composer text locally per project, conversation and tab.',
    type: 'boolean', defaultValue: true, allowedScopes: OWNER_ONLY, status: 'current', sources: [{ type: 'localStorage', prefix: 'shall.v3.draft.' }],
    keywords: ['autosave', 'draft', 'drafts', 'composer', 'recover'],
    aliases: ['autosave-drafts', 'drafts'],
  },

  // Keyboard Shortcuts
  {
    id: 'keyboard.enabled', sectionId: 'keyboard-shortcuts', label: 'Keyboard shortcuts enabled',
    description: 'Enable the shortcut command registry. Individual bindings are owned by the shortcut registry, not duplicated here.',
    type: 'boolean', defaultValue: true, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['keyboard', 'shortcuts', 'hotkeys', 'enable', 'disable'],
    aliases: ['shortcuts-enabled', 'keyboard-enabled'],
  },
  {
    id: 'keyboard.scheme', sectionId: 'keyboard-shortcuts', label: 'Shortcut scheme',
    description: 'Default shortcut preset. A future preset does not replace explicit per-command bindings.',
    type: 'enum', options: [{ value: 'default', label: 'Default' }, { value: 'vim', label: 'Vim' }],
    defaultValue: 'default', allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['scheme', 'keybindings', 'vim', 'preset', 'keyboard'],
    aliases: ['keyboard-scheme', 'keybinding-scheme'],
  },
  {
    id: 'keyboard.showHints', sectionId: 'keyboard-shortcuts', label: 'Show shortcut hints',
    description: 'Show keyboard hint badges next to commands and palette results.',
    type: 'boolean', defaultValue: true, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['hints', 'kbd', 'labels', 'badges', 'shortcut'],
    aliases: ['show-keyboard-hints', 'shortcut-hints'],
  },

  // Queue & Execution
  {
    id: 'queue.defaultMode', sectionId: 'queue-execution', label: 'Default queue mode',
    description: 'Default dispatch choice in the composer: run now, add to backlog or schedule for later.',
    type: 'enum', options: [{ value: 'now', label: 'Run now' }, { value: 'backlog', label: 'Add to backlog' }, { value: 'schedule', label: 'Schedule for later' }],
    defaultValue: 'now', allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['queue', 'run now', 'backlog', 'schedule', 'later', 'composer', 'dispatch'],
    aliases: ['queue-mode', 'default-queue-mode', 'run-mode'],
  },
  {
    id: 'queue.maxConcurrency', sectionId: 'queue-execution', label: 'Maximum concurrent runs',
    description: 'Upper bound on concurrently executing runs. Narrower scopes may only lower the ceiling; the effective value is the most restrictive accepted layer.',
    type: 'integer', defaultValue: 20, min: 1, max: 20, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['concurrency', 'parallel', 'workers', 'ceiling', 'limit', 'queue', 'scheduler'],
    aliases: ['concurrency', 'concurrency-ceiling', 'max-concurrency'],
  },
  {
    id: 'queue.parallelExecution', sectionId: 'queue-execution', label: 'Parallel execution',
    description: 'Allow independent queued work to run in parallel. A narrower scope may disable it.',
    type: 'boolean', defaultValue: true, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['parallel', 'execution', 'concurrent', 'workers', 'queue'],
    aliases: ['parallel-execution'],
  },
  {
    id: 'queue.autoRecovery', sectionId: 'queue-execution', label: 'Automatic run recovery',
    description: 'Allow failed or interrupted runs to be retried by the single scheduler.',
    type: 'boolean', defaultValue: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['recovery', 'retry', 'failed', 'automatic', 'resume', 'queue'],
    aliases: ['auto-recovery', 'retry-failed'],
  },

  // AI Models & Agents
  {
    id: 'ai.defaultModel', sectionId: 'ai-models-agents', label: 'Default model',
    description: 'Model id selected in the composer. Empty means AUTO — recommended policy-bounded routing.',
    type: 'string', defaultValue: '', maxLength: 200, allowedScopes: OWNER_ONLY, status: 'current', sources: [{ type: 'localStorage', key: 'shall.v3.modelId' }],
    keywords: ['model', 'auto', 'routing', 'ollama', 'local', 'default', 'llm'],
    aliases: ['model', 'default-model', 'model-id', 'shall.v3.modelId'],
  },
  {
    id: 'ai.independentReview', sectionId: 'ai-models-agents', label: 'Independent code review',
    description: 'Ask for a second, independent review role on code changes. The related workforce setting is automation.independentCodeReview.',
    type: 'boolean', defaultValue: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['independent', 'review', 'second opinion', 'code review', 'agent'],
    aliases: ['independent-review', 'independent-code-review'],
  },
  {
    id: 'ai.allowDiscoveredModels', sectionId: 'ai-models-agents', label: 'Allow discovered models in automatic routing',
    description: 'Use models discovered from external sources when routing automatically. Local, qualified models remain the default.',
    type: 'boolean', defaultValue: false, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['discovered', 'external', 'models', 'catalog', 'automatic', 'routing'],
    aliases: ['allow-discovered-models', 'discovered-models'],
  },
  {
    id: 'ai.defaultAgent', sectionId: 'ai-models-agents', label: 'Default agent',
    description: 'Agent key or display name used when no explicit agent is chosen. Empty means automatic selection.',
    type: 'string', defaultValue: '', maxLength: 128, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['default agent', 'agent', 'automatic', 'assignment', 'workforce'],
    aliases: ['default-agent', 'agent-selection'],
  },

  // Permissions Privacy & Security
  {
    id: 'permissions.mode', sectionId: 'permissions-privacy-security', label: 'Default permission mode',
    description: 'Auto is policy-bounded; Manual is read, plan and proposal only. Full Admin Access is never a stored default: it requires an explicit, expiring grant and remains outside this setting.',
    type: 'enum', options: [{ value: 'manual', label: 'Manual (read-only)' }, { value: 'auto', label: 'Auto (policy-bounded)' }],
    defaultValue: 'auto', ranks: { manual: 0, auto: 1 }, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'current',
    sources: [{ type: 'localStorage', key: 'shall.v3.permission' }],
    keywords: ['permission', 'permissions', 'mode', 'auto', 'manual', 'full admin', 'access', 'grant'],
    aliases: ['permission-mode', 'permission', 'shall.v3.permission'],
  },
  {
    id: 'permissions.allowedCapabilities', sectionId: 'permissions-privacy-security', label: 'Allowed capabilities',
    description: 'Capability ceiling for agent tools. Narrower scopes may only remove capabilities from the broader effective set.',
    type: 'multi-enum', options: [
      { value: 'read', label: 'Read' }, { value: 'propose', label: 'Propose' }, { value: 'edit', label: 'Edit files' },
      { value: 'test', label: 'Run tests' }, { value: 'network', label: 'Network' }, { value: 'deploy', label: 'Deploy' },
    ],
    defaultValue: ['read', 'propose', 'edit', 'test'], restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['capabilities', 'permissions', 'tools', 'edit', 'test', 'network', 'deploy', 'ceiling'],
    aliases: ['capabilities', 'allowed-tools'],
  },
  {
    id: 'permissions.networkAccess', sectionId: 'permissions-privacy-security', label: 'Allow network access for agents',
    description: 'Allow agent tools to make network requests. Off by default and cannot be enabled by a narrower scope.',
    type: 'boolean', defaultValue: false, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['network', 'internet', 'egress', 'access', 'external', 'tools'],
    aliases: ['network-access', 'network'],
  },
  {
    id: 'permissions.shareDiagnostics', sectionId: 'permissions-privacy-security', label: 'Share diagnostics',
    description: 'Owner opt-in to include diagnostic details when exporting or sharing a report. Nothing is sent automatically.',
    type: 'boolean', defaultValue: false, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['diagnostics', 'sharing', 'telemetry', 'report', 'privacy'],
    aliases: ['share-diagnostics'],
  },
  {
    id: 'security.autoLockMinutes', sectionId: 'permissions-privacy-security', label: 'Auto-lock after idle minutes',
    description: 'Idle minutes before the local workspace locks. Narrower scopes may shorten this timeout but never lengthen it.',
    type: 'integer', defaultValue: 15, min: 1, max: 240, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['lock', 'auto lock', 'idle', 'timeout', 'minutes', 'security'],
    aliases: ['auto-lock', 'lock-timeout'],
  },

  // Integrations & Plugins
  {
    id: 'integrations.autoEnableDiscovered', sectionId: 'integrations-plugins', label: 'Auto-enable discovered agents',
    description: 'Enable newly discovered agents without explicit selection. Off by default and never raised by a scoped override.',
    type: 'boolean', defaultValue: false, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['auto enable', 'discovered', 'agents', 'providers', 'plugins', 'consent'],
    aliases: ['auto-enable-discovered', 'auto-enable'],
  },
  {
    id: 'integrations.shareContentWithExternalProviders', sectionId: 'integrations-plugins', label: 'Share content with external providers',
    description: 'Allow prompt or project content to reach an external provider. Off by default and restricted to narrowing overrides.',
    type: 'boolean', defaultValue: false, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['external', 'content', 'sharing', 'providers', 'privacy', 'data'],
    aliases: ['share-content', 'external-sharing'],
  },
  {
    id: 'plugins.autoUpdate', sectionId: 'integrations-plugins', label: 'Update plugins automatically',
    description: 'Allow installed plugins to update automatically when a compatible version is available.',
    type: 'boolean', defaultValue: false, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['plugin', 'update', 'automatic', 'version', 'install'],
    aliases: ['plugin-auto-update'],
  },
  {
    id: 'plugins.allowUnverified', sectionId: 'integrations-plugins', label: 'Allow unverified plugins',
    description: 'Allow plugins without a verified signature or manifest review. Off by default and restricted to narrowing overrides.',
    type: 'boolean', defaultValue: false, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['unverified', 'unsigned', 'plugin', 'manifest', 'trust', 'permission'],
    aliases: ['allow-unverified-plugins', 'unsigned-plugins'],
  },

  // Remote Control & Devices
  {
    id: 'remote.relayUrl', sectionId: 'remote-control-devices', label: 'Relay address seen by phone',
    description: 'Relay base URL used when building a pairing link or QR code for this device.',
    type: 'string', defaultValue: '', maxLength: 2048, allowedScopes: OWNER_ONLY, status: 'current', sources: [{ type: 'localStorage', key: 'shall.v3.relay' }],
    keywords: ['relay', 'address', 'url', 'phone', 'base', 'remote', 'pairing'],
    aliases: ['relay', 'relay-base', 'relay-address', 'shall.v3.relay'],
  },
  {
    id: 'remote.defaultPairingProfile', sectionId: 'remote-control-devices', label: 'Default pairing profile',
    description: 'Default permission profile proposed for a new pairing code. A per-pairing explicit choice can still be more permissive; this stored default may only narrow.',
    type: 'enum', options: [{ value: 'viewer', label: 'Viewer' }, { value: 'operator', label: 'Operator' }, { value: 'reviewer', label: 'Reviewer' }, { value: 'owner', label: 'Owner' }],
    defaultValue: 'operator', ranks: { viewer: 0, operator: 1, reviewer: 2, owner: 3 }, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['pairing', 'profile', 'permission', 'viewer', 'operator', 'reviewer', 'owner'],
    aliases: ['pair-profile', 'pairing-profile', 'default-pairing-profile'],
  },
  {
    id: 'remote.pairingTtlSeconds', sectionId: 'remote-control-devices', label: 'Pairing code lifetime (seconds)',
    description: 'Short-lived pairing-code lifetime. Narrower scopes may shorten it but never extend it beyond 900 seconds.',
    type: 'integer', defaultValue: 900, min: 60, max: 900, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['pairing', 'expiry', 'ttl', 'seconds', 'short lived', 'single use'],
    aliases: ['pairing-ttl', 'pairing-expiry'],
  },
  {
    id: 'remote.requireSensitiveConfirmation', sectionId: 'remote-control-devices', label: 'Confirm sensitive remote actions',
    description: 'Require an explicit confirmation before sensitive actions are dispatched from a paired device.',
    type: 'boolean', defaultValue: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['sensitive', 'approval', 'confirmation', 'remote', 'actions'],
    aliases: ['require-sensitive-confirmation'],
  },
  {
    id: 'remote.keepAwakeMinutes', sectionId: 'remote-control-devices', label: 'Keep awake during remote sessions (minutes)',
    description: 'Minutes the Mac stays awake during a remote session; 0 disables keep-awake.',
    type: 'integer', defaultValue: 30, min: 0, max: 120, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['keep awake', 'travel mode', 'sleep', 'minutes', 'remote', 'session'],
    aliases: ['keep-awake', 'travel-mode'],
  },
  {
    id: 'devices.autoRevokeInactiveDays', sectionId: 'remote-control-devices', label: 'Auto-revoke inactive devices after days',
    description: 'Days without activity before a paired device is revoked. Narrower scopes may only shorten this window.',
    type: 'integer', defaultValue: 30, min: 1, max: 365, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['device', 'inactive', 'revoke', 'expiry', 'cleanup', 'days', 'trusted'],
    aliases: ['auto-revoke-inactive-devices', 'device-revocation-days'],
  },

  // Notifications & Automations
  {
    id: 'notifications.inApp', sectionId: 'notifications-automations', label: 'In-app notifications',
    description: 'Show notification badges and the in-app notification list.',
    type: 'boolean', defaultValue: true, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['notifications', 'in app', 'alerts', 'inbox', 'badges'],
    aliases: ['in-app-notifications'],
  },
  {
    id: 'notifications.desktop', sectionId: 'notifications-automations', label: 'Desktop notifications',
    description: 'Allow operating-system notifications where the browser or app permits them.',
    type: 'boolean', defaultValue: false, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['desktop', 'operating system', 'notifications', 'alerts'],
    aliases: ['desktop-notifications', 'os-notifications'],
  },
  {
    id: 'notifications.onRunComplete', sectionId: 'notifications-automations', label: 'Notify when a run completes',
    description: 'Notify when a prompt run finishes, including a failed or blocked result.',
    type: 'boolean', defaultValue: true, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['completion', 'finished', 'run', 'alert', 'notification'],
    aliases: ['notify-on-complete', 'run-complete'],
  },
  {
    id: 'automations.confirmBeforeCreate', sectionId: 'notifications-automations', label: 'Confirm before creating an automation',
    description: 'Ask for confirmation before a scheduled automation is created.',
    type: 'boolean', defaultValue: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['automation', 'confirm', 'create', 'schedule'],
    aliases: ['confirm-automation', 'automation-confirmation'],
  },

  // Code & Game Studio
  {
    id: 'code.isolation', sectionId: 'code-game-studio', label: 'Code execution isolation',
    description: 'Default directory isolation for controlled code execution. Isolated worktrees are the default; in-place execution is more permissive and cannot be introduced by a narrower scope.',
    type: 'enum', options: [{ value: 'worktree', label: 'Isolated worktree' }, { value: 'in-place', label: 'In-place' }],
    defaultValue: 'worktree', ranks: { worktree: 0, 'in-place': 1 }, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['worktree', 'isolation', 'in place', 'directory', 'files', 'execution', 'code'],
    aliases: ['isolation', 'isolation-mode', 'worktree-mode'],
  },
  {
    id: 'code.verificationCommand', sectionId: 'code-game-studio', label: 'Verification command',
    description: 'Optional default command used by verification steps. Empty means the runtime chooses a verified default.',
    type: 'string', defaultValue: '', maxLength: 500, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['verification', 'command', 'test', 'build', 'verify', 'code'],
    aliases: ['verification-command', 'verify-command'],
  },
  {
    id: 'code.autoRunVerification', sectionId: 'code-game-studio', label: 'Run verification automatically',
    description: 'Run the configured verification step after a code change rather than waiting for a manual trigger.',
    type: 'boolean', defaultValue: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['auto run', 'verification', 'tests', 'build', 'code'],
    aliases: ['auto-verify', 'auto-run-verification'],
  },
  {
    id: 'game.defaultEngine', sectionId: 'code-game-studio', label: 'Default game engine',
    description: 'Preselected engine for a new game project. Auto lets the runtime choose.',
    type: 'enum', options: [{ value: 'auto', label: 'Auto' }, { value: 'godot', label: 'Godot' }, { value: 'unity', label: 'Unity' }, { value: 'unreal', label: 'Unreal Engine' }],
    defaultValue: 'auto', allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['game', 'engine', 'default', 'godot', 'unity', 'unreal', 'studio'],
    aliases: ['game-engine', 'default-game-engine'],
  },
  {
    id: 'game.defaultPlatforms', sectionId: 'code-game-studio', label: 'Default game platforms',
    description: 'Platform targets preselected for a new game project.',
    type: 'multi-enum', options: [{ value: 'android', label: 'Android' }, { value: 'ios', label: 'iOS' }, { value: 'web', label: 'Web' }, { value: 'macos', label: 'macOS' }, { value: 'desktop', label: 'Desktop' }],
    defaultValue: ['android', 'ios'], allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['game', 'platforms', 'targets', 'export', 'android', 'ios', 'web', 'desktop'],
    aliases: ['game-platforms', 'default-platforms'],
  },

  // Storage Backup & Recovery
  {
    id: 'storage.autoBackup', sectionId: 'storage-backup-recovery', label: 'Automatic backups',
    description: 'Allow scheduled backups of the canonical store.',
    type: 'boolean', defaultValue: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['backup', 'automatic', 'schedule', 'storage', 'recovery'],
    aliases: ['auto-backup', 'automatic-backups'],
  },
  {
    id: 'storage.backupIntervalHours', sectionId: 'storage-backup-recovery', label: 'Backup interval (hours)',
    description: 'Hours between automatic backups.',
    type: 'integer', defaultValue: 24, min: 1, max: 168, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['backup', 'interval', 'hours', 'frequency', 'schedule', 'storage'],
    aliases: ['backup-interval'],
  },
  {
    id: 'storage.backupRetentionDays', sectionId: 'storage-backup-recovery', label: 'Backup retention (days)',
    description: 'Days a completed backup is kept before ordinary retention applies.',
    type: 'integer', defaultValue: 30, min: 1, max: 3650, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['backup', 'retention', 'days', 'keep', 'history', 'storage'],
    aliases: ['backup-retention'],
  },

  // Usage & Costs
  {
    id: 'usage.additionalSpendUsd', sectionId: 'usage-costs', label: 'Additional monthly spend ceiling (USD)',
    description: 'Ceiling for additional spending. The default is $0 and no scope may raise it above the default; a separate scoped, expiring human authorization is required for any paid use (ADR-004).',
    type: 'integer', defaultValue: 0, min: 0, max: 1000, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['additional spend', 'budget', 'usd', 'monthly', 'cap', 'paid', 'money', 'zero', 'cost'],
    aliases: ['monthly-budget', 'spend-ceiling', 'additional-spend'],
  },
  {
    id: 'usage.allowPaidApis', sectionId: 'usage-costs', label: 'Allow paid API fallback',
    description: 'Allow a paid API or cloud provider as a fallback. Off by default; no stored scope can turn it on.',
    type: 'boolean', defaultValue: false, restrictOnly: true, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['paid', 'apis', 'fallback', 'cloud', 'spend', 'money', 'cost'],
    aliases: ['paid-apis', 'paid-fallback'],
  },
  {
    id: 'usage.warnThresholdPercent', sectionId: 'usage-costs', label: 'Budget warning threshold (%)',
    description: 'Percentage of the configured spend ceiling at which a warning is shown.',
    type: 'integer', defaultValue: 80, min: 0, max: 100, allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['warn', 'warning', 'threshold', 'percent', 'budget', 'alert', 'cost'],
    aliases: ['budget-warning', 'warn-threshold'],
  },

  // About & Advanced
  {
    id: 'advanced.logLevel', sectionId: 'about-advanced', label: 'Log level',
    description: 'Verbosity of local diagnostic logs.',
    type: 'enum', options: [{ value: 'error', label: 'Error' }, { value: 'warn', label: 'Warn' }, { value: 'info', label: 'Info' }, { value: 'debug', label: 'Debug' }],
    defaultValue: 'info', allowedScopes: ALL_SCOPES, status: 'proposed',
    keywords: ['log', 'level', 'logging', 'debug', 'diagnostics', 'advanced'],
    aliases: ['log-level'],
  },
  {
    id: 'advanced.showInternalIds', sectionId: 'about-advanced', label: 'Show internal identifiers',
    description: 'Show technical ids next to records in diagnostic views.',
    type: 'boolean', defaultValue: false, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['internal ids', 'technical', 'debug', 'identifiers', 'advanced'],
    aliases: ['show-internal-ids'],
  },
  {
    id: 'advanced.experimentalFeatures', sectionId: 'about-advanced', label: 'Experimental features',
    description: 'Opt in to experimental local features that may change or be removed. Never changes permission or spending policy.',
    type: 'boolean', defaultValue: false, allowedScopes: OWNER_ONLY, status: 'proposed',
    keywords: ['experimental', 'beta', 'preview', 'features', 'advanced'],
    aliases: ['experimental-features', 'beta-features'],
  },
]);

// ---------------------------------------------------------------------------
// Visible-control inventory (source lines are from base b53ec3d)
// ---------------------------------------------------------------------------

export const SETTINGS_CONTROLS = deepFreeze([
  // v3 Settings view
  {
    id: 'v3.settings.theme', source: 'v3-client.js:3751', label: 'Settings › Appearance — System / Warm light / Refined dark / Midnight / High contrast',
    sectionId: 'appearance-accessibility', settingId: 'appearance.theme',
    current: 'Five data-theme-set buttons; applyTheme() writes localStorage shall.v3.theme for this device.',
    proposed: 'Appearance & Accessibility → Theme, rendered from the registry enum. The sidebar toggle and palette command remain quick controls for the same setting.',
    rationale: 'One owner for the colour-theme value set; makes it searchable and deep-linkable.',
    redundant: 'Overlaps #v3-theme-toggle and the palette "Toggle theme" action; keep them as shortcuts to the same value, not separate values.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.language', source: 'v3-client.js:3752', label: 'Settings › Language & direction — English / العربية (RTL)',
    sectionId: 'general-desktop', settingId: 'general.language',
    current: 'Two data-locale-set buttons; applyLocale() writes localStorage shall.v3.locale.',
    proposed: 'General & Desktop → Language & direction, rendered from the registry enum.',
    rationale: 'Personal language/direction preference belongs with general desktop preferences.',
    redundant: 'No second language control exists in v3.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.diagnose', source: 'v3-client.js:3753,4241', label: 'Settings › Operational trust — Diagnose Shall',
    sectionId: 'about-advanced', settingId: null, actionId: 'diagnostics.run',
    current: '#v3-diagnose runs diagnoseShall() live checks from the Settings view.',
    proposed: 'About & Advanced → Diagnostics → Run diagnostics (action), with results linked from the same section.',
    rationale: 'A live diagnostic action is not a preference and should not sit beside appearance controls.',
    redundant: 'No other button; diagnostics content may overlap health/status views.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.experience-mode', source: 'v3-client.js:3754', label: 'Settings › Experience mode — Simple / Professional / Command Center',
    sectionId: 'general-desktop', settingId: 'general.experienceMode',
    current: 'data-mode-set buttons call changeMode() and write localStorage shall.v3.mode.',
    proposed: 'General & Desktop → Experience mode, one registry enum; header select remains a quick mirror.',
    rationale: 'The preference is already persisted; a canonical section makes it discoverable and resettable.',
    redundant: 'Duplicated by #v3-mode-select and three palette "Switch to … mode" commands.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.workspace-readout', source: 'v3-client.js:3755', label: 'Settings › Workspace — project count and active project readout',
    sectionId: 'workspaces-projects', settingId: null,
    current: 'Read-only count of state.projects and the active project name, with classic links.',
    proposed: 'Workspaces & Projects → default workspace/project and archived-visibility settings; keep the active selection in the header/sidebar quick controls.',
    rationale: 'A readout is not a setting; the canonical section should own defaults and workspace/project policy.',
    redundant: 'Duplicates #v3-project-select, the sidebar project list and browser storage shall.v3.project.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.classic-link', source: 'v3-client.js:3755', label: 'Settings › Workspace — Classic dashboard link',
    sectionId: 'about-advanced', settingId: null, actionId: 'legacy.classicDashboard',
    current: 'Plain link to /classic from the Settings Workspace card.',
    proposed: 'About & Advanced → Legacy dashboard (transitional link), removed after classic surfaces retire.',
    rationale: 'A legacy navigation shortcut is not a setting; it belongs with advanced/legacy destinations.',
    redundant: 'Classic shell also links back to the workspace; both are transitional navigation.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.providers-devices-link', source: 'v3-client.js:3755', label: 'Settings › Workspace — Providers & devices link',
    sectionId: 'integrations-plugins', settingId: null, actionId: 'legacy.classicSettings',
    current: 'Link to /classic#settings labelled "Providers & devices". shell.js has no #settings tab, so the anchor selects no classic panel.',
    proposed: 'Split into canonical deep links: Integrations & Plugins for providers, Remote Control & Devices for devices.',
    rationale: 'Fixes a broken legacy deep link and matches the canonical section split.',
    redundant: 'Overlaps the classic Integrations and Agents & Devices tabs.',
    disposition: 'split',
  },
  {
    id: 'v3.settings.cost-link', source: 'v3-client.js:3756', label: 'Settings › Data & privacy — Cost & governance link',
    sectionId: 'usage-costs', settingId: null, actionId: 'legacy.cost',
    current: 'Link to /classic#cost from the Data & privacy card; the classic #cost tab exists and works.',
    proposed: 'Usage & Costs → Cost & governance (canonical link/deep link), retiring the cross-shell jump when the section ships.',
    rationale: 'Costs belong in Usage & Costs; the current grouping under privacy is misleading.',
    redundant: 'Overlaps the classic Cost tab and the /cost slash command.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.data-privacy-copy', source: 'v3-client.js:3756', label: 'Settings › Data & privacy — static storage/remote-access copy',
    sectionId: 'permissions-privacy-security', settingId: null,
    current: 'Static paragraph about local SQLite, authenticated remote access, export and backup evidence, plus the cost link.',
    proposed: 'Permissions Privacy & Security → Data boundaries; move export/backup pointers to Storage Backup & Recovery and cost pointer to Usage & Costs.',
    rationale: 'Mixes privacy, backup and cost content in one non-canonical card.',
    redundant: 'Duplicates copy already present in Remote Control and classic dashboard tabs.',
    disposition: 'split',
  },
  {
    id: 'v3.settings.permissions-badge', source: 'v3-client.js:3757', label: 'Settings › Permissions — current access badge',
    sectionId: 'permissions-privacy-security', settingId: 'permissions.mode',
    current: 'Badge shows Auto, Manual, or Full Admin Access with scope and expiry from state.permissionGrant.',
    proposed: 'Permissions Privacy & Security → effective permission mode with a separate explicit-grant card; grant state is read from the permission API, never a stored setting.',
    rationale: 'Explains the effective permission state and its source without letting settings store full_admin.',
    redundant: 'Duplicates #v3-permission-status in the composer.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.permissions-revoke', source: 'v3-client.js:3757,3763', label: 'Settings › Permissions — Revoke access',
    sectionId: 'permissions-privacy-security', settingId: null, actionId: 'permissions.revokeGrant',
    current: '#v3-settings-revoke-permission calls revokePermissionGrant() and re-renders Settings.',
    proposed: 'Permissions Privacy & Security → Active grant → Revoke access; composer Revoke shares the same command handler.',
    rationale: 'One revocation handler and one confirmation flow avoids divergent permission UX.',
    redundant: 'Duplicates #v3-permission-revoke in the composer.',
    disposition: 'unify',
  },
  {
    id: 'v3.settings.local-models-sync', source: 'v3-client.js:3758,3764', label: 'Settings › Local models — Sync installed local models',
    sectionId: 'ai-models-agents', settingId: null, actionId: 'ai.syncLocalModels',
    current: '#v3-sync-local-models posts /api/v1/models/sync-local and refreshes the composer model list.',
    proposed: 'AI Models & Agents → Local models → Sync installed local models (action).',
    rationale: 'A model-catalog action belongs with AI Models & Agents; it is not a general preference.',
    redundant: 'No duplicate button, but it feeds the same model catalog used by #v3-model.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.pwa-install', source: 'v3-client.js:3759,3765', label: 'Settings › Install Shall — Install app (conditionally visible)',
    sectionId: 'general-desktop', settingId: null, actionId: 'general.installApp',
    current: 'Hidden #v3-pwa-install-card appears on beforeinstallprompt; Install app calls promptEvent.prompt().',
    proposed: 'General & Desktop → Install app; only shown when the browser offers installability.',
    rationale: 'App installation is a desktop/general action, not an appearance preference.',
    redundant: 'No other install control in v3.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.owner-report', source: 'v3-client.js:3760', label: 'Settings › Owner report — Open owner report',
    sectionId: 'about-advanced', settingId: null, actionId: 'about.ownerReport',
    current: 'Link to /reports/owner (target=_blank).',
    proposed: 'About & Advanced → Owner report (link/action).',
    rationale: 'A print-ready snapshot is reference material, not a setting.',
    redundant: 'No other link in v3; report content overlaps health/diagnostic summaries.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.build', source: 'v3-client.js:3760', label: 'Settings › This build — version copy and Reload workspace',
    sectionId: 'about-advanced', settingId: null, actionId: 'about.reloadWorkspace',
    current: 'Static "V3.0 workspace shell" copy and #v3-reload (location.reload()).',
    proposed: 'About & Advanced → Build information (runtime-derived version/SHA) and Reload workspace action; remove hard-coded V3.0 text.',
    rationale: 'Build identity and reload are About/Advanced concerns and the hard-coded version is stale.',
    redundant: 'Reload duplicates browser refresh; only keep one clearly labelled action.',
    disposition: 'relocate',
  },
  {
    id: 'v3.settings.mode-permission-guide', source: 'v3-client.js:3762', label: 'Settings › Mode & permission guide — static help grid',
    sectionId: 'chat-composer', settingId: null, actionId: null,
    current: 'One static MODE_HELP grid beneath the settings cards, mixing execution modes (ask…autonomous) with permission explanations.',
    proposed: 'Split: execution-mode guidance in Chat & Composer; permission-grant guidance in Permissions Privacy & Security; link from both.',
    rationale: 'One guide cannot live under a single canonical section; duplication invites drift from the actual controls.',
    redundant: 'Duplicates composer mode labels and the Permissions card copy.',
    disposition: 'split',
  },

  // v3 quick controls that mirror settings
  {
    id: 'v3.quick.theme', source: 'v3-shell.js:60; v3-client.js:3810,4376', label: 'Sidebar theme toggle + palette "Toggle theme"',
    sectionId: 'appearance-accessibility', settingId: 'appearance.theme',
    current: 'Theme button toggles only light/dark and writes shall.v3.theme; palette command does the same through applyTheme().',
    proposed: 'Keep as in-context quick actions on the appearance.theme value; route through a shared command so system/midnight/high-contrast remain available in Settings.',
    rationale: 'Quick switching is useful; duplicating the value logic creates drift.',
    redundant: 'Redundant with the Settings theme buttons and with each other (two triggers, one setting).',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.experience-mode', source: 'v3-shell.js:74; v3-client.js:3806,4386', label: 'Header experience-mode select + palette "Switch to … mode"',
    sectionId: 'general-desktop', settingId: 'general.experienceMode',
    current: '#v3-mode-select and three palette entries call changeMode() and write shall.v3.mode.',
    proposed: 'Keep as in-context select backed by the registry enum.',
    rationale: 'Mode switching is a frequent navigation action; a select is appropriate in the header.',
    redundant: 'Duplicated by the Settings experience-mode buttons; the select and palette also mirror each other.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.project-switcher', source: 'v3-shell.js:53,80; v3-client.js:4387,4391', label: 'Header project select + sidebar project list',
    sectionId: 'workspaces-projects', settingId: null,
    current: 'Both controls call selectProject() and write localStorage shall.v3.project. The server active_project setting is not used by the browser.',
    proposed: 'Keep both as in-context project selection; canonical Workspaces & Projects owns explicit defaults and confirmation policy.',
    rationale: 'Project context must stay one click away; two mirrors of one state are acceptable if they share a handler.',
    redundant: 'Header select, sidebar list and Settings project readout mirror the same active project; Settings readout should be removed.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.composer-execution-mode', source: 'v3-shell.js:98; v3-client.js:4387', label: 'Composer execution-mode select (#v3-mode)',
    sectionId: 'chat-composer', settingId: 'chat.defaultExecutionMode',
    current: 'Per-prompt select (ask/think/plan/execute/review/research/discuss/autonomous); the choice is sent with the prompt and not persisted.',
    proposed: 'Keep per-prompt as the authoritative choice; use chat.defaultExecutionMode only for the initial default.',
    rationale: 'Execution mode is a per-message decision, not only a preference.',
    redundant: 'Overlaps the mode-guide copy in Settings; do not duplicate as a persisted control elsewhere.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.composer-model', source: 'v3-shell.js:103; v3-client.js:4544-4546,4554-4559', label: 'Composer model select (#v3-model)',
    sectionId: 'ai-models-agents', settingId: 'ai.defaultModel',
    current: 'Select with AUTO + local/other configured models; writes localStorage shall.v3.modelId on change.',
    proposed: 'Keep as quick picker for ai.defaultModel; the canonical value is the selected model id (empty = AUTO).',
    rationale: 'Model selection is a frequent composer action and already a stored preference.',
    redundant: 'No duplicate control; it reads the catalog refreshed by the Local models sync action.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.composer-permission-mode', source: 'v3-shell.js:106,111; v3-client.js:4488-4541', label: 'Composer permission select (#v3-permission) and status text',
    sectionId: 'permissions-privacy-security', settingId: 'permissions.mode',
    current: 'Select offers auto/manual/full_admin. full_admin opens the explicit grant modal and is persisted as a local hint only when a server grant exists; status text shows grant scope/expiry.',
    proposed: 'Keep as in-context control mapping auto/manual to permissions.mode; full_admin remains an explicit grant action, never a registry value.',
    rationale: 'Permission state must be visible at the point of use, but the registry must not make full_admin a sticky default.',
    redundant: 'Status text duplicates #v3-permission-status and the Settings permissions badge.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.composer-permission-revoke', source: 'v3-shell.js:112; v3-client.js:4536,4541', label: 'Composer Revoke button (#v3-permission-revoke)',
    sectionId: 'permissions-privacy-security', settingId: null, actionId: 'permissions.revokeGrant',
    current: 'Calls revokePermissionGrant() from the composer bar.',
    proposed: 'Keep the in-context button; share the same permission-revoke command/handler as Permissions Privacy & Security.',
    rationale: 'Revocation must be fast and its result consistent with Settings.',
    redundant: 'Duplicates #v3-settings-revoke-permission — unify the handler.',
    disposition: 'unify',
  },
  {
    id: 'v3.quick.composer-queue-mode', source: 'v3-shell.js:120-121; v3-client.js:4388', label: 'Composer Run now / add to backlog / schedule controls',
    sectionId: 'queue-execution', settingId: 'queue.defaultMode',
    current: '#v3-queue-mode reveals #v3-schedule-row and #v3-schedule-at; the choice is per-prompt.',
    proposed: 'Keep per-prompt dispatch as the authoritative action; queue.defaultMode supplies the initial choice.',
    rationale: 'Queue dispatch is a per-message choice; a persisted default is still useful.',
    redundant: 'No other queue-mode UI; Settings should not duplicate the per-prompt control.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.sidebar-collapse', source: 'v3-shell.js:43; v3-client.js:4373', label: 'Sidebar collapse button (#v3-collapse)',
    sectionId: 'general-desktop', settingId: 'general.sidebarCollapsed',
    current: 'Toggles the collapsed class and writes localStorage shall.v3.collapsed on desktop.',
    proposed: 'Keep as in-context layout action backed by general.sidebarCollapsed.',
    rationale: 'Frequent layout action; the persisted preference is also discoverable in General & Desktop.',
    redundant: 'No second collapse control.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.primary-tabs', source: 'v3-shell.js:50; v3-client.js:344', label: 'Sidebar primary tabs — Chat / Code / Game Studio',
    sectionId: 'general-desktop', settingId: 'general.primaryTab',
    current: 'Tabs call switchPrimaryTab() and write localStorage shall.v3.primaryTab.',
    proposed: 'Keep navigation tabs; treat general.primaryTab as "last used" state, not a separate saved landing preference.',
    rationale: 'Navigation should remain direct; do not add a second "default tab" idea.',
    redundant: 'Mirrors existing nav and the chat/code/game views.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.remote-relay', source: 'v3-client.js:1096,3917', label: 'Remote Control → Relay address input and Save relay address',
    sectionId: 'remote-control-devices', settingId: 'remote.relayUrl',
    current: '#v3-relay-base input + #v3-save-relay write localStorage shall.v3.relay; pairing uses the same value.',
    proposed: 'Keep inside Remote Control & Devices; read/write remote.relayUrl.',
    rationale: 'The relay URL is already a local preference used for QR/pairing links.',
    redundant: 'No duplicate input.',
    disposition: 'keep',
  },
  {
    id: 'v3.quick.remote-pairing', source: 'v3-client.js:1101-1104,1121-1133', label: 'Remote Control → Permission profile, New pairing code, Copy pairing URL',
    sectionId: 'remote-control-devices', settingId: 'remote.defaultPairingProfile',
    current: '#v3-pair-profile select (operator/viewer/reviewer/owner) is read when a new pairing code is created; code/QR is short-lived and single-use.',
    proposed: 'Keep per-pairing explicit profile selection; remote.defaultPairingProfile is only the initial default and is restrict-only.',
    rationale: 'Pairing profiles are per-session authority; a stored default must never silently raise them.',
    redundant: 'Settings will not duplicate the per-pairing control.',
    disposition: 'keep-in-context',
  },
  {
    id: 'v3.quick.remote-device-revoke', source: 'v3-client.js:1113', label: 'Remote Control → Revoke all remote sessions and per-device Revoke',
    sectionId: 'remote-control-devices', settingId: null, actionId: 'devices.revoke',
    current: 'Buttons revoke device sessions from the Remote Control view.',
    proposed: 'Keep as trusted-device actions inside Remote Control & Devices.',
    rationale: 'Revocation is an action on device records, not a preference.',
    redundant: 'Classic Agents & Devices tab exposes a separate device revoke — unify the action.',
    disposition: 'unify',
  },

  // Classic dashboard (shell.js) controls that duplicate or host settings
  {
    id: 'shell.classic-theme', source: 'shell.js:215,532-537', label: 'Classic dashboard sidebar theme select (#theme)',
    sectionId: 'appearance-accessibility', settingId: 'appearance.theme',
    current: 'Five options light/dark/navy/sand/forest store localStorage shall-theme. Classic themes do not share values with the v3 theme enum.',
    proposed: 'Retire the duplicate picker. On first v3 visit choose explicitly or default to System; do not silently map unknown classic palettes.',
    rationale: 'Two theme systems with incompatible values confuse users and make the appearance setting non-authoritative.',
    redundant: 'Fully redundant with appearance.theme and the v3 theme controls; stored under a different legacy key.',
    disposition: 'retire',
  },
  {
    id: 'shell.models-tab', source: 'shell.js:204,344-362', label: 'Classic dashboard Models tab',
    sectionId: 'ai-models-agents', settingId: null,
    current: 'Local model catalog, search/discovery, quick picks and model actions in a classic tab.',
    proposed: 'AI Models & Agents (models list + actions); keep discovery as an explicit action.',
    rationale: 'Model configuration belongs to one canonical section.',
    redundant: 'Overlaps the v3 Local models sync action and AI Models & Agents definitions.',
    disposition: 'relocate',
  },
  {
    id: 'shell.integrations-agent-discovery', source: 'shell.js:397-407', label: 'Classic Integrations → "Settings → AI Agents — Discover Installed Agents"',
    sectionId: 'ai-models-agents', settingId: null, actionId: 'ai.discoverAgents',
    current: 'Discover installed agents, Save selected agents, Refresh discovery radios; discover is read-only and nothing is enabled until saved.',
    proposed: 'AI Models & Agents → Agents → discovery actions; auto-enable stays an explicit restricted setting.',
    rationale: 'The heading already calls itself Settings → AI Agents, so the canonical home is clear.',
    redundant: 'Overlaps classic Fleet agents panel and v3 Agents view.',
    disposition: 'relocate',
  },
  {
    id: 'shell.integrations-providers', source: 'shell.js:409-414', label: 'Classic Integrations → AI Providers and Cloud Providers connect/sign-in cards',
    sectionId: 'integrations-plugins', settingId: null,
    current: 'Provider status cards with in-UI sign-in/connect actions.',
    proposed: 'Integrations & Plugins → Providers; cloud connection status stays an explicit action.',
    rationale: 'Provider connections are integrations, not general settings.',
    redundant: 'No duplicate in v3; shares provider state with the classic dashboard.',
    disposition: 'relocate',
  },
  {
    id: 'shell.integrations-remote', source: 'shell.js:415-416', label: 'Classic Integrations → Remote Access card',
    sectionId: 'remote-control-devices', settingId: null,
    current: 'Remote access status/controls inside the classic Integrations panel.',
    proposed: 'Remote Control & Devices → relay/pairing section.',
    rationale: 'Grouping remote access under integrations hides it from the canonical device/security home.',
    redundant: 'Duplicates the v3 Remote Control view.',
    disposition: 'relocate',
  },
  {
    id: 'shell.integrations-storage', source: 'shell.js:417-418,1858-1866', label: 'Classic Integrations → Storage Integrations (Google Drive, encrypted backups repo)',
    sectionId: 'storage-backup-recovery', settingId: 'storage.autoBackup',
    current: 'Storage integration status cards (Google Drive, off-device backups repository).',
    proposed: 'Storage Backup & Recovery → destination status; integrations/connections remain under Integrations & Plugins.',
    rationale: 'Backup destinations and schedules belong together; connection status is an integration concern.',
    redundant: 'No v3 settings equivalent yet.',
    disposition: 'split',
  },
  {
    id: 'shell.fleet-devices', source: 'shell.js:387-394,699', label: 'Classic Agents & Devices → Bootstrap standard org, Reload, New pairing code, Revoke device',
    sectionId: 'remote-control-devices', settingId: null, actionId: 'devices.pairAndRevoke',
    current: 'Fleet tab mixes agent-org bootstrap with device pairing code creation and revocation.',
    proposed: 'Split: agent-org actions under AI Models & Agents; pairing and device revocation under Remote Control & Devices.',
    rationale: 'One tab mixes two canonical sections; actions should live with the records they affect.',
    redundant: 'Duplicates v3 Remote Control pairing and device revoke controls.',
    disposition: 'split',
  },
  {
    id: 'shell.cost-tab', source: 'shell.js:436-448', label: 'Classic dashboard Cost tab — spend posture, AWS budget alarm, provider spend classes',
    sectionId: 'usage-costs', settingId: 'usage.additionalSpendUsd',
    current: 'Read-only live cost posture and provider classes in the classic tab; /classic#cost works.',
    proposed: 'Usage & Costs → spend posture, ceiling and warning threshold plus the cost view; keep AWS alarm status as read-only evidence.',
    rationale: 'Gives the $0-default ceiling a canonical section and replaces the scattered cost links.',
    redundant: 'Overlaps the classic #cost hash and /cost slash command; unify the destination.',
    disposition: 'relocate',
  },
  {
    id: 'shell.workforce-defaults', source: 'shell.js:1930-1945,2046-2090', label: 'Classic Workforce → operating defaults readout and LLM assignment matrix',
    sectionId: 'queue-execution', settingId: 'queue.maxConcurrency',
    current: 'Read-only concurrency (initial/normalTarget/ceiling), automation flags and role-to-LLM assignment selects.',
    proposed: 'Queue & Execution for concurrency limits and AI Models & Agents for assignment/review preferences; render editable values from registry definitions where persisted.',
    rationale: 'Operating limits already exist as workforce settings but have no canonical settings home.',
    redundant: 'Workforce overview duplicates default values that should come from one registry.',
    disposition: 'split',
  },
  {
    id: 'shell.outcomes-notifications', source: 'shell.js:425-430', label: 'Classic Outcomes → Notifications count and Mark all read',
    sectionId: 'notifications-automations', settingId: null, actionId: 'notifications.markAllRead',
    current: 'Outcomes tab shows a notification count and Mark all read button.',
    proposed: 'Notifications & Automations → notification preferences and an in-app notification action.',
    rationale: 'Notification controls should not be buried in delivery metrics.',
    redundant: 'No v3 duplicate; overlaps the Outcomes dashboard purpose.',
    disposition: 'relocate',
  },
]);

// ---------------------------------------------------------------------------
// Legacy link migration (old hashes, tab anchors and slash commands)
// ---------------------------------------------------------------------------

export const SETTINGS_LEGACY_LINKS = deepFreeze([
  { from: '/classic#settings', sectionId: 'integrations-plugins', settingId: null, reason: 'v3 Settings "Providers & devices" link; classic shell has no #settings tab. Map providers to Integrations & Plugins and expose devices under Remote Control & Devices.' },
  { from: '/classic#cost', sectionId: 'usage-costs', settingId: null, reason: 'Existing Cost & governance link; classic #cost tab is a valid anchor.' },
  { from: '/classic#models', sectionId: 'ai-models-agents', settingId: null, reason: 'Classic Models tab.' },
  { from: '/classic#integrations', sectionId: 'integrations-plugins', settingId: null, reason: 'Classic Integrations tab (providers, discovery, storage, remote access).' },
  { from: '/classic#fleet', sectionId: 'remote-control-devices', settingId: null, reason: 'Classic Agents & Devices tab; devices map here, agent actions map to AI Models & Agents.' },
  { from: '/classic#workforce', sectionId: 'ai-models-agents', settingId: null, reason: 'Classic Workforce tab (assignment and operating defaults).' },
  { from: '/classic#compose', sectionId: 'chat-composer', settingId: null, reason: 'Classic Command Center compose tab.' },
  { from: '/status', sectionId: null, settingId: null, reason: 'v3 /status slash command opens the Settings view.' },
  { from: '/cost', sectionId: 'usage-costs', settingId: null, reason: 'v3 /cost slash command jumps to /classic#cost.' },
]);

// ---------------------------------------------------------------------------
// Errors and small helpers
// ---------------------------------------------------------------------------

export class SettingsRegistryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SettingsRegistryError';
    this.code = code;
    this.details = details;
  }
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionValues(definition) {
  return (definition.options || []).map((option) => option.value);
}

function optionText(definition) {
  return (definition.options || []).map((option) => option.label || option.value).join(' ');
}

function slugify(value) {
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Normalize user-entered search text: Unicode NFKD, lower-case, strip Latin
 * diacritics/Arabic harakat, turn "&" into "and", and reduce every other run
 * of punctuation to a single space. Arabic letters and digits are preserved.
 */
export function normalizeSearchText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u064b-\u065f\u0670\u06d6-\u06ed]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------
// Lookup indexes
// ---------------------------------------------------------------------------

const SECTION_KEYS = new Map();
for (const section of SETTINGS_SECTIONS) {
  for (const candidate of [section.id, section.title, ...(section.aliases || [])]) {
    const key = slugify(candidate);
    if (key && !SECTION_KEYS.has(key)) SECTION_KEYS.set(key, section);
  }
}

const SETTING_EXACT_KEYS = new Map();
const SETTING_SLUG_KEYS = new Map();
for (const definition of SETTINGS_DEFINITIONS) {
  for (const candidate of [definition.id, ...(definition.aliases || [])]) {
    const exact = String(candidate).trim().toLowerCase();
    if (exact && !SETTING_EXACT_KEYS.has(exact)) SETTING_EXACT_KEYS.set(exact, definition);
    const slug = slugify(candidate);
    if (slug && !SETTING_SLUG_KEYS.has(slug)) SETTING_SLUG_KEYS.set(slug, definition);
  }
  // "appearance.theme" also resolves when written with spaces or slashes.
  const slug = slugify(definition.id);
  if (slug && !SETTING_SLUG_KEYS.has(slug)) SETTING_SLUG_KEYS.set(slug, definition);
}

const DEFINITIONS_BY_ID = new Map(SETTINGS_DEFINITIONS.map((definition) => [definition.id, definition]));
const SECTION_BY_ID = new Map(SETTINGS_SECTIONS.map((section) => [section.id, section]));

/** Resolve a section by canonical id, title, alias, case or separator style. */
export function getSection(sectionId) {
  if (typeof sectionId !== 'string' || !sectionId.trim()) return null;
  const key = slugify(sectionId);
  if (!key) return null;
  return SECTION_KEYS.get(key) || SECTION_BY_ID.get(sectionId) || null;
}

/** Resolve a setting by canonical id, alias, case or separator style. */
export function getSetting(settingId) {
  if (typeof settingId !== 'string' || !settingId.trim()) return null;
  const trimmed = settingId.trim();
  const exact = SETTING_EXACT_KEYS.get(trimmed.toLowerCase());
  if (exact) return exact;
  const slug = slugify(trimmed);
  return (slug && SETTING_SLUG_KEYS.get(slug)) || DEFINITIONS_BY_ID.get(trimmed) || null;
}

/** Definitions for one section in canonical order; unknown section → []. */
export function getSectionSettings(sectionId) {
  const section = getSection(sectionId);
  if (!section) return [];
  return SETTINGS_DEFINITIONS.filter((definition) => definition.sectionId === section.id);
}

/** Inventory rows targeting one section; unknown section → []. */
export function getSectionControls(sectionId) {
  const section = getSection(sectionId);
  if (!section) return [];
  return SETTINGS_CONTROLS.filter((control) => control.sectionId === section.id);
}

/** Defaults for every setting (array defaults are copied). */
export function getDefaultSettings() {
  const out = {};
  for (const definition of SETTINGS_DEFINITIONS) {
    out[definition.id] = Array.isArray(definition.defaultValue) ? [...definition.defaultValue] : definition.defaultValue;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Value validation
// ---------------------------------------------------------------------------

function invalidValue(settingId, errors) {
  return { valid: false, settingId, value: undefined, errors };
}

function validateValueForDefinition(definition, value) {
  const errors = [];
  switch (definition.type) {
    case 'boolean': {
      if (typeof value !== 'boolean') errors.push({ code: 'settings/invalid-value', message: 'must be a boolean' });
      break;
    }
    case 'enum': {
      const allowed = optionValues(definition);
      if (typeof value !== 'string' || !allowed.includes(value)) {
        errors.push({ code: 'settings/invalid-value', message: `must be one of: ${allowed.join(', ')}` });
      }
      break;
    }
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
        errors.push({ code: 'settings/invalid-value', message: `must be an integer between ${definition.min} and ${definition.max}` });
      } else if (value < definition.min || value > definition.max) {
        errors.push({ code: 'settings/invalid-value', message: `must be between ${definition.min} and ${definition.max}` });
      }
      break;
    }
    case 'string': {
      if (typeof value !== 'string') {
        errors.push({ code: 'settings/invalid-value', message: 'must be a string' });
        break;
      }
      const minLength = definition.minLength ?? 0;
      const maxLength = definition.maxLength;
      if (value.length < minLength) errors.push({ code: 'settings/invalid-value', message: `must be at least ${minLength} characters` });
      if (typeof maxLength === 'number' && value.length > maxLength) errors.push({ code: 'settings/invalid-value', message: `must be at most ${maxLength} characters` });
      if (definition.pattern) {
        try {
          if (!new RegExp(definition.pattern, 'u').test(value)) errors.push({ code: 'settings/invalid-value', message: `must match ${definition.pattern}` });
        } catch {
          errors.push({ code: 'settings/invalid-value', message: 'setting has an invalid validation pattern' });
        }
      }
      break;
    }
    case 'multi-enum': {
      const allowed = optionValues(definition);
      if (!Array.isArray(value)) {
        errors.push({ code: 'settings/invalid-value', message: `must be an array of: ${allowed.join(', ')}` });
        break;
      }
      if (value.some((item) => typeof item !== 'string' || !allowed.includes(item))) {
        errors.push({ code: 'settings/invalid-value', message: `every item must be one of: ${allowed.join(', ')}` });
      }
      if (new Set(value).size !== value.length) errors.push({ code: 'settings/invalid-value', message: 'must not contain duplicates' });
      break;
    }
    default: {
      errors.push({ code: 'settings/invalid-value', message: `unsupported setting type: ${definition.type}` });
    }
  }
  if (errors.length) return { valid: false, value: undefined, errors };
  let normalized = value;
  if (definition.type === 'multi-enum') normalized = optionValues(definition).filter((item) => value.includes(item));
  return { valid: true, value: normalized, errors: [] };
}

/**
 * Validate a candidate value against the setting definition. Does not throw
 * for unknown ids or invalid values; use the result's `valid`/`errors`.
 */
export function validateSettingValue(settingId, value) {
  const definition = getSetting(settingId);
  if (!definition) {
    return invalidValue(typeof settingId === 'string' ? settingId : String(settingId), [
      { code: 'settings/unknown-setting', message: `unknown setting: ${String(settingId)}` },
    ]);
  }
  const result = validateValueForDefinition(definition, value);
  return { valid: result.valid, settingId: definition.id, value: result.value, errors: result.errors };
}

function exceedsDefaultCapability(definition, value) {
  if (!definition.restrictOnly) return false;
  switch (definition.type) {
    case 'boolean':
      return value === true && definition.defaultValue === false;
    case 'enum':
      return definition.ranks[value] > definition.ranks[definition.defaultValue];
    case 'integer':
      return value > definition.defaultValue;
    case 'multi-enum': {
      const allowed = new Set(definition.defaultValue);
      return value.some((item) => !allowed.has(item));
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Scoped state
// ---------------------------------------------------------------------------

/** Fresh, empty, JSON-serializable settings state. */
export function createSettingsState() {
  return { schemaVersion: SETTINGS_SCHEMA_VERSION, owner: {}, workspace: {}, project: {} };
}

function invalidState(message, details = {}) {
  return new SettingsRegistryError('settings/invalid-state', message, details);
}

function assertStateShape(state) {
  if (!isPlainObject(state)) throw invalidState('settings state must be an object');
  if (state.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    throw invalidState(`settings state schemaVersion must be ${SETTINGS_SCHEMA_VERSION}`, { schemaVersion: state.schemaVersion });
  }
  for (const key of Object.keys(state)) {
    if (key !== 'schemaVersion' && !SETTINGS_SCOPES.includes(key)) throw invalidState(`unknown settings state key: ${key}`, { key });
  }
  for (const scope of SETTINGS_SCOPES) {
    const map = state[scope];
    if (map === undefined) continue;
    if (!isPlainObject(map)) throw invalidState(`settings state scope "${scope}" must be an object`, { scope });
    for (const [scopeId, bucket] of Object.entries(map)) {
      if (!isPlainObject(bucket)) throw invalidState(`settings state bucket "${scope}.${scopeId}" must be an object`, { scope, scopeId });
    }
  }
}

function requireSetting(settingId) {
  const definition = getSetting(settingId);
  if (!definition) throw new SettingsRegistryError('settings/unknown-setting', `unknown setting: ${String(settingId)}`, { settingId });
  return definition;
}

function requireScope(scope) {
  if (typeof scope !== 'string' || !SETTINGS_SCOPES.includes(scope)) {
    throw new SettingsRegistryError('settings/invalid-scope', `scope must be one of: ${SETTINGS_SCOPES.join(', ')}`, { scope });
  }
  return scope;
}

function normalizeScopeId(scopeId) {
  if (typeof scopeId !== 'string' || !scopeId.trim()) {
    throw new SettingsRegistryError('settings/scope-id-required', 'scopeId must be a non-empty string', { scopeId });
  }
  if (scopeId.length > 256) {
    throw new SettingsRegistryError('settings/scope-id-required', 'scopeId must be at most 256 characters', { scopeId });
  }
  return scopeId.trim();
}

/**
 * Set a value at one explicit scope layer. Returns a new state; never mutates
 * the input. For restrictOnly settings a value beyond the default ceiling is
 * rejected with settings/elevation-not-allowed (no scope can raise it).
 */
export function setScopedValue(state, { settingId, scope, scopeId, value } = {}) {
  assertStateShape(state);
  const definition = requireSetting(settingId);
  requireScope(scope);
  if (!definition.allowedScopes.includes(scope)) {
    throw new SettingsRegistryError('settings/scope-not-allowed', `setting ${definition.id} is not allowed at ${scope} scope`, {
      settingId: definition.id, scope, allowedScopes: [...definition.allowedScopes],
    });
  }
  const sid = normalizeScopeId(scopeId);
  const validated = validateSettingValue(definition.id, value);
  if (!validated.valid) {
    throw new SettingsRegistryError('settings/invalid-value', `invalid value for ${definition.id}: ${validated.errors.map((error) => error.message).join('; ')}`, {
      settingId: definition.id, scope, scopeId: sid, errors: validated.errors,
    });
  }
  if (exceedsDefaultCapability(definition, validated.value)) {
    throw new SettingsRegistryError('settings/elevation-not-allowed', `${definition.id} cannot exceed its default permission ceiling at any scope`, {
      settingId: definition.id, scope, scopeId: sid, defaultValue: definition.defaultValue,
    });
  }
  const nextScopeMap = { ...(state[scope] || {}) };
  const nextBucket = { ...(hasOwn(nextScopeMap, sid) ? nextScopeMap[sid] : {}) };
  nextBucket[definition.id] = validated.value;
  nextScopeMap[sid] = nextBucket;
  return { ...state, [scope]: nextScopeMap };
}

/** Read one raw scoped value; undefined when unset. */
export function getScopedValue(state, { settingId, scope, scopeId } = {}) {
  assertStateShape(state);
  const definition = requireSetting(settingId);
  requireScope(scope);
  const sid = normalizeScopeId(scopeId);
  const scopeMap = state[scope];
  if (!scopeMap || !hasOwn(scopeMap, sid)) return undefined;
  const bucket = scopeMap[sid];
  return hasOwn(bucket, definition.id) ? bucket[definition.id] : undefined;
}

/** Remove one explicit scoped value (idempotent). Returns a new state when changed. */
export function clearScopedValue(state, { settingId, scope, scopeId } = {}) {
  assertStateShape(state);
  const definition = requireSetting(settingId);
  requireScope(scope);
  const sid = normalizeScopeId(scopeId);
  const scopeMap = state[scope];
  if (!scopeMap || !hasOwn(scopeMap, sid) || !hasOwn(scopeMap[sid], definition.id)) return state;
  const nextScopeMap = { ...scopeMap };
  const nextBucket = { ...scopeMap[sid] };
  delete nextBucket[definition.id];
  if (Object.keys(nextBucket).length === 0) delete nextScopeMap[sid];
  else nextScopeMap[sid] = nextBucket;
  return { ...state, [scope]: nextScopeMap };
}

/**
 * Reset one setting: omit `scope` to clear it from every scope; pass a scope
 * without `scopeId` to clear only that scope; pass both to clear one layer.
 */
export function resetSetting(state, { settingId, scope, scopeId } = {}) {
  assertStateShape(state);
  const definition = requireSetting(settingId);
  if (scope === undefined || scope === null) {
    if (scopeId !== undefined && scopeId !== null) {
      throw new SettingsRegistryError('settings/invalid-scope', 'scopeId requires a scope', { settingId: definition.id, scopeId });
    }
    let changed = false;
    const next = { ...state };
    for (const candidate of SETTINGS_SCOPES) {
      const scopeMap = state[candidate];
      if (!scopeMap) continue;
      let scopeChanged = false;
      const nextScopeMap = {};
      for (const [sid, bucket] of Object.entries(scopeMap)) {
        if (!hasOwn(bucket, definition.id)) { nextScopeMap[sid] = bucket; continue; }
        scopeChanged = true;
        const nextBucket = { ...bucket };
        delete nextBucket[definition.id];
        if (Object.keys(nextBucket).length > 0) nextScopeMap[sid] = nextBucket;
      }
      if (scopeChanged) { next[candidate] = nextScopeMap; changed = true; }
    }
    return changed ? next : state;
  }
  requireScope(scope);
  if (scopeId !== undefined && scopeId !== null) return clearScopedValue(state, { settingId: definition.id, scope, scopeId });
  const scopeMap = state[scope];
  if (!scopeMap) return state;
  let changed = false;
  const nextScopeMap = {};
  for (const [sid, bucket] of Object.entries(scopeMap)) {
    if (!hasOwn(bucket, definition.id)) { nextScopeMap[sid] = bucket; continue; }
    changed = true;
    const nextBucket = { ...bucket };
    delete nextBucket[definition.id];
    if (Object.keys(nextBucket).length > 0) nextScopeMap[sid] = nextBucket;
  }
  return changed ? { ...state, [scope]: nextScopeMap } : state;
}

/** Clear every setting for a scope (optionally one scopeId). */
export function resetScope(state, { scope, scopeId } = {}) {
  assertStateShape(state);
  requireScope(scope);
  const scopeMap = state[scope];
  if (!scopeMap) return state;
  if (scopeId !== undefined && scopeId !== null) {
    const sid = normalizeScopeId(scopeId);
    if (!hasOwn(scopeMap, sid)) return state;
    const nextScopeMap = { ...scopeMap };
    delete nextScopeMap[sid];
    return { ...state, [scope]: nextScopeMap };
  }
  if (Object.keys(scopeMap).length === 0) return state;
  return { ...state, [scope]: {} };
}

/** Reset everything to the empty canonical state. */
export function resetAllSettings(state = createSettingsState()) {
  assertStateShape(state);
  return createSettingsState();
}

function contextIds(context) {
  if (context === undefined || context === null) return { owner: null, workspace: null, project: null };
  if (!isPlainObject(context)) throw new SettingsRegistryError('settings/invalid-context', 'context must be an object', { context });
  const ids = {};
  for (const scope of SETTINGS_SCOPES) {
    const key = `${scope}Id`;
    const value = context[key];
    if (value === undefined || value === null) ids[scope] = null;
    else if (typeof value === 'string' && value.trim()) ids[scope] = value.trim();
    else throw new SettingsRegistryError('settings/invalid-context', `${key} must be a non-empty string when supplied`, { key, value });
  }
  return ids;
}

function layerEntries(state, ids, settingId) {
  const entries = [];
  for (const scope of SETTINGS_SCOPES) {
    const scopeId = ids[scope];
    if (!scopeId) continue;
    const scopeMap = state[scope];
    if (!scopeMap || !hasOwn(scopeMap, scopeId)) continue;
    const bucket = scopeMap[scopeId];
    if (!hasOwn(bucket, settingId)) continue;
    entries.push({ scope, scopeId, value: bucket[settingId] });
  }
  return entries;
}

function resolveOne(state, ids, definition) {
  const entries = layerEntries(state, ids, definition.id);
  const validated = [];
  for (const entry of entries) {
    const result = validateSettingValue(definition.id, entry.value);
    if (!result.valid) {
      throw invalidState(`stored value for ${definition.id} is invalid at ${entry.scope}.${entry.scopeId}`, {
        settingId: definition.id, scope: entry.scope, scopeId: entry.scopeId, errors: result.errors,
      });
    }
    validated.push({ ...entry, value: result.value });
  }

  const layers = [];
  let effective = definition.defaultValue;
  let source = { scope: 'default', scopeId: null };
  let clamped = false;

  if (definition.restrictOnly) {
    let cap = definition.defaultValue;
    for (const entry of validated) {
      if (!definition.allowedScopes.includes(entry.scope)) {
        layers.push({ scope: entry.scope, scopeId: entry.scopeId, value: entry.value, status: 'scope-not-allowed' });
        clamped = true;
        continue;
      }
      let accepted;
      switch (definition.type) {
        case 'boolean': accepted = !(entry.value === true && cap === false); break;
        case 'enum': accepted = definition.ranks[entry.value] <= definition.ranks[cap]; break;
        case 'integer': accepted = entry.value <= cap; break;
        case 'multi-enum': accepted = entry.value.every((item) => cap.includes(item)); break;
        default: accepted = false;
      }
      if (accepted) {
        cap = entry.value;
        layers.push({ scope: entry.scope, scopeId: entry.scopeId, value: entry.value, status: 'applied' });
      } else {
        layers.push({ scope: entry.scope, scopeId: entry.scopeId, value: entry.value, status: 'elevation-blocked' });
        clamped = true;
      }
    }
    effective = cap;
    // Source is the narrowest applied layer, else the default.
    for (const layer of layers) if (layer.status === 'applied') source = { scope: layer.scope, scopeId: layer.scopeId };
    if (source.scope === 'default') effective = definition.defaultValue;
  } else {
    let lastAllowed = -1;
    for (let index = 0; index < validated.length; index += 1) {
      if (definition.allowedScopes.includes(validated[index].scope)) lastAllowed = index;
    }
    for (let index = 0; index < validated.length; index += 1) {
      const entry = validated[index];
      if (!definition.allowedScopes.includes(entry.scope)) {
        layers.push({ scope: entry.scope, scopeId: entry.scopeId, value: entry.value, status: 'scope-not-allowed' });
        clamped = true;
      } else if (index === lastAllowed) {
        layers.push({ scope: entry.scope, scopeId: entry.scopeId, value: entry.value, status: 'applied' });
        effective = entry.value;
        source = { scope: entry.scope, scopeId: entry.scopeId };
      } else {
        layers.push({ scope: entry.scope, scopeId: entry.scopeId, value: entry.value, status: 'overridden' });
      }
    }
  }

  return {
    settingId: definition.id,
    value: Array.isArray(effective) ? (Object.isFrozen(effective) ? effective : Object.freeze([...effective])) : effective,
    defaultValue: definition.defaultValue,
    source,
    clamped,
    restrictOnly: Boolean(definition.restrictOnly),
    layers,
  };
}

/**
 * Effective value with provenance for one setting. Default → owner → workspace
 * → project. For restrictOnly settings a narrower layer that is more permissive
 * than the current cap is reported as `elevation-blocked` and ignored. A layer
 * whose scope is not allowed is reported as `scope-not-allowed` and ignored.
 */
export function resolveEffectiveSetting(state, context, settingId) {
  assertStateShape(state);
  const definition = requireSetting(settingId);
  const ids = contextIds(context);
  return resolveOne(state, ids, definition);
}

/** Effective value map for every setting; each value is the full detail object. */
export function resolveEffectiveSettings(state, context) {
  assertStateShape(state);
  const ids = contextIds(context);
  const out = {};
  for (const definition of SETTINGS_DEFINITIONS) out[definition.id] = resolveOne(state, ids, definition);
  return out;
}

/** Convenience: just the effective value. */
export function getEffectiveValue(state, context, settingId) {
  return resolveEffectiveSetting(state, context, settingId).value;
}

/** Validate a whole state document against the registry. Never throws. */
export function validateSettingsState(state) {
  const errors = [];
  const add = (code, path, message, extra = {}) => errors.push({ code, path, message, ...extra });
  if (!isPlainObject(state)) {
    add('settings/invalid-state', '', 'settings state must be an object');
    return { valid: false, errors };
  }
  if (state.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    add('settings/invalid-state', 'schemaVersion', `schemaVersion must be ${SETTINGS_SCHEMA_VERSION}`);
  }
  for (const key of Object.keys(state)) {
    if (key !== 'schemaVersion' && !SETTINGS_SCOPES.includes(key)) add('settings/invalid-state', key, 'unknown settings state key');
  }
  for (const scope of SETTINGS_SCOPES) {
    const scopeMap = state[scope];
    if (scopeMap === undefined) continue;
    if (!isPlainObject(scopeMap)) {
      add('settings/invalid-state', scope, 'scope must be an object');
      continue;
    }
    for (const [scopeId, bucket] of Object.entries(scopeMap)) {
      const basePath = `${scope}.${scopeId}`;
      if (!scopeId.trim()) add('settings/invalid-state', basePath, 'scopeId must be non-empty');
      if (!isPlainObject(bucket)) {
        add('settings/invalid-state', basePath, 'scope bucket must be an object');
        continue;
      }
      for (const [settingId, value] of Object.entries(bucket)) {
        const path = `${basePath}.${settingId}`;
        const definition = getSetting(settingId);
        if (!definition || definition.id !== settingId) {
          add('settings/unknown-setting', path, `unknown setting: ${settingId}`, { settingId, scope, scopeId });
          continue;
        }
        if (!definition.allowedScopes.includes(scope)) {
          add('settings/scope-not-allowed', path, `setting ${settingId} is not allowed at ${scope} scope`, { settingId, scope, scopeId });
          continue;
        }
        const result = validateSettingValue(settingId, value);
        if (!result.valid) {
          add('settings/invalid-value', path, result.errors.map((error) => error.message).join('; '), { settingId, scope, scopeId });
          continue;
        }
        if (exceedsDefaultCapability(definition, result.value)) {
          add('settings/elevation-not-allowed', path, `${settingId} exceeds its default permission ceiling`, { settingId, scope, scopeId });
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function tokenize(text) {
  return normalizeSearchText(text).split(' ').filter(Boolean);
}

const SEARCH_RECORDS = [];
{
  let order = 0;
  const sectionText = (sectionId) => {
    const section = SECTION_BY_ID.get(sectionId);
    return section ? `${section.title} ${section.description} ${(section.keywords || []).join(' ')} ${(section.aliases || []).join(' ')}` : '';
  };
  for (const section of SETTINGS_SECTIONS) {
    const text = `${section.title} ${section.description} ${(section.keywords || []).join(' ')} ${(section.aliases || []).join(' ')}`;
    SEARCH_RECORDS.push({
      kind: 'section', id: section.id, sectionId: section.id, title: section.title, description: section.description,
      settingId: null, order: order++, text: normalizeSearchText(text), titleText: normalizeSearchText(section.title),
      keywordsText: (section.keywords || []).map(normalizeSearchText), idText: normalizeSearchText(section.id),
      allTokens: tokenize(text), titleTokens: tokenize(section.title),
      fields: { sectionId: section.id, title: section.title, description: section.description },
    });
  }
  for (const definition of SETTINGS_DEFINITIONS) {
    const section = sectionText(definition.sectionId);
    const text = `${definition.label} ${definition.description} ${definition.id} ${optionText(definition)} ${(definition.keywords || []).join(' ')} ${(definition.aliases || []).join(' ')} ${section}`;
    SEARCH_RECORDS.push({
      kind: 'setting', id: definition.id, sectionId: definition.sectionId, title: definition.label, description: definition.description,
      settingId: definition.id, order: order++, text: normalizeSearchText(text), titleText: normalizeSearchText(definition.label),
      keywordsText: (definition.keywords || []).map(normalizeSearchText), idText: normalizeSearchText(definition.id),
      allTokens: tokenize(text), titleTokens: tokenize(definition.label),
      fields: { sectionId: definition.sectionId, title: definition.label, description: definition.description },
    });
  }
  for (const control of SETTINGS_CONTROLS) {
    const section = sectionText(control.sectionId);
    const text = `${control.label} ${control.current} ${control.proposed} ${control.rationale} ${control.redundant} ${control.sectionId} ${control.settingId || ''} ${section}`;
    SEARCH_RECORDS.push({
      kind: 'control', id: control.id, sectionId: control.sectionId, title: control.label, description: control.current,
      settingId: control.settingId ?? null, order: order++, text: normalizeSearchText(text), titleText: normalizeSearchText(control.label),
      keywordsText: [], idText: normalizeSearchText(control.id), allTokens: tokenize(text), titleTokens: tokenize(control.label),
      fields: { sectionId: control.sectionId, title: control.label, description: control.current, settingId: control.settingId ?? null },
    });
  }
}

function matchesQuery(record, normalizedQuery, queryTokens, compactQuery) {
  if (queryTokens.every((token) => record.allTokens.some((word) => word.startsWith(token)))) return true;
  if (compactQuery && record.allTokens.some((word) => word.startsWith(compactQuery))) return true;
  return record.text.includes(normalizedQuery);
}

function scoreRecord(record, normalizedQuery, queryTokens, compactQuery) {
  let score = 0;
  if (compactQuery && record.allTokens.some((word) => word.startsWith(compactQuery))) score += 60;
  if (record.titleText === normalizedQuery) score += 1000;
  else if (record.titleText.startsWith(normalizedQuery)) score += 400;
  else if (record.titleText.includes(normalizedQuery)) score += 150;
  if (record.idText === normalizedQuery) score += 900;
  else if (record.idText.startsWith(normalizedQuery)) score += 300;
  if (record.titleTokens.length > 0 && queryTokens.every((token) => record.titleTokens.some((word) => word.startsWith(token)))) score += 120;
  if (record.keywordsText.includes(normalizedQuery)) score += 80;
  for (const keyword of record.keywordsText) if (keyword.startsWith(normalizedQuery) || normalizedQuery.startsWith(keyword)) score += 15;
  for (const token of queryTokens) if (record.allTokens.includes(token)) score += 8;
  if (record.kind === 'setting') score += 4;
  if (record.kind === 'control') score += 2;
  return score;
}

/**
 * Normalized search over sections, settings and the visible-control inventory.
 * Every query token must match (prefix, compact or phrase). Empty query → [].
 * Options: { sectionId?, kinds?: ['section'|'setting'|'control'], limit? }.
 */
export function searchSettings(query, options = {}) {
  if (!isPlainObject(options)) {
    throw new SettingsRegistryError('settings/invalid-query', 'search options must be an object');
  }
  const limit = options.limit === undefined ? 50 : options.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new SettingsRegistryError('settings/invalid-query', 'limit must be an integer between 1 and 200', { limit });
  }
  const kinds = options.kinds === undefined ? ['section', 'setting', 'control'] : options.kinds;
  if (!Array.isArray(kinds) || kinds.length === 0 || kinds.some((kind) => !['section', 'setting', 'control'].includes(kind))) {
    throw new SettingsRegistryError('settings/invalid-query', 'kinds must be a non-empty subset of section, setting, control', { kinds });
  }
  let sectionFilter = null;
  if (options.sectionId !== undefined && options.sectionId !== null) {
    const section = getSection(options.sectionId);
    if (!section) return [];
    sectionFilter = section.id;
  }
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [];
  const queryTokens = normalizedQuery.split(' ');
  const compactQuery = queryTokens.join('');
  const matches = [];
  for (const record of SEARCH_RECORDS) {
    if (!kinds.includes(record.kind)) continue;
    if (sectionFilter && record.sectionId !== sectionFilter) continue;
    if (!matchesQuery(record, normalizedQuery, queryTokens, compactQuery)) continue;
    matches.push({ record, score: scoreRecord(record, normalizedQuery, queryTokens, compactQuery) });
  }
  matches.sort((a, b) => (b.score - a.score) || (a.record.order - b.record.order));
  return matches.slice(0, limit).map(({ record, score }) => ({
    kind: record.kind, id: record.id, sectionId: record.sectionId, title: record.title, description: record.description,
    settingId: record.settingId, score,
  }));
}

// ---------------------------------------------------------------------------
// Deep links
// ---------------------------------------------------------------------------

function unknownSectionError(input) {
  return new SettingsRegistryError('settings/unknown-section', `unknown settings section: ${String(input)}`, { sectionId: input });
}

function unknownSettingError(input) {
  return new SettingsRegistryError('settings/unknown-setting', `unknown setting: ${String(input)}`, { settingId: input });
}

/** Canonical hash: #settings[/<section-id>[/<setting-id>]]. Validates ids. */
export function buildSettingsHash({ sectionId, settingId } = {}) {
  const hasSetting = settingId !== undefined && settingId !== null;
  const hasSection = sectionId !== undefined && sectionId !== null;
  const setting = hasSetting ? getSetting(settingId) : null;
  if (hasSetting && !setting) throw unknownSettingError(settingId);
  const section = hasSection ? getSection(sectionId) : null;
  if (hasSection && !section) throw unknownSectionError(sectionId);
  if (setting && section && setting.sectionId !== section.id) {
    throw new SettingsRegistryError('settings/section-mismatch', `setting ${setting.id} belongs to ${setting.sectionId}, not ${section.id}`, {
      sectionId: section.id, settingId: setting.id, actualSectionId: setting.sectionId,
    });
  }
  if (!setting && !section) return '#settings';
  const finalSection = section || getSection(setting.sectionId);
  return `#settings/${finalSection.id}${setting ? `/${setting.id}` : ''}`;
}

/** Full path to a settings deep link, e.g. /v3#settings/appearance-accessibility/appearance.theme. */
export function buildSettingsDeepLink({ sectionId, settingId, basePath = '/v3' } = {}) {
  if (typeof basePath !== 'string' || (basePath !== '' && !basePath.startsWith('/'))) {
    throw new SettingsRegistryError('settings/invalid-deep-link', 'basePath must be empty or start with "/"', { basePath });
  }
  const base = basePath.replace(/\/+$/, '');
  return `${base}${buildSettingsHash({ sectionId, settingId })}`;
}

/**
 * Parse a canonical settings hash or URL. Returns null when the input is not a
 * settings link. Invalid targets return { valid:false, error, hash:null }.
 * Accepts #settings, #settings/<section>[/<setting>], ?section=&setting=
 * after the settings hash, full URLs, bare "settings" and setting-only links.
 */
export function parseSettingsDeepLink(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hashIndex = trimmed.indexOf('#');
  const rawHash = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : trimmed;
  const queryIndex = rawHash.indexOf('?');
  let pathPart = queryIndex >= 0 ? rawHash.slice(0, queryIndex) : rawHash;
  const queryPart = queryIndex >= 0 ? rawHash.slice(queryIndex + 1) : '';
  pathPart = pathPart.replace(/^\/+|\/+$/g, '');
  if (pathPart !== 'settings' && !pathPart.startsWith('settings/')) return null;
  const segments = pathPart.split('/').filter(Boolean);
  if (segments[0] !== 'settings' || segments.length > 3) {
    return { valid: false, error: 'settings/invalid-deep-link', sectionId: null, settingId: null, hash: null };
  }
  const decode = (segment) => { try { return decodeURIComponent(segment); } catch { return segment; } };
  let pathSection = segments[1] ? decode(segments[1]) : null;
  let pathSetting = segments[2] ? decode(segments[2]) : null;

  let querySection = null;
  let querySetting = null;
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    if (params.has('section')) querySection = params.get('section');
    if (params.has('setting')) querySetting = params.get('setting');
  }
  if (pathSection !== null && querySection !== null) {
    const a = getSection(pathSection);
    const b = getSection(querySection);
    if (!a || !b || a.id !== b.id) return { valid: false, error: 'settings/invalid-deep-link', sectionId: null, settingId: null, hash: null };
  }
  if (pathSetting !== null && querySetting !== null && pathSetting !== querySetting) {
    const a = getSetting(pathSetting);
    const b = getSetting(querySetting);
    if (!a || !b || a.id !== b.id) return { valid: false, error: 'settings/invalid-deep-link', sectionId: null, settingId: null, hash: null };
  }
  let sectionInput = pathSection !== null ? pathSection : querySection;
  let settingInput = pathSetting !== null ? pathSetting : querySetting;

  // Convenience: #settings/appearance.theme (a bare setting id as the second
  // segment) resolves as a setting-only link. Real section ids win first.
  if (settingInput === null && sectionInput !== null && getSection(sectionInput) === null) {
    const asSetting = getSetting(sectionInput);
    if (asSetting) { settingInput = asSetting.id; sectionInput = null; }
  }

  let section = null;
  let setting = null;
  if (settingInput !== null) {
    setting = getSetting(settingInput);
    if (!setting) return { valid: false, error: 'settings/unknown-setting', sectionId: null, settingId: null, hash: null };
  }
  if (sectionInput !== null) {
    section = getSection(sectionInput);
    if (!section) return { valid: false, error: 'settings/unknown-section', sectionId: null, settingId: null, hash: null };
  }
  if (!section && setting) section = getSection(setting.sectionId);
  if (section && setting && setting.sectionId !== section.id) {
    return { valid: false, error: 'settings/section-mismatch', sectionId: section.id, settingId: setting.id, hash: null };
  }
  if (!section && !setting) {
    return { valid: true, error: null, sectionId: null, settingId: null, hash: '#settings' };
  }
  const hash = `#settings/${section.id}${setting ? `/${setting.id}` : ''}`;
  return { valid: true, error: null, sectionId: section.id, settingId: setting ? setting.id : null, hash };
}

const LEGACY_KEYS = new Map();
for (const link of SETTINGS_LEGACY_LINKS) {
  LEGACY_KEYS.set(link.from, link);
  const hashAt = link.from.indexOf('#');
  if (hashAt >= 0) {
    const hashOnly = link.from.slice(hashAt);
    // "#settings" is the canonical root link; only the non-canonical classic
    // tab hashes are exposed as hash-only legacy aliases here.
    if (hashOnly !== '#settings' && !LEGACY_KEYS.has(hashOnly)) LEGACY_KEYS.set(hashOnly, link);
  }
}

/**
 * Resolve an old link/hash/tab anchor/slash command to a canonical target:
 * { matched:true, from, sectionId, settingId, hash, reason }. Unknown → null.
 */
export function resolveLegacySettingsLink(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  try {
    const url = new URL(trimmed, 'http://shall.local.invalid');
    candidates.push(`${url.pathname}${url.hash}`);
    if (trimmed.startsWith('#')) candidates.push(url.hash);
  } catch { /* plain slash command or hash */ }
  let link = null;
  for (const candidate of candidates) {
    if (LEGACY_KEYS.has(candidate)) { link = LEGACY_KEYS.get(candidate); break; }
  }
  if (!link) return null;
  const hash = buildSettingsHash({ sectionId: link.sectionId, settingId: link.settingId });
  return { matched: true, from: link.from, sectionId: link.sectionId, settingId: link.settingId, hash, reason: link.reason };
}

// ---------------------------------------------------------------------------
// Registry integrity
// ---------------------------------------------------------------------------

/** Validate registry definitions/inventory/links for contradictions. Never throws. */
export function validateSettingsRegistry() {
  const errors = [];
  const add = (code, message, extra = {}) => errors.push({ code, message, ...extra });

  if (SETTINGS_SECTIONS.length !== CANONICAL_SECTION_IDS.length) {
    add('settings/registry-invalid', 'section count does not match the canonical V6.2 list');
  }
  SETTINGS_SECTIONS.forEach((section, index) => {
    if (section.id !== CANONICAL_SECTION_IDS[index]) add('settings/registry-invalid', `section ${index} must be ${CANONICAL_SECTION_IDS[index]}`, { sectionId: section.id });
    if (!section.title || !section.description) add('settings/registry-invalid', `section ${section.id} needs a title and description`, { sectionId: section.id });
    if (!Array.isArray(section.aliases) || !Array.isArray(section.keywords)) add('settings/registry-invalid', `section ${section.id} needs aliases and keywords arrays`, { sectionId: section.id });
  });

  const sectionKeys = new Map();
  for (const section of SETTINGS_SECTIONS) {
    for (const candidate of [section.id, section.title, ...(section.aliases || [])]) {
      const key = slugify(candidate);
      if (!key) continue;
      if (sectionKeys.has(key) && sectionKeys.get(key) !== section.id) {
        add('settings/registry-invalid', `section lookup key "${key}" is ambiguous`, { key, sectionId: section.id, otherSectionId: sectionKeys.get(key) });
      } else sectionKeys.set(key, section.id);
    }
  }

  const ids = new Set();
  const settingKeys = new Map();
  for (const definition of SETTINGS_DEFINITIONS) {
    if (!definition.id || ids.has(definition.id)) add('settings/registry-invalid', `duplicate or missing setting id: ${definition.id}`, { settingId: definition.id });
    ids.add(definition.id);
    if (!SECTION_BY_ID.has(definition.sectionId)) add('settings/registry-invalid', `setting ${definition.id} references unknown section ${definition.sectionId}`, { settingId: definition.id });
    if (!definition.label || !definition.description) add('settings/registry-invalid', `setting ${definition.id} needs a label and description`, { settingId: definition.id });
    if (!['current', 'proposed'].includes(definition.status)) add('settings/registry-invalid', `setting ${definition.id} status must be current or proposed`, { settingId: definition.id });
    if (definition.sources !== undefined && !Array.isArray(definition.sources)) add('settings/registry-invalid', `setting ${definition.id} sources must be an array`, { settingId: definition.id });
    if (!['boolean', 'enum', 'integer', 'string', 'multi-enum'].includes(definition.type)) add('settings/registry-invalid', `setting ${definition.id} has unsupported type ${definition.type}`, { settingId: definition.id });
    if (!Array.isArray(definition.allowedScopes) || definition.allowedScopes.length === 0 || definition.allowedScopes.some((scope) => !SETTINGS_SCOPES.includes(scope))) {
      add('settings/registry-invalid', `setting ${definition.id} has invalid allowedScopes`, { settingId: definition.id });
    }
    if (new Set(definition.allowedScopes || []).size !== (definition.allowedScopes || []).length) add('settings/registry-invalid', `setting ${definition.id} has duplicate allowedScopes`, { settingId: definition.id });
    if (!Array.isArray(definition.keywords) || !Array.isArray(definition.aliases)) add('settings/registry-invalid', `setting ${definition.id} needs keywords and aliases arrays`, { settingId: definition.id });
    if (definition.type === 'enum' || definition.type === 'multi-enum') {
      if (!Array.isArray(definition.options) || definition.options.length === 0) add('settings/registry-invalid', `setting ${definition.id} needs options`, { settingId: definition.id });
      const values = optionValues(definition);
      if (new Set(values).size !== values.length) add('settings/registry-invalid', `setting ${definition.id} has duplicate option values`, { settingId: definition.id });
      if (definition.type === 'enum' && !values.includes(definition.defaultValue)) add('settings/registry-invalid', `setting ${definition.id} default is not an option`, { settingId: definition.id });
      if (definition.type === 'multi-enum' && (!Array.isArray(definition.defaultValue) || definition.defaultValue.some((item) => !values.includes(item)))) {
        add('settings/registry-invalid', `setting ${definition.id} default is not a subset of options`, { settingId: definition.id });
      }
    }
    if (definition.type === 'integer') {
      if (!Number.isInteger(definition.min) || !Number.isInteger(definition.max) || definition.min > definition.max) add('settings/registry-invalid', `setting ${definition.id} needs integer min/max`, { settingId: definition.id });
      if (typeof definition.defaultValue !== 'number' || definition.defaultValue < definition.min || definition.defaultValue > definition.max) add('settings/registry-invalid', `setting ${definition.id} default is outside min/max`, { settingId: definition.id });
    }
    if (definition.type === 'string' && (!Number.isInteger(definition.maxLength) || definition.maxLength < 1)) add('settings/registry-invalid', `setting ${definition.id} needs a positive maxLength`, { settingId: definition.id });
    const validated = validateValueForDefinition(definition, definition.defaultValue);
    if (!validated.valid) add('settings/registry-invalid', `setting ${definition.id} default is invalid: ${validated.errors.map((error) => error.message).join('; ')}`, { settingId: definition.id });
    if (definition.restrictOnly) {
      if (!['boolean', 'enum', 'integer', 'multi-enum'].includes(definition.type)) add('settings/registry-invalid', `restrictOnly is unsupported for ${definition.type} on ${definition.id}`, { settingId: definition.id });
      if (definition.type === 'enum') {
        for (const value of optionValues(definition)) if (typeof definition.ranks?.[value] !== 'number' || !Number.isFinite(definition.ranks[value])) add('settings/registry-invalid', `restrictOnly enum ${definition.id} needs numeric ranks for ${value}`, { settingId: definition.id });
      }
    }
    for (const candidate of [definition.id, ...(definition.aliases || [])]) {
      const exact = String(candidate).trim().toLowerCase();
      if (settingKeys.has(exact) && settingKeys.get(exact) !== definition.id) add('settings/registry-invalid', `setting lookup key "${exact}" is ambiguous`, { settingId: definition.id, otherSettingId: settingKeys.get(exact) });
      else settingKeys.set(exact, definition.id);
      const key = slugify(candidate);
      if (key && settingKeys.has(key) && settingKeys.get(key) !== definition.id) add('settings/registry-invalid', `setting lookup key "${key}" is ambiguous`, { settingId: definition.id, otherSettingId: settingKeys.get(key) });
      else if (key) settingKeys.set(key, definition.id);
    }
  }

  const controlIds = new Set();
  const dispositions = new Set(['relocate', 'keep-in-context', 'merge', 'retire', 'split', 'unify', 'keep']);
  for (const control of SETTINGS_CONTROLS) {
    if (!control.id || controlIds.has(control.id)) add('settings/registry-invalid', `duplicate or missing control id: ${control.id}`, { controlId: control.id });
    controlIds.add(control.id);
    if (!SECTION_BY_ID.has(control.sectionId)) add('settings/registry-invalid', `control ${control.id} references unknown section ${control.sectionId}`, { controlId: control.id });
    if (!dispositions.has(control.disposition)) add('settings/registry-invalid', `control ${control.id} has invalid disposition ${control.disposition}`, { controlId: control.id });
    for (const field of ['source', 'label', 'current', 'proposed', 'rationale', 'redundant']) {
      if (typeof control[field] !== 'string' || !control[field].trim()) add('settings/registry-invalid', `control ${control.id} needs non-empty ${field}`, { controlId: control.id });
    }
    if (control.settingId) {
      const definition = DEFINITIONS_BY_ID.get(control.settingId);
      if (!definition) add('settings/registry-invalid', `control ${control.id} references unknown setting ${control.settingId}`, { controlId: control.id });
      else if (definition.sectionId !== control.sectionId) add('settings/registry-invalid', `control ${control.id} section ${control.sectionId} does not match ${control.settingId} (${definition.sectionId})`, { controlId: control.id });
    }
  }

  const legacyFrom = new Set();
  for (const link of SETTINGS_LEGACY_LINKS) {
    if (!link.from || legacyFrom.has(link.from)) add('settings/registry-invalid', `duplicate or missing legacy link: ${link.from}`);
    legacyFrom.add(link.from);
    if (link.sectionId !== null && !SECTION_BY_ID.has(link.sectionId)) add('settings/registry-invalid', `legacy link ${link.from} references unknown section ${link.sectionId}`);
    if (link.settingId) {
      const definition = DEFINITIONS_BY_ID.get(link.settingId);
      if (!definition) add('settings/registry-invalid', `legacy link ${link.from} references unknown setting ${link.settingId}`);
      else if (link.sectionId !== definition.sectionId) add('settings/registry-invalid', `legacy link ${link.from} section does not match setting ${link.settingId}`);
    }
  }

  return { valid: errors.length === 0, errors };
}
