// V6.5 §8 — living 53B mascot (logo motion).
//
// Pure module tests: the real brand/shall-53B masters are read-only inputs;
// the transform must preserve every geometry/paint attribute while giving
// every instance unique prefixed ids and rewritten local references. Motion
// timing, reduced-motion policy, first-paint script, deterministic CSS/JS,
// visibility-aware single loops, unmount/re-render teardown and the theme /
// language quick-control state helpers are all verified without a real DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as motion from '../src/logoMotion.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const BRAND = join(ROOT, 'brand', 'shall-53B');
const SETTING_KEY = motion.LOGO_MOTION_SETTING_KEY;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const MASTER_FILE = motion.LOGO_MOTION_MASTER_FILES;
const MASTERS = Object.fromEntries(
  Object.entries(MASTER_FILE).map(([variant, file]) => [variant, readFileSync(join(BRAND, file), 'utf8')]),
);
const MASTER_BYTES = Object.fromEntries(
  Object.entries(MASTER_FILE).map(([variant, file]) => [variant, readFileSync(join(BRAND, file))]),
);

function idsOf(svg) {
  return [...svg.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
}

function startTagForId(svg, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = svg.match(new RegExp(`<[^>]*\\sid="${escaped}"[^>]*>`));
  return match ? match[0] : '';
}

function attrsOfTag(tag) {
  return Object.fromEntries([...tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

/** Collect every local reference in a rendered SVG. */
function referencesOf(svg) {
  const refs = [];
  for (const m of svg.matchAll(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g)) refs.push({ kind: 'url', id: m[2] });
  for (const m of svg.matchAll(/\s(?:xlink:)?href="#([^"]+)"/g)) refs.push({ kind: 'href', id: m[1] });
  for (const m of svg.matchAll(/\saria-(?:labelledby|describedby|controls|owns|activedescendant|details|errormessage|flowto)="([^"]+)"/g)) {
    for (const id of m[1].trim().split(/\s+/).filter(Boolean)) refs.push({ kind: 'aria', id });
  }
  return refs;
}

/** Build a synthetic trusted master fixture that exercises every reference form. */
function withReferences(master) {
  return master
    .replace(
      '<svg xmlns="http://www.w3.org/2000/svg"',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"',
    )
    .replace(
      '<title>',
      '<defs><clipPath id="ref-eye-window"><circle cx="47" cy="17" r="5"/></clipPath><linearGradient id="ref-tint"><stop offset="0" stop-color="#FF6B35"/></linearGradient><use id="ref-use" href="#ref-eye-window" xlink:href="#ref-tint"/></defs><title id="ref-title">',
    )
    .replace('id="mascot-s"', 'id="mascot-s" style="clip-path:url(#ref-eye-window)"')
    .replace('id="eyes"', 'id="eyes" aria-labelledby="ref-title ref-eye-window"')
    .replace(
      'id="pupil-left" cx="48.5" cy="17" r="2.2" fill="#FF6B35"',
      'id="pupil-left" cx="48.5" cy="17" r="2.2" fill="url(\'#ref-tint\')"',
    )
    .replace('id="pupil-right"', 'id="pupil-right" clip-path="url(#ref-eye-window)"')
    .replace('id="hall"', 'id="hall" aria-describedby="ref-use"');
}

// ---------------------------------------------------------------------------
// Fake clock + fake DOM (enough surface for installLogoMotion)
// ---------------------------------------------------------------------------

function createFakeClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: time + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      const target = time + ms;
      let guard = 0;
      for (;;) {
        let chosenId = null;
        let chosen = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (!chosen || timer.at < chosen.at || (timer.at === chosen.at && id < chosenId))) {
            chosen = timer;
            chosenId = id;
          }
        }
        if (!chosen) break;
        timers.delete(chosenId);
        time = Math.max(time, chosen.at);
        chosen.fn();
        guard += 1;
        if (guard > 200000) throw new Error('fake clock runaway');
      }
      time = target;
    },
    pending: () => timers.size,
  };
}

function makeElement(attributes, clock, log = null) {
  const attrs = new Map(Object.entries(attributes));
  const styleProps = new Map();
  const el = {
    isConnected: true,
    parentElement: null,
    style: {
      setProperty(name, value) { styleProps.set(name, String(value)); },
      removeProperty(name) { styleProps.delete(name); },
      getPropertyValue(name) { return styleProps.get(name) || ''; },
      _props: styleProps,
    },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    setAttribute(name, value) {
      attrs.set(name, String(value));
      if (log) log.push({ t: clock.now(), name, value: String(value) });
    },
    removeAttribute(name) {
      attrs.delete(name);
      if (log) log.push({ t: clock.now(), name, value: null });
    },
    hasAttribute(name) { return attrs.has(name); },
    _attrs: attrs,
  };
  return el;
}

