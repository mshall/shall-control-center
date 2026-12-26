#!/usr/bin/env node
// Help review-store promotion CLI — a deliberately separate helper that copies
// recorded HUMAN review evidence from a packaged app's per-user store into the
// repository review store (docs/help/review/help-review-state.v1.json).
//
// It never edits docs/help/shall-help.v1.json, never adds or changes a
// decision, comment, attestation or timestamp, and never makes the Help gate
// green. It only copies (or losslessly merges) evidence that a human already
// recorded through scripts/help-review.mjs or the owner-only review API.
//
// Safety posture:
//   * dry-run is the DEFAULT; writing requires --confirm;
//   * --from is required (there is no default user-store path);
//   * both stores must be the exact v1 review-store shape and must declare the
//     CURRENT read-only Help source's path, sha256 and semanticHash;
//   * a non-empty target is refused unless every target decision/comment/event
//     is preserved in the source (lossless superset merge) or --replace is
//     passed explicitly; --replace always writes a 0600 backup first;
//   * writes are same-directory temp file + fsync + rename, preserve the target
//     mode, and are verified by reloading the written target;
//   * --from is opened read-only and is re-checked before the target is written.
//
// Usage:
//   node scripts/help-review-promote.mjs --from <user-store-path> [--to <repo-store>]
//        [--dry-run] [--confirm] [--replace]
//   node scripts/help-review-promote.mjs --help
//
// Exit codes: 0 ok / dry-run / no-op · 2 usage or guard refusal · 1 data/IO error.
// Local only: no network, no credentials, no child process, no Help source edits.

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fchmodSync, fsyncSync, openSync, readFileSync, realpathSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_SOURCE_PATH, DEFAULT_STORE_PATH, HelpReviewError, REPO_ROOT, REVIEW_DECISIONS,
  REVIEW_STATE_SCHEMA, articleDigest, loadHelpSource,
} from './help-review.mjs';

export const BACKUP_MODE = 0o600;
export const STORE_VERSION = 1;
const HEX64 = /^[0-9a-f]{64}$/;
const COMMENT_ID = /^c[1-9][0-9]*$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

// Mirrors scripts/help-review.mjs requireReviewer(): a placeholder identity is
// not a named human. This is a guard, not authentication: promotion copies
// evidence that was already recorded; it cannot prove who typed it.
const PLACEHOLDER_REVIEWER_NAMES = new Set([
  'ai', 'bot', 'agent', 'assistant', 'automated', 'automation', 'system', 'test', 'testing',
  'unknown', 'anonymous', 'none', 'null', 'n/a', 'na', 'placeholder', 'claude', 'codex', 'gpt', 'llm',
]);

export class HelpReviewPromoteError extends Error {
  constructor(code, message, exitCode = 1) {
    super(message);
    this.name = 'HelpReviewPromoteError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

function usageError(message) {
  return new HelpReviewPromoteError('CLI_USAGE', message, 2);
}

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isHex64 = (value) => typeof value === 'string' && HEX64.test(value);
const isTimestamp = (value) => typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value));
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Deterministic JSON-like text with sorted object keys, for equivalence checks. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlain(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function unknownFields(object, allowed) {
  return Object.keys(object).filter((key) => !allowed.has(key));
}

const TOP_LEVEL_KEYS = new Set([
  'schema', 'version', 'createdAt', 'updatedAt', 'helpSource', 'policy',
  'reviewerOrder', 'articles', 'events', 'counters',
]);
const REQUIRED_TOP_LEVEL = [...TOP_LEVEL_KEYS];
const HELP_SOURCE_KEYS = new Set([
  'path', 'schema', 'version', 'sha256', 'semanticHash', 'articleCount', 'criticalCount',
]);
const POLICY_KEYS = new Set([
  'humanAttestationRequired', 'decisionRequiresHumanFlag', 'doesNotMutateHelpSource',
  'staleDecisionRule', 'note',
]);
const ENTRY_KEYS = new Set(['criticalSafety', 'articleDigestAtInit', 'decision', 'comments']);
const DECISION_KEYS = new Set([
  'decision', 'reviewer', 'humanAttestation', 'decidedAt', 'note', 'articleDigest', 'sourceVersion',
]);
const COMMENT_KEYS = new Set(['id', 'reviewer', 'at', 'text', 'articleDigest']);
const EVENT_KEYS = {
  decision_recorded: new Set([
    'seq', 'type', 'articleId', 'decision', 'reviewer', 'humanAttestation',
    'at', 'note', 'articleDigest', 'sourceVersion',
  ]),
  comment_added: new Set([
    'seq', 'type', 'articleId', 'commentId', 'reviewer', 'at', 'articleDigest',
  ]),
};

/**
 * Does a store's helpSource.path identify the current Help source file?
 * The canonical stored form is DEFAULT_SOURCE_PATH (relative to the repo root).
 * An absolute path or './'-prefixed relative path to the same file is accepted.
 */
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

function assertReviewer(value, fail, where) {
  if (typeof value !== 'string') fail('STORE_REVIEWER_INVALID', `${where} reviewer must be a string`);
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 120) fail('STORE_REVIEWER_INVALID', `${where} reviewer must be 2–120 characters`);
  if (CONTROL_CHARS.test(name)) fail('STORE_REVIEWER_INVALID', `${where} reviewer must not contain control characters`);
  if (PLACEHOLDER_REVIEWER_NAMES.has(name.toLowerCase())) {
    fail('STORE_REVIEWER_INVALID', `${where} reviewer is a placeholder name, not a named human`);
  }
  return name;
}

/**
 * Validate one parsed review store against the CURRENT read-only Help source.
 * Strict on purpose: only the exact v1 shape is accepted, all human-evidence
 * records must be self-consistent with the append-only event log, and unknown
 * top-level/nested fields are refused (a future schema bump must be refused,
 * never silently flattened into v1).
 *
 * Throws HelpReviewPromoteError (exit class 1) with a clear code + message.
 */
