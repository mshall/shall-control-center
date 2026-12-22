// V7 D3 — paired-device mobile transport for the real desktop remote-control runtime.
//
// This is the HTTP-facing mobile channel that w230 deliberately left out: a
// phone (same-origin loopback / host-allowed LAN address, NO relay, NO public
// internet exposure, NO TLS termination of its own) can claim a short-lived
// pairing challenge, pick up the one-time device credential after the desktop
// owner confirms, and then use its own scoped bearer credential.
//
// Security boundary (pinned by apps/local-runtime/test/v7-mobile-transport.test.js):
//   * the owner session cookie is NEVER consulted by any function in this file;
//     callers pass only the device bearer credential;
//   * a device credential is resolved through v7RemoteRuntime's replayed
//     credential-id map and validated against the pure core on every request;
//   * the phone's pairing identity is the possession of the single-use pairing
//     challenge (server-built `mobile-pairing` context, not a body field);
//   * the raw device credential is delivered to the phone exactly once through a
//     short-lived claim-session token (only its SHA-256 is persisted). The
//     in-memory delivery envelope is not written to disk: a host restart between
//     desktop confirm and phone pickup loses that one-time delivery (the owner
//     revokes and pairs again) — fail closed, never re-issue silently;
//   * every command / view / scope rule is enforced by the unchanged pure core
//     through the same journaled v7RemoteRuntime.service used by the desktop
//     API (no second RemoteControlService, no parallel state).
//
// There is no push provider, WebSocket/SSE stream, TURN, Tailscale or WireGuard
// integration here: the phone polls/syncs over same-origin HTTP and the page's
// service worker never caches API responses. Off-LAN use is NOT verified.

import { createHash, randomBytes as nodeRandomBytes, timingSafeEqual } from 'node:crypto';
import {
  RemoteControlError,
  REMOTE_SCOPE_LIST,
  REMOTE_SCOPE_DESCRIPTIONS,
  COMMAND_KINDS,
  COMMAND_KIND_LIST,
  COMMAND_SCOPE,
  EMERGENCY_STOP_HONESTY,
  redactSecrets,
  redactSecretsDeep,
} from '../../../packages/shall-remote/src/remoteControl.js';
import { V7_REMOTE_EMERGENCY_CONTROL } from './v7RemoteRuntime.js';

export const V7_REMOTE_MOBILE_STATE_KEY = 'v7.remoteMobile.state.v1';
export const V7_REMOTE_MOBILE_STATE_SCHEMA = 'shall.v7RemoteMobile.state.v1';
export const V7_REMOTE_MOBILE_STATE_VERSION = 1;
export const V7_REMOTE_MOBILE_API_BASE = '/api/v1/remote-mobile';
export const V7_REMOTE_MOBILE_PAGE = '/remote/';
export const V7_REMOTE_MOBILE_TRANSPORT = 'same-origin-http-loopback-lan';

const DEFAULT_CLAIM_SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_CLAIM_SESSIONS = 64;

export class RemoteMobileError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'RemoteMobileError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isoOf = (ms) => new Date(ms).toISOString();
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const sameHex = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try { return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')); } catch { return false; }
};
const tokenHash = (token) => sha256Hex(`shall-mobile-claim-session:v1:${token}`);

function sanitizeRecord(session) {
  return {
    sessionId: session.sessionId,
    pairingId: session.pairingId,
    tokenHash: session.tokenHash,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    status: session.status,
    deviceFingerprint: session.deviceFingerprint ?? null,
    identitySubject: session.identitySubject ?? null,
    requestedScopes: Array.isArray(session.requestedScopes) ? session.requestedScopes : [],
    confirmedAt: session.confirmedAt ?? null,
    credentialId: session.credentialId ?? null,
    deviceId: session.deviceId ?? null,
    credentialExpiresAt: session.credentialExpiresAt ?? null,
    collectedAt: session.collectedAt ?? null,
  };
}

