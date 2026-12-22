// V10 H06/H07/H08 — pure offline help search, article resolution and coverage gate.
//
// Scope: pure, deterministic, offline. No fs, no network, no external calls, no
// timers, no environment reads, no workspace content. All data is injected from
// the versioned help source (docs/help/shall-help.v1.json) by the caller; this
// module never reads a file and never triggers the action an article describes.
//
// Public surface:
//   normalizeText / tokenizeText / tokenizeWithSpans
//   buildHelpIndex(source)
//   searchHelp(index, query, {locale, category, limit, localeFallback})
//   getHelpArticle(index, ref, locale)
//   buildHelpDeepLink(index, ref, anchor) / resolveHelpDeepLink(index, link, locale)
//   helpForError(index, code, locale)
//   checkHelpCoverage(source, {now})
//   benchmarkHelp(index, queries, {locale?, iterations?, limit?, reviewer?})
//
// Deep links are locale-independent: `<slug>#<anchor>` (article#section).

export const HELP_SOURCE_SCHEMA = 'shall.help.source.v1';
export const HELP_SEARCH_SCHEMA = 'shall.help.search.v1';
export const HELP_COVERAGE_SCHEMA = 'shall.help.coverage.v1';
export const HELP_BENCHMARK_SCHEMA = 'shall.help.benchmark.v1';

// Capability labels the help source is allowed to use. `unavailable` is an
// explicit addition so "not in this build" is never mistaken for "disabled".
export const HELP_STATUS_LABELS = Object.freeze([
  'available',
  'disabled',
  'simulated',
  'experimental',
  'unavailable',
]);

// Weighted fields. Identifiers/error codes are deliberately strong so an exact
// article id or error code outranks a loose body-text match.
export const HELP_FIELD_WEIGHTS = Object.freeze({
  identifiers: 18,
  title: 10,
  errorCodes: 9,
  aliases: 7,
  headings: 5,
  uiLabels: 4,
  body: 1.2,
});

const ARABIC_MARKS = /[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TOKEN_SOURCE = '[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M}_\\/.:-]*';
const TOKEN_RE = new RegExp(TOKEN_SOURCE, 'gu');
const TOKEN_SPAN_RE = new RegExp(TOKEN_SOURCE, 'gu');
const PART_SPLIT_RE = /[^\p{L}\p{N}]+/u;
const MAX_QUERY_CHARS = 500;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 50;
const SEARCH_FIELDS = Object.keys(HELP_FIELD_WEIGHTS);

export class HelpCenterError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HelpCenterError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asString = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));
const round = (value, digits = 4) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};
const clampInt = (value, min, max, fallback) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
};

/**
 * Normalize English and Arabic text for matching only. The original text is
 * never modified in results/snippets.
 *
 *  - Unicode NFKD, strip combining marks after explicit Arabic handling
 *  - Arabic: remove tashkeel/diacritics and tatweel; unify alef variants,
 *    alef maqsura/farsi ya, ta marbuta -> ha, hamza carriers; keheh -> kaf
 *  - Arabic-Indic / Persian digits -> ASCII digits
 *  - English: lowercase, strip accents, unify curly quotes
 *  - collapse whitespace
 */
export function normalizeText(value) {
  let text = asString(value);
  if (!text) return '';
  text = text.normalize('NFKD');
  text = text.replace(ARABIC_MARKS, '');
  text = text.replace(/[\u0622\u0623\u0625\u0671\u0672\u0673]/g, '\u0627');
  text = text.replace(/\u0649/g, '\u064A').replace(/\u06CC/g, '\u064A').replace(/\u06A9/g, '\u0643');
  text = text.replace(/\u0629/g, '\u0647');
  text = text.replace(/\u0624/g, '\u0648').replace(/\u0626/g, '\u064A');
  text = text.replace(/\p{M}/gu, '');
  text = text.toLowerCase();
  text = text.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  text = text.replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
  text = text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
  text = text.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

function splitParts(normalizedToken) {
  return normalizedToken.split(PART_SPLIT_RE).filter(Boolean);
}

/** Normalized match tokens (full identifier tokens, not parts). */
export function tokenizeText(value) {
  const normalized = normalizeText(value);
  return normalized.match(TOKEN_RE) ?? [];
}

/**
 * Tokens with original-string spans for snippets/highlights. A token keeps
 * internal identifier punctuation (`queue/revision-conflict`, `queue.edit`).
 */
export function tokenizeWithSpans(text) {
  const source = asString(text);
  const out = [];
  TOKEN_SPAN_RE.lastIndex = 0;
  let match;
  while ((match = TOKEN_SPAN_RE.exec(source)) !== null) {
    const raw = match[0].replace(/[._:/-]+$/g, '');
    if (!raw) continue;
    const normalized = normalizeText(raw);
    if (!normalized) continue;
    out.push({
      raw,
      norm: normalized,
      parts: splitParts(normalized),
      start: match.index,
      end: match.index + raw.length,
    });
  }
  return out;
}

// Optimal string alignment (restricted Damerau-Levenshtein): adjacent
// transpositions count as one edit. Deterministic and bounded by maxDistance.
function damerauLevenshtein(a, b, maxDistance = Infinity) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previousPrevious = null;
  let previous = new Array(cols);
  for (let j = 0; j < cols; j += 1) previous[j] = j;
  for (let i = 1; i < rows; i += 1) {
    const current = new Array(cols);
    current[0] = i;
    let rowMin = current[0];
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, previousPrevious[j - 2] + 1);
      }
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    previousPrevious = previous;
    previous = current;
  }
  return previous[cols - 1];
}

/**
 * Quality of matching one normalized query token against one normalized doc
 * term: 1 exact, 0.9 Arabic definite-article variant, 0.8 prefix, 0.7 reverse
 * prefix, 0.55 bounded typo (Damerau-Levenshtein). 0 = no match.
 */
function termQuality(queryTerm, docTerm) {
  if (!queryTerm || !docTerm) return 0;
  if (queryTerm === docTerm) return 1;
  // Arabic definite article ("ال") and light prefix stripping, symmetric.
  if (queryTerm.length >= 5 && docTerm.length >= 5) {
    const qs = queryTerm.startsWith('ال') ? queryTerm.slice(2) : queryTerm;
    const ds = docTerm.startsWith('ال') ? docTerm.slice(2) : docTerm;
    if (qs.length >= 3 && ds.length >= 3) {
      if (qs === ds) return 0.9;
      if (qs.startsWith(ds) || ds.startsWith(qs)) return 0.82;
    }
  }
  if (queryTerm.length >= 3 && docTerm.length >= 4 && docTerm.startsWith(queryTerm)) return 0.8;
  if (queryTerm.length >= 4 && docTerm.length >= 4 && queryTerm.startsWith(docTerm)) return 0.7;
  if (queryTerm.length >= 4 && docTerm.length >= 4) {
    const maxDistance = queryTerm.length <= 6 ? 1 : 2;
    if (Math.abs(queryTerm.length - docTerm.length) <= maxDistance) {
      // Cheap pre-filter: most typos share the first or second character.
      if (queryTerm[0] === docTerm[0] || queryTerm[1] === docTerm[1]) {
        const distance = damerauLevenshtein(queryTerm, docTerm, maxDistance);
        if (distance <= maxDistance) return 0.55;
      }
    }
  }
  return 0;
}