export function validateReviewStore(store, sourceInfo, label = 'review store') {
  const fail = (code, message) => { throw new HelpReviewPromoteError(code, `${label}: ${message}`, 1); };

  if (!isPlain(store)) fail('STORE_INVALID', 'a review store must be a JSON object');
  if (store.schema !== REVIEW_STATE_SCHEMA) {
    fail('STORE_SCHEMA_UNSUPPORTED',
      `schema ${JSON.stringify(store.schema ?? null)} is not ${REVIEW_STATE_SCHEMA}; missing/unknown/future schemas are refused`);
  }
  if (store.version !== STORE_VERSION) {
    fail('STORE_VERSION_UNSUPPORTED', `version ${JSON.stringify(store.version ?? null)} is not ${STORE_VERSION}`);
  }
  const extraTop = unknownFields(store, TOP_LEVEL_KEYS);
  if (extraTop.length) fail('STORE_UNKNOWN_FIELD', `unknown top-level field ${JSON.stringify(extraTop[0])}`);
  for (const key of REQUIRED_TOP_LEVEL) {
    if (!hasOwn(store, key)) fail('STORE_MISSING_FIELD', `missing top-level field "${key}"`);
  }
  for (const field of ['createdAt', 'updatedAt']) {
    if (!isTimestamp(store[field])) fail('STORE_INVALID', `${field} must be a parseable ISO timestamp`);
  }
  if (!sourceInfo || !sourceInfo.source || !Array.isArray(sourceInfo.source.articles)) {
    fail('HELP_SOURCE_INVALID', 'a loaded, valid Help source is required to validate a review store');
  }
  const source = sourceInfo.source;

  // ---- helpSource: must declare the CURRENT help source ------------------
  const helpSource = store.helpSource;
  if (!isPlain(helpSource)) fail('STORE_INVALID', 'helpSource must be an object');
  for (const key of unknownFields(helpSource, HELP_SOURCE_KEYS)) {
    fail('STORE_UNKNOWN_FIELD', `helpSource has unknown field ${JSON.stringify(key)}`);
  }
  for (const key of HELP_SOURCE_KEYS) {
    if (!hasOwn(helpSource, key)) fail('STORE_MISSING_FIELD', `helpSource.${key} is missing`);
  }
  if (helpSource.schema !== source.schema) {
    fail('STORE_SOURCE_MISMATCH', `helpSource.schema ${JSON.stringify(helpSource.schema)} is not the current Help source schema ${JSON.stringify(source.schema)}`);
  }
  if (helpSource.version !== source.version) {
    fail('STORE_SOURCE_MISMATCH', `helpSource.version ${JSON.stringify(helpSource.version)} is not the current Help source version ${JSON.stringify(source.version)}`);
  }
  if (!isHex64(helpSource.sha256) || helpSource.sha256 !== sourceInfo.sha256) {
    fail('STORE_SOURCE_MISMATCH', `helpSource.sha256 ${JSON.stringify(helpSource.sha256)} does not match the current Help source (${sourceInfo.sha256})`);
  }
  if (!isHex64(helpSource.semanticHash) || helpSource.semanticHash !== sourceInfo.semanticHash) {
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

  // ---- policy: this is review evidence input, never a gate --------------
  const policy = store.policy;
  if (!isPlain(policy)) fail('STORE_INVALID', 'policy must be an object');
  for (const key of unknownFields(policy, POLICY_KEYS)) {
    fail('STORE_UNKNOWN_FIELD', `policy has unknown field ${JSON.stringify(key)}`);
  }
  for (const key of ['humanAttestationRequired', 'decisionRequiresHumanFlag', 'doesNotMutateHelpSource']) {
    if (policy[key] !== true) fail('STORE_POLICY_INVALID', `policy.${key} must be true`);
  }
  for (const key of ['staleDecisionRule', 'note']) {
    if (typeof policy[key] !== 'string') fail('STORE_POLICY_INVALID', `policy.${key} must be a string`);
  }

  // ---- articles: exactly the current Help article set -------------------
  if (!isPlain(store.articles)) fail('STORE_INVALID', 'articles must be an object keyed by article id');
  const sourceById = new Map(source.articles.map((article) => [article.id, article]));
  const storeIds = Object.keys(store.articles);
  const missing = [...sourceById.keys()].filter((id) => !hasOwn(store.articles, id));
  const extra = storeIds.filter((id) => !sourceById.has(id));
  if (missing.length || extra.length) {
    fail('STORE_ARTICLES_MISMATCH',
      `articles must cover exactly the ${sourceById.size} current Help articles (missing=${JSON.stringify(missing)}, extra=${JSON.stringify(extra)})`);
  }

  let decisionCount = 0;
  let commentCount = 0;
  const commentIds = new Set();
  let maxCommentNumber = 0;
  const decisionByArticle = new Map();
  const commentsByArticle = new Map();

  for (const id of storeIds.slice().sort()) {
    const entry = store.articles[id];
    const sourceArticle = sourceById.get(id);
    if (!isPlain(entry)) fail('STORE_ARTICLE_INVALID', `articles[${JSON.stringify(id)}] must be an object`);
    for (const key of unknownFields(entry, ENTRY_KEYS)) {
      fail('STORE_UNKNOWN_FIELD', `articles[${JSON.stringify(id)}] has unknown field ${JSON.stringify(key)}`);
    }
    for (const key of ENTRY_KEYS) {
      if (!hasOwn(entry, key)) fail('STORE_MISSING_FIELD', `articles[${JSON.stringify(id)}].${key} is missing`);
    }
    if (typeof entry.criticalSafety !== 'boolean') {
      fail('STORE_ARTICLE_INVALID', `articles[${JSON.stringify(id)}].criticalSafety must be a boolean`);
    }
    if (entry.criticalSafety !== (sourceArticle.criticalSafety === true)) {
      fail('STORE_ARTICLE_MISMATCH', `articles[${JSON.stringify(id)}].criticalSafety does not match the current Help source`);
    }
    if (entry.articleDigestAtInit !== articleDigest(sourceArticle)) {
      fail('STORE_ARTICLE_MISMATCH', `articles[${JSON.stringify(id)}].articleDigestAtInit does not match the current article digest`);
    }
    if (!Array.isArray(entry.comments)) {
      fail('STORE_ARTICLE_INVALID', `articles[${JSON.stringify(id)}].comments must be an array`);
    }

    if (entry.decision !== null) {
      const decision = entry.decision;
      const where = `articles[${JSON.stringify(id)}].decision`;
      if (!isPlain(decision)) fail('STORE_DECISION_INVALID', `${where} must be null or an object`);
      for (const key of unknownFields(decision, DECISION_KEYS)) {
        fail('STORE_UNKNOWN_FIELD', `${where} has unknown field ${JSON.stringify(key)}`);
      }
      for (const key of ['decision', 'reviewer', 'humanAttestation', 'decidedAt', 'articleDigest']) {
        if (!hasOwn(decision, key)) fail('STORE_DECISION_INVALID', `${where}.${key} is missing`);
      }
      if (!REVIEW_DECISIONS.includes(decision.decision)) {
        fail('STORE_DECISION_INVALID', `${where}.decision ${JSON.stringify(decision.decision)} is not one of ${REVIEW_DECISIONS.join(', ')}`);
      }
      assertReviewer(decision.reviewer, fail, where);
      if (decision.humanAttestation !== true) {
        fail('STORE_ATTESTATION_REQUIRED', `${where}.humanAttestation must be the boolean true (a recorded human decision)`);
      }
      if (!isTimestamp(decision.decidedAt)) fail('STORE_DECISION_INVALID', `${where}.decidedAt must be a parseable ISO timestamp`);
      if (!isHex64(decision.articleDigest)) fail('STORE_DECISION_INVALID', `${where}.articleDigest must be a sha256 hex digest`);
      if (hasOwn(decision, 'note') && decision.note !== null && (typeof decision.note !== 'string' || decision.note.length > 4000)) {
        fail('STORE_DECISION_INVALID', `${where}.note must be null or a string of at most 4000 characters`);
      }
      if (hasOwn(decision, 'sourceVersion') && decision.sourceVersion !== null && typeof decision.sourceVersion !== 'string') {
        fail('STORE_DECISION_INVALID', `${where}.sourceVersion must be null or a string`);
      }
      decisionCount += 1;
      decisionByArticle.set(id, decision);
    }

    const seenComments = [];
    for (const comment of entry.comments) {
      const where = `articles[${JSON.stringify(id)}].comments`;
      if (!isPlain(comment)) fail('STORE_COMMENT_INVALID', `${where} entries must be objects`);
      for (const key of unknownFields(comment, COMMENT_KEYS)) {
        fail('STORE_UNKNOWN_FIELD', `${where} has unknown field ${JSON.stringify(key)}`);
      }
      for (const key of ['id', 'reviewer', 'at', 'text', 'articleDigest']) {
        if (!hasOwn(comment, key)) fail('STORE_COMMENT_INVALID', `${where} entry is missing "${key}"`);
      }
      if (typeof comment.id !== 'string' || !COMMENT_ID.test(comment.id)) {
        fail('STORE_COMMENT_INVALID', `${where} entry id ${JSON.stringify(comment.id)} must be c<positive integer>`);
      }
      if (commentIds.has(comment.id)) fail('STORE_COMMENT_INVALID', `${where} reuses comment id ${JSON.stringify(comment.id)}`);
      commentIds.add(comment.id);
      maxCommentNumber = Math.max(maxCommentNumber, Number(comment.id.slice(1)));
      assertReviewer(comment.reviewer, fail, `${where} entry ${JSON.stringify(comment.id)}`);
      if (!isTimestamp(comment.at)) fail('STORE_COMMENT_INVALID', `${where} entry ${JSON.stringify(comment.id)} at must be a parseable ISO timestamp`);
      if (typeof comment.text !== 'string' || !comment.text.trim() || comment.text.length > 4000) {
        fail('STORE_COMMENT_INVALID', `${where} entry ${JSON.stringify(comment.id)} text must be 1–4000 characters`);
      }
      if (!isHex64(comment.articleDigest)) {
        fail('STORE_COMMENT_INVALID', `${where} entry ${JSON.stringify(comment.id)} articleDigest must be a sha256 hex digest`);
      }
      commentCount += 1;
      seenComments.push(comment);
    }
    commentsByArticle.set(id, seenComments);
  }

  // ---- counters + append-only event log ---------------------------------
  const counters = store.counters;
  if (!isPlain(counters)) fail('STORE_INVALID', 'counters must be an object');
  for (const key of unknownFields(counters, new Set(['nextCommentId', 'nextEventSeq']))) {
    fail('STORE_UNKNOWN_FIELD', `counters has unknown field ${JSON.stringify(key)}`);
  }
  for (const key of ['nextCommentId', 'nextEventSeq']) {
    if (!Number.isInteger(counters[key]) || counters[key] < 1) {
      fail('STORE_COUNTERS_INVALID', `counters.${key} must be a positive integer`);
    }
  }
  if (!Array.isArray(store.events)) fail('STORE_INVALID', 'events must be an array');

  const seqs = new Set();
  let maxSeq = 0;
  let decisionEvents = 0;
  let commentEvents = 0;
  const latestDecisionEvent = new Map();
  const commentEventById = new Map();

  for (let index = 0; index < store.events.length; index += 1) {
    const event = store.events[index];
    const where = `events[${index}]`;
    if (!isPlain(event)) fail('STORE_EVENT_INVALID', `${where} must be an object`);
    if (!Number.isInteger(event.seq) || event.seq < 1) fail('STORE_EVENT_INVALID', `${where}.seq must be a positive integer`);
    if (seqs.has(event.seq)) fail('STORE_EVENT_INVALID', `${where}.seq ${event.seq} is duplicated`);
    seqs.add(event.seq);
    maxSeq = Math.max(maxSeq, event.seq);
    if (event.type !== 'decision_recorded' && event.type !== 'comment_added') {
      fail('STORE_EVENT_INVALID', `${where}.type ${JSON.stringify(event.type)} is not decision_recorded or comment_added`);
    }
    const allowed = EVENT_KEYS[event.type];
    for (const key of unknownFields(event, allowed)) {
      fail('STORE_UNKNOWN_FIELD', `${where} has unknown field ${JSON.stringify(key)}`);
    }
    if (typeof event.articleId !== 'string' || !hasOwn(store.articles, event.articleId)) {
      fail('STORE_EVENT_INVALID', `${where}.articleId is not a current Help article id`);
    }
    if (!isTimestamp(event.at)) fail('STORE_EVENT_INVALID', `${where}.at must be a parseable ISO timestamp`);
    if (!isHex64(event.articleDigest)) fail('STORE_EVENT_INVALID', `${where}.articleDigest must be a sha256 hex digest`);
    assertReviewer(event.reviewer, fail, where);
    if (event.type === 'decision_recorded') {
      for (const key of ['decision', 'humanAttestation']) {
        if (!hasOwn(event, key)) fail('STORE_EVENT_INVALID', `${where}.${key} is missing`);
      }
      if (!REVIEW_DECISIONS.includes(event.decision)) {
        fail('STORE_EVENT_INVALID', `${where}.decision ${JSON.stringify(event.decision)} is not one of ${REVIEW_DECISIONS.join(', ')}`);
      }
      if (event.humanAttestation !== true) {
        fail('STORE_ATTESTATION_REQUIRED', `${where}.humanAttestation must be the boolean true`);
      }
      if (hasOwn(event, 'note') && event.note !== null && (typeof event.note !== 'string' || event.note.length > 4000)) {
        fail('STORE_EVENT_INVALID', `${where}.note must be null or a string of at most 4000 characters`);
      }
      if (hasOwn(event, 'sourceVersion') && event.sourceVersion !== null && typeof event.sourceVersion !== 'string') {
        fail('STORE_EVENT_INVALID', `${where}.sourceVersion must be null or a string`);
      }
      decisionEvents += 1;
      latestDecisionEvent.set(event.articleId, event);
    } else {
      if (typeof event.commentId !== 'string' || !COMMENT_ID.test(event.commentId)) {
        fail('STORE_EVENT_INVALID', `${where}.commentId must be c<positive integer>`);
      }
      const key = `${event.articleId}\u0000${event.commentId}`;
      if (commentEventById.has(key)) fail('STORE_EVENT_INVALID', `${where} duplicates comment_added for ${event.commentId}`);
      commentEventById.set(key, event);
      commentEvents += 1;
    }
  }
  if (counters.nextEventSeq <= maxSeq) {
    fail('STORE_COUNTERS_INCONSISTENT', `counters.nextEventSeq ${counters.nextEventSeq} must be greater than the largest event seq ${maxSeq}`);
  }
  if (counters.nextCommentId <= maxCommentNumber) {
    fail('STORE_COUNTERS_INCONSISTENT', `counters.nextCommentId ${counters.nextCommentId} must be greater than the largest comment number ${maxCommentNumber}`);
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

  // Reviewer order is advisory, but every entry must be a real article id and unique.
  if (!Array.isArray(store.reviewerOrder)) fail('STORE_INVALID', 'reviewerOrder must be an array of article ids');
  const orderSeen = new Set();
  for (const id of store.reviewerOrder) {
    if (typeof id !== 'string' || !hasOwn(store.articles, id)) {
      fail('STORE_REVIEWER_ORDER_INVALID', `reviewerOrder entry ${JSON.stringify(id)} is not a current article id`);
    }
    if (orderSeen.has(id)) fail('STORE_REVIEWER_ORDER_INVALID', `reviewerOrder repeats ${JSON.stringify(id)}`);
    orderSeen.add(id);
  }

  return { decisions: decisionCount, comments: commentCount, events: store.events.length, decisionEvents, commentEvents };
}

/** Counts used in the dry-run report and the plan. */
export function summarizeEvidence(store) {
  let decisions = 0;
  let comments = 0;
  const decisionIds = [];
  for (const [id, entry] of Object.entries(store.articles ?? {})) {
    if (entry?.decision) { decisions += 1; decisionIds.push(id); }
    if (Array.isArray(entry?.comments)) comments += entry.comments.length;
  }
  return {
    decisions,
    decisionIds: decisionIds.sort(),
    comments,
    events: Array.isArray(store.events) ? store.events.length : 0,
  };
}

function decisionBrief(articleId, decision) {
  return {
    articleId,
    decision: decision.decision,
    reviewer: decision.reviewer,
    at: decision.decidedAt ?? null,
  };
}

function commentBrief(articleId, comment) {
  return { articleId, id: comment.id, reviewer: comment.reviewer, at: comment.at ?? null };
}

function eventBrief(event) {
  return {
    seq: event.seq, type: event.type, articleId: event.articleId,
    ...(event.type === 'decision_recorded' ? { decision: event.decision } : { commentId: event.commentId }),
  };
}

/**
 * Compare evidence between two already-validated stores.
 *  - additions: source evidence not present (equivalently) in target
 *  - targetOnly: target evidence not preserved (equivalently) in source
 *  - conflicts: a decision/comment/event that exists on both sides with the
 *    same identity (article / comment id / event seq) but different content
 */
export function analyzeEvidence(sourceStore, targetStore) {
  const additions = { decisions: [], comments: [], events: [] };
  const targetOnly = { decisions: [], comments: [], events: [] };
  const conflicts = [];

  for (const [id, entry] of Object.entries(sourceStore.articles)) {
    const sourceDecision = entry.decision;
    const targetDecision = targetStore.articles[id]?.decision ?? null;
    if (sourceDecision && !targetDecision) {
      additions.decisions.push(decisionBrief(id, sourceDecision));
    } else if (sourceDecision && targetDecision && canonical(sourceDecision) !== canonical(targetDecision)) {
      additions.decisions.push(decisionBrief(id, sourceDecision));
      targetOnly.decisions.push(decisionBrief(id, targetDecision));
      conflicts.push({
        kind: 'decision', articleId: id,
        target: decisionBrief(id, targetDecision), source: decisionBrief(id, sourceDecision),
      });
    } else if (!sourceDecision && targetDecision) {
      targetOnly.decisions.push(decisionBrief(id, targetDecision));
    }
  }

  const sourceComments = new Map();
  const targetComments = new Map();
  const sourceCommentKeys = new Set();
  const targetCommentKeys = new Set();
  for (const [id, entry] of Object.entries(sourceStore.articles)) {
    for (const comment of entry.comments) {
      sourceCommentKeys.add(`${id}\u0000${canonical(comment)}`);
      sourceComments.set(`${id}\u0000${comment.id}`, comment);
    }
  }
  for (const [id, entry] of Object.entries(targetStore.articles)) {
    for (const comment of entry.comments) {
      targetCommentKeys.add(`${id}\u0000${canonical(comment)}`);
      targetComments.set(`${id}\u0000${comment.id}`, comment);
    }
  }
  for (const [id, entry] of Object.entries(targetStore.articles)) {
    for (const comment of entry.comments) {
      const key = `${id}\u0000${canonical(comment)}`;
      if (sourceCommentKeys.has(key)) continue;
      targetOnly.comments.push(commentBrief(id, comment));
      const counterpart = sourceComments.get(`${id}\u0000${comment.id}`);
      if (counterpart) {
        conflicts.push({
          kind: 'comment', articleId: id, commentId: comment.id,
          target: commentBrief(id, comment), source: commentBrief(id, counterpart),
        });
      }
    }
  }
  for (const [id, entry] of Object.entries(sourceStore.articles)) {
    for (const comment of entry.comments) {
      const key = `${id}\u0000${canonical(comment)}`;
      if (!targetCommentKeys.has(key)) additions.comments.push(commentBrief(id, comment));
    }
  }

  const sourceEventKeys = new Set();
  const targetEventKeys = new Set();
  const sourceEventBySeq = new Map();
  for (const event of sourceStore.events) {
    sourceEventKeys.add(canonical(event));
    sourceEventBySeq.set(event.seq, event);
  }
  for (const event of targetStore.events) {
    targetEventKeys.add(canonical(event));
    if (!sourceEventKeys.has(canonical(event))) {
      targetOnly.events.push(eventBrief(event));
      const counterpart = sourceEventBySeq.get(event.seq);
      if (counterpart && canonical(counterpart) !== canonical(event)) {
        conflicts.push({
          kind: 'event', seq: event.seq,
          target: eventBrief(counterpart), source: eventBrief(event),
        });
      }
    }
  }
  for (const event of sourceStore.events) {
    if (!targetEventKeys.has(canonical(event))) additions.events.push(eventBrief(event));
  }

  return { additions, targetOnly, conflicts };
}

function additionTotal(additions) {
  return additions.decisions.length + additions.comments.length + additions.events.length;
}

function targetOnlyTotal(targetOnly) {
  return targetOnly.decisions.length + targetOnly.comments.length + targetOnly.events.length;
}

/**
 * Pure merge policy. `kind` is one of:
 *   copy     target has no evidence → write source store bytes verbatim
 *   merge    target evidence is fully preserved in source → add source evidence,
 *            keep target reviewerOrder (lossless, no backup needed)
 *   replace  explicit --replace → overwrite target with source bytes, backup first
 *   noop     nothing to do
 *   refused  target evidence is not preserved in source; requires --replace
 */
export function planPromotion(sourceStore, targetStore, { replace = false } = {}) {
  const sourceEvidence = summarizeEvidence(sourceStore);
  const targetEvidence = summarizeEvidence(targetStore);
  const { additions, targetOnly, conflicts } = analyzeEvidence(sourceStore, targetStore);
  const added = additionTotal(additions);
  const lost = targetOnlyTotal(targetOnly);
  const sourceHasEvidence = sourceEvidence.decisions + sourceEvidence.comments + sourceEvidence.events > 0;
  const targetHasEvidence = targetEvidence.decisions + targetEvidence.comments + targetEvidence.events > 0;
  const common = { sourceEvidence, targetEvidence, additions, targetOnly, conflicts, added, lost };

  if (!sourceHasEvidence && !targetHasEvidence) {
    return { ...common, kind: 'noop', backupRequired: false, reason: 'neither store contains any human review evidence; nothing to copy' };
  }
  if (!targetHasEvidence) {
    return {
      ...common, kind: 'copy', backupRequired: false,
      reason: 'target has no human review evidence; copy the source store bytes to the target',
    };
  }
  if (replace) {
    if (added === 0 && lost === 0) {
      return { ...common, kind: 'noop', backupRequired: false, reason: 'source and target evidence are equivalent; nothing to replace' };
    }
    return {
      ...common, kind: 'replace', backupRequired: true,
      reason: '--replace: overwrite target review evidence with the source store; the prior target bytes are backed up first',
    };
  }
  if (lost > 0) {
    return {
      ...common, kind: 'refused', backupRequired: false,
      code: 'TARGET_EVIDENCE_REQUIRES_REPLACE',
      message: `target has review evidence that the source store does not preserve `
        + `(target-only decisions=${targetOnly.decisions.length}, comments=${targetOnly.comments.length}, events=${targetOnly.events.length}); `
        + 'rerun with --replace to overwrite the target after a timestamped backup, or promote from the store that contains this evidence',
    };
  }
  if (added === 0) {
    return { ...common, kind: 'noop', backupRequired: false, reason: 'target already contains every source decision/comment/event; nothing to add' };
  }
  return {
    ...common, kind: 'merge', backupRequired: false,
    reason: 'every target decision/comment/event is preserved in the source; add the source evidence and keep the target reviewerOrder',
  };
}

/** Build the lossless merge result: source evidence + target reviewerOrder. */
export function buildMergedStore(sourceStore, targetStore) {
  const merged = JSON.parse(JSON.stringify(sourceStore));
  if (Array.isArray(targetStore.reviewerOrder) && targetStore.reviewerOrder.length > 0) {
    merged.reviewerOrder = [...targetStore.reviewerOrder];
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Filesystem plumbing: read/validate, backup, atomic write, verification
// ---------------------------------------------------------------------------

function readBytes(path, role) {
  const code = role === 'source' ? 'SOURCE_UNREADABLE' : 'TARGET_UNREADABLE';
  let stats;
  try { stats = statSync(path); } catch (error) {
    throw new HelpReviewPromoteError(code, `cannot read ${role} store ${path} (${error?.code ?? 'not found'})`, 1);
  }
  if (!stats.isFile()) throw new HelpReviewPromoteError(code, `${role} store ${path} is not a regular file`, 1);
  try { return readFileSync(path); } catch (error) {
    throw new HelpReviewPromoteError(code, `cannot read ${role} store ${path} (${error?.code ?? 'read error'})`, 1);
  }
}

function parseStoreBytes(bytes, path, role) {
  try { return JSON.parse(bytes.toString('utf8')); } catch {
    throw new HelpReviewPromoteError('STORE_INVALID_JSON', `${role} store ${path} is not valid JSON`, 1);
  }
}

function resolveEndpoints(fromInput, toInput) {
  const fromAbs = isAbsolute(fromInput) ? resolve(fromInput) : resolve(process.cwd(), fromInput);
  const toAbs = toInput === undefined
    ? resolve(REPO_ROOT, DEFAULT_STORE_PATH)
    : (isAbsolute(toInput) ? resolve(toInput) : resolve(process.cwd(), toInput));
  let fromPath;
  let toPath;
  try { fromPath = realpathSync(fromAbs); } catch (error) {
    throw new HelpReviewPromoteError('SOURCE_UNREADABLE', `cannot resolve --from store ${fromAbs} (${error?.code ?? 'not found'})`, 1);
  }
  try { toPath = realpathSync(toAbs); } catch (error) {
    throw new HelpReviewPromoteError('TARGET_UNREADABLE',
      `cannot resolve --to store ${toAbs} (${error?.code ?? 'not found'}); run "node scripts/help-review.mjs init" or pass an existing review store`, 1);
  }
  let fromStats;
  let toStats;
  try {
    fromStats = statSync(fromPath);
    toStats = statSync(toPath);
  } catch (error) {
    throw new HelpReviewPromoteError('STORE_UNREADABLE', `cannot stat review store (${error?.code ?? 'stat error'})`, 1);
  }
  if (!fromStats.isFile()) throw new HelpReviewPromoteError('SOURCE_UNREADABLE', `--from store ${fromPath} is not a regular file`, 1);
  if (!toStats.isFile()) throw new HelpReviewPromoteError('TARGET_UNREADABLE', `--to store ${toPath} is not a regular file`, 1);
  if (fromPath === toPath || (fromStats.dev === toStats.dev && fromStats.ino === toStats.ino)) {
    throw new HelpReviewPromoteError('FROM_EQUALS_TO',
      `--from and --to resolve to the same file (${fromPath}); refusing to overwrite the source store`, 2);
  }
  return { fromPath, toPath };
}

function backupStamp(date) {
  return date.toISOString().replace(/[-:.]/g, '');
}

/** The path a backup would use now (no file is created). */
function previewBackupPath(targetPath, date = new Date()) {
  const base = `${targetPath}.bak-${backupStamp(date)}`;
  if (!existsSync(base)) return base;
  for (let attempt = 2; attempt < 100; attempt += 1) {
    const candidate = `${base}-${attempt}`;
    if (!existsSync(candidate)) return candidate;
  }
  return `${base}-x`;
}

/** Write a 0600, exclusive, fsynced copy of the prior target bytes beside it. */
function createBackup(targetPath, bytes) {
  const base = `${targetPath}.bak-${backupStamp(new Date())}`;
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const candidate = attempt === 1 ? base : `${base}-${attempt}`;
    let fd = null;
    try {
      try { fd = openSync(candidate, 'wx', BACKUP_MODE); } catch (error) {
        if (error?.code === 'EEXIST') continue;
        throw error;
      }
      writeFileSync(fd, bytes);
      fchmodSync(fd, BACKUP_MODE);
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      const written = readFileSync(candidate);
      if (written.length !== bytes.length || !written.equals(bytes)) throw new Error('backup bytes differ from the prior target');
      return candidate;
    } catch (error) {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
      try { unlinkSync(candidate); } catch { /* ignore */ }
      if (error instanceof HelpReviewPromoteError) throw error;
      throw new HelpReviewPromoteError('BACKUP_WRITE_FAILED',
        `could not create backup ${candidate} (${error?.code ?? error?.message ?? 'write error'}); target was not written`, 1);
    }
  }
  throw new HelpReviewPromoteError('BACKUP_WRITE_FAILED', `could not find a free backup path beside ${targetPath}; target was not written`, 1);
}

/** Same-directory temp file + fsync + rename, preserving the target mode. */
function writeTargetAtomic(targetPath, bytes, mode) {
  const directory = dirname(targetPath);
  const temp = join(directory, `.${basename(targetPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = openSync(temp, 'wx', mode);
    writeFileSync(fd, bytes);
    fchmodSync(fd, mode);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(temp, targetPath);
  } catch (error) {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(temp); } catch { /* ignore */ }
    throw new HelpReviewPromoteError('TARGET_WRITE_FAILED',
      `could not write target store ${targetPath} atomically (${error?.code ?? error?.message ?? 'write error'})`, 1);
  }
  // Best-effort directory fsync so the rename itself is durable.
  try {
    const dirFd = openSync(directory, 'r');
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  } catch { /* not supported on every filesystem */ }
}

function verifyWrittenTarget(targetPath, intendedStore, intendedBytes) {
  let reloadedBytes;
  try { reloadedBytes = readFileSync(targetPath); } catch (error) {
    throw new HelpReviewPromoteError('TARGET_VERIFY_FAILED', `could not reload target store ${targetPath} after writing (${error?.code ?? 'read error'})`, 1);
  }
  if (!reloadedBytes.equals(intendedBytes)) {
    throw new HelpReviewPromoteError('TARGET_VERIFY_FAILED', `reloaded target store ${targetPath} bytes do not equal the intended store`, 1);
  }
  let reloaded;
  try { reloaded = JSON.parse(reloadedBytes.toString('utf8')); } catch {
    throw new HelpReviewPromoteError('TARGET_VERIFY_FAILED', `reloaded target store ${targetPath} is not valid JSON`, 1);
  }
  if (canonical(reloaded) !== canonical(intendedStore)) {
    throw new HelpReviewPromoteError('TARGET_VERIFY_FAILED', `reloaded target store ${targetPath} does not equal the intended store`, 1);
  }
}

// ---------------------------------------------------------------------------
// CLI parsing + report
// ---------------------------------------------------------------------------

const USAGE = `help-review-promote — copy recorded human Help review evidence into the repo review store.

Usage:
  node scripts/help-review-promote.mjs --from <user-store-path> [--to <repo-store>]
       [--dry-run] [--confirm] [--replace]
  node scripts/help-review-promote.mjs --help

--from <path>   REQUIRED. The packaged/user-local review store to read (never modified).
--to <path>     Repo review store to update. Default: ${DEFAULT_STORE_PATH}.
--dry-run       Preview only (this is also the default when --confirm is absent).
--confirm       Actually write the target. Cannot be combined with --dry-run.
--replace       Allow overwriting target review evidence the source does not preserve.
                Always writes a ${BACKUP_MODE.toString(8)} backup of the prior target bytes first.

Safety rules:
  * The source and target must be the exact ${REVIEW_STATE_SCHEMA} shape and must
    declare the CURRENT read-only Help source path, sha256 and semanticHash.
  * A target with no review evidence receives the source store bytes verbatim.
  * A non-empty target is only updated without --replace when every target
    decision/comment/event is preserved in the source (lossless merge; target
    reviewerOrder is kept). Otherwise the run is refused (exit 2).
  * Only already-recorded human decisions/comments/evidence are copied. This
    tool never adds a decision/attestation and never edits the Help source or
    sets reviewed:true, verifiedAt or verifiedBaseline. The coverage gate is
    not changed by promotion.
  * --from must not resolve to the same file as --to (symlinks/hard links included).

Exit codes: 0 ok / dry-run / no-op · 2 usage or guard refusal · 1 data/IO error.
Local only: no network, no credentials, no child process.

Examples (macOS packaged apps; run from the repo root):
  DEV="$HOME/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json"
  STABLE="$HOME/Library/Application Support/shall-control-center/data/help-review/help-review-state.v1.json"
  node scripts/help-review-promote.mjs --from "$DEV"                    # dry run (default)
  node scripts/help-review-promote.mjs --from "$DEV" --confirm          # write
  node scripts/help-review-promote.mjs --from "$STABLE" --confirm
`;

function parseCli(argv) {
  const options = { from: undefined, to: undefined, confirm: false, replace: false, dryRun: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = String(argv[index]);
    if (token === '--help' || token === '-h') { options.help = true; continue; }
    if (!token.startsWith('--') || token === '--') throw usageError(`unexpected argument ${JSON.stringify(token)}`);
    const body = token.slice(2);
    const eq = body.indexOf('=');
    const name = eq === -1 ? body : body.slice(0, eq);
    const inline = eq === -1 ? undefined : body.slice(eq + 1);
    if (name === 'confirm' || name === 'replace' || name === 'dry-run') {
      if (inline !== undefined) throw usageError(`--${name} does not take a value`);
      if (name === 'confirm') options.confirm = true;
      else if (name === 'replace') options.replace = true;
      else options.dryRun = true;
      continue;
    }
    if (name === 'from' || name === 'to') {
      let value = inline;
      if (value === undefined) {
        value = argv[index + 1];
        index += 1;
      }
      if (value === undefined || String(value) === '' || String(value).startsWith('--')) {
        throw usageError(`--${name} requires a path`);
      }
      options[name] = String(value);
      continue;
    }
    throw usageError(`unknown option --${name}`);
  }
  if (options.help) return options;
  if (options.from === undefined) throw usageError('--from <user-store-path> is required (there is no default user store path)');
  if (options.dryRun && options.confirm) throw usageError('--dry-run and --confirm are mutually exclusive');
  return options;
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function listDecisionBriefs(items, limit = 8) {
  const shown = items.slice(0, limit).map((item) => `${item.articleId} [${item.decision}]`);
  return `${shown.join(', ')}${items.length > limit ? `, … +${items.length - limit} more` : ''}`;
}

function listCommentBriefs(items, limit = 8) {
  const shown = items.slice(0, limit).map((item) => `${item.articleId}/${item.id}`);
  return `${shown.join(', ')}${items.length > limit ? `, … +${items.length - limit} more` : ''}`;
}

function conflictLine(conflict) {
  if (conflict.kind === 'decision') {
    return `decision conflict on ${conflict.articleId}: target ${conflict.target.decision} by ${JSON.stringify(conflict.target.reviewer)} at ${conflict.target.at} vs source ${conflict.source.decision} by ${JSON.stringify(conflict.source.reviewer)} at ${conflict.source.at}`;
  }
  if (conflict.kind === 'comment') {
    return `comment conflict on ${conflict.articleId}/${conflict.commentId}: target and source content differ`;
  }
  return `event conflict at seq ${conflict.seq}: target ${conflict.target.type} vs source ${conflict.source.type}`;
}

function planHeadline(plan) {
  switch (plan.kind) {
    case 'copy': return `copy — ${plan.reason}`;
    case 'merge': return `superset-merge — ${plan.reason}`;
    case 'replace': return `replace — ${plan.reason}`;
    case 'noop': return `no-op — ${plan.reason}`;
    case 'refused': return `REFUSED — ${plan.code}`;
    default: return plan.kind;
  }
}

function renderReport(context, outcome) {
  const { plan, fromPath, toPath, sourceInfo, options } = context;
  const source = plan.sourceEvidence;
  const target = plan.targetEvidence;
  const lines = [];
  if (outcome.status === 'noop' || (outcome.status === 'dry-run' && plan.kind === 'noop')) {
    lines.push('help-review-promote: NO-OP — nothing written');
  } else if (outcome.status === 'dry-run') lines.push('help-review-promote: DRY RUN — nothing written (pass --confirm to write)');
  else if (outcome.status === 'applied') lines.push('help-review-promote: APPLIED — target written');
  else lines.push('help-review-promote: REFUSED — nothing written');

  lines.push(`from: ${fromPath}`);
  lines.push(`to:   ${toPath}`);
  lines.push(`help source (read-only, validated): ${DEFAULT_SOURCE_PATH} sha256=${sourceInfo.sha256} semanticHash=${sourceInfo.semanticHash}`);
  lines.push(`evidence source: decisions=${source.decisions} comments=${source.comments} events=${source.events}`);
  lines.push(`evidence target: decisions=${target.decisions} comments=${target.comments} events=${target.events}`);
  lines.push(`plan: ${planHeadline(plan)}`);

  const changes = [];
  if (plan.kind === 'copy' || plan.kind === 'merge') {
    if (plan.additions.decisions.length) changes.push(`  + decisions ${plan.additions.decisions.length}: ${listDecisionBriefs(plan.additions.decisions)}`);
    if (plan.additions.comments.length) changes.push(`  + comments ${plan.additions.comments.length}: ${listCommentBriefs(plan.additions.comments)}`);
    if (plan.additions.events.length) changes.push(`  + events ${plan.additions.events.length}`);
  } else if (plan.kind === 'replace') {
    changes.push(`  ~ replace target evidence with the source store: decisions ${target.decisions}→${source.decisions}, comments ${target.comments}→${source.comments}, events ${target.events}→${source.events}`);
    if (plan.additions.decisions.length) changes.push(`  + source decisions ${plan.additions.decisions.length}: ${listDecisionBriefs(plan.additions.decisions)}`);
    if (plan.additions.comments.length) changes.push(`  + source comments ${plan.additions.comments.length}: ${listCommentBriefs(plan.additions.comments)}`);
    if (plan.additions.events.length) changes.push(`  + source events ${plan.additions.events.length}`);
    if (plan.targetOnly.decisions.length) changes.push(`  - target-only decisions ${plan.targetOnly.decisions.length}: ${listDecisionBriefs(plan.targetOnly.decisions)}`);
    if (plan.targetOnly.comments.length) changes.push(`  - target-only comments ${plan.targetOnly.comments.length}: ${listCommentBriefs(plan.targetOnly.comments)}`);
    if (plan.targetOnly.events.length) changes.push(`  - target-only events ${plan.targetOnly.events.length}`);
  }
  if (outcome.status === 'applied' || outcome.status === 'dry-run') {
    if (plan.kind === 'copy' || plan.kind === 'merge' || plan.kind === 'replace') {
      lines.push('changes:');
      lines.push(...(changes.length ? changes : ['  (none)']));
      lines.push(`evidence after: decisions=${source.decisions} comments=${source.comments} events=${source.events}`);
    } else {
      lines.push('changes: none');
    }
  } else if (outcome.status === 'noop') {
    lines.push('changes: none');
  } else {
    lines.push('changes: none (refused before writing)');
  }

  if (plan.kind === 'refused') {
    lines.push(`refusal: [${plan.code}] ${plan.message}`);
  }

  const hasConflict = plan.conflicts.length > 0;
  if (hasConflict) {
    lines.push(`conflicts: ${plan.conflicts.length}`);
    for (const conflict of plan.conflicts.slice(0, 12)) lines.push(`  - ${conflictLine(conflict)}`);
    if (plan.conflicts.length > 12) lines.push(`  … +${plan.conflicts.length - 12} more`);
  } else {
    lines.push('conflicts: none');
  }
  if (plan.kind === 'refused' || (plan.kind === 'replace' && plan.lost > 0)) {
    lines.push(`target-only evidence: decisions=${plan.targetOnly.decisions.length} comments=${plan.targetOnly.comments.length} events=${plan.targetOnly.events.length}`);
  }

  if (outcome.status === 'dry-run' && plan.backupRequired) {
    lines.push(`backup: would create ${outcome.backupPreviewPath} (mode ${BACKUP_MODE.toString(8)}; not created in dry run)`);
  } else if (outcome.status === 'applied' && outcome.backupPath) {
    lines.push(`backup: created ${outcome.backupPath} (mode ${BACKUP_MODE.toString(8)}; ${context.targetBytes.length} bytes; sha256=${sha256Hex(context.targetBytes)})`);
  } else {
    lines.push('backup: none');
  }

  if (plan.kind === 'replace') {
    lines.push('warning: --replace overwrites target review evidence that the source does not preserve; the prior target bytes are kept only in the backup.');
  }

  if (outcome.status === 'dry-run' && plan.kind !== 'noop') {
    lines.push('write: nothing written (dry run; re-run with --confirm to write)');
  } else if (outcome.status === 'applied') {
    lines.push(`write: wrote ${toPath} (${outcome.writtenBytes} bytes; sha256=${outcome.writtenSha256})`);
    lines.push('verify: reloaded target equals the intended store; --from store and Help source are unchanged by this tool');
    if (outcome.sourceChanged) lines.push('warning: the --from store changed after this tool read it; it was not written by this tool');
  } else {
    lines.push('write: nothing written');
  }

  lines.push('note: this only promotes already-recorded human review evidence. It does not mark the Help source reviewed, set verifiedAt/verifiedBaseline, or make the coverage gate green.');
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2), io = null) {
  const out = io?.stdout ?? ((text) => process.stdout.write(text));
  const err = io?.stderr ?? ((text) => process.stderr.write(text));
  try {
    const options = parseCli(argv);
    if (options.help) { out(USAGE); return 0; }

    const { fromPath, toPath } = resolveEndpoints(options.from, options.to);
    const sourceInfo = loadHelpSource(resolve(REPO_ROOT, DEFAULT_SOURCE_PATH));
    if (!sourceInfo.semanticHash) {
      throw new HelpReviewPromoteError('HELP_SOURCE_INVALID', 'could not compute the current Help source semanticHash; refusing to promote', 1);
    }
    const fromBytes = readBytes(fromPath, 'source');
    const toBytes = readBytes(toPath, 'target');
    const fromStore = parseStoreBytes(fromBytes, fromPath, 'source');
    const toStore = parseStoreBytes(toBytes, toPath, 'target');
    validateReviewStore(fromStore, sourceInfo, `source store ${fromPath}`);
    validateReviewStore(toStore, sourceInfo, `target store ${toPath}`);

    const plan = planPromotion(fromStore, toStore, { replace: options.replace });
    const context = { plan, fromPath, toPath, fromStore, toStore, fromBytes, targetBytes: toBytes, sourceInfo, options };

    if (plan.kind === 'refused') {
      out(renderReport(context, { status: 'refused' }));
      err(`help-review-promote: [${plan.code}] ${plan.message}\n`);
      return 2;
    }

    if (!options.confirm) {
      const backupPreviewPath = plan.backupRequired ? previewBackupPath(toPath) : null;
      out(renderReport(context, { status: 'dry-run', backupPreviewPath }));
      return 0;
    }

    if (plan.kind === 'noop') {
      out(renderReport(context, { status: 'noop' }));
      return 0;
    }

    // Confirm: re-read both inputs so the validated snapshot is still current.
    const fromNow = readBytes(fromPath, 'source');
    if (!fromNow.equals(fromBytes)) {
      throw new HelpReviewPromoteError('SOURCE_CHANGED', 'the --from store changed while promotion was being validated; re-run the dry run and confirm again', 1);
    }
    const targetNow = readBytes(toPath, 'target');
    if (!targetNow.equals(toBytes)) {
      throw new HelpReviewPromoteError('TARGET_CHANGED', 'the target store changed while promotion was being validated; re-run the dry run and confirm again', 1);
    }

    let intendedStore;
    let intendedBytes;
    if (plan.kind === 'merge') {
      intendedStore = buildMergedStore(fromStore, toStore);
      validateReviewStore(intendedStore, sourceInfo, 'merged target store');
      const preserved = analyzeEvidence(intendedStore, toStore);
      if (targetOnlyTotal(preserved.targetOnly) > 0) {
        throw new HelpReviewPromoteError('MERGE_VERIFICATION_FAILED', 'merged store would not preserve all target review evidence; nothing was written', 1);
      }
      intendedBytes = Buffer.from(`${JSON.stringify(intendedStore, null, 2)}\n`, 'utf8');
    } else {
      intendedStore = fromStore;
      intendedBytes = fromBytes;
    }

    const targetMode = statSync(toPath).mode & 0o777;
    let backupPath = null;
    if (plan.backupRequired) backupPath = createBackup(toPath, toBytes);

    writeTargetAtomic(toPath, intendedBytes, targetMode);
    verifyWrittenTarget(toPath, intendedStore, intendedBytes);

    let sourceChanged = false;
    try { sourceChanged = !readBytes(fromPath, 'source').equals(fromBytes); } catch { sourceChanged = true; }

    out(renderReport(context, {
      status: 'applied', backupPath, writtenBytes: intendedBytes.length,
      writtenSha256: sha256Hex(intendedBytes), sourceChanged,
    }));
    return 0;
  } catch (error) {
    if (error instanceof HelpReviewPromoteError) {
      err(`help-review-promote: [${error.code}] ${error.message}\n`);
      return error.exitCode ?? 1;
    }
    if (error instanceof HelpReviewError) {
      err(`help-review-promote: [${error.code}] ${error.message}\n`);
      return 1;
    }
    err(`help-review-promote: unexpected error: ${error?.stack ?? error}\n`);
    return 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (invokedPath && invokedPath === import.meta.url) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
