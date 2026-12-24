// V6.5 unified sidebar IA — pure, browser-safe model and helpers.
//
// This module only turns the existing single route (experienceRoute.js) plus
// caller-supplied, already-authorized list data into a serializable sidebar
// description. It performs no I/O, reads no globals and writes no storage.
// Every returned value is deeply frozen and JSON-serializable.
//
// One authoritative state: the route `{ workspaceId, experience, projectId,
// view, conversationId, folderId }`. An entry is `active` only when its
// destination route equals the current route, so the same destination can
// never light up twice and no separate "active tab" flag exists.
//
// `createSidebarModel` is the single entry point. The other exports are small
// pure helpers for preferences, keyboard focus, the mobile drawer and long
// list windows that the shell/client can call without re-implementing rules.

import {
  EXPERIENCE_HOME_VIEW,
  EXPERIENCE_META,
  EXPERIENCES,
  normalizeRouteShape,
  routesEqual,
} from './experienceRoute.js';

export const SIDEBAR_MODEL_VERSION = 1;
export const SIDEBAR_MOBILE_MAX_WIDTH = 980;
export const SIDEBAR_PREFERENCES_VERSION = 1;
export const SIDEBAR_PREFERENCES_KEY = 'shall.v3.sidebar.preferences';
export const SIDEBAR_TRIGGER_ID = 'v3-menu';
export const SIDEBAR_FALLBACK_FOCUS_ID = 'v3-view-title';
export const SIDEBAR_LOCALES = Object.freeze(['en', 'ar']);

const MAX_IDENTIFIER_LENGTH = 200;
const MAX_LABEL_LENGTH = 240;
const MAX_BADGE_COUNT = 99;
const DEFAULT_LIST_LIMIT = 25;
const MAX_LIST_LIMIT = 500;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Labels and identifiers
// ---------------------------------------------------------------------------

function cleanText(value, fallback = '', maxLength = MAX_LABEL_LENGTH) {
  if (typeof value !== 'string') return fallback;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  return clean.length > maxLength ? clean.slice(0, maxLength) : clean;
}

function cleanId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_IDENTIFIER_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function modeViewGroupLabel(label) {
  return `${label} views`;
}

// ---------------------------------------------------------------------------
// Static IA: the only source of group order, labels and destinations
// ---------------------------------------------------------------------------

export const SIDEBAR_GROUPS = deepFreeze([
  { id: 'brand', label: 'Vanthor', ariaLabel: 'Vanthor', kind: 'brand', role: 'banner', collapsible: false, headingLevel: null },
  { id: 'context', label: 'Workspace', ariaLabel: 'Current workspace and project', kind: 'context', role: 'region', collapsible: false, headingLevel: 2 },
  { id: 'modes', label: 'Modes', ariaLabel: 'Modes', kind: 'modes', role: 'navigation', collapsible: false, headingLevel: 2 },
  { id: 'quickActions', label: 'Quick actions', ariaLabel: 'Quick actions', kind: 'quickActions', role: 'group', collapsible: false, headingLevel: 2 },
  { id: 'work', label: 'Work', ariaLabel: 'Work', kind: 'work', role: 'navigation', collapsible: true, headingLevel: 2 },
  { id: 'pinned', label: 'Pinned', ariaLabel: 'Pinned conversations', kind: 'pinned', role: 'navigation', collapsible: true, headingLevel: 2 },
  { id: 'projects', label: 'Projects', ariaLabel: 'Projects', kind: 'projects', role: 'navigation', collapsible: true, headingLevel: 2 },
  { id: 'recents', label: 'Recent conversations', ariaLabel: 'Recent conversations', kind: 'recents', role: 'navigation', collapsible: true, headingLevel: 2 },
  { id: 'modeViews', label: 'Mode views', ariaLabel: 'Mode views', kind: 'modeViews', role: 'navigation', collapsible: true, headingLevel: 2 },
  { id: 'tools', label: 'Tools', ariaLabel: 'Tools', kind: 'tools', role: 'navigation', collapsible: true, headingLevel: 2 },
  { id: 'account', label: 'Account', ariaLabel: 'Account', kind: 'account', role: 'contentinfo', collapsible: false, headingLevel: 2 },
]);

export const SIDEBAR_GROUP_ORDER = Object.freeze(SIDEBAR_GROUPS.map((group) => group.id));
export const SIDEBAR_COLLAPSIBLE_GROUP_IDS = Object.freeze(SIDEBAR_GROUPS.filter((group) => group.collapsible).map((group) => group.id));

/** Exactly the three peer experiences, in the V6.5 order: Chat, Code, Game Studio. */
export const SIDEBAR_MODES = deepFreeze(EXPERIENCES.map((experience) => ({
  id: experience,
  experience,
  view: EXPERIENCE_HOME_VIEW[experience],
  label: EXPERIENCE_META[experience].label,
  accessibleLabel: EXPERIENCE_META[experience].accessibleLabel,
  description: EXPERIENCE_META[experience].description,
})));

/** Work destinations. `needsAction` intentionally routes to the existing `actions` view. */
export const SIDEBAR_WORK_ITEMS = deepFreeze([
  { id: 'goals', view: 'goals', label: 'Goals', countKey: 'goals' },
  { id: 'queue', view: 'queue', label: 'Queue', countKey: 'queue' },
  { id: 'backlog', view: 'backlog', label: 'Backlog', countKey: 'backlog' },
  { id: 'progress', view: 'progress', label: 'Progress', countKey: 'progress' },
  { id: 'needsAction', view: 'actions', label: 'Needs action', countKey: 'needsAction' },
]);

export const SIDEBAR_TOOL_ITEMS = deepFreeze([
  { id: 'agents', view: 'agents', label: 'Agents & Models' },
  { id: 'plugins', view: 'plugins', label: 'Plugins' },
  { id: 'automations', view: 'automations', label: 'Automations' },
  { id: 'knowledge', view: 'knowledge', label: 'Knowledge' },
  { id: 'artifacts', view: 'artifacts', label: 'Artifacts' },
]);

// These are the V6.5 view ids the model expects the client to register in
// VIEW_META (and in the authorization context `views` list). `backlog`,
// `progress`, `actions`, `agents`, `plugins`, `automations`, `artifacts` are
// existing views; `goals`, `queue`, `knowledge` and the mode views are new and
// deliberately named here so the lead can wire them in one place.
export const SIDEBAR_MODE_VIEWS = deepFreeze({
  chat: [],
  code: [
    { id: 'code-files', view: 'code-files', label: 'Files' },
    { id: 'code-changes', view: 'code-changes', label: 'Changes' },
    { id: 'code-tests', view: 'code-tests', label: 'Tests' },
  ],
  game: [
    { id: 'game-overview', view: 'game-overview', label: 'Overview' },
    { id: 'game-gdd', view: 'game-gdd', label: 'GDD' },
    { id: 'game-assets', view: 'game-assets', label: 'Assets' },
    { id: 'game-builds', view: 'game-builds', label: 'Builds' },
    { id: 'game-play', view: 'game-play', label: 'Play' },
    { id: 'game-workforce', view: 'game-workforce', label: 'Workforce' },
  ],
});

/** Every view a destination entry can emit (use for VIEW_META + authorization `views`). */
export const SIDEBAR_VIEW_IDS = Object.freeze([...new Set([
  ...SIDEBAR_MODES.map((mode) => mode.view),
  ...SIDEBAR_WORK_ITEMS.map((item) => item.view),
  ...SIDEBAR_TOOL_ITEMS.map((item) => item.view),
  ...Object.values(SIDEBAR_MODE_VIEWS).flat().map((item) => item.view),
])]);

/**
 * Views this model emits that do not exist in v3-client VIEW_META at base
 * 171d8b9. The lead must add them (or remap the matching constant above).
 */
