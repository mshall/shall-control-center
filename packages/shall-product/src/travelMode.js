// V6.2 Travel Mode — pure, isolated readiness engine.
//
// Travel Mode tells the owner whether the desktop host is ready to keep working
// unattended while travelling: power, battery, expected sleep/lid behaviour,
// network, secure URL, current device enrolment, host runtime, worker health,
// queue durability, disk space, recovery settings, last backup, provider
// availability and the last external-network test.
//
// This module is deliberately pure:
//   - no I/O, no network probes, no OS settings changes, no timers, no imports;
//   - it only evaluates a caller-supplied snapshot of observed facts and returns
//     plain JSON-serialisable data;
//   - "Ready" requires current, passing evidence for every check. Anything
//     missing, stale, malformed or loopback-only is "Untested", never "Ready".
//
// The desktop host remains the single execution authority. Nothing here
// executes work; the plan only describes what the host may do after an
// explicit owner opt-in, and every effect is time-limited and reversible.

export const TRAVEL_MODE_REPORT_FORMAT = 'shall-travel-mode-report';
export const TRAVEL_MODE_REPORT_VERSION = 1;
export const TRAVEL_MODE_PLAN_FORMAT = 'shall-travel-mode-plan';
export const TRAVEL_MODE_PLAN_VERSION = 1;

export const TRAVEL_CHECK_STATUS = Object.freeze({
  READY: 'Ready',
  NEEDS_ATTENTION: 'Needs attention',
  UNTESTED: 'Untested',
});

const READY = TRAVEL_CHECK_STATUS.READY;
const NEEDS_ATTENTION = TRAVEL_CHECK_STATUS.NEEDS_ATTENTION;
const UNTESTED = TRAVEL_CHECK_STATUS.UNTESTED;
const STATUS_VALUES = new Set(Object.values(TRAVEL_CHECK_STATUS));

export const TRAVEL_MODE_CHECKS = Object.freeze([
  Object.freeze({ key: 'power', title: 'Power' }),
  Object.freeze({ key: 'battery', title: 'Battery' }),
  Object.freeze({ key: 'expectedSleepLidBehavior', title: 'Expected sleep and lid behavior' }),
  Object.freeze({ key: 'network', title: 'Network' }),
  Object.freeze({ key: 'secureUrl', title: 'Secure URL' }),
  Object.freeze({ key: 'currentDeviceEnrollment', title: 'Current device enrollment' }),
  Object.freeze({ key: 'hostRuntime', title: 'Host runtime' }),
  Object.freeze({ key: 'workerHealth', title: 'Worker health' }),
  Object.freeze({ key: 'queueDurability', title: 'Queue durability' }),
  Object.freeze({ key: 'diskSpace', title: 'Disk space' }),
  Object.freeze({ key: 'recoverySettings', title: 'Recovery settings' }),
  Object.freeze({ key: 'lastBackup', title: 'Last backup' }),
  Object.freeze({ key: 'providerAvailability', title: 'Provider availability' }),
  Object.freeze({ key: 'lastExternalNetworkTest', title: 'Last external-network test' }),
]);

export const TRAVEL_MODE_CHECK_KEYS = Object.freeze(TRAVEL_MODE_CHECKS.map((check) => check.key));

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const TRAVEL_MODE_LIMITS = Object.freeze({
  minKeepAwakeMinutes: 1,
  defaultKeepAwakeMinutes: 60,
  maxKeepAwakeMinutes: 240,
  futureSkewMs: 2 * MINUTE,
});

// Defaults. Every threshold can be overridden per evaluation with
// options.thresholds (unknown keys are rejected so typos cannot pass silently).
export const TRAVEL_MODE_THRESHOLDS = Object.freeze({
  minBatteryPercentOnAc: 30,
  minFreeDiskBytes: 5 * 1024 ** 3,
  futureSkewMs: TRAVEL_MODE_LIMITS.futureSkewMs,
  maxAgeMs: Object.freeze({
    power: 5 * MINUTE,
    battery: 5 * MINUTE,
    expectedSleepLidBehavior: 15 * MINUTE,
    network: 2 * MINUTE,
    secureUrl: 60 * MINUTE,
    currentDeviceEnrollment: 24 * HOUR,
    hostRuntime: 2 * MINUTE,
    workerHealth: 5 * MINUTE,
    queueDurability: 5 * MINUTE,
    diskSpace: 10 * MINUTE,
    recoverySettings: 24 * HOUR,
    lastBackup: 7 * DAY,
    providerAvailability: 15 * MINUTE,
    lastExternalNetworkTest: 24 * HOUR,
  }),
});

export const TRAVEL_MODE_LIMITATIONS = Object.freeze([
  Object.freeze({
    key: 'locked-screen',
    title: 'Locked screen',
    detail: 'Keep-awake prevents idle sleep; it does not unlock the screen or bypass a screen lock. Some OS policies still sleep a locked host, so lock the screen and test before relying on it.',
  }),
  Object.freeze({
    key: 'closed-lid',
    title: 'Closed lid',
    detail: 'Most laptops sleep when the lid closes even while keep-awake is active. Keep the lid open unless this host is explicitly configured and tested to stay awake with the lid closed.',
  }),
  Object.freeze({
    key: 'restart',
    title: 'Restart or shutdown',
    detail: 'A restart or shutdown ends the keep-awake assertion and any running work. Crash recovery can re-apply a saved Travel Mode plan only after the app starts again with the user logged in; enable launch at login for that case.',
  }),
  Object.freeze({
    key: 'ac-power-loss',
    title: 'AC power loss',
    detail: 'Keep-awake is enabled only while on AC. If AC is lost, the assertion is released, prior sleep behaviour is restored, and the host may sleep on its normal timer.',
  }),
  Object.freeze({
    key: 'sleep-and-offline',
    title: 'Sleep and offline time',
    detail: 'While the host is asleep or offline, accepted prompts wait in the durable queue. They do not execute, and remote status may be stale until the host is reachable again.',
  }),
  Object.freeze({
    key: 'remote-execution',
    title: 'Remote execution',
    detail: 'The desktop host remains the single execution authority. Remote controllers (for example a phone) can request work but never execute it.',
  }),
  Object.freeze({
    key: 'os-can-still-stop-the-host',
    title: 'The OS can still stop the host',
    detail: 'Time-limited keep-awake is a request to the OS, not a guarantee: thermal protection, manual sleep, low battery, policy or a forced restart can still stop the host. Recovery restores the plan when the host is running again.',
  }),
]);

const LIMITATIONS_SUMMARY = 'Locked screen, closed lid and restarts can still stop unattended work. Keep the lid open, keep the host on AC, and re-check after any restart.';

const AUTHORITY = Object.freeze({
  execution: 'desktop-host',
  note: 'The desktop host remains the single execution authority. Remote controllers and this plan only request work; they never execute it.',
});

