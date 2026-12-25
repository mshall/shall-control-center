// P0 DEVICE-CONNECTIVITY-LIFECYCLE — pure, deterministic device connectivity model.
//
// This module is deliberately inert:
//   * zero imports, no I/O, no OS probes, no sockets, no child processes, no
//     timers, no randomness, no clock reads. Every fact and clock value is
//     INJECTED by the caller.
//   * it never wakes, sleeps, reboots, restarts, changes configuration or
//     touches a device. The live transport lives in
//     scripts/local/device-connectivity-monitor.mjs and is read-only.
//   * "online" is only claimed after hysteresis (consecutive healthy probes)
//     and after the observed hostname/architecture/model match the registered
//     identity. An IP address is never identity. Host-key, auth, identity and
//     parse failures fail closed and stop automatic probing.
//   * classifications are evidence-bounded: no claim is made beyond the
//     supplied probe/lifecycle/log facts, and "unknown" is a valid answer.
//
// Sections:
//   1. constants, errors and policy
//   2. SSH failure classification + bounded exponential backoff
//   3. identity validation (hostname / architecture / optional model)
//   4. macOS read-only inventory parsers
//   5. connection state machine (online/degraded/offline/unverified)
//   6. lifecycle evidence classification
//   7. durable incident journal (idempotent append, checkpoint, resume)

export const DEVICE_CONNECTIVITY_SCHEMA = 'shall.deviceConnectivity.v1';
export const DEVICE_CONNECTIVITY_VERSION = 1;
export const CONNECTIVITY_STATE_SCHEMA = 'shall.deviceConnectivity.state.v1';
export const DEVICE_JOURNAL_SCHEMA = 'shall.deviceConnectivity.journal.v1';
export const DEVICE_JOURNAL_SUMMARY_SCHEMA = 'shall.deviceConnectivity.journalSummary.v1';
export const LIFECYCLE_CLASSIFICATION_SCHEMA = 'shall.deviceConnectivity.lifecycleClassification.v1';
export const IDENTITY_SCHEMA = 'shall.deviceConnectivity.identity.v1';
export const DEVICE_INVENTORY_HEADER = '#vanthor-device-inventory v1';

export const CONNECTION_STATES = Object.freeze(['online', 'degraded', 'offline', 'unverified']);

export const ERROR_CLASSES = Object.freeze([
  'ok',
  'timeout',
  'network_unreachable',
  'connection_refused',
  'dns_failure',
  'auth_failed',
  'host_key_mismatch',
  'host_key_unknown',
  'identity_mismatch',
  'identity_unverified',
  'unexpected_output',
  'remote_command_failed',
  'unknown',
]);

export const ERROR_FAMILIES = Object.freeze({
  ok: 'none',
  timeout: 'network',
  network_unreachable: 'network',
  connection_refused: 'network',
  dns_failure: 'network',
  auth_failed: 'auth_or_hostkey',
  host_key_mismatch: 'auth_or_hostkey',
  host_key_unknown: 'auth_or_hostkey',
  identity_mismatch: 'identity',
  identity_unverified: 'identity',
  unexpected_output: 'protocol',
  remote_command_failed: 'protocol',
  unknown: 'unknown',
});

// Retryable failures are the network-shaped ones (plus deliberately bounded
// retries for unknown/protocol failures). Everything that suggests a changed
// host, failed authentication or an unverifiable identity fails CLOSED.
export const RETRYABLE_ERROR_CLASSES = Object.freeze([
  'timeout',
  'network_unreachable',
  'connection_refused',
  'dns_failure',
  'remote_command_failed',
  'unknown',
]);

export const FAIL_CLOSED_ERROR_CLASSES = Object.freeze([
  'auth_failed',
  'host_key_mismatch',
  'host_key_unknown',
  'identity_mismatch',
  'identity_unverified',
  'unexpected_output',
]);

export const LIFECYCLE_CLASSIFICATIONS = Object.freeze([
  'system_sleep_evidence',
  'display_sleep_only',
  'network_path_transient',
  'auth_or_hostkey',
  'unknown',
]);

export const DEFAULT_CONNECTIVITY_POLICY = Object.freeze({
  version: 1,
  probeTimeoutMs: 12000,
  connectTimeoutSec: 6,
  healthySuccesses: 2,
  offlineAfterFailures: 3,
  slowProbeMs: 4000,
  minProbeSpacingMs: 5000,
  intervalMs: 15000,
  backoffBaseMs: 5000,
  backoffFactor: 2,
  backoffMaxMs: 60000,
  jitterRatio: 0.2,
  maxAttemptsPerCycle: 4,
  cycleCooldownMs: 120000,
  maxCycles: 3,
  maxProbes: 12,
  maxElapsedMs: 1800000,
  hostKeyPolicy: 'strict_fail_closed',
});

