import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RemoteControlService,
  RemoteControlError,
  MobileRemoteClient,
  REMOTE_SCOPES,
  REMOTE_SCOPE_LIST,
  FULL_ADMIN_SCOPE,
  COMMAND_KINDS,
  COMMAND_DISPLAY_STATUS,
  PAIRING_STATUS,
  parsePairingQr,
  redactSecrets,
  redactSecretsDeep,
  redactForLog,
  redactPushNotification,
  evaluateTravelReadiness,
  assertTravelReadinessReport,
  serializeTravelReadinessReport,
  TRAVEL_READINESS_STATUS,
  TRAVEL_READINESS_CHECK_KEYS,
  TRAVEL_READINESS_FORMAT,
  TRAVEL_READINESS_DEFAULTS,
  EMERGENCY_STOP_HONESTY,
} from '../src/remoteControl.js';


// ---------------------------------------------------------------------------
// Deterministic fixtures
// ---------------------------------------------------------------------------

const T0 = '2026-12-22T10:00:00.000Z';
const FULL_SCOPES = ['view', 'submit_prompts', 'approve_scoped', 'emergency_stop'];

function createClock(start = T0) {
  let ms = Date.parse(start);
  return {
    now: () => ms,
    advance(deltaMs) { ms += deltaMs; return ms; },
    at(value) { ms = typeof value === 'number' ? value : Date.parse(value); return ms; },
    ms: () => ms,
  };
}

function deterministicIds() {
  let n = 0;
  return (prefix) => `${prefix}-${++n}`;
}

function deterministicBytes() {
  let c = 1;
  return (length) => {
    const buf = Buffer.alloc(length);
    for (let i = 0; i < length; i += 1) buf[i] = ((c++) * 73 + 41) % 251 + 1;
    return buf;
  };
}

let claimSequence = 0;

function makeService({ config = {}, clock = createClock(), ...rest } = {}) {
  const svc = new RemoteControlService({
    now: clock.now,
    idFactory: deterministicIds(),
    randomBytes: deterministicBytes(),
    hostId: 'host-fixture',
    verifyIdentity: ({ identity }) => (identity && identity.proof === 'identity-ok'
      ? { verified: true, subject: identity.subject, provider: identity.provider ?? 'google' }
      : { verified: false }),
    verifyStrongConfirmation: ({ confirmation }) => confirmation.proof === 'passkey-ok',
    ...rest,
    config: { pairingClaimsPerWindow: 100, commandsPerWindow: 100, approvalsPerWindow: 100, ...config },
  });
  return { svc, clock };
}

function pair(svc, {
  scopes = [...FULL_SCOPES],
  approvalScopeIds = ['project:p1'],
  desktopActorId = 'desktop-owner',
  desktopUserId = 'user-1',
  identity = { proof: 'identity-ok', subject: 'owner@example.invalid', provider: 'google' },
  device = { name: 'Shall Phone', platform: 'ios', appVersion: '7.0' },
} = {}) {
  const challenge = svc.beginPairing({ desktopUserId, desktopActorId, scopes });
  const claim = svc.claimPairing({
    qrPayload: challenge.qrPayload, identity, device, clientKey: `pair-client-${++claimSequence}`,
  });
  const grant = svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId,
    deviceFingerprint: claim.deviceFingerprint,
    identitySubject: claim.identity.subject,
    scopes,
    ...(scopes.includes(REMOTE_SCOPES.APPROVE_SCOPED) ? { approvalScopeIds } : {}),
  });
  return { challenge, claim, grant };
}

function connect(svc, grant) {
  return svc.connect({ credential: grant.credential });
}

