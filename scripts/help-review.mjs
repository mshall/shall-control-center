#!/usr/bin/env node
// Help review-prep CLI — a human review workflow that is deliberately separate
// from docs/help/shall-help.v1.json.
//
// The Help source stays `reviewed:false` and criticalSafety articles keep
// verifiedAt/verifiedBaseline null until a genuine, named human review is
// recorded by the owner/process. This CLI only persists reviewer decisions and
// comments in a review store (default docs/help/review/help-review-state.v1.json).
// It never edits the Help source and cannot make the coverage gate green.
//
// A decision requires BOTH:
//   --reviewer "<name>"       an explicit, non-placeholder human reviewer name
//   --human-attestation       an explicit flag that only a human may pass
// Missing either one is a usage error (exit code 2); nothing is written.
//
// A decision is bound to a SHA-256 digest of the current article. If the
// article later changes, the decision is reported as `stale` and stops
// counting as approved until a human decides again on the new content.
//
// Usage:
//   node scripts/help-review.mjs init
//   node scripts/help-review.mjs queue [--all] [--json]
//   node scripts/help-review.mjs show <articleId> [--locale both|en|ar] [--json]
//   node scripts/help-review.mjs comment <articleId> --reviewer "<name>" --text "..."
//   node scripts/help-review.mjs decide <articleId> --decision approve|reject|request-changes \
//        --reviewer "<name>" --human-attestation [--note "..."] [--at ISO]
//   node scripts/help-review.mjs progress [--json] [--out <path>] [--format json|md]
//   node scripts/help-review.mjs export [--out <path>] [--format json|md]
//   node scripts/help-review.mjs --help
//
// Exit codes: 0 ok · 2 usage / guard refusal (nothing written) · 1 data error.
// Local only: no network, no credentials, no timers, no source mutation.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { helpSourceHash } from '../packages/shall-product/src/helpBundle.js';

export const REVIEW_STATE_SCHEMA = 'shall.help.review-state.v1';
export const REVIEW_STATE_VERSION = 1;
export const REVIEW_PROGRESS_SCHEMA = 'shall.help.review-progress.v1';
export const REVIEW_PREP_SCHEMA = 'shall.help.review-prep.v1';
export const REVIEW_DECISIONS = Object.freeze(['approve', 'reject', 'request-changes']);
export const REVIEW_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'changes_requested', 'stale']);

export const DEFAULT_STORE_PATH = 'docs/help/review/help-review-state.v1.json';
export const DEFAULT_PREP_PATH = 'docs/help/review/help-review-prep.v1.json';
export const DEFAULT_SOURCE_PATH = 'docs/help/shall-help.v1.json';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '..');

// Placeholder identities are refused so an automated run cannot look like a
// named human by typing "AI", "bot", "system", etc. This is a guard, not
// authentication: the --human-attestation flag is a process control supplied by
// the named human and is never set from the environment.
const PLACEHOLDER_REVIEWER_NAMES = new Set([
  'ai', 'bot', 'agent', 'assistant', 'automated', 'automation', 'system', 'test', 'testing',
  'unknown', 'anonymous', 'none', 'null', 'n/a', 'na', 'placeholder', 'claude', 'codex', 'gpt', 'llm',
]);

export class HelpReviewError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HelpReviewError';
    this.code = code;
    this.details = details;
  }
}

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

function clone(value) { return JSON.parse(JSON.stringify(value)); }

// A written store always contains the canonical UTC form produced by
// new Date(...).toISOString(): millisecond precision, trailing Z. Validation is
// deliberately stricter than Date.parse (which also accepts "Dec 26, 2026" and
// other non-ISO strings that never appear in a store written by this module).
const STRICT_ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// CLI --at input may also be ISO 8601 with an offset or no milliseconds; it is
// normalized to the strict UTC form above before it is stored.
const ISO_TIMESTAMP_INPUT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

export function isStrictReviewTimestamp(value) {
  return typeof value === 'string'
    && value.length <= 64
    && STRICT_ISO_UTC.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function defaultStorePath() { return resolve(REPO_ROOT, DEFAULT_STORE_PATH); }
function defaultSourcePath() { return resolve(REPO_ROOT, DEFAULT_SOURCE_PATH); }
function defaultPrepPath() { return resolve(REPO_ROOT, DEFAULT_PREP_PATH); }

function resolveMaybeRepoSide(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  return isAbsolute(input) ? resolve(input) : resolve(process.cwd(), input);
}

function readJsonFile(path, code) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new HelpReviewError(code, `cannot read ${path} (${error?.code ?? error?.message ?? 'read error'})`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new HelpReviewError(code, `${path} is not valid JSON`);
  }
}

function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function writeTextAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Load the versioned Help source and its file + semantic digests. Read-only. */
export function loadHelpSource(sourcePath) {
  const path = resolveMaybeRepoSide(sourcePath) ?? defaultSourcePath();
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    throw new HelpReviewError('HELP_SOURCE_UNREADABLE', `cannot read Help source ${path} (${error?.code ?? 'read error'})`);
  }
  let source;
  try {
    source = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new HelpReviewError('HELP_SOURCE_INVALID_JSON', `Help source ${path} is not valid JSON`);
  }
  if (!source || source.schema !== 'shall.help.source.v1' || !Array.isArray(source.articles)) {
    throw new HelpReviewError('HELP_SOURCE_INVALID', `Help source ${path} is not a shall.help.source.v1 document with articles`);
  }
  let semanticHash = null;
  try { semanticHash = helpSourceHash(source); } catch { semanticHash = null; }
  return { path, source, sha256: sha256Hex(bytes), semanticHash };
}

/** Content-change detector for one article: any change to the article requires a fresh decision. */
export function articleDigest(article) {
  return sha256Hex(JSON.stringify(article));
}

export function articleById(source, articleId) {
  const article = source.articles.find((entry) => entry && entry.id === articleId) ?? null;
  return article;
}

function requireArticle(source, articleId) {
  const article = articleById(source, String(articleId ?? ''));
  if (!article) throw new HelpReviewError('ARTICLE_NOT_FOUND', `no Help article with id "${String(articleId ?? '')}"`);
  return article;
}

export function articleTitle(article, locale = 'en') {
  const localized = article?.locales?.[locale];
  if (localized && typeof localized.title === 'string' && localized.title) return localized.title;
  return article?.id ?? '';
}

function requireReviewer(reviewer) {
  const name = typeof reviewer === 'string' ? reviewer.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new HelpReviewError('REVIEWER_REQUIRED', 'an explicit --reviewer "<human name>" is required; nothing was written');
  if (name.length < 2 || name.length > 120) throw new HelpReviewError('REVIEWER_INVALID', '--reviewer must be 2–120 characters');
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new HelpReviewError('REVIEWER_INVALID', '--reviewer must not contain control characters');
  if (PLACEHOLDER_REVIEWER_NAMES.has(name.toLowerCase())) {
    throw new HelpReviewError('REVIEWER_NOT_HUMAN', `--reviewer "${name}" is a placeholder, not a named human reviewer; nothing was written`);
  }
  return name;
}

