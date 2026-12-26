// WIRE-HELP-REVIEW-OWNER-API — owner-only HTTP surface for the existing
// docs/help review store (scripts/help-review.mjs).
//
// The Help source docs/help/shall-help.v1.json stays reviewed:false and keeps
// every critical verifiedAt/verifiedBaseline null. This module records NAMED
// HUMAN review evidence (decisions + comments) in the separate review store,
// exactly as the local CLI does. It never edits the Help source and never makes
// the Help coverage gate green: helpGate.ready is always false here.
//
// Routes (all instance-owner-only through the central auth gate; signed-out
// 401 auth/not-signed-in, signed-in non-owner 403 authz/route-not-wired):
//
//   GET  /api/v1/v7/help/review[?articleId=<id>]
//        Read-only progress + queue metadata (no full Help article content).
//        Strict query allowlist: only one optional articleId. Adds `article`
//        with its decision + commentThread when articleId is supplied.
//   POST /api/v1/v7/help/review/decisions
//        { articleId, decision: 'approve'|'reject'|'request-changes',
//          reviewer, humanAttestation: true, note?, expectedArticleDigest? }
//        Records one human decision bound to the CURRENT article digest.
//   POST /api/v1/v7/help/review/comments
//        { articleId, reviewer, text, expectedArticleDigest? }
//        Appends a reviewer comment. Comments never change review status.
//
// Guard rails:
//   * humanAttestation must be the JSON boolean true in the request body. It
//     is never inferred from the owner session, the environment, a header or
//     a truthy value ("true"/1/yes are refused). Missing/false is 400
//     help-review/human-attestation-required and writes nothing.
//   * reviewer is validated by the existing scripts/help-review.mjs guard
//     (2–120 chars, no control characters, no placeholder such as AI/bot).
//   * Strict JSON body: unknown fields, wrong types, malformed JSON, non-JSON
//     content types and bodies over HELP_REVIEW_BODY_MAX_BYTES are refused
//     before anything is written.
//   * The client clock is never consulted: `at` and `asOf` come from the
//     injected now() (app.js passes v7NowFn). `at` is NOT accepted in a body.
//   * Load fresh source + store on every request. Source/store paths are fixed
//     at app creation (createApp option helpReviewStorePath or
//     SHALL_HELP_REVIEW_STORE, resolved once); no request field can select a
//     path. No fallback path is ever used: if the configured/default store is
//     missing, unreadable, invalid, or unwritable, writes fail with 503
//     help-review/storage-unavailable and nothing is written elsewhere.
//   * Writes are serialized per store path in this process and replace the
//     store by an atomic same-directory rename. An optional expectedArticleDigest
//     gives an optimistic concurrency check: 409 help-review/article-changed
//     when the article no longer matches the digest the human reviewed.
//   * No network, no credentials, no timers, no child process, no Help source
//     mutation. The repository review store is the default in a source
//     checkout; tests must pass a temp copy via createApp({ helpReviewStorePath }).
//
// Store path (fixed at app creation, never request-derived):
//   override -> createApp({ helpReviewStorePath }) or SHALL_HELP_REVIEW_STORE
//              (resolved once; relative resolves against cwd at app creation).
//              An explicit override always wins and never falls back.
//   checkout -> <runtime-root>/docs/help/review/help-review-state.v1.json
//              (module-relative; the same file the CLI uses).
//   packaged -> <data-dir>/help-review/help-review-state.v1.json, where
//              data-dir is createApp's effective dataDir (in the bundled CLI
//              the existing SHALL_DATA_DIR=<state>/data). Only the packaged
//              layout <App>.app/Contents/Resources/runtime with the packager's
//              package-info.json selects this mode, so a source checkout can
//              never accidentally diverge from the CLI store.
// In packaged mode the app never writes inside the signed bundle. If the
// per-user store is absent it is initialized exactly once, byte-for-byte, from
// the bundled template <runtime-root>/docs/help/review/help-review-state.v1.json
// (validated: schema + helpSource sha256/semanticHash must match the bundled
// Help source). Seeding copies the pending template; it never invents a
// decision or auto-approves. Later updates keep the existing per-user store.
// Missing/invalid/mismatched templates fail closed with
// 503 help-review/storage-unavailable (store-template-missing / -invalid /
// -unreadable / -mismatch; store-seed-failed when the copy cannot be written).
// A read-only store still answers GET (store.writable:false) while POST is 503
// storage-unavailable {reason:'store-read-only'}. There is NO silent fallback
// to app-data/tmp outside the explicit packaged layout.
//
// Response schema (200):
//   { schema: 'shall.help.review.api.v1', version: 1, ok: true, asOf,
//     readOnly, helpSource:{path,schema,version,sha256,semanticHash,articleCount,
//     criticalCount,reviewed,sourceStatus}, helpGate, humanReview:{critical,all
//     (counts incl. reviewed=total-pending),allCriticalApproved}, nextArticleId,
//     reviewerOrder, articles[critical rows], otherArticles[non-critical rows],
//     events:{count,lastSeq}, policy:{humanAttestationRequired:true,
//     decisionRequiresHumanFlag:true,doesNotMutateHelpSource:true,
//     staleDecisionRule,note}, store:{path,writable,mode,note?},
//     mutation:{...}|null,
//     article:{ ...row, commentThread:[...] } (when requested/after write) }
// Error body: { schema, ok:false, code, error, field?, reason?, ... }.

