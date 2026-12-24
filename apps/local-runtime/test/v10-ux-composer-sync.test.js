// V10 UX-COMPOSER-SYNC (w668) — focused, deterministic tests for the
// composer/queue/Goal client slice in apps/local-runtime/src/v3-client.js.
//
// Static source checks plus a real-source DOM-shim VM (shared harness in
// _v3-client-harness.js) with mocked fetch. No server, browser, network,
// credentials, live devices, Keychain or model call is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHarness, bootChat, queueRow, goalFixture } from './_v3-client-harness.js';

const source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');

function sliceBetween(start, end) {
  const a = source.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return source.slice(a, b);
}
const count = (haystack, needle) => haystack.split(needle).length - 1;

// ---------------------------------------------------------------------------
// Static contract checks
// ---------------------------------------------------------------------------
test('V10 UX composer sync: static wiring — one sticky-composer Goal copy, collapsed progress, guarded selection', () => {
  const composer = sliceBetween('function composerGoalStripHtml()', 'function conversationGoalHeaderHtml()');
  assert.ok(composer.includes("if (state.conversationId && (conv.length > 0 || state.view !== 'chat')) parts.push(conversationGoalHeaderHtml());"), 'the sticky composer is the one home for attached conversation Goal controls in every experience');
  const chatBlock = sliceBetween('function renderChat(', 'async function loadChat(');
  assert.ok(chatBlock.includes('conversationGoalEmptyCtaHtml()'), 'Chat keeps only the empty-state Set a goal call to action');
  assert.ok(!chatBlock.includes('${conversationGoalHeaderHtml()}'), 'the Chat thread does not render a duplicate attached-Goal header');
  assert.ok(!source.includes('${conversationGoalHeaderHtml()}${body}'), 'no chat-shell Goal header injection remains');
  const emptyCta = sliceBetween('function conversationGoalEmptyCtaHtml()', 'function messageGoalChipsHtml(m)');
  assert.ok(emptyCta.includes('conversationGoals().length > 0'), 'the chat call to action disappears once the composer owns an attached Goal');

  const measured = sliceBetween('function goalMeasuredPercent(', 'function goalPercentText(');
  assert.ok(measured.includes("typeof raw === 'boolean'") && measured.includes("typeof raw === 'string' && raw.trim() === ''"), 'strict measured percent rejects null/undefined/blank/boolean coercion into 0');
  assert.ok(measured.includes("typeof raw !== 'number' && typeof raw !== 'string'") && measured.includes('Number.isFinite(pct)'), 'only actual numbers and numeric non-empty strings can be a real percent');
  const progress = sliceBetween('function goalProgressHtml(', 'function goalProgressDetailsHtml(');
  assert.ok(progress.includes('const measured = goalMeasuredPercent(progress);') && progress.includes('const real = measured !== null;'), 'a real percentage comes only from the strict measured reader');
  assert.ok(progress.includes('${real ? ` aria-valuenow="${value}"` : \'\'}'), 'aria-valuenow is emitted only for a real percentage');
  assert.ok(progress.includes("progress ? 'Progress unavailable' : 'Progress not loaded'"), 'malformed and unloaded progress use neutral aria-valuetext, never a fabricated 0');
  const details = sliceBetween('function goalProgressDetailsHtml(', '// Archived, deleted, cancelled and completed goals');
  assert.ok(details.includes('<details class="goal-strip-progress">'), 'collapsed native disclosure');
  assert.ok(details.includes('<summary') && details.includes('goalPercentText(progress)'), 'summary shows the runtime percentage text');
  assert.ok(!/<details[^>]*\bopen\b/.test(details), 'progress starts collapsed');
  assert.ok(details.includes("showText: false"), 'no duplicated percentage inside the expanded bar');
  for (const call of ['goalConversationStripHtml', 'composerGoalStripHtml', 'messageGoalChipsHtml', 'openGoalPickerModal', 'renderGoalsView']) {
    const block = sliceBetween(`function ${call}(`, `\nfunction `);
    assert.ok(block.includes('goalProgressDetailsHtml('), `${call} uses the shared collapsed progress disclosure`);
  }

  assert.ok(source.includes("const GOAL_SELECTION_BLOCKED = new Set(['archived', 'deleted', 'cancelled', 'completed']);"), 'terminal/archived Goal states can never become new-work scope');
  const picker = sliceBetween('async function openGoalPickerModal(', 'function chooseGoalForNextPrompt(');
  assert.ok(picker.includes('const selectable = goalSelectableForPrompt(g);') && picker.includes('disabled aria-disabled="true"'), 'archived Goals remain visible but their selection control is disabled');
  assert.ok(picker.includes('goalSelectionBlockedText(g)'), 'picker states why the Goal is unavailable');
  const chooser = sliceBetween('function chooseGoalForNextPrompt(', 'async function attachGoalToConversation(');
  assert.ok(chooser.includes('if (goal && !goalSelectableForPrompt(goal))'), 'programmatic Goal choice is guarded too');
  const attachConv = sliceBetween('async function attachGoalToConversation(', 'async function attachGoalToPrompt(');
  const attachPrompt = sliceBetween('async function attachGoalToPrompt(', 'async function detachGoal(');
  assert.ok(attachConv.includes('goalSelectableForPrompt(goal)') && attachPrompt.includes('goalSelectableForPrompt(goal)'), 'attach routes are guarded client-side');
  assert.ok(source.includes('if (!chosen || !goalSelectableForPrompt(chosen)) state.goalSelectionId = null;'), 'a reloaded/archived Goal clears a stale next-prompt selection');

  assert.ok(source.includes("function queueOwnerLabel(row)") && source.includes('Owner · ${esc(queueOwnerLabel(row))}'), 'queue rows carry a named action owner');
  assert.ok(source.includes('<dt>Owner</dt><dd>${esc(queueOwnerLabel(row))}</dd>'), 'queue detail carries the owner fact');
  const row = sliceBetween('function queueRowHtml(row, index)', 'function queueUndoHtml(');
  assert.ok(row.includes('const canSteer = queueRowSteerable(row);'), 'Steer visibility uses the same eligibility predicate as the modal');
  assert.ok(row.includes('data-queue-edit=') && row.includes('data-queue-send-now=') && row.includes('data-queue-delete='), 'existing Edit/Delete/Send now controls are preserved');
});

