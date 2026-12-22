// V10 H01/H04/H05 — pure deterministic headless Help Center / contextual help
// UI controller.
//
// Scope: a synchronous, DOM-free, network-free state machine. It never reads a
// clock, randomness, files or the workspace; callers inject a help index (or
// source), a search adapter and an optional contextual-help resolver. There is
// no action dispatcher: opening and using help only performs read-only lookups
// and returns plain frozen data plus focus and aria-live metadata.
//
// Public surface:
//   createHelpUiController({ index | source, searchAdapter, contextualResolver?, openShortcut?, locale? })
//   createHelpSearchAdapter(index)       — optional adapter helper around helpCenter.searchHelp
//   resolveHelpUiLocale(requested, options)
//   helpUiDirection(locale)
//   buildHelpUiNavigation(index, locale) — deterministic grouped navigation
//   HELP_UI_CAPABILITIES / HELP_UI_SNAPSHOT_KEYS / HELP_UI_DEFAULT_FILTERS
//   HELP_UI_DEFAULT_OPEN_SHORTCUT / HELP_UI_MAX_SEARCH_LIMIT / HelpUiError
//
// Deep links are locale-independent `<slug>#<anchor>` values from helpCenter.
// Every public state is deeply frozen. Controller methods return the new state;
// a call that changes nothing returns the same object. Search and contextual
// resolution are synchronous by contract (a returned Promise is treated as an
// explicit error state, never awaited).

import {
  buildHelpIndex,
  searchHelp,
  getHelpArticle,
  resolveHelpDeepLink,
  HelpCenterError,
} from './helpCenter.js';

export const HELP_UI_SCHEMA = 'shall.help.ui.state.v1';
export const HELP_UI_VERSION = 1;
export const HELP_UI_MAX_SEARCH_LIMIT = 50;
export const HELP_UI_DEFAULT_SEARCH_LIMIT = 5;

/** The caller-owned snapshot we preserve across a contextual-help session. */
export const HELP_UI_SNAPSHOT_KEYS = Object.freeze([
  'conversation',
  'draft',
  'selection',
  'scroll',
]);

/**
 * Fixed capability statement carried by every state. Help is read-only: there
 * is no action port on the controller, so opening help cannot submit a prompt,
 * dispatch an action, change permissions or write anything.
 */
export const HELP_UI_CAPABILITIES = deepFreeze({
  readOnly: true,
  noAction: true,
  invokesDescribedAction: false,
  submitsPrompts: false,
  writes: false,
  mutates: false,
  network: false,
  dispatches: false,
  changesPermissions: false,
  opensUi: false,
  actionTaken: 'none',
  sideEffects: 'none',
});

export const HELP_UI_DEFAULT_FILTERS = Object.freeze({ category: null, limit: HELP_UI_DEFAULT_SEARCH_LIMIT });
export const HELP_UI_DEFAULT_OPEN_SHORTCUT = Object.freeze({ key: 'F1', modifiers: Object.freeze([]) });

const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur', 'yi', 'ps', 'sd', 'dv', 'ug']);
const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/;

export class HelpUiError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HelpUiError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';

function cloneData(value, code = 'help/invalid-input', label = 'value') {
  try {
    return structuredClone(value);
  } catch {
    throw new HelpUiError(code, `${label} must be plain cloneable data (no functions, symbols or cycles)`);
  }
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

/** Direction for a BCP-47-like locale tag (rtl for Arabic/Hebrew-family bases). */
export function helpUiDirection(locale) {
  if (typeof locale !== 'string') return 'ltr';
  const base = locale.trim().toLowerCase().replace(/_/g, '-').split('-')[0];
  return RTL_LANGUAGES.has(base) ? 'rtl' : 'ltr';
}

function normalizeLocaleInput(input) {
  if (typeof input !== 'string') return null;
  const normalized = input.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized || normalized.length > 35 || !LOCALE_RE.test(normalized)) return null;
  return normalized;
}

/**
 * Explicit locale negotiation: exact locale -> base language -> declared fallback.
 * Returns the requested tag untouched (for display) plus the active locale, its
 * writing direction and the fully inspectable fallback record.
 */
export function resolveHelpUiLocale(requestedLocale, options = {}) {
  if (!isRecord(options)) throw new HelpUiError('help/invalid-locale-options', 'locale options must be an object');
  const declared = Array.isArray(options.locales) && options.locales.length > 0
    ? options.locales.filter((entry) => typeof entry === 'string' && entry.trim())
    : ['en'];
  const fallbackLocale = declared.includes(options.fallbackLocale) ? options.fallbackLocale : declared[0];
  const defaultLocale = declared.includes(options.defaultLocale) ? options.defaultLocale : fallbackLocale;
  const raw = requestedLocale === undefined || requestedLocale === null ? defaultLocale : requestedLocale;
  const requested = typeof raw === 'string' ? raw.trim() : '';
  const normalized = normalizeLocaleInput(requested);
  if (normalized === null) {
    throw new HelpUiError('help/invalid-locale', 'locale must be a BCP-47-like string such as en, en-US or ar-EG');
  }
  let active = normalized;
  let reason = null;
  if (!declared.includes(active)) {
    const base = normalized.split('-')[0];
    if (declared.includes(base)) {
      active = base;
      reason = 'base-language';
    } else {
      active = defaultLocale;
      reason = 'unsupported-locale';
    }
  }
  const used = active !== normalized;
  return deepFreeze({
    requested,
    requestedLocale: requested,
    active,
    locale: active,
    direction: helpUiDirection(active),
    fallback: {
      used,
      requestedLocale: requested,
      resultLocale: active,
      reason,
      chain: used ? [requested, active] : [requested],
    },
  });
}

function localeLabel(entry, locale, fallbackLocale, fallbackLabel) {
  if (isRecord(entry)) {
    const direct = entry[locale];
    if (typeof direct === 'string' && direct) return direct;
    const fallback = entry[fallbackLocale];
    if (typeof fallback === 'string' && fallback) return fallback;
    if (typeof entry.en === 'string' && entry.en) return entry.en;
  }
  if (typeof entry === 'string' && entry) return entry;
  return fallbackLabel;
}

/**
 * Deterministic grouped navigation built from the approved source categories.
 * Groups and articles keep the source order; every title comes from
 * helpCenter.getHelpArticle (which records an explicit translation fallback).
 */
