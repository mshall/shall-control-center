import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPromptEditorCore } from '../src/editor/prompt-editor-core.js';
import { renderShell } from '../src/shell.js';
import { createApp } from '../src/app.js';
import vm from 'node:vm';

const core = createPromptEditorCore();

function paragraph(text) {
  return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] };
}
function listItem(blocks) { return { type: 'listItem', content: blocks }; }
function bulletList(items) { return { type: 'bulletList', content: items }; }
function orderedList(items, start) {
  return { type: 'orderedList', ...(start == null ? {} : { attrs: { start } }), content: items };
}
function doc(content) { return { type: 'doc', content }; }

test('V6.2 serializer preserves bullets, ordered numbering, indentation, nesting and soft line breaks', () => {
  const sample = doc([
    paragraph('Plan:'),
    bulletList([
      listItem([
        paragraph('First'),
        bulletList([
          listItem([paragraph('Nested a')]),
          listItem([paragraph('Nested b')]),
        ]),
      ]),
      listItem([{
        type: 'paragraph',
        content: [{ type: 'text', text: 'Second' }, { type: 'hardBreak' }, { type: 'text', text: 'continues here' }],
      }]),
    ]),
    orderedList([
      listItem([paragraph('Third')]),
      listItem([
        paragraph('Fourth'),
        orderedList([listItem([paragraph('Nested ordered')])]),
      ]),
    ], 3),
  ]);

  assert.equal(core.serializePromptDoc(sample), [
    'Plan:',
    '- First',
    '  - Nested a',
    '  - Nested b',
    '- Second',
    '  continues here',
    '3. Third',
    '4. Fourth',
    '  1. Nested ordered',
  ].join('\n'));
});

test('V6.2 serializer keeps ordered start values and two-digit numbering', () => {
  const sample = doc([
    orderedList([
      listItem([paragraph('nine')]),
      listItem([paragraph('ten')]),
      listItem([paragraph('eleven')]),
    ], 9),
  ]);
  assert.equal(core.serializePromptDoc(sample), '9. nine\n10. ten\n11. eleven');
});

test('V6.2 serializer supports multi-paragraph list items, code blocks, blockquotes and empty docs', () => {
  const sample = doc([
    listItem([paragraph('item'), paragraph('second paragraph')]),
  ]);
  // A stray listItem is not part of a list; render defensively instead of throwing.
  assert.doesNotThrow(() => core.serializePromptDoc(doc([sample])));
  assert.equal(core.serializePromptDoc(doc([paragraph('')])), '');
  assert.equal(core.serializePromptDoc(null), '');
  assert.equal(core.serializePromptDoc(doc([
    { type: 'codeBlock', content: [{ type: 'text', text: 'line one\nline two' }] },
    { type: 'horizontalRule' },
    { type: 'blockquote', content: [paragraph('quoted')] },
  ])), 'line one\nline two\n---\n> quoted');

  const orderedWithParagraph = doc([
    orderedList([
      listItem([paragraph('first'), paragraph('detail')]),
      listItem([paragraph('second')]),
    ]),
  ]);
  assert.equal(core.serializePromptDoc(orderedWithParagraph), '1. first\n   detail\n2. second');
});

test('V6.2 structural text parses back into TipTap nodes with the same serialization', () => {
  const text = [
    'Intro',
    '- one',
    '  - nested two',
    '  - nested three',
    '- two',
    '1. ordered one',
    '2. ordered two',
  ].join('\n');
  const parsed = core.promptTextToDoc(text);
  assert.equal(parsed.type, 'doc');
  const bullet = parsed.content.find((n) => n.type === 'bulletList');
  assert.ok(bullet, 'bullet list node restored');
  assert.equal(bullet.content[0].content[1].type, 'bulletList');
  assert.equal(core.serializePromptDoc(parsed), text);

  const ordered = core.promptTextToDoc('4. four\n5. five');
  assert.equal(ordered.content[0].type, 'orderedList');
  assert.equal(ordered.content[0].attrs.start, 4);
  assert.equal(core.serializePromptDoc(ordered), '4. four\n5. five');

  const withSoftBreak = core.promptTextToDoc('- first\n  second\n- next');
  assert.equal(core.serializePromptDoc(withSoftBreak), '- first\n  second\n- next');

  const empty = core.promptTextToDoc('');
  assert.deepEqual(empty, { type: 'doc', content: [{ type: 'paragraph' }] });
});