function createFakeEnv({ reduced = false, hidden = false, stored = null } = {}) {
  const clock = createFakeClock();
  let hiddenState = hidden;
  let reducedState = reduced;
  const storageMap = new Map();
  if (stored !== null) storageMap.set(SETTING_KEY, stored);
  const docListeners = new Map();
  const winListeners = new Map();
  const mqlListeners = new Set();
  const mutationObservers = [];
  const intersectionObservers = [];
  const roots = [];
  const buttons = [];
  const documentElement = makeElement({}, clock, null);

  const document = {
    documentElement,
    get hidden() { return hiddenState; },
    get visibilityState() { return hiddenState ? 'hidden' : 'visible'; },
    querySelectorAll(selector) {
      if (selector === '[data-shall-logo-motion]') return roots.filter((root) => root.isConnected !== false);
      if (selector === '[data-logo-motion-set]') return buttons.slice();
      return [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const index = list.indexOf(fn);
      if (index !== -1) list.splice(index, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(docListeners.get(type) || [])]) fn({ type, ...event });
    },
    listenerCount(type) { return (docListeners.get(type) || []).length; },
  };

  const mql = {
    get matches() { return reducedState; },
    addEventListener(type, fn) { if (type === 'change') mqlListeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'change') mqlListeners.delete(fn); },
    addListener(fn) { mqlListeners.add(fn); },
    removeListener(fn) { mqlListeners.delete(fn); },
  };

  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.observed = false; this.disconnected = false; mutationObservers.push(this); }
    observe() { this.observed = true; }
    disconnect() { this.disconnected = true; }
  }
  class FakeIntersectionObserver {
    constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; intersectionObservers.push(this); }
    observe(target) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
  }

  const window = {
    document,
    localStorage: {
      getItem(key) { return storageMap.has(key) ? storageMap.get(key) : null; },
      setItem(key, value) { storageMap.set(key, String(value)); },
      removeItem(key) { storageMap.delete(key); },
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    Date: { now: clock.now },
    matchMedia(query) {
      if (query !== '(prefers-reduced-motion: reduce)') throw new Error(`unexpected matchMedia query: ${query}`);
      return mql;
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const index = list.indexOf(fn);
      if (index !== -1) list.splice(index, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn({ type, ...event });
    },
    listenerCount(type) { return (winListeners.get(type) || []).length; },
    MutationObserver: FakeMutationObserver,
    IntersectionObserver: FakeIntersectionObserver,
  };

  function addRoot(prefix) {
    const log = [];
    const root = makeElement({ 'data-shall-logo-motion': prefix }, clock, log);
    root.log = log;
    roots.push(root);
    return root;
  }
  function retireRoot(root) {
    root.isConnected = false;
    const index = roots.indexOf(root);
    if (index !== -1) roots.splice(index, 1);
  }
  function addButton(value) {
    const button = makeElement({ 'data-logo-motion-set': value, 'aria-pressed': 'false' }, clock, null);
    button.parentElement = documentElement;
    buttons.push(button);
    return button;
  }
  function triggerMutations() {
    for (const observer of mutationObservers) {
      if (observer.observed && !observer.disconnected) observer.callback([{}]);
    }
  }
  function setReduced(value) {
    reducedState = value;
    for (const fn of [...mqlListeners]) fn({ matches: value });
  }
  function setHidden(value) {
    hiddenState = value;
    document.dispatch('visibilitychange', {});
  }
  function fireIntersection(isIntersecting) {
    for (const observer of intersectionObservers) {
      if (observer.disconnected) continue;
      for (const target of observer.targets) observer.callback([{ isIntersecting, target }]);
    }
  }
  function click(el) { document.dispatch('click', { target: el }); }

  return {
    clock, document, window, documentElement, roots, buttons, storageMap, docListeners, winListeners,
    mqlListeners, mutationObservers, intersectionObservers,
    addRoot, retireRoot, addButton, triggerMutations, setReduced, setHidden, fireIntersection, click,
  };
}

function blinkEventsFrom(log) {
  const starts = [];
  const durations = [];
  let openAt = null;
  for (const entry of log) {
    if (entry.name !== 'data-lm-blink') continue;
    if (entry.value === 'true') openAt = entry.t;
    else if (openAt !== null) { starts.push(openAt); durations.push(entry.t - openAt); openAt = null; }
  }
  return { starts, durations };
}

function glanceEventsFrom(log) {
  const starts = [];
  const directions = [];
  const dwells = [];
  let openAt = null;
  let direction = null;
  for (const entry of log) {
    if (entry.name !== 'data-lm-glance') continue;
    if (entry.value !== null) { openAt = entry.t; direction = entry.value; }
    else if (openAt !== null) { starts.push(openAt); directions.push(direction); dwells.push(entry.t - openAt); openAt = null; }
  }
  return { starts, directions, dwells };
}

// ---------------------------------------------------------------------------
// Masters
// ---------------------------------------------------------------------------

test('53B masters are byte-intact, read-only and contain the real inspected ids/groups', () => {
  const manifest = JSON.parse(readFileSync(join(BRAND, 'manifest.json'), 'utf8'));
  const expectedIds = { light: null, dark: null, mark: null };
  for (const [variant, key] of [['light', 'logoLight'], ['dark', 'logoDark'], ['mark', 'mark']]) {
    const entry = manifest.originals[key];
    assert.equal(MASTER_FILE[variant], entry.fileName);
    assert.equal(MASTER_BYTES[variant].length, entry.bytes);
    assert.equal(sha(MASTER_BYTES[variant]), entry.sha256);
    const text = MASTERS[variant];
    assert.match(text, /<metadata><c2pa:manifest>/);
    assert.match(text, new RegExp(`viewBox="${entry.viewBox}"`));
    expectedIds[variant] = new Set(idsOf(text));
  }
  const common = motion.LOGO_MOTION_REQUIRED_IDS.common;
  const full = motion.LOGO_MOTION_REQUIRED_IDS.full;
  for (const variant of ['light', 'dark', 'mark']) {
    for (const id of common) assert.ok(expectedIds[variant].has(id), `${variant} missing ${id}`);
    for (const id of full) {
      if (variant === 'mark') assert.equal(expectedIds[variant].has(id), false);
      else assert.ok(expectedIds[variant].has(id), `${variant} missing ${id}`);
    }
  }
  assert.equal(expectedIds.light.size, common.length + full.length);
  assert.equal(expectedIds.dark.size, common.length + full.length);
  assert.equal(expectedIds.mark.size, common.length);
  assert.deepEqual([...expectedIds.light].sort(), [...expectedIds.dark].sort());
});

test('transforming every master leaves the brand directory byte-identical', () => {
  const before = readdirSync(BRAND, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => [entry.name, statSync(join(BRAND, entry.name)).size, sha(readFileSync(join(BRAND, entry.name)))])
    .sort();
  for (const variant of motion.LOGO_MOTION_VARIANTS) {
    const output = motion.renderLogoMotionSvg(MASTERS[variant], { idPrefix: `shall-lm-read-${variant}-1`, variant });
    assert.ok(output.length > 0);
    motion.logoGeometrySnapshot(output);
  }
  const after = readdirSync(BRAND, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => [entry.name, statSync(join(BRAND, entry.name)).size, sha(readFileSync(join(BRAND, entry.name)))])
    .sort();
  assert.deepEqual(after, before);
  for (const variant of motion.LOGO_MOTION_VARIANTS) {
    assert.deepEqual(readFileSync(join(BRAND, MASTER_FILE[variant])), MASTER_BYTES[variant]);
  }
});

// ---------------------------------------------------------------------------
// SVG transform
// ---------------------------------------------------------------------------

test('renderLogoMotionSvg gives every instance unique prefixed ids and preserves all master geometry', () => {
  const outputs = [];
  for (const variant of motion.LOGO_MOTION_VARIANTS) {
    const prefix = motion.makeLogoMotionPrefix(`brand-${variant}`, 1);
    const masterIds = idsOf(MASTERS[variant]);
    const once = motion.renderLogoMotionSvg(MASTERS[variant], { idPrefix: prefix, variant });
    const twice = motion.renderLogoMotionSvg(MASTERS[variant], { idPrefix: prefix, variant });
    assert.equal(once, twice, 'transform must be deterministic');
    outputs.push([variant, once, prefix]);

    const outIds = idsOf(once);
    assert.equal(outIds.length, masterIds.length);
    assert.equal(new Set(outIds).size, outIds.length, 'all generated ids must be unique');
    assert.ok(outIds.every((id) => id.startsWith(prefix + '-')), 'every generated id is prefixed');
    assert.deepEqual(new Set(outIds), new Set(masterIds.map((id) => `${prefix}-${id}`)));
    for (const original of masterIds) assert.ok(!outIds.includes(original), 'raw master id must not survive');

    // Geometry, colour and paint attributes are identical to the owner-approved master.
    assert.equal(motion.logoGeometrySnapshot(once), motion.logoGeometrySnapshot(MASTERS[variant]), `${variant} geometry drift`);
    assert.match(once, new RegExp(`viewBox="${motion.LOGO_MOTION_VIEWBOXES[variant]}"`));
    assert.doesNotMatch(once, /<metadata|c2pa/i, 'inline component strips embedded provenance metadata');
  }
  const allIds = outputs.flatMap(([, svg]) => idsOf(svg));
  assert.equal(new Set(allIds).size, allIds.length, 'light/dark/mark instances never share ids');
  const prefixes = outputs.map(([, , prefix]) => prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
  assert.notEqual(motion.makeLogoMotionPrefix('brand', 1), motion.makeLogoMotionPrefix('brand', 2));

  // The wordmark (hall + the letter-a eye inside it) is never given motion classes.
  for (const variant of ['light', 'dark']) {
    const [,, prefix] = outputs.find(([name]) => name === variant);
    const svg = outputs.find(([name]) => name === variant)[1];
    assert.ok(startTagForId(svg, `${prefix}-hall`).includes('shall-lm-wordmark'));
    for (const stillId of ['letter-h', 'letter-a', 'a-stem', 'a-eye', 'a-pupil', 'letter-l1', 'letter-l2']) {
      const tag = startTagForId(svg, `${prefix}-${stillId}`);
      assert.ok(tag.length > 0, `${stillId} exists`);
      assert.doesNotMatch(tag, /class="[^"]*shall-lm-(?:mascot|eyes|pupil)/, `${stillId} must stay still`);
    }
    const aEye = startTagForId(svg, `${prefix}-a-eye`);
    assert.doesNotMatch(aEye, /class=/);
  }
  // Only the mascot/eyes/pupils receive motion classes.
  const lightOut = outputs.find(([name]) => name === 'light')[1];
  assert.equal((lightOut.match(/class="[^"]*shall-lm-mascot/g) || []).length, 1);
  assert.equal((lightOut.match(/class="[^"]*shall-lm-eyes/g) || []).length, 1);
  assert.equal((lightOut.match(/class="[^"]*shall-lm-pupil/g) || []).length, 2);
  assert.equal((lightOut.match(/class="[^"]*shall-lm-wordmark/g) || []).length, 1);

  // Decorative mode keeps geometry; label override is escaped.
  const decorative = motion.renderLogoMotionSvg(MASTERS.light, { idPrefix: 'shall-lm-decor-1', variant: 'light', decorative: true });
  assert.match(decorative.split('>')[0], /aria-hidden="true"/);
  assert.doesNotMatch(decorative.split('>')[0], /\srole="img"/);
  assert.doesNotMatch(decorative.split('>')[0], /\saria-label=/);
  assert.equal(motion.logoGeometrySnapshot(decorative), motion.logoGeometrySnapshot(MASTERS.light));
  const labelled = motion.renderLogoMotionSvg(MASTERS.light, { idPrefix: 'shall-lm-label-1', variant: 'light', label: 'Shall <53B> & "friends"' });
  assert.match(labelled.split('>')[0], /aria-label="Shall &lt;53B&gt; &amp; &quot;friends&quot;"/);
  assert.doesNotMatch(labelled.split('>')[0], /<53B>/);
});

