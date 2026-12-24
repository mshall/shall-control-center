// V6.4 §8 — Settings → Updates & Versions UI module tests.
// Pure module tests: no server, no filesystem writes, no browser automation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import * as engine from '../../../scripts/shall-updates.mjs';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

import * as updates from '../src/updateCenter.js';

// SW-565: the real engine is signature-gated; use a synthetic per-process key.
const TEST_SIGNING = createUpdateSigningTestKit({
  keyId: 'w565-v64-update-center-key', signerId: 'w565-v64-update-center-publisher', teamId: 'TEAM-W565-V64-UPDATE-CENTER',
});
const TEST_TRUST = TEST_SIGNING.updateSigningTrust;

const {
  UPDATE_CENTER_CHANNELS, UPDATE_CENTER_SETTINGS_SECTION, UPDATE_CENTER_SETTINGS_DEFINITIONS,
  UPDATE_CENTER_AUTO_INSTALL_SUPPORTED, UPDATE_CENTER_STYLES,
  escapeHtml, redactSecrets, formatBytes, formatTimestamp, normalizeChangelog,
  normalizeStatus, normalizeCheckResult, normalizePreviewResult, describeGate, describeBlocker,
  blockerKind, explainUpdateCode, applyConsentResult, consentResultLabel, buildLastResult,
  createUpdateCenterState, updateCenterReducer, handleUpdateCenterKey, stripSecrets,
  selectUpdateCenter, renderUpdateCenter, renderUpdateCenterStyles, createUpdateCenterController,
} = updates;

const SOURCE = readFileSync(fileURLToPath(new URL('../src/updateCenter.js', import.meta.url)), 'utf8');

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const AT = '2026-12-21T12:00:00.000Z';
const EXPIRES = new Date(NOW + 15 * 60 * 1000).toISOString(); // 12:15 UTC
const TOKEN = 'ab'.repeat(32); // 64 lowercase hex, same shape as computeConsentToken
const CANDIDATE_ID = '1.1.0-abcdef123456';
const BACKUP_ID = 'backup-0123456789ab';

function statusFixture(over = {}) {
  return {
    ok: true,
    installId: 'install-1',
    version: '1.0.0',
    channel: 'stable',
    dataSchemaVersion: 1,
    revision: 3,
    autoInstall: false,
    backupId: null,
    previousVersion: null,
    installedAt: '2026-12-01T00:00:00.000Z',
    stagedCandidates: { stable: [CANDIDATE_ID], beta: [], development: [] },
    backups: [],
    pendingConsent: false,
    audit: {
      count: 1,
      recent: [{ at: '2026-12-21T11:59:00.000Z', action: 'init', outcome: 'success', code: null, fromVersion: null, toVersion: '1.0.0', candidateId: null }],
    },
    ...over,
  };
}

function checkFixture(over = {}) {
  return {
    ok: true,
    available: true,
    candidateId: CANDIDATE_ID,
    channel: 'stable',
    version: '1.1.0',
    fromVersion: '1.0.0',
    kind: 'upgrade',
    manifestDigest: 'b'.repeat(64),
    artifacts: 2,
    totalBytes: 3 * 1024 * 1024,
    staged: true,
    autoInstall: false,
    notes: '- Faster startup\n- Safer sync',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    releasedAt: '2026-12-20T09:00:00.000Z',
    ...over,
  };
}

function previewReadyFixture(over = {}) {
  return {
    ok: true,
    candidateId: CANDIDATE_ID,
    channel: 'stable',
    fromVersion: '1.0.0',
    toVersion: '1.1.0',
    kind: 'upgrade',
    gates: [
      { id: 'candidate', ok: true, detail: { candidateId: CANDIDATE_ID, manifestDigest: 'b'.repeat(64), artifacts: 2, payloadBytes: 3 * 1024 * 1024 } },
      { id: 'compatibility', ok: true, detail: { kind: 'upgrade', fromVersion: '1.0.0', toVersion: '1.1.0' } },
      { id: 'activeTasks', ok: true, detail: { activeTasks: 0 } },
      { id: 'disk', ok: true, detail: { availableBytes: 900 * 1024 * 1024, requiredBytes: 100 * 1024 * 1024 } },
      { id: 'backup', ok: true, detail: { backupId: BACKUP_ID, bytes: 50 * 1024 * 1024, includes: ['app', 'data'] } },
    ],
    blockers: [],
    estimate: { payloadBytes: 3 * 1024 * 1024, backupBytes: 50 * 1024 * 1024, reserveBytes: 32 * 1024 * 1024, diskRequiredBytes: 100 * 1024 * 1024 },
    backup: { backupId: BACKUP_ID, includes: ['app', 'data'], bytes: 50 * 1024 * 1024, dataInventoryEntries: 4 },
    consent: { required: true, token: TOKEN, expiresAt: EXPIRES },
    autoInstall: false,
    ...over,
  };
}

function blockedPreview(blocker, over = {}) {
  return {
    ok: false,
    code: blocker.code,
    message: blocker.message,
    candidateId: CANDIDATE_ID,
    channel: 'stable',
    fromVersion: '1.0.0',
    toVersion: '1.1.0',
    kind: 'upgrade',
    gates: [{ id: blocker.gate, ok: false, code: blocker.code, detail: blocker.detail ?? {} }],
    blockers: [{ gate: blocker.gate, code: blocker.code, message: blocker.message }],
    consent: null,
    autoInstall: false,
    ...over,
  };
}

function readyState(extra = {}) {
  let s = createUpdateCenterState();
  s = updateCenterReducer(s, { type: 'status/loaded', result: statusFixture(), at: AT });
  s = updateCenterReducer(s, { type: 'check/loaded', result: checkFixture(), at: AT });
  s = updateCenterReducer(s, { type: 'preview/loaded', result: previewReadyFixture(), at: AT });
  s = updateCenterReducer(s, { type: 'tasks/set', activeTasks: 0, at: AT });
  return { ...s, ...extra };
}

/** Every <button ... data-update-action="X" ...> opening tag in the markup. */
function buttonTags(html, action) {
  return [...html.matchAll(new RegExp(`<button\\b[^>]*data-update-action="${action}"[^>]*>`, 'g'))].map((match) => match[0]);
}
function isDisabled(tag) {
  return tag === undefined || /\sdisabled(?:\s|=|>)/.test(tag);
}

// ---------------------------------------------------------------------------
// 1. Purity / browser safety
// ---------------------------------------------------------------------------

