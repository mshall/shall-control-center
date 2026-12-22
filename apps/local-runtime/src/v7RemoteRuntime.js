// V7 D3 — owner-managed runtime wiring for the pure mobile remote-control core.
//
// `packages/shall-remote/src/remoteControl.js` is a pure, deterministic,
// IN-MEMORY state machine. This file makes its state durable in the canonical
// SQLite store (one `workforce_settings` row) WITHOUT modifying that module:
//
//   * every state-changing service call is appended to a serialised journal;
//   * the service id-factory and byte source are deterministic functions of a
//     per-profile 32-byte replay seed kept in a 0600 local file under dataDir
//     (never in the DB, logs, API responses or workforce_settings);
//   * on boot the journal is replayed through a fresh RemoteControlService, so
//     pending challenges, paired devices, credentials, commands, event
//     sequencing, snapshots and audit survive a runtime restart exactly;
//   * raw credentials, QR tokens, manual codes and confirmation proofs never
//     enter the journal/state/audit: the journal stores references and hashes,
//     and re-derives the same ephemeral values from the seed during replay.
//
// All operations here are local. No network, no relay, no TURN, no Tailscale/
// WireGuard and no push provider is contacted. Paired-phone network transport
// and UI remain NOT WIRED (the pure MobileRemoteClient is the fixture client).
// This module is the owner-authenticated desktop API + host execution bridge.

import { createHash, createHmac, randomBytes as nodeRandomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RemoteControlService,
  RemoteControlError,
  REMOTE_SCOPE_LIST,
  REMOTE_SCOPE_DESCRIPTIONS,
  COMMAND_KINDS,
  STRONG_CONFIRMATION_METHODS,
  redactSecrets,
  redactSecretsDeep,
  evaluateTravelReadiness,
  EMERGENCY_STOP_HONESTY,
} from '../../../packages/shall-remote/src/remoteControl.js';

export const V7_REMOTE_CONTROL_STATE_KEY = 'v7.remoteControl.state.v1';
export const V7_REMOTE_CONTROL_STATE_SCHEMA = 'shall.v7RemoteControl.state.v1';
export const V7_REMOTE_CONTROL_STATE_VERSION = 1;
export const V7_REMOTE_CONTROL_SEED_FILENAME = 'v7-remote-control.replay-seed';
export const V7_REMOTE_CONTROL_JOURNAL_LIMIT = 5000;
export const V7_REMOTE_CONTROL_CONFIRMATION_TTL_MS = 120_000;

// Owner command inbox: a mobile submit_prompt command is only an owner
// *request* until the owner explicitly executes it here. These values are
// additive policy for the inbox, not part of the unchanged pure core state
// machine (the core intentionally has no expiry field on commands).
export const V7_REMOTE_COMMAND_INBOX_TTL_MS = 24 * 60 * 60 * 1000;
export const V7_REMOTE_COMMAND_INBOX_SCHEMA = 'shall.v7RemoteCommandInbox.v1';
export const V7_REMOTE_COMMAND_INBOX_EXECUTABLE_KINDS = Object.freeze(['submit_prompt']);
export const V7_REMOTE_COMMAND_INBOX_DEDICATED_FLOW_KINDS = Object.freeze(['approve_scoped', 'emergency_stop']);
export const V7_REMOTE_COMMAND_INBOX_PROMPT_COMMAND_PREFIX = 'mobile:';
export const V7_REMOTE_COMMAND_INBOX_MAX_PROMPT_CHARS = 20_000;

// Stable idempotency key handed to the owner prompt-creation route for one
// (device, clientCommandId) command. It is a hash so the prompt route's
// commandId limit (160) can never be exceeded and the same command always
// maps to the same prompt idempotency key across retries and restarts.
export function v7CommandInboxPromptCommandId(deviceId, clientCommandId) {
  const digest = createHash('sha256').update(`${deviceId}\u0000${clientCommandId}`).digest('hex');
  return `${V7_REMOTE_COMMAND_INBOX_PROMPT_COMMAND_PREFIX}${digest.slice(0, 48)}`;
}

// Which existing emergencyControl control answers each mobile emergency scope.
// The mobile vocabulary is task|project|workspace|account; every mapped
// control is an existing, already-audited EmergencyControlService control
// with a matching accepted scope. No new stop machinery and no process kill.
export const V7_REMOTE_EMERGENCY_CONTROL = Object.freeze({
  task: 'stop_current_task',
  project: 'stop_all_managed_execution',
  workspace: 'pause_workspace',
  account: 'pause_all_authorized_jobs',
});

// Same canonical-JSON helper the pure module uses for its payload fingerprint.
const canonicalJson = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
};
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const normalizeManualCode = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const jsonClone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const isoOf = (ms) => new Date(ms).toISOString();

export class V7RemoteRuntimeError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'V7RemoteRuntimeError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

const STATE_UNAVAILABLE = (code, message) => new V7RemoteRuntimeError(code, message, 503);

/**
 * Create the durable, owner-managed remote-control runtime.
 *
 * Required options:
 *   db        — canonical SQLite handle (already migrated; workforce_settings exists)
 *   dataDir   — profile data directory for the 0600 replay seed file
 * Optional:
 *   now       — injected clock (Date | epoch ms | ISO string), default Date.now
 *   config    — RemoteControlService config overrides (pure module validates)
 *   verifyIdentity / verifyStrongConfirmation — injected fail-closed ports
 *               (defaults are the owner-session identity bridge and the
 *               owner-issued single-use strong-confirmation ticket)
 *   safeSnapshot — optional ({now, devices}) => partial travel-readiness snapshot
 *   emergencyControl / accountMigration / principalAuthz — host execution bridge
 *   dispatchEmergencyStops — default true when the bridge is supplied
 *   journalLimit — journal entry cap (default 5000)
 */