const POLICY = Object.freeze({
  desktopHostIsExecutionAuthority: true,
  localhostTestsNeverProveExternalConnectivity: true,
  readyRequiresAllChecks: true,
  failClosed: true,
  note: 'Ready requires current, passing evidence for all 14 checks. Loopback or localhost-only tests never prove external connectivity. The desktop host remains the single execution authority; remote controllers only request work.',
});

export class TravelModeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TravelModeError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new TravelModeError(code, message); };

// --- small pure helpers ------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const boolOrNull = (value) => (typeof value === 'boolean' ? value : null);
const numOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const strOrNull = (value) => (typeof value === 'string' ? value : null);

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    return Date.parse(trimmed);
  }
  return NaN;
}

const iso = (ms) => new Date(ms).toISOString();

function isoOrNull(value) {
  if (value == null) return null;
  const ms = toMs(value);
  return Number.isFinite(ms) ? iso(ms) : null;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown time';
  if (ms < MINUTE) return `${Math.max(1, Math.round(ms / 1000))} seconds`;
  if (ms < HOUR) return `${Math.round(ms / MINUTE)} minutes`;
  if (ms < 2 * DAY) return `${Math.round(ms / HOUR)} hours`;
  return `${Math.round(ms / DAY)} days`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown size';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${Math.round(bytes)} bytes`;
}

function isLocalOnlyHostname(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost'
    || host.endsWith('.localhost')
    || host === '::1'
    || host === '0.0.0.0'
    || /^127\./.test(host);
}

function looksLoopbackTarget(target) {
  if (typeof target !== 'string' || !target.trim()) return false;
  const raw = target.trim();
  try {
    return isLocalOnlyHostname(new URL(raw).hostname);
  } catch {
    return isLocalOnlyHostname(raw);
  }
}

function problem(status, code, summary, remediation, observedAt = null, evidence = {}) {
  if (!STATUS_VALUES.has(status)) throw new Error(`internal: unknown Travel Mode status ${status}`);
  if (status !== READY && (typeof remediation !== 'string' || !remediation.trim())) {
    throw new Error(`internal: Travel Mode check ${code} needs remediation text`);
  }
  return { status, code, summary, remediation: status === READY ? null : remediation, observedAt, evidence };
}

/**
 * Resolve the observation time for a check. A section may carry its own
 * observedAt/checkedAt; otherwise the snapshot's capturedAt is used; otherwise
 * the snapshot is treated as observed now. Older-than-threshold, malformed and
 * future timestamps all fail closed as Untested.
 */
function observe(ctx, section, fields, maxAgeMs) {
  let raw;
  let has = false;
  for (const field of fields) {
    if (section[field] !== undefined && section[field] !== null) { raw = section[field]; has = true; break; }
  }
  if (!has && ctx.snapshot.capturedAt !== undefined && ctx.snapshot.capturedAt !== null) {
    raw = ctx.snapshot.capturedAt;
    has = true;
  }
  if (!has) return { ok: true, at: ctx.nowMs, iso: ctx.nowIso };

  const ms = toMs(raw);
  if (!Number.isFinite(ms)) {
    return {
      failure: problem(
        UNTESTED, 'invalid-timestamp',
        'The observation time for this check is not a valid timestamp.',
        'Re-collect this check with a valid ISO timestamp and evaluate again.',
        null,
      ),
    };
  }
  const atIso = iso(ms);
  if (ms - ctx.nowMs > ctx.thresholds.futureSkewMs) {
    return {
      failure: problem(
        UNTESTED, 'future-timestamp',
        `The observation for this check is timestamped in the future (${atIso}).`,
        'Check the host clock and re-collect this check; a future timestamp is not trusted evidence.',
        atIso,
      ),
    };
  }
  if (ctx.nowMs - ms > maxAgeMs) {
    return {
      failure: problem(
        UNTESTED, 'stale',
        `The last observation for this check is stale (${atIso}, older than ${formatDuration(maxAgeMs)}).`,
        'Re-check this item now; earlier observations do not count as Ready evidence.',
        atIso,
      ),
    };
  }
  return { ok: true, at: ms, iso: atIso };
}

// --- the 14 checks -----------------------------------------------------------
// Every evaluator takes the caller-supplied section (may be undefined) and the
// evaluation context, and returns { status, code, summary, remediation,
// observedAt, evidence }. Evaluators never throw on missing/malformed facts:
// those become Untested so a partial platform adapter can never produce Ready.

function evalPower(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'No power state was reported.',
      'Report whether the host is on AC power, then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.power);
  if (obs.failure) return obs.failure;
  const evidence = { onAc: boolOrNull(section.onAc), lowPowerMode: boolOrNull(section.lowPowerMode) };
  if (typeof section.onAc !== 'boolean') {
    return problem(UNTESTED, 'missing', 'The power source is unknown.',
      'Report whether the host is on AC power, then re-check.', obs.iso, evidence);
  }
  if (section.onAc !== true) {
    return problem(NEEDS_ATTENTION, 'on-battery', 'The host is running on battery.',
      'Plug the desktop host into AC power. Time-limited keep-awake is enabled only while on AC.', obs.iso, evidence);
  }
  if (section.lowPowerMode === true) {
    return problem(NEEDS_ATTENTION, 'low-power-mode', 'Low Power Mode is on while the host is on AC power.',
      'Turn Low Power Mode off before travel so background workers are not throttled.', obs.iso, evidence);
  }
  return problem(READY, 'ready', 'The host is on AC power.', null, obs.iso, evidence);
}

function evalBattery(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'No battery state was reported.',
      'Report the battery charge (or mark a desktop host as having no battery), then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.battery);
  if (obs.failure) return obs.failure;
  const evidence = {
    present: boolOrNull(section.present),
    percent: numOrNull(section.percent),
    charging: boolOrNull(section.charging),
  };
  if (section.present === false) {
    return problem(READY, 'no-battery', 'No battery is present (desktop host).', null, obs.iso, evidence);
  }
  const percent = section.percent;
  if (typeof percent !== 'number' || !Number.isFinite(percent)) {
    return problem(UNTESTED, 'missing', 'The battery charge level is unknown.',
      'Read the battery level from the host, then re-check.', obs.iso, evidence);
  }
  if (percent < 0 || percent > 100) {
    return problem(UNTESTED, 'invalid', `The reported battery charge (${percent}%) is out of range.`,
      'Re-read the battery level from the host, then re-check.', obs.iso, evidence);
  }
  const min = ctx.thresholds.minBatteryPercentOnAc;
  const rounded = Math.round(percent);
  if (percent < min) {
    return problem(NEEDS_ATTENTION, 'low-battery',
      `Battery is at ${rounded}%, below the ${min}% travel minimum.`,
      `Charge the host to at least ${min}% before travel so a power loss does not interrupt queued work.`,
      obs.iso, evidence);
  }
  return problem(READY, 'ready',
    `Battery is at ${rounded}%${section.charging === true ? ' and charging' : ''}.`,
    null, obs.iso, evidence);
}