test('1. module is pure and browser-safe: no imports, no I/O, network, DOM, timers, logging or secrets', () => {
  assert.equal(/^\s*import\s/m.test(SOURCE), false, 'must not import anything');
  assert.equal(/\brequire\s*\(/.test(SOURCE), false);
  assert.equal(/\bprocess\./.test(SOURCE), false);
  assert.equal(/\bfetch\s*\(/.test(SOURCE), false);
  assert.equal(/\bXMLHttpRequest\b/.test(SOURCE), false);
  assert.equal(/\bconsole\./.test(SOURCE), false);
  assert.equal(/\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(SOURCE), false);
  assert.equal(/\blocalStorage\b|\bsessionStorage\b/.test(SOURCE), false);
  assert.equal(/\bwriteFile|\breadFileSync\b/.test(SOURCE), false);
  for (const name of ['renderUpdateCenter', 'selectUpdateCenter', 'updateCenterReducer', 'createUpdateCenterController', 'escapeHtml', 'stripSecrets']) {
    assert.equal(typeof updates[name], 'function', `${name} export`);
  }
  assert.equal(typeof renderUpdateCenterStyles(), 'string');
  assert.ok(renderUpdateCenterStyles().includes('color:inherit'));
  assert.equal(renderUpdateCenterStyles(), UPDATE_CENTER_STYLES);
});

// ---------------------------------------------------------------------------
// 2. Settings registry descriptor
// ---------------------------------------------------------------------------

test('2. registry-shaped Updates & Versions section + channel setting, with no auto-install setting', () => {
  assert.equal(UPDATE_CENTER_SETTINGS_SECTION.id, 'updates-versions');
  assert.equal(UPDATE_CENTER_SETTINGS_SECTION.title, 'Updates & Versions');
  for (const key of ['description', 'aliases', 'keywords']) assert.ok(UPDATE_CENTER_SETTINGS_SECTION[key], key);
  assert.ok(Array.isArray(UPDATE_CENTER_SETTINGS_SECTION.aliases) && Array.isArray(UPDATE_CENTER_SETTINGS_SECTION.keywords));

  assert.equal(UPDATE_CENTER_SETTINGS_DEFINITIONS.length, 1);
  const [channel] = UPDATE_CENTER_SETTINGS_DEFINITIONS;
  assert.equal(channel.id, 'updates.channel');
  assert.equal(channel.sectionId, 'updates-versions');
  assert.equal(channel.type, 'enum');
  assert.deepEqual(channel.options.map((option) => option.value), ['stable', 'beta', 'development']);
  assert.equal(channel.defaultValue, 'stable');
  assert.deepEqual(channel.allowedScopes, ['owner']);
  assert.ok(['current', 'proposed'].includes(channel.status));
  assert.ok(Array.isArray(channel.keywords) && Array.isArray(channel.aliases));
  assert.ok(channel.label && channel.description);
  assert.equal(/auto/i.test(JSON.stringify(UPDATE_CENTER_SETTINGS_DEFINITIONS)), false, 'no automatic-install setting may exist');
  assert.equal(UPDATE_CENTER_AUTO_INSTALL_SUPPORTED, false);
  assert.deepEqual(UPDATE_CENTER_CHANNELS, ['stable', 'beta', 'development']);
});

// ---------------------------------------------------------------------------
// 3. Installed facts + channels
// ---------------------------------------------------------------------------

test('3. installed version/channel, channel switcher and status-missing fallback render accessibly', () => {
  const html = renderUpdateCenter(createUpdateCenterState({ status: statusFixture() }), { now: NOW });
  assert.match(html, /^<section class="card setting-card update-center" id="v3-updates-card"[^>]*aria-labelledby="v3-updates-card-title"/);
  assert.match(html, /<h3 id="v3-updates-card-title">Updates &amp; Versions<\/h3>/);
  assert.match(html, /data-update-installed-version>1\.0\.0</);
  assert.match(html, /data-update-installed-channel="stable">Stable</);
  assert.match(html, /data-update-data-schema>1</);
  assert.match(html, /data-update-revision>3</);
  assert.match(html, /tabindex="-1"/);

  const channelButtons = buttonTags(html, 'channel');
  assert.equal(channelButtons.length, 3);
  for (const channel of UPDATE_CENTER_CHANNELS) {
    const tag = channelButtons.find((item) => item.includes(`data-channel="${channel}"`));
    assert.ok(tag, `channel button ${channel}`);
    assert.equal(tag.includes('aria-pressed="true"'), channel === 'stable', channel);
    assert.equal(isDisabled(tag), false, channel);
  }
  assert.match(html, /Changing channel drops any pending preview consent/);
  assert.match(html, /data-update-auto-install="disabled"/);
  assert.equal(isDisabled(buttonTags(html, 'check')[0]), false);

  const empty = renderUpdateCenter(createUpdateCenterState(), { now: NOW });
  assert.match(empty, /data-update-installed-known="false"/);
  assert.match(empty, /No installed version has been reported yet/);
  assert.ok(isDisabled(buttonTags(empty, 'check')[0]), 'check disabled without status');
  assert.ok(buttonTags(empty, 'channel').every(isDisabled), 'channels disabled without status');
  assert.match(empty, /data-update-check="idle"/);

  // busy state disables the channel switcher and marks the card aria-busy
  const busy = renderUpdateCenter(createUpdateCenterState({ status: statusFixture(), busy: 'channel' }), { now: NOW });
  assert.match(busy, /aria-busy="true"/);
  assert.ok(buttonTags(busy, 'channel').every(isDisabled));
});

// ---------------------------------------------------------------------------
// 4. Available candidate
// ---------------------------------------------------------------------------

test('4. available candidate shows version, changelog, size, compatibility and staged status; dynamic markup is escaped', () => {
  const hostile = `<img src=x onerror=alert(1)> "fast" & safe`;
  const check = checkFixture({
    notes: `- Faster startup\n- ${hostile}`,
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 2 } },
  });
  let s = createUpdateCenterState({ status: statusFixture() });
  s = updateCenterReducer(s, { type: 'check/loaded', result: check, at: AT });
  const html = renderUpdateCenter(s, { now: NOW });
  assert.match(html, /data-update-available="true"/);
  assert.match(html, /data-update-available-version>1\.1\.0</);
  assert.match(html, /Faster startup/);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<img'));
  assert.match(html, /data-update-size>3 MB · 2 artifacts</);
  assert.match(html, /Upgrade 1\.0\.0 → 1\.1\.0/);
  assert.match(html, /minimum installed version 1\.0\.0/);
  assert.match(html, /data schema 1 → 2 \(rollback across this change is refused\)/);
  assert.match(html, /Staged and verified/);
  assert.match(html, /data-update-candidate-id><code>1\.1\.0-abcdef123456<\/code>/);
  assert.match(html, /<strong>Stable:<\/strong> <code>1\.1\.0-abcdef12…<\/code>/);
  assert.match(html, /data-update-kind="upgrade">Upgrade</);
  assert.equal(isDisabled(buttonTags(html, 'preview')[0]), false);
  assert.match(html, /data-update-action="preview" data-candidate="1\.1\.0-abcdef123456"/);

  // adapter omitted enrichment: say "not reported" instead of inventing facts
  const bareResult = {
    ok: true, available: true, candidateId: CANDIDATE_ID, channel: 'stable', version: '1.1.0',
    staged: true, totalBytes: 1024, artifacts: 1, autoInstall: false,
  };
  const bare = updateCenterReducer(createUpdateCenterState({ status: statusFixture() }), { type: 'check/loaded', result: bareResult, at: AT });
  const bareHtml = renderUpdateCenter(bare, { now: NOW });
  assert.match(bareHtml, /No changelog was provided with this candidate/);
  assert.match(bareHtml, /Compatibility details were not reported/);
});

// ---------------------------------------------------------------------------
// 5. Ready preview + hidden consent token
// ---------------------------------------------------------------------------

test('5. ready preview renders gates, backup plan, size estimate and consent expiry without the token', () => {
  const s = readyState();
  const html = renderUpdateCenter(s, { now: NOW + 60_000 });
  assert.match(html, /data-update-preview="ready"/);
  assert.match(html, /Ready to install — version 1\.1\.0/);
  assert.match(html, /data-update-gate="activeTasks" data-update-gate-ok="true"/);
  assert.match(html, /data-update-gate="disk" data-update-gate-ok="true"/);
  assert.match(html, /No active tasks \(verified 0\)/);
  assert.match(html, /100 MB required, 900 MB available/);
  assert.match(html, /Verified backup plan: <code>backup-0123456789ab<\/code> — 50 MB · includes app \+ data/);
  assert.match(html, /data-update-estimate/);
  assert.match(html, /data-update-consent="hidden"/);
  assert.match(html, /data-update-consent-hidden="true"/);
  assert.match(html, /expires at 2026-12-21 12:15 UTC/);
  assert.match(html, /not shown here and is not written into this markup/);
  assert.ok(!html.includes(TOKEN));
  assert.ok(!html.includes(TOKEN.slice(0, 32)));
  assert.ok(!html.includes('abababab'));
  assert.equal(isDisabled(buttonTags(html, 'ask-install')[0]), false);
  assert.equal(buttonTags(html, 'later').length, 1);
  assert.equal(buttonTags(html, 'apply').length, 0, 'no direct install control before explicit confirmation');

  const view = selectUpdateCenter(s, { now: NOW + 60_000 });
  assert.equal(view.previewStatus, 'ready');
  assert.equal(view.install.ready, true);
  assert.equal(view.actions.apply, false, 'apply requires confirmation');
  assert.equal(view.actions.askInstall, true);
  assert.deepEqual(view.preview.consent, { present: true, expiresAt: EXPIRES, expired: false, hidden: true });
  assert.ok(!JSON.stringify(view).includes(TOKEN));

  const pub = stripSecrets(s);
  assert.equal(pub.consent.expiresAt, EXPIRES);
  assert.equal('token' in pub.consent, false);
  assert.ok(!JSON.stringify(pub).includes(TOKEN));
  assert.equal(s.consent.token, TOKEN, 'raw state keeps the token for the apply adapter only');
  assert.match(consentResultLabel(applyConsentResult(true, null)), /accepted/);

  // plain engine-shaped state ({status, check, preview}) is accepted directly
  const raw = { status: statusFixture(), check: checkFixture(), preview: previewReadyFixture(), activeTasks: 0, confirm: 'install' };
  const rawHtml = renderUpdateCenter(raw, { now: NOW + 60_000 });
  assert.match(rawHtml, /data-update-preview="ready"/);
  assert.match(rawHtml, /data-update-confirm="install"/);
  assert.equal(isDisabled(buttonTags(rawHtml, 'apply')[0]), false);
  assert.equal(rawHtml.includes(TOKEN), false, 'raw preview consent.token is never rendered');
});

// ---------------------------------------------------------------------------
// 6. Explicit install confirmation / idle gating
// ---------------------------------------------------------------------------