export const SIDEBAR_NEW_VIEW_IDS = Object.freeze([
  'goals', 'queue', 'knowledge',
  'code-files', 'code-changes', 'code-tests',
  'game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce',
]);

export const SIDEBAR_QUICK_ACTIONS = deepFreeze({
  chat: {
    new: { label: 'New chat', command: 'newChat', shortcut: { mod: true, key: 'n' } },
    search: { label: 'Search chats', command: 'openSearch', shortcut: { mod: true, key: 'k' } },
  },
  code: {
    new: { label: 'New code task', command: 'newCodeTask', shortcut: { mod: true, key: 'n' } },
    search: { label: 'Search code', command: 'openSearch', shortcut: { mod: true, key: 'k' } },
  },
  game: {
    new: { label: 'New game', command: 'newGameProject', shortcut: { mod: true, key: 'n' } },
    search: { label: 'Search Game Studio', command: 'openSearch', shortcut: { mod: true, key: 'k' } },
  },
  // Marketplace uses its existing in-view states only: the
  // favorites list, the providers view and the existing register form. It has
  // no dedicated keyboard shortcut, so no keycap hint is advertised here —
  // Mod+N and Mod+K remain the global New chat / command palette shortcuts.
  marketplace: {
    register: { label: 'Register asset', command: 'openMarketplaceRegister', shortcut: null },
    favorites: { label: 'Favorites', command: 'openMarketplaceFavorites', shortcut: null },
    providers: { label: 'Providers', command: 'openMarketplaceProviders', shortcut: null },
  },
});

export const SIDEBAR_COUNT_KEYS = Object.freeze(['goals', 'queue', 'backlog', 'progress', 'needsAction']);

export const SIDEBAR_EMPTY_MESSAGES = Object.freeze({
  projects: 'No projects in this workspace',
  recentsNoProject: 'Choose a project to see conversations',
  recents: 'No conversations yet',
  recentsAllPinned: 'No recent conversations',
});

export const DEFAULT_SIDEBAR_LIST_LIMITS = Object.freeze({ pinned: 20, projects: 30, recents: 20 });

// ---------------------------------------------------------------------------
// Locales: display strings only. Ids, routes, actions, counts and focus order
// are language-independent and are never rewritten by localizeSidebarModel().
// ---------------------------------------------------------------------------

/**
 * Arabic display strings for the unified sidebar. English stays the default
 * (SIDEBAR_GROUPS / SIDEBAR_WORK_ITEMS / ... are unchanged), so an existing
 * caller that does not pass `locale` sees exactly the same model as before.
 */
export const SIDEBAR_LABELS_AR = deepFreeze({
  groups: {
    brand: { label: 'فانثور', ariaLabel: 'فانثور' },
    context: { label: 'مساحة العمل', ariaLabel: 'مساحة العمل والمشروع الحالية' },
    modes: { label: 'الأوضاع', ariaLabel: 'الأوضاع' },
    quickActions: { label: 'إجراءات سريعة', ariaLabel: 'إجراءات سريعة' },
    work: { label: 'العمل', ariaLabel: 'العمل' },
    pinned: { label: 'المثبّتة', ariaLabel: 'المحادثات المثبّتة' },
    projects: { label: 'المشاريع', ariaLabel: 'المشاريع' },
    recents: { label: 'المحادثات الأخيرة', ariaLabel: 'المحادثات الأخيرة' },
    modeViews: { label: 'عروض الوضع', ariaLabel: 'عروض الوضع' },
    tools: { label: 'الأدوات', ariaLabel: 'الأدوات' },
    account: { label: 'الحساب', ariaLabel: 'الحساب' },
  },
  modes: {
    chat: { label: 'الدردشة', accessibleLabel: 'تجربة الدردشة', description: 'فكّر ووكّل وتحقق في مساحة عمل واحدة هادئة' },
    code: { label: 'الكود', accessibleLabel: 'تجربة الكود', description: 'مساحة هندسية فيها المشاريع والتنفيذ والأدلة' },
    game: { label: 'استوديو الألعاب', accessibleLabel: 'تجربة استوديو الألعاب', description: 'ألعاب أصلية من الفكرة إلى نسخ قابلة للعب' },
    marketplace: { label: 'المتجر', accessibleLabel: 'تجربة المتجر', description: 'اكتشف وأعد استخدام الأصول والقوالب والمهارات المعتمدة' },
  },
  quickActions: {
    chat: { new: 'محادثة جديدة', search: 'البحث في المحادثات' },
    code: { new: 'مهمة كود جديدة', search: 'البحث في الكود' },
    game: { new: 'لعبة جديدة', search: 'البحث في استوديو الألعاب' },
    marketplace: { register: 'تسجيل أصل', favorites: 'الأصول المفضّلة', providers: 'المزوّدون' },
  },
  work: {
    goals: 'الأهداف', queue: 'قائمة الانتظار', backlog: 'قائمة العمل',
    progress: 'التقدّم', needsAction: 'يتطلب إجراءً',
  },
  tools: {
    agents: 'الوكلاء والنماذج', plugins: 'الإضافات', automations: 'الأتمتة',
    knowledge: 'المعرفة', artifacts: 'المخرجات',
  },
  modeViews: {
    'code-files': 'الملفات', 'code-changes': 'التغييرات', 'code-tests': 'الاختبارات',
    'game-overview': 'نظرة عامة', 'game-gdd': 'مستند التصميم', 'game-assets': 'الأصول',
    'game-builds': 'البنيات', 'game-play': 'اللعب', 'game-workforce': 'فريق العمل',
  },
  modeViewGroups: {
    chat: 'عروض الدردشة', code: 'عروض الكود', game: 'عروض استوديو الألعاب',
  },
  empty: {
    projects: 'لا توجد مشاريع في مساحة العمل هذه',
    recentsNoProject: 'اختر مشروعًا لعرض المحادثات',
    recents: 'لا توجد محادثات بعد',
    recentsAllPinned: 'لا توجد محادثات حديثة',
  },
  context: {
    workspace: 'مساحة العمل', currentWorkspace: 'مساحة العمل الحالية',
    project: 'المشروع', currentProject: 'المشروع الحالي', allProjects: 'كل المشاريع',
  },
  account: {
    signIn: 'تسجيل الدخول', localWorkspace: 'مساحة عمل محلية', signedIn: 'تم تسجيل الدخول',
    account: 'الحساب', unavailable: 'الحساب غير متاح', checking: 'جارٍ التحقق من الحساب…',
    locked: 'مقفل', label: 'الحساب',
  },
  rail: { expand: 'توسيع الشريط الجانبي', collapse: 'طيّ الشريط الجانبي' },
  toggle: { expand: 'توسيع', collapse: 'طيّ' },
  drawer: { label: 'تنقّل مساحة العمل', open: 'فتح التنقّل', close: 'إغلاق التنقّل' },
});

/** Coerce an untrusted locale to the two locales the sidebar knows. */
export function normalizeSidebarLocale(value) {
  return value === 'ar' ? 'ar' : 'en';
}

const AR_ACCOUNT_LABELS = Object.freeze({
  'Sign in': SIDEBAR_LABELS_AR.account.signIn,
  'Local workspace': SIDEBAR_LABELS_AR.account.localWorkspace,
  'Account': SIDEBAR_LABELS_AR.account.account,
  'Account unavailable': SIDEBAR_LABELS_AR.account.unavailable,
  'Checking account…': SIDEBAR_LABELS_AR.account.checking,
  'Locked': SIDEBAR_LABELS_AR.account.locked,
});

/**
 * Return a new deeply frozen model with every display string in Arabic when
 * `locale === 'ar'`. Ids, routes, actions, counts, aria-current, focus order
 * and preference state are copied verbatim from the input model.
 */