function evalExpectedSleepLidBehavior(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Keep-awake and lid state were not reported.',
      'Report keep-awake state, lid state and expected sleep, then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.expectedSleepLidBehavior);
  if (obs.failure) return obs.failure;
  const evidence = {
    keepAwakeActive: boolOrNull(section.keepAwakeActive),
    keepAwakeExpiresAt: isoOrNull(section.keepAwakeExpiresAt),
    lidClosed: boolOrNull(section.lidClosed),
    lidCloseSleeps: boolOrNull(section.lidCloseSleeps),
    expectedSleepAt: isoOrNull(section.expectedSleepAt),
  };
  if (typeof section.keepAwakeActive !== 'boolean') {
    return problem(UNTESTED, 'missing', 'Keep-awake state is unknown.',
      'Confirm the time-limited keep-awake assertion is active, then re-check.', obs.iso, evidence);
  }
  if (section.keepAwakeActive !== true) {
    return problem(NEEDS_ATTENTION, 'keep-awake-inactive', 'Keep-awake is not active on the host.',
      'Enable the time-limited keep-awake plan while the host is on AC, then re-check.', obs.iso, evidence);
  }
  if (section.keepAwakeExpiresAt != null) {
    const exp = toMs(section.keepAwakeExpiresAt);
    if (!Number.isFinite(exp)) {
      return problem(UNTESTED, 'invalid', 'The keep-awake expiry time is not a valid timestamp.',
        'Re-apply the time-limited keep-awake plan and re-check.', obs.iso, evidence);
    }
    if (exp <= ctx.nowMs) {
      return problem(UNTESTED, 'keep-awake-expired',
        `The keep-awake window expired at ${iso(exp)}.`,
        'Enable a new time-limited keep-awake window before relying on the host.', obs.iso, evidence);
    }
  }
  if (section.expectedSleepAt != null) {
    const sleepAt = toMs(section.expectedSleepAt);
    if (!Number.isFinite(sleepAt)) {
      return problem(UNTESTED, 'invalid', 'The expected sleep time is not a valid timestamp.',
        'Re-read the host sleep schedule and re-check.', obs.iso, evidence);
    }
    if (sleepAt > ctx.nowMs) {
      return problem(NEEDS_ATTENTION, 'sleep-scheduled',
        `The host is expected to sleep at ${iso(sleepAt)} even though keep-awake is active.`,
        'Keep-awake covers idle sleep only. Set system sleep to Never while on AC, or extend the keep-awake window, then re-check.',
        obs.iso, evidence);
    }
  }
  if (typeof section.lidClosed !== 'boolean') {
    return problem(UNTESTED, 'missing', 'Lid state is unknown.',
      'Report whether the lid is open, then re-check.', obs.iso, evidence);
  }
  if (section.lidClosed === true) {
    if (section.lidCloseSleeps === false) {
      return problem(READY, 'ready',
        'Keep-awake is active and this host is configured to stay awake with the lid closed.', null, obs.iso, evidence);
    }
    if (section.lidCloseSleeps === true) {
      return problem(NEEDS_ATTENTION, 'lid-would-sleep',
        'The lid is closed and this host sleeps when the lid closes.',
        'Open the lid and keep it open: keep-awake does not override lid-close sleep on most laptops.', obs.iso, evidence);
    }
    return problem(UNTESTED, 'lid-behavior-unknown',
      'The lid is closed and lid-close sleep behavior is unknown.',
      'Open the lid, or confirm this host stays awake with the lid closed, then re-check.', obs.iso, evidence);
  }
  return problem(READY, 'ready', 'Keep-awake is active and the lid is open.', null, obs.iso, evidence);
}

function evalNetwork(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Network state was not reported.',
      'Report the host network connection, interface and reachability, then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.network);
  if (obs.failure) return obs.failure;
  const evidence = {
    connected: boolOrNull(section.connected),
    interface: strOrNull(section.interface),
    externallyReachable: boolOrNull(section.externallyReachable),
  };
  if (typeof section.connected !== 'boolean') {
    return problem(UNTESTED, 'missing', 'The network connection state is unknown.',
      'Report whether the host is connected to a network, then re-check.', obs.iso, evidence);
  }
  if (section.connected !== true) {
    return problem(NEEDS_ATTENTION, 'disconnected', 'The host reports no network connection.',
      'Reconnect the host to Wi-Fi or ethernet (or the configured private tunnel), then re-check.', obs.iso, evidence);
  }
  if (section.interface === 'loopback') {
    return problem(UNTESTED, 'loopback-only', 'The host network is loopback-only.',
      'Loopback networking cannot be reached from a phone or another network. Use the private HTTPS tunnel/overlay address and run an external connectivity test.',
      obs.iso, evidence);
  }
  if (section.externallyReachable === false) {
    return problem(NEEDS_ATTENTION, 'external-probe-failed', 'The external reachability probe failed.',
      'Check the private tunnel or overlay and the secure URL, then re-run the external connectivity test.',
      obs.iso, evidence);
  }
  const via = typeof section.interface === 'string' && section.interface ? ` via ${section.interface}` : '';
  return problem(READY, 'ready', `The host is connected${via}.`, null, obs.iso, evidence);
}