test('6. install confirmation is explicit; Update when idle is disabled for unknown/running tasks or expired consent', () => {
  let s = readyState();
  s = updateCenterReducer(s, { type: 'confirm/set', value: 'install' });
  assert.equal(s.confirm, 'install');

  const idleHtml = renderUpdateCenter(s, { now: NOW + 1000 });
  assert.match(idleHtml, /data-update-confirm="install"/);
  assert.match(idleHtml, /role="group" aria-labelledby="v3-updates-card-confirm-title"/);
  assert.match(idleHtml, /Confirm update to 1\.1\.0/);
  assert.match(idleHtml, /Vanthor backs up the app and owner data first/);
  assert.doesNotMatch(idleHtml, /\bShall\b/);
  assert.match(idleHtml, /data-update-rollback-warning/);
  assert.match(idleHtml, /keeps live owner data/);
  assert.match(idleHtml, /data-update-idle-state="idle"/);
  assert.match(idleHtml, /No active tasks are running — update when idle is available/);
  assert.equal(isDisabled(buttonTags(idleHtml, 'apply')[0]), false);
  assert.match(idleHtml, /data-update-action="apply"[^>]*>Install update now</);
  assert.match(idleHtml, /aria-describedby="v3-updates-card-idle-hint"/);
  assert.ok(idleHtml.includes('id="v3-updates-card-idle-hint"'));

  const busyHtml = renderUpdateCenter(s, { now: NOW + 1000, activeTasks: 2 });
  assert.ok(isDisabled(buttonTags(busyHtml, 'apply')[0]), 'apply disabled while tasks run');
  assert.match(busyHtml, /data-update-install-blocked="active-task"/);
  assert.match(busyHtml, /data-update-install-blocked-code="active_tasks_running"/);
  assert.match(busyHtml, /2 active task\(s\) are running\. Update when idle/);
  assert.match(busyHtml, /data-update-idle-state="busy"/);

  const unknownHtml = renderUpdateCenter(s, { now: NOW + 1000, activeTasks: null });
  assert.ok(isDisabled(buttonTags(unknownHtml, 'apply')[0]), 'unknown tasks are never idle');
  assert.match(unknownHtml, /data-update-install-blocked-code="active_tasks_unknown"/);
  assert.match(unknownHtml, /Active-task count not verified/);
  assert.match(unknownHtml, /data-update-idle-state="unknown"/);

  const expiredHtml = renderUpdateCenter(s, { now: Date.parse(EXPIRES) + 1000 });
  assert.match(expiredHtml, /data-update-preview="expired"/);
  assert.match(expiredHtml, /Preview consent expired/);
  assert.match(expiredHtml, /expired at 2026-12-21 12:15 UTC/);
  assert.equal(buttonTags(expiredHtml, 'apply').length, 0);
  assert.equal(buttonTags(expiredHtml, 'preview').some(isDisabled), false, 'Preview again stays available');
  // boundary: exactly at expiry the consent is already invalid; 1 ms before it is valid
  assert.equal(selectUpdateCenter(readyState(), { now: Date.parse(EXPIRES) }).previewStatus, 'expired');
  assert.equal(selectUpdateCenter(readyState(), { now: Date.parse(EXPIRES) - 1 }).previewStatus, 'ready');

  // the reducer refuses a confirmation without a ready preview/consent
  assert.equal(updateCenterReducer(createUpdateCenterState(), { type: 'confirm/set', value: 'install' }).confirm, null);
  const blocked = updateCenterReducer(
    createUpdateCenterState({ status: statusFixture() }),
    { type: 'preview/loaded', result: blockedPreview({ gate: 'activeTasks', code: 'active_tasks_unknown', message: 'unknown' }), at: AT },
  );
  assert.equal(updateCenterReducer(blocked, { type: 'confirm/set', value: 'install' }).confirm, null);
});

// ---------------------------------------------------------------------------
// 7. Blockers
// ---------------------------------------------------------------------------

test('7. active-task, disk and schema blockers render classified alerts with remedies and no install action', () => {
  const cases = [
    [
      { gate: 'activeTasks', code: 'active_tasks_unknown', message: 'the active-task count is unknown; pass a verified count of 0 to continue', detail: { activeTasks: null } },
      'active-task', 'Active-task count not verified', /Finish or pause running tasks/,
    ],
    [
      { gate: 'activeTasks', code: 'active_tasks_running', message: '2 active task(s) must finish before the update can be previewed as ready', detail: { activeTasks: 2 } },
      'active-task', 'Active tasks are running', /2 active task\(s\) running/,
    ],
    [
      { gate: 'disk', code: 'insufficient_disk', message: 'need 89128960 bytes free, 1024 available', detail: { availableBytes: 1024, requiredBytes: 89128960 } },
      'disk', 'Not enough disk space: 85 MB required, 1 KB available', /Free disk space/,
    ],
    [
      { gate: 'compatibility', code: 'data_schema_incompatible', message: 'candidate expects data schema 2, current data schema is 1', detail: { message: 'candidate expects data schema 2, current data schema is 1' } },
      'schema', 'Data schema mismatch', /rollback across a schema change is refused/,
    ],
  ];
  for (const [blocker, kind, text, remedy] of cases) {
    let s = createUpdateCenterState({ status: statusFixture() });
    s = updateCenterReducer(s, { type: 'check/loaded', result: checkFixture(), at: AT });
    s = updateCenterReducer(s, { type: 'preview/loaded', result: blockedPreview(blocker), at: AT });
    assert.equal(s.consent, null);
    assert.equal(s.confirm, null);
    const html = renderUpdateCenter(s, { now: NOW, activeTasks: 0 });
    assert.match(html, /data-update-preview="blocked"/, kind);
    assert.match(html, new RegExp(`data-update-blocker="${kind}"`), kind);
    assert.ok(html.includes(`data-update-code="${blocker.code}"`), `${kind} code attribute`);
    assert.ok(html.includes(blocker.message), `${kind} runtime message`);
    assert.ok(html.includes(text), `${kind} title/summary`);
    assert.match(html, remedy, kind);
    assert.match(html, /role="alert"/);
    assert.match(html, /data-update-preview="blocked" data-update-code=/, kind);
    assert.equal(buttonTags(html, 'ask-install').length, 0, kind);
    assert.equal(buttonTags(html, 'apply').length, 0, kind);
    assert.match(html, /data-update-action="preview"[^>]*>Preview again</, kind);
    assert.equal(s.lastResult.outcome, 'blocked', kind);
    assert.equal(s.lastResult.code, blocker.code, kind);
  }

  // failure budget keeps retryAfter and is classified as its own blocker kind
  const budgetBlocker = { gate: 'failureBudget', code: 'too_many_failures', message: 'failed-attempt budget exhausted' };
  const budget = updateCenterReducer(
    updateCenterReducer(createUpdateCenterState({ status: statusFixture() }), { type: 'check/loaded', result: checkFixture(), at: AT }),
    { type: 'preview/loaded', result: blockedPreview(budgetBlocker, { gates: [], retryAfter: '2026-12-21T12:10:00.000Z', failures: 3 }), at: AT },
  );
  const budgetHtml = renderUpdateCenter(budget, { now: NOW });
  assert.match(budgetHtml, /data-update-blocker="failure-budget"/);
  assert.match(budgetHtml, /Retry after 2026-12-21 12:10 UTC/);
  assert.match(budgetHtml, /Failed-attempt limit reached/);
});

// ---------------------------------------------------------------------------
// 8. Failed / unavailable check
// ---------------------------------------------------------------------------

test('8. check failures and unavailable candidates explain the code and clear stale preview/consent state', () => {
  const failed = updateCenterReducer(readyState(), {
    type: 'check/loaded',
    result: { ok: false, code: 'artifact_sha256_mismatch', message: 'artifact payload/lib/feature.js sha256 mismatch' },
    at: AT,
  });
  assert.equal(failed.check.ok, false);
  assert.equal(failed.consent, null);
  assert.equal(failed.preview, null);
  assert.equal(failed.candidateId, null);
  assert.equal(failed.lastResult.outcome, 'failed');
  const failedHtml = renderUpdateCenter(failed, { now: NOW });
  assert.match(failedHtml, /data-update-check="failed"/);
  assert.match(failedHtml, /Update check failed/);
  assert.match(failedHtml, /does not match its declared SHA-256/);
  assert.match(failedHtml, /data-update-code="artifact_sha256_mismatch"/);
  assert.match(failedHtml, /data-update-outcome="failed"/);
  assert.match(failedHtml, /role="alert"/);
  assert.equal(buttonTags(failedHtml, 'preview').length, 0, 'no preview action without an available candidate');

  const unavailable = [
    ['no_change', /already installed/],
    ['downgrade_not_allowed', /does not allow a downgrade/],
    ['data_schema_incompatible', /different data schema/],
    ['incompatible_current_version', /does not support the installed version/],
  ];
  for (const [code, text] of unavailable) {
    const s = updateCenterReducer(createUpdateCenterState({ status: statusFixture() }), {
      type: 'check/loaded',
      result: { ok: true, available: false, code, version: '1.1.0', message: 'runtime detail' },
      at: AT,
    });
    const html = renderUpdateCenter(s, { now: NOW });
    assert.match(html, /data-update-check="unavailable"/);
    assert.match(html, new RegExp(`data-update-code="${code}"`));
    assert.match(html, text);
    assert.match(html, /data-update-outcome="unavailable"/);
    assert.equal(s.lastResult.ok, true);
    assert.equal(s.lastResult.outcome, 'unavailable');
    assert.equal(buttonTags(html, 'preview').length, 0);
  }
});

// ---------------------------------------------------------------------------
// 9. Apply failures + consent outcome
// ---------------------------------------------------------------------------