function errorCode(code) {
  return (error) => {
    assert.ok(error instanceof RemoteControlError, `expected RemoteControlError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  };
}

const minutesAgo = (minutes, base = T0) => new Date(Date.parse(base) - minutes * 60_000).toISOString();
const minutesFromNow = (minutes, base = T0) => new Date(Date.parse(base) + minutes * 60_000).toISOString();

// ---------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------

test('pairing: short-lived challenge, manual fallback, single use, no permanent secret in QR', () => {
  const { svc, clock } = makeService();
  const challenge = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: FULL_SCOPES });

  assert.equal(challenge.status, PAIRING_STATUS.PENDING);
  assert.match(challenge.manualCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(challenge.expiresAt, new Date(clock.ms() + 5 * 60_000).toISOString());
  assert.equal(challenge.desktopConfirmationRequired, true);
  assert.equal(challenge.ephemeral.singleUse, true);
  assert.equal(challenge.ephemeral.containsPermanentSecret, false);
  assert.match(challenge.qrPayload, /^shall-remote:\/\/pair\?/);

  const parsed = parsePairingQr(challenge.qrPayload);
  assert.equal(parsed.hostId, 'host-fixture');
  assert.equal(parsed.pairingId, challenge.pairingId);
  assert.ok(parsed.token.length >= 32);
  assert.notEqual(parsed.token, challenge.pairingId);
  assert.equal(challenge.qrPayload.includes(challenge.manualCode.replace('-', '')), false);
  assert.equal(challenge.qrPayload.includes(FULL_ADMIN_SCOPE), false);

  // Manual fallback: human-typed, case/dash-insensitive.
  const claimed = svc.claimPairing({
    manualCode: ` ${challenge.manualCode.toLowerCase().replace('-', ' ')} `,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid', provider: 'google' },
    device: { name: 'Shall Phone', platform: 'ios', appVersion: '7.0' },
    clientKey: 'manual-client',
  });
  assert.equal(claimed.status, PAIRING_STATUS.CLAIMED);
  assert.match(claimed.deviceFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(claimed.desktopConfirmationRequired, true);
  assert.equal(claimed.identity.provider, 'google');

  // Single-use: neither QR nor manual code can claim again.
  assert.throws(() => svc.claimPairing({
    qrPayload: challenge.qrPayload,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Shall Phone', platform: 'ios' },
    clientKey: 'second-client',
  }), errorCode('pairing_already_claimed'));
  assert.throws(() => svc.claimPairing({
    manualCode: challenge.manualCode,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Shall Phone', platform: 'ios' },
    clientKey: 'third-client',
  }), errorCode('pairing_already_claimed'));

  const grant = svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: claimed.deviceFingerprint,
    identitySubject: 'owner@example.invalid',
    scopes: FULL_SCOPES,
    approvalScopeIds: ['project:p1'],
  });
  assert.equal(grant.fullAdminGranted, false);
  assert.equal(grant.credentialShownOnce, true);
  assert.deepEqual(grant.scopes, FULL_SCOPES);
  assert.equal(grant.deviceId, claimed.deviceFingerprint ? grant.deviceId : grant.deviceId);

  // The QR payload is ephemeral and never gains the issued credential.
  assert.equal(challenge.qrPayload.includes(grant.credential), false);
  assert.equal(grant.credential.length >= 32, true);

  // Second confirmation never re-issues a credential.
  assert.throws(() => svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: claimed.deviceFingerprint,
    identitySubject: 'owner@example.invalid',
  }), errorCode('pairing_already_confirmed'));

  // Public views and audit never expose raw secrets or hashes.
  const pairingView = svc.getPairing(challenge.pairingId);
  assert.equal(JSON.stringify(pairingView).includes(grant.credential), false);
  assert.equal(JSON.stringify(pairingView).includes(parsed.token), false);
  assert.equal('qrTokenHash' in pairingView, false);
  assert.equal('manualCodeHash' in pairingView, false);
  const devicesJson = JSON.stringify(svc.listDevices());
  assert.equal(devicesJson.includes(grant.credential), false);
  assert.equal(devicesJson.includes('credentialHash'), false);
  const auditJson = JSON.stringify(svc.getAuditLog());
  assert.equal(auditJson.includes(grant.credential), false);
  assert.equal(auditJson.includes(parsed.token), false);
  assert.equal(auditJson.includes(challenge.manualCode.replace('-', '')), false);
  assert.equal(auditJson.includes('identity-ok'), false);

  // A second pairing cannot reuse a credential hash or overwrite the first device.
  const second = pair(svc);
  assert.notEqual(second.grant.credential, grant.credential);
  assert.equal(svc.listDevices().length, 2);
  assert.equal(svc.stats().secretStorage.rawCredentialReturnedOnce, true);
});

test('pairing: challenge expires before claim and before confirmation; expired state is reported', () => {
  const { svc, clock } = makeService({ config: { pairingTtlMs: 60_000 } });

  const unused = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  clock.advance(60_001);
  assert.throws(() => svc.claimPairing({
    qrPayload: unused.qrPayload,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'android' },
    clientKey: 'expired-claim',
  }), errorCode('pairing_expired'));
  assert.equal(svc.getPairing(unused.pairingId).status, PAIRING_STATUS.EXPIRED);

  const claimed = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  const claim = svc.claimPairing({
    manualCode: claimed.manualCode,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'android' },
    clientKey: 'expiring-claim',
  });
  clock.advance(60_001);
  assert.throws(() => svc.confirmPairing({
    pairingId: claimed.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: claim.deviceFingerprint,
    identitySubject: 'owner@example.invalid',
    scopes: ['view'],
  }), errorCode('pairing_expired'));
  assert.equal(svc.getPairing(claimed.pairingId).status, PAIRING_STATUS.EXPIRED);

  // Expiry is lazy but reported by sweepExpired as well.
  const sweep = svc.sweepExpired();
  assert.equal(sweep.expiredPairings, 0);
  assert.equal(svc.stats().pendingPairings, 0);
});

test('pairing: host, token, manual-code, actor, device and identity mismatches fail closed', () => {
  const { svc } = makeService();
  const otherHost = makeService({ hostId: 'host-other' }).svc;

  const challenge = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  assert.throws(() => otherHost.claimPairing({
    qrPayload: challenge.qrPayload,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' },
    clientKey: 'other-host-client',
  }), errorCode('pairing_host_mismatch'));
  assert.throws(() => svc.claimPairing({
    qrPayload: 'not a pairing link',
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' },
    clientKey: 'bad-qr-client',
  }), errorCode('qr_invalid'));

  const parsed = parsePairingQr(challenge.qrPayload);
  const tampered = challenge.qrPayload.replace(parsed.token, `${parsed.token.slice(0, -1)}x`);
  assert.throws(() => svc.claimPairing({
    qrPayload: tampered,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' },
    clientKey: 'bad-token-client',
  }), errorCode('pairing_token_invalid'));

  assert.throws(() => svc.claimPairing({
    manualCode: 'AAAA-AAAA',
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' },
    clientKey: 'bad-manual-client',
  }), errorCode('pairing_code_invalid'));

  // Bad identity proof: the challenge stays pending for an honest retry.
  assert.throws(() => svc.claimPairing({
    qrPayload: challenge.qrPayload,
    identity: { proof: 'forged', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' },
    clientKey: 'bad-identity-client',
  }), errorCode('identity_unverified'));
  assert.equal(svc.getPairing(challenge.pairingId).status, PAIRING_STATUS.PENDING);

  // Confirm before claim is a mismatch too.
  assert.throws(() => svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: 'x',
    identitySubject: 'owner@example.invalid',
  }), errorCode('pairing_not_claimed'));

  const claim = svc.claimPairing({
    qrPayload: challenge.qrPayload,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' },
    clientKey: 'mismatch-confirm-client',
  });

  assert.throws(() => svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId: 'someone-else',
    deviceFingerprint: claim.deviceFingerprint,
    identitySubject: claim.identity.subject,
  }), errorCode('desktop_actor_mismatch'));
  assert.throws(() => svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: 'not-the-fingerprint',
    identitySubject: claim.identity.subject,
  }), errorCode('device_mismatch'));
  assert.throws(() => svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: claim.deviceFingerprint,
    identitySubject: 'someone@example.invalid',
  }), errorCode('identity_mismatch'));

  // Still confirmable with exact details after the mismatched attempts.
  const grant = svc.confirmPairing({
    pairingId: challenge.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: claim.deviceFingerprint,
    identitySubject: claim.identity.subject,
    scopes: ['view'],
  });
  assert.equal(grant.scopes.length, 1);

  // Wrong device details on the mobile claim produce a distinct fingerprint that
  // the desktop confirmation cannot accept.
  const challenge2 = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  const claim2 = svc.claimPairing({
    manualCode: challenge2.manualCode,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Different Phone', platform: 'android' },
    clientKey: 'different-device-client',
  });
  assert.notEqual(claim2.deviceFingerprint, claim.deviceFingerprint);
  assert.throws(() => svc.confirmPairing({
    pairingId: challenge2.pairingId,
    desktopActorId: 'desktop-owner',
    deviceFingerprint: claim.deviceFingerprint,
    identitySubject: claim2.identity.subject,
  }), errorCode('device_mismatch'));
});

test('pairing: missing identity verifier fails closed; manual-code brute force locks the challenge', () => {
  const { svc } = makeService({ verifyIdentity: undefined });
  const challenge = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  assert.throws(() => svc.claimPairing({
    qrPayload: challenge.qrPayload,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' },
    clientKey: 'no-verifier-client',
  }), errorCode('identity_verifier_missing'));

  const { svc: guarded } = makeService({ config: { manualMaxAttempts: 2 } });
  const c2 = guarded.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  assert.throws(() => guarded.claimPairing({
    manualCode: 'AAAA-AAAA', pairingId: c2.pairingId,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' }, clientKey: 'lock-client-1',
  }), (error) => error.code === 'pairing_code_invalid' && error.details.attemptsRemaining === 1);
  assert.throws(() => guarded.claimPairing({
    manualCode: 'AAAA-AAAA', pairingId: c2.pairingId,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' }, clientKey: 'lock-client-2',
  }), errorCode('pairing_locked'));
  assert.equal(guarded.getPairing(c2.pairingId).status, PAIRING_STATUS.LOCKED);
  assert.equal(guarded.getPairing(c2.pairingId).manualAttemptsRemaining, 0);
  assert.throws(() => guarded.claimPairing({
    manualCode: c2.manualCode, pairingId: c2.pairingId,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' }, clientKey: 'lock-client-3',
  }), errorCode('pairing_locked'));
});

// ---------------------------------------------------------------------------
// Scopes, full admin, revocation
// ---------------------------------------------------------------------------

test('scopes: four independent permissions; Full Admin is never grantable or inherited', () => {
  const { svc } = makeService();
  assert.equal(REMOTE_SCOPE_LIST.includes(FULL_ADMIN_SCOPE), false);
  assert.equal(REMOTE_SCOPE_LIST.length, 4);

  assert.throws(() => svc.beginPairing({
    desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: [FULL_ADMIN_SCOPE],
  }), errorCode('scope_not_grantable'));

  // Scope escalation at confirmation is rejected.
  const ch = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  const cl = svc.claimPairing({
    manualCode: ch.manualCode,
    identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' }, clientKey: 'escalate-client',
  });
  assert.throws(() => svc.confirmPairing({
    pairingId: ch.pairingId, desktopActorId: 'desktop-owner',
    deviceFingerprint: cl.deviceFingerprint, identitySubject: cl.identity.subject,
    scopes: ['view', REMOTE_SCOPES.SUBMIT_PROMPTS],
  }), errorCode('scope_not_requested'));
  assert.throws(() => svc.confirmPairing({
    pairingId: ch.pairingId, desktopActorId: 'desktop-owner',
    deviceFingerprint: cl.deviceFingerprint, identitySubject: cl.identity.subject,
    scopes: [FULL_ADMIN_SCOPE],
  }), errorCode('scope_not_grantable'));

  // View-only: can read, cannot mutate.
  {
    const { svc: s } = makeService();
    const { grant } = pair(s, { scopes: ['view'] });
    const conn = connect(s, grant);
    assert.equal(s.getSnapshot({ connectionId: conn.connectionId }).stale, false);
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'v1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'hi' } }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'v2', kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'a', scopeId: 'project:p1' } }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'v3', kind: COMMAND_KINDS.EMERGENCY_STOP, payload: { scope: { type: 'task', id: 't1' } } }), errorCode('scope_denied'));
    assert.equal(s.listCommands({ deviceId: grant.deviceId }).length, 0);
  }

  // Submit-only: cannot view, approve or stop.
  {
    const { svc: s } = makeService();
    const { grant } = pair(s, { scopes: ['submit_prompts'] });
    const conn = connect(s, grant);
    const accepted = s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'p1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'hello' } });
    assert.equal(accepted.status, 'pending');
    assert.throws(() => s.getSnapshot({ connectionId: conn.connectionId }), errorCode('scope_denied'));
    assert.throws(() => s.acknowledgeEvents({ connectionId: conn.connectionId, seq: 0 }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'p2', kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'a', scopeId: 'project:p1' } }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'p3', kind: COMMAND_KINDS.EMERGENCY_STOP, payload: { scope: { type: 'task', id: 't1' } } }), errorCode('scope_denied'));
    // Reconnect still authenticates, but view data is withheld.
    const res = s.reconnect({ connectionId: conn.connectionId, lastAckSeq: 0 });
    assert.equal(res.viewAvailable, false);
    assert.deepEqual(res.replayed, []);
    assert.equal(res.snapshot, null);
  }

  // Approve-only: cannot view, submit or stop.
  {
    const { svc: s } = makeService();
    const { grant } = pair(s, { scopes: ['approve_scoped'], approvalScopeIds: ['project:p1'] });
    const conn = connect(s, grant);
    const approval = s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'a1', kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'approval-1', scopeId: 'project:p1' } });
    assert.equal(approval.status, 'pending');
    assert.equal(approval.confirmation, null);
    assert.throws(() => s.getSnapshot({ connectionId: conn.connectionId }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'a2', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'hi' } }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'a3', kind: COMMAND_KINDS.EMERGENCY_STOP, payload: { scope: { type: 'task', id: 't1' } } }), errorCode('scope_denied'));
  }

  // Emergency-stop-only: can stop, cannot view, submit or approve.
  {
    const { svc: s } = makeService();
    const { grant } = pair(s, { scopes: ['emergency_stop'] });
    const conn = connect(s, grant);
    const stop = s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 's1', kind: COMMAND_KINDS.EMERGENCY_STOP, payload: { scope: { type: 'task', id: 't1' } } });
    assert.equal(stop.status, 'pending');
    assert.equal(stop.executed, false);
    assert.throws(() => s.getSnapshot({ connectionId: conn.connectionId }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 's2', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'hi' } }), errorCode('scope_denied'));
    assert.throws(() => s.submitCommand({ connectionId: conn.connectionId, clientCommandId: 's3', kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'a', scopeId: 'project:p1' } }), errorCode('scope_denied'));
  }

  // No credential view ever reports Full Admin or inherits owner capability.
  for (const view of svc.listDevices()) {
    assert.equal(view.scopes.includes(FULL_ADMIN_SCOPE), false);
    assert.equal(view.fullAdminGranted, false);
  }
});

test('revocation is immediate for an open connection and every later request fails', () => {
  const { svc } = makeService();
  const { grant } = pair(svc);
  const conn = connect(svc, grant);
  assert.equal(svc.getSnapshot({ connectionId: conn.connectionId }).stale, false);

  const revoked = svc.revokeCredential({ credentialId: grant.credentialId, by: 'desktop-owner', reason: 'lost phone' });
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.alreadyRevoked, false);
  assert.deepEqual(revoked.connectionsClosed, [conn.connectionId]);
  assert.equal(svc.getConnection(conn.connectionId).state, 'disconnected');
  assert.equal(svc.getConnection(conn.connectionId).connected, false);
  assert.equal(svc.getConnection(conn.connectionId).reason, 'credential_revoked');

  assert.throws(() => svc.getSnapshot({ connectionId: conn.connectionId }), errorCode('credential_revoked'));
  assert.throws(() => svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'r1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'hi' } }), errorCode('credential_revoked'));
  assert.throws(() => svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 0 }), errorCode('credential_revoked'));
  assert.throws(() => svc.connect({ credential: grant.credential }), errorCode('credential_revoked'));

  const view = svc.listDevices().find((device) => device.credentialId === grant.credentialId);
  assert.equal(view.state, 'revoked');
  assert.ok(view.revokedAt);
  assert.equal(view.fullAdminGranted, false);

  const again = svc.revokeCredential({ credentialId: grant.credentialId });
  assert.equal(again.alreadyRevoked, true);
  assert.equal(again.revokedAt, revoked.revokedAt);
});

test('revokeDevice revokes every credential and closes every open connection', () => {
  const { svc } = makeService();
  const first = pair(svc);
  const second = pair(svc, { device: { name: 'Tablet', platform: 'android', appVersion: '7.0' } });
  const c1 = connect(svc, first.grant);
  const c2 = connect(svc, second.grant);
  const result = svc.revokeDevice({ deviceId: first.grant.deviceId, by: 'desktop-owner' });
  assert.equal(result.revoked, true);
  assert.deepEqual(result.revokedCredentialIds, [first.grant.credentialId]);
  assert.deepEqual(result.connectionsClosed, [c1.connectionId]);
  assert.throws(() => svc.getSnapshot({ connectionId: c1.connectionId }), errorCode('credential_revoked'));
  // Other device's connection is unaffected.
  assert.equal(svc.getSnapshot({ connectionId: c2.connectionId }).stale, false);
  assert.equal(second.grant.credential.length > 0, true);
  assert.throws(() => svc.revokeDevice({ deviceId: 'missing' }), errorCode('device_not_found'));
});

// ---------------------------------------------------------------------------
// Commands, dedupe, rate limits
// ---------------------------------------------------------------------------

test('commands: clientCommandId dedupe per device; conflicts rejected; acceptance is never execution', () => {
  const { svc } = makeService();
  const { grant } = pair(svc);
  const conn = connect(svc, grant);

  const command = { connectionId: conn.connectionId, clientCommandId: 'cmd-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'Run the tests' } };
  const first = svc.submitCommand(command);
  assert.equal(first.status, 'pending');
  assert.equal(first.executed, false);
  assert.equal(first.duplicate, false);
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 1);

  const duplicate = svc.submitCommand({ ...command, payload: { prompt: 'Run the tests' } });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.status, 'pending');
  assert.equal(duplicate.executed, false);
  assert.equal(duplicate.acceptedAt, first.acceptedAt);
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 1);

  assert.throws(() => svc.submitCommand({ ...command, payload: { prompt: 'Something else' } }), errorCode('client_command_id_conflict'));
  assert.throws(() => svc.submitCommand({ ...command, kind: COMMAND_KINDS.APPROVE_SCOPED }), errorCode('client_command_id_conflict'));
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 1);

  // Client ids are scoped per device, not global.
  const other = pair(svc);
  const otherConn = connect(svc, other.grant);
  const onOther = svc.submitCommand({ connectionId: otherConn.connectionId, clientCommandId: 'cmd-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'Other device' } });
  assert.equal(onOther.duplicate, false);
  assert.equal(onOther.deviceId, other.grant.deviceId);
  assert.equal(svc.listCommands().length, 2);

  // Invalid ids/kinds fail before any record exists.
  for (const badId of ['', 'has space', 'x'.repeat(161), '-leading-dash']) {
    assert.throws(() => svc.submitCommand({ ...command, clientCommandId: badId }), errorCode('command_id_invalid'));
  }
  assert.throws(() => svc.submitCommand({ ...command, clientCommandId: 'bad-kind', kind: 'full_admin' }), errorCode('command_kind_invalid'));
  assert.throws(() => svc.submitCommand({ ...command, clientCommandId: 'empty-prompt', payload: { prompt: '   ' } }), errorCode('invalid_prompt'));

  // Host receipt is the only path to executed, and it requires a receipt object.
  assert.throws(() => svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'cmd-1', outcome: 'executed' }), errorCode('receipt_required'));
  const executed = svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'cmd-1', outcome: 'executed', receipt: { hostAckId: 'ack-1' } });
  assert.equal(executed.status, 'executed');
  assert.equal(executed.executed, true);
  assert.deepEqual(executed.receipt, { hostAckId: 'ack-1' });

  const afterExecute = svc.submitCommand(command);
  assert.equal(afterExecute.duplicate, true);
  assert.equal(afterExecute.executed, true);
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 1);
  assert.equal(svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'cmd-1', outcome: 'executed', receipt: { hostAckId: 'ack-1' } }).duplicate, true);
  assert.throws(() => svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'cmd-1', outcome: 'failed' }), errorCode('command_already_settled'));
  assert.throws(() => svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'missing' }), errorCode('command_not_found'));
});

test('rate limits: pairing claims, commands and approvals are bounded; dedupe and emergency stop are not blocked', () => {
  const { svc, clock } = makeService({ config: { commandsPerWindow: 3, commandWindowMs: 60_000, pairingClaimsPerWindow: 2, pairingClaimWindowMs: 60_000, approvalsPerWindow: 1, approvalWindowMs: 60_000 } });
  const { grant } = pair(svc);
  const conn = connect(svc, grant);

  for (let i = 1; i <= 3; i += 1) {
    const res = svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: `rl-${i}`, kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: `prompt ${i}` } });
    assert.equal(res.status, 'pending');
  }
  assert.throws(() => svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'rl-4', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'one too many' } }),
    (error) => error.code === 'rate_limited' && error.details.limit === 3 && error.details.retryAfterMs > 0);

  // Dedupe happens before the limiter, so a retry returns the existing record.
  const dup = svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'rl-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'prompt 1' } });
  assert.equal(dup.duplicate, true);

  // Emergency stop is never blocked by the ordinary command limiter.
  const stop = svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'rl-stop', kind: COMMAND_KINDS.EMERGENCY_STOP, payload: { scope: { type: 'task', id: 't1' } } });
  assert.equal(stop.status, 'pending');

  clock.advance(60_001);
  const afterWindow = svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'rl-5', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'after window' } });
  assert.equal(afterWindow.status, 'pending');

  // Approvals have their own tighter limit.
  const { svc: s2, clock: c2 } = makeService({ config: { approvalsPerWindow: 1, approvalWindowMs: 60_000 } });
  const p2 = pair(s2, { scopes: ['approve_scoped'], approvalScopeIds: ['project:p1'] });
  const cn2 = connect(s2, p2.grant);
  s2.submitCommand({ connectionId: cn2.connectionId, clientCommandId: 'ap-1', kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'a1', scopeId: 'project:p1' } });
  assert.throws(() => s2.submitCommand({ connectionId: cn2.connectionId, clientCommandId: 'ap-2', kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'a2', scopeId: 'project:p1' } }), errorCode('rate_limited'));
  c2.advance(60_001);
  s2.submitCommand({ connectionId: cn2.connectionId, clientCommandId: 'ap-3', kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'a3', scopeId: 'project:p1' } });

  // Pairing claim attempts are limited per client key (wrong codes count).
  const ch = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  assert.throws(() => svc.claimPairing({ manualCode: 'AAAA-AAAA', identity: { proof: 'identity-ok', subject: 's' }, device: { name: 'P', platform: 'ios' }, clientKey: 'rl-pair' }), errorCode('pairing_code_invalid'));
  assert.throws(() => svc.claimPairing({ manualCode: 'AAAA-AAAA', identity: { proof: 'identity-ok', subject: 's' }, device: { name: 'P', platform: 'ios' }, clientKey: 'rl-pair' }), errorCode('pairing_code_invalid'));
  assert.throws(() => svc.claimPairing({ manualCode: 'AAAA-AAAA', identity: { proof: 'identity-ok', subject: 's' }, device: { name: 'P', platform: 'ios' }, clientKey: 'rl-pair' }), errorCode('rate_limited'));
  clock.advance(60_001);
  const claimed = svc.claimPairing({ manualCode: ch.manualCode, identity: { proof: 'identity-ok', subject: 's' }, device: { name: 'P', platform: 'ios' }, clientKey: 'rl-pair' });
  assert.equal(claimed.status, 'claimed');
});

// ---------------------------------------------------------------------------
// Replay, gaps, offline state
// ---------------------------------------------------------------------------

test('replay: missed events are replayed in ascending sequence order and acknowledged monotonically', () => {
  const { svc } = makeService();
  const { grant } = pair(svc);
  const conn = connect(svc, grant);
  const events = [];
  for (let i = 1; i <= 5; i += 1) events.push(svc.publishEvent({ type: `event-${i}`, payload: { i } }));
  assert.deepEqual(events.map((event) => event.seq), [1, 2, 3, 4, 5]);

  svc.disconnect(conn.connectionId, 'network-lost');
  svc.publishEvent({ type: 'event-6', payload: { i: 6 } });
  svc.publishEvent({ type: 'event-7', payload: { i: 7 } });
  svc.setSnapshot({ progress: 0.7, status: 'running' });

  const resumed = svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 2 });
  assert.equal(resumed.state, 'connected');
  assert.equal(resumed.gap, false);
  assert.equal(resumed.resyncRequired, false);
  assert.equal(resumed.fromSeq, 2);
  assert.equal(resumed.toSeq, 7);
  assert.equal(resumed.replayedCount, 5);
  assert.deepEqual(resumed.replayed.map((event) => event.seq), [3, 4, 5, 6, 7]);
  assert.deepEqual(resumed.replayed.map((event) => event.type), ['event-3', 'event-4', 'event-5', 'event-6', 'event-7']);
  assert.equal(resumed.snapshot.sequence, 7);
  assert.equal(resumed.snapshot.data.progress, 0.7);
  assert.equal(resumed.viewRefreshed, true);
  assert.equal(svc.getConnection(conn.connectionId).state, 'connected');

  const ack5 = svc.acknowledgeEvents({ connectionId: conn.connectionId, seq: 5 });
  assert.equal(ack5.acknowledgedSeq, 5);
  assert.equal(ack5.remaining, 2);
  const ackOld = svc.acknowledgeEvents({ connectionId: conn.connectionId, seq: 3 });
  assert.equal(ackOld.acknowledgedSeq, 5);
  assert.equal(ackOld.advanced, false);
  const ack7 = svc.acknowledgeEvents({ connectionId: conn.connectionId, seq: 7 });
  assert.equal(ack7.remaining, 0);

  svc.disconnect(conn.connectionId);
  const caughtUp = svc.reconnect({ connectionId: conn.connectionId });
  assert.equal(caughtUp.fromSeq, 7);
  assert.deepEqual(caughtUp.replayed, []);
  assert.equal(caughtUp.gap, false);
  assert.equal(caughtUp.snapshot.sequence, 7);

  assert.throws(() => svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 8 }), errorCode('sequence_invalid'));
  assert.throws(() => svc.acknowledgeEvents({ connectionId: conn.connectionId, seq: 99 }), errorCode('sequence_invalid'));
});

test('replay: a retention gap forces a snapshot resync instead of skipping missed events', () => {
  const { svc } = makeService({ config: { eventBufferSize: 3 } });
  const { grant } = pair(svc);
  const conn = connect(svc, grant);
  for (let i = 1; i <= 5; i += 1) svc.publishEvent({ type: 'progress', payload: { i } });
  svc.setSnapshot({ progress: 5, label: 'latest state' });

  // lastAckSeq=2 is exactly adjacent to the first retained event (seq 3): no gap.
  svc.disconnect(conn.connectionId);
  const adjacent = svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 2 });
  assert.equal(adjacent.gap, false);
  assert.deepEqual(adjacent.replayed.map((event) => event.seq), [3, 4, 5]);

  // lastAckSeq=1 needs seq 2, which was evicted: gap -> stale events dropped, snapshot supplied.
  const gapped = svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 1 });
  assert.equal(gapped.gap, true);
  assert.equal(gapped.resyncRequired, true);
  assert.deepEqual(gapped.replayed, []);
  assert.equal(gapped.replayedCount, 0);
  assert.equal(gapped.firstAvailableSeq, 3);
  assert.equal(gapped.toSeq, 5);
  assert.equal(gapped.snapshot.sequence, 5);
  assert.deepEqual(gapped.snapshot.data, { progress: 5, label: 'latest state' });
  assert.equal(gapped.viewRefreshed, true);

  // lastAckSeq=0 is also a gap; the snapshot is the only safe view.
  const zeroGap = svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 0 });
  assert.equal(zeroGap.gap, true);
  assert.deepEqual(zeroGap.replayed, []);

  svc.acknowledgeEvents({ connectionId: conn.connectionId, seq: 5 });
  const recovered = svc.reconnect({ connectionId: conn.connectionId });
  assert.equal(recovered.gap, false);
  assert.deepEqual(recovered.replayed, []);

  const audit = svc.getAuditLog();
  assert.ok(audit.some((entry) => entry.action === 'events_gap'));
});

test('offline command honesty: pending, not confirmed, never executed without a host receipt', () => {
  const { svc } = makeService();
  const { grant } = pair(svc);
  const conn = connect(svc, grant);
  const submitted = svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'offline-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'wait for me' } });
  assert.equal(submitted.status, 'pending');
  assert.equal(submitted.executed, false);

  svc.disconnect(conn.connectionId, 'network-lost');
  const disconnected = svc.getCommandView({ connectionId: conn.connectionId, clientCommandId: 'offline-1' });
  assert.equal(disconnected.found, true);
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.displayStatus, COMMAND_DISPLAY_STATUS.NOT_CONFIRMED);
  assert.equal(disconnected.executed, false);
  assert.match(disconnected.message, /not shown as executed/i);

  // A command that never reached the host is reported as not sent, not executed.
  const unknown = svc.getCommandView({ connectionId: conn.connectionId, clientCommandId: 'never-sent' });
  assert.equal(unknown.found, false);
  assert.equal(unknown.displayStatus, COMMAND_DISPLAY_STATUS.NOT_SENT);
  assert.equal(unknown.executed, false);

  // Reconnect restores the connection but does not manufacture execution.
  svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 0 });
  const pendingView = svc.getCommandView({ connectionId: conn.connectionId, clientCommandId: 'offline-1' });
  assert.equal(pendingView.displayStatus, COMMAND_DISPLAY_STATUS.PENDING_HOST_RECEIPT);
  assert.equal(pendingView.executed, false);

  // Host receipt is required to execute, and it survives a later disconnect.
  assert.throws(() => svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'offline-1', outcome: 'executed', receipt: {} }), errorCode('receipt_required'));
  const acked = svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'offline-1', outcome: 'executed', receipt: { hostAckId: 'ack-1', acceptedAt: T0 } });
  assert.equal(acked.executed, true);
  svc.disconnect(conn.connectionId);
  const confirmedView = svc.getCommandView({ connectionId: conn.connectionId, clientCommandId: 'offline-1' });
  assert.equal(confirmedView.displayStatus, COMMAND_DISPLAY_STATUS.EXECUTED);
  assert.equal(confirmedView.executed, true);
  assert.deepEqual(confirmedView.receipt, { hostAckId: 'ack-1', acceptedAt: T0 });
});

test('offline command honesty: a host confirmation published while disconnected replays as command.settled', () => {
  const { svc } = makeService();
  const { grant } = pair(svc);
  const conn = connect(svc, grant);
  svc.publishEvent({ type: 'before', payload: {} });
  svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'settle-me', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'do the thing' } });
  svc.disconnect(conn.connectionId, 'network-lost');
  const ack = svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'settle-me', outcome: 'executed', receipt: { hostExecuted: true } });
  assert.equal(ack.executed, true);

  const resumed = svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 1 });
  const settled = resumed.replayed.find((event) => event.type === 'command.settled');
  assert.ok(settled, 'the host confirmation event must be replayed');
  assert.equal(settled.payload.clientCommandId, 'settle-me');
  assert.equal(settled.payload.outcome, 'executed');
  assert.equal(settled.payload.executed, true);
  assert.deepEqual(settled.payload.receipt, { hostExecuted: true });
  const view = svc.getCommandView({ connectionId: conn.connectionId, clientCommandId: 'settle-me' });
  assert.equal(view.displayStatus, COMMAND_DISPLAY_STATUS.EXECUTED);
  assert.equal(view.executed, true);
});

// ---------------------------------------------------------------------------
// Mobile client: offline outbox, flush, reconnect, view refresh
// ---------------------------------------------------------------------------

test('mobile client: offline submissions stay queued and are never shown executed; flush dedupes on reconnect', () => {
  const { svc, clock } = makeService();
  const { grant } = pair(svc);
  svc.setSnapshot({ progress: 0.1, label: 'initial' });
  const client = new MobileRemoteClient({ service: svc, now: clock.now });

  const attached = client.attach(grant.credential);
  assert.equal(client.online, true);
  assert.equal(attached.snapshotLoaded, true);
  assert.equal(client.viewStale, false);
  assert.deepEqual(client.viewSnapshot().data, { progress: 0.1, label: 'initial' });

  const first = client.submit({ clientCommandId: 'client-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'first' } });
  assert.equal(first.status, 'pending');
  assert.equal(first.executed, false);

  client.suspend();
  assert.equal(client.online, false);
  assert.equal(client.viewStale, true);

  const offline = client.submit({ clientCommandId: 'client-2', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'queued offline' } });
  assert.equal(offline.queuedOffline, true);
  assert.equal(offline.delivered, false);
  assert.equal(offline.executed, false);
  assert.equal(offline.status, 'pending_offline');
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 1, 'offline command must not reach the host yet');

  const queuedView = client.viewCommands().find((command) => command.clientCommandId === 'client-2');
  assert.equal(queuedView.displayStatus, COMMAND_DISPLAY_STATUS.WAITING_FOR_CONNECTION);
  assert.equal(queuedView.executed, false);
  assert.equal(svc.getCommandView({ connectionId: client.connectionId, clientCommandId: 'client-2' }).found, false);

  // Duplicate offline submit with the same id is idempotent locally.
  const queuedAgain = client.submit({ clientCommandId: 'client-2', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'queued offline' } });
  assert.equal(queuedAgain.queuedOffline, true);
  assert.equal(client.viewCommands().filter((command) => command.clientCommandId === 'client-2').length, 1);

  // Events published while offline replay in order, and the stale view is refreshed.
  svc.publishEvent({ type: 'progress', payload: { percent: 50 } });
  svc.publishEvent({ type: 'progress', payload: { percent: 75 } });
  svc.setSnapshot({ progress: 0.75, label: 'refreshed' });

  const resumed = client.reconnect();
  assert.equal(resumed.gap, false);
  assert.deepEqual(resumed.replayed.map((event) => event.seq), [1, 2]);
  assert.equal(resumed.appliedSnapshot, true);
  assert.equal(client.viewStale, false);
  assert.deepEqual(client.viewSnapshot().data, { progress: 0.75, label: 'refreshed' });
  assert.equal(client.viewSnapshot().sequence, 2);
  assert.equal(resumed.flushed.includes('client-2'), true);
  assert.equal(client.lastAckSeq, 2);
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 2);

  const flushedView = client.viewCommands().find((command) => command.clientCommandId === 'client-2');
  assert.equal(flushedView.displayStatus, COMMAND_DISPLAY_STATUS.PENDING_HOST_RECEIPT);
  assert.equal(flushedView.executed, false);

  // Suspend again: pending commands become not_confirmed, never executed.
  client.suspend();
  const suspendedViews = client.viewCommands();
  assert.equal(suspendedViews.length, 2);
  for (const view of suspendedViews) {
    assert.equal(view.executed, false);
    assert.equal(view.displayStatus, COMMAND_DISPLAY_STATUS.NOT_CONFIRMED);
  }
  const again = client.reconnect();
  assert.deepEqual(again.flushed, []);
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 2, 'replaying the outbox must not duplicate commands');
});

test('mobile client: a host receipt applied by replay survives disconnect; reconnect sync picks it up', () => {
  const { svc, clock } = makeService();
  const { grant } = pair(svc);
  const client = new MobileRemoteClient({ service: svc, now: clock.now });
  client.attach(grant.credential);

  client.submit({ clientCommandId: 'done-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'run' } });
  client.suspend();
  let view = client.viewCommands().find((command) => command.clientCommandId === 'done-1');
  assert.equal(view.displayStatus, COMMAND_DISPLAY_STATUS.NOT_CONFIRMED);
  assert.equal(view.executed, false);

  const ack = svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'done-1', outcome: 'executed', receipt: { hostAck: 'a-1' } });
  assert.equal(ack.executed, true);

  const resumed = client.reconnect();
  assert.equal(resumed.replayed.some((event) => event.type === 'command.settled'), true);
  assert.deepEqual(resumed.commandEvents, [{ seq: resumed.replayed.find((event) => event.type === 'command.settled').seq, clientCommandId: 'done-1', outcome: 'executed' }]);
  view = client.viewCommands().find((command) => command.clientCommandId === 'done-1');
  assert.equal(view.displayStatus, COMMAND_DISPLAY_STATUS.EXECUTED);
  assert.equal(view.executed, true);
  assert.deepEqual(view.receipt, { hostAck: 'a-1' });

  // A later disconnect must not erase a host-confirmed result.
  client.suspend();
  view = client.viewCommands().find((command) => command.clientCommandId === 'done-1');
  assert.equal(view.displayStatus, COMMAND_DISPLAY_STATUS.EXECUTED);
  assert.equal(view.executed, true);
});

test('mobile client: reconnect handles a retention gap via the snapshot and flushes the outbox once', () => {
  const { svc, clock } = makeService({ config: { eventBufferSize: 2 } });
  const { grant } = pair(svc);
  const client = new MobileRemoteClient({ service: svc, now: clock.now });
  client.attach(grant.credential);
  for (let i = 1; i <= 5; i += 1) svc.publishEvent({ type: 'tick', payload: { i } });
  svc.setSnapshot({ caughtUp: true, tick: 5 });
  client.suspend();
  client.submit({ clientCommandId: 'gap-queued', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'after gap' } });

  const resumed = client.reconnect();
  assert.equal(resumed.gap, true);
  assert.equal(resumed.resyncRequired, true);
  assert.deepEqual(resumed.replayed, []);
  assert.equal(resumed.appliedSnapshot, true);
  assert.equal(client.viewStale, false);
  assert.deepEqual(client.viewSnapshot().data, { caughtUp: true, tick: 5 });
  assert.equal(client.viewSnapshot().sequence, 5);
  assert.equal(client.lastAckSeq, 5);
  assert.deepEqual(resumed.flushed, ['gap-queued']);
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 1);
  assert.equal(client.viewCommands().find((command) => command.clientCommandId === 'gap-queued').executed, false);
});

// ---------------------------------------------------------------------------
// Emergency stop
// ---------------------------------------------------------------------------

test('emergency stop: scoped request types validate; only the granted scope allows it; honesty fields stay', () => {
  const { svc } = makeService();
  const { grant } = pair(svc, { scopes: ['emergency_stop'] });
  const conn = connect(svc, grant);

  for (const [scope, expected] of [
    [{ type: 'task', id: 'task-1' }, { type: 'task', id: 'task-1' }],
    [{ type: 'project', id: 'project-1' }, { type: 'project', id: 'project-1' }],
    [{ type: 'workspace', id: 'workspace-1' }, { type: 'workspace', id: 'workspace-1' }],
    [{ type: 'account' }, { type: 'account', id: null }],
  ]) {
    const res = svc.submitCommand({
      connectionId: conn.connectionId, clientCommandId: `stop-${scope.type}`, kind: COMMAND_KINDS.EMERGENCY_STOP,
      payload: { scope, reason: 'safety' },
    });
    assert.equal(res.status, 'pending');
    assert.equal(res.executed, false);
    assert.deepEqual(res.emergency.scope, expected);
    assert.equal(res.emergency.executed, false);
    assert.equal(res.emergency.pendingHostReceipt, true);
    assert.equal(res.emergency.remoteWakeSupported, false);
    assert.equal(res.emergency.offlineEmergencyStopGuaranteed, false);
    assert.match(res.emergency.statement, /not guaranteed/i);
    assert.match(res.emergency.statement, /remote wake is not supported/i);
  }

  assert.throws(() => svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'stop-bad-type', kind: COMMAND_KINDS.EMERGENCY_STOP,
    payload: { scope: { type: 'global', id: 'x' } },
  }), errorCode('emergency_scope_invalid'));
  assert.throws(() => svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'stop-no-id', kind: COMMAND_KINDS.EMERGENCY_STOP,
    payload: { scope: { type: 'task' } },
  }), errorCode('emergency_scope_invalid'));
  assert.throws(() => svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'stop-no-scope', kind: COMMAND_KINDS.EMERGENCY_STOP,
    payload: {},
  }), errorCode('emergency_scope_invalid'));

  // A submit-prompt-only credential cannot use emergency stop.
  const { svc: s2 } = makeService();
  const submitOnly = pair(s2, { scopes: ['submit_prompts'] });
  const c2 = connect(s2, submitOnly.grant);
  assert.throws(() => s2.submitCommand({
    connectionId: c2.connectionId, clientCommandId: 'stop-denied', kind: COMMAND_KINDS.EMERGENCY_STOP,
    payload: { scope: { type: 'account' } },
  }), errorCode('scope_denied'));

  // Duplicate emergency command with the same id is one request; receipt makes executed true.
  const dup = svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'stop-task', kind: COMMAND_KINDS.EMERGENCY_STOP,
    payload: { scope: { type: 'task', id: 'task-1' }, reason: 'safety' },
  });
  assert.equal(dup.duplicate, true);
  const acked = svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'stop-task', outcome: 'executed', receipt: { stopFlagPersisted: true } });
  assert.equal(acked.executed, true);
  assert.equal(acked.emergency.executed, true);
  assert.equal(acked.emergency.pendingHostReceipt, false);
  assert.deepEqual(EMERGENCY_STOP_HONESTY.remoteWakeSupported, false);
});

test('offline emergency stop: honesty says queued locally only, not delivered, not guaranteed; flush keeps receipt gating', () => {
  const { svc, clock } = makeService();
  const { grant } = pair(svc);
  const client = new MobileRemoteClient({ service: svc, now: clock.now });
  client.attach(grant.credential);
  client.suspend();

  const queued = client.submit({
    clientCommandId: 'offline-stop-1', kind: COMMAND_KINDS.EMERGENCY_STOP,
    payload: { scope: { type: 'project', id: 'project-1' }, reason: 'emergency' },
  });
  assert.equal(queued.queuedOffline, true);
  assert.equal(queued.delivered, false);
  assert.equal(queued.executed, false);
  assert.equal(queued.emergency.receivedByHost, false);
  assert.equal(queued.emergency.pendingHostReceipt, false);
  assert.equal(queued.emergency.executed, false);
  assert.equal(queued.emergency.remoteWakeSupported, false);
  assert.equal(queued.emergency.offlineEmergencyStopGuaranteed, false);
  assert.match(queued.emergency.statement, /queued on this device only/i);
  assert.match(queued.emergency.statement, /not guaranteed/i);

  const queuedView = client.viewCommands().find((command) => command.clientCommandId === 'offline-stop-1');
  assert.equal(queuedView.displayStatus, COMMAND_DISPLAY_STATUS.WAITING_FOR_CONNECTION);
  assert.equal(queuedView.executed, false);
  assert.equal(svc.listCommands({ deviceId: grant.deviceId }).length, 0);

  const resumed = client.reconnect();
  assert.deepEqual(resumed.flushed, ['offline-stop-1']);
  const hostRecord = svc.listCommands({ deviceId: grant.deviceId }).find((command) => command.clientCommandId === 'offline-stop-1');
  assert.equal(hostRecord.status, 'pending');
  assert.equal(hostRecord.executed, false);
  assert.equal(hostRecord.emergency.receivedByHost, true);
  assert.equal(hostRecord.emergency.pendingHostReceipt, true);
  const pendingView = client.viewCommands().find((command) => command.clientCommandId === 'offline-stop-1');
  assert.equal(pendingView.executed, false);
  assert.equal(pendingView.displayStatus, COMMAND_DISPLAY_STATUS.PENDING_HOST_RECEIPT);

  client.suspend();
  const suspended = client.viewCommands().find((command) => command.clientCommandId === 'offline-stop-1');
  assert.equal(suspended.displayStatus, COMMAND_DISPLAY_STATUS.NOT_CONFIRMED);
  assert.equal(suspended.executed, false);
  svc.acknowledgeCommand({ deviceId: grant.deviceId, clientCommandId: 'offline-stop-1', outcome: 'executed', receipt: { stopId: 'stop-1' } });
  const synced = client.reconnect();
  assert.deepEqual(synced.flushed, []);
  const executed = client.viewCommands().find((command) => command.clientCommandId === 'offline-stop-1');
  assert.equal(executed.displayStatus, COMMAND_DISPLAY_STATUS.EXECUTED);
  assert.equal(executed.executed, true);
  assert.deepEqual(executed.receipt, { stopId: 'stop-1' });
});

// ---------------------------------------------------------------------------
// Approvals: scoped + stronger confirmation for high impact
// ---------------------------------------------------------------------------

test('approvals: approval scopes are explicit at confirmation; approve_scoped only approves in-scope items', () => {
  const { svc } = makeService();
  // Need approvalScopeIds when approving is granted.
  const ch = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['approve_scoped'] });
  const cl = svc.claimPairing({
    manualCode: ch.manualCode, identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' }, clientKey: 'approval-scope-client',
  });
  assert.throws(() => svc.confirmPairing({
    pairingId: ch.pairingId, desktopActorId: 'desktop-owner',
    deviceFingerprint: cl.deviceFingerprint, identitySubject: cl.identity.subject, scopes: ['approve_scoped'],
  }), errorCode('approval_scope_required'));
  assert.throws(() => svc.confirmPairing({
    pairingId: ch.pairingId, desktopActorId: 'desktop-owner',
    deviceFingerprint: cl.deviceFingerprint, identitySubject: cl.identity.subject, scopes: ['approve_scoped'], approvalScopeIds: [],
  }), errorCode('approval_scope_required'));

  const ch2 = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view'] });
  const cl2 = svc.claimPairing({
    manualCode: ch2.manualCode, identity: { proof: 'identity-ok', subject: 'owner@example.invalid' },
    device: { name: 'Phone', platform: 'ios' }, clientKey: 'approval-scope-client-2',
  });
  assert.throws(() => svc.confirmPairing({
    pairingId: ch2.pairingId, desktopActorId: 'desktop-owner',
    deviceFingerprint: cl2.deviceFingerprint, identitySubject: cl2.identity.subject,
    scopes: ['view'], approvalScopeIds: ['project:p1'],
  }), errorCode('approval_scope_without_permission'));

  const { grant } = pair(svc, { scopes: ['approve_scoped'], approvalScopeIds: ['project:p1', 'project:p2'] });
  const conn = connect(svc, grant);
  assert.deepEqual(grant.approvalScopeIds, ['project:p1', 'project:p2']);
  const ok = svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'ap-ok', kind: COMMAND_KINDS.APPROVE_SCOPED,
    payload: { approvalId: 'approval-1', scopeId: 'project:p1', decision: 'approve' },
  });
  assert.equal(ok.status, 'pending');
  assert.equal(ok.executed, false);
  assert.throws(() => svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'ap-out-of-scope', kind: COMMAND_KINDS.APPROVE_SCOPED,
    payload: { approvalId: 'approval-2', scopeId: 'project:p9' },
  }), errorCode('approval_out_of_scope'));
  assert.throws(() => svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'ap-no-id', kind: COMMAND_KINDS.APPROVE_SCOPED,
    payload: { scopeId: 'project:p1' },
  }), errorCode('approval_invalid'));
});

test('approvals: high-impact approvals require a fresh, verifiable stronger confirmation; proofs are never stored', () => {
  const { svc, clock } = makeService();
  const { grant } = pair(svc, { scopes: ['view', 'approve_scoped'], approvalScopeIds: ['project:p1'] });
  const conn = connect(svc, grant);

  const base = { connectionId: conn.connectionId, kind: COMMAND_KINDS.APPROVE_SCOPED, payload: { approvalId: 'hi-1', scopeId: 'project:p1', highImpact: true } };
  assert.throws(() => svc.submitCommand({
    ...base, clientCommandId: 'hi-missing', confirmation: undefined,
  }), errorCode('strong_confirmation_required'));

  const fresh = { method: 'passkey', proof: 'passkey-ok', confirmedAt: new Date(clock.ms()).toISOString() };
  assert.throws(() => svc.submitCommand({
    ...base, clientCommandId: 'hi-stale',
    confirmation: { ...fresh, confirmedAt: new Date(clock.ms() - 10 * 60_000).toISOString() },
  }), errorCode('strong_confirmation_stale'));
  assert.throws(() => svc.submitCommand({
    ...base, clientCommandId: 'hi-bad-proof',
    confirmation: { ...fresh, proof: 'wrong-proof' },
  }), errorCode('strong_confirmation_invalid'));
  assert.throws(() => svc.submitCommand({
    ...base, clientCommandId: 'hi-future',
    confirmation: { ...fresh, confirmedAt: new Date(clock.ms() + 10 * 60_000).toISOString() },
  }), errorCode('strong_confirmation_invalid'));
  assert.throws(() => svc.submitCommand({
    ...base, clientCommandId: 'hi-bad-method',
    confirmation: { ...fresh, method: 'sms' },
  }), errorCode('strong_confirmation_invalid'));

  // risk:'critical' and a high-impact action kind trigger the same requirement.
  assert.throws(() => svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'hi-risk', kind: COMMAND_KINDS.APPROVE_SCOPED,
    payload: { approvalId: 'hi-2', scopeId: 'project:p1', risk: 'critical' },
  }), errorCode('strong_confirmation_required'));
  assert.throws(() => svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'hi-action', kind: COMMAND_KINDS.APPROVE_SCOPED,
    payload: { approvalId: 'hi-3', scopeId: 'project:p1', actionKind: 'deploy_production' },
  }), errorCode('strong_confirmation_required'));

  // A low-impact approval does not need the stronger confirmation.
  const low = svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'lo-1', kind: COMMAND_KINDS.APPROVE_SCOPED,
    payload: { approvalId: 'lo-1', scopeId: 'project:p1' },
  });
  assert.equal(low.confirmation, null);
  assert.equal(low.status, 'pending');

  const accepted = svc.submitCommand({ ...base, clientCommandId: 'hi-ok', confirmation: fresh });
  assert.equal(accepted.status, 'pending');
  assert.equal(accepted.executed, false);
  assert.equal(accepted.confirmation.method, 'passkey');
  assert.equal(accepted.confirmation.verified, true);
  assert.equal(accepted.confirmation.confirmedAt, fresh.confirmedAt);
  assert.equal(JSON.stringify(accepted).includes('passkey-ok'), false, 'raw proof must not be stored or returned');

  // The proof is also absent from the command list and audit log.
  assert.equal(JSON.stringify(svc.listCommands()).includes('passkey-ok'), false);
  assert.equal(JSON.stringify(svc.getAuditLog()).includes('passkey-ok'), false);

  // Missing verifier fails closed for high-impact approvals.
  const { svc: noVerifier } = makeService({ verifyStrongConfirmation: undefined });
  const g2 = pair(noVerifier, { scopes: ['approve_scoped'], approvalScopeIds: ['project:p1'] });
  const c2 = connect(noVerifier, g2.grant);
  assert.throws(() => noVerifier.submitCommand({
    connectionId: c2.connectionId, clientCommandId: 'hi-no-verifier', kind: COMMAND_KINDS.APPROVE_SCOPED,
    payload: { approvalId: 'hi-4', scopeId: 'project:p1', highImpact: true }, confirmation: fresh,
  }), errorCode('strong_confirmation_verifier_missing'));
});

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

test('redaction: secrets are removed from logs, events, stored payloads and push notifications', () => {
  const gh = `ghp_${'A'.repeat(28)}`;
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz';
  const key = `sk-${'Z'.repeat(24)}`;
  const text = `Bearer abcdefghijklmnop Authorization: Bearer qrstuvwxyz12345 password=hunter2 key ${gh} jwt ${jwt} key ${key}`;
  const redacted = redactSecrets(text);
  for (const secret of [gh, jwt, key, 'abcdefghijklmnop', 'hunter2']) {
    assert.equal(redacted.includes(secret), false, `secret leaked: ${secret}`);
  }
  assert.match(redacted, /\[REDACTED:/);

  const beginMarker = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
  const endMarker = ['-----END', 'PRIVATE', 'KEY-----'].join(' ');
  const deep = redactSecretsDeep({
    password: 'hunter2', nested: { authorization: 'Bearer abcdefghijkl', text: 'token=supersecret123', safe: 'visible' },
    blocks: `${beginMarker}\nQUJDREVGR0g=\n${endMarker}`,
  });
  assert.equal(deep.password, '[REDACTED:secret]');
  assert.equal(deep.nested.authorization, '[REDACTED:secret]');
  assert.equal(deep.nested.safe, 'visible');
  assert.equal(JSON.stringify(deep).includes('hunter2'), false);
  assert.equal(JSON.stringify(deep).includes('supersecret123'), false);
  assert.equal(JSON.stringify(deep).includes('QUJDREVGR0g'), false);

  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  const safeLog = redactForLog(cyclic);
  assert.equal(safeLog.self, '[Circular]');
  const truncated = redactForLog({ text: 'x'.repeat(2000) }, { maxStringLength: 64 });
  assert.ok(truncated.text.length <= 64 + '…[truncated]'.length);
  assert.match(truncated.text, /truncated/);

  const push = redactPushNotification({
    title: `Approval needed for ${key}`,
    body: `Authorization: Bearer abcdefghijklmnop`,
    data: { accessToken: 'ghp_abcdefghijklmnopqrstuvwxyz', credentialId: 'credential-1', note: `token=${jwt}` },
  });
  assert.equal(push.title.includes(key), false);
  assert.equal(push.body.includes('abcdefghijklmnop'), false);
  assert.equal(push.data.accessToken, '[REDACTED:secret]');
  assert.equal(push.data.credentialId, 'credential-1');
  assert.equal(JSON.stringify(push).includes(jwt), false);
  assert.equal(push.redacted, true);

  const locked = redactPushNotification({ title: 'Result ready', body: 'Sensitive result body here' }, { lockScreen: true });
  assert.equal(locked.body, 'Open Shall Control Center to view this update.');
  assert.equal(locked.contentHidden, true);
  assert.equal(JSON.stringify(locked).includes('Sensitive result body'), false);

  // Service-level: stored event payloads, stored command payloads and audit are redacted.
  const { svc } = makeService();
  const { grant } = pair(svc);
  const conn = connect(svc, grant);
  const published = svc.publishEvent({ type: 'log', payload: { text, token: gh, password: 'hunter2', safe: 'ok' } });
  assert.equal(JSON.stringify(published).includes(gh), false);
  assert.equal(JSON.stringify(published).includes('hunter2'), false);
  assert.equal(published.payload.safe, 'ok');

  const command = svc.submitCommand({
    connectionId: conn.connectionId, clientCommandId: 'redact-1', kind: COMMAND_KINDS.SUBMIT_PROMPT,
    payload: { prompt: `Please use ${key} and ${gh}` },
  });
  assert.equal(JSON.stringify(command).includes(key), false);
  assert.equal(JSON.stringify(command).includes(gh), false);
  const stored = svc.listCommands().find((item) => item.clientCommandId === 'redact-1');
  assert.equal(JSON.stringify(stored).includes(key), false);
  assert.match(stored.payload.prompt, /\[REDACTED:/);

  const audit = JSON.stringify(svc.getAuditLog());
  assert.equal(audit.includes(key), false);
  assert.equal(audit.includes(gh), false);
  assert.equal(audit.includes('hunter2'), false);

  // Replayed events are the redacted stored copies.
  svc.disconnect(conn.connectionId);
  const replay = svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 0 });
  const replayedLog = replay.replayed.find((event) => event.type === 'log');
  assert.equal(JSON.stringify(replayedLog).includes(gh), false);
  assert.equal(JSON.stringify(replayedLog).includes('hunter2'), false);
});

// ---------------------------------------------------------------------------
// Travel Mode readiness
// ---------------------------------------------------------------------------

function readyTravelSnapshot(now = T0) {
  return {
    power: { onAc: true, batteryPercent: 90, observedAt: now },
    sleep: { idleSleepPrevented: true, lidClosed: false, lidCloseSleeps: true, observedAt: now },
    connectivity: {
      mode: 'tailscale', active: true, publicExposure: false, observedAt: now,
      externalTest: { result: 'passed', scope: 'external', testedAt: minutesAgo(10, now), target: 'https://host.tailnet.ts.net' },
    },
    runtime: { running: true, healthy: true, observedAt: now },
    pairedDevices: [{ deviceId: 'device-1', state: 'active', scopes: ['view', 'emergency_stop'], lastSeenAt: minutesAgo(5, now) }],
    keepAwake: { active: true, explicit: true, approvedRunId: 'run-1', startedAt: minutesAgo(10, now), expiresAt: minutesFromNow(60, now) },
  };
}

test('travel readiness: empty snapshot is all Untested, never Ready, and never promises remote wake or offline stop', () => {
  const report = evaluateTravelReadiness({}, { now: T0 });
  assert.equal(report.format, TRAVEL_READINESS_FORMAT);
  assert.equal(report.generatedAt, T0);
  assert.deepEqual(report.checklist.map((item) => item.key), [...TRAVEL_READINESS_CHECK_KEYS]);
  assert.equal(report.checklist.length, 6);
  assert.equal(report.overall.status, TRAVEL_READINESS_STATUS.UNTESTED);
  assert.equal(report.overall.ready, false);
  assert.deepEqual(report.overall.counts, { ready: 0, needsAttention: 0, untested: 6, total: 6 });
  for (const item of report.checklist) {
    assert.equal(item.status, TRAVEL_READINESS_STATUS.UNTESTED, item.key);
    assert.ok(item.remediation && item.remediation.length > 0, item.key);
    assert.equal(item.observedAt, null, item.key);
  }
  assert.equal(report.keepAwake, null);
  assert.equal(report.guarantees.remoteWakeSupported, false);
  assert.equal(report.guarantees.offlineEmergencyStopGuaranteed, false);
  assert.equal(report.guarantees.sleepingHostMayBeUnavailable, true);
  assert.match(report.guarantees.statement, /remote wake is not supported/i);
  assert.match(report.guarantees.statement, /not guaranteed/i);
  const limitationKeys = report.limitations.map((item) => item.key);
  assert.ok(limitationKeys.includes('sleeping-or-powered-off-host'));
  assert.ok(limitationKeys.includes('offline-emergency-stop'));
  assert.ok(limitationKeys.includes('keep-awake-time-limited'));
  assert.equal(report.policy.remoteWakeSupported, false);
  assert.equal(report.policy.offlineEmergencyStopGuaranteed, false);
  assert.equal(report.policy.desktopHostIsExecutionAuthority, true);
  assert.equal(report.authority.execution, 'desktop-host');
  assert.equal(assertTravelReadinessReport(report), report);
  assert.equal(typeof serializeTravelReadinessReport(report), 'string');

  // Bare/undefined snapshot behaves the same.
  assert.deepEqual(evaluateTravelReadiness(undefined, { now: T0 }), report);
  assert.throws(() => assertTravelReadinessReport({ ...report, guarantees: { ...report.guarantees, remoteWakeSupported: true } }), errorCode('travel_invalid_report'));
});

test('travel readiness: a fully current snapshot is Ready and keeps the keep-awake window explicitly time-limited', () => {
  const snapshot = readyTravelSnapshot();
  const report = evaluateTravelReadiness(snapshot, { now: T0 });
  assert.equal(report.overall.status, TRAVEL_READINESS_STATUS.READY);
  assert.equal(report.overall.ready, true);
  assert.deepEqual(report.overall.counts, { ready: 6, needsAttention: 0, untested: 0, total: 6 });
  for (const item of report.checklist) {
    assert.equal(item.status, TRAVEL_READINESS_STATUS.READY, item.key);
    assert.equal(item.remediation, null, item.key);
    assert.equal(typeof item.observedAt, 'string', item.key);
  }
  assert.equal(report.keepAwake.active, true);
  assert.equal(report.keepAwake.autoExtend, false);
  assert.equal(report.keepAwake.expiresAutomatically, true);
  assert.equal(report.keepAwake.remainingMs, 60 * 60 * 1000);
  assert.equal(report.keepAwake.expiresAt, snapshot.keepAwake.expiresAt);
  assert.equal(report.keepAwake.maxDurationMs, TRAVEL_READINESS_DEFAULTS.maxKeepAwakeMs);
  assert.match(report.overall.summary, /cannot promise remote wake/i);
  assert.equal(assertTravelReadinessReport(report), report);
  const roundTrip = JSON.parse(serializeTravelReadinessReport(report));
  assert.equal(roundTrip.overall.ready, true);
});

test('travel readiness: each D3 check blocks readiness when its own evidence fails', () => {
  const cases = [
    ['power', (s) => { s.power.onAc = false; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'not-on-ac'],
    ['power', (s) => { s.power.observedAt = minutesAgo(30); }, TRAVEL_READINESS_STATUS.UNTESTED, 'stale-observation'],
    ['sleep', (s) => { s.sleep.idleSleepPrevented = false; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'sleep-allowed'],
    ['sleep', (s) => { s.sleep.lidClosed = true; s.sleep.lidCloseSleeps = true; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'closed-lid-sleep'],
    ['connectivity', (s) => { s.connectivity.mode = 'lan'; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'lan-only'],
    ['connectivity', (s) => { s.connectivity.publicExposure = true; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'public-exposure'],
    ['connectivity', (s) => { s.connectivity.active = false; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'private-network-inactive'],
    ['connectivity', (s) => { s.connectivity.externalTest.scope = 'loopback'; }, TRAVEL_READINESS_STATUS.UNTESTED, 'external-test-not-external'],
    ['connectivity', (s) => { s.connectivity.externalTest.result = 'failed'; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'external-test-failed'],
    ['connectivity', (s) => { s.connectivity.externalTest.target = 'http://127.0.0.1:8080'; }, TRAVEL_READINESS_STATUS.UNTESTED, 'external-test-local-target'],
    ['connectivity', (s) => { s.connectivity.externalTest.testedAt = minutesAgo(25 * 60); }, TRAVEL_READINESS_STATUS.UNTESTED, 'external-test-stale'],
    ['connectivity', (s) => { delete s.connectivity.externalTest; }, TRAVEL_READINESS_STATUS.UNTESTED, 'external-test-missing'],
    ['runtime', (s) => { s.runtime.running = false; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'runtime-stopped'],
    ['runtime', (s) => { s.runtime.healthy = false; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'runtime-unhealthy'],
    ['runtime', (s) => { s.runtime.observedAt = minutesFromNow(30); }, TRAVEL_READINESS_STATUS.UNTESTED, 'future-observation'],
    ['pairedDevices', (s) => { s.pairedDevices = []; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'no-paired-device'],
    ['pairedDevices', (s) => { s.pairedDevices[0].scopes = ['view']; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'device-scope-missing'],
    ['pairedDevices', (s) => { s.pairedDevices[0].lastSeenAt = minutesAgo(25 * 60); }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'device-stale'],
    ['pairedDevices', (s) => { s.pairedDevices[0].state = 'revoked'; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'device-scope-missing'],
    ['keepAwake', (s) => { s.keepAwake.active = false; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'keep-awake-not-active'],
    ['keepAwake', (s) => { s.keepAwake.explicit = false; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'explicit-opt-in-required'],
    ['keepAwake', (s) => { s.keepAwake.approvedRunId = ''; }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'approved-run-required'],
    ['keepAwake', (s) => { s.keepAwake.startedAt = minutesAgo(120); s.keepAwake.expiresAt = minutesAgo(30); }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'keep-awake-expired'],
    ['keepAwake', (s) => { s.keepAwake.expiresAt = minutesFromNow(300); }, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION, 'keep-awake-too-long'],
  ];

  for (const [key, mutate, expectedStatus, expectedCode] of cases) {
    const snapshot = readyTravelSnapshot();
    mutate(snapshot);
    const report = evaluateTravelReadiness(snapshot, { now: T0 });
    const item = report.checklist.find((check) => check.key === key);
    assert.equal(item.status, expectedStatus, `${key} -> ${expectedCode}`);
    assert.equal(item.code, expectedCode, `${key} status/${expectedCode}`);
    assert.equal(report.overall.ready, false, `${key} must not be Ready overall`);
    assert.equal(report.overall.status, expectedStatus === TRAVEL_READINESS_STATUS.NEEDS_ATTENTION
      ? TRAVEL_READINESS_STATUS.NEEDS_ATTENTION
      : TRAVEL_READINESS_STATUS.UNTESTED, `${key} overall status`);
    if (expectedStatus === TRAVEL_READINESS_STATUS.NEEDS_ATTENTION) assert.ok(report.overall.blockers.includes(key));
    else assert.ok(report.overall.untestedChecks.includes(key));
    assert.ok(typeof item.remediation === 'string' && item.remediation.length > 0, `${key} remediation`);
    assert.equal(assertTravelReadinessReport(report), report);
  }
});

test('travel readiness: keep-awake expires at its boundary without auto-extension and the input is untouched', () => {
  const baseMs = Date.parse(T0);
  const windowStart = baseMs - 10 * 60_000;
  const windowEnd = baseMs + 10 * 60_000;

  function snapshotAt(nowMs) {
    const snapshot = readyTravelSnapshot(new Date(nowMs).toISOString());
    snapshot.keepAwake.startedAt = new Date(windowStart).toISOString();
    snapshot.keepAwake.expiresAt = new Date(windowEnd).toISOString();
    return snapshot;
  }

  const snapshot = snapshotAt(baseMs);
  const before = JSON.stringify(snapshot);
  const atStart = evaluateTravelReadiness(snapshot, { now: T0 });
  assert.equal(atStart.overall.ready, true);
  assert.equal(atStart.keepAwake.remainingMs, 10 * 60_000);

  const justBeforeNow = baseMs + 10 * 60_000 - 1;
  const justBefore = evaluateTravelReadiness(snapshotAt(justBeforeNow), { now: justBeforeNow });
  assert.equal(justBefore.overall.ready, true);

  const expiryNow = baseMs + 10 * 60_000;
  const expired = evaluateTravelReadiness(snapshotAt(expiryNow), { now: expiryNow });
  const keepAwake = expired.checklist.find((check) => check.key === 'keepAwake');
  assert.equal(keepAwake.status, TRAVEL_READINESS_STATUS.NEEDS_ATTENTION);
  assert.equal(keepAwake.code, 'keep-awake-expired');
  assert.match(keepAwake.remediation, /explicitly enable a new/i);
  assert.equal(expired.overall.ready, false);
  assert.equal(expired.keepAwake.active, false);
  assert.equal(expired.keepAwake.autoExtend, false);
  assert.equal(expired.keepAwake.remainingMs, 0);
  assert.equal(expired.keepAwake.expiresAt, snapshot.keepAwake.expiresAt);
  assert.equal(JSON.stringify(snapshot), before, 'evaluation must not mutate or auto-extend the snapshot');
});

// ---------------------------------------------------------------------------
// Determinism / injection
// ---------------------------------------------------------------------------

test('injected clock, ids and byte source make the whole flow deterministic', () => {
  function run() {
    const { svc, clock } = makeService();
    const challenge = svc.beginPairing({ desktopUserId: 'user-1', desktopActorId: 'desktop-owner', scopes: ['view', 'submit_prompts', 'emergency_stop'] });
    const parsed = parsePairingQr(challenge.qrPayload);
    const claim = svc.claimPairing({ qrPayload: challenge.qrPayload, identity: { proof: 'identity-ok', subject: 'owner@example.invalid' }, device: { name: 'Phone', platform: 'ios' }, clientKey: 'determinism-client' });
    const grant = svc.confirmPairing({ pairingId: challenge.pairingId, desktopActorId: 'desktop-owner', deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject, scopes: ['view', 'submit_prompts', 'emergency_stop'] });
    const conn = svc.connect({ credential: grant.credential });
    clock.advance(1000);
    svc.publishEvent({ type: 'tick', payload: { n: 1 } });
    svc.setSnapshot({ ok: true });
    const replay = svc.reconnect({ connectionId: conn.connectionId, lastAckSeq: 0 });
    const command = svc.submitCommand({ connectionId: conn.connectionId, clientCommandId: 'det-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'deterministic' } });
    return { challenge, parsed, claim, grant, conn, replay, command, audit: svc.getAuditLog(), stats: svc.stats() };
  }
  const a = run();
  const b = run();
  assert.deepEqual(a, b);
  assert.equal(a.challenge.createdAt, T0);
  assert.equal(a.replay.snapshot.generatedAt, new Date(Date.parse(T0) + 1000).toISOString());
  assert.equal(a.grant.scopes.includes(FULL_ADMIN_SCOPE), false);
  assert.equal(a.parsed.pairingId, a.challenge.pairingId);
  assert.equal(a.claim.deviceFingerprint, b.claim.deviceFingerprint);
  assert.equal(a.command.acceptedAt, new Date(Date.parse(T0) + 1000).toISOString());
});