function evalSecureUrl(section, ctx) {
  if (!isRecord(section) || typeof section.url !== 'string' || !section.url.trim()) {
    return problem(UNTESTED, 'missing', 'No secure URL was reported.',
      'Configure an HTTPS URL for the host private relay or tunnel, then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.secureUrl);
  if (obs.failure) return obs.failure;
  const url = section.url.trim();
  let parsed = null;
  try { parsed = new URL(url); } catch { parsed = null; }
  const evidence = {
    origin: parsed ? parsed.origin : null,
    certificateValid: boolOrNull(section.certificateValid),
  };
  if (!parsed) {
    return problem(NEEDS_ATTENTION, 'invalid-url', 'The configured controller URL is not a valid URL.',
      'Set a complete HTTPS URL (for example https://host.tailnet-name.ts.net), then re-check.', obs.iso, evidence);
  }
  if (parsed.protocol !== 'https:') {
    return problem(NEEDS_ATTENTION, 'insecure-url',
      `The configured URL uses ${parsed.protocol} instead of HTTPS.`,
      'Use the HTTPS URL from the private tunnel or relay so controller traffic is encrypted, then re-check.',
      obs.iso, evidence);
  }
  if (isLocalOnlyHostname(parsed.hostname)) {
    return problem(NEEDS_ATTENTION, 'loopback-url',
      `The configured URL points to a local-only address (${parsed.hostname}) and works only on this computer.`,
      'Replace it with the private HTTPS tunnel or overlay address that the phone can reach, then re-check.',
      obs.iso, evidence);
  }
  if (section.certificateValid === false) {
    return problem(NEEDS_ATTENTION, 'certificate-invalid', 'The TLS certificate for the secure URL is not valid.',
      'Renew or trust the certificate (for example the private tunnel certificate), then re-check.', obs.iso, evidence);
  }
  return problem(READY, 'ready', `The controller URL is HTTPS at ${parsed.host}.`, null, obs.iso, evidence);
}

function evalCurrentDeviceEnrollment(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Current device enrollment was not reported.',
      'Report this device enrollment with the desktop host, then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.currentDeviceEnrollment);
  if (obs.failure) return obs.failure;
  const evidence = {
    deviceId: strOrNull(section.deviceId),
    enrolled: boolOrNull(section.enrolled),
    revoked: boolOrNull(section.revoked),
  };
  if (typeof section.deviceId !== 'string' || !section.deviceId.trim()) {
    return problem(UNTESTED, 'missing', 'No current device identity was reported.',
      'Pair this device with the desktop host (Settings → Devices → Pair), then re-check.', obs.iso, evidence);
  }
  const deviceId = section.deviceId.trim();
  if (section.revoked === true) {
    return problem(NEEDS_ATTENTION, 'revoked', `Device ${deviceId} has been revoked and cannot control the host.`,
      'Generate a new one-time pairing code on the desktop host and enroll this device again.', obs.iso, evidence);
  }
  if (section.enrolled !== true) {
    return problem(NEEDS_ATTENTION, 'not-enrolled', `Device ${deviceId} is not enrolled with the desktop host.`,
      'Generate a one-time pairing code on the desktop host and enroll this device. Enrolled devices only request work; the desktop host executes it.',
      obs.iso, evidence);
  }
  return problem(READY, 'ready', `Device ${deviceId} is enrolled with the desktop host.`, null, obs.iso, evidence);
}

function evalHostRuntime(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Host runtime state was not reported.',
      'Report whether the desktop host runtime is running, then re-check.');
  }
  const obs = observe(ctx, section, ['lastHeartbeatAt', 'observedAt'], ctx.thresholds.maxAgeMs.hostRuntime);
  if (obs.failure) return obs.failure;
  const evidence = {
    running: boolOrNull(section.running),
    hostId: strOrNull(section.hostId),
    authority: strOrNull(section.authority),
    lastHeartbeatAt: isoOrNull(section.lastHeartbeatAt),
  };
  if (section.running === false) {
    return problem(NEEDS_ATTENTION, 'host-not-running', 'The desktop host runtime is not running.',
      'Start the desktop host runtime on the computer that does the work; the phone cannot execute in its place.',
      obs.iso, evidence);
  }
  if (section.running !== true) {
    return problem(UNTESTED, 'missing', 'Host runtime state is unknown.',
      'Confirm the desktop host runtime is running, then re-check.', obs.iso, evidence);
  }
  if (section.authority != null && section.authority !== 'desktop-host') {
    return problem(NEEDS_ATTENTION, 'invalid-authority',
      `Execution authority is reported as "${section.authority}" instead of the desktop host.`,
      'The desktop host must remain the single execution authority; remote devices only request work. Remove the competing executor and re-check.',
      obs.iso, evidence);
  }
  if (section.lastHeartbeatAt != null) {
    return problem(READY, 'ready', 'The desktop host runtime is running and its last heartbeat is current.', null, obs.iso, evidence);
  }
  return problem(READY, 'ready', 'The desktop host runtime is running.', null, obs.iso, evidence);
}

function evalWorkerHealth(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Worker health was not reported.',
      'Report host worker health from the scheduler, then re-check.');
  }
  const obs = observe(ctx, section, ['checkedAt', 'observedAt'], ctx.thresholds.maxAgeMs.workerHealth);
  if (obs.failure) return obs.failure;
  const total = section.total;
  const healthy = section.healthy;
  const evidence = { total: numOrNull(total), healthy: numOrNull(healthy) };
  if (!Number.isInteger(total) || !Number.isInteger(healthy) || total < 0 || healthy < 0 || healthy > total) {
    return problem(UNTESTED, 'invalid', 'Worker health counts are missing or inconsistent.',
      'Re-collect worker health from the host scheduler, then re-check.', obs.iso, evidence);
  }
  if (total === 0) {
    return problem(NEEDS_ATTENTION, 'no-workers', 'No workers are registered on the desktop host.',
      'Start at least one host worker (or enroll a compute worker) before travel, then re-check.', obs.iso, evidence);
  }
  if (healthy === 0) {
    return problem(NEEDS_ATTENTION, 'workers-unavailable', `0 of ${total} host workers are healthy.`,
      'Restart the host workers, check their logs, then re-check worker health.', obs.iso, evidence);
  }
  if (healthy < total) {
    return problem(NEEDS_ATTENTION, 'workers-degraded', `${healthy} of ${total} host workers are healthy.`,
      'Restart the unhealthy workers and confirm their heartbeats before travel.', obs.iso, evidence);
  }
  return problem(READY, 'ready', `All ${total} host workers are healthy.`, null, obs.iso, evidence);
}

function evalQueueDurability(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Queue durability was not reported.',
      'Report whether the prompt queue persists to durable storage and accepts writes, then re-check.');
  }
  const obs = observe(ctx, section, ['checkedAt', 'observedAt'], ctx.thresholds.maxAgeMs.queueDurability);
  if (obs.failure) return obs.failure;
  const evidence = {
    durable: boolOrNull(section.durable),
    writable: boolOrNull(section.writable),
    pending: numOrNull(section.pending),
  };
  if (section.durable === false) {
    return problem(NEEDS_ATTENTION, 'not-durable', 'The prompt queue is not backed by durable storage.',
      'Enable the durable prompt queue store so accepted prompts survive sleep and restart; do not travel with an in-memory queue.',
      obs.iso, evidence);
  }
  if (section.writable === false) {
    return problem(NEEDS_ATTENTION, 'read-only', 'The durable prompt queue store is not writable.',
      'Free disk space or fix permissions on the queue store, then re-check.', obs.iso, evidence);
  }
  if (section.durable !== true || section.writable !== true) {
    return problem(UNTESTED, 'missing', 'Queue durability was not confirmed.',
      'Confirm the prompt queue persists to disk and accepts writes, then re-check.', obs.iso, evidence);
  }
  const pending = Number.isInteger(section.pending) && section.pending >= 0 ? ` (${section.pending} pending)` : '';
  return problem(READY, 'ready', `The durable prompt queue store is writable${pending}.`, null, obs.iso, evidence);
}