export function normalizeAt(at) {
  if (at === undefined || at === null || at === '') return new Date().toISOString();
  const value = String(at);
  if (!ISO_TIMESTAMP_INPUT.test(value)) {
    throw new HelpReviewError('INVALID_TIMESTAMP', '--at must be an ISO 8601 date/time (e.g. 2026-12-25T10:00:00Z)');
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new HelpReviewError('INVALID_TIMESTAMP', '--at must be a valid ISO date/time');
  return new Date(ms).toISOString();
}

export function createInitialStore(sourceInfo, options = {}) {
  const source = sourceInfo.source;
  const createdAt = normalizeAt(options.createdAt);
  const criticalIds = source.articles.filter((article) => article.criticalSafety === true).map((article) => article.id);
  const suppliedOrder = Array.isArray(options.suggestedOrder) ? options.suggestedOrder.filter((id) => criticalIds.includes(id)) : [];
  const suggestedOrder = [...new Set(suppliedOrder), ...criticalIds.filter((id) => !suppliedOrder.includes(id))];
  const articles = {};
  for (const article of source.articles) {
    articles[article.id] = {
      criticalSafety: article.criticalSafety === true,
      articleDigestAtInit: articleDigest(article),
      decision: null,
      comments: [],
    };
  }
  return {
    schema: REVIEW_STATE_SCHEMA,
    version: 1,
    createdAt,
    updatedAt: createdAt,
    helpSource: {
      path: DEFAULT_SOURCE_PATH,
      schema: source.schema,
      version: source.version,
      sha256: sourceInfo.sha256,
      semanticHash: sourceInfo.semanticHash,
      articleCount: source.articles.length,
      criticalCount: criticalIds.length,
    },
    policy: {
      humanAttestationRequired: true,
      decisionRequiresHumanFlag: true,
      doesNotMutateHelpSource: true,
      staleDecisionRule: 'A decision counts only while decision.articleDigest matches the current Help source article digest.',
      note: 'This store is human review evidence input, not a release gate. It never sets reviewed:true, verifiedAt or verifiedBaseline.',
    },
    reviewerOrder: suggestedOrder,
    articles,
    events: [],
    counters: { nextCommentId: 1, nextEventSeq: 1 },
  };
}

// ---------------------------------------------------------------------------
// Review-store validation, shared by the CLI loader, the owner-only API and
// the promotion CLI. Without `sourceInfo` these checks prove that the store is
// a well-formed, self-consistent append-only evidence log. With `sourceInfo`
// they additionally prove that the store declares the CURRENT Help source
// snapshot (exact article set, digests, counts, hashes) — the promotion trust
// boundary uses that stricter form.
// ---------------------------------------------------------------------------

const STORE_HEX64 = /^[0-9a-f]{64}$/;
const STORE_COMMENT_ID = /^c[1-9][0-9]*$/;
const STORE_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const STORE_TOP_LEVEL_KEYS = new Set([
  'schema', 'version', 'createdAt', 'updatedAt', 'helpSource', 'policy',
  'reviewerOrder', 'articles', 'events', 'counters',
]);
const STORE_REQUIRED_TOP_LEVEL = [...STORE_TOP_LEVEL_KEYS];
const STORE_HELP_SOURCE_KEYS = new Set([
  'path', 'schema', 'version', 'sha256', 'semanticHash', 'articleCount', 'criticalCount',
]);
const STORE_POLICY_KEYS = new Set([
  'humanAttestationRequired', 'decisionRequiresHumanFlag', 'doesNotMutateHelpSource',
  'staleDecisionRule', 'note',
]);
const STORE_ENTRY_KEYS = new Set(['criticalSafety', 'articleDigestAtInit', 'decision', 'comments']);
const STORE_DECISION_KEYS = new Set([
  'decision', 'reviewer', 'humanAttestation', 'decidedAt', 'note', 'articleDigest', 'sourceVersion',
]);
const STORE_COMMENT_KEYS = new Set(['id', 'reviewer', 'at', 'text', 'articleDigest']);
const STORE_EVENT_KEYS = {
  decision_recorded: new Set([
    'seq', 'type', 'articleId', 'decision', 'reviewer', 'humanAttestation',
    'at', 'note', 'articleDigest', 'sourceVersion',
  ]),
  comment_added: new Set([
    'seq', 'type', 'articleId', 'commentId', 'reviewer', 'at', 'articleDigest',
  ]),
};
const STORE_COUNTER_KEYS = new Set(['nextCommentId', 'nextEventSeq']);

const isPlainStoreObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const storeHasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isStoreHex64 = (value) => typeof value === 'string' && STORE_HEX64.test(value);
const unknownStoreFields = (object, allowed) => Object.keys(object).filter((key) => !allowed.has(key));

function sourcePathMatches(declared, sourcePath) {
  if (typeof declared !== 'string' || !declared.trim()) return false;
  if (declared === DEFAULT_SOURCE_PATH) return true;
  const candidate = isAbsolute(declared) ? resolve(declared) : resolve(REPO_ROOT, declared);
  try {
    return realpathSync(candidate) === realpathSync(sourcePath);
  } catch {
    return false;
  }
}

function assertStoredReviewer(value, fail, where) {
  if (typeof value !== 'string') fail('STORE_REVIEWER_INVALID', `${where} reviewer must be a string`);
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 120) fail('STORE_REVIEWER_INVALID', `${where} reviewer must be 2–120 characters`);
  if (STORE_CONTROL_CHARS.test(name)) fail('STORE_REVIEWER_INVALID', `${where} reviewer must not contain control characters`);
  if (PLACEHOLDER_REVIEWER_NAMES.has(name.toLowerCase())) {
    fail('STORE_REVIEWER_INVALID', `${where} reviewer is a placeholder name, not a named human`);
  }
  return name;
}