export class DeviceConnectivityError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'DeviceConnectivityError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new DeviceConnectivityError(code, message, details);
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const parseIsoMs = (value) => {
  if (isFiniteNumber(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
};
const toIso = (ms) => (isFiniteNumber(ms) ? new Date(ms).toISOString() : null);

const stableStringify = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item === undefined ? null : item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
};

// ===========================================================================
// 1. Policy
// ===========================================================================

const POLICY_POSITIVE_NUMBERS = [
  'probeTimeoutMs',
  'connectTimeoutSec',
  'slowProbeMs',
  'minProbeSpacingMs',
  'intervalMs',
  'backoffBaseMs',
  'backoffFactor',
  'backoffMaxMs',
  'cycleCooldownMs',
  'maxElapsedMs',
];

const POLICY_POSITIVE_INTEGERS = [
  'healthySuccesses',
  'offlineAfterFailures',
  'maxAttemptsPerCycle',
  'maxCycles',
  'maxProbes',
];

/**
 * Merge caller overrides onto the frozen defaults and validate bounds.
 * Unknown keys are rejected so a mistyped policy cannot silently weaken it.
 */
export function normalizePolicy(overrides = {}) {
  if (!isPlainObject(overrides)) fail('policy/invalid', 'policy overrides must be a plain object');
  for (const key of Object.keys(overrides)) {
    if (!hasOwn(DEFAULT_CONNECTIVITY_POLICY, key)) fail('policy/unknown_key', `unknown policy field: ${key}`);
  }
  const policy = { ...DEFAULT_CONNECTIVITY_POLICY, ...overrides };
  if (policy.version !== 1) fail('policy/invalid_version', 'policy version must be 1');
  if (policy.hostKeyPolicy !== 'strict_fail_closed') {
    fail('policy/host_key_weak', 'host key policy must stay strict_fail_closed');
  }
  for (const key of POLICY_POSITIVE_NUMBERS) {
    if (!isFiniteNumber(policy[key]) || policy[key] <= 0) fail('policy/invalid_number', `${key} must be a positive number`);
  }
  for (const key of POLICY_POSITIVE_INTEGERS) {
    if (!Number.isInteger(policy[key]) || policy[key] < 1) fail('policy/invalid_integer', `${key} must be a positive integer`);
  }
  if (!isFiniteNumber(policy.jitterRatio) || policy.jitterRatio < 0 || policy.jitterRatio > 0.5) {
    fail('policy/invalid_jitter', 'jitterRatio must be within 0..0.5');
  }
  if (policy.backoffMaxMs < policy.backoffBaseMs) fail('policy/invalid_backoff', 'backoffMaxMs must be >= backoffBaseMs');
  if (policy.minProbeSpacingMs > policy.backoffMaxMs) {
    fail('policy/invalid_spacing', 'minProbeSpacingMs must be <= backoffMaxMs');
  }
  if (policy.slowProbeMs >= policy.probeTimeoutMs) fail('policy/invalid_slow', 'slowProbeMs must be below probeTimeoutMs');
  if (policy.connectTimeoutSec * 1000 >= policy.probeTimeoutMs) {
    fail('policy/invalid_timeout_order', 'connectTimeoutSec*1000 must be below probeTimeoutMs');
  }
  if (policy.healthySuccesses > 10) fail('policy/invalid_hysteresis', 'healthySuccesses is capped at 10');
  if (policy.maxProbes > 100) fail('policy/invalid_probe_cap', 'maxProbes is capped at 100');
  return Object.freeze(policy);
}

// ===========================================================================
// 2. SSH failure classification + bounded exponential backoff
// ===========================================================================

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const SSH_KEY_BLOB = /\b(?:ssh-(?:rsa|dss|ed25519)|ecdsa-sha2-nistp(?:256|384|521))\s+[A-Za-z0-9+/=]{16,}\b/g;

/**
 * Remove secret-bearing or user-identifying material from a diagnostic snippet
 * before it may enter evidence. Never returns more than `maxLength` characters.
 */
export function sanitizeDiagnostic(value, options = {}) {
  const maxLength = isFiniteNumber(options.maxLength) ? Math.max(16, Math.floor(options.maxLength)) : 240;
  if (typeof value !== 'string') return null;
  let s = value;
  s = s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  s = s.replace(PRIVATE_KEY_BLOCK, '[redacted-private-key]');
  s = s.replace(SSH_KEY_BLOB, '[redacted-key]');
  s = s.replace(/\/Users\/[^/\s:'"]+/g, '/Users/[redacted]');
  s = s.replace(/\/home\/[^/\s:'"]+/g, '/home/[redacted]');
  s = s.replace(/(?:[^\s:'"]*\/\.ssh\/)[^\s:'"]+/g, '[redacted-ssh-path]');
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length > maxLength) s = `${s.slice(0, maxLength - 1).trimEnd()}\u2026`;
  return s;
}

const HOST_KEY_MISMATCH_RE = /REMOTE HOST IDENTIFICATION HAS CHANGED|host key for [^\n]+ has changed|Offending [A-Za-z0-9]+ key in/i;
const HOST_KEY_UNKNOWN_RE = /No [A-Za-z0-9]+ host key is known for|The authenticity of host [^\n]+ can't be established|Host key verification failed|unknown host key/i;
const AUTH_FAILED_RE = /Permission denied \(|Authentication failed|Too many authentication failures|No supported authentication methods|Please try again\.|Host is not allowed to connect/i;
const TIMEOUT_RE = /Connection timed out|Operation timed out|timed out during banner exchange|Timeout, server [^\n]* not responding|Timeout, server not responding|kex_exchange_identification: read: Operation timed out|Connection to [^\n]+ timed out/i;
const DNS_RE = /Could not resolve hostname|Name or service not known|nodename nor servname provided|Temporary failure in name resolution/i;
const REFUSED_RE = /Connection refused/i;
const NETWORK_RE = /No route to host|Network is unreachable|Host is down|No address associated|Connection reset by peer|Broken pipe|Connection closed by remote host|Connection to [^\n]+ port \d+ (?:closed|reset)/i;

const classifyText = (text) => {
  if (HOST_KEY_MISMATCH_RE.test(text)) return 'host_key_mismatch';
  if (HOST_KEY_UNKNOWN_RE.test(text)) return 'host_key_unknown';
  if (AUTH_FAILED_RE.test(text)) return 'auth_failed';
  if (TIMEOUT_RE.test(text)) return 'timeout';
  if (DNS_RE.test(text)) return 'dns_failure';
  if (REFUSED_RE.test(text)) return 'connection_refused';
  if (NETWORK_RE.test(text)) return 'network_unreachable';
  return null;
};

/**
 * Classify a failed (or successful) SSH invocation.
 * Structured fields win over text; text is only a fallback for ssh's stderr.
 * Host-key mismatch AND unknown host key both fail closed and are never retried.
 */
export function classifySshFailure(input = {}) {
  const timedOutFlag = input.timedOut === true;
  const exitCode = Number.isInteger(input.exitCode) ? input.exitCode : Number.isInteger(input.status) ? input.status : null;
  const errorCode = typeof input.errorCode === 'string' ? input.errorCode : '';
  const stderr = typeof input.stderr === 'string' ? input.stderr : '';
  const stdout = typeof input.stdout === 'string' ? input.stdout : '';
  const text = `${stderr}\n${stdout}`;

  let errorClass = null;
  if (exitCode === 0 && !timedOutFlag) {
    errorClass = 'ok';
  } else if (timedOutFlag || errorCode === 'ETIMEDOUT' || exitCode === 124) {
    errorClass = 'timeout';
  } else if (errorCode === 'ECONNREFUSED') {
    errorClass = 'connection_refused';
  } else if (errorCode === 'EHOSTUNREACH' || errorCode === 'ENETUNREACH') {
    errorClass = 'network_unreachable';
  } else if (errorCode === 'ENOTFOUND' || errorCode === 'EAI_AGAIN') {
    errorClass = 'dns_failure';
  } else {
    errorClass = classifyText(text);
    if (!errorClass && exitCode !== null && exitCode !== 255) errorClass = 'remote_command_failed';
    if (!errorClass) errorClass = 'unknown';
  }

  if (!ERROR_CLASSES.includes(errorClass)) fail('probe/unknown_error_class', `unclassified error: ${errorClass}`);
  return Object.freeze({
    errorClass,
    family: ERROR_FAMILIES[errorClass],
    retryable: RETRYABLE_ERROR_CLASSES.includes(errorClass),
    failClosed: FAIL_CLOSED_ERROR_CLASSES.includes(errorClass),
    summary: sanitizeDiagnostic(text) || null,
  });
}

/** Deterministic, bounded exponential backoff with injectable RNG in [0,1]. */
export function computeBackoffDelay(attempt, policy = null, random = null) {
  const p = policy ? normalizePolicy(policy) : normalizePolicy();
  const n = isFiniteNumber(attempt) ? Math.max(1, Math.floor(attempt)) : 1;
  const exponent = Math.min(n - 1, 30);
  const raw = p.backoffBaseMs * Math.pow(p.backoffFactor, exponent);
  const capped = Math.min(p.backoffMaxMs, raw);
  const r = typeof random === 'function' ? Number(random()) : 0.5;
  const clampedRandom = Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5;
  const jittered = capped * (1 + p.jitterRatio * (2 * clampedRandom - 1));
  return Math.max(0, Math.min(p.backoffMaxMs, Math.round(jittered)));
}

// ===========================================================================
// 3. Identity validation
// ===========================================================================

export const normalizeHostname = (value) => (typeof value === 'string' ? value.trim().replace(/\.$/, '').toLowerCase() : '');
const normalizeArch = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const normalizeModel = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/**
 * Compare an observed host identity against the registered device identity.
 * IP addresses are intentionally NOT part of this comparison and are never
 * accepted as identity evidence.
 */
export function evaluateIdentity(registered, observed) {
  if (!isPlainObject(registered)) fail('identity/registered_required', 'registered identity is required');
  const expected = {
    hostname: normalizeHostname(registered.hostname),
    architecture: normalizeArch(registered.architecture),
  };
  if (!expected.hostname || !expected.architecture) {
    fail('identity/registered_incomplete', 'registered identity needs hostname and architecture');
  }
  const obs = isPlainObject(observed) ? observed : {};
  const observedValues = {
    hostname: normalizeHostname(obs.hostname),
    architecture: normalizeArch(obs.architecture ?? obs.arch),
  };
  const fields = ['hostname', 'architecture'];
  if (isNonEmptyString(registered.modelIdentifier)) {
    fields.push('modelIdentifier');
    expected.modelIdentifier = normalizeModel(registered.modelIdentifier);
    observedValues.modelIdentifier = normalizeModel(obs.modelIdentifier ?? obs.model);
  }
  const mismatches = [];
  const missingObserved = [];
  for (const field of fields) {
    if (!observedValues[field]) {
      missingObserved.push(field);
      continue;
    }
    if (observedValues[field] !== expected[field]) {
      mismatches.push({ field, expected: expected[field], observed: observedValues[field] });
    }
  }
  const match = mismatches.length === 0 && missingObserved.length === 0;
  return Object.freeze({
    schema: IDENTITY_SCHEMA,
    match,
    checked: fields,
    mismatches,
    missingObserved,
    basis: [...fields],
    ipUsedAsIdentity: false,
    failClosed: !match,
  });
}

// ===========================================================================
// 4. macOS read-only inventory parsers
// ===========================================================================

/** Parse the line-oriented section inventory produced by the read-only probe. */
export function parseInventory(text) {
  if (typeof text !== 'string') return { ok: false, error: 'inventory_not_text', sections: {} };
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if ((lines[0] || '').trim() !== DEVICE_INVENTORY_HEADER) {
    return { ok: false, error: 'inventory_header_mismatch', sections: {} };
  }
  const sections = {};
  let current = null;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('#section ')) {
      current = line.slice('#section '.length).trim();
      if (!/^[a-z][a-z0-9_]*$/.test(current)) return { ok: false, error: 'inventory_bad_section', sections };
      if (!hasOwn(sections, current)) sections[current] = '';
      continue;
    }
    if (current) sections[current] += `${line}\n`;
  }
  for (const key of Object.keys(sections)) sections[key] = sections[key].replace(/\s+$/, '');
  return { ok: true, error: null, sections };
}

export const inventorySection = (parsed, name) => {
  if (!isPlainObject(parsed) || !isPlainObject(parsed.sections)) return '';
  const value = parsed.sections[name];
  return typeof value === 'string' ? value.trim() : '';
};

/** `{ sec = 1795992350, usec = 77841 } Mon Nov 30 ...` → epoch seconds. */
export function parseBoottime(text) {
  if (typeof text !== 'string') return null;
  const secMatch = text.match(/\bsec\s*=\s*(\d+)/);
  if (!secMatch) return null;
  const usecMatch = text.match(/\busec\s*=\s*(\d+)/);
  const epochSec = Number(secMatch[1]);
  const usec = usecMatch ? Number(usecMatch[1]) : 0;
  return Object.freeze({
    epochSec,
    usec,
    iso: new Date(epochSec * 1000 + Math.floor(usec / 1000)).toISOString(),
  });
}

/** `pmset -g custom` text → `{ ac: {...}, battery: {...} }` raw key/value maps. */
export function parsePmsetCustom(text) {
  const out = { ac: {}, battery: {} };
  if (typeof text !== 'string') return out;
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const heading = rawLine.match(/^\s*(AC Power|Battery Power)\s*:\s*$/i);
    if (heading) {
      current = heading[1].toLowerCase().startsWith('ac') ? out.ac : out.battery;
      continue;
    }
    if (/^\s*\S[^:]*:\s*$/.test(rawLine)) {
      current = null;
      continue;
    }
    if (!current) continue;
    const kv = rawLine.match(/^\s*([a-z0-9_]+)\s+(\S.*)$/i);
    if (!kv) continue;
    const value = kv[2].trim();
    current[kv[1]] = /^-?\d+$/.test(value) ? Number(value) : value;
  }
  return out;
}

/** `pmset -g batt` → power source, battery percent and charge state. */
export function parsePmsetBattery(text) {
  const result = { energySource: 'unknown', batteryPercent: null, chargeState: null, present: null };
  if (typeof text !== 'string') return result;
  const src = text.match(/Now drawing from '([^']+)'/i);
  if (src) {
    if (/ac power/i.test(src[1])) result.energySource = 'ac';
    else if (/battery/i.test(src[1])) result.energySource = 'battery';
  }
  const pct = text.match(/(\d+)\s*%/);
  if (pct) result.batteryPercent = Number(pct[1]);
  const state = text.match(/;\s*([^;]+?)\s*;/);
  if (state) result.chargeState = state[1].trim();
  const present = text.match(/present:\s*(true|false)/i);
  if (present) result.present = present[1].toLowerCase() === 'true';
  return result;
}

/** ioreg clamshell output → `{ state: 'open'|'closed'|'unknown', causesSleep }`. */
export function parseClamshellState(text) {
  const out = { state: 'unknown', causesSleep: null };
  if (typeof text !== 'string') return out;
  const state = text.match(/"AppleClamshellState"\s*=\s*(Yes|No)/i);
  if (state) out.state = state[1].toLowerCase() === 'yes' ? 'closed' : 'open';
  const causes = text.match(/"AppleClamshellCausesSleep"\s*=\s*(Yes|No)/i);
  if (causes) out.causesSleep = causes[1].toLowerCase() === 'yes';
  return out;
}

/** `networksetup -getairportpower <iface>` → 'on' | 'off' | 'unknown'. */
export function parseWifiPower(text) {
  if (typeof text !== 'string') return 'unknown';
  const m = text.match(/Wi-Fi Power \([^)]+\):\s*(On|Off)/i);
  if (!m) return 'unknown';
  return m[1].toLowerCase();
}

/** `ifconfig <iface>` relevant lines → link status + IPv4 address. */
export function parseWifiStatus(text) {
  const out = { status: 'unknown', ip: null };
  if (typeof text !== 'string') return out;
  const status = text.match(/status:\s*([A-Za-z0-9_-]+)/);
  if (status) out.status = status[1].toLowerCase();
  const inet = text.match(/\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\b/);
  if (inet) out.ip = inet[1];
  return out;
}

/** macOS `uptime` -> total uptime seconds when the format is recognised. */
export function parseUptime(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(/\bup\s+(?:(\d+)\s+days?,\s*)?(?:(\d+):(\d+)|(\d+)\s+mins?|(\d+)\s+secs?)/);
  if (!m) return null;
  let days = 0;
  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  if (m[1]) days = Number(m[1]);
  if (m[2] !== undefined) {
    hours = Number(m[2]);
    minutes = Number(m[3]);
  } else if (m[4] !== undefined) {
    minutes = Number(m[4]);
  } else if (m[5] !== undefined) {
    seconds = Number(m[5]);
  }
  return Object.freeze({ days, hours, minutes, seconds, totalSeconds: days * 86400 + hours * 3600 + minutes * 60 + seconds });
}

const pickInt = (value) => (isFiniteNumber(value) ? value : typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value.trim()) : null);

const normalizePmsetProfile = (raw) => ({
  sleepSeconds: pickInt(raw?.sleep),
  displaySleepSeconds: pickInt(raw?.displaysleep),
  diskSleepSeconds: pickInt(raw?.disksleep),
  womp: pickInt(raw?.womp),
  tcpKeepAlive: pickInt(raw?.tcpkeepalive),
  powerNap: pickInt(raw?.powernap),
  lidWake: pickInt(raw?.lidwake),
  lowPowerMode: pickInt(raw?.lowpowermode),
  standby: pickInt(raw?.standby),
});

/**
 * Convert parsed sections into a compact, privacy-reviewed lifecycle fact
 * snapshot. Raw command output is not retained (paths such as hibernatefile
 * are dropped).
 */
export function normalizeInventory(parsed, options = {}) {
  const sections = isPlainObject(parsed) && isPlainObject(parsed.sections) ? parsed.sections : parsed;
  if (!isPlainObject(sections)) fail('inventory/invalid', 'normalizeInventory needs parsed sections');
  const wifiInterface = isNonEmptyString(options.wifiInterface) ? options.wifiInterface.trim() : 'en0';
  const custom = parsePmsetCustom(sections.pmset_custom || '');
  const battery = parsePmsetBattery(sections.pmset_batt || '');
  const clamshell = parseClamshellState(sections.clamshell || '');
  const boot = parseBoottime(sections.boottime || '');
  const uptime = parseUptime(sections.uptime || '');
  const wifiStatus = parseWifiStatus(sections.wifi_status || '');
  const wifiPower = parseWifiPower(sections.wifi_power || '');
  const ipconfigIp = typeof sections.wifi_ip === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(sections.wifi_ip.trim())
    ? sections.wifi_ip.trim()
    : null;
  const acConnected = battery.energySource === 'ac' ? true : battery.energySource === 'battery' ? false : null;
  return Object.freeze({
    hostname: isNonEmptyString(sections.hostname) ? sections.hostname.trim() : null,
    localHostname: isNonEmptyString(sections.local_hostname) ? sections.local_hostname.trim() : null,
    arch: isNonEmptyString(sections.arch) ? sections.arch.trim() : null,
    model: isNonEmptyString(sections.model) ? sections.model.trim() : null,
    osVersion: isNonEmptyString(sections.os_version) ? sections.os_version.trim() : null,
    osBuild: isNonEmptyString(sections.os_build) ? sections.os_build.trim() : null,
    bootTimeEpochSec: boot ? boot.epochSec : null,
    bootTimeUsec: boot ? boot.usec : null,
    bootTimeIso: boot ? boot.iso : null,
    uptimeSeconds: uptime ? uptime.totalSeconds : null,
    pmset: {
      ac: normalizePmsetProfile(custom.ac),
      battery: normalizePmsetProfile(custom.battery),
    },
    power: {
      energySource: battery.energySource,
      acConnected,
      batteryPercent: battery.batteryPercent,
      chargeState: battery.chargeState,
      batteryPresent: battery.present,
    },
    lid: { state: clamshell.state, causesSleep: clamshell.causesSleep },
    wifi: {
      interface: wifiInterface,
      power: wifiPower,
      ip: ipconfigIp || wifiStatus.ip || null,
      status: wifiStatus.status,
    },
    lastRebootRecord: sanitizeDiagnostic(sections.last_reboot || '') || null,
    lastShutdownRecord: sanitizeDiagnostic(sections.last_shutdown || '') || null,
  });
}

// ===========================================================================
// 5. Connection state machine
// ===========================================================================

/**
 * Create the initial machine state. The machine starts "unverified": no
 * probe has yet shown a healthy, identity-validated target.
 */
export function createConnectivityState(options = {}) {
  const nowMs = parseIsoMs(options.now);
  if (!Number.isFinite(nowMs)) fail('state/now_required', 'createConnectivityState needs an injected now');
  const policy = normalizePolicy(options.policy || {});
  return Object.freeze({
    schema: CONNECTIVITY_STATE_SCHEMA,
    policyVersion: policy.version,
    state: 'unverified',
    reason: 'not_probed',
    startedAt: toIso(nowMs),
    lastOutcome: null,
    lastProbeAt: null,
    lastProbeId: null,
    lastSuccessAt: null,
    lastStateChangeAt: null,
    lastErrorClass: null,
    consecutiveSuccesses: 0,
    consecutiveHealthySuccesses: 0,
    consecutiveFailures: 0,
    consecutiveNetworkFailures: 0,
    totalProbes: 0,
    totalSuccesses: 0,
    totalFailures: 0,
    attemptsThisCycle: 0,
    cyclesStarted: 1,
    circuitOpenUntil: null,
    cooldownUntil: null,
    halted: false,
    haltReason: null,
  });
}

/**
 * Apply one probe outcome. The clock (now) and RNG are injected; no Date.now
 * or Math.random is read. A repeated probeId is a no-op (idempotent).
 *
 * outcome: { probeId, at, result: 'success'|'failure', errorClass, durationMs,
 *            timedOut, identityMatch }
 * returns: { state, transition, verdict, attempt, retryAttempt, duplicate }
 */
export function applyProbeOutcome(state, outcome, options = {}) {
  if (!isPlainObject(state) || state.schema !== CONNECTIVITY_STATE_SCHEMA) fail('state/invalid', 'invalid connectivity state');
  if (!isPlainObject(outcome)) fail('outcome/invalid', 'probe outcome must be an object');
  const nowMs = parseIsoMs(options.now ?? outcome.at);
  if (!Number.isFinite(nowMs)) fail('state/now_required', 'applyProbeOutcome needs an injected now');
  const policy = normalizePolicy(options.policy || {});
  const probeId = isNonEmptyString(outcome.probeId) ? outcome.probeId : null;

  if (probeId && state.lastProbeId === probeId) {
    return {
      state,
      transition: { from: state.state, to: state.state, changed: false, reason: 'duplicate_probe_ignored', at: toIso(nowMs) },
      verdict: { kind: 'duplicate', success: state.lastOutcome === 'success', errorClass: state.lastErrorClass, identityMatch: null, slow: false },
      attempt: (state.attemptsThisCycle || 0) + 1,
      retryAttempt: Math.max(0, state.attemptsThisCycle || 0),
      duplicate: true,
    };
  }

  const work = { ...state };

  // If a circuit cooldown elapsed, a fresh cycle begins with a fresh budget.
  if (work.circuitOpenUntil && nowMs >= parseIsoMs(work.circuitOpenUntil) && !work.halted) {
    work.cyclesStarted += 1;
    work.attemptsThisCycle = 0;
    work.circuitOpenUntil = null;
    if (work.cyclesStarted > policy.maxCycles) {
      work.halted = true;
      work.haltReason = 'max_cycles_exhausted';
    }
  }
  if (work.halted) {
    return {
      state,
      transition: { from: state.state, to: state.state, changed: false, reason: 'halted_ignored', at: toIso(nowMs) },
      verdict: { kind: 'halted', success: false, errorClass: state.lastErrorClass, identityMatch: null, slow: false },
      attempt: 1,
      retryAttempt: 0,
      duplicate: false,
    };
  }

  const rawSuccess = outcome.result === 'success' || outcome.result === true;
  let errorClass = ERROR_CLASSES.includes(outcome.errorClass) ? outcome.errorClass : 'unknown';
  let success = rawSuccess && errorClass === 'ok';
  let identityMatch = typeof outcome.identityMatch === 'boolean' ? outcome.identityMatch : null;
  if (rawSuccess && outcome.identityMatch !== true) {
    success = false;
    errorClass = outcome.identityMatch === false ? 'identity_mismatch' : 'identity_unverified';
    identityMatch = outcome.identityMatch === false ? false : identityMatch;
  }
  if (!success && errorClass === 'ok') errorClass = 'unknown';

  const nowIso = toIso(nowMs);
  const attempt = (work.attemptsThisCycle || 0) + 1;
  const next = {
    ...work,
    lastOutcome: success ? 'success' : 'failure',
    lastProbeAt: nowIso,
    lastProbeId: probeId ?? work.lastProbeId,
    lastErrorClass: success ? 'ok' : errorClass,
    totalProbes: work.totalProbes + 1,
  };
  const durationMs = isFiniteNumber(outcome.durationMs) ? Math.max(0, outcome.durationMs) : null;
  let slow = false;
  let kind;
  let reason;

  if (success) {
    slow = durationMs !== null && durationMs >= policy.slowProbeMs;
    next.consecutiveSuccesses = work.consecutiveSuccesses + 1;
    next.consecutiveFailures = 0;
    next.consecutiveNetworkFailures = 0;
    next.totalSuccesses = work.totalSuccesses + 1;
    next.lastSuccessAt = nowIso;
    next.attemptsThisCycle = 0;
    next.circuitOpenUntil = null;
    if (slow) {
      next.consecutiveHealthySuccesses = 0;
      next.state = 'degraded';
      reason = 'slow_probe_response';
      kind = 'slow_success';
    } else {
      next.consecutiveHealthySuccesses = work.consecutiveHealthySuccesses + 1;
      if (work.state === 'online') {
        next.state = 'online';
        reason = 'healthy_confirmed';
        kind = 'healthy_success';
      } else if (next.consecutiveHealthySuccesses >= policy.healthySuccesses) {
        next.state = 'online';
        reason = 'healthy_confirmed_after_hysteresis';
        kind = 'healthy_success';
      } else {
        next.state = 'degraded';
        reason = 'recovery_pending_confirmation';
        kind = 'recovery_pending';
      }
    }
    next.cooldownUntil = toIso(nowMs + policy.minProbeSpacingMs);
  } else {
    next.consecutiveSuccesses = 0;
    next.consecutiveHealthySuccesses = 0;
    next.consecutiveFailures = work.consecutiveFailures + 1;
    next.totalFailures = work.totalFailures + 1;
    next.attemptsThisCycle = attempt;
    const failClosed = FAIL_CLOSED_ERROR_CLASSES.includes(errorClass);
    if (failClosed) {
      next.state = 'unverified';
      next.halted = true;
      next.haltReason = 'operator_action_required';
      next.cooldownUntil = null;
      next.circuitOpenUntil = null;
      next.consecutiveNetworkFailures = 0;
      reason = `fail_closed:${errorClass}`;
      kind = 'fail_closed';
    } else {
      const family = ERROR_FAMILIES[errorClass] || 'unknown';
      next.consecutiveNetworkFailures = family === 'network' || family === 'unknown'
        ? work.consecutiveNetworkFailures + 1
        : 0;
      if (next.consecutiveFailures >= policy.offlineAfterFailures) next.state = 'offline';
      else if (work.state === 'offline') next.state = 'offline';
      else if (work.state === 'unverified') next.state = 'unverified';
      else next.state = 'degraded';
      kind = 'failure';
      if (next.attemptsThisCycle >= policy.maxAttemptsPerCycle) {
        if (work.cyclesStarted >= policy.maxCycles) {
          next.halted = true;
          next.haltReason = 'max_cycles_exhausted';
          next.cooldownUntil = null;
          next.circuitOpenUntil = null;
          reason = 'max_cycles_exhausted';
        } else {
          const until = toIso(nowMs + policy.cycleCooldownMs);
          next.circuitOpenUntil = until;
          next.cooldownUntil = until;
          reason = `circuit_open_after_${next.attemptsThisCycle}_attempts`;
        }
      } else {
        const random = typeof options.random === 'function' ? options.random : null;
        const backoff = computeBackoffDelay(next.attemptsThisCycle, policy, random);
        const delay = Math.min(policy.backoffMaxMs, Math.max(policy.minProbeSpacingMs, backoff));
        next.circuitOpenUntil = null;
        next.cooldownUntil = toIso(nowMs + delay);
        reason = `retry_scheduled:${errorClass}`;
      }
    }
  }

  const stateChanged = next.state !== state.state;
  if (stateChanged) next.lastStateChangeAt = nowIso;
  next.reason = reason;

  return {
    state: Object.freeze(next),
    transition: { from: state.state, to: next.state, changed: stateChanged, reason, at: nowIso },
    verdict: { kind, success, errorClass: success ? 'ok' : errorClass, identityMatch, slow },
    attempt,
    retryAttempt: Math.max(0, attempt - 1),
    duplicate: false,
  };
}

/**
 * Decide what a bounded monitor may do next. Never returns "probe now"
 * inside a cooldown/backoff. Stops on fail-closed halt, probe cap, elapsed
 * deadline or exhausted cycles. Callers must still respect delayMs.
 */
export function planNextProbe(state, options = {}) {
  if (!isPlainObject(state) || state.schema !== CONNECTIVITY_STATE_SCHEMA) fail('state/invalid', 'invalid connectivity state');
  const nowMs = parseIsoMs(options.now);
  if (!Number.isFinite(nowMs)) fail('state/now_required', 'planNextProbe needs an injected now');
  const policy = normalizePolicy(options.policy || {});
  const intervalMs = isFiniteNumber(options.intervalMs) ? Math.max(0, options.intervalMs) : policy.intervalMs;
  const stop = (reason) => ({ action: 'stop', reason, delayMs: 0, nextAt: toIso(nowMs), attempt: null, retryAttempt: null });

  if (state.halted) return stop(state.haltReason || 'halted');
  if (state.totalProbes >= policy.maxProbes) return stop('max_probes_reached');
  const startedMs = parseIsoMs(state.startedAt);
  if (Number.isFinite(startedMs) && nowMs - startedMs >= policy.maxElapsedMs) return stop('max_elapsed_reached');

  if (state.circuitOpenUntil) {
    const until = parseIsoMs(state.circuitOpenUntil);
    if (Number.isFinite(until) && nowMs < until) {
      return {
        action: 'probe',
        reason: 'circuit_cooldown',
        delayMs: until - nowMs,
        nextAt: toIso(until),
        attempt: 1,
        retryAttempt: 0,
      };
    }
    if (state.cyclesStarted >= policy.maxCycles) return stop('max_cycles_exhausted');
    return { action: 'probe', reason: 'new_cycle_after_cooldown', delayMs: 0, nextAt: toIso(nowMs), attempt: 1, retryAttempt: 0 };
  }

  let delayMs = 0;
  let reason = 'ready';
  const cooldownMs = parseIsoMs(state.cooldownUntil);
  if (Number.isFinite(cooldownMs) && nowMs < cooldownMs) {
    delayMs = cooldownMs - nowMs;
    reason = state.lastOutcome === 'success' ? 'healthy_interval' : 'backoff_cooldown';
  }
  if (state.lastOutcome === 'success' && delayMs < intervalMs) {
    delayMs = intervalMs;
    reason = 'healthy_interval';
  }
  const attempt = (state.attemptsThisCycle || 0) + 1;
  return {
    action: 'probe',
    reason,
    delayMs,
    nextAt: toIso(nowMs + delayMs),
    attempt,
    retryAttempt: Math.max(0, attempt - 1),
  };
}

// ===========================================================================
// 6. Lifecycle evidence classification
// ===========================================================================

const normalizeLifecycleWindow = (window) => {
  if (!isPlainObject(window)) return null;
  const startMs = parseIsoMs(window.startAt ?? window.start);
  const endMs = parseIsoMs(window.endAt ?? window.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  return { startMs, endMs, startAt: toIso(startMs), endAt: toIso(endMs) };
};

const atInWindow = (at, win) => {
  const t = parseIsoMs(at);
  return Number.isFinite(t) && (!win || (t >= win.startMs && t <= win.endMs));
};

const eventSpan = (events) => {
  const times = events.map((e) => parseIsoMs(e.at)).filter(Number.isFinite).sort((a, b) => a - b);
  if (times.length === 0) return null;
  return { firstAt: toIso(times[0]), lastAt: toIso(times[times.length - 1]) };
};

const sortEventsByTime = (events) => [...events].sort((a, b) => parseIsoMs(a.at) - parseIsoMs(b.at));

/**
 * Classify lifecycle/availability evidence strictly from caller-supplied
 * facts. No probe is performed here and no causality beyond the supplied
 * evidence is asserted. Priority:
 *   system_sleep_evidence > auth_or_hostkey > network_path_transient
 *   > display_sleep_only > unknown
 *
 * input: { facts, registered, window: {startAt,endAt}, probes: [{at,result,
 *          errorClass}], logs: { coverage, sleepWakeEvents, displaySleepEvents,
 *          linkFaults, authFailureCount, hostKeyFailureCount } }
 */
export function classifyLifecycleEvidence(input = {}) {
  const facts = isPlainObject(input.facts) ? input.facts : null;
  const registered = isPlainObject(input.registered) ? input.registered : null;
  const window = normalizeLifecycleWindow(input.window);
  const probes = Array.isArray(input.probes) ? input.probes.filter(isPlainObject) : [];
  const logs = isPlainObject(input.logs) ? input.logs : {};
  const reasons = [];
  const addReason = (code, detail) => reasons.push({ code, detail: detail || null });

  let identity = null;
  if (registered && facts) {
    try {
      identity = evaluateIdentity(registered, facts);
    } catch {
      identity = null;
    }
    if (identity && !identity.match) {
      addReason('identity_mismatch', 'observed hostname/architecture/model do not match the registered identity');
      return Object.freeze({
        schema: LIFECYCLE_CLASSIFICATION_SCHEMA,
        classification: 'unknown',
        confidence: 'none',
        reasons,
        hypotheses: [],
        unknowns: ['observed host does not match the registered identity; lifecycle facts are not trusted'],
        claims: [],
        nonClaims: ['A host answering at the same IP is not evidence of the registered device.'],
        identity,
        window,
      });
    }
  }

  const inWindow = (at) => (window ? atInWindow(at, window) : true);
  const sleepEvents = sortEventsByTime((Array.isArray(logs.sleepWakeEvents) ? logs.sleepWakeEvents : []).filter((e) => e && e.kind === 'sleep' && inWindow(e.at)));
  const wakeEvents = sortEventsByTime((Array.isArray(logs.sleepWakeEvents) ? logs.sleepWakeEvents : []).filter((e) => e && e.kind === 'wake' && inWindow(e.at)));
  const displayEvents = sortEventsByTime((Array.isArray(logs.displaySleepEvents) ? logs.displaySleepEvents : []).filter((e) => e && (e.kind === 'display_off' || e.kind === 'display_on') && inWindow(e.at)));
  const linkFaults = sortEventsByTime((Array.isArray(logs.linkFaults) ? logs.linkFaults : []).filter((e) => e && typeof e.kind === 'string' && inWindow(e.at)));

  const isProbeSuccess = (p) => p.result === 'success' || p.outcome === 'success';
  const probeFailures = probes.filter((p) => !isProbeSuccess(p));
  const probeSuccesses = probes.filter(isProbeSuccess);
  const netClasses = new Set(['timeout', 'network_unreachable', 'connection_refused', 'dns_failure']);
  const authClasses = new Set(['auth_failed', 'host_key_mismatch', 'host_key_unknown']);
  const netProbeFailures = probeFailures.filter((p) => netClasses.has(p.errorClass));
  const authProbeFailures = probeFailures.filter((p) => authClasses.has(p.errorClass));

  const coverage = isPlainObject(logs.coverage) ? logs.coverage : null;
  const coverageStart = coverage ? parseIsoMs(coverage.startAt) : NaN;
  const coverageEnd = coverage ? parseIsoMs(coverage.endAt) : NaN;
  const coverageCoversWindow = Boolean(window) && Number.isFinite(coverageStart) && Number.isFinite(coverageEnd)
    && coverageStart <= window.startMs && coverageEnd >= window.endMs;

  const bootMs = facts && isFiniteNumber(facts.bootTimeEpochSec) ? facts.bootTimeEpochSec * 1000 : NaN;
  const bootBeforeWindow = Boolean(window) && Number.isFinite(bootMs) ? bootMs < window.startMs : null;
  const bootInWindow = Boolean(window) && Number.isFinite(bootMs) ? (bootMs >= window.startMs && bootMs <= window.endMs) : null;
  const acSleepSeconds = facts?.pmset?.ac?.sleepSeconds ?? null;
  const acSleepDisabled = acSleepSeconds === 0;
  const acConnected = facts?.power?.acConnected ?? null;
  const batteryPercent = facts?.power?.batteryPercent ?? null;
  const lidState = facts?.lid?.state ?? 'unknown';
  const wifiPower = facts?.wifi?.power ?? 'unknown';

  let classification = 'unknown';
  let confidence = 'none';

  if (sleepEvents.length > 0) {
    classification = 'system_sleep_evidence';
    confidence = wakeEvents.length > 0 ? 'high' : 'medium';
    addReason('system_sleep_event_in_window', `${sleepEvents.length} Sleep event(s) inside the window${wakeEvents.length ? `, ${wakeEvents.length} Wake event(s)` : ''}`);
  } else if (authProbeFailures.length > 0 && netProbeFailures.length === 0) {
    classification = 'auth_or_hostkey';
    confidence = 'high';
    addReason('auth_or_hostkey_probe_failures', `${authProbeFailures.length} auth/host-key probe failure(s) and no network-shaped probe failures`);
  } else if (linkFaults.length > 0 || netProbeFailures.length > 0) {
    classification = 'network_path_transient';
    if (linkFaults.length > 0) {
      confidence = 'high';
      addReason('link_layer_fault_events_in_window', `${linkFaults.length} link-layer fault event(s) inside the window`);
    } else {
      confidence = probeSuccesses.length > 0 ? 'medium' : 'low';
      addReason('probe_timeouts_without_sleep_evidence', `${netProbeFailures.length} network-shaped probe failure(s) inside the window`);
    }
  } else if (displayEvents.length > 0) {
    classification = 'display_sleep_only';
    confidence = 'medium';
    addReason('display_sleep_events_only', `${displayEvents.length} display sleep/wake event(s); diagnostics cannot tell whether display sleep caused a connectivity interruption`);
  } else {
    addReason('insufficient_evidence', 'no sleep, auth, link-fault or display-sleep evidence was supplied for the window');
  }

  if (classification !== 'unknown') {
    if (probeSuccesses.length > 0) addReason('probe_success_recorded', `${probeSuccesses.length} successful probe(s) recorded`);
    if (window && coverageCoversWindow && sleepEvents.length === 0) addReason('no_sleep_events_in_covered_window', 'log coverage includes the whole window and contains no Sleep/Wake events');
    if (window && coverage && !coverageCoversWindow) addReason('log_coverage_partial', 'log coverage does not span the whole window');
    if (acSleepDisabled) addReason('ac_sleep_disabled', 'pmset AC sleep=0');
    if (acConnected === true) addReason('ac_connected', `AC connected${batteryPercent !== null ? `, battery ${batteryPercent}%` : ''}`);
    if (lidState === 'open') addReason('lid_open', 'AppleClamshellState=No');
    if (bootBeforeWindow === true) addReason('boot_predates_window', `kern.boottime ${facts?.bootTimeIso ?? ''} predates the window`);
    if (bootInWindow === true) addReason('boot_inside_window', `kern.boottime ${facts?.bootTimeIso ?? ''} is inside the window`);
    if (identity && identity.match) addReason('identity_match', 'hostname/architecture match the registered identity');
    if (displayEvents.length > 0 && classification === 'network_path_transient') {
      addReason('display_sleep_observed_but_not_system_sleep', `${displayEvents.length} display off/on event(s) observed; no Sleep/Wake event in the covered window`);
    }
    if (wifiPower !== 'unknown') addReason('wifi_power_state', `wifi power reported ${wifiPower}`);
  }

  const verdictFor = (supported, contradicted, undetermined) => (supported ? 'supported' : contradicted ? 'not_supported' : undetermined || 'undetermined');
  const hypotheses = [{
    id: 'system_sleep',
    verdict: sleepEvents.length > 0
      ? 'supported'
      : (coverageCoversWindow && acSleepDisabled && lidState !== 'closed' ? 'not_supported' : 'undetermined'),
    detail: sleepEvents.length > 0
      ? 'Sleep/Wake events were supplied for the window'
      : (coverageCoversWindow ? 'no Sleep event inside the fully covered window' : 'sleep-event coverage is incomplete for the window'),
  }, {
    id: 'reboot',
    verdict: verdictFor(bootInWindow === true, bootBeforeWindow === true, null),
    detail: bootBeforeWindow === true ? 'boot time predates the window' : (bootInWindow === true ? 'boot time is inside the window' : 'boot time unknown'),
  }, {
    id: 'auth_or_hostkey',
    verdict: verdictFor(authProbeFailures.length > 0, probeSuccesses.length > 0 && authProbeFailures.length === 0 && netProbeFailures.length > 0, null),
    detail: authProbeFailures.length > 0 ? 'auth/host-key probe failures present' : 'no auth/host-key probe failure evidence',
  }, {
    id: 'network_path_transient',
    verdict: verdictFor(linkFaults.length > 0 || netProbeFailures.length > 0, false, 'undetermined'),
    detail: linkFaults.length > 0 ? 'link-layer fault events present' : (netProbeFailures.length > 0 ? 'network-shaped probe failures present' : 'no direct link-layer evidence'),
  }, {
    id: 'display_sleep_observed',
    verdict: verdictFor(displayEvents.length > 0 && sleepEvents.length === 0, sleepEvents.length > 0, null),
    detail: displayEvents.length > 0 ? 'display off/on events observed' : 'no display sleep events observed',
  }];

  const unknowns = [];
  if (classification === 'network_path_transient') {
    unknowns.push('exact trigger of the link-layer fault (firmware, radio, access point or driver) is not established');
    unknowns.push('router/access-point logs and packet captures were not collected');
  }
  if (!coverageCoversWindow) unknowns.push('sleep-event log coverage does not span the entire window');
  if (!facts) unknowns.push('no post-recovery lifecycle facts were supplied');
  if (probes.length === 0) unknowns.push('no probe outcomes were supplied');

  let claims = [];
  let nonClaims = [];
  if (classification === 'system_sleep_evidence') {
    claims = ['A system Sleep event was logged inside the incident window.'];
    nonClaims = ['This does not prove what woke the device or that sleep was the only factor.'];
  } else if (classification === 'auth_or_hostkey') {
    claims = ['Probe failures inside the window were authentication or host-key failures.'];
    nonClaims = ['An authentication failure does not prove the device was offline or powered down.'];
  } else if (classification === 'network_path_transient') {
    claims = ['Connectivity was interrupted inside the window and later observed again.', 'The supplied evidence is consistent with a transient network-path/link-layer fault.'];
    nonClaims = ['The exact trigger of the link fault is not established.', 'This does not prove the state of the router, access point or other devices.', 'Display sleep or another lifecycle event is not claimed as the cause unless independently supported.'];
  } else if (classification === 'display_sleep_only') {
    claims = ['Display sleep events were observed and no system Sleep event was supplied for the window.'];
    nonClaims = ['Display sleep alone does not establish the cause of a connectivity interruption.'];
  } else {
    nonClaims = ['Insufficient evidence: no causal claim is made.'];
  }

  return Object.freeze({
    schema: LIFECYCLE_CLASSIFICATION_SCHEMA,
    classification,
    confidence,
    reasons,
    hypotheses,
    unknowns,
    claims,
    nonClaims,
    identity,
    window,
    evidence: {
      sleepEventCount: sleepEvents.length,
      wakeEventCount: wakeEvents.length,
      displayEventCount: displayEvents.length,
      linkFaultCount: linkFaults.length,
      linkFaultSpan: eventSpan(linkFaults),
      sleepEventSpan: eventSpan(sleepEvents),
      displaySpan: eventSpan(displayEvents),
      netProbeFailureCount: netProbeFailures.length,
      authProbeFailureCount: authProbeFailures.length,
      probeSuccessCount: probeSuccesses.length,
      coverageCoversWindow,
      bootBeforeWindow,
      bootInWindow,
      acSleepDisabled,
      acConnected,
      batteryPercent,
      lidState,
      wifiPower,
    },
  });
}

// ===========================================================================
// 7. Durable incident journal
// ===========================================================================

const FORBIDDEN_KEYS_RE = /^(?:private_?key|privateKeyPem|passphrase|password|passwd|secret|token|api_?key|authorized_?keys|identity_?file|key_?material|ssh_?key|credential|credentials)$/i;
const SENSITIVE_STRING_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\/Users\/(?!\[redacted\])[A-Za-z0-9._-]+|\/home\/(?!\[redacted\])[A-Za-z0-9._-]+/;

const PROBE_RECORD_KEYS = Object.freeze([
  'seq', 'probeId', 'at', 'startedAt', 'targetAlias', 'resolvedIp', 'targetHostname',
  'remoteHostname', 'remoteArch', 'rc', 'errorClass', 'timedOut', 'durationMs',
  'attempt', 'retryAttempt', 'identityMatch', 'stateBefore', 'stateAfter', 'reason', 'diagnostic',
]);

const assertSafeRecord = (record) => {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS_RE.test(key)) fail('journal/sensitive_field', `probe record contains a forbidden field: ${key}`);
    if (!PROBE_RECORD_KEYS.includes(key)) fail('journal/unknown_field', `probe record contains an unknown field: ${key}`);
  }
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== 'string') continue;
    if (SENSITIVE_STRING_RE.test(value)) fail('journal/sensitive_value', `probe record field ${key} contains sensitive material`);
    if (key !== 'diagnostic' && value.length > 512) fail('journal/field_too_long', `probe record field ${key} is too long`);
  }
};

