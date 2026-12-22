// V10 H05/H06/H07 — pure deterministic help quality, accessibility and
// localization audit.
//
// Scope: pure, deterministic, offline. No filesystem, network, timers,
// randomness or process state. The caller injects the versioned help source
// (docs/help/shall-help.v1.json) and, optionally, rendered UI/accessibility
// metadata. The benchmark is computed in-process from the injected source
// through the pure helpCenter search core, so an aggregate supplied by a caller
// can never hide a failing critical query.
//
// The audit is read-only and never triggers the action an article describes.
// Every failure carries a plain-language remedy. `ok` is false whenever any
// finding exists; `criticalFailures` keeps critical-item failures visible in a
// separate list so an aggregate rate can never hide one.
//
// Public surface:
//   auditHelpQuality(source, { now?, rendered?, benchmark?, thresholds?, rtlLocales? })
//   checkHelpQuality (alias)
//   helpTextDirection(locale, rtlLocales?)
//   detectUnsafeHelpPatterns(text)
//   HELP_QUALITY_SCHEMA / HELP_QUALITY_POLICY / HELP_QUALITY_DIMENSIONS
//   HELP_RTL_LOCALES / HELP_SANITIZER_RULE_IDS

import { buildHelpIndex, searchHelp } from './helpCenter.js';

export const HELP_QUALITY_SCHEMA = 'shall.help.quality.v1';
export const HELP_QUALITY_VERSION = 1;

// Predeclared audit defaults. The crosswalk H07 names >=95% top-3 and
// critical-first; the top-1 default and the query-count minimum are the
// predeclared floors of this audit. Callers may raise them (options.thresholds
// or source.policy.quality) but not lower them below these floors.
export const HELP_QUALITY_POLICY = Object.freeze({
  staleCriticalAfterDays: 120,
  minQueriesPerPrimaryLocale: 50,
  minCriticalQueriesPerPrimaryLocale: 1,
  top1Rate: 0.9,
  top3Rate: 0.95,
});

export const HELP_QUALITY_DIMENSIONS = Object.freeze([
  'source',
  'locales',
  'localization',
  'structure',
  'rtl',
  'accessibility',
  'capability',
  'content',
  'review',
  'links',
  'benchmark',
]);

export const HELP_RTL_LOCALES = Object.freeze(['ar', 'he', 'fa', 'ur']);

const DAY_MS = 24 * 60 * 60 * 1000;
const SUPPORTED_BIDI_ISOLATE_OPENERS = new Set(['\u2066', '\u2067', '\u2068']);
const BIDI_PDI = '\u2069';
const BIDI_OVERRIDE_RE = /[\u202A-\u202E\u206A-\u206F]/;
const KEBAB_RE = /^[a-z0-9][a-z0-9-]*$/;

// Credential/sensitive-data rules applied to examples and all user-facing help
// text. The audit never echoes the matched value; findings carry only the rule
// id and a sanitizing remedy.
const SANITIZER_RULES = Object.freeze([
  Object.freeze({
    id: 'jwt-token',
    description: 'JWT-like three-part token',
    test: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{2,}\b/,
  }),
  Object.freeze({
    id: 'bearer-token',
    description: 'Bearer credential',
    test: /\bBearer\s+[A-Za-z0-9._~+\/-]{8,}=*/i,
  }),
  Object.freeze({
    id: 'private-key-block',
    description: 'private key block',
    test: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  }),
  Object.freeze({
    id: 'github-token',
    description: 'GitHub-style token',
    test: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/,
  }),
  Object.freeze({
    id: 'openai-style-key',
    description: 'sk-style API key',
    test: /\bsk-[A-Za-z0-9_-]{16,}\b/,
  }),
  Object.freeze({
    id: 'aws-access-key',
    description: 'AWS access-key id',
    test: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  }),
  Object.freeze({
    id: 'google-api-key',
    description: 'Google API key',
    test: /\bAIza[0-9A-Za-z_-]{20,}\b/,
  }),
  Object.freeze({
    id: 'slack-token',
    description: 'Slack token',
    test: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  }),
  Object.freeze({
    id: 'private-absolute-path',
    description: 'private absolute home/root path',
    test: /(?:^|[\s"'`(])(?:\/Users\/[^/\s"'`]+\/|\/home\/[^/\s"'`]+\/|[A-Za-z]:\\Users\\[^\\\s"'`]+\\|\/root\/)/,
  }),
  Object.freeze({
    id: 'owner-real-env-marker',
    description: 'owner real-environment marker',
    test: /\b(?:REAL_OWNER_ENV|OWNER_REAL_ENV|OWNER_REAL|REAL_OWNER|SHALL_OWNER_[A-Z0-9_]+|OWNER_(?:GOOGLE_ACCOUNT_EMAIL|SUPPORT_EMAIL|EMAIL|HOME|PROFILE))\b/,
  }),
  Object.freeze({
    id: 'real-profile-marker',
    description: 'real owner profile/workspace marker',
    test: /(?:\.dsh\/profiles\/desktop|Peraonal\/Work\/ShallControlCenter|\.worktrees\/worker-)/i,
  }),
  Object.freeze({
    id: 'real-email',
    description: 'real email address',
    test: /[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b|example\.invalid\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  }),
  Object.freeze({
    id: 'secret-assignment',
    description: 'secret-like assignment value',
    test: /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd)\s*[:=]\s*["']?[A-Za-z0-9!_.\/+]{12,}/i,
  }),
]);

export const HELP_SANITIZER_RULE_IDS = Object.freeze(SANITIZER_RULES.map((rule) => rule.id));

const SANITIZER_REMEDIES = Object.freeze({
  'jwt-token': 'Replace the real token with an obvious placeholder such as <redacted>; examples must contain invented data only.',
  'bearer-token': 'Remove the Bearer credential and use an obvious placeholder such as <redacted> or a synthetic token; examples must contain invented data only.',
  'private-key-block': 'Remove the private key from the article/example and use a placeholder path or label instead.',
  'github-token': 'Replace the credential with an obvious placeholder such as <redacted>; use invented fixture values only.',
  'openai-style-key': 'Replace the API key with an obvious placeholder such as <redacted>; use invented fixture values only.',
  'aws-access-key': 'Replace the access-key id with an obvious placeholder such as <redacted>; use invented fixture values only.',
  'google-api-key': 'Replace the API key with an obvious placeholder such as <redacted>; use invented fixture values only.',
  'slack-token': 'Replace the token with an obvious placeholder such as <redacted>; use invented fixture values only.',
  'private-absolute-path': 'Replace the machine-specific path with a neutral placeholder such as <workspace> or a disposable synthetic path.',
  'owner-real-env-marker': 'Remove the owner-environment marker and use a neutral placeholder (for example OWNER_EMAIL) or invented fixture values.',
  'real-profile-marker': 'Remove the owner profile/workspace path and use a neutral placeholder such as <profile> or <workspace>.',
  'real-email': 'Replace the personal email with an example.invalid placeholder or remove it.',
  'secret-assignment': 'Replace the assigned value with <redacted> or a clear placeholder; never show a real secret or passphrase.',
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asString = (value) => (typeof value === 'string' ? value : '');

function uniqueStrings(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    if (typeof entry === 'string' && entry && !out.includes(entry)) out.push(entry);
  }
  return out;
}

function isoMs(value) {
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

function round(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function numberOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function joinPath(base, key) {
  return base ? `${base}.${key}` : key;
}

/**
 * Expected base text direction for a locale. Arabic and the other standard
 * RTL locales are RTL; every other declared locale is LTR. Callers may pass a
 * stricter list of RTL locales.
 */
export function helpTextDirection(locale, rtlLocales = HELP_RTL_LOCALES) {
  const list = Array.isArray(rtlLocales) ? rtlLocales : HELP_RTL_LOCALES;
  return list.includes(locale) ? 'rtl' : 'ltr';
}

/**
 * Return the sanitizer rule ids that match a piece of help text. Pure; returns
 * ids/descriptions only, never the matched secret value.
 */
export function detectUnsafeHelpPatterns(text) {
  const value = asString(text);
  if (!value) return [];
  const hits = [];
  for (const rule of SANITIZER_RULES) {
    if (rule.test.test(value)) hits.push({ id: rule.id, description: rule.description });
  }
  return hits;
}

function resolveQualityPolicy(source, options) {
  const sourcePolicy = isRecord(source?.policy) ? source.policy : {};
  const custom = {
    ...(isRecord(sourcePolicy.quality) ? sourcePolicy.quality : {}),
    ...(isRecord(sourcePolicy.benchmark) ? sourcePolicy.benchmark : {}),
    ...(isRecord(options.thresholds) ? options.thresholds : {}),
  };
  const staleDaysRaw = numberOr(
    options.staleCriticalAfterDays ?? custom.staleCriticalAfterDays ?? sourcePolicy.staleCriticalAfterDays,
    HELP_QUALITY_POLICY.staleCriticalAfterDays,
  );
  const staleCriticalAfterDays = Math.max(1, staleDaysRaw);
  const minQueriesPerPrimaryLocale = Math.max(
    HELP_QUALITY_POLICY.minQueriesPerPrimaryLocale,
    numberOr(custom.minQueriesPerPrimaryLocale, HELP_QUALITY_POLICY.minQueriesPerPrimaryLocale),
  );
  const minCriticalQueriesPerPrimaryLocale = Math.max(
    HELP_QUALITY_POLICY.minCriticalQueriesPerPrimaryLocale,
    numberOr(custom.minCriticalQueriesPerPrimaryLocale, HELP_QUALITY_POLICY.minCriticalQueriesPerPrimaryLocale),
  );
  const top1Rate = Math.max(
    HELP_QUALITY_POLICY.top1Rate,
    clamp01(numberOr(custom.top1Rate, HELP_QUALITY_POLICY.top1Rate)),
  );
  const top3Rate = Math.max(
    HELP_QUALITY_POLICY.top3Rate,
    clamp01(numberOr(custom.top3Rate, HELP_QUALITY_POLICY.top3Rate)),
  );
  const behaviorBaseline = typeof options.behaviorBaseline === 'string' && options.behaviorBaseline
    ? options.behaviorBaseline
    : typeof sourcePolicy.behaviorBaseline === 'string' && sourcePolicy.behaviorBaseline
      ? sourcePolicy.behaviorBaseline
      : null;
  return {
    staleCriticalAfterDays,
    minQueriesPerPrimaryLocale,
    minCriticalQueriesPerPrimaryLocale,
    top1Rate,
    top3Rate,
    behaviorBaseline,
  };
}

// ---------------------------------------------------------------------------
// Technical identifiers + bidi helpers
// ---------------------------------------------------------------------------

const LATIN_TOKEN_RE = /[A-Za-z][A-Za-z0-9_/.:-]*[A-Za-z0-9]|[A-Za-z]{2,}/g;

function collectTechnicalVocabulary(source) {
  const vocabulary = new Set();
  const add = (value) => {
    if (typeof value === 'string' && value && /[A-Za-z]/.test(value)) vocabulary.add(value);
  };
  if (Array.isArray(source?.errorCodes)) {
    for (const entry of source.errorCodes) if (isRecord(entry)) add(entry.code);
  }
  if (Array.isArray(source?.articles)) {
    for (const article of source.articles) {
      if (!isRecord(article)) continue;
      if (typeof article.id === 'string' && /[._/-]/.test(article.id)) add(article.id);
      if (Array.isArray(article.actions)) for (const action of article.actions) add(action);
      if (Array.isArray(article.errorCodes)) for (const code of article.errorCodes) add(code);
    }
  }
  if (Array.isArray(source?.flags)) {
    for (const flag of source.flags) if (isRecord(flag)) add(flag.env);
  }
  return vocabulary;
}

function isTechnicalIdentifier(token, vocabulary) {
  if (!token || !/[A-Za-z]/.test(token)) return false;
  if (vocabulary && vocabulary.has(token)) return true;
  // camelCase / PascalCase code symbols; short product names such as "macOS"
  // are ordinary prose, not identifiers.
  if (token.length >= 8 && /^[A-Za-z][A-Za-z0-9]*$/.test(token) && /[a-z][A-Z]/.test(token)) return true;
  if (/^SHALL_[A-Z0-9_]+$/.test(token)) return true;
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(token)) return true; // ENV_STYLE
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(token)) return true; // snake_case
  return false;
}

function collectTechnicalTokens(text, vocabulary) {
  const source = asString(text);
  const out = [];
  if (!source) return out;
  LATIN_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = LATIN_TOKEN_RE.exec(source)) !== null) {
    const token = match[0];
    if (!isTechnicalIdentifier(token, vocabulary)) continue;
    out.push({ token, start: match.index, end: match.index + token.length });
  }
  return out;
}

