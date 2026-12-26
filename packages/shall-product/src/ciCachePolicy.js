// Deterministic content-addressed CI cache policy and in-flight dedupe planner (PURE, unwired).
//
// Task: DEVICE-B-CI-CACHE-POLICY · tree tree-5b69afa374319480
// Founder Git/CI addendum sections 17-18 plus active Device B development.
//
// What this module does
// ---------------------
// planCICache({ now, jobs, entries, policy }) turns caller-supplied CI jobs and
// existing cache entries into a deterministic, explainable policy plan:
//
//   1. Content addressing. Every job that has every required build input gets a
//      content-addressed key `ci1:<sha256>` derived from ALL of its build inputs:
//      repoId, scopeId, commitSha, treeHash, sourceHashes,
//      dependencyLockfileHashes, toolchainVersions, runtimeVersions, os, arch
//      (binary artifact classes only), buildFlags, configHashes, suiteId and
//      artifactClass. Output hash, size, timestamps and TTL are lifecycle /
//      verification data, NOT build inputs, so they do not enter the address.
//      Missing or malformed inputs fail closed: `cacheKey` is null and the job
//      is a miss (no key is fabricated from partial inputs).
//
//   2. Architecture isolation. For the binary classes (package-download,
//      build-intermediate, test-result, static-analysis) the key includes
//      `arch` and a hit additionally requires the entry's declared arch to be
//      identical. arm64 and x86_64 binary artifacts are never shared. Only the
//      explicit `architecture-independent` class drops arch from the key, and
//      only when the job declares `hashVerified: true` (with a valid expected
//      outputHash) and the entry also declares `hashVerified: true`. That
//      cross-architecture sharing is gated on the entry integrity hash
//      equalling the job's expected output hash (hash verification).
//
//   3. Hit validity. A job is a cache hit only when
//        - the entry key equals the job's computed content address,
//        - repoId and scopeId match (no cross-repo / cross-scope leakage),
//        - artifactClass matches and, for binary classes, arch / os / suiteId
//          match,
//        - the entry passed metadata integrity validation (its metadataHash
//          equals sha256 of its immutable metadata; the entry is not flagged
//          corrupt and is not quarantined),
//        - the entry integrity hash equals the job's expected outputHash,
//        - the entry is neither stale (entry TTL) nor older than the job's
//          accepted TTL (job.ttlMs),
//        - the entry was not created in the future relative to `now`.
//      Anything unknown fails closed to a miss with an explicit reason code.
//
//   4. Secrets. Any secret-like field name (password, secret, apiKey, token,
//      authorization, privateKey, ...) or plaintext secret marker in any job
//      or entry input rejects it. A rejected job never receives a key; an
//      entry with secret material is quarantined. Reports carry only the
//      offending path, never the value.
//
//   5. Corruption quarantine. Entries whose metadata is malformed, whose
//      metadataHash does not match, that are flagged corrupt, that lack a
//      valid integrity hash or counters, or that carry secret material are
//      listed under `cache.quarantined` and are never used for hits.
//
//   6. In-flight dedupe. Among jobs that miss and share a key, the group
//      elects one leader: an in-flight job if any exists (earliest createdAt
//      then smallest id), otherwise the earliest-created job. The other
//      members get status `attach` with `attachToJobId`. No cancellation is
//      ever suggested or emitted, including for jobs whose evidence is
//      required by an active (in-flight) candidate: those are flagged
//      `evidenceRequiredByActiveCandidates: true` and `cancellationSuggested:
//      false`, and the plan only ever attaches.
//
//   7. Eviction planning (no mutation). With `policy.maxCacheBytes` and/or
//      `policy.maxEntries`, the plan first marks TTL-expired, unprotected,
//      usable entries for eviction, then evicts least-recently-used entries
//      (lastAccessedAt, then createdAt, then entryRef) until the cap is met.
//      Entries with `protected: true`, non-empty `activeRefs` (while
//      policy.protectActiveRefs is true), or entries matched as plan hits are
//      never evicted. If protected entries keep the store over its cap the
//      plan says so (capSatisfied: false, overByBytes / overByEntries) instead
//      of pretending it fits. Inputs are never mutated.
//
//   8. Metrics and byte savings. `metrics.suppliedCounters` aggregates the
//      `hits` / `misses` counters actually supplied by entries (never invented;
//      missing counters are reported as skipped, totals are null when nothing
//      was supplied, and hitRate is null when it cannot be computed).
//      `estimatedBytesSaved` is the sum of the supplied `sizeBytes` of the
//      distinct cache entries matched by hits. No execution time, speedup or
//      wall-clock claim is made: `speedupClaimed` is false and
//      `sideEffects` is false.
//
// Purity / determinism contract
// -----------------------------
//   - ZERO module imports: no fs, crypto, child_process, net, timers, random.
//     SHA-256 is implemented inline below.
//   - The only time value read is the injected `now` (Date, ISO string or
//     epoch ms). The wall clock is never consulted.
//   - Caller objects are never mutated (they may be deeply frozen); the report
//     is deeply frozen.
//   - Identical inputs produce a byte-identical JSON report regardless of the
//     order of the `jobs` / `entries` arrays: every list is sorted with a
//     total order and no report field references a positional index.
//
// Input shapes (documented contract)
// ----------------------------------
//   now: Date | string | number  (required; invalid -> CICachePolicyError)
//
//   policy?: {
//     maxCacheBytes?: number | null,   // aliases: sizeCapBytes, maxBytes
//     maxEntries?: number | null,
//     protectActiveRefs?: boolean      // default true
//   }
//
//   jobs: [{
//     id, repoId, scopeId?, commitSha, treeHash,
//     sourceHashes, dependencyLockfileHashes,   // map<string,hash> or array<hex>
//     toolchainVersions, runtimeVersions,       // map<string,string>
//     os, arch, buildFlags,                     // flags: string[] or map
//     configHashes, suiteId, artifactClass, outputHash,
//     sizeBytes, createdAt, ttlMs, inFlight?, hashVerified?,
//     evidenceRequiredBy?: string[]
//   }]
//
//   entries: [{
//     key, repoId, scopeId?, artifactClass, arch, os, suiteId,
//     sizeBytes, createdAt, ttlMs, lastAccessedAt,
//     integrityHash, metadataHash,
//     hits, misses, protected?, activeRefs?, corrupt?, hashVerified?
//   }]
//
//   artifactClass: 'package-download' | 'build-intermediate' | 'test-result' |
//                  'static-analysis' | 'architecture-independent'
//
//   integrityHash is the content digest of the cached artifact and must equal
//   the job's expected outputHash. metadataHash is sha256 of the immutable
//   entry metadata document produced by ciCacheEntryMetadata(entry); callers
//   can compute it with computeCICacheEntryMetadataHash(entry). Mutable
//   counters (hits, misses, lastAccessedAt, protected, activeRefs) are not
//   covered by metadataHash.