function addTokenCounts(termMap, field, text) {
  for (const token of tokenizeWithSpans(text)) {
    const variants = [token.norm, ...token.parts.filter((part) => part !== token.norm)];
    for (const variant of variants) {
      if (!variant) continue;
      let fields = termMap.get(variant);
      if (!fields) {
        fields = Object.create(null);
        termMap.set(variant, fields);
      }
      fields[field] = (fields[field] ?? 0) + 1;
    }
  }
}

function fieldTokenSets(text) {
  const sequence = [];
  const set = new Set();
  for (const token of tokenizeWithSpans(text)) {
    sequence.push(token.norm);
    set.add(token.norm);
    for (const part of token.parts) set.add(part);
  }
  return { sequence, set };
}

function normalizeArray(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry.length > 0) : [];
}

function collectInventoryLabels(inventory, article, locale) {
  const screens = new Map((inventory.screens ?? []).map((row) => [row.id, row]));
  const actions = new Map((inventory.actions ?? []).map((row) => [row.id, row]));
  const labels = [];
  const identifiers = [];
  for (const screenId of normalizeArray(article.screens)) {
    identifiers.push(screenId);
    const row = screens.get(screenId);
    if (!row) continue;
    if (isRecord(row.labels)) {
      for (const lang of Object.keys(row.labels)) labels.push(asString(row.labels[lang]));
    } else {
      labels.push(asString(row.labels));
    }
  }
  for (const actionId of normalizeArray(article.actions)) {
    identifiers.push(actionId);
    const row = actions.get(actionId);
    if (!row) continue;
    if (isRecord(row.labels)) {
      for (const lang of Object.keys(row.labels)) labels.push(asString(row.labels[lang]));
    } else {
      labels.push(asString(row.labels));
    }
  }
  // Also index every inventory label in both languages so "English technical
  // terms inside Arabic" and Arabic label lookups work without leaving a locale.
  void locale;
  return { labels: labels.join('\n'), identifiers: identifiers.join(' ') };
}

function localizedContent(article, locale) {
  const content = article?.locales?.[locale];
  if (!isRecord(content)) return null;
  const title = asString(content.title).trim();
  const body = Array.isArray(content.body) ? content.body : [];
  if (!title || body.length === 0) return null;
  return content;
}

function buildDoc(index, article, locale, order) {
  const content = localizedContent(article, locale);
  if (!content) return null;
  const sections = content.body
    .filter((section) => isRecord(section) && typeof section.text === 'string')
    .map((section, i) => ({
      id: asString(section.id) || `section-${i + 1}`,
      heading: asString(section.heading),
      text: asString(section.text),
    }));
  if (sections.length === 0) return null;
  const title = asString(content.title).trim();
  const headings = Array.isArray(content.headings) && content.headings.length
    ? content.headings.map(asString)
    : sections.map((section) => section.heading);
  const aliases = Array.isArray(article.aliases?.[locale])
    ? article.aliases[locale]
    : Array.isArray(article.aliases)
      ? article.aliases
      : [];
  const inventoryText = collectInventoryLabels(index.inventory, article, locale);
  const articleCodes = new Set([
    ...normalizeArray(article.errorCodes).map((code) => normalizeText(code)),
    ...(index.codesByArticle.get(article.id) ?? []),
  ]);
  const fieldTexts = {
    identifiers: [
      article.id,
      article.slug ?? article.id,
      ...normalizeArray(article.screens),
      ...normalizeArray(article.actions),
    ].join(' '),
    title,
    errorCodes: [...articleCodes].join(' '),
    aliases: aliases.join('\n'),
    headings: headings.join('\n'),
    uiLabels: `${inventoryText.labels}\n${inventoryText.identifiers}`,
    body: sections.map((section) => section.text).join('\n'),
  };
  const terms = new Map();
  const fields = {};
  for (const field of SEARCH_FIELDS) {
    const text = fieldTexts[field] ?? '';
    const { sequence, set } = fieldTokenSets(text);
    fields[field] = { sequence, set };
    if (text) addTokenCounts(terms, field, text);
  }
  const pairs = {};
  for (const field of ['title', 'aliases', 'headings']) {
    const sequence = fields[field].sequence;
    const pairSet = new Set();
    for (let i = 0; i + 1 < sequence.length; i += 1) pairSet.add(`${sequence[i]} ${sequence[i + 1]}`);
    pairs[field] = pairSet;
  }
  return {
    articleId: article.id,
    slug: article.slug ?? article.id,
    locale,
    order,
    category: article.category ?? 'uncategorized',
    criticalSafety: article.criticalSafety === true,
    labels: normalizeArray(article.labels),
    title,
    headings,
    anchors: sections.map((section) => section.id),
    sections,
    aliases,
    codes: articleCodes,
    terms,
    fields,
    pairs,
    titleNorm: normalizeText(title),
    aliasesNorm: normalizeText(aliases.join(' \n ')),
    headingsNorm: normalizeText(headings.join(' \n ')),
    bodyNorm: normalizeText(fieldTexts.body),
  };
}

/**
 * Build the deterministic help index from the versioned source. Pure: the
 * caller loads JSON; this module never touches the filesystem or network.
 */
export function buildHelpIndex(source) {
  if (!isRecord(source) || !Array.isArray(source.articles)) {
    throw new HelpCenterError('help/invalid-source', 'help source must be an object with an articles array');
  }
  const locales = normalizeArray(source.locales);
  if (locales.length === 0) {
    throw new HelpCenterError('help/invalid-source', 'help source must declare locales');
  }
  const defaultLocale = locales.includes(source.defaultLocale) ? source.defaultLocale : locales[0];
  const fallbackLocale = locales.includes(source.fallbackLocale) ? source.fallbackLocale : defaultLocale;
  const requiredLocales = normalizeArray(source.requiredLocales).filter((locale) => locales.includes(locale));
  const inventory = isRecord(source.inventory) ? source.inventory : {};
  const articles = source.articles.filter(isRecord);
  const articleById = new Map();
  const articleBySlug = new Map();
  for (const article of articles) {
    if (typeof article.id === 'string') articleById.set(article.id, article);
    if (typeof article.slug === 'string' && !articleBySlug.has(article.slug)) articleBySlug.set(article.slug, article);
  }
  const codeEntries = new Map();
  const codesByArticle = new Map();
  for (const entry of Array.isArray(source.errorCodes) ? source.errorCodes : []) {
    if (!isRecord(entry) || typeof entry.code !== 'string') continue;
    const key = normalizeText(entry.code);
    if (!codeEntries.has(key)) codeEntries.set(key, entry);
    if (typeof entry.articleId === 'string') {
      if (!codesByArticle.has(entry.articleId)) codesByArticle.set(entry.articleId, []);
      codesByArticle.get(entry.articleId).push(key);
    }
  }
  // Expose the normalized error-code map on the intermediate index the builder
  // uses; this does not mutate the source.
  const index = {
    schema: HELP_SEARCH_SCHEMA,
    sourceSchema: source.schema ?? null,
    sourceVersion: source.version ?? null,
    sourceUpdatedAt: source.updatedAt ?? null,
    sourceStatus: source.sourceStatus ?? null,
    defaultLocale,
    fallbackLocale,
    locales,
    requiredLocales: requiredLocales.length ? requiredLocales : locales,
    statusLabels: isRecord(source.statusLabels) ? source.statusLabels : {},
    categoryLabels: isRecord(source.categories) ? source.categories : {},
    uiText: isRecord(source.uiText) ? source.uiText : {},
    inventory,
    codesByArticle,
    docs: [],
    vocab: {},
    docCounts: {},
    articlesIndex: { byId: articleById, bySlug: articleBySlug, ordered: articles },
  };
  let order = 0;
  for (const article of articles) {
    if (typeof article.id !== 'string') continue;
    for (const locale of locales) {
      const doc = buildDoc(index, article, locale, order);
      if (doc) {
        index.docs.push(doc);
        order += 1;
      }
    }
  }
  for (const locale of locales) {
    const vocab = new Map();
    let count = 0;
    for (const doc of index.docs) {
      if (doc.locale !== locale) continue;
      count += 1;
      for (const term of doc.terms.keys()) vocab.set(term, (vocab.get(term) ?? 0) + 1);
    }
    index.vocab[locale] = vocab;
    index.docCounts[locale] = count;
  }
  index.errorCodes = new Map();
  for (const [key, entry] of codeEntries) {
    index.errorCodes.set(key, {
      code: entry.code,
      articleId: entry.articleId ?? null,
      anchor: entry.anchor ?? null,
      summary: isRecord(entry.summary) ? entry.summary : {},
    });
  }
  index.flags = (Array.isArray(source.flags) ? source.flags : []).filter(isRecord).map((flag) => ({ ...flag }));
  index.stopWords = new Set(normalizeArray(source.search?.stopWords).map((word) => normalizeText(word)).filter(Boolean));
  index.synonyms = (Array.isArray(source.search?.synonyms) ? source.search.synonyms : [])
    .map((group) => normalizeArray(group).map((member) => normalizeText(member)).filter(Boolean))
    .filter((group) => group.length > 1);
  return index;
}