export function createJournal(input = {}) {
  if (!isPlainObject(input)) fail('journal/invalid', 'createJournal input must be an object');
  if (!isNonEmptyString(input.incidentId)) fail('journal/incident_required', 'incidentId is required');
  const nowMs = parseIsoMs(input.now);
  if (!Number.isFinite(nowMs)) fail('journal/now_required', 'createJournal needs an injected now');
  const policy = normalizePolicy(input.policy || {});
  const targetIn = isPlainObject(input.target) ? input.target : {};
  if (!isNonEmptyString(targetIn.alias)) fail('journal/target_required', 'target.alias is required');
  const registered = isPlainObject(targetIn.registered) ? {
    hostname: targetIn.registered.hostname ?? null,
    architecture: targetIn.registered.architecture ?? null,
    modelIdentifier: targetIn.registered.modelIdentifier ?? null,
    platform: targetIn.registered.platform ?? null,
  } : null;
  const window = isPlainObject(input.window) ? {
    startAt: toIso(parseIsoMs(input.window.startAt ?? input.window.start)),
    endAt: toIso(parseIsoMs(input.window.endAt ?? input.window.end)),
  } : null;
  const state = createConnectivityState({ now: nowMs, policy });
  return {
    schema: DEVICE_JOURNAL_SCHEMA,
    version: DEVICE_CONNECTIVITY_VERSION,
    incidentId: input.incidentId.trim(),
    createdAt: toIso(nowMs),
    updatedAt: toIso(nowMs),
    target: {
      alias: targetIn.alias.trim(),
      resolvedIp: isNonEmptyString(targetIn.resolvedIp) ? targetIn.resolvedIp.trim() : null,
      port: Number.isInteger(targetIn.port) ? targetIn.port : null,
      registered,
      mdns: isPlainObject(targetIn.mdns) ? targetIn.mdns : null,
    },
    window,
    policy,
    state,
    entries: [],
    transitions: [],
    lifecycle: null,
    checkpoint: { seq: 0, nextSeq: 1, savedAt: toIso(nowMs), state },
  };
}