export const CI_CACHE_REPORT_SCHEMA = 'shall.ci-cache-policy.report.v1';
export const CI_CACHE_REPORT_VERSION = 1;
export const CI_CACHE_POLICY_VERSION = '1.0.0';
export const CI_CACHE_KEY_SCHEMA = 'shall.ci-cache-key.v1';
export const CI_CACHE_KEY_PREFIX = 'ci1:';
export const CI_CACHE_ARTIFACT_CLASSES = Object.freeze([
  'package-download',
  'build-intermediate',
  'test-result',
  'static-analysis',
  'architecture-independent',
]);
export const CI_CACHE_ARCHITECTURE_INDEPENDENT = 'architecture-independent';
export const CI_CACHE_DEFAULT_POLICY = Object.freeze({
  maxCacheBytes: null,
  maxEntries: null,
  protectActiveRefs: true,
});

export class CICachePolicyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'CICachePolicyError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* ------------------------------------------------------------------------- */

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

/** Deterministic JSON: object keys sorted by code unit, no whitespace. */
function canonicalStringify(value) {
  const seen = new Set();
  const walk = (v, depth) => {
    if (depth > 64) throw new Error('canonical depth exceeded');
    if (v === null) return 'null';
    const t = typeof v;
    if (t === 'string') return JSON.stringify(v);
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'number') {
      if (!Number.isFinite(v)) throw new Error('non-finite number');
      return JSON.stringify(v);
    }
    if (t === 'undefined') return 'null';
    if (t !== 'object') throw new Error('unsupported canonical value');
    if (seen.has(v)) throw new Error('circular structure');
    seen.add(v);
    let out;
    if (Array.isArray(v)) {
      out = `[${v.map((item) => walk(item, depth + 1)).join(',')}]`;
    } else {
      const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
      out = `{${keys.map((k) => `${JSON.stringify(k)}:${walk(v[k], depth + 1)}`).join(',')}}`;
    }
    seen.delete(v);
    return out;
  };
  return walk(value, 0);
}

function safeCanonicalDigest(value) {
  try {
    return sha256Hex(canonicalStringify(value));
  } catch {
    return null;
  }
}

function parseTimeMs(value) {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function normalizeHashHex(raw) {
  if (typeof raw !== 'string') return null;
  let v = raw.trim().toLowerCase();
  if (v.startsWith('sha256:')) v = v.slice(7);
  if (!/^[0-9a-f]{7,128}$/.test(v)) return null;
  return v;
}

function normalizeSha256(raw) {
  if (typeof raw !== 'string') return null;
  let v = raw.trim().toLowerCase();
  if (v.startsWith('sha256:')) v = v.slice(7);
  if (!/^[0-9a-f]{64}$/.test(v)) return null;
  return v;
}

function normalizeKeyField(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return v === '' ? null : v;
}

/* ------------------------------------------------------------------------- */
/* Self-contained SHA-256 (no imports)                                        */
/* ------------------------------------------------------------------------- */

const TEXT_ENCODER = new TextEncoder();

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotRight32(value, count) {
  return (value >>> count) | (value << (32 - count));
}

/** Self-contained SHA-256 over the UTF-8 bytes of a string, lowercase hex. */
export function sha256Hex(value) {
  if (typeof value !== 'string') throw new CICachePolicyError('invalid_argument', 'sha256Hex expects a string');
  const bytes = TEXT_ENCODER.encode(value);
  const bitLength = bytes.length * 8;
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotRight32(w[i - 15], 7) ^ rotRight32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotRight32(w[i - 2], 17) ^ rotRight32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];
    for (let i = 0; i < 64; i += 1) {
      const bigS1 = rotRight32(e, 6) ^ rotRight32(e, 11) ^ rotRight32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + bigS1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const bigS0 = rotRight32(a, 2) ^ rotRight32(a, 13) ^ rotRight32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (bigS0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i += 1) hex += state[i].toString(16).padStart(8, '0');
  return hex;
}

/* ------------------------------------------------------------------------- */
/* Secret-material detection (paths only, never echo values)                   */
/* ------------------------------------------------------------------------- */

const SECRET_FIELD_NAMES = new Set([
  'password', 'passwd', 'pwd', 'secret', 'clientsecret', 'apikey',
  'accesstoken', 'refreshtoken', 'authtoken', 'token', 'authorization',
  'credential', 'credentials', 'privatekey', 'sessioncookie', 'cookie', 'xapikey',
]);

const SECRET_VALUE_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9_]{10,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{10,}\b/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bnpm_[A-Za-z0-9]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[=:]\s*['"]?[^\s'"]{4,}/i,
];

function findSecretPaths(value) {
  const hits = [];
  const seen = new Set();
  const walk = (v, path, depth) => {
    if (depth > 64 || hits.length >= 32) return;
    if (typeof v === 'string') {
      for (const re of SECRET_VALUE_PATTERNS) {
        re.lastIndex = 0;
        if (re.test(v)) {
          hits.push(path);
          break;
        }
      }
      return;
    }
    if (v === null || typeof v !== 'object') return;
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
    } else {
      for (const key of Object.keys(v)) {
        const normalized = key.toLowerCase().replace(/[-_\s]/g, '');
        if (SECRET_FIELD_NAMES.has(normalized)) hits.push(`${path}.${key}`);
        walk(v[key], `${path}.${key}`, depth + 1);
      }
    }
    seen.delete(v);
  };
  walk(value, '$', 0);
  return Array.from(new Set(hits)).sort(compareStrings);
}