function categoryLabel(index, category, locale) {
  const entry = index.categoryLabels?.[category];
  if (isRecord(entry)) {
    if (typeof entry[locale] === 'string' && entry[locale]) return entry[locale];
    if (typeof entry.en === 'string' && entry.en) return entry.en;
  }
  if (typeof entry === 'string' && entry) return entry;
  return category;
}

function helpCenterLabel(index, locale) {
  const entry = index.uiText?.helpCenter;
  if (isRecord(entry) && typeof entry[locale] === 'string') return entry[locale];
  if (isRecord(entry) && typeof entry.en === 'string') return entry.en;
  return locale === 'ar' ? 'مركز المساعدة' : 'Help Center';
}

function parseQuery(index, rawQuery, locale) {
  const normalized = normalizeText(rawQuery);
  const allTokens = tokenizeText(normalized);
  const stopWords = index.stopWords;
  const baseTokens = [];
  for (const token of allTokens) {
    if (stopWords.has(token)) continue;
    if (!baseTokens.includes(token)) baseTokens.push(token);
  }
  const terms = new Map(); // token -> weight
  const addTerm = (token, weight) => {
    if (!token || stopWords.has(token)) return;
    if (!terms.has(token) || terms.get(token) < weight) terms.set(token, weight);
  };
  for (const token of baseTokens) {
    addTerm(token, 1);
    for (const part of splitParts(token)) {
      if (part !== token && part.length >= 2) addTerm(part, 0.5);
    }
  }
  // Synonym expansion from the versioned source's synonym groups.
  const queryWithSpaces = ` ${normalized} `;
  for (const group of index.synonyms) {
    let relevant = false;
    for (const member of group) {
      if (member.includes(' ')) {
        if (queryWithSpaces.includes(` ${member} `)) relevant = true;
      } else if (baseTokens.includes(member)) {
        relevant = true;
      }
    }
    if (!relevant) continue;
    for (const member of group) {
      for (const token of tokenizeText(member)) {
        if (!stopWords.has(token)) addTerm(token, 0.55);
      }
    }
  }
  const baseSet = new Set(baseTokens);
  return { raw: rawQuery, normalized, queryWithSpaces, baseTokens, baseSet, terms, stopWords };
}

function getMatchMap(index, locale, queryToken, cache) {
  if (cache.has(queryToken)) return cache.get(queryToken);
  const vocab = index.vocab[locale] ?? new Map();
  const map = new Map();
  for (const docTerm of vocab.keys()) {
    const quality = termQuality(queryToken, docTerm);
    if (quality > 0) map.set(docTerm, quality);
  }
  cache.set(queryToken, map);
  return map;
}

function idf(index, locale, term) {
  const count = index.docCounts[locale] ?? 0;
  const df = index.vocab[locale]?.get(term) ?? 0;
  return 1 + Math.log((count + 1) / (df + 0.5));
}

function scoreDoc(index, doc, parsed, matchCache) {
  const locale = doc.locale;
  let score = 0;
  let matchedWeight = 0;
  let totalWeight = 0;
  const fieldHits = Object.create(null);
  for (const field of [...SEARCH_FIELDS, 'title', 'aliases', 'headings']) fieldHits[field] = new Set();
  for (const [queryToken, weight] of parsed.terms) {
    totalWeight += weight;
    const matches = getMatchMap(index, locale, queryToken, matchCache);
    let best = 0;
    const hitFields = new Set();
    for (const [docTerm, quality] of matches) {
      const counts = doc.terms.get(docTerm);
      if (!counts) continue;
      for (const field of Object.keys(counts)) {
        const fieldWeight = HELP_FIELD_WEIGHTS[field] ?? 1;
        const occurrence = 1 + Math.min(1, Math.log2(1 + counts[field]) / 3);
        const value = fieldWeight * occurrence * quality * weight;
        if (value > best) best = value;
        hitFields.add(field);
      }
    }
    if (hitFields.size) {
      matchedWeight += weight;
      for (const field of hitFields) fieldHits[field].add(queryToken);
    }
    score += best * idf(index, locale, queryToken);
  }
  if (score <= 0) return { score: 0, matchedTerms: [] };

  const baseCount = parsed.baseTokens.length || 1;
  const matchedAnywhere = new Set();
  for (const field of SEARCH_FIELDS) for (const token of fieldHits[field]) matchedAnywhere.add(token);
  const baseMatched = parsed.baseTokens.filter((token) => matchedAnywhere.has(token)).length;
  // Coverage uses the matched-term weights (base + expanded) so a partial
  // match still ranks below a full match.
  const coverage = totalWeight > 0 ? matchedWeight / totalWeight : 0;
  score += coverage * coverage * 16;

  // Field-level coverage bonuses: title and aliases matter most.
  for (const [field, bonusAll, bonusRatio] of [
    ['title', 24, 10],
    ['aliases', 18, 7],
    ['headings', 9, 4],
  ]) {
    const hitBase = parsed.baseTokens.filter((token) => fieldHits[field].has(token)).length;
    const ratio = hitBase / baseCount;
    if (hitBase === parsed.baseTokens.length && parsed.baseTokens.length > 0) score += bonusAll;
    else score += bonusRatio * ratio;
  }

  // Adjacent bigrams in title/aliases/headings catch multi-word phrases such as
  // "restore backup" or "full admin".
  for (const field of ['title', 'aliases', 'headings']) {
    const pairs = doc.pairs[field];
    if (!pairs || pairs.size === 0) continue;
    const multiplier = field === 'title' ? 5 : field === 'aliases' ? 3 : 2;
    for (let i = 0; i + 1 < parsed.baseTokens.length; i += 1) {
      if (pairs.has(`${parsed.baseTokens[i]} ${parsed.baseTokens[i + 1]}`)) score += multiplier;
    }
  }

  // Exact identifiers and error codes outrank free-text matches.
  if (parsed.normalized === doc.articleId.toLowerCase() || parsed.normalized === doc.slug.toLowerCase()) score += 260;
  for (const token of parsed.baseTokens) {
    if (doc.codes.has(token)) score += 140;
    if (token === doc.articleId.toLowerCase() || token === doc.slug.toLowerCase()) score += 160;
    if (doc.fields.identifiers.set.has(token) && !doc.codes.has(token)) score += 25;
  }
  if (parsed.normalized && parsed.normalized === doc.titleNorm) score += 60;
  if (parsed.normalized.length >= 4 && doc.aliasesNorm.includes(parsed.normalized)) score += 28;
  if (parsed.normalized.length >= 4 && doc.titleNorm.includes(parsed.normalized)) score += 20;
  // Any hit of every base token is a strong relevance signal.
  if (baseMatched === parsed.baseTokens.length && parsed.baseTokens.length > 0) score += 10;
  return { score, coverage };
}