test('V6.2 Enter behavior sends only outside lists; list Enter creates items; Shift+Enter is soft newline', () => {
  assert.equal(core.getEnterBehavior({ key: 'Enter', shiftKey: false, isComposing: false, inList: false, listItemEmpty: false }), 'send');
  assert.equal(core.getEnterBehavior({ key: 'Enter', shiftKey: true, isComposing: false, inList: false, listItemEmpty: false }), 'softNewline');
  assert.equal(core.getEnterBehavior({ key: 'Enter', shiftKey: true, isComposing: false, inList: true, listItemEmpty: false }), 'softNewline');
  assert.equal(core.getEnterBehavior({ key: 'Enter', shiftKey: false, isComposing: false, inList: true, listItemEmpty: false }), 'newItem');
  assert.equal(core.getEnterBehavior({ key: 'Enter', shiftKey: false, isComposing: false, inList: true, listItemEmpty: true }), 'exitList');
  assert.equal(core.getEnterBehavior({ key: 'Enter', shiftKey: false, isComposing: true, inList: false, listItemEmpty: false }), 'default');
  assert.equal(core.getEnterBehavior({ key: 'a', shiftKey: false, isComposing: false, inList: false, listItemEmpty: false }), 'default');
  assert.equal(core.getEnterBehavior(), 'default');
});

test('V6.2 fallback Enter continues bullets, preserves nested indentation and increments ordered markers', () => {
  assert.deepEqual(core.listEnterEdit('- alpha', 7, 7), {
    action: 'newItem', value: '- alpha\n- ', selectionStart: 10, selectionEnd: 10,
  });
  assert.deepEqual(core.listEnterEdit('  * nested', 10, 10), {
    action: 'newItem', value: '  * nested\n  * ', selectionStart: 15, selectionEnd: 15,
  });
  assert.deepEqual(core.listEnterEdit('3. third', 8, 8), {
    action: 'newItem', value: '3. third\n4. ', selectionStart: 12, selectionEnd: 12,
  });
  assert.deepEqual(core.listEnterEdit('9) nine', 7, 7), {
    action: 'newItem', value: '9) nine\n10) ', selectionStart: 12, selectionEnd: 12,
  });
  assert.deepEqual(core.listEnterEdit('- one\n- two', 11, 11), {
    action: 'newItem', value: '- one\n- two\n- ', selectionStart: 14, selectionEnd: 14,
  });
  // Enter on a non-list line is left to the caller (which sends the prompt).
  assert.equal(core.listEnterEdit('plain text', 10, 10), null);
  assert.equal(core.listEnterEdit('plain text\n  continued', 22, 22), null);
});

test('V6.2 fallback Enter exits an empty list item (outdents nested levels)', () => {
  assert.deepEqual(core.listEnterEdit('- ', 2, 2), {
    action: 'exitList', value: '', selectionStart: 0, selectionEnd: 0,
  });
  assert.deepEqual(core.listEnterEdit('- one\n- ', 8, 8), {
    action: 'exitList', value: '- one\n', selectionStart: 6, selectionEnd: 6,
  });
  assert.deepEqual(core.listEnterEdit('- one\n  - nested\n  - ', 23, 23), {
    action: 'exitList', value: '- one\n  - nested\n', selectionStart: 17, selectionEnd: 17,
  });
});