// ---------------------------------------------------------------------------
// VM behaviour: duplicated conversation Goal strips
// ---------------------------------------------------------------------------
test('V10 UX composer sync VM: conversation Goal renders once in the sticky composer across Chat/Code/Game Studio', async () => {
  const goal = goalFixture('g1', { attachments: [{ id: 'gatt1', conversationId: 'c1', promptRunId: null }] });
  const h = createHarness({ goals: [goal] });
  await bootChat(h);
  const viewHtml = h.getElement('#v3-view').innerHTML;
  const chatQueueHtml = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(!viewHtml.includes('conversation-goal-header'), 'Chat thread renders no duplicate conversation Goal header');
  assert.ok(chatQueueHtml.includes('conversation-goal-header') && chatQueueHtml.includes('goal-strip-conversation'), 'the sticky composer owns the conversation Goal strip in Chat');
  assert.ok(chatQueueHtml.includes('data-goal-open="g1"'), 'the single Goal selector sits above the composer');
  assert.equal(count(viewHtml + chatQueueHtml, 'data-goal-detach-conversation="g1"'), 1, 'exactly one detach control for the conversation Goal in Chat');
  assert.ok(chatQueueHtml.includes('data-goal-pick="conversation"'), 'the composer keeps the Set a goal for this conversation entry point');

  const codeNav = await h.api.navigateAction({ type: 'navigate', experience: 'code', view: 'code', conversationId: 'c1', source: 'sidebar' });
  assert.ok(codeNav, 'navigation to the Code workspace is accepted');
  assert.equal(h.api.state.view, 'code');
  assert.equal(h.api.state.conversationId, 'c1', 'the same conversation is kept in scope across the experience switch');
  const codeHtml = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(codeHtml.includes('goal-strip-conversation') && codeHtml.includes('data-goal-open="g1"'), 'Code workspace keeps the conversation Goal strip above the composer');
  assert.ok(!h.getElement('#v3-view').innerHTML.includes('conversation-goal-header'), 'Code workspace renders no duplicate Goal header');
  const gameNav = await h.api.navigateAction({ type: 'navigate', experience: 'game', view: 'game', conversationId: 'c1', source: 'sidebar' });
  assert.ok(gameNav, 'navigation to Game Studio is accepted');
  assert.ok(h.getElement('#v3-queue-ui').innerHTML.includes('goal-strip-conversation'), 'Game Studio keeps the conversation Goal strip above the composer');
  assert.equal(count(h.getElement('#v3-view').innerHTML + h.getElement('#v3-queue-ui').innerHTML, 'data-goal-detach-conversation="g1"'), 1, 'still exactly one conversation Goal copy after switching experience');
});

