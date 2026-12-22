/**
 * V10 R08 / FR-04 — pure deterministic owner readiness report composer.
 *
 * This module turns caller-supplied, already-computed structured inputs into:
 *   - a concise Arabic executive summary with English technical identifiers;
 *   - a capability/verdict table with sandbox, general, per-capability and the
 *     reserved future-restricted Kiorly boundary kept separate;
 *   - build/artifact, tests, defects, help, performance, elapsed qualification,
 *     safe/prohibited actions, rollback, owner actions and next decisions;
 *   - an English technical evidence index containing repo-relative paths only.
 *
 * It never reads files, opens sockets, spawns processes, reads the wall clock or
 * uses randomness. Every value comes from the caller (an optional injected
 * `now` is accepted; ambient time is never read). Missing or invalid mandatory inputs are
 * shown as "pending / unknown" and block unqualified GO; nothing is invented.
 * The only verdict values are NO-GO, LIMITED and GO.
 *
 * Boundaries that cannot be overridden by input:
 *   - the reserved future restricted Kiorly review is ALWAYS NO-GO with no real
 *     access; synthetic rehearsal success never grants access;
 *   - a missing mandatory input blocks GO;
 *   - a LIMITED scope needs at least one explicit limitation;
 *   - the report never makes a defect-free claim;
 *   - evidence paths are repo-relative POSIX paths; unsafe paths are withheld.
 *
 * The SHA-256 digest covers canonical JSON of the whole report except `digest`
 * itself. It is an unkeyed integrity check, not a signature, independent review
 * or release approval. This module is not runtime-wired: no route, UI, storage,
 * scheduler, packaging script or release action lives here.
 */

import { createHash } from 'node:crypto';

import { verifyVerificationDossierReport } from './verificationDossier.js';
import {
  SOURCE_TO_BUILD_MANIFEST_SCHEMA,
  digestSourceToBuildManifest,
} from './sourceToBuildManifest.js';

export const OWNER_READINESS_REPORT_SCHEMA = 'shall.ownerReadinessReport.v1';
export const OWNER_READINESS_REPORT_VERSION = 1;
export const OWNER_READINESS_VERDICTS = Object.freeze(['NO-GO', 'LIMITED', 'GO']);
export const OWNER_READINESS_SCOPE_KINDS = Object.freeze(['sandbox', 'general', 'capability']);
export const OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS = 14;
export const OWNER_READINESS_KIORLY_SCOPE_ID = 'future-restricted-kiorly-review';
export const OWNER_READINESS_UNKNOWN = 'pending / unknown';

export const OWNER_READINESS_CAPABILITIES = Object.freeze({
  schema: 'shall.ownerReadinessReport.capabilities.v1',
  readsFilesystem: false,
  writesFilesystem: false,
  usesNetwork: false,
  spawnsProcesses: false,
  readsWallClock: false,
  usesRandomness: false,
  executesTools: false,
  performsReviews: false,
  signsReports: false,
  verifiesSignatures: false,
  runtimeWired: false,
  persistence: false,
  grantsKiorlyAccess: false,
  evaluatesInjectedEvidenceOnly: true,
  emitsMarkdown: true,
});

/** Fixed, non-negotiable limits included in every composed report. */
export const OWNER_READINESS_REPORT_LIMITS = Object.freeze([
  'Pure deterministic composer: it evaluates caller-supplied structured facts only and does not read files, clocks, networks, processes or randomness.',
  'The SHA-256 digest is unkeyed integrity only; it is not a signature, independent verification, approval or authorization.',
  'Verdicts cover only the declared scopes and supplied evidence; a missing mandatory field blocks GO and is never filled with a guess.',
  'Tests, defects, help, performance and elapsed qualification time are reported as supplied; this composer does not rerun or measure them.',
  'No verification evidence, synthetic or otherwise, authorizes real Kiorly access; the future restricted Kiorly review is always NO-GO.',
]);

const VERDICT_RANK = Object.freeze({ 'NO-GO': 0, LIMITED: 1, GO: 2 });
const KIND_RANK = Object.freeze({ sandbox: 0, general: 1, capability: 2 });
const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
const DAY_MS = 24 * 60 * 60 * 1000;

const KIORLY_REASON =
  'No verification evidence — synthetic or otherwise — authorizes real Kiorly access. ' +
  'The future restricted Kiorly review remains NO-GO; any later step requires a separate explicit owner decision ' +
  'and a restricted, reviewable plan. Never connect automatically.';

const KIORLY_BOUNDARY =
  'No real access; synthetic rehearsal only; a separate explicit owner decision is required before any future restricted step.';

export class OwnerReadinessReportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OwnerReadinessReportError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new OwnerReadinessReportError(code, message);
}

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function canonicalize(value) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') {
    if (!Number.isFinite(value)) {
      fail('ownerReadinessReport/invalid-json', 'Report values must be finite JSON numbers.');
    }
    return value;
  }
  if (type !== 'object') {
    fail('ownerReadinessReport/invalid-json', `Report values cannot contain ${type}.`);
  }
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (!isPlainObject(value)) {
    fail('ownerReadinessReport/invalid-json', 'Report values must be plain objects, arrays or JSON primitives.');
  }
  const out = {};
  for (const key of Object.keys(value).sort(compareStrings)) {
    if (value[key] === undefined) continue;
    out[key] = canonicalize(value[key]);
  }
  return out;
}

/** Deterministic canonical JSON: object keys sorted by UTF-16 code unit. */
export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