test('V6.2 fallback soft newline keeps list indentation and continuation Enter creates a sibling item', () => {
  assert.equal(core.listSoftBreakIndent('- alpha', 7), '  ');
  assert.equal(core.listSoftBreakIndent('  10. alpha', 11), '      ');
  assert.equal(core.listSoftBreakIndent('  1. alpha', 10), '     ');
  assert.equal(core.listSoftBreakIndent('plain', 5), '');

  // After Shift+Enter in a bullet item the caret sits on an indented continuation.
  const afterSoft = '- alpha\n  ';
  assert.deepEqual(core.listEnterEdit(afterSoft, afterSoft.length, afterSoft.length), {
    action: 'newItem', value: '- alpha\n- ', selectionStart: 10, selectionEnd: 10,
  });
  const withText = '- alpha\n  more text';
  const edited = core.listEnterEdit(withText, withText.length, withText.length);
  assert.equal(edited.action, 'newItem');
  assert.equal(edited.value, '- alpha\n  more text\n- ');
  // The continuation line still preserves its indentation.
  assert.equal(core.listSoftBreakIndent(withText, withText.length), '  ');
});

test('V6.2 draft storage records are validated and scoped per project', () => {
  assert.equal(core.draftStorageKey('project-a'), 'shall:prompt-draft:v1:project-a');
  assert.equal(core.draftStorageKey('project-b'), 'shall:prompt-draft:v1:project-b');
  assert.notEqual(core.draftStorageKey('project-a'), core.draftStorageKey('project-b'));
  assert.equal(core.draftStorageKey(null), 'shall:prompt-draft:v1:no-project');
  assert.equal(core.draftStorageKey(''), 'shall:prompt-draft:v1:no-project');

  const record = core.makeDraftRecord({ mode: 'rich', html: '<ul><li><p>one</p></li></ul>', text: '- one', updatedAt: 123 });
  const raw = JSON.stringify(record);
  assert.deepEqual(core.parseDraftRecord(raw), record);
  assert.equal(core.parseDraftRecord('not json'), null);
  assert.equal(core.parseDraftRecord(JSON.stringify({ v: 2, text: 'old' })), null);
  assert.equal(core.parseDraftRecord(JSON.stringify({ v: 1 })), null);
  assert.equal(core.parseDraftRecord(''), null);

  assert.equal(core.draftIsEmpty(core.makeDraftRecord({})), true);
  assert.equal(core.draftIsEmpty(core.makeDraftRecord({ html: '<p></p>', text: '' })), true);
  assert.equal(core.draftIsEmpty(core.makeDraftRecord({ text: '- item' })), false);
  assert.equal(core.draftIsEmpty(core.makeDraftRecord({ html: '<p>hello</p>' })), false);
});

test('V6.2 core factory is self-contained and safe to serialize into the shell script', () => {
  const source = createPromptEditorCore.toString();
  assert.ok(source.startsWith('function createPromptEditorCore'));
  assert.equal(source.includes('</script>'), false);
  const rebuilt = new Function('return (' + source + ')()')();
  const sample = doc([bulletList([listItem([paragraph('alpha'), bulletList([listItem([paragraph('beta')])])])])]);
  assert.equal(rebuilt.serializePromptDoc(sample), core.serializePromptDoc(sample));
  assert.equal(rebuilt.listEnterEdit('- alpha', 7, 7).value, '- alpha\n- ');
});

function render() {
  return renderShell({ brand: { appName: 'Shall', tagline: 'Prompt editor QA', typography: { fontFamily: 'sans-serif' } } });
}

