// V7.1 P0-01 / P0-08 / P0-11 — objective lifecycle evidence from real local
// execution (no DB, no app state, no network).
//
// The acceptance criteria are declared by the owner BEFORE the attempt runs;
// this module only reports what was actually observed after the attempt:
//   - artifact_sha256: SHA-256 over the bytes of changed/created files inside
//     the canonical authorized workspace root (lexical and realpath
//     containment, regular files, size-bounded, secret-like paths/content
//     excluded and never hashed or copied into evidence metadata);
//   - tests: the real exit code of a command that was actually executed in
//     this attempt (caller-supplied command receipts), bound to a declared
//     criterion name only when its predeclared command matches.
//
// A model's claim, `declared` flag or summary text is never evidence: nothing
// in this module reads model output. Missing receipts simply produce no test
// entry, so the lifecycle runtime leaves the criterion unsatisfied.

import { createHash } from 'node:crypto';
import {
  copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export const LIFECYCLE_EVIDENCE_SCHEMA = 'shall.v7Lifecycle.evidence.v1';
export const LIFECYCLE_EVIDENCE_PRODUCER = 'local-coding-agent';

const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;
const MAX_ARTIFACT_COUNT = 200;
const MAX_REVIEW_FILES = 2000;
const MAX_REVIEW_BYTES = 64 * 1024 * 1024;
const PROTECTED_SEGMENTS = new Set(['.git', '.ssh', '.aws', '.gnupg']);
const SECRET_BASENAME = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials?(?:\..*)?|secrets?(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx))$/i;
const SECRET_CONTENT_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|passwd)\s*[:=]\s*['"]?[A-Za-z0-9_\-\/+=.]{12,}/i,
];
const REVIEW_SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', 'coverage', '.worktrees', '.cache']);
const SHA_RE = /^[a-f0-9]{64}$/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function isInside(root, candidate) {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

/** Normalize a workspace-relative path without ever accepting an escape. */
export function normalizeEvidencePath(relPath) {
  if (typeof relPath !== 'string') return null;
  const raw = relPath.trim();
  if (!raw || raw.length > 1000 || raw.includes('\0')) return null;
  if (isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) return null;
  const parts = raw.split(/[\\/]+/).filter((part) => part !== '' && part !== '.');
  if (!parts.length || parts.some((part) => part === '..')) return null;
  const normalized = parts.join('/');
  return normalized.length > 400 ? null : normalized;
}

/** True for credential-like locations (excluded before any read or hash). */
export function isProtectedEvidencePath(relPath) {
  const normalized = normalizeEvidencePath(relPath);
  if (!normalized) return true;
  const parts = normalized.split('/');
  if (parts.some((part) => PROTECTED_SEGMENTS.has(part))) return true;
  return SECRET_BASENAME.test(parts.at(-1));
}

function contentLooksLikeSecret(buffer) {
  const text = buffer.toString('utf8');
  return SECRET_CONTENT_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Read one regular file inside the canonical root and hash its actual bytes.
 * Returns { name, sha256, bytes } or { skipped: reason } — never a guess.
 */
export function observeArtifact(root, relPath) {
  if (typeof root !== 'string' || !root) return { skipped: 'root-invalid' };
  let realRoot;
  try { realRoot = realpathSync(root); } catch { return { skipped: 'root-missing' }; }
  const normalized = normalizeEvidencePath(relPath);
  if (!normalized) return { skipped: 'path-escape' };
  if (isProtectedEvidencePath(normalized)) return { skipped: 'protected' };
  const abs = resolve(realRoot, normalized);
  if (!isInside(realRoot, abs)) return { skipped: 'path-escape' };
  let lstat;
  try { lstat = lstatSync(abs); } catch { return { skipped: 'missing' }; }
  // Never follow a symlink for evidence: the recorded path must be the file
  // whose bytes were actually observed, not a redirection target.
  if (!lstat.isFile()) return { skipped: 'not-regular-file' };
  let real;
  try { real = realpathSync(abs); } catch { return { skipped: 'unresolvable' }; }
  if (!isInside(realRoot, real)) return { skipped: 'path-escape' };
  let stats;
  try { stats = statSync(real); } catch { return { skipped: 'unreadable' }; }
  if (!stats.isFile()) return { skipped: 'not-regular-file' };
  if (stats.size > MAX_ARTIFACT_BYTES) return { skipped: 'too-large' };
  let bytes;
  try { bytes = readFileSync(real); } catch { return { skipped: 'unreadable' }; }
  if (contentLooksLikeSecret(bytes)) return { skipped: 'secret-content' };
  return {
    name: normalized,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  };
}

/**
 * Hash a bounded, de-duplicated list of workspace-relative names.
 * @returns {{artifacts: Array<{name:string,sha256:string,bytes:number}>, skipped: Array<{name:string,reason:string}>}}
 */
export function collectArtifactEvidence({ root, names = [] } = {}) {
  const artifacts = [];
  const skipped = [];
  const seen = new Set();
  for (const raw of Array.isArray(names) ? names : []) {
    const normalized = normalizeEvidencePath(raw);
    const key = normalized ?? `invalid:${String(raw).slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (artifacts.length >= MAX_ARTIFACT_COUNT) {
      skipped.push({ name: typeof raw === 'string' ? raw.slice(0, 200) : '', reason: 'limit' });
      continue;
    }
    const observed = observeArtifact(root, raw);
    if (typeof observed.sha256 === 'string') artifacts.push(observed);
    else skipped.push({ name: typeof raw === 'string' ? raw.slice(0, 200) : '', reason: observed.skipped });
  }
  artifacts.sort((a, b) => a.name.localeCompare(b.name));
  return { artifacts, skipped };
}

/** Split a declared command string into argv tokens (quotes allowed). */
export function parseCommandText(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 400) return null;
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = re.exec(trimmed)) !== null) tokens.push(match[1] ?? match[2] ?? match[3]);
  return tokens.length ? tokens : null;
}

export function normalizeCommandText(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ');
}

function normalizeReceipt(receipt) {
  if (!isRecord(receipt)) return null;
  if (!Array.isArray(receipt.argv) || receipt.argv.length === 0) return null;
  if (!receipt.argv.every((part) => typeof part === 'string' && part.length <= 500 && !part.includes('\0'))) return null;
  const command = normalizeCommandText(receipt.argv.join(' '));
  if (!command || command.length > 400) return null;
  if (!Number.isInteger(receipt.exitCode)) return null;
  const outputSha256 = typeof receipt.outputSha256 === 'string' && SHA_RE.test(receipt.outputSha256)
    ? receipt.outputSha256 : null;
  return { command, exitCode: receipt.exitCode, outputSha256 };
}

/**
 * Bind the real command receipts of THIS attempt to the predeclared criteria:
 * a criterion's `name` is only emitted with the exit code of a receipt whose
 * command matches the criterion's predeclared `command` (or whose command
 * text equals the criterion name when no `command` was declared). No receipt
 * means no test evidence — never a fabricated exit code or a model claim.
 */
export function buildLifecycleEvidence({ criteria = [], root, changedFiles = [], commandReceipts = [], phase = 'implement' } = {}) {
  const isReview = phase === 'review';
  const list = Array.isArray(criteria) ? criteria : [];
  const artifactNames = [];
  if (isReview) {
    for (const criterion of list) {
      if (criterion?.verification?.type === 'artifact_sha256') artifactNames.push(criterion.verification.name);
    }
  } else {
    for (const name of Array.isArray(changedFiles) ? changedFiles : []) artifactNames.push(name);
  }
  const observedArtifacts = collectArtifactEvidence({ root, names: artifactNames });
  const receipts = (Array.isArray(commandReceipts) ? commandReceipts : [])
    .map(normalizeReceipt).filter(Boolean);
  const tests = [];
  const emitted = new Set();
  for (const criterion of list) {
    const verification = criterion?.verification;
    if (!verification || verification.type !== 'test') continue;
    const declaredCommand = typeof verification.command === 'string' ? normalizeCommandText(verification.command) : '';
    let match = null;
    for (let index = receipts.length - 1; index >= 0; index--) {
      const receipt = receipts[index];
      if (declaredCommand) {
        if (receipt.command === declaredCommand) { match = receipt; break; }
      } else if (receipt.command === normalizeCommandText(verification.name)) {
        match = receipt; break;
      }
    }
    if (!match) continue;
    const name = String(verification.name).slice(0, 200);
    const key = `${name}\u0000${match.command}\u0000${match.exitCode}`;
    if (emitted.has(key)) continue;
    emitted.add(key);
    tests.push({
      name,
      command: match.command,
      exitCode: match.exitCode,
      ...(match.outputSha256 ? { outputSha256: match.outputSha256 } : {}),
    });
  }
  return { evidence: { tests, artifacts: observedArtifacts.artifacts }, skipped: observedArtifacts.skipped };
}

function criterionSatisfied(criterion, evidence) {
  const verification = criterion?.verification;
  if (!verification) return false;
  if (verification.type === 'test') {
    const match = evidence.tests.find((entry) => entry.name === verification.name) ?? null;
    const expected = verification.expectExitCode ?? 0;
    return Boolean(match && match.exitCode === expected);
  }
  if (verification.type === 'artifact_sha256') {
    const match = evidence.artifacts.find((entry) => entry.name === verification.name) ?? null;
    return Boolean(match && match.sha256 === verification.sha256);
  }
  return false;
}

/**
 * Build the `outcome.lifecycleResult` payload emitted by a real local worker.
 * `criteria` is a flat list of criterion objects, each carrying `taskId`.
 * For review, the verdict is derived ONLY from the reviewer's own observed
 * evidence (never from conversational text); `reviewedBy` is the configured
 * reviewer identity and findings reference the unmet criteria.
 */
export function buildLifecycleResult({ link, criteria = [], root, changedFiles = [], commandReceipts = [], review = false } = {}) {
  if (!isRecord(link) || typeof link.runId !== 'string') throw new Error('lifecycle evidence requires a lifecycle link');
  const isReview = review === true || link.phase === 'review';
  const phase = link.phase;
  const { evidence } = buildLifecycleEvidence({
    criteria, root, changedFiles: isReview ? [] : changedFiles, commandReceipts, phase: isReview ? 'review' : phase,
  });
  const result = {
    schema: LIFECYCLE_EVIDENCE_SCHEMA,
    producer: LIFECYCLE_EVIDENCE_PRODUCER,
    runId: link.runId,
    correlationId: link.correlationId,
    planRevision: link.planRevision,
    phase,
    attempt: link.attempt,
    taskId: link.taskId ?? null,
    evidence,
  };
  if (isReview) {
    const unsatisfied = [];
    for (const criterion of Array.isArray(criteria) ? criteria : []) {
      if (!criterionSatisfied(criterion, evidence)) unsatisfied.push(criterion);
    }
    result.verdict = unsatisfied.length === 0 ? 'pass' : 'defect';
    result.reviewedBy = typeof link.identity === 'string' ? link.identity : null;
    result.findings = unsatisfied.map((criterion) => ({
      criterionId: criterion.id,
      taskId: criterion.taskId ?? null,
      severity: 'high',
      statement: `local reviewer observed unmet criterion: ${String(criterion.statement ?? criterion.id).slice(0, 1200)}`,
    }));
  }
  return result;
}

/**
 * Compare a lifecycleResult's self-declared attempt binding with the prompt's
 * authenticated lifecycle link. Legacy fixture payloads without a binding are
 * compared only on fields they declare; payloads carrying the evidence schema
 * must declare every binding field and match all of them.
 * @returns {null | {field:string, expected:unknown, declared:unknown}}
 */
export function lifecycleEvidenceBindingMismatch(link, lifecycleResult) {
  if (!isRecord(lifecycleResult) || !isRecord(link)) return null;
  const strict = lifecycleResult.schema === LIFECYCLE_EVIDENCE_SCHEMA;
  const expected = {
    runId: link.runId,
    correlationId: link.correlationId,
    planRevision: link.planRevision,
    attempt: link.attempt,
    phase: link.phase,
    taskId: link.taskId ?? null,
  };
  for (const [field, value] of Object.entries(expected)) {
    const declared = lifecycleResult[field];
    if (declared === undefined) {
      if (strict) return { field, expected: value, declared: null };
      continue;
    }
    if (field === 'taskId') {
      if ((declared ?? null) !== value) return { field, expected: value, declared: declared ?? null };
    } else if (declared !== value) {
      return { field, expected: value, declared };
    }
  }
  return null;
}

/**
 * Copy the authorized workspace into a fresh review directory (the reviewer's
 * distinct execution context) for real hashing/test execution. Skips git
 * metadata, dependency/build output, symlinks and secret-like paths; bounded
 * by file count and total bytes. Returns { files, bytes, skippedDirs, skippedFiles }.
 */
export function copyWorkspaceForReview(sourceRoot, destRoot, { maxFiles = MAX_REVIEW_FILES, maxBytes = MAX_REVIEW_BYTES } = {}) {
  const realRoot = realpathSync(sourceRoot);
  mkdirSync(destRoot, { recursive: true });
  const stats = { files: 0, bytes: 0, skippedDirs: 0, skippedFiles: 0 };
  const visit = (dir, relDir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { stats.skippedDirs++; return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = resolve(dir, entry.name);
      if (entry.isSymbolicLink()) { stats.skippedFiles++; continue; }
      if (entry.isDirectory()) {
        if (REVIEW_SKIP_DIRS.has(entry.name)) { stats.skippedDirs++; continue; }
        visit(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isProtectedEvidencePath(rel)) { stats.skippedFiles++; continue; }
      let fileStats;
      try { fileStats = lstatSync(abs); } catch { stats.skippedFiles++; continue; }
      if (!fileStats.isFile() || fileStats.size > MAX_ARTIFACT_BYTES) { stats.skippedFiles++; continue; }
      if (stats.files >= maxFiles || stats.bytes + fileStats.size > maxBytes) { stats.skippedFiles++; continue; }
      try {
        const bytes = readFileSync(abs);
        if (contentLooksLikeSecret(bytes)) { stats.skippedFiles++; continue; }
        mkdirSync(dirname(resolve(destRoot, rel)), { recursive: true });
        copyFileSync(abs, resolve(destRoot, rel));
        stats.files++;
        stats.bytes += fileStats.size;
      } catch { stats.skippedFiles++; }
    }
  };
  visit(realRoot, '');
  return stats;
}