/**
 * Find spans that are safe for Latin technical text inside an RTL string:
 * inline code (backticks or <code>), <bdi> elements and Unicode isolate pairs
 * (LRI/RLI/FSI ... PDI). Returns unbalanced-isolate status too.
 */
function findBidiIsolationSpans(text) {
  const source = asString(text);
  const spans = [];
  // Inline backtick code: pair the next two backticks.
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf('`', cursor);
    if (open === -1) break;
    const close = source.indexOf('`', open + 1);
    if (close === -1) break;
    spans.push([open + 1, close]);
    cursor = close + 1;
  }
  // <bdi>...</bdi> and <code ...>...</code> wrappers.
  const tagRe = /<(bdi|code)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let tagMatch;
  while ((tagMatch = tagRe.exec(source)) !== null) {
    const contentStart = tagMatch.index + tagMatch[0].indexOf('>') + 1;
    spans.push([contentStart, contentStart + tagMatch[2].length]);
  }
  // Unicode isolate pairs, nested-safe.
  const stack = [];
  let unbalanced = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (SUPPORTED_BIDI_ISOLATE_OPENERS.has(ch)) {
      stack.push(i);
    } else if (ch === BIDI_PDI) {
      if (stack.length === 0) unbalanced = true;
      else {
        const open = stack.pop();
        spans.push([open + 1, i]);
      }
    }
  }
  if (stack.length) unbalanced = true;
  return { spans, unbalanced };
}