test('V6.2 shell wires one stable getter through every send path and keeps list Enter/Draft hooks', () => {
  const html = render();
  assert.ok(html.includes('const promptEditorCore = (function createPromptEditorCore()'), 'pure core is injected into the classic script');
  assert.ok(html.includes('window.shallPromptEditor = {'), 'bridge is exposed globally');
  assert.ok(html.includes('getText: function () { return currentText(); }'), 'stable getter exists');
  assert.ok(html.includes("const editorText = () => promptBridge ? promptBridge.getText() : '';"), 'module text getter delegates to bridge');
  assert.ok(html.includes('const promptText = bridge.getText().trim();'), 'watchdog/legacy send uses the stable getter');
  assert.ok(html.includes('const promptText = editorText().trim();'), 'normal send uses the stable getter');
  assert.ok(html.includes('promptBridge.send = sendPrompt;'), 'fallback send dispatches to the rich-path send');
  assert.ok(html.includes("document.getElementById('submit-initiative')?.addEventListener('click', function () { window.shallPromptEditor.requestSend(); });"), 'send button always dispatches through the bridge');
  assert.equal(html.includes("document.getElementById('submit-initiative').addEventListener('click', sendPrompt);"), false, 'module does not double-bind the send button');
  assert.ok(html.includes("window.addEventListener('pagehide', saveDraft);"), 'draft flushed on navigation');
  assert.ok(html.includes('window.shallPromptEditor?.syncDraftForActiveProject?.();'), 'project navigation syncs drafts');
  assert.ok(html.includes("ed.on('update', function () { saveDraft(); });"), 'rich edits persist as drafts');
  assert.ok(html.includes("fallbackEl.addEventListener('input', saveDraft);"), 'fallback edits persist as drafts');
  assert.ok(html.includes("if (ed && ed.querySelector('.ProseMirror')) return;"), 'watchdog stands down when rich editor is alive');
  assert.ok(html.includes('bridge.activateFallback();'), 'watchdog activates the plain-text fallback');
  assert.ok(html.includes("if (promptBridge.isFallback()) return;"), 'late rich boot does not replace an active fallback');
  assert.ok(html.includes('promptEditorCore.listEnterEdit('), 'fallback Enter uses list continuation helper');
  assert.ok(html.includes('promptEditorCore.listSoftBreakIndent('), 'fallback Shift+Enter keeps list indentation');
  assert.ok(html.includes('editor.commands.splitListItem(\'listItem\')'), 'rich Enter splits list items');
  assert.ok(html.includes('editor.commands.liftListItem(\'listItem\')'), 'empty rich items exit the list');
  assert.ok(html.includes('editor.commands.setHardBreak()'), 'rich Shift+Enter creates a hard break');
  assert.ok(html.includes("import('https://esm.sh/@tiptap/core@2')") && html.includes("import('https://esm.sh/@tiptap/starter-kit@2')"), 'TipTap CDN sources remain, with fallback when unavailable');
  assert.equal(html.includes('ed.innerText.trim()'), false, 'old watchdog-only plain send was removed');
  assert.equal(html.includes("el.contentEditable = 'true'"), false, 'old contentEditable fallback was replaced by a textarea');
  assert.ok(html.includes('document.createElement(\'textarea\')'), 'fallback is a textarea that keeps typed list syntax');
});

test('V6.2 changed shell is renderable without touching app.js or other client files', () => {
  const shell = readFileSync(new URL('../src/shell.js', import.meta.url), 'utf8');
  assert.ok(shell.includes("import { createPromptEditorCore } from './editor/prompt-editor-core.js';"));
  assert.ok(shell.includes('const promptEditorCore = (${createPromptEditorCore.toString()})();'));
  // The legacy per-watchdog POST body (hard-coded medium priority, no attachments)
  // must not survive as a second, divergent send path.
  assert.equal(shell.includes("priority: 'medium' }) });"), false);
});

test('V6.2 structural prompt text round-trips verbatim through the prompt API', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const call = async (path, method = 'GET', body) => {
      const res = await runtime.app.request(path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { res, json: await res.json().catch(() => null) };
    };
    const project = (await call('/api/v1/projects', 'POST', { workspaceId: runtime.bootstrap.workspaceId, name: 'V6.2 rich editor QA', kind: 'greenfield' })).json.project;
    const promptText = ['Plan:', '- first', '  - nested', '- second', '1. one', '2. two'].join('\n');
    const created = await call('/api/v1/prompts', 'POST', { projectId: project.id, promptText, mode: 'ask', queueOnly: true });
    assert.equal(created.res.status, 201);
    const listed = await call('/api/v1/prompts?projectId=' + encodeURIComponent(project.id));
    assert.equal(listed.res.status, 200);
    assert.equal(listed.json.runs.find((run) => run.id === created.json.id).prompt_text, promptText);
  } finally {
    await runtime.scheduler?.stop?.();
    runtime.db.close();
  }
});