function validateReviewStoreInternal(store, sourceInfo, label) {
  const fail = (code, message) => { throw new HelpReviewError(code, `${label}: ${message}`); };
  const bound = sourceInfo !== null && sourceInfo !== undefined;

  if (!isPlainStoreObject(store)) fail('STORE_INVALID', 'a review store must be a JSON object');
  if (store.schema !== REVIEW_STATE_SCHEMA) {
    fail('STORE_SCHEMA_UNSUPPORTED',
      `schema ${JSON.stringify(store.schema ?? null)} is not ${REVIEW_STATE_SCHEMA}; missing/unknown/future schemas are refused`);
  }
  if (store.version !== REVIEW_STATE_VERSION) {
    fail('STORE_VERSION_UNSUPPORTED', `version ${JSON.stringify(store.version ?? null)} is not ${REVIEW_STATE_VERSION}`);
  }
  const extraTop = unknownStoreFields(store, STORE_TOP_LEVEL_KEYS);
  if (extraTop.length) fail('STORE_UNKNOWN_FIELD', `unknown top-level field ${JSON.stringify(extraTop[0])}`);
  for (const key of STORE_REQUIRED_TOP_LEVEL) {
    if (!storeHasOwn(store, key)) fail('STORE_MISSING_FIELD', `missing top-level field "${key}"`);
  }
  for (const field of ['createdAt', 'updatedAt']) {
    if (!isStrictReviewTimestamp(store[field])) {
      fail('STORE_INVALID', `${field} must be a strict ISO 8601 UTC timestamp (${STRICT_ISO_UTC.source})`);
    }
  }
  let source = null;
  if (bound) {
    if (!sourceInfo || !sourceInfo.source || !Array.isArray(sourceInfo.source.articles)) {
      fail('HELP_SOURCE_INVALID', 'a loaded, valid Help source is required to validate a review store');
    }
    source = sourceInfo.source;
  }

  // ---- helpSource: shape always; current-source binding when supplied -----
  const helpSource = store.helpSource;
  if (!isPlainStoreObject(helpSource)) fail('STORE_INVALID', 'helpSource must be an object');
  for (const key of unknownStoreFields(helpSource, STORE_HELP_SOURCE_KEYS)) {
    fail('STORE_UNKNOWN_FIELD', `helpSource has unknown field ${JSON.stringify(key)}`);
  }
  for (const key of STORE_HELP_SOURCE_KEYS) {
    if (!storeHasOwn(helpSource, key)) fail('STORE_MISSING_FIELD', `helpSource.${key} is missing`);
  }
  if (bound) {
    if (helpSource.schema !== source.schema) {
      fail('STORE_SOURCE_MISMATCH', `helpSource.schema ${JSON.stringify(helpSource.schema)} is not the current Help source schema ${JSON.stringify(source.schema)}`);
    }
    if (helpSource.version !== source.version) {
      fail('STORE_SOURCE_MISMATCH', `helpSource.version ${JSON.stringify(helpSource.version)} is not the current Help source version ${JSON.stringify(source.version)}`);
    }
    if (!isStoreHex64(helpSource.sha256) || helpSource.sha256 !== sourceInfo.sha256) {
      fail('STORE_SOURCE_MISMATCH', `helpSource.sha256 ${JSON.stringify(helpSource.sha256)} does not match the current Help source (${sourceInfo.sha256})`);
    }
    if (!isStoreHex64(helpSource.semanticHash) || helpSource.semanticHash !== sourceInfo.semanticHash) {
      fail('STORE_SOURCE_MISMATCH', `helpSource.semanticHash ${JSON.stringify(helpSource.semanticHash)} does not match the current Help source (${sourceInfo.semanticHash})`);
    }
    if (!sourcePathMatches(helpSource.path, sourceInfo.path)) {
      fail('STORE_SOURCE_MISMATCH', `helpSource.path ${JSON.stringify(helpSource.path)} does not resolve to the current Help source ${DEFAULT_SOURCE_PATH}`);
    }
    const currentCritical = source.articles.filter((entry) => entry.criticalSafety === true).length;
    if (helpSource.articleCount !== source.articles.length) {
      fail('STORE_SOURCE_MISMATCH', `helpSource.articleCount ${JSON.stringify(helpSource.articleCount)} is not the current article count ${source.articles.length}`);
    }
    if (helpSource.criticalCount !== currentCritical) {
      fail('STORE_SOURCE_MISMATCH', `helpSource.criticalCount ${JSON.stringify(helpSource.criticalCount)} is not the current critical count ${currentCritical}`);
    }
  } else {
    if (typeof helpSource.path !== 'string' || !helpSource.path.trim()) {
      fail('STORE_INVALID', 'helpSource.path must be a non-empty string');
    }
    if (typeof helpSource.schema !== 'string' || !helpSource.schema) {
      fail('STORE_INVALID', 'helpSource.schema must be a non-empty string');
    }
    if (typeof helpSource.version !== 'string' || !helpSource.version) {
      fail('STORE_INVALID', 'helpSource.version must be a non-empty string');
    }
    if (!isStoreHex64(helpSource.sha256)) fail('STORE_INVALID', 'helpSource.sha256 must be a sha256 hex digest');
    if (!isStoreHex64(helpSource.semanticHash)) fail('STORE_INVALID', 'helpSource.semanticHash must be a sha256 hex digest');
    if (!Number.isInteger(helpSource.articleCount) || helpSource.articleCount < 0) {
      fail('STORE_INVALID', 'helpSource.articleCount must be a non-negative integer');
    }
    if (!Number.isInteger(helpSource.criticalCount) || helpSource.criticalCount < 0) {
      fail('STORE_INVALID', 'helpSource.criticalCount must be a non-negative integer');
    }
    if (helpSource.criticalCount > helpSource.articleCount) {
      fail('STORE_INVALID', 'helpSource.criticalCount cannot exceed helpSource.articleCount');
    }
  }

  // ---- policy: this is review evidence input, never a gate --------------
  const policy = store.policy;
  if (!isPlainStoreObject(policy)) fail('STORE_INVALID', 'policy must be an object');
  for (const key of unknownStoreFields(policy, STORE_POLICY_KEYS)) {
    fail('STORE_UNKNOWN_FIELD', `policy has unknown field ${JSON.stringify(key)}`);
  }
  for (const key of ['humanAttestationRequired', 'decisionRequiresHumanFlag', 'doesNotMutateHelpSource']) {
    if (policy[key] !== true) fail('STORE_POLICY_INVALID', `policy.${key} must be true`);
  }
  for (const key of ['staleDecisionRule', 'note']) {
    if (typeof policy[key] !== 'string') fail('STORE_POLICY_INVALID', `policy.${key} must be a string`);
  }

  // ---- articles ----------------------------------------------------------
  if (!isPlainStoreObject(store.articles)) fail('STORE_INVALID', 'articles must be an object keyed by article id');
  const sourceById = bound ? new Map(source.articles.map((article) => [article.id, article])) : null;
  const storeIds = Object.keys(store.articles);
  if (bound) {
    const missing = [...sourceById.keys()].filter((id) => !storeHasOwn(store.articles, id));
    const extra = storeIds.filter((id) => !sourceById.has(id));
    if (missing.length || extra.length) {
      fail('STORE_ARTICLES_MISMATCH',
        `articles must cover exactly the ${sourceById.size} current Help articles (missing=${JSON.stringify(missing)}, extra=${JSON.stringify(extra)})`);
    }
  } else {
    if (storeIds.length === 0) fail('STORE_INVALID', 'articles must contain at least one article entry');
    if (helpSource.articleCount !== storeIds.length) {
      fail('STORE_INVALID', `helpSource.articleCount ${helpSource.articleCount} does not match the ${storeIds.length} stored article entries`);
    }
  }

  let decisionCount = 0;
  let commentCount = 0;
  let criticalEntries = 0;
  const commentIds = new Set();
  const commentNumbers = new Set();
  const decisionByArticle = new Map();
  const commentsByArticle = new Map();

  for (const id of storeIds.slice().sort()) {
    const entry = store.articles[id];
    const sourceArticle = bound ? sourceById.get(id) : null;
    if (!isPlainStoreObject(entry)) fail('STORE_ARTICLE_INVALID', `articles[${JSON.stringify(id)}] must be an object`);
    for (const key of unknownStoreFields(entry, STORE_ENTRY_KEYS)) {
      fail('STORE_UNKNOWN_FIELD', `articles[${JSON.stringify(id)}] has unknown field ${JSON.stringify(key)}`);
    }
    for (const key of STORE_ENTRY_KEYS) {
      if (!storeHasOwn(entry, key)) fail('STORE_MISSING_FIELD', `articles[${JSON.stringify(id)}].${key} is missing`);
    }
    if (typeof entry.criticalSafety !== 'boolean') {
      fail('STORE_ARTICLE_INVALID', `articles[${JSON.stringify(id)}].criticalSafety must be a boolean`);
    }
    if (bound && entry.criticalSafety !== (sourceArticle.criticalSafety === true)) {
      fail('STORE_ARTICLE_MISMATCH', `articles[${JSON.stringify(id)}].criticalSafety does not match the current Help source`);
    }
    if (entry.criticalSafety === true) criticalEntries += 1;
    if (bound) {
      if (entry.articleDigestAtInit !== articleDigest(sourceArticle)) {
        fail('STORE_ARTICLE_MISMATCH', `articles[${JSON.stringify(id)}].articleDigestAtInit does not match the current article digest`);
      }
    } else if (!isStoreHex64(entry.articleDigestAtInit)) {
      fail('STORE_ARTICLE_INVALID', `articles[${JSON.stringify(id)}].articleDigestAtInit must be a sha256 hex digest`);
    }
    if (!Array.isArray(entry.comments)) {
      fail('STORE_ARTICLE_INVALID', `articles[${JSON.stringify(id)}].comments must be an array`);
    }

    if (entry.decision !== null) {
      const decision = entry.decision;
      const where = `articles[${JSON.stringify(id)}].decision`;
      if (!isPlainStoreObject(decision)) fail('STORE_DECISION_INVALID', `${where} must be null or an object`);
      for (const key of unknownStoreFields(decision, STORE_DECISION_KEYS)) {
        fail('STORE_UNKNOWN_FIELD', `${where} has unknown field ${JSON.stringify(key)}`);
      }
      for (const key of ['decision', 'reviewer', 'humanAttestation', 'decidedAt', 'articleDigest']) {
        if (!storeHasOwn(decision, key)) fail('STORE_DECISION_INVALID', `${where}.${key} is missing`);
      }
      if (!REVIEW_DECISIONS.includes(decision.decision)) {
        fail('STORE_DECISION_INVALID', `${where}.decision ${JSON.stringify(decision.decision)} is not one of ${REVIEW_DECISIONS.join(', ')}`);
      }
      assertStoredReviewer(decision.reviewer, fail, where);
      if (decision.humanAttestation !== true) {
        fail('STORE_ATTESTATION_REQUIRED', `${where}.humanAttestation must be the boolean true (a recorded human decision)`);
      }
      if (!isStrictReviewTimestamp(decision.decidedAt)) {
        fail('STORE_DECISION_INVALID', `${where}.decidedAt must be a strict ISO 8601 UTC timestamp`);
      }
      if (!isStoreHex64(decision.articleDigest)) fail('STORE_DECISION_INVALID', `${where}.articleDigest must be a sha256 hex digest`);
      if (storeHasOwn(decision, 'note') && decision.note !== null && (typeof decision.note !== 'string' || decision.note.length > 4000)) {
        fail('STORE_DECISION_INVALID', `${where}.note must be null or a string of at most 4000 characters`);
      }
      if (storeHasOwn(decision, 'sourceVersion') && decision.sourceVersion !== null && typeof decision.sourceVersion !== 'string') {
        fail('STORE_DECISION_INVALID', `${where}.sourceVersion must be null or a string`);
      }
      decisionCount += 1;
      decisionByArticle.set(id, decision);
    }

    const seenComments = [];
    let lastCommentNumber = 0;
    for (const comment of entry.comments) {
      const where = `articles[${JSON.stringify(id)}].comments`;
      if (!isPlainStoreObject(comment)) fail('STORE_COMMENT_INVALID', `${where} entries must be objects`);
      for (const key of unknownStoreFields(comment, STORE_COMMENT_KEYS)) {
        fail('STORE_UNKNOWN_FIELD', `${where} has unknown field ${JSON.stringify(key)}`);
      }
      for (const key of ['id', 'reviewer', 'at', 'text', 'articleDigest']) {
        if (!storeHasOwn(comment, key)) fail('STORE_COMMENT_INVALID', `${where} entry is missing "${key}"`);
      }
      if (typeof comment.id !== 'string' || !STORE_COMMENT_ID.test(comment.id)) {
        fail('STORE_COMMENT_INVALID', `${where} entry id ${JSON.stringify(comment.id)} must be c<positive integer>`);
      }
      if (commentIds.has(comment.id)) fail('STORE_COMMENT_INVALID', `${where} reuses comment id ${JSON.stringify(comment.id)}`);
      const commentNumber = Number(comment.id.slice(1));
      if (commentNumber <= lastCommentNumber) {
        fail('STORE_COMMENT_INVALID', `${where} entries must be in ascending comment id order`);
      }
      lastCommentNumber = commentNumber;
      commentIds.add(comment.id);
      commentNumbers.add(commentNumber);
      assertStoredReviewer(comment.reviewer, fail, `${where} entry ${JSON.stringify(comment.id)}`);
      if (!isStrictReviewTimestamp(comment.at)) {
        fail('STORE_COMMENT_INVALID', `${where} entry ${JSON.stringify(comment.id)} at must be a strict ISO 8601 UTC timestamp`);
      }
      if (typeof comment.text !== 'string' || !comment.text.trim() || comment.text.length > 4000) {
        fail('STORE_COMMENT_INVALID', `${where} entry ${JSON.stringify(comment.id)} text must be 1–4000 characters`);
      }
      if (!isStoreHex64(comment.articleDigest)) {
        fail('STORE_COMMENT_INVALID', `${where} entry ${JSON.stringify(comment.id)} articleDigest must be a sha256 hex digest`);
      }
      commentCount += 1;
      seenComments.push(comment);
    }
    commentsByArticle.set(id, seenComments);
  }
  if (commentNumbers.size !== commentCount) {
    fail('STORE_COMMENT_INVALID', 'comment ids must be unique');
  }
  for (let n = 1; n <= commentCount; n += 1) {
    if (!commentNumbers.has(n)) {
      fail('STORE_COMMENT_INVALID', `comment ids must be contiguous c1..c${commentCount}; c${n} is missing`);
    }
  }
  if (!bound && criticalEntries !== helpSource.criticalCount) {
    fail('STORE_INVALID', `helpSource.criticalCount ${helpSource.criticalCount} does not match the ${criticalEntries} stored criticalSafety entries`);
  }

  // ---- counters + append-only event log ---------------------------------
  const counters = store.counters;
  if (!isPlainStoreObject(counters)) fail('STORE_INVALID', 'counters must be an object');
  for (const key of unknownStoreFields(counters, STORE_COUNTER_KEYS)) {
    fail('STORE_UNKNOWN_FIELD', `counters has unknown field ${JSON.stringify(key)}`);
  }
  for (const key of ['nextCommentId', 'nextEventSeq']) {
    if (!Number.isInteger(counters[key]) || counters[key] < 1) {
      fail('STORE_COUNTERS_INVALID', `counters.${key} must be a positive integer`);
    }
  }
  if (!Array.isArray(store.events)) fail('STORE_INVALID', 'events must be an array');

  const seqs = new Set();
  let decisionEvents = 0;
  let commentEvents = 0;
  let lastCommentEventNumber = 0;
  const latestDecisionEvent = new Map();
  const commentEventById = new Map();

  for (let index = 0; index < store.events.length; index += 1) {
    const event = store.events[index];
    const where = `events[${index}]`;
    if (!isPlainStoreObject(event)) fail('STORE_EVENT_INVALID', `${where} must be an object`);
    if (!Number.isInteger(event.seq) || event.seq < 1) fail('STORE_EVENT_INVALID', `${where}.seq must be a positive integer`);
    if (seqs.has(event.seq)) fail('STORE_EVENT_INVALID', `${where}.seq ${event.seq} is duplicated`);
    seqs.add(event.seq);
    if (event.type !== 'decision_recorded' && event.type !== 'comment_added') {
      fail('STORE_EVENT_INVALID', `${where}.type ${JSON.stringify(event.type)} is not decision_recorded or comment_added`);
    }
    const allowed = STORE_EVENT_KEYS[event.type];
    for (const key of unknownStoreFields(event, allowed)) {
      fail('STORE_UNKNOWN_FIELD', `${where} has unknown field ${JSON.stringify(key)}`);
    }
    if (typeof event.articleId !== 'string' || !storeHasOwn(store.articles, event.articleId)) {
      fail('STORE_EVENT_INVALID', `${where}.articleId is not a current Help article id`);
    }
    if (!isStrictReviewTimestamp(event.at)) {
      fail('STORE_EVENT_INVALID', `${where}.at must be a strict ISO 8601 UTC timestamp`);
    }
    if (!isStoreHex64(event.articleDigest)) fail('STORE_EVENT_INVALID', `${where}.articleDigest must be a sha256 hex digest`);
    assertStoredReviewer(event.reviewer, fail, where);
    if (event.type === 'decision_recorded') {
      for (const key of ['decision', 'humanAttestation']) {
        if (!storeHasOwn(event, key)) fail('STORE_EVENT_INVALID', `${where}.${key} is missing`);
      }
      if (!REVIEW_DECISIONS.includes(event.decision)) {
        fail('STORE_EVENT_INVALID', `${where}.decision ${JSON.stringify(event.decision)} is not one of ${REVIEW_DECISIONS.join(', ')}`);
      }
      if (event.humanAttestation !== true) {
        fail('STORE_ATTESTATION_REQUIRED', `${where}.humanAttestation must be the boolean true`);
      }
      if (storeHasOwn(event, 'note') && event.note !== null && (typeof event.note !== 'string' || event.note.length > 4000)) {
        fail('STORE_EVENT_INVALID', `${where}.note must be null or a string of at most 4000 characters`);
      }
      if (storeHasOwn(event, 'sourceVersion') && event.sourceVersion !== null && typeof event.sourceVersion !== 'string') {
        fail('STORE_EVENT_INVALID', `${where}.sourceVersion must be null or a string`);
      }
      decisionEvents += 1;
      const prior = latestDecisionEvent.get(event.articleId);
      if (!prior || event.seq > prior.seq) latestDecisionEvent.set(event.articleId, event);
    } else {
      if (typeof event.commentId !== 'string' || !STORE_COMMENT_ID.test(event.commentId)) {
        fail('STORE_EVENT_INVALID', `${where}.commentId must be c<positive integer>`);
      }
      const commentNumber = Number(event.commentId.slice(1));
      if (commentNumber <= lastCommentEventNumber) {
        fail('STORE_EVENT_INVALID', `${where}.commentId must follow the preceding comment_added event id`);
      }
      lastCommentEventNumber = commentNumber;
      const key = `${event.articleId}\u0000${event.commentId}`;
      if (commentEventById.has(key)) fail('STORE_EVENT_INVALID', `${where} duplicates comment_added for ${event.commentId}`);
      commentEventById.set(key, event);
      commentEvents += 1;
    }
  }

  // ---- evidence must be backed by its append-only events -----------------
  for (const id of Object.keys(store.articles)) {
    const update = latestDecisionEvent.get(id) ?? null;
    const decision = decisionByArticle.get(id) ?? null;
    if (decision) {
      if (!update) {
        fail('STORE_EVIDENCE_INCONSISTENT', `article ${JSON.stringify(id)} has a decision but no decision_recorded event`);
      }
      for (const [decisionField, eventField] of [
        ['decision', 'decision'], ['reviewer', 'reviewer'], ['humanAttestation', 'humanAttestation'],
        ['decidedAt', 'at'], ['articleDigest', 'articleDigest'],
      ]) {
        if (decision[decisionField] !== update[eventField]) {
          fail('STORE_EVIDENCE_INCONSISTENT', `article ${JSON.stringify(id)} decision ${decisionField} does not match its latest decision_recorded event`);
        }
      }
      for (const field of ['note', 'sourceVersion']) {
        if ((decision[field] ?? null) !== (update[field] ?? null)) {
          fail('STORE_EVIDENCE_INCONSISTENT', `article ${JSON.stringify(id)} decision ${field} does not match its latest decision_recorded event`);
        }
      }
    } else if (update) {
      fail('STORE_EVIDENCE_INCONSISTENT', `article ${JSON.stringify(id)} has a decision_recorded event but no current decision`);
    }

    const seen = new Set();
    for (const comment of commentsByArticle.get(id) ?? []) {
      const event = commentEventById.get(`${id}\u0000${comment.id}`) ?? null;
      if (!event) fail('STORE_EVIDENCE_INCONSISTENT', `comment ${JSON.stringify(comment.id)} on ${JSON.stringify(id)} has no comment_added event`);
      if (event.reviewer !== comment.reviewer || event.at !== comment.at || event.articleDigest !== comment.articleDigest) {
        fail('STORE_EVIDENCE_INCONSISTENT', `comment ${JSON.stringify(comment.id)} on ${JSON.stringify(id)} does not match its comment_added event`);
      }
      seen.add(comment.id);
    }
    for (const key of commentEventById.keys()) {
      const [eventArticle, commentId] = key.split('\u0000');
      if (eventArticle === id && !seen.has(commentId)) {
        fail('STORE_EVIDENCE_INCONSISTENT', `comment_added event for ${JSON.stringify(commentId)} on ${JSON.stringify(id)} has no matching comment`);
      }
    }
  }

  // The event log is append-only: array order, seq values and counters must
  // all agree. (Checked after evidence correlation so an event that was simply
  // removed still reports the missing-evidence inconsistency precisely.)
  for (let index = 0; index < store.events.length; index += 1) {
    if (store.events[index].seq !== index + 1) {
      fail('STORE_EVENT_INVALID',
        `events[${index}].seq ${store.events[index].seq} is not in contiguous ascending order starting at 1 (events must be stored in seq order)`);
    }
  }
  if (counters.nextCommentId !== commentCount + 1) {
    fail('STORE_COUNTERS_INCONSISTENT',
      `counters.nextCommentId ${counters.nextCommentId} must equal the next unused comment id ${commentCount + 1}`);
  }
  if (counters.nextEventSeq !== store.events.length + 1) {
    fail('STORE_COUNTERS_INCONSISTENT',
      `counters.nextEventSeq ${counters.nextEventSeq} must equal the next unused event seq ${store.events.length + 1}`);
  }

  // Reviewer order is advisory, but every entry must be a real stored article id and unique.
  if (!Array.isArray(store.reviewerOrder)) fail('STORE_INVALID', 'reviewerOrder must be an array of article ids');
  const orderSeen = new Set();
  for (const id of store.reviewerOrder) {
    if (typeof id !== 'string' || !storeHasOwn(store.articles, id)) {
      fail('STORE_REVIEWER_ORDER_INVALID', `reviewerOrder entry ${JSON.stringify(id)} is not a current article id`);
    }
    if (orderSeen.has(id)) fail('STORE_REVIEWER_ORDER_INVALID', `reviewerOrder repeats ${JSON.stringify(id)}`);
    orderSeen.add(id);
  }

  return { decisions: decisionCount, comments: commentCount, events: store.events.length, decisionEvents, commentEvents };
}