test('renderLogoMotionSvg rewrites url/href/xlink:href/aria references for every instance', () => {
  const fixture = withReferences(MASTERS.light);
  assert.match(fixture, /url\(#ref-eye-window\)/);
  assert.match(fixture, /aria-labelledby="ref-title ref-eye-window"/);
  assert.match(fixture, /xlink:href="#ref-tint"/);

  const a = motion.renderLogoMotionSvg(fixture, { idPrefix: 'shall-lm-ref-a', variant: 'light' });
  const b = motion.renderLogoMotionSvg(fixture, { idPrefix: 'shall-lm-ref-b', variant: 'light' });
  const idsA = new Set(idsOf(a));
  const idsB = new Set(idsOf(b));
  for (const id of idsA) assert.ok(!idsB.has(id), `instance ids overlap: ${id}`);
  for (const [svg, prefix, ids] of [[a, 'shall-lm-ref-a', idsA], [b, 'shall-lm-ref-b', idsB]]) {
    const refs = referencesOf(svg);
    assert.ok(refs.length >= 8, 'fixture references were rewritten, not dropped');
    for (const ref of refs) {
      assert.ok(ref.id.startsWith(prefix + '-'), `reference not prefixed: ${ref.kind} #${ref.id}`);
      assert.ok(ids.has(ref.id), `dangling reference ${ref.kind} #${ref.id}`);
    }
    for (const raw of ['#ref-title', '#ref-eye-window', '#ref-tint', '#ref-use']) {
      const bare = raw.slice(1);
      assert.ok(!ids.has(bare), `bare master id survived: ${bare}`);
      assert.doesNotMatch(svg, new RegExp(`["'(]${raw}(?=[)"'\\s])`));
    }
    assert.ok(svg.includes(`url(#${prefix}-ref-eye-window)`));
    assert.ok(svg.includes(`url(#${prefix}-ref-tint)`));
    assert.ok(svg.includes(`aria-labelledby="${prefix}-ref-title ${prefix}-ref-eye-window"`));
    assert.ok(svg.includes(`aria-describedby="${prefix}-ref-use"`));
    assert.ok(svg.includes(`href="#${prefix}-ref-eye-window"`));
    assert.ok(svg.includes(`xlink:href="#${prefix}-ref-tint"`));
  }
});

test('renderLogoMotionSvg rejects missing/unsafe/malformed masters, bad prefixes and dangling references', () => {
  const base = { idPrefix: 'shall-lm-bad-1', variant: 'light' };
  assert.throws(() => motion.renderLogoMotionSvg(MASTERS.light, { variant: 'light' }), motion.LogoMotionError);
  for (const bad of ['', 'ab', '1abc', 'Upper-Case', 'has space', 'dot.prefix', 'x"><script>', 'a'.repeat(65)]) {
    assert.throws(() => motion.renderLogoMotionSvg(MASTERS.light, { ...base, idPrefix: bad }), /Invalid logo motion id prefix/, JSON.stringify(bad));
  }
  assert.throws(() => motion.renderLogoMotionSvg(MASTERS.light, { ...base, variant: 'nope' }), /Unsupported logo variant/);
  assert.throws(() => motion.renderLogoMotionSvg(MASTERS.mark, base), /viewBox/);
  assert.equal(motion.makeLogoMotionPrefix('Sidebar Brand!', 3), 'shall-lm-sidebar-brand-3');
  assert.equal(motion.makeLogoMotionPrefix('2col', 0), 'shall-lm-logo-2col-0');

  const unresolvedFixture = withReferences(MASTERS.light).replace('url(#ref-eye-window)', 'url(#no-such-id)');
  assert.throws(() => motion.renderLogoMotionSvg(unresolvedFixture, base), /Unresolved SVG reference #no-such-id/);

  const duplicate = MASTERS.light.replace('<title>', '<circle id="eyes" cx="0" cy="0" r="1"/><title>');
  assert.throws(() => motion.renderLogoMotionSvg(duplicate, base), /Duplicate logo master id: eyes/);
  const missing = MASTERS.light.replace('id="eyes"', 'data-role="eyes"');
  assert.throws(() => motion.renderLogoMotionSvg(missing, base), /missing required id: eyes/);
  const missingHall = MASTERS.light.replace('id="hall"', 'data-role="hall"');
  assert.throws(() => motion.renderLogoMotionSvg(missingHall, base), /missing required id: hall/);
  assert.throws(() => motion.renderLogoMotionSvg(MASTERS.light.replace('<title>', '<script>alert(1)</script><title>'), base), /Unsafe or animated SVG elements/);
  assert.throws(() => motion.renderLogoMotionSvg(MASTERS.light.replace('<svg ', '<svg onload="alert(1)" '), base), /Event handler attributes/);
  assert.throws(() => motion.renderLogoMotionSvg(`${MASTERS.light}`.replace('<title>', '<!DOCTYPE svg><title>'), base), /Doctype\/entity/);
  assert.throws(() => motion.renderLogoMotionSvg(withReferences(MASTERS.light).replace('href="#ref-eye-window"', 'href="https://example.invalid/x.svg"'), base), /Only local #id href/);
  assert.throws(() => motion.renderLogoMotionSvg(withReferences(MASTERS.light).replace('url(#ref-eye-window)', 'url(https://example.invalid/x.svg#a)'), base), /Only local url/);
  assert.throws(() => motion.renderLogoMotionSvg('', base), /non-empty string/);
});

// ---------------------------------------------------------------------------
// CSS contract
// ---------------------------------------------------------------------------

test('logoMotionCss is deterministic, local-only and encodes the motion contract', () => {
  const css = motion.logoMotionCss();
  assert.equal(css, motion.logoMotionCss());
  assert.doesNotMatch(css, /@import|https?:|url\(|@font-face/i, 'no CDN/external references in generated CSS');
  assert.ok(css.length > 500);

  const t = motion.LOGO_MOTION_TIMING;
  assert.ok(t.breathDurationSeconds >= 5 && t.breathDurationSeconds <= 7);
  assert.ok(t.blinkMinDelayMs === 4000 && t.blinkMaxDelayMs === 9000);
  assert.ok(t.blinkMinDurationMs === 120 && t.blinkMaxDurationMs === 180);
  assert.ok(t.blinkFallbackDurationMs >= t.blinkMinDurationMs && t.blinkFallbackDurationMs <= t.blinkMaxDurationMs);

  // Breathing: continuous 5–7s loop, 1–2 rendered px lift at the 30px brand logo height.
  assert.match(css, /@keyframes shall-lm-breathe \{ 0%, 100% \{ transform: scale\(1, 1\); \} 50% \{ transform: scale\(1\.016, 1\.055\); \} \}/);
  assert.match(css, /\.shall-lm-mascot \{[^}]*animation: shall-lm-breathe 6\.2s ease-in-out infinite;/);
  assert.match(css, /@keyframes shall-lm-breathe/);
  const masterPillBottom = attrsOfTag(startTagForId(MASTERS.light, 'pill-bottom'));
  const masterPillTop = attrsOfTag(startTagForId(MASTERS.light, 'pill-top'));
  const mascotHeight = Number(masterPillBottom.y) + Number(masterPillBottom.height) - Number(masterPillTop.y);
  const viewBoxHeight = Number(motion.LOGO_MOTION_VIEWBOXES.light.split(' ')[3]);
  const liftAt30px = (t.breathScaleY - 1) * mascotHeight * (30 / viewBoxHeight);
  assert.ok(liftAt30px >= 1 && liftAt30px <= 2, `breathing lift ${liftAt30px}px should be 1–2px at 30px logo`);

  // Blink: eyes group scales down (and back) in 120–180ms, driven by the scheduler's custom property.
  assert.match(css, /@keyframes shall-lm-blink \{ 0%, 100% \{ transform: scaleY\(1\); \} 45%, 55% \{ transform: scaleY\(0\.08\); \} \}/);
  assert.match(css, /\.shall-logo-motion\[data-lm-blink="true"\] \.shall-lm-eyes \{ animation: shall-lm-blink var\(--shall-lm-blink-duration, 145ms\) ease-in-out 1 both; \}/);
  assert.match(css, /\.shall-logo-motion \.shall-lm-eyes \{ transform-box: fill-box; transform-origin: 50% 50%; \}/);

  // Pupil glances: every direction targets both pupils with identical translate values.
  for (const [direction, [x, y]] of Object.entries(motion.LOGO_MOTION_GLANCE)) {
    if (direction === 'center') continue;
    assert.ok(css.includes(`.shall-logo-motion[data-lm-glance="${direction}"] .shall-lm-pupil { transform: translate(${x}px, ${y}px); }`), direction);
  }
  assert.ok(!css.includes('data-lm-glance="center"'), 'center is the resting state (no attribute)');
  assert.match(css, /\.shall-logo-motion \.shall-lm-pupil \{ transition: transform 520ms/);

  // Wordmark is never addressed by animated CSS.
  assert.doesNotMatch(css, /shall-lm-wordmark/);
  assert.doesNotMatch(css, /a-eye|a-pupil|letter-/);
  assert.match(css, /\.shall-logo-motion \{ display: block; width: auto; height: var\(--shall-logo-height, 30px\); max-width: 100%; overflow: visible; \}/);

  // Optional light/dark variant visibility mirrors the existing theme buckets; mark is untouched.
  const variantCss = motion.logoMotionVariantCss();
  assert.equal(variantCss, motion.logoMotionVariantCss());
  assert.doesNotMatch(variantCss, /https?:|url\(|@import/i);
  for (const theme of [...motion.LOGO_MOTION_LIGHT_THEMES, ...motion.LOGO_MOTION_DARK_THEMES]) {
    assert.ok(variantCss.includes(`html[data-theme="${theme}"]`), theme);
  }
  assert.match(variantCss, /\.shall-logo-motion\[data-logo-motion-variant="light"\],\n\.shall-logo-motion\[data-logo-motion-variant="dark"\] \{ display: none; \}/);
  assert.doesNotMatch(variantCss, /variant="mark"/);
  assert.deepEqual([...motion.LOGO_MOTION_LIGHT_THEMES], ['light', 'sand']);
  assert.deepEqual([...motion.LOGO_MOTION_DARK_THEMES], ['dark', 'midnight', 'high-contrast', 'navy', 'forest']);

  // Pause / off / reduced-motion selectors.
  assert.match(css, /\.shall-logo-motion\[data-lm-paused="true"\] \.shall-lm-mascot,\n\.shall-logo-motion\[data-lm-paused="true"\] \.shall-lm-eyes \{ animation-play-state: paused; \}/);
  assert.match(css, /\.shall-logo-motion\[data-lm-paused="true"\] \.shall-lm-pupil \{ transition: none; \}/);
  assert.match(css, /html\[data-logo-motion="off"\] \.shall-logo-motion \.shall-lm-mascot,\nhtml\[data-logo-motion="off"\] \.shall-logo-motion \.shall-lm-eyes \{ animation: none; \}/);
  const reduceStart = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(reduceStart > 0);
  const reduceBlock = css.slice(reduceStart);
  assert.match(reduceBlock, /html:not\(\[data-logo-motion="on"\]\) \.shall-logo-motion \.shall-lm-mascot,\n  html:not\(\[data-logo-motion="on"\]\) \.shall-logo-motion \.shall-lm-eyes \{ animation: none; \}/);
  assert.match(reduceBlock, /html:not\(\[data-logo-motion="on"\]\) \.shall-logo-motion \.shall-lm-pupil \{ transition: none; transform: none; \}/);

  // Pupil containment: every glance keeps both pupils (with radius) inside their eye circles.
  for (const side of ['left', 'right']) {
    const eye = attrsOfTag(startTagForId(MASTERS.light, `eye-${side}`));
    const pupil = attrsOfTag(startTagForId(MASTERS.light, `pupil-${side}`));
    for (const [direction, [dx, dy]] of Object.entries(motion.LOGO_MOTION_GLANCE)) {
      const distance = Math.hypot(Number(pupil.cx) + dx - Number(eye.cx), Number(pupil.cy) + dy - Number(eye.cy));
      assert.ok(distance + Number(pupil.r) <= Number(eye.r) + 1e-9, `${side} pupil leaves eye on ${direction}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Reduced motion policy + first paint script
// ---------------------------------------------------------------------------

test('reduced-motion policy: System follows OS, On is explicit opt-in, Off never animates', () => {
  assert.equal(motion.isLogoMotionEnabled('system', true), false);
  assert.equal(motion.isLogoMotionEnabled('system', false), true);
  assert.equal(motion.isLogoMotionEnabled('on', true), true);
  assert.equal(motion.isLogoMotionEnabled('on', false), true);
  assert.equal(motion.isLogoMotionEnabled('off', false), false);
  assert.equal(motion.isLogoMotionEnabled('off', true), false);
  assert.equal(motion.isLogoMotionEnabled('not-a-value', true), false, 'unknown prefers system semantics');
  assert.equal(motion.isLogoMotionEnabled(undefined, false), true);
  assert.equal(motion.normalizeLogoMotionPreference('bogus'), 'system');
  assert.equal(motion.normalizeLogoMotionPreference('on'), 'on');
  assert.equal(motion.normalizeLogoMotionPreference('off'), 'off');
  assert.equal(motion.resolveLogoMotionEffectivePreference('system', true), 'off');
  assert.equal(motion.resolveLogoMotionEffectivePreference('system', false), 'on');
  assert.deepEqual([...motion.LOGO_MOTION_PREFERENCES], ['system', 'on', 'off']);
  assert.equal(motion.LOGO_MOTION_DEFAULT_PREFERENCE, 'system');

  const head = motion.logoMotionHeadScript();
  assert.equal(head, motion.logoMotionHeadScript());
  assert.ok(head.includes(SETTING_KEY));
  assert.doesNotMatch(head, /<\/script/i);
  assert.ok(head.includes('document.documentElement.setAttribute("data-logo-motion"'));

  function runHead(storedValue, { throwStorage = false } = {}) {
    const attrs = {};
    const sandbox = {
      document: { documentElement: { setAttribute(name, value) { attrs[name] = value; } } },
    };
    if (throwStorage) {
      Object.defineProperty(sandbox, 'localStorage', { get() { throw new Error('storage blocked'); } });
    } else {
      sandbox.localStorage = { getItem: () => storedValue ?? null };
    }
    vm.runInNewContext(head, sandbox);
    return attrs['data-logo-motion'];
  }
  assert.equal(runHead('on'), 'on');
  assert.equal(runHead('off'), 'off');
  assert.equal(runHead('system'), 'system');
  assert.equal(runHead(null), 'system');
  assert.equal(runHead('weird'), 'system');
  assert.equal(runHead(null, { throwStorage: true }), 'system');
});

// ---------------------------------------------------------------------------
// Client runtime: fake DOM + fake clock
// ---------------------------------------------------------------------------

test('client runtime: one deterministic loop per root, blink 4–9s/120–180ms, occasional synchronized small glances', () => {
  const env = createFakeEnv();
  const root = env.addRoot('shall-lm-runtime-a');
  const runtime = motion.installLogoMotion(env.window);

  assert.equal(runtime.version, motion.SHALL_LOGO_MOTION_VERSION);
  assert.equal(runtime.settingKey, SETTING_KEY);
  assert.equal(env.window.__shallLogoMotionRuntime__, runtime);
  assert.equal(env.documentElement.getAttribute('data-logo-motion'), 'system');
  assert.equal(runtime.controllerCount(), 1);
  assert.equal(runtime.activeCount(), 1);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(root.getAttribute('data-lm-blink'), null);
  assert.equal(root.getAttribute('data-lm-glance'), null);
  assert.equal(env.clock.pending(), 1, 'exactly one pending timeout per active root');

  env.clock.advance(120000);
  assert.equal(env.clock.pending(), 1);

  const { starts: blinkStarts, durations: blinkDurations } = blinkEventsFrom(root.log);
  assert.ok(blinkStarts.length >= 10, `expected several blinks, saw ${blinkStarts.length}`);
  assert.ok(blinkStarts[0] >= 4000 && blinkStarts[0] <= 9000, 'first blink delay in 4–9s');
  for (let i = 1; i < blinkStarts.length; i += 1) {
    const gap = blinkStarts[i] - blinkStarts[i - 1];
    assert.ok(gap >= 4000 && gap <= 9000, `blink interval ${gap} outside 4000–9000`);
  }
  for (const duration of blinkDurations) assert.ok(duration >= 120 && duration <= 180, `blink duration ${duration} outside 120–180`);
  assert.ok(new Set(blinkStarts.slice(1).map((t, i) => t - blinkStarts[i])).size >= 2, 'blink interval must vary naturally');
  assert.ok(new Set(blinkDurations).size >= 2, 'blink duration must vary 120–180ms');
  // The CSS custom property that drives the blink animation carries the same randomized duration.
  const styleDurations = [...root.style._props.entries()].filter(([name]) => name === '--shall-lm-blink-duration');
  assert.equal(styleDurations.length, 1);
  assert.match(styleDurations[0][1], /^\d+ms$/);
  const lastBlinkDuration = Number(styleDurations[0][1].replace('ms', ''));
  assert.ok(lastBlinkDuration >= 120 && lastBlinkDuration <= 180);

  const { starts: glanceStarts, directions, dwells } = glanceEventsFrom(root.log);
  assert.ok(glanceStarts.length >= 8, `expected several glances, saw ${glanceStarts.length}`);
  assert.ok(glanceStarts[0] >= 5200 && glanceStarts[0] <= 11000, 'first glance delay in 5.2–11s');
  for (let i = 1; i < glanceStarts.length; i += 1) {
    const gap = glanceStarts[i] - glanceStarts[i - 1];
    assert.ok(gap >= 5200 && gap <= 11000, `glance interval ${gap} outside 5200–11000`);
  }
  const allowedDirections = new Set(motion.LOGO_MOTION_GLANCE_DIRECTIONS);
  for (const direction of directions) assert.ok(allowedDirections.has(direction), `unexpected glance ${direction}`);
  for (const dwell of dwells) assert.ok(dwell >= 900 && dwell <= 1600, `glance dwell ${dwell} outside 900–1600`);
  assert.ok(new Set(directions).size >= 2, 'glance directions vary');

  // Same seed → same deterministic event stream; different seed → different stream.
  const envB = createFakeEnv();
  const rootB = envB.addRoot('shall-lm-runtime-a');
  const runtimeB = motion.installLogoMotion(envB.window);
  envB.clock.advance(120000);
  assert.deepEqual(blinkEventsFrom(rootB.log).starts, blinkStarts);
  assert.deepEqual(blinkEventsFrom(rootB.log).durations, blinkDurations);
  assert.deepEqual(glanceEventsFrom(rootB.log).directions, directions);
  runtimeB.destroy();

  const envC = createFakeEnv();
  envC.addRoot('shall-lm-runtime-c');
  motion.installLogoMotion(envC.window);
  envC.clock.advance(120000);
  assert.notDeepEqual(glanceEventsFrom(envC.window.document.querySelectorAll('[data-shall-logo-motion]')[0].log).directions, directions);
  runtime.destroy();
});

test('client runtime: idempotent install, navigation/theme/login re-renders keep exactly one loop per root', () => {
  const env = createFakeEnv();
  const rootA = env.addRoot('shall-lm-nav-a');
  const runtime = motion.installLogoMotion(env.window);
  const listenerSnapshot = () => ({
    docVisibility: env.document.listenerCount('visibilitychange'),
    docClick: env.document.listenerCount('click'),
    winStorage: env.window.listenerCount('storage'),
    mql: env.mqlListeners.size,
    observers: env.mutationObservers.length,
  });
  const initialListeners = listenerSnapshot();
  assert.deepEqual(initialListeners, { docVisibility: 1, docClick: 1, winStorage: 1, mql: 1, observers: 1 });
  assert.equal(env.clock.pending(), 1);

  // Re-install and repeated refreshes never duplicate controllers/listeners/timers.
  assert.equal(motion.installLogoMotion(env.window), runtime);
  motion.installLogoMotion(env.window);
  runtime.refresh();
  runtime.refresh();
  assert.deepEqual(listenerSnapshot(), initialListeners);
  assert.equal(runtime.controllerCount(), 1);
  assert.equal(env.clock.pending(), 1);

  // Navigation/theme/login re-render replaces the root node entirely.
  env.retireRoot(rootA);
  const rootB = env.addRoot('shall-lm-nav-b');
  env.triggerMutations();
  assert.equal(runtime.controllerCount(), 1);
  assert.equal(runtime.activeCount(), 1);
  assert.equal(env.clock.pending(), 1);
  assert.equal(rootA.getAttribute('data-lm-paused'), null, 'unmounted root is cleaned up');
  assert.equal(rootA.getAttribute('data-lm-blink'), null);
  assert.equal(rootA.getAttribute('data-lm-glance'), null);
  const retiredLogLength = rootA.log.length;
  env.clock.advance(30000);
  assert.equal(rootA.log.length, retiredLogLength, 'no timer keeps mutating an unmounted root');
  assert.equal(env.clock.pending(), 1, 'still exactly one timer after re-render');
  assert.equal(rootB.getAttribute('data-lm-paused'), 'false');
  assert.ok(blinkEventsFrom(rootB.log).starts.length >= 1, 'new root is scheduled');

  // Another re-render (login/theme): old root must be torn down, no duplicate loop.
  env.retireRoot(rootB);
  const rootC = env.addRoot('shall-lm-nav-c');
  env.triggerMutations();
  assert.equal(runtime.controllerCount(), 1);
  assert.equal(env.clock.pending(), 1);
  const frozenBLog = rootB.log.length;
  env.clock.advance(30000);
  assert.equal(rootB.log.length, frozenBLog);
  assert.equal(env.clock.pending(), 1);
  assert.equal(runtime.controllerCount(), 1);
  assert.deepEqual(listenerSnapshot(), initialListeners);

  // Two visible logo slots get two independent controllers (one timeout each).
  const second = env.addRoot('shall-lm-nav-c2');
  env.triggerMutations();
  assert.equal(runtime.controllerCount(), 2);
  assert.equal(runtime.activeCount(), 2);
  assert.equal(env.clock.pending(), 2);
  env.retireRoot(second);
  env.triggerMutations();
  assert.equal(runtime.controllerCount(), 1);
  assert.equal(env.clock.pending(), 1);

  // Destroy stops everything and removes every listener/observer; re-install is possible after it.
  runtime.destroy();
  assert.equal(runtime.controllerCount(), 0);
  assert.equal(env.clock.pending(), 0);
  assert.equal(rootC.getAttribute('data-lm-paused'), null);
  assert.equal(rootC.getAttribute('data-lm-blink'), null);
  assert.equal(rootC.getAttribute('data-lm-glance'), null);
  assert.deepEqual(listenerSnapshot(), { docVisibility: 0, docClick: 0, winStorage: 0, mql: 0, observers: 1 });
  assert.equal(env.mutationObservers[0].disconnected, true);
  assert.equal(env.window.__shallLogoMotionRuntime__, undefined);
  runtime.destroy(); // idempotent

  const reinstalled = motion.installLogoMotion(env.window);
  assert.ok(reinstalled && reinstalled !== runtime);
  assert.equal(reinstalled.controllerCount(), 1);
  assert.equal(env.clock.pending(), 1);
  reinstalled.destroy();
  assert.equal(env.clock.pending(), 0);
});

test('client runtime: visibility, reduced motion, On/Off preference, offscreen and click delegation pause/resume safely', () => {
  const env = createFakeEnv();
  const root = env.addRoot('shall-lm-policy-a');
  const buttons = { system: env.addButton('system'), on: env.addButton('on'), off: env.addButton('off') };
  const runtime = motion.installLogoMotion(env.window);

  // Initial state: default System + no OS reduced-motion preference → gentle motion is on.
  assert.equal(runtime.isEnabled(), true);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(env.clock.pending(), 1);
  assert.equal(buttons.system.getAttribute('aria-pressed'), 'true');
  assert.equal(buttons.off.getAttribute('aria-pressed'), 'false');

  // Document hidden: timers stop, breathing animation is paused via attribute, no attrs mutate.
  env.setHidden(true);
  assert.equal(root.getAttribute('data-lm-paused'), 'true');
  assert.equal(env.clock.pending(), 0);
  assert.equal(root.getAttribute('data-lm-blink'), null);
  const hiddenLog = root.log.length;
  env.clock.advance(30000);
  assert.equal(root.log.length, hiddenLog);
  assert.equal(env.clock.pending(), 0);
  env.setHidden(false);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(env.clock.pending(), 1);
  const resumedAt = env.clock.now();
  env.clock.advance(9000);
  const afterResumeBlink = blinkEventsFrom(root.log).starts.filter((t) => t >= resumedAt);
  assert.equal(afterResumeBlink.length, 1, 'first blink after resume is scheduled 4–9s later');
  assert.ok(afterResumeBlink[0] - resumedAt >= 4000 && afterResumeBlink[0] - resumedAt <= 9000);

  // OS reduced-motion with System preference → paused; clearing it → resumes.
  env.setReduced(true);
  assert.equal(runtime.isEnabled(), false);
  assert.equal(root.getAttribute('data-lm-paused'), 'true');
  assert.equal(env.clock.pending(), 0);
  const reducedLog = root.log.length;
  env.clock.advance(20000);
  assert.equal(root.log.length, reducedLog);
  env.setReduced(false);
  assert.equal(runtime.isEnabled(), true);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(env.clock.pending(), 1);

  // Explicit On overrides OS reduced motion; explicit Off stays off regardless.
  runtime.setPreference('on');
  assert.equal(env.documentElement.getAttribute('data-logo-motion'), 'on');
  assert.equal(env.storageMap.get(SETTING_KEY), 'on');
  assert.equal(buttons.on.getAttribute('aria-pressed'), 'true');
  assert.equal(buttons.system.getAttribute('aria-pressed'), 'false');
  env.setReduced(true);
  assert.equal(runtime.isEnabled(), true);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(env.clock.pending(), 1);
  runtime.setPreference('off');
  assert.equal(env.documentElement.getAttribute('data-logo-motion'), 'off');
  assert.equal(env.storageMap.get(SETTING_KEY), 'off');
  assert.equal(buttons.off.getAttribute('aria-pressed'), 'true');
  assert.equal(root.getAttribute('data-lm-paused'), 'true');
  assert.equal(env.clock.pending(), 0);
  env.setReduced(false);
  assert.equal(root.getAttribute('data-lm-paused'), 'true');
  runtime.setPreference('system');
  assert.equal(runtime.isEnabled(), true);
  assert.equal(root.getAttribute('data-logo-motion'), null);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(env.clock.pending(), 1);

  // Hidden/offscreen logo roots pause independently (display:none in collapsed sidebar).
  env.fireIntersection(false);
  assert.equal(root.getAttribute('data-lm-paused'), 'true');
  assert.equal(env.clock.pending(), 0);
  env.fireIntersection(true);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(env.clock.pending(), 1);

  // data-logo-motion-set click delegation persists + applies the preference.
  env.click(buttons.off);
  assert.equal(env.storageMap.get(SETTING_KEY), 'off');
  assert.equal(env.documentElement.getAttribute('data-logo-motion'), 'off');
  assert.equal(root.getAttribute('data-lm-paused'), 'true');
  assert.equal(env.clock.pending(), 0);
  assert.equal(buttons.off.getAttribute('aria-pressed'), 'true');
  env.click(buttons.on);
  assert.equal(env.storageMap.get(SETTING_KEY), 'on');
  assert.equal(env.documentElement.getAttribute('data-logo-motion'), 'on');
  assert.equal(root.getAttribute('data-lm-paused'), 'false');
  assert.equal(env.clock.pending(), 1);

  // Cross-tab storage event mirrors the preference.
  env.window.dispatch('storage', { key: SETTING_KEY, newValue: 'off' });
  assert.equal(env.documentElement.getAttribute('data-logo-motion'), 'off');
  assert.equal(root.getAttribute('data-lm-paused'), 'true');
  env.window.dispatch('storage', { key: 'some.other.key', newValue: 'on' });
  assert.equal(env.documentElement.getAttribute('data-logo-motion'), 'off');
  runtime.destroy();
  assert.equal(env.clock.pending(), 0);
});

test('client runtime: first paint with OS reduce and stored Off never schedules any timer until allowed', () => {
  for (const scenario of [{ reduced: true, stored: null }, { reduced: false, stored: 'off' }, { reduced: true, stored: 'off' }]) {
    const env = createFakeEnv(scenario);
    const root = env.addRoot('shall-lm-paint-a');
    const runtime = motion.installLogoMotion(env.window);
    assert.equal(root.getAttribute('data-lm-paused'), 'true', JSON.stringify(scenario));
    assert.equal(env.clock.pending(), 0, JSON.stringify(scenario));
    assert.equal(runtime.activeCount(), 0);
    env.clock.advance(30000);
    assert.equal(blinkEventsFrom(root.log).starts.length, 0);
    assert.equal(root.getAttribute('data-lm-blink'), null);
    runtime.destroy();
  }
});

test('logoMotionClientScript is a deterministic, self-contained browser IIFE that installs the runtime', () => {
  const script = motion.logoMotionClientScript();
  assert.equal(script, motion.logoMotionClientScript());
  assert.doesNotMatch(script, /\bimport\s|\bexport\s|\brequire\s*\(|\bfetch\s*\(|https?:\/\//);
  assert.ok(script.includes('__shallLogoMotionRuntime__'));
  assert.ok(script.includes('prefers-reduced-motion: reduce'));

  const env = createFakeEnv();
  const root = env.addRoot('shall-lm-vm-a');
  vm.runInNewContext(script, { window: env.window });
  const runtime = env.window.__shallLogoMotionRuntime__;
  assert.ok(runtime, 'script installed the singleton runtime on the provided window');
  assert.equal(runtime.version, motion.SHALL_LOGO_MOTION_VERSION);
  assert.equal(runtime.controllerCount(), 1);
  assert.equal(env.clock.pending(), 1);
  assert.equal(root.getAttribute('data-lm-paused'), 'false');

  // Running the IIFE again (login/navigation/reload of the script) reuses the same runtime.
  vm.runInNewContext(script, { window: env.window });
  assert.equal(env.window.__shallLogoMotionRuntime__, runtime);
  assert.equal(runtime.controllerCount(), 1);
  assert.equal(env.clock.pending(), 1);
  env.clock.advance(20000);
  assert.ok(blinkEventsFrom(root.log).starts.length >= 1);
  runtime.destroy();
  assert.equal(env.clock.pending(), 0);
});

// ---------------------------------------------------------------------------
// Theme / language quick controls
// ---------------------------------------------------------------------------

test('theme quick control: System → Light → Dark cycle with accessible labels in English and Arabic', () => {
  assert.deepEqual([...motion.QUICK_THEME_VALUES], ['system', 'light', 'dark']);
  assert.equal(motion.cycleThemePreference('system'), 'light');
  assert.equal(motion.cycleThemePreference('light'), 'dark');
  assert.equal(motion.cycleThemePreference('dark'), 'system');
  assert.equal(motion.cycleThemePreference('midnight'), 'system');

  const system = motion.themeQuickControlState({ preference: 'system', prefersDark: false });
  assert.equal(system.storageKey, 'shall.v3.theme');
  assert.equal(system.label, 'System');
  assert.equal(system.resolvedTheme, 'light');
  assert.equal(system.next, 'light');
  assert.equal(system.ariaLabel, 'Theme: System. Activate to switch to Light.');
  assert.deepEqual(system.button.dataset, { themeSet: 'light' });
  assert.deepEqual(system.options.map((o) => o.value), ['system', 'light', 'dark']);
  for (const option of system.options) {
    assert.ok(option.label.length > 0);
    assert.ok(option.accessibleLabel.includes('Theme:'));
  }
  assert.equal(system.options.find((o) => o.value === 'light').accessibleLabel, 'Theme: Light');
  assert.equal(system.options.find((o) => o.value === 'dark').accessibleLabel, 'Theme: Dark');
  assert.match(system.options.find((o) => o.value === 'system').accessibleLabel, /Theme: System/);
  assert.equal(system.options.find((o) => o.value === 'system').selected, true);

  const darkSystem = motion.themeQuickControlState({ preference: 'system', prefersDark: true });
  assert.equal(darkSystem.resolvedTheme, 'dark');
  assert.equal(darkSystem.next, 'light');

  const light = motion.themeQuickControlState({ preference: 'light' });
  assert.equal(light.label, 'Light');
  assert.equal(light.next, 'dark');
  assert.equal(light.resolvedTheme, 'light');
  assert.match(light.ariaLabel, /Theme: Light.*Dark/);

  const dark = motion.themeQuickControlState({ preference: 'dark' });
  assert.equal(dark.label, 'Dark');
  assert.equal(dark.next, 'system');
  assert.match(dark.ariaLabel, /Theme: Dark.*System/);

  // Existing extended themes are never mislabelled and return to System first.
  const midnight = motion.themeQuickControlState({ preference: 'midnight' });
  assert.equal(midnight.label, 'Midnight');
  assert.equal(midnight.next, 'system');
  assert.equal(motion.themeQuickControlState({ preference: 'high-contrast' }).label, 'High contrast');
  assert.equal(motion.themeQuickControlState({ preference: 'bogus' }).preference, 'system');

  const arabic = motion.themeQuickControlState({ preference: 'system', locale: 'ar' });
  assert.equal(arabic.label, 'تلقائي');
  assert.equal(arabic.next, 'light');
  assert.match(arabic.ariaLabel, /المظهر: تلقائي/);
  assert.ok(arabic.options.every((option) => option.accessibleLabel.includes('المظهر:')));
  assert.equal(motion.themeQuickControlState({ preference: 'dark', locale: 'ar' }).label, 'داكن');
  assert.equal(motion.themeQuickControlState({ preference: 'light', locale: 'ar' }).label, 'فاتح');
});

test('language quick control: System/en/ar + existing languages, RTL direction and accessible labels', () => {
  assert.deepEqual([...motion.SUPPORTED_LANGUAGE_CODES], ['en', 'ar']);
  assert.deepEqual(motion.SUPPORTED_LANGUAGES.map((language) => language.dir), ['ltr', 'rtl']);

  const english = motion.languageQuickControlState({ preference: 'en' });
  assert.equal(english.storageKey, 'shall.v3.locale');
  assert.equal(english.language, 'en');
  assert.equal(english.dir, 'ltr');
  assert.equal(english.next, 'ar');
  assert.equal(english.label, 'English');
  assert.deepEqual(english.button.dataset, { localeSet: 'ar' });
  assert.equal(english.button.lang, 'en');
  assert.match(english.ariaLabel, /Language: English.*العربية/);
  assert.deepEqual(english.options.map((o) => o.value), ['system', 'en', 'ar']);
  assert.equal(english.options[0].accessibleLabel, 'Language: System (matches your device language)');
  assert.equal(english.options.find((o) => o.value === 'en').accessibleLabel, 'Language: English');
  assert.match(english.options.find((o) => o.value === 'ar').accessibleLabel, /Language: العربية/);

  const arabic = motion.languageQuickControlState({ preference: 'ar', locale: 'ar' });
  assert.equal(arabic.language, 'ar');
  assert.equal(arabic.dir, 'rtl');
  assert.equal(arabic.next, 'en');
  assert.match(arabic.ariaLabel, /اللغة: العربية.*English/);

  const systemAr = motion.languageQuickControlState({ preference: 'system', navigatorLanguages: ['ar-AE', 'en-US'] });
  assert.equal(systemAr.preference, 'system');
  assert.equal(systemAr.language, 'ar');
  assert.equal(systemAr.dir, 'rtl');
  assert.equal(systemAr.next, 'en');
  assert.match(systemAr.ariaLabel, /Language: System \(العربية\)/);
  assert.equal(motion.languageQuickControlState({ preference: 'system', navigatorLanguages: ['en-GB'] }).language, 'en');
  assert.equal(motion.languageQuickControlState({ preference: 'system', navigatorLanguages: ['fr-FR'] }).language, 'en');
  assert.equal(motion.languageQuickControlState({ preference: 'system', navigatorLanguages: [] }).language, 'en');
  assert.equal(motion.languageQuickControlState({ preference: 'system', navigatorLanguages: 'ar' }).language, 'ar');
  assert.equal(motion.languageQuickControlState({ preference: 'nope' }).preference, 'en');

  // Arabic UI locale: Arabic accessible labels, language names stay native.
  const arabicUi = motion.languageQuickControlState({ preference: 'en', locale: 'ar' });
  assert.match(arabicUi.ariaLabel, /اللغة: English/);
  assert.ok(arabicUi.options.every((option) => option.accessibleLabel.includes('اللغة:')));
  assert.match(motion.languageQuickControlState({ preference: 'en', locale: 'ar' }).button.title, /اللغة/);
  assert.match(arabicUi.button.ariaLabel, /التبديل إلى العربية/);

  // Extra existing languages can be supplied and participate in the cycle.
  const extendedLanguages = [...motion.SUPPORTED_LANGUAGES, { code: 'fr', label: 'French', nativeLabel: 'Français', dir: 'ltr' }];
  const fromAr = motion.languageQuickControlState({ preference: 'ar', languages: extendedLanguages });
  assert.equal(fromAr.next, 'fr');
  assert.deepEqual(fromAr.options.map((o) => o.value), ['system', 'en', 'ar', 'fr']);
  assert.equal(fromAr.options.find((o) => o.value === 'fr').label, 'Français');
  const wrap = motion.languageQuickControlState({ preference: 'fr', languages: extendedLanguages });
  assert.equal(wrap.next, 'en');
  assert.equal(wrap.nextWithSystem, 'system');
  const withSystem = motion.languageQuickControlState({ preference: 'system', languages: extendedLanguages, navigatorLanguages: ['fr-CA'] });
  assert.equal(withSystem.language, 'fr');
  assert.equal(withSystem.next, 'en');
  assert.equal(withSystem.nextWithSystem, 'en');
  // String language codes use the built-in metadata.
  assert.equal(motion.languageQuickControlState({ preference: 'ar', languages: ['en', 'ar'] }).next, 'en');
});

test('quickControlState convenience and Logo motion Settings labels are complete in English and Arabic', () => {
  const both = motion.quickControlState({ themePreference: 'dark', languagePreference: 'ar', locale: 'en', prefersDark: true });
  assert.equal(both.theme.preference, 'dark');
  assert.equal(both.language.preference, 'ar');
  assert.deepEqual(both.theme, motion.themeQuickControlState({ preference: 'dark', prefersDark: true, locale: 'en' }));
  assert.deepEqual(both.language, motion.languageQuickControlState({ preference: 'ar', locale: 'en' }));
  assert.deepEqual(motion.QUICK_CONTROL_STORAGE_KEYS, { theme: 'shall.v3.theme', locale: 'shall.v3.locale', logoMotion: SETTING_KEY });

  const setting = motion.logoMotionSettingState('on', 'en');
  assert.equal(setting.key, SETTING_KEY);
  assert.equal(setting.value, 'on');
  assert.equal(setting.label, 'Logo motion');
  assert.deepEqual(setting.options.map((o) => o.value), ['system', 'on', 'off']);
  assert.deepEqual(setting.options.map((o) => o.label), ['System', 'On', 'Off']);
  assert.equal(setting.options.find((o) => o.value === 'on').selected, true);
  for (const option of setting.options) assert.match(option.accessibleLabel, /^Logo motion: /);

  const arabic = motion.logoMotionSettingState('off', 'ar');
  assert.equal(arabic.value, 'off');
  assert.deepEqual(arabic.options.map((o) => o.label), ['النظام', 'تشغيل', 'إيقاف']);
  for (const option of arabic.options) assert.match(option.accessibleLabel, /^حركة الشعار: /);
  assert.equal(arabic.options.find((o) => o.value === 'off').selected, true);
  assert.equal(motion.logoMotionSettingState('garbage').value, 'system');
});