function simpleTokenMatch(queryToken, candidate) {
  if (!queryToken || !candidate) return 0;
  if (queryToken === candidate) return 1;
  if (queryToken.length >= 3 && candidate.length >= 4 && candidate.startsWith(queryToken)) return 0.8;
  if (queryToken.length >= 4 && candidate.length >= 4 && queryToken.startsWith(candidate)) return 0.7;
  return 0;
}

function scoreSection(section, parsed) {
  let score = 0;
  const headingTokens = tokenizeWithSpans(section.heading);
  const textTokens = tokenizeWithSpans(section.text);
  for (const queryToken of parsed.baseTokens) {
    let headingHit = 0;
    for (const token of headingTokens) {
      const variantHit = Math.max(
        simpleTokenMatch(queryToken, token.norm),
        ...token.parts.map((part) => simpleTokenMatch(queryToken, part)),
      );
      if (variantHit > headingHit) headingHit = variantHit;
    }
    let textHit = 0;
    for (const token of textTokens) {
      const variantHit = Math.max(
        simpleTokenMatch(queryToken, token.norm),
        ...token.parts.map((part) => simpleTokenMatch(queryToken, part)),
      );
      if (variantHit > textHit) textHit = variantHit;
    }
    score += headingHit * 4 + textHit;
  }
  return score;
}

function pickSection(doc, parsed) {
  let best = null;
  let bestScore = -1;
  for (const section of doc.sections) {
    const score = scoreSection(section, parsed);
    if (score > bestScore) {
      best = section;
      bestScore = score;
    }
  }
  return best ?? doc.sections[0];
}

function tokenMatchesParsed(token, parsed) {
  let best = 0;
  for (const queryToken of parsed.baseTokens) {
    for (const candidate of [token.norm, ...token.parts]) {
      const quality = simpleTokenMatch(queryToken, candidate);
      if (quality > best) best = quality;
    }
    if (best >= 1) break;
  }
  return best;
}

function buildSnippet(section, parsed) {
  const text = section.text;
  const tokens = tokenizeWithSpans(text);
  const hits = [];
  for (const token of tokens) {
    const quality = tokenMatchesParsed(token, parsed);
    // Highlight exact and strong-prefix matches; weak reverse-prefix hits are
    // noisy (for an error code that would highlight only its "queue/" part).
    if (quality >= 0.8) hits.push({ ...token, quality });
  }
  hits.sort((a, b) => b.quality - a.quality || a.start - b.start);
  if (hits.length === 0) {
    const limit = 200;
    return {
      text: text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text,
      highlights: [],
    };
  }
  const first = hits[0];
  let start = Math.max(0, first.start - 70);
  let end = Math.min(text.length, first.end + 130);
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space !== -1 && space < first.start) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    if (space > first.end) end = space;
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const snippetText = `${prefix}${text.slice(start, end)}${suffix}`;
  const highlights = [];
  for (const hit of hits) {
    if (hit.end <= start || hit.start >= end) continue;
    const from = Math.max(hit.start, start) - start + prefix.length;
    const to = Math.min(hit.end, end) - start + prefix.length;
    if (to <= from) continue;
    const last = highlights[highlights.length - 1];
    if (last && from <= last.end) last.end = Math.max(last.end, to);
    else highlights.push({ start: from, end: to });
  }
  return { text: snippetText, highlights };
}