test('9. apply failures render alerted last results with the consent-token outcome and clear local consent', () => {
  const expired = updateCenterReducer(readyState({ confirm: 'install' }), {
    type: 'apply/loaded',
    result: { ok: false, code: 'consent_expired', message: 'the consent token has expired; run preview again', candidateId: CANDIDATE_ID },
    at: AT,
  });
  assert.equal(expired.consent, null);
  assert.equal(expired.preview, null);
  assert.equal(expired.confirm, null);
  assert.equal(expired.lastResult.outcome, 'blocked');
  assert.equal(expired.lastResult.consentResult, 'expired');
  const expiredHtml = renderUpdateCenter(expired, { now: NOW });
  assert.match(expiredHtml, /data-update-consent-result="expired"/);
  assert.match(expiredHtml, /expired — preview again/);
  assert.match(expiredHtml, /data-update-result-error/);
  assert.match(expiredHtml, /data-update-code="consent_expired"/);
  assert.match(expiredHtml, /role="alert"/);
  assert.ok(!expiredHtml.includes(TOKEN));

  const rolledBack = updateCenterReducer(readyState({ confirm: 'install' }), {
    type: 'apply/loaded',
    result: {
      ok: false, code: 'apply_failed_rolled_back', candidateId: CANDIDATE_ID, fromVersion: '1.0.0', toVersion: '1.1.0',
      backupId: BACKUP_ID, rolledBack: true, autoInstall: false,
      message: 'the update failed during staging and was rolled back; the previous version and owner data are intact',
      cause: 'injected_fault',
    },
    at: AT,
  });
  assert.equal(rolledBack.lastResult.outcome, 'failed');
  assert.equal(rolledBack.lastResult.rolledBack, true);
  assert.equal(rolledBack.consent, null);
  const rolledHtml = renderUpdateCenter(rolledBack, { now: NOW });
  assert.match(rolledHtml, /Update failed and was rolled back/);
  assert.match(rolledHtml, /injected_fault/);
  assert.match(rolledHtml, /data-update-outcome="failed"/);
  assert.match(rolledHtml, /data-update-code="apply_failed_rolled_back"/);

  const rollbackFailed = updateCenterReducer(readyState({ confirm: 'install' }), {
    type: 'apply/loaded',
    result: { ok: false, code: 'rollback_failed', message: 'automatic rollback could not complete', cause: 'disk_full' },
    at: AT,
  });
  assert.equal(rollbackFailed.lastResult.outcome, 'failed');
  assert.match(renderUpdateCenter(rollbackFailed, { now: NOW }), /automatic rollback could not complete/);

  const invalid = updateCenterReducer(readyState({ confirm: 'install' }), {
    type: 'apply/loaded',
    result: { ok: false, code: 'consent_invalid', message: 'the consent token does not match the pending preview' },
    at: AT,
  });
  assert.equal(invalid.lastResult.consentResult, 'invalid');
  assert.equal(invalid.lastResult.outcome, 'blocked');
  const invalidHtml = renderUpdateCenter(invalid, { now: NOW });
  assert.match(invalidHtml, /data-update-consent-result="invalid"/);
  assert.match(invalidHtml, /rejected — the token did not match the pending preview/);
  assert.match(invalidHtml, /Consent token not accepted/);

  // other pre-apply gates keep the same blocked outcome vocabulary
  for (const code of ['active_tasks_unknown', 'active_tasks_running', 'insufficient_disk', 'too_many_failures']) {
    const r = buildLastResult('apply', { ok: false, code, message: 'x' }, AT);
    assert.equal(r.outcome, 'blocked', code);
    assert.equal(r.consentResult, null, code);
  }
});

// ---------------------------------------------------------------------------
// 10. Apply success
// ---------------------------------------------------------------------------

test('10. successful apply updates installed facts, clears the consent and reports the consumed token', () => {
  const after = updateCenterReducer(readyState({ confirm: 'install' }), {
    type: 'apply/loaded',
    result: {
      ok: true, candidateId: CANDIDATE_ID, fromVersion: '1.0.0', toVersion: '1.1.0', backupId: BACKUP_ID,
      appliedFiles: ['lib/feature.js'], dataPreserved: true, dataSchemaVersion: 2, revision: 4, autoInstall: false,
    },
    at: AT,
  });
  assert.equal(after.consent, null);
  assert.equal(after.preview, null);
  assert.equal(after.check, null);
  assert.equal(after.confirm, null);
  assert.equal(after.status.version, '1.1.0');
  assert.equal(after.status.dataSchemaVersion, 2);
  assert.equal(after.status.revision, 4);
  assert.equal(after.status.backupId, BACKUP_ID);
  assert.equal(after.status.previousVersion, '1.0.0');
  assert.equal(after.lastResult.outcome, 'success');
  assert.equal(after.lastResult.consentResult, 'accepted');
  const html = renderUpdateCenter(after, { now: NOW });
  assert.match(html, /data-update-installed-version>1\.1\.0</);
  assert.match(html, /data-update-data-schema>2</);
  assert.match(html, /data-update-consent-result="accepted"/);
  assert.match(html, /accepted — one-time token consumed/);
  assert.match(html, /Update installed/);
  assert.match(html, /data-update-outcome="success"/);
  assert.ok(!html.includes(TOKEN));
  assert.match(html, /data-update-rollback-available="true"/);
});

// ---------------------------------------------------------------------------
// 11. Rollback
// ---------------------------------------------------------------------------

test('11. rollback warning, explicit confirmation, schema refusal and success are represented', () => {
  const withBackup = statusFixture({ version: '1.1.0', previousVersion: '1.0.0', dataSchemaVersion: 2, backupId: BACKUP_ID });
  let s = createUpdateCenterState({ status: withBackup });
  const html = renderUpdateCenter(s, { now: NOW });
  assert.match(html, /data-update-rollback data-update-rollback-available="true"/);
  assert.match(html, /data-update-rollback-warning/);
  assert.match(html, /keeps live owner data/);
  assert.match(html, /never automatic/);
  assert.match(html, /refused/);
  assert.match(html, /Previous version: <strong>1\.0\.0<\/strong>/);
  assert.equal(isDisabled(buttonTags(html, 'ask-rollback')[0]), false);
  assert.equal(buttonTags(html, 'rollback').length, 0, 'no direct rollback before confirmation');

  s = updateCenterReducer(s, { type: 'confirm/set', value: 'rollback' });
  assert.equal(s.confirm, 'rollback');
  const confirmHtml = renderUpdateCenter(s, { now: NOW });
  assert.match(confirmHtml, /data-update-confirm="rollback"/);
  assert.match(confirmHtml, /Confirm rollback to 1\.0\.0/);
  assert.ok(confirmHtml.includes('Live owner data is not replaced or deleted'));
  assert.match(confirmHtml, /data-update-action="rollback"/);
  assert.equal(isDisabled(buttonTags(confirmHtml, 'rollback')[0]), false);

  // Escape cancels; other keys do nothing; no backup means no confirmation
  assert.equal(handleUpdateCenterKey(s, 'Escape').confirm, null);
  assert.equal(handleUpdateCenterKey(s, 'Enter'), s);
  const noBackup = createUpdateCenterState({ status: statusFixture() });
  assert.match(renderUpdateCenter(noBackup, { now: NOW }), /data-update-rollback-available="false"/);
  assert.equal(buttonTags(renderUpdateCenter(noBackup, { now: NOW }), 'ask-rollback').length, 0);
  assert.equal(updateCenterReducer(noBackup, { type: 'confirm/set', value: 'rollback' }).confirm, null);

  const refused = updateCenterReducer(s, {
    type: 'rollback/loaded',
    result: { ok: false, code: 'incompatible_downgrade', message: 'rollback refused: data schema differs', dataPreserved: true, version: '1.1.0' },
    at: AT,
  });
  assert.equal(refused.status.backupId, BACKUP_ID, 'backup stays available after refusal');
  assert.equal(refused.lastResult.outcome, 'blocked');
  const refusedHtml = renderUpdateCenter(refused, { now: NOW });
  assert.match(refusedHtml, /Rollback refused — data schema changed/);
  assert.match(refusedHtml, /data-update-outcome="blocked"/);

  const done = updateCenterReducer(s, {
    type: 'rollback/loaded',
    result: {
      ok: true, backupId: BACKUP_ID, fromVersion: '1.1.0', toVersion: '1.0.0', dataSchemaVersion: 2,
      dataPreserved: true, restoredFiles: 2, revision: 5, autoInstall: false,
    },
    at: AT,
  });
  assert.equal(done.status.version, '1.0.0');
  assert.equal(done.status.backupId, null);
  assert.equal(done.confirm, null);
  assert.equal(done.lastResult.outcome, 'success');
  const doneHtml = renderUpdateCenter(done, { now: NOW });
  assert.match(doneHtml, /Rollback complete/);
  assert.match(doneHtml, /Live owner data was preserved/);
  assert.match(doneHtml, /data-update-rollback-available="false"/);
});

// ---------------------------------------------------------------------------
// 12. Channel switching
// ---------------------------------------------------------------------------

test('12. channel change clears preview/consent and cross-channel candidate; unknown channels are called out', () => {
  const changed = updateCenterReducer(readyState({ confirm: 'install' }), {
    type: 'channel/loaded',
    result: { ok: true, channel: 'beta', changed: true, previousChannel: 'stable', revision: 5 },
    at: AT,
  });
  assert.equal(changed.status.channel, 'beta');
  assert.equal(changed.status.revision, 5);
  assert.equal(changed.check, null);
  assert.equal(changed.preview, null);
  assert.equal(changed.consent, null);
  assert.equal(changed.confirm, null);
  assert.equal(changed.deferred, false);
  const html = renderUpdateCenter(changed, { now: NOW });
  assert.match(html, /Channel switched to Beta/);
  assert.match(html, /Previous channel: Stable/);
  assert.match(html, /data-update-installed-channel="beta">Beta</);
  assert.match(html, /data-update-notice/);
  assert.match(html, /Pending preview consent was dropped/);
  const betaButton = buttonTags(html, 'channel').find((tag) => tag.includes('data-channel="beta"'));
  assert.match(betaButton, /aria-pressed="true"/);
  assert.equal(buttonTags(html, 'preview').length, 0, 'old-channel candidate cannot be previewed');

  // a no-op channel call leaves a ready preview untouched
  const same = updateCenterReducer(readyState(), {
    type: 'channel/loaded',
    result: { ok: true, channel: 'stable', changed: false, version: '1.0.0', revision: 3 },
    at: AT,
  });
  assert.notEqual(same.preview, null);
  assert.equal(same.consent.token, TOKEN);
  assert.equal(same.lastResult.outcome, 'info');

  // unknown channel reported by the runtime: warn, disable switching, stay honest
  const unknown = createUpdateCenterState({ status: { ...statusFixture(), channel: 'nightly' } });
  const unknownHtml = renderUpdateCenter(unknown, { now: NOW });
  assert.match(unknownHtml, /data-update-channel-unknown/);
  assert.match(unknownHtml, /unrecognised channel/);
  assert.ok(buttonTags(unknownHtml, 'channel').every(isDisabled));
  assert.equal(selectUpdateCenter(unknown, { now: NOW }).installed.channelSupported, false);
  // a rejected channel change renders as a failed result and keeps the old channel
  const rejected = updateCenterReducer(createUpdateCenterState({ status: statusFixture() }), {
    type: 'channel/loaded', result: { ok: false, code: 'invalid_channel', message: 'channel must be one of stable, beta, development' }, at: AT,
  });
  assert.equal(rejected.status.channel, 'stable');
  assert.equal(rejected.lastResult.outcome, 'failed');
  assert.match(renderUpdateCenter(rejected, { now: NOW }), /Channel change failed/);
});

