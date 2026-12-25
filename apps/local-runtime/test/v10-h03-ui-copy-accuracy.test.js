// V10 H03 UI copy accuracy (SW-317) — v3-client copy fixed after the w309 accuracy audit.
//
// Static + Node-VM label checks only: the real apps/local-runtime/src/v3-client.js
// is evaluated in a minimal sandbox (no browser, no server, no network, no writes)
// and the rendered Schedules / V7 Data & Memory HTML is asserted against the
// shipped runtime wiring. This file replaces no behaviour and adds no controls.
//
// Findings covered:
//   F-001 schedule executor copy (opt-in ScheduleExecutor, default OFF)
//   F-003 staged restore copy (Apply to live profile… = profile files only, DB refused)
//   F-005 API-only capability labels (no buttons; API paths named)
//   F-007 Full Admin revoke-all is API-only (no UI button)
//   F-008 canonical shipped labels the help must match

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CLIENT = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const SCHEDULE_EXECUTOR = readFileSync(new URL('../src/scheduleExecutor.js', import.meta.url), 'utf8');
const CONTEXT_BACKUP = readFileSync(new URL('../src/v7ContextBackup.js', import.meta.url), 'utf8');
const HELP_SOURCE = readFileSync(new URL('../../../docs/help/shall-help.v1.json', import.meta.url), 'utf8');
const CLASSIC_SHELL = readFileSync(new URL('../src/shell.js', import.meta.url), 'utf8');