function suggestTerms(index, locale, tokens) {
  const vocab = [...(index.vocab[locale]?.keys() ?? [])].sort();
  const suggestions = [];
  for (const token of tokens) {
    if (index.vocab[locale]?.has(token)) continue;
    const candidates = [];
    for (const candidate of vocab) {
      // Suggestions are deliberately more generous than search: this is a
      // recovery hint, not a result.
      const maxDistance = token.length <= 5 ? 2 : 3;
      if (Math.abs(candidate.length - token.length) > maxDistance) continue;
      if (token.length >= 3 && (candidate.startsWith(token) || token.startsWith(candidate))) {
        candidates.push({ term: candidate, distance: 0.5 });
        continue;
      }
      if (token.length < 4) continue;
      const distance = damerauLevenshtein(token, candidate, maxDistance);
      if (distance <= maxDistance) candidates.push({ term: candidate, distance });
    }
    candidates.sort((a, b) => a.distance - b.distance || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
    if (candidates.length) {
      suggestions.push({ term: token, suggestions: candidates.slice(0, 3).map((row) => row.term) });
    }
  }
  return suggestions;
}

function relatedTopics(index, locale, category, limit = 3) {
  const docs = index.docs.filter((doc) => doc.locale === locale && (!category || doc.category === category));
  return docs.slice(0, Math.max(1, Math.min(limit, 5))).map((doc) => ({
    articleId: doc.articleId,
    slug: doc.slug,
    title: doc.title,
    deepLink: `${doc.slug}#${doc.sections[0].id}`,
  }));
}

function emptyResult(index, rawQuery, parsed, requestedLocale, locale, category, limit, fallback, extra = {}) {
  const suggestions = suggestTerms(index, locale, parsed.baseTokens);
  return {
    schema: HELP_SEARCH_SCHEMA,
    query: rawQuery,
    normalizedQuery: parsed.normalized,
    requestedLocale,
    locale,
    filter: { category: category ?? null },
    limit,
    total: 0,
    fallback,
    results: [],
    recovery: {
      suggestions,
      relatedTopics: relatedTopics(index, locale, category, Math.min(limit, 3)),
      ...extra.recovery,
    },
    ...extra.top,
  };
}

/**
 * Search the injected help index. Pure and deterministic: same index + query +
 * options always returns the same ordering and snippets. No external call is
 * ever made; the only corpus is the bundled help source that built the index.
 */
export function searchHelp(index, query, options = {}) {
  if (!isRecord(index) || !Array.isArray(index.docs) || !isRecord(index.vocab)) {
    throw new HelpCenterError('help/invalid-index', 'searchHelp requires an index from buildHelpIndex');
  }
  const rawQuery = asString(query).slice(0, MAX_QUERY_CHARS);
  const requestedLocale = typeof options.locale === 'string' && options.locale ? options.locale : index.defaultLocale;
  const localeFallbackAllowed = options.localeFallback !== false;
  const category = typeof options.category === 'string' && options.category && options.category !== 'all' ? options.category : null;
  const limit = clampInt(options.limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  let locale = requestedLocale;
  let currentFallback = { used: false, requestedLocale, resultLocale: requestedLocale, reason: null };
  if (!index.locales.includes(locale)) {
    locale = index.defaultLocale;
    currentFallback = { used: true, requestedLocale, resultLocale: locale, reason: 'unsupported-locale' };
  }
  const parsed = parseQuery(index, rawQuery, locale);
  if (parsed.terms.size === 0) {
    return emptyResult(index, rawQuery, parsed, requestedLocale, locale, category, limit, currentFallback, {
      recovery: { suggestions: [], relatedTopics: relatedTopics(index, locale, category, Math.min(limit, 3)) },
    });
  }
  const runLocale = (searchLocale) => {
    const docs = index.docs.filter((doc) => doc.locale === searchLocale && (!category || doc.category === category));
    if (docs.length === 0) return { results: [], total: 0 };
    const matchCache = new Map();
    const scored = [];
    for (const doc of docs) {
      const scoredDoc = scoreDoc(index, doc, parsed, matchCache);
      if (scoredDoc.score > 0) scored.push({ doc, score: scoredDoc.score });
    }
    scored.sort((a, b) => b.score - a.score || a.doc.order - b.doc.order);
    return { scored, total: scored.length };
  };
  let { scored, total } = runLocale(locale);
  if (total === 0 && localeFallbackAllowed) {
    const alternate = index.fallbackLocale !== locale ? index.fallbackLocale : index.locales.find((candidate) => candidate !== locale);
    if (alternate && index.locales.includes(alternate)) {
      const fallbackRun = runLocale(alternate);
      if (fallbackRun.total > 0) {
        scored = fallbackRun.scored;
        total = fallbackRun.total;
        const reason = currentFallback.reason === 'unsupported-locale' ? 'unsupported-locale' : 'no-results';
        currentFallback = { used: true, requestedLocale, resultLocale: alternate, reason };
        locale = alternate;
      }
    }
  }
  if (total === 0) {
    return emptyResult(index, rawQuery, parsed, requestedLocale, locale, category, limit, currentFallback);
  }
  const results = scored.slice(0, limit).map(({ doc, score }, i) => {
    const section = pickSection(doc, parsed);
    const snippet = buildSnippet(section, parsed);
    const label = categoryLabel(index, doc.category, locale);
    const helpLabel = helpCenterLabel(index, locale);
    const deepLink = `${doc.slug}#${section.id}`;
    return {
      rank: i + 1,
      articleId: doc.articleId,
      slug: doc.slug,
      locale: doc.locale,
      category: doc.category,
      categoryLabel: label,
      title: doc.title,
      criticalSafety: doc.criticalSafety,
      labels: [...doc.labels],
      section: { id: section.id, heading: section.heading },
      deepLink,
      breadcrumbs: [
        { id: 'help', label: helpLabel },
        { id: doc.category, label },
        { id: doc.slug, label: doc.title },
        { id: deepLink, label: section.heading, deepLink },
      ],
      snippet,
      score: round(score, 4),
    };
  });
  return {
    schema: HELP_SEARCH_SCHEMA,
    query: rawQuery,
    normalizedQuery: parsed.normalized,
    requestedLocale,
    locale,
    filter: { category: category ?? null },
    limit,
    total,
    fallback: currentFallback,
    results,
    recovery: { suggestions: [], relatedTopics: [] },
  };
}

function resolveArticleRecord(index, ref) {
  const raw = asString(ref).trim();
  if (!raw) return null;
  const [beforeHash] = raw.split('#');
  const key = beforeHash;
  if (index.articlesIndex.byId.has(key)) return index.articlesIndex.byId.get(key);
  if (index.articlesIndex.bySlug.has(key)) return index.articlesIndex.bySlug.get(key);
  const lower = key.toLowerCase();
  for (const article of index.articlesIndex.ordered) {
    if (typeof article.id === 'string' && article.id.toLowerCase() === lower) return article;
    if (typeof article.slug === 'string' && article.slug.toLowerCase() === lower) return article;
  }
  return null;
}

/**
 * Resolve one article in the requested locale. If that locale's translation is
 * missing, fall back explicitly: `translationFallback.used` is true and names
 * both locales. Never silently substitutes.
 */
export function getHelpArticle(index, ref, locale, _options = {}) {
  if (!isRecord(index) || !isRecord(index.articlesIndex)) {
    throw new HelpCenterError('help/invalid-index', 'getHelpArticle requires an index from buildHelpIndex');
  }
  const article = resolveArticleRecord(index, ref);
  if (!article) return null;
  const requestedLocale = typeof locale === 'string' && locale ? locale : index.defaultLocale;
  let resolvedLocale = requestedLocale;
  let fallback = { used: false, requestedLocale, resultLocale: requestedLocale, reason: null };
  if (!index.locales.includes(requestedLocale)) {
    resolvedLocale = index.locales.includes(index.fallbackLocale) ? index.fallbackLocale : index.defaultLocale;
    fallback = { used: true, requestedLocale, resultLocale: resolvedLocale, reason: 'unsupported-locale' };
  }
  let content = localizedContent(article, resolvedLocale);
  if (!content) {
    const candidates = [index.fallbackLocale, index.defaultLocale, ...index.locales]
      .filter((candidate) => candidate && candidate !== resolvedLocale);
    let chosen = null;
    for (const candidate of candidates) {
      if (localizedContent(article, candidate)) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) return null;
    fallback = { used: true, requestedLocale, resultLocale: chosen, reason: 'missing-translation' };
    resolvedLocale = chosen;
    content = localizedContent(article, chosen);
  }
  const body = content.body.map((section, i) => ({
    id: asString(section.id) || `section-${i + 1}`,
    heading: asString(section.heading),
    text: asString(section.text),
  }));
  const aliases = Array.isArray(article.aliases?.[resolvedLocale])
    ? [...article.aliases[resolvedLocale]]
    : Array.isArray(article.aliases)
      ? [...article.aliases]
      : [];
  return {
    articleId: article.id,
    slug: article.slug ?? article.id,
    requestedLocale,
    locale: resolvedLocale,
    translationFallback: fallback,
    category: article.category ?? 'uncategorized',
    categoryLabel: categoryLabel(index, article.category ?? 'uncategorized', resolvedLocale),
    criticalSafety: article.criticalSafety === true,
    labels: [...normalizeArray(article.labels)],
    version: article.version ?? null,
    updatedAt: article.updatedAt ?? null,
    sourceStatus: article.sourceStatus ?? null,
    title: asString(content.title),
    headings: Array.isArray(content.headings) ? content.headings.map(asString) : body.map((section) => section.heading),
    body,
    anchors: body.map((section) => section.id),
    aliases,
    errorCodes: [...normalizeArray(article.errorCodes)],
    screens: [...normalizeArray(article.screens)],
    actions: [...normalizeArray(article.actions)],
    deepLink: `${article.slug ?? article.id}#${body[0]?.id ?? ''}`,
  };
}

/**
 * Stable locale-independent deep link: `<slug>#<anchor>`, or `<slug>` when no
 * anchor is requested. Returns null for an unknown article or anchor.
 */
export function buildHelpDeepLink(index, ref, anchor) {
  if (!isRecord(index) || !isRecord(index.articlesIndex)) {
    throw new HelpCenterError('help/invalid-index', 'buildHelpDeepLink requires an index from buildHelpIndex');
  }
  const article = resolveArticleRecord(index, ref);
  if (!article) return null;
  const slug = article.slug ?? article.id;
  if (anchor === undefined || anchor === null || anchor === '') return slug;
  const content = localizedContent(article, index.locales.find((locale) => localizedContent(article, locale)) ?? '');
  if (!content) return null;
  const ids = new Set(content.body.map((section) => asString(section.id)));
  if (!ids.has(anchor)) return null;
  return `${slug}#${anchor}`;
}

/** Resolve `<slug>#<anchor>` back to an article/section. Null if invalid. */
export function resolveHelpDeepLink(index, link, locale = undefined) {
  if (!isRecord(index) || !isRecord(index.articlesIndex)) {
    throw new HelpCenterError('help/invalid-index', 'resolveHelpDeepLink requires an index from buildHelpIndex');
  }
  const raw = asString(link).trim();
  if (!raw) return null;
  const hashIndex = raw.indexOf('#');
  const slugPart = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
  const anchor = hashIndex === -1 ? null : raw.slice(hashIndex + 1);
  const article = resolveArticleRecord(index, slugPart);
  if (!article) return null;
  if (anchor !== null) {
    const anyContent = index.locales.map((code) => localizedContent(article, code)).find(Boolean);
    if (!anyContent) return null;
    if (!new Set(anyContent.body.map((section) => asString(section.id))).has(anchor)) return null;
  }
  const resolved = getHelpArticle(index, article.id, locale);
  if (!resolved) return null;
  const section = anchor ? resolved.body.find((entry) => entry.id === anchor) : null;
  return {
    articleId: resolved.articleId,
    slug: resolved.slug,
    anchor: anchor ?? null,
    section: anchor ? { id: anchor, heading: section?.heading ?? null } : null,
    locale: resolved.locale,
    translationFallback: resolved.translationFallback,
    title: resolved.title,
    deepLink: anchor ? `${resolved.slug}#${anchor}` : resolved.slug,
  };
}

/** Map an error code to the article section that explains recovery. */
export function helpForError(index, code, locale = undefined) {
  if (!isRecord(index) || !(index.errorCodes instanceof Map)) {
    throw new HelpCenterError('help/invalid-index', 'helpForError requires an index from buildHelpIndex');
  }
  const key = normalizeText(code);
  if (!key) return null;
  const entry = index.errorCodes.get(key);
  if (!entry || !entry.articleId) return null;
  const requestedLocale = locale ?? index.defaultLocale;
  let article = null;
  try {
    article = getHelpArticle(index, entry.articleId, requestedLocale);
  } catch {
    return null;
  }
  if (!article) return null;
  const anchor = entry.anchor && article.anchors.includes(entry.anchor) ? entry.anchor : article.anchors[0];
  const section = article.body.find((s) => s.id === anchor) ?? article.body[0];
  const summary = isRecord(entry.summary)
    ? (entry.summary[article.locale] ?? entry.summary.en ?? null)
    : null;
  return {
    code: entry.code,
    articleId: article.articleId,
    slug: article.slug,
    anchor: anchor ?? null,
    section: section ? { id: section.id, heading: section.heading } : null,
    deepLink: `${article.slug}#${anchor ?? ''}`,
    locale: article.locale,
    translationFallback: article.translationFallback,
    title: article.title,
    summary,
  };
}

// ---------------------------------------------------------------------------
// H08 — coverage gate. Pure: reads only the injected manifest/source.
// ---------------------------------------------------------------------------

function isoDateMs(value) {
  if (typeof value !== 'string' || !value) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Check the versioned help source against its injected screen/action inventory
 * and policy. CI-friendly: deterministic failures with stable codes, counts and
 * a single `ok` boolean. Callers should pass `now` (ISO date/time) in CI so
 * staleness is evaluated against the current clock; without `now` the source's
 * `evaluatedAt`/`updatedAt` is used, keeping the result deterministic.
 */
export function checkHelpCoverage(source, options = {}) {
  const failures = [];
  const push = (failure) => failures.push(failure);
  if (!isRecord(source) || !Array.isArray(source.articles)) {
    return {
      schema: HELP_COVERAGE_SCHEMA,
      ok: false,
      failures: [{ code: 'invalid-source', message: 'help source must be an object with an articles array' }],
      summary: { failures: 1, byCode: { 'invalid-source': 1 } },
    };
  }
  const locales = normalizeArray(source.locales);
  const requiredLocales = normalizeArray(source.requiredLocales).length ? normalizeArray(source.requiredLocales) : locales;
  const allowedLabels = new Set(
    isRecord(source.statusLabels) && Object.keys(source.statusLabels).length
      ? Object.keys(source.statusLabels)
      : HELP_STATUS_LABELS,
  );
  const policy = isRecord(source.policy) ? source.policy : {};
  const nowValue = options.now ?? source.evaluatedAt ?? source.updatedAt ?? null;
  const nowMs = isoDateMs(nowValue);
  const staleAfterDays = Number.isFinite(Number(policy.staleCriticalAfterDays))
    ? Number(policy.staleCriticalAfterDays)
    : 120;
  const behaviorBaseline = typeof policy.behaviorBaseline === 'string' ? policy.behaviorBaseline : null;
  const articles = source.articles.filter(isRecord);
  const inventory = isRecord(source.inventory) ? source.inventory : {};
  const screens = (Array.isArray(inventory.screens) ? inventory.screens : []).filter(isRecord);
  const actions = (Array.isArray(inventory.actions) ? inventory.actions : []).filter(isRecord);
  const screenIds = new Set(screens.map((row) => row.id));
  const actionIds = new Set(actions.map((row) => row.id));

  // Duplicate article ids/slugs.
  const seenIds = new Set();
  const seenSlugs = new Set();
  for (const article of articles) {
    if (typeof article.id !== 'string' || !article.id) {
      push({ code: 'invalid-article', message: 'article is missing an id' });
      continue;
    }
    if (seenIds.has(article.id)) push({ code: 'duplicate-article-id', articleId: article.id, message: `duplicate article id ${article.id}` });
    seenIds.add(article.id);
    const slug = typeof article.slug === 'string' ? article.slug : article.id;
    if (seenSlugs.has(slug)) push({ code: 'duplicate-slug', articleId: article.id, slug, message: `duplicate article slug ${slug}` });
    seenSlugs.add(slug);
    if (!new RegExp('^[a-z0-9][a-z0-9-]*$').test(slug)) {
      push({ code: 'invalid-slug', articleId: article.id, slug, message: 'article slug must be lowercase ascii kebab-case' });
    }

    // Status labels: every article must declare at least one known label.
    const labels = normalizeArray(article.labels);
    if (labels.length === 0) {
      push({ code: 'missing-status-label', articleId: article.id, message: 'article declares no availability label' });
    }
    for (const label of labels) {
      if (!allowedLabels.has(label)) {
        push({ code: 'invalid-status-label', articleId: article.id, label, message: `unknown availability label ${label}` });
      }
    }

    // Anchors: the article-level anchor list must match every locale body order.
    const anchors = normalizeArray(article.anchors);
    if (anchors.length === 0) {
      push({ code: 'broken-anchor', articleId: article.id, kind: 'missing-anchors', message: 'article declares no anchors' });
    }
    if (new Set(anchors).size !== anchors.length) {
      push({ code: 'broken-anchor', articleId: article.id, kind: 'duplicate-anchor', message: 'article anchors are not unique' });
    }
    for (const anchor of anchors) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(anchor)) {
        push({ code: 'broken-anchor', articleId: article.id, anchor, kind: 'invalid-anchor', message: 'anchor must be lowercase ascii kebab-case' });
      }
    }
    for (const locale of requiredLocales) {
      const content = localizedContent(article, locale);
      if (!content) {
        push({
          code: 'missing-required-locale',
          articleId: article.id,
          locale,
          message: `article ${article.id} has no usable ${locale} translation`,
        });
        continue;
      }
      const bodyIds = content.body.map((section) => asString(section.id));
      const expected = anchors;
      const sameLength = bodyIds.length === expected.length;
      const sameOrder = sameLength && bodyIds.every((id, i) => id === expected[i]);
      if (!sameOrder) {
        push({
          code: 'broken-anchor',
          articleId: article.id,
          locale,
          kind: 'anchor-mismatch',
          message: 'localized section ids do not match article.anchors in order',
          expected,
          actual: bodyIds,
        });
      }
      const headingCount = Array.isArray(content.headings) ? content.headings.length : null;
      if (headingCount !== null && headingCount !== expected.length) {
        push({
          code: 'broken-anchor',
          articleId: article.id,
          locale,
          kind: 'heading-count-mismatch',
          message: 'localized headings array does not match the section count',
        });
      }
    }

    // Stale critical instructions: criticalSafety articles need a verification
    // date, a matching behavior baseline and an age under the policy limit.
    if (article.criticalSafety === true) {
      const verifiedAtMs = isoDateMs(article.verifiedAt);
      if (!Number.isFinite(verifiedAtMs)) {
        push({
          code: 'missing-critical-verification',
          articleId: article.id,
          message: 'criticalSafety article has no verifiedAt date; an unreviewed critical instruction fails the gate',
        });
      } else if (Number.isFinite(nowMs)) {
        const ageDays = Math.floor((nowMs - verifiedAtMs) / 86_400_000);
        if (ageDays > staleAfterDays) {
          push({
            code: 'stale-critical-instruction',
            articleId: article.id,
            reason: 'age',
            verifiedAt: article.verifiedAt,
            ageDays,
            staleAfterDays,
            message: `critical instruction was last verified ${ageDays} days ago (limit ${staleAfterDays})`,
          });
        }
      }
      if (Number.isFinite(verifiedAtMs) && behaviorBaseline && article.verifiedBaseline !== behaviorBaseline) {
        push({
          code: 'stale-critical-instruction',
          articleId: article.id,
          reason: 'behavior-baseline',
          verifiedBaseline: article.verifiedBaseline ?? null,
          behaviorBaseline,
          message: 'critical instruction was not verified against the current behavior baseline',
        });
      }
    }

    // Article references into the inventory must exist.
    for (const screenId of normalizeArray(article.screens)) {
      if (!screenIds.has(screenId)) {
        push({ code: 'unknown-inventory-item', articleId: article.id, kind: 'screen', screenId, message: `article references unknown screen ${screenId}` });
      }
    }
    for (const actionId of normalizeArray(article.actions)) {
      if (!actionIds.has(actionId)) {
        push({ code: 'unknown-inventory-item', articleId: article.id, kind: 'action', actionId, message: `article references unknown action ${actionId}` });
      }
    }
  }

  for (const locale of requiredLocales) {
    if (!locales.includes(locale)) {
      push({ code: 'missing-required-locale', locale, message: `required locale ${locale} is not in source.locales` });
    }
  }

  // Inventory references: actions belong to a known screen; availability labels
  // must be valid; every screen/action must be mapped by at least one article.
  const screenSeen = new Set();
  for (const screen of screens) {
    if (typeof screen.id !== 'string' || !screen.id) {
      push({ code: 'invalid-inventory-item', kind: 'screen', message: 'screen is missing an id' });
      continue;
    }
    if (screenSeen.has(screen.id)) push({ code: 'duplicate-inventory-item', kind: 'screen', id: screen.id, message: `duplicate screen ${screen.id}` });
    screenSeen.add(screen.id);
    if (screen.availability && !allowedLabels.has(screen.availability)) {
      push({ code: 'invalid-status-label', kind: 'screen', id: screen.id, label: screen.availability, message: `unknown availability label ${screen.availability}` });
    }
    const mappedScreens = articles.filter((article) => normalizeArray(article.screens).includes(screen.id));
    if (mappedScreens.length === 0) {
      push({ code: 'missing-help-mapping', kind: 'screen', id: screen.id, labels: screen.labels ?? null, message: `screen ${screen.id} has no help article` });
    }
  }
  const actionSeen = new Set();
  for (const action of actions) {
    if (typeof action.id !== 'string' || !action.id) {
      push({ code: 'invalid-inventory-item', kind: 'action', message: 'action is missing an id' });
      continue;
    }
    if (actionSeen.has(action.id)) push({ code: 'duplicate-inventory-item', kind: 'action', id: action.id, message: `duplicate action ${action.id}` });
    actionSeen.add(action.id);
    if (action.screenId && !screenIds.has(action.screenId)) {
      push({ code: 'unknown-screen', kind: 'action', id: action.id, screenId: action.screenId, message: `action ${action.id} references unknown screen ${action.screenId}` });
    }
    if (action.availability && !allowedLabels.has(action.availability)) {
      push({ code: 'invalid-status-label', kind: 'action', id: action.id, label: action.availability, message: `unknown availability label ${action.availability}` });
    }
    const mappedActions = articles.filter((article) => normalizeArray(article.actions).includes(action.id));
    if (mappedActions.length === 0) {
      push({ code: 'missing-help-mapping', kind: 'action', id: action.id, screenId: action.screenId ?? null, labels: action.labels ?? null, message: `action ${action.id} has no help article` });
    }
  }

  // Error-code references: code -> article -> existing anchor.
  const articleById = new Map(articles.filter((a) => typeof a.id === 'string').map((a) => [a.id, a]));
  for (const entry of Array.isArray(source.errorCodes) ? source.errorCodes : []) {
    if (!isRecord(entry) || typeof entry.code !== 'string') continue;
    const article = articleById.get(entry.articleId);
    if (!article) {
      push({ code: 'missing-article', kind: 'error-code', errorCode: entry.code, articleId: entry.articleId ?? null, message: `error code ${entry.code} points to an unknown article` });
      continue;
    }
    if (entry.anchor && !normalizeArray(article.anchors).includes(entry.anchor)) {
      push({ code: 'broken-anchor', kind: 'error-code', errorCode: entry.code, articleId: entry.articleId, anchor: entry.anchor, message: `error code ${entry.code} points to unknown anchor ${entry.anchor}` });
    }
  }
  // Flag references.
  for (const flag of Array.isArray(source.flags) ? source.flags : []) {
    if (!isRecord(flag)) continue;
    if (flag.articleId) {
      const article = articleById.get(flag.articleId);
      if (!article) {
        push({ code: 'missing-article', kind: 'flag', flagId: flag.id ?? null, articleId: flag.articleId, message: `flag ${flag.id} points to an unknown article` });
      } else if (flag.anchor && !normalizeArray(article.anchors).includes(flag.anchor)) {
        push({ code: 'broken-anchor', kind: 'flag', flagId: flag.id ?? null, articleId: flag.articleId, anchor: flag.anchor, message: `flag ${flag.id} points to unknown anchor ${flag.anchor}` });
      }
    }
    if (flag.status && !allowedLabels.has(flag.status)) {
      push({ code: 'invalid-status-label', kind: 'flag', id: flag.id ?? null, label: flag.status, message: `unknown flag status label ${flag.status}` });
    }
  }

  const byCode = {};
  for (const failure of failures) byCode[failure.code] = (byCode[failure.code] ?? 0) + 1;
  const mappedScreens = screens.filter((screen) => articles.some((article) => normalizeArray(article.screens).includes(screen.id)));
  const mappedActions = actions.filter((action) => articles.some((article) => normalizeArray(article.actions).includes(action.id)));
  const criticalArticles = articles.filter((article) => article.criticalSafety === true);
  const fullyLocalized = articles.filter((article) => requiredLocales.every((locale) => localizedContent(article, locale)));
  return {
    schema: HELP_COVERAGE_SCHEMA,
    ok: failures.length === 0,
    asOf: nowValue ?? null,
    sourceVersion: source.version ?? null,
    behaviorBaseline,
    requiredLocales,
    summary: {
      articles: { total: articles.length, critical: criticalArticles.length, fullyLocalized: fullyLocalized.length },
      screens: { total: screens.length, mapped: mappedScreens.length, missing: screens.length - mappedScreens.length },
      actions: { total: actions.length, mapped: mappedActions.length, missing: actions.length - mappedActions.length },
      errorCodes: { total: Array.isArray(source.errorCodes) ? source.errorCodes.length : 0 },
      flags: { total: Array.isArray(source.flags) ? source.flags.length : 0 },
      failures: failures.length,
      byCode,
    },
    failures,
  };
}

// ---------------------------------------------------------------------------
// H07 — provisional fixture benchmark (never self-certified as reviewed).
// ---------------------------------------------------------------------------

function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil(p * sortedValues.length) - 1));
  return sortedValues[index];
}