/**
 * Strict, source-bound review-store validation (the promotion trust boundary).
 * Throws HelpReviewError with the same STORE_* codes the promotion CLI exposes.
 */
export function validateReviewStore(store, sourceInfo, label = 'review store') {
  return validateReviewStoreInternal(store, sourceInfo, label);
}

/**
 * Source-independent shape/evidence validation used when loading any store
 * (CLI reads/writes, the owner API, packaged template checks). It never
 * compares against a current Help source snapshot, so an older-but-valid
 * snapshot still loads and is reported as stale by computeProgress.
 */
export function validateReviewStoreShape(store, label = 'review store') {
  return validateReviewStoreInternal(store, null, label);
}

export function loadReviewStore(storePath) {
  const path = storePath ?? defaultStorePath();
  const store = readJsonFile(path, 'STORE_UNREADABLE');
  try {
    validateReviewStoreShape(store, path);
  } catch (error) {
    if (error instanceof HelpReviewError) {
      throw new HelpReviewError('STORE_INVALID', `${path} is not a valid ${REVIEW_STATE_SCHEMA} review store: ${error.message}`);
    }
    throw error;
  }
  return { path, store };
}

export function validatePrepDocument(prep) {
  if (!prep) return null;
  if (prep.schema !== REVIEW_PREP_SCHEMA || !Array.isArray(prep.articles) || !Array.isArray(prep.reviewerOrder)) {
    throw new HelpReviewError('PREP_INVALID', `review prep data must be a ${REVIEW_PREP_SCHEMA} document`);
  }
  return prep;
}

