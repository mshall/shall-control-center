#!/usr/bin/env node
// Vanthor legacy-brand regression guard (workstream VANTHOR-BRAND-GUARD).
//
// Scans *tracked* repository text files for unintended occurrences of the
// retired product identity and its common casing/separator variants. It is
// dependency-free, offline, read-only and deterministic. A finding is either
// covered by a narrow, reviewed allowlist entry (exact file path, optional
// variant restriction, required review metadata) or reported as unallowed.
//
// Design constraints:
//   - `git ls-files -z` is the source of truth for tracked paths, so untracked
//     files, .git and node_modules can never contribute findings.
//   - Non-git fixtures fall back to a deterministic directory walk that skips
//     .git and node_modules and never follows symlinks.
//   - Binary files (known binary extension or NUL byte) and files above the
//     size cap are skipped and counted honestly in the JSON scan summary.
//   - Wildcard, directory, absolute and path-traversal allowlist entries are
//     rejected. An invalid, expired or unreadable allowlist fails closed
//     (exit 2) and no invalid entry can allow a finding.
//   - JSON output contains no timestamps or absolute paths and sorts every
//     list, so two runs over identical inputs are byte-identical.
//
// The retired brand words are assembled from fragments below so this guard
// does not need to allowlist itself; editing it to embed the literal form
// would surface as an unallowed finding like any other new occurrence.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GUARD_SCHEMA = 'shall.legacy-branding-guard.v1';
export const ALLOWLIST_SCHEMA = 'shall.legacy-branding-allowlist.v1';
export const DEFAULT_ALLOWLIST_PATH = 'scripts/branding/allowlist.json';
export const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;

// Variant ids describe the *shape* of a match; they deliberately do not repeat
// the retired brand words, so an allowlist can narrow a file to one shape
// without embedding brand literals itself.
export const VARIANT_IDS = Object.freeze([
  'spaced',
  'pascal',
  'kebab',
  'snake',
  'camel',
  'upper-snake',
  'other',
]);

export const ALLOWLIST_CATEGORIES = Object.freeze([
  'historical-evidence',
  'migration',
  'security-exception',
  'compatibility-fixture',
  'guard-self-test',
  'other-reviewed',
]);

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../..');

const BRAND_PARTS = Object.freeze(['Shall', 'Control', 'Center']);
const LEGACY_BRAND_SOURCE =
  `(?<![A-Za-z0-9])${BRAND_PARTS[0]}[ \\t_-]*${BRAND_PARTS[1]}[ \\t_-]*${BRAND_PARTS[2]}(?![A-Za-z0-9])`;

const BINARY_EXTENSIONS = new Set([
  '7z', 'a', 'aab', 'apk', 'avi', 'bin', 'bmp', 'bz2', 'class', 'dat', 'db',
  'dll', 'dmg', 'dylib', 'eot', 'exe', 'gif', 'gz', 'icns', 'ico', 'jar',
  'jpeg', 'jpg', 'mov', 'mp3', 'mp4', 'o', 'ogg', 'otf', 'pdf', 'png', 'pyc',
  'rar', 'so', 'sqlite', 'sqlite3', 'tar', 'tgz', 'ttf', 'wav', 'webm', 'webp',
  'wasm', 'woff', 'woff2', 'xz', 'zip',
]);

const ALLOWLIST_TOP_LEVEL_KEYS = new Set(['schema', 'entries']);
const ALLOWLIST_ENTRY_KEYS = new Set([
  'id',
  'path',
  'category',
  'variant',
  'reason',
  'owner',
  'risk',
  'migrationStrategy',
  'reviewCondition',
  'expires',
]);
const REQUIRED_TEXT_FIELDS = Object.freeze({
  owner: 2,
  reason: 8,
  risk: 8,
  migrationStrategy: 8,
  reviewCondition: 8,
});

export class UsageError extends Error {}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