function evalDiskSpace(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Disk space was not reported.',
      'Report the host free disk space, then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.diskSpace);
  if (obs.failure) return obs.failure;
  const freeBytes = section.freeBytes;
  const evidence = {
    freeBytes: numOrNull(freeBytes),
    totalBytes: numOrNull(section.totalBytes),
    minFreeBytes: ctx.thresholds.minFreeDiskBytes,
  };
  if (typeof freeBytes !== 'number' || !Number.isFinite(freeBytes) || freeBytes < 0) {
    return problem(UNTESTED, 'missing', 'Free disk space is unknown.',
      'Read free disk space for the host data volume, then re-check.', obs.iso, evidence);
  }
  const minBytes = ctx.thresholds.minFreeDiskBytes;
  if (freeBytes < minBytes) {
    return problem(NEEDS_ATTENTION, 'low-disk',
      `Only ${formatBytes(freeBytes)} of disk space is free; at least ${formatBytes(minBytes)} is required.`,
      `Free up at least ${formatBytes(minBytes - freeBytes)} and re-check disk space.`, obs.iso, evidence);
  }
  return problem(READY, 'ready', `${formatBytes(freeBytes)} of disk space is free (minimum ${formatBytes(minBytes)}).`,
    null, obs.iso, evidence);
}

function evalRecoverySettings(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Recovery settings were not reported.',
      'Report crash recovery and restore-prior-behavior settings, then re-check.');
  }
  const obs = observe(ctx, section, ['observedAt'], ctx.thresholds.maxAgeMs.recoverySettings);
  if (obs.failure) return obs.failure;
  const evidence = {
    crashRecovery: boolOrNull(section.crashRecovery),
    restorePriorBehavior: boolOrNull(section.restorePriorBehavior),
    launchAtLogin: boolOrNull(section.launchAtLogin),
  };
  if (section.crashRecovery === false) {
    return problem(NEEDS_ATTENTION, 'crash-recovery-off', 'Crash recovery is not enabled.',
      'Turn on crash recovery so the saved Travel Mode plan is restored (and prior settings reverted) after an app or host restart.',
      obs.iso, evidence);
  }
  if (section.restorePriorBehavior === false) {
    return problem(NEEDS_ATTENTION, 'restore-prior-off', 'Restoring prior behavior is not enabled.',
      'Enable Restore prior behavior so keep-awake and any login-item change are reverted when Travel Mode ends, expires or loses AC.',
      obs.iso, evidence);
  }
  if (section.crashRecovery !== true || section.restorePriorBehavior !== true) {
    return problem(UNTESTED, 'missing', 'Recovery settings are not fully confirmed.',
      'Confirm crash recovery and restore-prior-behavior are both on, then re-check.', obs.iso, evidence);
  }
  return problem(READY, 'ready', 'Crash recovery and restore-prior-behavior are enabled.', null, obs.iso, evidence);
}

function evalLastBackup(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'No last backup was reported.',
      'Run a backup of the host database and verify it before travel, then re-check.');
  }
  const completedAt = toMs(section.completedAt);
  if (section.completedAt == null || !Number.isFinite(completedAt)) {
    return problem(UNTESTED, 'missing', 'The last backup has no valid completion time.',
      'Run and verify a backup from the host, then record its completion time and re-check.');
  }
  const atIso = iso(completedAt);
  const evidence = {
    completedAt: atIso,
    verified: boolOrNull(section.verified),
    offDevice: boolOrNull(section.offDevice),
  };
  if (completedAt - ctx.nowMs > ctx.thresholds.futureSkewMs) {
    return problem(UNTESTED, 'future-timestamp', `The last backup is timestamped in the future (${atIso}).`,
      'Check the host clock and re-record the backup result.', atIso, evidence);
  }
  if (section.expiresAt != null) {
    const exp = toMs(section.expiresAt);
    if (!Number.isFinite(exp)) {
      return problem(UNTESTED, 'invalid', 'The last backup expiresAt value is not a valid timestamp.',
        'Re-record the backup expiry and re-check.', atIso, evidence);
    }
    if (exp <= ctx.nowMs) {
      return problem(UNTESTED, 'expired', `The last backup result expired at ${iso(exp)}.`,
        'Take a fresh backup, verify it, and confirm it is stored off-device before travel.', atIso, evidence);
    }
  }
  const maxAge = ctx.thresholds.maxAgeMs.lastBackup;
  if (ctx.nowMs - completedAt > maxAge) {
    return problem(UNTESTED, 'stale',
      `The last backup completed at ${atIso}, older than ${formatDuration(maxAge)}.`,
      'Take a fresh backup and verify it before travel.', atIso, evidence);
  }
  if (section.verified === false) {
    return problem(NEEDS_ATTENTION, 'verification-failed', 'The last backup did not pass verification.',
      'Re-run the backup and verify it (or test a restore) before travel.', atIso, evidence);
  }
  if (section.verified !== true) {
    return problem(UNTESTED, 'unverified', 'The last backup has not been verified.',
      'Run a verify or restore check of the last backup and record the result, then re-check.', atIso, evidence);
  }
  if (section.offDevice === false) {
    return problem(NEEDS_ATTENTION, 'on-device-only', 'The only backup is stored on this host.',
      'Copy the verified backup to a separate device or encrypted storage before travel.', atIso, evidence);
  }
  if (section.offDevice !== true) {
    return problem(UNTESTED, 'off-device-unknown', 'It is unknown whether a backup copy exists off this device.',
      'Confirm a verified copy is stored off the host, then re-check.', atIso, evidence);
  }
  return problem(READY, 'ready', `Last backup completed at ${atIso}, verified and stored off-device.`,
    null, atIso, evidence);
}

function evalProviderAvailability(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'Provider availability was not reported.',
      'Report which execution providers are configured and currently available, then re-check.');
  }
  const obs = observe(ctx, section, ['checkedAt', 'observedAt'], ctx.thresholds.maxAgeMs.providerAvailability);
  if (obs.failure) return obs.failure;
  if (!Array.isArray(section.providers)) {
    return problem(UNTESTED, 'missing', 'Provider availability was not reported as a provider list.',
      'Re-collect provider availability as { id, available } entries, then re-check.', obs.iso, { providers: null });
  }
  if (section.providers.length === 0) {
    return problem(NEEDS_ATTENTION, 'no-providers', 'No execution providers are configured.',
      'Configure at least one provider (a local model is fine) so queued work can run unattended, then re-check.',
      obs.iso, { providers: [] });
  }
  const normalized = [];
  for (const provider of section.providers) {
    if (!isRecord(provider) || typeof provider.id !== 'string' || !provider.id.trim() || typeof provider.available !== 'boolean') {
      return problem(UNTESTED, 'invalid', 'Provider availability entries are malformed.',
        'Re-collect provider availability as { id, available } entries, then re-check.', obs.iso, { providers: null });
    }
    normalized.push({ id: provider.id.trim(), available: provider.available });
  }
  const evidence = { checkedAt: obs.iso, providers: normalized };
  const available = normalized.filter((provider) => provider.available === true);
  if (available.length === 0) {
    return problem(NEEDS_ATTENTION, 'providers-unavailable',
      `None of the ${normalized.length} configured providers is available.`,
      'Check provider credentials, quota and connectivity, or start a local model, then re-check.', obs.iso, evidence);
  }
  return problem(READY, 'ready',
    `${available.length} of ${normalized.length} providers available (${available.map((provider) => provider.id).join(', ')}).`,
    null, obs.iso, evidence);
}