export function loadPrep(prepPath) {
  const path = resolveMaybeRepoSide(prepPath) ?? defaultPrepPath();
  if (!existsSync(path)) return null;
  return validatePrepDocument(readJsonFile(path, 'PREP_UNREADABLE'));
}

function ensureArticleEntry(store, article) {
  if (!store.articles[article.id]) {
    store.articles[article.id] = {
      criticalSafety: article.criticalSafety === true,
      articleDigestAtInit: articleDigest(article),
      decision: null,
      comments: [],
    };
  }
  if (!Array.isArray(store.articles[article.id].comments)) store.articles[article.id].comments = [];
  return store.articles[article.id];
}

function ensureCounters(store) {
  if (!store.counters || typeof store.counters !== 'object') store.counters = {};
  if (!Number.isInteger(store.counters.nextCommentId) || store.counters.nextCommentId < 1) store.counters.nextCommentId = 1;
  if (!Number.isInteger(store.counters.nextEventSeq) || store.counters.nextEventSeq < 1) store.counters.nextEventSeq = 1;
  if (!Array.isArray(store.events)) store.events = [];
}

/**
 * Record one human decision. Pure: returns a new store and never touches the
 * Help source. Throws HelpReviewError for any missing guard so callers cannot
 * "accidentally" approve without the reviewer name AND human attestation flag.
 */