function parseTime(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function isoOrNull(ms) {
  if (ms === null) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function nonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeSha256(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim().toLowerCase();
  if (text.startsWith('sha256:')) text = text.slice('sha256:'.length);
  return /^[0-9a-f]{64}$/.test(text) ? `sha256:${text}` : null;
}

/* -------------------------------------------------------------------------- */
/* Text safety and Markdown helpers                                           */
/* -------------------------------------------------------------------------- */

const SECRET_RULES = Object.freeze([
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, '[REDACTED]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED]'],
  [/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED]'],
  [/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@'],
  [/\b(password|passwd|passphrase|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|cookie)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]'],
  [/file:\/\/[^\s"'<>)]+/gi, '[REDACTED_PATH]'],
  [/(^|[\s("'=])\/(?:Users|home|private|var|tmp|Volumes|Applications|Library|opt)\/[^\s"'<>|)]*/g, '$1[REDACTED_PATH]'],
  [/(^|[\s("'=])[A-Za-z]:\\[^\s"'<>|)]*/g, '$1[REDACTED_PATH]'],
]);

/** Redact secret-looking values and machine-specific absolute paths. */
export function redactOwnerReportText(value) {
  let text = typeof value === 'string' ? value : String(value ?? '');
  for (const [pattern, replacement] of SECRET_RULES) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, replacement);
  }
  return text;
}

function cleanText(value, maxLength = 360) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    value = String(value);
  } else if (typeof value === 'boolean') {
    value = String(value);
  }
  if (typeof value !== 'string') return null;
  let text = value.replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
  if (text.length === 0) return null;
  text = redactOwnerReportText(text);
  if (text.length > maxLength) text = `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
  return text;
}

function mdInline(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|');
}

function mdCell(value) {
  if (value === null || value === undefined || value === '') return OWNER_READINESS_UNKNOWN;
  return mdInline(value);
}

function mdCode(value) {
  if (value === null || value === undefined || value === '') return `\`${OWNER_READINESS_UNKNOWN}\``;
  const text = String(value).replace(/`/g, '\u2019').replace(/\|/g, '\\|');
  return `\`${text}\``;
}

function formatDays(value) {
  if (value === null) return OWNER_READINESS_UNKNOWN;
  if (Number.isInteger(value)) return String(value);
  const fixed = value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return fixed.length === 0 ? '0' : fixed;
}

function formatRate(value) {
  if (value === null) return OWNER_READINESS_UNKNOWN;
  return `${(value * 100).toFixed(1)}%`;
}

/* -------------------------------------------------------------------------- */
/* Issues and missing inputs                                                  */
/* -------------------------------------------------------------------------- */

function createIssues() {
  const byCode = new Map();
  return {
    add(code, message, severity = 'blocker') {
      if (!byCode.has(code)) byCode.set(code, { code, message, severity });
    },
    list() {
      return [...byCode.values()].sort((a, b) => compareStrings(a.code, b.code));
    },
  };
}

function markMissing(missing, field) {
  missing.add(field);
}

/* -------------------------------------------------------------------------- */
/* Scope / verdict normalization                                              */
/* -------------------------------------------------------------------------- */

function normalizeVerdict(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toUpperCase().replace(/_/g, '-').replace(/\s+/g, '-');
  if (text === 'NO-GO' || text === 'NOGO') return 'NO-GO';
  if (text === 'LIMITED') return 'LIMITED';
  if (text === 'GO') return 'GO';
  return null;
}

function verdictFromStatus(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (text === 'verified' || text === 'complete' || text === 'completed') return 'GO';
  if (text === 'limited') return 'LIMITED';
  if (text === 'blocked' || text === 'pending' || text === 'missing' || text === 'unknown') return 'NO-GO';
  return null;
}

function nameMentionsKiorly(value) {
  return typeof value === 'string' && /kiorly/i.test(value);
}

function stringList(value, { maxItems = 40, maxLength = 400 } = {}) {
  let source;
  if (typeof value === 'string') source = [value];
  else if (Array.isArray(value)) source = value;
  else return [];
  const out = [];
  for (const item of source.slice(0, 400)) {
    let raw = item;
    if (isPlainObject(item)) {
      raw = item.text ?? item.label ?? item.title ?? item.action ?? item.decision ?? item.step ?? item.description ?? null;
    }
    const text = cleanText(raw, maxLength);
    if (text === null) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function blockerReasons(scope) {
  const out = [];
  for (const listName of ['blockerCodes', 'pendingCodes']) {
    const list = scope[listName];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const text = cleanText(item, 160);
      if (text !== null && !out.includes(text)) out.push(text);
    }
  }
  if (Array.isArray(scope.blockers)) {
    for (const item of scope.blockers) {
      let raw = item;
      if (isPlainObject(item)) raw = item.code ?? item.id ?? item.reason ?? item.message ?? null;
      const text = cleanText(raw, 160);
      if (text !== null && !out.includes(text)) out.push(text);
    }
  }
  if (Array.isArray(scope.pending)) {
    for (const item of scope.pending) {
      let raw = item;
      if (isPlainObject(item)) raw = item.code ?? item.id ?? item.reason ?? item.message ?? null;
      const text = cleanText(raw, 160);
      if (text !== null && !out.includes(text)) out.push(text);
    }
  }
  return out.slice(0, 20);
}

function collectScopeInputs(input) {
  if (Array.isArray(input.scopeVerdicts)) return { raw: input.scopeVerdicts, source: 'scopeVerdicts' };
  if (Array.isArray(input.verdicts)) return { raw: input.verdicts, source: 'verdicts' };
  if (Array.isArray(input.scopes)) return { raw: input.scopes, source: 'scopes' };
  if (isPlainObject(input.verdicts)) {
    return { raw: scopeInputsFromVerdictsObject(input.verdicts), source: 'verdictsMap' };
  }
  if (isPlainObject(input.dossier) && Array.isArray(input.dossier.scopes)) {
    return { raw: input.dossier.scopes, source: 'dossier' };
  }
  if (isPlainObject(input.report) && Array.isArray(input.report.scopes)) {
    return { raw: input.report.scopes, source: 'report' };
  }
  return { raw: null, source: null };
}

function scopeInputsFromVerdictsObject(value) {
  const out = [];
  for (const kind of ['sandbox', 'general']) {
    if (value[kind] === undefined) continue;
    const entry = value[kind];
    if (typeof entry === 'string') {
      out.push({ scopeId: kind, kind, verdict: entry });
    } else if (isPlainObject(entry)) {
      out.push({ ...entry, scopeId: entry.scopeId ?? kind, kind: entry.kind ?? kind });
    }
  }
  const capabilities = value.capabilities ?? value.capability;
  if (Array.isArray(capabilities)) {
    for (const entry of capabilities) {
      if (typeof entry === 'string') out.push({ scopeId: `capability:${entry}`, kind: 'capability', capabilityId: entry });
      else if (isPlainObject(entry)) out.push({ ...entry, kind: entry.kind ?? 'capability' });
    }
  } else if (isPlainObject(capabilities)) {
    for (const key of Object.keys(capabilities).sort(compareStrings)) {
      const entry = capabilities[key];
      if (typeof entry === 'string') {
        out.push({ scopeId: `capability:${key}`, kind: 'capability', capabilityId: key, verdict: entry });
      } else if (isPlainObject(entry)) {
        out.push({
          ...entry,
          scopeId: entry.scopeId ?? `capability:${key}`,
          kind: entry.kind ?? 'capability',
          capabilityId: entry.capabilityId ?? key,
        });
      }
    }
  }
  return out;
}

function normalizeScopes(input, issues, missing, dossierTrust) {
  const collected = collectScopeInputs(input);
  const rows = [];
  const seen = new Map();
  let kiorlyClaim = false;

  if (collected.raw === null) {
    markMissing(missing, 'scopeVerdicts');
  }

  for (let index = 0; index < (collected.raw ?? []).length; index += 1) {
    const source = collected.raw[index];
    if (!isPlainObject(source)) {
      issues.add('invalid_scope_entry', 'A supplied scope verdict entry was not an object and was ignored.');
      continue;
    }
    const scopeIdRaw = source.scopeId ?? source.id ?? source.capabilityId ?? source.kind ?? null;
    const kindRaw = typeof source.kind === 'string' ? source.kind.trim().toLowerCase() : null;
    const capabilityIdRaw = source.capabilityId ?? null;
    const labelRaw = source.label ?? null;

    if (nameMentionsKiorly(scopeIdRaw) || nameMentionsKiorly(kindRaw) || nameMentionsKiorly(capabilityIdRaw) || nameMentionsKiorly(labelRaw)) {
      kiorlyClaim = true;
      if (normalizeVerdict(source.verdict) !== 'NO-GO' || source.realAccessAuthorized === true) {
        issues.add(
          'kiorly_claim_rejected',
          'A supplied scope claimed or implied Kiorly scope/access; real Kiorly access is never authorized and the reserved row stays NO-GO.',
        );
      }
      continue;
    }

    let kind = OWNER_READINESS_SCOPE_KINDS.includes(kindRaw) ? kindRaw : null;
    if (kind === null) {
      const idText = typeof scopeIdRaw === 'string' ? scopeIdRaw : '';
      if (/^sandbox\b/i.test(idText)) kind = 'sandbox';
      else if (/^general\b/i.test(idText)) kind = 'general';
      else if (capabilityIdRaw !== null || /^capability:/i.test(idText)) kind = 'capability';
    }
    if (kind === null) {
      issues.add('invalid_scope_kind', 'A supplied scope has no supported kind (sandbox, general or capability) and was ignored.');
      continue;
    }

    let capabilityId = null;
    let scopeId = null;
    if (kind === 'capability') {
      const rawCap = capabilityIdRaw
        ?? (typeof scopeIdRaw === 'string' && scopeIdRaw.startsWith('capability:') ? scopeIdRaw.slice('capability:'.length) : scopeIdRaw);
      capabilityId = cleanText(rawCap, 160);
      if (capabilityId === null) capabilityId = `unnamed-${index + 1}`;
      scopeId = cleanText(scopeIdRaw, 200) ?? `capability:${capabilityId}`;
    } else {
      scopeId = cleanText(scopeIdRaw, 200) ?? kind;
    }

    let verdict = normalizeVerdict(source.verdict);
    let unresolved = false;
    if (verdict === null && source.verdict !== undefined) {
      verdict = 'NO-GO';
      unresolved = true;
      issues.add('scope_verdict_invalid', 'A supplied scope verdict is not NO-GO, LIMITED or GO; it is shown as NO-GO / pending.');
    } else if (verdict === null) {
      verdict = verdictFromStatus(source.status);
    }
    if (verdict === null) {
      verdict = 'NO-GO';
      unresolved = true;
      issues.add('scope_verdict_missing_or_invalid', 'A supplied scope has no valid NO-GO/LIMITED/GO verdict; it is shown as NO-GO / pending.');
    }
    if (dossierTrust === false) {
      verdict = 'NO-GO';
      unresolved = true;
    }

    const limitations = stringList(source.limitations, { maxItems: 20, maxLength: 400 });
    const blockers = blockerReasons(source);
    if (blockers.length > 0) {
      if (VERDICT_RANK[verdict] > VERDICT_RANK['NO-GO']) {
        issues.add('scope_has_blockers', 'A supplied scope still lists blockers/pending items; it is capped at NO-GO.');
      }
      verdict = 'NO-GO';
    }

    if (kind === 'capability' && capabilityId !== null && nameMentionsKiorly(capabilityId)) {
      kiorlyClaim = true;
      continue;
    }

    if (verdict === 'GO' && limitations.length > 0) {
      verdict = 'LIMITED';
      issues.add('go_with_boundaries', 'A scope declared GO together with limitations; it is capped at LIMITED for explicit boundaries.', 'limitation');
    } else if ((verdict === 'GO' && source.limited === true)
      || (verdict === 'LIMITED' && limitations.length === 0)) {
      verdict = 'NO-GO';
      unresolved = true;
      issues.add('limited_without_boundaries', 'A LIMITED scope supplied no explicit limitation; it is capped at NO-GO.');
    }

    const labelDefault = kind === 'sandbox'
      ? 'Sandbox scope'
      : kind === 'general'
        ? 'General release scope'
        : `Capability scope: ${capabilityId}`;
    const row = {
      scopeId,
      kind,
      capabilityId,
      label: cleanText(labelRaw, 240) ?? labelDefault,
      verdict,
      status: unresolved ? OWNER_READINESS_UNKNOWN : verdict === 'GO' ? 'verified' : verdict === 'LIMITED' ? 'limited' : 'blocked',
      limitations,
      blockingReasons: blockers,
      missing: unresolved,
    };

    const dedupeKey = kind === 'capability' ? `capability:${capabilityId}` : kind;
    if (seen.has(dedupeKey)) {
      issues.add('duplicate_scope_verdict', 'The same scope was supplied more than once; the lowest verdict is used and GO is blocked.');
      const previous = seen.get(dedupeKey);
      const previousRank = VERDICT_RANK[previous.verdict];
      if (VERDICT_RANK[row.verdict] < previousRank) previous.verdict = row.verdict;
      for (const item of limitations) if (!previous.limitations.includes(item)) previous.limitations.push(item);
      for (const item of blockers) if (!previous.blockingReasons.includes(item)) previous.blockingReasons.push(item);
      if (row.missing) previous.missing = true;
      if (previous.verdict === 'LIMITED' && previous.limitations.length === 0) previous.verdict = 'NO-GO';
      previous.status = previous.missing ? OWNER_READINESS_UNKNOWN : previous.verdict === 'GO' ? 'verified' : previous.verdict === 'LIMITED' ? 'limited' : 'blocked';
      continue;
    }
    seen.set(dedupeKey, row);
    rows.push(row);
  }

  for (const kind of ['sandbox', 'general']) {
    if (seen.has(kind)) continue;
    markMissing(missing, `scope:${kind}`);
    issues.add(
      `scope_missing:${kind}`,
      `No ${kind} scope verdict was supplied; it is shown as NO-GO / pending and blocks unqualified GO.`,
    );
    rows.push({
      scopeId: kind,
      kind,
      capabilityId: null,
      label: kind === 'sandbox' ? 'Sandbox scope' : 'General release scope',
      verdict: 'NO-GO',
      status: OWNER_READINESS_UNKNOWN,
      limitations: [],
      blockingReasons: ['Scope verdict was not supplied.'],
      missing: true,
    });
  }

  rows.sort((a, b) => (KIND_RANK[a.kind] - KIND_RANK[b.kind])
    || compareStrings(a.capabilityId ?? a.scopeId, b.capabilityId ?? b.scopeId)
    || compareStrings(a.scopeId, b.scopeId));

  return { rows, kiorlyClaim, source: collected.source };
}

function checkDossier(input, issues) {
  const dossier = input.dossier;
  if (dossier === undefined || dossier === null) return { trusted: true, supplied: false };
  if (!isPlainObject(dossier)) {
    issues.add('dossier_invalid', 'The supplied dossier was not an object and was ignored.');
    return { trusted: false, supplied: true };
  }

  let trusted = true;
  let verified = false;
  const looksLikeReport = dossier.schema === 'shall.verificationDossier.report.v1' || typeof dossier.digest === 'string';
  if (looksLikeReport) {
    let check = null;
    try {
      check = verifyVerificationDossierReport(dossier);
    } catch (error) {
      check = { valid: false, reason: error && error.message ? error.message : 'dossier verification threw' };
    }
    verified = check !== null && check.valid === true;
    if (!verified) {
      trusted = false;
      issues.add(
        'dossier_digest_invalid',
        'The supplied verification dossier report failed its digest/schema check; its scope verdicts are shown as NO-GO.',
      );
    }
  }

  const kiorly = isPlainObject(dossier.kiorly) ? dossier.kiorly : null;
  if (
    dossier.kiorlyAccessAuthorized === true
    || (kiorly !== null && kiorly.realAccessAuthorized === true)
    || (kiorly !== null && typeof kiorly.verdict === 'string' && normalizeVerdict(kiorly.verdict) !== 'NO-GO')
  ) {
    issues.add(
      'kiorly_claim_rejected',
      'The supplied dossier claims Kiorly access or a non-NO-GO Kiorly verdict; real Kiorly access is never authorized.',
    );
    trusted = false;
  }

  if (dossier.status === 'blocked' || dossier.status === 'pending') {
    issues.add('dossier_status_not_verified', `The supplied verification dossier reports status "${dossier.status}"; scope verdicts cannot produce an unqualified GO.`);
  } else if (dossier.status === 'limited') {
    issues.add('dossier_status_limited', 'The supplied verification dossier reports overall status limited; scope verdicts are capped accordingly.', 'limitation');
  } else if (dossier.status !== undefined && dossier.status !== 'verified') {
    issues.add('dossier_status_unknown', 'The supplied verification dossier has an unrecognized overall status; it cannot support GO.');
    trusted = false;
  }
  if (dossier.verdict !== undefined && normalizeVerdict(dossier.verdict) === null) {
    issues.add('dossier_verdict_invalid', 'The supplied verification dossier overall verdict is not NO-GO, LIMITED or GO.');
  }
  return { trusted, supplied: true, verified, status: typeof dossier.status === 'string' ? dossier.status : null };
}

function checkKiorlyClaims(input, issues) {
  let claimed = input.kiorlyAccessAuthorized === true || input.kiorlyRealAccess === true;
  const kiorly = input.kiorly;
  if (isPlainObject(kiorly)) {
    if (kiorly.realAccessAuthorized === true || kiorly.accessAuthorized === true
      || kiorly.syntheticSuccessGrantsAccess === true) claimed = true;
    if (kiorly.verdict !== undefined && normalizeVerdict(kiorly.verdict) !== 'NO-GO') claimed = true;
  }
  if (isPlainObject(input.verdicts)) {
    if (input.verdicts.kiorlyAccessAuthorized === true) claimed = true;
    const entry = input.verdicts.kiorly;
    if (typeof entry === 'string') {
      if (normalizeVerdict(entry) !== 'NO-GO') claimed = true;
    } else if (isPlainObject(entry)) {
      if (entry.realAccessAuthorized === true || entry.accessAuthorized === true
        || entry.syntheticSuccessGrantsAccess === true) claimed = true;
      if (entry.verdict !== undefined && normalizeVerdict(entry.verdict) !== 'NO-GO') claimed = true;
    } else if (entry !== undefined && entry !== null) {
      claimed = true;
    }
  }
  if (claimed) {
    issues.add(
      'kiorly_claim_rejected',
      'Input claimed Kiorly access or a non-NO-GO Kiorly verdict; the reserved boundary remains NO-GO with no real access.',
    );
  }
  return claimed;
}

/* -------------------------------------------------------------------------- */
/* Build / manifest normalization                                             */
/* -------------------------------------------------------------------------- */

function normalizeSigning(raw) {
  if (typeof raw === 'string') {
    return { mode: cleanText(raw, 100), developerId: null, notarized: null, verified: null };
  }
  if (!isPlainObject(raw)) return null;
  const mode = cleanText(raw.mode ?? raw.kind ?? raw.state, 100);
  const bool = (value) => (typeof value === 'boolean' ? value : null);
  return {
    mode: mode === null ? null : mode.toLowerCase(),
    developerId: bool(raw.developerId),
    notarized: bool(raw.notarized),
    verified: bool(raw.verified),
  };
}

function normalizeArtifacts(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const name = cleanText(item.name ?? item.file ?? item.fileName, 240);
    const sha256 = normalizeSha256(item.sha256 ?? item.hash ?? item.sha);
    const format = cleanText(item.format, 40);
    const os = cleanText(item.os ?? item.platform?.os, 40);
    const arch = cleanText(item.arch ?? item.platform?.arch, 40);
    const size = nonNegativeInteger(item.size);
    const channel = cleanText(item.channel, 40);
    if (name === null && sha256 === null) continue;
    out.push({ name, sha256, format, os, arch, size, channel });
  }
  out.sort((a, b) => compareStrings(a.name ?? '', b.name ?? '') || compareStrings(a.sha256 ?? '', b.sha256 ?? ''));
  return out;
}

function normalizeBuildFromManifest(manifest, issues, missing) {
  let digestValid = false;
  let reason = null;
  try {
    const expected = digestSourceToBuildManifest(manifest);
    digestValid = typeof manifest.digest === 'string' && manifest.digest === expected;
    if (!digestValid) reason = 'manifest digest does not match its canonical contents';
  } catch (error) {
    reason = error && error.message ? error.message : 'manifest digest could not be computed';
  }
  if (manifest.schema !== SOURCE_TO_BUILD_MANIFEST_SCHEMA) {
    issues.add('manifest_schema_invalid', 'The supplied source-to-build manifest schema is not shall.sourceToBuildManifest.v1.');
  }
  if (!digestValid) {
    issues.add('manifest_digest_invalid', `The source-to-build manifest failed its digest check: ${reason ?? 'digest mismatch'}. Build facts are shown for information only.`);
  }

  const artifacts = normalizeArtifacts(manifest.artifacts);
  const candidate = isPlainObject(manifest.candidate) ? manifest.candidate : {};
  const repo = isPlainObject(manifest.repo) ? manifest.repo : {};
  const buildInfo = isPlainObject(manifest.build) ? manifest.build : {};
  const gate = isPlainObject(manifest.releaseGate) ? manifest.releaseGate : null;

  const summary = {
    source: 'manifest',
    present: true,
    integrity: digestValid ? 'verified' : 'invalid',
    candidateId: cleanText(candidate.id, 200),
    buildId: cleanText(candidate.build, 200),
    version: cleanText(candidate.version, 120),
    sourceRevision: cleanText(repo.commit, 200),
    sourceTree: cleanText(repo.tree, 200),
    branch: cleanText(repo.branch, 240),
    channel: cleanText(repo.channel ?? manifest.channelPlacement?.channel, 80),
    builtAt: typeof buildInfo.builtAt === 'string' ? cleanText(buildInfo.builtAt, 80) : null,
    artifacts,
    artifactName: artifacts[0]?.name ?? null,
    artifactSha256: artifacts[0]?.sha256 ?? null,
    signing: normalizeSigning(manifest.signing),
    manifestGate: gate !== null && typeof gate.status === 'string' ? gate.status.toLowerCase() : null,
    manifestDigest: typeof manifest.digest === 'string' ? manifest.digest : null,
  };

  if (summary.candidateId === null) markMissing(missing, 'build.candidateId');
  if (summary.buildId === null) markMissing(missing, 'build.buildId');
  if (summary.sourceRevision === null) markMissing(missing, 'build.sourceRevision');
  if (summary.signing === null) markMissing(missing, 'build.signing');
  if (artifacts.length === 0) {
    markMissing(missing, 'build.artifactName');
    markMissing(missing, 'build.artifactSha256');
  } else {
    const usable = artifacts.some((item) => item.name !== null && item.sha256 !== null);
    if (!usable) {
      if (!artifacts.some((item) => item.name !== null)) markMissing(missing, 'build.artifactName');
      if (!artifacts.some((item) => item.sha256 !== null)) markMissing(missing, 'build.artifactSha256');
    }
  }
  if (summary.manifestGate === null) {
    markMissing(missing, 'build.manifestGate');
  } else if (summary.manifestGate === 'blocked' || summary.manifestGate === 'pending') {
    issues.add(
      `manifest_gate_${summary.manifestGate}`,
      `The source-to-build manifest release gate is ${summary.manifestGate}; it cannot support GO.`,
    );
  } else if (summary.manifestGate !== 'ready') {
    issues.add('manifest_gate_unknown', 'The source-to-build manifest release gate has an unrecognized status.');
  }
  return summary;
}

function normalizeBuildFromSummary(raw, issues, missing) {
  const candidate = isPlainObject(raw.candidate) ? raw.candidate : {};
  const repo = isPlainObject(raw.repo) ? raw.repo : {};
  const artifactRaw = isPlainObject(raw.artifact) ? raw.artifact : {};
  const artifacts = normalizeArtifacts(
    Array.isArray(raw.artifacts) && raw.artifacts.length > 0
      ? raw.artifacts
      : (Object.keys(artifactRaw).length > 0
        ? [artifactRaw]
        : (raw.artifactName !== undefined || raw.artifact !== undefined && typeof raw.artifact === 'string' || raw.artifactSha256 !== undefined
          ? [{
            name: raw.artifactName ?? (typeof raw.artifact === 'string' ? raw.artifact : null),
            sha256: raw.artifactSha256 ?? raw.artifactHash ?? raw.sha256,
            format: raw.format,
            os: raw.os,
            arch: raw.arch,
            size: raw.size,
            channel: raw.channel,
          }]
          : [])),
  );
  const summary = {
    source: 'build',
    present: true,
    integrity: null,
    candidateId: cleanText(raw.candidateId ?? candidate.id ?? candidate.candidateId ?? raw.id, 200),
    buildId: cleanText(raw.buildId ?? candidate.build ?? candidate.buildId ?? raw.build, 200),
    version: cleanText(raw.version ?? candidate.version, 120),
    sourceRevision: cleanText(raw.sourceRevision ?? raw.commit ?? repo.commit, 200),
    sourceTree: cleanText(raw.sourceTree ?? raw.tree ?? repo.tree, 200),
    branch: cleanText(raw.branch ?? repo.branch, 240),
    channel: cleanText(raw.channel ?? repo.channel, 80),
    builtAt: cleanText(raw.builtAt ?? raw.buildTimestamp, 80),
    artifacts,
    artifactName: artifacts[0]?.name ?? null,
    artifactSha256: artifacts[0]?.sha256 ?? null,
    signing: normalizeSigning(raw.signing),
    manifestGate: null,
    manifestDigest: null,
  };
  if (summary.candidateId === null) markMissing(missing, 'build.candidateId');
  if (summary.buildId === null) markMissing(missing, 'build.buildId');
  if (summary.sourceRevision === null) markMissing(missing, 'build.sourceRevision');
  if (summary.signing === null || summary.signing.mode === null) markMissing(missing, 'build.signing');
  if (artifacts.length === 0 || summary.artifactName === null) markMissing(missing, 'build.artifactName');
  if (artifacts.length === 0 || summary.artifactSha256 === null) markMissing(missing, 'build.artifactSha256');
  if (artifacts.length > 0 && !artifacts.some((item) => item.name !== null && item.sha256 !== null)) {
    issues.add('build_artifact_incomplete', 'A supplied artifact is missing a valid repo artifact name or SHA-256.');
  }
  if (summary.signing !== null) {
    if (summary.signing.mode === 'ad-hoc' || summary.signing.mode === 'unsigned') {
      issues.add('signing_not_verified', 'Build signing is ad-hoc or unsigned; verified Developer ID + notarization is required for an unqualified GO.', 'limitation');
    } else if (summary.signing.verified === false || summary.signing.notarized === false) {
      issues.add('signing_not_verified', 'Build signing is reported as not verified/not notarized; verified Developer ID + notarization is required for an unqualified GO.', 'limitation');
    }
  }
  return summary;
}

function normalizeBuild(input, issues, missing) {
  const manifest = input.manifest;
  if (manifest !== undefined && manifest !== null) {
    if (!isPlainObject(manifest)) {
      issues.add('manifest_invalid', 'The supplied manifest was not an object and was ignored.');
      markMissing(missing, 'build');
      return null;
    }
    return normalizeBuildFromManifest(manifest, issues, missing);
  }
  if (input.build === undefined || input.build === null) {
    markMissing(missing, 'build');
    return null;
  }
  if (!isPlainObject(input.build)) {
    issues.add('build_invalid', 'The supplied build was not a structured object.');
    markMissing(missing, 'build');
    return null;
  }
  return normalizeBuildFromSummary(input.build, issues, missing);
}

function normalizeProvenance(input, issues, missing) {
  const raw = input.provenance ?? input.releaseProvenance ?? null;
  if (raw === null || raw === undefined) {
    markMissing(missing, 'provenance');
    return null;
  }
  if (!isPlainObject(raw)) {
    issues.add('provenance_invalid', 'The supplied release provenance was not an object.');
    markMissing(missing, 'provenance');
    return null;
  }
  let status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : null;
  if (status === 'verified') status = 'Verified';
  else if (status === 'limited') status = 'Limited';
  else if (status === 'unknown') status = 'Unknown';
  else if (status === 'mismatched') status = 'Mismatched';
  else if (status === 'blocked') status = 'Blocked';
  else status = null;

  const exactCandidateMatch = typeof raw.exactCandidateMatch === 'boolean' ? raw.exactCandidateMatch : null;
  const testReceiptVerified = typeof raw.testReceiptVerified === 'boolean' ? raw.testReceiptVerified : null;
  const remedies = Array.isArray(raw.remedies)
    ? raw.remedies.slice(0, 20).map((item) => {
      if (typeof item === 'string') return cleanText(item, 300);
      if (isPlainObject(item)) return cleanText(item.message ?? item.code ?? item.remedy ?? item.action, 300);
      return null;
    }).filter((item) => item !== null)
    : [];

  if (status === 'Verified') {
    if (exactCandidateMatch === false) {
      issues.add('provenance_candidate_mismatch', 'Release provenance says the installed/running/available/tested candidate does not match exactly.');
    }
    if (testReceiptVerified === false) {
      issues.add('provenance_test_receipt_unverified', 'Release provenance reports the test receipt is not verified for the exact candidate.');
    }
    if (raw.verified === false) {
      issues.add('provenance_verified_false', 'Release provenance reports status Verified but its verified flag is false.');
    }
  } else if (status === 'Limited') {
    issues.add('provenance_limited', 'Release provenance is Limited; explicit boundaries remain in force.', 'limitation');
  } else if (status === null) {
    issues.add('provenance_status_missing', 'Release provenance has no recognized status; it is shown as pending / unknown and blocks GO.');
    markMissing(missing, 'provenance.status');
  } else {
    issues.add(`provenance_${status.toLowerCase()}`, `Release provenance status is ${status}; it cannot support GO.`);
  }

  return {
    status: status ?? null,
    exactCandidateMatch,
    testReceiptVerified,
    remedies,
    verified: status === 'Verified' && exactCandidateMatch !== false && testReceiptVerified !== false,
  };
}

/* -------------------------------------------------------------------------- */
/* Tests / defects / help / performance / qualification                      */
/* -------------------------------------------------------------------------- */

function normalizeTests(input, issues, missing) {
  const raw = input.tests;
  if (raw === undefined || raw === null) {
    markMissing(missing, 'tests');
    return null;
  }
  if (!isPlainObject(raw)) {
    issues.add('tests_invalid', 'The supplied test totals were not a structured object.');
    markMissing(missing, 'tests');
    return null;
  }
  const passed = nonNegativeInteger(raw.passed ?? raw.pass ?? raw.passedCount);
  const failed = nonNegativeInteger(raw.failed ?? raw.fail ?? raw.failedCount);
  const skipped = nonNegativeInteger(raw.skipped ?? raw.skip ?? raw.skippedCount);
  if (passed === null || failed === null || skipped === null) {
    issues.add('tests_invalid', 'Test totals need non-negative integer passed, failed and skipped counts.');
    if (passed === null) markMissing(missing, 'tests.passed');
    if (failed === null) markMissing(missing, 'tests.failed');
    if (skipped === null) markMissing(missing, 'tests.skipped');
    return null;
  }
  const computedTotal = passed + failed + skipped;
  let total = computedTotal;
  if (raw.total !== undefined) {
    const declared = nonNegativeInteger(raw.total);
    if (declared === null) {
      issues.add('tests_total_invalid', 'tests.total is not a non-negative integer.');
    } else if (declared !== computedTotal) {
      issues.add('tests_totals_inconsistent', `Test total ${declared} does not equal passed + failed + skipped (${computedTotal}).`);
      total = declared;
    }
  }
  const mandatorySkippedRaw = raw.mandatorySkipped ?? raw.skippedMandatory ?? null;
  let mandatorySkipped = null;
  if (mandatorySkippedRaw !== null) {
    mandatorySkipped = nonNegativeInteger(mandatorySkippedRaw);
    if (mandatorySkipped === null || mandatorySkipped > skipped) {
      issues.add('tests_mandatory_skipped_invalid', 'tests.mandatorySkipped must be an integer between 0 and skipped.');
      mandatorySkipped = null;
    }
  }

  let outcome = 'passed';
  if (total !== computedTotal) outcome = 'inconsistent';
  else if (failed > 0) outcome = 'failed';
  else if (computedTotal === 0) outcome = 'empty';
  else if (mandatorySkipped !== null && mandatorySkipped > 0) outcome = 'incomplete';
  else if (skipped > 0) outcome = 'incomplete';

  if (failed > 0) {
    issues.add('tests_failed', `${failed} test(s) failed; a failed mandatory flow blocks GO.`);
  }
  if (computedTotal === 0 && failed === 0) {
    issues.add('tests_empty', 'No tests were run; zero executed tests cannot support GO.');
  }
  if (mandatorySkipped !== null && mandatorySkipped > 0) {
    issues.add('mandatory_tests_skipped', `${mandatorySkipped} mandatory test(s) were skipped; a skip is not a pass.`);
  } else if (skipped > 0) {
    issues.add('tests_skipped', `${skipped} test(s) were skipped and are not counted as passed.`, 'limitation');
  }

  return { present: true, total, passed, failed, skipped, mandatorySkipped, consistent: total === computedTotal, outcome };
}

function emptySeverityMap(value = null) {
  return { critical: value, high: value, medium: value, low: value };
}

function normalizeDefects(input, issues, missing) {
  const raw = input.defects;
  if (raw === undefined || raw === null) {
    markMissing(missing, 'defects');
    return null;
  }

  if (Array.isArray(raw)) {
    const open = emptySeverityMap(0);
    const closed = emptySeverityMap(0);
    let unknownSeverity = 0;
    let unknownStatus = 0;
    const blockingOpen = [];
    for (const item of raw.slice(0, 500)) {
      if (!isPlainObject(item)) {
        unknownSeverity += 1;
        continue;
      }
      const severity = typeof item.severity === 'string' ? item.severity.trim().toLowerCase() : null;
      if (!SEVERITIES.includes(severity)) {
        unknownSeverity += 1;
        continue;
      }
      const statusRaw = typeof item.status === 'string' ? item.status.trim().toLowerCase() : null;
      const isOpen = statusRaw === 'open' || statusRaw === 'unresolved' || statusRaw === 'new' || statusRaw === 'in_progress' || statusRaw === 'in-progress';
      const isClosed = statusRaw === 'closed' || statusRaw === 'resolved' || statusRaw === 'fixed' || statusRaw === 'done';
      if (!isOpen && !isClosed) {
        unknownStatus += 1;
        continue;
      }
      if (isOpen) open[severity] += 1;
      else closed[severity] += 1;
      if (isOpen && (severity === 'critical' || severity === 'high')) {
        blockingOpen.push({
          id: cleanText(item.defectId ?? item.id ?? null, 120) ?? `defect-${blockingOpen.length + 1}`,
          severity,
          title: cleanText(item.title ?? item.summary ?? null, 240) ?? null,
        });
      }
    }
    const reported = open.critical + open.high + open.medium + open.low + closed.critical + closed.high + closed.medium + closed.low;
    if (unknownSeverity > 0) issues.add('defects_invalid_severity', `${unknownSeverity} defect record(s) had no valid severity; they are shown as unknown.`);
    if (unknownStatus > 0) issues.add('defects_unknown_status', `${unknownStatus} defect record(s) had no open/closed status; an unknown status cannot rule out a blocker.`);
    if (open.critical > 0 || open.high > 0) {
      issues.add('open_blocking_defects', `${open.critical} open critical and ${open.high} open high defect(s) block GO.`);
    }
    return {
      present: true,
      source: 'records',
      recordsReported: reported,
      open,
      closed,
      unknownSeverity,
      unknownStatus,
      blockingOpen,
      complete: unknownSeverity === 0 && unknownStatus === 0,
    };
  }

  if (!isPlainObject(raw)) {
    issues.add('defects_invalid', 'Defect data must be an array of records or a severity summary object.');
    markMissing(missing, 'defects');
    return null;
  }

  let openRaw;
  let closedRaw;
  if (isPlainObject(raw.open) || isPlainObject(raw.closed)) {
    openRaw = isPlainObject(raw.open) ? raw.open : raw;
    closedRaw = isPlainObject(raw.closed) ? raw.closed : null;
  } else {
    openRaw = isPlainObject(raw.bySeverity) ? raw.bySeverity : raw;
    closedRaw = null;
  }

  const readSeverityCount = (source, severity, missingField) => {
    if (source === null) return null;
    const value = source[severity];
    if (value === undefined && source === raw && raw.open === undefined) {
      // Direct summaries are allowed to omit a severity only as unknown, not zero.
      return null;
    }
    if (isPlainObject(value)) {
      const openCount = nonNegativeInteger(value.open);
      return openCount;
    }
    const count = nonNegativeInteger(value);
    if (count === null) {
      issues.add('defects_counts_invalid', `Defect count for ${severity} is not a non-negative integer.`);
      return null;
    }
    return count;
  };

  const open = emptySeverityMap(null);
  const closed = emptySeverityMap(null);
  for (const severity of SEVERITIES) {
    open[severity] = readSeverityCount(openRaw, severity);
    if (open[severity] === null) markMissing(missing, `defects.open.${severity}`);
    if (closedRaw !== null) {
      const v = closedRaw[severity];
      closed[severity] = isPlainObject(v) ? nonNegativeInteger(v.open ?? v.closed) : nonNegativeInteger(v);
    }
  }
  if (closedRaw === null) {
    // closed counts are optional; if raw is an open/closed shape honour nested values
    for (const severity of SEVERITIES) {
      if (isPlainObject(openRaw) && isPlainObject(openRaw[severity])) closed[severity] = nonNegativeInteger(openRaw[severity].closed);
    }
  }

  const blockingOpen = [];
  for (const severity of ['critical', 'high']) {
    if ((open[severity] ?? 0) > 0) blockingOpen.push({ id: `count:${severity}`, severity, title: null });
  }
  if ((open.critical ?? 0) > 0 || (open.high ?? 0) > 0) {
    issues.add('open_blocking_defects', `${open.critical ?? 0} open critical and ${open.high ?? 0} open high defect(s) block GO.`);
  }
  return {
    present: true,
    source: 'summary',
    recordsReported: null,
    open,
    closed,
    unknownSeverity: 0,
    unknownStatus: 0,
    blockingOpen,
    complete: SEVERITIES.every((severity) => open[severity] !== null),
  };
}

function normalizeHelp(input, issues, missing) {
  const helpRaw = isPlainObject(input.help) ? input.help : {};
  const coverageRaw = helpRaw.coverage ?? input.helpCoverage ?? null;
  const searchRaw = helpRaw.search ?? helpRaw.benchmark ?? input.helpSearch ?? input.helpBenchmark ?? null;

  let coverage = null;
  if (!isPlainObject(coverageRaw)) {
    markMissing(missing, 'help.coverage');
  } else {
    const summary = isPlainObject(coverageRaw.summary) ? coverageRaw.summary : coverageRaw;
    const readGroup = (group, name) => {
      if (!isPlainObject(group)) {
        markMissing(missing, `help.coverage.${name}`);
        return { total: null, mapped: null, missing: null };
      }
      const total = nonNegativeInteger(group.total);
      const mapped = nonNegativeInteger(group.mapped);
      const missingCount = nonNegativeInteger(group.missing);
      if (total === null) markMissing(missing, `help.coverage.${name}.total`);
      if (mapped === null) markMissing(missing, `help.coverage.${name}.mapped`);
      if (missingCount === null) markMissing(missing, `help.coverage.${name}.missing`);
      return { total, mapped, missing: missingCount };
    };
    const screens = readGroup(summary.screens, 'screens');
    const actions = readGroup(summary.actions, 'actions');
    const failures = nonNegativeInteger(summary.failures ?? (Array.isArray(coverageRaw.failures) ? coverageRaw.failures.length : undefined));
    if (failures === null) markMissing(missing, 'help.coverage.failures');
    const ok = coverageRaw.ok === true;
    if (!ok) issues.add('help_coverage_failed', 'Help coverage is not reported as ok; missing mappings or failures block GO.');
    if (failures !== null && failures > 0) issues.add('help_coverage_failures', `${failures} help coverage failure(s) were reported.`);
    if (screens.missing !== null && screens.missing > 0) issues.add('help_coverage_screens_missing', `${screens.missing} screen(s) have no working help mapping.`);
    if (actions.missing !== null && actions.missing > 0) issues.add('help_coverage_actions_missing', `${actions.missing} action(s) have no working help mapping.`);
    coverage = { present: true, ok, screens, actions, failures };
  }

  let search = null;
  if (!isPlainObject(searchRaw)) {
    markMissing(missing, 'help.search');
  } else {
    const normalizeRate = (value) => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
      if (value > 1 && value <= 100) return value / 100;
      return value <= 1 ? value : null;
    };
    const total = nonNegativeInteger(searchRaw.total);
    const top1Rate = normalizeRate(searchRaw.top1Rate);
    const top3Rate = normalizeRate(searchRaw.top3Rate);
    const critical = isPlainObject(searchRaw.critical) ? searchRaw.critical : null;
    const criticalAllTop1Hit = typeof critical?.allTop1Hit === 'boolean'
      ? critical.allTop1Hit
      : (typeof searchRaw.criticalAllTop1Hit === 'boolean' ? searchRaw.criticalAllTop1Hit : null);
    const reviewed = typeof searchRaw.reviewed === 'boolean' ? searchRaw.reviewed : null;
    const latencyRaw = isPlainObject(searchRaw.latency) ? searchRaw.latency : {};
    const p95Ms = nonNegativeNumber(latencyRaw.p95Ms ?? searchRaw.p95Ms);
    if (total === null) markMissing(missing, 'help.search.total');
    if (top3Rate === null) markMissing(missing, 'help.search.top3Rate');
    if (criticalAllTop1Hit === null) markMissing(missing, 'help.search.critical.allTop1Hit');
    if (p95Ms === null) markMissing(missing, 'help.search.latency.p95Ms');
    if (reviewed === null) markMissing(missing, 'help.search.reviewed');

    let pass = true;
    let hardFail = false;
    if (total !== null && total < 50) {
      pass = false;
      hardFail = true;
      issues.add('help_search_benchmark_below_minimum', `The help search benchmark reports ${total} queries; fewer than 50 cannot satisfy H07.`);
    }
    if (top3Rate !== null && top3Rate < 0.95) {
      pass = false;
      hardFail = true;
      issues.add('help_search_top3_below_target', `Help search top-3 hit rate ${formatRate(top3Rate)} is below the 95% target.`);
    }
    if (criticalAllTop1Hit === false) {
      pass = false;
      hardFail = true;
      issues.add('help_search_critical_query_missed', 'A critical safety help query did not hit the correct article first.');
    }
    if (p95Ms !== null && p95Ms > 200) {
      pass = false;
      hardFail = true;
      issues.add('help_search_p95_above_target', `Warm help search p95 ${p95Ms} ms is above the 200 ms target.`);
    }
    if (reviewed === true) {
      // Reviewed is required for an unqualified GO; a provisional/unreviewed run is a boundary.
    } else {
      pass = false;
      issues.add('help_search_unreviewed', 'The help search benchmark is not marked reviewed; it is a provisional boundary.', 'limitation');
    }
    search = {
      present: true,
      total,
      top1Rate,
      top3Rate,
      criticalAllTop1Hit,
      reviewed,
      latency: { p95Ms },
      pass,
      hardFail,
    };
  }

  return { coverage, search };
}

function normalizePerformance(input, issues, missing) {
  const raw = input.performance ?? input.performanceEvidence ?? null;
  if (raw === undefined || raw === null) {
    markMissing(missing, 'performance');
    return null;
  }
  if (!isPlainObject(raw)) {
    issues.add('performance_invalid', 'Performance evidence must be a structured object (or a performanceEvidence evaluation report).');
    markMissing(missing, 'performance');
    return null;
  }
  let verdict = typeof raw.verdict === 'string' ? raw.verdict.trim().toLowerCase() : null;
  if (verdict === null && typeof raw.status === 'string') verdict = raw.status.trim().toLowerCase();
  if (verdict === null && typeof raw.passed === 'boolean') verdict = raw.passed ? 'pass' : 'fail';
  if (!['pass', 'fail', 'incomplete', 'unverified'].includes(verdict)) {
    issues.add('performance_verdict_invalid', 'Performance evidence has no recognized pass/fail/incomplete/unverified verdict.');
    markMissing(missing, 'performance.verdict');
    verdict = null;
  }
  if (verdict !== null && verdict !== 'pass') {
    issues.add(`performance_${verdict}`, `Performance evidence verdict is ${verdict}; it cannot support GO.`);
  }
  if (raw.releaseBlocked === true) {
    issues.add('performance_release_blocked', 'Performance evidence reports releaseBlocked=true.');
  }
  const contextsUsed = Array.isArray(raw.contextsUsed)
    ? raw.contextsUsed.slice(0, 20).map((item) => cleanText(item, 60)).filter((item) => item !== null)
    : [];
  const gateCount = nonNegativeInteger(raw.counts?.gates ?? raw.gates?.length ?? null);
  return {
    present: true,
    verdict: verdict ?? null,
    contextsUsed,
    gateCount,
    criticalGateFailed: raw.criticalGateFailed === true,
    releaseBlocked: raw.releaseBlocked === true,
  };
}

function normalizeQualification(input, issues, missing) {
  let raw = input.elapsedQualificationDays ?? input.qualificationDays ?? input.elapsedQualification ?? null;
  let explicitRequired = input.requiredQualificationDays;
  if (raw === null || raw === undefined) {
    const qual = isPlainObject(input.qualification) ? input.qualification : null;
    if (qual !== null) {
      raw = qual.elapsed ?? qual;
      if (explicitRequired === undefined && qual.requiredDays !== undefined) explicitRequired = qual.requiredDays;
    }
  }
  let days = null;
  let requiredFromRaw = null;
  if (typeof raw === 'number') {
    days = nonNegativeNumber(raw);
  } else if (isPlainObject(raw)) {
    if (raw.days !== undefined) days = nonNegativeNumber(raw.days);
    else if (raw.elapsedDays !== undefined) days = nonNegativeNumber(raw.elapsedDays);
    else if (raw.actualDays !== undefined) days = nonNegativeNumber(raw.actualDays);
    else if (typeof raw.wallMs === 'number' && Number.isFinite(raw.wallMs) && raw.wallMs >= 0) days = raw.wallMs / DAY_MS;
    else if (isPlainObject(raw.elapsed)) {
      if (raw.elapsed.days !== undefined) days = nonNegativeNumber(raw.elapsed.days);
      else if (typeof raw.elapsed.wallMs === 'number' && Number.isFinite(raw.elapsed.wallMs) && raw.elapsed.wallMs >= 0) days = raw.elapsed.wallMs / DAY_MS;
      if (raw.requiredDays !== undefined) requiredFromRaw = nonNegativeNumber(raw.requiredDays);
      else if (raw.elapsed.requiredMs !== undefined) {
        const reqMs = nonNegativeNumber(raw.elapsed.requiredMs);
        if (reqMs !== null) requiredFromRaw = reqMs / DAY_MS;
      }
    }
    if (raw.requiredDays !== undefined && requiredFromRaw === null) requiredFromRaw = nonNegativeNumber(raw.requiredDays);
    if (raw.requiredMs !== undefined && requiredFromRaw === null) {
      const reqMs = nonNegativeNumber(raw.requiredMs);
      if (reqMs !== null) requiredFromRaw = reqMs / DAY_MS;
    }
  }
  if (days === null) {
    issues.add('qualification_days_missing_or_invalid', 'elapsedQualificationDays is missing or not a finite non-negative number; it is shown as pending / unknown.');
    markMissing(missing, 'elapsedQualificationDays');
  }
  let requiredDays = OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS;
  if (explicitRequired !== undefined) {
    const parsed = nonNegativeNumber(explicitRequired);
    if (parsed === null) {
      issues.add('qualification_required_days_invalid', 'requiredQualificationDays must be a finite non-negative number; the default 14-day requirement is used.');
    } else {
      requiredDays = parsed;
    }
  } else if (requiredFromRaw !== null) {
    requiredDays = requiredFromRaw;
  }
  if (days !== null && days < requiredDays) {
    issues.add(
      'qualification_below_required',
      `Elapsed qualification is ${formatDays(days)} of ${formatDays(requiredDays)} required days; the overall verdict is capped at LIMITED.`,
      'limitation',
    );
  }
  return {
    present: days !== null,
    elapsedDays: days,
    requiredDays,
    met: days !== null && days >= requiredDays,
  };
}

/* -------------------------------------------------------------------------- */
/* Evidence, actions, mandatory requirements and before/after                 */
/* -------------------------------------------------------------------------- */

function validateEvidencePath(value) {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  if (path.length < 3 || path.length > 300) return null;
  if (path.startsWith('/') || path.startsWith('~')) return null;
  if (path.includes('\\') || path.includes('\u0000')) return null;
  if (!/^[A-Za-z0-9._\-/]+$/.test(path)) return null;
  const segments = path.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) return null;
  if (redactOwnerReportText(path) !== path) return null;
  return path;
}

function normalizeEvidence(input, issues, missing) {
  const raw = input.evidencePaths ?? input.evidence ?? null;
  if (raw === undefined || raw === null || !Array.isArray(raw) || raw.length === 0) {
    markMissing(missing, 'evidencePaths');
    return { entries: [], withheld: 0 };
  }

  const byPath = new Map();
  const withheld = [];
  for (let index = 0; index < Math.min(raw.length, 500); index += 1) {
    const item = raw[index];
    let pathCandidate;
    let label;
    if (typeof item === 'string') {
      pathCandidate = item;
      label = null;
    } else if (isPlainObject(item)) {
      pathCandidate = item.path ?? item.evidencePath ?? item.href ?? item.file;
      label = cleanText(item.label ?? item.supports ?? item.description ?? item.scopeId ?? null, 240);
    } else {
      pathCandidate = null;
      label = null;
    }
    const path = validateEvidencePath(pathCandidate);
    if (path === null) {
      withheld.push({
        path: null,
        label: label ?? OWNER_READINESS_UNKNOWN,
        withheld: true,
      });
      issues.add('evidence_path_withheld', 'An evidence path was not a safe repo-relative POSIX path and was withheld from the report.');
      continue;
    }
    if (byPath.has(path)) {
      const existing = byPath.get(path);
      if (existing.label === null && label !== null) existing.label = label;
      continue;
    }
    byPath.set(path, { path, label, withheld: false });
  }

  const entries = [...byPath.values()].sort((a, b) => compareStrings(a.path, b.path));
  for (const item of withheld) entries.push(item);
  const out = entries.map((item, index) => ({
    ref: `E${index + 1}`,
    path: item.path,
    label: item.label,
    withheld: item.withheld,
  }));
  if (out.length === 0) markMissing(missing, 'evidencePaths');
  return { entries: out, withheld: withheld.length };
}

function normalizeActionList(raw) {
  if (raw === undefined || raw === null) return null;
  const list = stringList(raw, { maxItems: 80, maxLength: 400 });
  return list.length > 0 ? list : null;
}

function normalizeBeforeAfter(input) {
  const raw = input.beforeAfter ?? input.comparison ?? null;
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 100)) {
    if (!isPlainObject(item)) continue;
    const capability = cleanText(item.capability ?? item.name ?? item.title ?? null, 200);
    const before = cleanText(item.before ?? item.previous ?? null, 300);
    const after = cleanText(item.after ?? item.current ?? null, 300);
    const verdict = normalizeVerdict(item.verdict) ?? null;
    if (capability === null || before === null || after === null) continue;
    out.push({ capability, before, after, verdict });
  }
  return out;
}

function normalizeMandatory(input, issues, missing) {
  const unmet = [];
  const addUnmet = (id, status) => {
    if (!unmet.some((item) => item.id === id)) unmet.push({ id, status });
  };

  const drawl = input.missingMandatory;
  if (Array.isArray(drawl)) {
    for (const item of drawl) {
      let id;
      if (typeof item === 'string') id = cleanText(item, 160);
      else if (isPlainObject(item)) id = cleanText(item.id ?? item.requirementId ?? item.requirement ?? null, 160);
      else id = null;
      if (id !== null) addUnmet(id, 'missing');
    }
  }

  let raw = input.mandatoryRequirements ?? input.mandatory ?? input.requirements ?? null;
  if (isPlainObject(raw)) {
    raw = Object.keys(raw).sort(compareStrings).map((key) => ({ id: key, status: raw[key] }));
  }
  let total = 0;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      let entry;
      if (typeof item === 'string') entry = { id: item, status: null };
      else if (isPlainObject(item)) entry = item;
      else continue;
      if (entry.mandatory === false) continue;
      const id = cleanText(entry.id ?? entry.requirementId ?? entry.requirement ?? entry.key ?? null, 160) ?? `requirement-${total + 1}`;
      let status = typeof entry.status === 'string' ? entry.status.trim().toLowerCase() : null;
      if (status === null && typeof entry.verdict === 'string') status = entry.verdict.trim().toLowerCase();
      if (status === null && typeof entry.passed === 'boolean') status = entry.passed ? 'passed' : 'failed';
      if (status === null && typeof entry.satisfied === 'boolean') status = entry.satisfied ? 'passed' : 'missing';
      total += 1;
      const passLike = ['pass', 'passed', 'met', 'verified', 'complete', 'completed', 'satisfied', 'ok'].includes(status);
      if (!passLike) {
        addUnmet(id, status ?? 'pending / unknown');
      }
    }
  }

  if (unmet.length > 0) {
    issues.add('mandatory_unmet', `${unmet.length} mandatory requirement(s) are not passed or are missing; unqualified GO is blocked.`);
  }
  return { supplied: total, unmet };
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

export function digestOwnerReadinessReport(report) {
  if (!isPlainObject(report)) {
    fail('ownerReadinessReport/invalid-report', 'A report must be a plain object to digest.');
  }
  const copy = {};
  for (const key of Object.keys(report)) {
    if (key === 'digest') continue;
    copy[key] = report[key];
  }
  return sha256Text(canonicalJson(copy));
}

/**
 * Recompute the digest and check non-negotiable report invariants. Never throws
 * for a malformed report; a modified report is detectable.
 */
export function verifyOwnerReadinessReport(report) {
  if (!isPlainObject(report)) {
    return deepFreeze({ valid: false, digest: null, expectedDigest: null, reason: 'report must be a plain object' });
  }
  if (report.schema !== OWNER_READINESS_REPORT_SCHEMA) {
    return deepFreeze({
      valid: false,
      digest: typeof report.digest === 'string' ? report.digest : null,
      expectedDigest: null,
      reason: `report.schema must be "${OWNER_READINESS_REPORT_SCHEMA}"`,
    });
  }
  let expectedDigest;
  try {
    expectedDigest = digestOwnerReadinessReport(report);
  } catch (error) {
    return deepFreeze({
      valid: false,
      digest: typeof report.digest === 'string' ? report.digest : null,
      expectedDigest: null,
      reason: error && error.message ? error.message : 'report is not canonical JSON',
    });
  }
  const digest = typeof report.digest === 'string' ? report.digest : null;
  if (digest !== expectedDigest) {
    return deepFreeze({
      valid: false,
      digest,
      expectedDigest,
      reason: 'report digest does not match canonical report contents',
    });
  }
  if (!OWNER_READINESS_VERDICTS.includes(report.verdict)) {
    return deepFreeze({ valid: false, digest, expectedDigest, reason: 'report verdict is not NO-GO, LIMITED or GO' });
  }
  if (!isPlainObject(report.kiorly) || report.kiorly.verdict !== 'NO-GO' || report.kiorly.realAccessAuthorized !== false) {
    return deepFreeze({ valid: false, digest, expectedDigest, reason: 'Kiorly boundary invariant violated' });
  }
  const verdictRows = Array.isArray(report.verdicts) ? report.verdicts : [];
  if (verdictRows.some((row) => !OWNER_READINESS_VERDICTS.includes(row?.verdict))) {
    return deepFreeze({ valid: false, digest, expectedDigest, reason: 'a verdict row uses a value outside NO-GO/LIMITED/GO' });
  }
  const kiorlyRows = verdictRows.filter((row) => row?.scopeId === OWNER_READINESS_KIORLY_SCOPE_ID);
  if (kiorlyRows.length !== 1 || kiorlyRows[0].verdict !== 'NO-GO') {
    return deepFreeze({ valid: false, digest, expectedDigest, reason: 'Kiorly boundary row invariant violated' });
  }
  if (report.overall?.verdict !== report.verdict) {
    return deepFreeze({ valid: false, digest, expectedDigest, reason: 'overall verdict invariant violated' });
  }
  return deepFreeze({ valid: true, digest, expectedDigest, reason: null });
}

/**
 * Compose the deterministic owner readiness report from structured inputs.
 *
 * @param {object} input structured facts (see docs/implementation/workstreams/
 *   v10-r08-owner-readiness-report.md for the shape).
 * @param {{now?: number|string|Date}} [options] optional injected timestamp.
 * @returns {Readonly<object>} deep-frozen report with Markdown and `digest`.
 */
export function composeOwnerReadinessReport(input, options = {}) {
  if (!isPlainObject(input)) {
    fail('ownerReadinessReport/invalid-input', 'input must be a plain object of structured facts.');
  }
  if (!isPlainObject(options)) {
    fail('ownerReadinessReport/invalid-options', 'options must be a plain object.');
  }
  let injectedNow = null;
  if (options.now !== undefined) {
    injectedNow = parseTime(options.now);
    if (injectedNow === null) {
      fail('ownerReadinessReport/invalid-options', 'options.now must be a parseable epoch millisecond, ISO timestamp or Date.');
    }
  }

  const issues = createIssues();
  const missing = new Set();

  /* Report identity / supplied timestamp (never read the wall clock). */
  const reportId = cleanText(input.reportId, 200) ?? 'v10-r08-owner-readiness-report';
  let asOfMs = null;
  let asOfInvalid = false;
  if (input.asOf !== undefined || input.generatedAt !== undefined) {
    asOfMs = parseTime(input.asOf ?? input.generatedAt);
    if (asOfMs === null) {
      asOfInvalid = true;
      issues.add('invalid_as_of', 'The supplied report timestamp is not parseable; it is shown as pending / unknown.');
    }
  } else if (injectedNow !== null) {
    asOfMs = injectedNow;
  }

  /* Dossier integrity and scope verdicts. */
  const dossier = checkDossier(input, issues);
  const inputKiorlyClaim = checkKiorlyClaims(input, issues);
  const scopeInfo = normalizeScopes(input, issues, missing, dossier.supplied && input.scopeVerdicts === undefined
    && input.verdicts === undefined && input.scopes === undefined ? dossier.trusted : true);
  if (dossier.status === 'limited') issues.add('dossier_status_limited', 'The supplied verification dossier reports overall status limited; scope verdicts are capped accordingly.', 'limitation');

  let overall = 'GO';
  const capOverall = (value) => {
    if (VERDICT_RANK[value] < VERDICT_RANK[overall]) overall = value;
  };
  for (const row of scopeInfo.rows) capOverall(row.verdict);
  if (scopeInfo.kiorlyClaim || inputKiorlyClaim) capOverall('NO-GO');
  if (dossier.status === 'limited') capOverall('LIMITED');
  const dossierVerdict = isPlainObject(input.dossier) ? normalizeVerdict(input.dossier.verdict) : null;
  if (dossierVerdict === 'NO-GO') capOverall('NO-GO');
  else if (dossierVerdict === 'LIMITED') capOverall('LIMITED');

  const build = normalizeBuild(input, issues, missing);
  const provenance = normalizeProvenance(input, issues, missing);
  if (provenance !== null && provenance.verified !== true) {
    if (provenance.status === 'Limited') capOverall('LIMITED');
    else capOverall('NO-GO');
  }
  const tests = normalizeTests(input, issues, missing);
  const defects = normalizeDefects(input, issues, missing);
  const help = normalizeHelp(input, issues, missing);
  const performance = normalizePerformance(input, issues, missing);
  const qualification = normalizeQualification(input, issues, missing);
  const evidence = normalizeEvidence(input, issues, missing);

  const nextDecisions = normalizeActionList(input.nextDecisions ?? input.decisions);
  if (nextDecisions === null) markMissing(missing, 'nextDecisions');
  const safeActions = normalizeActionList(input.safeActions ?? input.safe);
  if (safeActions === null) markMissing(missing, 'safeActions');
  const prohibitedActions = normalizeActionList(input.prohibitedActions ?? input.prohibited);
  if (prohibitedActions === null) markMissing(missing, 'prohibitedActions');
  let rollbackRaw = input.rollback ?? input.rollbackProcedure ?? null;
  if (isPlainObject(rollbackRaw) && rollbackRaw.steps !== undefined) rollbackRaw = rollbackRaw.steps;
  const rollback = normalizeActionList(rollbackRaw);
  if (rollback === null) markMissing(missing, 'rollback');
  const ownerActions = normalizeActionList(input.ownerActions);
  if (ownerActions === null) markMissing(missing, 'ownerActions');

  const mandatory = normalizeMandatory(input, issues, missing);
  if (mandatory.unmet.length > 0) capOverall('NO-GO');

  /* Gates derived from supplied facts. */
  if (tests !== null) {
    if (tests.outcome === 'failed' || tests.outcome === 'empty' || tests.outcome === 'inconsistent') capOverall('NO-GO');
    else if (tests.outcome === 'incomplete') capOverall('LIMITED');
    if (tests.outcome === 'inconsistent') capOverall('NO-GO');
  }
  if (defects !== null) {
    if ((defects.open.critical ?? 0) > 0 || (defects.open.high ?? 0) > 0) capOverall('NO-GO');
    if (defects.unknownStatus > 0 || defects.unknownSeverity > 0) capOverall('NO-GO');
    if (defects.source === 'summary' && !defects.complete) capOverall('NO-GO');
  }
  if (help.coverage !== null) {
    if (!help.coverage.ok || help.coverage.failures !== 0
      || help.coverage.screens.missing !== 0 || help.coverage.actions.missing !== 0
      || help.coverage.screens.total === null || help.coverage.actions.total === null) {
      capOverall('NO-GO');
    }
  }
  if (help.search !== null) {
    if (help.search.pass !== true) {
      if (help.search.reviewed === false || help.search.reviewed === null) capOverall('LIMITED');
      else capOverall('NO-GO');
    }
  }
  if (performance !== null) {
    if (performance.verdict !== 'pass' || performance.releaseBlocked === true) capOverall('NO-GO');
  }
  if (qualification.elapsedDays !== null && !qualification.met) capOverall('LIMITED');
  if (build !== null && build.signing !== null
    && (build.signing.mode === 'ad-hoc' || build.signing.mode === 'unsigned'
      || build.signing.verified === false || build.signing.notarized === false)) {
    capOverall('LIMITED');
    issues.add('signing_not_verified', 'Build signing is ad-hoc, unsigned or reported as not verified/not notarized; verified Developer ID + notarization is required for an unqualified GO.', 'limitation');
  }
  if (provenance !== null && provenance.status === 'Limited') capOverall('LIMITED');
  if (asOfInvalid) capOverall('NO-GO');

  if (missing.size > 0) {
    capOverall('NO-GO');
  }

  /* Missing fields become explicit blocker issues (and are never invented). */
  for (const field of [...missing].sort(compareStrings)) {
    issues.add(`missing:${field}`, `Required input "${field}" is missing; it is shown as pending / unknown.`);
  }
  if (missing.size > 0) capOverall('NO-GO');

  if (missing.size > 0) capOverall('NO-GO');
  let issueList = issues.list();
  if (issueList.some((issue) => issue.severity === 'blocker')) capOverall('NO-GO');
  issueList = issues.list();
  const blockerCodes = issueList.filter((issue) => issue.severity === 'blocker').map((issue) => issue.code);
  const scopeLimitations = scopeInfo.rows.flatMap((row) => row.verdict === 'LIMITED' ? row.limitations : []);
  const operationalLimitations = [];
  const pushLimitation = (text) => {
    if (typeof text === 'string' && text.length > 0 && !operationalLimitations.includes(text)) operationalLimitations.push(text);
  };
  for (const text of scopeLimitations) pushLimitation(text);
  if (input.limitations !== undefined) {
    for (const text of stringList(input.limitations, { maxItems: 30, maxLength: 400 })) pushLimitation(text);
  }
  if (tests !== null && tests.skipped > 0 && (tests.mandatorySkipped ?? 0) === 0) {
    pushLimitation(`${tests.skipped} test(s) were skipped and are not counted as passed.`);
  }
  if (provenance !== null && provenance.status === 'Limited') {
    pushLimitation(provenance.remedies.length > 0
      ? `Release provenance is Limited: ${provenance.remedies.join('; ')}`
      : 'Release provenance is Limited; unqualified GO is not available.');
  }
  if (qualification.elapsedDays !== null && !qualification.met) {
    pushLimitation(`Elapsed qualification is ${formatDays(qualification.elapsedDays)} of ${formatDays(qualification.requiredDays)} required days.`);
  }
  if (help.search !== null && help.search.reviewed !== true) {
    pushLimitation('The help search benchmark is not marked reviewed (provisional).');
  }
  if (build !== null && build.signing !== null
    && (build.signing.mode === 'ad-hoc' || build.signing.mode === 'unsigned'
      || build.signing.verified === false || build.signing.notarized === false)) {
    pushLimitation('Build signing is not verified Developer ID + notarized.');
  }
  if (scopeInfo.kiorlyClaim || inputKiorlyClaim) pushLimitation('A Kiorly access claim was rejected; no real Kiorly access is authorized.');
  if (dossier.status === 'limited') pushLimitation('The supplied verification dossier reports overall status limited.');
  if (overall === 'GO' && operationalLimitations.length > 0) overall = 'LIMITED';

  /* Normalize before/after rows (optional table). */
  const beforeAfter = normalizeBeforeAfter(input);

  /* Verdicts including the always-NO-GO reserved boundary. */
  const kiorlyRow = {
    scopeId: OWNER_READINESS_KIORLY_SCOPE_ID,
    kind: 'future-restricted-review',
    capabilityId: null,
    label: 'Future restricted Kiorly review',
    verdict: 'NO-GO',
    status: 'not_authorized',
    limitations: [KIORLY_BOUNDARY],
    blockingReasons: [],
    missing: false,
  };
  const verdictRows = [...scopeInfo.rows, kiorlyRow];
  const kiorly = {
    scopeId: OWNER_READINESS_KIORLY_SCOPE_ID,
    label: 'Future restricted Kiorly review',
    verdict: 'NO-GO',
    state: 'not_authorized',
    realAccessAuthorized: false,
    accessAuthorized: false,
    syntheticRehearsalOnly: true,
    syntheticSuccessGrantsAccess: false,
    reason: KIORLY_REASON,
  };

  /* Deduplicate the operational limitation list (stable first-seen order). */
  const limitations = [];
  for (const text of operationalLimitations) if (!limitations.includes(text)) limitations.push(text);
  const missingList = [...missing].sort(compareStrings);
  const blockerList = [...new Set([...blockerCodes, ...missingList.map((field) => `missing:${field}`)])].sort(compareStrings);
  const overallStatus = overall === 'GO' ? 'verified' : overall === 'LIMITED' ? 'limited' : 'blocked';

  const base = {
    schema: OWNER_READINESS_REPORT_SCHEMA,
    version: OWNER_READINESS_REPORT_VERSION,
    reportId,
    asOf: isoOrNull(asOfMs),
    verdict: overall,
    status: overallStatus,
    overall: {
      verdict: overall,
      status: overallStatus,
      blockers: blockerList,
      missing: missingList,
      limitations,
    },
    verdicts: verdictRows,
    scopeVerdicts: scopeInfo.rows,
    sandboxVerdict: scopeInfo.rows.find((row) => row.kind === 'sandbox')?.verdict ?? null,
    generalVerdict: scopeInfo.rows.find((row) => row.kind === 'general')?.verdict ?? null,
    capabilityVerdicts: scopeInfo.rows.filter((row) => row.kind === 'capability'),
    kiorly,
    build,
    provenance,
    tests,
    defects,
    help,
    performance,
    qualification,
    evidenceIndex: evidence.entries,
    withheldEvidencePaths: evidence.withheld,
    beforeAfter,
    nextDecisions: nextDecisions ?? [],
    safeActions: safeActions ?? [],
    prohibitedActions: prohibitedActions ?? [],
    rollback: rollback ?? [],
    ownerActions: ownerActions ?? [],
    limitations,
    missing: missingList,
    mandatory,
    issues: issueList,
    blockers: blockerList,
    reportLimits: [...OWNER_READINESS_REPORT_LIMITS],
    missingFieldFlags: {
      nextDecisions: nextDecisions === null,
      safeActions: safeActions === null,
      prohibitedActions: prohibitedActions === null,
      rollback: rollback === null,
      ownerActions: ownerActions === null,
    },
  };

  const markdown = renderReportMarkdown(base);

  const payload = { ...base, markdown };
  const digest = digestOwnerReadinessReport(payload);
  return deepFreeze({ ...payload, digest });
}

/** Convenience: compose and return only the Markdown string. */
export function composeOwnerReadinessMarkdown(input, options = {}) {
  return composeOwnerReadinessReport(input, options).markdown;
}

/* -------------------------------------------------------------------------- */
/* Markdown renderer                                                          */
/* -------------------------------------------------------------------------- */

function boundaryForRow(row) {
  if (row.limitations.length > 0) return row.limitations.join('; ');
  if (row.blockingReasons.length > 0) return row.blockingReasons.join('; ');
  if (row.missing) return OWNER_READINESS_UNKNOWN;
  return '—';
}

function scopeLabel(row) {
  if (row.kind === 'sandbox') return 'Sandbox';
  if (row.kind === 'general') return 'General use';
  if (row.kind === 'capability') return `Capability ${mdCode(row.scopeId)}`;
  return row.label;
}

function renderReportMarkdown(report) {
  const lines = [];
  const unknown = OWNER_READINESS_UNKNOWN;

  lines.push('# Shall Control Center — تقرير جاهزية المالك | Owner Readiness Report');
  lines.push('');
  lines.push(`**Report ID:** ${mdCode(report.reportId)} · **As of:** ${report.asOf === null ? unknown : mdCode(report.asOf)} · **Schema:** ${mdCode(report.schema)}`);
  lines.push('');

  /* Arabic executive summary. */
  lines.push('## الملخص التنفيذي — Arabic executive summary');
  lines.push('');
  const issueBlockers = report.blockers.filter((code) => !code.startsWith('missing:') && !code.startsWith('scope_missing:'));
  lines.push(`**الحكم الإجمالي / Overall verdict:** **${report.verdict}** — ${report.verdict === 'GO' ? 'الأدلة الإلزامية مكتملة ضمن النطاق المعلن.' : report.verdict === 'LIMITED' ? 'النتيجة محدودة بحدود صريحة أعلاه.' : 'يوجد نقص في الأدلة الإلزامية أو مانع.'}`);
  if (report.missing.length > 0) {
    lines.push('');
    lines.push(`- **الحقول الإلزامية الناقصة / Missing mandatory inputs:** ${report.missing.map(mdCode).join(', ')}.`);
  }
  if (report.mandatory.unmet.length > 0) {
    lines.push('');
    lines.push(`- **متطلبات إلزامية غير مستوفاة / Unmet mandatory requirements:** ${report.mandatory.unmet.map((item) => `${mdCode(item.id)} (${item.status})`).join(', ')}.`);
  }
  if (report.verdict === 'NO-GO' && issueBlockers.length > 0) {
    lines.push('');
    lines.push(`- **موانع / Blockers:** ${issueBlockers.slice(0, 12).map(mdCode).join(', ')}.`);
  }
  lines.push('');
  for (const row of report.scopeVerdicts) {
    let suffix = '';
    if (row.verdict === 'LIMITED') suffix = ` — ${mdInline(row.limitations.join('; '))}`;
    else if (row.verdict === 'NO-GO' && row.blockingReasons.length > 0) suffix = ` — ${mdInline(row.blockingReasons.join('; '))}`;
    else if (row.missing) suffix = ` — ${unknown}`;
    lines.push(`- **${scopeLabel(row)}:** **${row.verdict}**${suffix}`);
  }
  lines.push(`- **Future restricted Kiorly review:** **NO-GO** — لا وصول حقيقي؛ synthetic rehearsal only؛ أي نجاح اصطناعي لا يمنح وصولًا؛ يلزم قرار مالك صريح لأي خطوة لاحقة.`);
  lines.push('');

  if (report.tests === null) {
    lines.push(`- **الاختبارات / Tests:** ${unknown}.`);
  } else {
    lines.push(`- **الاختبارات / Tests:** ${report.tests.passed} passed · ${report.tests.failed} failed · ${report.tests.skipped} skipped (${report.tests.total} total) — ${report.tests.outcome}.`);
  }
  if (report.defects === null) {
    lines.push(`- **العيوب / Defects:** ${unknown} — لا ندّعي خلوًا من العيوب.`);
  } else {
    lines.push(`- **العيوب / Defects:** open critical ${report.defects.open.critical ?? unknown} · high ${report.defects.open.high ?? unknown} · medium ${report.defects.open.medium ?? unknown} · low ${report.defects.open.low ?? unknown} — لا ندّعي خلوًا من العيوب.`);
  }
  if (report.help.coverage === null && report.help.search === null) {
    lines.push(`- **المساعدة / Help:** ${unknown}.`);
  } else {
    const coverageText = report.help.coverage === null
      ? unknown
      : `${report.help.coverage.ok ? 'ok' : 'not ok'} — screens ${report.help.coverage.screens.mapped ?? unknown}/${report.help.coverage.screens.total ?? unknown}, actions ${report.help.coverage.actions.mapped ?? unknown}/${report.help.coverage.actions.total ?? unknown}, failures ${report.help.coverage.failures ?? unknown}`;
    const searchText = report.help.search === null
      ? unknown
      : `top-3 ${formatRate(report.help.search.top3Rate)}, critical top-1 ${report.help.search.criticalAllTop1Hit === null ? unknown : report.help.search.criticalAllTop1Hit ? 'yes' : 'no'}, warm p95 ${report.help.search.latency.p95Ms === null ? unknown : `${report.help.search.latency.p95Ms} ms`}`;
    lines.push(`- **المساعدة والبحث / Help & search:** coverage ${mdInline(coverageText)}; search ${mdInline(searchText)}.`);
  }
  if (report.performance === null) {
    lines.push(`- **الأداء / Performance:** ${unknown}.`);
  } else {
    lines.push(`- **الأداء / Performance:** ${report.performance.verdict === null ? unknown : report.performance.verdict}${report.performance.gateCount !== null ? ` · ${report.performance.gateCount} gates` : ''}.`);
  }
  if (report.qualification.elapsedDays === null) {
    lines.push(`- **وقت التأهيل الفعلي / Elapsed qualification:** ${unknown} (required ${formatDays(report.qualification.requiredDays)} days).`);
  } else {
    lines.push(`- **وقت التأهيل الفعلي / Elapsed qualification:** ${formatDays(report.qualification.elapsedDays)} / ${formatDays(report.qualification.requiredDays)} days — ${report.qualification.met ? 'met' : 'partial'}.`);
  }
  const sentence = (text) => (/[.!?؟]$/.test(text) ? text : `${text}.`);
  lines.push(`- **التراجع / Rollback:** ${report.rollback.length > 0 ? sentence(mdInline(report.rollback[0] + (report.rollback.length > 1 ? ` (+${report.rollback.length - 1} more steps)` : ''))) : `${unknown}.`}`);
  lines.push(`- **القرار التالي / Next decision:** ${report.nextDecisions.length > 0 ? sentence(mdInline(report.nextDecisions[0] + (report.nextDecisions.length > 1 ? ` (+${report.nextDecisions.length - 1} more)` : ''))) : `${unknown}.`}`);
  lines.push('');

  /* Capability / verdict table. */
  lines.push('## Capability and verdict table | مصفوفة القدرات والأحكام');
  lines.push('');
  lines.push('| Scope kind | Scope identifier | Label | Verdict | Status | Boundaries / blockers |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const row of report.verdicts) {
    lines.push(`| ${mdCell(row.kind)} | ${mdCode(row.scopeId)} | ${mdCell(row.label)} | **${row.verdict}** | ${mdCell(row.status)} | ${mdCell(boundaryForRow(row))} |`);
  }
  lines.push('');

  /* Build / exact artifact table. */
  lines.push('## Build and exact artifact | البناء والأثر الدقيق');
  lines.push('');
  lines.push('| Field | Value |');
  lines.push('| --- | --- |');
  const b = report.build;
  if (b === null) {
    lines.push(`| Build | ${unknown} |`);
  } else {
    lines.push(`| Candidate | ${b.candidateId === null ? unknown : mdCode(b.candidateId)} |`);
    lines.push(`| Build | ${b.buildId === null ? unknown : mdCode(b.buildId)} |`);
    if (b.version !== null) lines.push(`| Version | ${mdCell(b.version)} |`);
    lines.push(`| Source revision | ${b.sourceRevision === null ? unknown : mdCode(b.sourceRevision)} |`);
    if (b.sourceTree !== null) lines.push(`| Source tree | ${mdCode(b.sourceTree)} |`);
    if (b.branch !== null) lines.push(`| Branch | ${mdCode(b.branch)} |`);
    if (b.channel !== null) lines.push(`| Channel | ${mdCode(b.channel)} |`);
    lines.push(`| Built at | ${b.builtAt === null ? unknown : mdCell(b.builtAt)} |`);
    if (b.artifacts.length > 0) {
      const artifactText = b.artifacts.slice(0, 8).map((artifact) => `${mdCell(artifact.name)} — ${artifact.sha256 === null ? unknown : mdCode(artifact.sha256)}`).join('; ');
      const extra = b.artifacts.length > 8 ? ` (+${b.artifacts.length - 8} more)` : '';
      lines.push(`| Artifacts | ${artifactText}${extra} |`);
    } else {
      lines.push(`| Artifacts | ${unknown} |`);
    }
    if (b.signing === null) {
      lines.push(`| Signing | ${unknown} |`);
    } else {
      lines.push(`| Signing | mode ${mdCell(b.signing.mode ?? unknown)} · developerId ${b.signing.developerId === null ? unknown : b.signing.developerId} · notarized ${b.signing.notarized === null ? unknown : b.signing.notarized} · verified ${b.signing.verified === null ? unknown : b.signing.verified} |`);
    }
    if (b.source === 'manifest') {
      lines.push(`| Manifest gate | ${b.manifestGate === null ? unknown : mdCell(b.manifestGate)} |`);
      lines.push(`| Manifest integrity | ${mdCell(b.integrity)} |`);
    }
  }
  const p = report.provenance;
  if (p === null) {
    lines.push(`| Release provenance | ${unknown} |`);
  } else {
    lines.push(`| Release provenance | ${mdCell(p.status ?? unknown)} · exactCandidateMatch ${p.exactCandidateMatch === null ? unknown : p.exactCandidateMatch} · testReceiptVerified ${p.testReceiptVerified === null ? unknown : p.testReceiptVerified} |`);
  }
  lines.push('');

  /* Optional before/after table. */
  if (report.beforeAfter.length > 0) {
    lines.push('## Before / after | قبل / بعد');
    lines.push('');
    lines.push('| Capability | Before | After (exact candidate) | Verdict |');
    lines.push('| --- | --- | --- | --- |');
    for (const row of report.beforeAfter) {
      lines.push(`| ${mdCell(row.capability)} | ${mdCell(row.before)} | ${mdCell(row.after)} | ${row.verdict === null ? '—' : `**${row.verdict}**`} |`);
    }
    lines.push('');
  }

  /* Tests. */
  lines.push('## Tests | الاختبارات');
  lines.push('');
  lines.push('| Passed | Failed | Skipped | Total | Outcome |');
  lines.push('| --- | --- | --- | --- | --- |');
  if (report.tests === null) {
    lines.push(`| ${unknown} | ${unknown} | ${unknown} | ${unknown} | ${unknown} |`);
  } else {
    lines.push(`| ${report.tests.passed} | ${report.tests.failed} | ${report.tests.skipped} | ${report.tests.total} | ${mdCell(report.tests.outcome)} |`);
    if (report.tests.mandatorySkipped !== null && report.tests.mandatorySkipped !== undefined) {
      lines.push('');
      lines.push(`Mandatory skipped: ${report.tests.mandatorySkipped}.`);
    }
  }
  lines.push('');

  /* Defects. */
  lines.push('## Defects by severity | العيوب حسب الشدة');
  lines.push('');
  if (report.defects === null) {
    lines.push(`${unknown} — no defect data was supplied.`);
    lines.push('');
    lines.push('No defect-free claim is made; absence of data is not evidence of absence.');
  } else if (report.defects.source === 'records' && report.defects.recordsReported === 0) {
    lines.push('No valid defect records were supplied; this is unknown, not a claim of absence.');
    lines.push('');
    lines.push('No defect-free claim is made; only supplied defect records are counted.');
  } else {
    lines.push('| Severity | Open | Closed |');
    lines.push('| --- | --- | --- |');
    for (const severity of SEVERITIES) {
      const openCount = report.defects.open[severity];
      const closedCount = report.defects.closed[severity];
      lines.push(`| ${severity} | ${openCount === null ? unknown : openCount} | ${closedCount === null ? unknown : closedCount} |`);
    }
    lines.push('');
    if (report.defects.blockingOpen.length > 0) {
      lines.push(`Open critical/high: ${report.defects.blockingOpen.slice(0, 20).map((item) => `${mdCode(item.id)} (${item.severity}${item.title === null ? '' : ` — ${mdInline(item.title)}`})`).join('; ')}.`);
      lines.push('');
    }
    lines.push('No defect-free claim is made; counts reflect only supplied records.');
  }
  lines.push('');

  /* Help coverage/search. */
  lines.push('## Help coverage and search | تغطية المساعدة والبحث');
  lines.push('');
  lines.push('| Signal | Observed | Status |');
  lines.push('| --- | --- | --- |');
  const hc = report.help.coverage;
  if (hc === null) {
    lines.push(`| Coverage | ${unknown} | ${unknown} |`);
  } else {
    const coverageOk = hc.ok && hc.failures === 0 && hc.screens.missing === 0 && hc.actions.missing === 0;
    lines.push(`| Coverage | screens ${hc.screens.mapped ?? unknown}/${hc.screens.total ?? unknown}; actions ${hc.actions.mapped ?? unknown}/${hc.actions.total ?? unknown}; failures ${hc.failures ?? unknown} | ${coverageOk ? 'pass' : 'blocked'} |`);
  }
  const hs = report.help.search;
  if (hs === null) {
    lines.push(`| Search | ${unknown} | ${unknown} |`);
  } else {
    lines.push(`| Search | top-3 ${formatRate(hs.top3Rate)}, top-1 ${formatRate(hs.top1Rate)}, ${hs.total === null ? unknown : hs.total} queries; critical top-1 ${hs.criticalAllTop1Hit === null ? unknown : hs.criticalAllTop1Hit ? 'yes' : 'no'} | ${hs.pass ? 'pass' : 'blocked'} |`);
    lines.push(`| Warm search p95 | ${hs.latency.p95Ms === null ? unknown : `${hs.latency.p95Ms} ms`} (target < 200 ms) | ${hs.latency.p95Ms !== null && hs.latency.p95Ms <= 200 ? 'pass' : 'blocked'} |`);
    lines.push(`| Review | ${hs.reviewed === null ? unknown : hs.reviewed ? 'reviewed' : 'provisional / unreviewed'} | ${hs.reviewed === true ? 'reviewed' : 'limited'} |`);
  }
  lines.push('');

  /* Performance and elapsed qualification. */
  lines.push('## Performance and elapsed qualification | الأداء ووقت التأهيل الفعلي');
  lines.push('');
  lines.push('| Signal | Observed | Status |');
  lines.push('| --- | --- | --- |');
  if (report.performance === null) {
    lines.push(`| Performance | ${unknown} | ${unknown} |`);
  } else {
    lines.push(`| Performance | ${report.performance.verdict === null ? unknown : mdCell(report.performance.verdict)}${report.performance.contextsUsed.length > 0 ? `; contexts ${mdCell(report.performance.contextsUsed.join(', '))}` : ''}${report.performance.gateCount !== null ? `; gates ${report.performance.gateCount}` : ''} | ${report.performance.verdict === 'pass' && !report.performance.releaseBlocked ? 'pass' : 'blocked'} |`);
  }
  if (report.qualification.elapsedDays === null) {
    lines.push(`| Elapsed qualification | ${unknown} (required ${formatDays(report.qualification.requiredDays)} days) | ${unknown} |`);
  } else {
    lines.push(`| Elapsed qualification | ${formatDays(report.qualification.elapsedDays)} / ${formatDays(report.qualification.requiredDays)} days | ${report.qualification.met ? 'met' : 'partial'} |`);
  }
  lines.push('');

  /* Decisions and actions. */
  const pushList = (heading, items, ordered = false) => {
    lines.push(`## ${heading}`);
    lines.push('');
    if (items.length === 0) {
      lines.push(`- ${unknown}`);
    } else {
      items.forEach((item, index) => lines.push(ordered ? `${index + 1}. ${mdInline(item)}` : `- ${mdInline(item)}`));
    }
    lines.push('');
  };
  pushList('Next decisions | القرارات التالية', report.nextDecisions);
  pushList('Safe actions | إجراءات آمنة', report.safeActions);
  pushList('Prohibited actions | إجراءات محظورة', report.prohibitedActions);
  pushList('Rollback | التراجع', report.rollback, true);
  pushList('Owner actions | إجراءات المالك', report.ownerActions);

  /* Report limitations and boundaries (also constrain LIMITED verdicts). */
  if (report.limitations.length > 0) {
    lines.push('## Limitations and boundaries | القيود والحدود');
    lines.push('');
    for (const limitation of report.limitations) lines.push(`- ${mdInline(limitation)}`);
    lines.push('');
  }

  /* Report limits. */
  lines.push('## Report limits | حدود التقرير');
  lines.push('');
  for (const limit of report.reportLimits) lines.push(`- ${mdInline(limit)}`);
  lines.push('');

  /* English technical evidence index (appendix). */
  lines.push('## English technical evidence index');
  lines.push('');
  lines.push('Repo-relative evidence paths only; absolute, machine-specific or secret-looking paths are withheld.');
  lines.push('');
  if (report.evidenceIndex.length === 0) {
    lines.push(`${unknown} — no evidence paths were supplied.`);
  } else {
    lines.push('| Ref | Evidence path | Supports |');
    lines.push('| --- | --- | --- |');
    for (const entry of report.evidenceIndex) {
      const pathCell = entry.withheld ? `${unknown} (path withheld)` : mdCode(entry.path);
      lines.push(`| ${entry.ref} | ${pathCell} | ${mdCell(entry.label ?? '—')} |`);
    }
  }
  lines.push('');

  return lines.join('\n');
}