function spanCovers(spans, start, end) {
  for (const [from, to] of spans) if (from <= start && to >= end) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Localized string collectors
// ---------------------------------------------------------------------------

function collectLocalizedStrings(node, declaredLocales, path = '', localeContext = null, out = []) {
  if (typeof node === 'string') {
    if (localeContext) out.push({ path, locale: localeContext, text: node });
    return out;
  }
  if (Array.isArray(node)) {
    node.forEach((value, index) => collectLocalizedStrings(value, declaredLocales, `${path}[${index}]`, localeContext, out));
    return out;
  }
  if (!isRecord(node)) return out;
  for (const key of Object.keys(node)) {
    if (key === 'aliases' || key === 'benchmark' || key === 'search' || key === 'examples' || key === 'example' || key === 'localeDirections') continue;
    const value = node[key];
    const nextLocale = declaredLocales.includes(key) && (isRecord(value) || Array.isArray(value) || typeof value === 'string')
      ? key
      : localeContext;
    collectLocalizedStrings(value, declaredLocales, joinPath(path, key), nextLocale, out);
  }
  return out;
}

function articleIdFromPath(path, articles) {
  const match = /^articles\[(\d+)\]/.exec(path);
  if (!match) return null;
  const article = articles[Number(match[1])];
  return isRecord(article) && typeof article.id === 'string' ? article.id : null;
}

// ---------------------------------------------------------------------------
// Main audit
// ---------------------------------------------------------------------------

/**
 * Audit an injected help source (and optional rendered accessibility metadata).
 * Returns a deterministic, JSON-serializable report. The source is never
 * mutated and no action is ever triggered.
 *
 * @param {object} source versioned help source (same shape as shall-help.v1.json)
 * @param {object} [options]
 * @param {string} [options.now] ISO clock for staleness; defaults to source.evaluatedAt/updatedAt
 * @param {object} [options.rendered] optional rendered UI/accessibility metadata
 * @param {object} [options.benchmark] optional precomputed { rows } from helpCenter.benchmarkHelp; when omitted the audit runs the search core itself
 * @param {object} [options.thresholds] policy overrides; values below the predeclared floors are raised to the floors
 * @param {string[]} [options.rtlLocales] locale codes that must be RTL
 * @param {string} [options.behaviorBaseline] current behavior baseline for critical verification
 */
export function auditHelpQuality(source, options = {}) {
  const opts = isRecord(options) ? options : {};
  const findings = [];
  const seenFindings = new Set();

  const add = (raw) => {
    if (!isRecord(raw) || typeof raw.code !== 'string') return;
    const finding = {
      severity: raw.severity ?? 'error',
      code: raw.code,
      dimension: raw.dimension ?? 'source',
      message: raw.message ?? raw.code,
      remedy: raw.remedy ?? 'Fix the reported help quality issue and re-run the audit.',
      path: raw.path ?? null,
      articleId: raw.articleId ?? null,
      locale: raw.locale ?? null,
      critical: raw.critical === true,
    };
    for (const key of Object.keys(raw)) {
      if (!(key in finding) && raw[key] !== undefined) finding[key] = raw[key];
    }
    const dedupeKey = JSON.stringify([
      finding.code,
      finding.path,
      finding.locale,
      finding.articleId,
      finding.critical,
      finding.kind ?? '',
      finding.identifier ?? '',
      finding.queryId ?? '',
      finding.pattern ?? '',
      finding.reason ?? '',
    ]);
    if (seenFindings.has(dedupeKey)) return;
    seenFindings.add(dedupeKey);
    findings.push(finding);
  };

  if (!isRecord(source) || !Array.isArray(source.articles)) {
    add({
      code: 'invalid-source',
      dimension: 'source',
      path: 'source',
      message: 'Help source must be an object with an articles array.',
      remedy: 'Pass the versioned help source object (with articles: []) to auditHelpQuality; do not pass a string or partial manifest.',
    });
    return finalizeReport({
      source: isRecord(source) ? source : {},
      findings,
      nowValue: opts.now ?? (isRecord(source) ? source.evaluatedAt ?? source.updatedAt ?? null : null),
      policy: resolveQualityPolicy(isRecord(source) ? source : {}, opts),
      primaryLocales: [],
      requiredLocales: [],
      locales: [],
      articles: [],
      benchmark: emptyBenchmarkReport([], resolveQualityPolicy(isRecord(source) ? source : {}, opts)),
      interactiveCounts: { source: 0, rendered: 0 },
    });
  }

  const articles = source.articles.filter(isRecord);
  const locales = uniqueStrings(source.locales);
  const declaredRequired = uniqueStrings(source.requiredLocales);
  const requiredLocales = declaredRequired.length ? declaredRequired : locales;
  const defaultLocale = typeof source.defaultLocale === 'string' && source.defaultLocale ? source.defaultLocale : null;
  const fallbackLocale = typeof source.fallbackLocale === 'string' && source.fallbackLocale ? source.fallbackLocale : null;
  const nowValue = opts.now ?? source.evaluatedAt ?? source.updatedAt ?? null;
  const nowMs = isoMs(nowValue);
  const policy = resolveQualityPolicy(source, opts);
  const rtlLocales = uniqueStrings(opts.rtlLocales ?? source.rtlLocales);
  const effectiveRtlLocales = rtlLocales.length ? rtlLocales : [...HELP_RTL_LOCALES];
  const primaryLocales = uniqueStrings(opts.primaryLocales ?? source.primaryLocales ?? requiredLocales);
  const rendered = isRecord(opts.rendered) ? opts.rendered : null;

  // ---- required locale declarations and explicit fallback -----------------
  if (locales.length === 0) {
    add({
      code: 'missing-required-locales',
      dimension: 'locales',
      path: 'locales',
      message: 'Help source does not declare any supported locales.',
      remedy: "Declare locales (for example ['en', 'ar']) and a requiredLocales list; every required translation must be explicit.",
    });
  }
  if (declaredRequired.length === 0) {
    add({
      code: 'missing-required-locales',
      dimension: 'locales',
      path: 'requiredLocales',
      message: 'Help source does not declare requiredLocales; required translations are implicit.',
      remedy: "List the required locales explicitly (for example requiredLocales: ['en', 'ar']) so missing translations fail closed.",
    });
  }
  for (const locale of declaredRequired) {
    if (!locales.includes(locale)) {
      add({
        code: 'required-locale-undeclared',
        dimension: 'locales',
        path: 'requiredLocales',
        locale,
        message: `Required locale ${locale} is not in source.locales.`,
        remedy: `Add ${locale} to source.locales or remove it from requiredLocales; a required translation cannot be implicit.`,
      });
    }
  }
  if (!defaultLocale || !locales.includes(defaultLocale)) {
    add({
      code: 'missing-default-locale',
      dimension: 'locales',
      path: 'defaultLocale',
      message: defaultLocale ? `defaultLocale ${defaultLocale} is not a declared locale.` : 'Help source declares no defaultLocale.',
      remedy: `Set defaultLocale to one of the declared locales (${locales.join(', ') || 'en, ar'}).`,
    });
  }
  if (!fallbackLocale) {
    add({
      code: 'missing-explicit-fallback',
      dimension: 'locales',
      path: 'fallbackLocale',
      message: 'Help source does not declare fallbackLocale; translation fallback would be implicit.',
      remedy: `Declare fallbackLocale explicitly and point it at a declared locale (for example '${defaultLocale || locales[0] || 'en'}').`,
    });
  } else if (!locales.includes(fallbackLocale)) {
    add({
      code: 'missing-explicit-fallback',
      dimension: 'locales',
      path: 'fallbackLocale',
      locale: fallbackLocale,
      message: `fallbackLocale ${fallbackLocale} is not a declared locale.`,
      remedy: 'Set fallbackLocale to one of the declared locales; do not rely on an implicit fallback.',
    });
  }
  for (const locale of primaryLocales) {
    if (!locales.includes(locale)) {
      add({
        code: 'invalid-primary-locale',
        dimension: 'locales',
        path: 'primaryLocales',
        locale,
        message: `Primary locale ${locale} is not a declared locale.`,
        remedy: 'Declare this locale in source.locales or remove it from primaryLocales.',
      });
    }
  }

  // ---- required translations: every localized map must cover every locale -
  const localize = (value, path, articleId = null) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => localize(item, `${path}[${index}]`, articleId));
      return;
    }
    if (!isRecord(value)) return;
    const keys = Object.keys(value);
    if (keys.length > 0 && keys.every((key) => locales.includes(key))) {
      for (const locale of requiredLocales) {
        const entry = value[locale];
        const missing = entry === undefined || entry === null
          || (typeof entry === 'string' && !entry.trim())
          || (Array.isArray(entry) && entry.length === 0);
        if (missing) {
          add({
            code: 'missing-translation',
            dimension: 'localization',
            path: `${path}.${locale}`,
            locale,
            articleId,
            message: `Required translation ${locale} is missing or empty at ${path}.`,
            remedy: `Add the ${locale} translation at ${path}; every required locale must be complete and must not silently fall back.`,
          });
        }
      }
    }
    for (const key of keys) {
      if (key === 'localeDirections') continue;
      localize(value[key], joinPath(path, key), articleId);
    }
  };
  articles.forEach((article, index) => {
    const articleId = typeof article.id === 'string' ? article.id : null;
    localize(article, `articles[${index}]`, articleId);
  });
  for (const key of Object.keys(source)) {
    if (key === 'articles' || key === 'localeDirections') continue;
    localize(source[key], key, null);
  }

  // ---- expected text direction declarations ------------------------------
  const expectedDir = (locale) => helpTextDirection(locale, effectiveRtlLocales);
  const directionDeclared = new Set();
  const recordDirection = (locale, dir, path) => {
    if (typeof locale !== 'string' || !locale) return;
    if (typeof dir !== 'string' || !dir) return;
    const normalized = dir.toLowerCase();
    if (normalized === 'rtl' || normalized === 'ltr') directionDeclared.add(locale);
    if (normalized !== expectedDir(locale)) {
      add({
        code: 'wrong-locale-direction',
        dimension: 'rtl',
        path,
        locale,
        message: `${locale} is declared ${normalized} but must be ${expectedDir(locale)}.`,
        remedy: `Set the ${locale} text direction to ${expectedDir(locale)} (Arabic content must be rtl with a matching dir="rtl" wrapper).`,
      });
    }
  };
  if (isRecord(source.localeDirections)) {
    for (const [locale, dir] of Object.entries(source.localeDirections)) {
      recordDirection(locale, dir, `localeDirections.${locale}`);
    }
  }
  for (let index = 0; index < articles.length; index += 1) {
    const article = articles[index];
    for (const locale of locales) {
      const content = isRecord(article.locales) ? article.locales[locale] : null;
      if (isRecord(content) && content.dir !== undefined) {
        recordDirection(locale, content.dir, `articles[${index}].locales.${locale}.dir`);
      }
    }
  }
  if (rendered) {
    if (isRecord(rendered.localeDirections)) {
      for (const [locale, dir] of Object.entries(rendered.localeDirections)) {
        recordDirection(locale, dir, `rendered.localeDirections.${locale}`);
      }
    }
    if (isRecord(rendered.locales)) {
      for (const [locale, meta] of Object.entries(rendered.locales)) {
        if (isRecord(meta) && meta.dir !== undefined) recordDirection(locale, meta.dir, `rendered.locales.${locale}.dir`);
      }
    }
    if (isRecord(rendered.document) && rendered.document.dir !== undefined) {
      const docLocale = typeof rendered.document.lang === 'string' && rendered.document.lang
        ? rendered.document.lang
        : defaultLocale;
      recordDirection(docLocale, rendered.document.dir, 'rendered.document.dir');
    }
  }
  // Rendered interactive metadata may be the only place carrying a direction.
  const entryDirectionSources = [
    [Array.isArray(source.interactiveEntries) ? source.interactiveEntries : [], 'interactiveEntries'],
    [rendered && Array.isArray(rendered.entries) ? rendered.entries : [], 'rendered.entries'],
    [rendered && Array.isArray(rendered.interactiveEntries) ? rendered.interactiveEntries : [], 'rendered.interactiveEntries'],
  ];
  for (const [entries, basePath] of entryDirectionSources) {
    entries.forEach((entry, index) => {
      if (isRecord(entry) && typeof entry.locale === 'string' && entry.dir !== undefined) {
        recordDirection(entry.locale, entry.dir, `${basePath}[${index}].dir`);
      }
    });
  }
  for (const locale of locales) {
    if (!directionDeclared.has(locale)) {
      add({
        code: 'missing-locale-direction',
        dimension: 'rtl',
        path: 'localeDirections',
        locale,
        message: `No text direction is declared for locale ${locale} (expected ${expectedDir(locale)}).`,
        remedy: `Declare dir: '${expectedDir(locale)}' for ${locale} in localeDirections or in the rendered locale metadata; Arabic help must render RTL.`,
      });
    }
  }

  // ---- vocabulary, localized strings for sanitization/bidi ---------------
  const vocabulary = collectTechnicalVocabulary(source);
  const localizedStrings = collectLocalizedStrings(source, locales);

  const scanUnsafe = (text, meta, code) => {
    const hits = detectUnsafeHelpPatterns(text);
    for (const hit of hits) {
      add({
        code,
        dimension: 'content',
        path: meta.path,
        locale: meta.locale ?? null,
        articleId: meta.articleId ?? null,
        pattern: hit.id,
        message: `${code === 'unsafe-example' ? 'Example' : 'Help text'} matches the ${hit.description} rule at ${meta.path}; real credentials or owner data must never be shipped.`,
        remedy: SANITIZER_REMEDIES[hit.id] ?? 'Replace the sensitive value with an obvious synthetic placeholder and re-run the audit.',
      });
    }
  };
  for (const { path, locale, text } of localizedStrings) {
    scanUnsafe(text, { path, locale, articleId: articleIdFromPath(path, articles) }, 'unsafe-content');
  }
  const scanBidiText = (text, path, locale, articleId) => {
    if (!text || !locale || expectedDir(locale) !== 'rtl') return;
    const { spans, unbalanced } = findBidiIsolationSpans(text);
    if (unbalanced) {
      add({
        code: 'bidi-control-unbalanced',
        dimension: 'rtl',
        path,
        locale,
        articleId,
        message: `${locale} text at ${path} has unbalanced Unicode bidi isolate controls.`,
        remedy: 'Pair every isolate opener (LRI/RLI/FSI) with U+2069 PDI so RTL text cannot reorder the rest of the UI.',
      });
    }
    if (BIDI_OVERRIDE_RE.test(text)) {
      add({
        code: 'bidi-override-control',
        dimension: 'rtl',
        path,
        locale,
        articleId,
        message: `${locale} text at ${path} uses deprecated bidi override/embedding controls.`,
        remedy: 'Remove the override/embedding characters (U+202A–U+202E, U+206A–U+206F) and use paired isolates or <bdi> instead.',
      });
    }
    for (const hit of collectTechnicalTokens(text, vocabulary)) {
      if (spanCovers(spans, hit.start, hit.end)) continue;
      add({
        code: 'bidi-identifier-not-isolated',
        dimension: 'rtl',
        path,
        locale,
        articleId,
        identifier: hit.token,
        message: `Mixed technical identifier "${hit.token}" in ${locale} text at ${path} is not bidi-isolated.`,
        remedy: `Wrap "${hit.token}" in Unicode isolate characters (FSI…PDI), <bdi>, or inline code so RTL layout keeps the identifier intact and never translate it.`,
      });
    }
  };
  for (const { path, locale, text } of localizedStrings) {
    scanBidiText(text, path, locale, articleIdFromPath(path, articles));
  }

  // ---- mixed technical identifiers must survive translation unchanged -----
  const articleLocaleText = (article, locale) => {
    const content = isRecord(article?.locales) ? article.locales[locale] : null;
    if (!isRecord(content)) return '';
    const parts = [asString(content.title)];
    if (Array.isArray(content.headings)) parts.push(...content.headings.map(asString));
    if (Array.isArray(content.body)) {
      for (const section of content.body) {
        if (!isRecord(section)) continue;
        parts.push(asString(section.heading), asString(section.text));
      }
    }
    return parts.join('\n');
  };
  const preservationSource = defaultLocale ?? locales[0] ?? null;
  if (preservationSource) {
    for (let ai = 0; ai < articles.length; ai += 1) {
      const article = articles[ai];
      const baseText = articleLocaleText(article, preservationSource);
      if (!baseText) continue;
      const baseTokens = [...new Set(collectTechnicalTokens(baseText, vocabulary).map((hit) => hit.token))];
      for (const locale of requiredLocales) {
        if (locale === preservationSource || expectedDir(locale) !== 'rtl') continue;
        const rtlText = articleLocaleText(article, locale);
        if (!rtlText) continue;
        for (const token of baseTokens) {
          if (rtlText.includes(token)) continue;
          add({
            code: 'bidi-identifier-not-preserved',
            dimension: 'rtl',
            path: `articles[${ai}].locales.${locale}`,
            locale,
            articleId: typeof article.id === 'string' ? article.id : null,
            identifier: token,
            message: `Technical identifier "${token}" from the ${preservationSource} source is missing or altered in the ${locale} translation.`,
            remedy: `Keep "${token}" exactly as-is inside the ${locale} translation (wrapped in an isolate/bdi/code), not translated or transliterated; mixed technical identifiers must be preserved.`,
          });
        }
      }
    }
  }

  // Fail closed when critical instructions exist but no usable clock exists:
  // otherwise staleness could silently pass.
  if (!Number.isFinite(nowMs) && articles.some((article) => article.criticalSafety === true)) {
    add({
      code: 'missing-audit-clock',
      dimension: 'review',
      path: 'now',
      critical: true,
      message: 'Critical instructions exist but no valid audit clock was provided.',
      remedy: 'Pass options.now (ISO date/time) or set source.evaluatedAt/updatedAt so critical instruction staleness is checked; do not skip the age check.',
    });
  }

  // ---- article structure, translation parity, examples, reviews -----------
  const articleById = new Map();
  const slugSeen = new Set();
  let fullyLocalized = 0;
  for (let ai = 0; ai < articles.length; ai += 1) {
    const article = articles[ai];
    const articleId = typeof article.id === 'string' && article.id ? article.id : null;
    if (!articleId) {
      add({
        code: 'invalid-article',
        dimension: 'structure',
        path: `articles[${ai}].id`,
        message: 'Article is missing an id.',
        remedy: 'Give every article a stable, non-empty id and matching slug.',
      });
    } else if (articleById.has(articleId)) {
      add({
        code: 'duplicate-article',
        dimension: 'structure',
        path: `articles[${ai}].id`,
        articleId,
        message: `Duplicate article id ${articleId}.`,
        remedy: `Use a unique article id instead of duplicating ${articleId}.`,
      });
    } else {
      articleById.set(articleId, article);
    }
    const slug = typeof article.slug === 'string' && article.slug ? article.slug : articleId;
    if (slug) {
      if (slugSeen.has(slug)) {
        add({
          code: 'duplicate-slug',
          dimension: 'structure',
          path: `articles[${ai}].slug`,
          articleId,
          message: `Duplicate help slug ${slug}.`,
          remedy: `Give each article a unique kebab-case slug; ${slug} is already used.`,
        });
      }
      slugSeen.add(slug);
      if (!KEBAB_RE.test(slug)) {
        add({
          code: 'invalid-anchor',
          dimension: 'structure',
          path: `articles[${ai}].slug`,
          articleId,
          message: `Article slug ${slug} is not lowercase ascii kebab-case.`,
          remedy: 'Use lowercase ascii kebab-case for the slug so deep links stay stable.',
        });
      }
    }
    const anchors = uniqueStrings(article.anchors);
    if (anchors.length !== (Array.isArray(article.anchors) ? article.anchors.length : 0)) {
      add({
        code: 'duplicate-anchor',
        dimension: 'structure',
        path: `articles[${ai}].anchors`,
        articleId,
        message: 'Article anchors contain duplicates or non-string entries.',
        remedy: 'Give every section one unique lowercase kebab-case anchor shared by every locale.',
      });
    }
    for (const anchor of anchors) {
      if (!KEBAB_RE.test(anchor)) {
        add({
          code: 'invalid-anchor',
          dimension: 'structure',
          path: `articles[${ai}].anchors`,
          articleId,
          anchor,
          message: `Anchor ${anchor} is not lowercase ascii kebab-case.`,
          remedy: `Rename the anchor "${anchor}" to lowercase ascii kebab-case; anchors must stay locale-independent for deep links.`,
        });
      }
    }
    if (anchors.length === 0) {
      add({
        code: 'invalid-anchor',
        dimension: 'structure',
        path: `articles[${ai}].anchors`,
        articleId,
        message: 'Article declares no section anchors.',
        remedy: 'Declare anchors (one per section, shared across locales) so help links and ? buttons can deep-link into the article.',
      });
    }

    let articleFullyLocalized = requiredLocales.length > 0;
    for (const locale of requiredLocales) {
      const content = isRecord(article.locales) ? article.locales[locale] : null;
      const basePath = `articles[${ai}].locales.${locale}`;
      if (!isRecord(content)) {
        articleFullyLocalized = false;
        continue; // missing-translation already added by localize()
      }
      if (content.locale !== locale) {
        add({
          code: 'translation-locale-mismatch',
          dimension: 'localization',
          path: `${basePath}.locale`,
          locale,
          articleId,
          message: `Translation under ${locale} declares locale ${JSON.stringify(content.locale)}.`,
          remedy: `Set locales.${locale}.locale to "${locale}" so fallback and direction metadata stay trustworthy.`,
        });
      }
      const title = asString(content.title).trim();
      if (!title) {
        articleFullyLocalized = false;
        add({
          code: 'missing-translation',
          dimension: 'localization',
          path: `${basePath}.title`,
          locale,
          articleId,
          message: `The ${locale} article title is missing or empty.`,
          remedy: `Write a non-empty ${locale} title; a title-only English fallback is not an acceptable translation.`,
        });
      }
      const body = Array.isArray(content.body) ? content.body : [];
      if (body.length === 0) {
        articleFullyLocalized = false;
        add({
          code: 'missing-translation',
          dimension: 'localization',
          path: `${basePath}.body`,
          locale,
          articleId,
          message: `The ${locale} article body is missing or empty.`,
          remedy: `Add the full ${locale} section body; every required locale must contain the same section anchors.`,
        });
      }
      const bodyIds = [];
      const headingTexts = [];
      let previousHeadingLevel = 1;
      let levelMetadataSeen = false;
      body.forEach((section, si) => {
        const sectionPath = `${basePath}.body[${si}]`;
        if (!isRecord(section)) {
          add({
            code: 'invalid-section',
            dimension: 'structure',
            path: sectionPath,
            locale,
            articleId,
            message: `Section ${si} in ${locale} is not an object.`,
            remedy: 'Represent every section as { id, heading, text } with the shared anchor as id.',
          });
          return;
        }
        const id = asString(section.id);
        const heading = asString(section.heading).trim();
        const text = asString(section.text).trim();
        bodyIds.push(id);
        headingTexts.push(heading);
        if (!id || !heading || !text) {
          add({
            code: 'invalid-section',
            dimension: 'structure',
            path: sectionPath,
            locale,
            articleId,
            message: `Section ${si} in ${locale} is missing id, heading or text.`,
            remedy: 'Give every section a stable id, a non-empty heading and non-empty readable text.',
          });
        }
        if (id && !KEBAB_RE.test(id)) {
          add({
            code: 'invalid-anchor',
            dimension: 'structure',
            path: `${sectionPath}.id`,
            locale,
            articleId,
            anchor: id,
            message: `Section id ${id} is not lowercase ascii kebab-case.`,
            remedy: `Rename section id "${id}" to a lowercase ascii kebab-case anchor shared by every locale.`,
          });
        }
        if (section.level !== undefined) {
          levelMetadataSeen = true;
          const level = Number(section.level);
          if (!Number.isInteger(level) || level < 2 || level > previousHeadingLevel + 1) {
            add({
              code: 'heading-hierarchy',
              dimension: 'structure',
              path: `${sectionPath}.level`,
              locale,
              articleId,
              message: `Section heading level ${JSON.stringify(section.level)} in ${locale} skips a level or duplicates the h1 title.`,
              remedy: 'Use one h1 for the article title, then h2 for main sections; increase one heading level at a time (no skipped levels).',
            });
          }
          if (Number.isInteger(level) && level >= 2) previousHeadingLevel = level;
        } else if (levelMetadataSeen) {
          add({
            code: 'heading-hierarchy',
            dimension: 'structure',
            path: `${sectionPath}.level`,
            locale,
            articleId,
            message: `Section ${si} in ${locale} has no heading level while other sections declare one.`,
            remedy: 'Declare an integer heading level for every section (h2 for main sections) so the outline is unambiguous.',
          });
        }
      });
      if (new Set(bodyIds.filter(Boolean)).size !== bodyIds.filter(Boolean).length) {
        add({
          code: 'duplicate-anchor',
          dimension: 'structure',
          path: `${basePath}.body`,
          locale,
          articleId,
          message: `Duplicate section ids in the ${locale} body.`,
          remedy: 'Use one unique kebab-case id per section and keep it identical across locales for deep links.',
        });
      }
      const sameAnchors = bodyIds.length === anchors.length && bodyIds.every((id, index) => id === anchors[index]);
      if (body.length > 0 && !sameAnchors) {
        articleFullyLocalized = false;
        add({
          code: 'translation-section-mismatch',
          dimension: 'localization',
          path: `${basePath}.body`,
          locale,
          articleId,
          message: `The ${locale} section ids do not match article.anchors in order.`,
          remedy: `Make ${locale} section ids match article.anchors exactly (same order, count and ids) so a deep link opens the same section in every language.`,
        });
      }
      if (Array.isArray(content.headings)) {
        const headings = content.headings.map((h) => asString(h).trim());
        const sameHeadings = headings.length === headingTexts.length && headings.every((h, i) => h === headingTexts[i]);
        if (body.length > 0 && (!sameHeadings || !headings.every(Boolean))) {
          add({
            code: 'translation-section-mismatch',
            dimension: 'localization',
            path: `${basePath}.headings`,
            locale,
            articleId,
            message: `The ${locale} headings array does not match the section headings.`,
            remedy: `Keep headings[${locale}] equal to the section headings in order and give every heading non-empty text.`,
          });
        }
      }
      const duplicateHeadings = headingTexts.filter((h) => h && headingTexts.indexOf(h) !== headingTexts.lastIndexOf(h));
      for (const heading of new Set(duplicateHeadings)) {
        add({
          code: 'duplicate-heading',
          dimension: 'structure',
          path: `${basePath}.headings`,
          locale,
          articleId,
          heading,
          message: `Heading "${heading}" is repeated in the ${locale} article.`,
          remedy: `Give each section a distinct heading in ${locale}; repeated headings confuse screen-reader outlines and search snippets.`,
        });
      }
    }
    if (requiredLocales.length > 0 && articleFullyLocalized) fullyLocalized += 1;

    // ---- examples: present per locale, marked synthetic, sanitized -------
    const examples = Array.isArray(article.examples) ? article.examples : [];
    if (examples.length === 0) {
      add({
        code: 'missing-example',
        dimension: 'content',
        path: `articles[${ai}].examples`,
        articleId,
        message: `Article ${articleId ?? ai} has no copyable safe example.`,
        remedy: 'Add at least one short synthetic example per required locale (for example a symptom → steps → expected recovery) and mark it synthetic: true.',
      });
    } else {
      for (const locale of requiredLocales) {
        const covered = examples.some((example) => {
          if (typeof example === 'string') return true;
          if (!isRecord(example)) return false;
          const exLocale = example.locale;
          return exLocale === undefined || exLocale === null || exLocale === 'all' || exLocale === locale;
        });
        if (!covered) {
          add({
            code: 'missing-example',
            dimension: 'content',
            path: `articles[${ai}].examples`,
            locale,
            articleId,
            message: `Article ${articleId ?? ai} has no safe example for ${locale}.`,
            remedy: `Add a synthetic ${locale} example (symptom, steps, expected result/recovery) and mark it synthetic: true.`,
          });
        }
      }
      examples.forEach((example, ei) => {
        const examplePath = `articles[${ai}].examples[${ei}]`;
        const exampleLocale = isRecord(example) && typeof example.locale === 'string' && example.locale !== 'all'
          ? example.locale
          : null;
        if (isRecord(example)) {
          if (example.synthetic !== true) {
            add({
              code: 'example-not-marked-synthetic',
              dimension: 'content',
              path: examplePath,
              locale: exampleLocale,
              articleId,
              message: `Example ${ei} in article ${articleId ?? ai} is not marked synthetic: true.`,
              remedy: 'Mark every example object synthetic: true and replace any real workspace, prompt, path or credential with invented synthetic data.',
            });
          }
          if (exampleLocale && !locales.includes(exampleLocale)) {
            add({
              code: 'invalid-example',
              dimension: 'content',
              path: `${examplePath}.locale`,
              locale: exampleLocale,
              articleId,
              message: `Example ${ei} declares locale ${exampleLocale}, which is not in source.locales.`,
              remedy: `Use one of ${locales.join(', ')} (or omit locale for a language-neutral example) on this example.`,
            });
          }
        }
        const strings = [];
        const collect = (value, pointer) => {
          if (typeof value === 'string') strings.push({ text: value, path: pointer });
          else if (Array.isArray(value)) value.forEach((entry, index) => collect(entry, `${pointer}[${index}]`));
          else if (isRecord(value)) for (const key of Object.keys(value)) {
            if (key === 'locale' || key === 'id' || key === 'synthetic') continue;
            collect(value[key], `${pointer}.${key}`);
          }
        };
        collect(example, examplePath);
        for (const { text, path } of strings) {
          scanUnsafe(text, { path, locale: exampleLocale, articleId }, 'unsafe-example');
          scanBidiText(text, path, exampleLocale, articleId);
        }
      });
    }

    // ---- critical instruction verification + independent review ----------
    const critical = article.criticalSafety === true;
    const updatedMs = isoMs(article.updatedAt);
    const verifiedMs = isoMs(article.verifiedAt);
    if (critical) {
      if (!Number.isFinite(verifiedMs)) {
        add({
          code: 'missing-critical-verification',
          dimension: 'review',
          path: `articles[${ai}].verifiedAt`,
          articleId,
          critical: true,
          message: `Critical safety article ${articleId ?? ai} has no valid verifiedAt date.`,
          remedy: 'Verify the instruction against the current build, record verifiedAt and verifiedBaseline, and attach an independent review; unreviewed critical help must not ship.',
        });
      } else {
        if (Number.isFinite(nowMs)) {
          const ageDays = Math.floor((nowMs - verifiedMs) / DAY_MS);
          if (ageDays < 0) {
            add({
              code: 'stale-critical-instruction',
              dimension: 'review',
              path: `articles[${ai}].verifiedAt`,
              articleId,
              critical: true,
              reason: 'future',
              verifiedAt: article.verifiedAt,
              message: `Critical instruction ${articleId ?? ai} has a verification date in the future.`,
              remedy: 'Use the real past/current verification date and an injected current clock (options.now) for this audit.',
            });
          } else if (ageDays > policy.staleCriticalAfterDays) {
            add({
              code: 'stale-critical-instruction',
              dimension: 'review',
              path: `articles[${ai}].verifiedAt`,
              articleId,
              critical: true,
              reason: 'age',
              verifiedAt: article.verifiedAt,
              ageDays,
              staleAfterDays: policy.staleCriticalAfterDays,
              message: `Critical instruction ${articleId ?? ai} was last verified ${ageDays} days ago (limit ${policy.staleCriticalAfterDays}).`,
              remedy: `Re-verify the critical instruction against the current build and set a fresh verifiedAt (stale after ${policy.staleCriticalAfterDays} days).`,
            });
          }
        }
        if (!policy.behaviorBaseline) {
          add({
            code: 'missing-behavior-baseline',
            dimension: 'review',
            path: 'policy.behaviorBaseline',
            articleId,
            critical: true,
            message: 'The help source has no behaviorBaseline, so critical verification cannot be bound to a build.',
            remedy: 'Set policy.behaviorBaseline to the current build baseline and re-verify critical articles against it.',
          });
        } else if (article.verifiedBaseline !== policy.behaviorBaseline) {
          add({
            code: 'stale-critical-instruction',
            dimension: 'review',
            path: `articles[${ai}].verifiedBaseline`,
            articleId,
            critical: true,
            reason: 'behavior-baseline',
            verifiedBaseline: article.verifiedBaseline ?? null,
            behaviorBaseline: policy.behaviorBaseline,
            message: `Critical instruction ${articleId ?? ai} was not verified against behavior baseline ${policy.behaviorBaseline}.`,
            remedy: 'Re-verify the instruction against the current behavior baseline and update verifiedBaseline to match policy.behaviorBaseline.',
          });
        }
        if (Number.isFinite(updatedMs) && verifiedMs < updatedMs) {
          add({
            code: 'stale-critical-instruction',
            dimension: 'review',
            path: `articles[${ai}].verifiedAt`,
            articleId,
            critical: true,
            reason: 'verified-before-update',
            verifiedAt: article.verifiedAt,
            updatedAt: article.updatedAt,
            message: `Critical instruction ${articleId ?? ai} was verified before its last content update.`,
            remedy: 'Re-verify the changed critical instruction after the update and refresh verifiedAt/reviewedAt.',
          });
        }
        if (typeof article.sourceStatus === 'string' && /unreviewed|draft|self/i.test(article.sourceStatus)) {
          add({
            code: 'review-status-contradiction',
            dimension: 'review',
            path: `articles[${ai}].sourceStatus`,
            articleId,
            critical: true,
            message: `Critical instruction ${articleId ?? ai} has verifiedAt but its sourceStatus is "${article.sourceStatus}".`,
            remedy: 'Change sourceStatus to a reviewed state and cite the independent review, or clear verifiedAt until the review is complete; never self-certify.',
          });
        }
      }
      const review = isRecord(article.review)
        ? article.review
        : isRecord(source.reviews) && isRecord(source.reviews[articleId])
          ? source.reviews[articleId]
          : null;
      checkReview(review, { critical: true, article, articleId, ai, source, add });
    } else {
      // Non-critical content may still claim a review; never let it self-certify.
      const review = isRecord(article.review)
        ? article.review
        : isRecord(source.reviews) && isRecord(source.reviews[articleId])
          ? source.reviews[articleId]
          : null;
      if (review && (review.status === 'reviewed' || review.status === 'approved' || review.independent === true || review.reviewedBy || review.reviewer)) {
        checkReview(review, { critical: false, article, articleId, ai, source, add });
      }
    }
  }
  if (source.reviewed === true) {
    const criticalMissing = findings.some((finding) =>
      finding.critical === true
      && (finding.code === 'critical-review-missing' || finding.code === 'self-certified-review' || finding.code === 'missing-critical-verification'));
    if (criticalMissing) {
      add({
        code: 'self-certified-review',
        dimension: 'review',
        path: 'reviewed',
        message: 'source.reviewed is true but critical instructions do not have independent review records.',
        remedy: 'Remove the top-level self-declaration and add a named, independent review (status, reviewer, reviewedAt) for every critical article.',
      });
    }
  }

  // ---- link integrity: error codes, flags, inventory ---------------------
  const errorCodeMap = new Map();
  const errorCodes = Array.isArray(source.errorCodes) ? source.errorCodes : [];
  errorCodes.forEach((entry, index) => {
    const path = `errorCodes[${index}]`;
    if (!isRecord(entry) || typeof entry.code !== 'string' || !entry.code) {
      add({
        code: 'invalid-error-code',
        dimension: 'links',
        path,
        message: 'Error code entry is missing a code string.',
        remedy: 'Map every error code as { code, articleId, anchor, summary } with localized summaries for every required locale.',
      });
      return;
    }
    if (errorCodeMap.has(entry.code)) {
      add({
        code: 'duplicate-error-code',
        dimension: 'links',
        path: `${path}.code`,
        errorCode: entry.code,
        message: `Error code ${entry.code} is mapped more than once.`,
        remedy: `Keep exactly one error-code mapping for ${entry.code} and point every article at it.`,
      });
      return;
    }
    errorCodeMap.set(entry.code, entry);
    const article = articleById.get(entry.articleId);
    if (!article) {
      add({
        code: 'broken-help-link',
        dimension: 'links',
        path: `${path}.articleId`,
        errorCode: entry.code,
        kind: 'error-code',
        message: `Error code ${entry.code} points to unknown article ${JSON.stringify(entry.articleId)}.`,
        remedy: `Point ${entry.code} at an existing articleId and a real anchor; error links must resolve to recovery help.`,
      });
      return;
    }
    const anchors = uniqueStrings(article.anchors);
    if (typeof entry.anchor !== 'string' || !entry.anchor) {
      add({
        code: 'broken-help-link',
        dimension: 'links',
        path: `${path}.anchor`,
        errorCode: entry.code,
        articleId: entry.articleId,
        kind: 'error-code-anchor',
        message: `Error code ${entry.code} has no anchor into its help article.`,
        remedy: `Set anchor for ${entry.code} to a section id in ${entry.articleId} so the error links to the exact recovery instructions.`,
      });
    } else if (!anchors.includes(entry.anchor)) {
      add({
        code: 'broken-help-link',
        dimension: 'links',
        path: `${path}.anchor`,
        errorCode: entry.code,
        articleId: entry.articleId,
        kind: 'error-code-anchor',
        message: `Error code ${entry.code} anchors to missing section ${entry.anchor} in ${entry.articleId}.`,
        remedy: `Point ${entry.code} at an existing anchor in ${entry.articleId} or add the missing section; broken error links fail the gate.`,
      });
    }
    if (!Array.isArray(article.errorCodes) || !article.errorCodes.includes(entry.code)) {
      add({
        code: 'error-code-article-mismatch',
        dimension: 'links',
        path: `${path}.articleId`,
        errorCode: entry.code,
        articleId: entry.articleId,
        message: `Error code ${entry.code} points at ${entry.articleId}, but that article does not list the code.`,
        remedy: `Add ${entry.code} to ${entry.articleId}.errorCodes or fix the mapping so the error-code index and article stay consistent.`,
      });
    }
  });
  articles.forEach((article, ai) => {
    const articleId = typeof article.id === 'string' ? article.id : null;
    for (const [field, kind] of [['errorCodes', 'error-code'], ['screens', 'screen'], ['actions', 'action']]) {
      const refs = Array.isArray(article[field]) ? article[field] : [];
      refs.forEach((ref, ri) => {
        if (typeof ref !== 'string' || !ref) return;
        if (field === 'errorCodes') {
          const entry = errorCodeMap.get(ref);
          if (!entry) {
            add({
              code: 'broken-help-link',
              dimension: 'links',
              path: `articles[${ai}].errorCodes[${ri}]`,
              articleId,
              errorCode: ref,
              kind,
              message: `Article ${articleId ?? ai} lists unknown error code ${ref}.`,
              remedy: `Add ${ref} to source.errorCodes with an articleId/anchor, or remove it from the article's errorCodes list.`,
            });
          }
        } else if (field === 'screens') {
          const exists = isRecord(source.inventory) && Array.isArray(source.inventory.screens)
            && source.inventory.screens.some((row) => isRecord(row) && row.id === ref);
          if (!exists) {
            add({
              code: 'broken-help-link',
              dimension: 'links',
              path: `articles[${ai}].screens[${ri}]`,
              articleId,
              kind: 'screen',
              reference: ref,
              message: `Article ${articleId ?? ai} references unknown screen ${ref}.`,
              remedy: `Map ${ref} to a real screen id in inventory.screens or remove it from the article.`,
            });
          }
        } else {
          const exists = isRecord(source.inventory) && Array.isArray(source.inventory.actions)
            && source.inventory.actions.some((row) => isRecord(row) && row.id === ref);
          if (!exists) {
            add({
              code: 'broken-help-link',
              dimension: 'links',
              path: `articles[${ai}].actions[${ri}]`,
              articleId,
              kind: 'action',
              reference: ref,
              message: `Article ${articleId ?? ai} references unknown action ${ref}.`,
              remedy: `Map ${ref} to a real action id in inventory.actions or remove it from the article.`,
            });
          }
        }
      });
    }
    if (article.sourceStatus !== undefined && typeof article.sourceStatus !== 'string') {
      add({
        code: 'invalid-article',
        dimension: 'structure',
        path: `articles[${ai}].sourceStatus`,
        articleId,
        message: 'Article sourceStatus must be a string.',
        remedy: 'Use a clear review status string such as baseline-authored-unreviewed or independently-reviewed.',
      });
    }
  });
  const flags = Array.isArray(source.flags) ? source.flags : [];
  flags.forEach((flag, index) => {
    if (!isRecord(flag)) return;
    const path = `flags[${index}]`;
    if (typeof flag.articleId !== 'string' || !articleById.has(flag.articleId)) {
      add({
        code: 'broken-help-link',
        dimension: 'links',
        path: `${path}.articleId`,
        kind: 'flag',
        flagId: flag.id ?? null,
        message: `Flag ${flag.id ?? index} points to unknown article ${JSON.stringify(flag.articleId)}.`,
        remedy: `Point flag ${flag.id ?? index} at an existing article and anchor so its documentation link resolves.`,
      });
      return;
    }
    if (flag.anchor !== undefined && flag.anchor !== null && flag.anchor !== '') {
      const anchors = uniqueStrings(articleById.get(flag.articleId).anchors);
      if (!anchors.includes(flag.anchor)) {
        add({
          code: 'broken-help-link',
          dimension: 'links',
          path: `${path}.anchor`,
          kind: 'flag',
          flagId: flag.id ?? null,
          articleId: flag.articleId,
          message: `Flag ${flag.id ?? index} anchors to missing section ${flag.anchor} in ${flag.articleId}.`,
          remedy: `Point flag ${flag.id ?? index} at an existing anchor in ${flag.articleId} or add that section.`,
        });
      }
    }
  });

  // ---- capability: help is read-only and never performs the action -------
  const capabilitySources = [];
  if (isRecord(source.helpCapability)) capabilitySources.push({ value: source.helpCapability, path: 'helpCapability' });
  else if (isRecord(source.capability)) capabilitySources.push({ value: source.capability, path: 'capability' });
  if (rendered) {
    if (isRecord(rendered.helpCapability)) capabilitySources.push({ value: rendered.helpCapability, path: 'rendered.helpCapability' });
    else if (isRecord(rendered.capability)) capabilitySources.push({ value: rendered.capability, path: 'rendered.capability' });
  }
  if (capabilitySources.length === 0) {
    add({
      code: 'missing-help-capability',
      dimension: 'capability',
      path: 'helpCapability',
      message: 'Help declares no capability metadata.',
      remedy: "Declare helpCapability: { readOnly: true, noAction: true } in the source or rendered metadata; help must never submit a prompt or trigger the described action.",
    });
  }
  for (const { value, path } of capabilitySources) {
    if (value.readOnly !== true) {
      add({
        code: 'help-capability-not-readonly',
        dimension: 'capability',
        path: `${path}.readOnly`,
        message: 'Help capability is not declared readOnly: true.',
        remedy: 'Set helpCapability.readOnly to true; help is read-only documentation and never edits workspace, queue or settings state.',
      });
    }
    if (value.noAction !== true) {
      add({
        code: 'help-capability-actionable',
        dimension: 'capability',
        path: `${path}.noAction`,
        message: 'Help capability is not declared noAction: true.',
        remedy: 'Set helpCapability.noAction to true and remove any action/submit/execute field; help must never invoke the described action.',
      });
    }
    if (value.hoverOnly === true || value.hoverOnly === 'only') {
      add({
        code: 'hover-only-help',
        dimension: 'accessibility',
        path: `${path}.hoverOnly`,
        message: 'Help capability declares hover-only availability.',
        remedy: 'Remove hover-only declaration; expose help through a keyboard-focusable button that opens on Enter/Space and click/touch.',
      });
    }
    for (const key of Object.keys(value)) {
      if (/^(on[A-Z]|action$|submit$|execute$|dispatch$|mutate$|write$|command$|handler$|callback$)/i.test(key) && value[key]) {
        add({
          code: 'help-capability-actionable',
          dimension: 'capability',
          path: `${path}.${key}`,
          message: `Help capability exposes ${key}, which can trigger an action.`,
          remedy: `Remove ${key} from help capability; help must be strictly read-only and never submit a prompt or perform the action it explains.`,
        });
      }
    }
  }

  // ---- interactive help entries + optional rendered metadata ---------------
  const interactiveCounts = { source: 0, rendered: 0 };
  const sourceEntries = Array.isArray(source.interactiveEntries) ? source.interactiveEntries : [];
  const renderedEntries = rendered
    ? (Array.isArray(rendered.entries) ? rendered.entries : Array.isArray(rendered.interactiveEntries) ? rendered.interactiveEntries : [])
    : [];
  interactiveCounts.source = sourceEntries.length;
  interactiveCounts.rendered = renderedEntries.length;
  const checkEntries = (entries, origin, originPath) => {
    const seenIds = new Set();
    entries.forEach((entry, index) => {
      const path = `${originPath}[${index}]`;
      if (!isRecord(entry)) {
        add({
          code: 'invalid-interactive-entry',
          dimension: 'accessibility',
          path,
          message: 'Interactive help entry is not an object.',
          remedy: 'Represent each interactive help entry as an object with id, articleId/anchor link and the required accessible metadata.',
        });
        return;
      }
      const id = typeof entry.id === 'string' && entry.id ? entry.id : null;
      if (!id) {
        add({
          code: 'invalid-interactive-entry',
          dimension: 'accessibility',
          path: `${path}.id`,
          message: 'Interactive help entry has no stable id.',
          remedy: 'Give every interactive help entry a stable data-help-id (an id string) so tests and deep links can target it.',
        });
      } else if (seenIds.has(id)) {
        add({
          code: 'duplicate-interactive-entry',
          dimension: 'accessibility',
          path: `${path}.id`,
          identifier: id,
          message: `Duplicate interactive help entry id ${id}.`,
          remedy: `Use a unique stable id for each interactive help entry; ${id} appears more than once.`,
        });
      } else {
        seenIds.add(id);
      }
      const entryLocale = typeof entry.locale === 'string' && locales.includes(entry.locale) ? entry.locale : null;
      // Accessible name: a plain string or a per-required-locale map.
      const name = entry.accessibleName ?? entry.name ?? entry.ariaLabel ?? entry.label;
      if (typeof name === 'string') {
        if (!name.trim()) {
          add({
            code: 'missing-accessible-name',
            dimension: 'accessibility',
            path: `${path}.accessibleName`,
            identifier: id,
            message: 'Interactive help trigger has an empty accessible name.',
            remedy: 'Give the trigger a plain accessibleName that says what help it opens (for example "Help: Edit a queued prompt").',
          });
        }
      } else if (isRecord(name)) {
        for (const locale of requiredLocales) {
          const value = name[locale];
          if (typeof value !== 'string' || !value.trim()) {
            add({
              code: 'missing-accessible-name',
              dimension: 'accessibility',
              path: `${path}.accessibleName.${locale}`,
              locale,
              identifier: id,
              message: `Interactive help trigger has no accessible name in ${locale}.`,
              remedy: `Add a non-empty accessibleName.${locale} (for example "مساعدة: …") so screen readers announce the trigger in that language.`,
            });
          }
        }
      } else {
        add({
          code: 'missing-accessible-name',
          dimension: 'accessibility',
          path: `${path}.accessibleName`,
          identifier: id,
          message: 'Interactive help trigger has no accessible name.',
          remedy: 'Give the trigger a plain accessibleName (localized per required locale); icon-only controls need an accessible name.',
        });
      }
      // Keyboard trigger: Enter/Space (or an explicit keyboard: true flag).
      const triggerRaw = entry.keyboardTrigger
        ?? entry.keyboardTriggers
        ?? entry.keyboard?.trigger
        ?? entry.trigger?.keyboard
        ?? entry.keyboardKeys;
      const triggerList = Array.isArray(triggerRaw)
        ? triggerRaw.map((v) => (typeof v === 'string' ? v.toLowerCase() : ''))
        : typeof triggerRaw === 'string' ? [triggerRaw.toLowerCase()] : [];
      const hasKeyboardKey = triggerList.some((key) => key === 'enter' || key === 'space' || key === 'spacebar');
      const keyboardFlag = entry.keyboard === true || entry.keyboardOperable === true || triggerRaw === true;
      if (!hasKeyboardKey && !keyboardFlag) {
        add({
          code: 'missing-keyboard-trigger',
          dimension: 'accessibility',
          path: `${path}.keyboardTrigger`,
          identifier: id,
          message: 'Interactive help trigger has no keyboard activation metadata.',
          remedy: 'Declare keyboardTrigger: ["Enter", "Space"] (or keyboard: true) for the help trigger; it must open from the keyboard as well as click/touch.',
        });
      }
      const hoverOnly = entry.hoverOnly === true
        || entry.hoverOnly === 'only'
        || entry.trigger === 'hover'
        || entry.reveal === 'hover'
        || entry.reveal === 'hover-only'
        || entry.interaction === 'hover-only'
        || (Array.isArray(entry.triggers) && entry.triggers.length > 0
          && entry.triggers.every((t) => typeof t === 'string' && /^(hover|mouseenter|mouseover)$/i.test(t)))
        || (triggerList.length > 0 && triggerList.every((t) => /^(hover|mouseenter|mouseover)$/.test(t)));
      if (hoverOnly) {
        add({
          code: 'hover-only-help',
          dimension: 'accessibility',
          path: `${path}.hoverOnly`,
          identifier: id,
          message: 'Interactive help is declared hover-only.',
          remedy: 'Do not gate help behind hover; provide a visible, keyboard-focusable help trigger that opens on Enter/Space and touch/tap.',
        });
      }
      // Escape closes the help surface.
      const escape = entry.escapeCloses
        ?? entry.escapeClose
        ?? entry.keyboard?.escapeCloses
        ?? entry.keyboard?.escapeClosesHelp
        ?? entry.keyboard?.escape
        ?? entry.escape
        ?? entry.keyboardEscape;
      if (escape !== true) {
        add({
          code: 'missing-escape-close',
          dimension: 'accessibility',
          path: `${path}.escapeCloses`,
          identifier: id,
          message: 'Interactive help has no Escape-closes metadata.',
          remedy: 'Declare escapeCloses: true so Escape dismisses help without submitting the prompt or action behind it.',
        });
      }
      // Focus returns to the trigger (or a named control) when help closes.
      const focusReturn = entry.focusReturn
        ?? entry.focusReturns
        ?? entry.keyboard?.focusReturn
        ?? entry.keyboard?.focusReturns
        ?? entry.keyboard?.restoresFocus
        ?? entry.returnsFocus
        ?? (typeof entry.focusReturnTo === 'string' && entry.focusReturnTo.trim() ? true : undefined);
      if (focusReturn !== true) {
        add({
          code: 'missing-focus-return',
          dimension: 'accessibility',
          path: `${path}.focusReturn`,
          identifier: id,
          message: 'Interactive help has no focus-return metadata.',
          remedy: 'Declare focusReturn: true (or focusReturnTo: "<trigger id>") so closing help returns focus to the control that opened it.',
        });
      }
      // Reduced motion is honored.
      const motionRaw = entry.reducedMotion ?? entry.motion?.reducedMotion ?? entry.motionReduced;
      const motionOk = motionRaw === true
        || entry.honorsReducedMotion === true
        || entry.prefersReducedMotion === true
        || (typeof motionRaw === 'string' && /^(honou?r|honou?rs|honou?red|reduce|reduced|respect|respects)$/i.test(motionRaw));
      if (!motionOk) {
        add({
          code: 'missing-reduced-motion',
          dimension: 'accessibility',
          path: `${path}.reducedMotion`,
          identifier: id,
          message: 'Interactive help has no reduced-motion metadata.',
          remedy: 'Declare reducedMotion: "honor" (or true) so the help surface removes non-essential animation under prefers-reduced-motion.',
        });
      }
      // Entry-level capability checks.
      if (entry.readOnly === false) {
        add({
          code: 'help-capability-not-readonly',
          dimension: 'capability',
          path: `${path}.readOnly`,
          identifier: id,
          message: 'Interactive help entry declares readOnly: false.',
          remedy: 'Set the entry to readOnly: true; help may never edit or mutate the workspace.',
        });
      }
      if (entry.noAction === false) {
        add({
          code: 'help-capability-actionable',
          dimension: 'capability',
          path: `${path}.noAction`,
          identifier: id,
          message: 'Interactive help entry declares noAction: false.',
          remedy: 'Set the entry to noAction: true and remove any submit/execute/action fields; help never triggers the described action.',
        });
      }
      for (const key of Object.keys(entry)) {
        if (/^(on[A-Z]|action$|submit$|execute$|dispatch$|mutate$|write$|command$|handler$|callback$|endpoint$|actionUrl$)/.test(key) && entry[key]) {
          add({
            code: 'help-capability-actionable',
            dimension: 'capability',
            path: `${path}.${key}`,
            identifier: id,
            message: `Interactive help entry exposes ${key}.`,
            remedy: `Remove ${key}; help entry metadata is inert data and must never submit a prompt or perform its explained action.`,
          });
        }
      }
      // Link integrity: resolve articleId/slug/helpId to a real article/anchor.
      let target = null;
      if (typeof entry.articleId === 'string') target = articleById.get(entry.articleId) ?? null;
      if (!target && typeof entry.slug === 'string') {
        target = articles.find((a) => (a.slug ?? a.id) === entry.slug) ?? null;
      }
      if (!target && typeof entry.helpId === 'string') {
        target = articles.find((a) => Array.isArray(a.actions) && a.actions.includes(entry.helpId)) ?? null;
      }
      if (!target) {
        add({
          code: 'broken-help-link',
          dimension: 'links',
          path: `${path}.articleId`,
          identifier: id,
          kind: 'interactive-entry',
          message: `Interactive help entry ${id ?? index} does not resolve to an article.`,
          remedy: 'Point the entry at an existing articleId (and anchor) or a known helpId/action so ? help opens the exact help section.',
        });
      } else if (typeof entry.anchor === 'string' && entry.anchor && !uniqueStrings(target.anchors).includes(entry.anchor)) {
        add({
          code: 'broken-help-link',
          dimension: 'links',
          path: `${path}.anchor`,
          identifier: id,
          kind: 'interactive-entry',
          articleId: target.id,
          message: `Interactive help entry ${id ?? index} anchors to missing section ${entry.anchor} in ${target.id}.`,
          remedy: `Point the entry at an existing anchor in ${target.id} or add that section; a broken ? deep link must fail the gate.`,
        });
      }
      // Optional rendered-only metadata.
      if (origin === 'rendered') {
        if (entry.locale !== undefined && !locales.includes(entry.locale)) {
          add({
            code: 'invalid-interactive-entry',
            dimension: 'accessibility',
            path: `${path}.locale`,
            locale: typeof entry.locale === 'string' ? entry.locale : null,
            identifier: id,
            message: `Rendered help entry declares locale ${JSON.stringify(entry.locale)}, which is not in source.locales.`,
            remedy: `Use one of ${locales.join(', ')} for rendered help locale metadata.`,
          });
        }
        if (entry.dir !== undefined) {
          const renderedLocale = entryLocale ?? defaultLocale;
          if (renderedLocale) recordDirection(renderedLocale, entry.dir, `${path}.dir`);
        }
        if (entry.lang !== undefined && typeof entry.lang === 'string' && entry.lang !== (entryLocale ?? defaultLocale)) {
          add({
            code: 'translation-locale-mismatch',
            dimension: 'accessibility',
            path: `${path}.lang`,
            identifier: id,
            message: `Rendered help entry lang ${entry.lang} does not match its locale ${entryLocale ?? defaultLocale}.`,
            remedy: 'Set the rendered entry lang attribute to the locale it actually displays so screen readers switch language.',
          });
        }
        if (Array.isArray(entry.headingLevels)) {
          let previous = 0;
          for (let hi = 0; hi < entry.headingLevels.length; hi += 1) {
            const level = Number(entry.headingLevels[hi]);
            const bad = !Number.isInteger(level) || level < 1 || level > 6 || (hi > 0 && level > previous + 1);
            if (bad) {
              add({
                code: 'heading-hierarchy',
                dimension: 'structure',
                path: `${path}.headingLevels[${hi}]`,
                identifier: id,
                message: `Rendered help heading level ${JSON.stringify(entry.headingLevels[hi])} is invalid or skips a level.`,
                remedy: 'Use a valid heading outline inside the surrounding page (never skip a heading level), and keep the same outline in every locale.',
              });
              break;
            }
            previous = level;
          }
        }
      }
    });
  };
  checkEntries(sourceEntries, 'source', 'interactiveEntries');
  if (renderedEntries.length > 0) checkEntries(renderedEntries, 'rendered', 'rendered.entries');

  // ---- benchmark: compute hits from rows; never trust aggregates ----------
  const findingsBeforeBenchmark = findings.length;
  const benchmark = auditBenchmark(source, opts, {
    add,
    locales,
    primaryLocales,
    articles,
    policy,
    nowMs,
  });
  // A benchmark is ok only when it produced no findings of its own: coverage,
  // thresholds, review and per-critical first-hit must all hold together.
  benchmark.ok = benchmark.ok && findings.length === findingsBeforeBenchmark;

  return finalizeReport({
    source,
    findings,
    nowValue,
    policy,
    primaryLocales,
    requiredLocales,
    locales,
    articles,
    benchmark,
    interactiveCounts,
    fullyLocalizedCount: fullyLocalized,
  });
}