test('V10 UX composer sync VM: empty Chat keeps the Set a goal CTA and a hidden composer tray', async () => {
  const h = createHarness({ goals: [] });
  await bootChat(h);
  const viewHtml = h.getElement('#v3-view').innerHTML;
  const queueHtml = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(viewHtml.includes('conversation-goal-header') && viewHtml.includes('data-goal-pick="conversation"'), 'empty Chat keeps the Set a goal call to action in the thread');
  assert.ok(viewHtml.includes('◎ Set a goal for this conversation…'), 'call to action is labelled');
  assert.ok(!queueHtml.includes('conversation-goal-header'), 'no duplicate/empty Goal strip above the composer');
  assert.equal(h.getElement('#v3-queue-ui').hidden, true, 'with no queue and no attached Goal the composer tray stays hidden');
});

// ---------------------------------------------------------------------------
// VM behaviour: collapsed progress with real percentages only
// ---------------------------------------------------------------------------
test('V10 UX composer sync VM: collapsed Goal progress shows measured % and an accessible bar, never a fake 0', () => {
  const h = createHarness();
  const measured = goalFixture('g1', {
    ownerUserId: 'u_owner',
    progress: { assessing: false, percent: 50, criteriaVerified: 1, criteriaTotal: 2 },
  });
  const html = h.api.goalProgressDetailsHtml(measured);
  assert.ok(html.startsWith('<details class="goal-strip-progress">'), 'collapsed native disclosure');
  assert.ok(html.includes('<summary class="muted small goal-strip-progress-summary"'), 'summary is the only visible percentage');
  assert.ok(html.includes('50% verified'), 'real percent from the runtime progress');
  assert.ok(html.includes('aria-valuenow="50"'), 'real aria-valuenow');
  assert.ok(html.includes('1 / 2 criteria verified'), 'expanded facts show verified/total criteria');
  assert.ok(html.includes('Owner u_owner'), 'expanded facts name the action owner');

  const assessing = h.api.goalProgressDetailsHtml(goalFixture('g2', { progress: { assessing: true, percent: null, criteriaVerified: 0, criteriaTotal: 0 } }));
  assert.ok(assessing.includes('Assessing scope'), 'assessing state is preserved');
  assert.ok(!assessing.includes('aria-valuenow='), 'no fabricated aria-valuenow while assessing');
  assert.ok(assessing.includes('aria-valuetext="Assessing scope"'), 'assessing is conveyed accessibly');
  const empty = h.api.goalProgressDetailsHtml({ id: 'g3', progress: null });
  assert.ok(empty.includes('Progress not loaded') && !empty.includes('aria-valuenow='), 'unloaded progress never shows a fabricated percent or aria-valuenow');

  const real = h.api.goalProgressHtml({ assessing: false, percent: 0 }, { showText: true });
  assert.ok(real.includes('aria-valuenow="0"'), 'a measured 0% is still a real aria-valuenow');
  const legacy = h.api.goalProgressHtml({ assessing: false, percent: 100 });
  assert.ok(legacy.includes('aria-valuenow="100"') && legacy.includes('100% verified'), 'existing default API keeps its visible text');
});