export function recordDecision(store, input = {}) {
  const source = input.source;
  if (!source) throw new HelpReviewError('HELP_SOURCE_REQUIRED', 'recordDecision needs the loaded Help source');
  const article = requireArticle(source, input.articleId);
  const decision = String(input.decision ?? '').trim();
  if (!REVIEW_DECISIONS.includes(decision)) {
    throw new HelpReviewError('INVALID_DECISION', `--decision must be one of ${REVIEW_DECISIONS.join(', ')}`);
  }
  const reviewer = requireReviewer(input.reviewer);
  if (input.humanAttestation !== true) {
    throw new HelpReviewError(
      'HUMAN_ATTESTATION_REQUIRED',
      'a decision requires the explicit --human-attestation flag from the named human reviewer; '
      + 'automation must not pass it. Nothing was written.',
    );
  }
  const at = normalizeAt(input.at);
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > 4000) throw new HelpReviewError('NOTE_TOO_LONG', '--note must be at most 4000 characters');

  const next = clone(store);
  ensureCounters(next);
  const entry = ensureArticleEntry(next, article);
  const digest = articleDigest(article);
  const event = {
    seq: next.counters.nextEventSeq++,
    type: 'decision_recorded',
    articleId: article.id,
    decision,
    reviewer,
    humanAttestation: true,
    at,
    note: note || null,
    articleDigest: digest,
    sourceVersion: source.version ?? null,
  };
  entry.decision = {
    decision,
    reviewer,
    humanAttestation: true,
    decidedAt: at,
    note: note || null,
    articleDigest: digest,
    sourceVersion: source.version ?? null,
  };
  next.events.push(event);
  next.updatedAt = at;
  return next;
}

/** Record one reviewer comment. Comments never change the review status. */
export function recordComment(store, input = {}) {
  const source = input.source;
  if (!source) throw new HelpReviewError('HELP_SOURCE_REQUIRED', 'recordComment needs the loaded Help source');
  const article = requireArticle(source, input.articleId);
  const reviewer = requireReviewer(input.reviewer);
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) throw new HelpReviewError('COMMENT_REQUIRED', '--text "<comment>" is required; nothing was written');
  if (text.length > 4000) throw new HelpReviewError('COMMENT_TOO_LONG', '--text must be at most 4000 characters');
  const at = normalizeAt(input.at);

  const next = clone(store);
  ensureCounters(next);
  const entry = ensureArticleEntry(next, article);
  const comment = {
    id: `c${next.counters.nextCommentId++}`,
    reviewer,
    at,
    text,
    articleDigest: articleDigest(article),
  };
  entry.comments.push(comment);
  next.events.push({
    seq: next.counters.nextEventSeq++,
    type: 'comment_added',
    articleId: article.id,
    commentId: comment.id,
    reviewer,
    at,
    articleDigest: comment.articleDigest,
  });
  next.updatedAt = at;
  return next;
}

export function statusOfEntry(entry, digest) {
  if (!entry || !entry.decision) return 'pending';
  if (entry.decision.articleDigest !== digest) return 'stale';
  if (entry.decision.decision === 'approve') return 'approved';
  if (entry.decision.decision === 'reject') return 'rejected';
  if (entry.decision.decision === 'request-changes') return 'changes_requested';
  return 'pending';
}

function countsFrom(rows) {
  const count = (status) => rows.filter((row) => row.status === status).length;
  const total = rows.length;
  const approved = count('approved');
  return {
    total,
    approved,
    rejected: count('rejected'),
    changesRequested: count('changes_requested'),
    stale: count('stale'),
    pending: count('pending'),
    remaining: total - approved,
  };
}

/**
 * Compute review progress against the CURRENT Help source. A decision whose
 * article digest no longer matches is reported as stale and does not count.
 * The Help gate state is never changed: helpGate.ready stays false.
 */
export function computeProgress(store, options = {}) {
  const sourceInfo = options.sourceInfo;
  if (!sourceInfo || !sourceInfo.source) throw new HelpReviewError('HELP_SOURCE_REQUIRED', 'computeProgress needs loaded sourceInfo');
  const source = sourceInfo.source;
  const asOf = normalizeAt(options.asOf);
  const prep = options.prep ?? null;
  const prepById = new Map((prep?.articles ?? []).map((article) => [article.id, article]));
  const criticalIds = source.articles.filter((article) => article.criticalSafety === true).map((article) => article.id);
  const prepOrder = Array.isArray(prep?.reviewerOrder) ? prep.reviewerOrder : [];
  const reviewerOrder = [
    ...prepOrder.filter((id) => criticalIds.includes(id)),
    ...criticalIds.filter((id) => !prepOrder.includes(id)),
  ];
  const orderIndex = new Map(reviewerOrder.map((id, index) => [id, index]));

  const rows = source.articles.map((article) => {
    const digest = articleDigest(article);
    const entry = store.articles?.[article.id] ?? null;
    const status = statusOfEntry(entry, digest);
    const decision = entry?.decision ?? null;
    const prepEntry = prepById.get(article.id) ?? null;
    return {
      id: article.id,
      titleEn: articleTitle(article, 'en'),
      titleAr: articleTitle(article, 'ar'),
      category: article.category ?? null,
      criticalSafety: article.criticalSafety === true,
      status,
      articleDigest: digest,
      articleDigestAtInit: entry?.articleDigestAtInit ?? null,
      decision: decision === null ? null : {
        decision: decision.decision,
        reviewer: decision.reviewer,
        humanAttestation: decision.humanAttestation === true,
        decidedAt: decision.decidedAt ?? null,
        note: decision.note ?? null,
        articleDigest: decision.articleDigest ?? null,
        sourceVersion: decision.sourceVersion ?? null,
      },
      decisionStale: status === 'stale',
      comments: Array.isArray(entry?.comments) ? entry.comments.length : 0,
      humanChecks: Array.isArray(prepEntry?.humanChecks) ? prepEntry.humanChecks.length : 0,
      order: orderIndex.has(article.id) ? orderIndex.get(article.id) + 1 : null,
    };
  });

  const criticalRows = rows.filter((row) => row.criticalSafety);
  const orderedCriticalRows = [...criticalRows].sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
  const criticalCounts = countsFrom(criticalRows);
  const allCounts = countsFrom(rows);
  const nextPending = orderedCriticalRows.find((row) => row.status !== 'approved') ?? null;
  return {
    schema: REVIEW_PROGRESS_SCHEMA,
    asOf,
    helpSource: {
      path: options.helpSourcePath ?? DEFAULT_SOURCE_PATH,
      schema: source.schema,
      version: source.version,
      sha256: sourceInfo.sha256,
      semanticHash: sourceInfo.semanticHash,
      articleCount: source.articles.length,
      criticalCount: criticalIds.length,
    },
    helpGate: {
      ready: false,
      sourceReviewed: source.reviewed === true,
      sourceStatus: source.sourceStatus ?? null,
      note: 'The review store is separate from the Help source. This progress export never sets reviewed:true, verifiedAt or verifiedBaseline and cannot make the coverage gate green.',
    },
    humanReview: {
      critical: criticalCounts,
      all: allCounts,
      allCriticalApproved: criticalCounts.remaining === 0 && criticalCounts.stale === 0 && criticalCounts.total === criticalIds.length,
    },
    nextArticleId: nextPending?.id ?? null,
    reviewerOrder,
    articles: orderedCriticalRows,
    otherArticles: rows.filter((row) => !row.criticalSafety),
  };
}

function statusLabel(status) {
  return ({
    pending: 'pending',
    approved: 'approved',
    rejected: 'rejected',
    changes_requested: 'changes requested',
    stale: 'stale (source changed)',
  })[status] ?? status;
}