const normalizeProbeRecord = (record) => {
  if (!isPlainObject(record)) fail('journal/record_required', 'probe record must be an object');
  const candidate = {
    ...record,
    diagnostic: record.diagnostic === null || record.diagnostic === undefined ? null : sanitizeDiagnostic(record.diagnostic),
  };
  assertSafeRecord(candidate);
  if (!Number.isInteger(record.seq) || record.seq < 1) fail('journal/invalid_seq', 'record.seq must be a positive integer');
  if (!isNonEmptyString(record.probeId)) fail('journal/probe_id_required', 'record.probeId is required');
  const atMs = parseIsoMs(record.at);
  if (!Number.isFinite(atMs)) fail('journal/invalid_at', 'record.at must be an ISO timestamp');
  if (!isNonEmptyString(record.targetAlias)) fail('journal/target_alias_required', 'record.targetAlias is required');
  if (!ERROR_CLASSES.includes(record.errorClass)) fail('journal/invalid_error_class', `unknown errorClass: ${record.errorClass}`);
  if (!isFiniteNumber(record.durationMs) || record.durationMs < 0) fail('journal/invalid_duration', 'record.durationMs must be a non-negative number');
  if (!Number.isInteger(record.attempt) || record.attempt < 1) fail('journal/invalid_attempt', 'record.attempt must be a positive integer');
  if (!Number.isInteger(record.retryAttempt) || record.retryAttempt < 0) fail('journal/invalid_retry_attempt', 'record.retryAttempt must be a non-negative integer');
  if (!CONNECTION_STATES.includes(record.stateBefore)) fail('journal/invalid_state_before', 'record.stateBefore is invalid');
  if (!CONNECTION_STATES.includes(record.stateAfter)) fail('journal/invalid_state_after', 'record.stateAfter is invalid');
  if (record.rc !== null && record.rc !== undefined && !Number.isInteger(record.rc)) fail('journal/invalid_rc', 'record.rc must be an integer or null');
  if (record.identityMatch !== null && record.identityMatch !== undefined && typeof record.identityMatch !== 'boolean') fail('journal/invalid_identity_match', 'record.identityMatch must be boolean or null');
  const normalized = {
    ...candidate,
    at: toIso(atMs),
    rc: Number.isInteger(record.rc) ? record.rc : null,
    identityMatch: typeof record.identityMatch === 'boolean' ? record.identityMatch : null,
    timedOut: record.timedOut === true,
    diagnostic: candidate.diagnostic,
  };
  if (normalized.diagnostic !== null && SENSITIVE_STRING_RE.test(normalized.diagnostic)) {
    fail('journal/sensitive_value', 'diagnostic still contains sensitive material');
  }
  return normalized;
};