/* ------------------------------------------------------------------------- */
/* Input normalization helpers                                                */
/* ------------------------------------------------------------------------- */

function normalizeHashMap(raw) {
  if (Array.isArray(raw)) {
    const out = [];
    for (const item of raw) {
      const h = normalizeHashHex(item);
      if (h === null) return { ok: false };
      out.push(h);
    }
    out.sort(compareStrings);
    return { ok: true, value: out };
  }
  if (!isPlainObject(raw)) return { ok: false };
  const out = {};
  for (const key of Object.keys(raw)) {
    if (key.length === 0) return { ok: false };
    const h = normalizeHashHex(raw[key]);
    if (h === null) return { ok: false };
    out[key] = h;
  }
  return { ok: true, value: out };
}

function normalizeVersionMap(raw) {
  if (!isPlainObject(raw)) return { ok: false };
  const out = {};
  for (const key of Object.keys(raw)) {
    if (key.length === 0) return { ok: false };
    const v = raw[key];
    if (typeof v !== 'string' || v.trim() === '') return { ok: false };
    out[key] = v.trim();
  }
  return { ok: true, value: out };
}

function normalizeBuildFlags(raw) {
  if (Array.isArray(raw)) {
    const out = [];
    for (const flag of raw) {
      if (typeof flag !== 'string' || flag.trim() === '') return { ok: false };
      out.push(flag.trim());
    }
    return { ok: true, value: out };
  }
  if (isPlainObject(raw)) {
    const out = {};
    for (const key of Object.keys(raw)) {
      if (typeof raw[key] !== 'string') return { ok: false };
      out[key] = raw[key];
    }
    return { ok: true, value: out };
  }
  return { ok: false };
}

function normalizePolicy(rawPolicy) {
  if (rawPolicy === undefined || rawPolicy === null) rawPolicy = {};
  if (!isPlainObject(rawPolicy)) {
    throw new CICachePolicyError('invalid_policy', 'policy must be a plain object');
  }
  const pick = (names, label) => {
    let chosen;
    for (const name of names) {
      if (rawPolicy[name] !== undefined) {
        if (chosen !== undefined && chosen !== rawPolicy[name]) {
          throw new CICachePolicyError('invalid_policy', `conflicting ${label} aliases`);
        }
        chosen = rawPolicy[name];
      }
    }
    return chosen;
  };
  const cap = pick(['maxCacheBytes', 'sizeCapBytes', 'maxBytes'], 'maxCacheBytes');
  let maxCacheBytes = null;
  if (cap !== undefined && cap !== null) {
    if (!Number.isInteger(cap) || cap < 0) {
      throw new CICachePolicyError('invalid_policy', 'maxCacheBytes must be a non-negative integer or null');
    }
    maxCacheBytes = cap;
  }
  const maxEntriesRaw = pick(['maxEntries'], 'maxEntries');
  let maxEntries = null;
  if (maxEntriesRaw !== undefined && maxEntriesRaw !== null) {
    if (!Number.isInteger(maxEntriesRaw) || maxEntriesRaw < 0) {
      throw new CICachePolicyError('invalid_policy', 'maxEntries must be a non-negative integer or null');
    }
    maxEntries = maxEntriesRaw;
  }
  let protectActiveRefs = true;
  if (rawPolicy.protectActiveRefs !== undefined) {
    if (typeof rawPolicy.protectActiveRefs !== 'boolean') {
      throw new CICachePolicyError('invalid_policy', 'protectActiveRefs must be a boolean');
    }
    protectActiveRefs = rawPolicy.protectActiveRefs;
  }
  return { maxCacheBytes, maxEntries, protectActiveRefs };
}

/* ------------------------------------------------------------------------- */
/* Content-addressed cache keys                                               */
/* ------------------------------------------------------------------------- */

/**
 * Derive the content-addressed cache key for a job.
 * Returns { key, document, missingFields, invalidFields, reason, secretPaths }.
 * `key` is null whenever any required build input is missing or malformed, when
 * secret material is detected, or when an architecture-independent job has not
 * been hash-verified.
 */