export function localizeSidebarModel(model, locale = 'en') {
  if (!isRecord(model)) return model;
  const tag = normalizeSidebarLocale(locale);
  const out = JSON.parse(JSON.stringify(model));
  out.locale = tag;
  out.dir = tag === 'ar' ? 'rtl' : 'ltr';
  if (tag !== 'ar') return deepFreeze(out);

  const ar = SIDEBAR_LABELS_AR;
  out.rail.label = out.rail && out.rail.collapsed ? ar.rail.expand : ar.rail.collapse;
  if (out.drawer) {
    out.drawer.ariaLabel = ar.drawer.label;
    if (out.drawer.trigger) out.drawer.trigger.ariaLabel = out.drawer.open ? ar.drawer.close : ar.drawer.open;
  }

  for (const group of out.groups || []) {
    const groupText = ar.groups[group.id];
    if (groupText) {
      group.label = groupText.label;
      if (Object.prototype.hasOwnProperty.call(group, 'ariaLabel')) group.ariaLabel = groupText.ariaLabel;
    }
    if (group.id === 'modeViews') {
      const experience = out.route && out.route.experience;
      group.label = ar.modeViewGroups[experience] || group.label;
      group.ariaLabel = group.label;
    }
    for (const item of group.items || []) {
      if (group.id === 'brand') {
        if (item.id === 'brand') {
          item.label = ar.groups.brand.label;
          item.accessibleLabel = ar.groups.brand.ariaLabel;
        }
      } else if (group.id === 'modes') {
        const mode = ar.modes[item.experience];
        if (mode) {
          item.label = mode.label;
          item.accessibleLabel = mode.accessibleLabel;
          item.description = mode.description;
        }
      } else if (group.id === 'quickActions') {
        const quick = ar.quickActions[item.context] || ar.quickActions.chat;
        const label = quick && quick[item.id.replace('quick:', '')];
        if (label) { item.label = label; item.accessibleLabel = label; }
      } else if (group.id === 'work') {
        const label = ar.work[item.id.replace('work:', '')];
        if (label) {
          item.label = label;
          item.accessibleLabel = label;
          if (item.badge) item.badge.ariaLabel = `${label}: ${item.badge.count}`;
        }
      } else if (group.id === 'tools') {
        const label = ar.tools[item.id.replace('tool:', '')];
        if (label) { item.label = label; item.accessibleLabel = label; }
      } else if (group.id === 'modeViews') {
        const label = ar.modeViews[item.id.replace('modeView:', '')];
        if (label) { item.label = label; item.accessibleLabel = label; }
      } else if (group.id === 'context') {
        if (item.id === 'context:workspace') {
          item.label = ar.context.workspace;
          item.accessibleLabel = ar.context.currentWorkspace;
        } else if (item.id === 'context:project') {
          item.label = ar.context.project;
          item.accessibleLabel = ar.context.currentProject;
        }
        if (item.id === 'context:project') {
          for (const option of item.options || []) if (option.value === '') option.label = ar.context.allProjects;
          if (!item.value) item.currentLabel = ar.context.allProjects;
        }
      } else if (group.id === 'account' && item.id === 'account') {
        if (!item.signedIn) item.label = AR_ACCOUNT_LABELS[item.label] || item.label;
        item.accessibleLabel = item.label;
        if (item.description === 'Local workspace') item.description = ar.account.localWorkspace;
        else if (item.description === 'Signed in') item.description = ar.account.signedIn;
      }
    }
    if (group.emptyMessage) {
      const translated = Object.keys(SIDEBAR_EMPTY_MESSAGES).find((key) => SIDEBAR_EMPTY_MESSAGES[key] === group.emptyMessage);
      if (translated) group.emptyMessage = ar.empty[translated];
    }
    if (group.toggle) {
      group.toggle.label = group.label;
      group.toggle.accessibleLabel = `${group.expanded ? ar.toggle.collapse : ar.toggle.expand} ${group.label}`;
    }
  }
  // JSON cloning breaks the shared references between `groups[].items`,
  // `entries` and `toggles`; rebuild those indexes from the localized groups
  // so every view of the same entry carries the same Arabic strings.
  out.entries = [];
  out.toggles = [];
  for (const group of out.groups || []) {
    for (const item of group.items || []) out.entries.push(item);
    if (group.toggle) out.toggles.push(group.toggle);
  }
  return deepFreeze(out);
}

// ---------------------------------------------------------------------------
// Counts: non-negative integers only, quiet badges that never show zero
// ---------------------------------------------------------------------------

/** Coerce one count to 0..999_999_999 (invalid values become 0). */
export function normalizeSidebarCount(value) {
  let number = 0;
  if (typeof value === 'number' && Number.isFinite(value)) number = Math.floor(value);
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) number = Number(value.trim());
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(999999999, Math.floor(number));
}

export function normalizeSidebarCounts(input) {
  const source = isRecord(input) ? input : {};
  const out = {};
  for (const key of SIDEBAR_COUNT_KEYS) out[key] = normalizeSidebarCount(source[key]);
  return out;
}

/**
 * Quiet count badge. Zero (or invalid) yields null so an empty section never
 * gets a "0" pill. Counts above 99 are visually capped at "99+" while the
 * accessible label always carries the real number.
 */
export function sidebarCountBadge(count, label = '') {
  const value = normalizeSidebarCount(count);
  if (!value) return null;
  const text = value > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : String(value);
  return {
    count: value,
    text,
    tone: 'quiet',
    ariaLabel: label ? `${label}: ${value}` : String(value),
  };
}

// ---------------------------------------------------------------------------
// Collapsed rail and expanded/collapsed groups — persistence helpers
// ---------------------------------------------------------------------------

export const DEFAULT_SIDEBAR_PREFERENCES = deepFreeze({
  version: SIDEBAR_PREFERENCES_VERSION,
  railCollapsed: false,
  groups: Object.fromEntries(SIDEBAR_COLLAPSIBLE_GROUP_IDS.map((id) => [id, true])),
});

/** Merge untrusted input over defaults. Unknown keys are dropped, wrong types become defaults. */
export function normalizeSidebarPreferences(input) {
  const source = isRecord(input) ? input : {};
  const sourceGroups = isRecord(source.groups) ? source.groups : {};
  const groups = {};
  for (const id of SIDEBAR_COLLAPSIBLE_GROUP_IDS) {
    groups[id] = typeof sourceGroups[id] === 'boolean' ? sourceGroups[id] : true;
  }
  return {
    version: SIDEBAR_PREFERENCES_VERSION,
    railCollapsed: typeof source.railCollapsed === 'boolean' ? source.railCollapsed : false,
    groups,
  };
}

/** Parse a serialized preferences value. Malformed, future-version or non-object input -> defaults. */
export function parseSidebarPreferences(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return normalizeSidebarPreferences(null);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return normalizeSidebarPreferences(null); }
  if (!isRecord(parsed) || parsed.version !== SIDEBAR_PREFERENCES_VERSION) return normalizeSidebarPreferences(null);
  return normalizeSidebarPreferences(parsed);
}

export function serializeSidebarPreferences(preferences) {
  return JSON.stringify(normalizeSidebarPreferences(preferences));
}

/** Storage adapter is injected (`{ getItem, setItem }`) so this module never touches globals. */
export function readSidebarPreferences(storage, key = SIDEBAR_PREFERENCES_KEY) {
  if (!storage || typeof storage.getItem !== 'function') return normalizeSidebarPreferences(null);
  try { return parseSidebarPreferences(storage.getItem(key)); } catch { return normalizeSidebarPreferences(null); }
}

export function writeSidebarPreferences(storage, preferences, key = SIDEBAR_PREFERENCES_KEY) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try { storage.setItem(key, serializeSidebarPreferences(preferences)); return true; } catch { return false; }
}