// ---------------------------------------------------------------------------
// 13. Automatic install always disabled
// ---------------------------------------------------------------------------

test('13. automatic installation is always shown disabled with no toggle, checkbox or enable action', () => {
  const states = [createUpdateCenterState(), readyState(), updateCenterReducer(readyState(), { type: 'confirm/set', value: 'install' })];
  for (const s of states) {
    const html = renderUpdateCenter(s, { now: NOW });
    assert.match(html, /data-update-auto-install="disabled" aria-disabled="true"/);
    assert.match(html, /Disabled — automatic installation is not supported/);
    assert.match(html, /There is no toggle/);
    assert.equal(html.includes('<input'), false);
    assert.equal(html.includes('data-update-action="auto'), false);
    assert.equal(html.includes('data-update-action="enable'), false);
    assert.equal(/type="checkbox"|role="switch"/.test(html), false);
  }
  assert.equal(UPDATE_CENTER_AUTO_INSTALL_SUPPORTED, false);
  const view = selectUpdateCenter(readyState(), { now: NOW });
  assert.deepEqual(view.automaticInstall, { supported: false, enabled: false, label: 'Disabled — not supported' });

  // a runtime claiming autoInstall:true gets an explicit warning and nothing more
  const weird = createUpdateCenterState({ status: { ...statusFixture(), autoInstall: true } });
  const weirdView = selectUpdateCenter(weird, { now: NOW });
  assert.equal(weirdView.installed.runtimeReportedAutoInstall, true);
  assert.equal(weirdView.automaticInstall.supported, false);
  assert.equal(weirdView.automaticInstall.enabled, false);
  const weirdHtml = renderUpdateCenter(weird, { now: NOW });
  assert.match(weirdHtml, /data-update-auto-install-warning/);
  assert.match(weirdHtml, /autoInstall:true/);
  assert.match(weirdHtml, /data-update-auto-install="disabled"/);
  assert.equal(/type="checkbox"|role="switch"/.test(weirdHtml), false);
});

// ---------------------------------------------------------------------------
// 14. Token leak prevention
// ---------------------------------------------------------------------------

test('14. consent token never leaks into HTML, view, public state, errors, notes or audit-derived text', () => {
  let s = createUpdateCenterState({ status: statusFixture() });
  s = updateCenterReducer(s, { type: 'check/loaded', result: { ...checkFixture(), notes: `- leaked ${TOKEN}` }, at: AT });
  s = updateCenterReducer(s, { type: 'preview/loaded', result: { ...previewReadyFixture(), message: `maybe ${TOKEN}` }, at: AT });
  s = updateCenterReducer(s, { type: 'action/error', action: 'check', error: { code: 'leaky', message: `runtime echoed ${TOKEN}` }, at: AT });
  s = { ...s, lastResult: { ...s.lastResult, message: `see ${TOKEN}`, detail: `token ${TOKEN}` } };

  const html = renderUpdateCenter(s, { now: NOW + 60_000 });
  assert.equal(html.includes(TOKEN), false);
  assert.equal(html.includes(TOKEN.slice(0, 32)), false);
  assert.match(html, /\[consent token hidden\]/);
  assert.equal(html.includes('abababab'), false);

  const view = selectUpdateCenter(s, { now: NOW + 60_000 });
  assert.equal(JSON.stringify(view).includes(TOKEN), false);
  const pub = stripSecrets(s);
  assert.equal(JSON.stringify(pub).includes(TOKEN), false);
  assert.equal('token' in pub.consent, false);
  assert.equal(pub.consent.expiresAt, EXPIRES);
  assert.equal(JSON.stringify(stripSecrets({ nested: { consentToken: TOKEN, text: TOKEN } })).includes(TOKEN), false);

  // generic helper: known token and token-like 64-hex values are both redacted
  assert.equal(redactSecrets(`a ${TOKEN} b`, [TOKEN]), 'a [consent token hidden] b');
  assert.equal(redactSecrets(`digest ${'f'.repeat(64)}`, []), 'digest [digest hidden]');
  assert.equal(redactSecrets('nothing secret', [TOKEN]), 'nothing secret');
});

// ---------------------------------------------------------------------------
// 15. Escaping
// ---------------------------------------------------------------------------

test('15. every dynamic string is escaped in text and attribute contexts', () => {
  const evil = `"><script>alert('x')</script><img src=x onerror=alert(1)>`;
  const s = createUpdateCenterState({
    status: {
      ok: true, installId: 'i', version: `1.0.0-${evil}`, channel: evil, dataSchemaVersion: 1, revision: 1,
      stagedCandidates: { [evil]: [evil] }, audit: { count: 1, recent: [{ at: AT, action: evil, outcome: evil, code: evil, candidateId: evil }] },
      backupId: evil, previousVersion: evil,
    },
    error: { action: 'check', code: evil, message: evil, at: AT },
    lastResult: { action: 'check', ok: false, outcome: 'failed', title: evil, message: evil, detail: evil, code: evil, at: AT, candidateId: evil, backupId: evil, cause: evil },
    notice: evil,
  });
  const html = renderUpdateCenter(s, { now: NOW });
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('onerror=alert(1)>'), false);
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&quot;&gt;&lt;script&gt;'));
  assert.equal(escapeHtml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');

  // a candidate id can only appear inside a quoted, escaped attribute
  const candidate = updateCenterReducer(createUpdateCenterState({ status: statusFixture() }), {
    type: 'check/loaded',
    result: checkFixture({ candidateId: evil, notes: [evil] }),
    at: AT,
  });
  const candidateHtml = renderUpdateCenter(candidate, { now: NOW });
  assert.ok(candidateHtml.includes(`data-candidate="&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;`));
  assert.equal(candidateHtml.includes('<script>'), false);
});

// ---------------------------------------------------------------------------
// 16. Accessibility + keyboard
// ---------------------------------------------------------------------------