export function usageText() {
  return [
    'Vanthor legacy-brand regression guard — dependency-free, local, read-only.',
    '',
    'Usage:',
    '  node scripts/branding/check-legacy-branding.mjs [options]',
    '',
    'Options:',
    '  --check          strict: exit 1 when unallowed legacy-brand findings remain',
    '                   (the default for summary and JSON modes)',
    '  --json           print the deterministic JSON report on stdout',
    '  --list           list every finding (path:line:column, variant, match);',
    '                   report-only (exit 0) unless --check is also passed',
    '  --root <dir>     scan another checkout or temp fixture (default: this repo)',
    '  --allowlist <p>  allowlist path resolved against --root',
    `                   (default: ${DEFAULT_ALLOWLIST_PATH})`,
    '  --help           show this help and exit',
    '',
    'Exit codes:',
    '  0  no unallowed findings (allowlisted findings may remain), or --list without --check',
    '  1  unallowed legacy-brand findings remain',
    '  2  usage error or invalid / expired / unreadable allowlist (fail closed)',
    '',
    'Scans tracked text files only (git ls-files -z). A non-git directory fixture falls',
    'back to a deterministic walk that skips .git and node_modules and never follows',
    'symlinks. Binary or oversized files are skipped and counted in the report.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export function createLegacyBrandRegex() {
  return new RegExp(LEGACY_BRAND_SOURCE, 'gi');
}

export function classifyVariant(matched) {
  if (/[ \t]/.test(matched)) return 'spaced';
  if (matched.includes('-')) return 'kebab';
  if (matched.includes('_')) {
    const upper = matched === matched.toUpperCase() && matched !== matched.toLowerCase();
    return upper ? 'upper-snake' : 'snake';
  }
  const first = matched[0];
  const firstIsUpper = first === first.toUpperCase() && first !== first.toLowerCase();
  const hasUpperAfterFirst = /[A-Z]/.test(matched.slice(1));
  const allUpper = matched === matched.toUpperCase() && matched !== matched.toLowerCase();
  if (allUpper) return 'other';
  if (firstIsUpper) return hasUpperAfterFirst ? 'pascal' : 'other';
  return hasUpperAfterFirst ? 'camel' : 'other';
}

/**
 * Return every legacy-brand match in one text blob with 1-based line/column.
 * The regex can only consume non-newline separators, so matches never span
 * lines and the line/column sweep is linear in file size.
 */
export function scanText(text) {
  const regex = createLegacyBrandRegex();
  const matches = [];
  let line = 1;
  let lineStart = 0;
  let cursor = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    for (let index = cursor; index < match.index; index += 1) {
      if (text.charCodeAt(index) === 10) {
        line += 1;
        lineStart = index + 1;
      }
    }
    cursor = match.index;
    matches.push({
      line,
      column: match.index - lineStart + 1,
      variant: classifyVariant(match[0]),
      match: match[0],
    });
  }
  return matches;
}

// ---------------------------------------------------------------------------
// Tracked path discovery
// ---------------------------------------------------------------------------

function listTrackedPaths(root) {
  const git = spawnSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (git.status === 0) {
    return {
      source: 'git-ls-files',
      trackedOnly: true,
      paths: git.stdout.split('\0').filter(Boolean).sort(compareStrings),
    };
  }
  return { source: 'directory-walk', trackedOnly: false, paths: walkPaths(root) };
}

function walkPaths(root) {
  const paths = [];
  const visit = (dirAbs, dirRel) => {
    let entries;
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      // Never descend into VCS metadata or dependency trees. In a git checkout
      // `git ls-files` is used instead and untracked files are excluded there.
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        paths.push(rel);
        continue;
      }
      if (entry.isDirectory()) {
        visit(path.join(dirAbs, entry.name), rel);
        continue;
      }
      if (entry.isFile()) paths.push(rel);
    }
  };
  visit(root, '');
  return paths.sort(compareStrings);
}

// ---------------------------------------------------------------------------
// Allowlist validation (strict, fail closed)
// ---------------------------------------------------------------------------