class FakeClassList {
  constructor() { this.values = new Set(); }
  add(...names) { for (const name of names) this.values.add(name); }
  contains(name) { return this.values.has(name); }
}

class FakeTextarea {
  constructor() {
    this.tagName = 'TEXTAREA';
    this.id = '';
    this.value = '';
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.style = {};
    this.attributes = {};
    this.listeners = {};
    this.spellcheck = false;
    this.placeholder = '';
    this.classList = new FakeClassList();
    this.isProseMirror = false;
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, props = {}) {
    const event = { ...props, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of this.listeners[type] || []) fn(event);
    return event;
  }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
}

class FakeEditorRoot {
  constructor() {
    this.classList = new FakeClassList();
    this.children = [];
    this.isContentEditable = false;
  }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  querySelector(selector) {
    if (selector === '.ProseMirror') return this.children.find((child) => child && child.isProseMirror) || null;
    return null;
  }
}

function bridgeSnippet(html) {
  const start = html.indexOf('const promptEditorCore = (');
  assert.ok(start >= 0, 'promptEditorCore injection marker exists');
  const marker = '// If the module script (TipTap CDN, thread logic) never boots';
  const end = html.indexOf(marker, start);
  assert.ok(end > start, 'bridge block ends before the watchdog comment');
  const timerEnd = html.indexOf('}, 3000);', end);
  assert.ok(timerEnd > end, 'watchdog timer is part of the extracted harness');
  return html.slice(start, timerEnd + '}, 3000);'.length);
}

function makeBridgeHarness(initialPid = 'proj-a') {
  const state = { pid: initialPid };
  const map = new Map();
  const localStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
  const root = new FakeEditorRoot();
  const statusEl = { textContent: '' };
  const modeEl = { value: 'execute' };
  const priorityEl = { value: 'high' };
  const sendButton = {
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    click() { for (const fn of this.listeners.click || []) fn({}); },
  };
  let createdTextarea = null;
  const document = {
    getElementById: (id) => id === 'editor' ? root
      : id === 'composer-status' ? statusEl
      : id === 'mode' ? modeEl
      : id === 'priority' ? priorityEl
      : id === 'submit-initiative' ? sendButton : null,
    querySelector: (selector) => selector === '.proj.active' ? { dataset: { pid: state.pid } } : null,
    createElement: (tag) => {
      if (tag !== 'textarea') return null;
      createdTextarea = new FakeTextarea();
      return createdTextarea;
    },
  };
  const windowListeners = {};
  const window = { addEventListener: (type, fn) => { (windowListeners[type] ||= []).push(fn); } };
  const timers = [];
  const fetchCalls = [];
  let reloaded = 0;
  const location = { reload: () => { reloaded += 1; } };
  const fetch = async (url, options) => {
    fetchCalls.push({ url, options, body: options && options.body ? JSON.parse(options.body) : null });
    return { ok: true, status: 201, json: async () => ({ id: 'pr-test-1' }) };
  };
  const context = { window, document, localStorage, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, fetch, location, console };
  vm.createContext(context);
  vm.runInContext(bridgeSnippet(render()), context);
  return {
    bridge: window.shallPromptEditor,
    root,
    localStorage,
    storage: map,
    state,
    timers,
    statusEl,
    fetchCalls,
    windowListeners,
    sendButton,
    get textarea() { return createdTextarea; },
    get reloaded() { return reloaded; },
  };
}