function evalLastExternalNetworkTest(section, ctx) {
  if (!isRecord(section)) {
    return problem(UNTESTED, 'missing', 'No external connectivity test has been recorded.',
      'From the device that will control the host (for example the phone on cellular), open the secure HTTPS URL and confirm it reaches the host. A localhost-only test cannot prove this.');
  }
  if (section.testedAt == null) {
    return problem(UNTESTED, 'missing', 'The last external connectivity test has no recorded time.',
      'Re-run the external connectivity test and record its time, result, scope and target, then re-check.');
  }
  const testedAt = toMs(section.testedAt);
  if (!Number.isFinite(testedAt)) {
    return problem(UNTESTED, 'invalid', 'The last external connectivity test timestamp is not a valid time.',
      'Re-run the external connectivity test and record a valid ISO timestamp, then re-check.');
  }
  const testedIso = iso(testedAt);
  const target = strOrNull(section.target);
  const evidence = {
    testedAt: testedIso,
    result: strOrNull(section.result),
    scope: strOrNull(section.scope),
    target: target === null ? null : target.trim(),
    expiresAt: isoOrNull(section.expiresAt),
  };
  if (testedAt - ctx.nowMs > ctx.thresholds.futureSkewMs) {
    return problem(UNTESTED, 'future-timestamp',
      `The last external connectivity test is timestamped in the future (${testedIso}).`,
      'Check the host clock and re-run the external connectivity test.', testedIso, evidence);
  }
  if (section.scope !== 'external') {
    const scope = typeof section.scope === 'string' && section.scope ? section.scope : 'unknown';
    return problem(UNTESTED, 'not-external',
      `The recorded test scope is "${scope}", not external; it cannot prove the host is reachable from another network.`,
      'Run the test from outside the host loopback/LAN, for example the phone on cellular, against the secure URL, then record it with scope "external".',
      testedIso, evidence);
  }
  if (looksLoopbackTarget(section.target)) {
    return problem(UNTESTED, 'loopback-target',
      `The recorded test target (${section.target}) is a loopback address, so it cannot prove external connectivity.`,
      'Run the test against the private HTTPS tunnel URL from another device, then record that target.', testedIso, evidence);
  }
  if (section.result === 'failed') {
    return problem(NEEDS_ATTENTION, 'failed',
      `The last external connectivity test failed (${testedIso}).`,
      'Check the private tunnel or relay, the secure URL and the host runtime, then re-run the external test from the phone.',
      testedIso, evidence);
  }
  if (section.result !== 'passed') {
    return problem(UNTESTED, 'missing-result',
      'The last external connectivity test has no passing result.',
      'Re-run the external connectivity test from another network and record the result.', testedIso, evidence);
  }
  if (section.expiresAt != null) {
    const exp = toMs(section.expiresAt);
    if (!Number.isFinite(exp)) {
      return problem(UNTESTED, 'invalid', 'The external test expiresAt value is not a valid timestamp.',
        'Re-record the test expiry and re-check.', testedIso, evidence);
    }
    if (exp <= ctx.nowMs) {
      return problem(UNTESTED, 'expired', `The external connectivity test expired at ${iso(exp)}.`,
        'Re-run the external connectivity test before relying on remote access; earlier results expire.', testedIso, evidence);
    }
  }
  const maxAge = ctx.thresholds.maxAgeMs.lastExternalNetworkTest;
  if (ctx.nowMs - testedAt > maxAge) {
    return problem(UNTESTED, 'expired',
      `The last external connectivity test (${testedIso}) is older than ${formatDuration(maxAge)}.`,
      'Re-run the external connectivity test now; earlier results expire.', testedIso, evidence);
  }
  return problem(READY, 'ready',
    `External connectivity test passed at ${testedIso}${target ? ` against ${target.trim()}` : ''}.`,
    null, testedIso, evidence);
}

const EVALUATORS = Object.freeze({
  power: evalPower,
  battery: evalBattery,
  expectedSleepLidBehavior: evalExpectedSleepLidBehavior,
  network: evalNetwork,
  secureUrl: evalSecureUrl,
  currentDeviceEnrollment: evalCurrentDeviceEnrollment,
  hostRuntime: evalHostRuntime,
  workerHealth: evalWorkerHealth,
  queueDurability: evalQueueDurability,
  diskSpace: evalDiskSpace,
  recoverySettings: evalRecoverySettings,
  lastBackup: evalLastBackup,
  providerAvailability: evalProviderAvailability,
  lastExternalNetworkTest: evalLastExternalNetworkTest,
});

// --- options -----------------------------------------------------------------

function resolveNow(options) {
  if (options.now === undefined) return Date.now();
  const ms = toMs(options.now);
  if (!Number.isFinite(ms)) fail('travel/invalid-input', 'now must be a Date, epoch milliseconds, or ISO timestamp');
  return ms;
}

const THRESHOLD_KEYS = new Set(['minBatteryPercentOnAc', 'minFreeDiskBytes', 'futureSkewMs', 'maxAgeMs']);

function resolveThresholds(options) {
  const out = {
    minBatteryPercentOnAc: TRAVEL_MODE_THRESHOLDS.minBatteryPercentOnAc,
    minFreeDiskBytes: TRAVEL_MODE_THRESHOLDS.minFreeDiskBytes,
    futureSkewMs: TRAVEL_MODE_THRESHOLDS.futureSkewMs,
    maxAgeMs: { ...TRAVEL_MODE_THRESHOLDS.maxAgeMs },
  };
  if (options.thresholds === undefined) return out;
  const input = options.thresholds;
  if (!isRecord(input)) fail('travel/invalid-thresholds', 'thresholds must be a plain object');
  for (const key of Object.keys(input)) {
    if (!THRESHOLD_KEYS.has(key)) fail('travel/invalid-thresholds', `unknown threshold: ${key}`);
  }
  if (input.minBatteryPercentOnAc !== undefined) {
    const value = input.minBatteryPercentOnAc;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
      fail('travel/invalid-thresholds', 'minBatteryPercentOnAc must be a number between 0 and 100');
    }
    out.minBatteryPercentOnAc = value;
  }
  if (input.minFreeDiskBytes !== undefined) {
    const value = input.minFreeDiskBytes;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      fail('travel/invalid-thresholds', 'minFreeDiskBytes must be a non-negative number');
    }
    out.minFreeDiskBytes = value;
  }
  if (input.futureSkewMs !== undefined) {
    const value = input.futureSkewMs;
    if (!Number.isInteger(value) || value < 0) fail('travel/invalid-thresholds', 'futureSkewMs must be a non-negative integer');
    out.futureSkewMs = value;
  }
  if (input.maxAgeMs !== undefined) {
    const ages = input.maxAgeMs;
    if (!isRecord(ages)) fail('travel/invalid-thresholds', 'maxAgeMs must be a plain object');
    for (const [key, value] of Object.entries(ages)) {
      if (!Object.prototype.hasOwnProperty.call(out.maxAgeMs, key)) {
        fail('travel/invalid-thresholds', `unknown maxAgeMs check: ${key}`);
      }
      if (!Number.isInteger(value) || value <= 0) fail('travel/invalid-thresholds', `maxAgeMs.${key} must be a positive integer`);
      out.maxAgeMs[key] = value;
    }
  }
  return out;
}