function displayPath(rootAbs, absPath) {
  const rel = path.relative(rootAbs, absPath);
  if (rel === '') return '.';
  if (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return absPath.split(path.sep).join('/');
}

function validateAllowlistEntryPath(value, rootAbs, allowlistAbs) {
  if (typeof value !== 'string' || value.trim() === '') {
    return 'must be a non-empty repo-relative file path';
  }
  if (value !== value.trim()) return 'must not have leading or trailing whitespace';
  if (value.includes('\\')) return 'must use forward slashes';
  if (value.includes('\0')) return 'must not contain NUL bytes';
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) {
    return 'must be repo-relative (absolute paths are not allowed)';
  }
  if (/[*?[\]{}]/.test(value)) {
    return 'wildcards/globs are not allowed — list one exact file path';
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return 'must be a normalized repo-relative file path without blank, "." or ".." segments';
  }
  if (path.posix.normalize(value) !== value) {
    return 'must be a normalized repo-relative file path';
  }
  const abs = path.resolve(rootAbs, value);
  if (abs !== rootAbs && !abs.startsWith(`${rootAbs}${path.sep}`)) {
    return 'path escapes the repository root';
  }
  if (abs === allowlistAbs) return 'the allowlist file cannot allowlist itself';
  let stats;
  try {
    stats = lstatSync(abs);
  } catch {
    return `path does not exist: ${value}`;
  }
  if (stats.isSymbolicLink()) {
    return 'symlinks are not allowlistable; list the real regular file';
  }
  if (stats.isDirectory()) {
    return 'directories are not allowlistable; list each exact file';
  }
  if (!stats.isFile()) return 'path is not a regular file';
  return null;
}