export function deriveCICacheKey(rawJob) {
  const out = {
    key: null,
    document: null,
    missingFields: [],
    invalidFields: [],
    reason: null,
    secretPaths: [],
  };
  if (!isPlainObject(rawJob)) {
    out.reason = 'invalid_job';
    return out;
  }
  const secretPaths = findSecretPaths(rawJob);
  if (secretPaths.length > 0) {
    out.reason = 'secret_material';
    out.secretPaths = secretPaths;
    return out;
  }
  const missing = out.missingFields;
  const invalid = out.invalidFields;

  const readText = (field) => {
    const raw = rawJob[field];
    if (raw === undefined || raw === null) {
      missing.push(field);
      return null;
    }
    if (typeof raw !== 'string' || raw.trim() === '') {
      invalid.push(field);
      return null;
    }
    return raw.trim();
  };

  const readHash = (field) => {
    const raw = rawJob[field];
    if (raw === undefined || raw === null) {
      missing.push(field);
      return null;
    }
    const h = normalizeHashHex(raw);
    if (h === null) {
      invalid.push(field);
      return null;
    }
    return h;
  };

  const repoId = readText('repoId');
  const commitSha = readHash('commitSha');
  const treeHash = readHash('treeHash');

  let sourceHashes = null;
  if (rawJob.sourceHashes === undefined || rawJob.sourceHashes === null) {
    missing.push('sourceHashes');
  } else {
    const r = normalizeHashMap(rawJob.sourceHashes);
    if (r.ok) sourceHashes = r.value;
    else invalid.push('sourceHashes');
  }

  let dependencyLockfileHashes = null;
  if (rawJob.dependencyLockfileHashes === undefined || rawJob.dependencyLockfileHashes === null) {
    missing.push('dependencyLockfileHashes');
  } else {
    const r = normalizeHashMap(rawJob.dependencyLockfileHashes);
    if (r.ok) dependencyLockfileHashes = r.value;
    else invalid.push('dependencyLockfileHashes');
  }

  let toolchainVersions = null;
  if (rawJob.toolchainVersions === undefined || rawJob.toolchainVersions === null) {
    missing.push('toolchainVersions');
  } else {
    const r = normalizeVersionMap(rawJob.toolchainVersions);
    if (r.ok) toolchainVersions = r.value;
    else invalid.push('toolchainVersions');
  }

  let runtimeVersions = null;
  if (rawJob.runtimeVersions === undefined || rawJob.runtimeVersions === null) {
    missing.push('runtimeVersions');
  } else {
    const r = normalizeVersionMap(rawJob.runtimeVersions);
    if (r.ok) runtimeVersions = r.value;
    else invalid.push('runtimeVersions');
  }

  const os = readText('os');
  const arch = readText('arch');

  let buildFlags = null;
  if (rawJob.buildFlags === undefined || rawJob.buildFlags === null) {
    missing.push('buildFlags');
  } else {
    const r = normalizeBuildFlags(rawJob.buildFlags);
    if (r.ok) buildFlags = r.value;
    else invalid.push('buildFlags');
  }

  let configHashes = null;
  if (rawJob.configHashes === undefined || rawJob.configHashes === null) {
    missing.push('configHashes');
  } else {
    const r = normalizeHashMap(rawJob.configHashes);
    if (r.ok) configHashes = r.value;
    else invalid.push('configHashes');
  }

  const suiteId = readText('suiteId');

  let artifactClass = null;
  if (rawJob.artifactClass === undefined || rawJob.artifactClass === null) {
    missing.push('artifactClass');
  } else if (
    typeof rawJob.artifactClass !== 'string'
    || !CI_CACHE_ARTIFACT_CLASSES.includes(rawJob.artifactClass)
  ) {
    invalid.push('artifactClass');
  } else {
    artifactClass = rawJob.artifactClass;
  }

  let scopeId = null;
  if (rawJob.scopeId !== undefined && rawJob.scopeId !== null) {
    if (typeof rawJob.scopeId !== 'string' || rawJob.scopeId.trim() === '') {
      invalid.push('scopeId');
    } else {
      scopeId = rawJob.scopeId.trim();
    }
  }

  if (missing.length > 0) {
    out.reason = 'incomplete_key_inputs';
    return out;
  }
  if (invalid.length > 0) {
    out.reason = 'invalid_key_inputs';
    return out;
  }

  const architectureIndependent = artifactClass === CI_CACHE_ARCHITECTURE_INDEPENDENT;
  if (architectureIndependent) {
    if (rawJob.hashVerified !== true) {
      out.reason = 'architecture_independent_unverified';
      return out;
    }
    if (normalizeSha256(rawJob.outputHash) === null) {
      out.reason = 'missing_output_hash';
      out.invalidFields.push('outputHash');
      return out;
    }
  }

  const document = {
    schema: CI_CACHE_KEY_SCHEMA,
    repoId,
    scopeId,
    commitSha,
    treeHash,
    sourceHashes,
    dependencyLockfileHashes,
    toolchainVersions,
    runtimeVersions,
    os: os.toLowerCase(),
    arch: architectureIndependent ? null : arch.toLowerCase(),
    buildFlags,
    configHashes,
    suiteId,
    artifactClass,
  };

  let canonical;
  try {
    canonical = canonicalStringify(document);
  } catch {
    out.reason = 'invalid_key_inputs';
    return out;
  }
  out.document = document;
  out.key = CI_CACHE_KEY_PREFIX + sha256Hex(canonical);
  return out;
}

/** Convenience: the content-addressed key for a job, or null (fail closed). */
export function computeCICacheKey(job) {
  return deriveCICacheKey(job).key;
}

/* ------------------------------------------------------------------------- */
/* Entry metadata integrity                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The immutable metadata document bound by an entry's metadataHash.
 * Mutable counters (hits, misses, lastAccessedAt, protected, activeRefs) are
 * deliberately excluded. `hashVerified` is bound because it gates
 * architecture-independent sharing.
 */
export function ciCacheEntryMetadata(entry) {
  const e = isPlainObject(entry) ? entry : {};
  const str = (v) => (typeof v === 'string' ? v : null);
  return {
    key: str(e.key),
    repoId: str(e.repoId),
    scopeId: str(e.scopeId),
    artifactClass: str(e.artifactClass),
    arch: str(e.arch),
    os: str(e.os),
    suiteId: str(e.suiteId),
    sizeBytes: e.sizeBytes === undefined ? null : e.sizeBytes,
    createdAtMs: parseTimeMs(e.createdAt),
    ttlMs: e.ttlMs === undefined ? null : e.ttlMs,
    integrityHash: normalizeSha256(e.integrityHash),
    hashVerified: e.hashVerified === true,
  };
}