// ---------------------------------------------------------------------------
// Review helper
// ---------------------------------------------------------------------------

function checkReview(review, { critical, article, articleId, ai, source, add }) {
  const basePath = `articles[${ai}].review`;
  if (!review) {
    if (critical) {
      add({
        code: 'critical-review-missing',
        dimension: 'review',
        path: basePath,
        articleId,
        critical: true,
        message: `Critical article ${articleId ?? ai} has no independent review record.`,
        remedy: 'Attach an independent review: { status: "reviewed", independent: true, reviewer: "<named reviewer>", reviewedAt: "<ISO date>" }. Do not self-certify critical instructions.',
      });
    }
    return;
  }
  const status = typeof review.status === 'string' ? review.status.toLowerCase() : '';
  if (!['reviewed', 'approved', 'verified'].includes(status)) {
    add({
      code: critical ? 'critical-review-missing' : 'self-certified-review',
      dimension: 'review',
      path: `${basePath}.status`,
      articleId,
      critical,
      message: `Critical review for ${articleId ?? ai} has non-reviewed status ${JSON.stringify(review.status ?? null)}.`,
      remedy: 'Complete an independent review and record status: "reviewed"; draft, unreviewed or self-reviewed status is not acceptable for critical help.',
    });
  }
  const reviewer = typeof review.reviewer === 'string' && review.reviewer.trim()
    ? review.reviewer.trim()
    : typeof review.reviewedBy === 'string' && review.reviewedBy.trim()
      ? review.reviewedBy.trim()
      : null;
  const author = typeof article.author === 'string' && article.author
    ? article.author
    : typeof source.author === 'string' && source.author
      ? source.author
      : null;
  if (review.independent !== true || review.selfReviewed === true || /self/i.test(review.method ?? '')) {
    add({
      code: 'self-certified-review',
      dimension: 'review',
      path: `${basePath}.independent`,
      articleId,
      critical,
      message: `Review for ${articleId ?? ai} is not marked independent.`,
      remedy: 'Use a different, named reviewer (independent: true) who did not author the article; self-certification is not review evidence.',
    });
  }
  if (!reviewer) {
    add({
      code: 'self-certified-review',
      dimension: 'review',
      path: `${basePath}.reviewer`,
      articleId,
      critical,
      message: `Review for ${articleId ?? ai} has no named reviewer.`,
      remedy: 'Record the independent reviewer name (reviewer/reviewedBy) and reviewedAt; an anonymous or missing reviewer cannot certify critical help.',
    });
  } else if (author && reviewer === author) {
    add({
      code: 'self-certified-review',
      dimension: 'review',
      path: `${basePath}.reviewer`,
      articleId,
      critical,
      message: `Reviewer ${reviewer} is the same as the article author.`,
      remedy: 'Have a different person review the critical instruction and record their name; the author cannot self-certify.',
    });
  }
  const reviewedAtMs = isoMs(review.reviewedAt);
  if (!Number.isFinite(reviewedAtMs)) {
    add({
      code: 'self-certified-review',
      dimension: 'review',
      path: `${basePath}.reviewedAt`,
      articleId,
      critical,
      message: `Review for ${articleId ?? ai} has no valid reviewedAt date.`,
      remedy: 'Record an ISO reviewedAt date for the independent review so review age can be judged.',
    });
  }
  const updatedMs = isoMs(article.updatedAt);
  if (critical && Number.isFinite(reviewedAtMs) && Number.isFinite(updatedMs) && reviewedAtMs < updatedMs) {
    add({
      code: 'stale-critical-instruction',
      dimension: 'review',
      path: `${basePath}.reviewedAt`,
      articleId,
      critical: true,
      reason: 'reviewed-before-update',
      reviewedAt: review.reviewedAt,
      updatedAt: article.updatedAt,
      message: `Critical review for ${articleId ?? ai} predates the article's last update.`,
      remedy: 'Review the changed instruction again and refresh reviewedAt after the update; an old review does not cover changed safety text.',
    });
  }
}