export function createV7RemoteRuntime(options = {}) {
  const db = options.db;
  if (!db || typeof db.prepare !== 'function') {
    throw new V7RemoteRuntimeError('remote_invalid_options', 'createV7RemoteRuntime requires the SQLite store handle', 500);
  }
  const dataDir = typeof options.dataDir === 'string' && options.dataDir ? options.dataDir : null;
  if (!dataDir) {
    throw new V7RemoteRuntimeError('remote_invalid_options', 'createV7RemoteRuntime requires a profile dataDir for the replay seed', 500);
  }
  mkdirSync(dataDir, { recursive: true });

  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const readNowMs = () => {
    let value;
    try { value = nowFn(); } catch { throw new V7RemoteRuntimeError('remote_invalid_clock', 'the injected clock threw', 500); }
    const ms = value instanceof Date ? value.getTime()
      : typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms)) throw new V7RemoteRuntimeError('remote_invalid_clock', 'the injected clock returned an invalid time', 500);
    return ms;
  };
  const journalLimit = Number.isInteger(options.journalLimit) && options.journalLimit > 0
    ? options.journalLimit : V7_REMOTE_CONTROL_JOURNAL_LIMIT;
  const emergencyBridge = options.emergencyControl && options.accountMigration && options.principalAuthz
    ? { emergencyControl: options.emergencyControl, accountMigration: options.accountMigration, principalAuthz: options.principalAuthz }
    : null;
  const dispatchEmergencyStops = options.dispatchEmergencyStops === false ? false : Boolean(emergencyBridge);
  const commandInboxTtlMs = Number.isInteger(options.commandInboxTtlMs) && options.commandInboxTtlMs > 0
    ? options.commandInboxTtlMs : V7_REMOTE_COMMAND_INBOX_TTL_MS;
  const commandInboxMaxPromptChars = Number.isInteger(options.config?.maxPromptChars) && options.config.maxPromptChars > 0
    ? options.config.maxPromptChars : V7_REMOTE_COMMAND_INBOX_MAX_PROMPT_CHARS;

  // ---------------------------------------------------------------------------
  // Durable state (one workforce_settings row) + local replay seed (0600 file)
  // ---------------------------------------------------------------------------
  let stateDoc = null;
  let unavailable = null;

  const readStateRow = () => {
    try {
      return db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(V7_REMOTE_CONTROL_STATE_KEY) ?? null;
    } catch (error) {
      unavailable = STATE_UNAVAILABLE('remote_state_unreadable', `remote-control state could not be read: ${error?.message ?? 'store error'}`);
      return null;
    }
  };
  const row = readStateRow();
  if (!unavailable && row) {
    try {
      const parsed = JSON.parse(row.value_json);
      if (!isRecord(parsed) || parsed.schema !== V7_REMOTE_CONTROL_STATE_SCHEMA
        || parsed.version !== V7_REMOTE_CONTROL_STATE_VERSION
        || typeof parsed.hostId !== 'string' || !parsed.hostId
        || !Array.isArray(parsed.journal) || !Array.isArray(parsed.verdicts)) {
        unavailable = STATE_UNAVAILABLE('remote_state_unreadable',
          'persisted remote-control state is unreadable or has an unexpected schema; refusing to reset it');
      } else {
        stateDoc = parsed;
      }
    } catch {
      unavailable = STATE_UNAVAILABLE('remote_state_unreadable', 'persisted remote-control state is not valid JSON; refusing to reset it');
    }
  }

  const seedPath = join(dataDir, V7_REMOTE_CONTROL_SEED_FILENAME);
  let seed = null;
  const readSeed = () => {
    try {
      if (!existsSync(seedPath)) return null;
      const raw = readFileSync(seedPath, 'utf8').trim();
      const decoded = Buffer.from(raw, 'base64');
      return decoded.length === 32 ? decoded : null;
    } catch { return null; }
  };
  seed = readSeed();
  const needsReplay = Boolean(stateDoc && stateDoc.journal.length > 0);
  if (!unavailable) {
    if (needsReplay && !seed) {
      unavailable = STATE_UNAVAILABLE('remote_replay_seed_missing',
        'the local remote-control replay seed is missing or corrupt; paired-device state cannot be rehydrated safely');
    }
    if (!stateDoc) {
      // First boot for this profile. Generate the seed before the host id so
      // both are stable for the lifetime of the durable state.
      if (!seed) {
        try {
          const fresh = nodeRandomBytes(32);
          writeFileSync(seedPath, `${fresh.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
          seed = fresh;
        } catch (error) {
          if (error?.code === 'EEXIST') { seed = readSeed(); }
          if (!seed) {
            unavailable = STATE_UNAVAILABLE('remote_seed_unavailable', 'the local replay seed could not be created');
          }
        }
      }
      if (!unavailable) {
        const at = readNowMs();
        stateDoc = {
          schema: V7_REMOTE_CONTROL_STATE_SCHEMA,
          version: V7_REMOTE_CONTROL_STATE_VERSION,
          hostId: `host_${nodeRandomBytes(4).toString('hex')}`,
          createdAt: isoOf(at),
          updatedAt: isoOf(at),
          journal: [],
          verdicts: [],
        };
      }
    } else if (!seed) {
      // An existing row with an empty journal needs no replay; give it a seed
      // so future operations are deterministic on the next boot.
      try {
        const fresh = nodeRandomBytes(32);
        writeFileSync(seedPath, `${fresh.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
        seed = fresh;
      } catch (error) {
        if (error?.code === 'EEXIST') seed = readSeed();
      }
      if (!seed) unavailable = STATE_UNAVAILABLE('remote_seed_unavailable', 'the local replay seed could not be created');
    }
  }

  let clockMs = unavailable ? Date.now() : readNowMs();
  let idCounter = 0;
  let randomCounter = 0;
  const deterministicId = (prefix) => {
    const digest = createHmac('sha256', seed).update(`shall-remote-id:${idCounter}`).digest('hex');
    idCounter += 1;
    return `${prefix}_${digest.slice(0, 24)}`;
  };
  const deterministicRandom = (length) => {
    const out = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const block = createHmac('sha256', seed).update(`shall-remote-random:${randomCounter}`).digest();
      randomCounter += 1;
      const take = Math.min(block.length, length - offset);
      block.copy(out, offset, 0, take);
      offset += take;
    }
    return out;
  };

  // ---------------------------------------------------------------------------
  // Verification ports (fail closed) with replayable verdicts
  // ---------------------------------------------------------------------------
  let currentAuthContext = null;
  let replaying = false;
  let verdictCursor = 0;
  const verdictQueue = unavailable ? [] : stateDoc.verdicts;
  const replayVerdict = (port) => {
    if (verdictCursor >= verdictQueue.length) {
      throw new Error(`remote-control replay has no recorded ${port} verdict`);
    }
    const entry = verdictQueue[verdictCursor];
    verdictCursor += 1;
    if (!entry || entry.port !== port) throw new Error(`remote-control replay verdict order mismatch (${port})`);
    return jsonClone(entry.result);
  };
  const recordVerdict = (port, result) => {
    const safe = result === undefined ? null : JSON.parse(JSON.stringify(result));
    verdictQueue.push({ port, result: safe });
  };

  const defaultVerifyIdentity = (input) => {
    const ctx = currentAuthContext;
    // V7 D3 mobile transport: the phone has no first-party owner session. Its
    // identity is the possession of the single-use pairing challenge, which
    // claimPairing already validated BEFORE calling this port (host match,
    // QR token / manual code hash, status and expiry). The transport supplies
    // a server-built `mobile-pairing` context and a bridge-tagged identity; a
    // client-supplied identity field is never trusted by the HTTP layer. Only
    // this explicit context kind may use the challenge-possession bridge.
    if (ctx && ctx.kind === 'mobile-pairing') {
      const identity = input && input.identity;
      if (ctx.mobilePairing !== true || !isRecord(identity) || identity.bridge !== 'mobile-pairing-challenge') {
        return { verified: false };
      }
      if (typeof input.pairingId !== 'string' || !input.pairingId) return { verified: false };
      if (identity.pairingId !== undefined && identity.pairingId !== input.pairingId) return { verified: false };
      return { verified: true, subject: `pairing:${input.pairingId}`, provider: 'mobile-pairing-challenge' };
    }
    if (!ctx || !ctx.principal || typeof ctx.principal.accountId !== 'string') {
      return { verified: false };
    }
    // A live first-party session is required whenever auth is configured.
    // The auth-unconfigured legacy single-owner local runtime has no session
    // cookie at all (same contract as the existing emergency routes) and is
    // identified by the explicit legacy-owner context the app attaches.
    const legacyOwner = ctx.legacy === true || ctx.kind === 'legacy-owner';
    if (!legacyOwner && !ctx.session) return { verified: false };
    const identity = input && input.identity;
    if (!isRecord(identity) || identity.bridge !== 'desktop-owner-session'
      || identity.accountId !== ctx.principal.accountId) {
      return { verified: false };
    }
    return { verified: true, subject: `account:${ctx.principal.accountId}`, provider: 'desktop-owner-session' };
  };
  const verifyIdentityPort = (input) => {
    if (replaying) return replayVerdict('identity');
    let result;
    try {
      result = typeof options.verifyIdentity === 'function'
        ? options.verifyIdentity(input, { context: currentAuthContext })
        : defaultVerifyIdentity(input);
    } catch { result = { verified: false }; }
    if (!isRecord(result) && result !== true && result !== false) result = { verified: false };
    recordVerdict('identity', result);
    return result;
  };

  // Short-lived, single-use strong-confirmation tickets issued by the
  // owner-authenticated POST /strong-confirmations route. Only their SHA-256
  // hash is held (in this process; never persisted) and they expire quickly.
  const confirmationTickets = new Map();
  const defaultVerifyStrongConfirmation = ({ confirmation, deviceId, credentialId }) => {
    if (!confirmation || typeof confirmation.proof !== 'string') return false;
    const ticket = confirmationTickets.get(sha256Hex(`shall-strong-confirmation:${confirmation.proof}`));
    if (!ticket || ticket.usedAt !== null) return false;
    if (ticket.method !== confirmation.method) return false;
    if (ticket.credentialId !== credentialId) return false;
    if (ticket.deviceId && ticket.deviceId !== deviceId) return false;
    if (clockMs >= ticket.expiresAt) return false;
    ticket.usedAt = clockMs;
    return { verified: true };
  };
  const verifyStrongConfirmationPort = (input) => {
    if (replaying) return replayVerdict('strongConfirmation');
    let result;
    try {
      result = typeof options.verifyStrongConfirmation === 'function'
        ? options.verifyStrongConfirmation(input)
        : defaultVerifyStrongConfirmation(input);
    } catch { result = false; }
    if (result !== true && result !== false && !isRecord(result)) result = false;
    recordVerdict('strongConfirmation', result);
    return result;
  };

  const raw = new RemoteControlService({
    now: () => clockMs,
    idFactory: deterministicId,
    randomBytes: deterministicRandom,
    hostId: stateDoc ? stateDoc.hostId : 'host-unavailable',
    verifyIdentity: verifyIdentityPort,
    verifyStrongConfirmation: verifyStrongConfirmationPort,
    config: options.config && isRecord(options.config) ? options.config : undefined,
  });

  // ---------------------------------------------------------------------------
  // Replay-derived lookup maps (never persisted raw; re-derived from journal)
  // ---------------------------------------------------------------------------
  const challengeRawById = new Map();   // pairingId -> { qrPayload, manualCode }
  const secretToCredentialId = new Map();
  const credentialIdToSecret = new Map();
  const deviceOwnerUserId = new Map();  // deviceId -> desktop user id (from pairing)

  const trackSuccess = (method, args, result) => {
    if (!result || typeof result !== 'object') return;
    if (method === 'beginPairing') {
      if (result.pairingId && typeof result.qrPayload === 'string') {
        challengeRawById.set(result.pairingId, { qrPayload: result.qrPayload, manualCode: result.manualCode });
      }
      return;
    }
    if (method === 'confirmPairing') {
      if (typeof result.credential === 'string' && typeof result.credentialId === 'string') {
        secretToCredentialId.set(result.credential, result.credentialId);
        credentialIdToSecret.set(result.credentialId, result.credential);
      }
      if (result.deviceId && result.pairingId) {
        try {
          const view = raw.getPairing(result.pairingId);
          if (view && typeof view.desktopUserId === 'string') deviceOwnerUserId.set(result.deviceId, view.desktopUserId);
        } catch { /* view only needed for the emergency owner binding */ }
        challengeRawById.delete(result.pairingId);
      }
    }
  };

  // ---------------------------------------------------------------------------
  // Journal sanitisation (no raw credentials / QR / manual codes / proofs)
  // ---------------------------------------------------------------------------
  const sanitizeConfirmation = (confirmation) => {
    if (!isRecord(confirmation)) return undefined;
    const out = {};
    if (confirmation.method !== undefined) out.method = confirmation.method;
    if (confirmation.confirmedAt !== undefined) out.confirmedAt = confirmation.confirmedAt;
    // The proof is never persisted: replay gets the verdict from verdictQueue.
    out.proof = '[redacted-proof]';
    return out;
  };

  // Mirror the pure module's normalizeDevice redaction (name/model) while
  // keeping publicKey byte-identical: the deviceFingerprint is computed over
  // the normalized device, so replay must see exactly the same fields.
  const journalDeviceFor = (device) => {
    if (!isRecord(device)) return jsonClone(device);
    const out = { ...device };
    if (typeof device.name === 'string') out.name = redactSecrets(device.name);
    if (device.model !== undefined) out.model = redactSecrets(String(device.model)).slice(0, 80);
    if (device.appVersion !== undefined) out.appVersion = String(device.appVersion).slice(0, 40);
    return out;
  };

  const journalArgsForClaim = (input) => {
    const args = { clientKey: input.clientKey, identity: jsonClone(input.identity), device: journalDeviceFor(input.device) };
    if (typeof input.qrPayload === 'string' && input.qrPayload.length > 0) {
      args.proofKind = 'qr';
      try {
        const url = new URL(input.qrPayload);
        args.hostId = url.searchParams.get('host') ?? null;
        args.pairingId = url.searchParams.get('pairing') ?? null;
      } catch { args.pairingId = null; }
    } else if (typeof input.manualCode === 'string' && input.manualCode.length > 0) {
      args.proofKind = 'manual';
      args.manualCodeHash = sha256Hex(`shall-manual:${normalizeManualCode(input.manualCode)}`);
      if (typeof input.pairingId === 'string') args.pairingIdHint = input.pairingId;
    } else {
      args.proofKind = 'none';
      if (input.pairingId !== undefined) args.pairingIdHint = input.pairingId;
    }
    return args;
  };

  const journalArgsFor = (method, input) => {
    const src = isRecord(input) ? input : {};
    switch (method) {
      case 'beginPairing': return {
        desktopUserId: src.desktopUserId,
        desktopActorId: src.desktopActorId,
        scopes: jsonClone(src.scopes),
        label: typeof src.label === 'string' ? redactSecrets(src.label).slice(0, 80) : src.label,
      };
      case 'claimPairing': return journalArgsForClaim(src);
      case 'confirmPairing': return {
        pairingId: src.pairingId,
        desktopActorId: src.desktopActorId,
        deviceFingerprint: src.deviceFingerprint,
        identitySubject: src.identitySubject,
        scopes: jsonClone(src.scopes),
        approvalScopeIds: jsonClone(src.approvalScopeIds),
        label: typeof src.label === 'string' ? redactSecrets(src.label).slice(0, 80) : src.label,
      };
      case 'cancelPairing': return { pairingId: src.pairingId, desktopActorId: src.desktopActorId };
      case 'revokeCredential': return {
        credentialId: src.credentialId,
        by: typeof src.by === 'string' ? redactSecrets(src.by).slice(0, 120) : src.by,
        reason: typeof src.reason === 'string' ? redactSecrets(src.reason).slice(0, 200) : src.reason,
      };
      case 'revokeDevice': return {
        deviceId: src.deviceId,
        by: typeof src.by === 'string' ? redactSecrets(src.by).slice(0, 120) : src.by,
        reason: typeof src.reason === 'string' ? redactSecrets(src.reason).slice(0, 200) : src.reason,
      };
      case 'reconnect': return { connectionId: src.connectionId, lastAckSeq: src.lastAckSeq };
      case 'acknowledgeEvents': return { connectionId: src.connectionId, seq: src.seq };
      case 'publishEvent': return {
        type: src.type,
        payload: src.payload === undefined ? {} : redactSecretsDeep(jsonClone(src.payload)),
      };
      case 'acknowledgeCommand': return {
        deviceId: src.deviceId,
        clientCommandId: src.clientCommandId,
        outcome: src.outcome,
        receipt: src.receipt === undefined ? undefined : redactSecretsDeep(jsonClone(src.receipt)),
        detail: src.detail === undefined ? undefined : redactSecrets(String(src.detail)).slice(0, 400),
      };
      case 'submitCommand': return {
        connectionId: src.connectionId,
        clientCommandId: src.clientCommandId,
        kind: src.kind,
        payload: redactSecretsDeep(jsonClone(src.payload === undefined ? {} : src.payload)),
        confirmation: sanitizeConfirmation(src.confirmation),
      };
      case 'getSnapshot': return { connectionId: src.connectionId };
      default: return jsonClone(src);
    }
  };

  // ---------------------------------------------------------------------------
  // Replay the journal through the fresh service (before any request is served)
  // ---------------------------------------------------------------------------
  const replayClaimArgs = (args) => {
    const out = {
      clientKey: args.clientKey,
      identity: jsonClone(args.identity),
      device: jsonClone(args.device),
    };
    if (args.proofKind === 'qr') {
      const created = args.pairingId ? challengeRawById.get(args.pairingId) : null;
      if (created && (!args.hostId || args.hostId === raw.stats().hostId)) {
        out.qrPayload = created.qrPayload;
      } else {
        let token = 'unknown';
        try { token = new URL(created?.qrPayload ?? '').searchParams.get('token') ?? 'unknown'; } catch { /* invalid */ }
        out.qrPayload = `shall-remote://pair?host=${encodeURIComponent(args.hostId ?? '')}`
          + `&pairing=${encodeURIComponent(args.pairingId ?? 'unknown')}&token=${encodeURIComponent(token)}`;
      }
    } else if (args.proofKind === 'manual') {
      let code = null;
      for (const created of challengeRawById.values()) {
        if (sha256Hex(`shall-manual:${normalizeManualCode(created.manualCode)}`) === args.manualCodeHash) { code = created.manualCode; break; }
      }
      out.manualCode = code ?? 'ZZZZZZZZ';
      if (typeof args.pairingIdHint === 'string') out.pairingId = args.pairingIdHint;
    } else {
      if (typeof args.pairingIdHint === 'string') out.pairingId = args.pairingIdHint;
    }
    return out;
  };

  const replayCall = (entry) => {
    const args = entry.args;
    switch (entry.method) {
      case 'sweepExpired': return raw.sweepExpired();
      case 'disconnect': return raw.disconnect(args.connectionId, args.reason);
      case 'setSnapshot': return raw.setSnapshot(args.data);
      case 'claimPairing': return raw.claimPairing(replayClaimArgs(args));
      case 'connect': {
        if (typeof args.credentialRef === 'string') {
          const secret = credentialIdToSecret.get(args.credentialRef);
          if (typeof secret !== 'string') throw new Error('replay connect credential reference is unavailable');
          return raw.connect({ credential: secret });
        }
        // Unknown credential at live time: the recorded hash is not a valid
        // secret, so this reproduces the same credential_invalid rejection.
        return raw.connect({ credential: typeof args.credentialHash === 'string' ? args.credentialHash : 'invalid' });
      }
      case 'submitCommand':
      case 'acknowledgeCommand':
      case 'beginPairing':
      case 'confirmPairing':
      case 'cancelPairing':
      case 'revokeCredential':
      case 'revokeDevice':
      case 'reconnect':
      case 'acknowledgeEvents':
      case 'publishEvent':
      case 'getSnapshot': {
        const method = raw[entry.method];
        if (typeof method !== 'function') throw new Error(`unknown journal method ${entry.method}`);
        return method.call(raw, jsonClone(args));
      }
      default: throw new Error(`unknown journal method ${entry.method}`);
    }
  };

  const commandKey = (deviceId, clientCommandId) => `${deviceId}\u0000${clientCommandId}`;
  const commandFingerprints = new Map();

  if (!unavailable) {
    // Fingerprints are durable hashes only; they preserve dedupe/conflict
    // semantics after replay (the replayed payload is secret-redacted).
    for (const entry of stateDoc.journal) {
      if (entry && entry.method === 'submitCommand' && entry.ok === true && entry.meta
        && typeof entry.meta.deviceId === 'string' && typeof entry.meta.clientCommandId === 'string'
        && typeof entry.meta.fingerprint === 'string') {
        commandFingerprints.set(commandKey(entry.meta.deviceId, entry.meta.clientCommandId), { fingerprint: entry.meta.fingerprint });
      }
    }
    replaying = true;
    try {
      idCounter = 0;
      randomCounter = 0;
      verdictCursor = 0;
      for (const entry of stateDoc.journal) {
        if (!entry || typeof entry.method !== 'string' || !entry.args || !Number.isFinite(Number(entry.at))) {
          throw new Error('malformed journal entry');
        }
        clockMs = Number(entry.at);
        try {
          const result = replayCall(entry);
          if (entry.ok === false) throw new Error('replayed call unexpectedly succeeded');
          if (!entry.ok) {
            // ent.ok may be absent in a broken document; treat a success as ok.
          }
          trackSuccess(entry.method, entry.args, result);
        } catch (error) {
          if (entry.ok !== false) throw error;
        }
      }
      if (verdictCursor !== stateDoc.verdicts.length) {
        throw new Error('remote-control replay verdict count mismatch');
      }
    } catch (error) {
      unavailable = STATE_UNAVAILABLE('remote_replay_failed',
        `persisted remote-control state could not be replayed: ${error?.message ?? 'replay error'}`);
    } finally {
      replaying = false;
      if (!unavailable) clockMs = readNowMs();
    }
  }

  const persistState = () => {
    if (unavailable) throw unavailable;
    stateDoc.updatedAt = isoOf(clockMs);
    const serialized = JSON.stringify(stateDoc);
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(V7_REMOTE_CONTROL_STATE_KEY, serialized, stateDoc.updatedAt);
  };
  const ensureUsable = () => {
    if (unavailable) throw unavailable;
  };

  // Write the durable seam once at first boot (or if the loaded document was
  // migrated/normalised by replay). A re-open with unchanged state is a no-op.
  if (!unavailable) {
    try {
      if (!row || row.value_json !== JSON.stringify(stateDoc)) persistState();
    } catch {
      unavailable = STATE_UNAVAILABLE('remote_persist_failed', 'remote-control state could not be persisted');
    }
  }

  // ---------------------------------------------------------------------------
  // Journaled service facade (the only object routes/tests should call)
  // ---------------------------------------------------------------------------
  function invokeJournaled(method, journalArgs, rawCall, meta) {
    ensureUsable();
    if (stateDoc.journal.length >= journalLimit) {
      throw new V7RemoteRuntimeError('remote_journal_full',
        'the durable remote-control journal reached its capacity; owner action is required before more mutations', 503);
    }
    clockMs = readNowMs();
    const entry = { n: stateDoc.journal.length + 1, method, at: clockMs, args: journalArgs };
    if (meta !== undefined) entry.meta = meta;
    let result;
    let failure = null;
    try { result = rawCall(); } catch (error) { failure = error; }
    entry.ok = failure === null;
    if (failure) entry.errorCode = typeof failure?.code === 'string' ? failure.code.slice(0, 80) : 'error';
    stateDoc.journal.push(entry);
    try { persistState(); } catch {
      unavailable = STATE_UNAVAILABLE('remote_persist_failed', 'remote-control state could not be persisted; mutations are now refused');
      throw unavailable;
    }
    if (failure) throw failure;
    try { trackSuccess(method, journalArgs, result); } catch { /* tracking never alters the result */ }
    return result;
  }

  const service = {};
  service.beginPairing = (input = {}) => invokeJournaled('beginPairing', journalArgsFor('beginPairing', input), () => raw.beginPairing(input));
  service.claimPairing = (input = {}) => invokeJournaled('claimPairing', journalArgsForClaim(isRecord(input) ? input : {}), () => raw.claimPairing(input));
  service.confirmPairing = (input = {}) => invokeJournaled('confirmPairing', journalArgsFor('confirmPairing', input), () => raw.confirmPairing(input));
  service.cancelPairing = (input = {}) => invokeJournaled('cancelPairing', journalArgsFor('cancelPairing', input), () => raw.cancelPairing(input));
  service.sweepExpired = () => invokeJournaled('sweepExpired', {}, () => raw.sweepExpired());
  service.revokeCredential = (input = {}) => invokeJournaled('revokeCredential', journalArgsFor('revokeCredential', input), () => raw.revokeCredential(input));
  service.revokeDevice = (input = {}) => invokeJournaled('revokeDevice', journalArgsFor('revokeDevice', input), () => raw.revokeDevice(input));

  service.connect = (input = {}) => {
    ensureUsable();
    const credential = isRecord(input) ? input.credential : undefined;
    const credentialRef = typeof credential === 'string' ? secretToCredentialId.get(credential) : undefined;
    const journalArgs = typeof credentialRef === 'string'
      ? { credentialRef }
      : { credentialHash: typeof credential === 'string' ? sha256Hex(credential) : null };
    return invokeJournaled('connect', journalArgs, () => raw.connect(input));
  };
  service.disconnect = (connectionId, reason = 'client_disconnected') => {
    const cleanReason = redactSecrets(String(reason)).slice(0, 120);
    return invokeJournaled('disconnect', { connectionId, reason: cleanReason }, () => raw.disconnect(connectionId, reason));
  };
  service.reconnect = (input = {}) => invokeJournaled('reconnect', journalArgsFor('reconnect', input), () => raw.reconnect(input));
  service.acknowledgeEvents = (input = {}) => invokeJournaled('acknowledgeEvents', journalArgsFor('acknowledgeEvents', input), () => raw.acknowledgeEvents(input));
  service.setSnapshot = (data = {}) => invokeJournaled('setSnapshot',
    { data: redactSecretsDeep(jsonClone(data)) }, () => raw.setSnapshot(data));
  service.getSnapshot = (input = {}) => invokeJournaled('getSnapshot', journalArgsFor('getSnapshot', input), () => raw.getSnapshot(input));
  service.publishEvent = (input = {}) => invokeJournaled('publishEvent', journalArgsFor('publishEvent', input), () => raw.publishEvent(input));
  service.acknowledgeCommand = (input = {}) => invokeJournaled('acknowledgeCommand',
    journalArgsFor('acknowledgeCommand', input), () => raw.acknowledgeCommand(input));

  function submitJournalArgs(input) {
    const src = isRecord(input) ? input : {};
    return {
      connectionId: src.connectionId,
      clientCommandId: src.clientCommandId,
      kind: src.kind,
      payload: redactSecretsDeep(jsonClone(src.payload === undefined ? {} : src.payload)),
      confirmation: sanitizeConfirmation(src.confirmation),
    };
  }

  function emergencySettlement(deviceId, clientCommandId, outcome, extra = {}) {
    try {
      return service.acknowledgeCommand({ deviceId, clientCommandId, outcome, ...extra });
    } catch (error) {
      try {
        return raw.listCommands({ deviceId }).find((record) => record.clientCommandId === clientCommandId) ?? null;
      } catch { return null; }
    }
  }

  function hostDispatchEmergencyStop(record, deviceId) {
    const clientCommandId = record.clientCommandId;
    let pendingContext = null;
    let minted = null;
    try {
      const bridge = emergencyBridge;
      if (!bridge) throw Object.assign(new Error('emergency control bridge is not available'), { code: 'emergency_bridge_unavailable' });
      const scope = record.emergency && record.emergency.scope;
      if (!scope || typeof scope.type !== 'string' || !V7_REMOTE_EMERGENCY_CONTROL[scope.type]) {
        return emergencySettlement(deviceId, clientCommandId, 'rejected', { detail: 'remote emergency scope is not supported by the host bridge' });
      }
      const ownerUserId = deviceOwnerUserId.get(deviceId);
      if (!ownerUserId) {
        return emergencySettlement(deviceId, clientCommandId, 'rejected', { detail: 'paired device has no owner binding for host execution' });
      }
      const control = V7_REMOTE_EMERGENCY_CONTROL[scope.type];
      const scopePayload = scope.type === 'account'
        ? { type: 'account' }
        : { type: scope.type, id: scope.id };
      // Mint a short-lived, never-exposed first-party session for the paired
      // desktop owner: the existing EmergencyControlService then authorizes
      // the stop scope against the owner's real DB-derived permissions (never
      // against a request body). The session is revoked in finally below.
      minted = bridge.accountMigration.createSessionForUser({
        userId: ownerUserId, idleTtlMs: 30_000, absoluteTtlMs: 30_000,
      });
      pendingContext = bridge.principalAuthz.resolveSession(minted.token);
      const idempotencyKey = `remote-emergency:${sha256Hex(`${deviceId}\u0000${clientCommandId}`).slice(0, 48)}`;
      const stop = bridge.emergencyControl.requestStop({
        context: pendingContext,
        control,
        scope: scopePayload,
        reason: `Remote emergency stop from paired device ${deviceId}`,
        idempotencyKey,
      });
      const receipt = {
        source: 'existing_emergency_control',
        stopId: stop.stopId,
        control: stop.control,
        status: stop.status,
        scope: stop.scope,
        requestedAt: stop.requestedAt,
        persistedBeforeSignals: true,
        noProcessKill: true,
      };
      return emergencySettlement(deviceId, clientCommandId, 'executed', { receipt });
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'emergency_dispatch_failed';
      const detail = `emergency stop rejected by host (${code}); no remote execution was performed`;
      return emergencySettlement(deviceId, clientCommandId, 'rejected', { detail }) ?? record;
    } finally {
      if (minted) {
        try { emergencyBridge.accountMigration.revokeSession({ sessionId: minted.sessionId, reason: 'remote-emergency-dispatch' }); } catch { /* best effort */ }
      }
    }
  }

  service.submitCommand = (input = {}) => {
    ensureUsable();
    clockMs = readNowMs();
    const src = isRecord(input) ? input : {};
    let connectionView = null;
    try { connectionView = raw.getConnection(src.connectionId); } catch { connectionView = null; }
    const deviceId = connectionView?.deviceId ?? null;
    // Only a currently-connected, active credential may take the cheap
    // duplicate shortcut: a revoked/expired/disconnected connection must hit
    // the pure core's own credential/connection rejection first.
    const connectionUsable = Boolean(connectionView && connectionView.state === 'connected'
      && connectionView.credentialState === 'active');
    let fingerprint = null;
    if (connectionUsable && deviceId && typeof src.clientCommandId === 'string') {
      const payload = src.payload === undefined ? {} : src.payload;
      fingerprint = sha256Hex(canonicalJson({ kind: src.kind, payload }));
      const key = commandKey(deviceId, src.clientCommandId);
      const known = commandFingerprints.get(key);
      if (known) {
        if (known.fingerprint !== fingerprint) {
          throw new RemoteControlError('client_command_id_conflict',
            'This clientCommandId was already used with a different command payload.', { clientCommandId: src.clientCommandId });
        }
        const existing = raw.listCommands({ deviceId }).find((entry) => entry.clientCommandId === src.clientCommandId);
        if (existing) return { ...existing, duplicate: true };
      }
    }
    const meta = deviceId && typeof src.clientCommandId === 'string'
      ? { deviceId, clientCommandId: src.clientCommandId, fingerprint } : undefined;
    const result = invokeJournaled('submitCommand', submitJournalArgs(src), () => raw.submitCommand(src), meta);
    if (meta) commandFingerprints.set(commandKey(meta.deviceId, meta.clientCommandId), { fingerprint: meta.fingerprint });
    if (dispatchEmergencyStops && result && result.kind === COMMAND_KINDS.EMERGENCY_STOP
      && result.status === 'pending' && result.duplicate !== true && deviceId) {
      const settled = hostDispatchEmergencyStop(result, deviceId);
      if (settled) return settled;
    }
    return result;
  };

  // Read-only service methods simply refresh the clock; they never journal.
  for (const method of ['getPairing', 'listPendingPairings', 'listDevices', 'getCredentialView',
    'getConnection', 'getCommandView', 'listCommands', 'getAuditLog', 'stats']) {
    service[method] = (...args) => {
      ensureUsable();
      clockMs = readNowMs();
      return raw[method](...args);
    };
  }

  // ---------------------------------------------------------------------------
  // Owner command inbox (read-side view over the unchanged pure command list)
  // ---------------------------------------------------------------------------
  // This never mutates the pure state machine and never journals: it is a
  // derived owner view with an explicit execution policy. A pending command is
  // executable only when ALL of the following hold at the time of the read:
  //   * kind is submit_prompt (approve_scoped/emergency_stop need dedicated flows);
  //   * it is still within the inbox expiry window (acceptedAt + ttlMs);
  //   * its prompt is a non-empty, in-size string;
  //   * the device still has an active credential carrying submit_prompts.
  const commandInboxDeviceFor = (deviceId, credentials) => {
    const rows = credentials.filter((row) => row && row.deviceId === deviceId);
    const activeRows = rows.filter((row) => row.state === 'active');
    const activeAllowed = activeRows.find((row) => Array.isArray(row.scopes) && row.scopes.includes('submit_prompts')) ?? null;
    const view = activeAllowed ?? activeRows[0] ?? rows[0] ?? null;
    return {
      activeAllowed,
      device: view ? {
        deviceId,
        label: view.label ?? null,
        name: view.device && typeof view.device === 'object' ? (view.device.name ?? null) : null,
        platform: view.device && typeof view.device === 'object' ? (view.device.platform ?? null) : null,
        state: view.state ?? 'unknown',
        scopes: Array.isArray(view.scopes) ? [...view.scopes] : [],
      } : { deviceId, label: null, name: null, platform: null, state: 'unknown', scopes: [] },
    };
  };

  const commandInboxRecordView = (record, nowMs, credentials) => {
    const payload = isRecord(record.payload) ? record.payload : {};
    const promptText = record.kind === COMMAND_KINDS.SUBMIT_PROMPT && typeof payload.prompt === 'string'
      ? payload.prompt : null;
    const acceptedMs = Date.parse(record.acceptedAt);
    const expiresMs = Number.isFinite(acceptedMs) ? acceptedMs + commandInboxTtlMs : NaN;
    const expired = !Number.isFinite(expiresMs) || nowMs >= expiresMs;
    const deviceView = commandInboxDeviceFor(record.deviceId, credentials);
    let blocker = null;
    if (record.status !== 'pending') blocker = 'command_already_settled';
    else if (record.kind !== COMMAND_KINDS.SUBMIT_PROMPT) blocker = 'dedicated_flow_required';
    else if (expired) blocker = 'command_expired';
    else if (promptText === null || promptText.trim() === '') blocker = 'prompt_invalid';
    else if (promptText.length > commandInboxMaxPromptChars) blocker = 'prompt_too_long';
    else if (!deviceView.activeAllowed) {
      blocker = deviceView.device.state === 'active' ? 'scope_denied' : 'device_inactive';
    }
    const projectHint = typeof payload.projectId === 'string' && payload.projectId.trim()
      ? payload.projectId.trim().slice(0, 200) : null;
    return {
      clientCommandId: record.clientCommandId,
      commandId: record.clientCommandId,
      deviceId: record.deviceId,
      device: deviceView.device,
      kind: record.kind,
      scope: record.scope,
      status: record.status,
      acceptedAt: record.acceptedAt,
      expiresAt: Number.isFinite(expiresMs) ? isoOf(expiresMs) : null,
      expired,
      ttlMs: commandInboxTtlMs,
      promptText,
      promptLength: promptText === null ? null : promptText.length,
      // The pure core stores command payloads secret-redacted; the owner view
      // never re-derives or reveals unredacted input.
      promptRedacted: true,
      projectId: projectHint,
      projectHintOnly: projectHint !== null,
      executable: blocker === null,
      blocker,
      readOnly: record.kind !== COMMAND_KINDS.SUBMIT_PROMPT,
      requiresExplicitConfirmation: true,
    };
  };

  const commandInboxLimit = (value) => (Number.isInteger(value) && value > 0 ? Math.min(value, 500) : 200);

  const listCommandInbox = (input = {}) => {
    ensureUsable();
    const nowMs = readNowMs();
    clockMs = nowMs;
    const credentials = service.listDevices({ includeRevoked: true });
    const records = service.listCommands(
      typeof input.deviceId === 'string' && input.deviceId ? { deviceId: input.deviceId } : {},
    ).filter((record) => record && record.status === 'pending');
    const limit = commandInboxLimit(input.limit);
    const commands = records.slice(-limit).reverse()
      .map((record) => commandInboxRecordView(record, nowMs, credentials));
    return {
      schema: V7_REMOTE_COMMAND_INBOX_SCHEMA,
      generatedAt: isoOf(nowMs),
      ttlMs: commandInboxTtlMs,
      limits: { maxPromptChars: commandInboxMaxPromptChars },
      executableKinds: [...V7_REMOTE_COMMAND_INBOX_EXECUTABLE_KINDS],
      dedicatedFlowKinds: [...V7_REMOTE_COMMAND_INBOX_DEDICATED_FLOW_KINDS],
      commands,
      count: commands.length,
      total: records.length,
      note: 'Pending mobile commands only. Only an unexpired submit_prompt command from an active submit_prompts device is executable by the owner; the owner picks and re-validates the target project. approve_scoped and emergency_stop are read-only here and need their dedicated flow. Prompt text is the stored secret-redacted command payload.',
    };
  };

  const getCommandInboxEntry = (input = {}) => {
    ensureUsable();
    const deviceId = isRecord(input) ? input.deviceId : null;
    const clientCommandId = isRecord(input) ? input.clientCommandId : null;
    if (typeof deviceId !== 'string' || !deviceId || typeof clientCommandId !== 'string' || !clientCommandId) return null;
    const nowMs = readNowMs();
    clockMs = nowMs;
    const record = service.listCommands({ deviceId }).find((item) => item.clientCommandId === clientCommandId) ?? null;
    if (!record) return null;
    return commandInboxRecordView(record, nowMs, service.listDevices({ includeRevoked: true }));
  };

  // ---------------------------------------------------------------------------
  // Owner-session context, strong-confirmation tickets, travel readiness
  // ---------------------------------------------------------------------------
  const withAuthContext = (context, run) => {
    if (typeof run !== 'function') throw new V7RemoteRuntimeError('remote_invalid_options', 'withAuthContext requires a function', 500);
    const previous = currentAuthContext;
    currentAuthContext = context ?? null;
    try { return run(); } finally { currentAuthContext = previous; }
  };

  const issueStrongConfirmation = (input = {}) => {
    ensureUsable();
    clockMs = readNowMs();
    const method = isRecord(input) ? input.method : undefined;
    const credentialId = isRecord(input) ? input.credentialId : undefined;
    if (!STRONG_CONFIRMATION_METHODS.includes(method)) {
      throw new RemoteControlError('strong_confirmation_invalid',
        `confirmation.method must be one of ${STRONG_CONFIRMATION_METHODS.join(', ')}`);
    }
    if (typeof credentialId !== 'string' || !credentialId) {
      throw new RemoteControlError('credential_not_found', 'credentialId is required for a strong confirmation');
    }
    clockMs = readNowMs();
    const view = raw.getCredentialView(credentialId);
    if (view.state !== 'active') {
      throw new RemoteControlError(view.state === 'revoked' ? 'credential_revoked' : 'credential_expired',
        'only an active paired credential can request a strong confirmation');
    }
    const proof = nodeRandomBytes(24).toString('base64url');
    const expiresAt = clockMs + V7_REMOTE_CONTROL_CONFIRMATION_TTL_MS;
    confirmationTickets.set(sha256Hex(`shall-strong-confirmation:${proof}`), {
      method, credentialId, deviceId: view.deviceId, expiresAt, usedAt: null,
    });
    // Bound the ticket map: drop expired entries (never more than a handful).
    for (const [key, ticket] of confirmationTickets) {
      if (clockMs >= ticket.expiresAt) confirmationTickets.delete(key);
    }
    return {
      confirmation: { method, proof, confirmedAt: isoOf(clockMs) },
      expiresAt: isoOf(expiresAt),
      singleUse: true,
      boundTo: { credentialId, deviceId: view.deviceId, method },
    };
  };

  const buildSafeSnapshot = () => {
    ensureUsable();
    const at = readNowMs();
    let healthy = true;
    try { db.prepare('SELECT 1 AS ok').get(); } catch { healthy = false; }
    let devices = [];
    try {
      devices = service.listDevices({ includeRevoked: false })
        .filter((device) => device.state === 'active')
        .map((device) => ({
          deviceId: device.deviceId,
          state: device.state,
          scopes: [...device.scopes],
          lastSeenAt: device.lastSeenAt ?? null,
        }));
    } catch { devices = []; }
    const base = {
      safe: true,
      runtime: { running: true, healthy, observedAt: isoOf(at) },
      pairedDevices: devices,
    };
    if (typeof options.safeSnapshot === 'function') {
      try {
        const supplied = options.safeSnapshot({ now: isoOf(at), devices: devices.map((device) => ({ ...device })) });
        if (isRecord(supplied)) return { ...base, ...supplied };
      } catch { /* an injected snapshot supplier can never produce fabricated evidence: fall back to the safe base */ }
    }
    return base;
  };

  const travelReadiness = (input = {}) => {
    ensureUsable();
    const snapshot = isRecord(input) && isRecord(input.snapshot) ? input.snapshot : buildSafeSnapshot();
    const at = isRecord(input) && input.now !== undefined ? input.now : readNowMs();
    const report = evaluateTravelReadiness(snapshot, { now: at });
    return {
      report,
      snapshot: { safe: true, keys: Object.keys(snapshot).filter((key) => snapshot[key] !== undefined) },
      honesty: {
        remoteWakeSupported: false,
        offlineEmergencyStopGuaranteed: false,
        offLanVerified: false,
        transport: 'owner_managed_desktop_api_only',
        statement: EMERGENCY_STOP_HONESTY.statement,
      },
    };
  };

  const refreshSafeSnapshot = () => {
    ensureUsable();
    const data = buildSafeSnapshot();
    const meta = service.setSnapshot(data);
    return { ...meta, data };
  };

  const status = () => {
    ensureUsable();
    let stats = null;
    try { stats = service.stats(); } catch { stats = null; }
    return {
      hostId: stateDoc.hostId,
      schema: V7_REMOTE_CONTROL_STATE_SCHEMA,
      version: V7_REMOTE_CONTROL_STATE_VERSION,
      stats,
      journal: {
        entries: stateDoc.journal.length,
        limit: journalLimit,
      },
      persistence: {
        storage: 'workforce_settings',
        key: V7_REMOTE_CONTROL_STATE_KEY,
        updatedAt: stateDoc.updatedAt,
        replaySeed: 'local 0600 file (never in DB, logs or responses)',
        degraded: Boolean(unavailable),
      },
      transport: {
        ownerDesktopApi: 'wired',
        // Legacy w230 slice fields, kept verbatim for the existing owner UI and
        // its live test. The paired-device transport added later is reported in
        // the additive `mobileTransport` block below and at
        // GET /api/v1/remote-mobile/status.
        mobileNetworkTransport: 'not_wired_in_this_slice',
        relay: 'not_wired_in_this_slice',
        pushProvider: 'not_configured',
        pairedMobileUsesOwnerCookie: false,
      },
      mobileTransport: {
        state: 'wired_local_loopback_lan_http',
        phonePage: '/remote/',
        apiBase: '/api/v1/remote-mobile',
        transport: 'same-origin HTTP over loopback or a host-allowed LAN address',
        relay: 'not_configured',
        pushProvider: 'not_configured',
        tls: false,
        offLanVerified: false,
        publicInternetExposure: 'not_supported_by_this_slice',
        ownerCookieAccepted: false,
        credentialHeader: 'Authorization: Bearer <device-credential>',
        note: 'The transport.mobileNetworkTransport value above is the legacy w230 slice field retained for the existing Settings Remote Control card/test; paired devices use /remote/ and /api/v1/remote-mobile with their own scoped bearer credential.',
      },
      scopes: {
        grantable: [...REMOTE_SCOPE_LIST],
        descriptions: REMOTE_SCOPE_DESCRIPTIONS,
        fullAdminGrantable: false,
      },
      commands: {
        kinds: Object.values(COMMAND_KINDS),
        acceptedStatus: 'pending',
        executedRequiresHostReceipt: true,
        emergencyStopMapsToExistingEmergencyControl: V7_REMOTE_EMERGENCY_CONTROL,
        inbox: {
          ttlMs: commandInboxTtlMs,
          maxPromptChars: commandInboxMaxPromptChars,
          executableKinds: [...V7_REMOTE_COMMAND_INBOX_EXECUTABLE_KINDS],
          dedicatedFlowKinds: [...V7_REMOTE_COMMAND_INBOX_DEDICATED_FLOW_KINDS],
          ownerExecutionRequiresExplicitConfirmation: true,
        },
      },
      travel: {
        offLanVerified: false,
        remoteWakeSupported: false,
        offlineEmergencyStopGuaranteed: false,
      },
    };
  };

  const exportState = () => ({
    stateKey: V7_REMOTE_CONTROL_STATE_KEY,
    hostId: stateDoc.hostId,
    journalEntries: stateDoc.journal.length,
    updatedAt: stateDoc.updatedAt,
    unavailable: unavailable ? { code: unavailable.code, message: unavailable.message } : null,
  });

  return {
    stateKey: V7_REMOTE_CONTROL_STATE_KEY,
    hostId: stateDoc ? stateDoc.hostId : null,
    service,
    status,
    exportState,
    withAuthContext,
    issueStrongConfirmation,
    buildSafeSnapshot,
    travelReadiness,
    refreshSafeSnapshot,
    // V7 D3 mobile transport: resolve a presented raw credential to its public
    // credential id (never returns or logs the secret). The map is rebuilt on
    // journal replay, so a restarted runtime can still authenticate its
    // already-paired devices through the transport.
    credentialIdForSecret: (secret) => (typeof secret === 'string' && secret.length > 0
      ? (secretToCredentialId.get(secret) ?? null) : null),
    commandFingerprints,
    get unavailable() { return unavailable ? { code: unavailable.code, message: unavailable.message, status: unavailable.status } : null; },
    stateError: () => (unavailable ? unavailable.code : null),
    // exposed read-only helpers for routes/tests (not secret)
    scopes: Object.freeze({ grantable: [...REMOTE_SCOPE_LIST], descriptions: REMOTE_SCOPE_DESCRIPTIONS }),
    emergencyControls: V7_REMOTE_EMERGENCY_CONTROL,
    // Owner command inbox (derived, read-only over the journaled command list).
    listCommandInbox,
    commandInboxEntry: getCommandInboxEntry,
    commandInboxPolicy: Object.freeze({
      ttlMs: commandInboxTtlMs,
      maxPromptChars: commandInboxMaxPromptChars,
      executableKinds: [...V7_REMOTE_COMMAND_INBOX_EXECUTABLE_KINDS],
      dedicatedFlowKinds: [...V7_REMOTE_COMMAND_INBOX_DEDICATED_FLOW_KINDS],
    }),
  };
}

export default createV7RemoteRuntime;