export function renderProgressMarkdown(progress) {
  const c = progress.humanReview.critical;
  const lines = [];
  lines.push('# Help human review progress');
  lines.push('');
  lines.push(`As of ${progress.asOf}. Source v${progress.helpSource.version} · SHA-256 \`${progress.helpSource.sha256}\` · semantic \`${progress.helpSource.semanticHash}\`.`);
  lines.push('');
  lines.push('> This is the persisted human review record from the review store. It is separate from `docs/help/shall-help.v1.json` and does **not** mark the source reviewed, set `verifiedAt`/`verifiedBaseline`, or make the Help coverage gate green.');
  lines.push('');
  lines.push('## Critical articles');
  lines.push('');
  lines.push(`**${c.approved}/${c.total} approved** · ${c.pending} pending · ${c.changesRequested} changes requested · ${c.rejected} rejected · ${c.stale} stale · ${c.remaining} remaining`);
  lines.push('');
  lines.push('| # | Article | Status | Reviewer | Decided | Comments |');
  lines.push('|---|---|---|---|---|---|');
  for (const row of progress.articles) {
    const d = row.decision;
    lines.push(`| ${row.order ?? '-'} | \`${row.id}\` — ${row.titleEn.replace(/\|/g, '\\|')} | ${statusLabel(row.status)} | ${d?.reviewer ? d.reviewer.replace(/\|/g, '\\|') : '—'} | ${d?.decidedAt ?? '—'} | ${row.comments} |`);
  }
  lines.push('');
  if (progress.nextArticleId) lines.push(`Next suggested: \`${progress.nextArticleId}\` — \`node scripts/help-review.mjs show ${progress.nextArticleId}\``);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

export function renderQueueText(progress, options = {}) {
  const rows = (options.all ? [...progress.articles, ...(progress.otherArticles ?? [])] : progress.articles)
    .slice()
    .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
  const c = progress.humanReview.critical;
  const lines = [];
  lines.push(`Help review queue — ${c.total} criticalSafety articles · ${c.approved} approved · ${c.remaining} remaining · ${c.stale} stale`);
  lines.push(`source: v${progress.helpSource.version} sha256=${progress.helpSource.sha256.slice(0, 16)}… · review store: ${DEFAULT_STORE_PATH}`);
  lines.push('');
  for (const row of rows) {
    const order = row.criticalSafety ? String(row.order ?? '-').padStart(2, ' ') : '  ';
    const flag = row.criticalSafety ? 'CRITICAL' : 'other   ';
    lines.push(`${order}. [${flag}] [${statusLabel(row.status)}] ${row.id} — ${row.titleEn}`);
  }
  lines.push('');
  if (progress.nextArticleId) lines.push(`Next suggested: node scripts/help-review.mjs show ${progress.nextArticleId}`);
  lines.push('A decision is recorded with: node scripts/help-review.mjs decide <id> --decision approve|reject|request-changes --reviewer "<human name>" --human-attestation --note "…"');
  return `${lines.join('\n')}\n`;
}

export function renderShowText(payload, locale = 'both') {
  const { article, prep, review } = payload;
  const lines = [];
  lines.push(`Article ${article.id} — ${article.category ?? 'uncategorised'}${article.criticalSafety ? ' · CRITICAL SAFETY' : ''}`);
  lines.push(`version ${article.version ?? '?'} · updatedAt ${article.updatedAt ?? '?'} · sourceStatus ${article.sourceStatus ?? '?'}`);
  lines.push(`labels: ${(article.labels ?? []).join(', ') || '—'}`);
  lines.push(`screens: ${(article.screens ?? []).join(', ') || '—'}`);
  lines.push(`actions: ${(article.actions ?? []).join(', ') || '—'}`);
  lines.push(`anchors: ${(article.anchors ?? []).join(', ') || '—'}`);
  lines.push(`errorCodes: ${(article.errorCodes ?? []).join(', ') || '—'}`);
  const locales = locale === 'both' ? ['en', 'ar'] : [locale];
  for (const loc of locales) {
    const content = article.locales?.[loc];
    if (!content) { lines.push('', `== ${loc.toUpperCase()} == (missing)`); continue; }
    lines.push('', `== ${loc.toUpperCase()} ==`, content.title);
    for (const section of content.body) {
      lines.push('', `[${section.id}] ${section.heading}`, section.text);
    }
    const examples = (article.examples ?? []).filter((example) => example.locale === loc);
    if (examples.length) {
      lines.push('', `${loc.toUpperCase()} examples:`);
      for (const example of examples) lines.push(`- ${example.text}`);
    }
  }
  lines.push('', '== Technical review prep (automated, not human approval) ==');
  if (prep) {
    lines.push(`verdict: ${prep.verdict ?? '—'}`);
    if (prep.summary) lines.push(prep.summary);
    if (Array.isArray(prep.changes) && prep.changes.length) {
      lines.push('', 'Changes made in this prep pass:');
      for (const change of prep.changes) lines.push(`- ${change}`);
    }
    if (Array.isArray(prep.claims) && prep.claims.length) {
      lines.push('', 'Checked claims and evidence:');
      for (const claim of prep.claims) lines.push(`- ${claim.claim} — ${claim.evidence}`);
    }
    if (Array.isArray(prep.evidenceRefs) && prep.evidenceRefs.length) lines.push('', `Evidence refs: ${prep.evidenceRefs.join(' · ')}`);
    if (Array.isArray(prep.humanChecks) && prep.humanChecks.length) {
      lines.push('', 'Remaining human-only checks:');
      for (const check of prep.humanChecks) lines.push(`- ${check}`);
    }
  } else {
    lines.push('no prep data for this article');
  }
  lines.push('', '== Your review state ==');
  lines.push(`status: ${review?.status ?? 'pending'}`);
  if (review?.decision) {
    lines.push(`last decision: ${review.decision.decision} by ${review.decision.reviewer} at ${review.decision.decidedAt} (humanAttestation=${review.decision.humanAttestation})`);
    if (review.decision.note) lines.push(`note: ${review.decision.note}`);
    if (review.decisionStale) lines.push('THIS DECISION IS STALE — the article changed after it was recorded; decide again.');
  } else {
    lines.push('no decision recorded');
  }
  const entry = payload.entry;
  if (entry?.comments?.length) {
    lines.push('', `comments (${entry.comments.length}):`);
    for (const comment of entry.comments) lines.push(`- [${comment.id}] ${comment.reviewer} @ ${comment.at}: ${comment.text}${comment.articleDigest !== payload.digest ? ' (older article digest)' : ''}`);
  } else {
    lines.push('no comments');
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `Help review-prep CLI — human review state kept separate from the Help source.

Commands:
  init [--force] [--at ISO]
      Create the review store from the current Help source (all 30 articles, 18 criticalSafety).
  queue [--all] [--json]
      List the 18 criticalSafety articles in suggested reviewer order with review status.
  show <articleId> [--locale both|en|ar] [--json]
      Print the article in EN and AR plus its technical review prep and your recorded state.
  comment <articleId> --reviewer "<name>" --text "<comment>" [--at ISO] [--note "..."]
      Add a review comment. Does not change review status.
  decide <articleId> --decision approve|reject|request-changes \\
         --reviewer "<human name>" --human-attestation [--note "..."] [--at ISO]
      Record a human decision. BOTH --reviewer and --human-attestation are required.
      Automation must NOT pass --human-attestation. Never edits the Help source.
  progress [--json] [--out <path>] [--format json|md]
  export [--json] [--out <path>] [--format json|md]
      Export review progress. helpGate.ready is always false — this store never
      sets reviewed:true, verifiedAt or verifiedBaseline.

Global options:
  --store <path>    review store (default ${DEFAULT_STORE_PATH})
  --source <path>   Help source (default ${DEFAULT_SOURCE_PATH})
  --prep <path>     technical review prep data (default ${DEFAULT_PREP_PATH})
  --help            this text

Exit codes: 0 ok · 2 usage or guard refusal (nothing written) · 1 data error.
`;

const BOOLEAN_FLAGS = new Set(['help', 'json', 'all', 'force', 'human-attestation']);
const VALUE_FLAGS = new Set(['store', 'source', 'prep', 'reviewer', 'text', 'note', 'decision', 'at', 'locale', 'out', 'format']);

function parseCli(argv) {
  const parsed = { positional: [], flags: new Set(), values: new Map() };
  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i]);
    if (token === '--') {
      parsed.positional.push(...argv.slice(i + 1).map(String));
      break;
    }
    if (!token.startsWith('--')) { parsed.positional.push(token); continue; }
    const body = token.slice(2);
    const eq = body.indexOf('=');
    const name = eq === -1 ? body : body.slice(0, eq);
    const inline = eq === -1 ? undefined : body.slice(eq + 1);
    if (BOOLEAN_FLAGS.has(name)) {
      if (inline !== undefined) throw new HelpReviewError('CLI_USAGE', `--${name} does not take a value`);
      parsed.flags.add(name);
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      let value = inline;
      if (value === undefined) {
        value = argv[i + 1];
        i += 1;
      }
      if (value === undefined || String(value).startsWith('--')) throw new HelpReviewError('CLI_USAGE', `--${name} requires a value`);
      parsed.values.set(name, String(value));
      continue;
    }
    throw new HelpReviewError('CLI_USAGE', `unknown option --${name}`);
  }
  return parsed;
}