/** sha256 of the canonical immutable metadata document, or null if unserializable. */
export function computeCICacheEntryMetadataHash(entry) {
  try {
    return sha256Hex(canonicalStringify(ciCacheEntryMetadata(entry)));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Entry evaluation (quarantine)                                             */
/* ------------------------------------------------------------------------- */

function evaluateEntry(rawEntry) {
  const digest = safeCanonicalDigest(rawEntry);
  const ref = `e:${digest === null ? 'unserializable' : digest}`;
  if (!isPlainObject(rawEntry)) {
    return {
      ref, digest, rawEntry, quarantined: true, reasons: ['invalid_entry'],
      key: null, repoId: null, scopeId: null, artifactClass: null, arch: null,
      os: null, suiteId: null, sizeBytes: null, createdAtMs: null, ttlMs: null,
      lastAccessedAtMs: null, hits: null, misses: null, countersValid: false,
      integrityHash: null, hashVerified: false, protected: false, activeRefs: [],
    };
  }

  const reasons = [];
  const e = rawEntry;
  const key = typeof e.key === 'string' && /^ci1:[0-9a-f]{64}$/.test(e.key) ? e.key : null;
  if (key === null) reasons.push('invalid_key');

  if (findSecretPaths(e).length > 0) reasons.push('secret_material');

  const repoId = normalizeKeyField(e.repoId);
  if (repoId === null) reasons.push('missing_repo_id');
  let scopeId = null;
  if (e.scopeId !== undefined && e.scopeId !== null) {
    if (typeof e.scopeId !== 'string' || e.scopeId.trim() === '') reasons.push('invalid_scope_id');
    else scopeId = e.scopeId.trim();
  }

  const artifactClass = typeof e.artifactClass === 'string' && CI_CACHE_ARTIFACT_CLASSES.includes(e.artifactClass)
    ? e.artifactClass
    : null;
  if (artifactClass === null) reasons.push('invalid_artifact_class');

  const osRaw = typeof e.os === 'string' ? e.os.trim() : '';
  const os = osRaw === '' ? null : osRaw.toLowerCase();
  if (os === null) reasons.push('missing_os');

  let arch = null;
  if (e.arch !== undefined && e.arch !== null) {
    if (typeof e.arch !== 'string' || e.arch.trim() === '') reasons.push('invalid_arch');
    else arch = e.arch.trim().toLowerCase();
  }
  if (artifactClass !== null && artifactClass !== CI_CACHE_ARCHITECTURE_INDEPENDENT && arch === null) {
    reasons.push('missing_arch');
  }

  const suiteId = normalizeKeyField(e.suiteId);
  if (suiteId === null) reasons.push('missing_suite_id');

  const sizeBytes = Number.isInteger(e.sizeBytes) && e.sizeBytes >= 0 ? e.sizeBytes : null;
  if (sizeBytes === null) reasons.push('invalid_size');

  const createdAtMs = parseTimeMs(e.createdAt);
  if (createdAtMs === null) reasons.push('invalid_created_at');

  const ttlMs = Number.isInteger(e.ttlMs) && e.ttlMs >= 0 ? e.ttlMs : null;
  if (ttlMs === null) reasons.push('invalid_ttl_ms');

  const lastAccessedAtMs = parseTimeMs(e.lastAccessedAt);
  if (lastAccessedAtMs === null) reasons.push('invalid_last_accessed_at');

  const hits = Number.isInteger(e.hits) && e.hits >= 0 ? e.hits : null;
  const misses = Number.isInteger(e.misses) && e.misses >= 0 ? e.misses : null;
  const countersValid = hits !== null && misses !== null;
  if (!countersValid) reasons.push('invalid_counters');

  const integrityHash = normalizeSha256(e.integrityHash);
  if (e.integrityHash === undefined || e.integrityHash === null) reasons.push('integrity_hash_missing');
  else if (integrityHash === null) reasons.push('invalid_integrity_hash');

  const metadataHash = normalizeSha256(e.metadataHash);
  if (e.metadataHash === undefined || e.metadataHash === null) reasons.push('metadata_hash_missing');
  else if (metadataHash === null) reasons.push('invalid_metadata_hash');

  const hashVerified = e.hashVerified === true;
  if (artifactClass === CI_CACHE_ARCHITECTURE_INDEPENDENT && !hashVerified) {
    reasons.push('architecture_independent_unverified');
  }

  if (e.corrupt === true || e.state === 'corrupt') reasons.push('flagged_corrupt');

  let activeRefs = [];
  if (e.activeRefs !== undefined && e.activeRefs !== null) {
    if (!Array.isArray(e.activeRefs) || e.activeRefs.some((x) => typeof x !== 'string' || x.trim() === '')) {
      reasons.push('invalid_active_refs');
    } else {
      activeRefs = e.activeRefs.slice().sort(compareStrings);
    }
  }
  let isProtected = false;
  if (e.protected !== undefined) {
    if (typeof e.protected !== 'boolean') reasons.push('invalid_protected');
    else isProtected = e.protected;
  }

  if (metadataHash !== null) {
    const computed = computeCICacheEntryMetadataHash(e);
    if (computed === null || computed !== metadataHash) reasons.push('metadata_hash_mismatch');
  }

  const uniqueReasons = Array.from(new Set(reasons)).sort(compareStrings);
  return {
    ref, digest, rawEntry,
    quarantined: uniqueReasons.length > 0,
    reasons: uniqueReasons,
    key, repoId, scopeId, artifactClass, arch, os, suiteId,
    sizeBytes, createdAtMs, ttlMs, lastAccessedAtMs,
    hits, misses, countersValid,
    integrityHash, hashVerified, protected: isProtected, activeRefs,
  };
}

/* ------------------------------------------------------------------------- */
/* Eviction planning (pure; never mutates)                                   */
/* ------------------------------------------------------------------------- */

function planEviction(entryRecords, policy, nowMs, planHitRefs) {
  const usable = entryRecords.filter((r) => !r.quarantined);
  const protectionReasons = (r) => {
    const out = [];
    if (r.protected === true) out.push('explicit');
    if (policy.protectActiveRefs && r.activeRefs.length > 0) out.push('active_refs');
    if (planHitRefs.has(r.ref)) out.push('plan_hit');
    return out;
  };

  const remaining = new Set(usable.map((r) => r.ref));
  const byRef = new Map(usable.map((r) => [r.ref, r]));
  let currentBytes = usable.reduce((sum, r) => sum + r.sizeBytes, 0);
  let currentCount = usable.length;
  const evicted = [];

  const evict = (r, reason) => {
    remaining.delete(r.ref);
    currentBytes -= r.sizeBytes;
    currentCount -= 1;
    evicted.push({
      entryRef: r.ref,
      key: r.key,
      sizeBytes: r.sizeBytes,
      reason,
      lastAccessedAt: iso(r.lastAccessedAtMs),
      createdAt: iso(r.createdAtMs),
      expiresAt: iso(r.createdAtMs + r.ttlMs),
    });
  };

  // 1. TTL-expired, unprotected entries are always reclaimable.
  const expired = usable
    .filter((r) => protectionReasons(r).length === 0 && nowMs >= r.createdAtMs + r.ttlMs)
    .sort((a, b) => (a.createdAtMs + a.ttlMs) - (b.createdAtMs + b.ttlMs) || compareStrings(a.ref, b.ref));
  for (const r of expired) evict(r, 'ttl_expired');

  const lruOrder = () => Array.from(remaining)
    .map((ref) => byRef.get(ref))
    .filter((r) => protectionReasons(r).length === 0)
    .sort((a, b) => a.lastAccessedAtMs - b.lastAccessedAtMs
      || a.createdAtMs - b.createdAtMs
      || compareStrings(a.ref, b.ref));

  // 2. Size cap: least-recently-used first.
  if (policy.maxCacheBytes !== null) {
    for (const r of lruOrder()) {
      if (currentBytes <= policy.maxCacheBytes) break;
      evict(r, 'size_cap_lru');
    }
  }

  // 3. Entry-count cap: least-recently-used first.
  if (policy.maxEntries !== null) {
    for (const r of lruOrder()) {
      if (currentCount <= policy.maxEntries) break;
      evict(r, 'max_entries_lru');
    }
  }

  const overByBytes = policy.maxCacheBytes === null ? 0 : Math.max(0, currentBytes - policy.maxCacheBytes);
  const overByEntries = policy.maxEntries === null ? 0 : Math.max(0, currentCount - policy.maxEntries);
  const capSatisfied = overByBytes === 0 && overByEntries === 0;

  const bytesFreed = evicted.reduce((sum, x) => sum + x.sizeBytes, 0);
  const retainedProtected = Array.from(remaining)
    .map((ref) => byRef.get(ref))
    .filter((r) => protectionReasons(r).length > 0)
    .sort((a, b) => compareStrings(a.ref, b.ref));

  return {
    maxCacheBytes: policy.maxCacheBytes,
    maxEntries: policy.maxEntries,
    totalBytesBefore: usable.reduce((sum, r) => sum + r.sizeBytes, 0),
    entryCountBefore: usable.length,
    totalBytesAfter: currentBytes,
    entryCountAfter: currentCount,
    bytesFreed,
    evictedCount: evicted.length,
    evicted,
    capSatisfied,
    overByBytes,
    overByEntries,
    retainedProtectedCount: retainedProtected.length,
    retainedProtectedEntryRefs: retainedProtected.map((r) => r.ref),
    retainedProtectedReasons: Object.fromEntries(retainedProtected.map((r) => [r.ref, protectionReasons(r).sort(compareStrings)])),
  };
}

/* ------------------------------------------------------------------------- */
/* Main planner                                                              */
/* ------------------------------------------------------------------------- */

const MISS_REASON_PRIORITY = [
  'entry_quarantined',
  'scope_mismatch',
  'artifact_class_mismatch',
  'architecture_mismatch',
  'os_mismatch',
  'suite_mismatch',
  'entry_in_future',
  'entry_stale',
  'entry_exceeds_job_ttl',
  'integrity_mismatch',
];

function emptyDecision(jobId, jobRef) {
  return {
    jobId,
    jobRef,
    cacheKey: null,
    artifactClass: null,
    arch: null,
    status: 'miss',
    reason: null,
    missingFields: [],
    invalidFields: [],
    secretPaths: [],
    outputHash: null,
    inFlight: false,
    attachToJobId: null,
    dedupeGroupKey: null,
    attachLeaderInFlight: null,
    evidenceRequiredByActiveCandidates: false,
    cancellationSuggested: false,
    matchedEntryRef: null,
    matchedEntrySizeBytes: null,
    estimatedBytesSaved: 0,
  };
}

function isInFlightJob(rawJob) {
  if (!isPlainObject(rawJob)) return false;
  return rawJob.inFlight === true
    || rawJob.state === 'in-flight' || rawJob.state === 'running'
    || rawJob.status === 'in-flight' || rawJob.status === 'running';
}

/**
 * Pure deterministic CI cache policy planner.
 * @param {{now: Date|string|number, jobs: Array, entries: Array, policy?: object}} input
 * @returns deeply frozen report
 */
export function planCICache(input) {
  if (!isPlainObject(input)) {
    throw new CICachePolicyError('invalid_input', 'planCICache expects an object with now, jobs, entries');
  }
  const nowMs = parseTimeMs(input.now);
  if (nowMs === null) {
    throw new CICachePolicyError('invalid_now', 'now is required and must be a valid Date, ISO string or epoch ms');
  }
  if (!Array.isArray(input.jobs)) {
    throw new CICachePolicyError('invalid_jobs', 'jobs must be an array');
  }
  if (!Array.isArray(input.entries)) {
    throw new CICachePolicyError('invalid_entries', 'entries must be an array');
  }
  const policy = normalizePolicy(input.policy);

  /* ---- entries: evaluate + index by key ---- */
  const entryRecords = input.entries.map((e) => evaluateEntry(e));
  entryRecords.sort((a, b) => compareStrings(a.ref, b.ref) || compareStrings(a.digest === null ? '' : a.digest, b.digest === null ? '' : b.digest));

  const byKey = new Map();
  for (const rec of entryRecords) {
    if (rec.key === null) continue;
    if (!byKey.has(rec.key)) byKey.set(rec.key, []);
    byKey.get(rec.key).push(rec);
  }

  /* ---- jobs: evaluate cache hit / miss individually ---- */
  const working = input.jobs.map((rawJob) => {
    const digest = safeCanonicalDigest(rawJob);
    const digestStr = digest === null ? 'unserializable' : digest;
    const jobId = isPlainObject(rawJob) && typeof rawJob.id === 'string' && rawJob.id.trim() !== ''
      ? rawJob.id.trim()
      : null;
    const jobRef = jobId === null ? `job:${digestStr}` : jobId;
    const decision = emptyDecision(jobId, jobRef);
    const rec = { jobId, jobRef, digest: digestStr, rawJob, decision, createdAtMs: null, inFlight: isInFlightJob(rawJob), evidenceProtected: false };

    if (!isPlainObject(rawJob)) {
      decision.reason = 'invalid_job';
      return rec;
    }
    decision.inFlight = rec.inFlight;
    decision.artifactClass = typeof rawJob.artifactClass === 'string' ? rawJob.artifactClass : null;
    decision.arch = typeof rawJob.arch === 'string' ? rawJob.arch.trim().toLowerCase() : null;
    if (rec.inFlight) decision.reason = 'in_flight';

    if (jobId === null) {
      decision.reason = 'missing_job_id';
      return rec;
    }

    const keyResult = deriveCICacheKey(rawJob);
    decision.missingFields = keyResult.missingFields.slice();
    decision.invalidFields = keyResult.invalidFields.slice();
    if (keyResult.reason === 'secret_material') {
      decision.status = 'rejected';
      decision.reason = 'secret_material';
      decision.secretPaths = keyResult.secretPaths.slice();
      return rec;
    }
    if (keyResult.key === null) {
      decision.reason = keyResult.reason;
      return rec;
    }

    decision.cacheKey = keyResult.key;
    const doc = keyResult.document;
    decision.artifactClass = doc.artifactClass;
    decision.arch = doc.arch === null ? decision.arch : doc.arch;

    const createdAtMs = parseTimeMs(rawJob.createdAt);
    const ttlMs = Number.isInteger(rawJob.ttlMs) && rawJob.ttlMs >= 0 ? rawJob.ttlMs : null;
    if (createdAtMs === null || ttlMs === null) {
      if (createdAtMs === null) decision.invalidFields.push('createdAt');
      if (ttlMs === null) decision.invalidFields.push('ttlMs');
      decision.reason = 'invalid_lifecycle_inputs';
      return rec;
    }
    rec.createdAtMs = createdAtMs;

    const outputHash = normalizeSha256(rawJob.outputHash);
    if (outputHash === null) {
      decision.invalidFields.push('outputHash');
      decision.reason = 'missing_output_hash';
      return rec;
    }
    decision.outputHash = outputHash;

    const candidates = byKey.get(keyResult.key) || [];
    if (candidates.length === 0) {
      decision.reason = 'no_matching_entry';
      return rec;
    }

    const details = [];
    const valid = [];
    for (const c of candidates) {
      const mismatch = [];
      if (c.quarantined) mismatch.push('entry_quarantined');
      if (c.repoId !== doc.repoId || (c.scopeId ?? null) !== (doc.scopeId ?? null)) mismatch.push('scope_mismatch');
      if (c.artifactClass !== doc.artifactClass) mismatch.push('artifact_class_mismatch');
      if (doc.artifactClass === CI_CACHE_ARCHITECTURE_INDEPENDENT) {
        if (c.os !== doc.os) mismatch.push('os_mismatch');
        if (c.suiteId !== doc.suiteId) mismatch.push('suite_mismatch');
      } else {
        if (c.arch !== doc.arch) mismatch.push('architecture_mismatch');
        if (c.os !== doc.os) mismatch.push('os_mismatch');
        if (c.suiteId !== doc.suiteId) mismatch.push('suite_mismatch');
      }
      if (c.integrityHash !== outputHash) mismatch.push('integrity_mismatch');
      if (c.createdAtMs > nowMs) mismatch.push('entry_in_future');
      if (nowMs >= c.createdAtMs + c.ttlMs) mismatch.push('entry_stale');
      if (nowMs - c.createdAtMs >= ttlMs) mismatch.push('entry_exceeds_job_ttl');
      const uniqueMismatch = Array.from(new Set(mismatch)).sort(compareStrings);
      details.push({ entryRef: c.ref, reasons: uniqueMismatch, quarantined: c.quarantined });
      if (uniqueMismatch.length === 0) valid.push(c);
    }

    if (valid.length > 0) {
      valid.sort((a, b) => b.lastAccessedAtMs - a.lastAccessedAtMs
        || b.createdAtMs - a.createdAtMs
        || compareStrings(a.ref, b.ref));
      const hit = valid[0];
      decision.status = 'hit';
      decision.reason = 'cache_hit';
      decision.matchedEntryRef = hit.ref;
      decision.matchedEntrySizeBytes = hit.sizeBytes;
      decision.estimatedBytesSaved = hit.sizeBytes;
      return rec;
    }

    const union = new Set();
    for (const d of details) for (const r of d.reasons) union.add(r);
    let reason = 'no_matching_entry';
    for (const candidate of MISS_REASON_PRIORITY) {
      if (union.has(candidate)) { reason = candidate; break; }
    }
    decision.reason = reason;
    decision.missReasons = details.slice();
    return rec;
  });

  working.sort((a, b) => compareStrings(a.jobRef, b.jobRef) || compareStrings(a.digest, b.digest));

  /* ---- active-candidate evidence protection ---- */
  const activeJobIds = new Set();
  for (const w of working) {
    if (w.inFlight && w.jobId !== null) activeJobIds.add(w.jobId);
  }
  for (const w of working) {
    if (!isPlainObject(w.rawJob) || w.jobId === null) continue;
    const required = Array.isArray(w.rawJob.evidenceRequiredBy) ? w.rawJob.evidenceRequiredBy : [];
    w.evidenceProtected = required.some((id) => typeof id === 'string' && activeJobIds.has(id));
    w.decision.evidenceRequiredByActiveCandidates = w.evidenceProtected;
  }

  /* ---- in-flight dedupe (attach only, never cancel) ---- */
  const groupsByKey = new Map();
  for (const w of working) {
    if (w.decision.status !== 'miss' || w.decision.cacheKey === null || w.createdAtMs === null) continue;
    if (w.jobId === null) continue;
    if (!groupsByKey.has(w.decision.cacheKey)) groupsByKey.set(w.decision.cacheKey, []);
    groupsByKey.get(w.decision.cacheKey).push(w);
  }

  const dedupeGroups = [];
  for (const key of Array.from(groupsByKey.keys()).sort(compareStrings)) {
    const members = groupsByKey.get(key);
    if (members.length < 2) continue;
    members.sort((a, b) => (Number(b.inFlight) - Number(a.inFlight))
      || (a.createdAtMs - b.createdAtMs)
      || compareStrings(a.jobId, b.jobId)
      || compareStrings(a.digest, b.digest));
    const leader = members[0];
    const attached = members.slice(1);
    for (const m of attached) {
      m.decision.status = 'attach';
      m.decision.reason = 'dedupe_attach';
      m.decision.attachToJobId = leader.jobId;
      m.decision.attachLeaderInFlight = leader.inFlight;
      m.decision.dedupeGroupKey = key;
      m.decision.matchedEntryRef = null;
      m.decision.matchedEntrySizeBytes = null;
      m.decision.estimatedBytesSaved = 0;
    }
    leader.decision.dedupeLeaderFor = attached.map((m) => m.jobId).sort(compareStrings);
    dedupeGroups.push({
      cacheKey: key,
      leaderJobId: leader.jobId,
      leaderInFlight: leader.inFlight,
      memberJobIds: members.map((m) => m.jobId).sort(compareStrings),
      attachedJobIds: attached.map((m) => m.jobId).sort(compareStrings),
      evidenceProtectedJobIds: members.filter((m) => m.evidenceProtected).map((m) => m.jobId).sort(compareStrings),
      cancellationSuggested: false,
    });
  }

  /* ---- summary counts ---- */
  let hitCount = 0;
  let missCount = 0;
  let attachCount = 0;
  let rejectedCount = 0;
  const distinctKeys = new Set();
  const hitEntries = new Map();
  for (const w of working) {
    const d = w.decision;
    if (d.status === 'hit') hitCount += 1;
    else if (d.status === 'miss') missCount += 1;
    else if (d.status === 'attach') attachCount += 1;
    else if (d.status === 'rejected') rejectedCount += 1;
    if (d.cacheKey !== null) distinctKeys.add(d.cacheKey);
    if (d.status === 'hit' && d.matchedEntryRef !== null) {
      hitEntries.set(d.matchedEntryRef, d.matchedEntrySizeBytes);
    }
  }
  let estimatedBytesSaved = 0;
  for (const size of hitEntries.values()) estimatedBytesSaved += size;

  const planHitDenominator = hitCount + missCount;
  const planHitRate = planHitDenominator > 0 ? hitCount / planHitDenominator : null;

  /* ---- eviction ---- */
  const eviction = planEviction(entryRecords, policy, nowMs, new Set(hitEntries.keys()));

  /* ---- supplied counters (actual, never invented) ---- */
  const byEntryCounters = [];
  let suppliedHits = 0;
  let suppliedMisses = 0;
  let entriesCounted = 0;
  for (const r of entryRecords) {
    if (!r.countersValid) continue;
    entriesCounted += 1;
    suppliedHits += r.hits;
    suppliedMisses += r.misses;
    byEntryCounters.push({ entryRef: r.ref, key: r.key, hits: r.hits, misses: r.misses });
  }
  byEntryCounters.sort((a, b) => compareStrings(a.entryRef, b.entryRef));
  const entriesSkipped = entryRecords.length - entriesCounted;
  const totalCounted = suppliedHits + suppliedMisses;
  const suppliedHitRate = entriesCounted > 0 && totalCounted > 0 ? suppliedHits / totalCounted : null;

  const quarantined = entryRecords
    .filter((r) => r.quarantined)
    .map((r) => ({
      entryRef: r.ref,
      key: r.key,
      reasons: r.reasons.slice(),
      sizeBytes: r.sizeBytes,
      quarantined: true,
    }));
  const usableEntryCount = entryRecords.filter((r) => !r.quarantined).length;

  const report = {
    schema: CI_CACHE_REPORT_SCHEMA,
    version: CI_CACHE_REPORT_VERSION,
    policyVersion: CI_CACHE_POLICY_VERSION,
    generatedAt: iso(nowMs),
    nowMs,
    sideEffects: false,
    speedupClaimed: false,
    policy,
    summary: {
      jobCount: working.length,
      hitCount,
      missCount,
      attachCount,
      rejectedCount,
      planHitRate,
      distinctCacheKeyCount: distinctKeys.size,
      dedupeGroupCount: dedupeGroups.length,
      attachedJobCount: attachCount,
      quarantinedEntryCount: quarantined.length,
      evictedEntryCount: eviction.evictedCount,
      estimatedBytesSaved,
      speedupClaimed: false,
    },
    decisions: working.map((w) => w.decision),
    inFlightDedupe: {
      groups: dedupeGroups,
      cancellationSuggested: false,
    },
    cache: {
      entryCount: entryRecords.length,
      usableEntryCount,
      quarantined,
    },
    eviction,
    metrics: {
      suppliedCounters: {
        source: 'entry-supplied-hits-misses',
        hits: entriesCounted > 0 ? suppliedHits : null,
        misses: entriesCounted > 0 ? suppliedMisses : null,
        hitRate: suppliedHitRate,
        complete: entriesSkipped === 0,
        entriesCounted,
        entriesSkipped,
        byEntry: byEntryCounters,
      },
      planDecisions: {
        hits: hitCount,
        misses: missCount,
        attaches: attachCount,
        rejected: rejectedCount,
        hitRate: planHitRate,
      },
    },
    notes: [
      'estimatedBytesSaved is the sum of supplied entry.sizeBytes for distinct cache entries matched by hits; it is not a runtime speedup claim.',
      'No cancellation is ever suggested: duplicate jobs attach to one leader and running jobs are left untouched.',
      'sideEffects is false: the plan mutates nothing and returns a deeply frozen report.',
    ],
  };

  return deepFreeze(report);
}

export default planCICache;