// ---------------------------------------------------------------------------
// Benchmark audit (computed from source or evaluated from supplied rows)
// ---------------------------------------------------------------------------

function emptyBenchmarkReport(primaryLocales, policy) {
  return {
    ok: false,
    primaryLocales: [...primaryLocales],
    thresholds: {
      minQueriesPerPrimaryLocale: policy.minQueriesPerPrimaryLocale,
      minCriticalQueriesPerPrimaryLocale: policy.minCriticalQueriesPerPrimaryLocale,
      top1Rate: policy.top1Rate,
      top3Rate: policy.top3Rate,
    },
    total: 0,
    evaluated: 0,
    top1Hit: 0,
    top3Hit: 0,
    top1Rate: 0,
    top3Rate: 0,
    coverage: {},
    byLocale: {},
    critical: { total: 0, top1Hit: 0, allTop1Hit: false, failures: [] },
    misses: [],
    rows: [],
    reviewed: false,
    reviewer: null,
    reviewedAt: null,
  };
}

function auditBenchmark(source, options, { add, locales, primaryLocales, articles, policy }) {
  const report = emptyBenchmarkReport(primaryLocales, policy);
  const benchmark = isRecord(source.benchmark) ? source.benchmark : null;
  if (!benchmark || !Array.isArray(benchmark.queries)) {
    add({
      code: 'benchmark-missing',
      dimension: 'benchmark',
      path: 'benchmark',
      message: 'Help source has no benchmark query set.',
      remedy: 'Add benchmark { queries: [...] } with at least 50 representative queries per primary language and critical safety queries; then re-run the audit.',
    });
    return report;
  }
  report.reviewed = benchmark.reviewed === true;
  const reviewerRaw = benchmark.reviewedBy ?? benchmark.reviewer;
  report.reviewer = typeof reviewerRaw === 'string' && reviewerRaw.trim() ? reviewerRaw.trim() : null;
  report.reviewedAt = typeof benchmark.reviewedAt === 'string' ? benchmark.reviewedAt : null;
  if (benchmark.reviewed !== true) {
    add({
      code: 'benchmark-unreviewed',
      dimension: 'benchmark',
      path: 'benchmark.reviewed',
      message: 'The benchmark query set has not been independently reviewed.',
      remedy: 'Have a named independent reviewer check the queries and expected articles, then record reviewed: true, reviewedBy and reviewedAt; a provisional fixture cannot pass.',
    });
  } else {
    const reviewedMs = isoMs(benchmark.reviewedAt);
    const authoredBy = typeof benchmark.authoredBy === 'string' && benchmark.authoredBy
      ? benchmark.authoredBy
      : typeof source.author === 'string' && source.author ? source.author : null;
    if (!report.reviewer || !Number.isFinite(reviewedMs) || (authoredBy && report.reviewer === authoredBy)) {
      add({
        code: 'benchmark-self-certified',
        dimension: 'benchmark',
        path: 'benchmark',
        message: 'Benchmark claims reviewed: true without a named independent reviewer and reviewedAt.',
        remedy: 'Record a named reviewer different from the author plus an ISO reviewedAt; the author cannot mark their own benchmark reviewed.',
      });
    }
  }

  const articleIds = new Set(articles.map((article) => article.id).filter((id) => typeof id === 'string'));
  const queries = benchmark.queries;
  const seenQueryIds = new Set();
  const validQueries = [];
  queries.forEach((query, index) => {
    const path = `benchmark.queries[${index}]`;
    const invalid = !isRecord(query)
      || typeof query.id !== 'string' || !query.id
      || typeof query.query !== 'string' || !query.query.trim()
      || typeof query.locale !== 'string' || !locales.includes(query.locale)
      || !Array.isArray(query.expected) || query.expected.length === 0
      || query.expected.some((id) => typeof id !== 'string' || !articleIds.has(id));
    if (invalid) {
      add({
        code: 'benchmark-invalid-query',
        dimension: 'benchmark',
        path,
        queryId: isRecord(query) && typeof query.id === 'string' ? query.id : null,
        critical: isRecord(query) && query.critical === true,
        message: `Benchmark query ${index} is malformed or references an unknown expected article.`,
        remedy: 'Give every query a unique id, non-empty query text, a declared locale and expected article ids that all exist; fix or remove the malformed query.',
      });
      return;
    }
    if (seenQueryIds.has(query.id)) {
      add({
        code: 'benchmark-invalid-query',
        dimension: 'benchmark',
        path: `${path}.id`,
        queryId: query.id,
        message: `Duplicate benchmark query id ${query.id}.`,
        remedy: `Give each benchmark query a unique id; ${query.id} is duplicated.`,
      });
      return;
    }
    seenQueryIds.add(query.id);
    validQueries.push(query);
  });

  // Coverage counts by primary language (using every declared query for that locale).
  for (const locale of primaryLocales) {
    const localeQueries = queries.filter((query) => isRecord(query) && query.locale === locale);
    const localeValid = validQueries.filter((query) => query.locale === locale);
    const criticalTotal = localeValid.filter((query) => query.critical === true).length;
    report.coverage[locale] = { total: localeQueries.length, valid: localeValid.length, critical: criticalTotal };
    if (localeQueries.length < policy.minQueriesPerPrimaryLocale) {
      add({
        code: 'benchmark-missing-coverage',
        dimension: 'benchmark',
        path: 'benchmark.queries',
        locale,
        count: localeQueries.length,
        required: policy.minQueriesPerPrimaryLocale,
        message: `${locale} has ${localeQueries.length} benchmark queries (minimum ${policy.minQueriesPerPrimaryLocale}).`,
        remedy: `Add representative ${locale} queries covering titles, symptoms, error codes and critical safety tasks until at least ${policy.minQueriesPerPrimaryLocale} ${locale} queries are present, then re-run the audit.`,
      });
    }
    if (criticalTotal < policy.minCriticalQueriesPerPrimaryLocale) {
      add({
        code: 'benchmark-critical-coverage-missing',
        dimension: 'benchmark',
        path: 'benchmark.queries',
        locale,
        critical: true,
        message: `${locale} benchmark has no critical safety query.`,
        remedy: `Add at least ${policy.minCriticalQueriesPerPrimaryLocale} critical ${locale} query (for example the emergency-stop question) whose expected article is first; critical coverage is required per language.`,
      });
    }
  }

  // Resolve ranks: either from the pure search core, or from supplied rows.
  const suppliedRows = Array.isArray(options.benchmark)
    ? options.benchmark
    : options.benchmark && Array.isArray(options.benchmark.rows)
      ? options.benchmark.rows
      : null;
  let rows = [];
  if (suppliedRows) {
    const rowById = new Map();
    for (const row of suppliedRows) {
      if (isRecord(row) && typeof row.id === 'string') rowById.set(row.id, row);
    }
    validQueries.forEach((query) => {
      const row = rowById.get(query.id);
      if (!row || !Array.isArray(row.top)) {
        add({
          code: 'benchmark-result-missing',
          dimension: 'benchmark',
          path: 'benchmark.rows',
          queryId: query.id,
          locale: query.locale,
          critical: query.critical === true,
          message: `No evaluated ranking row with a top array was supplied for benchmark query ${query.id}.`,
          remedy: `Return a row with top ranked article ids for query ${query.id} (for example from helpCenter.benchmarkHelp); a missing critical result counts as a failure.`,
        });
        return;
      }
      rows.push(scoreBenchmarkRow(query, row.top.slice(0, 5), 'supplied'));
    });
    // Surface duplicate/unknown supplied rows deterministically.
    for (const row of suppliedRows) {
      if (isRecord(row) && typeof row.id === 'string' && !seenQueryIds.has(row.id)) {
        add({
          code: 'benchmark-invalid-query',
          dimension: 'benchmark',
          path: 'benchmark.rows',
          queryId: row.id,
          message: `Supplied benchmark row ${row.id} has no matching query.`,
          remedy: `Remove row ${row.id} or add its query to benchmark.queries so coverage and results stay one-to-one.`,
        });
      }
    }
  } else {
    let index = null;
    try {
      index = buildHelpIndex(source);
    } catch (error) {
      add({
        code: 'benchmark-compute-failed',
        dimension: 'benchmark',
        path: 'benchmark',
        message: `The pure help search index could not be built: ${error?.message ?? 'unknown error'}.`,
        remedy: 'Fix the help source so buildHelpIndex succeeds (articles, locales, content), then re-run the benchmark audit.',
      });
    }
    if (index) {
      for (const query of validQueries) {
        try {
          const result = searchHelp(index, query.query, { locale: query.locale, limit: 10 });
          const top = result.results.map((row) => row.articleId).slice(0, 5);
          rows.push(scoreBenchmarkRow(query, top, 'computed'));
        } catch (error) {
          add({
            code: 'benchmark-compute-failed',
            dimension: 'benchmark',
            path: 'benchmark',
            queryId: query.id,
            locale: query.locale,
            critical: query.critical === true,
            message: `Benchmark query ${query.id} could not be evaluated: ${error?.message ?? 'unknown error'}.`,
            remedy: `Fix the query or help source and re-run the audit; query ${query.id} must be scored, not skipped.`,
          });
        }
      }
    }
  }

  // Per-locale rates and thresholds (denominator = valid queries for the locale).
  const rowsByLocale = new Map();
  for (const row of rows) {
    if (!rowsByLocale.has(row.locale)) rowsByLocale.set(row.locale, []);
    rowsByLocale.get(row.locale).push(row);
  }
  for (const locale of primaryLocales) {
    const localeRows = rowsByLocale.get(locale) ?? [];
    const validForLocale = validQueries.filter((query) => query.locale === locale).length;
    const top1Hit = localeRows.filter((row) => row.top1Hit).length;
    const top3Hit = localeRows.filter((row) => row.top3Hit).length;
    const criticalRows = localeRows.filter((row) => row.critical);
    const top1Rate = validForLocale > 0 ? top1Hit / validForLocale : 0;
    const top3Rate = validForLocale > 0 ? top3Hit / validForLocale : 0;
    report.byLocale[locale] = {
      total: validForLocale,
      evaluated: localeRows.length,
      top1Hit,
      top3Hit,
      top1Rate: round(top1Rate, 4),
      top3Rate: round(top3Rate, 4),
      criticalTotal: criticalRows.length,
      criticalTop1Hit: criticalRows.filter((row) => row.top1Hit).length,
    };
    if (validForLocale > 0 && top1Rate < policy.top1Rate) {
      add({
        code: 'benchmark-top1-below-threshold',
        dimension: 'benchmark',
        path: 'benchmark.queries',
        locale,
        count: top1Hit,
        total: validForLocale,
        rate: round(top1Rate, 4),
        threshold: policy.top1Rate,
        message: `${locale} benchmark top-1 is ${top1Hit}/${validForLocale} (${round(top1Rate, 4)}), below the ${policy.top1Rate} threshold.`,
        remedy: `Improve ${locale} help aliases/titles or fix the expected article for the missing queries until top-1 reaches ${policy.top1Rate}; do not lower the threshold.`,
      });
    }
    if (validForLocale > 0 && top3Rate < policy.top3Rate) {
      add({
        code: 'benchmark-top3-below-threshold',
        dimension: 'benchmark',
        path: 'benchmark.queries',
        locale,
        count: top3Hit,
        total: validForLocale,
        rate: round(top3Rate, 4),
        threshold: policy.top3Rate,
        message: `${locale} benchmark top-3 is ${top3Hit}/${validForLocale} (${round(top3Rate, 4)}), below the ${policy.top3Rate} threshold.`,
        remedy: `Add missing aliases/titles or correct expected article ids for ${locale} until top-3 reaches ${policy.top3Rate} per language; do not lower the threshold.`,
      });
    }
  }

  // Critical first-hit is checked per row, never through an aggregate.
  const criticalRows = rows.filter((row) => row.critical);
  for (const row of criticalRows) {
    if (!row.top1Hit) {
      report.critical.failures.push(row);
      add({
        code: 'benchmark-critical-miss',
        dimension: 'benchmark',
        path: 'benchmark.queries',
        queryId: row.id,
        locale: row.locale,
        critical: true,
        query: row.query,
        expected: row.expected,
        top: row.top,
        message: `Critical ${row.locale} query "${row.query}" did not return its expected article first (got ${row.top[0] ?? 'no result'}).`,
        remedy: `Make the critical query "${row.query}" return ${row.expected[0]} first (fix titles/aliases/error-code terms or the expected article), then re-run the audit. A critical miss blocks even if every aggregate rate is high.`,
      });
    }
  }
  const totalTop1 = rows.filter((row) => row.top1Hit).length;
  const totalTop3 = rows.filter((row) => row.top3Hit).length;
  report.total = validQueries.length;
  report.evaluated = rows.length;
  report.top1Hit = totalTop1;
  report.top3Hit = totalTop3;
  report.top1Rate = validQueries.length > 0 ? round(totalTop1 / validQueries.length, 4) : 0;
  report.top3Rate = validQueries.length > 0 ? round(totalTop3 / validQueries.length, 4) : 0;
  const expectedCriticalTotal = validQueries.filter((query) => query.critical === true).length;
  report.critical = {
    total: expectedCriticalTotal,
    evaluated: criticalRows.length,
    top1Hit: criticalRows.filter((row) => row.top1Hit).length,
    allTop1Hit: expectedCriticalTotal > 0
      && criticalRows.length === expectedCriticalTotal
      && criticalRows.every((row) => row.top1Hit),
    failures: report.critical.failures.map((row) => ({
      id: row.id,
      locale: row.locale,
      query: row.query,
      expected: row.expected,
      top: row.top,
    })),
  };
  report.misses = rows
    .filter((row) => !row.top1Hit || !row.top3Hit)
    .map((row) => ({
      id: row.id,
      locale: row.locale,
      query: row.query,
      expected: row.expected,
      top: row.top,
      critical: row.critical,
      top1Hit: row.top1Hit,
      top3Hit: row.top3Hit,
    }));
  report.rows = rows.map((row) => ({
    id: row.id,
    locale: row.locale,
    query: row.query,
    expected: row.expected,
    critical: row.critical,
    top1Hit: row.top1Hit,
    top3Hit: row.top3Hit,
    rank: row.rank,
    top: row.top,
  }));
  report.reviewed = benchmark.reviewed === true && report.reviewer !== null && Number.isFinite(isoMs(benchmark.reviewedAt));
  report.ok = report.reviewed
    && report.critical.allTop1Hit
    && (report.total > 0 || primaryLocales.length === 0);
  return report;
}