export function toggleSidebarGroup(preferences, groupId) {
  const current = normalizeSidebarPreferences(preferences);
  if (!SIDEBAR_COLLAPSIBLE_GROUP_IDS.includes(groupId)) return current;
  return {
    ...current,
    groups: { ...current.groups, [groupId]: !current.groups[groupId] },
  };
}

export function setSidebarGroupExpanded(preferences, groupId, expanded) {
  const current = normalizeSidebarPreferences(preferences);
  if (!SIDEBAR_COLLAPSIBLE_GROUP_IDS.includes(groupId)) return current;
  const value = typeof expanded === 'boolean' ? expanded : Boolean(expanded);
  if (current.groups[groupId] === value) return current;
  return { ...current, groups: { ...current.groups, [groupId]: value } };
}

export function setSidebarRailCollapsed(preferences, collapsed) {
  const current = normalizeSidebarPreferences(preferences);
  const value = typeof collapsed === 'boolean' ? collapsed : Boolean(collapsed);
  if (current.railCollapsed === value) return current;
  return { ...current, railCollapsed: value };
}

// ---------------------------------------------------------------------------
// List windowing: keep long pinned/projects/recents lists bounded and keep the
// active row reachable even when it is far beyond the first page.
// ---------------------------------------------------------------------------

/**
 * Window a list for rendering. `ensureIndex` (for example the active row) is
 * pulled into the visible slice by moving the start when it falls outside
 * [start,end).
 * Returns JSON-safe metadata (`hasMore`, `nextOffset`, `previousOffset`, ...).
 */
export function windowSidebarList(items, { offset = 0, limit = DEFAULT_LIST_LIMIT, ensureIndex = -1 } = {}) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;
  let size = Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_LIST_LIMIT;
  size = Math.max(1, Math.min(MAX_LIST_LIMIT, size));
  const result = (start, end) => ({
    items: list.slice(start, end),
    total,
    start,
    end,
    offset: start,
    limit: size,
    hasMore: end < total,
    hasPrevious: start > 0,
    nextOffset: end < total ? end : null,
    previousOffset: start > 0 ? Math.max(0, start - size) : null,
  });
  if (!total) return result(0, 0);
  let start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  if (start >= total) start = Math.max(0, total - size);
  let end = Math.min(total, start + size);
  const wanted = Number.isInteger(ensureIndex) ? ensureIndex : -1;
  if (wanted >= 0 && wanted < total && (wanted < start || wanted >= end)) {
    start = Math.max(0, Math.min(wanted, Math.max(0, total - size)));
    end = Math.min(total, start + size);
  }
  return result(start, end);
}

// ---------------------------------------------------------------------------
// Data normalization and strict scope
// ---------------------------------------------------------------------------

function normalizeWorkspaces(value) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(value)) return out;
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const id = cleanId(raw.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: cleanText(raw.name, id) });
  }
  return out;
}

function normalizeProjects(value) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(value)) return out;
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const id = cleanId(raw.id);
    const workspaceId = cleanId(raw.workspaceId);
    if (!id || !workspaceId || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, workspaceId, name: cleanText(raw.name, id) });
  }
  return out;
}

function timestampOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function conversationTimestamp(raw) {
  return Math.max(
    timestampOf(raw.lastActiveAt), timestampOf(raw.updatedAt), timestampOf(raw.createdAt),
    timestampOf(raw.updated_at), timestampOf(raw.created_at),
  );
}

function normalizeConversations(value) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(value)) return out;
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const id = cleanId(raw.id);
    const projectId = cleanId(raw.projectId);
    if (!id || !projectId || seen.has(id)) continue;
    seen.add(id);
    const workspaceId = cleanId(raw.workspaceId);
    const folderId = cleanId(raw.folderId) ?? cleanId(raw.folder) ?? null;
    out.push({
      id,
      projectId,
      workspaceId,
      folderId,
      title: cleanText(raw.title ?? raw.name, 'Untitled conversation'),
      pinned: raw.pinned === true,
      updatedAt: conversationTimestamp(raw),
    });
  }
  return out;
}

function recentConversationOrder(a, b) {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function limitFor(limits, id) {
  if (isRecord(limits)) {
    const value = isRecord(limits[id]) ? limits[id].limit : limits[id];
    if (Number.isFinite(value)) return Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(value)));
  }
  return DEFAULT_SIDEBAR_LIST_LIMITS[id];
}