test('V6.2 bridge fallback is a real textarea: structural drafts, list Enter, Shift+Enter and send dispatch', () => {
  const h = makeBridgeHarness('proj-a');
  h.bridge.syncDraftForActiveProject();
  assert.equal(h.bridge.activateFallback(), true);
  assert.equal(h.bridge.activateFallback(), false, 'fallback activation is idempotent');
  const ta = h.root.children[0];
  assert.equal(ta, h.textarea);
  assert.equal(h.bridge.getMode(), 'fallback');
  assert.equal(h.statusEl.textContent, 'Plain composer active (rich editor unavailable).');

  ta.value = '- parent\n  - child';
  ta.selectionStart = ta.selectionEnd = ta.value.length;
  ta.dispatch('input');
  assert.equal(h.bridge.getText(), '- parent\n  - child');
  const saved = JSON.parse(h.storage.get('shall:prompt-draft:v1:proj-a'));
  assert.equal(saved.v, 1);
  assert.equal(saved.mode, 'fallback');
  assert.equal(saved.text, '- parent\n  - child');

  // Enter at the end of the nested item continues it at the same indentation.
  let event = ta.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
  assert.equal(event.defaultPrevented, true);
  assert.equal(ta.value, '- parent\n  - child\n  - ');
  assert.equal(ta.selectionStart, ta.value.length);

  // Shift+Enter inserts a soft newline aligned to the item text.
  ta.value = '- parent';
  ta.selectionStart = ta.selectionEnd = 8;
  event = ta.dispatch('keydown', { key: 'Enter', shiftKey: true, isComposing: false, keyCode: 13 });
  assert.equal(event.defaultPrevented, true);
  assert.equal(ta.value, '- parent\n  ');
  assert.equal(ta.selectionStart, 11);

  // Enter on the resulting continuation line creates the next sibling, never sends.
  event = ta.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
  assert.equal(ta.value, '- parent\n- ');
  assert.equal(event.defaultPrevented, true);

  // Ordered lists increment in the fallback too.
  ta.value = '1. first';
  ta.selectionStart = ta.selectionEnd = 8;
  ta.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
  assert.equal(ta.value, '1. first\n2. ');

  // Enter outside a list dispatches to the shared send handler instead of a private POST.
  let sends = 0;
  h.bridge.send = async () => { sends += 1; };
  ta.value = 'plain prompt';
  ta.selectionStart = ta.selectionEnd = 12;
  event = ta.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
  assert.equal(event.defaultPrevented, true);
  assert.equal(sends, 1);
  assert.equal(h.fetchCalls.length, 0);

  // The classic script binds the send button once; it also dispatches through requestSend.
  h.sendButton.click();
  assert.equal(sends, 2);

  // IME composition Enter is ignored entirely.
  event = ta.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: true, keyCode: 229 });
  assert.equal(event.defaultPrevented, false);
  assert.equal(sends, 2);
});

test('V6.2 bridge saves and restores per-project drafts across project navigation and pagehide', () => {
  const h = makeBridgeHarness('proj-a');
  h.bridge.syncDraftForActiveProject();
  h.bridge.activateFallback();
  const ta = h.root.children[0];

  ta.value = '- project a item';
  ta.selectionStart = ta.selectionEnd = ta.value.length;
  ta.dispatch('input');

  h.state.pid = 'proj-b';
  h.bridge.syncDraftForActiveProject();
  assert.equal(ta.value, '', 'project B starts blank');
  ta.value = '1. project b';
  ta.selectionStart = ta.selectionEnd = ta.value.length;
  ta.dispatch('input');

  h.state.pid = 'proj-a';
  h.bridge.syncDraftForActiveProject();
  assert.equal(ta.value, '- project a item', 'project A draft restored');
  assert.equal(JSON.parse(h.storage.get('shall:prompt-draft:v1:proj-b')).text, '1. project b', 'project B draft kept separately');

  // pagehide flushes the latest unsaved text into the current project slot.
  ta.value = '- unsaved tail';
  h.windowListeners.pagehide[0]();
  assert.equal(JSON.parse(h.storage.get('shall:prompt-draft:v1:proj-a')).text, '- unsaved tail');
});