function validateAllowlist(parsed, { rootAbs, allowlistAbs, today }) {
  const errors = [];
  const validEntries = [];
  const expiredEntries = [];
  let rawEntryCount = 0;

  const addError = (code, entryIndex, entryId, field, message) => {
    errors.push({ code, entryIndex, entryId, field, message });
  };

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    addError('allowlist-schema', null, null, null, 'allowlist root must be a JSON object with schema and entries');
    return { validEntries, errors, expiredEntries, rawEntryCount };
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWLIST_TOP_LEVEL_KEYS.has(key)) {
      addError('allowlist-unknown-field', null, null, key, `unknown top-level field "${key}"`);
    }
  }
  if (parsed.schema !== ALLOWLIST_SCHEMA) {
    addError('allowlist-schema', null, null, 'schema', `schema must equal "${ALLOWLIST_SCHEMA}"`);
  }
  if (!Array.isArray(parsed.entries)) {
    addError('allowlist-schema', null, null, 'entries', 'entries must be an array of reviewed allowlist entries');
    return { validEntries, errors, expiredEntries, rawEntryCount };
  }
  rawEntryCount = parsed.entries.length;

  const seenIds = new Set();
  parsed.entries.forEach((raw, index) => {
    const entryId = raw && typeof raw === 'object' && typeof raw.id === 'string' ? raw.id : null;
    const errorCountBefore = errors.length;
    const fail = (code, field, message) => addError(code, index, entryId, field, message);

    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('allowlist-entry', null, 'entry must be a JSON object');
      return;
    }

    for (const key of Object.keys(raw)) {
      if (!ALLOWLIST_ENTRY_KEYS.has(key)) {
        fail('allowlist-unknown-field', key, `unknown field "${key}"`);
      }
    }

    // id: stable reviewed identifier, also used in finding attribution.
    if (typeof raw.id !== 'string' || !/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/.test(raw.id) || raw.id.length < 2 || raw.id.length > 48) {
      fail('allowlist-field', 'id', 'id must be an uppercase identifier such as BG-001 (2-48 characters)');
    } else if (seenIds.has(raw.id)) {
      fail('allowlist-duplicate', 'id', `duplicate allowlist id "${raw.id}"`);
    } else {
      seenIds.add(raw.id);
    }

    // path / location: one exact existing regular file, no globs or directories.
    const pathProblem = validateAllowlistEntryPath(raw.path, rootAbs, allowlistAbs);
    if (pathProblem) fail('allowlist-path', 'path', pathProblem);

    if (typeof raw.category !== 'string' || !ALLOWLIST_CATEGORIES.includes(raw.category)) {
      fail('allowlist-field', 'category', `category must be one of: ${ALLOWLIST_CATEGORIES.join(', ')}`);
    }

    if (raw.variant !== undefined) {
      if (typeof raw.variant !== 'string' || !VARIANT_IDS.includes(raw.variant)) {
        fail('allowlist-field', 'variant', `variant must be one of: ${VARIANT_IDS.join(', ')}`);
      }
    }

    // Every reviewed entry must carry owner, reason, risk, migration strategy
    // and a review condition. This blocks "temporary" empty exemptions.
    for (const [field, minimumLength] of Object.entries(REQUIRED_TEXT_FIELDS)) {
      const value = raw[field];
      if (typeof value !== 'string' || value.trim().length < minimumLength) {
        fail(
          'allowlist-field',
          field,
          `${field} must be a reviewed string of at least ${minimumLength} non-whitespace characters`,
        );
      }
    }

    let expired = false;
    if (raw.expires !== undefined) {
      if (typeof raw.expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.expires)) {
        fail('allowlist-field', 'expires', 'expires must be an ISO calendar date (YYYY-MM-DD)');
      } else {
        const parsedDate = new Date(`${raw.expires}T00:00:00Z`);
        const roundTrip = Number.isNaN(parsedDate.getTime()) ? null : parsedDate.toISOString().slice(0, 10);
        if (roundTrip !== raw.expires) {
          fail('allowlist-field', 'expires', 'expires must be a real ISO calendar date (YYYY-MM-DD)');
        } else if (raw.expires < today) {
          expired = true;
          fail('allowlist-expired', 'expires', `expired on ${raw.expires} (today is ${today}); re-review or remove the entry`);
        }
      }
    }

    if (expired) {
      expiredEntries.push({ entryIndex: index, entryId });
      return;
    }
    if (errors.length !== errorCountBefore) return;

    validEntries.push({
      id: raw.id,
      path: raw.path,
      category: raw.category,
      variant: raw.variant ?? null,
      reason: raw.reason,
      owner: raw.owner,
      risk: raw.risk,
      migrationStrategy: raw.migrationStrategy,
      reviewCondition: raw.reviewCondition,
      expires: raw.expires ?? null,
      entryIndex: index,
    });
  });

  return { validEntries, errors, expiredEntries, rawEntryCount };
}

// ---------------------------------------------------------------------------
// Core evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate the guard without printing. Returns the deterministic report and
 * (internal) valid allowlist entry map used by --list for owner/reason text.
 */