test('16. accessible structure: labelled region/headings/live regions, native buttons, described controls, Escape', () => {
  const s = updateCenterReducer(readyState(), { type: 'confirm/set', value: 'install' });
  const html = renderUpdateCenter(s, { now: NOW });
  assert.match(html, /^<section[^>]*aria-labelledby="v3-updates-card-title"[^>]*aria-busy="false"/);
  assert.match(html, /<h3 id="v3-updates-card-title">/);
  assert.match(html, /\s<h4>/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /<fieldset[^>]*data-update-channels/);
  assert.match(html, /<legend>Update channel<\/legend>/);
  assert.match(html, /aria-describedby="v3-updates-card-idle-hint"/);
  assert.ok(html.includes('id="v3-updates-card-idle-hint"'));
  assert.match(html, /aria-describedby="v3-updates-card-check-hint"/);
  assert.ok(html.includes('id="v3-updates-card-check-hint"'));
  assert.ok(html.includes('id="v3-updates-card-preview-hint"'));
  assert.match(html, /<ul class="update-center__gates" data-update-gates aria-label="Preview gates">/);
  assert.match(html, /update-center__sr">Passed: <\/span>/);
  // every data-update-action lives on a native type="button" control
  const controls = [...html.matchAll(/<([a-z]+)\b[^>]*data-update-action="[^"]+"[^>]*>/g)];
  assert.ok(controls.length > 0);
  for (const match of controls) {
    assert.equal(match[1], 'button');
    assert.match(match[0], /type="button"/);
  }
  assert.equal(/onclick=/.test(html), false, 'no inline handlers; the host wires data-update-action');

  const busy = { ...s, busy: 'apply' };
  const busyHtml = renderUpdateCenter(busy, { now: NOW });
  assert.match(busyHtml, /aria-busy="true"/);
  assert.match(busyHtml, /data-update-phase="installing"/);
  assert.match(busyHtml, />Installing…</);
  assert.ok(isDisabled(buttonTags(busyHtml, 'apply')[0]));
  assert.match(busyHtml, /aria-disabled="true"/);

  // keyboard: Escape cancels the open confirmation, other keys are untouched
  const escaped = handleUpdateCenterKey(s, 'Escape');
  assert.equal(escaped.confirm, null);
  assert.notEqual(escaped, s);
  assert.equal(handleUpdateCenterKey(s, 'Tab'), s);
  assert.equal(handleUpdateCenterKey(s, 'Enter'), s);
  assert.ok(html.includes('Escape cancels this confirmation'));
});

// ---------------------------------------------------------------------------
// 17. Controller full flow
// ---------------------------------------------------------------------------

test('17. controller wires adapters, requires explicit confirmation, passes the token once and never exposes it', async () => {
  const calls = [];
  let currentStatus = statusFixture();
  const patch = (value) => { currentStatus = { ...currentStatus, ...value }; };
  const record = (name, result) => async (args) => {
    calls.push([name, args]);
    return typeof result === 'function' ? result(args) : result;
  };
  const controller = createUpdateCenterController({
    getStatus: record('getStatus', () => currentStatus),
    getActiveTasks: record('getActiveTasks', 0),
    checkNow: record('checkNow', checkFixture()),
    previewUpdate: record('previewUpdate', previewReadyFixture()),
    applyUpdate: record('applyUpdate', (args) => {
      assert.equal(args.consentToken, TOKEN);
      patch({ version: '1.1.0', dataSchemaVersion: 2, revision: 4, backupId: BACKUP_ID, previousVersion: '1.0.0', pendingConsent: false, stagedCandidates: { stable: [], beta: [], development: [] } });
      return {
        ok: true, candidateId: CANDIDATE_ID, fromVersion: '1.0.0', toVersion: '1.1.0', backupId: BACKUP_ID,
        appliedFiles: ['lib/feature.js'], dataPreserved: true, dataSchemaVersion: 2, revision: 4, autoInstall: false,
      };
    }),
    rollbackUpdate: record('rollbackUpdate', () => {
      patch({ version: '1.0.0', previousVersion: '1.1.0', backupId: null, revision: 6 });
      return { ok: true, backupId: BACKUP_ID, fromVersion: '1.1.0', toVersion: '1.0.0', dataSchemaVersion: 2, dataPreserved: true, restoredFiles: 2, revision: 6, autoInstall: false };
    }),
    setChannel: record('setChannel', () => {
      patch({ channel: 'beta', revision: 7 });
      return { ok: true, channel: 'beta', changed: true, previousChannel: 'stable', revision: 7 };
    }),
    now: () => NOW + 1000,
  });
  const snapshots = [];
  const unsubscribe = controller.subscribe((snapshot) => snapshots.push(snapshot));

  await controller.refresh();
  assert.equal(controller.getState().status.version, '1.0.0');
  await controller.checkNow();
  assert.deepEqual(calls.find(([name]) => name === 'checkNow')[1], { channel: 'stable' });
  assert.equal(controller.getState().check.candidateId, CANDIDATE_ID);
  await controller.preview();
  assert.deepEqual(calls.find(([name]) => name === 'previewUpdate')[1], { candidateId: CANDIDATE_ID, activeTasks: 0 });
  assert.equal(controller.getState().confirm, null);

  // applying before confirming is refused locally and never reaches the adapter
  const refused = await controller.applyUpdate();
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'consent_required');
  assert.equal(calls.filter(([name]) => name === 'applyUpdate').length, 0);
  assert.ok(!JSON.stringify(snapshots).includes(TOKEN), 'subscribers only see public state');
  assert.ok(!JSON.stringify(controller.getPublicState()).includes(TOKEN));

  controller.confirmInstall();
  assert.equal(controller.getState().confirm, 'install');
  assert.ok(!controller.render().includes(TOKEN));
  const applied = await controller.applyUpdate();
  assert.equal(applied.ok, true);
  assert.deepEqual(calls.find(([name]) => name === 'applyUpdate')[1], { candidateId: CANDIDATE_ID, consentToken: TOKEN, activeTasks: 0 });
  assert.equal(controller.getState().consent, null);
  assert.equal(controller.getState().status.version, '1.1.0');
  assert.equal(controller.getState().lastResult.consentResult, 'accepted');
  assert.ok(!JSON.stringify(controller.getPublicState()).includes(TOKEN));
  assert.ok(!JSON.stringify(controller.getView()).includes(TOKEN));
  assert.ok(!controller.render().includes(TOKEN));

  // rollback needs confirmation; Escape cancels it through the controller
  const rollbackRefused = await controller.rollback();
  assert.equal(rollbackRefused.code, 'rollback_confirmation_required');
  assert.equal(calls.filter(([name]) => name === 'rollbackUpdate').length, 0);
  controller.confirmRollback();
  assert.equal(controller.getState().confirm, 'rollback');
  controller.cancelConfirm();
  assert.equal(controller.getState().confirm, null);
  controller.confirmRollback();
  assert.equal(controller.handleKey('Escape'), true);
  assert.equal(controller.getState().confirm, null);
  controller.confirmRollback();
  const rolled = await controller.rollback();
  assert.equal(rolled.ok, true);
  assert.deepEqual(calls.find(([name]) => name === 'rollbackUpdate')[1], { backupId: BACKUP_ID, confirm: true });
  assert.equal(controller.getState().status.version, '1.0.0');
  assert.equal(controller.getState().status.backupId, null);
  assert.equal(controller.getState().lastResult.action, 'rollback');

  // channel switch reaches the adapter; an invalid channel is rejected locally
  await controller.setChannel('beta');
  assert.deepEqual(calls.find(([name]) => name === 'setChannel')[1], { channel: 'beta' });
  assert.equal(controller.getState().status.channel, 'beta');
  const bad = await controller.setChannel('nightly');
  assert.equal(bad.ok, false);
  assert.equal(calls.filter(([name]) => name === 'setChannel').length, 1);
  assert.equal(controller.getState().error.code, 'invalid_channel');
  unsubscribe();
});

// ---------------------------------------------------------------------------
// 18. Controller fail-closed paths
// ---------------------------------------------------------------------------

test('18. controller fails closed: unknown/running tasks and expiry never call apply; missing adapters surface alerts', async () => {
  const calls = [];
  let active = null; // unknown on purpose
  let nowMs = NOW + 1000;
  const controller = createUpdateCenterController({
    getStatus: async () => statusFixture({ audit: { count: 0, recent: [] } }),
    getActiveTasks: async () => active,
    checkNow: async () => checkFixture(),
    previewUpdate: async (args) => { calls.push(['previewUpdate', args]); return previewReadyFixture(); },
    applyUpdate: async (args) => { calls.push(['applyUpdate', args]); return { ok: true, fromVersion: '1.0.0', toVersion: '1.1.0', dataSchemaVersion: 1, revision: 4, autoInstall: false }; },
    now: () => nowMs,
  });
  await controller.refresh();
  await controller.checkNow();
  await controller.preview();
  const previewArgs = calls.find(([name]) => name === 'previewUpdate')[1];
  assert.equal(previewArgs.activeTasks, undefined, 'unknown active tasks are passed as undefined, never 0');
  assert.equal(controller.getState().activeTasks, null);
  controller.confirmInstall();

  const blocked = await controller.applyUpdate();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'active_tasks_unknown');
  assert.equal(controller.getState().error.code, 'active_tasks_unknown');
  assert.equal(calls.filter(([name]) => name === 'applyUpdate').length, 0);
  assert.notEqual(controller.getState().consent, null, 'a blocked local attempt does not consume consent');
  assert.equal(controller.getState().confirm, 'install');
  assert.match(controller.render({ now: NOW + 1000 }), /data-update-install-blocked-code="active_tasks_unknown"/);

  active = 2;
  const running = await controller.applyUpdate();
  assert.equal(running.code, 'active_tasks_running');
  assert.equal(calls.filter(([name]) => name === 'applyUpdate').length, 0);
  active = 0;

  // consent expires locally: report consent_expired, clear preview/consent, never call the adapter
  nowMs = Date.parse(EXPIRES) + 5000;
  const expired = await controller.applyUpdate();
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'consent_expired');
  assert.equal(calls.filter(([name]) => name === 'applyUpdate').length, 0);
  assert.equal(controller.getState().consent, null);
  assert.equal(controller.getState().preview, null);
  assert.equal(controller.getState().lastResult.consentResult, 'expired');
  assert.ok(!JSON.stringify(controller.getPublicState()).includes(TOKEN));

  // missing adapter: visible error, no guesswork
  const noAdapters = createUpdateCenterController({});
  const failed = await noAdapters.refresh();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'adapter_missing');
  assert.equal(noAdapters.getState().error.code, 'adapter_missing');
  assert.equal(noAdapters.getState().status, null);
  assert.match(noAdapters.render(), /role="alert"/);
  const missingApply = await noAdapters.preview();
  assert.equal(missingApply.code, 'adapter_missing');

  // an adapter that returns a non-ok status is shown as an error, not as success
  const garbage = createUpdateCenterController({ getStatus: async () => ({ ok: false, code: 'state_corrupt', message: 'unreadable' }) });
  const bad = await garbage.refresh();
  assert.equal(bad.ok, false);
  assert.equal(garbage.getState().error.code, 'state_corrupt');
  assert.equal(garbage.getState().status, null);
  const badHtml = garbage.render();
  assert.match(badHtml, /data-update-error data-update-error-code="state_corrupt"/);
  assert.match(badHtml, /unreadable/);

  // adapter exceptions become errors (not unhandled rejections)
  const throwing = createUpdateCenterController({ getStatus: async () => { throw Object.assign(new Error('socket closed'), { code: 'ipc_closed' }); } });
  const thrown = await throwing.refresh();
  assert.equal(thrown.ok, false);
  assert.equal(thrown.code, 'ipc_closed');
  assert.equal(throwing.getState().error.message, 'socket closed');
});