/** Public transport honesty block; never claims TLS, relay, push or off-LAN proof. */
export function remoteMobileTransportInfo() {
  return {
    state: 'wired_local_loopback_lan_http',
    kind: V7_REMOTE_MOBILE_TRANSPORT,
    phonePage: V7_REMOTE_MOBILE_PAGE,
    apiBase: V7_REMOTE_MOBILE_API_BASE,
    relay: 'not_configured',
    pushProvider: 'not_configured',
    tls: false,
    publicInternetExposure: 'not_supported_by_this_slice',
    tailscale: 'not_configured',
    wireguard: 'not_configured',
    offLanVerified: false,
    ownerCookieAccepted: false,
    pairedMobileUsesOwnerCookie: false,
    credentialHeader: 'Authorization: Bearer <device-credential>',
    pairingChannel: 'single-use ephemeral code claimed by the phone; desktop-owner confirm; one-time credential pickup bound to a short-lived claim session',
    networkScope: 'the existing host/origin/cross-site fences remain; loopback by default, LAN requires SHALL_ALLOWED_HOSTS',
    statement: 'Local loopback/LAN HTTP fixture only. No TLS, relay, push, Tailscale/WireGuard, public internet exposure or off-LAN verification is provided.',
  };
}

/**
 * Create the paired-device transport over an existing v7RemoteRuntime.
 *
 * Required options:
 *   runtime — the SAME createV7RemoteRuntime() instance the owner API uses
 *   db      — SQLite handle (only the existing workforce_settings KV is used)
 * Optional:
 *   goals, ownerUserId — safe read-only queue/goal data for the view snapshot
 *   now                — injected clock (the app passes the same v7 clock)
 *   config             — { claimSessionTtlMs?, maxClaimSessions? }
 */
