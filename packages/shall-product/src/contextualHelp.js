/**
 * V10 H04/H05 — pure deterministic contextual-help registry and answer contract.
 *
 * A single read-only catalogue that answers the contextual `?` question for a
 * surface, control, action, disabled control or consequential confirmation.
 * Every answer is plain data: the module never invokes the action it explains,
 * never imports a runtime, never reads a clock, filesystem, network or random
 * source and never mutates caller input.
 *
 * Contract in one paragraph:
 *   - `answerContextualHelp(context, { registry })` accepts only plain-string
 *     context selectors (`helpId`, or `surface` + optional `control`/`action`/
 *     `state`, or a `confirmation` topic) and a `locale`. Unknown keys, getters
 *     and non-string values are rejected; callbacks cannot be smuggled in.
 *   - Every successful answer carries a stable `helpId` (use it as
 *     `data-help-id`), the localized `title`, `plainAnswer`, all twelve
 *     required `sections` (what / when / how / prerequisites / scope /
 *     dataDestination / cost / effect / success / undo / recovery /
 *     irreversibility), sanitized `examples`, an `articleRef` with
 *     `source: 'shall.help.source.v1'`, a deterministic `deepLink`
 *     (`help://article/<articleId>?lang=<locale>#<anchor>`), explicit locale
 *     fallback fields, keyboard/touch/screen-reader metadata and the frozen
 *     `capabilities` object (readOnly/noAction; nothing is invoked or sent).
 *   - Locale resolution is explicit: exact requested locale, then base
 *     language, then `en`, with `fallbackUsed`, `fallbackReason`,
 *     `fallbackChain`, `translationFallback` and `fallbackNotice` recorded.
 *     `requiredLocales` (default `en` + `ar`) makes missing translations a
 *     validation error instead of silently hiding them.
 *   - `checkContextualHelpRegistry` validates every referenced entry/content:
 *     stable ids, complete required sections in every required locale,
 *     sanitized examples (no secret-shaped content), duplicate matches,
 *     H04 topic/surface coverage and an optional injected `anchorExists`
 *     callback (the caller maps it to the authoritative help source; this
 *     module has no hard-coded article list and does not import the help
 *     Center source owned by another workstream).
 *   - Steer has four explicit, distinct explanations: submission, delivery,
 *     incorporation, completion. Steer is shipped as an owner-only queued or
 *     waiting prompt action (POST /api/v1/prompts/:id/steer): explicit
 *     confirmation, expectedRevision with 409 reload, guidance included in
 *     the next admitted claim, Stop remains in force, and a running prompt
 *     cannot be steered mid-turn. The disabled state explains a prompt that
 *     is not queued or waiting (or a stale row).
 *     Full Admin has localized hard boundaries that mirror `executionPolicy.js`
 *     (explicit/time-bound/workspace-scoped, rechecked against actual
 *     membership, never governance, never a policy bypass, revocable, never
 *     remotely grantable).
 *
 * Not in this slice: UI rendering, focus handling code, persistence, search,
 * translations for locales beyond the catalogue, or wiring into helpCenter.
 * The injected anchor validator and the articleRef/deepLink fields are the
 * integration seam for the help source and the Help Center UI.
 */

export const CONTEXTUAL_HELP_VERSION = 1;
export const CONTEXTUAL_HELP_SCHEMA = 'shall.contextualHelp.answer.v1';
export const CONTEXTUAL_HELP_REGISTRY_SCHEMA = 'shall.contextualHelp.registry.v1';
export const CONTEXTUAL_HELP_SOURCE_ID = 'shall.help.source.v1';
export const CONTEXTUAL_HELP_DEFAULT_LOCALE = 'en';

export const CONTEXTUAL_HELP_LOCALES = Object.freeze(['en', 'ar']);

/** Every help entry must cover all of these in every required locale. */
export const CONTEXTUAL_HELP_REQUIRED_SECTIONS = Object.freeze([
  'what',
  'when',
  'how',
  'prerequisites',
  'scope',
  'dataDestination',
  'cost',
  'effect',
  'success',
  'undo',
  'recovery',
  'irreversibility',
]);

/** Consequential confirmation topics named by V10 H04. */
export const CONTEXTUAL_HELP_TOPICS = Object.freeze([
  'permission-mode',
  'model-destination',
  'plugin-grant',
  'workspace-boundary',
  'queue-action',
  'remote-access',
  'destructive-recovery',
]);

/** Surfaces that must expose at least one contextual help entry (coverage gate). */
export const CONTEXTUAL_HELP_REQUIRED_SURFACES = Object.freeze([
  'chat',
  'queue',
  'settings.permissions',
  'settings.plugins',
  'workspace',
  'remote',
  'backup',
]);

/** Disabled-state explanations the H04 coverage gate requires by stable helpId. */
export const CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS = Object.freeze([
  'chat.steer.disabled',
  'queue.send-now.disabled',
]);

export const CONTEXTUAL_HELP_TIERS = Object.freeze(['routine', 'consequential']);
export const CONTEXTUAL_HELP_KINDS = Object.freeze(['surface', 'control', 'confirmation']);
export const CONTEXTUAL_HELP_STATES = Object.freeze(['enabled', 'disabled']);

/**
 * Frozen capability statement carried by every success, miss and specialist
 * answer. All booleans are fixed: this contract is read-only and never invokes,
 * submits, purchases, dispatches or changes permissions on the caller's behalf.
 */
export const CONTEXTUAL_HELP_CAPABILITIES = deepFreeze({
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
});

export const STEER_STAGE_ORDER = Object.freeze([
  'submission',
  'delivery',
  'incorporation',
  'completion',
]);

export const STEER_STAGE_HELP_IDS = deepFreeze({
  submission: 'chat.steer.stage.submission',
  delivery: 'chat.steer.stage.delivery',
  incorporation: 'chat.steer.stage.incorporation',
  completion: 'chat.steer.stage.completion',
});

export const FULL_ADMIN_HELP_ID = 'settings.permissions.full-admin';

/**
 * Actions Full Admin can never grant (governance scope in executionPolicy.js).
 * Kept here as data plus a cross-check in the tests against the policy matrix.
 */
export const FULL_ADMIN_NEVER_GRANTABLE_ACTIONS = Object.freeze([
  'manage_members',
  'manage_workspace',
  'manage_billing',
  'manage_account',
  'manage_organization',
]);

/** Localized hard boundaries of Full Admin Access; ids are stable. */
export const FULL_ADMIN_BOUNDARIES = deepFreeze([
  {
    id: 'explicit_time_bound_grant',
    en: 'Full Admin is an explicit, time-bound grant with an issued time and an expiry; it is never a stored default.',
    ar: 'الوصول الكامل Admin منحة صريحة محددة الزمن لها وقت إصدار وانتهاء؛ وليست وضعًا افتراضيًا محفوظًا أبدًا.',
  },
  {
    id: 'workspace_project_scoped',
    en: 'It is limited to the named account, workspace and optional project, and only to the actions listed in the grant.',
    ar: 'وهي مقصورة على الحساب ومساحة العمل والمشروع الاختياري المذكورة، وعلى الأفعال المدرجة في المنحة فقط.',
  },
  {
    id: 'actual_membership_rechecked',
    en: 'It is rechecked against your actual workspace membership on every boundary evaluation; losing membership ends its effect.',
    ar: 'تُعاد مراجعة عضويتك الفعلية في مساحة العمل عند كل تقييم للحد؛ وفقدان العضوية ينهي مفعولها.',
  },
  {
    id: 'no_account_or_workspace_crossing',
    en: 'It never crosses an account, workspace or project boundary and never transfers to another account.',
    ar: 'لا تعبر أبدًا حدود حساب أو مساحة عمل أو مشروع ولا تنتقل إلى حساب آخر.',
  },
  {
    id: 'no_governance_actions',
    en: 'It can never grant account or workspace governance: members, workspace settings, billing, account settings or organization settings.',
    ar: 'لا تمنح أبدًا حوكمة الحساب أو مساحة العمل: الأعضاء أو إعدادات مساحة العمل أو الفوترة أو إعدادات الحساب أو إعدادات المؤسسة.',
  },
  {
    id: 'no_policy_bypass',
    en: 'It does not bypass approval requirements, spending limits, egress or classification policy, emergency stop, or workspace isolation.',
    ar: 'لا تتخطى متطلبات الموافقة أو حدود الإنفاق أو سياسة الخروج/التصنيف أو الإيقاف الطارئ أو عزل مساحة العمل.',
  },
  {
    id: 'no_remote_full_admin',
    en: 'Full Admin is never grantable to a paired remote device; remote scopes stay view, submit prompts, approve scoped and emergency stop.',
    ar: 'لا يُمنح الوصول الكامل Admin أبدًا لجهاز بعيد مقترن؛ تبقى نطاقات الريموت: العرض، إرسال الطلبات، الموافقة المحددة، والإيقاف الطارئ.',
  },
  {
    id: 'revocable_and_expiring',
    en: 'It is revocable at any time and expires; the next boundary check denies work that depended on a revoked or expired grant.',
    ar: 'قابلة للإلغاء في أي وقت ولها انتهاء؛ ويرفض فحص الحد التالي العمل الذي اعتمد على منحة ملغاة أو منتهية.',
  },
  {
    id: 'no_retroactive_undo',
    en: 'Revoking or expiring a grant does not undo actions already executed; side effects remain unless separately reverted.',
    ar: 'إلغاء المنحة أو انتهاؤها لا يعكس الأفعال المنفّذة سابقًا؛ تبقى الآثار الجانبية ما لم تُعكس منفصلة.',
  },
]);

export class ContextualHelpError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ContextualHelpError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepCloneJson(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(deepCloneJson);
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepCloneJson(value[key]);
  return out;
}

const TOKEN_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
// helpIds may carry snake_case segments emitted by the pure powerRecovery model
// (for example power-recovery.readiness.os_security); other match tokens stay dotted/hyphenated.
const HELP_ID_TOKEN_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const ARTICLE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const MAX_TOKEN_LENGTH = 80;
const MAX_TITLE_LENGTH = 240;
const MAX_PLAIN_ANSWER_LENGTH = 2000;
const MAX_SECTION_LENGTH = 8000;
const MAX_EXAMPLE_LENGTH = 1200;
const MAX_EXAMPLES_PER_LOCALE = 8;

const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur', 'yi', 'ps', 'sd']);
const LANGUAGE_NAMES = Object.freeze({ en: 'English', ar: 'Arabic' });

/** Secret-shaped content rules. They report a rule id only; the value is never echoed. */
const SECRET_RULES = deepFreeze([
  { rule: 'private_key_block', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { rule: 'bearer_token', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i },
  { rule: 'provider_secret_key', pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/ },
  { rule: 'github_token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { rule: 'aws_access_key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { rule: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
  { rule: 'credential_assignment', pattern: /\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*['"]?[^\s'"]{6,}/i },
  { rule: 'url_with_credentials', pattern: /https?:\/\/[^\s/@:]+:[^\s/@]+@/i },
  { rule: 'absolute_user_home_path', pattern: /(?:\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\)/ },
]);

/** Return findings for secret-shaped or real-home-path text; never echoes the matched value. */
export function scanHelpText(value) {
  if (typeof value !== 'string') return deepFreeze([]);
  const findings = [];
  for (const { rule, pattern } of SECRET_RULES) {
    if (pattern.test(value)) findings.push(rule);
  }
  return deepFreeze(findings);
}

/** Redact secret-shaped content so an example can be shown or copied safely. */
export function sanitizeHelpExample(value) {
  if (typeof value !== 'string') return '';
  let out = value;
  for (const { pattern } of SECRET_RULES) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

function normalizeLocale(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized || normalized.length > 35 || !LOCALE_RE.test(normalized)) return null;
  return normalized;
}

export function localeDirection(locale) {
  const normalized = normalizeLocale(locale);
  if (normalized === null) return 'ltr';
  return RTL_LANGUAGES.has(normalized.split('-')[0]) ? 'rtl' : 'ltr';
}

/**
 * Explicit locale fallback: exact locale -> base language -> English.
 * Returns the resolved locale plus the full, inspectable fallback record.
 */
export function resolveHelpLocale(requestedLocale, availableLocales) {
  const requested = normalizeLocale(requestedLocale ?? CONTEXTUAL_HELP_DEFAULT_LOCALE);
  if (requested === null) {
    throw new ContextualHelpError('invalid_locale', 'locale must be a BCP-47-like string such as en, en-US or ar-EG');
  }
  if (!Array.isArray(availableLocales)) {
    throw new ContextualHelpError('invalid_locale', 'availableLocales must be an array');
  }
  const available = [...new Set(availableLocales.map(normalizeLocale).filter((locale) => locale !== null))].sort();
  if (available.length === 0) {
    throw new ContextualHelpError('no_available_locales', 'the help content declares no usable locales');
  }
  const base = requested.split('-')[0];
  const candidates = requested === base ? [requested, 'en'] : [requested, base, 'en'];
  const chain = [];
  for (const candidate of candidates) {
    if (!chain.includes(candidate)) chain.push(candidate);
  }
  let resolved = null;
  let resolvedIndex = -1;
  for (let i = 0; i < chain.length; i += 1) {
    if (available.includes(chain[i])) {
      resolved = chain[i];
      resolvedIndex = i;
      break;
    }
  }
  if (resolved === null) {
    resolved = available.includes('en') ? 'en' : available[0];
    resolvedIndex = Math.max(0, chain.length - 1);
  }
  const fallbackUsed = resolved !== requested;
  const fallbackReason = fallbackUsed ? (resolved === base ? 'region_to_base' : 'language_to_default') : null;
  const fallbackChain = chain.slice(0, Math.max(resolvedIndex + 1, 1));
  if (fallbackUsed && !fallbackChain.includes(resolved)) fallbackChain.push(resolved);
  return deepFreeze({
    requestedLocale: requested,
    locale: resolved,
    availableLocales: available,
    fallbackUsed,
    fallbackReason,
    fallbackChain,
    translationFallback: fallbackUsed ? { from: requested, to: resolved, reason: fallbackReason } : null,
    dir: localeDirection(resolved),
  });
}

function fallbackNoticeText(from, to, resolvedLocale) {
  if (localeDirection(resolvedLocale) === 'rtl') {
    return `الترجمة غير متوفرة للغة "${from}"; يتم عرض النسخة باللغة "${to}".`;
  }
  return `Translated help is unavailable for "${from}"; showing the "${to}" version.`;
}

/** Deterministic deep link consumed by Help Center resolve/build. */
export function buildHelpDeepLink(ref) {
  if (!isPlainRecord(ref)) {
    throw new ContextualHelpError('invalid_article_ref', 'article reference must be a plain object');
  }
  const { articleId, anchor } = ref;
  const locale = normalizeLocale(ref.locale ?? CONTEXTUAL_HELP_DEFAULT_LOCALE);
  if (typeof articleId !== 'string' || !ARTICLE_RE.test(articleId) || articleId.length > MAX_TOKEN_LENGTH) {
    throw new ContextualHelpError('invalid_article_ref', 'articleId must be a lowercase kebab-case id');
  }
  if (typeof anchor !== 'string' || !ARTICLE_RE.test(anchor) || anchor.length > MAX_TOKEN_LENGTH) {
    throw new ContextualHelpError('invalid_article_ref', 'anchor must be a lowercase kebab-case anchor');
  }
  if (locale === null) {
    throw new ContextualHelpError('invalid_article_ref', 'locale must be a valid locale tag');
  }
  return `help://article/${articleId}?lang=${locale}#${anchor}`;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function pushError(errors, code, message, extra = {}) {
  errors.push({ code, message, ...extra });
}

function validToken(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TOKEN_LENGTH && TOKEN_RE.test(value);
}
function validHelpId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TOKEN_LENGTH && HELP_ID_TOKEN_RE.test(value);
}

function validAnchor(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TOKEN_LENGTH && ARTICLE_RE.test(value);
}

function scanTextFields(block, contentId, locale, errors) {
  let scanned = 0;
  const scan = (value, field) => {
    scanned += 1;
    for (const rule of scanHelpText(value)) {
      pushError(errors, 'unsafe_text', `text in ${field} matches the ${rule} safety rule`, { contentId, locale, field, rule });
    }
  };
  const checkString = (value, field, maxLength, code) => {
    if (typeof value !== 'string' || value.trim() === '') {
      pushError(errors, code, `${field} must be a non-empty string`, { contentId, locale, field });
      return false;
    }
    if (value.length > maxLength) {
      pushError(errors, 'text_too_long', `${field} exceeds ${maxLength} characters`, { contentId, locale, field });
    }
    scan(value, field);
    return true;
  };
  checkString(block.title, 'title', MAX_TITLE_LENGTH, 'missing_title');
  checkString(block.plainAnswer, 'plainAnswer', MAX_PLAIN_ANSWER_LENGTH, 'missing_plain_answer');
  if (!isPlainRecord(block.sections)) {
    pushError(errors, 'invalid_sections', 'sections must be a plain object', { contentId, locale });
  } else {
    for (const required of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
      if (!Object.prototype.hasOwnProperty.call(block.sections, required)) {
        pushError(errors, 'missing_section', `section "${required}" is required`, { contentId, locale, section: required });
        continue;
      }
      checkString(block.sections[required], `sections.${required}`, MAX_SECTION_LENGTH, 'empty_section');
    }
  }
  if (!Array.isArray(block.examples) || block.examples.length === 0) {
    pushError(errors, 'missing_examples', 'at least one sanitized synthetic example is required', { contentId, locale });
  } else {
    if (block.examples.length > MAX_EXAMPLES_PER_LOCALE) {
      pushError(errors, 'too_many_examples', `at most ${MAX_EXAMPLES_PER_LOCALE} examples are allowed`, { contentId, locale });
    }
    block.examples.forEach((example, index) => {
      if (!isPlainRecord(example)) {
        pushError(errors, 'invalid_example', 'example must be a plain object', { contentId, locale, exampleIndex: index });
        return;
      }
      checkString(example.title, `examples[${index}].title`, MAX_TITLE_LENGTH, 'missing_example_title');
      checkString(example.body, `examples[${index}].body`, MAX_EXAMPLE_LENGTH, 'missing_example_body');
    });
  }
  return scanned;
}

/**
 * Validate contextual help entries/content against the H04/H05 contract.
 * Does not throw on invalid data; returns a deterministic report.
 * `anchorExists({ contentId, articleId, slug, anchor }) -> boolean` is injected;
 * without it, anchor syntax is still checked but external existence is the
 * caller's integration responsibility (no hard-coded article list here).
 */
export function checkContextualHelpRegistry(options = {}) {
  if (!isPlainRecord(options)) {
    throw new ContextualHelpError('invalid_options', 'options must be a plain object');
  }
  const entries = options.entries ?? CONTEXTUAL_HELP_ENTRIES;
  const content = options.content ?? CONTEXTUAL_HELP_CONTENT;
  const requiredLocales = options.requiredLocales ?? CONTEXTUAL_HELP_LOCALES;
  const enforceCoverage = options.enforceCoverage ?? true;
  const anchorExists = options.anchorExists;
  const errors = [];

  if (!Array.isArray(entries)) {
    pushError(errors, 'invalid_entries', 'entries must be an array');
    return deepFreeze({ ok: false, errors, coverage: null, summary: null });
  }
  if (!isPlainRecord(content)) {
    pushError(errors, 'invalid_content_map', 'content must be a plain object keyed by contentId');
    return deepFreeze({ ok: false, errors, coverage: null, summary: null });
  }
  let normalizedRequiredLocales = [];
  if (!Array.isArray(requiredLocales) || requiredLocales.length === 0
    || requiredLocales.some((locale) => normalizeLocale(locale) === null)) {
    pushError(errors, 'invalid_required_locales', 'requiredLocales must be a non-empty array of valid locale tags');
  } else {
    normalizedRequiredLocales = [...new Set(requiredLocales.map(normalizeLocale))];
  }

  const seenHelpIds = new Set();
  const seenMatches = new Map();
  const seenTopics = new Map();
  const referencedContentIds = new Set();
  const tiers = { routine: 0, consequential: 0 };
  let stateVariants = 0;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!isPlainRecord(entry)) {
      pushError(errors, 'invalid_entry', `entries[${index}] must be a plain object`, { index });
      continue;
    }
    const helpId = entry.helpId;
    if (!validHelpId(helpId)) {
      pushError(errors, 'invalid_help_id', `entries[${index}].helpId must be a stable lowercase token`, { index });
    } else if (seenHelpIds.has(helpId)) {
      pushError(errors, 'duplicate_help_id', `duplicate helpId "${helpId}"`, { helpId });
    } else {
      seenHelpIds.add(helpId);
    }
    if (!CONTEXTUAL_HELP_KINDS.includes(entry.kind)) {
      pushError(errors, 'invalid_kind', 'kind must be surface, control or confirmation', { helpId });
    }
    if (!CONTEXTUAL_HELP_TIERS.includes(entry.tier)) {
      pushError(errors, 'invalid_tier', 'tier must be routine or consequential', { helpId });
    } else {
      tiers[entry.tier] += 1;
    }
    if (typeof entry.contentId !== 'string' || !Object.prototype.hasOwnProperty.call(content, entry.contentId)) {
      pushError(errors, 'missing_content', `contentId "${String(entry.contentId)}" is not defined`, { helpId, contentId: entry.contentId });
    } else {
      referencedContentIds.add(entry.contentId);
    }
    if (entry.kind === 'confirmation') {
      if (!CONTEXTUAL_HELP_TOPICS.includes(entry.topic)) {
        pushError(errors, 'invalid_confirmation_topic', `confirmation topic "${String(entry.topic)}" is not a V10 H04 topic`, { helpId });
      } else if (seenTopics.has(entry.topic)) {
        pushError(errors, 'duplicate_confirmation_topic', `duplicate confirmation topic "${entry.topic}"`, { helpId, topic: entry.topic });
      } else {
        seenTopics.set(entry.topic, helpId);
      }
      if (entry.surface != null || entry.control != null || entry.action != null || entry.state != null) {
        pushError(errors, 'confirmation_match_must_be_empty', 'confirmation entries use topic only', { helpId });
      }
      continue;
    }
    if (!validToken(entry.surface)) {
      pushError(errors, 'invalid_surface', 'surface must be a lowercase token', { helpId });
    }
    for (const field of ['control', 'action', 'state']) {
      if (entry[field] != null && !validToken(entry[field])) {
        pushError(errors, 'invalid_match_field', `${field} must be a lowercase token`, { helpId });
      }
    }
    if (entry.kind === 'surface') {
      if (entry.control != null || entry.action != null || entry.state != null) {
        pushError(errors, 'surface_match_may_not_have_control', 'surface entries cannot select a control, action or state', { helpId });
      }
    }
    if (entry.kind === 'control' && entry.control == null) {
      pushError(errors, 'control_match_requires_control', 'control entries need a control', { helpId });
    }
    if (entry.state != null && !CONTEXTUAL_HELP_STATES.includes(entry.state)) {
      pushError(errors, 'invalid_state', `state must be one of ${CONTEXTUAL_HELP_STATES.join(', ')}`, { helpId });
    }
    if (entry.action != null && entry.control == null) {
      pushError(errors, 'action_requires_control', 'action selectors require a control', { helpId });
    }
    if (entry.state != null && entry.control == null) {
      pushError(errors, 'state_requires_control', 'state selectors require a control', { helpId });
    }
    if (entry.state === 'disabled') stateVariants += 1;
    const matchKey = `${entry.surface}|${entry.control ?? ''}|${entry.action ?? ''}|${entry.state ?? ''}`;
    if (seenMatches.has(matchKey)) {
      pushError(errors, 'duplicate_match', `match duplicates ${seenMatches.get(matchKey)}`, { helpId });
    } else {
      seenMatches.set(matchKey, helpId);
    }
  }

  let localizedBlocks = 0;
  let examples = 0;
  let sectionsValidated = 0;
  let scannedFields = 0;
  let articleRefsValidated = 0;
  let anchorValidatorError = false;
  if (anchorExists !== undefined && typeof anchorExists !== 'function') {
    pushError(errors, 'invalid_anchor_validator', 'anchorExists must be a function when supplied');
    anchorValidatorError = true;
  }

  const sortedContentIds = [...referencedContentIds].sort();
  for (const contentId of sortedContentIds) {
    const def = content[contentId];
    if (!isPlainRecord(def)) {
      pushError(errors, 'invalid_content', `content "${contentId}" must be a plain object`, { contentId });
      continue;
    }
    for (const field of ['articleId', 'slug', 'anchor']) {
      if (!validAnchor(def[field])) {
        pushError(errors, 'invalid_article_ref', `${field} must be a lowercase kebab-case token`, { contentId, field });
      }
    }
    if (!anchorValidatorError && typeof anchorExists === 'function' && validAnchor(def.articleId)) {
      try {
        articleRefsValidated += 1;
        const ok = anchorExists(deepFreeze({ contentId, articleId: def.articleId, slug: def.slug, anchor: def.anchor }));
        if (ok !== true) {
          pushError(errors, 'anchor_missing', `anchor "${def.anchor}" was not found in article "${def.articleId}"`, {
            contentId, articleId: def.articleId, slug: def.slug, anchor: def.anchor,
          });
        }
      } catch (error) {
        pushError(errors, 'anchor_validator_error', `anchorExists threw: ${error && error.message ? error.message : 'unknown error'}`, { contentId });
      }
    }
    if (!isPlainRecord(def.locales)) {
      pushError(errors, 'invalid_content_locales', 'locales must be a plain object', { contentId });
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(def.locales, CONTEXTUAL_HELP_DEFAULT_LOCALE)) {
      pushError(errors, 'missing_default_locale', 'content must include the en locale', { contentId });
    }
    for (const locale of normalizedRequiredLocales) {
      if (!Object.prototype.hasOwnProperty.call(def.locales, locale)) {
        pushError(errors, 'missing_translation', `required locale "${locale}" is not translated`, { contentId, locale });
      }
    }
    for (const locale of Object.keys(def.locales).sort()) {
      if (normalizeLocale(locale) === null || normalizeLocale(locale) !== locale) {
        pushError(errors, 'invalid_locale', `content locale "${locale}" is not a normalized locale tag`, { contentId, locale });
        continue;
      }
      const block = def.locales[locale];
      if (!isPlainRecord(block)) {
        pushError(errors, 'invalid_locale_block', `locale "${locale}" must be a plain object`, { contentId, locale });
        continue;
      }
      localizedBlocks += 1;
      sectionsValidated += isPlainRecord(block.sections) ? CONTEXTUAL_HELP_REQUIRED_SECTIONS.filter((key) => typeof block.sections[key] === 'string').length : 0;
      examples += Array.isArray(block.examples) ? block.examples.length : 0;
      scannedFields += scanTextFields(block, contentId, locale, errors);
    }
  }

  // Entry-specific article references: validated through the same injected
  // callback so a helpId can name a more specific real anchor than its
  // content set default without adding another content set.
  for (const entry of entries) {
    if (!isPlainRecord(entry) || typeof entry.helpId !== 'string') continue;
    const override = CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS[entry.helpId];
    if (override === undefined) continue;
    if (typeof entry.contentId !== 'string' || !Object.prototype.hasOwnProperty.call(content, entry.contentId)) continue;
    const def = content[entry.contentId];
    if (!isPlainRecord(def)) continue;
    const ref = {
      articleId: override.articleId ?? def.articleId,
      slug: override.slug ?? def.slug,
      anchor: override.anchor ?? def.anchor,
    };
    let refValid = true;
    for (const field of ['articleId', 'slug', 'anchor']) {
      if (!validAnchor(ref[field])) {
        pushError(errors, 'invalid_article_ref', `${field} must be a lowercase kebab-case token`, { contentId: entry.contentId, helpId: entry.helpId, field });
        refValid = false;
      }
    }
    if (anchorValidatorError || typeof anchorExists !== 'function' || !refValid) continue;
    try {
      articleRefsValidated += 1;
      const ok = anchorExists(deepFreeze({ contentId: entry.contentId, helpId: entry.helpId, articleId: ref.articleId, slug: ref.slug, anchor: ref.anchor }));
      if (ok !== true) {
        pushError(errors, 'anchor_missing', `anchor "${ref.anchor}" was not found in article "${ref.articleId}"`, {
          contentId: entry.contentId, helpId: entry.helpId, articleId: ref.articleId, slug: ref.slug, anchor: ref.anchor,
        });
      }
    } catch (error) {
      pushError(errors, 'anchor_validator_error', `anchorExists threw: ${error && error.message ? error.message : 'unknown error'}`, { contentId: entry.contentId, helpId: entry.helpId });
    }
  }

  const confirmationTopics = [...seenTopics.keys()].sort();
  const missingConfirmationTopics = CONTEXTUAL_HELP_TOPICS.filter((topic) => !seenTopics.has(topic));
  const surfaces = [...new Set(entries.filter((entry) => isPlainRecord(entry) && typeof entry.surface === 'string').map((entry) => entry.surface))].sort();
  const missingRequiredSurfaces = CONTEXTUAL_HELP_REQUIRED_SURFACES.filter((surface) => !surfaces.includes(surface));
  const missingRequiredDisabledHelpIds = CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS.filter((helpId) => !seenHelpIds.has(helpId));
  const coverage = {
    ok: missingConfirmationTopics.length === 0 && missingRequiredSurfaces.length === 0 && missingRequiredDisabledHelpIds.length === 0,
    confirmationTopics,
    missingConfirmationTopics,
    requiredSurfaces: [...CONTEXTUAL_HELP_REQUIRED_SURFACES],
    missingRequiredSurfaces,
    requiredDisabledHelpIds: [...CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS],
    missingRequiredDisabledHelpIds,
    stateVariants,
  };
  const summary = {
    entries: entries.length,
    helpIds: seenHelpIds.size,
    contents: sortedContentIds.length,
    localizedBlocks,
    examples,
    sectionsValidated,
    scannedFields,
    articleRefsValidated,
    tiers,
    stateVariants,
    requiredLocales: [...normalizedRequiredLocales],
  };
  return deepFreeze({
    ok: errors.length === 0 && (!enforceCoverage || coverage.ok),
    errors,
    coverage,
    summary,
  });
}

let DEFAULT_REGISTRY = null;

/**
 * Build an immutable registry after validating it. Invalid entries (including
 * missing required sections, missing anchors reported by an injected
 * anchorExists, unsafe examples and H04 coverage gaps) throw a
 * ContextualHelpError with `.details.errors`.
 */
export function createContextualHelpRegistry(options = {}) {
  const result = checkContextualHelpRegistry(options);
  if (!result.ok) {
    throw new ContextualHelpError('invalid_registry', `contextual help registry is invalid (${result.errors.length} problem(s))`, { errors: result.errors });
  }
  const sourceEntries = options.entries ?? CONTEXTUAL_HELP_ENTRIES;
  const sourceContent = options.content ?? CONTEXTUAL_HELP_CONTENT;
  const normalizedEntries = sourceEntries.map((entry) => {
    if (entry.kind === 'confirmation') {
      return { helpId: entry.helpId, kind: 'confirmation', topic: entry.topic, tier: entry.tier, contentId: entry.contentId, surface: null, control: null, action: null, state: null };
    }
    return {
      helpId: entry.helpId,
      kind: entry.kind,
      topic: null,
      tier: entry.tier,
      contentId: entry.contentId,
      surface: entry.surface,
      control: entry.control ?? null,
      action: entry.action ?? null,
      state: entry.state ?? null,
    };
  }).sort((a, b) => (a.helpId < b.helpId ? -1 : a.helpId > b.helpId ? 1 : 0));
  const frozenEntries = deepFreeze(normalizedEntries);
  const frozenContent = {};
  for (const contentId of [...new Set(normalizedEntries.map((entry) => entry.contentId))].sort()) {
    frozenContent[contentId] = deepFreeze(deepCloneJson(sourceContent[contentId]));
  }
  return deepFreeze({
    schema: CONTEXTUAL_HELP_REGISTRY_SCHEMA,
    version: CONTEXTUAL_HELP_VERSION,
    source: CONTEXTUAL_HELP_SOURCE_ID,
    helpIds: normalizedEntries.map((entry) => entry.helpId),
    entries: frozenEntries,
    content: frozenContent,
    contentIds: Object.keys(frozenContent).sort(),
    coverage: result.coverage,
    summary: result.summary,
  });
}

/** Default validated registry built from the bundled catalogue (en + ar). */
export function getDefaultContextualHelpRegistry() {
  if (DEFAULT_REGISTRY === null) DEFAULT_REGISTRY = createContextualHelpRegistry();
  return DEFAULT_REGISTRY;
}

// ---------------------------------------------------------------------------
// Answer contract
// ---------------------------------------------------------------------------

const CONTEXT_FIELDS = new Set(['helpId', 'surface', 'control', 'action', 'state', 'confirmation', 'locale']);

function requireStringToken(value, field) {
  if (typeof value !== 'string') {
    throw new ContextualHelpError('invalid_context', `context.${field} must be a string`);
  }
  const token = value.trim().toLowerCase();
  if (!validToken(token)) {
    throw new ContextualHelpError('invalid_context', `context.${field} must be a lowercase token`);
  }
  return token;
}

function readPlainField(object, key) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (descriptor === undefined) return undefined;
  if (!('value' in descriptor)) {
    throw new ContextualHelpError('invalid_context', `context.${key} must be a plain data property, not a getter`);
  }
  return descriptor.value;
}

function parseContext(context) {
  if (!isPlainRecord(context)) {
    throw new ContextualHelpError('invalid_context', 'context must be a plain object of string selectors');
  }
  for (const key of Object.keys(context)) {
    if (!CONTEXT_FIELDS.has(key)) {
      throw new ContextualHelpError('invalid_context', `unknown context field "${key}"`, { field: key });
    }
  }
  const raw = {};
  for (const field of CONTEXT_FIELDS) raw[field] = readPlainField(context, field);
  const has = (field) => raw[field] !== undefined;
  let locale = CONTEXTUAL_HELP_DEFAULT_LOCALE;
  if (has('locale')) {
    locale = normalizeLocale(raw.locale);
    if (locale === null) {
      throw new ContextualHelpError('invalid_locale', 'context.locale must be a valid locale tag');
    }
  }
  const parsed = { locale, helpId: null, confirmation: null, surface: null, control: null, action: null, state: null };
  if (has('helpId')) {
    if (typeof raw.helpId !== 'string') {
      throw new ContextualHelpError('invalid_context', 'context.helpId must be a string');
    }
    const helpIdToken = raw.helpId.trim().toLowerCase();
    if (!validHelpId(helpIdToken)) {
      throw new ContextualHelpError('invalid_context', 'context.helpId must be a lowercase token');
    }
    parsed.helpId = helpIdToken;
    if (has('surface') || has('control') || has('action') || has('state') || has('confirmation')) {
      throw new ContextualHelpError('invalid_context', 'helpId cannot be combined with other selectors');
    }
    return parsed;
  }
  if (has('confirmation')) {
    parsed.confirmation = requireStringToken(raw.confirmation, 'confirmation');
    if (has('surface') || has('control') || has('action') || has('state')) {
      throw new ContextualHelpError('invalid_context', 'confirmation cannot be combined with surface/control/action/state');
    }
    return parsed;
  }
  if (!has('surface')) {
    throw new ContextualHelpError('invalid_context', 'context needs a helpId, a confirmation topic or a surface');
  }
  parsed.surface = requireStringToken(raw.surface, 'surface');
  if (has('control')) parsed.control = requireStringToken(raw.control, 'control');
  if (has('action')) {
    if (parsed.control === null) throw new ContextualHelpError('invalid_context', 'action requires a control');
    parsed.action = requireStringToken(raw.action, 'action');
  }
  if (has('state')) {
    if (parsed.control === null) throw new ContextualHelpError('invalid_context', 'state requires a control');
    parsed.state = requireStringToken(raw.state, 'state');
  }
  return parsed;
}

function resolveEntry(entries, parsed) {
  if (parsed.helpId !== null) return entries.find((entry) => entry.helpId === parsed.helpId) ?? null;
  if (parsed.confirmation !== null) {
    return entries.find((entry) => entry.kind === 'confirmation' && entry.topic === parsed.confirmation) ?? null;
  }
  const sameControl = entries.filter((entry) => entry.kind !== 'confirmation'
    && entry.surface === parsed.surface
    && entry.control === (parsed.control ?? null)
    && entry.action === (parsed.action ?? null));
  let found = sameControl.find((entry) => entry.state === (parsed.state ?? null)) ?? null;
  if (found === null && parsed.state !== null) {
    found = sameControl.find((entry) => entry.state === null) ?? null;
  }
  return found;
}

function a11yStrings(locale) {
  if (localeDirection(locale) === 'rtl') {
    return {
      trigger: (title) => `عرض المساعدة: ${title}`,
      panel: (title) => `مساعدة: ${title}`,
      close: 'إغلاق المساعدة',
      heading: (title) => title,
    };
  }
  return {
    trigger: (title) => `Show help: ${title}`,
    panel: (title) => `Help: ${title}`,
    close: 'Close help',
    heading: (title) => title,
  };
}

function buildA11yMetadata(helpId, locale, dir, title) {
  const strings = a11yStrings(locale);
  return {
    lang: locale,
    dir,
    headingId: `help-title-${helpId}`,
    answerId: `help-answer-${helpId}`,
    trigger: {
      id: `help-trigger-${helpId}`,
      dataHelpId: helpId,
      role: 'button',
      type: 'button',
      ariaLabel: strings.trigger(title),
      ariaHaspopup: 'dialog',
      ariaControls: `help-panel-${helpId}`,
      ariaExpanded: false,
      keyboardKeys: ['Enter', 'Space'],
      minTouchTargetCssPx: 44,
      hoverOnly: false,
    },
    panel: {
      id: `help-panel-${helpId}`,
      role: 'dialog',
      modal: false,
      label: strings.panel(title),
      labelledBy: `help-title-${helpId}`,
      describedBy: `help-answer-${helpId}`,
      headingLevel: 2,
      closeLabel: strings.close,
      closeKeys: ['Escape'],
      focusOnOpen: `help-title-${helpId}`,
      returnFocusTo: `help-trigger-${helpId}`,
      announceOnOpen: 'polite',
      liveRegion: 'polite',
      scrollLock: false,
      hoverOnly: false,
    },
    keyboard: {
      open: ['Enter', 'Space'],
      close: ['Escape'],
      escapeCloses: true,
      focusTrap: false,
      focusOnOpen: `help-title-${helpId}`,
      returnFocusTo: `help-trigger-${helpId}`,
      allActionsReachableByKeyboard: true,
    },
    touch: {
      minTargetCssPx: 44,
      supportsNarrowViewport: true,
      hoverNotRequired: true,
    },
    screenReader: {
      role: 'dialog',
      labelledBy: `help-title-${helpId}`,
      describedBy: `help-answer-${helpId}`,
      announceOnOpen: 'polite',
      headingLevel: 2,
    },
    motion: {
      reducedMotionRespected: true,
      animationRequired: false,
    },
    zoom: {
      textZoomPercent: 200,
      reflowsAtCssPx: 320,
      noHorizontalScroll: true,
    },
    theme: {
      followsLightDark: true,
      contrastNotByColorAlone: true,
    },
    direction: {
      rtl: dir === 'rtl',
      logicalPropertiesOnly: true,
    },
    localization: {
      lang: locale,
      dir,
    },
  };
}

function getRegistryFromOptions(options) {
  if (options === undefined) return getDefaultContextualHelpRegistry();
  if (!isPlainRecord(options)) {
    throw new ContextualHelpError('invalid_options', 'options must be a plain object');
  }
  for (const key of Object.keys(options)) {
    if (key !== 'registry') {
      throw new ContextualHelpError('invalid_options', `unknown option "${key}"`);
    }
  }
  const registry = options.registry ?? getDefaultContextualHelpRegistry();
  if (!isPlainRecord(registry) || registry.schema !== CONTEXTUAL_HELP_REGISTRY_SCHEMA || !Array.isArray(registry.entries) || !isPlainRecord(registry.content)) {
    throw new ContextualHelpError('invalid_registry', 'options.registry must be a registry created by createContextualHelpRegistry');
  }
  return registry;
}

function missAnswer(parsed) {
  return deepFreeze({
    ok: false,
    schema: CONTEXTUAL_HELP_SCHEMA,
    version: CONTEXTUAL_HELP_VERSION,
    code: 'help_not_mapped',
    message: 'No contextual help entry matches this context. Use the Help Center search instead.',
    requestedContext: {
      helpId: parsed.helpId,
      confirmation: parsed.confirmation,
      surface: parsed.surface,
      control: parsed.control,
      action: parsed.action,
      state: parsed.state,
      locale: parsed.locale,
    },
    capabilities: CONTEXTUAL_HELP_CAPABILITIES,
    actionTaken: 'none',
    sideEffects: 'none',
  });
}

/**
 * Resolve a context to a complete, frozen, read-only answer.
 * Throws ContextualHelpError only for malformed context/options (fail closed);
 * a well-formed context with no registered help returns `ok: false` with
 * `code: 'help_not_mapped'` and no action.
 */
export function answerContextualHelp(context, options) {
  const registry = getRegistryFromOptions(options);
  const parsed = parseContext(context);
  const entry = resolveEntry(registry.entries, parsed);
  if (entry === null) return missAnswer(parsed);

  const content = registry.content[entry.contentId];
  if (content === undefined) {
    throw new ContextualHelpError('invalid_registry', `registry is missing content "${entry.contentId}"`);
  }
  const localeResult = resolveHelpLocale(parsed.locale, Object.keys(content.locales));
  const block = content.locales[localeResult.locale];
  const dir = localeResult.dir;
  const stage = entry.action !== null && entry.helpId.startsWith('chat.steer.stage.') ? entry.action : null;
  const ref = articleRefForEntry(entry.helpId, content);
  const articleRef = {
    source: CONTEXTUAL_HELP_SOURCE_ID,
    articleId: ref.articleId,
    slug: ref.slug,
    anchor: ref.anchor,
    locale: localeResult.locale,
    fallbackUsed: localeResult.fallbackUsed,
  };
  const deepLink = buildHelpDeepLink({ articleId: ref.articleId, anchor: ref.anchor, locale: localeResult.locale });
  const fallbackUsed = localeResult.fallbackUsed;
  const answer = {
    ok: true,
    schema: CONTEXTUAL_HELP_SCHEMA,
    version: CONTEXTUAL_HELP_VERSION,
    helpId: entry.helpId,
    dataHelpId: entry.helpId,
    kind: entry.kind,
    tier: entry.tier,
    topic: entry.topic,
    state: entry.state,
    stage,
    title: block.title,
    plainAnswer: block.plainAnswer,
    sections: block.sections,
    examples: block.examples.map((example) => ({ title: example.title, body: example.body })),
    articleRef,
    articleAnchor: `${ref.articleId}#${ref.anchor}`,
    deepLink,
    locale: localeResult.locale,
    requestedLocale: localeResult.requestedLocale,
    direction: dir,
    fallbackUsed,
    fallbackReason: localeResult.fallbackReason,
    fallbackChain: localeResult.fallbackChain,
    availableLocales: localeResult.availableLocales,
    translationFallback: localeResult.translationFallback,
    fallbackNotice: fallbackUsed ? fallbackNoticeText(localeResult.requestedLocale, localeResult.locale, localeResult.locale) : null,
    capabilities: CONTEXTUAL_HELP_CAPABILITIES,
    actionTaken: 'none',
    sideEffects: 'none',
    a11y: buildA11yMetadata(entry.helpId, localeResult.locale, dir, block.title),
    presentation: {
      placement: entry.kind === 'confirmation' ? 'confirmation' : 'inline',
      showBeforeConfirm: entry.tier === 'consequential',
      consequenceSections: entry.tier === 'consequential'
        ? ['effect', 'dataDestination', 'cost', 'irreversibility', 'undo', 'recovery']
        : [],
      groupRoutineWhenClear: entry.tier === 'routine',
    },
  };
  return deepFreeze(answer);
}

/** Alias with an explicit verb for callers that prefer it. */
export function resolveContextualHelp(context, options) {
  return answerContextualHelp(context, options);
}

/** List the immutable entry metadata (helpIds, selectors, anchors) for UI hooks/coverage. */
export function listContextualHelpEntries(options) {
  const registry = getRegistryFromOptions(options);
  return deepFreeze(registry.entries.map((entry) => {
    const content = registry.content[entry.contentId];
    const ref = articleRefForEntry(entry.helpId, content);
    return {
      helpId: entry.helpId,
      kind: entry.kind,
      topic: entry.topic,
      tier: entry.tier,
      surface: entry.surface,
      control: entry.control,
      action: entry.action,
      state: entry.state,
      contentId: entry.contentId,
      articleRef: {
        source: CONTEXTUAL_HELP_SOURCE_ID,
        articleId: ref.articleId,
        slug: ref.slug,
        anchor: ref.anchor,
      },
    };
  }));
}

// ---------------------------------------------------------------------------
// Specialized explanations: Steer stages and Full Admin hard boundaries
// ---------------------------------------------------------------------------

function readLocaleOption(options) {
  if (options === undefined) return CONTEXTUAL_HELP_DEFAULT_LOCALE;
  if (!isPlainRecord(options)) throw new ContextualHelpError('invalid_options', 'options must be a plain object');
  for (const key of Object.keys(options)) {
    if (key !== 'locale' && key !== 'registry') {
      throw new ContextualHelpError('invalid_options', `unknown option "${key}"`);
    }
  }
  if (options.locale === undefined) return CONTEXTUAL_HELP_DEFAULT_LOCALE;
  const normalized = normalizeLocale(options.locale);
  if (normalized === null) throw new ContextualHelpError('invalid_locale', 'locale must be a valid locale tag');
  return normalized;
}

/**
 * Explain one Steer stage: submission, delivery, incorporation or completion.
 * Each stage has its own helpId, anchor and content; they are never conflated.
 */
export function explainSteerStage(stage, options) {
  if (typeof stage !== 'string') {
    throw new ContextualHelpError('invalid_steer_stage', `stage must be one of ${STEER_STAGE_ORDER.join(', ')}`);
  }
  const normalizedStage = stage.trim().toLowerCase();
  if (!STEER_STAGE_ORDER.includes(normalizedStage)) {
    throw new ContextualHelpError('invalid_steer_stage', `stage must be one of ${STEER_STAGE_ORDER.join(', ')}`);
  }
  const locale = readLocaleOption(options);
  const answer = answerContextualHelp(
    { helpId: STEER_STAGE_HELP_IDS[normalizedStage], locale },
    options && options.registry !== undefined ? { registry: options.registry } : undefined,
  );
  return deepFreeze({
    ...answer,
    stage: normalizedStage,
    stageOrder: STEER_STAGE_ORDER,
    stageIndex: STEER_STAGE_ORDER.indexOf(normalizedStage) + 1,
  });
}

/** All four Steer explanations in the fixed order (never merged into one blob). */
export function explainSteerStages(options) {
  return deepFreeze(STEER_STAGE_ORDER.map((stage) => explainSteerStage(stage, options)));
}

/** Localized Full Admin boundary statements for the resolved locale. */
export function fullAdminBoundariesForLocale(locale = CONTEXTUAL_HELP_DEFAULT_LOCALE) {
  const normalized = normalizeLocale(locale) ?? CONTEXTUAL_HELP_DEFAULT_LOCALE;
  const key = normalized.split('-')[0] === 'ar' ? 'ar' : 'en';
  return deepFreeze(FULL_ADMIN_BOUNDARIES.map((boundary) => ({ id: boundary.id, text: boundary[key] })));
}

/** Full Admin explanation plus the hard-boundary data the UI can show before confirm. */
export function explainFullAdmin(options) {
  const locale = readLocaleOption(options);
  const answer = answerContextualHelp(
    { helpId: FULL_ADMIN_HELP_ID, locale },
    options && options.registry !== undefined ? { registry: options.registry } : undefined,
  );
  return deepFreeze({
    ...answer,
    boundaries: fullAdminBoundariesForLocale(answer.locale ?? locale),
    neverGrantableActions: FULL_ADMIN_NEVER_GRANTABLE_ACTIONS,
  });
}

const CONTENT_DEFINITIONS = {
  'permission-mode': {
    articleId: 'full-admin-access',
    slug: 'full-admin-access',
    anchor: 'what',
    locales: {
      en: {
        title: 'Permission mode',
        plainAnswer: 'Permission mode sets the widest actions an agent may take without asking. Manual permits reading, planning and proposals; Auto allows policy-bounded actions.',
        sections: {
          what: 'Permission mode sets the widest actions an agent may take without asking: Manual permits reading, planning and proposals; Auto allows policy-bounded actions.',
          when: 'Review it before raising or lowering a default, before starting an active run, and whenever a prompt or Workspace shows a different effective mode.',
          how: 'Open Settings → Permissions. Choose Manual or Auto for the current scope. A narrower Workspace or pairing setting can only reduce the effective mode.',
          prerequisites: 'You must be signed in to the account and be a member of the workspace. Changing the default needs an owner-level setting. Full Admin is a separate explicit grant, never a stored default.',
          scope: 'Applies to future actions in the selected workspace and to child scopes that do not already narrow it. It does not rewrite history or widen another account.',
          dataDestination: 'No data leaves the device by changing this setting. A future prompt may use the selected model or provider destination explained by the prompt own help.',
          cost: 'Changing the mode is free. Auto may allow actions that use paid models or tools only within the budget and spending rules already in force.',
          effect: 'Raising the mode can allow file edits, tool runs or network use without a prompt; lowering it removes that allowance for later steps.',
          success: 'The Permissions screen shows the new default and the effective mode for the current workspace.',
          undo: 'Change the setting back to its previous value. Actions already taken are not reversed or deleted.',
          recovery: 'If the UI shows a locked or narrower effective mode, check the workspace and pairing override first, then reopen Settings → Permissions.',
          irreversibility: 'The setting change is reversible; side effects already executed under the old mode may not be reversible.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Choose Manual for example-workspace, then ask the agent to read a file. It can describe the file but cannot edit it under Manual.' },
        ],
      },
      ar: {
        title: 'وضع الأذونات',
        plainAnswer: 'يحدد وضع الأذونات أوسع الإجراءات التي يمكن للوكيل تنفيذها دون سؤال: الوضع اليدوي يسمح بالقراءة والتخطيط والمقترحات، والوضع التلقائي يسمح بإجراءات مقيّدة بالسياسة.',
        sections: {
          what: 'يحدد وضع الأذونات أوسع الإجراءات التي يمكن للوكيل تنفيذها دون سؤال: الوضع اليدوي يسمح بالقراءة والتخطيط وتقديم المقترحات، والوضع التلقائي يسمح بإجراءات مقيّدة بالسياسة.',
          when: 'راجعه قبل رفع أو خفض الوضع الافتراضي، وقبل تشغيل مهمة نشطة، وكلما أظهر الطلب أو مساحة العمل وضعًا فعليًا مختلفًا.',
          how: 'افتح الإعدادات ← الأذونات. اختر يدوي أو تلقائي للنطاق الحالي؛ إعداد مساحة العمل أو الاقتران الأضيق يمكنه فقط تقليل الوضع الفعلي.',
          prerequisites: 'يجب أن تكون مسجّلًا الدخول إلى الحساب وعضوًا في مساحة العمل. تغيير الافتراضي يحتاج إعدادًا على مستوى المالك. الوصول الكامل Admin منحة صريحة منفصلة، وليس وضعًا افتراضيًا محفوظًا.',
          scope: 'ينطبق على الإجراءات اللاحقة في مساحة العمل المختارة والنطاقات الفرعية التي لا تضيّقه أصلًا. لا يعيد كتابة التاريخ ولا يوسّع وصول حساب آخر.',
          dataDestination: 'لا تغادر البيانات الجهاز بتغيير هذا الإعداد. قد يستخدم طلب لاحق النموذج أو الوجهة المختارة الموضحة في مساعدة الطلب نفسه.',
          cost: 'التغيير نفسه مجاني. قد يسمح الوضع التلقائي بإجراءات تستخدم نماذج أو أدوات مدفوعة فقط ضمن قواعد الميزانية والإنفاق السارية.',
          effect: 'رفع الوضع قد يسمح بتحرير الملفات أو تشغيل الأدوات أو استخدام الشبكة دون سؤال؛ وخفضه يلغي ذلك للخطوات اللاحقة.',
          success: 'تعرض شاشة الأذونات الوضع الافتراضي الجديد والوضع الفعلي لمساحة العمل الحالية.',
          undo: 'أعِد الإعداد إلى قيمته السابقة. الإجراءات المنفّذة سابقًا لا تُلغى ولا تُحذف.',
          recovery: 'إذا أظهرت الواجهة وضعًا مقفلًا أو أضيق، فتحقق أولًا من تجاوز مساحة العمل أو الاقتران، ثم أعد فتح الإعدادات ← الأذونات.',
          irreversibility: 'تغيير الإعداد قابل للعكس؛ أما الآثار الجانبية التي نُفّذت تحت الوضع القديم فقد لا تكون قابلة للعكس.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'اختر الوضع اليدوي لـ example-workspace ثم اطلب من الوكيل قراءة ملف. يمكنه وصف الملف لكنه لا يستطيع تعديله في الوضع اليدوي.' },
        ],
      },
    },
  },

  'full-admin': {
    articleId: 'full-admin-access',
    slug: 'full-admin-access',
    anchor: 'boundaries',
    locales: {
      en: {
        title: 'Full Admin hard boundaries',
        plainAnswer: 'Full Admin is an explicit, time-bound grant for specific non-governance actions inside one workspace or project. It never crosses a boundary, never grants governance, and never bypasses approvals, spending rules or policy.',
        sections: {
          what: 'Full Admin Access is an explicit, time-bound grant for specific non-governance actions in one workspace or project. It is never a stored default or a new account role.',
          when: 'Use it only when an approved task needs an action your role lacks and you need temporary elevation in this scope. It is not for routine work.',
          how: 'Grant it from the owner policy boundary for the exact action list, workspace or project scope, and expiry. The next boundary check re-reads the grant before each action.',
          prerequisites: 'You must be the verified principal with active workspace membership and the right to issue grants. The action must be in the allowed non-governance set; governance actions can never be granted.',
          scope: 'Limited to the named account, workspace and optional project, to listed actions, and only between issued and expiry times. It is rechecked against your actual membership.',
          dataDestination: 'The grant stores policy metadata only. It does not change where prompts or files are sent.',
          cost: 'Granting is free. A grant does not raise budgets or allow purchases; spending rules still apply.',
          effect: 'It covers only the missing role capability for the listed actions. It never bypasses approval requirements, spending limits, egress or classification policy, emergency stop, or workspace isolation. It cannot grant account or workspace governance (members, workspace settings, billing, account settings, organization settings).',
          success: 'The action boundary records the grant as active, in-scope, unrevoked and unexpired for the exact operation.',
          undo: 'Revoke the grant; the next boundary check denies work that depended on it. Revocation does not undo completed actions.',
          recovery: 'After expiry, revocation, account switch, or a scope change, re-evaluate the task and request a new scoped grant if it is still allowed.',
          irreversibility: 'Revocation is immediate for later checks; side effects already executed stay unless separately reverted.',
        },
        examples: [
          { title: 'Synthetic example', body: 'A demo grant lists the edit action for example-workspace/project-example and expires after 30 minutes. It never lists manage_billing or manage_members.' },
        ],
      },
      ar: {
        title: 'حدود الوصول الكامل Admin',
        plainAnswer: 'الوصول الكامل Admin منحة صريحة محدودة الزمن لأفعال محددة غير إدارية داخل مساحة عمل أو مشروع واحد. لا يتجاوز أي حد، ولا يمنح الحوكمة، ولا يتخطى الموافقات أو قواعد الإنفاق أو السياسة.',
        sections: {
          what: 'الوصول الكامل Admin منحة صريحة محدودة الزمن لأفعال محددة غير إدارية داخل مساحة عمل أو مشروع واحد. ليست وضعًا افتراضيًا محفوظًا ولا دور حساب جديدًا.',
          when: 'استخدمه فقط عندما تحتاج مهمة معتمدة إلى فعل يفتقده دورك وتحتاج رفعًا مؤقتًا في هذا النطاق. وليس للعمل الروتيني.',
          how: 'امنحه من حدود سياسة المالك بقائمة الأفعال الدقيقة ونطاق مساحة العمل أو المشروع وتاريخ الانتهاء. يعيد فحص الحد التالي قراءة المنحة قبل كل فعل.',
          prerequisites: 'يجب أن تكون الأصل المتحقق منه وعضوًا نشطًا في مساحة العمل ولديك حق إصدار المنح. يجب أن يكون الفعل ضمن الأفعال غير الإدارية المسموح بها؛ أفعال الحوكمة لا تُمنح أبدًا.',
          scope: 'مقصورة على الحساب ومساحة العمل والمشروع الاختياري المذكورة، وعلى الأفعال المدرجة، وفقط بين وقت الإصدار والانتهاء. وتُعاد مراجعة عضويتك الفعلية.',
          dataDestination: 'تحفظ المنحة بيانات سياسة فقط. لا تغيّر إلى أين تُرسل الطلبات أو الملفات.',
          cost: 'المنح مجاني. لا ترفع المنحة الميزانيات ولا تسمح بالشراء؛ قواعد الإنفاق تبقى سارية.',
          effect: 'تغطي فقط القدرة الناقصة للدور في الأفعال المدرجة. لا تتخطى أبدًا متطلبات الموافقة أو حدود الإنفاق أو سياسة الخروج أو التصنيف أو الإيقاف الطارئ أو عزل مساحة العمل. ولا تمنح حوكمة الحساب أو مساحة العمل (الأعضاء، إعدادات مساحة العمل، الفوترة، إعدادات الحساب، إعدادات المؤسسة).',
          success: 'يسجل حد الفعل المنحة كأنها نشطة وضمن النطاق وغير ملغاة وغير منتهية للعملية الدقيقة.',
          undo: 'ألغِ المنحة؛ يرفض الحد التالي العمل الذي اعتمد عليها. الإلغاء لا يعكس الأفعال المكتملة.',
          recovery: 'بعد الانتهاء أو الإلغاء أو تبديل الحساب أو تغيير النطاق، أعد تقييم المهمة واطلب منحة جديدة محددة النطاق إن كان ذلك مسموحًا.',
          irreversibility: 'الإلغاء فوري للفحوص اللاحقة؛ الآثار الجانبية المنفّذة تبقى ما لم تُعكس منفصلة.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'منحة تجريبية تذكر الفعل edit لـ example-workspace/project-example وتنتهي خلال 30 دقيقة. ولا تذكر أبدًا manage_billing أو manage_members.' },
        ],
      },
    },
  },

  'model-destination': {
    articleId: 'models-privacy-budget',
    slug: 'models-privacy-budget',
    anchor: 'destination',
    locales: {
      en: {
        title: 'Model and data destination',
        plainAnswer: 'The model and destination decide which model answers and where the prompt and context are sent. A remote provider is an external destination.',
        sections: {
          what: 'The model and destination say which model will answer and where the prompt and context are sent. A remote provider is an external destination.',
          when: 'Check it before sending confidential content, before changing routing or the default model, and whenever a prompt shows a different model than expected.',
          how: 'Open the model picker or Settings → AI Models & Agents. Pick a discovered model or an allowed route; the prompt header shows the effective model before send.',
          prerequisites: 'An eligible model must be installed or connected and allowed by policy. External providers need network access and content-sharing permission.',
          scope: 'Applies to this prompt or the chosen default scope. It does not change past runs or approve actions.',
          dataDestination: 'Local models keep inference on this device; a remote provider receives the prompt and context needed for that request. The destination shown on the prompt is the one that applies.',
          cost: 'Local models may add no per-call charge but use your hardware; remote or paid models can incur a charge counted against your budget. The price shown before send applies.',
          effect: 'Changing the model changes answer quality, speed and destination. It does not grant new tool permissions or widen the workspace.',
          success: 'The prompt header and the run receipt show the chosen model and destination, and the request completes under that route.',
          undo: 'Select the previous model again before sending; a request already sent cannot be recalled from the provider.',
          recovery: 'If a model is unavailable or over budget, pick an allowed alternative. If routing falls back, the effective model may change and the reason is shown on the run.',
          irreversibility: 'Sending to an external destination can be irreversible: the provider may retain the request, and a later model change does not retract it.',
        },
        examples: [
          { title: 'Synthetic example', body: 'A local model in example-workspace keeps the demo prompt on this device; choosing a remote provider sends that prompt to the named provider.' },
        ],
      },
      ar: {
        title: 'النموذج ووجهة البيانات',
        plainAnswer: 'يحدد النموذج والوجهة أي نموذج سيجيب وأين تُرسل الطلبات والسياق. المزوّد البعيد وجهة خارجية.',
        sections: {
          what: 'يحدد النموذج والوجهة أي نموذج سيجيب وأين تُرسل الطلبات والسياق. المزوّد البعيد وجهة خارجية.',
          when: 'تحقق منه قبل إرسال محتوى حساس، وقبل تغيير التوجيه أو النموذج الافتراضي، وكلما أظهر الطلب نموذجًا غير المتوقع.',
          how: 'افتح منتقي النموذج أو الإعدادات ← النماذج والوكلاء. اختر نموذجًا مكتشفًا أو مسارًا مسموحًا؛ يعرض رأس الطلب النموذج الفعلي قبل الإرسال.',
          prerequisites: 'يجب تثبيت نموذج مؤهل أو ربطه وأن تسمح به السياسة. المزوّدون الخارجيون يحتاجون وصولًا للشبكة وإذن مشاركة المحتوى.',
          scope: 'ينطبق على هذا الطلب أو النطاق الافتراضي المختار. لا يغيّر التشغيلات السابقة ولا يوافق على إجراءات.',
          dataDestination: 'تحفظ النماذج المحلية الاستدلال على هذا الجهاز؛ المزوّد البعيد يتلقى الطلب والسياق اللازمين لتلك العملية. الوجهة الظاهرة على الطلب هي السارية.',
          cost: 'قد لا تضيف النماذج المحلية تكلفة لكل استدعاء لكنها تستخدم العتاد؛ النماذج البعيدة أو المدفوعة قد تكلّف وتُحتسب من ميزانيتك. السعر الظاهر قبل الإرسال هو الساري.',
          effect: 'تغيير النموذج يغيّر جودة الإجابة وسرعتها والوجهة. لا يمنح أذونات أدوات جديدة ولا يوسّع مساحة العمل.',
          success: 'يعرض رأس الطلب وإيصال التشغيل النموذج والوجهة المختارين، وتكتمل العملية عبر ذلك المسار.',
          undo: 'اختر النموذج السابق مرة أخرى قبل الإرسال؛ الطلب المُرسل لا يمكن سحبه من المزوّد.',
          recovery: 'إذا كان النموذج غير متاح أو فوق الميزانية، اختر بديلًا مسموحًا. وإذا حدث تراجع في التوجيه فقد يتغير النموذج الفعلي ويظهر السبب على التشغيل.',
          irreversibility: 'قد يكون الإرسال إلى وجهة خارجية غير قابل للعكس: قد يحتفظ المزوّد بالطلب، وتغيير النموذج لاحقًا لا يسحبه.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'نموذج محلي في example-workspace يبقي طلب العرض على هذا الجهاز؛ واختيار مزوّد بعيد يرسل ذلك الطلب إلى المزوّد المسمى.' },
        ],
      },
    },
  },

  'plugin-grant': {
    articleId: 'plugin-permissions-oauth',
    slug: 'plugin-permissions-oauth',
    anchor: 'permissions',
    locales: {
      en: {
        title: 'Plugin grants',
        plainAnswer: 'A plugin grant lets an installed plugin use specific permissions or connect to an external account. It is not blanket access to every workspace file or account.',
        sections: {
          what: 'A plugin grant lets an installed plugin use specific permissions or connect to an external account. It is not blanket access to every workspace file or account.',
          when: 'Review it before installing, enabling or connecting a plugin, when an update asks for new scopes, and before revoking.',
          how: 'Open Settings → Plugins. Read the scopes and the provider destination, then approve only what the task needs. An OAuth flow completes the external consent.',
          prerequisites: 'The plugin must be installed and its manifest verified or explicitly allowed. You must be able to grant the listed scopes; network access is required for a remote provider.',
          scope: 'The grant covers the listed scopes, the current account or workspace, and the connection it was issued for. It does not grant Full Admin or change other plugins.',
          dataDestination: 'The plugin and its provider receive the data needed for the scopes you approve; local plugins stay on this device. Read the provider named in the consent before approving.',
          cost: 'Enabling a plugin is free unless its provider charges separately; paid calls remain bound by budget rules and are shown to you when known.',
          effect: 'The plugin can act within the granted scopes, including reading content or calling its provider. It cannot exceed the workspace boundary or your own rights.',
          success: 'The plugin shows Connected with the exact scopes and account it was granted.',
          undo: 'Revoke the connection or scope. The plugin loses access on the next check; data already sent to its provider may remain there.',
          recovery: 'If a grant fails or is stale, disconnect and reconnect, then complete consent for the required scopes. Unverified plugins stay blocked unless you explicitly allow them.',
          irreversibility: 'Revocation stops future access but does not recall data already delivered to the plugin or provider.',
        },
        examples: [
          { title: 'Synthetic example', body: 'A demo plugin requests read-only access to example-workspace so it can summarize demo-file.txt. It never needs credentials in the prompt.' },
        ],
      },
      ar: {
        title: 'منح الإضافات',
        plainAnswer: 'تتيح منحة الإضافة لإضافة مثبتة استخدام أذونات محددة أو الاتصال بحساب خارجي. ليست وصولًا شاملًا لكل ملفات مساحة العمل أو الحساب.',
        sections: {
          what: 'تتيح منحة الإضافة لإضافة مثبتة استخدام أذونات محددة أو الاتصال بحساب خارجي. ليست وصولًا شاملًا لكل ملفات مساحة العمل أو الحساب.',
          when: 'راجعها قبل تثبيت إضافة أو تمكينها أو ربطها، وعندما يطلب تحديث نطاقات جديدة، وقبل الإلغاء.',
          how: 'افتح الإعدادات ← الإضافات. اقرأ النطاقات ووجهة المزوّد، ثم وافق على ما تحتاجه المهمة فقط. ويكمل تدفق OAuth موافقة المزوّد.',
          prerequisites: 'يجب أن تكون الإضافة مثبتة وبيانها موثوقًا أو مسموحًا به صراحة. يجب أن تقدر على منح النطاقات المذكورة؛ والمزوّد البعيد يحتاج وصولًا للشبكة.',
          scope: 'تغطي المنحة النطاقات المذكورة والحساب أو مساحة العمل الحالية والاتصال الصادر له. لا تمنح الوصول الكامل Admin ولا تغيّر إضافات أخرى.',
          dataDestination: 'تتلقى الإضافة ومزوّدها البيانات اللازمة للنطاقات التي توافق عليها؛ الإضافات المحلية تبقى على هذا الجهاز. اقرأ اسم المزوّد في الموافقة قبل الموافقة.',
          cost: 'تمكين الإضافة مجاني ما لم يتقاضَ مزوّدها رسمًا منفصلًا؛ تبقى الاستدعاءات المدفوعة مقيدة بقواعد الميزانية وتُعرض عليك عند معرفتها.',
          effect: 'تستطيع الإضافة العمل ضمن النطاقات الممنوحة، بما في ذلك قراءة المحتوى أو استدعاء مزوّدها. لا تتجاوز حدود مساحة العمل أو حقوقك.',
          success: 'تعرض الإضافة «متصل» مع النطاقات والحساب الممنوحين بالضبط.',
          undo: 'ألغِ الاتصال أو النطاق. تفقد الإضافة الوصول في الفحص التالي؛ وقد تبقى البيانات التي أُرسلت لمزوّدها عنده.',
          recovery: 'إذا فشلت المنحة أو قدمت، افصل وأعد الاتصال ثم أكمل الموافقة للنطاقات المطلوبة. تبقى الإضافات غير الموثوقة محجوبة ما لم تسمح بها صراحة.',
          irreversibility: 'الإلغاء يوقف الوصول مستقبلًا لكنه لا يسترجع بيانات سُلّمت للإضافة أو مزوّدها.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'إضافة تجريبية تطلب قراءة فقط لـ example-workspace لتلخيص demo-file.txt. ولا تحتاج أبدًا إلى بيانات اعتماد داخل الطلب.' },
        ],
      },
    },
  },

  'workspace-boundary': {
    articleId: 'workspace-create',
    slug: 'workspace-create',
    anchor: 'what',
    locales: {
      en: {
        title: 'Workspace boundary',
        plainAnswer: 'A workspace is the data and permission boundary for its projects, conversations, files, memory and plugin connections. Other workspaces and accounts are outside it.',
        sections: {
          what: 'A workspace is the data and permission boundary for its projects, conversations, files, memory and plugin connections. Other workspaces and accounts are outside it.',
          when: 'Check it when switching workspace, opening a project, sharing a provider connection, or before confirming any cross-scope action.',
          how: 'Use the Workspace picker to choose the exact workspace and project. An action runs against the selected workspace shown in the header; switch explicitly when needed.',
          prerequisites: 'You must be an active member with access to the target workspace and project, and the device must be allowed in that scope.',
          scope: 'Only the named account, workspace and project. An action never reads or writes another workspace, another account, or a project outside the selected scope.',
          dataDestination: 'Files and context stay within the selected workspace boundary. A remote model or plugin receives data only through its own explicitly approved destination.',
          cost: 'Switching workspace is free. Work started there is charged to that workspace budget and usage.',
          effect: 'Choosing a workspace scopes all following actions; a wrong choice can point work at the wrong project or expose the wrong boundary.',
          success: 'The header and breadcrumb show the chosen workspace and project, and the action receipt records the same ids.',
          undo: 'Switch back at any time. Actions already executed in the other workspace are not moved or undone.',
          recovery: 'If a workspace is missing or denied, confirm you are in the right account and still a member, then switch again. Cross-workspace access is refused, not retried.',
          irreversibility: 'A switch is reversible for future work; written changes already made in a workspace remain part of it.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Work on project-example inside example-workspace. Switching to another demo workspace hides this project and its memory from the selection.' },
        ],
      },
      ar: {
        title: 'حدود مساحة العمل',
        plainAnswer: 'مساحة العمل هي حد البيانات والأذونات لمشاريعها ومحادثاتها وملفاتها وذاكرتها واتصالات إضافاتها. مساحات العمل والحسابات الأخرى خارج هذا الحد.',
        sections: {
          what: 'مساحة العمل هي حد البيانات والأذونات لمشاريعها ومحادثاتها وملفاتها وذاكرتها واتصالات إضافاتها. مساحات العمل والحسابات الأخرى خارج هذا الحد.',
          when: 'تحقق منه عند تبديل مساحة العمل، أو فتح مشروع، أو مشاركة اتصال مزوّد، أو قبل تأكيد أي فعل عابر للنطاق.',
          how: 'استخدم منتقي مساحة العمل لاختيار مساحة العمل والمشروع بدقة. يُنفّذ الفعل على مساحة العمل المختارة الظاهرة في الرأس؛ بدّل صراحة عند الحاجة.',
          prerequisites: 'يجب أن تكون عضوًا نشطًا لديك صلاحية الوصول إلى مساحة العمل والمشروع المستهدفين، ويجب أن يكون الجهاز مسموحًا في ذلك النطاق.',
          scope: 'الحساب ومساحة العمل والمشروع المذكورة فقط. لا يقرأ الفعل ولا يكتب في مساحة عمل أخرى أو حساب آخر أو مشروع خارج النطاق المختار.',
          dataDestination: 'تبقى الملفات والسياق داخل حدود مساحة العمل المختارة. لا يتلقى النموذج البعيد أو الإضافة بيانات إلا عبر وجهته المعتمدة صراحة.',
          cost: 'تبديل مساحة العمل مجاني. يُحتسب العمل الذي يبدأ فيها على ميزانية تلك المساحة واستخدامها.',
          effect: 'اختيار مساحة العمل يحدّد نطاق كل الأفعال اللاحقة؛ والاختيار الخاطئ قد يوجّه العمل إلى المشروع الخطأ أو يعرض الحد الخطأ.',
          success: 'يعرض الرأس ومسار التنقل مساحة العمل والمشروع المختارين، ويسجل إيصال الفعل المعرفات نفسها.',
          undo: 'ارجع إلى السابقة في أي وقت. الأفعال المنفّذة في مساحة العمل الأخرى لا تُنقل ولا تُلغى.',
          recovery: 'إذا كانت مساحة العمل مفقودة أو مرفوضة، فتأكد من أنك في الحساب الصحيح وما زلت عضوًا، ثم بدّل مرة أخرى. يُرفض الوصول العابر لمساحات العمل ولا يُعاد تلقائيًا.',
          irreversibility: 'التبديل قابل للعكس للعمل المستقبلي؛ أما التغييرات المكتوبة في مساحة العمل فتبقى جزءًا منها.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'اعمل على project-example داخل example-workspace. التبديل إلى مساحة عمل تجريبية أخرى يخفي هذا المشروع وذاكرته عن الاختيار.' },
        ],
      },
    },
  },

  'queue-action': {
    articleId: 'queue-actions',
    slug: 'queue-actions',
    anchor: 'send-now',
    locales: {
      en: {
        title: 'Queue actions and consequences',
        plainAnswer: 'Queue actions decide what happens to a queued or running prompt: send now, pause, resume, retry, edit, reorder, cancel or delete. Send now never interrupts the active run.',
        sections: {
          what: 'Queue actions decide what happens to a queued or running prompt: send now, pause, resume, retry, edit, reorder, cancel or delete.',
          when: 'Use this help before confirming a queue action, especially while another run is active or before deleting queued text.',
          how: 'Use the control on the queue item. If Send now meets a busy lane, choose Run next or Parallel fork when available, or leave the item queued.',
          prerequisites: 'You need access to the workspace and the item. Send now requires a queued item; resume requires a paused item; parallel work needs an allowed concurrency slot.',
          scope: 'Affects only the chosen item and, for pause or resume of a goal, the selected goal scope. It does not change priorities, permissions or other accounts.',
          dataDestination: 'The action stays in the local queue and runtime. Work continues to the model and destination already recorded on the prompt.',
          cost: 'Queue actions add no separate charge. A run that starts earlier may consume its usual model or tool cost sooner and counts against the same budget.',
          effect: 'Send now asks the scheduler to claim the item next; it does not interrupt the active run. Pause holds new work; cancel stops the chosen run; delete removes the queued text.',
          success: 'The item shows the new state and a run receipt records the claim, pause or cancel. A lane-busy refusal leaves the item queued.',
          undo: 'Edit, reorder, pause or resume can be reversed while the item still exists. Cancel stops the run rather than restoring prior work; delete cannot be undone.',
          recovery: 'If the lane is busy or a claim fails, leave the item queued and retry, or choose Run next. If a run is stuck, pause then cancel or retry it after checking the progress message.',
          irreversibility: 'Send now and reorder are reversible; cancel stops remaining work and may leave partial effects; deleting queued text is irreversible.',
        },
        examples: [
          { title: 'Synthetic example', body: 'With one demo run active, Send now on another queued prompt asks for the next claim. The active run keeps running.' },
        ],
      },
      ar: {
        title: 'إجراءات الطابور وعواقبها',
        plainAnswer: 'تحدد إجراءات الطابور ما يحدث لطلب في الانتظار أو قيد التشغيل: إرسال الآن، إيقاف مؤقت، استئناف، إعادة محاولة، تحرير، إعادة ترتيب، إلغاء أو حذف. الإرسال الآن لا يقاطع التشغيل النشط.',
        sections: {
          what: 'تحدد إجراءات الطابور ما يحدث لطلب في الانتظار أو قيد التشغيل: إرسال الآن، إيقاف مؤقت، استئناف، إعادة محاولة، تحرير، إعادة ترتيب، إلغاء أو حذف.',
          when: 'استخدم هذه المساعدة قبل تأكيد إجراء طابور، خصوصًا أثناء تشغيل نشط آخر أو قبل حذف نص في الانتظار.',
          how: 'استخدم عنصر التحكم على العنصر في الطابور. إذا صادف «أرسل الآن» مسارًا مشغولًا، فاختر «شغّل التالي» أو «تفرع متوازٍ» عند توفره، أو اترك العنصر في الانتظار.',
          prerequisites: 'تحتاج صلاحية الوصول إلى مساحة العمل والعنصر. يتطلب الإرسال الآن عنصرًا في الانتظار؛ والاستئناف يتطلب عنصرًا موقوفًا مؤقتًا؛ والعمل المتوازي يحتاج خانة تزامن مسموحة.',
          scope: 'يؤثر فقط على العنصر المختار، وعلى نطاق الهدف المختار عند إيقاف هدف مؤقتًا أو استئنافه. لا يغيّر الأولويات أو الأذونات أو الحسابات الأخرى.',
          dataDestination: 'يبقى الإجراء في الطابور والتشغيل المحليين. ويستمر العمل إلى النموذج والوجهة المسجلين مسبقًا على الطلب.',
          cost: 'لا تضيف إجراءات الطابور رسمًا منفصلًا. التشغيل الذي يبدأ مبكرًا قد يستهلك تكلفة النموذج أو الأدوات المعتادة أبكر ويُحتسب على الميزانية نفسها.',
          effect: 'يطلب «أرسل الآن» من المجدول حجز العنصر التالي؛ ولا يقاطع التشغيل النشط. الإيقاف المؤقت يمسك العمل الجديد؛ والإلغاء يوقف التشغيل المختار؛ والحذف يزيل النص من الانتظار.',
          success: 'يعرض العنصر حالته الجديدة ويسجل إيصال التشغيل الحجز أو الإيقاف أو الإلغاء. ورفض ازدحام المسار يترك العنصر في الانتظار.',
          undo: 'يمكن عكس التحرير أو إعادة الترتيب أو الإيقاف أو الاستئناف ما دام العنصر موجودًا. الإلغاء يوقف التشغيل بدل استعادة العمل السابق؛ والحذف لا يمكن التراجع عنه.',
          recovery: 'إذا كان المسار مشغولًا أو فشل الحجز، فاترك العنصر في الانتظار وأعد المحاولة، أو اختر «شغّل التالي». وإذا علق تشغيل، فأوقفه مؤقتًا ثم ألغِه أو أعد محاولته بعد قراءة رسالة التقدم.',
          irreversibility: 'الإرسال الآن وإعادة الترتيب قابلان للعكس؛ والإلغاء يوقف العمل المتبقي وقد يترك آثارًا جزئية؛ وحذف النص المنتظر غير قابل للتراجع.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'مع وجود تشغيل تجريبي نشط، فإن «أرسل الآن» على طلب آخر في الانتظار يطلب الحجز التالي. ويستمر التشغيل النشط.' },
        ],
      },
    },
  },

  'remote-access': {
    articleId: 'remote-device-loss',
    slug: 'remote-device-loss',
    anchor: 'pairing',
    locales: {
      en: {
        title: 'Remote access',
        plainAnswer: 'Remote access lets a paired phone or device view progress and, only with its granted scopes, submit prompts, approve scoped requests or request an emergency stop. Full Admin is never grantable remotely.',
        sections: {
          what: 'Remote access lets a paired phone or device view progress and, only with its granted scopes, submit prompts, approve scoped requests or request an emergency stop.',
          when: 'Review before creating a pairing code, changing scopes, approving a remote command, or when a device is lost.',
          how: 'Open Settings → Remote Control & Devices, create a short-lived pairing code, confirm the device fingerprint on the desktop, and choose only the scopes needed.',
          prerequisites: 'You must be signed in as the owner on the desktop and able to confirm the pairing. Full Admin is never grantable to a remote device.',
          scope: 'A credential is bound to one account, device and the selected workspace scope, with an expiry and explicit scopes. It never inherits Full Admin or another account data.',
          dataDestination: 'Mobile commands travel through the configured relay to this desktop, and results follow the same redacted view. The relay may see relayed metadata; device and provider keys are separately protected.',
          cost: 'Pairing is free. Prompts submitted from a device use the same model, budget and paid permissions as any other prompt.',
          effect: 'A command is queued and shown as pending until the host confirms it. Revocation applies immediately to open connections.',
          success: 'The device shows accepted and the host returns an execution receipt; a pending emergency stop is not success until the host confirms it.',
          undo: 'Revoke the credential at any time; this cuts off future commands. Commands already executed cannot be undone by revocation.',
          recovery: 'If you lose a device, revoke its credential and any other active pairings, then create a new pairing code. A missing receipt means not confirmed.',
          irreversibility: 'Losing a device does not transfer access by itself; old credentials stay valid until you revoke them. Actions already executed are not rolled back.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Pair a demo phone with the view and submit_prompts scopes only. Revoke it from the desktop and its next command is refused.' },
        ],
      },
      ar: {
        title: 'الوصول عن بُعد',
        plainAnswer: 'يتيح الوصول عن بُعد لهاتف أو جهاز مقترن عرض التقدم، وفقط ضمن نطاقاته الممنوحة إرسال الطلبات أو الموافقة على طلبات محددة أو طلب إيقاف طارئ. لا يُمنح الوصول الكامل Admin عن بُعد أبدًا.',
        sections: {
          what: 'يتيح الوصول عن بُعد لهاتف أو جهاز مقترن عرض التقدم، وفقط ضمن نطاقاته الممنوحة إرسال الطلبات أو الموافقة على طلبات محددة أو طلب إيقاف طارئ.',
          when: 'راجعه قبل إنشاء رمز اقتران، أو تغيير النطاقات، أو الموافقة على أمر بعيد، أو عند فقدان جهاز.',
          how: 'افتح الإعدادات ← التحكم عن بُعد والأجهزة، وأنشئ رمز اقتران قصير العمر، وأكّد بصمة الجهاز على سطح المكتب، واختر النطاقات اللازمة فقط.',
          prerequisites: 'يجب أن تكون مسجّلًا الدخول كمالك على سطح المكتب وأن تقدر على تأكيد الاقتران. لا يُمنح الوصول الكامل Admin لجهاز بعيد أبدًا.',
          scope: 'ترتبط بيانات الاعتماد بحساب واحد وجهاز واحد ونطاق مساحة العمل المختار، مع انتهاء ونطاقات صريحة. ولا ترث أبدًا الوصول الكامل Admin أو بيانات حساب آخر.',
          dataDestination: 'تنتقل أوامر الجوال عبر المرحّل المُعد إلى سطح المكتب هذا، وتتبع النتائج عرضًا محجوبًا بالمثل. قد يرى المرحّل بيانات وصفية منقولة؛ وتُحمى مفاتيح الجهاز والمزوّد بشكل منفصل.',
          cost: 'الاقتران مجاني. الطلبات المرسلة من جهاز تستخدم النموذج والميزانية وأذونات الدفع نفسها كأي طلب آخر.',
          effect: 'يُدرج الأمر في الطابور ويُعرض معلقًا حتى يؤكده المضيف. ويُطبّق الإلغاء فورًا على الاتصالات المفتوحة.',
          success: 'يعرض الجهاز «مقبول» ويُعيد المضيف إيصال تنفيذ؛ والإيقاف الطارئ المعلّق ليس نجاحًا حتى يؤكده المضيف.',
          undo: 'ألغِ بيانات الاعتماد في أي وقت؛ وهذا يقطع الأوامر المستقبلية. ولا يمكن إلغاء الأوامر المنفّذة بالإلغاء.',
          recovery: 'إذا فقدت جهازًا، فألغِ بيانات اعتماده وأي اقترانات نشطة أخرى، ثم أنشئ رمز اقتران جديدًا. وغياب الإيصال يعني عدم التأكيد.',
          irreversibility: 'فقدان الجهاز لا ينقل الوصول تلقائيًا؛ تبقى بيانات الاعتماد القديمة صالحة حتى تلغيها. والأفعال المنفّذة لا تُعكس.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'اقترن هاتف تجريبي بنطاقي view وsubmit_prompts فقط. ألغِه من سطح المكتب فيُرفض أمره التالي.' },
        ],
      },
    },
  },

  'destructive-recovery': {
    articleId: 'backup-restore',
    slug: 'backup-restore',
    anchor: 'restore',
    locales: {
      en: {
        title: 'Destructive actions and recovery',
        plainAnswer: 'A destructive action deletes or overwrites data, and its recovery depends on what was preserved. Read the effect, undo and recovery lines before confirming.',
        sections: {
          what: 'A destructive action deletes or overwrites data, and its recovery depends on what was preserved. Recovery uses a backup, an undo control, or a rerun, and does not always exist.',
          when: 'Read the effect, undo and recovery lines before confirming a delete, restore, overwrite, cancel or reset.',
          how: 'Check exactly which item or scope will change, create a backup when available, then use the confirmation. Do not confirm if the scope is unclear.',
          prerequisites: 'You need the right to change that scope. A restore also needs a readable, compatible backup in a compatible profile; you may need to close active runs first.',
          scope: 'Only the named item, workspace or backup. The confirmation never widens to other projects or accounts.',
          dataDestination: 'Most destructive actions stay local. A restore reads the chosen backup file or provider location; a cloud copy, if any, is governed by its own connection.',
          cost: 'Deleting or restoring is usually free; any export, storage or re-index cost is shown before confirming when known.',
          effect: 'The item or data is removed or replaced, and activity that depends on it may stop.',
          success: 'The action reports completion and the item is gone or the restored state is shown. A failure means the old state remains, or the receipt says what is incomplete.',
          undo: 'Prefer an explicit undo control if offered. Otherwise restore from a backup taken before the change. Deleting a queued prompt or an unrecoverable run cannot be undone.',
          recovery: 'If the result is wrong, stop further work, take a fresh copy of the current state if possible, then restore the prior backup. Verify the restored items before resuming.',
          irreversibility: 'Deletion and overwrite are usually irreversible without a backup. A restore replaces newer data with older data, so changes made after the backup are lost.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Before restoring example-backup.zip over example-workspace, save a fresh copy. The restore brings back the backup snapshot and drops newer changes.' },
        ],
      },
      ar: {
        title: 'الإجراءات المدمّرة والتعافي',
        plainAnswer: 'الإجراء المدمّر يحذف البيانات أو يستبدلها، ويتوقف تعافيه على ما تم حفظه. اقرأ سطور الأثر والتراجع والتعافي قبل التأكيد.',
        sections: {
          what: 'الإجراء المدمّر يحذف البيانات أو يستبدلها، ويتوقف تعافيه على ما تم حفظه. يستخدم التعافي نسخة احتياطية أو أداة تراجع أو إعادة تشغيل، ولا يتوفر دائمًا.',
          when: 'اقرأ سطور الأثر والتراجع والتعافي قبل تأكيد حذف أو استعادة أو استبدال أو إلغاء أو إعادة تعيين.',
          how: 'تحقق بدقة من العنصر أو النطاق الذي سيتغير، وأنشئ نسخة احتياطية عند توفر ذلك، ثم استخدم التأكيد. لا تؤكد إذا كان النطاق غير واضح.',
          prerequisites: 'تحتاج صلاحية تغيير ذلك النطاق. وتحتاج الاستعادة أيضًا إلى نسخة احتياطية مقروءة ومتوافقة في ملف شخصي متوافق؛ وقد تحتاج إلى إغلاق التشغيلات النشطة أولًا.',
          scope: 'العنصر أو مساحة العمل أو النسخة الاحتياطية المذكورة فقط. لا يتوسع التأكيد إلى مشاريع أو حسابات أخرى.',
          dataDestination: 'معظم الإجراءات المدمّرة تبقى محلية. تقرأ الاستعادة ملف النسخة الاحتياطية المختار أو موقع المزوّد؛ وأي نسخة سحابية يخضع اتصالها الخاص.',
          cost: 'الحذف أو الاستعادة مجانيان عادة؛ وأي تكلفة تصدير أو تخزين أو فهرسة تُعرض قبل التأكيد عند معرفتها.',
          effect: 'يُزال العنصر أو تُستبدل البيانات، وقد يتوقف النشاط الذي يعتمد عليها.',
          success: 'يُبلّغ الإجراء عن الإكمال ويختفي العنصر أو تظهر الحالة المستعادة. والفشل يعني بقاء الحالة القديمة، أو أن الإيصال يوضح ما هو غير مكتمل.',
          undo: 'فضّل أداة التراجع الصريحة إن وُجدت. وإلا فاستعد من نسخة احتياطية أُخذت قبل التغيير. حذف طلب في الانتظار أو تشغيل غير قابل للاستعادة لا يمكن التراجع عنه.',
          recovery: 'إذا كانت النتيجة خاطئة، فأوقف العمل الإضافي، وخذ نسخة جديدة من الحالة الحالية إن أمكن، ثم استعد النسخة السابقة. وتحقق من العناصر المستعادة قبل المتابعة.',
          irreversibility: 'الحذف والاستبدال غير قابلين للعكس عادة دون نسخة احتياطية. والاستعادة تستبدل البيانات الأحدث بالأقدم، فتُفقد التغييرات التي تمت بعد النسخة الاحتياطية.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'قبل استعادة example-backup.zip فوق example-workspace، احفظ نسخة جديدة. تُعيد الاستعادة لقطة النسخة الاحتياطية وتُسقط التغييرات الأحدث.' },
        ],
      },
    },
  },

  'steer': {
    "articleId": "steer-and-delivery-lifecycle",
    "slug": "steer-and-delivery-lifecycle",
    "anchor": "steer-vs-queue",
    "locales": {
      "en": {
        "title": "Steer a queued or waiting prompt",
        "plainAnswer": "Steer is a shipped owner-only action for a queued or waiting prompt. It records explicit guidance that is appended to that prompt and included in its next admitted claim; a running prompt cannot be steered mid-turn.",
        "sections": {
          "what": "Steer records explicit owner guidance on a queued or waiting prompt. The guidance is appended to the prompt text and stored in metadata; the next admitted claim receives it. It is not a mid-run injection.",
          "when": "Use Steer when a prompt is queued or waiting and you want to change its instruction before it runs. Open it from the prompt queue row.",
          "how": "Choose Steer on the queued or waiting row; read the confirmation dialog, type the guidance in the labelled textarea (Confirm stays disabled until you type), and confirm. If the prompt revision changed, a 409 revision conflict reloads the row: review the current revision and confirm again.",
          "prerequisites": "Instance-owner access and a queued or waiting prompt at the current expectedRevision that is not flagged for cancellation. A running or claimed prompt, a cancelled prompt or a tombstoned prompt is refused.",
          "scope": "Affects only that one prompt in its explicit project: its prompt_text, revision and steer metadata, with a prompt_revisions snapshot. It does not start, move, fork or reorder the prompt, and does not touch another prompt, goal or project.",
          "dataDestination": "Guidance becomes part of the prompt text sent to the model and destination already recorded for that prompt when its next claim runs. Nothing extra is sent elsewhere.",
          "cost": "Steer itself is free and starts no model call. The next claim runs with the usual model, tool and token cost of that prompt.",
          "effect": "On success the prompt revision increments and dispatchBlocked reports whether a blocker currently stops dispatch. Stop and other blockers remain in force; steering never clears Stop, changes status, lease, cancellation or scheduler state.",
          "success": "The API returns steered true, the new version, dispatchBlocked with blockedReasons, the durable guidance record and the prompt status. The row shows the updated revision and the next claim runs the steered instruction.",
          "undo": "Steer cannot be un-sent. To stop the changed work, Stop or cancel the prompt; earlier actions already taken are not reversed. A same commandId replay returns the same response without adding a revision.",
          "recovery": "If a 409 revision conflict appears, reload the row, read the current revision and confirm the guidance again. If the prompt is claimed or running, it cannot be steered mid-turn: Stop or cancel it and submit a new prompt. If Stop blocks dispatch, guidance is recorded but no claim is admitted until Stop clears.",
          "irreversibility": "The recorded guidance becomes durable prompt text and stays in the revision history; a follow-up edit can change the text but the earlier revision record remains."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "In example-workspace, a queued demo prompt at revision 1 is steered with \"Use the existing migration; do not create a new table\". Confirm; the revision becomes 2 and the next claim receives the guidance."
          }
        ]
      },
      "ar": {
        "title": "توجيه طلب في الطابور أو في الانتظار",
        "plainAnswer": "Steer إجراء متشحن للمالك فقط على طلب queued أو waiting. بيسجّل إرشادات صريحة تتضاف على نص الطلب وتدخل في أقرب claim مقبول ليه؛ والطلب اللي شغّال مينفعش يتوجّه وسط الدور.",
        "sections": {
          "what": "Steer بيسجّل إرشادات صريحة من المالك على طلب queued أو waiting. الإرشادات بتتضاف على نص الطلب وبتتخزن في الـ metadata؛ والـ claim الجاي المقبول بيستلمها. ده مش حقن وسط التشغيل.",
          "when": "استخدم Steer لما الطلب يكون queued أو waiting وعايز تغيّر تعليمته قبل ما يشتغل. افتحه من صف الطلب في الطابور.",
          "how": "اختار Steer على صف queued أو waiting؛ اقرأ حوار التأكيد، واكتب الإرشادات في الـ textarea المعنونة (الزرار Confirm يفضل معطّل لحد ما تكتب)، وأكّد. لو مراجعة الطلب اتغيّرت، تعارض 409 في المراجعة بيعمل reload للصف: راجع المراجعة الحالية وأكّد تاني.",
          "prerequisites": "وصول المالك للـ instance، وطلب queued أو waiting على expectedRevision الحالية ومش معلم للإلغاء. الطلب اللي running أو claimed، أو الملغي، أو الـ tombstoned بيترفض.",
          "scope": "بيأثر بس على الطلب ده في مشروعه الصريح: prompt_text ومراجعته وsteer metadata، مع snapshot في prompt_revisions. مش بيبدأ ولا بينقل ولا بيفرّع ولا يعيد ترتيب الطلب، ومش بيلمس طلب أو Goal أو مشروع تاني.",
          "dataDestination": "الإرشادات بتبقى جزء من نص الطلب اللي بيتبعت للموديل والوجهة المسجلين على الطلب ده لما الـ claim الجاي يشتغل. مفيش حاجة زيادة بتتبعت لمكان تاني.",
          "cost": "Steer نفسه مجاني وما بيبدأش نداء موديل. الـ claim الجاي بيشتغل بتكلفة الموديل والأدوات والتوكنز المعتادة للطلب ده.",
          "effect": "لو نجح، مراجعة الطلب بتزيد وdispatchBlocked بيقول هل فيه مانع بيوقف الإرسال حالياً. Stop والموانع التانية لسه سارية؛ التوجيه عمره ما يمسح Stop ولا يغيّر status أو lease أو الإلغاء أو حالة الـ scheduler.",
          "success": "الـ API بيرجّع steered true والنسخة الجديدة وdispatchBlocked مع blockedReasons وسجل الإرشادات الدائم وحالة الطلب. الصف بيورّي المراجعة المحدثة والـ claim الجاي بيشتغل بالتعليمة المتوجهة.",
          "undo": "Steer مش ممكن يتسحب بعد إرساله. لوقف الشغل المتغيّر، اعمل Stop أو cancel للطلب؛ الأفعال اللي اتعملت قبل كده مش بترجع. إعادة نفس commandId بترجّع نفس الرد من غير ما تضيف مراجعة.",
          "recovery": "لو ظهر تعارض 409 في المراجعة، اعمل reload للصف واقرأ المراجعة الحالية وأكّد الإرشادات تاني. لو الطلب claimed أو running، مينفعش يتوجّه وسط الدور: اعمل Stop أو cancel وابعت طلب جديد. لو Stop بيوقف الإرسال، الإرشادات بتتسجل لكن مفيش claim بيتقبل لحد ما Stop يتشال.",
          "irreversibility": "الإرشادات المسجلة بتبقى نص طلب دائم وتفضل في تاريخ المراجعات؛ تعديل بعدين ممكن يغيّر النص لكن سجل المراجعة الأقدم بيفضل."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "في example-workspace، طلب تجريبي في الطابور على المراجعة 1 بيتوجّه بـ «استخدم الـ migration الموجود؛ ما تعملش جدول جديد». أكّد؛ المراجعة تبقى 2 والـ claim الجاي يستلم الإرشادات."
          }
        ]
      }
    }
  },
  'steer-submission': {
    "articleId": "steer-and-delivery-lifecycle",
    "slug": "steer-and-delivery-lifecycle",
    "anchor": "submission",
    "locales": {
      "en": {
        "title": "Steer stage 1 — Submission",
        "plainAnswer": "Submission for Steer is the owner-only POST /api/v1/prompts/:id/steer request accepted for a queued or waiting prompt at the expected revision. It records guidance and returns the new revision; it does not claim or start the run.",
        "sections": {
          "what": "Submission here means the owner-only Steer request was accepted: the prompt exists in the explicit project, its status is queued or waiting, it is not claimed or running, not flagged for cancellation and its version equals expectedRevision. The service records the guidance and returns the new revision.",
          "when": "You see this stage right after confirming the Steer dialog and receiving steered true with a new version. It does not mean the prompt has been delivered.",
          "how": "Choose Steer on a queued or waiting row, type guidance in the labelled textarea and confirm. The server receives expectedRevision plus guidance and a commandId or Idempotency-Key. Replaying the same commandId and payload returns the same response with idempotent true.",
          "prerequisites": "Instance-owner access, the prompt in the explicit project, status queued or waiting, no lease, cancel_requested false, guidance non-empty up to 20000 characters and a positive integer expectedRevision.",
          "scope": "Only that prompt revision in its project. A submission never claims work, starts a worker, changes status or lease, or touches another prompt.",
          "dataDestination": "The accepted guidance is stored on the prompt and its metadata; when the next claim runs, it is part of the prompt text sent to the model already recorded for that prompt.",
          "cost": "The request itself is free and triggers no model call or tool use.",
          "effect": "The revision increments, a prompt_revisions snapshot keeps the pre-steer text, and metadata_json.steer.guidance records the guidance id, actor, from/to revision, commandId and timestamp.",
          "success": "The reply is steered true with version, expectedRevision, status, dispatchBlocked, blockedReasons and the guidance record; the row shows the new revision.",
          "undo": "A steer submission cannot be un-sent. A later steer adds another revision; Stop or cancel the prompt to stop its work. Earlier actions are not reversed.",
          "recovery": "A stale revision returns 409 revision-conflict with currentRevision: reload the row, review the changed prompt and confirm again. A running or claimed prompt is refused with 409 steer/claimed; a cancelled prompt with 409 steer/cancelled.",
          "irreversibility": "The accepted revision and its guidance stay durable in the prompt history; later edits add revisions rather than erasing the record."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "In example-workspace, a queued demo prompt at revision 1 is submitted for steer with guidance \"Use the existing migration\"; the reply returns steered true and version 2."
          }
        ]
      },
      "ar": {
        "title": "مرحلة Steer 1 — الإرسال",
        "plainAnswer": "الإرسال في Steer معناه إن طلب POST /api/v1/prompts/:id/steer للمالك بس اتقبل لطلب queued أو waiting على المراجعة المتوقعة. بيسجّل الإرشادات ويرجّع المراجعة الجديدة؛ وما بيحجزش ولا بيبدأ التشغيل.",
        "sections": {
          "what": "الإرسال هنا معناه إن طلب Steer الخاص بالمالك اتقبل: الطلب موجود في المشروع الصريح، وحالته queued أو waiting، مش claimed أو running، ومش معلم للإلغاء، ونسخته بتساوي expectedRevision. الخدمة بتسجّل الإرشادات وترجّع المراجعة الجديدة.",
          "when": "تشوف المرحلة دي بعد ما تأكّد حوار Steer ويجيلك steered true مع نسخة جديدة. ده مش معناه إن الطلب اتوصّل.",
          "how": "اختار Steer على صف queued أو waiting، واكتب الإرشادات في الـ textarea المعنونة، وأكّد. السيرفر بيستلم expectedRevision مع الإرشادات وcommandId أو Idempotency-Key. إعادة نفس commandId ونفس الـ payload بترجّع نفس الرد مع idempotent true.",
          "prerequisites": "وصول المالك للـ instance، والطلب في المشروع الصريح، وحالته queued أو waiting، ومن غير lease، وcancel_requested false، والإرشادات مش فاضية وفيها 20000 حرف كحد أقصى، وexpectedRevision عدد صحيح موجب.",
          "scope": "بس مراجعة الطلب ده في مشروعه. الإرسال عمره ما يحجز شغل ولا يبدأ worker ولا يغيّر status أو lease ولا يلمس طلب تاني.",
          "dataDestination": "الإرشادات المقبولة بتتخزن على الطلب وفي الـ metadata بتاعته؛ ولما الـ claim الجاي يشتغل تبقى جزء من نص الطلب اللي بيتبعت للموديل المسجل عليه.",
          "cost": "الطلب نفسه مجاني وما بيعملش نداء موديل ولا استخدام أدوات.",
          "effect": "المراجعة بتزيد، وsnapshot في prompt_revisions بيحتفظ بنص ما قبل التوجيه، وmetadata_json.steer.guidance بيسجّل معرف الإرشادات والفاعل والمراجعتين والـ commandId والتوقيت.",
          "success": "الرد steered true ومعاه version وexpectedRevision وstatus وdispatchBlocked وblockedReasons وسجل الإرشادات؛ والصف بيورّي المراجعة الجديدة.",
          "undo": "إرسال Steer مش ممكن يتسحب. توجيه تاني بيضيف مراجعة جديدة؛ واعمل Stop أو cancel للطلب عشان توقف شغله. الأفعال الأقدم مش بترجع.",
          "recovery": "المراجعة القديمة بترجّع 409 revision-conflict مع currentRevision: اعمل reload للصف وراجع الطلب المتغيّر وأكّد تاني. الطلب اللي running أو claimed بيترفض بـ 409 steer/claimed؛ والملغي بـ 409 steer/cancelled.",
          "irreversibility": "المراجعة المقبولة وإرشاداتها بتفضل دائمة في تاريخ الطلب؛ والتعديلات اللاحقة بتضيف مراجعات مش بتمسح السجل."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "في example-workspace، طلب تجريبي queued على المراجعة 1 بيتبعت له Steer بالإرشادات «استخدم الـ migration الموجود»؛ الرد بيرجّع steered true والنسخة 2."
          }
        ]
      }
    }
  },
  'steer-delivery': {
    "articleId": "steer-and-delivery-lifecycle",
    "slug": "steer-and-delivery-lifecycle",
    "anchor": "delivery",
    "locales": {
      "en": {
        "title": "Steer stage 2 — Delivery",
        "plainAnswer": "Delivery means the scheduler next admits the steered prompt: the claim receives the appended guidance. Delivery does not happen mid-run, and Stop or another blocker still holds dispatch until it clears.",
        "sections": {
          "what": "Steer guidance is stored durably on the queued or waiting prompt: appended to prompt_text in a marked block and in metadata_json.steer.guidance. Delivery is the next admitted claim reading that prompt text with the guidance.",
          "when": "This happens at the next claim after you steer, not during an active turn. While Stop is in force or dispatchBlocked reports a blocker, delivery waits for the blocker to clear.",
          "how": "No extra action after a successful steer. Confirm the returned dispatchBlocked and blockedReasons; clear the blocker (for example Stop) through its own control, then let the scheduler admit the prompt.",
          "prerequisites": "A successful steered revision and a scheduler lane and worker able to claim the prompt. Guidance can be recorded even while Stop blocks dispatch, but no claim is admitted until Stop clears.",
          "scope": "Only the steered prompt and its next claim. Steer never clears Stop, a legacy freeze, goal hold or any other dispatch blocker, and never changes status, lease, cancellation or scheduler state.",
          "dataDestination": "The guidance travels as part of this prompt text to the model and destination already recorded on it when the claim runs.",
          "cost": "Delivery adds no extra call beyond the claim that would run the prompt; its usual model and tool cost applies when that claim runs.",
          "effect": "The claimed run starts with prompt_text that includes the recorded guidance. dispatchBlocked and blockedReasons report whether a blocker currently prevents that claim.",
          "success": "The next claim is admitted and the run begins with the guidance present in its prompt text; the prompt keeps its id and its revision.",
          "undo": "Before the claim runs, a later steer can append newer guidance. Once claimed, the prompt is running and can no longer be steered: Stop or cancel it instead.",
          "recovery": "If delivery does not happen, check dispatchBlocked and blockedReasons, clear the blocking control explicitly, and confirm the prompt is still queued or waiting. Do not assume Stop was cleared by steering.",
          "irreversibility": "The recorded guidance stays in prompt_text and the revision snapshot; once the claim runs, its effects follow the ordinary run and cannot be recalled."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "The demo scheduler claims the steered prompt with its guidance in prompt_text and starts the run; dispatchBlocked is false only after Stop clears."
          }
        ]
      },
      "ar": {
        "title": "مرحلة Steer 2 — التسليم",
        "plainAnswer": "التوصيل معناه إن الـ scheduler يقبل الطلب المتوجّه في المرة الجاية: الـ claim بيستلم الإرشادات المتضافة. التوصيل مش بيحصل وسط التشغيل، وStop أو أي مانع تاني لسه بيوقف الإرسال لحد ما يتشال.",
        "sections": {
          "what": "إرشادات Steer بتتخزن بشكل دائم على الطلب queued أو waiting: بتتضاف على prompt_text في بلوك معلّم وفي metadata_json.steer.guidance. والتوصيل هو الـ claim المقبول الجاي لما يقرأ نص الطلب ده ومعاه الإرشادات.",
          "when": "ده بيحصل عند الـ claim اللي بعد التوجيه، مش أثناء دور شغّال. طول ما Stop ساري أو dispatchBlocked بيقول فيه مانع، التوصيل بيستنى المانع يتشال.",
          "how": "مفيش إجراء زيادة بعد Steer ناجح. اتأكد من dispatchBlocked وblockedReasons اللي رجعوا؛ شيل المانع (مثلاً Stop) من عنصر التحكم بتاعه، وبعدين سيب الـ scheduler يقبل الطلب.",
          "prerequisites": "مراجعة متوجّهة ناجحة ومسار scheduler وعامل قادرين يحجزوا الطلب. الإرشادات ممكن تتسجل حتى لو Stop بيوقف الإرسال، لكن مفيش claim بيتقبل لحد ما Stop يتشال.",
          "scope": "بس الطلب المتوجّه والـ claim الجاي بتاعه. Steer عمره ما يمسح Stop أو تجميد قديم أو hold لـ Goal أو أي مانع إرسال تاني، وعمره ما يغيّر status أو lease أو الإلغاء أو حالة الـ scheduler.",
          "dataDestination": "الإرشادات بتمشي كجزء من نص الطلب ده للموديل والوجهة المسجلين عليه لما الـ claim يشتغل.",
          "cost": "التوصيل ما بيضيفش نداء زيادة عن الـ claim اللي كان هيشغّل الطلب؛ وتكلفة الموديل والأدوات المعتادة بتتطبق لما الـ claim ده يشتغل.",
          "effect": "التشغيل المحجوز يبدأ بـ prompt_text فيه الإرشادات المسجلة. وdispatchBlocked وblockedReasons بيقولوا هل فيه مانع دلوقتي بيمنع الـ claim ده.",
          "success": "الـ claim الجاي بيتقبل والتشغيل يبدأ والإرشادات موجودة في نص الطلب؛ والطلب بيحتفظ بالـ id والمراجعة بتاعته.",
          "undo": "قبل ما الـ claim يشتغل، توجيه تاني ممكن يضيف إرشادات أحدث. بعد ما يتجاب، الطلب يبقى running ومينفعش يتوجّه تاني: اعمل Stop أو cancel بدلاً منه.",
          "recovery": "لو التوصيل مش بيحصل، شوف dispatchBlocked وblockedReasons، وشيل عنصر التحكم المانع صراحة، وتأكد إن الطلب لسه queued أو waiting. ما تفترضش إن Steer شال Stop.",
          "irreversibility": "الإرشادات المسجلة بتفضل في prompt_text وفي snapshot المراجعة؛ وبعد ما الـ claim يشتغل، النتائج بتتبع التشغيل العادي ومش ممكن تسحب."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "الـ scheduler التجريبي يحجز الطلب المتوجّه والإرشادات في prompt_text ويبدأ التشغيل؛ وdispatchBlocked يبقى false بس بعد ما Stop يتشال."
          }
        ]
      }
    }
  },
  'steer-incorporation': {
    "articleId": "steer-and-delivery-lifecycle",
    "slug": "steer-and-delivery-lifecycle",
    "anchor": "incorporation",
    "locales": {
      "en": {
        "title": "Steer stage 3 — Incorporation",
        "plainAnswer": "Incorporation means the claimed run actually consumed the steered guidance and is acting on it. Delivery is not incorporation; a running turn is never injected mid-flight.",
        "sections": {
          "what": "Incorporation is the claimed run following the recorded guidance. For Steer this happens through the prompt text at the next claim, not by injecting into an active turn.",
          "when": "Check it after the next claim starts and the agent responds. A follow-up prompt added during a run is separate queued work and is not incorporated into that turn.",
          "how": "Read the run output and compare its diff and checks with the guidance. If it does not follow, Stop and rerun or send a new prompt; a later follow-up is a new prompt.",
          "prerequisites": "The prompt was steered successfully, its next claim was admitted, and the run has taken at least one step that uses the prompt text.",
          "scope": "Only the steered prompt’s next claim and its own conversation. It does not edit another prompt or conversation or widen tools or permissions.",
          "dataDestination": "Same destination as the prompt’s claim; nothing new is sent onward because the guidance is part of the prompt text.",
          "cost": "The claimed run uses its usual model and tool budget; incorporation adds no separate cost.",
          "effect": "The agent acts on the steered instruction. Delivery of the text does not guarantee model compliance; verify in the output.",
          "success": "The run output and next diff show the requested direction from the guidance; the turn is acting on the steered instruction.",
          "undo": "You cannot un-consume an incorporated instruction. Stop a still-running turn or send a corrective prompt; already executed actions are not reversed.",
          "recovery": "If the output ignored the guidance, treat it as model behaviour, not lost delivery: check the prompt text, then Stop or rerun with a clearer instruction.",
          "irreversibility": "Actions the agent already took under the guidance remain until separately reversed; a later correction is a new instruction."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "The steered demo prompt is claimed and its agent uses the recorded guidance in its next step; the diff shows the requested direction."
          }
        ]
      },
      "ar": {
        "title": "مرحلة Steer 3 — الدمج",
        "plainAnswer": "التطبيق معناه إن التشغيل المحجوز فعلاً استهلك إرشادات Steer وبيتصرف على أساسها. التوصيل مش تطبيق؛ والدور الشغّال عمره ما يتفحن فيه وسط التشغيل.",
        "sections": {
          "what": "التطبيق هو إن التشغيل المحجوز يمشي على الإرشادات المسجلة. مع Steer ده بيحصل من خلال نص الطلب في الـ claim الجاي، مش بحقن في دور نشط.",
          "when": "اتأكد منه بعد ما الـ claim الجاي يبدأ والوكيل يرد. طلب المتابعة اللي بيتضاف أثناء تشغيل هو شغل منفصل في الطابور ومش بيتدمج في الدور ده.",
          "how": "اقرأ مخرجات التشغيل وقارن الـ diff والفحوصات بالإرشادات. لو مش بتمشي عليها، اعمل Stop وأعد التشغيل أو ابعت طلب جديد؛ والمتابعة اللاحقة طلب جديد.",
          "prerequisites": "الطلب اتوجّه بنجاح، والـ claim الجاي بتاعه اتقبل، والتشغيل أخد خطوة واحدة على الأقل بتستخدم نص الطلب.",
          "scope": "بس الـ claim الجاي للطلب المتوجّه ومحادثته. مش بيعدّل طلب أو محادثة تانية ومش بيوسّع الأدوات أو الأذونات.",
          "dataDestination": "نفس وجهة الـ claim بتاع الطلب؛ مفيش حاجة جديدة بتتبعت لأن الإرشادات جزء من نص الطلب.",
          "cost": "التشغيل المحجوز بيستخدم ميزانية الموديل والأدوات المعتادة؛ والتطبيق ما بيضيفش تكلفة منفصلة.",
          "effect": "الوكيل بيتصرف على التعليمة المتوجّهة. توصيل النص مش ضامن التزام الموديل؛ اتأكد من المخرجات.",
          "success": "مخرجات التشغيل والـ diff الجاي بيورّوا الاتجاه المطلوب من الإرشادات؛ والدور بيتصرف على التعليمة المتوجّهة.",
          "undo": "مش ممكن تلغي استهلاك تعليمة اتطبقت. اعمل Stop لدور لسه شغّال أو ابعت طلب تصحيح؛ الأفعال اللي اتنفذت قبل كده مش بترجع.",
          "recovery": "لو المخرجات تجاهلت الإرشادات، اعتبرها سلوك موديل مش توصيل ضايع: شوف نص الطلب، وبعدين اعمل Stop أو أعد التشغيل بتعليمة أوضح.",
          "irreversibility": "الأفعال اللي الوكيل عملها تحت الإرشادات بتفضل لحد ما تتراجع بشكل منفصل؛ والتصحيح اللاحق تعليمة جديدة."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "الطلب التجريبي المتوجّه بيتجاب والوكيل بتاعه يستخدم الإرشادات المسجلة في خطوته الجاية؛ والـ diff يورّي الاتجاه المطلوب."
          }
        ]
      }
    }
  },
  'steer-completion': {
    "articleId": "steer-and-delivery-lifecycle",
    "slug": "steer-and-delivery-lifecycle",
    "anchor": "completion",
    "locales": {
      "en": {
        "title": "Steer stage 4 — Completion",
        "plainAnswer": "Completion is the terminal run state after the worker returns. A steered prompt completes on the same prompt after its next claim ran with the guidance; submission, delivery and incorporation are not completion.",
        "sections": {
          "what": "Completion is a terminal run state after the worker returns for the steered prompt. A completed run may still have verified nothing; check the diff, tests or checkpoints and the evidence.",
          "when": "After the steered prompt’s next claim runs and its worker returns. Ask which stage a status describes before assuming the new instruction was incorporated.",
          "how": "Read the final output, the diff, tests or checkpoints and the run receipt. If the outcome is wrong, send a new prompt or rerun; steering again is not possible on a completed prompt.",
          "prerequisites": "A prompt that was steered before its claim and then ran to a terminal state. A completed or failed prompt cannot be steered.",
          "scope": "That prompt and its own run; completion does not make the guidance a global rule or apply it to other prompts.",
          "dataDestination": "The run used the prompt’s recorded model and destination; the evidence and output stay with the prompt record.",
          "cost": "No separate Steer cost; the run’s usual model and tool cost has already applied.",
          "effect": "The prompt reaches a terminal state after the steered claim. Completion does not by itself prove correctness or that verification occurred.",
          "success": "The completion receipt is present, the evidence is checked, and the outcome matches the steered guidance. Goals track verified progress separately from a prompt merely finishing.",
          "undo": "A completed steer cannot be recalled. Stop is no longer available; send a new prompt or apply an explicit reversal if one exists.",
          "recovery": "If the run ended without the wanted change, read the receipt and evidence, then rerun or send a new prompt with the correction. A 409 revision conflict before completion means the steer was not saved: reload and confirm again.",
          "irreversibility": "Completion is terminal for that run and its side effects may not be reversible; the recorded revisions and stepped guidance remain in history."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "The steered demo prompt returns a completion receipt after its next claim; the evidence is checked and the outcome is compared with the guidance."
          }
        ]
      },
      "ar": {
        "title": "مرحلة Steer 4 — الإكمال",
        "plainAnswer": "الإكمال حالة نهائية للتشغيل بعد ما العامل يرجع. الطلب المتوجّه بيكتمل على نفس الطلب بعد ما الـ claim الجاي اشتغل بالإرشادات؛ والإرسال والتسليم والتطبيق مش إكمال.",
        "sections": {
          "what": "الإكمال حالة نهائية للتشغيل بعد ما العامل يرجع للطلب المتوجّه. التشغيل المكتمل ممكن يكون فشل في التحقق من أي حاجة؛ راجع الـ diff أو الاختبارات أو نقاط التحقق والأدلة.",
          "when": "بعد ما الـ claim الجاي للطلب المتوجّه يشتغل والعامل يرجع. اسأل أنهي مرحلة الحالة بتوصف قبل ما تفترض إن التعليمة الجديدة اتطبقت.",
          "how": "اقرأ المخرجات النهائية والـ diff والاختبارات أو نقاط التحقق وإيصال التشغيل. لو النتيجة غلط، ابعت طلب جديد أو أعد التشغيل؛ التوجيه التاني مش ممكن على طلب مكتمل.",
          "prerequisites": "طلب اتوجّه قبل الـ claim بتاعه وبعدين شغّل لحالة نهائية. الطلب المكتمل أو الفاشل مينفعش يتوجّه.",
          "scope": "الطلب ده وتشغيله؛ الإكمال مش بيخلّي الإرشادات قاعدة عامة ولا بيطبقها على طلبات تانية.",
          "dataDestination": "التشغيل استخدم الموديل والوجهة المسجلين على الطلب؛ والأدلة والمخرجات بتفضل مع سجل الطلب.",
          "cost": "مفيش تكلفة Steer منفصلة؛ تكلفة الموديل والأدوات المعتادة اتطبقت خلاص.",
          "effect": "الطلب يوصل لحالة نهائية بعد الـ claim المتوجّه. الإكمال لوحده مش بيثبت الصحة ولا إن التحقق حصل.",
          "success": "إيصال الإكمال موجود، والأدلة اتفحصت، والنتيجة بتطابق الإرشادات المتوجّهة. الأهداف بتتبع التقدّم المتحقق بشكل منفصل عن مجرد إن الطلب خلص.",
          "undo": "الـ steer المكتمل مش ممكن يتسحب. Stop مش متاح بعد كده؛ ابعت طلب جديد أو طبّق تراجع صريح لو موجود.",
          "recovery": "لو التشغيل خلص من غير التغيير المطلوب، اقرأ الإيصال والأدلة، وبعدين أعد التشغيل أو ابعت طلب جديد فيه التصحيح. تعارض 409 في المراجعة قبل الإكمال معناه إن التوجيه ما اتحفظش: اعمل reload وأكّد تاني.",
          "irreversibility": "الإكمال نهائي للتشغيل ده وآثاره مش ممكن ترجع؛ والمراجعات المسجلة والإرشادات تفضل في التاريخ."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "الطلب التجريبي المتوجّه بيرجّع إيصال إكمال بعد الـ claim الجاي؛ الأدلة بتتفحص والنتيجة بتتقارن بالإرشادات."
          }
        ]
      }
    }
  },
  'steer-disabled': {
    "articleId": "steer-and-delivery-lifecycle",
    "slug": "steer-and-delivery-lifecycle",
    "anchor": "steer-vs-queue",
    "locales": {
      "en": {
        "title": "Steer is unavailable for this prompt",
        "plainAnswer": "Steer is shipped, but only a queued or waiting prompt can be steered. Steer is disabled for this prompt right now because it is running or claimed, already finished, flagged for cancellation or deleted, or its row is stale. Stop or cancel a running prompt and submit a new prompt instead.",
        "sections": {
          "what": "The Steer action appears only on queued or waiting rows. A prompt that is running or claimed cannot be steered mid-turn; a prompt that is cancelled, completed, failed or tombstoned cannot be steered either.",
          "when": "You reach this state when Steer is absent or disabled for the selected prompt, including after it was claimed while you were reading.",
          "how": "Refresh the queue and use Steer on a queued or waiting prompt. For a running prompt use Stop or cancel, then submit a new prompt. Do not type steer into the composer; that is just a new prompt.",
          "prerequisites": "A queued or waiting prompt with no lease, not flagged for cancellation, not tombstoned and at the expectedRevision. No prerequisite enables Steer on a running turn.",
          "scope": "The state applies to that one prompt only. Steer does not support mid-run injection, does not clear Stop and does not change another prompt.",
          "dataDestination": "Nothing is sent while Steer is unavailable; your draft stays in the composer or local draft.",
          "cost": "Nothing is charged by an unavailable Steer control; no request is sent.",
          "effect": "No guidance is recorded. The prompt stays in its current state, and Stop or any dispatch blocker remains in force.",
          "success": "This is an explained disabled state, not a success. A success is the enabled Steer dialog confirmed on a queued or waiting prompt and showing a new revision.",
          "undo": "Nothing was submitted, so there is nothing to undo. For an earlier steer, use Stop or send a corrective prompt.",
          "recovery": "If the prompt is running, wait for it to finish or Stop/cancel it, then send a new prompt with the change. If the row is stale, reload it and, if still queued or waiting, confirm Steer again.",
          "irreversibility": "Opening or reading this help changes nothing; no steer, cancellation or other action is invoked."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo prompt is running with a lease, so its row has no Steer control. Stop it or wait for completion; the queued prompt below it can still be steered."
          }
        ]
      },
      "ar": {
        "title": "Steer مش متاح للطلب ده",
        "plainAnswer": "Steer متشحن، لكن الطلب اللي queued أو waiting بس هو اللي ممكن يتوجّه. Steer معطّل للطلب ده دلوقتي لأنه running أو claimed، أو خلص، أو معلم للإلغاء أو محذوف، أو الصف بتاعه قديم. اعمل Stop أو cancel للطلب الشغّال وابعت طلب جديد بدلاً منه.",
        "sections": {
          "what": "إجراء Steer بيظهر بس على الصفوف اللي queued أو waiting. الطلب اللي running أو claimed مينفعش يتوجّه وسط الدور؛ والطلب اللي cancelled أو مكتمل أو فاشل أو tombstoned مينفعش يتوجّه برضه.",
          "when": "توصل للحالة دي لما Steer يكون مش موجود أو معطّل للطلب المختار، بما فيه لو اتجاب وأنت بتقرأ.",
          "how": "اعمل refresh للطابور واستخدم Steer على طلب queued أو waiting. للطلب الشغّال استخدم Stop أو cancel، وبعدين ابعت طلب جديد. ما تكتبش steer في المحرر؛ دي مجرد طلب جديد.",
          "prerequisites": "طلب queued أو waiting من غير lease، ومش معلم للإلغاء، ومش tombstoned، وعلى expectedRevision. مفيش شرط بيمكّن Steer على دور شغّال.",
          "scope": "الحالة دي على الطلب ده بس. Steer مش بيدعم الحقن وسط التشغيل، ومش بيمسح Stop، ومش بيغيّر طلب تاني.",
          "dataDestination": "مفيش حاجة بتتبعت طول ما Steer غير متاح؛ مسودتك بتفضل في المحرر أو الـ draft المحلي.",
          "cost": "مفيش تكلفة من عنصر تحكم Steer وهو غير متاح؛ ومفيش طلب بيتبعت.",
          "effect": "مفيش إرشادات بتتسجل. الطلب بيفضل في حالته الحالية، وStop أو أي مانع إرسال بيفضل ساري.",
          "success": "ده شرح لحالة معطّلة مش نجاح. النجاح هو حوار Steer المفعّل اللي اتأكد على طلب queued أو waiting وورّي مراجعة جديدة.",
          "undo": "مفيش حاجة اتبعتت، فمفيش حاجة تتراجع. لتوجيه سابق، اعمل Stop أو ابعت طلب تصحيح.",
          "recovery": "لو الطلب شغّال، استنى يخلص أو اعمل Stop/cancel، وبعدين ابعت طلب جديد فيه التغيير. لو الصف قديم، اعمل reload له ولو لسه queued أو waiting أكّد Steer تاني.",
          "irreversibility": "فتح المساعدة دي أو قراءتها مش بيغيّر حاجة؛ مفيش steer ولا إلغاء ولا أي إجراء بيتنفذ."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "طلب تجريبي شغّال بlease، فالصف بتاعه مالوش Steer. وقّفه أو استنى يكمل؛ والطلب اللي تحته في الطابور لسه ممكن يتوجّه."
          }
        ]
      }
    }
  },
  'queue-overview': {
    articleId: 'queue-actions',
    slug: 'queue-actions',
    anchor: 'not-running',
    locales: {
      en: {
        title: 'Queue',
        plainAnswer: 'Queue shows prompts waiting to run and runs in progress for this workspace, in order. Use the item controls to send now, pause, resume, retry, edit, reorder, cancel or delete.',
        sections: {
          what: 'Queue shows prompts waiting to run and runs in progress for this workspace, in order.',
          when: 'Open Queue to see what will run next, pause or reorder work, or find why a prompt has not started.',
          how: 'Use the item controls to send now, pause, resume, retry, edit, reorder, cancel or delete. The header shows the current workspace scope.',
          prerequisites: 'You must be a member of this workspace. A queued item needs an eligible model and destination to start.',
          scope: 'Only this workspace queued and active prompts; other workspaces and accounts are not shown.',
          dataDestination: 'Queue state is local. Each prompt goes to the model and destination recorded on it when it runs.',
          cost: 'Viewing is free. Running prompts consumes model and tool budget as usual.',
          effect: 'Reading this does not change the queue; only explicit actions do.',
          success: 'Items show queued, running, paused, completed or failed with their last receipt.',
          undo: 'Queue actions are reversible where the item still exists; delete is not.',
          recovery: 'If work is not moving, check the item state and the progress message, then pause, resume or retry. A busy lane needs Run next or Parallel fork.',
          irreversibility: 'Viewing help changes nothing; cancelling or deleting can leave irreversible effects.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Open Queue in example-workspace to see two demo prompts waiting and one demo run active.' },
        ],
      },
      ar: {
        title: 'الطابور',
        plainAnswer: 'يعرض الطابور الطلبات المنتظرة للتشغيل والتشغيلات الجارية لمساحة العمل هذه بترتيبها. استخدم عناصر التحكم للإرسال الآن أو الإيقاف المؤقت أو الاستئناف أو إعادة المحاولة أو التحرير أو إعادة الترتيب أو الإلغاء أو الحذف.',
        sections: {
          what: 'يعرض الطابور الطلبات المنتظرة للتشغيل والتشغيلات الجارية لمساحة العمل هذه بترتيبها.',
          when: 'افتح الطابور لترى ما سيعمل تاليًا، أو توقف أو تعيد ترتيب العمل، أو تعرف سبب عدم بدء طلب.',
          how: 'استخدم عناصر تحكم العنصر للإرسال الآن أو الإيقاف المؤقت أو الاستئناف أو إعادة المحاولة أو التحرير أو إعادة الترتيب أو الإلغاء أو الحذف. ويعرض الرأس نطاق مساحة العمل الحالية.',
          prerequisites: 'يجب أن تكون عضوًا في مساحة العمل هذه. ويحتاج العنصر المنتظر نموذجًا ووجهة مؤهلين للبدء.',
          scope: 'طلبات الانتظار والنشطة لمساحة العمل هذه فقط؛ ولا تظهر مساحات العمل والحسابات الأخرى.',
          dataDestination: 'حالة الطابور محلية. ويذهب كل طلب إلى النموذج والوجهة المسجلين عليه عند تشغيله.',
          cost: 'العرض مجاني. وتشغيل الطلبات يستهلك ميزانية النموذج والأدوات كالمعتاد.',
          effect: 'قراءة هذه المساعدة لا تغيّر الطابور؛ الأفعال الصريحة وحدها تفعل ذلك.',
          success: 'تعرض العناصر في الانتظار أو قيد التشغيل أو موقوفة مؤقتًا أو مكتملة أو فاشلة مع آخر إيصال لها.',
          undo: 'إجراءات الطابور قابلة للعكس ما دام العنصر موجودًا؛ والحذف ليس كذلك.',
          recovery: 'إذا لم يتحرك العمل، فتحقق من حالة العنصر ورسالة التقدم، ثم أوقف مؤقتًا أو استأنف أو أعد المحاولة. المسار المشغول يحتاج «شغّل التالي» أو «تفرع متوازٍ».',
          irreversibility: 'عرض المساعدة لا يغيّر شيئًا؛ والإلغاء أو الحذف قد يتركان آثارًا غير قابلة للعكس.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'افتح الطابور في example-workspace لترى طلبين تجريبيين في الانتظار وتشغيلًا تجريبيًا واحدًا نشطًا.' },
        ],
      },
    },
  },

  'queue-send-now': {
    articleId: 'queue-actions',
    slug: 'queue-actions',
    anchor: 'send-now',
    locales: {
      en: {
        title: 'Send now',
        plainAnswer: 'Send now asks the scheduler to claim this queued item next instead of waiting behind other queued work. It never interrupts the active run.',
        sections: {
          what: 'Send now asks the scheduler to claim this queued item next instead of waiting behind other queued work.',
          when: 'Use it when a queued prompt is urgent. It will not interrupt the run that is already active.',
          how: 'Press Send now on the item. If the lane is busy, choose Run next or Parallel fork when allowed, or keep waiting.',
          prerequisites: 'The item must be queued in this workspace. Starting it also needs an eligible model and available capacity.',
          scope: 'This item only; it temporarily changes claim order and does not permanently change its priority.',
          dataDestination: 'The prompt still goes to the model and destination recorded on it; Send now does not change routing.',
          cost: 'Same cost as a normal run. Starting earlier may spend the budget sooner.',
          effect: 'The item is claimed before higher-priority queued items; the active run keeps going. A busy-lane refusal leaves it queued.',
          success: 'The item moves to running or to next, and the receipt records the claim; the temporary ordering bump is cleared after claim.',
          undo: 'Before it is claimed, reorder or pause it to restore waiting order. After it starts, cancel or pause the run instead.',
          recovery: 'If Send now fails with lane-busy, retry after the current run finishes or choose Run next. Nothing is lost.',
          irreversibility: 'Reversible before claim; once started, its side effects follow the normal run path.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Press Send now on the second demo prompt while a demo run is active. It is claimed next; the active run is not stopped.' },
        ],
      },
      ar: {
        title: 'أرسل الآن',
        plainAnswer: 'يطلب «أرسل الآن» من المجدول حجز هذا العنصر المنتظر تاليًا بدل انتظار الطلبات الأخرى. ولا يقاطع التشغيل النشط أبدًا.',
        sections: {
          what: 'يطلب «أرسل الآن» من المجدول حجز هذا العنصر المنتظر تاليًا بدل انتظار الطلبات الأخرى.',
          when: 'استخدمه عندما يكون طلب منتظر عاجلًا. ولن يقاطع التشغيل النشط بالفعل.',
          how: 'اضغط «أرسل الآن» على العنصر. وإذا كان المسار مشغولًا، فاختر «شغّل التالي» أو «تفرع متوازٍ» عند السماح، أو استمر في الانتظار.',
          prerequisites: 'يجب أن يكون العنصر في انتظار مساحة العمل هذه. وبدؤه يحتاج أيضًا نموذجًا مؤهلًا وسعة متوفرة.',
          scope: 'هذا العنصر فقط؛ يغيّر ترتيب الحجز مؤقتًا ولا يغيّر أولويته بشكل دائم.',
          dataDestination: 'ما زال الطلب يذهب إلى النموذج والوجهة المسجلين عليه؛ و«أرسل الآن» لا يغيّر التوجيه.',
          cost: 'التكلفة نفسها لتشغيل عادي. البدء أبكر قد يستهلك الميزانية أبكر.',
          effect: 'يُحجز العنصر قبل العناصر المنتظرة ذات الأولوية الأعلى؛ ويستمر التشغيل النشط. ورفض ازدحام المسار يتركه في الانتظار.',
          success: 'ينتقل العنصر إلى قيد التشغيل أو «التالي»، ويسجل الإيصال الحجز؛ ويُمسح الترتيب المؤقت بعد الحجز.',
          undo: 'قبل حجزه، أعد ترتيبه أو أوقفه مؤقتًا لاستعادة ترتيب الانتظار. وبعد بدئه، ألغِ التشغيل أو أوقفه مؤقتًا بدلًا من ذلك.',
          recovery: 'إذا فشل «أرسل الآن» بسبب ازدحام المسار، فأعد المحاولة بعد انتهاء التشغيل الحالي أو اختر «شغّل التالي». لا شيء يُفقد.',
          irreversibility: 'قابل للعكس قبل الحجز؛ وبعد البدء تتبع آثاره مسار التشغيل المعتاد.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'اضغط «أرسل الآن» على الطلب التجريبي الثاني أثناء تشغيل تجريبي نشط. يُحجز تاليًا؛ ولا يتوقف التشغيل النشط.' },
        ],
      },
    },
  },

  'queue-send-now-disabled': {
    articleId: 'queue-actions',
    slug: 'queue-actions',
    anchor: 'send-now',
    locales: {
      en: {
        title: 'Send now is disabled',
        plainAnswer: 'Send now is disabled for this item, so pressing it would do nothing. It is only available for a queued item whose lane can accept it.',
        sections: {
          what: 'Send now is disabled for this item, so pressing it would do nothing. It is only available for a queued item whose lane can accept it.',
          when: 'You see it disabled for a running, paused, completed or deleted item, or when the queue cannot claim new work.',
          how: 'Check the item state. Wait for the active run to finish or use pause and resume to put the item back in the queue.',
          prerequisites: 'A queued item, an eligible model and destination and an available claim path.',
          scope: 'This control only; it does not affect other items.',
          dataDestination: 'Nothing is sent while disabled.',
          cost: 'No charge is made while disabled.',
          effect: 'No claim or reordering happens.',
          success: 'The button becomes enabled once the item is queued and claimable.',
          undo: 'Nothing to undo.',
          recovery: 'If it stays disabled, refresh the queue and confirm the item is still queued and the run is active; start a new run if the old one ended.',
          irreversibility: 'No action occurs from a disabled control.',
        },
        examples: [
          { title: 'Synthetic example', body: 'For a completed demo prompt, Send now is disabled and pressing it would not submit anything.' },
        ],
      },
      ar: {
        title: '«أرسل الآن» معطّل',
        plainAnswer: 'خيار «أرسل الآن» معطّل لهذا العنصر، لذا فإن الضغط عليه لن يفعل شيئًا. وهو متاح فقط لعنصر منتظر يمكن لمساره استقباله.',
        sections: {
          what: 'خيار «أرسل الآن» معطّل لهذا العنصر، لذا فإن الضغط عليه لن يفعل شيئًا. وهو متاح فقط لعنصر منتظر يمكن لمساره استقباله.',
          when: 'تراه معطّلًا لعنصر قيد التشغيل أو موقوف مؤقتًا أو مكتمل أو محذوف، أو عندما يتعذر على الطابور حجز عمل جديد.',
          how: 'تحقق من حالة العنصر. انتظر انتهاء التشغيل النشط أو استخدم الإيقاف المؤقت والاستئناف لإعادة العنصر إلى الطابور.',
          prerequisites: 'عنصر في الانتظار ونموذج ووجهة مؤهلان ومسار حجز متاح.',
          scope: 'عنصر التحكم هذا فقط؛ ولا يؤثر على العناصر الأخرى.',
          dataDestination: 'لا يُرسل شيء أثناء التعطيل.',
          cost: 'لا يُحتسب رسم أثناء التعطيل.',
          effect: 'لا يحدث حجز ولا إعادة ترتيب.',
          success: 'يصبح الزر ممكّنًا عندما يكون العنصر في الانتظار وقابلًا للحجز.',
          undo: 'لا شيء للتراجع عنه.',
          recovery: 'إذا بقي معطّلًا، فحدّث الطابور وتأكد من أن العنصر ما زال في الانتظار وأن التشغيل نشط؛ وابدأ تشغيلًا جديدًا إذا انتهى القديم.',
          irreversibility: 'لا يحدث أي فعل من عنصر تحكم معطّل.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'لطلب تجريبي مكتمل، يكون «أرسل الآن» معطّلًا والضغط عليه لا يرسل شيئًا.' },
        ],
      },
    },
  },

  'queue-pause-resume': {
    articleId: 'goals-pause-resume-delete',
    slug: 'goals-pause-resume-delete',
    anchor: 'pause',
    locales: {
      en: {
        title: 'Pause and Resume',
        plainAnswer: 'Pause holds a queued item or stops a goal from starting more work; Resume lets queued work proceed again.',
        sections: {
          what: 'Pause holds a queued item or pauses a goal or run from starting more work; Resume lets queued work proceed again.',
          when: 'Use pause to stop new work while keeping the item; resume when you are ready for it to continue.',
          how: 'Press Pause on the item or goal; press Resume on the same control to continue.',
          prerequisites: 'A queued or active item in this workspace; resume needs the item to still exist and not be cancelled.',
          scope: 'The chosen item or goal only; a pause does not cancel work already running unless the control says so.',
          dataDestination: 'Local queue state only; nothing is sent to a provider while paused.',
          cost: 'Pausing stops new model steps; already completed steps remain charged.',
          effect: 'The item stops being claimed; resume makes it eligible again in its queue position.',
          success: 'The item shows paused, and after resume it is queued or running again.',
          undo: 'Resume reverses a pause. Resume cannot bring back a cancelled or deleted item.',
          recovery: 'If resume does not start the run, check the lane and model availability, then retry or Send now.',
          irreversibility: 'Pause and resume are reversible; work already executed is not undone.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Pause a demo queued prompt; it stays visible but is not claimed. Resume puts it back in its queue position.' },
        ],
      },
      ar: {
        title: 'الإيقاف المؤقت والاستئناف',
        plainAnswer: 'الإيقاف المؤقت يمسك عنصرًا في الانتظار أو يمنع هدفًا من بدء عمل إضافي؛ والاستئناف يتيح استمرار العمل من جديد.',
        sections: {
          what: 'الإيقاف المؤقت يمسك عنصرًا في الانتظار أو يوقف هدفًا أو تشغيلًا عن بدء عمل إضافي؛ والاستئناف يتيح استمرار العمل من جديد.',
          when: 'استخدم الإيقاف المؤقت لإيقاف العمل الجديد مع الإبقاء على العنصر؛ واستخدم الاستئناف عندما تصبح جاهزًا للمتابعة.',
          how: 'اضغط «إيقاف مؤقت» على العنصر أو الهدف؛ واضغط «استئناف» على عنصر التحكم نفسه للمتابعة.',
          prerequisites: 'عنصر في الانتظار أو نشط في مساحة العمل هذه؛ والاستئناف يحتاج أن يبقى العنصر موجودًا وغير ملغى.',
          scope: 'العنصر أو الهدف المختار فقط؛ والإيقاف المؤقت لا يلغي عملًا جاريًا بالفعل ما لم ينص عنصر التحكم على ذلك.',
          dataDestination: 'حالة الطابور المحلية فقط؛ ولا يُرسل شيء إلى مزوّد أثناء الإيقاف المؤقت.',
          cost: 'الإيقاف المؤقت يوقف خطوات النموذج الجديدة؛ والخطوات المكتملة تبقى محتسبة.',
          effect: 'يتوقف حجز العنصر؛ والاستئناف يجعله مؤهلًا مرة أخرى في موضعه بالطابور.',
          success: 'يعرض العنصر «موقوف مؤقتًا»، وبعد الاستئناف يكون في الانتظار أو قيد التشغيل مرة أخرى.',
          undo: 'الاستئناف يعكس الإيقاف المؤقت. ولا يمكن للاستئناف إعادة عنصر ملغى أو محذوف.',
          recovery: 'إذا لم يبدأ الاستئناف التشغيل، فتحقق من المسار وتوفر النموذج، ثم أعد المحاولة أو اختر «أرسل الآن».',
          irreversibility: 'الإيقاف المؤقت والاستئناف قابلان للعكس؛ والعمل المنفّذ سابقًا لا يُلغى.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'أوقف طلبًا تجريبيًا في الانتظار مؤقتًا؛ يبقى ظاهرًا لكن لا يُحجز. والاستئناف يعيده إلى موضعه في الطابور.' },
        ],
      },
    },
  },

  'queue-cancel': {
    articleId: 'home-and-chat',
    slug: 'home-and-chat',
    anchor: 'cancel',
    locales: {
      en: {
        title: 'Cancel a queue item or run',
        plainAnswer: 'Cancel stops the selected run or removes a queued item from waiting. It is not undo.',
        sections: {
          what: 'Cancel stops the selected run or removes a queued item from waiting. It is not undo.',
          when: 'Use it when the run is no longer wanted or is stuck. Read the effect before confirming.',
          how: 'Press Cancel on the item and confirm. The queue shows whether the stop was acknowledged.',
          prerequisites: 'The item must be queued, paused or running in this workspace.',
          scope: 'The chosen item or run only; other queued work is not affected.',
          dataDestination: 'Local control; no further model requests are sent after the stop is acknowledged.',
          cost: 'Work already done is still counted; cancelling does not refund it.',
          effect: 'Queued work will not start; a running step stops at its next safe point and may leave partial changes.',
          success: 'The item shows cancelled and no further claims occur.',
          undo: 'Cancelled queued text cannot be resumed; edit or re-submit it as a new prompt if you still need it.',
          recovery: 'If cancel is not acknowledged, check the run state and retry; for a stuck run use emergency stop or diagnostics.',
          irreversibility: 'Stopping is final for the run; partial effects are not automatically reverted.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Cancel a demo run that is looping. The run is marked cancelled, but a file it already wrote is not restored.' },
        ],
      },
      ar: {
        title: 'إلغاء عنصر أو تشغيل في الطابور',
        plainAnswer: 'الإلغاء يوقف التشغيل المختار أو يزيل عنصرًا منتظرًا من الانتظار. وهو ليس تراجعًا.',
        sections: {
          what: 'الإلغاء يوقف التشغيل المختار أو يزيل عنصرًا منتظرًا من الانتظار. وهو ليس تراجعًا.',
          when: 'استخدمه عندما لا يعود التشغيل مرغوبًا أو يكون عالقًا. اقرأ الأثر قبل التأكيد.',
          how: 'اضغط «إلغاء» على العنصر وأكّد. ويعرض الطابور ما إذا كان الإيقاف قد أُقر.',
          prerequisites: 'يجب أن يكون العنصر في الانتظار أو موقوفًا مؤقتًا أو قيد التشغيل في مساحة العمل هذه.',
          scope: 'العنصر أو التشغيل المختار فقط؛ ولا يتأثر العمل الآخر في الطابور.',
          dataDestination: 'تحكم محلي؛ ولا تُرسل طلبات نموذج إضافية بعد إقرار الإيقاف.',
          cost: 'العمل المنجز يُحتسب؛ والإلغاء لا يسترد تكلفته.',
          effect: 'لن يبدأ العمل المنتظر؛ وتتوقف الخطوة الجارية عند حد الأمان التالي وقد تترك تغييرات جزئية.',
          success: 'يعرض العنصر «ملغى» ولا تحدث حجوزات إضافية.',
          undo: 'لا يمكن استئناف النص الملغى في الانتظار؛ حرّره أو أعد إرساله كطلب جديد إن كنت ما زلت تحتاجه.',
          recovery: 'إذا لم يُقر الإلغاء، فتحقق من حالة التشغيل وأعد المحاولة؛ وللتشغيل العالق استخدم الإيقاف الطارئ أو التشخيص.',
          irreversibility: 'التوقف نهائي للتشغيل؛ والآثار الجزئية لا تُعكس تلقائيًا.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'ألغِ تشغيلًا تجريبيًا يكرر نفسه. يُعلّم التشغيل «ملغى»، لكن ملفًا كتبه بالفعل لا يُستعاد.' },
        ],
      },
    },
  },

  'queue-delete': {
    articleId: 'queue-actions',
    slug: 'queue-actions',
    anchor: 'delete',
    locales: {
      en: {
        title: 'Delete a queued prompt',
        plainAnswer: 'Delete removes a queued prompt and its text from the queue. It is not the same as cancel or pause, and it cannot be undone.',
        sections: {
          what: 'Delete removes a queued prompt and its text from the queue. It is not the same as cancel or pause.',
          when: 'Use it only for queued text you no longer want. Deletion cannot be undone.',
          how: 'Press Delete on the queued item and confirm; the text is removed from the active queue.',
          prerequisites: 'The item must be queued and not running in this workspace.',
          scope: 'That queued item only; other items are untouched.',
          dataDestination: 'Removed from the local queue. Any copy already sent to a provider is outside this action.',
          cost: 'Free; no model charge occurs by deleting.',
          effect: 'The prompt will never start and its queued text is gone.',
          success: 'The item disappears from the queue and the count drops.',
          undo: 'No undo. Re-create the prompt by typing it again if you need it.',
          recovery: 'If you need the text later, check your draft or history before deleting. A deleted item cannot be restored from the queue.',
          irreversibility: 'Irreversible: queued text removed by Delete is permanently lost from the queue.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Delete one demo queued prompt. Its text disappears from the queue and can only be recreated by typing it again.' },
        ],
      },
      ar: {
        title: 'حذف طلب منتظر',
        plainAnswer: 'الحذف يزيل طلبًا منتظرًا ونصه من الطابور. وليس مثل الإلغاء أو الإيقاف المؤقت، ولا يمكن التراجع عنه.',
        sections: {
          what: 'الحذف يزيل طلبًا منتظرًا ونصه من الطابور. وليس مثل الإلغاء أو الإيقاف المؤقت.',
          when: 'استخدمه فقط لنص منتظر لم تعد تريده. والحذف لا يمكن التراجع عنه.',
          how: 'اضغط «حذف» على العنصر المنتظر وأكّد؛ يُزال النص من الطابور النشط.',
          prerequisites: 'يجب أن يكون العنصر في الانتظار وغير قيد التشغيل في مساحة العمل هذه.',
          scope: 'العنصر المنتظر ذاته فقط؛ والعناصر الأخرى لا تُمَس.',
          dataDestination: 'يُزال من الطابور المحلي. وأي نسخة أُرسلت بالفعل إلى مزوّد خارج نطاق هذا الإجراء.',
          cost: 'مجاني؛ لا يُحتسب أي رسم نموذج بالحذف.',
          effect: 'لن يبدأ الطلب أبدًا وسيختفي نصه من الانتظار.',
          success: 'يختفي العنصر من الطابور وينخفض العدد.',
          undo: 'لا تراجع. أعد إنشاء الطلب بكتابته مرة أخرى إن احتجته.',
          recovery: 'إذا احتجت النص لاحقًا، فتحقق من مسودتك أو سجلك قبل الحذف. ولا يمكن استعادة عنصر محذوف من الطابور.',
          irreversibility: 'غير قابل للعكس: النص الذي يحذفه «حذف» يُفقد نهائيًا من الطابور.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'احذف طلبًا تجريبيًا واحدًا من الانتظار. يختفي نصه من الطابور ولا يمكن إعادته إلا بكتابته مرة أخرى.' },
        ],
      },
    },
  },

  'queue-edit-retry-reorder': {
    articleId: 'queue-actions',
    slug: 'queue-actions',
    anchor: 'edit',
    locales: {
      en: {
        title: 'Edit, Retry and Reorder',
        plainAnswer: 'Edit changes queued text; Retry runs a failed item again; Reorder changes the waiting order without changing priority rules.',
        sections: {
          what: 'Edit changes queued text; Retry runs a failed item again; Reorder changes the waiting order without changing priority rules.',
          when: 'Use Edit before something starts, Retry after a failure you fixed, and Reorder to change what runs next.',
          how: 'Use the control on the item. Edit saves new text for the queued item; Retry creates a new attempt; Reorder moves it up or down.',
          prerequisites: 'Edit and Reorder need a queued item; Retry needs a failed item and an eligible destination.',
          scope: 'The chosen item only; this does not alter other prompts or permissions.',
          dataDestination: 'The edited prompt runs at its recorded destination; retry uses the same model and destination unless you change it.',
          cost: 'Edit and Reorder are free; Retry may charge again for the new attempt.',
          effect: 'The new text, order or attempt is used by the queue from the next claim.',
          success: 'The item shows the updated text or order, or the new retry attempt and its receipt.',
          undo: 'Edit again before it starts or reorder back. A retry that already ran cannot be undone; its effects stay.',
          recovery: 'If retry fails again, read the error and its help link, fix the cause, then retry or start a new prompt.',
          irreversibility: 'Edits before claim and reordering are reversible; a retried run side effects are not.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Fix a typo in a demo queued prompt with Edit, or Retry a demo failed run after correcting its destination.' },
        ],
      },
      ar: {
        title: 'التحرير وإعادة المحاولة وإعادة الترتيب',
        plainAnswer: 'التحرير يغيّر النص المنتظر؛ وإعادة المحاولة تشغّل عنصرًا فاشلًا من جديد؛ وإعادة الترتيب تغيّر ترتيب الانتظار دون تغيير قواعد الأولوية.',
        sections: {
          what: 'التحرير يغيّر النص المنتظر؛ وإعادة المحاولة تشغّل عنصرًا فاشلًا من جديد؛ وإعادة الترتيب تغيّر ترتيب الانتظار دون تغيير قواعد الأولوية.',
          when: 'استخدم التحرير قبل البدء، وإعادة المحاولة بعد إصلاح سبب الفشل، وإعادة الترتيب لتغيير ما سيعمل تاليًا.',
          how: 'استخدم عنصر التحكم على العنصر. التحرير يحفظ نصًا جديدًا للعنصر المنتظر؛ وإعادة المحاولة تنشئ محاولة جديدة؛ وإعادة الترتيب تنقله لأعلى أو لأسفل.',
          prerequisites: 'التحرير وإعادة الترتيب يحتاجان عنصرًا في الانتظار؛ وإعادة المحاولة تحتاج عنصرًا فاشلًا ووجهة مؤهلة.',
          scope: 'العنصر المختار فقط؛ ولا يعدّل الطلبات أو الأذونات الأخرى.',
          dataDestination: 'الطلب المحرّر يعمل عند وجهته المسجلة؛ وإعادة المحاولة تستخدم النموذج والوجهة نفسيهما ما لم تغيّرهما.',
          cost: 'التحرير وإعادة الترتيب مجانيان؛ وإعادة المحاولة قد تحتسب رسمًا جديدًا للمحاولة الجديدة.',
          effect: 'يستخدم الطابور النص أو الترتيب أو المحاولة الجديدة من الحجز التالي.',
          success: 'يعرض العنصر النص أو الترتيب المحدّثين، أو محاولة إعادة المحاولة الجديدة وإيصالها.',
          undo: 'حرّر مرة أخرى قبل البدء أو أعد الترتيب إلى ما كان. إعادة محاولة نُفّذت لا يمكن التراجع عنها؛ وآثارها تبقى.',
          recovery: 'إذا فشلت إعادة المحاولة مرة أخرى، فاقرأ الخطأ ورابط مساعدته، وأصلح السبب، ثم أعد المحاولة أو ابدأ طلبًا جديدًا.',
          irreversibility: 'التحرير قبل الحجز وإعادة الترتيب قابلان للعكس؛ وآثار تشغيل أعيدت محاولته ليست كذلك.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'صحّح خطأ إملائيًا في طلب تجريبي منتظر عبر التحرير، أو أعد محاولة تشغيل تجريبي فاشل بعد تصحيح وجهته.' },
        ],
      },
    },
  },

  'chat-overview': {
    articleId: 'home-and-chat',
    slug: 'home-and-chat',
    anchor: 'send',
    locales: {
      en: {
        title: 'Chat',
        plainAnswer: 'Chat is the conversation workspace where you write prompts, see answers and stop active runs. Steer is shipped for queued or waiting prompts: choose Steer on that queue row to record explicit guidance for the next claim; a running prompt cannot be steered mid-turn.',
        sections: {
          what: 'Chat is the conversation workspace where you write prompts, see answers and stop active runs. Steer is shipped for queued or waiting prompts: choose Steer on that queue row to record explicit guidance for the next claim; a running prompt cannot be steered mid-turn.',
          when: 'Open Chat to start a prompt, review an answer, or stop an active run. To change a queued or waiting prompt, open its queue row and choose Steer; to change a running prompt, Stop or cancel it and submit a new prompt.',
          how: 'Type in the composer and send; use the per-message controls for stop, copy or retry. The header shows the workspace and model. To change a running task, cancel it and submit a new prompt, or queue a follow-up.',
          prerequisites: 'A workspace you can write to, an eligible model and destination, and typically a signed-in account.',
          scope: 'This conversation and workspace only; other conversations and accounts stay separate.',
          dataDestination: 'The conversation stays local until a prompt is sent to its selected model or destination.',
          cost: 'Reading is free; sending uses the model usual budget.',
          effect: 'Reading this help changes nothing.',
          success: 'The message appears with a reply or a clear error and its help link.',
          undo: 'Drafts can be edited; sent prompts cannot be recalled. Stop a run if it is going wrong.',
          recovery: 'If send fails, check the error, model availability and budget, then retry or choose another destination.',
          irreversibility: 'Sent prompts and run side effects may not be reversible.',
        },
        examples: [
          { title: 'Synthetic example', body: 'In example-workspace, type a harmless prompt, send it to a local demo model, then review the reply.' },
        ],
      },
      ar: {
        title: 'المحادثة',
        plainAnswer: 'المحادثة هي مساحة العمل الحوارية حيث تكتب الطلبات وترى الإجابات وتوقف التشغيلات النشطة. Steer متشحن للطلبات queued أو waiting: اختار Steer من صف الطابور ده عشان تسجّل إرشادات صريحة للـ claim الجاي؛ والطلب الشغّال مينفعش يتوجّه وسط الدور.',
        sections: {
          what: 'المحادثة هي مساحة العمل الحوارية حيث تكتب الطلبات وترى الإجابات وتوقف التشغيلات النشطة. Steer متشحن للطلبات queued أو waiting: اختار Steer من صف الطابور ده عشان تسجّل إرشادات صريحة للـ claim الجاي؛ والطلب الشغّال مينفعش يتوجّه وسط الدور.',
          when: 'افتح المحادثة لبدء طلب أو مراجعة إجابة أو إيقاف تشغيل نشط. لتغيير طلب queued أو waiting افتح صفه في الطابور واختار Steer؛ ولتغيير طلب شغّال اعمل Stop أو cancel وابعت طلب جديد.',
          how: 'اكتب في المحرر وأرسل؛ واستخدم عناصر التحكم لكل رسالة للإيقاف أو النسخ أو إعادة المحاولة. ويعرض الرأس مساحة العمل والنموذج. لتغيير مهمة جارية، ألغِها وأرسل طلبًا جديدًا، أو ضع طلب متابعة في الطابور.',
          prerequisites: 'مساحة عمل يمكنك الكتابة فيها، ونموذج ووجهة مؤهلان، وعادةً حساب مسجّل الدخول.',
          scope: 'هذه المحادثة ومساحة العمل هذه فقط؛ وتبقى المحادثات والحسابات الأخرى منفصلة.',
          dataDestination: 'تبقى المحادثة محلية حتى يُرسل الطلب إلى نموذجه أو وجهته المختارة.',
          cost: 'القراءة مجانية؛ والإرسال يستخدم ميزانية النموذج المعتادة.',
          effect: 'قراءة هذه المساعدة لا تغيّر شيئًا.',
          success: 'تظهر الرسالة مع رد أو خطأ واضح ورابط مساعدته.',
          undo: 'يمكن تحرير المسودات؛ والطلبات المرسلة لا يمكن سحبها. أوقف التشغيل إذا كان يسير بشكل خاطئ.',
          recovery: 'إذا فشل الإرسال، فتحقق من الخطأ وتوفر النموذج والميزانية، ثم أعد المحاولة أو اختر وجهة أخرى.',
          irreversibility: 'الطلبات المرسلة وآثار التشغيل قد لا تكون قابلة للعكس.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'في example-workspace، اكتب طلبًا غير ضار، وأرسله إلى نموذج تجريبي محلي، ثم راجع الرد.' },
        ],
      },
    },
  },

  'permissions-overview': {
    articleId: 'full-admin-access',
    slug: 'full-admin-access',
    anchor: 'what',
    locales: {
      en: {
        title: 'Permissions and security',
        plainAnswer: 'Permissions and security control the default permission mode, allowed capabilities, network access, auto-lock and diagnostics sharing.',
        sections: {
          what: 'Permissions and security control the default permission mode, allowed capabilities, network access, auto-lock and diagnostics sharing.',
          when: 'Review before changing what agents may do or before granting a temporary exception.',
          how: 'Open Settings → Permissions Privacy & Security. Pick a mode or capability; narrower scopes may only reduce it.',
          prerequisites: 'A signed-in account with access to the workspace; some settings are owner-only.',
          scope: 'Applies to this account and workspace and to future actions; not to other accounts.',
          dataDestination: 'Local settings. Diagnostics sharing stays off unless you choose it; nothing is sent automatically.',
          cost: 'Changing settings is free.',
          effect: 'Changes what agents are allowed to do; no existing action is undone.',
          success: 'The screen shows the saved setting and the effective value.',
          undo: 'Set it back to the previous value.',
          recovery: 'If a control is disabled, read why, confirm your role, then retry.',
          irreversibility: 'The setting is reversible; earlier actions may not be.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Set the default mode to Manual for example-workspace to keep demo runs read-only.' },
        ],
      },
      ar: {
        title: 'الأذونات والأمان',
        plainAnswer: 'الأذونات والأمان تتحكم في وضع الأذونات الافتراضي والقدرات المسموحة وصول الشبكة والقفل التلقائي ومشاركة التشخيص.',
        sections: {
          what: 'الأذونات والأمان تتحكم في وضع الأذونات الافتراضي والقدرات المسموحة ووصول الشبكة والقفل التلقائي ومشاركة التشخيص.',
          when: 'راجعها قبل تغيير ما يمكن للوكلاء فعله أو قبل منح استثناء مؤقت.',
          how: 'افتح الإعدادات ← الأذونات والخصوصية والأمان. اختر وضعًا أو قدرة؛ والنطاقات الأضيق لا يمكنها إلا تقليلها.',
          prerequisites: 'حساب مسجّل الدخول لديه صلاحية الوصول إلى مساحة العمل؛ وبعض الإعدادات للمالك فقط.',
          scope: 'تنطبق على هذا الحساب ومساحة العمل وعلى الأفعال المستقبلية؛ وليس على الحسابات الأخرى.',
          dataDestination: 'إعدادات محلية. مشاركة التشخيص تبقى متوقفة ما لم تخترها؛ ولا يُرسل شيء تلقائيًا.',
          cost: 'تغيير الإعدادات مجاني.',
          effect: 'يغيّر ما يُسمح للوكلاء بفعله؛ ولا يُلغي أي فعل موجود.',
          success: 'تعرض الشاشة الإعداد المحفوظ والقيمة الفعلية.',
          undo: 'أعِده إلى قيمته السابقة.',
          recovery: 'إذا كان عنصر تحكم معطّلًا، فاقرأ السبب وتأكد من دورك ثم أعد المحاولة.',
          irreversibility: 'الإعداد قابل للعكس؛ والأفعال السابقة قد لا تكون كذلك.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'اضبط الوضع الافتراضي على «يدوي» لـ example-workspace لإبقاء التشغيلات التجريبية للقراءة فقط.' },
        ],
      },
    },
  },

  'plugins-overview': {
    articleId: 'plugin-permissions-oauth',
    slug: 'plugin-permissions-oauth',
    anchor: 'permissions',
    locales: {
      en: {
        title: 'Plugins',
        plainAnswer: 'Plugins add capabilities and external connections that you explicitly install and grant.',
        sections: {
          what: 'Plugins add capabilities and external connections that you explicitly install and grant.',
          when: 'Open it to install a plugin, review scopes, connect an account or revoke access.',
          how: 'Read the manifest and scopes, approve only what is needed, and finish any provider sign-in.',
          prerequisites: 'An installed, allowed plugin and the right to grant its scopes.',
          scope: 'The listed scopes for that plugin and connection in this account only.',
          dataDestination: 'Local for local plugins; otherwise the named provider receives request data.',
          cost: 'Plugins are free unless their provider charges.',
          effect: 'Granting enables the plugin within its scopes.',
          success: 'The plugin shows connected with its scopes.',
          undo: 'Revoke the grant or connection.',
          recovery: 'Disconnect and reconnect if the grant is stale or missing.',
          irreversibility: 'Data already sent to a provider may not be recoverable.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Install a demo plugin and approve only the read scope for example-workspace.' },
        ],
      },
      ar: {
        title: 'الإضافات',
        plainAnswer: 'الإضافات تضيف قدرات واتصالات خارجية تثبّتها وتمنحها صراحةً.',
        sections: {
          what: 'الإضافات تضيف قدرات واتصالات خارجية تثبّتها وتمنحها صراحةً.',
          when: 'افتحها لتثبيت إضافة أو مراجعة النطاقات أو ربط حساب أو إلغاء الوصول.',
          how: 'اقرأ البيان والنطاقات، ووافق على ما تحتاجه فقط، وأكمل أي تسجيل دخول للمزوّد.',
          prerequisites: 'إضافة مثبتة ومسموح بها وحق في منح نطاقاتها.',
          scope: 'النطاقات المذكورة لتلك الإضافة والاتصال في هذا الحساب فقط.',
          dataDestination: 'محلية للإضافات المحلية؛ وإلا يتلقى المزوّد المسمى بيانات الطلب.',
          cost: 'الإضافات مجانية ما لم يتقاضَ مزوّدها.',
          effect: 'المنح يمكّن الإضافة ضمن نطاقاتها.',
          success: 'تعرض الإضافة «متصل» مع نطاقاتها.',
          undo: 'ألغِ المنحة أو الاتصال.',
          recovery: 'افصل وأعد الاتصال إذا كانت المنحة قديمة أو مفقودة.',
          irreversibility: 'البيانات المُرسلة بالفعل إلى مزوّد قد لا تكون قابلة للاستعادة.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'ثبّت إضافة تجريبية ووافق على نطاق القراءة فقط لـ example-workspace.' },
        ],
      },
    },
  },

  'remote-overview': {
    articleId: 'remote-device-loss',
    slug: 'remote-device-loss',
    anchor: 'pairing',
    locales: {
      en: {
        title: 'Remote Control & Devices',
        plainAnswer: 'Remote control lets a paired device view and act through scoped credentials; Full Admin is never remotely grantable.',
        sections: {
          what: 'Remote control lets a paired device view and act through scoped credentials.',
          when: 'Use it to pair a phone, review devices or revoke access.',
          how: 'Create a short-lived pairing code on the desktop, confirm the device, and pick only the needed scopes.',
          prerequisites: 'Owner signed in on the desktop; pairing confirmed; device fingerprint matches.',
          scope: 'One account and device, selected workspace scope and expiry; Full Admin is never grantable.',
          dataDestination: 'Commands travel through the configured relay to the desktop; view data is redacted.',
          cost: 'Free to pair; submitted prompts use normal budget.',
          effect: 'A device can only act within its scopes.',
          success: 'The device shows paired and the host confirms commands with receipts.',
          undo: 'Revoke the credential; open connections end immediately.',
          recovery: 'Lost device? Revoke it and other pairings, then pair again.',
          irreversibility: 'Executed commands are not undone by revoking.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Pair a demo phone with view only, then revoke it to end the connection immediately.' },
        ],
      },
      ar: {
        title: 'التحكم عن بُعد والأجهزة',
        plainAnswer: 'التحكم عن بُعد يتيح لجهاز مقترن العرض والعمل عبر بيانات اعتماد محددة النطاق؛ ولا يُمنح الوصول الكامل Admin عن بُعد أبدًا.',
        sections: {
          what: 'التحكم عن بُعد يتيح لجهاز مقترن العرض والعمل عبر بيانات اعتماد محددة النطاق.',
          when: 'استخدمه لاقتران هاتف أو مراجعة الأجهزة أو إلغاء الوصول.',
          how: 'أنشئ رمز اقتران قصير العمر على سطح المكتب، وأكّد الجهاز، واختر النطاقات اللازمة فقط.',
          prerequisites: 'المالك مسجّل الدخول على سطح المكتب؛ الاقتران مؤكد؛ بصمة الجهاز مطابقة.',
          scope: 'حساب واحد وجهاز واحد ونطاق مساحة عمل مختار وانتهاء؛ والوصول الكامل Admin لا يُمنح أبدًا.',
          dataDestination: 'تنتقل الأوامر عبر المرحّل المُعد إلى سطح المكتب؛ وبيانات العرض محجوبة.',
          cost: 'الاقتران مجاني؛ والطلبات المرسلة تستخدم الميزانية المعتادة.',
          effect: 'يمكن للجهاز أن يتصرف ضمن نطاقاته فقط.',
          success: 'يعرض الجهاز «مقترن» ويؤكد المضيف الأوامر بإيصالات.',
          undo: 'ألغِ بيانات الاعتماد؛ وتنتهي الاتصالات المفتوحة فورًا.',
          recovery: 'فقدت الجهاز؟ ألغِه وألغِ الاقترانات الأخرى ثم اقترن من جديد.',
          irreversibility: 'الأوامر المنفّذة لا تُلغى بالإلغاء.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'اقترن هاتفًا تجريبيًا بنطاق view فقط، ثم ألغِه لإنهاء الاتصال فورًا.' },
        ],
      },
    },
  },

  'workspace-overview': {
    articleId: 'workspace-create',
    slug: 'workspace-create',
    anchor: 'what',
    locales: {
      en: {
        title: 'Workspaces',
        plainAnswer: 'Workspaces keep each project data, conversations, memory and grants separate.',
        sections: {
          what: 'Workspaces keep each project data, conversations, memory and grants separate.',
          when: 'Use it to switch or manage a workspace, or to confirm the boundary before an action.',
          how: 'Choose the workspace in the picker; the header shows the active boundary.',
          prerequisites: 'Active membership in the target workspace.',
          scope: 'Only the selected workspace and its projects; never another account or workspace.',
          dataDestination: 'Everything stays within the workspace until a destination you approve is used.',
          cost: 'Free; work is charged to that workspace.',
          effect: 'Switching changes which data and permissions apply.',
          success: 'The header shows the chosen workspace and actions record its id.',
          undo: 'Switch back at any time.',
          recovery: 'If access is denied, check membership and the account you are signed in to.',
          irreversibility: 'Switching is reversible; changes already made are not moved.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Switch from example-workspace to example-workspace-2; conversations and files from the first are not shown in the second.' },
        ],
      },
      ar: {
        title: 'مساحات العمل',
        plainAnswer: 'تُبقي مساحات العمل بيانات كل مشروع ومحادثاته وذاكرته ومنحه منفصلة.',
        sections: {
          what: 'تُبقي مساحات العمل بيانات كل مشروع ومحادثاته وذاكرته ومنحه منفصلة.',
          when: 'استخدمها لتبديل مساحة عمل أو إدارتها، أو لتأكيد الحد قبل أي فعل.',
          how: 'اختر مساحة العمل في المنتقي؛ ويعرض الرأس الحد النشط.',
          prerequisites: 'عضوية نشطة في مساحة العمل المستهدفة.',
          scope: 'مساحة العمل المختارة ومشاريعها فقط؛ وليس حسابًا أو مساحة عمل أخرى أبدًا.',
          dataDestination: 'يبقى كل شيء داخل مساحة العمل حتى تُستخدم وجهة توافق عليها.',
          cost: 'مجاني؛ والعمل يُحتسب على مساحة العمل تلك.',
          effect: 'التبديل يغيّر البيانات والأذونات المطبقة.',
          success: 'يعرض الرأس مساحة العمل المختارة وتسجل الأفعال معرفها.',
          undo: 'ارجع إلى السابقة في أي وقت.',
          recovery: 'إذا رُفض الوصول، فتحقق من العضوية والحساب الذي سجّلت الدخول إليه.',
          irreversibility: 'التبديل قابل للعكس؛ والتغييرات التي تمت بالفعل لا تُنقل.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'بدّل من example-workspace إلى example-workspace-2؛ لا تظهر محادثات الأولى وملفاتها في الثانية.' },
        ],
      },
    },
  },

  'backup-overview': {
    articleId: 'backup-restore',
    slug: 'backup-restore',
    anchor: 'create',
    locales: {
      en: {
        title: 'Backup & recovery',
        plainAnswer: 'Backup and recovery lets you save a copy of your data and restore it when something goes wrong.',
        sections: {
          what: 'Backup and recovery lets you save a copy of your data and restore it when something goes wrong.',
          when: 'Create a backup before risky changes; restore only when you need to go back.',
          how: 'Create a backup, keep it in a trusted place, and choose Restore with the matching backup.',
          prerequisites: 'Access to the profile or workspace data and a compatible backup file.',
          scope: 'The chosen profile or workspace; restore replaces its current state with the backup snapshot.',
          dataDestination: 'Wherever you save the backup. Restore reads it from that location.',
          cost: 'Usually free; storage costs may apply.',
          effect: 'Creating a backup copies data; restoring replaces current data with the backup.',
          success: 'Verification shows the backup is readable; after restore, a check confirms the data matches.',
          undo: 'Take a fresh backup before restoring; a restore can itself be reversed only by another backup.',
          recovery: 'If restore fails, keep the current data, verify the backup file and try again on a disposable profile.',
          irreversibility: 'Restore overwrites newer data with older; changes after the backup are lost.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Create example-backup.zip from a disposable demo profile, then restore it into a second disposable profile to verify it.' },
        ],
      },
      ar: {
        title: 'النسخ الاحتياطي والتعافي',
        plainAnswer: 'يتيح النسخ الاحتياطي والتعافي حفظ نسخة من بياناتك واستعادتها عند حدوث خطأ.',
        sections: {
          what: 'يتيح النسخ الاحتياطي والتعافي حفظ نسخة من بياناتك واستعادتها عند حدوث خطأ.',
          when: 'أنشئ نسخة احتياطية قبل التغييرات الخطرة؛ واستعد فقط عندما تحتاج إلى الرجوع.',
          how: 'أنشئ نسخة احتياطية، واحفظها في مكان موثوق، واختر «استعادة» مع النسخة المطابقة.',
          prerequisites: 'الوصول إلى بيانات الملف الشخصي أو مساحة العمل وملف نسخة احتياطية متوافق.',
          scope: 'الملف الشخصي أو مساحة العمل المختارة؛ والاستعادة تستبدل حالتها الحالية بلقطة النسخة الاحتياطية.',
          dataDestination: 'حيث تحفظ النسخة الاحتياطية. وتقرأ الاستعادة منها من ذلك الموقع.',
          cost: 'مجاني عادة؛ وقد تُطبّق تكاليف تخزين.',
          effect: 'إنشاء النسخة ينسخ البيانات؛ والاستعادة تستبدل البيانات الحالية بالنسخة.',
          success: 'التحقق يبيّن أن النسخة مقروءة؛ وبعد الاستعادة يؤكد فحص أن البيانات مطابقة.',
          undo: 'خذ نسخة جديدة قبل الاستعادة؛ والاستعادة نفسها لا يمكن عكسها إلا بنسخة أخرى.',
          recovery: 'إذا فشلت الاستعادة، فأبقِ البيانات الحالية، وتحقق من ملف النسخة، وحاول مجددًا في ملف شخصي مؤقت.',
          irreversibility: 'الاستعادة تستبدل البيانات الأحدث بالأقدم؛ والتغييرات بعد النسخة الاحتياطية تُفقد.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'أنشئ example-backup.zip من ملف تجريبي مؤقت، ثم استعده إلى ملف مؤقت ثانٍ للتحقق منه.' },
        ],
      },
    },
  },

  'emergency-stop': {
    articleId: 'emergency-stop',
    slug: 'emergency-stop',
    anchor: 'controls',
    locales: {
      en: {
        title: 'Emergency stop',
        plainAnswer: 'Emergency stop asks the runtime to stop starting new work for the chosen task, project, workspace or account. New work is blocked; in-flight work may not be recoverable.',
        sections: {
          what: 'Emergency stop asks the runtime to stop starting new work for the chosen task, project, workspace or account.',
          when: 'Use it when work is going wrong or a runaway or unsafe action must stop now.',
          how: 'Choose the emergency stop scope and confirm. The runtime records the stop request and blocks new claims.',
          prerequisites: 'You need access to the chosen scope; from a remote device the granted emergency_stop scope is required.',
          scope: 'The selected scope only; other workspaces and accounts are not stopped unless you choose them.',
          dataDestination: 'Local runtime control. No new model requests are made for blocked work.',
          cost: 'Stopping is free; work already executed remains charged.',
          effect: 'New work is blocked immediately; in-flight work may not be recoverable and is reported honestly.',
          success: 'The stop is shown only after the host confirms. Remote requests stay pending until the host receipt.',
          undo: 'After the cause is fixed, explicitly clear the stop before new work can proceed.',
          recovery: 'Review blocked items and interrupted runs, then clear the stop or retry what stopped. In-flight work may need a rerun.',
          irreversibility: 'Stopping does not undo finished steps; interrupted in-flight work may be unrecoverable.',
        },
        examples: [
          { title: 'Synthetic example', body: 'Stop the demo workspace while a demo run is active. New demo prompts are blocked until you clear the stop.' },
        ],
      },
      ar: {
        title: 'الإيقاف الطارئ',
        plainAnswer: 'يطلب الإيقاف الطارئ من التشغيل التوقف عن بدء عمل جديد للمهمة أو المشروع أو مساحة العمل أو الحساب المختار. يُحجب العمل الجديد؛ وقد لا يكون العمل الجاري قابلًا للاستعادة.',
        sections: {
          what: 'يطلب الإيقاف الطارئ من التشغيل التوقف عن بدء عمل جديد للمهمة أو المشروع أو مساحة العمل أو الحساب المختار.',
          when: 'استخدمه عندما يسير العمل بشكل خاطئ أو يجب إيقاف فعل جامح أو غير آمن الآن.',
          how: 'اختر نطاق الإيقاف الطارئ وأكّد. يسجل التشغيل طلب الإيقاف ويحجب الحجوزات الجديدة.',
          prerequisites: 'تحتاج صلاحية الوصول إلى النطاق المختار؛ ومن جهاز بعيد يلزم نطاق emergency_stop الممنوح.',
          scope: 'النطاق المختار فقط؛ ولا تتوقف مساحات العمل والحسابات الأخرى إلا إذا اخترتها.',
          dataDestination: 'تحكم محلي في التشغيل. ولا تُرسل طلبات نموذج جديدة للعمل المحجوب.',
          cost: 'الإيقاف مجاني؛ والعمل المنفّذ يبقى محتسبًا.',
          effect: 'يُحجب العمل الجديد فورًا؛ والعمل الجاري قد لا يكون قابلًا للاستعادة ويُبلّغ عنه بصدق.',
          success: 'يظهر الإيقاف فقط بعد تأكيد المضيف. والطلبات البعيدة تبقى معلقة حتى إيصال المضيف.',
          undo: 'بعد إصلاح السبب، امسح الإيقاف صراحة قبل أن يستمر العمل الجديد.',
          recovery: 'راجع العناصر المحجوبة والتشغيلات المنقطعة، ثم امسح الإيقاف أو أعد محاولة ما توقف. والعمل الجاري قد يحتاج إعادة تشغيل.',
          irreversibility: 'الإيقاف لا يلغي الخطوات المكتملة؛ والعمل الجاري المنقطع قد يكون غير قابل للاستعادة.',
        },
        examples: [
          { title: 'مثال اصطناعي', body: 'أوقف مساحة العمل التجريبية أثناء تشغيل تجريبي نشط. تُحجب الطلبات التجريبية الجديدة حتى تمسح الإيقاف.' },
        ],
      },
    },
  },

  'workspace-tree': {
    "articleId": "workspace-tree",
    "slug": "workspace-tree",
    "anchor": "what",
    "locales": {
      "en": {
        "title": "Unified Workspace tree",
        "plainAnswer": "One unified sidebar Workspace tree replaces duplicate Pinned, Projects and Recents navigators. It shows eight smart views, creates, pins and reopens items, previews archive and move impact with an explicit keep for active work, and restores without resuming work.",
        "sections": {
          "what": "The sidebar shows one unified Workspace tree: workspaces contain projects, repositories, folders and chats, each rendered once. The pane shows a content revision, a Refresh control, the current destination, a Tree scope selector (All Workspaces or an authorized workspace), the pane mode, eight smart views, the tree and a pinned strip.",
          "when": "Use it to navigate workspaces and projects, filter by a smart view, create or rename folders and chats, and before any archive, restore, trash or move action.",
          "how": "Use the row, its chevron or the ellipsis menu; right-click, Shift+F10, the ContextMenu key or Cmd/Ctrl+Shift+M open the same menu. Enter reopens, Space selects, P pins, F favorites and F2 renames. Archive and Trash first show an impact preview; tick Keep existing active work running when active work is listed before Confirm enables.",
          "prerequisites": "An authenticated instance owner, or the single local owner in legacy local mode. An action needs the current snapshot revision and, for archive or move, a preview impactToken. Membership is rechecked on every read and write.",
          "scope": "Only the selected workspace and its items. The store returns 404 for foreign scope; windowId is per-window pane state, not authorization, and two windows do not share one selection or mode.",
          "dataDestination": "The tree and its window state stay in the local runtime database. Nothing is sent to a model or external service by opening, filtering or navigating the tree.",
          "cost": "Navigating, pinning, filtering and previewing are free. Archive, restore, trash and move are local metadata operations and start no model work.",
          "effect": "Archive blocks new work for the item; restore only restores and never auto-resumes, auto-opens or changes schedules or runs; trash can be undone with its token while the tombstone exists; move changes the parent only (projects and folders may cross workspaces).",
          "success": "The snapshot shows the new revision and the server count; status shows colour, text and icon together. A revision conflict reloads without discarding your window state.",
          "undo": "Trash shows an Undo snackbar for about 10 seconds and undoTrash with the token restores the item while its tombstone is listed. Restore and archive can be reversed by their own actions; a move is reversed by moving back.",
          "recovery": "On a 409 revision-conflict or window-revision-conflict the snapshot reloads: review, then confirm again. Stale impact tokens re-run the preview instead of a blind retry. If a control is missing, the item may be archived or your mode disabled.",
          "irreversibility": "Trash becomes irreversible after its tombstone is purged; archive and restore are reversible, but work already finished is not undone. Archived items refuse new children and moves."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "Archive a demo folder with queued work: read the impact preview, tick Keep existing active work running and confirm. Restore later restores it without resuming any work."
          }
        ]
      },
      "ar": {
        "title": "شجرة مساحة العمل الموحّدة",
        "plainAnswer": "شجرة واحدة موحّدة في الشريط الجانبي بدل نوافيجيتورز Pinned و Projects و Recents المكررة. فيها ثمانية عروض ذكية، وإنشاء وتثبيت وإعادة فتح، ومعاينة أثر الأرشفة والنقل مع إبقاء العمل النشط صراحة، واستعادة من غير استئناف للشغل.",
        "sections": {
          "what": "الشريط الجانبي بيعرض شجرة واحدة موحّدة لمساحة العمل: مساحات العمل فيها مشاريع ومستودعات ومجلدات ومحادثات، وكل عنصر بيتعرض مرة واحدة. البان فيه مراجعة المحتوى وزرار Refresh والوجهة الحالية ومنتقي Tree scope (All Workspaces أو مساحة عمل مسموح بيها) ووضع البان وثمانية عروض ذكية والشجرة وشريط المثبتات.",
          "when": "استخدمها للتنقل بين مساحات العمل والمشاريع، والفلترة بعرض ذكي، وإنشاء أو تسمية المجلدات والمحادثات، وقبل أي أرشفة أو استعادة أو سلة أو نقل.",
          "how": "استخدم السطر أو الشيفرون أو قائمة زرّ النقاط؛ وright-click و Shift+F10 و ContextMenu و Cmd/Ctrl+Shift+M بيفتحوا نفس القائمة. Enter بيفتح تاني، و Space بيختار، و P بيثبّت، و F للمفضلة، و F2 لتغيير الاسم. Archive و Trash بيعرضوا معاينة الأثر الأول؛ علّم على Keep existing active work running لما يكون فيه عمل نشط قبل ما Confirm يتفعّل.",
          "prerequisites": "مالك instance مسجّل، أو المالك المحلي الوحيد في الوضع المحلي القديم. الإجراء محتاج مراجعة الـ snapshot الحالية، وللأرشفة أو النقل impactToken من المعاينة. العضوية بتتفحص تاني في كل قراءة وكتابة.",
          "scope": "بس مساحة العمل المختارة وعناصرها. الـ store بيرجّع 404 للنطاق الغريب؛ وwindowId حالة بان لكل نافذة مش تفويض، والنافذتين ما بيتشاركوش نفس الاختيار أو الوضع.",
          "dataDestination": "الشجرة وحالة النوافذ بتفضل في قاعدة بيانات الـ runtime المحلية. مفيش حاجة بتتبعت لموديل أو خدمة خارجية بمجرد فتح الشجرة أو الفلترة أو التنقل.",
          "cost": "التنقل والتثبيت والفلترة والمعاينة مجانيين. الأرشفة والاستعادة والسلة والنقل عمليات metadata محلية وما بتبدأش شغل موديل.",
          "effect": "الأرشفة بتمنع الشغل الجديد للعنصر؛ والاستعادة بترجّع بس وعمرها ما تستأنف أو تفتح تلقائيًا أو تغيّر الجداول أو التشغيلات؛ والسلة ممكن تتراجع بالـ token طول ما الـ tombstone موجود؛ والنقل بيغيّر الأب بس (المشاريع والمجلدات ممكن تعدّي مساحات العمل).",
          "success": "الـ snapshot بيورّي المراجعة الجديدة وعدّ السيرفر؛ والحالة بتعرض اللون والنص والأيقونة مع بعض. تعارض المراجعة بيعمل reload من غير ما يضيّع حالة نافذتك.",
          "undo": "Trash بيعرض snackbar للتراجع حوالي 10 ثواني وundoTrash بالـ token بيستعيد العنصر طول ما الـ tombstone في القائمة. الأرشفة والاستعادة بيرجعوا بإجراءاتهم؛ والنقل بيتراجع بالنقل تاني للجهة القديمة.",
          "recovery": "عند 409 revision-conflict أو window-revision-conflict الـ snapshot بيتعمله reload: راجع وبعدين أكّد تاني. الـ impactToken القديم بيعيد المعاينة بدل المحاولة على العمياني. لو عنصر تحكم مش موجود، العنصر ممكن يكون مؤرشف أو وضعك معطّل.",
          "irreversibility": "السلة بتبقى غير قابلة للتراجع بعد ما الـ tombstone بيتشال؛ الأرشفة والاستعادة قابلين للعكس، لكن الشغل اللي خلص مش بيرجع. العناصر المؤرشفة بترفض أبناء جدد ونقل."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "أرشف مجلد تجريبي فيه شغل في الطابور: اقرأ معاينة الأثر وعلّم على Keep existing active work running وأكّد. الاستعادة بعدين ترجّعه من غير ما تستأنف أي شغل."
          }
        ]
      }
    }
  },

  'rich-responses': {
    "articleId": "rich-responses",
    "slug": "rich-responses",
    "anchor": "what",
    "locales": {
      "en": {
        "title": "Rich responses",
        "plainAnswer": "The shared renderer turns every list into an accessible table by default, with a per-block Table / Original view, source-only columns, exact original markdown for copy/export, bidi isolation and no extra model call. Host wiring is live: rich.css and the delegated rich controller load with the response, so Table / Original, copy and expand work and the chosen view is remembered.",
        "sections": {
          "what": "The shared renderer emits safe response HTML: lists render as tables by default (simple, steps, tasks, comparison), a block id is deterministic, and the original list stays in a hidden Original panel. Rendering is synchronous and adds no model call, request or cost.",
          "when": "Use this help when a response shows a table for a list, or when you want the original list view or an exact copy.",
          "how": "In the rendered block choose Table or Original; the choice is stored per block under shall.rich.views.v1 and the host restores it. When a rich response renders, the app loads rich.css and binds a delegated createRichController, so the Table / Original, copy table, copy cell, expand and message-level Copy Markdown / Export .md controls work.",
          "prerequisites": "A response rendered by the shared renderer. Per-block preferences need a working Storage-like object (blocked or corrupt storage falls back to in-memory defaults). Copy uses the host clipboard adapter, with a legacy fallback when the async clipboard API is unavailable.",
          "scope": "One response block at a time. Raw HTML is never interpreted; links keep an http, https or mailto allow-list; task checkboxes stay disabled and read-only.",
          "dataDestination": "Everything happens locally in the renderer and the browser. No extra request is sent and no model call is made; the original markdown stays in the same response.",
          "cost": "No additional model, token or request cost. Rendering is deterministic and local.",
          "effect": "Lists show as accessible tables; comparison columns come only from literal source field labels, missing values are empty, nested items flatten with hierarchical numbers, and numeric columns right-align.",
          "success": "The table appears by default and the Original panel keeps the nested list. Copy reads exact plain text or TSV and the original markdown is byte-exact. Remembered views restore on the next render.",
          "undo": "Switch back to Table or Original at any time; remembered preferences use shall.rich.views.v1 and can be cleared. Copy and export never rewrite or reverse text.",
          "recovery": "If a copy fails, check clipboard permission for the page and use the message-level Copy Markdown / Export .md fallback; the original markdown is always available. If the toolbar is missing, the response may not have been rendered by the rich renderer.",
          "irreversibility": "Reading or viewing changes nothing durable except the local per-block view preference. Raw HTML is never executed and task checkboxes cannot be changed from help."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo answer lists three priorities: the renderer emits a table with an Item column and a Table / Original toolbar. The host loads rich.css and createRichController with the response, so the buttons, copy and expand controls work and the view choice is remembered."
          }
        ]
      },
      "ar": {
        "title": "الردود الغنية",
        "plainAnswer": "الريندرر المشترك بيحوّل كل قائمة لجدول متاح افتراضياً، مع عرض Table / Original لكل بلوك، وأعمدة من المصدر بس، والماركداون الأصلي الدقيق للنسخ والتصدير، وعزل الاتجاه، ومن غير نداء موديل إضافي. توصيل الاستضافة شغّال: rich.css وrich controller المفوض بيتحملوا مع الرد، فـ Table / Original والنسخ والتوسيع شغالة والعرض المختار محفوظ.",
        "sections": {
          "what": "الريندرر المشترك بي emit HTML آمن للردود: القوائم بتترسم كجداول افتراضياً (بسيطة، خطوات، مهام، مقارنة)، والـ block id حتمي، والقائمة الأصلية تفضل في لوحة Original مخفية. الريندرنج متزامن وما بيضيفش نداء موديل ولا طلب ولا تكلفة.",
          "when": "استخدم المساعدة دي لما الرد يورّي جدول لقائمة، أو لما تحب تشوف القائمة الأصلية أو تنسخ نص دقيق.",
          "how": "في البلوك المرسوم اختار Table أو Original؛ الاختيار بيتخزن لكل بلوك تحت shall.rich.views.v1 والاستضافة بترجّعه. أول ما الرد الغني يترسم التطبيق بتحمّل rich.css ويربط ⁦createRichController⁩ مفوض، فأزرار Table / Original ونسخ الجدول ونسخ الخلية والتوسيع وCopy Markdown / Export .md بتشتغل.",
          "prerequisites": "رد مرسوم بالريندرر المشترك. تفضيلات كل بلوك محتاجة Storage شغّال (لو التخزين متعطّل أو تالف بيرجع لـ in-memory افتراضية). والنسخ بيستخدم clipboard adapter بتاع الاستضافة، مع fallback قديم لو async clipboard API مش متاحة.",
          "scope": "بلوك رد واحد في المرة. الـ HTML الخام عمره ما يتفسّر؛ واللينكات بتقبل http أو https أو mailto؛ وcheckboxes المهام تفضل disabled وread-only.",
          "dataDestination": "كل حاجة بتحصل محلياً في الريندرر والمتصفح. مفيش طلب زيادة بيتبعت ولا نداء موديل بيحصل؛ والماركداون الأصلي بيفضل في نفس الرد.",
          "cost": "مفيش تكلفة موديل أو توكنز أو طلب زيادة. الريندرنج حتمي ومحلي.",
          "effect": "القوائم تظهر كجداول متاحة؛ أعمدة المقارنة بتيجي بس من أسماء حقول المصدر الحرفية، والقيم الناقصة فاضية، والعناصر المتداخلة بتتسطّح بأرقام هرمية، والأعمدة الرقمية بتتحاذى لليمين.",
          "success": "الجدول يظهر افتراضياً ولوحة Original بتحتفظ بالقائمة المتداخلة. النسخ بيقرأ نص عادي أو TSV دقيق والماركداون الأصلي بايت ببايت. والـ views المحفوظة بترجع في الريندر الجاي.",
          "undo": "ارجع لـ Table أو Original في أي وقت؛ التفضيلات المحفوظة بتستخدم shall.rich.views.v1 وممكن تتمسح. والنسخ والتصدير عمرهم ما يعيدوا كتابة النص أو يعكسوه.",
          "recovery": "لو النسخ فشل، راجع صلاحية clipboard للصفحة واستخدم Copy Markdown / Export .md على مستوى الرسالة؛ الماركداون الأصلي دايماً موجود. ولو الشريط مش ظاهر، ممكن الرد ما اتقراش بالريندرر الغني.",
          "irreversibility": "القراءة أو العرض مش بتغيّر حاجة دائمة غير تفضيل العرض المحلي لكل بلوك. الـ HTML الخام عمره ما يتنفذ وcheckboxes المهام مش ممكن تتغيّر من المساعدة."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "رد تجريبي فيه تلات أولويات: الريندرر بي emit جدول بعمود Item وشريط Table / Original. والاستضافة بتحمّل rich.css وcreateRichController مع الرد، فالأزرار والنسخ والتوسيع شغالين واختيار العرض محفوظ."
          }
        ]
      }
    }
  },
  'account-security': {
    "articleId": "account-security",
    "slug": "account-security",
    "anchor": "what",
    "locales": {
      "en": {
        "title": "Account security",
        "plainAnswer": "Settings → Account security is the owner-only ledger view of account consent and lifecycle. It shows lifecycle, consent, consent epoch, revocation epoch and revision; every Grant consent, Withdraw consent, Revoke account or Delete account action opens an explicit confirm dialog and needs a recent sign-in.",
        "sections": {
          "what": "The owner-only Account security card reads GET /api/v1/v7/account-security/status and shows Lifecycle, Consent, Consent epoch, Revocation epoch, Revision, revocation subjects and recent audit entries. Status is read on demand; Refresh status is a button and there is no polling.",
          "when": "Use it to review your account consent and lifecycle, before granting or withdrawing consent, and before terminal Revoke account or Delete account.",
          "how": "Open Settings → Account security, press Refresh status, then choose an action. Each action opens a confirmation dialog; read it and press its Confirm button to send confirm:true, expectedRevision and a generated commandId. Nothing is sent on load or auto-submitted.",
          "prerequisites": "An active instance-owner session; Grant consent, Withdraw consent, Revoke account and Delete account also need a session authenticated inside the recent-auth window (default 5 minutes).",
          "scope": "The signed-in owner's own account ledger only. A non-owner sees Owner-only and no live state. Action bodies carry no account id, actor, epoch or reason field.",
          "dataDestination": "Local runtime account-security routes only; status reads and action posts stay on the local host. No model provider or external service is called and nothing is exported.",
          "cost": "No model, token or provider cost. Only local account-security state and its append-only audit ledger are read and written.",
          "effect": "Grant consent advances the consent epoch; Withdraw consent advances both epochs and adds a revocation subject; Revoke account and Delete account are terminal, disable the account and end this session. Server-returned values are displayed verbatim.",
          "success": "The status reloads with a new Revision, updated epochs and a new audit entry, and the dialog closes. A terminal action paints the signed-out terminal landing instead of the card.",
          "undo": "Consent changes are recorded, not edited: grant again or withdraw again to move to the next state. Revoke and Delete are terminal and cannot be undone.",
          "recovery": "403 account-security/recent-auth-required closes the dialog and shows Re-authenticate with Google; re-authenticate, refresh and confirm again. 409 account-security/stale-state re-reads the status and asks you to confirm on the new revision.",
          "irreversibility": "Revoke and Delete are terminal: the account is disabled, the session ends, sign-in is refused and no later grant or withdraw is allowed. Delete leaves a security tombstone, not a data purge."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo owner refreshes Account security, chooses Grant consent, reads the confirmation and confirms; the consent epoch moves from 0 to 1 and a new audit row appears."
          }
        ]
      },
      "ar": {
        "title": "أمان الحساب",
        "plainAnswer": "إعدادات ← أمان الحساب هي عرض السجل للمالك فقط لموافقة الحساب ودورة حياته. بتعرض lifecycle والموافقة وconsent epoch وrevocation epoch والمراجعة؛ وكل إجراء Grant consent أو Withdraw consent أو Revoke account أو Delete account بيفتح حوار تأكيد صريح ومحتاج تسجيل دخول حديث.",
        "sections": {
          "what": "كارت أمان الحساب للمالك فقط بيقرا GET /api/v1/v7/account-security/status وبيعرض Lifecycle وConsent وConsent epoch وRevocation epoch وRevision وrevocation subjects ومدخلات التدقيق الأخيرة. الحالة بتتقرا عند الطلب؛ وRefresh status زرار ومفيش polling.",
          "when": "استخدمه لمراجعة موافقة حسابك ودورة حياته، وقبل منح أو سحب الموافقة، وقبل Revoke account أو Delete account النهائيين.",
          "how": "افتح إعدادات ← أمان الحساب، اضغط Refresh status، وبعدين اختار إجراء. كل إجراء بيفتح حوار تأكيد؛ اقراه واضغط زرار Confirm بتاعه عشان يبعت confirm:true وexpectedRevision وcommandId مولّد. مفيش حاجة بتتبعت عند التحميل أو تلقائياً.",
          "prerequisites": "جلسة مالك نسخة نشطة؛ وGrant consent وWithdraw consent وRevoke account وDelete account كمان محتاجين جلسة اتوثقت جوه نافذة recent-auth (الافتراضي 5 دقايق).",
          "scope": "سجل حساب المالك المسجّل بس. غير المالك بيشوف Owner-only ومفيش حالة حية. جسم الإجراء ما فيهوش account id ولا actor ولا epoch ولا reason.",
          "dataDestination": "مسارات أمان الحساب في الـ runtime المحلي بس؛ قراءة الحالة وإرسال الإجراءات بيفضلوا على الجهاز المحلي. مفيش نداء لمزود أو خدمة خارجية ومفيش حاجة بتتصدّر.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود. اللي بيتقرا ويتكتب هو حالة أمان الحساب المحلية وسجل تدقيقها append-only بس.",
          "effect": "Grant consent بيزيد consent epoch؛ وWithdraw consent بيزيد الاتنين epochs وبيضيف revocation subject؛ وRevoke account وDelete account نهائيين وبيعطّلوا الحساب وينهوا الجلسة دي. قيم السيرفر بتتعرض زي ما رجعت بالظبط.",
          "success": "الحالة بتتعاد بمراجعة جديدة وepochs محدثة ومدخل تدقيق جديد، والحوار بيتقفل. الإجراء النهائي بيرسم شاشة تسجيل الخروج النهائية بدل الكارت.",
          "undo": "تغييرات الموافقة بتتسجل ومش بتتعدّل: اعمل grant تاني أو withdraw تاني عشان تنتقل للحالة الجاية. Revoke وDelete نهائيين ومش ممكن يتراجعوا.",
          "recovery": "403 account-security/recent-auth-required بيقفل الحوار وبيعرض Re-authenticate with Google؛ اعمل re-authentication وrefresh وأكّد تاني. و409 account-security/stale-state بيعيد قراءة الحالة ويطلب منك تأكيد على المراجعة الجديدة.",
          "irreversibility": "Revoke وDelete نهائيين: الحساب بيتعطّل والجلسة بتنتهي وتسجيل الدخول بيترفض ومفيش grant أو withdraw بعده. الحذف بيسيب security tombstone مش مسح بيانات."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "مالك تجريبي بيعمل refresh لأمان الحساب، يختار Grant consent، يقرا التأكيد ويأكّد؛ consent epoch بينتقل من 0 لـ 1 ومدخل تدقيق جديد بيظهر."
          }
        ]
      }
    }
  },
  'account-security-grant-consent': {
    "articleId": "account-security",
    "slug": "account-security",
    "anchor": "grant-consent",
    "locales": {
      "en": {
        "title": "Grant consent",
        "plainAnswer": "Grant consent records explicit consent for this account after a confirmation dialog. The consent epoch increases by one, an audit entry is written, and a recent sign-in is required.",
        "sections": {
          "what": "Grant consent posts POST /api/v1/v7/account-security/consent/grant with confirm:true, the shown expectedRevision and a generated commandId after the dialog Confirm button. It records your explicit consent for this account.",
          "when": "Use it when you want to grant recorded account consent for the first time or after a withdrawal. A terminal account cannot be granted consent.",
          "how": "Open Settings → Account security, press Refresh status, choose Grant consent, read the dialog and press Confirm grant consent. Nothing is sent before that confirm.",
          "prerequisites": "Instance-owner session authenticated inside the recent-auth window (default 5 minutes) and the current status Revision. A non-owner cannot act.",
          "scope": "Only this account's consent ledger row. The body carries no account id, actor, epoch or reason; the server derives the account from the session.",
          "dataDestination": "Local account-security route only. The action is logged in the local append-only audit ledger and makes no external or model call.",
          "cost": "Free; no model, token or provider cost.",
          "effect": "Sets consent granted and increases the consent epoch by one; lifecycle is unchanged and a consent grant audit entry records session identity and server time.",
          "success": "The card reloads the status with the incremented consent epoch and the new audit entry. Granting again is recorded as another explicit transition, not a silent no-op.",
          "undo": "Consent can be withdrawn with Withdraw consent; that also increments the revocation epoch. The original grant audit entry is never rewritten.",
          "recovery": "403 account-security/recent-auth-required needs Re-authenticate with Google and Refresh status before confirming again. 409 account-security/stale-state reloads the state and asks you to confirm on the new revision. A terminal account returns account-security/account-revoked or account-security/account-deleted.",
          "irreversibility": "The audit entry is append-only and cannot be removed. On a revoked or deleted account Grant consent is refused forever; deletion is a security tombstone rather than a data purge."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo owner with consent not recorded confirms Grant consent; the consent epoch goes up by one and a consent-granted audit entry appears."
          }
        ]
      },
      "ar": {
        "title": "Grant consent",
        "plainAnswer": "Grant consent بيسجّل موافقة صريحة للحساب ده بعد حوار تأكيد. consent epoch بيزيد واحد ومدخل تدقيق بيتكتب، ومطلوب تسجيل دخول حديث.",
        "sections": {
          "what": "Grant consent بيبعت POST /api/v1/v7/account-security/consent/grant مع confirm:true وexpectedRevision المعروض وcommandId مولّد بعد زرار Confirm في الحوار. بيسجّل موافقتك الصريحة للحساب ده.",
          "when": "استخدمه لما تحب تسجّل موافقة الحساب لأول مرة أو بعد السحب. الحساب النهائي مينفعش يتعمله grant consent.",
          "how": "افتح إعدادات ← أمان الحساب، اضغط Refresh status، اختار Grant consent، اقرا الحوار واضغط Confirm grant consent. مفيش حاجة بتتبعت قبل التأكيد ده.",
          "prerequisites": "جلسة مالك نسخة اتوثقت جوه نافذة recent-auth (الافتراضي 5 دقايق) والمراجعة الحالية للحالة. غير المالك ما يقدرش يتصرف.",
          "scope": "صف موافقة الحساب ده بس. الجسم ما فيهوش account id ولا actor ولا epoch ولا reason؛ السيرفر بيستخرج الحساب من الجلسة.",
          "dataDestination": "مسار أمان الحساب المحلي بس. الإجراء بيتسجل في سجل التدقيق المحلي append-only ومفيش نداء خارجي أو موديل.",
          "cost": "مجاني؛ مفيش تكلفة موديل أو توكنز أو مزود.",
          "effect": "بيخلي الموافقة granted ويزيد consent epoch واحد؛ دورة الحياة ما بتتغيرش ومدخل تدقيق consent-granted بيسجّل هوية الجلسة ووقت السيرفر.",
          "success": "الكارت بيعيد تحميل الحالة مع consent epoch المزود ومدخل التدقيق الجديد. المنح تاني بيتسجل كانتقال صريح تاني، مش no-op صامت.",
          "undo": "الموافقة ممكن تتسحب بـ Withdraw consent؛ وده كمان بيزيد revocation epoch. مدخل المنح الأصلي عمره ما بيتعاد كتابته.",
          "recovery": "403 account-security/recent-auth-required محتاج Re-authenticate with Google وRefresh status قبل التأكيد تاني. و409 account-security/stale-state بيعيد تحميل الحالة ويطلب تأكيد على المراجعة الجديدة. الحساب النهائي بيرجع account-security/account-revoked أو account-security/account-deleted.",
          "irreversibility": "مدخل التدقيق append-only ومش ممكن يتشال. على حساب revoked أو deleted، Grant consent بيترفض للأبد؛ والحذف security tombstone مش مسح بيانات."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "مالك تجريبي موافقته مش مسجلة بيأكّد Grant consent؛ consent epoch بيزيد واحد ومدخل تدقيق consent-granted بيظهر."
          }
        ]
      }
    }
  },
  'account-security-withdraw-consent': {
    "articleId": "account-security",
    "slug": "account-security",
    "anchor": "withdraw-consent",
    "locales": {
      "en": {
        "title": "Withdraw consent",
        "plainAnswer": "Withdraw consent withdraws recorded account consent after a confirmation dialog. The consent epoch and revocation epoch each increase by one and a revocation subject is added to the ledger; a recent sign-in is required.",
        "sections": {
          "what": "Withdraw consent posts POST /api/v1/v7/account-security/consent/withdraw after the dialog's Confirm withdraw consent button, adding a consent revocation subject and recording the withdrawal.",
          "when": "Use it to withdraw recorded consent for this account. A terminal account cannot withdraw because it is already revoked or deleted.",
          "how": "Open Settings → Account security, press Refresh status, choose Withdraw consent, read the dialog and press Confirm withdraw consent. Nothing is sent before confirm.",
          "prerequisites": "Owner session authenticated inside the recent-auth window (default 5 minutes), current status Revision and an active, non-terminal account.",
          "scope": "This account's own consent ledger entry only; no account id, actor, epoch or reason is sent.",
          "dataDestination": "Local account-security route only; the change is appended to the local audit ledger. No network provider or model call.",
          "cost": "Free; no model or provider charge.",
          "effect": "Withdraws consent, increments both the consent epoch and the revocation epoch by one and adds a consent revocation subject to the ledger. It does not revoke the account or change lifecycle to revoked.",
          "success": "The card reloads with both epochs incremented, the new revocation subject and audit entry; the dialog closes.",
          "undo": "Grant consent again to record a later grant; history stays append-only. Withdraw is not reversible as an edit of old entries.",
          "recovery": "403 account-security/recent-auth-required shows Re-authenticate with Google and Refresh status; re-authenticate then confirm again. 409 account-security/stale-state reloads the new revision. A terminal account is refused with account-revoked or account-deleted.",
          "irreversibility": "The new epoch and revocation subject stay recorded; past audit entries are never rewritten. Withdrawing consent alone is not terminal — Revoke account and Delete account are."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo owner confirms Withdraw consent: both epochs increase by one, a consent revocation subject appears and the lifecycle stays active."
          }
        ]
      },
      "ar": {
        "title": "Withdraw consent",
        "plainAnswer": "Withdraw consent بيسحب موافقة الحساب المسجلة بعد حوار تأكيد. consent epoch وrevocation epoch كل واحد بيزيد واحد وبيتضاف revocation subject للسجل؛ ومطلوب تسجيل دخول حديث.",
        "sections": {
          "what": "Withdraw consent بيبعت POST /api/v1/v7/account-security/consent/withdraw بعد زرار Confirm withdraw consent في الحوار، وبيضيف consent revocation subject وبيسجّل السحب.",
          "when": "استخدمه لسحب الموافقة المسجلة للحساب ده. الحساب النهائي ما يقدرش يسحب لأنه بالفعل revoked أو deleted.",
          "how": "افتح إعدادات ← أمان الحساب، اضغط Refresh status، اختار Withdraw consent، اقرا الحوار واضغط Confirm withdraw consent. مفيش حاجة بتتبعت قبل التأكيد.",
          "prerequisites": "جلسة مالك اتوثقت جوه نافذة recent-auth (الافتراضي 5 دقايق)، والمراجعة الحالية للحالة، وحساب نشط وغير نهائي.",
          "scope": "صف موافقة الحساب ده بس؛ مفيش account id ولا actor ولا epoch ولا reason بيتبعتوا.",
          "dataDestination": "مسار أمان الحساب المحلي بس؛ التغيير بيتضاف لسجل التدقيق المحلي. مفيش نداء شبكة لمزود أو موديل.",
          "cost": "مجاني؛ مفيش تكلفة موديل أو مزود.",
          "effect": "بيسحب الموافقة، وييزيد consent epoch وrevocation epoch كل واحد واحد، ويضيف consent revocation subject للسجل. مش بيبطل الحساب ولا يغيّر دورة الحياة لـ revoked.",
          "success": "الكارت بيعيد التحميل مع الاتنين epochs مزودين والـ revocation subject ومدخل التدقيق الجديد؛ والحوار بيتقفل.",
          "undo": "اعمل Grant consent تاني عشان تسجّل منح لاحق؛ التاريخ يفضل append-only. السحب مش قابل للعكس كتعديل على مدخلات قديمة.",
          "recovery": "403 account-security/recent-auth-required بيعرض Re-authenticate with Google وRefresh status؛ اعمل re-authentication وبعدين أكّد تاني. و409 account-security/stale-state بيعيد تحميل المراجعة الجديدة. الحساب النهائي بيترفض بـ account-revoked أو account-deleted.",
          "irreversibility": "الـ epoch الجديد والـ revocation subject بيفضلوا مسجلين؛ ومدخلات التدقيق القديمة عمرها ما بتتعاد كتابتها. سحب الموافقة لوحده مش نهائي — Revoke account وDelete account هما النهائيين."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "مالك تجريبي بيأكّد Withdraw consent: الاتنين epochs بيزيدوا واحد، وconsent revocation subject بيظهر، ودورة الحياة تفضل active."
          }
        ]
      }
    }
  },
  'account-security-revoke': {
    "articleId": "account-security",
    "slug": "account-security",
    "anchor": "revoke-delete",
    "locales": {
      "en": {
        "title": "Revoke account",
        "plainAnswer": "Revoke account is terminal. It sets lifecycle revoked, increments the revocation epoch, disables the account and ends this session; consent can no longer be granted or withdrawn. A recent sign-in is required.",
        "sections": {
          "what": "Revoke account posts POST /api/v1/v7/account-security/revoke after the Confirm revoke account dialog. It is a terminal lifecycle transition.",
          "when": "Use it only when you intend to end this account's security lifecycle. It cannot be undone and the account can no longer sign in.",
          "how": "Open Settings → Account security, press Refresh status, choose Revoke account, read that revocation is terminal, then press Confirm revoke account. Nothing is sent before that confirm.",
          "prerequisites": "Owner session authenticated inside the recent-auth window (default 5 minutes), current status Revision and an account that is not already terminal.",
          "scope": "This account's security lifecycle only. No account id, actor, epoch or reason is sent; the server derives the account from the session.",
          "dataDestination": "Local account-security route only; a private audit entry is appended locally. No external service, provider or model is called.",
          "cost": "Free; no model or provider charge.",
          "effect": "Lifecycle becomes revoked, the revocation epoch increases by one, the account is disabled and this session ends. No further account-security action is available.",
          "success": "The dialog closes and this browser returns to the terminal signed-out landing 'Account revoked' with a disabled Sign-in disabled button. Later requests with this session are refused.",
          "undo": "There is no undo. Revoked is terminal, consent cannot be granted or withdrawn again, and the audit and revocation records stay permanent. Delete may still follow if the lifecycle allows it.",
          "recovery": "403 account-security/recent-auth-required asks you to Re-authenticate with Google, Refresh status and confirm again. 409 account-security/stale-state reloads the new revision. A revoked session returns to the terminal signed-out screen, not Owner-only.",
          "irreversibility": "Revoke is terminal and cannot be reversed. The account state row is permanent, the revocation stays recorded and the account can no longer sign in."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo owner confirms Revoke account; the lifecycle becomes revoked, the revocation epoch goes up by one and the browser shows the terminal Account revoked sign-in-disabled screen."
          }
        ]
      },
      "ar": {
        "title": "Revoke account",
        "plainAnswer": "Revoke account نهائي. بيخلي دورة الحياة revoked ويزيد revocation epoch ويعطّل الحساب وينهي الجلسة دي؛ والموافقة ما ينفعش تتgrant أو تتwithdraw بعد كده. ومطلوب تسجيل دخول حديث.",
        "sections": {
          "what": "Revoke account بيبعت POST /api/v1/v7/account-security/revoke بعد حوار Confirm revoke account. ده انتقال نهائي لدورة الحياة.",
          "when": "استخدمه بس لما تكون قاصد تنهي دورة حياة أمان الحساب ده. ما ينفعش يتراجع والحساب ما يقدرش يسجل دخول تاني.",
          "how": "افتح إعدادات ← أمان الحساب، اضغط Refresh status، اختار Revoke account، اقرا إن الإبطال نهائي، وبعدين اضغط Confirm revoke account. مفيش حاجة بتتبعت قبل التأكيد.",
          "prerequisites": "جلسة مالك اتوثقت جوه نافذة recent-auth (الافتراضي 5 دقايق)، والمراجعة الحالية للحالة، وحساب مش نهائي بالفعل.",
          "scope": "دورة حياة أمان الحساب ده بس. مفيش account id ولا actor ولا epoch ولا reason بيتبعتوا؛ السيرفر بيستخرج الحساب من الجلسة.",
          "dataDestination": "مسار أمان الحساب المحلي بس؛ مدخل تدقيق خاص بيتضاف محلياً. مفيش نداء لخدمة خارجية أو مزود أو موديل.",
          "cost": "مجاني؛ مفيش تكلفة موديل أو مزود.",
          "effect": "دورة الحياة تبقى revoked، وrevocation epoch بيزيد واحد، والحساب بيتعطّل والجلسة دي بتنتهي. مفيش إجراء أمان حساب تاني متاح.",
          "success": "الحوار بيتقفل والمتصفح ده بيرجع لشاشة تسجيل الخروج النهائية «Account revoked» مع زرار Sign-in disabled معطّل. الطلبات الجاية بالجلسة دي بتترفض.",
          "undo": "مفيش تراجع. revoked نهائي، والموافقة ما ينفعش تتgrant أو تتwithdraw تاني، وسجلات التدقيق والإبطال بتفضل دائمة. Delete ممكن يتبع لو دورة الحياة بتسمح.",
          "recovery": "403 account-security/recent-auth-required بيطلب Re-authenticate with Google وRefresh status وتأكيد تاني. و409 account-security/stale-state بيعيد تحميل المراجعة الجديدة. الجلسة المبُطلة بترجع لشاشة الخروج النهائية مش Owner-only.",
          "irreversibility": "Revoke نهائي ومش ممكن يتعكس. صف حالة الحساب دائم والإبطال بيفضل مسجل والحساب ما يقدرش يسجل دخول تاني."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "مالك تجريبي بيأكّد Revoke account؛ دورة الحياة تبقى revoked وrevocation epoch يزيد واحد والمتصفح يورّي شاشة Account revoked النهائية اللي فيها تسجيل الدخول معطّل."
          }
        ]
      }
    }
  },
  'account-security-delete': {
    "articleId": "account-security",
    "slug": "account-security",
    "anchor": "revoke-delete",
    "locales": {
      "en": {
        "title": "Delete account",
        "plainAnswer": "Delete account is terminal. It sets lifecycle deleted, increments the revocation epoch, disables the account and ends this session. It leaves a security tombstone, not a data purge; a recent sign-in is required.",
        "sections": {
          "what": "Delete account posts POST /api/v1/v7/account-security/delete after the Confirm delete account dialog. It is a terminal lifecycle transition.",
          "when": "Use it only when you intend to end this account permanently. It cannot be undone and the account can no longer sign in.",
          "how": "Open Settings → Account security, press Refresh status, choose Delete account, read that deletion is terminal and is not a data purge, then press Confirm delete account. Nothing is sent before that confirm.",
          "prerequisites": "Owner session authenticated inside the recent-auth window (default 5 minutes), current status Revision and an account that is not already terminal.",
          "scope": "This account's security lifecycle only. No account id, actor, epoch or reason is sent; the server derives the account from the session.",
          "dataDestination": "Local account-security route only; a private audit entry is appended locally. No external service, provider or model is called.",
          "cost": "Free; no model or provider charge.",
          "effect": "Lifecycle becomes deleted, the revocation epoch increases by one, the account is disabled and this session ends. Ledger history, audit records and other records are kept.",
          "success": "The dialog closes and this browser returns to the terminal signed-out landing 'Account deleted' with a disabled Sign-in disabled button and the tombstone explanation.",
          "undo": "There is no undo and no self-service undelete. Deleting does not erase ledger history; it ends sign-in and rejects all later account-security actions.",
          "recovery": "403 account-security/recent-auth-required asks you to Re-authenticate with Google, Refresh status and confirm again. 409 account-security/stale-state reloads the new revision. A deleted session returns to the terminal signed-out screen, not Owner-only.",
          "irreversibility": "Delete is terminal and cannot be undone. It is a security tombstone, not a data purge: ledger history and audit records are kept, the account state row is permanent and the account can no longer sign in."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo owner confirms Delete account; the lifecycle becomes deleted, the revocation epoch goes up by one and the terminal Account deleted screen says audit records are kept."
          }
        ]
      },
      "ar": {
        "title": "Delete account",
        "plainAnswer": "Delete account نهائي. بيخلي دورة الحياة deleted ويزيد revocation epoch ويعطّل الحساب وينهي الجلسة دي. بيسيب security tombstone مش مسح بيانات؛ ومطلوب تسجيل دخول حديث.",
        "sections": {
          "what": "Delete account بيبعت POST /api/v1/v7/account-security/delete بعد حوار Confirm delete account. ده انتقال نهائي لدورة الحياة.",
          "when": "استخدمه بس لما تكون قاصد تنهي الحساب ده نهائياً. ما ينفعش يتراجع والحساب ما يقدرش يسجل دخول تاني.",
          "how": "افتح إعدادات ← أمان الحساب، اضغط Refresh status، اختار Delete account، اقرا إن الحذف نهائي ومش مسح بيانات، وبعدين اضغط Confirm delete account. مفيش حاجة بتتبعت قبل التأكيد.",
          "prerequisites": "جلسة مالك اتوثقت جوه نافذة recent-auth (الافتراضي 5 دقايق)، والمراجعة الحالية للحالة، وحساب مش نهائي بالفعل.",
          "scope": "دورة حياة أمان الحساب ده بس. مفيش account id ولا actor ولا epoch ولا reason بيتبعتوا؛ السيرفر بيستخرج الحساب من الجلسة.",
          "dataDestination": "مسار أمان الحساب المحلي بس؛ مدخل تدقيق خاص بيتضاف محلياً. مفيش نداء لخدمة خارجية أو مزود أو موديل.",
          "cost": "مجاني؛ مفيش تكلفة موديل أو مزود.",
          "effect": "دورة الحياة تبقى deleted، وrevocation epoch بيزيد واحد، والحساب بيتعطّل والجلسة دي بتنتهي. سجل ledger والتدقيق والسجلات التانية بيفضلوا.",
          "success": "الحوار بيتقفل والمتصفح ده بيرجع لشاشة تسجيل الخروج النهائية «Account deleted» مع زرار Sign-in disabled معطّل وشرح الـ tombstone.",
          "undo": "مفيش تراجع ومفيش undelete ذاتي. الحذف ما بيمسحش سجل ledger؛ بينهي تسجيل الدخول ويرفض كل إجراءات أمان الحساب الجاية.",
          "recovery": "403 account-security/recent-auth-required بيطلب Re-authenticate with Google وRefresh status وتأكيد تاني. و409 account-security/stale-state بيعيد تحميل المراجعة الجديدة. الجلسة المحذوفة بترجع لشاشة الخروج النهائية مش Owner-only.",
          "irreversibility": "Delete نهائي ومش ممكن يتعكس. هو security tombstone مش مسح بيانات: سجل ledger والتدقيق بيفضلوا، وصف حالة الحساب دائم والحساب ما يقدرش يسجل دخول تاني."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "مالك تجريبي بيأكّد Delete account؛ دورة الحياة تبقى deleted وrevocation epoch يزيد واحد وشاشة Account deleted النهائية بتقول إن سجلات التدقيق بتبقى."
          }
        ]
      }
    }
  },
  'account-security-recent-auth': {
    "articleId": "account-security",
    "slug": "account-security",
    "anchor": "status-and-recent-auth",
    "locales": {
      "en": {
        "title": "Recent sign-in required",
        "plainAnswer": "Account security actions need a browser session authenticated inside the recent-auth window (default 5 minutes). If the server answers 403 account-security/recent-auth-required, re-authenticate with Google, press Refresh status and confirm again; nothing changed.",
        "sections": {
          "what": "The action routes require the account session to have authenticated inside the recent-auth window; the default window is 5 minutes and the card shows it when satisfied. An older session gets 403 account-security/recent-auth-required.",
          "when": "Use this when a Grant consent, Withdraw consent, Revoke account or Delete account dialog closes with Recent sign-in required, or you expect the session to be too old.",
          "how": "Press Re-authenticate with Google, complete the sign-in, return and press Refresh status. Then choose the action again and press its Confirm button; nothing is sent automatically after refresh.",
          "prerequisites": "The card is owner-only; re-authentication must complete in this browser for the same account. A terminal account cannot re-authenticate and shows the terminal signed-out landing.",
          "scope": "Only the freshness of this browser session. The window applies to account-security actions; it is separate from local screen auto-lock, which hides the workspace but does not end the server session.",
          "dataDestination": "The runtime checks the session on the local account-security route. Re-authentication uses the configured Google sign-in; no model provider is called.",
          "cost": "Free; no model or provider charge.",
          "effect": "Nothing changes until a fresh session confirms an action. The failed action wrote nothing and the dialog was closed.",
          "success": "After re-authentication and Refresh status the card loads with the current Revision, and a new confirmation dialog can send that revision.",
          "undo": "There is nothing to undo: the refused request wrote no state. The previous action can be chosen again after refreshing.",
          "recovery": "If Refresh status still shows the re-auth guidance, re-authenticate again; a 409 account-security/stale-state means re-read and confirm the new revision. Do not retry the old dialog blindly.",
          "irreversibility": "Re-authentication itself changes nothing; any later confirm carries the same terminal consequences as the chosen action."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A demo owner's old session presses Delete account; the dialog closes with Recent sign-in required. After Re-authenticate with Google and Refresh status, the confirm is shown again and nothing was deleted before that."
          }
        ]
      },
      "ar": {
        "title": "تسجيل الدخول الحديث مطلوب",
        "plainAnswer": "إجراءات أمان الحساب محتاجة جلسة متصفح اتوثقت جوه نافذة recent-auth (الافتراضي 5 دقايق). لو السيرفر رد 403 account-security/recent-auth-required، اعمل re-authentication بـ Google ثم اضغط Refresh status وأكّد تاني؛ مفيش حاجة اتغيرت.",
        "sections": {
          "what": "مسارات الإجراءات بتطلب إن جلسة الحساب تكون اتوثقت جوه نافذة recent-auth؛ النافذة الافتراضية 5 دقايق والكارت بيوريها لما تكون متحققة. الجلسة الأقدم بترجع 403 account-security/recent-auth-required.",
          "when": "استخدم ده لما حوار Grant consent أو Withdraw consent أو Revoke account أو Delete account يتقفل برسالة Recent sign-in required، أو لما تتوقع إن الجلسة قديمة.",
          "how": "اضغط Re-authenticate with Google، كمّل تسجيل الدخول، ارجع واضغط Refresh status. بعدين اختار الإجراء تاني واضغط زرار Confirm بتاعه؛ مفيش حاجة بتتبعت تلقائياً بعد الـ refresh.",
          "prerequisites": "الكارت للمالك بس؛ الـ re-authentication لازم تكمل في المتصفح ده لنفس الحساب. الحساب النهائي ما يقدرش يعمل re-authentication وبيورّي شاشة تسجيل الخروج النهائية.",
          "scope": "حداثة جلسة المتصفح دي بس. النافذة بتطبق على إجراءات أمان الحساب؛ وهي منفصلة عن القفل التلقائي المحلي للشاشة، اللي بيخفي مساحة العمل بس ومش بينهي جلسة السيرفر.",
          "dataDestination": "الـ runtime بيتحقق من الجلسة على مسار أمان الحساب المحلي. الـ re-authentication بتستخدم Google sign-in المضبوط؛ مفيش نداء لمزود موديل.",
          "cost": "مجاني؛ مفيش تكلفة موديل أو مزود.",
          "effect": "مفيش حاجة بتتغير لحد ما جلسة حديثة تأكّد إجراء. الإجراء الفاشل ما كتبش حاجة والحوار اتقفل.",
          "success": "بعد الـ re-authentication وRefresh status الكارت بيتحمّل بالمراجعة الحالية، وحوار تأكيد جديد يقدر يبعت المراجعة دي.",
          "undo": "مفيش حاجة تتراجع: الطلب المرفوض ما كتبش حالة. الإجراء السابق ممكن يتختار تاني بعد الـ refresh.",
          "recovery": "لو Refresh status لسه بيورّي إرشاد الـ re-auth، اعمل re-authentication تاني؛ و409 account-security/stale-state معناه اقرا الحالة تاني وأكّد المراجعة الجديدة. ما تعيدش الحوار القديم على العمياني.",
          "irreversibility": "الـ re-authentication نفسها ما بتغيّرش حاجة؛ أي تأكيد بعد كده بياخد نفس نهاية الإجراء المختار النهائية."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "جلسة قديمة لمـالك تجريبي بتضغط Delete account؛ الحوار بيتقفل برسالة Recent sign-in required. بعد Re-authenticate with Google وRefresh status التأكيد بيظهر تاني ومفيش حاجة اتحذفت قبل كده."
          }
        ]
      }
    }
  },
  'account-security-terminal': {
    "articleId": "account-security",
    "slug": "account-security",
    "anchor": "terminal-signed-out",
    "locales": {
      "en": {
        "title": "Terminal signed-out state",
        "plainAnswer": "After a terminal Revoke account or Delete account, this browser shows the signed-out terminal landing: sign-in is disabled for the account, workspace memory is cleared, polling stops and later requests with that session are refused. It is not an ordinary Sign out.",
        "sections": {
          "what": "The terminal signed-out landing shows 'Account revoked' or 'Account deleted', 'You have been signed out. Sign-in is disabled for this account.', a disabled Sign-in disabled button and, for deleted, that records are kept as a security tombstone. An inactive or suspended refusal shows 'Account not active' separately.",
          "when": "Use this when a revoke or delete action ends the session, or a later request answers 403 principal/inactive with accountTerminal; an ordinary local Sign out does not lead here.",
          "how": "There is no action to take on the terminal screen: sign-in is disabled. Use Connection diagnostics for the connection only. Another account can sign in only after this browser state is cleared; this browser cannot sign this account in again.",
          "prerequisites": "A revoked or deleted lifecycle state, or an inactive account refused by the runtime; the terminal response included accountTerminal.",
          "scope": "This browser's signed-in view only; the terminal state is the account's server-side lifecycle and cannot be reversed by reloading, clearing local storage or retrying.",
          "dataDestination": "No workspace, project, conversation or queue count is loaded for a terminal session. The browser keeps no previous account workspace in memory and clears local account mirrors and drafts.",
          "cost": "Free; no model or provider charge.",
          "effect": "Workspace memory is cleared, polling stops, the route is replaced with /v3 and the sign-in button is disabled. The account is disabled and the same session is refused on the next request.",
          "success": "The landing names the exact terminal state (Account revoked or Account deleted) with the bilingual copy, and no workspace data is painted.",
          "undo": "No reload or retry reopens the account. There is no self-service reactivation or undelete; revoked and deleted are permanent security states.",
          "recovery": "If the screen says Account not active instead, that is an inactive/suspended refusal and the instance owner should be contacted. For revoked or deleted, only a new account can sign in; Connection diagnostics does not restore access.",
          "irreversibility": "The terminal state is permanent: sign-in is disabled, later requests are refused and consent can no longer be granted or withdrawn. Delete is a tombstone, not a data purge."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "After a demo owner confirms Delete account, the browser shows Account deleted with a disabled Sign-in disabled button and clears the workspace; reloading the old session is refused, not shown as Owner-only."
          }
        ]
      },
      "ar": {
        "title": "حالة تسجيل الخروج النهائية",
        "plainAnswer": "بعد Revoke account أو Delete account النهائي، المتصفح ده بيورّي شاشة تسجيل الخروج النهائية: تسجيل الدخول معطّل للحساب، وذاكرة مساحة العمل بتتمسح، والـ polling بيوقف، والطلبات الجاية بالجلسة دي بتترفض. دي مش Sign out عادي.",
        "sections": {
          "what": "شاشة تسجيل الخروج النهائية بتورّي «Account revoked» أو «Account deleted»، و«You have been signed out. Sign-in is disabled for this account.»، وزرار Sign-in disabled معطّل، وفي حالة الحذف إن السجلات محفوظة كـ security tombstone. رفض inactive أو suspended بيعرض «Account not active» لوحده.",
          "when": "استخدم ده لما إجراء revoke أو delete ينهي الجلسة، أو لما طلب لاحق بيرجع 403 principal/inactive مع accountTerminal؛ الـ Sign out المحلي العادي مش بيودّي هنا.",
          "how": "مفيش إجراء تعمله على الشاشة النهائية: تسجيل الدخول معطّل. استخدم Connection diagnostics للاتصال بس. حساب تاني يقدر يسجل دخول بس بعد ما حالة المتصفح دي تتمسح؛ والمتصفح ده ما يقدرش يسجّل الحساب ده تاني.",
          "prerequisites": "حالة دورة حياة revoked أو deleted، أو حساب inactive رفضه الـ runtime؛ والرد النهائي كان فيه accountTerminal.",
          "scope": "عرض تسجيل الدخول في المتصفح ده بس؛ الحالة النهائية هي دورة حياة الحساب على السيرفر ومش ممكن تتغير بعمل reload أو مسح local storage أو إعادة المحاولة.",
          "dataDestination": "مفيش مساحة عمل أو مشروع أو محادثة أو عدّ طابور بيتحمّل لجلسة نهائية. المتصفح ما بيحتفظش بمساحة عمل حساب سابق في الذاكرة وبيمسح account mirrors والمسودات المحلية.",
          "cost": "مجاني؛ مفيش تكلفة موديل أو مزود.",
          "effect": "ذاكرة مساحة العمل بتتمسح، والـ polling بيوقف، والمسار بيتغير لـ /v3 وزرار تسجيل الدخول بيتعطّل. الحساب بيتعطّل ونفس الجلسة بتترفض في الطلب الجاي.",
          "success": "الشاشة بتسمّي الحالة النهائية بالظبط (Account revoked أو Account deleted) بالنص المترجم، ومفيش بيانات مساحة عمل بتترسم.",
          "undo": "مفيش reload أو إعادة محاولة بيفتح الحساب تاني. مفيش reactivation أو undelete ذاتي؛ revoked وdeleted حالات أمان دائمة.",
          "recovery": "لو الشاشة بتقول Account not active بدل كده، ده رفض inactive أو suspended والمفروض تتواصل مع مالك النسخة. لـ revoked أو deleted، حساب جديد بس هو اللي يقدر يسجل دخول؛ وConnection diagnostics مش بيسترجع الوصول.",
          "irreversibility": "الحالة النهائية دائمة: تسجيل الدخول معطّل والطلبات الجاية بتترفض والموافقة ما ينفعش تتgrant أو تتwithdraw. الحذف tombstone مش مسح بيانات."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "بعد ما مالك تجريبي يأكّد Delete account، المتصفح بيورّي Account deleted مع زرار Sign-in disabled معطّل وبيمسح مساحة العمل؛ وإعادة تحميل الجلسة القديمة بتترفض مش بتتعرض كـ Owner-only."
          }
        ]
      }
    }
  },
  'power-panel':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "what",
    "locales": {
      "en": {
        "title": "Device Power & Recovery",
        "plainAnswer": "Device Power & Recovery is the read-only Remote Control panel for a readiness report, backed by the owner-only GET /api/v1/v7/power-recovery/readiness route. It is wired: the pure synthetic model, the read-only route and the panel exist. Facts are server-injected only; no probe, command or real device, power, battery, relay or network action runs.",
        "sections": {
          "what": "The panel is the shipped Remote Control → Device Power & Recovery read-only surface. It reads the owner-only GET /api/v1/v7/power-recovery/readiness route on open, on explicit Refresh, and when the current view reloads (for example on a project/workspace or route change, or same-view re-entry); there is no polling timer. Both repaint only from server-injected facts (createApp powerRecoveryInput); absent input stays all-untested. The pure, zero-import synthetic model packages/shall-product/src/powerRecovery.js evaluates the injected facts/evidence: readiness report, seven honest states, capability gates, thresholds/watchdog, workload transfer and the per-model matrix. There is no scheduler, no power action and no live probe.",
          "when": "Read this to understand what the read-only panel can show and what it refuses. Use the Article link for the full contract; there is no wake, power, sleep, restart, shutdown or transfer button in this build.",
          "how": "Read the Help Center article and its sections; opening help changes nothing. On Remote Control the panel issues a GET on open, another on explicit Refresh, and again when the current view reloads (for example on a project/workspace or route change, or same-view re-entry); there is no timer or polling. It never sends facts, a clock, an owner or an action. The readiness report is read-only. Command gates (explicit opt-in, scoped authorization, step-up where required, drain, expiry, dedupe/replay protection, audit and rate limits) are evaluated by the pure model only; no code executes a grant and no command is a clickable action today.",
          "prerequisites": "None for reading this help. The panel requires the instance owner: a signed-out caller is not sent a request and a signed-in non-owner is blocked without one. Readiness uses only server-injected host facts and evidence; a future command would need an explicit opt-in, the one-time pairing and scopes inherited from Remote Control, issuer+subject account match, proven capability readiness and an allowed state.",
          "scope": "The model covers only a paired desktop/mobile device path and per-device/workspace power scopes. It cannot bypass login or FileVault, cannot force a power cut and never acts on an unpaired device, another account's device or an unproven capability.",
          "dataDestination": "The only read is the owner-only GET /api/v1/v7/power-recovery/readiness route. The pure module is local and injected-data only; it performs no probe, no external network call and writes no storage. No real device, power, relay, battery or account state is read or changed.",
          "cost": "No model, token, provider or billing cost. Help is documentation only and performs no action.",
          "effect": "Nothing changes today. The read-only panel and route return read-only JSON reports (syntheticOnly:true, probesPerformed:false) and never execute a grant. The pure evaluator's sub-reports are frozen server-side, but the route's HTTP JSON response body is a plain cloned object and the browser's JSON.parse data is not frozen.",
          "success": "Success for this slice is the read-only panel and owner route plus the embedded contextual help: all 101 pure entries are embedded, 36 of the 39 PWR ids are wired to rendered hooks and 3 (thresholds, transfer, account-isolation) are embedded but unmapped in this slice. No wake, command or real action success is claimed, and the H08 inventory remains RED at 1039 controls / 997 hooked / 42 missing.",
          "undo": "There is nothing to undo: no real action runs. The model never mutates caller input, and the audit/ledger is returned as new data only.",
          "recovery": "If a message says unsupported or untested, the reason is in the injected facts or missing matching hardware evidence; it never self-promotes. No real recovery action is offered by this build.",
          "irreversibility": "No irreversible action exists here. Commands and destructive capabilities are gates with an expiring single-use grant object only; nothing executes it."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A reviewer opens Remote Control → Device Power & Recovery and sees the read-only panel: a GET to /api/v1/v7/power-recovery/readiness paints the verdict, 12 readiness checks and 9 capability rows from server-injected facts. With no facts injected every check stays untested; Refresh re-reads the same route and no wake, power or device action is offered."
          }
        ]
      },
      "ar": {
        "title": "تعافي الطاقة والجهاز",
        "plainAnswer": "لوحة ⁨Device⁩ ⁨Power⁩ & ⁨Recovery⁩ هي لوحة ⁨Remote⁩ ⁨Control⁩ للقراءة فقط لتقرير الجاهزية، وليها ⁨route⁩ للمالك بس ⁨GET /api/v1/v7/power-recovery/readiness⁩. اللوحة موصولة: النموذج الاصطناعي النقي والـ ⁨route⁩ واللوحة موجودين. الـ ⁨facts⁩ محقونة من السيرفر بس؛ ومفيش فحص ولا أمر ولا أي فعل حقيقي على الجهاز أو الطاقة أو البطارية أو المرحّل أو الشبكة.",
        "sections": {
          "what": "اللوحة هي واجهة ⁨Remote⁩ ⁨Control⁩ → ⁨Device⁩ ⁨Power⁩ & ⁨Recovery⁩ للقراءة فقط المتشحنة. بتقرا ⁨route⁩ المالك بس ⁨GET /api/v1/v7/power-recovery/readiness⁩ أول ما تفتح، ولما تدوس ⁨Refresh⁩، ولما العرض الحالي يعيد التحميل (مثلًا تغيير مشروع/مساحة عمل أو ⁨route⁩، أو إعادة الدخول لنفس العرض)؛ مفيش مؤقت ⁨polling⁩. الاتنين بيرسموا من ⁨facts⁩ محقونة من السيرفر بس (⁨createApp powerRecoveryInput⁩)؛ ومن غير حقن كل الفحوصات تفضل ⁨untested⁩. النموذج الاصطناعي النقي من غير ⁨import⁩ ⁨packages/shall-product/src/powerRecovery.js⁩ بيقيّم الـ ⁨facts/evidence⁩ المحقونة: تقرير جاهزية، 7 حالات أمينة، بوابات القدرات، ⁨thresholds/watchdog⁩، نقل عبء العمل، ومصفوفة لكل موديل. مفيش ⁨scheduler⁩ ولا أمر طاقة ولا فحص حي.",
          "when": "اقرا ده عشان تفهم اللي اللوحة للقراءة فقط تقدر تعرضه واللي بيرفضه. استخدم رابط المقال للعقد الكامل؛ مفيش زرار إيقاظ أو طاقة أو سكون أو إعادة تشغيل أو إيقاف أو نقل في الإصدار ده.",
          "how": "اقرا مقال مركز المساعدة وأقسامه؛ فتح المساعدة ما بيغيّرش حاجة. في ⁨Remote⁩ ⁨Control⁩ اللوحة بتعمل ⁨GET⁩ لما تفتح، ومرة تانية لما تدوس ⁨Refresh⁩، ومرة كمان لما العرض الحالي يعيد التحميل (مثلًا تغيير مشروع/مساحة عمل أو ⁨route⁩، أو إعادة الدخول لنفس العرض)؛ مفيش مؤقت ولا ⁨polling⁩. وعمرها ما تبعت ⁨facts⁩ أو ساعة أو مالك أو طلب أمر. تقرير الجاهزية للقراءة فقط. بوابات الأوامر (⁨opt-in⁩ صريح و⁨auth⁩ مقيّد بالنطاق و⁨step-up⁩ حيث مطلوب و⁨drain⁩ و⁨expiry⁩ وحماية تكرار/⁨replay⁩ وتدقيق وحدود معدل) النموذج النقي بس هو اللي بيقيّمها؛ مفيش كود بينفذ الـ ⁨grant⁩ ومفيش أمر زرار قابل للضغط النهارده.",
          "prerequisites": "مفيش حاجة عشان تقرا المساعدة دي. اللوحة للمالك بس: المتصل غير المسجل بيتبعتلهش طلب، وغير المالك المسجل بيتبلوك من غير طلب. الجاهزية بتاخد ⁨facts⁩ وأدلة محقونة من السيرفر بس؛ والأمر مستقبلًا هيحتاج ⁨opt-in⁩ صريح، والإقران أحادي الاستخدام والنطاقات الموروثة من ⁨Remote⁩ ⁨Control⁩، وتطابق حساب ⁨issuer⁩+⁨subject⁩، وجاهزية قدرة مثبتة، وحالة مسموحة.",
          "scope": "النموذج يغطي مسار جهاز سطح مكتب/موبايل مقترن ونطاقات طاقة لكل جهاز/مساحة عمل. ما يقدرش يتخطى تسجيل الدخول أو ⁨FileVault⁩، ولا يقطع الكهرباء قسريًا، وعمره ما بيشتغل على جهاز غير مقترن أو جهاز حساب تاني أو قدرة غير مثبتة.",
          "dataDestination": "القراءة الوحيدة هي ⁨GET /api/v1/v7/power-recovery/readiness⁩ المحلي للمالك بس. الموديول النقي محلي وببيانات محقونة بس؛ مفيش فحص ولا نداء شبكة خارجي ولا كتابة تخزين. مفيش حالة جهاز أو طاقة أو مرحّل أو بطارية أو حساب حقيقية بتتقرا أو تتغير.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة. المساعدة توثيق بس وما بتنفذش أي إجراء.",
          "effect": "مفيش حاجة بتتغير النهارده. اللوحة والـ ⁨route⁩ للقراءة فقط بيرجعوا تقارير ⁨JSON⁩ للقراءة فقط (⁨syntheticOnly:true⁩، ⁨probesPerformed:false⁩) وعمرهم ما بينفذوا ⁨grant⁩. الـ ⁨sub-reports⁩ النقية من الـ ⁨evaluator⁩ مجمّدة على السيرفر، لكن جسم استجابة الـ ⁨route⁩ الـ ⁨JSON⁩ والنسخة اللي الـ ⁨browser⁩ بيقراها بـ ⁨JSON.parse⁩ بيانات عادية مش مجمّدة.",
          "success": "نجاح الشريحة دي هو اللوحة للقراءة فقط و⁨route⁩ المالك والمساعدة السياقية المدمجة: كل الـ 101 مدخل نقي مدمجين، و36 من 39 ⁨PWR helpIds⁩ موصولين بهوكس مرسومة، و3 (⁨thresholds⁩، ⁨transfer⁩، ⁨account-isolation⁩) مدمجين بس غير مربوطين في الشريحة دي. مفيش نجاح إيقاظ أو أمر أو فعل حقيقي مدّعى؛ و⁨H08 inventory⁩ لسه ⁨RED⁩ عند 1039 كنترول / 997 موصول / 42 ناقص.",
          "undo": "مفيش حاجة تترجع: مفيش إجراء حقيقي بيشتغل. النموذج ما بيغيّرش مدخلات المتصل، والـ ⁨audit/ledger⁩ بترجع كبيانات جديدة بس.",
          "recovery": "لو رسالة بتقول ⁨untested⁩ أو ⁨unsupported⁩، السبب في ⁨facts⁩ المحقونة أو غياب دليل عتاد مطابق؛ وده ما بيرقّيش نفسه. الإصدار ده ما بيقدّمش أي إجراء تعافٍ حقيقي.",
          "irreversibility": "مفيش فعل لا رجعة فيه هنا. الأوامر والقدرات التدميرية بوابات بس مع ⁨grant⁩ أحادي الاستخدام منتهي الصلاحية؛ مفيش حاجة بتنفذه."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "مراجع بيفتح ⁨Remote⁩ ⁨Control⁩ → ⁨Device⁩ ⁨Power⁩ & ⁨Recovery⁩ ويلاقي اللوحة للقراءة فقط: ⁨GET⁩ على ⁨/api/v1/v7/power-recovery/readiness⁩ بيرسم الحكم و12 فحص جاهزية و9 صفوف قدرات من ⁨facts⁩ محقونة من السيرفر. من غير حقن كل الفحص يفضل ⁨untested⁩؛ و⁨Refresh⁩ بيعيد قراءة نفس الـ ⁨route⁩ ومفيش أي فعل إيقاظ أو طاقة أو جهاز."
          }
        ]
      }
    }
  },
  'power-readiness':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "readiness",
    "locales": {
      "en": {
        "title": "Power readiness (read-only)",
        "plainAnswer": "Power readiness is a read-only report over injected host facts and injected evidence. It checks 12 areas and reports ready, limited, untested or unsupported; missing facts stay untested and no probe or change happens. The read-only owner GET /api/v1/v7/power-recovery/readiness route and Remote Control panel are wired to expose it; absent facts keep all 12 checks untested.",
        "sections": {
          "what": "The readiness report validates a model profile and evaluates 12 checks — architecture (platform, architecture, model identifier such as MacBookPro16,1), OS and security support, compatible agents, compatible tools, battery health, AC power, thermal and resource limits, network adapter, wake settings, lid/clamshell, login and FileVault requirements, and an independent always-on LAN relay. It also reports heartbeat, active work, power, last successful test and restrictions, plus 9 capability rows and bilingual help ids. Wired, the read-only panel and owner-only GET /api/v1/v7/power-recovery/readiness route run this evaluation; with no server-injected facts all 12 checks stay untested.",
          "when": "Read it before trusting any capability row or requesting a power command; a capability that is untested or unsupported stays closed. The read-only panel and owner-only GET /api/v1/v7/power-recovery/readiness route are wired; they report only server-injected facts and offer no action.",
          "how": "The model takes only injected facts and evidence with an injected clock (now) and language; it performs no probe. Pass a known modelId and the fact blocks you actually observed; omitted facts remain untested. Apple Silicon evidence is rejected for Intel, and synthetic evidence never promotes hardware. The read-only panel reads this evaluation on open via GET and on explicit Refresh; it sends no facts and runs no probe.",
          "prerequisites": "A supported model profile in the catalog and, for a ready verdict, matching injected facts. Every capability requires a proven readiness row. Open the report from Remote Control → Device Power & Recovery: it requires the instance owner and shows the all-untested default when no facts are injected.",
          "scope": "Read-only assessment of the named model and device facts only. It does not read sensors, does not change settings, does not install agents or tools and does not wake a device. A heartbeat or evidence from another model or architecture is rejected.",
          "dataDestination": "Injected local data only. The owner-only local GET route reads server-injected facts; there is no external network call, no telemetry, no storage write and no real device or account state is touched.",
          "cost": "No model, token, provider or billing cost; the report is a pure local computation over the supplied fixture.",
          "effect": "Returns a deep-frozen JSON report with syntheticOnly:true, probesPerformed:false, verdict ready|limited|untested|unsupported, per-check statuses, 9 capability rows, restrictions and help ids. Nothing changes.",
          "success": "Only a fully injected matching fixture reaches ready (12/12 checks, 9/9 capabilities). Missing facts report untested; contradicting facts report limited or unsupported with reasons. Synthetic fixtures never count as hardware success.",
          "undo": "Nothing to undo because nothing is written or changed; the caller's input object is never mutated.",
          "recovery": "Fix or supply the missing fact/evidence, or choose the matching model profile. A failed matching hardware test makes that model unsupported; synthetic evidence never upgrades it.",
          "irreversibility": "The report itself is non-destructive and reversible by re-running with corrected injected facts; it grants nothing and executes nothing."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "For the Intel model, facts claim an x86_64 host but the evidence is Apple Silicon arm64. The architecture row and capability rows stay untested/unsupported with the mismatch reason; no capability opens."
          }
        ]
      },
      "ar": {
        "title": "جاهزية الطاقة (للقراءة فقط)",
        "plainAnswer": "جاهزية الطاقة تقرير للقراءة فقط على ⁨facts⁩ محقونة وأدلة محقونة. بيفحص 12 مجال ويرجّع ⁨ready⁩ أو ⁨limited⁩ أو ⁨untested⁩ أو ⁨unsupported⁩؛ الـ ⁨facts⁩ الناقصة تفضل ⁨untested⁩ ومفيش فحص أو تغيير بيحصل. الـ ⁨route⁩ للمالك بس ⁨GET /api/v1/v7/power-recovery/readiness⁩ ولوحة ⁨Remote⁩ ⁨Control⁩ موصولين للقراءة فقط؛ ومن غير ⁨facts⁩ كل الـ 12 فحص تفضل ⁨untested⁩.",
        "sections": {
          "what": "تقرير الجاهزية بيتحقق من بروفايل موديل وبيقيّم 12 فحص — المعمارية (⁨platform⁩ و⁨architecture⁩ ومعرّف الموديل زي ⁨MacBookPro16⁩,1)، دعم نظام التشغيل والأمان، الوكلاء المتوافقين، الأدوات المتوافقة، صحة البطارية، ⁨AC⁩، حدود الحرارة والموارد، محوّل الشبكة، إعدادات الاستيقاظ، الغطاء/⁨clamshell⁩، تسجيل الدخول و⁨FileVault⁩، ومرحّل ⁨LAN⁩ مستقل دائم التشغيل. وبيرجّع كمان ⁨heartbeat⁩ والشغل النشط والطاقة وآخر اختبار ناجح والقيود، و9 صفوف قدرات و⁨helpIds⁩ بالعربي والإنجليزي. لما تكون موصولة، اللوحة للقراءة فقط والـ ⁨route⁩ ⁨GET /api/v1/v7/power-recovery/readiness⁩ للمالك بس بيشغلوا التقييم ده؛ ومن غير ⁨facts⁩ محقونة من السيرفر كل الـ 12 فحص يفضلوا ⁨untested⁩.",
          "when": "اقراها قبل ما تثق في أي صف قدرة أو تطلب أمر طاقة؛ القدرة اللي ⁨untested⁩ أو ⁨unsupported⁩ تفضل مقفولة. اللوحة للقراءة فقط والـ ⁨route⁩ ⁨GET /api/v1/v7/power-recovery/readiness⁩ للمالك بس موصولين؛ بيعرضوا الـ ⁨facts⁩ المحقونة بس ومفيش أي أمر.",
          "how": "النموذج بياخد ⁨facts⁩ وأدلة محقونة بس مع ساعة (⁨now⁩) ولغة محقونين؛ ومفيش فحص حي. ابعث ⁨modelId⁩ معروف وبلوكات ⁨facts⁩ اللي شوفتها فعلًا؛ الـ ⁨facts⁩ الناقصة تفضل ⁨untested⁩. دليل ⁨Apple⁩ ⁨Silicon⁩ بيترفض على ⁨Intel⁩، والدليل الاصطناعي عمره ما بيرقّي العتاد. اللوحة للقراءة فقط بتقرا التقييم ده على ⁨GET⁩ أول ما تفتح وعلى ⁨Refresh⁩ الصريح؛ ومفيش فحص حي.",
          "prerequisites": "بروفايل موديل مدعوم في الكتالوج، ولحكم ⁨ready⁩: ⁨facts⁩ محقونة مطابقة. كل قدرة محتاجة صف جاهزية مثبت. افتح التقرير من ⁨Remote⁩ ⁨Control⁩ → ⁨Device⁩ ⁨Power⁩ & ⁨Recovery⁩؛ محتاج مالك النسخة، ومن غير حقن ⁨facts⁩ بيظهر الافتراضي كله ⁨untested⁩.",
          "scope": "تقييم للقراءة فقط للموديل المسمّى و⁨facts⁩ الجهاز بس. ما بيقراش حساسات ولا بيغيّر إعدادات ولا بيثبّت وكلاء أو أدوات ولا بيوقظ جهاز. أي ⁨heartbeat⁩ أو دليل من موديل أو معمارية تانية بيترفض.",
          "dataDestination": "بيانات محلية محقونة بس. ⁨route⁩ ⁨GET⁩ محلي للمالك بس بيقرا ⁨facts⁩ محقونة من السيرفر؛ مفيش نداء شبكة خارجي ولا ⁨telemetry⁩ ولا كتابة تخزين ولا لمس لأي حالة جهاز أو حساب حقيقية.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة؛ التقرير حساب محلي نقي على الـ ⁨fixture⁩ المقدّم.",
          "effect": "بيرجّع تقرير ⁨JSON⁩ مجمّد فيه ⁨syntheticOnly:true⁩ و⁨probesPerformed:false⁩ و⁨verdict⁩ ⁨ready⁩|⁨limited⁩|⁨untested⁩|⁨unsupported⁩ وحالات لكل فحص و9 صفوف قدرات وقيود و⁨helpIds⁩. مفيش حاجة بتتغير.",
          "success": "⁨fixture⁩ محقون مطابق بالكامل بس هو اللي بيوصل ⁨ready⁩ (12/12 فحص، 9/9 قدرات). الـ ⁨facts⁩ الناقصة بتقول ⁨untested⁩؛ والمتناقضة بتقول ⁨limited⁩ أو ⁨unsupported⁩ بأسباب. الـ ⁨fixtures⁩ الاصطناعية عمرها ما تتحسب نجاح عتاد.",
          "undo": "مفيش حاجة تترجع عشان مفيش كتابة ولا تغيير؛ وكائن مدخلات المتصل عمره ما بيتغيّر.",
          "recovery": "صلّح أو زوّد الـ ⁨fact⁩/الدليل الناقص، أو اختار بروفايل الموديل المطابق. اختبار عتاد مطابق فاشل بيخلي الموديل ⁨unsupported⁩؛ والدليل الاصطناعي عمره ما بيرقّيه.",
          "irreversibility": "التقرير نفسه غير تدميري وبيتعاد بإعادة التشغيل بـ ⁨facts⁩ مصححة؛ ما بيمنحش ولا بينفذش حاجة."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "لموديل ⁨Intel⁩، الـ ⁨facts⁩ بتقول جهاز ⁨x86_64⁩ بس الدليل ⁨Apple⁩ ⁨Silicon⁩ ⁨arm64⁩. صف المعمارية وصفوف القدرات تفضل ⁨untested/unsupported⁩ مع سبب عدم التطابق؛ ومفيش قدرة بتتفتح."
          }
        ]
      }
    }
  },
  'power-capabilities':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "capabilities",
    "locales": {
      "en": {
        "title": "Capability-gated power commands",
        "plainAnswer": "Wake, AC restore, keep-awake, lock, sleep, restart, shutdown, diagnostics and workload transfer are capability gates, not executions. Each allowed result is an expiring single-use immediate grant that requires explicit opt-in, scoped authorization, step-up, drain and readiness; no delayed destructive command is allowed.",
        "sections": {
          "what": "The model defines 9 capabilities: wake, ac_restore, keep_awake, lock, sleep, restart, shutdown, diagnostics and workload_transfer. Each has a scope (device.power.read, device.power.wake, device.power.ac_restore, device.power.keep_awake, device.power.lock, device.power.sleep, device.power.restart, device.power.shutdown, device.power.diagnostics, workspace.power.transfer), allowed states, readiness checks, step-up, drain requirement, AC need, per-capability sliding-hour rate limit (for example wake 6, ac_restore 4, keep_awake 12, lock 30, sleep 4, restart 4, shutdown 4, diagnostics 30, workload_transfer 10) and maximum request TTL.",
          "when": "Read it before any future request. The read-only panel and route show capability availability only; evaluatePowerCommand still only returns allowed/refused, reasons, an expiring single-use grant object and a new ledger/audit, and no code executes the grant or exposes a command action.",
          "how": "A request needs commandId, capability, deviceId, workspaceId, account{issuer,subject}, explicitOptIn:true, expiresAt and a fresh step_up confirmation for this commandId. The gate requires scoped authorization, a redeemed one-time pairing for this device/account, proven readiness, allowed state, completed drain for sleep/restart/shutdown, no duplicate replay, within the per-capability rate window, not stopped/revoked/unlinked, and an expiry inside the capability bound. Any delayed scheduling field or force/power-cut/bypass option is refused. Diagnostics is the only capability without step-up.",
          "prerequisites": "Explicit opt-in, scoped authorization, valid one-time pairing, issuer+subject account match, device match, proven readiness row and allowed state. Keep-awake is temporary and AC-only. AC restore needs AC and supported AC restore. No boot promise exists without power; WoL never means cold boot and login/FileVault is never bypassed.",
          "scope": "Only the named capability on the named paired device, within the granted scope(s) and workspace. It cannot delay an action, schedule recurring commands, force a power cut, bypass login or FileVault or ignore the lid.",
          "dataDestination": "Local pure evaluation only; the returned ledger/audit is data the caller must record. No network, device, power or credential action and no storage write happens in the module.",
          "cost": "No model, token, provider or billing cost; evaluation is local.",
          "effect": "Allowed returns a bound grant object (executeImmediately:true, maxUses:1) and an audited next ledger; refused returns reasons with a recorded attempt. Nothing is executed by the model.",
          "success": "Success is a gate decision only: an allowed result in a fully proven synthetic fixture, or an honest refusal code. No real power action was tested or is claimed.",
          "undo": "Nothing has run to undo. Denied attempts and allowed grants are recorded in the returned ledger; a grant expires and cannot be reused or delayed.",
          "recovery": "Address the named refusal code — add opt-in/scope, confirm step-up, complete drain, wait out the rate limit, refresh readiness or state, re-pair, or unlink/revoke. Every plan/attempt requires re-evaluation; no delayed destructive command is pre-authorized.",
          "irreversibility": "Destructive capabilities (sleep, restart, shutdown) are gated by step-up and a completed drain; irreversible power cuts and security bypasses are refused outright."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A fully proven Intel fixture sends a valid wake with explicit opt-in, scoped auth, step-up and expiry. The model returns allowed with a single-use grant and audit ledger; nothing wakes. Sending executeAt or bypassLogin is refused with a reason code."
          }
        ]
      },
      "ar": {
        "title": "أوامر الطاقة المقيّدة بالقدرات",
        "plainAnswer": "الإيقاظ واسترجاع ⁨AC⁩ والـ ⁨keep-awake⁩ والقفل والسكون وإعادة التشغيل والإيقاف والتشخيصات ونقل عبء العمل بوابات قدرات، مش تنفيذ. كل نتيجة ⁨allowed⁩ هي ⁨grant⁩ فوري أحادي الاستخدام منتهي الصلاحية ويحتاج ⁨opt-in⁩ صريح و⁨auth⁩ مقيّد بالنطاق و⁨step-up⁩ و⁨drain⁩ وجاهزية؛ ومفيش أمر تدميري مؤجل مسموح.",
        "sections": {
          "what": "النموذج بيعرّف 9 قدرات: ⁨wake⁩ و⁨ac_restore⁩ و⁨keep_awake⁩ و⁨lock⁩ و⁨sleep⁩ و⁨restart⁩ و⁨shutdown⁩ و⁨diagnostics⁩ و⁨workload_transfer⁩. كل واحدة ليها ⁨scope⁩ (⁨device.power.read⁩ و⁨device.power.wake⁩ و⁨device.power.ac_restore⁩ و⁨device.power.keep_awake⁩ و⁨device.power.lock⁩ و⁨device.power.sleep⁩ و⁨device.power.restart⁩ و⁨device.power.shutdown⁩ و⁨device.power.diagnostics⁩ و⁨workspace.power.transfer⁩)، وحالات مسموحة، وفحوص جاهزية، و⁨step-up⁩، ومتطلب ⁨drain⁩، واحتياج ⁨AC⁩، وحد معدل منزلق لكل قدرة في الساعة (زي ⁨wake⁩ 6، ⁨ac_restore⁩ 4، ⁨keep_awake⁩ 12، ⁨lock⁩ 30، ⁨sleep⁩ 4، ⁨restart⁩ 4، ⁨shutdown⁩ 4، ⁨diagnostics⁩ 30، ⁨workload_transfer⁩ 10) وأقصى ⁨TTL⁩ للطلب.",
          "when": "اقراها قبل أي طلب مستقبلًا. في الإصدار ده اللوحة والـ ⁨route⁩ للقراءة فقط بيعرضوا توفر القدرات بس: ⁨evaluatePowerCommand⁩ لسه بيرجّع ⁨allowed/refused⁩ وأسباب وكائن ⁨grant⁩ أحادي الاستخدام منتهي الصلاحية و⁨ledger/audit⁩ جديد؛ ومفيش كود بينفذ الـ ⁨grant⁩ ولا بيعرض زرار أمر.",
          "how": "الطلب محتاج ⁨commandId⁩ و⁨capability⁩ و⁨deviceId⁩ و⁨workspaceId⁩ و⁨account⁩{⁨issuer⁩,⁨subject⁩} و⁨explicitOptIn:true⁩ و⁨expiresAt⁩ وتأكيد ⁨step_up⁩ طازج للـ ⁨commandId⁩ ده. البوابة محتاجة ⁨auth⁩ مقيّد بالنطاق وإقران أحادي الاستخدام مسترجع للجهاز والحساب ده وجاهزية مثبتة وحالة مسموحة و⁨drain⁩ مكتمل لـ ⁨sleep/restart/shutdown⁩ ومفيش ⁨replay⁩ مكرر وضمن نافذة المعدل ومش ⁨stopped/revoked/unlinked⁩ وانتهاء داخل حد القدرة. أي حقل جدولة مؤجل أو ⁨force/power-cut/bypass⁩ بيترفض. ⁨diagnostics⁩ هي القدرة الوحيدة من غير ⁨step-up⁩.",
          "prerequisites": "⁨opt-in⁩ صريح و⁨auth⁩ مقيّد بالنطاق وإقران أحادي الاستخدام صالح وتطابق حساب ⁨issuer⁩+⁨subject⁩ وتطابق الجهاز وجاهزية مثبتة وحالة مسموحة. ⁨keep-awake⁩ مؤقت و⁨AC⁩ فقط. استرجاع ⁨AC⁩ محتاج ⁨AC⁩ ودعم ⁨AC⁩ ⁨restore⁩. مفيش وعد إقلاع من غير طاقة؛ و⁨WoL⁩ عمره ما يعني ⁨cold⁩ ⁨boot⁩، وتسجيل الدخول/⁨FileVault⁩ عمره ما يتخطى.",
          "scope": "القدرة المسمّاة بس على الجهاز المقترن المسمّى، جوه النطاق/النطاقات الممنوحة ومساحة العمل. ما يقدرش يأجّل إجراء ولا يجدول أوامر متكررة ولا يقطع الكهرباء قسريًا ولا يتخطى تسجيل الدخول أو ⁨FileVault⁩ ولا يتجاهل الغطاء.",
          "dataDestination": "تقييم نقي محلي بس؛ الـ ⁨ledger/audit⁩ الراجعة بيانات لازم المتصل يسجّلها. مفيش شبكة ولا جهاز ولا طاقة ولا بيانات اعتماد ولا كتابة تخزين بتحصل في الموديول.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة؛ التقييم محلي.",
          "effect": "⁨allowed⁩ بيرجّع كائن ⁨grant⁩ مقيّد (⁨executeImmediately:true⁩، ⁨maxUses:1⁩) و⁨ledger⁩ تالي مدقّق؛ ⁨refused⁩ بيرجّع أسباب مع محاولة مسجلة. النموذج ما بينفذش حاجة.",
          "success": "النجاح قرار بوابة بس: نتيجة ⁨allowed⁩ في ⁨fixture⁩ اصطناعي مثبت بالكامل، أو كود رفض أمين. مفيش فعل طاقة حقيقي اتجرب أو مدّعى.",
          "undo": "مفيش حاجة اشتغلت عشان تترجع. المحاولات المرفوضة والـ ⁨grants⁩ المسموحة بتتسجل في الـ ⁨ledger⁩ الراجع؛ والـ ⁨grant⁩ بينتهي ومش ممكن يتعاد استخدامه أو يتأجل.",
          "recovery": "عالج كود الرفض المسمّى — زوّد ⁨opt-in/scope⁩، أكّد ⁨step-up⁩، كمّل ⁨drain⁩، استنى حد المعدل، حدّث الجاهزية أو الحالة، أعد الإقران، أو اعمل ⁨unlink/revoke⁩. كل خطة/محاولة محتاجة إعادة تقييم؛ مفيش أمر تدميري مؤجل متفوض مقدمًا.",
          "irreversibility": "القدرات التدميرية (⁨sleep⁩، ⁨restart⁩، ⁨shutdown⁩) مقيّدة بـ ⁨step-up⁩ و⁨drain⁩ مكتمل؛ القطع القسري وتخطي الأمان بيترفضوا صريحًا."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "⁨fixture⁩ ⁨Intel⁩ مثبت بالكامل بيبعت ⁨wake⁩ صالح مع ⁨opt-in⁩ صريح و⁨auth⁩ مقيّد و⁨step-up⁩ وانتهاء. النموذج بيرجّع ⁨allowed⁩ مع ⁨grant⁩ أحادي الاستخدام و⁨ledger⁩ تدقيق؛ ومفيش حاجة بتصحى. إرسال ⁨executeAt⁩ أو ⁨bypassLogin⁩ بيترفض بكود سبب."
          }
        ]
      }
    }
  },
  'power-thresholds':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "thresholds",
    "locales": {
      "en": {
        "title": "Battery and thermal thresholds, checkpoint and watchdog",
        "plainAnswer": "Thresholds form an ordered ladder ok → notify → throttle → drain → checkpoint → exhausted with the strongest trigger winning; AC suspends battery thresholds but not thermal. The bounded watchdog reconnects or restarts within a sliding window and resumes only after a complete checkpoint and reconciliation.",
        "sections": {
          "what": "evaluatePowerThresholds reads configurable battery percent (notify 20, throttle 15, drain 10, checkpoint 7, stop 5 by default) and thermal temperature/pressure (notify 80C, throttle 90C, drain 100C, checkpoint 105C, critical 110C) ladders. Stages are ok, notify, throttle, drain, checkpoint and exhausted; the strongest trigger wins; invalid ordering or unknown keys are rejected. planWatchdogRecovery bounds reconnect for unreachable and restart for a stalled boot with a complete checkpoint and present power, using a 30-minute sliding window and exponential 30s→5min backoff (max 6 reconnects, 3 restarts).",
          "when": "Read before configuring thresholds or relying on recovery. In this build it is a pure evaluator only — nothing schedules a restart or drains a device.",
          "how": "Call evaluatePowerThresholds with injected battery/thermal facts and optional thresholds. At checkpoint the result requires a checkpoint before exhaustion, stops starting new work and actions.checkpoint is true; exhausted also sets stopAllWork:true. With no facts the stage is untested and every action false — never ok. planWatchdogRecovery returns reconnect, restart, safe_resume, wait, stop or exhausted with nextEligibleAt and requiresReevaluation:true.",
          "prerequisites": "Real observed thresholds require injected facts; missing facts remain untested. A restart requires a stalled boot, a complete checkpoint and a present power source. Safe resume requires a complete checkpoint and reconciled:true.",
          "scope": "Advisory evaluation only for the supplied device facts. It does not read sensor or battery state, does not change settings, does not drain, restart or stop a device, and never pre-authorizes a delayed destructive command.",
          "dataDestination": "Local pure computation over injected data; no network, device, sensor or storage access.",
          "cost": "No model, token, provider or billing cost.",
          "effect": "Returns a frozen report with stage, rank, actions, checkpointRequired, reasons and, for the watchdog, a plan with nextEligibleAt; it does not execute anything and does not mutate the caller's history.",
          "success": "Synthetic fixtures exercise every ladder stage, AC suspension of battery thresholds, strongest-trigger precedence, custom threshold validation, bounded reconnect/restart and safe resume. They are not real device tests.",
          "undo": "Nothing is written or changed by the evaluator; stopping or revoking returns stop and requires a fresh evaluation.",
          "recovery": "On unreachable the watchdog reconnects with bounded backoff until exhausted; at exhausted wait for nextEligibleAt and re-evaluate. login_or_filevault_required, sleep, confirmed_off and wake_requested wait — never bypass or restart. stopped or revoked stops.",
          "irreversibility": "A restart is a destructive capability gated by a complete checkpoint and power; the watchdog plan is bounded and requires re-evaluation, so no delayed restart is pre-authorized."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "Battery 8% on battery power reaches the checkpoint stage (stage checkpoint, checkpointRequired:true, actions.checkpoint:true, stop starting new work). A watchdog plan for a stalled boot returns a bounded restart only with a complete checkpoint and AC power; after 3 restarts in the window it reports exhausted and nextEligibleAt."
          }
        ]
      },
      "ar": {
        "title": "حدود البطارية والحرارة ونقطة التحقق والمراقب",
        "plainAnswer": "الحدود سُلّم مرتّب ⁨ok⁩ → ⁨notify⁩ → ⁨throttle⁩ → ⁨drain⁩ → ⁨checkpoint⁩ → ⁨exhausted⁩ وأقوى سبب بيفوز؛ ⁨AC⁩ بيعلّق حدود البطارية بس مش الحرارة. المراقب المحدود بيعيد الاتصال أو التشغيل جوه نافذة منزلقة ويرجع بعد ⁨checkpoint⁩ مكتمل ومصالحة.",
        "sections": {
          "what": "⁨evaluatePowerThresholds⁩ بيقرا سُلّم نسبة البطارية القابل للضبط (⁨notify⁩ 20، ⁨throttle⁩ 15، ⁨drain⁩ 10، ⁨checkpoint⁩ 7، ⁨stop⁩ 5 افتراضيًا) وسُلّم الحرارة/الضغط الحراري (⁨notify⁩ 80C، ⁨throttle⁩ 90C، ⁨drain⁩ 100C، ⁨checkpoint⁩ 105C، ⁨critical⁩ 110C). المراحل ⁨ok⁩ و⁨notify⁩ و⁨throttle⁩ و⁨drain⁩ و⁨checkpoint⁩ و⁨exhausted⁩؛ أقوى سبب بيفوز؛ والترتيب الغلط أو المفاتيح المجهولة بتترفض. ⁨planWatchdogRecovery⁩ بيحدّ إعادة الاتصال لـ ⁨unreachable⁩ وإعادة التشغيل لإقلاع متعطل مع ⁨checkpoint⁩ مكتمل وطاقة موجودة، في نافذة 30 دقيقة و⁨backoff⁩ أسّي 30s→5⁨min⁩ (أقصى 6 إعادة اتصال، 3 إعادة تشغيل).",
          "when": "اقراها قبل ضبط الحدود أو الاعتماد على التعافي. في الإصدار ده مقيّم نقي بس — مفيش حاجة بتجدول إعادة تشغيل ولا بتفضي جهاز.",
          "how": "نادي ⁨evaluatePowerThresholds⁩ بـ ⁨facts⁩ بطارية/حرارة محقونة وحدود اختيارية. في ⁨checkpoint⁩ النتيجة بتطلب ⁨checkpoint⁩ قبل النفاد وبتوقف بدء شغل جديد و⁨actions.checkpoint⁩ بتصبح ⁨true⁩؛ و⁨exhausted⁩ كمان بتحدد ⁨stopAllWork:true⁩. من غير ⁨facts⁩ المرحلة ⁨untested⁩ وكل الأفعال ⁨false⁩ — مش ⁨ok⁩ أبدًا. ⁨planWatchdogRecovery⁩ بيرجّع ⁨reconnect⁩ أو ⁨restart⁩ أو ⁨safe_resume⁩ أو ⁨wait⁩ أو ⁨stop⁩ أو ⁨exhausted⁩ مع ⁨nextEligibleAt⁩ و⁨requiresReevaluation:true⁩.",
          "prerequisites": "الحدود الحقيقية المرصودة محتاجة ⁨facts⁩ محقونة؛ الـ ⁨facts⁩ الناقصة تفضل ⁨untested⁩. إعادة التشغيل محتاجة إقلاع متعطل و⁨checkpoint⁩ مكتمل ومصدر طاقة موجود. الاستئناف الآمن محتاج ⁨checkpoint⁩ مكتمل و⁨reconciled:true⁩.",
          "scope": "تقييم استشاري لـ ⁨facts⁩ الجهاز المقدمة بس. ما بيقراش حساسات ولا بطارية ولا بيغيّر إعدادات ولا بيفضي ولا بيعيد تشغيل ولا بيوقف جهاز، وعمره ما بيفوّض أمر تدميري مؤجل.",
          "dataDestination": "حساب نقي محلي على بيانات محقونة؛ مفيش شبكة ولا جهاز ولا حساسات ولا تخزين.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة.",
          "effect": "بيرجّع تقرير مجمّد فيه ⁨stage⁩ و⁨rank⁩ و⁨actions⁩ و⁨checkpointRequired⁩ وأسباب، وللمراقب خطة فيها ⁨nextEligibleAt⁩؛ ما بينفذش حاجة وما بيغيّرش ⁨history⁩ المتصل.",
          "success": "⁨fixtures⁩ اصطناعية بتغطي كل مرحلة، وتعليق ⁨AC⁩ لحدود البطارية، وأولوية أقوى سبب، والتحقق من حدود مخصصة، وإعادة الاتصال/التشغيل المحدودة، والاستئناف الآمن. دي مش اختبارات جهاز حقيقية.",
          "undo": "المقيّم ما بيكتبش ولا بيغيّر حاجة؛ الإيقاف أو الإبطال بيرجّع ⁨stop⁩ ويحتاج تقييم جديد.",
          "recovery": "على ⁨unreachable⁩ المراقب بيعيد الاتصال بـ ⁨backoff⁩ محدود لحد ⁨exhausted⁩؛ وعند ⁨exhausted⁩ استنى ⁨nextEligibleAt⁩ وأعد التقييم. ⁨login_or_filevault_required⁩ و⁨sleep⁩ و⁨confirmed_off⁩ و⁨wake_requested⁩ بيستنوا — مفيش تخطي ولا إعادة تشغيل. ⁨stopped⁩ أو ⁨revoked⁩ بيوقف.",
          "irreversibility": "إعادة التشغيل قدرة تدميرية مقيّدة بـ ⁨checkpoint⁩ مكتمل وطاقة؛ خطة المراقب محدودة وبتطلب إعادة تقييم، فمفيش إعادة تشغيل مؤجلة متفوضة مقدمًا."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "بطارية 8% على طاقة البطارية بتوصل مرحلة ⁨checkpoint⁩ (⁨stage⁩ ⁨checkpoint⁩، ⁨checkpointRequired:true⁩، ⁨actions.checkpoint:true⁩، وقف بدء شغل جديد). خطة مراقب لإقلاع متعطل بترجّع ⁨restart⁩ محدود بس مع ⁨checkpoint⁩ مكتمل وطاقة ⁨AC⁩؛ وبعد 3 إعادة تشغيل في النافذة بتقول ⁨exhausted⁩ و⁨nextEligibleAt⁩."
          }
        ]
      }
    }
  },
  'power-transfer':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "transfer",
    "locales": {
      "en": {
        "title": "Portable workload transfer",
        "plainAnswer": "Only portable work may be transferred, to a different eligible authorized host on the same issuer+subject account, to a ready target with a proven workload_transfer capability. A strictly newer fencing epoch fences stale writers, uncertain effects must be reconciled first and the model never duplicates a push, deployment or migration.",
        "sections": {
          "what": "evaluateWorkloadTransfer is an authorization model for moving portable work between hosts. It requires work.kind:'portable' (or portable:true), a different target host that is eligible, authorized, on the same issuer+subject account, state ready with the workload_transfer scope and a supported capability row. It always allocates a strictly newer fencing.epoch = max(supplied tokens/epochs)+1 with staleWriterFenced:true.",
          "when": "Read before any handoff between hosts. The function always returns executed:false and is not an executor or scheduler in this build.",
          "how": "Supply injected work, source and target (with readiness, scopes, state and appliedEffectIds) plus reconciled/stop/revoked facts. confirmed_applied effects and effects already applied on the target are skipped (already_applied / already_applied_on_target) and never re-run. uncertain/unknown effects and reconciled:false block with reconcile_uncertain_effects_first. pending/confirmed_not_applied push, deploy or migration needs an idempotencyKey. stop or revocation returns stop_respected or revoked.",
          "prerequisites": "Portable work, a different eligible and authorized host, matching issuer+subject account, target state ready, workspace.power.transfer scope and a proven workload_transfer readiness row.",
          "scope": "Only portable work targeted at the named host; never a live copy of non-portable/machine-bound work. Stop/revoke is respected and uncertain effects block retry.",
          "dataDestination": "Pure local computation only; no network, host, workspace or storage action; executed:false always.",
          "cost": "No model, token, provider or billing cost.",
          "effect": "Returns a frozen plan with fencing epoch/epochs, staleWriterFenced, skipped effects, required idempotency keys, reconciliation and reasons. Nothing moves or runs.",
          "success": "Synthetic fixtures show eligible transfers allocate a newer epoch, applied effects skip, uncertain effects block and verified idempotency is required; no real transfer occurred.",
          "undo": "Nothing was executed to undo. Stop and revocation are honoured; re-evaluation is required after a stop or revoke.",
          "recovery": "Reconcile uncertain effects first, supply an idempotency key for push/deploy/migration, pick an eligible authorized ready target on the same account, or re-check after stop/revoke. Never retry blindly.",
          "irreversibility": "Fencing makes stale writers invalid; the model never duplicates a push, deployment or migration and always reports executed:false."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A portable job has one uncertain effect on the old host. evaluateWorkloadTransfer refuses with reconcile_uncertain_effects_first and lists it for reconciliation; after reconciliation a new epoch fences the stale writer and already-applied effects are skipped."
          }
        ]
      },
      "ar": {
        "title": "نقل عبء العمل المحمول",
        "plainAnswer": "الشغل المحمول بس هو اللي ممكن ينتقل، لجهاز تاني مؤهّل ومصرّح على نفس حساب ⁨issuer⁩+⁨subject⁩، لهدف ⁨ready⁩ بقدرة ⁨workload_transfer⁩ مثبتة. ⁨epoch⁩ أحدث بشكل صارم بيفصل الكُتّاب القدماء، والآثار غير المؤكدة لازم تتصالح الأول، والنموذج عمره ما يكرر ⁨push⁩ أو ⁨deploy⁩ أو ⁨migration⁩.",
        "sections": {
          "what": "⁨evaluateWorkloadTransfer⁩ نموذج تصريح لنقل الشغل المحمول بين الأجهزة. بيطلب ⁨work.kind⁩:'⁨portable⁩' (أو ⁨portable:true⁩)، وجهاز هدف مختلف مؤهّل ومصرّح وعلى نفس حساب ⁨issuer⁩+⁨subject⁩، وحالة ⁨ready⁩ مع ⁨scope⁩ ⁨workload_transfer⁩ وصف قدرة مدعوم. دايمًا بيخصص ⁨fencing.epoch⁩ أحدث بشكل صارم = ⁨max⁩(التوكنات/⁨epochs⁩ المقدمة)+1 مع ⁨staleWriterFenced:true⁩.",
          "when": "اقراها قبل أي تسليم بين أجهزة. الدالة دايمًا بترجع ⁨executed:false⁩ ومش منفّذ ولا مجدول في الإصدار ده.",
          "how": "ابعث ⁨work⁩ و⁨source⁩ و⁨target⁩ محقونين (مع الجاهزية والنطاقات والحالة و⁨appliedEffectIds⁩) بالإضافة لـ ⁨reconciled/stop/revoked⁩. الآثار ⁨confirmed_applied⁩ والآثار المطبقة بالفعل على الهدف بتتخطى (⁨already_applied⁩ / ⁨already_applied_on_target⁩) وعمرها ما بتتعاد. آثار ⁨uncertain/unknown⁩ و⁨reconciled:false⁩ بتمنع بـ ⁨reconcile_uncertain_effects_first⁩. ⁨push⁩ أو ⁨deploy⁩ أو ⁨migration⁩ من نوع ⁨pending/confirmed_not_applied⁩ محتاج ⁨idempotencyKey⁩. ⁨stop⁩ أو الإبطال بيرجّع ⁨stop_respected⁩ أو ⁨revoked⁩.",
          "prerequisites": "شغل محمول، وجهاز مختلف مؤهّل ومصرّح، وحساب ⁨issuer⁩+⁨subject⁩ مطابق، وحالة الهدف ⁨ready⁩، و⁨scope⁩ ⁨workspace.power.transfer⁩، وصف جاهزية ⁨workload_transfer⁩ مثبت.",
          "scope": "الشغل المحمول المستهدف للجهاز المسمّى بس؛ عمره ما ينقل نسخة حية لشغل غير محمول أو مربوط بالجهاز. ⁨stop/revoke⁩ بيتحترموا والآثار غير المؤكدة بتمنع الإعادة.",
          "dataDestination": "حساب نقي محلي بس؛ مفيش شبكة ولا جهاز ولا مساحة عمل ولا تخزين؛ ⁨executed:false⁩ دايمًا.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة.",
          "effect": "بيرجّع خطة مجمّدة فيها ⁨fencing⁩ ⁨epoch/epochs⁩ و⁨staleWriterFenced⁩ والآثار المتخطاة ومفاتيح ⁨idempotency⁩ المطلوبة والمصالحة والأسباب. مفيش حاجة بتتنقل أو بتشتغل.",
          "success": "⁨fixtures⁩ اصطناعية بتورّي إن النقل المؤهّل بيخصص ⁨epoch⁩ أحدث، والآثار المطبقة بتتخطى، وغير المؤكدة بتمنع، والـ ⁨idempotency⁩ المتحقق مطلوب؛ ومفيش نقل حقيقي حصل.",
          "undo": "مفيش حاجة اتنفذت عشان تترجع. ⁨stop⁩ والإبطال بيتحترموا؛ وإعادة التقييم مطلوبة بعد ⁨stop⁩ أو ⁨revoke⁩.",
          "recovery": "صالِح الآثار غير المؤكدة الأول، وقدّم ⁨idempotencyKey⁩ لـ ⁨push/deploy/migration⁩، أو اختار هدف مؤهّل ومصرّح و⁨ready⁩ على نفس الحساب، أو أعد الفحص بعد ⁨stop/revoke⁩. عمرك ما تعيد المحاولة بشكل أعمى.",
          "irreversibility": "الـ ⁨fencing⁩ بيبطّل الكُتّاب القدماء؛ النموذج عمره ما يكرر ⁨push⁩ أو ⁨deployment⁩ أو ⁨migration⁩ ودايمًا بيقول ⁨executed:false⁩."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "وظيفة محمولة لها أثر واحد غير مؤكد على الجهاز القديم. ⁨evaluateWorkloadTransfer⁩ بيرفض بـ ⁨reconcile_uncertain_effects_first⁩ وبيحطها للمصالحة؛ وبعد المصالحة ⁨epoch⁩ جديد بيفصل الكاتب القديم والآثار المطبقة بالفعل بتتخطى."
          }
        ]
      }
    }
  },
  'power-account-isolation':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "account-isolation",
    "locales": {
      "en": {
        "title": "Power Recovery account isolation and pairing",
        "plainAnswer": "Device Power & Recovery inherits the Remote Control account boundary: identities are the issuer+subject pair (never email), authorization comes from a redeemed, unexpired, non-replayed one-time QR/manual pairing with explicit device/workspace scopes, and any unlink or revocation — including an offline unlink — closes the gate immediately.",
        "sections": {
          "what": "The model consumes the inherited authorization input: issuer+subject account, device, scopes, a one-time pairing (kind qr or manual, oneTime:true, consumedAt, expiresAt, replayed/redeemedCount), workspaceIds, unlinkedAt/revokedAt and stop/revoked. accountIsolationKey/isSameAccount use the strict issuer+subject key; email is never an identity key.",
          "when": "Read when a command or transfer is refused for account, pairing, scope or unlink reasons. It is an inherited input contract only — this build does not implement pairing, auth or the device registry and changes nothing.",
          "how": "The gate refuses unacceptable account/pairing shapes with explicit codes: authorization_required, account_isolation_required, account_mismatch, device_mismatch, pairing_required, pairing_not_one_time, pairing_not_redeemed, pairing_consumed_after_expiry, pairing_replayed, pairing_device_mismatch, pairing_account_mismatch, device_unlinked, device_revoked, stopped, missing_scope, workspace_id_required or workspace_scope_missing. Supply a valid one-time pairing redeemed before expiry, no replay, matching device/account and the needed scope.",
          "prerequisites": "An active paired device on the same issuer+subject account, a redeemed unexpired single-use pairing, the exact scope for the capability, a workspace id where required, and no unlink, revocation or stop.",
          "scope": "Per-account isolation: never cross an account boundary, never use an email as identity, never work on another account's device. The model only evaluates injected inherited data.",
          "dataDestination": "No account, pairing, auth or device-registry code is called or written; evaluation is local over injected inputs.",
          "cost": "No model, token, provider or billing cost.",
          "effect": "Refusals are returned and audited into the next ledger; an allowed result requires all account/pairing/scope checks to pass. Nothing in the account layer changes.",
          "success": "Synthetic fixtures cover valid one-time pairing, expiry, replay, device/account mismatch, unlink/revoke and offline unlink gates. No real pairing or account action was performed.",
          "undo": "Nothing was written. Unlink/revocation is deliberately not undoable here; a new pairing is required by the caller's own flow.",
          "recovery": "Re-pair with a new one-time code, request the exact missing scope/workspace, or stop and re-evaluate. unlinked/revoked/stopped stays refused — an offline unlink requires no online acknowledgement.",
          "irreversibility": "Once unlinked, revoked or stopped, the gate stays closed; the model never resurrects a revoked or unlinked device."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A valid looking wake request carries a pairing already redeemed after expiry. The gate refuses with pairing_consumed_after_expiry; an offline unlink in the same authorization shape returns device_unlinked with no network call."
          }
        ]
      },
      "ar": {
        "title": "عزل حساب تعافي الطاقة والإقران",
        "plainAnswer": "تعافي الطاقة والجهاز بيورث حدود حساب ⁨Remote⁩ ⁨Control⁩: الهوية هي زوج ⁨issuer⁩+⁨subject⁩ (مش الإيميل)، والتصريح من إقران ⁨QR⁩/يدوي أحادي الاستخدام مسترجع وغير منتهي وغير معاد، مع نطاقات جهاز/مساحة عمل صريحة؛ وأي ⁨unlink⁩ أو ⁨revoke⁩ — حتى الفصل دون اتصال — بيقفل البوابة فورًا.",
        "sections": {
          "what": "النموذج بيستهلك مدخل التصريح الموروث: حساب ⁨issuer⁩+⁨subject⁩، الجهاز، النطاقات، إقران أحادي الاستخدام (⁨qr⁩ أو ⁨manual⁩، ⁨oneTime:true⁩، ⁨consumedAt⁩، ⁨expiresAt⁩، ⁨replayed/redeemedCount⁩)، ⁨workspaceIds⁩، ⁨unlinkedAt/revokedAt⁩، و⁨stop/revoked⁩. ⁨accountIsolationKey/isSameAccount⁩ بيستخدموا مفتاح ⁨issuer⁩+⁨subject⁩ الصارم؛ والإيميل عمره ما يكون مفتاح هوية.",
          "when": "اقراها لما أمر أو نقل يترفض بأسباب حساب أو إقران أو نطاق أو ⁨unlink⁩. دي عقد مدخلات موروث بس — الإصدار ده ما بينفذش ⁨pairing⁩ ولا ⁨auth⁩ ولا ⁨device⁩ ⁨registry⁩ وما بيغيّرش حاجة.",
          "how": "البوابة بترفض أشكال الحساب/الإقران غير المقبولة بأكواد صريحة: ⁨authorization_required⁩، ⁨account_isolation_required⁩، ⁨account_mismatch⁩، ⁨device_mismatch⁩، ⁨pairing_required⁩، ⁨pairing_not_one_time⁩، ⁨pairing_not_redeemed⁩، ⁨pairing_consumed_after_expiry⁩، ⁨pairing_replayed⁩، ⁨pairing_device_mismatch⁩، ⁨pairing_account_mismatch⁩، ⁨device_unlinked⁩، ⁨device_revoked⁩، ⁨stopped⁩، ⁨missing_scope⁩، ⁨workspace_id_required⁩ أو ⁨workspace_scope_missing⁩. قدّم إقران أحادي الاستخدام صالح مسترجع قبل الانتهاء، من غير ⁨replay⁩، وبجهاز/حساب مطابق وبالنطاق المطلوب.",
          "prerequisites": "جهاز مقترن نشط على نفس حساب ⁨issuer⁩+⁨subject⁩، إقران أحادي الاستخدام مسترجع وغير منتهي، النطاق المطلوب للقدرة، ⁨workspace⁩ ⁨id⁩ حيث مطلوب، ومن غير ⁨unlink⁩ أو إبطال أو ⁨stop⁩.",
          "scope": "عزل لكل حساب: عمره ما يعبر حدود حساب ولا يستخدم إيميل كهوية ولا يشتغل على جهاز حساب تاني. النموذج بيقيّم بيانات موروثة محقونة بس.",
          "dataDestination": "مفيش كود حساب أو إقران أو ⁨auth⁩ أو ⁨device⁩ ⁨registry⁩ بيتنادى أو بيتكتب؛ التقييم محلي على مدخلات محقونة.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة.",
          "effect": "الرفض بيرجع وبيتدقق في الـ ⁨ledger⁩ التالي؛ والنتيجة ⁨allowed⁩ محتاجة نجاح كل فحوص الحساب/الإقران/النطاق. مفيش حاجة في طبقة الحساب بتتغير.",
          "success": "⁨fixtures⁩ اصطناعية بتغطي إقران أحادي صالح، وانتهاء، و⁨replay⁩، وعدم تطابق الجهاز/الحساب، وبوابات ⁨unlink/revoke⁩ والفصل دون اتصال. مفيش إقران أو فعل حساب حقيقي اتعمل.",
          "undo": "مفيش حاجة اتكتبت. ⁨unlink/revocation⁩ متعمد إنه ما يترجعش هنا؛ الإقران الجديد مطلوب من مسار المتصل نفسه.",
          "recovery": "أعد الإقران بكود أحادي جديد، اطلب النطاق/مساحة العمل الناقصة بالظبط، أو قف وأعد التقييم. ⁨unlinked/revoked/stopped⁩ بيفضل مرفوض — والفصل دون اتصال مش محتاج إقرار أونلاين.",
          "irreversibility": "بعد ⁨unlink⁩ أو ⁨revoke⁩ أو ⁨stop⁩ البوابة تفضل مقفولة؛ النموذج عمره ما يرجّع جهاز منزوع أو مبطل."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "طلب ⁨wake⁩ شكله صالح ومعاه إقران اتسترجع بعد انتهائه. البوابة بترفض بـ ⁨pairing_consumed_after_expiry⁩؛ و⁨unlink⁩ دون اتصال بنفس شكل التصريح بيرجّع ⁨device_unlinked⁩ من غير أي نداء شبكة."
          }
        ]
      }
    }
  },
  'power-intel-matrix':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "intel-matrix",
    "locales": {
      "en": {
        "title": "Intel MacBook Pro 16-inch 2019 and the per-model matrix",
        "plainAnswer": "MacBookPro16,1 (Intel x86_64) is an explicit secondary-worker candidate that needs its own x86_64-compatible build and its own passing hardware evidence; it never inherits Apple Silicon behaviour. The 5-model × 14-scenario matrix starts with 70 untested rows and only matching hardware evidence can move its own row.",
        "sections": {
          "what": "POWER_RECOVERY_MODELS lists: macbook-pro-16-2019-intel (MacBookPro16,1, x86_64, secondary-worker-candidate), macbook-pro-m5-pro (arm64, primary-worker-candidate), mac-mini-future, linux-host-future and windows-host-future. buildPowerRecoveryMatrix produces 5 models × 14 scenarios = 70 rows covering AC/battery, lid open/closed, Wi-Fi/Ethernet, sleep/deep sleep, charger return, mobile off-LAN, relay down, both asleep, lost power/network, locked boot and stale reconnect.",
          "when": "Read before choosing a host or trusting any timing, data-loss or recovery claim. In this build all rows are untested; no real hardware test was run.",
          "how": "Evidence must be kind:'hardware', with the target modelId, architecture and buildArchitecture (x86_64 or universal for Intel) and passed:true. Synthetic evidence is always rejected as hardware evidence; model/architecture-mismatched evidence is recorded in reasons and leaves the row untested. Failed matching hardware evidence makes that model unsupported. Untested models keep every capability untested (closed).",
          "prerequisites": "Own compatible build and own passing hardware evidence for the exact model and architecture. Apple Silicon evidence never fills an Intel row and Intel evidence never fills an Apple Silicon row.",
          "scope": "Per-model isolation only: each row is upgraded solely by its own matching hardware evidence. No cross-model inference, no timing or data-loss estimate is derived; recoveryMs and dataLoss stay null until measured.",
          "dataDestination": "Pure local computation over injected evidence; no hardware probe, device, network or storage action.",
          "cost": "No model, token, provider or billing cost.",
          "effect": "Returns the 70-row matrix with statuses untested|supported|unsupported, null timings/data loss where untested and reasons for rejected evidence. Nothing is measured or changed.",
          "success": "Synthetic fixtures show a matching hardware result upgrades only its own model+architecture row, synthetic evidence never promotes, and mismatches leave rows untested. No real Intel evidence exists yet.",
          "undo": "Nothing was written or measured; re-run with different injected evidence to evaluate again.",
          "recovery": "Supply matching hardware evidence from the exact model/architecture (for example from the Intel MacBookPro16,1 build) or leave the row untested/Pending. Do not infer from Apple Silicon results.",
          "irreversibility": "No irreversible action; the matrix is read-only reporting and never treats synthetic evidence as a real hardware pass."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "Apple Silicon arm64 hardware evidence for the M5 Pro upgrades only that model's row. The Intel MacBookPro16,1 x86_64 row stays untested with recoveryMs:null and dataLoss:null; a synthetic passed Intel fixture also leaves it untested."
          }
        ]
      },
      "ar": {
        "title": "⁨MacBook⁩ ⁨Pro⁩ 16 بوصة 2019 ⁨Intel⁩ والمصفوفة لكل موديل",
        "plainAnswer": "⁨MacBookPro16⁩,1 (⁨Intel⁩ ⁨x86_64⁩) مرشّح ثانوي صريح محتاج ⁨build⁩ خاص متوافق ⁨x86_64⁩ ودليل عتاد ناجح خاص بيه؛ وعمره ما يورث سلوك ⁨Apple⁩ ⁨Silicon⁩. مصفوفة 5 موديلات × 14 سيناريو بتبدأ بـ 70 صف ⁨untested⁩ ومطابقة دليل العتاد بس هي اللي بترقّي صفها.",
        "sections": {
          "what": "⁨POWER_RECOVERY_MODELS⁩ فيها: ⁨macbook-pro-16-2019-intel⁩ (⁨MacBookPro16⁩,1، ⁨x86_64⁩، ⁨secondary-worker-candidate⁩)، ⁨macbook-pro-m5-pro⁩ (⁨arm64⁩، ⁨primary-worker-candidate⁩)، ⁨mac-mini-future⁩، ⁨linux-host-future⁩ و⁨windows-host-future⁩. ⁨buildPowerRecoveryMatrix⁩ بتطلع 5 موديلات × 14 سيناريو = 70 صف بتغطي ⁨AC⁩/بطارية، الغطاء مفتوح/مقفول، ⁨Wi-Fi⁩/إيثرنت، ⁨sleep/deep⁩ ⁨sleep⁩، رجوع الشاحن، موبايل برا ⁨LAN⁩، المرحّل واقع، الاتنين نايمين، ضياع الطاقة/الشبكة، إقلاع مقفول، وإعادة اتصال قديمة.",
          "when": "اقراها قبل ما تختار جهاز أو تثق في أي زمن أو فقد بيانات أو تعافي. في الإصدار ده كل الصفوف ⁨untested⁩؛ ومفيش اختبار عتاد حقيقي اتعمل.",
          "how": "الدليل لازم يكون ⁨kind⁩:'⁨hardware⁩' مع ⁨modelId⁩ المستهدف والمعمارية و⁨buildArchitecture⁩ (⁨x86_64⁩ أو ⁨universal⁩ لـ ⁨Intel⁩) و⁨passed:true⁩. الدليل الاصطناعي دايمًا بيترفض كدليل عتاد؛ والدليل غير المطابق للموديل/المعمارية بيتسجل في الأسباب والصف يفضل ⁨untested⁩. دليل عتاد مطابق فاشل بيخلي الموديل ⁨unsupported⁩. الموديلات ⁨untested⁩ بتفضل كل قدراتها ⁨untested⁩ (مقفولة).",
          "prerequisites": "⁨build⁩ متوافق خاص بيك ودليل عتاد ناجح خاص بيك لنفس الموديل والمعمارية. دليل ⁨Apple⁩ ⁨Silicon⁩ عمره ما يملأ صف ⁨Intel⁩، ودليل ⁨Intel⁩ عمره ما يملأ صف ⁨Apple⁩ ⁨Silicon⁩.",
          "scope": "عزل لكل موديل بس: كل صف بيترقّى بدليل عتاد مطابق خاص بيه. مفيش استنتاج بين الموديلات ومفيش تقدير زمن أو فقد بيانات؛ ⁨recoveryMs⁩ و⁨dataLoss⁩ بيفضلوا ⁨null⁩ لحد ما يتقاسوا.",
          "dataDestination": "حساب نقي محلي على دليل محقون؛ مفيش فحص عتاد ولا جهاز ولا شبكة ولا تخزين.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة.",
          "effect": "بيرجّع المصفوفة 70 صف بحالات ⁨untested⁩|⁨supported⁩|⁨unsupported⁩ و⁨timings/dataLoss⁩ ⁨null⁩ لو ⁨untested⁩ وأسباب للأدلة المرفوضة. مفيش حاجة بتتقاس أو تتغير.",
          "success": "⁨fixtures⁩ اصطناعية بتورّي إن دليل عتاد مطابق بيرقّي صف الموديل والمعمارية بتاعه بس، والاصطناعي عمره ما بيرقّي، وعدم التطابق بيسيب الصفوف ⁨untested⁩. مفيش دليل ⁨Intel⁩ حقيقي لسه.",
          "undo": "مفيش حاجة اتكتبت أو اتقاست؛ شغّل تاني بدليل محقون مختلف عشان تقيّم تاني.",
          "recovery": "قدّم دليل عتاد مطابق من نفس الموديل/المعمارية (مثلًا من ⁨build⁩ الـ ⁨Intel⁩ ⁨MacBookPro16⁩,1) أو سيب الصف ⁨untested/Pending⁩. متستنتجش من نتايج ⁨Apple⁩ ⁨Silicon⁩.",
          "irreversibility": "مفيش فعل لا رجعة فيه؛ المصفوفة تقرير للقراءة فقط وعمرها ما تعامل الدليل الاصطناعي كنجاح عتاد حقيقي."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "دليل عتاد ⁨Apple⁩ ⁨Silicon⁩ ⁨arm64⁩ لـ ⁨M5⁩ ⁨Pro⁩ بيرقّي صف الموديل ده بس. صف ⁨Intel⁩ ⁨MacBookPro16⁩,1 ⁨x86_64⁩ بيفضل ⁨untested⁩ مع ⁨recoveryMs:null⁩ و⁨dataLoss:null⁩؛ و⁨fixture⁩ ⁨Intel⁩ اصطناعي ناجح كمان بيسيبه ⁨untested⁩."
          }
        ]
      }
    }
  },
  'power-relay':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "relay",
    "locales": {
      "en": {
        "title": "Trusted LAN relay, Wake-on-LAN and boot limits",
        "plainAnswer": "Wake-from-sleep needs a trusted, independent, always-on LAN relay with a fresh heartbeat and no public ports. Relay availability or WoL never promises a cold boot, and boot is never promised without power.",
        "sections": {
          "what": "evaluateRelay reports supported, unsupported or untested. A relay is usable for wake only when it is trusted, independent, always-on, available, has a fresh heartbeat and exposes no public ports (for example kind independent-lan-relay). The relay path is the private LAN or private mobile transport; there are no public ports or port forwarding.",
          "when": "Read before relying on wake. The model only evaluates an injected relay status; there is no live relay, socket or mobile connection in this build.",
          "how": "Supply the relay facts with lastHeartbeatAt plus the injected clock. A relay with publicPortsExposed:true, untrusted, not independent, not always-on, unavailable or with a stale heartbeat is refused/untested. A trusted independent always-on fresh relay gives usableForWake:true only; wake still needs a sleeping host and a proven wake capability.",
          "prerequisites": "Trusted independent always-on relay, fresh heartbeat, no public ports, and a host in sleep with supported WoL plus proven readiness. For cold boot, WoL is out of scope.",
          "scope": "Relay evaluation and wake eligibility only. No public exposure, no remote shell, no login/FileVault bypass and no promise of boot without power.",
          "dataDestination": "Pure local evaluation of injected relay status; no network probe, bind, port or socket is created.",
          "cost": "No model, token, provider or billing cost.",
          "effect": "Returns a frozen report with status, usableForWake and reasons. It never opens a port, sends a packet or changes a relay setting.",
          "success": "Synthetic fixtures show only a trusted independent always-on fresh relay is usable and public/untrusted/unavailable/stale cases stay refused or untested. No real relay test was performed.",
          "undo": "Nothing was changed; relay state is read from injected facts only.",
          "recovery": "Make the relay trusted, independent, always-on, available and fresh; remove public ports. If the relay is unavailable or the host is asleep with no power, the honest state stays unreachable/sleep/untested — wait for an eligible state and re-evaluate.",
          "irreversibility": "No irreversible action; WoL is not a cold boot and the model refuses to equate them."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A LAN relay is trusted and always-on but exposes a public port. evaluateRelay refuses it and usableForWake is false; a stale-heartbeat relay is untested. Neither case promises a boot."
          }
        ]
      },
      "ar": {
        "title": "مرحّل ⁨LAN⁩ الموثوق و⁨Wake-on-LAN⁩ وحدود الإقلاع",
        "plainAnswer": "الإيقاظ من السكون محتاج مرحّل ⁨LAN⁩ موثوق مستقل دائم التشغيل مع ⁨heartbeat⁩ طازج ومن غير منافذ عامة. توفر المرحّل أو ⁨WoL⁩ عمره ما يوعد بـ ⁨cold⁩ ⁨boot⁩، والإقلاع عمره ما يتوعد من غير طاقة.",
        "sections": {
          "what": "⁨evaluateRelay⁩ بيرجّع ⁨supported⁩ أو ⁨unsupported⁩ أو ⁨untested⁩. المرحّل يبقى صالح للإيقاظ بس لما يكون موثوق ومستقل ودائم التشغيل ومتاح و⁨heartbeat⁩ طازج ومن غير منافذ عامة (مثلًا ⁨kind⁩ ⁨independent-lan-relay⁩). مسار المرحّل هو ⁨LAN⁩ خاص أو ⁨mobile⁩ ⁨transport⁩ خاص؛ مفيش منافذ عامة ولا ⁨port⁩ ⁨forwarding⁩.",
          "when": "اقراها قبل ما تعتمد على الإيقاظ. النموذج بيقيّم حالة مرحّل محقونة بس؛ مفيش مرحّل حي ولا ⁨socket⁩ ولا اتصال موبايل في الإصدار ده.",
          "how": "قدّم ⁨facts⁩ المرحّل مع ⁨lastHeartbeatAt⁩ والساعة المحقونة. مرحّل فيه ⁨publicPortsExposed:true⁩ أو غير موثوق أو مش مستقل أو مش دائم التشغيل أو مش متاح أو ⁨heartbeat⁩ قديم بيترفض/يبقى ⁨untested⁩. المرحّل الموثوق المستقل الدائم الطازج بيدي ⁨usableForWake:true⁩ بس؛ والإيقاظ لسه محتاج جهاز نايم وقدرة إيقاظ مثبتة.",
          "prerequisites": "مرحّل موثوق مستقل دائم التشغيل، ⁨heartbeat⁩ طازج، من غير منافذ عامة، وجهاز في السكون مع دعم ⁨WoL⁩ وجاهزية مثبتة. للإقلاع من إطفاء، ⁨WoL⁩ برا النطاق.",
          "scope": "تقييم المرحّل وأهلية الإيقاظ بس. مفيش تعريض عام ولا ⁨remote⁩ ⁨shell⁩ ولا تخطي تسجيل الدخول/⁨FileVault⁩ ولا وعد إقلاع من غير طاقة.",
          "dataDestination": "تقييم نقي محلي لحالة مرحّل محقونة؛ مفيش فحص شبكة ولا ⁨bind⁩ ولا منفذ ولا ⁨socket⁩ بيتعمل.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة.",
          "effect": "بيرجّع تقرير مجمّد فيه ⁨status⁩ و⁨usableForWake⁩ وأسباب. عمره ما يفتح منفذ أو يبعت حزمة أو يغيّر إعداد مرحّل.",
          "success": "⁨fixtures⁩ اصطناعية بتورّي إن المرحّل الموثوق المستقل الدائم الطازج بس هو الصالح وحالات العام/غير الموثوق/غير المتاح/القديم تفضل مرفوضة أو ⁨untested⁩. مفيش اختبار مرحّل حقيقي اتعمل.",
          "undo": "مفيش حاجة اتغيرت؛ حالة المرحّل بتتقرا من ⁨facts⁩ محقونة بس.",
          "recovery": "خلّي المرحّل موثوق ومستقل ودائم التشغيل ومتاح وطازج؛ وشيل المنافذ العامة. لو المرحّل مش متاح أو الجهاز نايم من غير طاقة، الحالة الأمينة تفضل ⁨unreachable/sleep/untested⁩ — استنى حالة مؤهّلة وأعد التقييم.",
          "irreversibility": "مفيش فعل لا رجعة فيه؛ ⁨WoL⁩ مش ⁨cold⁩ ⁨boot⁩ والنموذج بيرفض يساويهم."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "مرحّل ⁨LAN⁩ موثوق ودائم التشغيل بس بيعرّض منفذ عام. ⁨evaluateRelay⁩ بيرفضه و⁨usableForWake⁩ ⁨false⁩؛ ومرحّل بـ ⁨heartbeat⁩ قديم يبقى ⁨untested⁩. ولا حالة منهم بتوعد بإقلاع."
          }
        ]
      }
    }
  },
  'power-states':   {
    "articleId": "power-recovery",
    "slug": "power-recovery",
    "anchor": "states",
    "locales": {
      "en": {
        "title": "Power states: seven honest states",
        "plainAnswer": "The model reports exactly one of seven honest states — unreachable, sleep, wake_requested, booting, login_or_filevault_required, ready or confirmed_off. ready needs a fresh authenticated health check; confirmed_off needs fresh confirmation; wake_requested is not boot and WoL is not cold boot.",
        "sections": {
          "what": "POWER_RECOVERY_STATES are unreachable, sleep, wake_requested, booting, login_or_filevault_required, ready and confirmed_off. derivePowerState composes them from injected relay/host/heartbeat/health/wake-request/off facts and an injected clock. It also reports boot.canWakeFromSleep, boot.canColdBoot, wolIsColdBoot:false and guaranteesBoot:false.",
          "when": "Read whenever a state badge or wake result is shown. The model only derives a state from injected observations; no live probe exists in this build.",
          "how": "A wake request moves sleep → wake_requested (observation only) → booting → login_or_filevault_required → ready. ready requires a fresh authenticated:true, ok:true health check; confirmed_off requires fresh confirmation. A stale heartbeat is unreachable. A host with no power source cannot be promised to boot; login_or_filevault_required is never bypassed by restart, force or WoL.",
          "prerequisites": "Injected observation facts and an injected clock (now). Missing/freshness-failing observations stay honest rather than defaulting to ready.",
          "scope": "State derivation only for the supplied observation; no polling, sensor read, network probe or device action.",
          "dataDestination": "Pure local computation over injected data; no network, device, account or storage access.",
          "cost": "No model, token, provider or billing cost.",
          "effect": "Returns a frozen report with state plus boot capabilities and reasons; it changes nothing and sends nothing.",
          "success": "Synthetic fixtures cover all seven states, relay-down/both-asleep, stale heartbeat, authenticated health before ready, fresh confirmation for confirmed_off, and WoL ≠ cold boot. No real device state was observed.",
          "undo": "Nothing changed; re-derive with fresh injected observations to get a new state.",
          "recovery": "Fix the observation (fresh authenticated health for ready, fresh confirmation for confirmed_off), or wait for an allowed state. On relay down or both asleep the state stays honest — usually unreachable or sleep. Never force a bypass.",
          "irreversibility": "No irreversible action; the derived state is read-only and WoL is never treated as cold boot or a boot guarantee."
        },
        "examples": [
          {
            "title": "Synthetic example",
            "body": "A wake request is sent while the host is asleep; the derived state is wake_requested, not booting or ready. After a fresh authenticated:true, ok:true health check the state becomes ready; a stale heartbeat gives unreachable instead."
          }
        ]
      },
      "ar": {
        "title": "حالات الطاقة: سبع حالات أمينة",
        "plainAnswer": "النموذج بيرجّع بالظبط واحدة من سبع حالات أمينة — ⁨unreachable⁩ و⁨sleep⁩ و⁨wake_requested⁩ و⁨booting⁩ و⁨login_or_filevault_required⁩ و⁨ready⁩ و⁨confirmed_off⁩. ⁨ready⁩ محتاجة فحص صحي موثّق طازج؛ و⁨confirmed_off⁩ محتاجة تأكيد طازج؛ و⁨wake_requested⁩ مش إقلاع و⁨WoL⁩ مش ⁨cold⁩ ⁨boot⁩.",
        "sections": {
          "what": "⁨POWER_RECOVERY_STATES⁩ هي ⁨unreachable⁩ و⁨sleep⁩ و⁨wake_requested⁩ و⁨booting⁩ و⁨login_or_filevault_required⁩ و⁨ready⁩ و⁨confirmed_off⁩. ⁨derivePowerState⁩ بتكوّنها من ⁨facts⁩ مرحّل/جهاز/⁨heartbeat/health⁩/طلب إيقاظ/إطفاء محقونة مع ساعة محقونة. وبترجّع كمان ⁨boot.canWakeFromSleep⁩ و⁨boot.canColdBoot⁩ و⁨wolIsColdBoot:false⁩ و⁨guaranteesBoot:false⁩.",
          "when": "اقراها وقت ما تظهر شارة حالة أو نتيجة إيقاظ. النموذج بيشتق الحالة من ملاحظات محقونة بس؛ مفيش فحص حي في الإصدار ده.",
          "how": "طلب الإيقاظ بينقل ⁨sleep⁩ → ⁨wake_requested⁩ (ملاحظة بس) → ⁨booting⁩ → ⁨login_or_filevault_required⁩ → ⁨ready⁩. ⁨ready⁩ محتاجة فحص صحي طازج ⁨authenticated:true⁩, ⁨ok:true⁩؛ و⁨confirmed_off⁩ محتاجة تأكيد طازج. ⁨heartbeat⁩ القديم يبقى ⁨unreachable⁩. الجهاز اللي من غير مصدر طاقة ما ينفعش يتوعد بالإقلاع؛ و⁨login_or_filevault_required⁩ عمره ما يتخطى بإعادة تشغيل أو ⁨force⁩ أو ⁨WoL⁩.",
          "prerequisites": "⁨facts⁩ ملاحظة محقونة وساعة محقونة (⁨now⁩). الملاحظات الناقصة/غير الطازجة بتفضل أمينة بدل ما تتحول لـ ⁨ready⁩.",
          "scope": "اشتقاق الحالة للملاحظة المقدمة بس؛ مفيش ⁨polling⁩ ولا قراءة حساس ولا فحص شبكة ولا فعل جهاز.",
          "dataDestination": "حساب نقي محلي على بيانات محقونة؛ مفيش شبكة ولا جهاز ولا حساب ولا تخزين.",
          "cost": "مفيش تكلفة موديل أو توكنز أو مزود أو فوترة.",
          "effect": "بيرجّع تقرير مجمّد فيه الحالة وقدرات الإقلاع والأسباب؛ ما بيغيّرش حاجة وما بيبعتش حاجة.",
          "success": "⁨fixtures⁩ اصطناعية بتغطي السبعة حالات، والمرحّل واقع/الاتنين نايمين، و⁨heartbeat⁩ قديم، والفحص الصحي الموثق قبل ⁨ready⁩، والتأكيد الطازج لـ ⁨confirmed_off⁩، و⁨WoL⁩ ≠ ⁨cold⁩ ⁨boot⁩. مفيش حالة جهاز حقيقية اتلاحظت.",
          "undo": "مفيش حاجة اتغيرت؛ اشتق تاني بملاحظات محقونة طازجة عشان تجيب حالة جديدة.",
          "recovery": "صلّح الملاحظة (فحص صحي موثق طازج لـ ⁨ready⁩، أو تأكيد طازج لـ ⁨confirmed_off⁩)، أو استنى حالة مسموحة. عند وقوع المرحّل أو نوم الاتنين الحالة تفضل أمينة — غالبًا ⁨unreachable⁩ أو ⁨sleep⁩. عمرك ما تفرض تخطيًا.",
          "irreversibility": "مفيش فعل لا رجعة فيه؛ الحالة المشتقة للقراءة فقط و⁨WoL⁩ عمره ما يتعامل كـ ⁨cold⁩ ⁨boot⁩ أو ضمان إقلاع."
        },
        "examples": [
          {
            "title": "مثال اصطناعي",
            "body": "طلب إيقاظ اتبعت والجهاز نايم؛ الحالة المشتقة ⁨wake_requested⁩، مش ⁨booting⁩ ولا ⁨ready⁩. بعد فحص صحي طازج ⁨authenticated:true⁩, ⁨ok:true⁩ الحالة تبقى ⁨ready⁩؛ و⁨heartbeat⁩ قديم يدي ⁨unreachable⁩ بدل كده."
          }
        ]
      }
    }
  },
};

export const CONTEXTUAL_HELP_CONTENT = deepFreeze(CONTENT_DEFINITIONS);

/**
 * Per-helpId article references that override the content default.
 *
 * A content set owns one default article reference, used by all its entries.
 * Where one content set feeds several controls whose best matching merged-help
 * section differs, this map names the more specific real article anchor for
 * that one helpId. Targets are validated with the same injected anchorExists
 * callback as the content defaults; no target is assumed to exist.
 */
export const CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS = deepFreeze({
  'chat.model': { articleId: 'models-privacy-budget', slug: 'models-privacy-budget', anchor: 'model-selection' },
  'settings.models.default-model': { articleId: 'models-privacy-budget', slug: 'models-privacy-budget', anchor: 'model-selection' },
  'settings.models.routing': { articleId: 'models-privacy-budget', slug: 'models-privacy-budget', anchor: 'model-selection' },
  'settings.plugins.revoke': { articleId: 'plugin-permissions-oauth', slug: 'plugin-permissions-oauth', anchor: 'revoke' },
  'workspace.delete': { articleId: 'workspace-deletion', slug: 'workspace-deletion', anchor: 'what' },
  'remote.revoke-device': { articleId: 'remote-device-loss', slug: 'remote-device-loss', anchor: 'lost-device' },
  'queue.resume': { articleId: 'goals-pause-resume-delete', slug: 'goals-pause-resume-delete', anchor: 'resume' },
  'workspace.tree.smart-views': { articleId: 'workspace-tree', slug: 'workspace-tree', anchor: 'smart-views' },
  'workspace.tree.archive': { articleId: 'workspace-tree', slug: 'workspace-tree', anchor: 'archive-restore-trash' },
  'workspace.tree.restore': { articleId: 'workspace-tree', slug: 'workspace-tree', anchor: 'archive-restore-trash' },
  'workspace.tree.move': { articleId: 'workspace-tree', slug: 'workspace-tree', anchor: 'archive-restore-trash' },
  'rich.response.tables': { articleId: 'rich-responses', slug: 'rich-responses', anchor: 'views' },
  'rich.response.copy': { articleId: 'rich-responses', slug: 'rich-responses', anchor: 'copy-export' },
  'rich.response.columns': { articleId: 'rich-responses', slug: 'rich-responses', anchor: 'columns' },
  'rich.response.bidi': { articleId: 'rich-responses', slug: 'rich-responses', anchor: 'bidi-accessibility' },
  'settings.account-security.grant-consent': { articleId: 'account-security', slug: 'account-security', anchor: 'grant-consent' },
  'settings.account-security.withdraw-consent': { articleId: 'account-security', slug: 'account-security', anchor: 'withdraw-consent' },
  'settings.account-security.revoke': { articleId: 'account-security', slug: 'account-security', anchor: 'revoke-delete' },
  'settings.account-security.delete': { articleId: 'account-security', slug: 'account-security', anchor: 'revoke-delete' },
  'settings.account-security.recent-auth': { articleId: 'account-security', slug: 'account-security', anchor: 'status-and-recent-auth' },
  'settings.account-security.terminal': { articleId: 'account-security', slug: 'account-security', anchor: 'terminal-signed-out' },
});

function articleRefForEntry(helpId, content) {
  const override = CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS[helpId];
  if (override === undefined) {
    return { articleId: content.articleId, slug: content.slug, anchor: content.anchor };
  }
  return {
    articleId: override.articleId ?? content.articleId,
    slug: override.slug ?? content.slug,
    anchor: override.anchor ?? content.anchor,
  };
}

const ENTRY_DEFINITIONS = [
  // Consequential confirmations: the seven V10 H04 topics. Each is shown
  // before confirm and carries the full required-section set.
  { helpId: 'confirm.permission-mode', kind: 'confirmation', topic: 'permission-mode', tier: 'consequential', contentId: 'permission-mode' },
  { helpId: 'confirm.model-destination', kind: 'confirmation', topic: 'model-destination', tier: 'consequential', contentId: 'model-destination' },
  { helpId: 'confirm.plugin-grant', kind: 'confirmation', topic: 'plugin-grant', tier: 'consequential', contentId: 'plugin-grant' },
  { helpId: 'confirm.workspace-boundary', kind: 'confirmation', topic: 'workspace-boundary', tier: 'consequential', contentId: 'workspace-boundary' },
  { helpId: 'confirm.queue-action', kind: 'confirmation', topic: 'queue-action', tier: 'consequential', contentId: 'queue-action' },
  { helpId: 'confirm.remote-access', kind: 'confirmation', topic: 'remote-access', tier: 'consequential', contentId: 'remote-access' },
  { helpId: 'confirm.destructive-recovery', kind: 'confirmation', topic: 'destructive-recovery', tier: 'consequential', contentId: 'destructive-recovery' },

  // Principal surfaces — the contextual `?` next to a section heading.
  { helpId: 'surface.chat', kind: 'surface', surface: 'chat', tier: 'routine', contentId: 'chat-overview' },
  { helpId: 'surface.queue', kind: 'surface', surface: 'queue', tier: 'routine', contentId: 'queue-overview' },
  { helpId: 'surface.settings.permissions', kind: 'surface', surface: 'settings.permissions', tier: 'routine', contentId: 'permissions-overview' },
  { helpId: 'surface.settings.plugins', kind: 'surface', surface: 'settings.plugins', tier: 'routine', contentId: 'plugins-overview' },
  { helpId: 'surface.remote', kind: 'surface', surface: 'remote', tier: 'routine', contentId: 'remote-overview' },
  { helpId: 'surface.workspace', kind: 'surface', surface: 'workspace', tier: 'routine', contentId: 'workspace-overview' },
  { helpId: 'surface.backup', kind: 'surface', surface: 'backup', tier: 'routine', contentId: 'backup-overview' },

  // Permission mode + Full Admin hard boundaries.
  { helpId: 'settings.permissions.mode', kind: 'control', surface: 'settings.permissions', control: 'mode', tier: 'consequential', contentId: 'permission-mode' },
  { helpId: 'settings.permissions.full-admin', kind: 'control', surface: 'settings.permissions', control: 'full-admin', tier: 'consequential', contentId: 'full-admin' },

  // Model / destination choices.
  { helpId: 'chat.model', kind: 'control', surface: 'chat', control: 'model', tier: 'consequential', contentId: 'model-destination' },
  { helpId: 'settings.models.default-model', kind: 'control', surface: 'settings.models', control: 'default-model', tier: 'consequential', contentId: 'model-destination' },
  { helpId: 'settings.models.routing', kind: 'control', surface: 'settings.models', control: 'routing', tier: 'consequential', contentId: 'model-destination' },

  // Plugin grants.
  { helpId: 'settings.plugins.grant', kind: 'control', surface: 'settings.plugins', control: 'grant', tier: 'consequential', contentId: 'plugin-grant' },
  { helpId: 'settings.plugins.allow-unverified', kind: 'control', surface: 'settings.plugins', control: 'allow-unverified', tier: 'consequential', contentId: 'plugin-grant' },
  { helpId: 'settings.plugins.revoke', kind: 'control', surface: 'settings.plugins', control: 'revoke', tier: 'consequential', contentId: 'plugin-grant' },

  // Workspace boundaries.
  { helpId: 'workspace.switch', kind: 'control', surface: 'workspace', control: 'switch', tier: 'routine', contentId: 'workspace-boundary' },
  { helpId: 'workspace.isolation', kind: 'control', surface: 'workspace', control: 'isolation', tier: 'routine', contentId: 'workspace-boundary' },
  { helpId: 'workspace.delete', kind: 'control', surface: 'workspace', control: 'delete', tier: 'consequential', contentId: 'destructive-recovery' },

  // Remote access.
  { helpId: 'remote.scopes', kind: 'control', surface: 'remote', control: 'scopes', tier: 'consequential', contentId: 'remote-access' },
  { helpId: 'remote.pair', kind: 'control', surface: 'remote', control: 'pair', tier: 'consequential', contentId: 'remote-access' },
  { helpId: 'remote.revoke-device', kind: 'control', surface: 'remote', control: 'revoke-device', tier: 'consequential', contentId: 'remote-access' },

  // Destructive / recovery controls.
  { helpId: 'backup.restore', kind: 'control', surface: 'backup', control: 'restore', tier: 'consequential', contentId: 'destructive-recovery' },
  { helpId: 'chat.emergency-stop', kind: 'control', surface: 'chat', control: 'emergency-stop', tier: 'consequential', contentId: 'emergency-stop' },

  // Steer: generic control, four explicit stages, and the disabled state.
  { helpId: 'chat.steer', kind: 'control', surface: 'chat', control: 'steer', tier: 'consequential', contentId: 'steer' },
  { helpId: 'chat.steer.stage.submission', kind: 'control', surface: 'chat', control: 'steer', action: 'submission', tier: 'consequential', contentId: 'steer-submission' },
  { helpId: 'chat.steer.stage.delivery', kind: 'control', surface: 'chat', control: 'steer', action: 'delivery', tier: 'consequential', contentId: 'steer-delivery' },
  { helpId: 'chat.steer.stage.incorporation', kind: 'control', surface: 'chat', control: 'steer', action: 'incorporation', tier: 'consequential', contentId: 'steer-incorporation' },
  { helpId: 'chat.steer.stage.completion', kind: 'control', surface: 'chat', control: 'steer', action: 'completion', tier: 'consequential', contentId: 'steer-completion' },
  { helpId: 'chat.steer.disabled', kind: 'control', surface: 'chat', control: 'steer', state: 'disabled', tier: 'consequential', contentId: 'steer-disabled' },

  // Queue actions (including the disabled Send now state).
  { helpId: 'queue.send-now', kind: 'control', surface: 'queue', control: 'send-now', tier: 'consequential', contentId: 'queue-send-now' },
  { helpId: 'queue.send-now.disabled', kind: 'control', surface: 'queue', control: 'send-now', state: 'disabled', tier: 'consequential', contentId: 'queue-send-now-disabled' },
  { helpId: 'queue.pause', kind: 'control', surface: 'queue', control: 'pause', tier: 'routine', contentId: 'queue-pause-resume' },
  { helpId: 'queue.resume', kind: 'control', surface: 'queue', control: 'resume', tier: 'routine', contentId: 'queue-pause-resume' },
  { helpId: 'queue.cancel', kind: 'control', surface: 'queue', control: 'cancel', tier: 'consequential', contentId: 'queue-cancel' },
  { helpId: 'queue.delete', kind: 'control', surface: 'queue', control: 'delete', tier: 'consequential', contentId: 'queue-delete' },
  { helpId: 'queue.edit', kind: 'control', surface: 'queue', control: 'edit', tier: 'routine', contentId: 'queue-edit-retry-reorder' },
  { helpId: 'queue.retry', kind: 'control', surface: 'queue', control: 'retry', tier: 'routine', contentId: 'queue-edit-retry-reorder' },
  { helpId: 'queue.reorder', kind: 'control', surface: 'queue', control: 'reorder', tier: 'routine', contentId: 'queue-edit-retry-reorder' },
  // Unified Workspace tree and Rich responses controls (metadata-only; DOM triggers wired in the next slice).
  { helpId: 'workspace.tree', kind: 'control', surface: 'workspace', control: 'tree', tier: 'routine', contentId: 'workspace-tree' },
  { helpId: 'workspace.tree.smart-views', kind: 'control', surface: 'workspace', control: 'tree', action: 'smart-views', tier: 'routine', contentId: 'workspace-tree' },
  { helpId: 'workspace.tree.archive', kind: 'control', surface: 'workspace', control: 'tree', action: 'archive', tier: 'consequential', contentId: 'workspace-tree' },
  { helpId: 'workspace.tree.restore', kind: 'control', surface: 'workspace', control: 'tree', action: 'restore', tier: 'routine', contentId: 'workspace-tree' },
  { helpId: 'workspace.tree.move', kind: 'control', surface: 'workspace', control: 'tree', action: 'move', tier: 'consequential', contentId: 'workspace-tree' },
  { helpId: 'rich.response', kind: 'control', surface: 'chat', control: 'rich-response', tier: 'routine', contentId: 'rich-responses' },
  { helpId: 'rich.response.tables', kind: 'control', surface: 'chat', control: 'rich-response', action: 'tables', tier: 'routine', contentId: 'rich-responses' },
  { helpId: 'rich.response.copy', kind: 'control', surface: 'chat', control: 'rich-response', action: 'copy', tier: 'routine', contentId: 'rich-responses' },
  { helpId: 'rich.response.columns', kind: 'control', surface: 'chat', control: 'rich-response', action: 'columns', tier: 'routine', contentId: 'rich-responses' },
  { helpId: 'rich.response.bidi', kind: 'control', surface: 'chat', control: 'rich-response', action: 'bidi', tier: 'routine', contentId: 'rich-responses' },
  // Account security — metadata-only contextual helpIds (Settings → Account security; DOM hooks in the next slice).
  { helpId: 'settings.account-security', kind: 'control', surface: 'settings.account-security', control: 'account-security', tier: 'consequential', contentId: 'account-security' },
  { helpId: 'settings.account-security.grant-consent', kind: 'control', surface: 'settings.account-security', control: 'account-security', action: 'grant-consent', tier: 'consequential', contentId: 'account-security-grant-consent' },
  { helpId: 'settings.account-security.withdraw-consent', kind: 'control', surface: 'settings.account-security', control: 'account-security', action: 'withdraw-consent', tier: 'consequential', contentId: 'account-security-withdraw-consent' },
  { helpId: 'settings.account-security.revoke', kind: 'control', surface: 'settings.account-security', control: 'account-security', action: 'revoke', tier: 'consequential', contentId: 'account-security-revoke' },
  { helpId: 'settings.account-security.delete', kind: 'control', surface: 'settings.account-security', control: 'account-security', action: 'delete', tier: 'consequential', contentId: 'account-security-delete' },
  { helpId: 'settings.account-security.recent-auth', kind: 'control', surface: 'settings.account-security', control: 'account-security', action: 'recent-auth', tier: 'consequential', contentId: 'account-security-recent-auth' },
  { helpId: 'settings.account-security.terminal', kind: 'control', surface: 'settings.account-security', control: 'account-security', action: 'terminal', tier: 'consequential', contentId: 'account-security-terminal' },
  // Device Power & Recovery — metadata-only contextual helpIds for the pure synthetic PWR model (SW-621 PWR-10; DOM hooks in the next slice).
  { helpId: 'surface.power-recovery', kind: 'surface', surface: 'power-recovery', tier: 'routine', contentId: 'power-panel' },
  { helpId: 'power-recovery.panel', kind: 'control', surface: 'power-recovery', control: 'panel', tier: 'routine', contentId: 'power-panel' },
  { helpId: 'power-recovery.readiness', kind: 'control', surface: 'power-recovery', control: 'readiness', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.architecture', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'architecture', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.os_security', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'os-security', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.agents', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'agents', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.tools', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'tools', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.battery_health', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'battery-health', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.ac_power', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'ac-power', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.thermal_resource', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'thermal-resource', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.network_adapter', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'network-adapter', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.wake_settings', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'wake-settings', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.lid', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'lid', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.login_filevault', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'login-filevault', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.readiness.independent_relay', kind: 'control', surface: 'power-recovery', control: 'readiness', action: 'independent-relay', tier: 'routine', contentId: 'power-readiness' },
  { helpId: 'power-recovery.capabilities', kind: 'control', surface: 'power-recovery', control: 'capabilities', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.wake', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'wake', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.ac_restore', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'ac-restore', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.keep_awake', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'keep-awake', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.lock', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'lock', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.sleep', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'sleep', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.restart', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'restart', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.shutdown', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'shutdown', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.diagnostics', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'diagnostics', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.capability.workload_transfer', kind: 'control', surface: 'power-recovery', control: 'capability', action: 'workload-transfer', tier: 'consequential', contentId: 'power-capabilities' },
  { helpId: 'power-recovery.thresholds', kind: 'control', surface: 'power-recovery', control: 'thresholds', tier: 'consequential', contentId: 'power-thresholds' },
  { helpId: 'power-recovery.transfer', kind: 'control', surface: 'power-recovery', control: 'transfer', tier: 'consequential', contentId: 'power-transfer' },
  { helpId: 'power-recovery.account-isolation', kind: 'control', surface: 'power-recovery', control: 'account-isolation', tier: 'consequential', contentId: 'power-account-isolation' },
  { helpId: 'power-recovery.matrix', kind: 'control', surface: 'power-recovery', control: 'matrix', tier: 'routine', contentId: 'power-intel-matrix' },
  { helpId: 'power-recovery.matrix.intel', kind: 'control', surface: 'power-recovery', control: 'matrix', action: 'intel', tier: 'routine', contentId: 'power-intel-matrix' },
  { helpId: 'power-recovery.relay', kind: 'control', surface: 'power-recovery', control: 'relay', tier: 'routine', contentId: 'power-relay' },
  { helpId: 'power-recovery.states', kind: 'control', surface: 'power-recovery', control: 'states', tier: 'routine', contentId: 'power-states' },
  { helpId: 'power-recovery.state.unreachable', kind: 'control', surface: 'power-recovery', control: 'state', action: 'unreachable', tier: 'routine', contentId: 'power-states' },
  { helpId: 'power-recovery.state.sleep', kind: 'control', surface: 'power-recovery', control: 'state', action: 'sleep', tier: 'routine', contentId: 'power-states' },
  { helpId: 'power-recovery.state.wake_requested', kind: 'control', surface: 'power-recovery', control: 'state', action: 'wake-requested', tier: 'routine', contentId: 'power-states' },
  { helpId: 'power-recovery.state.booting', kind: 'control', surface: 'power-recovery', control: 'state', action: 'booting', tier: 'routine', contentId: 'power-states' },
  { helpId: 'power-recovery.state.login_or_filevault_required', kind: 'control', surface: 'power-recovery', control: 'state', action: 'login-or-filevault-required', tier: 'routine', contentId: 'power-states' },
  { helpId: 'power-recovery.state.ready', kind: 'control', surface: 'power-recovery', control: 'state', action: 'ready', tier: 'routine', contentId: 'power-states' },
  { helpId: 'power-recovery.state.confirmed_off', kind: 'control', surface: 'power-recovery', control: 'state', action: 'confirmed-off', tier: 'routine', contentId: 'power-states' },
];

export const CONTEXTUAL_HELP_ENTRIES = deepFreeze(ENTRY_DEFINITIONS);

/** Cached default registry; built lazily on first use and always frozen. */
export const CONTEXTUAL_HELP_REGISTRY = getDefaultContextualHelpRegistry();