export function buildHelpUiNavigation(index, locale = 'en') {
  if (!isRecord(index) || !isRecord(index.articlesIndex)) {
    throw new HelpUiError('help/invalid-index', 'buildHelpUiNavigation requires an index from buildHelpIndex');
  }
  const activeLocale = typeof locale === 'string' && locale ? locale : index.defaultLocale;
  const fallbackLocale = index.fallbackLocale ?? index.defaultLocale ?? activeLocale;
  const ordered = index.articlesIndex.ordered.filter(isRecord);
  const categoryIds = Object.keys(isRecord(index.categoryLabels) ? index.categoryLabels : {});
  for (const article of ordered) {
    const category = typeof article.category === 'string' && article.category ? article.category : 'uncategorized';
    if (!categoryIds.includes(category)) categoryIds.push(category);
  }
  const groups = [];
  for (const categoryId of categoryIds) {
    const articles = [];
    for (const article of ordered) {
      const category = typeof article.category === 'string' && article.category ? article.category : 'uncategorized';
      if (category !== categoryId) continue;
      const resolved = getHelpArticle(index, article.id, activeLocale);
      if (!resolved) continue;
      articles.push({
        articleId: resolved.articleId,
        slug: resolved.slug,
        title: resolved.title,
        locale: resolved.locale,
        criticalSafety: resolved.criticalSafety === true,
      });
    }
    if (articles.length === 0) continue;
    const rawLabel = index.categoryLabels?.[categoryId];
    const label = localeLabel(rawLabel, activeLocale, fallbackLocale, categoryId);
    const labelEntry = isRecord(rawLabel) ? rawLabel : null;
    groups.push({
      id: categoryId,
      label,
      articleCount: articles.length,
      translationFallbackUsed: labelEntry
        ? typeof labelEntry[activeLocale] !== 'string' || !labelEntry[activeLocale]
        : true,
      articles,
    });
  }
  const helpCenter = index.uiText?.helpCenter;
  const title = localeLabel(helpCenter, activeLocale, fallbackLocale, activeLocale === 'ar' ? 'مركز المساعدة' : 'Help Center');
  return deepFreeze({
    title,
    locale: activeLocale,
    direction: helpUiDirection(activeLocale),
    articleCount: groups.reduce((count, group) => count + group.articleCount, 0),
    groups,
  });
}

function normalizeShortcutOption(option) {
  if (option === undefined) return { key: HELP_UI_DEFAULT_OPEN_SHORTCUT.key, modifiers: [...HELP_UI_DEFAULT_OPEN_SHORTCUT.modifiers] };
  if (option === null) return null;
  if (typeof option === 'string') {
    const key = option.trim();
    if (!key) throw new HelpUiError('help/invalid-shortcut', 'shortcut key must not be empty');
    return { key, modifiers: [] };
  }
  if (!isRecord(option) || typeof option.key !== 'string' || !option.key.trim()) {
    throw new HelpUiError('help/invalid-shortcut', 'openShortcut must be a key string, {key, modifiers} or null');
  }
  const modifiers = option.modifiers === undefined ? [] : option.modifiers;
  if (!Array.isArray(modifiers) || modifiers.some((entry) => typeof entry !== 'string' || !entry.trim())) {
    throw new HelpUiError('help/invalid-shortcut', 'shortcut modifiers must be an array of strings');
  }
  return { key: option.key.trim(), modifiers: modifiers.map((entry) => entry.trim()) };
}

function normalizeModifierList(modifiers) {
  if (!Array.isArray(modifiers)) return [];
  return modifiers.filter((entry) => typeof entry === 'string').map((entry) => entry.trim().toLowerCase()).sort();
}

function shortcutMatches(event, shortcut) {
  if (!shortcut) return false;
  if (typeof event?.key !== 'string' || event.key.toLowerCase() !== shortcut.key.toLowerCase()) return false;
  const expected = normalizeModifierList(shortcut.modifiers).join('+');
  const actual = normalizeModifierList(event.modifiers).join('+');
  return expected === actual;
}

/**
 * Optional helper that adapts helpCenter.searchHelp to the injected adapter
 * interface ({ search(request) }). Supplying any other adapter with the same
 * shape is equally valid; the controller never calls searchHelp itself.
 */