function limitationsCopy() {
  return TRAVEL_MODE_LIMITATIONS.map((item) => ({ key: item.key, title: item.title, detail: item.detail }));
}

// --- plan --------------------------------------------------------------------

/**
 * Describe the Travel Mode plan for the host to apply. Pure: this returns a
 * JSON-serialisable description and never enables anything itself.
 *
 * Safe defaults: off unless enabled === true; keep-awake only while on AC and
 * only for a bounded window (default 60 minutes, 1..240); launch at login stays
 * off unless explicitly requested; crash recovery and restore-prior-behavior
 * default on. If AC power is not confirmed, keep-awake is not enabled.
 */
export function createTravelModePlan(input = {}) {
  if (!isRecord(input)) fail('travel/invalid-input', 'plan options must be a plain object');

  const nowMs = input.now === undefined ? Date.now() : toMs(input.now);
  if (!Number.isFinite(nowMs)) fail('travel/invalid-input', 'now must be a Date, epoch milliseconds, or ISO timestamp');
  const nowIso = iso(nowMs);

  const enabled = input.enabled === undefined ? false : input.enabled;
  if (typeof enabled !== 'boolean') fail('travel/invalid-input', 'enabled must be a boolean');
  const launchAtLogin = input.launchAtLogin === undefined ? false : input.launchAtLogin;
  if (typeof launchAtLogin !== 'boolean') fail('travel/invalid-input', 'launchAtLogin must be a boolean');
  const crashRecovery = input.crashRecovery === undefined ? true : input.crashRecovery;
  if (typeof crashRecovery !== 'boolean') fail('travel/invalid-input', 'crashRecovery must be a boolean');
  const restorePriorBehavior = input.restorePriorBehavior === undefined ? true : input.restorePriorBehavior;
  if (typeof restorePriorBehavior !== 'boolean') fail('travel/invalid-input', 'restorePriorBehavior must be a boolean');

  const minutes = input.keepAwakeMinutes === undefined
    ? TRAVEL_MODE_LIMITS.defaultKeepAwakeMinutes
    : input.keepAwakeMinutes;
  if (!Number.isInteger(minutes)
    || minutes < TRAVEL_MODE_LIMITS.minKeepAwakeMinutes
    || minutes > TRAVEL_MODE_LIMITS.maxKeepAwakeMinutes) {
    fail('travel/invalid-input',
      `keepAwakeMinutes must be an integer between ${TRAVEL_MODE_LIMITS.minKeepAwakeMinutes} and ${TRAVEL_MODE_LIMITS.maxKeepAwakeMinutes}`);
  }

  const power = isRecord(input.power) ? input.power : null;
  const onAc = power && typeof power.onAc === 'boolean' ? power.onAc : null;

  let reason = null;
  if (enabled !== true) reason = 'not-requested';
  else if (onAc === false) reason = 'ac-power-required';
  else if (onAc !== true) reason = 'ac-power-unknown';
  const active = reason === null;

  return {
    format: TRAVEL_MODE_PLAN_FORMAT,
    version: TRAVEL_MODE_PLAN_VERSION,
    generatedAt: nowIso,
    requested: enabled,
    active,
    keepAwake: {
      requested: enabled,
      enabled: active,
      onAcOnly: true,
      durationMinutes: minutes,
      maxDurationMinutes: TRAVEL_MODE_LIMITS.maxKeepAwakeMinutes,
      startedAt: active ? nowIso : null,
      expiresAt: active ? iso(nowMs + minutes * MINUTE) : null,
      reason,
      restoreOn: ['manual-stop', 'expiry', 'ac-power-loss', 'error', 'crash-recovery'],
      note: 'Keep-awake is requested only for this window and only while on AC. It is released automatically when the window ends, AC is lost, or Travel Mode stops.',
    },
    launchAtLogin: {
      optional: true,
      enabled: active && launchAtLogin === true,
      requiresExplicitOptIn: true,
      note: 'Launch at login is optional and stays off unless explicitly requested. It is applied only while Travel Mode is active and is reverted when the prior behavior is restored.',
    },
    crashRecovery: {
      enabled: crashRecovery,
      restoreAfterRestart: true,
      note: 'The plan is saved so Travel Mode can be re-applied after the app starts again with the user logged in. A restart ends the keep-awake assertion itself.',
    },
    restorePriorBehavior: {
      enabled: restorePriorBehavior,
      restores: ['keepAwake', 'launchAtLogin'],
      triggeredBy: ['manual-stop', 'expiry', 'ac-power-loss', 'error', 'crash-recovery'],
      note: 'On any of these events the previous sleep/keep-awake behavior and any login-item change made by Travel Mode are restored.',
    },
    authority: { execution: AUTHORITY.execution, note: AUTHORITY.note },
    limitations: limitationsCopy(),
    limitationsSummary: LIMITATIONS_SUMMARY,
  };
}

// --- report ------------------------------------------------------------------

function summarize(checks) {
  const counts = { ready: 0, needsAttention: 0, untested: 0, total: checks.length };
  const blockers = [];
  const untestedChecks = [];
  for (const check of checks) {
    if (check.status === READY) counts.ready += 1;
    else if (check.status === NEEDS_ATTENTION) { counts.needsAttention += 1; blockers.push(check.key); }
    else { counts.untested += 1; untestedChecks.push(check.key); }
  }
  const status = counts.needsAttention > 0
    ? NEEDS_ATTENTION
    : counts.untested > 0 ? UNTESTED : READY;
  const ready = status === READY;
  let summary;
  if (ready) {
    summary = `All ${checks.length} Travel Mode checks are Ready.`;
  } else if (counts.needsAttention > 0) {
    summary = `${counts.needsAttention} of ${checks.length} checks need attention before Travel Mode is Ready: ${blockers.join(', ')}`
      + `${counts.untested > 0 ? `; ${counts.untested} more are untested` : ''}.`;
  } else {
    summary = `${counts.untested} of ${checks.length} checks are untested; Travel Mode is not Ready until they have current, passing evidence.`;
  }
  return { status, ready, counts, blockers, untestedChecks, summary };
}