function createClientVm() {
  const noop = () => {};
  const makeElement = () => ({
    innerHTML: '', textContent: '', value: '', dataset: {}, hidden: false,
    style: { setProperty: noop, getPropertyValue: () => '' },
    classList: { add: noop, remove: noop, toggle: () => false, contains: () => false },
    setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
    addEventListener: noop, removeEventListener: noop, appendChild: () => {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    focus: noop, click: noop, scrollIntoView: noop,
  });
  const document = {
    documentElement: Object.assign(makeElement(), { lang: 'en', dir: 'ltr', clientWidth: 1200, clientHeight: 800 }),
    body: makeElement(), head: makeElement(), activeElement: null,
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: noop, removeEventListener: noop, createElement: () => makeElement(),
  };
  const location = { search: '', pathname: '/', hash: '', href: 'http://127.0.0.1/' };
  const history = { replaceState: noop, pushState: noop };
  const navigator = { languages: ['en'] };
  const window = {
    addEventListener: noop, removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    location, history, navigator, innerWidth: 1200, innerHeight: 800,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0,
  };
  const context = vm.createContext({
    console, URL, URLSearchParams, document,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    location, history, navigator, window,
    fetch: async () => { throw new Error('no network in the static copy test'); },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0, matchMedia: window.matchMedia,
    confirm: () => true, prompt: () => null, alert: noop,
    innerWidth: 1200, innerHeight: 800, renderShallLogo: () => '',
  });
  const start = CLIENT.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  vm.runInContext(CLIENT.slice(start, stop), context, { filename: 'v3-client.js' });
  return context;
}

function binding(context, expression) {
  return vm.runInContext(expression, context);
}

function assertNoStaleScheduleClaim(source) {
  for (const stale of [
    'no executor here',
    'no executor and no webhook',
    'does not execute schedule runs',
    'does not execute schedules',
    'a queued run stays queued',
    'The API has no executor',
    'recurring automations are not claimed yet',
    'Nothing here sends an external write',
  ]) assert.equal(source.includes(stale), false, `stale schedule claim removed: ${stale}`);
}

test('F-001 rendered Schedules card: opt-in ScheduleExecutor, default OFF, no UI toggle, unapproved runs stay queued, owner-approved manual runs may proceed', () => {
  const context = createClientVm();
  const card = context.settingsSchedulesHtml();
  for (const needle of [
    'data-schedules-executor-note="1"',
    'ScheduleExecutor',
    'opt-in',
    'OFF by default',
    'SHALL_SCHEDULE_EXECUTOR=1',
    'there is no UI toggle',
    'eligible safe queued runs',
    'external_write',
    'unapproved <code>external_write</code> and approval-required runs stay queued',
    'Nothing on this page sends an external write; an owner-approved external_write manual run can proceed when the executor is on.',
    'no webhook field',
  ]) assert.ok(card.includes(needle), `Schedules card states: ${needle}`);

  const noteMatch = card.match(/<p[^>]*data-schedules-executor-note="1"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(noteMatch, 'executor note is rendered');
  assert.equal(/<(?:button|input|select)/i.test(noteMatch[0]), false, 'the executor note adds no control/toggle');

  // The lazy list description is the other stale v3-client line (F-001 evidence).
  const ui = binding(context, 'settingsSchedulesUi');
  ui.items = []; ui.total = 0; ui.loaded = true;
  const body = context.settingsSchedulesBodyHtml();
  assert.ok(body.includes('The ScheduleExecutor is opt-in and OFF by default'));
  assert.ok(body.includes('no UI toggle'));
  assert.ok(body.includes('unapproved external_write and approval-required runs stay queued'));

  // Empty runs history no longer claims the runtime never executes schedule runs.
  ui.historyId = 'sched_1';
  ui.history = { sched_1: { loading: false, loaded: true, error: null, loadedAt: Date.now(), data: { status: 'active', revision: 1, events: [], occurrences: [], runs: [] } } };
  const history = context.v7SchedulesHistoryPanelHtml();
  assert.ok(history.includes('data-schedules-history-runs-empty="1"'));
  assert.ok(history.includes('opt-in ScheduleExecutor is enabled'));
  assert.ok(history.includes('unapproved external_write and approval-required runs stay queued'));
  assert.equal(history.includes('does not execute schedule runs'), false);

  // The schedules.executor contextual help answer must not claim every
  // external_write run waits when an owner-approved manual run may proceed.
  const executorHelp = binding(context, 'HELP_EXTRA_ENTRIES["schedules.executor"].en.answer');
  assert.ok(executorHelp.includes('unapproved external_write stays queued for approval'));
  assert.ok(executorHelp.includes('An owner-approved manual run with an explicit approvalId can proceed once the executor is on.'));
  assert.equal(executorHelp.includes('; external_write stays queued for approval.'), false);

  assertNoStaleScheduleClaim(CLIENT);
  // The Automations empty state points at the real recurring-schedules surface.
  assert.ok(CLIENT.includes('Recurring schedules are owner-only in Settings → Schedules'));
  assert.ok(CLIENT.includes('their ScheduleExecutor is opt-in and OFF by default (SHALL_SCHEDULE_EXECUTOR=1)'));
});

test('F-001 Help Center source EN+AR and classic approvals disclose the approved-manual path and gate decision buttons', () => {
  const help = JSON.parse(HELP_SOURCE);
  const text = JSON.stringify(help);
  assert.ok(text.includes('valid, unexpired, single-use owner approval'));
  assert.ok(text.includes('unapproved external_write'));
  assert.equal(text.includes('only queued, safe (requires_approval=0) runs'), false);
  assert.equal(text.includes('only safe queued runs are materialized'), false);
  assert.ok(text.includes('غير الموافق عليه من'));
  assert.ok(CLASSIC_SHELL.includes("a.canDecide === true && !(a.expires_at && Date.parse(a.expires_at) <= Date.now())"));
  assert.ok(CLASSIC_SHELL.includes('Waiting for the owner to decide.'));
});

test('F-001 copy matches the shipped default-OFF ScheduleExecutor wiring (app.js + scheduleExecutor.js)', () => {
  assert.match(APP, /autoRunSchedules = process\.env\.SHALL_SCHEDULE_EXECUTOR === '1'/);
  assert.ok(APP.includes("import { ScheduleExecutor } from './scheduleExecutor.js'"));
  assert.ok(APP.includes('const scheduleExecutor = new ScheduleExecutor({'));
  assert.ok(APP.includes('scheduler.worker = scheduleExecutor.wrapWorker(scheduler.worker)'));
  assert.match(APP, /if \(autoRunSchedules === true\) \{[\s\S]{0,120}scheduleExecutor\.tick\(\)/);
  // Safe queued runs, plus approval-required runs carrying an explicit consumed owner approval marker, are consumed.
  // Unapproved approval-required/external_write runs stay queued (no marker or no approval-bound event).
  assert.ok(SCHEDULE_EXECUTOR.includes("(r.requires_approval = 0 AND s.action_safety = 'safe')"));
  assert.ok(SCHEDULE_EXECUTOR.includes("OR (r.requires_approval = 1 AND EXISTS ("));
  assert.ok(SCHEDULE_EXECUTOR.includes('WHERE e.run_id = r.id AND e.type = ?'));
  assert.ok(SCHEDULE_EXECUTOR.includes('SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT'));
  assert.ok(SCHEDULE_EXECUTOR.includes("if (Number(run.requires_approval) === 1) {"));
  assert.ok(SCHEDULE_EXECUTOR.includes("} else if (schedule.action_safety !== 'safe') {"));
});

test('F-003 rendered V7 Data & Memory copy: Apply to live profile… is profile-files only, two confirms, live DB refused', () => {
  const context = createClientVm();
  const card = context.settingsV7DataHtml();
  for (const needle of [
    'V7 Data &amp; Memory',
    'Apply to live profile…',
    'two confirmations',
    'allow-listed profile files only',
    'the live SQLite database is refused',
  ]) assert.ok(card.includes(needle), `V7 Data & Memory header states: ${needle}`);
  assert.equal(card.includes('never over live data'), false);
  assert.equal(card.includes('not an in-place restore'), false);

  const ui = binding(context, 'settingsV7DataUi');
  ui.backups.staging = [{ stagingId: 'stg_1', archiveId: 'arc_1', stagedFileCount: 1, preservedFileCount: 0 }];
  const staging = context.v7DataStagingHtml();
  assert.ok(staging.includes('>Apply to live profile…</button>'), 'the real live-apply control still exists');
  for (const needle of [
    'Apply to live profile…',
    'requires two confirmations',
    'allow-listed live profile files only',
    'the live SQLite database is refused',
    'offline DB restore stays separate',
    'virtual snapshot files cannot be applied live',
    'Runtime collections are not restored',
  ]) assert.ok(staging.includes(needle), `staging note states: ${needle}`);

  // The honesty paragraph is emitted from the backup status block; pin it in source.
  assert.ok(CLIENT.includes('Apply to live profile… writes allow-listed profile files only and refuses it.'));
  for (const stale of ['never over live data', 'Always restore into an empty', 'not an in-place restore']) {
    assert.equal(CLIENT.includes(stale), false, `stale restore claim removed: ${stale}`);
  }

  // Cross-check the backend refusal the copy describes.
  assert.ok(CONTEXT_BACKUP.includes("'v7/backup/live-database-refused'"));
  assert.ok(CONTEXT_BACKUP.includes('this runtime never overwrites the live SQLite database file; use the existing offline restore flow'));
  assert.ok(CONTEXT_BACKUP.includes("'v7/backup/virtual-file-not-live'"));
  assert.match(CONTEXT_BACKUP, /target === 'live'/);
});

test('F-005 API-only capability labels are not rendered as buttons; the client names the API path instead', () => {
  const lower = CLIENT.toLowerCase();
  for (const label of ['add knowledge', 'update plugin', 'create workspace', 'delete workspace', 'verify criterion', 'new automation']) {
    assert.equal(lower.includes(`>${label}<`), false, `no ${label} button in the client`);
  }
  assert.ok(CLIENT.includes('data-knowledge-api-only="1"'));
  assert.ok(CLIENT.includes('there is no Add knowledge or Verify criterion control here'));
  assert.ok(CLIENT.includes('POST /api/v1/knowledge'));
  assert.ok(CLIENT.includes('POST /api/v1/knowledge/:id/verify'));
  assert.ok(CLIENT.includes('data-plugins-api-only="1"'));
  assert.ok(CLIENT.includes('There is no Update plugin button in this client'));
  assert.ok(CLIENT.includes('POST /api/v1/plugins/:id/update'));
  assert.ok(CLIENT.includes('POST /api/v1/workspaces'), 'workspace creation remains an API instruction, not a form');
  // The routes the copy names exist in the shipped runtime.
  for (const route of [
    "app.post('/api/v1/knowledge'",
    "app.post('/api/v1/knowledge/:id/verify'",
    "app.post('/api/v1/plugins/:id/update'",
    "app.post('/api/v1/workspaces'",
  ]) assert.ok(APP.includes(route), `runtime route exists: ${route}`);
});

test('F-007 Full Admin revoke-all is API-only copy, not a rendered UI control', () => {
  assert.ok(CLIENT.includes('POST /api/v1/permissions/revoke-all'));
  assert.ok(CLIENT.includes('there is no revoke-all button in this UI'));
  assert.equal(/data-[a-z-]*revoke-all/i.test(CLIENT), false, 'no data hook for a permission revoke-all button');
  assert.equal(/id="[^"]*permission[^"]*revoke-all/i.test(CLIENT), false, 'no permission revoke-all element id');
  assert.equal(/permissions\/revoke-all/.test(CLIENT), true, 'copy names the API path only');
  // The only revoke-all button is the real Remote Control session revoke-all.
  assert.ok(CLIENT.includes('id="v3-revoke-all-sessions"'));
  assert.ok(CLIENT.includes("post('/api/v1/remote/revoke-all', {})"));
  // The single-grant revoke in the UI stays per-grant (no bulk request).
  assert.ok(CLIENT.includes('/api/v1/permissions/grants/${encodeURIComponent(state.permissionGrant.id)}/revoke'));
  assert.ok(APP.includes("app.post('/api/v1/permissions/revoke-all'"));
});

test('F-008 canonical shipped labels the help content must match are pinned', () => {
  for (const needle of [
    '<h3 id="v3-settings-v7-data-title">V7 Data &amp; Memory</h3>',
    '<label for="mission-title">Mission</label>',
    '<label for="mission-baseline">Baseline</label>',
    '<label for="mission-current">Current state</label>',
    '<label for="mission-target">Target state</label>',
    '>Skip next…</button>',
    "toast('Cancellation requested.')",
    '<strong>Trusted devices</strong>',
    'Revoke device…',
  ]) assert.ok(CLIENT.includes(needle), `canonical shipped label: ${needle}`);
  assert.equal(CLIENT.includes('V7 Data and Memory'), false);
  assert.equal(CLIENT.includes('Mission title'), false);
  assert.equal(CLIENT.includes('Cancellation requested —'), false);
  assert.equal(CLIENT.includes('>Skip next</button>'), false);
  // Settings places "Revoke device…" in its own Settings surface, while the
  // top-level Remote Control view keeps the "Trusted devices" heading.
  assert.ok(CLIENT.includes("data-remote-device-revoke="));
  assert.ok(CLIENT.includes('data-remote-device-revoke="${esc(String(d.deviceId || \'\'))}"'));
});