export function createV7RemoteMobile(options = {}) {
  const runtime = options.runtime;
  if (!runtime || typeof runtime !== 'object' || !runtime.service || typeof runtime.withAuthContext !== 'function'
    || typeof runtime.credentialIdForSecret !== 'function') {
    throw new RemoteMobileError('mobile_invalid_options', 'createV7RemoteMobile requires the v7RemoteRuntime instance', 500);
  }
  const db = options.db;
  if (!db || typeof db.prepare !== 'function') {
    throw new RemoteMobileError('mobile_invalid_options', 'createV7RemoteMobile requires the SQLite store handle', 500);
  }
  const goals = options.goals ?? null;
  const ownerUserId = typeof options.ownerUserId === 'string' ? options.ownerUserId : null;
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const readNowMs = () => {
    let value;
    try { value = nowFn(); } catch { throw new RemoteMobileError('mobile_invalid_clock', 'the injected clock threw', 500); }
    const ms = value instanceof Date ? value.getTime()
      : typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms)) throw new RemoteMobileError('mobile_invalid_clock', 'the injected clock returned an invalid time', 500);
    return ms;
  };
  const config = isRecord(options.config) ? options.config : {};
  const claimSessionTtlMs = Number.isFinite(config.claimSessionTtlMs)
    ? Math.min(60 * 60 * 1000, Math.max(60 * 1000, Math.floor(config.claimSessionTtlMs)))
    : DEFAULT_CLAIM_SESSION_TTL_MS;
  const maxClaimSessions = Number.isInteger(config.maxClaimSessions)
    ? Math.min(512, Math.max(4, config.maxClaimSessions)) : MAX_CLAIM_SESSIONS;

  // -------------------------------------------------------------------------
  // Claim-session sidecar state (existing workforce_settings KV, no migration).
  // Only SHA-256 of the claim token and non-secret pairing metadata are
  // persisted. `envelope` (the one-time raw credential, held in memory only)
  // is deliberately stripped before every write.
  // -------------------------------------------------------------------------
  let unavailable = null;
  let doc = { schema: V7_REMOTE_MOBILE_STATE_SCHEMA, version: V7_REMOTE_MOBILE_STATE_VERSION, updatedAt: null, sessions: [] };
  try {
    const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_REMOTE_MOBILE_STATE_KEY);
    if (row) {
      const parsed = JSON.parse(row.value_json);
      if (!isRecord(parsed) || parsed.schema !== V7_REMOTE_MOBILE_STATE_SCHEMA
        || parsed.version !== V7_REMOTE_MOBILE_STATE_VERSION || !Array.isArray(parsed.sessions)) {
        unavailable = new RemoteMobileError('mobile_state_unreadable',
          'persisted mobile-transport state is unreadable or has an unexpected schema; refusing to reset it', 503);
      } else {
        doc = { schema: parsed.schema, version: parsed.version, updatedAt: parsed.updatedAt ?? null,
          sessions: parsed.sessions.filter(isRecord).map((entry) => ({ ...entry, envelope: null })) };
      }
    }
  } catch (error) {
    unavailable = new RemoteMobileError('mobile_state_unreadable',
      `mobile-transport state could not be read: ${error?.message ?? 'store error'}`, 503);
  }

  const requireState = () => { if (unavailable) throw unavailable; };
  const persist = () => {
    requireState();
    doc.updatedAt = isoOf(readNowMs());
    const persisted = JSON.stringify({
      schema: V7_REMOTE_MOBILE_STATE_SCHEMA,
      version: V7_REMOTE_MOBILE_STATE_VERSION,
      updatedAt: doc.updatedAt,
      sessions: doc.sessions.map(sanitizeRecord),
    });
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(V7_REMOTE_MOBILE_STATE_KEY, persisted, doc.updatedAt);
  };
  const prune = () => {
    const at = readNowMs();
    const kept = doc.sessions.filter((session) => at < Date.parse(session.expiresAt));
    const changed = kept.length !== doc.sessions.length;
    doc.sessions = kept;
    return changed;
  };

  // -------------------------------------------------------------------------
  // Phone pairing: claim → desktop confirm (delivered by app.js) → collect once.
  // -------------------------------------------------------------------------
  const activeClaimSessions = () => doc.sessions.filter((session) => session.status === 'awaiting_confirmation'
    || session.status === 'confirmed');

  function claim({ body, clientKey } = {}) {
    requireState();
    const src = isRecord(body) ? body : {};
    if ((typeof src.qrPayload === 'string' && src.qrPayload) === (typeof src.manualCode === 'string' && src.manualCode)) {
      throw new RemoteMobileError('invalid_input', 'Provide exactly one pairing proof: qrPayload or manualCode.', 400);
    }
    if (!isRecord(src.device)) {
      throw new RemoteMobileError('invalid_device', 'device { name, platform } is required.', 400);
    }
    const cleanClientKey = typeof clientKey === 'string' && clientKey.trim() ? clientKey.trim().slice(0, 200) : 'anonymous';
    if (prune()) persist();
    if (activeClaimSessions().length >= maxClaimSessions) {
      throw new RemoteMobileError('mobile_session_capacity', 'Too many active mobile pairing sessions; wait for them to expire.', 429);
    }
    const proof = typeof src.qrPayload === 'string' && src.qrPayload
      ? { qrPayload: src.qrPayload } : { manualCode: src.manualCode };
    if (typeof src.pairingId === 'string' && src.pairingId) proof.pairingId = src.pairingId;
    // The identity is built server-side: the phone proved possession of the
    // single-use challenge and nothing else. Body identity/actor fields are ignored.
    const identity = { bridge: 'mobile-pairing-challenge' };
    const claimed = runtime.withAuthContext(
      { kind: 'mobile-pairing', mobilePairing: true },
      () => runtime.service.claimPairing({ ...proof, identity, device: src.device, clientKey: cleanClientKey }),
    );
    const token = nodeRandomBytes(32).toString('base64url');
    const at = readNowMs();
    const expiresAtMs = at + claimSessionTtlMs;
    const session = {
      sessionId: `mps_${nodeRandomBytes(8).toString('hex')}`,
      pairingId: claimed.pairingId,
      tokenHash: tokenHash(token),
      createdAt: isoOf(at),
      expiresAt: isoOf(expiresAtMs),
      status: 'awaiting_confirmation',
      deviceFingerprint: claimed.deviceFingerprint,
      identitySubject: claimed.identity?.subject ?? null,
      requestedScopes: [...(claimed.requestedScopes ?? [])],
      confirmedAt: null,
      credentialId: null,
      deviceId: null,
      credentialExpiresAt: null,
      collectedAt: null,
      envelope: null,
    };
    doc.sessions.push(session);
    persist();
    return {
      claim: {
        pairingId: claimed.pairingId,
        hostId: claimed.hostId,
        status: claimed.status,
        requestedScopes: [...claimed.requestedScopes],
        device: claimed.device,
        identity: claimed.identity,
        deviceFingerprint: claimed.deviceFingerprint,
        claimedAt: claimed.claimedAt,
        expiresAt: claimed.expiresAt,
        desktopConfirmationRequired: true,
      },
      claimSession: {
        token,
        expiresAt: session.expiresAt,
        credentialPickupOnce: true,
        note: 'Short-lived claim-session token (not a device credential). Poll /pairings/collect until the desktop owner confirms; the device credential is returned exactly once.',
      },
    };
  }

  function findSession(token) {
    if (typeof token !== 'string' || !token) return null;
    const hash = tokenHash(token);
    return doc.sessions.find((session) => sameHex(session.tokenHash, hash)) ?? null;
  }

  function sessionStatus({ token } = {}) {
    requireState();
    const session = findSession(token);
    if (!session) throw new RemoteMobileError('pairing_session_not_found', 'Unknown pairing session. Start pairing again on the phone.', 404);
    const expired = readNowMs() >= Date.parse(session.expiresAt);
    let status = 'awaiting_desktop_confirmation';
    if (expired) status = 'expired';
    else if (session.status === 'awaiting_confirmation') status = 'awaiting_desktop_confirmation';
    else if (session.status === 'collected') status = 'collected';
    else if (session.status === 'abandoned') status = 'abandoned';
    else if (session.status === 'confirmed') status = session.envelope ? 'credential_ready' : 'delivery_lost';
    return {
      pairingId: session.pairingId, status, expiresAt: session.expiresAt,
      requestedScopes: [...session.requestedScopes],
      deviceFingerprint: session.deviceFingerprint, identitySubject: session.identitySubject,
      credentialId: session.credentialId ?? null,
    };
  }

  function collect({ token } = {}) {
    requireState();
    const session = findSession(token);
    if (!session) throw new RemoteMobileError('pairing_session_not_found', 'Unknown pairing session. Start pairing again on the phone.', 404);
    if (readNowMs() >= Date.parse(session.expiresAt)) {
      throw new RemoteMobileError('pairing_session_expired', 'This pairing session expired before pickup. Start pairing again.', 410);
    }
    if (session.status === 'collected') {
      throw new RemoteMobileError('pairing_session_used', 'The device credential was already picked up once; it cannot be retrieved again.', 410);
    }
    if (session.status === 'abandoned') {
      throw new RemoteMobileError('pairing_session_abandoned', 'This pairing session was abandoned on the phone.', 410);
    }
    if (session.status === 'awaiting_confirmation') {
      return { status: 'awaiting_desktop_confirmation', awaiting: true, pairingId: session.pairingId, expiresAt: session.expiresAt, requestedScopes: [...session.requestedScopes] };
    }
    if (!session.envelope) {
      throw new RemoteMobileError('pairing_delivery_lost',
        'The desktop confirmed after the host restarted, so the one-time credential delivery was lost. Revoke the device on the desktop and pair again.', 410);
    }
    let credentialView = null;
    try { credentialView = runtime.service.getCredentialView(session.credentialId); } catch { credentialView = null; }
    if (!credentialView || credentialView.state !== 'active') {
      const code = credentialView?.state === 'revoked' ? 'credential_revoked' : 'credential_expired';
      session.envelope = null;
      session.status = 'collected';
      session.collectedAt = isoOf(readNowMs());
      persist();
      throw new RemoteControlError(code, 'The paired credential is no longer active; the device must pair again.');
    }
    const envelope = session.envelope;
    // One-time pickup: consume before returning so a replay/concurrent call cannot re-read it.
    session.envelope = null;
    session.status = 'collected';
    session.collectedAt = isoOf(readNowMs());
    persist();
    return {
      status: 'paired',
      credential: envelope.credential,
      credentialType: 'device',
      credentialId: envelope.credentialId,
      deviceId: envelope.deviceId,
      scopes: [...envelope.scopes],
      approvalScopeIds: [...envelope.approvalScopeIds],
      credentialExpiresAt: envelope.credentialExpiresAt,
      hostId: runtime.hostId,
      credentialShownOnce: true,
      note: 'This device credential is shown once. The page keeps it in sessionStorage only (not localStorage); closing the tab or app requires pairing again.',
    };
  }

  function abandon({ token } = {}) {
    requireState();
    const session = findSession(token);
    if (!session) throw new RemoteMobileError('pairing_session_not_found', 'Unknown pairing session.', 404);
    if (session.status === 'awaiting_confirmation') {
      session.status = 'abandoned';
      session.envelope = null;
      persist();
    }
    return {
      abandoned: true, pairingId: session.pairingId,
      note: session.status === 'confirmed'
        ? 'The desktop had already confirmed this pairing; the device credential stays active until the owner revokes it.' : 'No credential was issued.',
    };
  }

  /** True when a live phone claim is waiting for this pairing's desktop confirm. */
  function hasAwaitingClaim(pairingId) {
    requireState();
    if (prune()) persist();
    return doc.sessions.some((session) => session.pairingId === pairingId
      && session.status === 'awaiting_confirmation' && readNowMs() < Date.parse(session.expiresAt));
  }

  /**
   * Called by app.js after the pure core's confirmPairing succeeded. The raw
   * credential is kept in memory only inside this claim session until the phone
   * collects it once. Returns `{ mobileClaim: false }` for owner-bridged claims
   * (the desktop response keeps its existing raw-credential contract there).
   */
  function deliverCredential(confirmation) {
    requireState();
    const pairingId = isRecord(confirmation) ? confirmation.pairingId : null;
    if (typeof pairingId !== 'string' || typeof confirmation?.credential !== 'string') {
      return { mobileClaim: false };
    }
    const session = doc.sessions.find((entry) => entry.pairingId === pairingId
      && entry.status === 'awaiting_confirmation' && readNowMs() < Date.parse(entry.expiresAt));
    if (!session) return { mobileClaim: false };
    session.status = 'confirmed';
    session.confirmedAt = isoOf(readNowMs());
    session.credentialId = confirmation.credentialId ?? null;
    session.deviceId = confirmation.deviceId ?? null;
    session.credentialExpiresAt = confirmation.expiresAt ?? null;
    session.envelope = {
      credential: confirmation.credential,
      credentialId: confirmation.credentialId,
      deviceId: confirmation.deviceId,
      scopes: Array.isArray(confirmation.scopes) ? [...confirmation.scopes] : [],
      approvalScopeIds: Array.isArray(confirmation.approvalScopeIds) ? [...confirmation.approvalScopeIds] : [],
      credentialExpiresAt: confirmation.expiresAt ?? null,
    };
    persist();
    return { mobileClaim: true, sessionId: session.sessionId, expiresAt: session.expiresAt,
      delivery: 'credential held for one-time pickup by the claiming phone (not returned to the desktop)' };
  }

  // -------------------------------------------------------------------------
  // Device credential authentication (bearer only — no cookie input exists).
  // -------------------------------------------------------------------------
  function credentialRecord(credential) {
    if (typeof credential !== 'string' || credential.length === 0 || credential.length > 500) {
      throw new RemoteMobileError('mobile_credential_required',
        'A paired-device credential is required in the Authorization: Bearer header.', 401);
    }
    let credentialId = null;
    try { credentialId = runtime.credentialIdForSecret(credential); } catch { credentialId = null; }
    if (!credentialId) {
      throw new RemoteMobileError('credential_invalid', 'Unknown device credential.', 401);
    }
    let view;
    try { view = runtime.service.getCredentialView(credentialId); } catch (error) {
      if (error instanceof RemoteControlError) throw error;
      throw new RemoteMobileError('credential_invalid', 'Unknown device credential.', 401);
    }
    return { credentialId, view };
  }

  function requireActiveCredential(credential) {
    const auth = credentialRecord(credential);
    if (auth.view.state === 'revoked') {
      throw new RemoteControlError('credential_revoked', 'This device credential was revoked. Revocation applies immediately to open connections.');
    }
    if (auth.view.state === 'expired') {
      throw new RemoteControlError('credential_expired', 'This device credential has expired. Pair the device again.');
    }
    return auth;
  }

  function requireOwnedConnection(credential, connectionId) {
    const auth = requireActiveCredential(credential);
    if (typeof connectionId !== 'string' || !connectionId) {
      throw new RemoteMobileError('connection_id_required', 'connectionId is required for this device session.', 400);
    }
    let connection;
    try { connection = runtime.service.getConnection(connectionId); } catch (error) {
      if (error?.code === 'connection_not_found') {
        throw new RemoteMobileError('connection_not_found', 'Unknown mobile connection.', 404);
      }
      throw error;
    }
    // Connections are device-bound; a credential can only ever address its own
    // device's connection ids. Foreign ids are indistinguishable from unknown.
    if (connection.deviceId !== auth.view.deviceId) {
      throw new RemoteMobileError('connection_not_found', 'Unknown mobile connection.', 404);
    }
    return { ...auth, connection };
  }

  const sessionPayload = (auth, connection) => ({
    authenticated: true,
    active: true,
    hostId: runtime.hostId,
    credential: auth.view,
    connection,
    scopes: [...auth.view.scopes],
    approvalScopeIds: [...auth.view.approvalScopeIds],
    scopeDescriptions: Object.fromEntries(Object.entries(REMOTE_SCOPE_DESCRIPTIONS)
      .filter(([scope]) => auth.view.scopes.includes(scope))),
  });

  function openSession({ credential, connectionId } = {}) {
    const auth = requireActiveCredential(credential);
    let connection = null;
    let reused = false;
    if (typeof connectionId === 'string' && connectionId) {
      try {
        const existing = runtime.service.getConnection(connectionId);
        if (existing.deviceId === auth.view.deviceId) { connection = existing; reused = true; }
      } catch { /* unknown id → open a fresh connection for this credential */ }
    }
    if (!connection) {
      const created = runtime.service.connect({ credential });
      connection = runtime.service.getConnection(created.connectionId);
    }
    return { ...sessionPayload(auth, connection), created: !reused, reused };
  }

  /**
   * Credential state check used by the page on boot and after polling.
   * A revoked/expired credential (but NOT an unknown secret) gets an honest
   * `active:false` answer so the phone can show "revoked by desktop"; any data
   * access is still refused with 403 by every other route.
   */
  function getSession({ credential, connectionId } = {}) {
    const auth = credentialRecord(credential);
    if (auth.view.state !== 'active') {
      return {
        authenticated: true, active: false, state: auth.view.state, hostId: runtime.hostId,
        credential: auth.view, connection: null, scopes: [...auth.view.scopes],
        approvalScopeIds: [...auth.view.approvalScopeIds],
      };
    }
    let connection = null;
    if (typeof connectionId === 'string' && connectionId) {
      try {
        const existing = runtime.service.getConnection(connectionId);
        if (existing.deviceId === auth.view.deviceId) connection = existing;
      } catch { connection = null; }
    }
    return { ...sessionPayload(auth, connection) };
  }

  function closeSession({ credential, connectionId } = {}) {
    const owned = requireOwnedConnection(credential, connectionId);
    const connection = runtime.service.disconnect(connectionId, 'phone_logout');
    return { disconnected: true, connection, credentialId: owned.credentialId };
  }

  // -------------------------------------------------------------------------
  // Sync / replay / snapshot / events ack
  // -------------------------------------------------------------------------
  function sync({ credential, connectionId, lastAckSeq } = {}) {
    const owned = requireOwnedConnection(credential, connectionId);
    const input = { connectionId };
    if (lastAckSeq !== undefined) input.lastAckSeq = lastAckSeq;
    const result = runtime.service.reconnect(input);
    return {
      ...result,
      credentialId: owned.credentialId,
      deviceId: owned.view.deviceId,
      scopes: [...owned.view.scopes],
      approvalScopeIds: [...owned.view.approvalScopeIds],
    };
  }

  function ackEvents({ credential, connectionId, seq } = {}) {
    requireOwnedConnection(credential, connectionId);
    return runtime.service.acknowledgeEvents({ connectionId, seq });
  }

  function snapshot({ credential, connectionId, refresh } = {}) {
    const owned = requireOwnedConnection(credential, connectionId);
    if (!owned.view.scopes.includes('view')) {
      throw new RemoteControlError('scope_denied', "This device credential does not have the 'view' permission.",
        { requiredScope: 'view', grantedScopes: [...owned.view.scopes] });
    }
    if (refresh === true) {
      const fresh = runtime.refreshSafeSnapshot();
      return {
        sequence: fresh.sequence,
        revision: fresh.revision,
        generatedAt: fresh.generatedAt,
        refreshedAt: isoOf(readNowMs()),
        data: fresh.data,
        stale: false,
      };
    }
    return runtime.service.getSnapshot({ connectionId });
  }

  // -------------------------------------------------------------------------
  // Commands: submit_prompt / approve_scoped (and dedicated emergency-stop)
  // -------------------------------------------------------------------------
  const viewOnlyKinds = ['submit_prompt', 'approve_scoped'];

  function decorateCommand(record, view) {
    return {
      ...record,
      // executed is derived only from a host receipt for a settled 'executed' record.
      executed: view?.executed === true && record?.status === 'executed' && Boolean(record?.receipt),
      displayStatus: view?.displayStatus ?? 'not_sent',
      connected: view?.connected === true,
      viewMessage: view?.message ?? null,
      viewFound: view?.found === true,
    };
  }

  function submitCommand({ credential, connectionId, clientCommandId, kind, payload, confirmation } = {}) {
    requireOwnedConnection(credential, connectionId);
    if (!viewOnlyKinds.includes(kind)) {
      throw new RemoteControlError('command_kind_invalid',
        kind === COMMAND_KINDS.EMERGENCY_STOP
          ? 'Use POST /api/v1/remote-mobile/emergency-stop for emergency_stop.'
          : `kind must be one of ${viewOnlyKinds.join(', ')} on /commands; emergency_stop uses /emergency-stop.`);
    }
    const input = { connectionId, clientCommandId, kind, payload: payload === undefined ? {} : payload };
    if (confirmation !== undefined) input.confirmation = confirmation;
    const record = runtime.service.submitCommand(input);
    const view = runtime.service.getCommandView({ connectionId, clientCommandId });
    return { command: decorateCommand(record, view), view };
  }

  function emergencyStop({ credential, connectionId, clientCommandId, scope } = {}) {
    requireOwnedConnection(credential, connectionId);
    const payload = { scope: isRecord(scope)
      ? { ...(scope.type !== undefined ? { type: scope.type } : {}), ...(scope.id !== undefined ? { id: scope.id } : {}) }
      : scope };
    const record = runtime.service.submitCommand({
      connectionId, clientCommandId, kind: COMMAND_KINDS.EMERGENCY_STOP, payload,
    });
    const view = runtime.service.getCommandView({ connectionId, clientCommandId });
    return {
      command: decorateCommand(record, view),
      view,
      honesty: {
        remoteWakeSupported: false,
        offlineEmergencyStopGuaranteed: false,
        statement: EMERGENCY_STOP_HONESTY.statement,
      },
    };
  }

  function listCommands({ credential, connectionId, clientCommandId } = {}) {
    const owned = requireOwnedConnection(credential, connectionId);
    if (typeof clientCommandId === 'string' && clientCommandId) {
      const view = runtime.service.getCommandView({ connectionId, clientCommandId });
      const record = view.found
        ? runtime.service.listCommands({ deviceId: owned.view.deviceId }).find((item) => item.clientCommandId === clientCommandId) ?? null
        : null;
      return { command: record ? decorateCommand(record, view) : null, view, count: record ? 1 : 0 };
    }
    const records = runtime.service.listCommands({ deviceId: owned.view.deviceId });
    const commands = records.slice(-200).map((record) => {
      const view = runtime.service.getCommandView({ connectionId, clientCommandId: record.clientCommandId });
      return decorateCommand(record, view);
    });
    return { commands, count: commands.length, total: records.length };
  }

  function travelReadiness({ credential, connectionId } = {}) {
    const owned = requireOwnedConnection(credential, connectionId);
    if (!owned.view.scopes.includes('view')) {
      throw new RemoteControlError('scope_denied', "This device credential does not have the 'view' permission.",
        { requiredScope: 'view', grantedScopes: [...owned.view.scopes] });
    }
    return { ...runtime.travelReadiness(), mobileTransport: remoteMobileTransportInfo() };
  }

  // -------------------------------------------------------------------------
  // Safe read-only view data (queue + Goals progress) for the snapshot.
  // -------------------------------------------------------------------------
  function parseSteps(raw) {
    try {
      const steps = JSON.parse(raw ?? '[]');
      if (!Array.isArray(steps)) return { total: 0, completed: 0 };
      const completed = steps.filter((step) => step && typeof step === 'object'
        && ['done', 'completed'].includes(String(step.status ?? step.state ?? '').toLowerCase())).length;
      return { total: steps.length, completed };
    } catch { return { total: 0, completed: 0 }; }
  }

  function buildSnapshotData() {
    const at = isoOf(readNowMs());
    const counts = { queued: 0, running: 0, waiting: 0, completed: 0, failed: 0, blocked: 0, cancelled: 0 };
    let queueItems = [];
    let queueUnavailable = false;
    try {
      for (const row of db.prepare('SELECT status, COUNT(*) AS c FROM prompt_runs GROUP BY status').all()) {
        if (Object.prototype.hasOwnProperty.call(counts, row.status)) counts[row.status] = Number(row.c) || 0;
      }
      const rows = db.prepare(`SELECT id, prompt_text, status, priority, created_at, started_at, completed_at, updated_at, steps_json
        FROM prompt_runs ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 12`).all();
      queueItems = rows.map((row) => {
        const steps = parseSteps(row.steps_json);
        return {
          id: row.id,
          title: redactSecrets(String(row.prompt_text ?? '')).replace(/\s+/g, ' ').trim().slice(0, 140),
          status: row.status,
          priority: row.priority,
          createdAt: row.created_at ?? null,
          startedAt: row.started_at ?? null,
          completedAt: row.completed_at ?? null,
          updatedAt: row.updated_at ?? null,
          steps: steps.total > 0 ? steps : null,
        };
      });
    } catch { queueUnavailable = true; }

    let goalItems = [];
    let goalsUnavailable = false;
    try {
      if (goals && typeof goals.list === 'function' && ownerUserId) {
        const listed = goals.list({ actorId: ownerUserId });
        goalItems = (listed?.items ?? []).slice(0, 8).map((goal) => ({
          id: goal.id,
          title: redactSecrets(String(goal.title ?? '')).slice(0, 140),
          state: goal.state,
          priority: goal.priority ?? null,
          progressPercent: Number.isFinite(goal.progress?.percent) ? goal.progress.percent : null,
          criteriaVerified: goal.progress?.criteriaVerified ?? null,
          criteriaTotal: goal.progress?.criteriaTotal ?? null,
          updatedAt: goal.updatedAt ?? null,
        }));
      } else goalsUnavailable = true;
    } catch { goalsUnavailable = true; }

    return redactSecretsDeep({
      generatedAt: at,
      readOnly: true,
      queue: {
        counts, items: queueItems, total: Object.values(counts).reduce((sum, n) => sum + n, 0),
        ...(queueUnavailable ? { unavailable: true } : {}),
      },
      goals: {
        items: goalItems, count: goalItems.length,
        active: goalItems.filter((goal) => ['active', 'verifying', 'waiting', 'needs_action'].includes(goal.state)).length,
        ...(goalsUnavailable ? { unavailable: true } : {}),
      },
      note: 'Read-only queue/Goals preview for paired devices with the view scope. Prompt text is redacted and truncated; no full prompt content is exposed.',
    });
  }

  // -------------------------------------------------------------------------
  // Public transport status (no host data, no secrets).
  // -------------------------------------------------------------------------
  function status() {
    requireState();
    prune();
    return {
      service: 'shall-remote-mobile',
      schema: V7_REMOTE_MOBILE_STATE_SCHEMA,
      version: V7_REMOTE_MOBILE_STATE_VERSION,
      transport: remoteMobileTransportInfo(),
      scopes: [...REMOTE_SCOPE_LIST],
      scopeDescriptions: REMOTE_SCOPE_DESCRIPTIONS,
      commandKinds: [...COMMAND_KIND_LIST],
      commandScopes: { ...COMMAND_SCOPE },
      emergencyStopMapsTo: { ...V7_REMOTE_EMERGENCY_CONTROL },
      emergencyStopScopeTypes: ['task', 'project', 'workspace', 'account'],
      honesty: {
        remoteWakeSupported: false,
        offlineEmergencyStopGuaranteed: false,
        offLanVerified: false,
        statement: EMERGENCY_STOP_HONESTY.statement,
      },
      claimSessions: {
        active: activeClaimSessions().length,
        ttlMs: claimSessionTtlMs,
      },
    };
  }

  return {
    stateKey: V7_REMOTE_MOBILE_STATE_KEY,
    claim,
    sessionStatus,
    collect,
    abandon,
    hasAwaitingClaim,
    deliverCredential,
    openSession,
    getSession,
    closeSession,
    sync,
    ackEvents,
    snapshot,
    submitCommand,
    emergencyStop,
    listCommands,
    travelReadiness,
    buildSnapshotData,
    status,
    transportInfo: remoteMobileTransportInfo,
    get unavailable() { return unavailable ? { code: unavailable.code, message: unavailable.message, status: unavailable.status } : null; },
  };
}

export default createV7RemoteMobile;