export function evaluateGuard({
  root = DEFAULT_ROOT,
  allowlistPath = null,
  maxFileBytes = MAX_TEXT_FILE_BYTES,
  today = utcToday(),
} = {}) {
  const rootAbs = path.resolve(root);
  let rootStats;
  try {
    rootStats = lstatSync(rootAbs);
  } catch {
    throw new UsageError(`root does not exist: ${root}`);
  }
  if (!rootStats.isDirectory()) throw new UsageError(`root is not a directory: ${root}`);

  const allowlistAbs = allowlistPath
    ? path.resolve(rootAbs, allowlistPath)
    : path.join(rootAbs, DEFAULT_ALLOWLIST_PATH);
  const allowlistDisplay = displayPath(rootAbs, allowlistAbs);

  const errors = [];
  let allowlistHash = null;
  let validation = { validEntries: [], errors: [], expiredEntries: [], rawEntryCount: 0 };
  let allowlistBuffer = null;
  try {
    allowlistBuffer = readFileSync(allowlistAbs);
  } catch {
    errors.push({
      code: 'allowlist-unreadable',
      entryIndex: null,
      entryId: null,
      field: null,
      message: `allowlist file is missing or unreadable: ${allowlistDisplay}`,
    });
  }
  if (allowlistBuffer !== null) {
    allowlistHash = createHash('sha256').update(allowlistBuffer).digest('hex');
    let parsed = null;
    let parseError = null;
    try {
      parsed = JSON.parse(allowlistBuffer.toString('utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      parseError = error.message;
    }
    if (parseError !== null) {
      errors.push({
        code: 'allowlist-json',
        entryIndex: null,
        entryId: null,
        field: null,
        message: `allowlist file is not valid JSON: ${parseError}`,
      });
    } else {
      validation = validateAllowlist(parsed, { rootAbs, allowlistAbs, today });
      errors.push(...validation.errors);
    }
  }

  const entriesByPath = new Map();
  for (const entry of validation.validEntries) {
    if (!entriesByPath.has(entry.path)) entriesByPath.set(entry.path, []);
    entriesByPath.get(entry.path).push(entry);
  }

  const { source, trackedOnly, paths } = listTrackedPaths(rootAbs);
  const skipped = { binary: 0, large: 0, symlink: 0, nonRegular: 0, missing: 0, unreadable: 0, outsideRoot: 0 };
  let filesScanned = 0;
  const findings = [];

  for (const rel of paths) {
    const abs = path.resolve(rootAbs, rel);
    if (abs !== rootAbs && !abs.startsWith(`${rootAbs}${path.sep}`)) {
      skipped.outsideRoot += 1;
      continue;
    }
    let stats;
    try {
      stats = lstatSync(abs);
    } catch {
      skipped.missing += 1;
      continue;
    }
    if (stats.isSymbolicLink()) {
      skipped.symlink += 1;
      continue;
    }
    if (!stats.isFile()) {
      skipped.nonRegular += 1;
      continue;
    }
    const extension = path.extname(rel).slice(1).toLowerCase();
    if (BINARY_EXTENSIONS.has(extension)) {
      skipped.binary += 1;
      continue;
    }
    if (stats.size > maxFileBytes) {
      skipped.large += 1;
      continue;
    }
    let buffer;
    try {
      buffer = readFileSync(abs);
    } catch {
      skipped.unreadable += 1;
      continue;
    }
    if (buffer.length > maxFileBytes) {
      skipped.large += 1;
      continue;
    }
    if (buffer.includes(0)) {
      skipped.binary += 1;
      continue;
    }
    filesScanned += 1;
    const text = buffer.toString('utf8');
    for (const match of scanText(text)) {
      const candidates = entriesByPath.get(rel) ?? [];
      const hit = candidates.find((entry) => entry.variant === null || entry.variant === match.variant) ?? null;
      findings.push({
        path: rel,
        line: match.line,
        column: match.column,
        variant: match.variant,
        match: match.match,
        allowlisted: hit !== null,
        allowlistId: hit === null ? null : hit.id,
      });
      if (hit !== null) hit.matched = true;
    }
  }

  findings.sort((a, b) => (
    compareStrings(a.path, b.path)
    || a.line - b.line
    || a.column - b.column
    || compareStrings(a.variant, b.variant)
    || compareStrings(a.match, b.match)
  ));

  const variants = {};
  for (const id of VARIANT_IDS) variants[id] = 0;
  const allowlistedByVariant = {};
  for (const id of VARIANT_IDS) allowlistedByVariant[id] = 0;
  const allowedCategoryCounts = {};
  for (const category of ALLOWLIST_CATEGORIES) allowedCategoryCounts[category] = 0;
  const filesWithFindings = new Set();
  const filesWithUnallowedFindings = new Set();
  let allowlistedCount = 0;
  let unallowedCount = 0;
  const matchedEntries = new Set(validation.validEntries.filter((entry) => entry.matched).map((entry) => entry.id));
  for (const entry of validation.validEntries) {
    if (matchedEntries.has(entry.id)) allowedCategoryCounts[entry.category] += 1;
  }
  for (const finding of findings) {
    variants[finding.variant] += 1;
    filesWithFindings.add(finding.path);
    if (finding.allowlisted) {
      allowlistedCount += 1;
      allowlistedByVariant[finding.variant] += 1;
    } else {
      unallowedCount += 1;
      filesWithUnallowedFindings.add(finding.path);
    }
  }
  const unusedEntryIds = validation.validEntries
    .filter((entry) => !matchedEntries.has(entry.id))
    .map((entry) => entry.id)
    .sort(compareStrings);

  const summary = {
    filesListed: paths.length,
    filesScanned,
    filesWithFindings: filesWithFindings.size,
    filesWithUnallowedFindings: filesWithUnallowedFindings.size,
    findings: findings.length,
    allowlisted: allowlistedCount,
    unallowed: unallowedCount,
    variants,
    allowlistedByVariant,
    allowlistEntries: validation.validEntries.length,
    allowlistMatchedEntries: matchedEntries.size,
    allowlistUnusedEntries: unusedEntryIds.length,
    allowlistCategories: allowedCategoryCounts,
    allowlistErrors: errors.length,
    expiredEntries: validation.expiredEntries.length,
  };

  const report = {
    schema: GUARD_SCHEMA,
    scan: {
      source,
      trackedOnly,
      listed: paths.length,
      scanned: filesScanned,
      skipped,
    },
    summary,
    allowlist: {
      path: allowlistDisplay,
      sha256: allowlistHash,
      entries: validation.validEntries.length,
      rawEntries: validation.rawEntryCount,
      matchedEntries: matchedEntries.size,
      unusedEntryIds,
      expiredEntryIds: validation.expiredEntries.map((item) => item.entryId),
      errors,
    },
    findings,
    errors,
  };

  const entriesById = new Map(validation.validEntries.map((entry) => [entry.id, entry]));
  return { report, entriesById };
}

// ---------------------------------------------------------------------------
// CLI formatting
// ---------------------------------------------------------------------------

function oneLine(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function findingLine(finding, entriesById) {
  const location = `${finding.path}:${finding.line}:${finding.column}`;
  const base = `${location} [${finding.variant}] ${JSON.stringify(finding.match)}`;
  if (!finding.allowlisted) return `UNALLOWED ${base}`;
  const entry = entriesById.get(finding.allowlistId);
  return `ALLOWLISTED:${finding.allowlistId} ${base} owner=${oneLine(entry?.owner ?? '')} reason=${oneLine(entry?.reason ?? '')}`;
}

function errorLine(error) {
  const where = error.entryIndex === null ? 'allowlist' : `entry[${error.entryIndex}]${error.entryId ? ` ${error.entryId}` : ''}`;
  const field = error.field ? ` field=${error.field}` : '';
  return `  - ${where}${field}: ${error.message}`;
}

function formatErrorSummary(report) {
  if (report.errors.length === 0) return '';
  return [`allowlist errors (${report.errors.length}):`, ...report.errors.map(errorLine)].join('\n');
}

function formatSummary(report) {
  const lines = [];
  const { scan, summary } = report;
  lines.push(`Vanthor legacy-brand guard (${report.schema})`);
  lines.push(
    `scan: ${scan.source}${scan.trackedOnly ? ' (tracked only)' : ' (non-git fixture walk)'} — `
    + `${scan.listed} listed, ${scan.scanned} text files scanned; skipped `
    + `${scan.skipped.binary} binary, ${scan.skipped.large} large, ${scan.skipped.symlink} symlink, ${scan.skipped.nonRegular} non-regular, `
    + `${scan.skipped.missing} missing, ${scan.skipped.unreadable} unreadable, ${scan.skipped.outsideRoot} outside-root`,
  );
  lines.push(
    `findings: ${summary.findings} total across ${summary.filesWithFindings} files; `
    + `${summary.allowlisted} allowlisted, ${summary.unallowed} unallowed in ${summary.filesWithUnallowedFindings} files`,
  );
  lines.push(`variants: ${VARIANT_IDS.map((id) => `${id}=${summary.variants[id]}`).join(', ')}`);
  lines.push(
    `allowlist: ${summary.allowlistEntries} valid entries (${summary.allowlistMatchedEntries} matched, `
    + `${summary.allowlistUnusedEntries} unused), ${summary.allowlistErrors} error(s), `
    + `${summary.expiredEntries} expired — ${report.allowlist.path}`,
  );
  if (report.errors.length > 0) lines.push(formatErrorSummary(report));
  return lines;
}

function formatResult(report, exitCode) {
  if (exitCode === 2) {
    return 'RESULT: CONFIG ERROR — the allowlist is invalid, expired or unreadable; invalid entries cannot allow findings.';
  }
  if (report.summary.unallowed > 0) {
    return `RESULT: FAIL — ${report.summary.unallowed} unallowed legacy-brand finding(s) remain.`;
  }
  if (report.summary.findings > 0) {
    return `RESULT: PASS — 0 unallowed findings; ${report.summary.allowlisted} reviewed allowlisted finding(s) remain (this is not a claim that the retired identity is absent).`;
  }
  return 'RESULT: PASS — no legacy-brand findings.';
}

function parseArgs(argv) {
  const options = { json: false, list: false, check: false, help: false, root: null, allowlist: null };
  const takeValue = (name, inline, index) => {
    if (inline !== null) {
      if (inline === '') throw new UsageError(`${name} needs a value`);
      return { value: inline, next: index };
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${name} needs a value`);
    return { value, next: index + 1 };
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--check') options.check = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--root' || arg.startsWith('--root=')) {
      const inline = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : null;
      const taken = takeValue('--root', inline, index);
      options.root = taken.value;
      index = taken.next;
    } else if (arg === '--allowlist' || arg.startsWith('--allowlist=')) {
      const inline = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : null;
      const taken = takeValue('--allowlist', inline, index);
      options.allowlist = taken.value;
      index = taken.next;
    } else {
      throw new UsageError(`unknown option: ${arg}`);
    }
  }
  return options;
}

export function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\nRun with --help for usage.\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${usageText()}\n`);
    return 0;
  }

  let result;
  try {
    result = evaluateGuard({
      root: options.root ?? DEFAULT_ROOT,
      allowlistPath: options.allowlist,
    });
  } catch (error) {
    process.stderr.write(`${error instanceof UsageError ? error.message : `legacy-brand guard failed: ${error.message}`}\n`);
    return 2;
  }
  const { report, entriesById } = result;

  let exitCode;
  if (report.errors.length > 0) exitCode = 2;
  else if (report.summary.unallowed > 0) exitCode = 1;
  else exitCode = 0;
  // --list alone is an inspection report; --check makes it strict again.
  if (options.list && !options.check && !options.json && exitCode === 1) exitCode = 0;

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return exitCode;
  }

  if (options.list) {
    const lines = [];
    lines.push(
      `LEGACY BRANDING FINDINGS — ${report.summary.findings} total, `
      + `${report.summary.allowlisted} allowlisted, ${report.summary.unallowed} unallowed`,
    );
    for (const finding of report.findings) lines.push(findingLine(finding, entriesById));
    if (report.errors.length > 0) lines.push(formatErrorSummary(report));
    lines.push(formatResult(report, exitCode === 0 && report.summary.unallowed > 0 ? 1 : exitCode));
    process.stdout.write(`${lines.join('\n')}\n`);
    return exitCode;
  }

  const lines = formatSummary(report);
  const unallowed = report.findings.filter((finding) => !finding.allowlisted);
  if (unallowed.length > 0) {
    const sample = unallowed.slice(0, 25);
    lines.push(`unallowed sample (first ${sample.length} of ${unallowed.length}; use --list for all):`);
    for (const finding of sample) lines.push(`  ${findingLine(finding, entriesById)}`);
  }
  lines.push(formatResult(report, exitCode));
  process.stdout.write(`${lines.join('\n')}\n`);
  return exitCode;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(SCRIPT_PATH);
  } catch {
    return path.resolve(process.argv[1]) === SCRIPT_PATH;
  }
}

if (invokedDirectly()) {
  process.exitCode = main();
}