/**
 * Append a probe record. Idempotent by probeId: re-appending identical
 * content is a no-op; reusing a probeId for different content is a conflict.
 * The optional `state` snapshot updates the resumable machine state.
 */
export function appendProbeRecord(journal, record, options = {}) {
  if (!isPlainObject(journal) || journal.schema !== DEVICE_JOURNAL_SCHEMA) fail('journal/invalid', 'invalid journal');
  const normalized = normalizeProbeRecord(record);
  if (!Array.isArray(journal.entries)) fail('journal/invalid', 'journal.entries is not an array');
  const existing = journal.entries.find((entry) => entry && entry.probeId === normalized.probeId);
  if (existing) {
    if (stableStringify(existing) === stableStringify(normalized)) {
      return { journal, appended: false, duplicate: true };
    }
    fail('journal/idempotency_conflict', `probeId ${normalized.probeId} already exists with different content`);
  }
  const expectedSeq = journal.entries.length + 1;
  if (normalized.seq !== expectedSeq) fail('journal/non_contiguous_seq', `expected seq ${expectedSeq}, got ${normalized.seq}`);
  if (options.state) {
    if (!isPlainObject(options.state) || options.state.schema !== CONNECTIVITY_STATE_SCHEMA) fail('journal/invalid_state', 'options.state must be a connectivity state');
  }
  const nextEntries = [...journal.entries, normalized];
  const transitions = Array.isArray(journal.transitions) ? [...journal.transitions] : [];
  if (normalized.stateBefore !== normalized.stateAfter) {
    transitions.push({
      seq: normalized.seq,
      at: normalized.at,
      from: normalized.stateBefore,
      to: normalized.stateAfter,
      reason: normalized.reason || null,
    });
  }
  const nextState = options.state || journal.state;
  const next = {
    ...journal,
    updatedAt: normalized.at,
    state: nextState,
    entries: nextEntries,
    transitions,
  };
  // A record advances the checkpoint cursor but leaves savedAt to checkpointJournal.
  next.checkpoint = {
    seq: nextEntries.length,
    nextSeq: nextEntries.length + 1,
    savedAt: journal.checkpoint?.savedAt ?? normalized.at,
    state: nextState,
  };
  return { journal: next, appended: true, duplicate: false };
}