// ---------------------------------------------------------------------------
// 19. Install later / resume / stale preview invalidation
// ---------------------------------------------------------------------------

test('19. Install later keeps the staged candidate, resume returns to ready, and a changed revision invalidates stale consent', () => {
  let s = readyState();
  s = updateCenterReducer(s, { type: 'defer' });
  assert.equal(s.deferred, true);
  assert.equal(s.consent.token, TOKEN);
  assert.equal(s.confirm, null);
  const html = renderUpdateCenter(s, { now: NOW + 1000 });
  assert.match(html, /data-update-preview="deferred"/);
  assert.match(html, /Update deferred — install later/);
  assert.match(html, /data-update-notice/);
  assert.match(html, /data-update-action="resume"/);
  assert.match(html, /data-update-action="preview"/);
  assert.match(html, /Install later keeps the staged candidate/);
  assert.equal(buttonTags(html, 'apply').length, 0);
  assert.equal(isDisabled(buttonTags(html, 'resume')[0]), false);
  assert.equal(selectUpdateCenter(s, { now: NOW + 1000 }).actions.resume, true);

  // consent still expires while deferred: resume is offered only as "Preview again"
  const expiredView = selectUpdateCenter(s, { now: Date.parse(EXPIRES) + 1 });
  assert.equal(expiredView.actions.resume, false);
  const expiredHtml = renderUpdateCenter(s, { now: Date.parse(EXPIRES) + 1 });
  assert.match(expiredHtml, /data-update-consent="expired"/);
  assert.equal(buttonTags(expiredHtml, 'resume').length, 0);
  assert.match(expiredHtml, /data-update-action="preview"/);

  const resumed = updateCenterReducer(s, { type: 'resume' });
  assert.equal(resumed.deferred, false);
  assert.equal(resumed.notice, null);
  assert.equal(selectUpdateCenter(resumed, { now: NOW + 1000 }).previewStatus, 'ready');

  // any install revision/installId change invalidates preview + consent
  const stale = updateCenterReducer(s, { type: 'status/loaded', result: statusFixture({ revision: 4 }), at: AT });
  assert.equal(stale.preview, null);
  assert.equal(stale.consent, null);
  assert.equal(stale.deferred, false);
  assert.match(stale.notice, /install changed since the preview/);
  assert.match(renderUpdateCenter(stale, { now: NOW }), /Preview again for a fresh one-time consent token/);
  // same revision keeps it
  const same = updateCenterReducer(s, { type: 'status/loaded', result: statusFixture({ revision: 3 }), at: AT });
  assert.equal(same.consent.token, TOKEN);
  // a failed status refresh keeps the previous status and shows the error
  const failedRefresh = updateCenterReducer(s, { type: 'status/loaded', result: { ok: false, code: 'lock_failed', message: 'lock busy' }, at: AT });
  assert.equal(failedRefresh.status, s.status);
  assert.equal(failedRefresh.error.code, 'lock_failed');
  // reset drops everything, including consent
  const reset = updateCenterReducer(s, { type: 'reset' });
  assert.equal(reset.consent, null);
  assert.equal(reset.status, null);
});

// ---------------------------------------------------------------------------
// 20. Last result / audit / formatting
// ---------------------------------------------------------------------------

test('20. last result, audit entries, errors and formatting render honestly', () => {
  const status = statusFixture({
    audit: {
      count: 7,
      recent: [
        { at: '2026-12-21T11:00:00.000Z', action: 'check', outcome: 'staged', code: null, fromVersion: '1.0.0', toVersion: '1.1.0', candidateId: CANDIDATE_ID },
        { at: '2026-12-21T11:05:00.000Z', action: 'preview', outcome: 'ready', code: null, fromVersion: '1.0.0', toVersion: '1.1.0', candidateId: CANDIDATE_ID },
      ],
    },
  });
  const html = renderUpdateCenter(createUpdateCenterState({ status }), { now: NOW });
  assert.match(html, /data-update-audit-count="7"/);
  assert.match(html, /data-update-audit-entry="check"/);
  assert.match(html, /data-update-audit-entry="preview"/);
  assert.match(html, /Showing the newest 2 of 7 recorded entries/);
  assert.match(html, /data-update-last-result="none"/);
  assert.match(html, /Latest recorded audit entry: preview — ready/);
  assert.match(html, /2026-12-21 11:05 UTC/);
  assert.match(html, /data-update-pending-consent="false"/);

  const s = updateCenterReducer(createUpdateCenterState(), {
    type: 'action/error', action: 'check', error: { code: 'state_corrupt', message: 'cannot read state' }, at: AT,
  });
  const errorHtml = renderUpdateCenter(s, { now: NOW });
  assert.match(errorHtml, /data-update-error data-update-error-code="state_corrupt"/);
  assert.match(errorHtml, /role="alert"/);
  assert.match(errorHtml, /cannot read state/);
  assert.match(errorHtml, /data-update-phase="error"/);

  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(3145728), '3 MB');
  assert.equal(formatBytes(null), 'unknown');
  assert.equal(formatTimestamp('2026-12-21T12:00:00.000Z'), '2026-12-21 12:00 UTC');
  assert.equal(formatTimestamp('nonsense'), 'unknown time');
  assert.equal(normalizeChangelog('- one\r\n* two\n3) three\n\n').join('|'), 'one|two|three');
  assert.equal(normalizeChangelog(['a', '- b']).join('|'), 'a|b');
  assert.equal(explainUpdateCode('data_schema_incompatible').includes('data schema'), true);
  assert.equal(explainUpdateCode('some_unknown_code').includes('refused to continue'), true);
  assert.equal(consentResultLabel(null), 'not applicable');
});

// ---------------------------------------------------------------------------
// 21. Normalisers and view decisions
// ---------------------------------------------------------------------------

test('21. normalisers tolerate enriched manifests, classify codes and never invent facts', () => {
  const enriched = normalizeCheckResult({
    ok: true, available: true, candidateId: CANDIDATE_ID, version: '1.1.0', fromVersion: '1.0.0', kind: 'upgrade', staged: true, autoInstall: false,
    artifacts: [{}, {}],
    candidate: {
      notes: ['a', 'b'],
      compatibility: { minVersion: '1.0.0', maxVersion: '2.0.0', allowDowngrade: false, dataSchema: { from: 1, to: 2 } },
      releasedAt: '2026-12-20T00:00:00.000Z',
    },
  });
  assert.equal(enriched.artifacts, 2);
  assert.deepEqual(enriched.changelog, ['a', 'b']);
  assert.equal(enriched.compatibility.dataSchemaFrom, 1);
  assert.equal(enriched.compatibility.dataSchemaTo, 2);
  assert.equal(enriched.compatibility.maxVersion, '2.0.0');
  assert.equal(enriched.releasedAt, '2026-12-20T00:00:00.000Z');
  assert.equal(normalizeCheckResult({ ok: true, available: true, candidateId: CANDIDATE_ID, artifacts: 3 }).staged, false);

  const status = normalizeStatus({ ok: true, version: '1.0.0', channel: 'stable', stagedCandidates: { stable: ['c1'] }, audit: { count: 1, recent: null } });
  assert.deepEqual(status.stagedCandidates, { stable: ['c1'], beta: [], development: [] });
  assert.equal(status.audit.count, 1);
  assert.equal(normalizeStatus({ ok: false, code: 'x' }), null);
  assert.equal(normalizeStatus(null), null);

  assert.equal(blockerKind('active_tasks_unknown', 'activeTasks'), 'active-task');
  assert.equal(blockerKind('active_tasks_running', 'activeTasks'), 'active-task');
  assert.equal(blockerKind('insufficient_disk', 'disk'), 'disk');
  assert.equal(blockerKind('data_schema_incompatible', 'compatibility'), 'schema');
  assert.equal(blockerKind('too_many_failures', 'failureBudget'), 'failure-budget');
  assert.equal(blockerKind('backup_unavailable', 'backup'), 'backup');
  assert.equal(blockerKind('consent_expired', 'preview'), 'consent');
  assert.equal(blockerKind('candidate_integrity_failed', 'candidate'), 'candidate');
  const described = describeBlocker({ gate: 'disk', code: 'insufficient_disk', message: 'low' });
  assert.equal(described.kind, 'disk');
  assert.equal(described.title, 'Disk space');
  assert.match(described.remedy, /Free disk space/);

  const gate = describeGate({ id: 'disk', ok: false, code: 'insufficient_disk', detail: { availableBytes: 1024, requiredBytes: 89128960 } });
  assert.equal(gate.ok, false);
  assert.equal(gate.label, 'Disk space');
  assert.match(gate.summary, /Not enough disk space: 85 MB required, 1 KB available/);
  assert.equal(describeGate({ id: 'activeTasks', ok: false, code: 'active_tasks_unknown', detail: {} }).summary.includes('verified 0'), true);

  // failed gates synthesise blockers when the runtime sent blockers:[]
  const synthesised = normalizePreviewResult({
    ok: false, code: 'insufficient_disk', gates: [{ id: 'disk', ok: false, code: 'insufficient_disk', detail: { availableBytes: 1, requiredBytes: 2 } }], blockers: [],
  });
  assert.equal(synthesised.blockers.length, 1);
  assert.equal(synthesised.blockers[0].kind, 'disk');
  assert.equal(normalizePreviewResult(null), null);

  const view = selectUpdateCenter(createUpdateCenterState({ status: statusFixture() }), { now: NOW });
  assert.equal(view.installed.version, '1.0.0');
  assert.equal(view.activeTasks.known, false);
  assert.equal(view.activeTasks.idle, false);
  assert.equal(view.previewStatus, 'idle');
  assert.equal(view.actions.preview, false);
  assert.equal(view.actions.check, true);

  assert.equal(applyConsentResult(true, null), 'accepted');
  assert.equal(applyConsentResult(false, 'consent_required'), 'required');
  assert.equal(applyConsentResult(false, 'consent_invalid'), 'invalid');
  assert.equal(applyConsentResult(false, 'consent_stale'), 'stale');
  assert.equal(applyConsentResult(false, 'consent_expired'), 'expired');
  assert.equal(applyConsentResult(false, 'insufficient_disk'), null);

  const last = buildLastResult('check', { ok: true, available: true, candidateId: CANDIDATE_ID, channel: 'stable', version: '1.1.0', staged: true, autoInstall: false }, AT);
  assert.equal(last.outcome, 'success');
  assert.ok(!JSON.stringify(last).includes('token'));
  const previewLast = buildLastResult('preview', previewReadyFixture(), AT);
  assert.equal(previewLast.outcome, 'success');
  assert.equal(previewLast.candidateId, CANDIDATE_ID);
  assert.equal(JSON.stringify(previewLast).includes(TOKEN), false);
  assert.match(previewLast.message, /consent token expires at 2026-12-21 12:15 UTC/);
});