/**
 * Evaluate a snapshot of observed host facts and return a serialisable Travel
 * Mode report. Missing, stale, malformed or loopback-only evidence is never
 * Ready. The report always includes the 14 checks in canonical order and the
 * plan (disabled by default unless options.plan.enabled === true).
 */
export function evaluateTravelMode(snapshot = {}, options = {}) {
  if (!isRecord(snapshot)) fail('travel/invalid-input', 'snapshot must be a plain object');
  if (!isRecord(options)) fail('travel/invalid-input', 'options must be a plain object');

  const nowMs = resolveNow(options);
  const nowIso = iso(nowMs);
  const thresholds = resolveThresholds(options);
  const ctx = { snapshot, nowMs, nowIso, thresholds };

  const checklist = TRAVEL_MODE_CHECKS.map(({ key, title }) => {
    const evaluate = EVALUATORS[key];
    const outcome = evaluate(snapshot[key], ctx);
    return {
      key,
      title,
      status: outcome.status,
      code: outcome.code,
      summary: outcome.summary,
      remediation: outcome.remediation,
      observedAt: outcome.observedAt ?? null,
      evidence: outcome.evidence ?? {},
    };
  });

  const overall = summarize(checklist);

  let planOptions = {};
  if (options.plan !== undefined) {
    if (!isRecord(options.plan)) fail('travel/invalid-input', 'options.plan must be a plain object');
    planOptions = options.plan;
  }
  const plan = createTravelModePlan({
    ...planOptions,
    now: nowMs,
    power: isRecord(snapshot.power) ? snapshot.power : null,
  });

  return {
    format: TRAVEL_MODE_REPORT_FORMAT,
    version: TRAVEL_MODE_REPORT_VERSION,
    generatedAt: nowIso,
    overall,
    checklist,
    plan,
    authority: { execution: AUTHORITY.execution, note: AUTHORITY.note },
    limitations: limitationsCopy(),
    policy: { ...POLICY },
  };
}

/**
 * Structural validation for persisted reports. Throws TravelModeError
 * ('travel/invalid-report') when the document is not a consistent report.
 */
export function assertTravelModeReport(report) {
  const bad = (detail) => fail('travel/invalid-report', `not a valid Travel Mode report: ${detail}`);
  if (!isRecord(report)) bad('report must be an object');
  if (report.format !== TRAVEL_MODE_REPORT_FORMAT) bad('unexpected format');
  if (report.version !== TRAVEL_MODE_REPORT_VERSION) bad('unexpected version');
  if (typeof report.generatedAt !== 'string' || !Number.isFinite(Date.parse(report.generatedAt))) {
    bad('generatedAt must be an ISO timestamp');
  }
  if (!Array.isArray(report.checklist) || report.checklist.length !== TRAVEL_MODE_CHECK_KEYS.length) {
    bad(`checklist must contain all ${TRAVEL_MODE_CHECK_KEYS.length} checks`);
  }
  const counts = { ready: 0, needsAttention: 0, untested: 0 };
  report.checklist.forEach((item, index) => {
    const label = `checklist[${index}]`;
    if (!isRecord(item)) bad(`${label} must be an object`);
    if (item.key !== TRAVEL_MODE_CHECK_KEYS[index]) bad(`${label} key must be ${TRAVEL_MODE_CHECK_KEYS[index]}`);
    if (!STATUS_VALUES.has(item.status)) bad(`${label} has an unknown status`);
    if (typeof item.title !== 'string' || !item.title) bad(`${label} has no title`);
    if (typeof item.code !== 'string' || !item.code) bad(`${label} has no code`);
    if (typeof item.summary !== 'string' || !item.summary) bad(`${label} has no summary`);
    if (item.status === READY) {
      if (item.remediation !== null) bad(`${label} is Ready but has remediation`);
    } else if (typeof item.remediation !== 'string' || !item.remediation.trim()) {
      bad(`${label} is not Ready and needs remediation text`);
    }
    if (item.observedAt !== null
      && (typeof item.observedAt !== 'string' || !Number.isFinite(Date.parse(item.observedAt)))) {
      bad(`${label} observedAt must be a timestamp or null`);
    }
    if (!isRecord(item.evidence)) bad(`${label} evidence must be an object`);
    if (item.status === READY) counts.ready += 1;
    else if (item.status === NEEDS_ATTENTION) counts.needsAttention += 1;
    else counts.untested += 1;
  });
  const overall = report.overall;
  if (!isRecord(overall)) bad('overall is missing');
  if (!STATUS_VALUES.has(overall.status)) bad('overall.status is invalid');
  if (overall.ready !== (overall.status === READY)) bad('overall.ready disagrees with overall.status');
  if (!isRecord(overall.counts)
    || overall.counts.ready !== counts.ready
    || overall.counts.needsAttention !== counts.needsAttention
    || overall.counts.untested !== counts.untested
    || overall.counts.total !== report.checklist.length) {
    bad('overall.counts do not match the checklist');
  }
  const expected = counts.needsAttention > 0 ? NEEDS_ATTENTION : counts.untested > 0 ? UNTESTED : READY;
  if (overall.status !== expected) bad('overall.status disagrees with the checklist');
  if (!Array.isArray(overall.blockers) || !Array.isArray(overall.untestedChecks)) bad('overall check lists are missing');
  if (typeof overall.summary !== 'string' || !overall.summary) bad('overall.summary is missing');
  if (!isRecord(report.plan) || report.plan.format !== TRAVEL_MODE_PLAN_FORMAT || report.plan.version !== TRAVEL_MODE_PLAN_VERSION) {
    bad('plan is missing or invalid');
  }
  if (report.plan.authority?.execution !== 'desktop-host') bad('plan must keep the desktop host as execution authority');
  if (!Array.isArray(report.limitations) || report.limitations.length === 0) bad('limitations are missing');
  if (!isRecord(report.policy) || report.policy.desktopHostIsExecutionAuthority !== true) bad('policy is missing');
  return report;
}

export function serializeTravelModeReport(report) {
  assertTravelModeReport(report);
  return JSON.stringify(report);
}

export function parseTravelModeReport(serialized) {
  if (typeof serialized !== 'string') fail('travel/invalid-report', 'serialized report must be a JSON string');
  let report;
  try { report = JSON.parse(serialized); } catch { fail('travel/invalid-report', 'serialized report is not valid JSON'); }
  assertTravelModeReport(report);
  return report;
}