// ---------------------------------------------------------------------------
// Audit w671 regressions: malformed percentages and owner identity
// ---------------------------------------------------------------------------
test('V10 audit w671 regression: malformed percentages never become a fake 0/NaN; owner name requires a verified id match', () => {
  const h = createHarness();
  h.setState('auth', { ...h.api.state.auth, user: { name: 'Ada Owner', id: 'u_ada' } });

  for (const bad of [null, undefined, '', '   ', false, true, NaN, Infinity, -Infinity, 'NaN', 'Infinity', {}, []]) {
    const progress = { assessing: false, percent: bad, criteriaVerified: 0, criteriaTotal: 2 };
    const text = h.api.goalPercentText(progress);
    assert.equal(text, 'Progress unavailable', `neutral text for ${String(bad)}`);
    assert.ok(!/NaN|Infinity|undefined|null|%/.test(text), `no fake numeric wording for ${String(bad)}`);
    const html = h.api.goalProgressHtml(progress, { showText: true });
    assert.ok(!html.includes('aria-valuenow='), `no fake aria-valuenow for ${String(bad)}`);
    assert.ok(html.includes('aria-valuetext="Progress unavailable"'), `neutral aria-valuetext for ${String(bad)}`);
    assert.ok(!/%\s*verified/.test(html), `no fake percentage text for ${String(bad)}`);
    const details = h.api.goalProgressDetailsHtml({ id: 'g_malformed', progress });
    assert.ok(!details.includes('aria-valuenow=') && details.includes('Progress unavailable'), 'collapsed summary is neutral too');
  }

  const numericString = h.api.goalProgressHtml({ assessing: false, percent: '50' });
  assert.ok(numericString.includes('aria-valuenow="50"') && numericString.includes('50% verified'), 'a non-empty numeric string stays a real percentage');
  const measuredZero = h.api.goalProgressHtml({ assessing: false, percent: 0 });
  assert.ok(measuredZero.includes('aria-valuenow="0"') && measuredZero.includes('0% verified'), 'an actual numeric 0 stays a real measured zero');
  const assessing = h.api.goalProgressHtml({ assessing: true, percent: null });
  assert.ok(assessing.includes('aria-valuetext="Assessing scope"') && !assessing.includes('aria-valuenow='), 'assessing behavior is unchanged and has no fake value');
  assert.equal(h.api.goalPercentText({ assessing: true, percent: null }), 'Assessing scope', 'assessing wording is unchanged');
  assert.equal(h.api.goalPercentText({ assessing: false, percent: 66.67 }), '66.67% verified', 'finite decimal percentages keep their real value');

  // Audit w671 F3: signed-in name is only used when the owner id actually matches.
  assert.equal(h.api.goalOwnerLabel({}), 'Owner', 'missing owner id falls back to Owner, not the signed-in user');
  assert.equal(h.api.goalOwnerLabel({ ownerUserId: '   ' }), 'Owner', 'blank owner id falls back to Owner');
  assert.equal(h.api.goalOwnerLabel({ ownerUserId: 'u_someone_else' }), 'u_someone_else', 'another owner id is kept as-is and never replaced by the signed-in name');
  assert.equal(h.api.goalOwnerLabel({ ownerUserId: 'u_ada' }), 'Ada Owner', 'verified id match may show the display name');
  const noOwner = h.api.goalProgressDetailsHtml({ id: 'g_no_owner', progress: { assessing: false, percent: 50 } });
  assert.ok(noOwner.includes('Owner Owner') && !noOwner.includes('Ada Owner'), 'missing ownerUserId never claims the signed-in user as the Goal owner');
});