import {
  accessSync, closeSync, constants, fsyncSync, linkSync, mkdirSync, openSync, readFileSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  DEFAULT_PREP_PATH, DEFAULT_SOURCE_PATH, DEFAULT_STORE_PATH, HelpReviewError, REPO_ROOT,
  articleById, articleDigest, computeProgress, loadHelpSource, loadPrep, loadReviewStore,
  recordComment, recordDecision,
} from '../../../scripts/help-review.mjs';

export const HELP_REVIEW_API_SCHEMA = 'shall.help.review.api.v1';
export const HELP_REVIEW_API_VERSION = 1;
export const HELP_REVIEW_BASE_PATH = '/api/v1/v7/help/review';
export const HELP_REVIEW_DECISIONS_PATH = `${HELP_REVIEW_BASE_PATH}/decisions`;
export const HELP_REVIEW_COMMENTS_PATH = `${HELP_REVIEW_BASE_PATH}/comments`;
export const HELP_REVIEW_BODY_MAX_BYTES = 32768;
export const HELP_REVIEW_ALLOWED_QUERY_KEYS = Object.freeze(['articleId']);
export const HELP_REVIEW_DECISIONS = Object.freeze(['approve', 'reject', 'request-changes']);
export const HELP_REVIEW_DECISION_FIELDS = Object.freeze([
  'articleId', 'decision', 'reviewer', 'humanAttestation', 'note', 'expectedArticleDigest',
]);
export const HELP_REVIEW_COMMENT_FIELDS = Object.freeze([
  'articleId', 'reviewer', 'text', 'expectedArticleDigest',
]);
export const HELP_REVIEW_PACKAGED_STORE_DIR = 'help-review';
export const HELP_REVIEW_PACKAGED_STORE_FILE = 'help-review-state.v1.json';
export const HELP_REVIEW_API_ROUTES = Object.freeze([
  Object.freeze({ method: 'GET', path: HELP_REVIEW_BASE_PATH, purpose: 'owner-only read-only human review progress/queue metadata (optional ?articleId=)' }),
  Object.freeze({ method: 'POST', path: HELP_REVIEW_DECISIONS_PATH, purpose: 'owner-only explicit named-human decision with humanAttestation:true; writes the temp/review store only' }),
  Object.freeze({ method: 'POST', path: HELP_REVIEW_COMMENTS_PATH, purpose: 'owner-only named-human comment append; never changes review status' }),
]);

const STORE_DEFAULT_STALE_RULE = 'A decision counts only while decision.articleDigest matches the current Help source article digest.';
const POLICY_NOTE = 'This API records named human review evidence only. It never edits the Help source and never sets reviewed:true, verifiedAt or verifiedBaseline.';
const PACKAGED_STORE_NOTE = 'Packaged app: decisions are saved in this per-user review store. They are not copied into the repository review store, CLI progress export or coverage gate.';
const REVIEWER_NAME_PATTERN = /[\u0000-\u001f\u007f]/;

export class HelpReviewApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'HelpReviewApiError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const apiError = (status, code, message, extra = {}) => new HelpReviewApiError(status, code, message, extra);

function storageUnavailable(reason) {
  return apiError(503, 'help-review/storage-unavailable',
    'the human review store is unavailable; nothing was written', { reason });
}