function scoreBenchmarkRow(query, top, sourceLabel) {
  const expected = Array.isArray(query.expected) ? query.expected : [];
  const top1Hit = top.length > 0 && expected.includes(top[0]);
  const top3Hit = expected.some((id) => top.slice(0, 3).includes(id));
  const rank = expected.length
    ? Math.min(...expected.map((id) => {
      const index = top.indexOf(id);
      return index === -1 ? Infinity : index + 1;
    }))
    : null;
  return {
    id: query.id,
    locale: query.locale,
    query: query.query,
    expected: [...expected],
    critical: query.critical === true,
    top1Hit,
    top3Hit,
    rank: Number.isFinite(rank) ? rank : null,
    top: [...top],
    source: sourceLabel,
  };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

function finalizeReport({
  source,
  findings,
  nowValue,
  policy,
  primaryLocales,
  requiredLocales,
  locales,
  articles,
  benchmark,
  interactiveCounts = { source: 0, rendered: 0 },
  fullyLocalizedCount = 0,
}) {
  const byCode = {};
  const byDimension = {};
  for (const finding of findings) {
    byCode[finding.code] = (byCode[finding.code] ?? 0) + 1;
    byDimension[finding.dimension] = (byDimension[finding.dimension] ?? 0) + 1;
  }
  const criticalFailures = findings.filter((finding) => finding.critical === true);
  const criticalArticles = articles.filter((article) => isRecord(article) && article.criticalSafety === true);
  const reviewedCritical = criticalArticles.filter((article) =>
    isRecord(article.review) && article.review.independent === true && article.review.status === 'reviewed').length;
  const missingTranslation = findings.filter((finding) => finding.code === 'missing-translation').length;
  return {
    schema: HELP_QUALITY_SCHEMA,
    version: HELP_QUALITY_VERSION,
    ok: findings.length === 0,
    asOf: nowValue ?? null,
    sourceVersion: typeof source?.version === 'string' ? source.version : null,
    sourceSchema: typeof source?.schema === 'string' ? source.schema : null,
    requiredLocales: [...requiredLocales],
    locales: [...locales],
    primaryLocales: [...primaryLocales],
    policy: {
      staleCriticalAfterDays: policy.staleCriticalAfterDays,
      behaviorBaseline: policy.behaviorBaseline,
      minQueriesPerPrimaryLocale: policy.minQueriesPerPrimaryLocale,
      minCriticalQueriesPerPrimaryLocale: policy.minCriticalQueriesPerPrimaryLocale,
      top1Rate: policy.top1Rate,
      top3Rate: policy.top3Rate,
    },
    summary: {
      findings: findings.length,
      criticalFindings: criticalFailures.length,
      byCode,
      byDimension,
      articles: {
        total: articles.length,
        critical: criticalArticles.length,
        fullyLocalized: fullyLocalizedCount,
        criticalWithIndependentReview: reviewedCritical,
      },
      missingTranslations: missingTranslation,
      interactiveEntries: { ...interactiveCounts },
      benchmark: {
        ok: benchmark.ok,
        total: benchmark.total,
        top1Rate: benchmark.top1Rate,
        top3Rate: benchmark.top3Rate,
        criticalTotal: benchmark.critical.total,
        criticalTop1Hit: benchmark.critical.top1Hit,
        criticalAllTop1Hit: benchmark.critical.allTop1Hit,
      },
    },
    benchmark,
    findings,
    criticalFailures,
    audit: { readOnly: true, noAction: true, deterministic: true, externalCalls: false },
  };
}

/** Alias kept for callers that name the gate rather than the operation. */
export const checkHelpQuality = auditHelpQuality;