// ---------------------------------------------------------------------------
// VM behaviour: archived/terminal Goal selection is blocked
// ---------------------------------------------------------------------------
test('V10 UX composer sync VM: archived Goal is visible in the picker but cannot be selected or attached', async () => {
  const archived = goalFixture('g_arch', { state: 'archived', stateLabel: 'Archived', attachments: [{ id: 'gatt_arch', conversationId: 'c1', promptRunId: null }] });
  const active = goalFixture('g_act');
  const h = createHarness({ goals: [archived, active] });
  await bootChat(h);
  assert.equal(h.api.selectedGoal(), null, 'no Goal selected initially');

  await h.api.openGoalPickerModal({ mode: 'next' });
  const modalHtml = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(/<button[^>]*data-goal-use="g_arch"[^>]*disabled aria-disabled="true"/.test(modalHtml), 'archived Goal selection control is disabled');
  assert.ok(modalHtml.includes('Archived — restore and resume this goal before attaching it to new work.'), 'archived reason is stated');
  assert.ok(/<button[^>]*data-goal-use="g_act"(?![^>]*disabled)/.test(modalHtml), 'active Goal stays selectable');
  assert.ok(modalHtml.includes('50% verified'), 'collapsed progress summary is present in the picker');

  h.api.closeModal();
  h.api.chooseGoalForNextPrompt('g_arch');
  assert.equal(h.api.state.goalSelectionId, null, 'archived Goal cannot become the next-prompt selection');
  h.api.chooseGoalForNextPrompt('g_act');
  assert.equal(h.api.state.goalSelectionId, 'g_act', 'active Goal can be selected');

  // A later reload that reports the chosen Goal as archived clears the stale selection.
  h.model.goals.find((g) => g.id === 'g_act').state = 'archived';
  await h.api.loadGoals({ silent: true });
  assert.equal(h.api.state.goalSelectionId, null, 'stale archived selection is cleared on reload');
  assert.equal(h.api.selectedGoal(), null, 'selectedGoal rejects archived state defensively');

  const attachedBefore = h.model.attached.length;
  const convOk = await h.api.attachGoalToConversation('g_act');
  assert.equal(convOk, false, 'archived Goal attach to conversation is refused client-side');
  const promptOk = await h.api.attachGoalToPrompt('g_act', 'pr_any');
  assert.equal(promptOk, false, 'archived Goal attach to prompt is refused client-side');
  assert.equal(h.model.attached.length, attachedBefore, 'no attach request was sent for the archived Goal');
  assert.match(h.api.state.queueNotice.text, /Archived — restore and resume/);

  for (const blocked of ['deleted', 'cancelled', 'completed']) {
    assert.equal(h.api.goalSelectableForPrompt(goalFixture('g_x', { state: blocked })), false, `${blocked} Goal is blocked from new-work selection`);
  }
  assert.equal(h.api.goalSelectableForPrompt(goalFixture('g_active', { state: 'active' })), true, 'active Goal is selectable');
});

// ---------------------------------------------------------------------------
// VM behaviour: named action owner + Steer eligibility
// ---------------------------------------------------------------------------
test('V10 UX composer sync VM: queue rows name the action owner and only offer Steer when the runtime accepts it', async () => {
  const queued = queueRow('pr_q1', 'queued', { requested_role: 'backend', title: 'Backend work' });
  const cancelling = queueRow('pr_cancel', 'queued', { cancel_requested: 1, title: 'Cancelling work' });
  const running = queueRow('pr_run', 'running', { title: 'Running work' });
  const h = createHarness({ runs: [queued, cancelling, running] });
  await bootChat(h);
  h.setState('roles', [{ slug: 'backend', name: 'Backend Engineer' }]);
  h.api.renderQueueUi();
  const html = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(html.includes('Owner · Backend Engineer'), 'requested role slug resolves to the human role name');
  assert.ok(html.includes('<dt>Owner</dt><dd>Backend Engineer</dd>'), 'owner shown in the row detail facts');
  assert.ok(html.includes('data-queue-steer="pr_q1"'), 'queued row keeps the distinct inline Steer control');
  assert.ok(!html.includes('data-queue-steer="pr_cancel"'), 'a row already cancelling no longer offers a dead Steer control');
  assert.ok(!html.includes('data-queue-steer="pr_run"'), 'running rows still hide Steer (running prompts cannot be steered in place)');
  assert.ok(html.includes('data-queue-edit="pr_q1"') && html.includes('data-queue-send-now="pr_q1"') && html.includes('data-queue-delete="pr_q1"'), 'Edit / Send now / Delete remain intact');

  assert.equal(h.api.queueOwnerLabel({}), 'Owner', 'without a role or signed-in user the accountable fallback is named');
  h.setState('auth', { ...h.api.state.auth, user: { name: 'Ada Owner', id: 'u_ada' } });
  assert.equal(h.api.queueOwnerLabel({}), 'Ada Owner', 'falls back to the signed-in principal display name');
  assert.equal(h.api.queueOwnerLabel({ requested_role: 'backend' }), 'Backend Engineer', 'role name wins over the fallback user');
});