function sourceUnavailable(reason = 'source-unavailable') {
  return apiError(503, 'help-review/source-unavailable', 'the Help source is unavailable', { reason });
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function displayPath(absolutePath) {
  const rel = relative(REPO_ROOT, absolutePath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return absolutePath;
  return rel.split(sep).join('/');
}

function resolvePathOption(input) {
  // { configured, path|null } — null path with configured=true means the
  // option was supplied with an unusable type: fail closed for every request.
  if (input === undefined || input === null) return { configured: false, path: null };
  if (typeof input !== 'string') return { configured: true, path: null };
  const trimmed = input.trim();
  if (!trimmed) return { configured: false, path: null };
  return { configured: true, path: isAbsolute(trimmed) ? resolve(trimmed) : resolve(process.cwd(), trimmed) };
}

/**
 * True only for the macOS package layout the packager assembles:
 * <App>.app/Contents/Resources/runtime plus Contents/Info.plist and the
 * Contents/Resources/package-info.json that assemble-app writes. A source
 * checkout (or any other layout) never selects the packaged user-data store.
 */
export function isPackagedRuntimeRoot(runtimeRoot = REPO_ROOT) {
  const root = resolve(runtimeRoot);
  if (basename(root) !== 'runtime') return false;
  const resourcesDir = dirname(root);
  if (basename(resourcesDir) !== 'Resources') return false;
  const contentsDir = dirname(resourcesDir);
  if (basename(contentsDir) !== 'Contents') return false;
  try {
    return statSync(join(resourcesDir, 'package-info.json')).isFile()
      && statSync(join(contentsDir, 'Info.plist')).isFile();
  } catch { return false; }
}

/** Resolve paths ONCE at app creation. No request input ever reaches this. */
export function resolveHelpReviewPaths(options = {}) {
  const storeOption = resolvePathOption(options.helpReviewStorePath);
  const sourceOption = resolvePathOption(options.helpSourcePath);
  const dataDirOption = resolvePathOption(options.helpReviewDataDir);
  const packaged = isPackagedRuntimeRoot(REPO_ROOT);
  let storePath;
  let storeMode = 'repository';
  let templatePath = null;
  let storePathInvalid = false;
  if (storeOption.configured) {
    // Explicit option/env always wins, including an unusable value (fail closed).
    storeMode = 'configured';
    storePath = storeOption.path;
    storePathInvalid = storeOption.path === null;
  } else if (packaged) {
    storeMode = 'packaged-user-data';
    templatePath = resolve(REPO_ROOT, DEFAULT_STORE_PATH);
    if (dataDirOption.configured && dataDirOption.path) {
      storePath = join(dataDirOption.path, HELP_REVIEW_PACKAGED_STORE_DIR, HELP_REVIEW_PACKAGED_STORE_FILE);
    } else {
      // A packaged app must never fall back to writing inside its own bundle.
      storePath = null;
      storePathInvalid = true;
    }
  } else {
    storePath = resolve(REPO_ROOT, DEFAULT_STORE_PATH);
  }
  return {
    sourcePath: sourceOption.path ?? resolve(REPO_ROOT, DEFAULT_SOURCE_PATH),
    storePath,
    storeMode,
    templatePath,
    storeConfigured: storeOption.configured,
    storePathInvalid,
    prepPath: resolve(REPO_ROOT, DEFAULT_PREP_PATH),
  };
}

function readInjectedNow(now) {
  let raw;
  try { raw = typeof now === 'function' ? now() : now; } catch { throw apiError(500, 'help-review/internal-error', 'help review request failed'); }
  const date = raw instanceof Date ? raw : new Date(raw);
  if (!Number.isFinite(date.getTime())) throw apiError(500, 'help-review/internal-error', 'help review request failed');
  return date.toISOString();
}

function loadFreshSource(paths) {
  try {
    return loadHelpSource(paths.sourcePath);
  } catch (error) {
    const reason = error?.code === 'HELP_SOURCE_UNREADABLE' ? 'source-unreadable'
      : error?.code === 'HELP_SOURCE_INVALID_JSON' || error?.code === 'HELP_SOURCE_INVALID' ? 'source-invalid'
        : 'source-unavailable';
    throw sourceUnavailable(reason);
  }
}

function loadAdvisoryPrep(paths) {
  // Prep is advisory reviewer-order/human-check metadata only. A missing or
  // unreadable prep file must never block reading the review store.
  try { return loadPrep(paths.prepPath); } catch { return null; }
}

function storeIsWritable(storePath) {
  try {
    accessSync(storePath, constants.W_OK);
    accessSync(dirname(storePath), constants.W_OK);
    return true;
  } catch { return false; }
}

function inspectPackagedTemplate(paths, sourceInfo) {
  if (!paths.templatePath) throw storageUnavailable('store-template-missing');
  let stats;
  try { stats = statSync(paths.templatePath); } catch { throw storageUnavailable('store-template-missing'); }
  if (!stats.isFile()) throw storageUnavailable('store-template-missing');
  let template;
  try { template = loadReviewStore(paths.templatePath).store; } catch (error) {
    throw storageUnavailable(error?.code === 'STORE_INVALID' ? 'store-template-invalid' : 'store-template-unreadable');
  }
  const declared = isRecord(template.helpSource) ? template.helpSource : {};
  if (declared.sha256 !== sourceInfo.sha256 || declared.semanticHash !== sourceInfo.semanticHash) {
    throw storageUnavailable('store-template-mismatch');
  }
  return template;
}

/**
 * Seed the per-user packaged store from the bundled template. The bytes are
 * copied verbatim through a same-directory temp file + exclusive hard link:
 * a concurrent seeder can never overwrite an existing (or just-written) store.
 */
function seedPackagedStore(paths, sourceInfo) {
  inspectPackagedTemplate(paths, sourceInfo); // validate before writing anything
  let bytes;
  try { bytes = readFileSync(paths.templatePath); } catch { throw storageUnavailable('store-template-unreadable'); }
  const directory = dirname(paths.storePath);
  const tmp = join(directory, `.help-review-seed.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fd = null;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    fd = openSync(tmp, 'wx', 0o600);
    writeFileSync(fd, bytes);
    try { fsyncSync(fd); } catch { /* fsync is best effort */ }
    closeSync(fd);
    fd = null;
    try { linkSync(tmp, paths.storePath); } catch (error) {
      // EEXIST: another request/process seeded first. Keep that store untouched.
      if (error?.code !== 'EEXIST') throw error;
    }
  } catch {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    throw storageUnavailable('store-seed-failed');
  } finally {
    try { unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function loadFreshStore(paths, sourceInfo) {
  if (paths.storePathInvalid || !paths.storePath) throw storageUnavailable('store-path-invalid');
  const storePath = paths.storePath;
  let stats;
  try { stats = statSync(storePath); } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      if (paths.storeMode === 'packaged-user-data') {
        seedPackagedStore(paths, sourceInfo);
        try { stats = statSync(storePath); } catch { throw storageUnavailable('store-seed-failed'); }
      } else {
        throw storageUnavailable('store-missing');
      }
    } else {
      throw storageUnavailable('store-unreadable');
    }
  }
  if (!stats.isFile()) throw storageUnavailable('store-unreadable');
  let loaded;
  try { loaded = loadReviewStore(storePath); } catch (error) {
    throw storageUnavailable(error?.code === 'STORE_INVALID' ? 'store-invalid' : 'store-unreadable');
  }
  return { path: storePath, store: loaded.store, writable: storeIsWritable(storePath) };
}

function writeStoreAtomic(storePath, store) {
  // Serialize first so a serialization problem is not reported as storage loss.
  const text = `${JSON.stringify(store, null, 2)}\n`;
  let mode = 0o644;
  try { mode = statSync(storePath).mode & 0o777; } catch { /* keep default mode */ }
  const tmp = `${storePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fd = null;
  try {
    fd = openSync(tmp, 'wx', mode);
    writeFileSync(fd, text, 'utf8');
    try { fsyncSync(fd); } catch { /* fsync is best effort */ }
    closeSync(fd);
    fd = null;
    renameSync(tmp, storePath);
  } catch {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw storageUnavailable('store-write-failed');
  }
}

// Per-store-path promise queue: two concurrent POSTs both read the fresh store
// inside the serialized section, so neither can overwrite the other's event.
const storeWriteQueues = new Map();
function serializeStoreWrite(storePath, task) {
  const previous = storeWriteQueues.get(storePath) ?? Promise.resolve();
  const current = previous.then(task, task);
  const settled = current.then(() => undefined, () => undefined);
  storeWriteQueues.set(storePath, settled);
  settled.finally(() => {
    if (storeWriteQueues.get(storePath) === settled) storeWriteQueues.delete(storePath);
  });
  return current;
}

function withReviewedCounts(counts) {
  return { ...counts, reviewed: counts.total - counts.pending };
}

function buildArticleDetail(source, store, rowsById, articleId) {
  const row = rowsById.get(articleId) ?? null;
  if (!row) return null;
  const entry = store.articles?.[articleId] ?? null;
  const rawComments = Array.isArray(entry?.comments) ? entry.comments : [];
  const commentThread = rawComments.map((comment) => ({
    id: comment?.id ?? null,
    reviewer: comment?.reviewer ?? null,
    at: comment?.at ?? null,
    text: comment?.text ?? null,
    articleDigest: comment?.articleDigest ?? null,
    currentDigest: comment?.articleDigest === row.articleDigest,
  }));
  return { ...row, commentThread };
}

function buildReviewView(options) {
  const {
    sourceInfo, store, prep, asOf, storePath, storeWritable, storeMode = 'repository', articleId = null, mutation = null,
  } = options;
  const source = sourceInfo.source;
  const progress = computeProgress(store, {
    sourceInfo, prep, asOf, helpSourcePath: displayPath(sourceInfo.path),
  });
  const rowsById = new Map();
  for (const row of [...progress.articles, ...progress.otherArticles]) rowsById.set(row.id, row);
  const article = articleId ? buildArticleDetail(source, store, rowsById, articleId) : null;
  const events = Array.isArray(store.events) ? store.events : [];
  const staleRule = typeof store.policy?.staleDecisionRule === 'string' && store.policy.staleDecisionRule
    ? store.policy.staleDecisionRule : STORE_DEFAULT_STALE_RULE;
  const storeView = { path: displayPath(storePath), writable: storeWritable === true, mode: storeMode };
  if (storeMode === 'packaged-user-data') storeView.note = PACKAGED_STORE_NOTE;
  const view = {
    schema: HELP_REVIEW_API_SCHEMA,
    version: HELP_REVIEW_API_VERSION,
    ok: true,
    asOf,
    readOnly: mutation === null,
    mutation,
    helpSource: {
      ...progress.helpSource,
      reviewed: source.reviewed === true,
      sourceStatus: source.sourceStatus ?? null,
    },
    helpGate: progress.helpGate,
    humanReview: {
      critical: withReviewedCounts(progress.humanReview.critical),
      all: withReviewedCounts(progress.humanReview.all),
      allCriticalApproved: progress.humanReview.allCriticalApproved === true,
    },
    nextArticleId: progress.nextArticleId,
    reviewerOrder: progress.reviewerOrder,
    articles: progress.articles,
    otherArticles: progress.otherArticles,
    events: { count: events.length, lastSeq: events.length ? (events[events.length - 1]?.seq ?? 0) : 0 },
    policy: {
      humanAttestationRequired: true,
      decisionRequiresHumanFlag: true,
      doesNotMutateHelpSource: true,
      staleDecisionRule: staleRule,
      note: POLICY_NOTE,
    },
    store: storeView,
  };
  if (articleId) view.article = article;
  return view;
}

// ---------------------------------------------------------------------------
// Strict HTTP input parsing
// ---------------------------------------------------------------------------

function invalidField(field) {
  return apiError(400, 'help-review/invalid-field', 'a request field is missing or has the wrong type', { field });
}

function invalidQuery() {
  return apiError(400, 'help-review/invalid-query', 'query accepts only one optional articleId');
}

function parseReviewQuery(c) {
  let url;
  try { url = new URL(c.req.url); } catch { throw invalidQuery(); }
  for (const key of url.searchParams.keys()) {
    if (key !== 'articleId') throw invalidQuery();
  }
  const values = url.searchParams.getAll('articleId');
  if (values.length === 0) return { articleId: null };
  if (values.length > 1) throw invalidQuery();
  const articleId = values[0];
  if (typeof articleId !== 'string' || articleId.length === 0 || articleId.length > 200
    || /[\u0000-\u001f\u007f]/.test(articleId)) throw invalidQuery();
  return { articleId };
}

async function parseStrictBody(c, kind) {
  const mediaType = String(c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    throw apiError(415, 'help-review/invalid-content-type', 'Content-Type must be application/json');
  }
  let raw = '';
  try { raw = await c.req.text(); } catch {
    throw apiError(400, 'help-review/invalid-body', 'the request body could not be read');
  }
  if (typeof raw !== 'string') raw = '';
  if (Buffer.byteLength(raw, 'utf8') > HELP_REVIEW_BODY_MAX_BYTES) {
    throw apiError(413, 'help-review/body-too-large', `the request body must be at most ${HELP_REVIEW_BODY_MAX_BYTES} bytes`);
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    throw apiError(400, 'help-review/invalid-json', 'the request body must be valid JSON');
  }
  if (!isRecord(parsed)) {
    throw apiError(400, 'help-review/invalid-body', 'the request body must be a JSON object');
  }
  const allowed = kind === 'decision' ? HELP_REVIEW_DECISION_FIELDS : HELP_REVIEW_COMMENT_FIELDS;
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(parsed).filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) {
    const safe = unknown.find((key) => /^[A-Za-z0-9_]{1,40}$/.test(key));
    throw apiError(400, 'help-review/unknown-field', 'the body contains a field outside the allowlist', safe ? { field: safe } : {});
  }
  return parsed;
}

function readArticleId(body) {
  if (!hasOwn(body, 'articleId') || typeof body.articleId !== 'string' || body.articleId.length === 0
    || body.articleId.length > 200 || REVIEWER_NAME_PATTERN.test(body.articleId)) throw invalidField('articleId');
  return body.articleId;
}

function readReviewer(body) {
  if (!hasOwn(body, 'reviewer') || typeof body.reviewer !== 'string') throw invalidField('reviewer');
  return body.reviewer;
}

function readExpectedDigest(body) {
  if (!hasOwn(body, 'expectedArticleDigest')) return undefined;
  const value = body.expectedArticleDigest;
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw invalidField('expectedArticleDigest');
  return value;
}

function readDecisionBody(body) {
  const articleId = readArticleId(body);
  const reviewer = readReviewer(body);
  if (!hasOwn(body, 'decision') || typeof body.decision !== 'string' || !HELP_REVIEW_DECISIONS.includes(body.decision)) {
    throw apiError(400, 'help-review/invalid-decision', `decision must be one of ${HELP_REVIEW_DECISIONS.join(', ')}`, { field: 'decision' });
  }
  // Never infer this from the owner session, a header, or the environment.
  // Any value other than the JSON boolean true is refused, including "true" and 1.
  if (!hasOwn(body, 'humanAttestation') || body.humanAttestation !== true) {
    throw apiError(400, 'help-review/human-attestation-required',
      'humanAttestation:true is required from the named human reviewer; it is never inferred', { field: 'humanAttestation' });
  }
  if (hasOwn(body, 'note') && typeof body.note !== 'string') throw invalidField('note');
  return {
    articleId,
    decision: body.decision,
    reviewer,
    humanAttestation: true,
    note: hasOwn(body, 'note') ? body.note : undefined,
    expectedArticleDigest: readExpectedDigest(body),
  };
}

function readCommentBody(body) {
  const articleId = readArticleId(body);
  const reviewer = readReviewer(body);
  if (!hasOwn(body, 'text') || typeof body.text !== 'string') throw invalidField('text');
  return {
    articleId,
    reviewer,
    text: body.text,
    expectedArticleDigest: readExpectedDigest(body),
  };
}

// ---------------------------------------------------------------------------
// CLI error -> HTTP mapping (fixed codes/messages; no raw CLI text echoed)
// ---------------------------------------------------------------------------

const REVIEW_ERROR_RESPONSES = Object.freeze({
  ARTICLE_NOT_FOUND: { status: 404, code: 'help-review/article-not-found', message: 'no Help article with that id' },
  INVALID_DECISION: { status: 400, code: 'help-review/invalid-decision', message: 'decision must be one of approve, reject, request-changes' },
  REVIEWER_REQUIRED: { status: 400, code: 'help-review/reviewer-required', message: 'reviewer is required (the named human reviewer)' },
  REVIEWER_INVALID: { status: 400, code: 'help-review/reviewer-invalid', message: 'reviewer must be a 2–120 character name without control characters' },
  REVIEWER_NOT_HUMAN: { status: 400, code: 'help-review/reviewer-not-human', message: 'reviewer must be the named human reviewer, not a placeholder' },
  HUMAN_ATTESTATION_REQUIRED: { status: 400, code: 'help-review/human-attestation-required', message: 'humanAttestation:true is required from the named human reviewer; it is never inferred' },
  NOTE_TOO_LONG: { status: 400, code: 'help-review/note-too-long', message: 'note must be at most 4000 characters' },
  COMMENT_REQUIRED: { status: 400, code: 'help-review/comment-required', message: 'text is required' },
  COMMENT_TOO_LONG: { status: 400, code: 'help-review/comment-too-long', message: 'text must be at most 4000 characters' },
});

function respondError(c, error) {
  if (error instanceof HelpReviewApiError) {
    return c.json({ schema: HELP_REVIEW_API_SCHEMA, ok: false, code: error.code, error: error.message, ...error.extra },
      error.status, { 'cache-control': 'no-store' });
  }
  if (error instanceof HelpReviewError) {
    if (error.code === 'STORE_UNREADABLE' || error.code === 'STORE_INVALID') {
      const unavailable = storageUnavailable(error.code === 'STORE_INVALID' ? 'store-invalid' : 'store-unreadable');
      return c.json({ schema: HELP_REVIEW_API_SCHEMA, ok: false, code: unavailable.code, error: unavailable.message, ...unavailable.extra },
        503, { 'cache-control': 'no-store' });
    }
    const mapped = REVIEW_ERROR_RESPONSES[error.code];
    if (mapped) {
      return c.json({ schema: HELP_REVIEW_API_SCHEMA, ok: false, code: mapped.code, error: mapped.message },
        mapped.status, { 'cache-control': 'no-store' });
    }
  }
  return c.json({ schema: HELP_REVIEW_API_SCHEMA, ok: false, code: 'help-review/internal-error', error: 'help review request failed' },
    500, { 'cache-control': 'no-store' });
}

function methodNotAllowed(c, allow) {
  return c.json({
    schema: HELP_REVIEW_API_SCHEMA, ok: false, code: 'help-review/method-not-allowed',
    error: `method not allowed; allowed: ${allow}`,
  }, 405, { 'cache-control': 'no-store', allow });
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Register the owner-only Help review API.
 * deps: { helpSourcePath?, helpReviewStorePath?, now?, isOwner: (authContext|null)=>boolean }
 */
export function registerHelpReviewRoutes(app, deps = {}) {
  if (!app || typeof app.get !== 'function' || typeof app.post !== 'function' || typeof app.all !== 'function') {
    throw new TypeError('registerHelpReviewRoutes requires a Hono app with app.get/app.post/app.all');
  }
  const { now = () => new Date().toISOString(), isOwner } = deps ?? {};
  if (typeof isOwner !== 'function') throw new TypeError('registerHelpReviewRoutes requires an isOwner(authContext) function');
  const paths = resolveHelpReviewPaths(deps);

  // Defence in depth on top of the central auth gate. The app.js composite
  // admits a context-less request only when the auth gate is unconfigured
  // (legacy local single-owner mode); with auth configured the central gate
  // already answered 401 for a missing session and 403 for a non-owner.
  const ownerGate = (c) => {
    const ctx = c.get('authContext') ?? null;
    let owner = false;
    try { owner = isOwner(ctx) === true; } catch { owner = false; }
    if (owner) return null;
    return c.json({
      schema: HELP_REVIEW_API_SCHEMA, ok: false, code: 'authz/route-not-wired',
      error: 'help review is restricted to the instance owner',
    }, 403, { 'cache-control': 'no-store' });
  };

  app.get(HELP_REVIEW_BASE_PATH, (c) => {
    const denied = ownerGate(c);
    if (denied) return denied;
    try {
      const { articleId } = parseReviewQuery(c);
      const asOf = readInjectedNow(now);
      const sourceInfo = loadFreshSource(paths);
      const prep = loadAdvisoryPrep(paths);
      const { path: storePath, store, writable } = loadFreshStore(paths, sourceInfo);
      let targetArticleId = null;
      if (articleId !== null) {
        if (!articleById(sourceInfo.source, articleId)) {
          throw apiError(404, 'help-review/article-not-found', 'no Help article with that id');
        }
        targetArticleId = articleId;
      }
      const view = buildReviewView({
        sourceInfo, store, prep, asOf, storePath, storeWritable: writable, storeMode: paths.storeMode, articleId: targetArticleId,
      });
      return c.json(view, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return respondError(c, error);
    }
  });

  const parseExpectedDigest = (source, body) => {
    const article = articleById(source, body.articleId);
    if (!article) throw apiError(404, 'help-review/article-not-found', 'no Help article with that id');
    const currentDigest = articleDigest(article);
    if (body.expectedArticleDigest !== undefined && body.expectedArticleDigest !== currentDigest) {
      throw apiError(409, 'help-review/article-changed',
        'the Help article changed since it was read; reload it and review the current content',
        { expectedArticleDigest: body.expectedArticleDigest, currentArticleDigest: currentDigest });
    }
    return { article, currentDigest };
  };

  app.post(HELP_REVIEW_DECISIONS_PATH, async (c) => {
    const denied = ownerGate(c);
    if (denied) return denied;
    try {
      const raw = await parseStrictBody(c, 'decision');
      const body = readDecisionBody(raw);
      const view = await serializeStoreWrite(paths.storePath ?? 'invalid-store-path', () => {
        const asOf = readInjectedNow(now);
        const sourceInfo = loadFreshSource(paths);
        const prep = loadAdvisoryPrep(paths);
        const { path: storePath, store, writable } = loadFreshStore(paths, sourceInfo);
        if (!writable) throw storageUnavailable('store-read-only');
        parseExpectedDigest(sourceInfo.source, body);
        const next = recordDecision(store, {
          source: sourceInfo.source,
          articleId: body.articleId,
          decision: body.decision,
          reviewer: body.reviewer,
          humanAttestation: body.humanAttestation,
          note: body.note,
          at: asOf,
        });
        const event = next.events[next.events.length - 1];
        // Build the success view BEFORE replacing the store: a view failure
        // must not leave a recorded event behind with a 500 response.
        const view = buildReviewView({
          sourceInfo, store: next, prep, asOf, storePath, storeWritable: true, storeMode: paths.storeMode, articleId: body.articleId,
          mutation: { type: 'decision_recorded', articleId: body.articleId, eventSeq: event?.seq ?? null },
        });
        writeStoreAtomic(storePath, next);
        return view;
      });
      return c.json(view, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return respondError(c, error);
    }
  });

  app.post(HELP_REVIEW_COMMENTS_PATH, async (c) => {
    const denied = ownerGate(c);
    if (denied) return denied;
    try {
      const raw = await parseStrictBody(c, 'comment');
      const body = readCommentBody(raw);
      const view = await serializeStoreWrite(paths.storePath ?? 'invalid-store-path', () => {
        const asOf = readInjectedNow(now);
        const sourceInfo = loadFreshSource(paths);
        const prep = loadAdvisoryPrep(paths);
        const { path: storePath, store, writable } = loadFreshStore(paths, sourceInfo);
        if (!writable) throw storageUnavailable('store-read-only');
        parseExpectedDigest(sourceInfo.source, body);
        const next = recordComment(store, {
          source: sourceInfo.source,
          articleId: body.articleId,
          reviewer: body.reviewer,
          text: body.text,
          at: asOf,
        });
        const event = next.events[next.events.length - 1];
        const view = buildReviewView({
          sourceInfo, store: next, prep, asOf, storePath, storeWritable: true, storeMode: paths.storeMode, articleId: body.articleId,
          mutation: { type: 'comment_added', articleId: body.articleId, eventSeq: event?.seq ?? null, commentId: event?.commentId ?? null },
        });
        writeStoreAtomic(storePath, next);
        return view;
      });
      return c.json(view, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return respondError(c, error);
    }
  });

  // Explicit 405 for wrong methods on the three exact paths (all after the
  // real handlers so a matching method returns the response above first).
  app.all(HELP_REVIEW_BASE_PATH, (c) => methodNotAllowed(c, 'GET'));
  app.all(HELP_REVIEW_DECISIONS_PATH, (c) => methodNotAllowed(c, 'POST'));
  app.all(HELP_REVIEW_COMMENTS_PATH, (c) => methodNotAllowed(c, 'POST'));
}

export { buildReviewView as buildHelpReviewView };