test('V6.2 bridge legacySend uses the stable getter, sends selected mode/priority and clears the draft on success', async () => {
  const h = makeBridgeHarness('proj-a');
  h.bridge.syncDraftForActiveProject();
  h.bridge.activateFallback();
  const ta = h.root.children[0];
  ta.value = '- legacy list\n  1. nested';
  ta.selectionStart = ta.selectionEnd = ta.value.length;
  ta.dispatch('input');
  const expectedText = h.bridge.getText();
  assert.equal(h.bridge.send, null, 'no module send handler in this harness');
  await h.bridge.legacySend();
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.fetchCalls[0].url, '/api/v1/prompts');
  assert.equal(h.fetchCalls[0].body.promptText, expectedText);
  assert.equal(h.fetchCalls[0].body.mode, 'execute');
  assert.equal(h.fetchCalls[0].body.priority, 'high');
  assert.equal(h.reloaded, 1);
  assert.equal(ta.value, '');
  assert.equal(h.storage.get('shall:prompt-draft:v1:proj-a'), undefined, 'draft removed after successful send');
  assert.equal(h.bridge.sending, false);
});

test('V6.2 watchdog activates fallback only when no rich editor exists; late rich boot cannot replace it', () => {
  const h = makeBridgeHarness('proj-a');
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 3000);
  h.bridge.syncDraftForActiveProject();
  h.timers[0].fn();
  assert.equal(h.bridge.getMode(), 'fallback');

  const alive = makeBridgeHarness('proj-a');
  alive.root.children.push({ isProseMirror: true });
  alive.timers[0].fn();
  assert.equal(alive.bridge.getMode(), 'boot', 'watchdog stands down when .ProseMirror exists');

  const late = makeBridgeHarness('proj-a');
  late.bridge.syncDraftForActiveProject();
  late.bridge.activateFallback();
  const fakeRich = {
    on() { throw new Error('late rich editor must not be wired into an active fallback'); },
    getJSON() { return { type: 'doc', content: [] }; },
    getHTML() { return ''; },
    commands: {},
  };
  assert.equal(late.bridge.setRichEditor(fakeRich), false);
  assert.equal(late.bridge.hasRichEditor(), false);
  assert.equal(late.bridge.getMode(), 'fallback');
});

test('V6.2 rich bridge exposes structural text and persists/restores HTML drafts on project switch', () => {
  const h = makeBridgeHarness('proj-a');
  h.bridge.syncDraftForActiveProject();
  let currentDoc = doc([paragraph('')]);
  let currentHtml = '<p></p>';
  let updateCb = null;
  const setContentCalls = [];
  const fakeEditor = {
    on(type, cb) { if (type === 'update') updateCb = cb; },
    getJSON() { return currentDoc; },
    getHTML() { return currentHtml; },
    commands: {
      setContent(content, emitUpdate) {
        setContentCalls.push({ content, emitUpdate });
        if (typeof content === 'string') currentHtml = content;
        else currentDoc = content;
      },
      clearContent() { currentHtml = '<p></p>'; currentDoc = doc([paragraph('')]); },
    },
  };
  assert.equal(h.bridge.setRichEditor(fakeEditor), true);
  assert.equal(h.bridge.getMode(), 'rich');
  currentDoc = doc([bulletList([listItem([paragraph('persisted'), bulletList([listItem([paragraph('child')])])])])]);
  currentHtml = '<ul><li><p>persisted</p><ul><li><p>child</p></li></ul></li></ul>';
  assert.equal(updateCb !== null, true, 'update listener registered');
  updateCb();
  assert.equal(h.bridge.getText(), '- persisted\n  - child');
  const record = JSON.parse(h.storage.get('shall:prompt-draft:v1:proj-a'));
  assert.equal(record.mode, 'rich');
  assert.equal(record.html, currentHtml);
  assert.equal(record.text, '- persisted\n  - child');

  // Switching away saves project A and applies the empty project B draft.
  h.state.pid = 'proj-b';
  h.bridge.syncDraftForActiveProject();
  assert.equal(setContentCalls[setContentCalls.length - 1].content, '<p></p>');

  // Switching back restores project A from its saved HTML draft.
  h.state.pid = 'proj-a';
  h.bridge.syncDraftForActiveProject();
  assert.equal(setContentCalls[setContentCalls.length - 1].content, currentHtml);
  assert.equal(setContentCalls[setContentCalls.length - 1].emitUpdate, false);
  assert.equal(h.bridge.getText(), '- persisted\n  - child');
});