function pathsFromArgs(parsed) {
  return {
    store: resolveMaybeRepoSide(parsed.values.get('store')) ?? defaultStorePath(),
    source: resolveMaybeRepoSide(parsed.values.get('source')) ?? defaultSourcePath(),
    prep: resolveMaybeRepoSide(parsed.values.get('prep')) ?? defaultPrepPath(),
  };
}

function requirePositional(parsed, index, label) {
  const value = parsed.positional[index];
  if (!value) throw new HelpReviewError('CLI_USAGE', `missing <articleId> for ${label}`);
  return value;
}

export async function main(argv = process.argv.slice(2), io = null) {
  const out = io?.stdout ?? ((text) => process.stdout.write(text));
  const err = io?.stderr ?? ((text) => process.stderr.write(text));
  try {
    const parsed = parseCli(argv);
    const command = parsed.positional[0] ?? null;
    if (parsed.flags.has('help') || !command || command === 'help') {
      out(USAGE);
      return 0;
    }
    const paths = pathsFromArgs(parsed);

    if (command === 'init') {
      if (existsSync(paths.store) && !parsed.flags.has('force')) {
        throw new HelpReviewError('STORE_EXISTS', `review store already exists at ${paths.store}; use --force only to overwrite it explicitly`);
      }
      const sourceInfo = loadHelpSource(paths.source);
      const prep = loadPrep(paths.prep);
      const store = createInitialStore(sourceInfo, {
        createdAt: parsed.values.get('at'),
        suggestedOrder: prep?.reviewerOrder,
      });
      writeJsonAtomic(paths.store, store);
      out(`wrote review store ${paths.store}\n`);
      out(`help source: v${sourceInfo.source.version} sha256=${sourceInfo.sha256} semantic=${sourceInfo.semanticHash}\n`);
      out('statuses: all articles pending; reviewed:false and verifiedAt/verifiedBaseline are untouched.\n');
      return 0;
    }

    const sourceInfo = loadHelpSource(paths.source);
    const prep = loadPrep(paths.prep);
    const helpSourcePath = relative(REPO_ROOT, paths.source) || paths.source;

    if (command === 'queue') {
      const { store } = loadReviewStore(paths.store);
      const progress = computeProgress(store, { sourceInfo, prep, asOf: parsed.values.get('at'), helpSourcePath });
      if (parsed.flags.has('json')) {
        out(`${JSON.stringify(progress, null, 2)}\n`);
      } else {
        out(renderQueueText(progress, { all: parsed.flags.has('all') }));
      }
      return 0;
    }

    if (command === 'show') {
      const articleId = requirePositional(parsed, 1, 'show');
      const article = requireArticle(sourceInfo.source, articleId);
      let review = null;
      let entry = null;
      if (existsSync(paths.store)) {
        const loaded = loadReviewStore(paths.store);
        entry = loaded.store.articles?.[articleId] ?? null;
        const progress = computeProgress(loaded.store, { sourceInfo, prep, asOf: parsed.values.get('at'), helpSourcePath });
        review = [...progress.articles, ...progress.otherArticles].find((row) => row.id === articleId) ?? null;
      }
      const prepArticle = prep?.articles?.find((item) => item.id === articleId) ?? null;
      const digest = articleDigest(article);
      if (parsed.flags.has('json')) {
        out(`${JSON.stringify({ article, prep: prepArticle, review, entry, digest }, null, 2)}\n`);
      } else {
        const locale = parsed.values.get('locale') ?? 'both';
        if (!['both', 'en', 'ar'].includes(locale)) throw new HelpReviewError('CLI_USAGE', '--locale must be both, en or ar');
        out(renderShowText({ article, prep: prepArticle, review, entry, digest }, locale));
      }
      return 0;
    }

    if (command === 'comment') {
      const articleId = requirePositional(parsed, 1, 'comment');
      if (!existsSync(paths.store)) throw new HelpReviewError('STORE_MISSING', `review store not found at ${paths.store}; run "init" first`);
      const { store } = loadReviewStore(paths.store);
      const next = recordComment(store, {
        source: sourceInfo.source,
        articleId,
        reviewer: parsed.values.get('reviewer'),
        text: parsed.values.get('text'),
        at: parsed.values.get('at'),
      });
      writeJsonAtomic(paths.store, next);
      out(`recorded comment for ${articleId} by ${next.articles[articleId].comments.at(-1).reviewer}\n`);
      out('review status is unchanged by comments; Help source untouched.\n');
      return 0;
    }

    if (command === 'decide') {
      const articleId = requirePositional(parsed, 1, 'decide');
      if (!existsSync(paths.store)) throw new HelpReviewError('STORE_MISSING', `review store not found at ${paths.store}; run "init" first`);
      const { store } = loadReviewStore(paths.store);
      const next = recordDecision(store, {
        source: sourceInfo.source,
        articleId,
        decision: parsed.values.get('decision'),
        reviewer: parsed.values.get('reviewer'),
        humanAttestation: parsed.flags.has('human-attestation'),
        note: parsed.values.get('note'),
        at: parsed.values.get('at'),
      });
      writeJsonAtomic(paths.store, next);
      const decision = next.articles[articleId].decision;
      out(`recorded ${decision.decision} for ${articleId} by ${decision.reviewer} (humanAttestation=true, decidedAt=${decision.decidedAt})\n`);
      out('review store updated; Help source was NOT modified (reviewed:false and verifiedAt/verifiedBaseline are unchanged).\n');
      return 0;
    }

    if (command === 'progress' || command === 'export') {
      const { store } = loadReviewStore(paths.store);
      const progress = computeProgress(store, { sourceInfo, prep, asOf: parsed.values.get('at'), helpSourcePath });
      const format = parsed.values.get('format')
        ?? (parsed.flags.has('json') || command === 'export' ? 'json' : 'md');
      if (!['json', 'md'].includes(format)) throw new HelpReviewError('CLI_USAGE', '--format must be json or md');
      const text = format === 'json' ? `${JSON.stringify(progress, null, 2)}\n` : renderProgressMarkdown(progress);
      const outPath = parsed.values.get('out');
      if (outPath) {
        const target = resolveMaybeRepoSide(outPath);
        writeTextAtomic(target, text);
        out(`wrote review progress ${format} to ${target}\n`);
      } else {
        out(text);
      }
      return 0;
    }

    throw new HelpReviewError('CLI_USAGE', `unknown command "${command}"`);
  } catch (error) {
    if (error instanceof HelpReviewError) {
      err(`help-review: [${error.code}] ${error.message}\n`);
      return error.code === 'CLI_USAGE' || error.code.startsWith('REVIEWER_') || error.code === 'HUMAN_ATTESTATION_REQUIRED'
        || error.code === 'INVALID_DECISION' || error.code === 'COMMENT_REQUIRED' || error.code === 'NOTE_TOO_LONG'
        || error.code === 'COMMENT_TOO_LONG' || error.code === 'INVALID_TIMESTAMP' || error.code === 'STORE_EXISTS'
        ? 2 : 1;
    }
    err(`help-review: unexpected error: ${error?.stack ?? error}\n`);
    return 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (invokedPath && invokedPath === import.meta.url) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