/** Snapshot the machine state at the current cursor; idempotent. */
export function checkpointJournal(journal, options = {}) {
  if (!isPlainObject(journal) || journal.schema !== DEVICE_JOURNAL_SCHEMA) fail('journal/invalid', 'invalid journal');
  const savedMs = parseIsoMs(options.savedAt);
  if (!Number.isFinite(savedMs)) fail('journal/saved_at_required', 'checkpointJournal needs an injected savedAt');
  const seq = journal.entries.length;
  const nextSeq = seq + 1;
  const state = options.state || journal.state;
  const savedAt = toIso(savedMs);
  const cp = journal.checkpoint;
  if (cp && cp.seq === seq && cp.nextSeq === nextSeq && cp.savedAt === savedAt && stableStringify(cp.state) === stableStringify(state)) {
    return journal;
  }
  if (cp && seq < cp.seq) fail('journal/checkpoint_stale', 'journal is older than its checkpoint');
  return { ...journal, checkpoint: { seq, nextSeq, savedAt, state } };
}

/**
 * Validate a journal loaded from disk and return the resume cursor. Callers
 * must treat any thrown DeviceConnectivityError as fail-closed (do not probe).
 */
export function resumeJournal(journal) {
  if (!isPlainObject(journal) || journal.schema !== DEVICE_JOURNAL_SCHEMA) fail('journal/invalid', 'journal schema mismatch');
  if (journal.version !== DEVICE_CONNECTIVITY_VERSION) fail('journal/version_mismatch', 'journal version mismatch');
  if (!Array.isArray(journal.entries)) fail('journal/invalid', 'journal.entries missing');
  if (!isPlainObject(journal.state) || journal.state.schema !== CONNECTIVITY_STATE_SCHEMA) fail('journal/invalid_state', 'journal.state missing');
  for (let i = 0; i < journal.entries.length; i += 1) {
    const entry = journal.entries[i];
    if (!isPlainObject(entry) || entry.seq !== i + 1) fail('journal/non_contiguous_seq', `entry ${i} has seq ${entry?.seq}`);
    assertSafeRecord(entry);
  }
  const cp = journal.checkpoint;
  if (!isPlainObject(cp) || cp.seq !== journal.entries.length) fail('journal/checkpoint_mismatch', 'checkpoint cursor does not match entries');
  if (!journal.state.halted && journal.state.lastProbeId && journal.entries.length > 0
    && journal.entries[journal.entries.length - 1].probeId !== journal.state.lastProbeId) {
    fail('journal/state_mismatch', 'journal state lastProbeId does not match the last entry');
  }
  return {
    ok: true,
    incidentId: journal.incidentId,
    state: journal.state,
    checkpoint: cp,
    entries: journal.entries.length,
    nextSeq: journal.entries.length + 1,
  };
}

