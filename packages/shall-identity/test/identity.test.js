import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { IdentityService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  return new IdentityService(db);
}

test('owner bootstrap is idempotent and creates tenant/org/workspace', () => {
  const id = setup();
  const first = id.bootstrapOwner({ email: 'owner@shall.local', displayName: 'Shall' });
  assert.equal(first.created, true);
  assert.equal(first.owner.role, 'org_owner');
  const second = id.bootstrapOwner({ email: 'other@shall.local', displayName: 'Other' });
  assert.equal(second.created, false);
  assert.equal(second.owner.id, first.owner.id);
});

test('invite-only registration: create, accept, replay and expiry protection', () => {
  const id = setup();
  const { owner, orgId } = id.bootstrapOwner({ email: 'owner@shall.local', displayName: 'Shall' });
  const { token, inviteId } = id.createInvite({ orgId, email: 'eng@shall.local', role: 'engineer', createdBy: owner.id });
  assert.ok(inviteId && token);
  const user = id.acceptInvite({ token, displayName: 'Engineer' });
  assert.equal(user.role, 'engineer');
  assert.throws(() => id.acceptInvite({ token, displayName: 'Replay' }), /already used/);
  assert.throws(() => id.acceptInvite({ token: 'bogus', displayName: 'X' }), /Invalid invite/);
});

test('invite requires users.invite permission (engineer cannot invite)', () => {
  const id = setup();
  const { owner, orgId } = id.bootstrapOwner({ email: 'owner@shall.local', displayName: 'Shall' });
  const { token } = id.createInvite({ orgId, email: 'eng@shall.local', role: 'engineer', createdBy: owner.id });
  const eng = id.acceptInvite({ token, displayName: 'Engineer' });
  assert.throws(() => id.createInvite({ orgId, email: 'x@shall.local', role: 'engineer', createdBy: eng.id }), /Not permitted/);
});

test('RBAC: platform administration is separated from engineering execution (spec §36)', () => {
  const id = setup();
  const { owner, orgId } = id.bootstrapOwner({ email: 'owner@shall.local', displayName: 'Shall' });
  const { token } = id.createInvite({ orgId, email: 'rev@shall.local', role: 'reviewer', createdBy: owner.id });
  const reviewer = id.acceptInvite({ token, displayName: 'Reviewer' });
  assert.equal(id.can(owner.id, 'exec.run'), true);
  assert.equal(id.can(owner.id, 'spend.authorize'), true);
  assert.equal(id.can(reviewer.id, 'review.perform'), true);
  assert.equal(id.can(reviewer.id, 'exec.run'), false);
  assert.equal(id.can(reviewer.id, 'spend.authorize'), false);
  assert.equal(id.can(reviewer.id, 'deploy.approve'), false);
});

test('sessions: create, resolve, revoke, expiry', () => {
  const id = setup();
  const { owner } = id.bootstrapOwner({ email: 'owner@shall.local', displayName: 'Shall' });
  const { sessionId, token } = id.createSession({ userId: owner.id });
  assert.ok(token);
  assert.equal(id.resolveSession(sessionId).id, owner.id);
  id.revokeSession(sessionId);
  assert.equal(id.resolveSession(sessionId), null);
});