function offsetFor(offsets, id) {
  if (isRecord(offsets)) {
    const value = isRecord(offsets[id]) ? offsets[id].offset : offsets[id];
    if (Number.isFinite(value)) return Math.max(0, Math.floor(value));
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Entry builders
// ---------------------------------------------------------------------------

function baseEntry(id, groupId, kind, label, accessibleLabel = label) {
  return {
    id,
    groupId,
    kind,
    label,
    accessibleLabel,
    active: false,
    ariaCurrent: null,
    current: false,
    disabled: false,
    focusable: true,
    tabIndex: -1,
    badge: null,
    showLabel: true,
  };
}

function makeToggle(groupId, label, collapsed, showLabel) {
  const expanded = !collapsed;
  return {
    id: `toggle:${groupId}`,
    groupId,
    kind: 'sectionToggle',
    label,
    accessibleLabel: `${expanded ? 'Collapse' : 'Expand'} ${label}`,
    expanded,
    ariaExpanded: expanded ? 'true' : 'false',
    ariaControls: `sidebar-section-${groupId}`,
    active: false,
    ariaCurrent: null,
    focusable: true,
    tabIndex: -1,
    disabled: false,
    showLabel,
    action: { type: 'toggleSidebarGroup', groupId, source: 'sidebar' },
  };
}

function listMeta(windowed) {
  return {
    total: windowed.total,
    start: windowed.start,
    end: windowed.end,
    offset: windowed.offset,
    limit: windowed.limit,
    hasMore: windowed.hasMore,
    hasPrevious: windowed.hasPrevious,
    nextOffset: windowed.nextOffset,
    previousOffset: windowed.previousOffset,
  };
}

function initialsFor(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

// ---------------------------------------------------------------------------
// Main model
// ---------------------------------------------------------------------------

/**
 * Build the complete unified-sidebar description for one route.
 *
 * @param {object} input
 * @param {object} input.route                 Existing experienceRoute shape (required, explicit workspaceId).
 * @param {Array}  [input.workspaces]          [{ id, name }] already-authorized workspaces.
 * @param {Array}  [input.projects]            [{ id, workspaceId, name }] (filtered to route.workspaceId).
 * @param {Array}  [input.conversations]       [{ id, projectId, title, pinned?, folderId?, updatedAt? }].
 * @param {object} [input.counts]              { goals, queue, backlog, progress, needsAction } for this scope.
 * @param {object} [input.preferences]         Persisted preferences (normalized defensively).
 * @param {object} [input.account]             { signedIn, name, email, initials }.
 * @param {object} [input.brand]               { name, href }.
 * @param {string} [input.focusId]             Roving-focus sink (must be in focusOrder to apply).
 * @param {string|number|object} [input.width] Viewport width OR `viewport` OR `drawer` state.
 * @param {'desktop'|'mobile'} [input.viewport]
 * @param {boolean} [input.drawerOpen]
 * @param {object} [input.drawer]              State from createSidebarDrawerState/sidebarDrawerReducer.
 * @param {object} [input.limits]              { pinned, projects, recents } (number or { limit }).
 * @param {object} [input.offsets]             { pinned, projects, recents } (number or { offset }).
 * @returns {object} deeply frozen, JSON-serializable sidebar model.
 */
export function createSidebarModel(input = {}) {
  if (!isRecord(input)) throw new TypeError('createSidebarModel requires an options object.');
  const route = normalizeRouteShape(input.route);
  const preferences = normalizeSidebarPreferences(input.preferences);
  const locale = normalizeSidebarLocale(input.locale);
  // V7-A1-06: an explicitly supplied list of enabled modes gates the mode rows.
  // Absent input means "all three" (unchanged V6.5 behaviour).
  const enabledModes = Array.isArray(input.enabledModes)
    ? SIDEBAR_MODES.map((mode) => mode.experience).filter((id) => input.enabledModes.includes(id))
    : null;

  let viewport = input.viewport;
  if (viewport !== 'mobile' && viewport !== 'desktop') {
    if (isRecord(input.drawer) && (input.drawer.viewport === 'mobile' || input.drawer.viewport === 'desktop')) viewport = input.drawer.viewport;
    else if (input.width !== undefined) viewport = sidebarViewport(input.width);
    else viewport = 'desktop';
  }
  const drawerOpenInput = input.drawerOpen !== undefined
    ? input.drawerOpen
    : (isRecord(input.drawer) ? input.drawer.open : false);
  const drawerOpen = viewport === 'mobile' && Boolean(drawerOpenInput);
  const desktopRailCollapsed = viewport === 'desktop' && preferences.railCollapsed;
  const showLabels = viewport === 'mobile' ? true : !preferences.railCollapsed;

  const workspaces = normalizeWorkspaces(input.workspaces);
  const allProjects = normalizeProjects(input.projects);
  const allConversations = normalizeConversations(input.conversations);
  const counts = normalizeSidebarCounts(input.counts);

  const scopedProjects = allProjects.filter((project) => project.workspaceId === route.workspaceId);
  const scopedProjectIds = new Set(scopedProjects.map((project) => project.id));
  const activeProjectKnown = Boolean(route.projectId && scopedProjectIds.has(route.projectId));
  const scopedConversations = route.projectId && activeProjectKnown
    ? allConversations.filter((conversation) => conversation.projectId === route.projectId
      && (conversation.workspaceId === null || conversation.workspaceId === route.workspaceId))
    : [];
  const activeWorkspace = workspaces.find((workspace) => workspace.id === route.workspaceId) || null;
  const activeProject = scopedProjects.find((project) => project.id === route.projectId) || null;

  const brandName = cleanText(isRecord(input.brand) ? input.brand.name : null, 'Vanthor');
  const brandHref = cleanText(isRecord(input.brand) ? input.brand.href : null, '/v3');

  const groupBuilders = {};

  // --- brand row -----------------------------------------------------------
  {
    const brandEntry = { ...baseEntry('brand', 'brand', 'brand', brandName, brandName), href: brandHref };
    brandEntry.showLabel = showLabels;
    groupBuilders.brand = {
      hidden: false, collapsible: false, collapsed: false, empty: false, emptyMessage: null,
      total: 1, hasMore: false, list: null, toggle: null, items: [brandEntry],
      label: brandName, ariaLabel: brandName,
    };
  }

  // --- current workspace / project ----------------------------------------
  {
    const workspaceOptions = workspaces.map((workspace) => ({
      value: workspace.id,
      label: workspace.name,
      workspaceId: workspace.id,
      current: workspace.id === route.workspaceId,
      action: { type: 'switchWorkspace', workspaceId: workspace.id, source: 'sidebar-workspace' },
    }));
    const projectOptions = [
      {
        value: '',
        label: 'All projects',
        projectId: null,
        current: route.projectId === null,
        action: { type: 'switchProject', projectId: null, source: 'sidebar-project' },
      },
      ...scopedProjects.map((project) => ({
        value: project.id,
        label: project.name,
        projectId: project.id,
        current: project.id === route.projectId,
        action: { type: 'switchProject', projectId: project.id, source: 'sidebar-project' },
      })),
    ];
    const workspaceDisabled = workspaceOptions.length === 0;
    const projectDisabled = scopedProjects.length === 0;
    const workspaceSelect = {
      ...baseEntry('context:workspace', 'context', 'workspaceSelect', 'Workspace', 'Current workspace'),
      value: route.workspaceId,
      currentLabel: activeWorkspace ? activeWorkspace.name : route.workspaceId,
      options: workspaceOptions,
      disabled: workspaceDisabled,
      focusable: !workspaceDisabled,
      showLabel: showLabels,
    };
    const projectSelect = {
      ...baseEntry('context:project', 'context', 'projectSelect', 'Project', 'Current project'),
      value: route.projectId || '',
      currentLabel: route.projectId ? (activeProject ? activeProject.name : route.projectId) : 'All projects',
      options: projectOptions,
      disabled: projectDisabled,
      focusable: !projectDisabled,
      showLabel: showLabels,
    };
    groupBuilders.context = {
      hidden: false, collapsible: false, collapsed: false, empty: false, emptyMessage: null,
      total: 2, hasMore: false, list: null, toggle: null, items: [workspaceSelect, projectSelect],
    };
  }

  // --- modes (exactly Chat / Code / Game Studio) ---------------------------
  {
    const items = SIDEBAR_MODES.map((mode) => {
      const target = normalizeRouteShape({
        workspaceId: route.workspaceId,
        experience: mode.experience,
        projectId: route.projectId,
        view: mode.view,
        conversationId: null,
        folderId: null,
      });
      const modeEnabled = enabledModes === null ? true : enabledModes.includes(mode.experience);
      return {
        ...baseEntry(`mode:${mode.id}`, 'modes', 'mode', mode.label, mode.accessibleLabel),
        description: mode.description,
        experience: mode.experience,
        view: mode.view,
        current: route.experience === mode.experience,
        route: target,
        action: { type: 'switchExperience', experience: mode.experience, source: 'sidebar' },
        enabled: modeEnabled,
        disabled: !modeEnabled,
        focusable: modeEnabled,
        showLabel: showLabels,
      };
    });
    groupBuilders.modes = {
      hidden: false, collapsible: false, collapsed: false, empty: false, emptyMessage: null,
      total: items.length, hasMore: false, list: null, toggle: null, items,
    };
  }

  // --- contextual quick actions (per experience) ---------------------------
  {
    // Fall back only for an unknown experience (the route normalizer already
    // rejects one). A known experience must never inherit Chat's actions.
    const quick = Object.prototype.hasOwnProperty.call(SIDEBAR_QUICK_ACTIONS, route.experience)
      ? SIDEBAR_QUICK_ACTIONS[route.experience]
      : SIDEBAR_QUICK_ACTIONS.chat;
    const items = Object.entries(quick).map(([key, action]) => {
      return {
        ...baseEntry(`quick:${key}`, 'quickActions', 'quickAction', action.label, action.label),
        command: action.command,
        context: route.experience,
        shortcut: action.shortcut ? { ...action.shortcut } : null,
        showLabel: showLabels,
      };
    });
    groupBuilders.quickActions = {
      hidden: false, collapsible: false, collapsed: false, empty: false, emptyMessage: null,
      total: items.length, hasMore: false, list: null, toggle: null, items,
    };
  }

  // --- work (Goals, Queue, Backlog, Progress, Needs action) ----------------
  {
    const items = SIDEBAR_WORK_ITEMS.map((item) => {
      const target = normalizeRouteShape({ ...route, view: item.view });
      const count = counts[item.countKey];
      return {
        ...baseEntry(`work:${item.id}`, 'work', 'work', item.label, item.label),
        view: item.view,
        count,
        badge: sidebarCountBadge(count, item.label),
        route: target,
        action: { type: 'navigate', view: item.view, source: 'sidebar' },
        showLabel: showLabels,
      };
    });
    const collapsed = preferences.groups.work === false;
    const toggle = makeToggle('work', 'Work', collapsed, showLabels);
    groupBuilders.work = {
      hidden: false, collapsible: true, collapsed, expanded: !collapsed, empty: false, emptyMessage: null,
      total: items.length, hasMore: false, list: null, toggle, items,
    };
  }

  // --- conversation entries, shared by Pinned and Recent conversations ----
  const conversationEntry = (conversation, groupId) => {
    const folderId = conversation.folderId ?? route.folderId ?? null;
    const target = normalizeRouteShape({
      workspaceId: route.workspaceId,
      experience: 'chat',
      projectId: route.projectId,
      view: 'chat',
      conversationId: conversation.id,
      folderId,
    });
    return {
      ...baseEntry(`conversation:${conversation.id}`, groupId, 'conversation', conversation.title, conversation.title),
      conversationId: conversation.id,
      projectId: route.projectId,
      pinned: groupId === 'pinned',
      route: target,
      action: {
        type: 'navigate', experience: 'chat', view: 'chat',
        conversationId: conversation.id, folderId, source: 'sidebar-conversation',
      },
      showLabel: showLabels,
    };
  };
  const conversationIsActive = (conversation) => route.experience === 'chat'
    && route.view === 'chat' && route.conversationId === conversation.id;

  {
    const pinnedConversations = scopedConversations.filter((conversation) => conversation.pinned).sort(recentConversationOrder);
    const pinnedEntries = pinnedConversations.map((conversation) => conversationEntry(conversation, 'pinned'));
    const wanted = pinnedConversations.findIndex(conversationIsActive);
    const windowed = windowSidebarList(pinnedEntries, {
      offset: offsetFor(input.offsets, 'pinned'),
      limit: limitFor(input.limits, 'pinned'),
      ensureIndex: wanted,
    });
    const hidden = pinnedEntries.length === 0;
    const collapsed = preferences.groups.pinned === false;
    const toggle = hidden ? null : makeToggle('pinned', 'Pinned', collapsed, showLabels);
    groupBuilders.pinned = {
      hidden, collapsible: true, collapsed, expanded: !collapsed, empty: pinnedEntries.length === 0, emptyMessage: null,
      total: windowed.total, hasMore: windowed.hasMore, list: listMeta(windowed), toggle, items: windowed.items,
    };
  }

  {
    const projectEntries = scopedProjects.map((project) => ({
      ...baseEntry(`project:${project.id}`, 'projects', 'project', project.name, project.name),
      projectId: project.id,
      workspaceId: project.workspaceId,
      current: project.id === route.projectId,
      action: { type: 'switchProject', projectId: project.id, source: 'sidebar-project' },
      showLabel: showLabels,
    }));
    const wanted = scopedProjects.findIndex((project) => project.id === route.projectId);
    const windowed = windowSidebarList(projectEntries, {
      offset: offsetFor(input.offsets, 'projects'),
      limit: limitFor(input.limits, 'projects'),
      ensureIndex: wanted,
    });
    const collapsed = preferences.groups.projects === false;
    const toggle = makeToggle('projects', 'Projects', collapsed, showLabels);
    const empty = projectEntries.length === 0;
    groupBuilders.projects = {
      hidden: false, collapsible: true, collapsed, expanded: !collapsed, empty,
      emptyMessage: empty ? SIDEBAR_EMPTY_MESSAGES.projects : null,
      total: windowed.total, hasMore: windowed.hasMore, list: listMeta(windowed), toggle, items: windowed.items,
    };
  }

  {
    const recentConversations = scopedConversations.filter((conversation) => !conversation.pinned).sort(recentConversationOrder);
    const recentEntries = recentConversations.map((conversation) => conversationEntry(conversation, 'recents'));
    const wanted = recentConversations.findIndex(conversationIsActive);
    const windowed = windowSidebarList(recentEntries, {
      offset: offsetFor(input.offsets, 'recents'),
      limit: limitFor(input.limits, 'recents'),
      ensureIndex: wanted,
    });
    const collapsed = preferences.groups.recents === false;
    const toggle = makeToggle('recents', 'Recent conversations', collapsed, showLabels);
    let emptyMessage = null;
    if (recentEntries.length === 0) {
      if (!route.projectId) emptyMessage = SIDEBAR_EMPTY_MESSAGES.recentsNoProject;
      else if (scopedConversations.length > 0) emptyMessage = SIDEBAR_EMPTY_MESSAGES.recentsAllPinned;
      else emptyMessage = SIDEBAR_EMPTY_MESSAGES.recents;
    }
    groupBuilders.recents = {
      hidden: false, collapsible: true, collapsed, expanded: !collapsed,
      empty: recentEntries.length === 0, emptyMessage,
      total: windowed.total, hasMore: windowed.hasMore, list: listMeta(windowed), toggle, items: windowed.items,
    };
  }

  // --- current-mode views (Code files/changes/tests, Game tabs) ------------
  {
    const definitions = SIDEBAR_MODE_VIEWS[route.experience] || [];
    const items = definitions.map((definition) => ({
      ...baseEntry(`modeView:${definition.id}`, 'modeViews', 'modeView', definition.label, definition.label),
      view: definition.view,
      experience: route.experience,
      route: normalizeRouteShape({ ...route, experience: route.experience, view: definition.view }),
      action: { type: 'navigate', view: definition.view, source: 'sidebar' },
      showLabel: showLabels,
    }));
    const hidden = items.length === 0;
    const collapsed = preferences.groups.modeViews === false;
    const label = modeViewGroupLabel(EXPERIENCE_META[route.experience].label);
    const toggle = hidden ? null : makeToggle('modeViews', label, collapsed, showLabels);
    groupBuilders.modeViews = {
      hidden, collapsible: true, collapsed, expanded: !collapsed, empty: hidden, emptyMessage: null,
      total: items.length, hasMore: false, list: null, toggle, items,
      label, ariaLabel: label,
    };
  }

  // --- tools ---------------------------------------------------------------
  {
    const items = SIDEBAR_TOOL_ITEMS.map((item) => ({
      ...baseEntry(`tool:${item.id}`, 'tools', 'tool', item.label, item.label),
      view: item.view,
      route: normalizeRouteShape({ ...route, view: item.view }),
      action: { type: 'navigate', view: item.view, source: 'sidebar' },
      showLabel: showLabels,
    }));
    const collapsed = preferences.groups.tools === false;
    const toggle = makeToggle('tools', 'Tools', collapsed, showLabels);
    groupBuilders.tools = {
      hidden: false, collapsible: true, collapsed, expanded: !collapsed, empty: false, emptyMessage: null,
      total: items.length, hasMore: false, list: null, toggle, items,
    };
  }

  // --- account footer ------------------------------------------------------
  {
    const accountInput = isRecord(input.account) ? input.account : {};
    const signedIn = accountInput.signedIn === true;
    const name = cleanText(accountInput.name, signedIn ? 'Account' : 'Sign in');
    const label = signedIn ? name : cleanText(accountInput.label, 'Sign in');
    const description = signedIn ? cleanText(accountInput.email, 'Signed in') : 'Local workspace';
    const initials = signedIn
      ? (cleanText(accountInput.initials, '') || initialsFor(name))
      : cleanText(accountInput.initials, '');
    const accountEntry = {
      ...baseEntry('account', 'account', 'account', label, label),
      description,
      signedIn,
      name,
      initials,
      action: { type: 'openAccountMenu', source: 'sidebar-account' },
      showLabel: showLabels,
    };
    groupBuilders.account = {
      hidden: false, collapsible: false, collapsed: false, empty: false, emptyMessage: null,
      total: 1, hasMore: false, list: null, toggle: null, items: [accountEntry],
    };
  }

  // --- assemble in the one fixed IA order ---------------------------------
  const groups = SIDEBAR_GROUPS.map((descriptor) => {
    const built = groupBuilders[descriptor.id];
    if (!built) throw new Error(`sidebarModel: missing group builder for ${descriptor.id}`);
    const collapsible = descriptor.collapsible === true;
    const collapsed = collapsible ? Boolean(built.collapsed) : false;
    return {
      ...descriptor,
      ...built,
      label: built.label ?? descriptor.label,
      ariaLabel: built.ariaLabel ?? descriptor.ariaLabel,
      collapsible,
      collapsed,
      expanded: collapsible ? !collapsed : true,
      headingId: descriptor.headingLevel ? `sidebar-heading-${descriptor.id}` : null,
      items: built.items || [],
    };
  });

  // A destination entry is active iff its target route IS the current route.
  const activeIds = [];
  for (const group of groups) {
    for (const item of group.items) {
      if (!item.route) continue;
      item.active = routesEqual(route, item.route);
      item.ariaCurrent = item.active ? 'page' : null;
      if (item.active) activeIds.push(item.id);
    }
  }

  // A collapsed group keeps its entries (and their active state) but removes
  // them from keyboard focus until it is expanded again.
  for (const group of groups) {
    if (group.collapsible && group.collapsed) {
      for (const item of group.items) item.focusable = false;
    }
  }

  const focusOrder = [];
  for (const group of groups) {
    if (group.hidden) continue;
    if (group.toggle) focusOrder.push(group.toggle.id);
    for (const item of group.items) if (item.focusable) focusOrder.push(item.id);
  }

  const explicitFocus = typeof input.focusId === 'string' && focusOrder.includes(input.focusId) ? input.focusId : null;
  const activeFocusable = activeIds.find((id) => focusOrder.includes(id)) || null;
  const rovingId = explicitFocus || activeFocusable || focusOrder[0] || null;
  for (const group of groups) {
    if (group.toggle) group.toggle.tabIndex = group.toggle.id === rovingId ? 0 : -1;
    for (const item of group.items) item.tabIndex = item.focusable && item.id === rovingId ? 0 : -1;
  }

  const entries = [];
  for (const group of groups) for (const item of group.items) entries.push(item);
  const toggles = [];
  for (const group of groups) if (group.toggle) toggles.push(group.toggle);

  const viewportForModel = viewport;
  const rail = {
    collapsed: desktopRailCollapsed,
    preference: preferences.railCollapsed,
    applied: viewportForModel === 'desktop',
    showLabels,
    label: desktopRailCollapsed ? 'Expand sidebar' : 'Collapse sidebar',
    ariaExpanded: desktopRailCollapsed ? 'false' : 'true',
    controlsId: 'v3-sidebar',
    action: { type: 'toggleSidebarRail', source: 'sidebar' },
  };
  const drawer = {
    viewport: viewportForModel,
    mobile: viewportForModel === 'mobile',
    open: drawerOpen,
    hidden: !drawerOpen,
    modal: drawerOpen,
    scrimHidden: !drawerOpen,
    trapFocus: drawerOpen,
    mainInert: drawerOpen,
    bodyScrollLocked: drawerOpen,
    closeOnEscape: true,
    closeOnScrim: true,
    closeOnNavigate: true,
    ariaLabel: 'Workspace navigation',
    trigger: {
      id: SIDEBAR_TRIGGER_ID,
      controlsId: 'v3-sidebar',
      ariaExpanded: drawerOpen ? 'true' : 'false',
      ariaLabel: drawerOpen ? 'Close navigation' : 'Open navigation',
    },
  };

  const model = {
    version: SIDEBAR_MODEL_VERSION,
    route,
    viewport: viewportForModel,
    locale,
    dir: locale === 'ar' ? 'rtl' : 'ltr',
    rail,
    drawer,
    preferences,
    counts,
    groups,
    entries,
    toggles,
    focusOrder,
    rovingId,
    activeId: activeIds.length === 1 ? activeIds[0] : null,
    activeIds,
    activeCount: activeIds.length,
  };
  // V7-A1-06: the unified workspace tree is optional and additive. A caller
  // that already built it with createWorkspaceTreeModel() passes it as
  // `input.workspaceTree`; this pure module never imports a second helper (the
  // existing purity contract keeps exactly one import). The pane key is
  // echoed back as `windowId` so the shell can address per-pane state.
  if (isRecord(input.workspaceTree)) {
    model.workspaceTree = input.workspaceTree;
    model.windowId = (typeof input.windowId === 'string' && input.windowId.trim())
      ? input.windowId.trim()
      : (typeof input.workspaceTree.windowId === 'string' ? input.workspaceTree.windowId : 'main');
  } else if (typeof input.windowId === 'string' && input.windowId.trim()) {
    model.windowId = input.windowId.trim();
  }
  return locale === 'ar' ? localizeSidebarModel(model, 'ar') : deepFreeze(model);
}

// ---------------------------------------------------------------------------
// Destination identity helpers (duplicate detection)
// ---------------------------------------------------------------------------

export function sidebarDestinationKey(route) {
  const normalized = normalizeRouteShape(route);
  return JSON.stringify([
    normalized.workspaceId, normalized.experience, normalized.projectId,
    normalized.view, normalized.conversationId, normalized.folderId,
  ]);
}

/** All navigation destinations currently in the model (entries carrying a route). */
export function collectSidebarDestinations(model) {
  const out = [];
  if (!model || !Array.isArray(model.groups)) return out;
  for (const group of model.groups) {
    for (const item of group.items || []) {
      if (!item.route) continue;
      out.push({ id: item.id, groupId: group.id, kind: item.kind, key: sidebarDestinationKey(item.route) });
    }
  }
  return out;
}

/** Group duplicate destinations by route key; healthy models return []. */
export function findDuplicateDestinations(model) {
  const groups = new Map();
  for (const destination of collectSidebarDestinations(model)) {
    const bucket = groups.get(destination.key) || [];
    bucket.push(destination.id);
    groups.set(destination.key, bucket);
  }
  const duplicates = [];
  for (const [key, ids] of groups) if (ids.length > 1) duplicates.push({ key, ids });
  return duplicates;
}

// ---------------------------------------------------------------------------
// Keyboard navigation: roving focus inside the model.focusOrder sequence
// ---------------------------------------------------------------------------

/** Find an entry or section-toggle target by id (null when unknown). */
export function findSidebarFocusTarget(model, id) {
  if (!model || !Array.isArray(model.groups)) return null;
  for (const group of model.groups) {
    if (group.toggle && group.toggle.id === id) return group.toggle;
    for (const item of group.items || []) if (item.id === id) return item;
  }
  return null;
}

const KEY_ALIASES = Object.freeze({
  Down: 'ArrowDown', Up: 'ArrowUp', Left: 'ArrowLeft', Right: 'ArrowRight',
  Esc: 'Escape', Space: ' ', Spacebar: ' ',
});

/**
 * Resolve one key press in the sidebar's roving-focus sequence.
 *
 * Vertical keys move through `model.focusOrder` (wrapping); Home/End jump to
 * the ends. Enter/Space activate the focused entry or toggle a section
 * heading; ArrowLeft/ArrowRight (swapped with `{ rtl: true }`) collapse/expand
 * a section and move between a heading and its first child. Escape asks the
 * caller to dismiss the drawer; the browser owns Tab (handled:false).
 */
export function resolveSidebarKey(model, currentId, key, options = {}) {
  const none = { handled: false, focusId: null, activate: false, toggleGroup: null, dismiss: false };
  if (!model || !Array.isArray(model.focusOrder) || !model.focusOrder.length) return none;
  const order = model.focusOrder;
  const normalized = KEY_ALIASES[key] || key;
  const index = order.indexOf(currentId);
  const target = findSidebarFocusTarget(model, currentId);
  const isToggle = Boolean(target && target.kind === 'sectionToggle');
  const hit = (focusId) => ({ handled: true, focusId, activate: false, toggleGroup: null, dismiss: false });
  const advanceKey = options.rtl ? 'ArrowLeft' : 'ArrowRight';
  const retreatKey = options.rtl ? 'ArrowRight' : 'ArrowLeft';

  if (normalized === 'ArrowDown') return hit(order[(index < 0 ? 0 : index + 1) % order.length]);
  if (normalized === 'ArrowUp') return hit(order[index < 0 ? order.length - 1 : (index - 1 + order.length) % order.length]);
  if (normalized === 'Home') return hit(order[0]);
  if (normalized === 'End') return hit(order[order.length - 1]);
  if (normalized === 'Escape') return { handled: true, focusId: null, activate: false, toggleGroup: null, dismiss: true };
  if (normalized === 'Enter' || normalized === ' ') {
    if (!target) return none;
    if (isToggle) return { handled: true, focusId: currentId, activate: false, toggleGroup: target.groupId, dismiss: false };
    return { handled: true, focusId: currentId, activate: true, toggleGroup: null, dismiss: false };
  }
  if (normalized === advanceKey) {
    if (!isToggle) return none;
    if (!target.expanded) return { handled: true, focusId: currentId, activate: false, toggleGroup: target.groupId, dismiss: false };
    const group = model.groups.find((candidate) => candidate.id === target.groupId);
    const firstChild = group && (group.items || []).find((item) => item.focusable);
    return hit(firstChild ? firstChild.id : currentId);
  }
  if (normalized === retreatKey) {
    if (isToggle) {
      if (target.expanded) return { handled: true, focusId: currentId, activate: false, toggleGroup: target.groupId, dismiss: false };
      return hit(currentId);
    }
    if (target) {
      const group = model.groups.find((candidate) => candidate.id === target.groupId);
      if (group && group.collapsible && group.toggle) return hit(group.toggle.id);
    }
    return none;
  }
  return none;
}

// ---------------------------------------------------------------------------
// Focus return tokens (drawer close / re-render restore)
// ---------------------------------------------------------------------------

function scrollTopValue(value) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return number;
}

/**
 * Remember where focus was (entry), where it came from (trigger) and where to
 * land after a successful navigation (fallback heading), plus the sidebar
 * scroll offset that was visible at capture time.
 */
export function createSidebarFocusToken({
  entryId = null, triggerId = SIDEBAR_TRIGGER_ID, fallbackId = SIDEBAR_FALLBACK_FOCUS_ID, scrollTop = 0,
} = {}) {
  return {
    entryId: cleanId(entryId),
    triggerId: cleanId(triggerId) || SIDEBAR_TRIGGER_ID,
    fallbackId: cleanId(fallbackId) || SIDEBAR_FALLBACK_FOCUS_ID,
    scrollTop: scrollTopValue(scrollTop),
  };
}

/**
 * Choose the next focus id from a token using only ids that exist right now.
 *  - dismiss: return to the trigger (then the prior entry, then fallback)
 *  - navigate: land on the main heading (then trigger, then prior entry)
 *  - restore: re-render recovery — prior entry, trigger, fallback
 * Also returns the scrollTop to restore. `availableIds` must reflect the DOM
 * after the action (a closed mobile drawer's entries are not available).
 */
export function resolveSidebarFocusReturn(token, { reason = 'dismiss', availableIds = [] } = {}) {
  const source = isRecord(token) ? token : {};
  const available = new Set(Array.isArray(availableIds) ? availableIds.filter((id) => typeof id === 'string') : []);
  const entryId = cleanId(source.entryId);
  const triggerId = cleanId(source.triggerId) || SIDEBAR_TRIGGER_ID;
  const fallbackId = cleanId(source.fallbackId) || SIDEBAR_FALLBACK_FOCUS_ID;
  let order;
  if (reason === 'navigate') order = [fallbackId, triggerId, entryId];
  else if (reason === 'restore') order = [entryId, triggerId, fallbackId];
  else order = [triggerId, entryId, fallbackId];
  const focusId = order.find((id) => id && available.has(id)) || null;
  const scrollTop = scrollTopValue(source.scrollTop);
  return { focusId, restoreScroll: scrollTop > 0, scrollTop };
}

// ---------------------------------------------------------------------------
// Mobile drawer state machine
// ---------------------------------------------------------------------------

/** Existing shell breakpoint: max-width 980px is the mobile drawer layout. */
export function sidebarViewport(width) {
  const number = typeof width === 'number' ? width : Number(width);
  if (!Number.isFinite(number)) return 'desktop';
  return number <= SIDEBAR_MOBILE_MAX_WIDTH ? 'mobile' : 'desktop';
}

export function createSidebarDrawerState({ width = SIDEBAR_MOBILE_MAX_WIDTH + 1, viewport, open = false } = {}) {
  const resolvedViewport = viewport === 'mobile' || viewport === 'desktop' ? viewport : sidebarViewport(width);
  return {
    viewport: resolvedViewport,
    open: resolvedViewport === 'mobile' && Boolean(open),
    token: null,
    focusRequest: null,
    revision: 0,
  };
}

/**
 * Pure drawer transitions.
 *  - open (mobile only; captures a focus token from entryId/triggerId/scrollTop)
 *  - dismiss / close / escape / scrim -> closed + dismiss focus request
 *  - navigate -> closed + navigate focus request (land on main heading)
 *  - toggle | setViewport | focusConsumed
 * The caller resolves `state.focusRequest` with resolveSidebarDrawerFocus()
 * and then dispatches focusConsumed so the same request is not applied twice.
 */
export function sidebarDrawerReducer(state, action = {}) {
  const valid = isRecord(state) && (state.viewport === 'mobile' || state.viewport === 'desktop');
  if (!valid) return createSidebarDrawerState();
  const viewport = state.viewport;
  const open = viewport === 'mobile' && state.open === true;
  const revision = Number.isInteger(state.revision) && state.revision >= 0 ? state.revision : 0;
  const type = isRecord(action) ? action.type : null;
  const nextRevision = revision + 1;

  if (type === 'open') {
    if (viewport !== 'mobile' || open) return state;
    return {
      viewport, open: true,
      token: createSidebarFocusToken({
        entryId: action.entryId, triggerId: action.triggerId,
        fallbackId: action.fallbackId, scrollTop: action.scrollTop,
      }),
      focusRequest: null,
      revision: nextRevision,
    };
  }
  if (type === 'close' || type === 'dismiss' || type === 'escape' || type === 'scrim' || type === 'navigate') {
    if (!open) return state;
    return {
      viewport, open: false, token: state.token,
      focusRequest: { reason: type === 'navigate' ? 'navigate' : 'dismiss', revision: nextRevision },
      revision: nextRevision,
    };
  }
  if (type === 'toggle') {
    return sidebarDrawerReducer(state, { type: open ? 'dismiss' : 'open' });
  }
  if (type === 'setViewport') {
    let nextViewport = action.viewport;
    if (nextViewport !== 'mobile' && nextViewport !== 'desktop') nextViewport = sidebarViewport(action.width);
    if (nextViewport === viewport) return state;
    return {
      viewport: nextViewport, open: false, token: open ? state.token : null,
      focusRequest: open ? { reason: 'dismiss', revision: nextRevision } : null,
      revision: nextRevision,
    };
  }
  if (type === 'focusConsumed') {
    if (!state.focusRequest || state.focusRequest.revision !== action.revision) return state;
    return { ...state, focusRequest: null };
  }
  return state;
}

/** Resolve the pending focus request after a drawer transition (null if none). */
export function resolveSidebarDrawerFocus(state, availableIds = []) {
  if (!isRecord(state) || !state.focusRequest || !state.token) return null;
  const resolved = resolveSidebarFocusReturn(state.token, {
    reason: state.focusRequest.reason,
    availableIds,
  });
  return { ...resolved, revision: state.focusRequest.revision };
}
