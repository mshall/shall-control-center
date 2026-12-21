// Pure, DOM-free prompt-editor helpers shared by the browser shell and unit tests.
//
// `createPromptEditorCore` is serialized into the shell with
// Function.prototype.toString(), so the factory must stay fully self-contained:
// no imports, no module-scope references, no literal `</script>` sequence.

export function createPromptEditorCore() {
  const DRAFT_PREFIX = 'shall:prompt-draft:v1:';
  const LIST_LINE_RE = /^([ \t]*)([-*+\u2022]|\d+[.)])([ \t]+)(.*)$/;
  const ORDERED_MARKER_RE = /^(\d+)([.)])$/;
  const BULLET_MARKER_RE = /^([-*+\u2022])$/;

  function serializeInline(node) {
    if (!node || typeof node !== 'object') return '';
    if (node.type === 'text') return typeof node.text === 'string' ? node.text : '';
    if (node.type === 'hardBreak') return '\n';
    if (node.type === 'image') return node.attrs && node.attrs.alt ? String(node.attrs.alt) : '';
    if (Array.isArray(node.content)) return node.content.map(serializeInline).join('');
    return '';
  }

  function renderList(node, depth, ordered) {
    const items = Array.isArray(node && node.content) ? node.content : [];
    let start = 1;
    if (ordered) {
      const raw = node && node.attrs ? node.attrs.start : null;
      const n = Number(raw);
      if (raw != null && Number.isFinite(n)) start = n;
    }
    return items.map((item, index) => {
      const marker = ordered ? String(start + index) + '. ' : '- ';
      return renderListItem(item, depth, marker);
    }).join('\n');
  }

  function renderListItem(item, depth, marker) {
    const pad = '  '.repeat(Math.max(0, depth));
    const cont = pad + ' '.repeat(marker.length);
    const blocks = item && Array.isArray(item.content) ? item.content : [];
    const lines = [];
    let written = false;
    for (const block of blocks) {
      if (!block) continue;
      if (block.type === 'bulletList' || block.type === 'orderedList') {
        const nested = renderList(block, depth + 1, block.type === 'orderedList');
        if (nested) {
          if (!written) { lines.push(pad + marker.replace(/[ \t]+$/, '')); written = true; }
          lines.push(nested);
        }
        continue;
      }
      const text = renderBlock(block, 0);
      const parts = text === '' ? [] : text.split('\n');
      if (!written) {
        lines.push(pad + marker + (parts.length ? parts[0] : ''));
        for (let i = 1; i < parts.length; i++) lines.push(cont + parts[i]);
        written = true;
      } else {
        for (const extra of parts) lines.push(cont + extra);
      }
    }
    if (!written) return pad + marker.replace(/[ \t]+$/, '');
    return lines.join('\n');
  }

  function renderBlock(node, depth) {
    if (!node || typeof node !== 'object') return '';
    const d = Math.max(0, depth || 0);
    switch (node.type) {
      case 'paragraph':
      case 'heading':
        return serializeInline(node);
      case 'codeBlock':
        return serializeInline(node);
      case 'horizontalRule':
        return '---';
      case 'bulletList':
      case 'orderedList':
        return renderList(node, d, node.type === 'orderedList');
      case 'blockquote': {
        const inner = renderBlocks(node.content || [], 0);
        if (inner === '') return '';
        const pad = '  '.repeat(d);
        return inner.split('\n').map((line) => pad + '> ' + line).join('\n');
      }
      default: {
        if (Array.isArray(node.content)) return renderBlocks(node.content, d);
        return serializeInline(node);
      }
    }
  }

  function renderBlocks(nodes, depth) {
    const parts = [];
    for (const node of nodes || []) parts.push(renderBlock(node, depth));
    return parts.join('\n');
  }

  // Convert the ProseMirror/TipTap JSON document into prompt text that keeps
  // list markers, ordered numbering, indentation and nesting intact.
  function serializePromptDoc(doc) {
    if (!doc || typeof doc !== 'object') return '';
    const nodes = doc.type === 'doc' ? (doc.content || []) : [doc];
    return renderBlocks(nodes, 0).replace(/^\n+|\n+$/g, '');
  }

  // Rebuild a TipTap-compatible document from structural prompt text. Used when
  // a draft was written by the plain-text fallback and is restored after the
  // rich editor becomes available again.
  function promptTextToDoc(text) {
    const source = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    const doc = { type: 'doc', content: [] };
    const stack = [];
    for (const line of source.split('\n')) {
      if (line.trim() === '') {
        stack.length = 0;
        doc.content.push({ type: 'paragraph' });
        continue;
      }
      const match = LIST_LINE_RE.exec(line);
      if (match) {
        const indent = match[1].length;
        const ordered = ORDERED_MARKER_RE.test(match[2]);
        while (stack.length && stack[stack.length - 1].indent > indent) stack.pop();
        if (stack.length && stack[stack.length - 1].indent === indent && stack[stack.length - 1].ordered !== ordered) stack.pop();
        let frame = stack.length && stack[stack.length - 1].indent === indent ? stack[stack.length - 1] : null;
        if (!frame) {
          let container = doc.content;
          if (stack.length) {
            const parentList = stack[stack.length - 1].list;
            const parentItem = parentList.content[parentList.content.length - 1];
            if (parentItem) container = parentItem.content;
          }
          const parsedStart = ordered ? parseInt(match[2], 10) : 1;
          const list = ordered
            ? { type: 'orderedList', attrs: { start: Number.isFinite(parsedStart) ? parsedStart : 1 }, content: [] }
            : { type: 'bulletList', content: [] };
          container.push(list);
          frame = { indent: indent, ordered: ordered, list: list };
          stack.push(frame);
        }
        const itemText = match[4];
        frame.list.content.push({
          type: 'listItem',
          content: [{ type: 'paragraph', content: itemText ? [{ type: 'text', text: itemText }] : [] }],
        });
        continue;
      }
      if (stack.length && /^[ \t]/.test(line)) {
        const frame = stack[stack.length - 1];
        const item = frame.list.content[frame.list.content.length - 1];
        if (item && item.content && item.content[0]) {
          item.content[0].content.push({ type: 'hardBreak' }, { type: 'text', text: line.trim() });
          continue;
        }
      }
      stack.length = 0;
      doc.content.push({ type: 'paragraph', content: [{ type: 'text', text: line }] });
    }
    while (doc.content.length && doc.content[doc.content.length - 1].type === 'paragraph' && !(doc.content[doc.content.length - 1].content || []).length) doc.content.pop();
    while (doc.content.length && doc.content[0].type === 'paragraph' && !(doc.content[0].content || []).length) doc.content.shift();
    if (!doc.content.length) doc.content.push({ type: 'paragraph' });
    return doc;
  }

  // Decide what Enter means for the caller. `inList`/`listItemEmpty` come from
  // the rich editor selection or from a fallback textarea line match.
  function getEnterBehavior(input) {
    const e = input || {};
    if (e.key !== 'Enter') return 'default';
    if (e.isComposing) return 'default';
    if (e.shiftKey) return 'softNewline';
    if (!e.inList) return 'send';
    return e.listItemEmpty ? 'exitList' : 'newItem';
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function numberFrom(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  }

  function nextListMarker(marker) {
    const ordered = ORDERED_MARKER_RE.exec(marker || '');
    if (ordered) return String(Number(ordered[1]) + 1) + ordered[2];
    const bullet = BULLET_MARKER_RE.exec(marker || '');
    return bullet ? bullet[1] : '-';
  }

  function lineStartOf(text, position) {
    return position > 0 ? text.lastIndexOf('\n', position - 1) + 1 : 0;
  }

  // Find the list line that owns an indented continuation line (created by a
  // soft line break inside a list item in the plain-text fallback).
  function findContinuationList(text, lineStart, leading) {
    let pos = lineStart;
    while (pos > 0) {
      const prevEnd = pos - 1;
      const prevStart = prevEnd > 0 ? text.lastIndexOf('\n', prevEnd - 1) + 1 : 0;
      const prevLine = text.slice(prevStart, prevEnd);
      if (prevLine.trim() !== '') {
        const m = LIST_LINE_RE.exec(prevLine);
        if (m) return m[1].length < leading ? m : null;
        const prevIndent = /^[ \t]*/.exec(prevLine)[0].length;
        if (prevIndent < leading) return null;
      }
      pos = prevStart;
    }
    return null;
  }

  // Indentation to insert after Shift+Enter in the fallback textarea so a soft
  // newline stays aligned with the list item's text column.
  function listSoftBreakIndent(value, selectionStart) {
    const text = String(value == null ? '' : value);
    const start = clamp(numberFrom(selectionStart, text.length), 0, text.length);
    const lineStart = lineStartOf(text, start);
    let lineEnd = text.indexOf('\n', start);
    if (lineEnd === -1) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd);
    const match = LIST_LINE_RE.exec(line);
    if (match) return match[1] + ' '.repeat(match[2].length + match[3].length);
    const leading = /^[ \t]*/.exec(line)[0];
    if (leading.length && findContinuationList(text, lineStart, leading.length)) return leading;
    return '';
  }

  // Plain-text fallback Enter handling. Returns null when the caret is not on
  // a list line (the caller sends the prompt), otherwise the next textarea
  // value and caret so lists continue and ordered items increment in place.
  function listEnterEdit(value, selectionStart, selectionEnd) {
    const text = String(value == null ? '' : value);
    let start = numberFrom(selectionStart, text.length);
    let end = numberFrom(selectionEnd, start);
    start = clamp(start, 0, text.length);
    end = clamp(end, 0, text.length);
    if (end < start) { const swap = start; start = end; end = swap; }
    const lineStart = lineStartOf(text, start);
    let lineEnd = text.indexOf('\n', start);
    if (lineEnd === -1) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd);
    const match = LIST_LINE_RE.exec(line);
    if (!match) {
      const leading = /^[ \t]*/.exec(line)[0];
      const parent = leading.length ? findContinuationList(text, lineStart, leading.length) : null;
      if (!parent) return null;
      const marker = nextListMarker(parent[2]);
      if (line.trim() === '') {
        const replacement = parent[1] + marker + ' ';
        const replaced = text.slice(0, lineStart) + replacement + text.slice(lineEnd);
        const caret = lineStart + replacement.length;
        return { action: 'newItem', value: replaced, selectionStart: caret, selectionEnd: caret };
      }
      const insert = '\n' + parent[1] + marker + ' ';
      const replaced = text.slice(0, start) + insert + text.slice(end);
      const caret = start + insert.length;
      return { action: 'newItem', value: replaced, selectionStart: caret, selectionEnd: caret };
    }
    const indent = match[1];
    const contentStart = lineStart + indent.length + match[2].length + match[3].length;
    const isEmpty = match[4].trim() === '';
    if (isEmpty) {
      const nextIndent = indent.length >= 2 ? indent.slice(0, -2) : '';
      const replaced = text.slice(0, lineStart) + nextIndent + text.slice(lineEnd);
      const caret = lineStart + nextIndent.length;
      return { action: 'exitList', value: replaced, selectionStart: caret, selectionEnd: caret };
    }
    let insertAt = start;
    let replaceEnd = end;
    if (start < contentStart) { insertAt = lineEnd; replaceEnd = lineEnd; }
    const insert = '\n' + indent + nextListMarker(match[2]) + ' ';
    const replaced = text.slice(0, insertAt) + insert + text.slice(replaceEnd);
    const caret = insertAt + insert.length;
    return { action: 'newItem', value: replaced, selectionStart: caret, selectionEnd: caret };
  }

  function draftStorageKey(projectId) {
    const scope = projectId == null || projectId === '' ? 'no-project' : String(projectId);
    return DRAFT_PREFIX + scope;
  }

  function makeDraftRecord(input) {
    const src = input || {};
    const updatedAt = Number(src.updatedAt);
    return {
      v: 1,
      mode: src.mode === 'rich' ? 'rich' : 'fallback',
      html: typeof src.html === 'string' ? src.html : '',
      text: typeof src.text === 'string' ? src.text : '',
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
    };
  }

  function parseDraftRecord(raw) {
    if (typeof raw !== 'string' || raw === '') return null;
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || data.v !== 1) return null;
      if (typeof data.text !== 'string') return null;
      const updatedAt = Number(data.updatedAt);
      return {
        v: 1,
        mode: data.mode === 'rich' ? 'rich' : 'fallback',
        html: typeof data.html === 'string' ? data.html : '',
        text: data.text,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
      };
    } catch {
      return null;
    }
  }

  function draftIsEmpty(record) {
    if (!record) return true;
    if (typeof record.text === 'string' && record.text.trim() !== '') return false;
    if (typeof record.html === 'string') {
      const stripped = record.html.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim();
      if (stripped !== '') return false;
    }
    return true;
  }

  return {
    serializePromptDoc,
    promptTextToDoc,
    getEnterBehavior,
    nextListMarker,
    listEnterEdit,
    listSoftBreakIndent,
    draftStorageKey,
    makeDraftRecord,
    parseDraftRecord,
    draftIsEmpty,
  };
}