// ---------------------------------------------------------------------------
// 22. Real update engine integration (temp dirs only, no server/network)
// ---------------------------------------------------------------------------

test('22. real update-engine results flow through controller → reducer → HTML: ready, apply, rollback, channel, blocked', async (t) => {
  const box = mkdtempSync(join(tmpdir(), 'shall-v64-update-center-'));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  const root = join(box, 'install');
  const T0 = '2026-12-21T12:00:00.000Z';
  const init = engine.initializeInstall({ root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1, now: T0 });
  assert.equal(init.ok, true);
  writeFileSync(join(root, 'data', 'notes.md'), 'owner notes, must survive\n');

  const source = join(box, 'candidate');
  const feature = Buffer.from('export const feature = "new";\n');
  mkdirSync(join(source, 'payload', 'lib'), { recursive: true });
  writeFileSync(join(source, 'payload', 'lib', 'feature.js'), feature);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0', releasedAt: T0,
    notes: '- Faster startup\n- Verified local payload',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [{
      path: 'payload/lib/feature.js', target: 'lib/feature.js',
      sha256: createHash('sha256').update(feature).digest('hex'), bytes: feature.length,
    }],
  };
  writeFileSync(join(source, 'manifest.json'), JSON.stringify(manifest, null, 2));
  TEST_SIGNING.signCandidate(source, { now: Date.parse(T0) });

  let activeTasks = 0;
  let nowMs = Date.parse(T0);
  const isoNow = () => new Date(nowMs).toISOString();
  const controller = createUpdateCenterController({
    getStatus: () => engine.getStatus({ root, now: isoNow() }),
    getActiveTasks: () => activeTasks,
    checkNow: () => {
      const result = engine.checkForUpdate({ root, source, now: isoNow(), updateSigningTrust: TEST_TRUST });
      if (result.ok && result.available) {
        // Adapter enrichment: manifest-only facts the engine check result omits.
        return { ...result, notes: manifest.notes, compatibility: manifest.compatibility, releasedAt: manifest.releasedAt };
      }
      return result;
    },
    previewUpdate: ({ candidateId, activeTasks: count }) => engine.previewUpdate({ root, candidateId, activeTasks: count, now: isoNow(), updateSigningTrust: TEST_TRUST }),
    applyUpdate: ({ candidateId, consentToken, activeTasks: count }) => engine.applyUpdate({ root, candidateId, consentToken, activeTasks: count, now: isoNow(), updateSigningTrust: TEST_TRUST }),
    rollbackUpdate: ({ backupId, confirm }) => engine.rollbackUpdate({ root, backupId, confirm, now: isoNow() }),
    setChannel: ({ channel }) => engine.setChannel({ root, channel, now: isoNow() }),
    now: () => nowMs,
  });

  await controller.refresh();
  let html = controller.render();
  assert.match(html, /data-update-installed-version>1\.0\.0</);
  assert.match(html, /data-update-installed-channel="stable">Stable</);

  await controller.checkNow();
  assert.equal(controller.getState().check.available, true);
  html = controller.render();
  assert.match(html, /Update available — version 1\.1\.0/);
  assert.match(html, /Faster startup/);
  assert.match(html, /Verified local payload/);
  assert.match(html, /data-update-size>[^<]+/);
  assert.match(html, /Upgrade 1\.0\.0 → 1\.1\.0/);
  assert.match(html, /data schema 1 → 1/);
  assert.match(html, /data-update-staged="true"/);
  assert.match(html, /data-update-staged-list/);
  const candidateId = controller.getState().check.candidateId;
  assert.match(candidateId, /^1\.1\.0-[0-9a-f]{12}$/);

  await controller.preview();
  const preview = controller.getState().preview;
  assert.equal(preview.ok, true);
  assert.equal(controller.getState().confirm, null);
  assert.equal(preview.consent.token, undefined, 'reducer state keeps the raw preview free of the token');
  const token = controller.getState().consent.token;
  assert.match(token, /^[0-9a-f]{64}$/);
  html = controller.render();
  assert.match(html, /data-update-preview="ready"/);
  assert.match(html, /data-update-gate="activeTasks" data-update-gate-ok="true"/);
  assert.match(html, /data-update-gate="disk" data-update-gate-ok="true"/);
  assert.match(html, /data-update-gate="backup" data-update-gate-ok="true"/);
  assert.equal(html.includes(token), false, 'engine consent token never rendered');
  assert.equal(JSON.stringify(controller.getView()).includes(token), false);
  assert.equal(JSON.stringify(controller.getPublicState()).includes(token), false);

  controller.confirmInstall();
  html = controller.render();
  assert.match(html, /data-update-confirm="install"/);
  assert.match(html, /data-update-idle-state="idle"/);
  assert.equal(isDisabled(buttonTags(html, 'apply')[0]), false);

  await controller.applyUpdate();
  assert.equal(controller.getState().status.version, '1.1.0');
  assert.equal(controller.getState().status.previousVersion, '1.0.0');
  assert.equal(controller.getState().lastResult.consentResult, 'accepted');
  const backupId = controller.getState().status.backupId;
  assert.ok(typeof backupId === 'string' && backupId.length > 0);
  assert.equal(readFileSync(join(root, 'data', 'notes.md'), 'utf8'), 'owner notes, must survive\n');
  html = controller.render();
  assert.match(html, /data-update-installed-version>1\.1\.0</);
  assert.match(html, /data-update-consent-result="accepted"/);
  assert.match(html, /data-update-rollback-available="true"/);
  assert.equal(html.includes(token), false);
  assert.match(html, /data-update-audit-entry="apply"/);

  // rollback: refused without explicit confirmation, then succeeds and keeps data
  const refused = await controller.rollback();
  assert.equal(refused.code, 'rollback_confirmation_required');
  controller.confirmRollback();
  html = controller.render();
  assert.match(html, /data-update-confirm="rollback"/);
  assert.match(html, /keeps live owner data/);
  await controller.rollback();
  assert.equal(controller.getState().status.version, '1.0.0');
  assert.equal(controller.getState().status.backupId, null);
  assert.equal(controller.getState().lastResult.outcome, 'success');
  assert.equal(readFileSync(join(root, 'data', 'notes.md'), 'utf8'), 'owner notes, must survive\n');
  html = controller.render();
  assert.match(html, /Rollback complete/);
  assert.match(html, /data-update-installed-version>1\.0\.0</);

  // channels: switch to beta (no candidate there), then back and block preview on active tasks
  await controller.setChannel('beta');
  html = controller.render();
  assert.match(html, /data-update-installed-channel="beta">Beta</);
  assert.match(html, /Channel switched to Beta/);
  assert.equal(controller.getState().check, null);
  await controller.setChannel('stable');
  await controller.checkNow();
  activeTasks = 2;
  await controller.preview();
  html = controller.render();
  assert.match(html, /data-update-preview="blocked"/);
  assert.match(html, /data-update-blocker="active-task"/);
  assert.match(html, /data-update-code="active_tasks_running"/);
  assert.match(html, /2 active task\(s\) must finish/);
  assert.equal(buttonTags(html, 'apply').length, 0);
  assert.equal(controller.getState().consent, null);

  // become idle, preview again, explicitly confirm, install (no automatic install anywhere)
  activeTasks = 0;
  await controller.preview();
  assert.equal(controller.getState().preview.ok, true);
  controller.confirmInstall();
  await controller.applyUpdate();
  assert.equal(controller.getState().status.version, '1.1.0');
  html = controller.render();
  assert.match(html, /data-update-auto-install="disabled"/);
  assert.equal(html.includes(token), false);
  assert.match(html, /data-update-outcome="success"/);
  assert.match(html, /Update installed/);
});