/** Pure, JSON-serialisable summary used by reports and the CLI. */
export function summarizeJournal(journal) {
  const entries = Array.isArray(journal?.entries) ? journal.entries : [];
  const errorClasses = {};
  const statesObserved = {};
  for (const state of CONNECTION_STATES) statesObserved[state] = 0;
  for (const entry of entries) {
    errorClasses[entry.errorClass] = (errorClasses[entry.errorClass] || 0) + 1;
    if (hasOwn(statesObserved, entry.stateAfter)) statesObserved[entry.stateAfter] += 1;
  }
  const durations = entries.map((entry) => entry.durationMs).filter(isFiniteNumber);
  const successes = entries.filter((entry) => entry.errorClass === 'ok' && entry.identityMatch === true).length;
  return {
    schema: DEVICE_JOURNAL_SUMMARY_SCHEMA,
    incidentId: journal?.incidentId ?? null,
    probes: entries.length,
    successes,
    failures: entries.length - successes,
    errorClasses,
    statesObserved,
    transitions: Array.isArray(journal?.transitions) ? journal.transitions : [],
    firstProbeAt: entries.length ? entries[0].at : null,
    lastProbeAt: entries.length ? entries[entries.length - 1].at : null,
    sessionWindow: { startedAt: journal?.createdAt ?? null, endedAt: journal?.updatedAt ?? null },
    incidentWindow: journal?.window ?? null,
    totalDurationMs: durations.reduce((sum, value) => sum + value, 0),
    maxDurationMs: durations.length ? Math.max(...durations) : null,
    avgDurationMs: durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null,
    maxAttempt: entries.reduce((max, entry) => Math.max(max, entry.attempt || 0), 0),
    identityMatchCount: entries.filter((entry) => entry.identityMatch === true).length,
    identityMismatchCount: entries.filter((entry) => entry.identityMatch === false).length,
    timedOutCount: entries.filter((entry) => entry.timedOut === true).length,
    finalState: journal?.state?.state ?? 'unverified',
    halted: journal?.state?.halted === true,
    haltReason: journal?.state?.haltReason ?? null,
    lifecycleClassification: journal?.lifecycle?.classification?.classification ?? null,
  };
}