export function createHelpSearchAdapter(index) {
  if (!isRecord(index) || !Array.isArray(index.docs)) {
    throw new HelpUiError('help/invalid-index', 'createHelpSearchAdapter requires an index from buildHelpIndex');
  }
  return Object.freeze({
    search(request = {}) {
      if (!isRecord(request)) throw new HelpUiError('help/invalid-search-request', 'search adapter request must be an object');
      return searchHelp(index, request.query ?? '', {
        locale: request.locale,
        category: request.category ?? undefined,
        limit: request.limit,
        localeFallback: request.localeFallback,
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Small localized announcement strings. They are UI data only; helpCenter
// owns article and navigation labels.
// ---------------------------------------------------------------------------

const MESSAGES = {
  en: {
    helpCenterOpened: 'Help Center opened.',
    helpClosed: 'Help closed.',
    helpClosedRestored: 'Help closed. Conversation, draft, selection and scroll position are restored.',
    contextualOpened: 'Contextual help opened. Press Escape to close and return to the control.',
    contextualNotMapped: 'No contextual help is mapped to this control. Use the Help Center search instead.',
    contextualFailed: 'Contextual help could not be loaded. Use the Help Center search instead.',
    articleNotFound: 'This help article could not be found. Choose a related topic or search the Help Center.',
    anchorNotFound: 'This section could not be found in the article. Choose one of the available sections.',
    searchResults: (total, query) => `${total} result${total === 1 ? '' : 's'} for "${query}".`,
    searchNoResults: (query) => `No results for "${query}". Try a suggestion or a related topic.`,
    searchFailed: 'Help search could not run. Choose a related topic or try again.',
    searchIdle: 'Search the Help Center.',
    searchCleared: 'Search cleared.',
    back: 'Returned to the previous help view.',
    articleOpened: (title, heading) => (heading ? `${title} — ${heading}` : title),
    localeChanged: 'Help language changed.',
    openLabel: 'Open Help Center',
    closeLabel: 'Close help and return focus',
    paletteLabel: 'Open Help Center from the command palette',
  },
  ar: {
    helpCenterOpened: 'تم فتح مركز المساعدة.',
    helpClosed: 'تم إغلاق المساعدة.',
    helpClosedRestored: 'تم إغلاق المساعدة. تمت استعادة المحادثة والمسودة والتحديد وموضع التمرير.',
    contextualOpened: 'تم فتح المساعدة السياقية. اضغط Escape للإغلاق والعودة إلى عنصر التحكم.',
    contextualNotMapped: 'لا توجد مساعدة سياقية مرتبطة بهذا العنصر. استخدم البحث في مركز المساعدة.',
    contextualFailed: 'تعذر تحميل المساعدة السياقية. استخدم البحث في مركز المساعدة.',
    articleNotFound: 'تعذر العثور على مقالة المساعدة هذه. اختر موضوعًا ذا صلة أو ابحث في مركز المساعدة.',
    anchorNotFound: 'تعذر العثور على هذا القسم في المقالة. اختر أحد الأقسام المتاحة.',
    searchResults: (total, query) => `نتائج البحث عن "${query}": ${total}.`,
    searchNoResults: (query) => `لا توجد نتائج لـ "${query}". جرّب اقتراحًا أو موضوعًا ذا صلة.`,
    searchFailed: 'تعذر تشغيل البحث في المساعدة. اختر موضوعًا ذا صلة أو حاول مرة أخرى.',
    searchIdle: 'ابحث في مركز المساعدة.',
    searchCleared: 'تم مسح البحث.',
    back: 'تمت العودة إلى عرض المساعدة السابق.',
    articleOpened: (title, heading) => (heading ? `${title} — ${heading}` : title),
    localeChanged: 'تم تغيير لغة المساعدة.',
    openLabel: 'افتح مركز المساعدة',
    closeLabel: 'أغلق المساعدة وأرجع التركيز',
    paletteLabel: 'افتح مركز المساعدة من لوحة الأوامر',
  },
};

function stringsFor(locale) {
  return MESSAGES[locale] ?? MESSAGES.en;
}

function shortcutsFor(shortcut, locale) {
  const strings = stringsFor(locale);
  const list = [];
  if (shortcut) {
    list.push({
      id: 'help.open.keyboard',
      command: 'help.open',
      trigger: 'keyboard',
      key: shortcut.key,
      modifiers: [...shortcut.modifiers],
      scope: 'global',
      configurable: true,
      label: strings.openLabel,
    });
  }
  list.push({
    id: 'help.open.palette',
    command: 'help.open',
    trigger: 'command-palette',
    paletteCommand: 'help',
    keywords: ['help', 'help center', 'documentation', 'support', 'مساعدة', 'توثيق'],
    scope: 'global',
    configurable: false,
    label: strings.paletteLabel,
  });
  list.push({
    id: 'help.close.escape',
    command: 'help.close',
    trigger: 'keyboard',
    key: 'Escape',
    modifiers: [],
    scope: 'help-open',
    configurable: false,
    label: strings.closeLabel,
  });
  return deepFreeze(list);
}

function bidiFor(localeState) {
  return deepFreeze({
    direction: localeState.direction,
    textDirection: 'auto',
    identifierDirection: 'ltr',
    identifierIsolation: 'isolate',
  });
}

function emptySearchState(localeState, filters) {
  return {
    status: 'idle',
    query: '',
    filters: { ...filters },
    total: 0,
    locale: localeState.active,
    requestedLocale: localeState.requested,
    fallback: cloneData(localeState.fallback, 'help/invalid-locale', 'locale fallback'),
    results: [],
    recovery: { suggestions: [], relatedTopics: [] },
    error: null,
  };
}

function normalizeSearchFilters(input, base, categoryIds) {
  if (input !== undefined && input !== null && !isRecord(input)) {
    throw new HelpUiError('help/invalid-filters', 'search filters must be an object with optional category and limit');
  }
  const next = { ...base };
  if (input && input.category !== undefined) {
    const raw = input.category;
    if (raw === null || raw === '' || raw === 'all') next.category = null;
    else if (typeof raw === 'string' && categoryIds.has(raw)) next.category = raw;
    else throw new HelpUiError('help/invalid-category', `unknown help category "${String(raw)}"`);
  }
  if (input && input.limit !== undefined) {
    const limit = Number(input.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > HELP_UI_MAX_SEARCH_LIMIT) {
      throw new HelpUiError('help/invalid-limit', `search limit must be an integer from 1 to ${HELP_UI_MAX_SEARCH_LIMIT}`);
    }
    next.limit = limit;
  }
  return next;
}

function normalizeRecovery(value, fallbackTopics) {
  const recovery = isRecord(value) ? value : {};
  const suggestions = Array.isArray(recovery.suggestions) ? recovery.suggestions : [];
  let relatedTopics = Array.isArray(recovery.relatedTopics) ? recovery.relatedTopics : [];
  if (relatedTopics.length === 0) relatedTopics = fallbackTopics;
  return { suggestions, relatedTopics };
}

function buildReadFull(index, answer, localeState) {
  const ref = isRecord(answer?.articleRef) ? answer.articleRef : null;
  let articleId = typeof ref?.articleId === 'string' ? ref.articleId : null;
  let slug = typeof ref?.slug === 'string' ? ref.slug : null;
  let anchor = typeof ref?.anchor === 'string' && ref.anchor ? ref.anchor : null;
  if ((!articleId && !slug) && typeof answer?.articleAnchor === 'string') {
    const [beforeHash, afterHash] = answer.articleAnchor.split('#');
    articleId = beforeHash || null;
    if (!anchor && afterHash) anchor = afterHash;
  }
  if (!articleId && !slug) {
    return { available: false, articleId: null, slug: null, anchor, deepLink: null, title: null, locale: null, translationFallback: null };
  }
  const article = getHelpArticle(index, articleId ?? slug, localeState.active);
  if (!article) {
    return { available: false, articleId, slug, anchor, deepLink: null, title: null, locale: null, translationFallback: null };
  }
  const chosenAnchor = anchor ?? article.anchors[0] ?? null;
  const anchorExists = chosenAnchor === null || article.anchors.includes(chosenAnchor);
  return {
    available: anchorExists,
    articleId: article.articleId,
    slug: article.slug,
    anchor: chosenAnchor,
    deepLink: anchorExists && chosenAnchor !== null ? `${article.slug}#${chosenAnchor}` : (anchorExists ? article.slug : null),
    title: article.title,
    locale: article.locale,
    translationFallback: article.translationFallback,
  };
}

/**
 * Build one Help Center controller. All data inputs are injected; the object
 * returned exposes only read-only lookups plus local state transitions.
 */
export function createHelpUiController(options = {}) {
  if (!isRecord(options)) throw new HelpUiError('help/invalid-options', 'options must be an object');
  let index = options.index;
  if (!index) {
    if (!options.source) throw new HelpUiError('help/index-required', 'createHelpUiController requires an index or source');
    try {
      index = buildHelpIndex(options.source);
    } catch (error) {
      if (error instanceof HelpCenterError) throw new HelpUiError('help/invalid-index', error.message, { cause: error.code });
      throw error;
    }
  }
  if (!isRecord(index) || !isRecord(index.articlesIndex) || !Array.isArray(index.docs) || !isRecord(index.vocab)) {
    throw new HelpUiError('help/invalid-index', 'index must be the result of buildHelpIndex');
  }
  const searchAdapterOption = options.searchAdapter;
  const searchAdapter = typeof searchAdapterOption === 'function'
    ? searchAdapterOption
    : isRecord(searchAdapterOption) && typeof searchAdapterOption.search === 'function'
      ? searchAdapterOption.search.bind(searchAdapterOption)
      : null;
  if (!searchAdapter) {
    throw new HelpUiError('help/search-adapter-required', 'an injected searchAdapter function or { search } object is required');
  }
  const resolverOption = options.contextualResolver;
  const contextualResolver = typeof resolverOption === 'function'
    ? resolverOption
    : isRecord(resolverOption) && typeof resolverOption.resolve === 'function'
      ? resolverOption.resolve.bind(resolverOption)
      : isRecord(resolverOption) && typeof resolverOption.answer === 'function'
        ? resolverOption.answer.bind(resolverOption)
        : null;
  if (resolverOption !== undefined && resolverOption !== null && contextualResolver === null) {
    throw new HelpUiError('help/invalid-contextual-resolver', 'contextualResolver must be a function, {resolve} or {answer}');
  }
  const openShortcut = normalizeShortcutOption(options.openShortcut);
  const categoryIds = new Set(Object.keys(isRecord(index.categoryLabels) ? index.categoryLabels : {}));
  for (const article of index.articlesIndex.ordered) {
    if (isRecord(article) && typeof article.category === 'string' && article.category) categoryIds.add(article.category);
  }
  if (categoryIds.size === 0) categoryIds.add('uncategorized');

  let localeState = resolveHelpUiLocale(options.locale, {
    locales: index.locales,
    fallbackLocale: index.fallbackLocale,
    defaultLocale: index.defaultLocale,
  });
  let navigation = buildHelpUiNavigation(index, localeState.active);
  let shortcuts = shortcutsFor(openShortcut, localeState.active);

  let state;
  let stack = [];

  const failureMessage = (error) => (error && typeof error.message === 'string' ? error.message : String(error ?? 'unknown error'));

  function announcement(stateLocale, politeness, text) {
    const locale = stateLocale.active;
    return {
      politeness,
      role: politeness === 'assertive' ? 'alert' : 'status',
      atomic: true,
      text,
      locale,
    };
  }

  function localize(stateLocale) {
    return stringsFor(stateLocale.active);
  }

  function relatedTopicsFor(localeActive, category, limit = 3) {
    const out = [];
    const ordered = index.articlesIndex.ordered.filter(isRecord);
    for (const article of ordered) {
      if (category && article.category !== category) continue;
      const resolved = getHelpArticle(index, article.id, localeActive);
      if (!resolved) continue;
      const first = resolved.anchors[0] ?? null;
      out.push({
        articleId: resolved.articleId,
        slug: resolved.slug,
        title: resolved.title,
        deepLink: first === null ? resolved.slug : `${resolved.slug}#${first}`,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  function captureView(s) {
    return {
      mode: s.mode,
      view: s.view,
      article: s.article,
      active: s.active,
      scrollTarget: s.scrollTarget,
      search: s.search,
      contextual: s.contextual,
      error: s.error,
    };
  }

  function pushView(s = state) {
    if (s.status === 'open' && s.view) stack.push(captureView(s));
  }

  function summarizeView(view) {
    if (!view) return { kind: 'unknown' };
    switch (view.view) {
      case 'home':
        return { kind: 'home' };
      case 'search':
        return {
          kind: 'search',
          query: view.search?.query ?? '',
          category: view.search?.filters?.category ?? null,
          limit: view.search?.filters?.limit ?? HELP_UI_DEFAULT_SEARCH_LIMIT,
        };
      case 'article':
        return {
          kind: 'article',
          articleId: view.active?.articleId ?? null,
          anchor: view.active?.anchor ?? null,
          title: view.active?.title ?? null,
        };
      case 'contextual':
        return { kind: 'contextual', helpId: view.contextual?.helpId ?? null, title: view.contextual?.title ?? null };
      case 'error':
        return { kind: 'error', code: view.error?.code ?? null };
      default:
        return { kind: view.view ?? 'unknown' };
    }
  }

  function commit(next) {
    const withHistory = {
      ...next,
      revision: state.revision + 1,
      backStack: stack.map(summarizeView),
      canGoBack: stack.length > 0,
    };
    state = deepFreeze(withHistory);
    return state;
  }

  function focusRecord(reason, targetId, target, extra = {}) {
    return { shouldFocus: true, reason, targetId: targetId ?? null, target: target ?? null, ...extra };
  }

  function homePatch(prev, localeOverride) {
    const nextLocale = localeOverride ?? localeState;
    const nextNav = buildHelpUiNavigation(index, nextLocale.active);
    const strings = stringsFor(nextLocale.active);
    return {
      ...prev,
      status: 'open',
      open: true,
      mode: 'help-center',
      view: 'home',
      locale: nextLocale,
      navigation: nextNav,
      shortcuts: shortcutsFor(openShortcut, nextLocale.active),
      bidi: bidiFor(nextLocale),
      article: null,
      active: null,
      scrollTarget: null,
      search: emptySearchState(nextLocale, HELP_UI_DEFAULT_FILTERS),
      contextual: null,
      restored: null,
      error: null,
      opener: null,
      focus: focusRecord('opened', 'help-center-title', { kind: 'heading', id: 'help-center-title' }),
      announcement: announcement(nextLocale, 'polite', strings.helpCenterOpened),
    };
  }

  function freshHomeFromClosed(prev) {
    return homePatch({ ...prev, status: 'closed', open: false, mode: null, view: null, restored: null, opener: null }, localeState);
  }

  function buildArticleRecord(article) {
    return {
      ...article,
      direction: helpUiDirection(article.locale),
    };
  }

  function articleViewFrom(article, anchor) {
    const chosen = anchor ?? article.anchors[0] ?? null;
    const section = chosen === null ? null : article.body.find((entry) => entry.id === chosen) ?? null;
    const deepLink = chosen === null ? article.slug : `${article.slug}#${chosen}`;
    const active = {
      articleId: article.articleId,
      slug: article.slug,
      title: article.title,
      anchor: chosen,
      heading: section?.heading ?? '',
      deepLink,
      category: article.category,
      categoryLabel: article.categoryLabel,
      locale: article.locale,
      direction: helpUiDirection(article.locale),
      requestedLocale: article.requestedLocale,
      translationFallback: article.translationFallback,
      criticalSafety: article.criticalSafety === true,
    };
    const record = buildArticleRecord({ ...article, deepLink });
    const scrollTarget = chosen === null
      ? { articleId: article.articleId, slug: article.slug, anchor: null, heading: '', elementId: null, selector: null }
      : {
          articleId: article.articleId,
          slug: article.slug,
          anchor: chosen,
          heading: section?.heading ?? '',
          elementId: `help-section-${article.slug}-${chosen}`,
          selector: `#${article.slug}#${chosen}`,
        };
    return { article: record, active, scrollTarget };
  }

  function articleErrorFor(parsedRef, article, anchor, strings) {
    const recovery = { suggestions: [], relatedTopics: relatedTopicsFor(localeState.active, article?.category ?? null, 3) };
    if (!article) {
      return {
        code: 'help/article-not-found',
        message: strings.articleNotFound,
        recoverable: true,
        ref: parsedRef,
        recovery,
      };
    }
    return {
      code: 'help/anchor-not-found',
      message: strings.anchorNotFound,
      recoverable: true,
      ref: parsedRef,
      articleId: article.articleId,
      anchor,
      availableAnchors: [...article.anchors],
      recovery,
    };
  }

  function parseRef(refInput, anchorInput) {
    let ref = refInput;
    let anchor = anchorInput;
    if (isRecord(refInput)) {
      ref = refInput.articleId ?? refInput.slug ?? refInput.ref ?? refInput.id ?? refInput.deepLink ?? null;
      if (anchor === undefined) anchor = refInput.anchor;
    }
    if (typeof ref !== 'string' || !ref.trim()) {
      throw new HelpUiError('help/invalid-ref', 'an article id, slug or <slug>#<anchor> deep link is required');
    }
    if (anchor !== undefined && anchor !== null && typeof anchor !== 'string') {
      throw new HelpUiError('help/invalid-anchor', 'article anchor must be a string');
    }
    let cleanRef = ref.trim();
    let cleanAnchor = typeof anchor === 'string' && anchor.trim() ? anchor.trim() : null;
    const hash = cleanRef.indexOf('#');
    if (hash !== -1) {
      if (cleanAnchor === null) {
        const after = cleanRef.slice(hash + 1).trim();
        cleanAnchor = after || null;
      }
      cleanRef = cleanRef.slice(0, hash).trim();
    }
    if (!cleanRef) throw new HelpUiError('help/invalid-ref', 'article reference must not be empty');
    return { ref: cleanRef, anchor: cleanAnchor };
  }

  function searchWithFilters(next, query, filters) {
    const strings = stringsFor(next.locale.active);
    const trimmed = typeof query === 'string' ? query.trim() : '';
    const empty = emptySearchState(next.locale, filters);
    const searchFocus = focusRecord('search', 'help-search-input', { kind: 'input', id: 'help-search-input' });
    if (trimmed === '') {
      return {
        ...next,
        search: { ...empty, query: typeof query === 'string' ? query : '' },
        error: null,
        focus: searchFocus,
        announcement: announcement(next.locale, 'polite', strings.searchIdle),
      };
    }
    let raw;
    try {
      raw = searchAdapter({ query: trimmed, locale: next.locale.active, category: filters.category, limit: filters.limit });
      if (isThenable(raw)) throw new HelpUiError('help/async-adapter', 'searchAdapter must be synchronous');
    } catch (error) {
      const related = relatedTopicsFor(next.locale.active, filters.category, 3);
      const recovery = { suggestions: [], relatedTopics: related };
      const message = strings.searchFailed;
      return {
        ...next,
        search: {
          ...empty,
          status: 'error',
          query: trimmed,
          error: { code: 'help/search-failed', message },
          recovery,
        },
        error: {
          code: 'help/search-failed',
          message,
          recoverable: true,
          retryable: true,
          query: trimmed,
          category: filters.category,
          cause: error?.code ?? null,
          recovery,
        },
        focus: searchFocus,
        announcement: announcement(next.locale, 'assertive', message),
      };
    }
    let result;
    try {
      result = cloneData(raw, 'help/invalid-search-result', 'search result');
    } catch {
      result = null;
    }
    if (!isRecord(result) || !Array.isArray(result.results)) {
      const recovery = { suggestions: [], relatedTopics: relatedTopicsFor(next.locale.active, filters.category, 3) };
      const message = strings.searchFailed;
      return {
        ...next,
        search: { ...empty, status: 'error', query: trimmed, error: { code: 'help/search-failed', message }, recovery },
        error: { code: 'help/search-failed', message, recoverable: true, retryable: true, query: trimmed, category: filters.category, recovery },
        focus: searchFocus,
        announcement: announcement(next.locale, 'assertive', message),
      };
    }
    const results = result.results.slice(0, filters.limit);
    const resultLocale = typeof result.locale === 'string' && index.locales.includes(result.locale) ? result.locale : next.locale.active;
    const fallback = isRecord(result.fallback)
      ? result.fallback
      : { used: resultLocale !== next.locale.active, requestedLocale: next.locale.active, resultLocale: resultLocale, reason: resultLocale !== next.locale.active ? 'no-results' : null };
    const totalRaw = Number(result.total);
    const total = Number.isFinite(totalRaw) && totalRaw >= 0 ? Math.trunc(totalRaw) : results.length;
    const emptyOutcome = total === 0 || results.length === 0;
    const recovery = normalizeRecovery(
      result.recovery,
      emptyOutcome ? relatedTopicsFor(next.locale.active, filters.category, 3) : [],
    );
    const status = emptyOutcome ? 'empty' : 'results';
    const normalizedResults = results.map((entry) => {
      const safe = isRecord(entry) ? entry : {};
      let deepLink = typeof safe.deepLink === 'string' ? safe.deepLink : null;
      if (!deepLink && typeof safe.slug === 'string') {
        deepLink = isRecord(safe.section) && typeof safe.section.id === 'string' ? `${safe.slug}#${safe.section.id}` : safe.slug;
      }
      return { ...safe, deepLink };
    });
    const text = emptyOutcome
      ? strings.searchNoResults(trimmed)
      : strings.searchResults(total, trimmed);
    return {
      ...next,
      search: {
        ...empty,
        status,
        query: trimmed,
        total,
        locale: resultLocale,
        requestedLocale: next.locale.requested,
        fallback,
        results: normalizedResults,
        recovery,
        normalizedQuery: typeof result.normalizedQuery === 'string' ? result.normalizedQuery : null,
      },
      error: null,
      focus: searchFocus,
      announcement: announcement(next.locale, 'polite', text),
    };
  }

  function buildContextualRecord(input, localeForContext) {
    const { helpId, snapshot, opener } = input;
    const strings = stringsFor(localeForContext.active);
    const base = {
      helpId,
      available: false,
      snapshot,
      opener,
      locale: localeForContext.active,
      requestedLocale: localeForContext.requested,
      direction: helpUiDirection(localeForContext.active),
      capabilities: HELP_UI_CAPABILITIES,
      actionTaken: 'none',
      sideEffects: 'none',
      readFull: null,
    };
    const recovery = { suggestions: [], relatedTopics: relatedTopicsFor(localeForContext.active, null, 3) };
    if (!contextualResolver) {
      return {
        contextual: base,
        error: {
          code: 'help/contextual-resolver-required',
          message: strings.contextualFailed,
          recoverable: true,
          helpId,
          recovery,
        },
      };
    }
    let raw;
    try {
      raw = contextualResolver({ helpId, locale: localeForContext.active });
      if (isThenable(raw)) throw new HelpUiError('help/async-resolver', 'contextualResolver must be synchronous');
      raw = cloneData(raw, 'help/invalid-contextual-answer', 'contextual answer');
    } catch (error) {
      return {
        contextual: base,
        error: {
          code: 'help/contextual-failed',
          message: strings.contextualFailed,
          recoverable: true,
          helpId,
          cause: error?.code ?? null,
          recovery,
        },
      };
    }
    if (raw === null || raw === undefined || (isRecord(raw) && raw.ok === false)) {
      return {
        contextual: base,
        error: {
          code: 'help/contextual-not-mapped',
          message: strings.contextualNotMapped,
          recoverable: true,
          helpId,
          cause: isRecord(raw) && typeof raw.code === 'string' ? raw.code : null,
          recovery,
        },
      };
    }
    if (!isRecord(raw)) {
      return {
        contextual: base,
        error: {
          code: 'help/contextual-failed',
          message: strings.contextualFailed,
          recoverable: true,
          helpId,
          cause: 'invalid-answer',
          recovery,
        },
      };
    }
    const readFull = buildReadFull(index, raw, localeForContext);
    const record = {
      ...raw,
      ...base,
      available: true,
      capabilities: HELP_UI_CAPABILITIES,
      actionTaken: 'none',
      sideEffects: 'none',
      readFull,
      a11y: isRecord(raw.a11y) ? raw.a11y : null,
    };
    if (typeof record.title !== 'string') record.title = '';
    if (typeof record.plainAnswer !== 'string') record.plainAnswer = '';
    record.locale = typeof raw.locale === 'string' && raw.locale
      ? raw.locale
      : (typeof record.locale === 'string' && record.locale ? record.locale : localeForContext.active);
    record.direction = typeof raw.direction === 'string' && raw.direction
      ? raw.direction
      : (typeof record.direction === 'string' && record.direction ? record.direction : helpUiDirection(record.locale));
    if (typeof record.fallbackUsed !== 'boolean') record.fallbackUsed = localeForContext.fallback.used;
    return { contextual: record, error: null };
  }

  function contextualFocus(localeStateForStrings, record) {
    const a11y = record?.a11y;
    const keyboard = isRecord(a11y?.keyboard) ? a11y.keyboard : null;
    const panel = isRecord(a11y?.panel) ? a11y.panel : null;
    const targetId = (typeof keyboard?.focusOnOpen === 'string' && keyboard.focusOnOpen)
      || (typeof panel?.focusOnOpen === 'string' && panel.focusOnOpen)
      || `help-title-${record?.helpId ?? 'contextual'}`;
    return focusRecord('contextual-opened', targetId, { kind: 'heading', id: targetId, helpId: record?.helpId ?? null });
  }

  function openContextualInternal(prev, input) {
    if (!isRecord(input)) throw new HelpUiError('help/invalid-contextual-input', 'openContextual requires { helpId, snapshot, opener? }');
    const allowed = new Set(['helpId', 'snapshot', 'opener', 'locale']);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) throw new HelpUiError('help/invalid-contextual-input', `unknown contextual-help input "${key}"`);
    }
    if (typeof input.helpId !== 'string' || !input.helpId.trim()) {
      throw new HelpUiError('help/invalid-help-id', 'helpId must be a non-empty string');
    }
    const helpId = input.helpId.trim();
    const snapshot = validateSnapshot(input.snapshot);
    const opener = normalizeOpener(input.opener, helpId);
    let nextLocale = localeState;
    let nextNavigation = navigation;
    let nextShortcuts = shortcuts;
    let nextBidi = bidiFor(localeState);
    if (input.locale !== undefined) {
      nextLocale = resolveHelpUiLocale(input.locale, {
        locales: index.locales,
        fallbackLocale: index.fallbackLocale,
        defaultLocale: index.defaultLocale,
      });
      nextNavigation = buildHelpUiNavigation(index, nextLocale.active);
      nextShortcuts = shortcutsFor(openShortcut, nextLocale.active);
      nextBidi = bidiFor(nextLocale);
    }
    let next = prev;
    if (next.status === 'open' && next.mode !== 'contextual') pushView(next);
    if (next.status !== 'open') stack = [];
    const built = buildContextualRecord({ helpId, snapshot, opener }, nextLocale);
    const strings = stringsFor(nextLocale.active);
    const announcementText = built.error ? built.error.message : strings.contextualOpened;
    const focus = contextualFocus(nextLocale, built.contextual);
    const nextState = {
      ...next,
      status: 'open',
      open: true,
      mode: 'contextual',
      view: 'contextual',
      locale: nextLocale,
      navigation: nextNavigation,
      shortcuts: nextShortcuts,
      bidi: nextBidi,
      article: null,
      active: null,
      scrollTarget: null,
      search: emptySearchState(nextLocale, HELP_UI_DEFAULT_FILTERS),
      contextual: built.contextual,
      error: built.error,
      restored: null,
      opener: null,
      focus,
      announcement: announcement(nextLocale, built.error ? 'assertive' : 'polite', announcementText),
    };
    return nextState;
  }

  function validateSnapshot(snapshot) {
    if (!isRecord(snapshot)) {
      throw new HelpUiError('help/invalid-snapshot', 'snapshot must be a plain object');
    }
    for (const key of Object.keys(snapshot)) {
      if (!HELP_UI_SNAPSHOT_KEYS.includes(key)) {
        throw new HelpUiError('help/invalid-snapshot', `snapshot key "${key}" is not allowed; expected ${HELP_UI_SNAPSHOT_KEYS.join(', ')}`);
      }
    }
    for (const key of HELP_UI_SNAPSHOT_KEYS) {
      const descriptor = Object.getOwnPropertyDescriptor(snapshot, key);
      if (descriptor && (typeof descriptor.get === 'function' || typeof descriptor.set === 'function')) {
        throw new HelpUiError('help/invalid-snapshot', `snapshot.${key} must be a data property`);
      }
    }
    return cloneData(snapshot, 'help/invalid-snapshot', 'snapshot');
  }

  function normalizeOpener(opener, helpId) {
    const fallback = { elementId: `help-trigger-${helpId}`, helpId };
    if (opener === undefined || opener === null) return fallback;
    if (typeof opener === 'string') {
      const elementId = opener.trim();
      if (!elementId) throw new HelpUiError('help/invalid-opener', 'opener element id must not be empty');
      return { elementId, helpId };
    }
    if (!isRecord(opener)) throw new HelpUiError('help/invalid-opener', 'opener must be an element id string or an object');
    const cloned = cloneData(opener, 'help/invalid-opener', 'opener');
    if (typeof cloned.elementId !== 'string') {
      if (typeof cloned.id === 'string') cloned.elementId = cloned.id;
      else cloned.elementId = `help-trigger-${helpId}`;
    }
    if (typeof cloned.helpId !== 'string') cloned.helpId = helpId;
    return cloned;
  }

  function validateOpenOptions(optionsArg) {
    if (optionsArg === undefined || optionsArg === null) return {};
    if (!isRecord(optionsArg)) throw new HelpUiError('help/invalid-options', 'openHelpCenter options must be an object');
    for (const key of Object.keys(optionsArg)) {
      if (key !== 'locale' && key !== 'opener') throw new HelpUiError('help/invalid-options', `unknown openHelpCenter option "${key}"`);
    }
    return optionsArg;
  }

  function normalizedLocaleFor(inputLocale) {
    return resolveHelpUiLocale(inputLocale, {
      locales: index.locales,
      fallbackLocale: index.fallbackLocale,
      defaultLocale: index.defaultLocale,
    });
  }

  function openHelpCenter(optionsArg) {
    const opts = validateOpenOptions(optionsArg);
    let nextLocale = localeState;
    if (opts.locale !== undefined) nextLocale = normalizedLocaleFor(opts.locale);
    let nextNav = buildHelpUiNavigation(index, nextLocale.active);
    let nextShortcuts = shortcutsFor(openShortcut, nextLocale.active);
    let next = state;
    if (next.status === 'open' && next.mode === 'help-center' && next.view === 'home'
      && opts.locale === undefined && opts.opener === undefined) {
      return state;
    }
    if (next.status === 'open' && !(next.mode === 'help-center' && next.view === 'home')) pushView(next);
    if (next.status !== 'open') stack = [];
    const strings = stringsFor(nextLocale.active);
    const opener = opts.opener === undefined ? null : normalizeOpener(opts.opener, 'help-center');
    const patched = homePatch(next, nextLocale);
    next = {
      ...patched,
      locale: nextLocale,
      navigation: nextNav,
      shortcuts: nextShortcuts,
      bidi: bidiFor(nextLocale),
      opener,
      focus: focusRecord('opened', 'help-center-title', { kind: 'heading', id: 'help-center-title' }),
      announcement: announcement(nextLocale, 'polite', strings.helpCenterOpened),
    };
    localeState = nextLocale;
    navigation = nextNav;
    shortcuts = nextShortcuts;
    return commit(next);
  }

  function closeWithReason(reason) {
    if (state.status !== 'open') return state;
    const ctx = state.contextual;
    const hasSnapshot = Boolean(ctx && ctx.snapshot);
    const opener = ctx ? ctx.opener : state.opener;
    const strings = stringsFor(state.locale.active);
    const targetId = typeof opener?.elementId === 'string'
      ? opener.elementId
      : typeof opener?.id === 'string' ? opener.id : null;
    const restored = hasSnapshot
      ? { snapshot: ctx.snapshot, helpId: ctx.helpId, opener: opener ?? null, reason }
      : null;
    const text = hasSnapshot ? strings.helpClosedRestored : strings.helpClosed;
    const next = {
      ...state,
      status: 'closed',
      open: false,
      mode: null,
      view: null,
      article: null,
      active: null,
      scrollTarget: null,
      search: emptySearchState(state.locale, HELP_UI_DEFAULT_FILTERS),
      contextual: null,
      error: null,
      restored,
      opener: null,
      focus: focusRecord(reason, targetId, opener ?? null, { returned: Boolean(targetId) }),
      announcement: announcement(state.locale, 'polite', text),
    };
    stack = [];
    return commit(next);
  }

  function openArticle(refInput, optionsArg = {}) {
    if (optionsArg !== undefined && optionsArg !== null && !isRecord(optionsArg)) {
      throw new HelpUiError('help/invalid-options', 'article options must be an object');
    }
    const opts = optionsArg ?? {};
    for (const key of Object.keys(opts)) {
      if (key !== 'anchor') throw new HelpUiError('help/invalid-options', `unknown article option "${key}"`);
    }
    const parsed = parseRef(refInput, opts.anchor);
    let next = state;
    if (state.status !== 'open') {
      next = freshHomeFromClosed(state);
      stack = [];
      pushView(next);
    } else if (state.mode === 'contextual') {
      pushView(state);
      next = homePatch(state, state.locale);
    } else {
      pushView(state);
    }

    const strings = stringsFor(next.locale.active);
    const article = getHelpArticle(index, parsed.ref, next.locale.active);
    if (!article) {
      const error = articleErrorFor(parsed.ref, null, parsed.anchor, strings);
      next = {
        ...next,
        mode: 'help-center',
        view: 'error',
        article: null,
        active: null,
        scrollTarget: null,
        contextual: null,
        error,
        focus: focusRecord('error', 'help-error-title', { kind: 'heading', id: 'help-error-title' }),
        announcement: announcement(next.locale, 'assertive', error.message),
      };
      return commit(next);
    }
    if (parsed.anchor !== null && !article.anchors.includes(parsed.anchor)) {
      const error = articleErrorFor(parsed.ref, article, parsed.anchor, strings);
      next = {
        ...next,
        mode: 'help-center',
        view: 'error',
        article: null,
        active: null,
        scrollTarget: null,
        contextual: null,
        error,
        focus: focusRecord('error', 'help-error-title', { kind: 'heading', id: 'help-error-title' }),
        announcement: announcement(next.locale, 'assertive', error.message),
      };
      return commit(next);
    }
    const view = articleViewFrom(article, parsed.anchor);
    next = {
      ...next,
      mode: 'help-center',
      view: 'article',
      article: view.article,
      active: view.active,
      scrollTarget: view.scrollTarget,
      contextual: null,
      error: null,
      focus: focusRecord('article-opened', view.scrollTarget?.elementId ?? 'help-article-title', {
        kind: view.scrollTarget?.elementId ? 'heading' : 'heading',
        id: view.scrollTarget?.elementId ?? 'help-article-title',
        articleId: view.active.articleId,
        anchor: view.active.anchor,
      }),
      announcement: announcement(next.locale, 'polite', strings.articleOpened(view.active.title, view.active.heading)),
    };
    return commit(next);
  }

  function openDeepLink(link) {
    if (typeof link !== 'string' || !link.trim()) throw new HelpUiError('help/invalid-deep-link', 'deep link must be a non-empty <slug>#<anchor> string');
    return openArticle(link);
  }

  function search(queryInput, optionsArg = {}) {
    let query = queryInput;
    let options = optionsArg;
    if (isRecord(queryInput)) {
      options = queryInput;
      query = queryInput.query ?? '';
    }
    if (query === undefined || query === null) query = '';
    if (typeof query !== 'string') throw new HelpUiError('help/invalid-query', 'search query must be a string');
    if (options === undefined || options === null) options = {};
    if (!isRecord(options)) throw new HelpUiError('help/invalid-options', 'search options must be an object');
    for (const key of Object.keys(options)) {
      if (key !== 'query' && key !== 'category' && key !== 'limit') {
        throw new HelpUiError('help/invalid-options', `unknown search option "${key}"`);
      }
    }
    const baseFilters = state.search?.filters ?? HELP_UI_DEFAULT_FILTERS;
    const filters = normalizeSearchFilters({ category: options.category, limit: options.limit }, baseFilters, categoryIds);
    // Validate only provided keys so undefined does not overwrite the current
    // filter; normalizeSearchFilters already copies the base first.
    let next = state;
    if (state.status !== 'open') {
      next = freshHomeFromClosed(state);
      stack = [];
      pushView(next);
    } else if (state.mode === 'contextual') {
      pushView(state);
      next = homePatch(state, state.locale);
    } else if (state.view !== 'search') {
      pushView(state);
    }
    next = searchWithFilters({ ...next, mode: 'help-center', view: 'search' }, query, filters);
    return commit(next);
  }

  function setFilters(filtersInput = {}) {
    if (!isRecord(filtersInput)) throw new HelpUiError('help/invalid-filters', 'filters must be an object');
    const baseFilters = state.search?.filters ?? HELP_UI_DEFAULT_FILTERS;
    const filters = normalizeSearchFilters(filtersInput, baseFilters, categoryIds);
    if (state.status === 'open' && state.mode === 'help-center' && state.search.query.trim()) {
      return search(state.search.query, { category: filters.category, limit: filters.limit });
    }
    return commit({ ...state, search: { ...state.search, filters } });
  }

  function clearSearch() {
    if (state.status !== 'open') return state;
    if (state.search.query === '' && state.search.status === 'idle') return state;
    const strings = stringsFor(state.locale.active);
    const next = {
      ...state,
      search: { ...emptySearchState(state.locale, state.search.filters ?? HELP_UI_DEFAULT_FILTERS) },
      error: state.error?.code === 'help/search-failed' ? null : state.error,
      focus: focusRecord('search', 'help-search-input', { kind: 'input', id: 'help-search-input' }),
      announcement: announcement(state.locale, 'polite', strings.searchCleared),
    };
    return commit(next);
  }

  function pressEscape() {
    if (state.status !== 'open') return state;
    return closeWithReason('escape');
  }

  function close() {
    if (state.status !== 'open') return state;
    return closeWithReason('closed');
  }

  function back() {
    if (state.status !== 'open') return state;
    if (stack.length === 0) {
      if (state.mode === 'contextual' && state.contextual?.snapshot) return closeWithReason('back');
      return state;
    }
    const previous = stack.pop();
    const strings = stringsFor(state.locale.active);
    let focus;
    if (previous.view === 'article' && previous.scrollTarget) {
      focus = focusRecord('back', previous.scrollTarget.elementId, {
        kind: 'heading',
        id: previous.scrollTarget.elementId,
        articleId: previous.active?.articleId ?? null,
        anchor: previous.active?.anchor ?? null,
      });
    } else if (previous.view === 'contextual') {
      focus = focusRecord('back', `help-title-${previous.contextual?.helpId ?? 'contextual'}`, {
        kind: 'heading',
        id: `help-title-${previous.contextual?.helpId ?? 'contextual'}`,
        helpId: previous.contextual?.helpId ?? null,
      });
    } else if (previous.view === 'search') {
      focus = focusRecord('back', 'help-search-input', { kind: 'input', id: 'help-search-input' });
    } else if (previous.view === 'error') {
      focus = focusRecord('back', 'help-error-title', { kind: 'heading', id: 'help-error-title' });
    } else {
      focus = focusRecord('back', 'help-center-title', { kind: 'heading', id: 'help-center-title' });
    }
    const next = {
      ...state,
      mode: previous.mode,
      view: previous.view,
      article: previous.article,
      active: previous.active,
      scrollTarget: previous.scrollTarget,
      search: previous.search,
      contextual: previous.contextual,
      error: previous.error,
      restored: null,
      focus,
      announcement: announcement(state.locale, 'polite', strings.back),
    };
    return commit(next);
  }

  function handleKey(event = {}) {
    if (!isRecord(event)) throw new HelpUiError('help/invalid-key-event', 'key event must be an object');
    const key = typeof event.key === 'string' ? event.key : '';
    if (key === 'Escape') {
      if (state.status === 'open') return closeWithReason('escape');
      return state;
    }
    if (state.status === 'open') return state;
    if (shortcutMatches(event, openShortcut)) {
      return openHelpCenter(event.opener === undefined ? undefined : { opener: event.opener });
    }
    return state;
  }

  function setLocale(localeInput) {
    const nextLocale = normalizedLocaleFor(localeInput);
    if (nextLocale.requested === localeState.requested && nextLocale.active === localeState.active) return state;
    const nextNav = buildHelpUiNavigation(index, nextLocale.active);
    const nextShortcuts = shortcutsFor(openShortcut, nextLocale.active);
    stack = [];
    let next = {
      ...state,
      locale: nextLocale,
      navigation: nextNav,
      shortcuts: nextShortcuts,
      bidi: bidiFor(nextLocale),
    };
    const strings = stringsFor(nextLocale.active);
    if (state.mode === 'help-center' && state.view === 'search' && state.search.query) {
      next = searchWithFilters(next, state.search.query, state.search.filters ?? HELP_UI_DEFAULT_FILTERS);
    } else if (state.view === 'article' && state.active) {
      const article = getHelpArticle(index, state.active.articleId, nextLocale.active);
      if (article) {
        const view = articleViewFrom(article, state.active.anchor);
        next = { ...next, article: view.article, active: view.active, scrollTarget: view.scrollTarget };
      }
    }
    if (state.contextual) {
      const built = buildContextualRecord(
        { helpId: state.contextual.helpId, snapshot: state.contextual.snapshot, opener: state.contextual.opener },
        nextLocale,
      );
      next = {
        ...next,
        mode: 'contextual',
        view: 'contextual',
        contextual: built.contextual,
        error: built.error,
        focus: contextualFocus(nextLocale, built.contextual),
      };
    }
    next = {
      ...next,
      announcement: announcement(nextLocale, 'polite', strings.localeChanged),
    };
    localeState = nextLocale;
    navigation = nextNav;
    shortcuts = nextShortcuts;
    return commit(next);
  }

  function openContextual(input) {
    const next = openContextualInternal(state, input);
    localeState = next.locale;
    navigation = next.navigation;
    shortcuts = next.shortcuts;
    return commit(next);
  }

  function openContextualArticle() {
    const ctx = state.contextual;
    if (!ctx || state.mode !== 'contextual') {
      throw new HelpUiError('help/no-contextual', 'openContextualArticle requires an open contextual help panel');
    }
    const readFull = ctx.readFull;
    if (!readFull || (!readFull.articleId && !readFull.slug)) {
      throw new HelpUiError('help/no-article-ref', 'the contextual answer has no article reference');
    }
    return openArticle(readFull.articleId ?? readFull.slug, { anchor: readFull.anchor ?? undefined });
  }

  // Initial frozen state: closed, with navigation/shortcuts precomputed so a
  // host can render launcher metadata without opening anything.
  state = deepFreeze({
    schema: HELP_UI_SCHEMA,
    version: HELP_UI_VERSION,
    revision: 0,
    status: 'closed',
    open: false,
    mode: null,
    view: null,
    capabilities: HELP_UI_CAPABILITIES,
    locale: localeState,
    navigation,
    shortcuts,
    bidi: bidiFor(localeState),
    article: null,
    active: null,
    scrollTarget: null,
    search: emptySearchState(localeState, HELP_UI_DEFAULT_FILTERS),
    contextual: null,
    restored: null,
    backStack: [],
    canGoBack: false,
    opener: null,
    focus: null,
    announcement: null,
    error: null,
  });

  return Object.freeze({
    getState: () => state,
    openHelpCenter,
    close,
    pressEscape,
    handleKey,
    setLocale,
    search,
    setQuery: search,
    setFilters,
    clearSearch,
    openArticle,
    openDeepLink,
    back,
    openContextual,
    openContextualArticle,
    getShortcuts: () => state.shortcuts,
  });
}