/**
 * Run a fixture query set against an index and report top-1/top-3/rank misses
 * plus in-process warm latency percentiles. `reviewed` stays false unless a
 * named independent reviewer is supplied; a fixture benchmark is provisional.
 */
export function benchmarkHelp(index, queries, options = {}) {
  if (!Array.isArray(queries)) throw new HelpCenterError('help/invalid-benchmark', 'queries must be an array');
  const limit = clampInt(options.limit, 1, MAX_LIMIT, 10);
  const iterations = clampInt(options.iterations, 1, 100, 3);
  const rows = [];
  const latencies = [];
  const time = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());
  // Warm-up (not measured): same queries, same index.
  for (const item of queries) {
    if (!isRecord(item) || typeof item.query !== 'string') continue;
    searchHelp(index, item.query, { locale: item.locale ?? index.defaultLocale, limit });
  }
  for (const item of queries) {
    if (!isRecord(item) || typeof item.query !== 'string') continue;
    const locale = item.locale ?? index.defaultLocale;
    const expected = Array.isArray(item.expected) ? item.expected.filter((id) => typeof id === 'string') : [];
    const result = searchHelp(index, item.query, { locale, limit });
    const ranked = result.results.map((row) => row.articleId);
    const top1Hit = ranked.length > 0 && expected.length > 0 ? expected.includes(ranked[0]) : false;
    const top3Hit = expected.some((id) => ranked.slice(0, 3).includes(id));
    const rank = expected.length ? Math.min(...expected.map((id) => { const i = ranked.indexOf(id); return i === -1 ? Infinity : i + 1; })) : null;
    const row = {
      id: item.id ?? null,
      locale,
      query: item.query,
      expected,
      critical: item.critical === true,
      top1Hit,
      top3Hit,
      rank: Number.isFinite(rank) ? rank : null,
      top: ranked.slice(0, Math.min(limit, 5)),
    };
    rows.push(row);
    if (options.measureLatency !== false) {
      for (let i = 0; i < iterations; i += 1) {
        const started = time();
        searchHelp(index, item.query, { locale, limit });
        latencies.push(time() - started);
      }
    }
  }
  const byLocale = {};
  for (const row of rows) {
    const bucket = byLocale[row.locale] ?? (byLocale[row.locale] = { total: 0, top1Hit: 0, top3Hit: 0, top1Rate: 0, top3Rate: 0, criticalTotal: 0, criticalTop1Hit: 0 });
    bucket.total += 1;
    if (row.top1Hit) bucket.top1Hit += 1;
    if (row.top3Hit) bucket.top3Hit += 1;
    if (row.critical) {
      bucket.criticalTotal += 1;
      if (row.top1Hit) bucket.criticalTop1Hit += 1;
    }
    bucket.top1Rate = round(bucket.top1Hit / bucket.total, 4);
    bucket.top3Rate = round(bucket.top3Hit / bucket.total, 4);
  }
  const criticalRows = rows.filter((row) => row.critical);
  const sortedLatencies = [...latencies].sort((a, b) => a - b);
  const totalTop1 = rows.filter((row) => row.top1Hit).length;
  const totalTop3 = rows.filter((row) => row.top3Hit).length;
  const reviewer = typeof options.reviewer === 'string' && options.reviewer.trim() ? options.reviewer.trim() : null;
  return {
    schema: HELP_BENCHMARK_SCHEMA,
    provisional: true,
    reviewed: reviewer !== null && options.reviewed === true,
    reviewer,
    total: rows.length,
    top1Hit: totalTop1,
    top3Hit: totalTop3,
    top1Rate: rows.length ? round(totalTop1 / rows.length, 4) : 0,
    top3Rate: rows.length ? round(totalTop3 / rows.length, 4) : 0,
    critical: {
      total: criticalRows.length,
      top1Hit: criticalRows.filter((row) => row.top1Hit).length,
      allTop1Hit: criticalRows.every((row) => row.top1Hit),
    },
    byLocale,
    misses: rows.filter((row) => !row.top1Hit || !row.top3Hit),
    rows,
    reviewedAt: null,
    latency: options.measureLatency === false
      ? null
      : {
          samples: sortedLatencies.length,
          iterations,
          minMs: round(sortedLatencies[0] ?? 0, 4),
          p50Ms: round(percentile(sortedLatencies, 0.5), 4),
          p95Ms: round(percentile(sortedLatencies, 0.95), 4),
          maxMs: round(sortedLatencies[sortedLatencies.length - 1] ?? 0, 4),
          scope: 'in-process warm searchHelp only; not a packaged/offline-target claim',
        },
  };
}
