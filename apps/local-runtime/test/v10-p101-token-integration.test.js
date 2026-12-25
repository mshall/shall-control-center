// V10 P1-01 / H05 — token-bridge integration guard (SW-406).
//
// The w394 generator (packages/shall-product/src/designTokenCss.js) converts the
// frozen DESIGN_TOKENS core into CSS custom properties. SW-406 wires that output
// into the runtime UI by embedding the generated stylesheet at the top of
// apps/local-runtime/src/v3-style.css and consuming --shall-* variables from the
// shell / status / spacing / radius / motion / typography / touch rules.
//
// This test is the drift gate for that wiring:
//   - the embedded block must equal a fresh generateDesignTokenCss().css exactly
//     (do not hand-edit it; regenerate and re-run this file);
//   - every var(--shall-*) reference in the sheet must be defined by the bridge;
//   - the wiring for palette, status (all 9 states + per-state icon + token
//     labels), spacing/radius, motion, typography, touch and logical RTL stays in
//     place (re-baselined by the w387 post-fix conformance audit);
//   - the client still passes a syntax check.
//
// Always runs (no browser, no env gate).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateDesignTokenCss,
  verifyDesignTokenCssArtifact,
  DESIGN_TOKEN_CSS_PREFIX,
} from '../../../packages/shall-product/src/designTokenCss.js';
import { DESIGN_TOKENS, STATUS_SEMANTICS, STATUS_COLORS, auditDesignSystem, focusRing } from '../../../packages/shall-product/src/designSystemTokens.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CSS_PATH = resolve(REPO_ROOT, 'apps/local-runtime/src/v3-style.css');
const CLIENT_PATH = resolve(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');

const BEGIN = '/* ===== BEGIN GENERATED design-token bridge (designTokenCss.js from DESIGN_TOKENS; SW-394/SW-406) — DO NOT EDIT BY HAND ===== */';
const END = '/* ===== END GENERATED design-token bridge (regenerate from designTokenCss.js; drift test: v10-p101-token-integration.test.js) ===== */';

const readCss = () => readFileSync(CSS_PATH, 'utf8');
const readClient = () => readFileSync(CLIENT_PATH, 'utf8');

function extractEmbeddedBridge(css) {
  const begin = css.indexOf(BEGIN);
  const end = css.indexOf(END);
  assert.ok(begin >= 0, 'v3-style.css has the generated bridge BEGIN marker');
  assert.ok(end > begin, 'v3-style.css has the generated bridge END marker after BEGIN');
  assert.equal(css.split(BEGIN).length, 2, 'exactly one generated bridge block');
  assert.equal(css.split(END).length, 2, 'exactly one generated bridge END marker');
  return css.slice(begin + BEGIN.length, end).trim();
}

function ruleFor(css, selector) {
  // First top-level rule for an exact selector (single-line declarations).
  const start = css.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, `CSS rule exists: ${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

test('SW-406 token bridge: the embedded generated CSS equals designTokenCss.js output byte-for-byte', () => {
  const css = readCss();
  const embedded = extractEmbeddedBridge(css);
  const artifact = generateDesignTokenCss();

  assert.equal(artifact.format, 'shall-design-token-css-v1');
  const verification = verifyDesignTokenCssArtifact(artifact);
  assert.deepEqual(verification.issues, [], 'the fresh generator artifact self-verifies');
  assert.equal(verification.ok, true);
  assert.equal(embedded, artifact.css.trim(), 'v3-style.css must embed the exact generator CSS — regenerate instead of hand-editing');
  assert.equal(artifact.manifest.cssSha256.length, 64);
  assert.equal(artifact.digest, artifact.manifest.digest);
  assert.equal(artifact.css.length, 9123, 'generator snapshot length (w394 deterministic contract)');

  // The bridge is a real stylesheet, not a comment, and precedes the legacy aliases.
  assert.ok(embedded.includes('\n:root {'), 'generated light block is present');
  assert.ok(embedded.includes('\n:root[data-theme="dark"] {'), 'generated dark block is present');
  assert.ok(embedded.includes('@media (prefers-reduced-motion: reduce)'), 'generated reduced-motion block is present');
  const legacyRoot = css.indexOf('\n:root {\n  color-scheme: light;');
  const begin = css.indexOf(BEGIN);
  assert.ok(begin > 0 && legacyRoot > begin, 'the generated bridge is prepended before the hand-written theme aliases');
  assert.equal(css.split('BEGIN GENERATED design-token bridge').length, 2, 'no second generated copy with different markers');

  // The previously missing borderControl role is defined from the frozen token.
  assert.ok(embedded.includes(`--shall-color-border-control: ${DESIGN_TOKENS.colors.light.borderControl};`));
  assert.ok(embedded.includes(`--shall-color-border-control: ${DESIGN_TOKENS.colors.dark.borderControl};`));
  // All generated names are namespaced; none collide with the legacy short names.
  assert.equal(DESIGN_TOKEN_CSS_PREFIX, '--shall-');
});

test('SW-406 token bridge: every generated token reference resolves and the core themes consume the bridge', () => {
  const css = readCss();
  const artifact = generateDesignTokenCss();
  const generatedNames = new Set([...artifact.css.matchAll(/(--shall-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  assert.ok(generatedNames.size >= 140, `generated variable count: ${generatedNames.size}`);

  // Every var(--shall-*) referenced by the runtime stylesheet is defined by the bridge.
  const refs = [...new Set([...css.matchAll(/var\((--shall-[a-z0-9-]+)/g)].map((m) => m[1]))];
  assert.ok(refs.length >= 60, `runtime CSS consumes --shall-* variables (${refs.length} references)`);
  for (const ref of refs) assert.ok(generatedNames.has(ref), `var(${ref}) is defined by the generated bridge`);

  // Light palette legacy aliases -> generated --shall-color-* (no hand-copied hex left).
  const legacyRootAt = css.indexOf('\n:root {\n  color-scheme: light;');
  assert.ok(legacyRootAt > 0, 'legacy light alias root block exists');
  const lightBlock = css.slice(legacyRootAt, css.indexOf('\n}', legacyRootAt));
  assert.match(lightBlock, /--bg:\s*var\(--shall-color-bg\);/);
  assert.match(lightBlock, /--accent:\s*var\(--shall-color-accent\);/);
  assert.match(lightBlock, /--line-strong:\s*var\(--shall-color-line-strong\);/);
  assert.match(lightBlock, /--border-control:\s*var\(--shall-color-border-control\);/);
  assert.match(lightBlock, /--shadow-sm:\s*var\(--shall-elevation-sm\);/);
  assert.match(lightBlock, /--radius:\s*var\(--shall-radius-lg\);/);
  assert.equal(/#[0-9a-fA-F]{3,8}/.test(lightBlock), false, 'light aliases contain no hand-copied hex values');
  for (const role of ['accent-hover', 'accent-ink', 'accent-soft', 'surface-2', 'surface-3', 'warm', 'green', 'red', 'orange', 'blue']) {
    assert.ok(lightBlock.includes(`var(--shall-color-${role})`), `light alias for ${role}`);
  }

  // Dark aliases -> generated dark values (the generated :root[data-theme="dark"] block).
  const darkStart = css.indexOf('\n[data-theme="dark"] {');
  assert.ok(darkStart > 0, 'legacy dark alias block exists');
  const darkBlock = css.slice(darkStart, css.indexOf('\n}', darkStart));
  assert.match(darkBlock, /--bg:\s*var\(--shall-color-bg\);/);
  assert.match(darkBlock, /--accent:\s*var\(--shall-color-accent\);/);
  assert.match(darkBlock, /--border-control:\s*var\(--shall-color-border-control\);/);
  assert.equal(/#[0-9a-fA-F]{3,8}/.test(darkBlock), false, 'dark aliases contain no hand-copied hex values');

  // Out-of-contract themes stay literal (documented residual W387-F7), and their
  // generated focus-ring alias is re-pointed to their own accent.
  for (const theme of ['midnight', 'high-contrast']) {
    const start = css.indexOf(`\n[data-theme="${theme}"] {`);
    assert.ok(start > 0, `${theme} literal palette block retained`);
    const block = css.slice(start, css.indexOf('\n}', start));
    assert.match(block, /--bg:\s*#[0-9a-fA-F]{3,8};/, `${theme} keeps its own literal palette`);
  }
  assert.match(css, /\[data-theme="midnight"\], \[data-theme="high-contrast"\] \{[^}]*--shall-focus-ring:\s*2px solid var\(--accent\);/);

  // Focus ring is token-driven and still equals the frozen focus ring values.
  const focusRule = ruleFor(css, ':focus-visible');
  assert.match(focusRule, /outline:\s*var\(--shall-focus-ring\);/);
  assert.match(focusRule, /outline-offset:\s*var\(--shall-focus-ring-offset\);/);
  assert.ok(artifact.css.includes(`--shall-focus-ring: ${focusRing('light').outline};`));
  assert.ok(artifact.css.includes(`--shall-focus-ring: ${focusRing('dark').outline};`));
});

test('SW-406 W387-F2: the 9 token status states, their borders, labels and per-state icon DOM are wired', () => {
  const css = readCss();
  const client = readClient();
  const artifact = generateDesignTokenCss();
  const embedded = extractEmbeddedBridge(css);
  const classNameByKey = {
    in_progress: 'st-in_progress', done: 'st-done', blocked: 'st-blocked', pending: 'st-pending',
    needs_action: 'st-action_required', paused: 'st-paused', failed: 'st-failed', cancelled: 'st-cancelled', verifying: 'st-verifying',
  };
  assert.deepEqual(Object.keys(classNameByKey).sort(), Object.keys(STATUS_SEMANTICS).sort(), 'all 9 token statuses are covered');

  for (const key of Object.keys(STATUS_SEMANTICS)) {
    const varKey = key.replace(/_/g, '-');
    assert.ok(embedded.includes(`--shall-status-${varKey}-foreground: ${STATUS_COLORS.light[key].foreground};`), `${key} light foreground generated`);
    assert.ok(embedded.includes(`--shall-status-${varKey}-background: ${STATUS_COLORS.dark[key].background};`), `${key} dark background generated`);
    assert.ok(embedded.includes(`--shall-status-${varKey}-border: ${STATUS_COLORS.dark[key].border};`), `${key} dark border generated`);
    const ruleMatch = new RegExp('\\.' + classNameByKey[key] + '[^{]*\\{([^}]*)\\}').exec(css);
    assert.ok(ruleMatch, `${key} CSS rule exists`);
    const rule = ruleMatch[1];
    assert.ok(rule.includes(`var(--shall-status-${varKey}-foreground)`), `${key} foreground var consumed by .${classNameByKey[key]}`);
    assert.ok(rule.includes(`var(--shall-status-${varKey}-background)`), `${key} background var consumed by .${classNameByKey[key]}`);
    assert.ok(rule.includes(`var(--shall-status-${varKey}-border)`), `${key} border var consumed by .${classNameByKey[key]}`);
    assert.equal(/#[0-9a-fA-F]{3,8}/.test(rule), false, `${key} rule carries no raw hex`);
    // Per-state glyph keyed by the frozen STATUS_SEMANTICS icon identifier.
    assert.ok(css.includes(`.status-icon[data-icon="${STATUS_SEMANTICS[key].icon}"]::before`), `${key} icon glyph rule (${STATUS_SEMANTICS[key].icon})`);
  }
  assert.equal(/\.status::before\s*\{/.test(css), false, 'the old shared ::before dot glyph is removed');
  assert.ok(css.includes('.status-icon {'), 'status icon element style exists');
  assert.ok(css.includes('var(--shall-radius-full)'), 'pill uses radius.full (9999px) instead of 999px');

  // Client: token label alignment + per-state icon DOM (not pseudo content only).
  assert.ok(client.includes("action_required: { label: 'Needs action' }"), 'STATUS.action_required label equals STATUS_SEMANTICS.needs_action.label');
  assert.equal(client.includes('Action Required From Me'), false, 'no status badge still renders the old "Action Required From Me" label');
  assert.ok(client.includes('data-queue-status'), 'raw queue status is still recorded on the badge');
  assert.ok(client.includes('data-status="${tokenKey}"'), 'statusBadge emits the token data-status key');
  assert.ok(client.includes('function statusIconHtml(tokenKey)'), 'per-state icon helper exists');
  assert.ok(client.includes('function syncStatusBadges(root = document)'), 'generic badge decorator exists for inline template badges');
  assert.ok(client.includes('function ensureStatusBadges()'), 'observer bootstrap exists');
  assert.ok(client.includes('ensureStatusBadges();'), 'ensureStatusBadges is called from init()');
  assert.ok(client.includes("querySelectorAll('.status')"), 'decorator sweeps .status badges');
  assert.ok(client.includes('aria-hidden="true"'), 'glyph element is aria-hidden so the text label is the accessible name');
  for (const key of Object.keys(STATUS_SEMANTICS)) {
    assert.ok(client.includes(`${key}: '${STATUS_SEMANTICS[key].icon}'`), `client STATUS_ICON maps ${key} -> ${STATUS_SEMANTICS[key].icon}`);
  }
  // queueStatusBadge now shows the token label (Pending / In Progress), not raw Queued/Running.
  const queueBadge = client.slice(client.indexOf('function queueStatusBadge(status)'));
  assert.ok(queueBadge.slice(0, 900).includes('STATUS[cat]?.label'), 'queue badge label comes from the token-aligned STATUS table');
});

test('SW-406 W387-F3/F5/F6/F9 + F4: spacing/radius, motion, typography, touch and logical RTL stay token-driven', () => {
  const css = readCss();
  const client = readClient();

  // Spacing + radius on the key controls use the generated scale variables.
  assert.match(ruleFor(css, '.card'), /padding:\s*var\(--shall-space-3\) var\(--shall-space-4\);/);
  assert.match(ruleFor(css, '.card'), /border-radius:\s*var\(--shall-radius-lg\);/);
  assert.match(ruleFor(css, '.btn'), /gap:\s*var\(--shall-space-2\);/);
  assert.match(ruleFor(css, '.btn'), /padding:\s*var\(--shall-space-2\) var\(--shall-space-3\);/);
  assert.match(ruleFor(css, '.btn'), /border-radius:\s*var\(--shall-radius-md\);/);
  assert.match(ruleFor(css, '.btn.small'), /border-radius:\s*var\(--shall-radius-sm\);/);
  assert.match(ruleFor(css, '.composer'), /border-radius:\s*var\(--shall-radius-xl\);/);
  assert.match(ruleFor(css, '.composer'), /padding:\s*var\(--shall-space-3\) var\(--shall-space-3\) var\(--shall-space-2\) var\(--shall-space-4\);/);
  assert.match(ruleFor(css, '.status'), /padding:\s*var\(--shall-space-1\) var\(--shall-space-2\);/);
  assert.match(ruleFor(css, '.status'), /gap:\s*var\(--shall-space-1\);/);
  assert.match(ruleFor(css, '.topbar'), /padding:\s*var\(--shall-space-3\) var\(--shall-space-6\);/);
  assert.match(ruleFor(css, '.view'), /padding:\s*0 var\(--shall-space-6\) var\(--shall-space-6\);/);
  assert.match(ruleFor(css, '.queue-row'), /padding:\s*var\(--shall-space-2\);/);
  assert.match(ruleFor(css, '.v7stop-form'), /border-radius:\s*var\(--shall-radius-lg\);/);
  assert.match(ruleFor(css, '.v7stop-form'), /padding:\s*var\(--shall-space-3\);/);
  assert.match(ruleFor(css, '.input, .select'), /border-radius:\s*var\(--shall-radius-md\);/);

  // Motion: transitions use duration/easing token vars; reduced-motion rule survives.
  assert.match(ruleFor(css, '.sidebar'), /transition:\s*width var\(--shall-motion-duration-base\) var\(--shall-motion-easing-standard\)/);
  assert.match(ruleFor(css, '.primary-tab'), /transition:\s*background var\(--shall-motion-duration-fast\) var\(--shall-motion-easing-standard\)/);
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), 'reduced-motion media rule still present');
  assert.equal(/transition:[^;]*\d+(?:\.\d+)?(?:ms|s)\b/.test(css), false, 'no literal transition duration remains in the stylesheet');

  // Typography: body + view heading sizes/line-heights come from the scale.
  const body = ruleFor(css, 'body');
  assert.match(body, /font-family:\s*var\(--shall-typography-family-sans\);/);
  assert.match(body, /font-size:\s*var\(--shall-typography-body-font-size\);/);
  assert.match(body, /line-height:\s*var\(--shall-typography-body-line-height\);/);
  const h2 = ruleFor(css, '.view-title-row h2');
  assert.match(h2, /var\(--shall-typography-heading-font-size\)/);
  assert.match(h2, /var\(--shall-typography-heading-line-height\)/);

  // Touch minimum: the routing-tester localOnly wrapping label reaches 24px.
  const checkRule = ruleFor(css, '.v7rt-check');
  assert.match(checkRule, /min-height:\s*var\(--shall-touch-minimum\);/);
  assert.ok(client.includes('class="v7rt-check"'), 'routing-tester checkbox markup is the guarded label');

  // RTL: physical directional declarations are gone; only language-specific rules remain.
  const physical = /(?<![-\w])(?:margin|padding|border)-(?:left|right)|(?<![-\w])(?:left|right)\s*:|text-align\s*:\s*(?:left|right)\b/g;
  assert.deepEqual(css.match(physical) || [], [], 'no physical directional declarations remain (W387-F4)');
  const rtlSelectors = css.match(/\[dir=["']?rtl["']?\]/g) || [];
  // SW-610 added 3 RTL drawer mirror selectors (html[dir=rtl] #v3-sidebar, the open-state rule and its mobile media rule) on top of the 3 original Arabic-typography / switch-thumb rules. The physical-declaration gate above still holds.
  assert.equal(rtlSelectors.length, 6, 'the 3 original language-specific [dir=rtl] selectors + 3 SW-610 RTL drawer mirror selectors remain (was 23)');
  assert.match(ruleFor(css, '.conversation-list'), /padding-inline-end:\s*2px;/, '.conversation-list uses logical padding');
  assert.match(ruleFor(css, '.sidebar'), /border-inline-end:\s*1px solid var\(--line\);/);
  assert.match(ruleFor(css, '.message-list'), /padding-inline-start:/);
  assert.match(ruleFor(css, '.message-table th, .message-table td'), /text-align:\s*start;/);
});

test('SW-406 token bridge: runtime style + client parse and the frozen core is unchanged', () => {
  // Syntax gate for the edited client module (ESM; package type module).
  const out = execFileSync(process.execPath, ['--check', CLIENT_PATH], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(out.trim(), '', 'node --check reports no syntax problem for v3-client.js');
  assert.equal(auditDesignSystem().ok, true, 'frozen token self-audit remains clean after wiring');
  assert.equal(Object.isFrozen(DESIGN_TOKENS), true, 'DESIGN_TOKENS is still deeply frozen');
  // The integration never edits the token core: its known frozen snapshot is intact.
  assert.equal(DESIGN_TOKENS.touch.minimum, 24);
  assert.equal(DESIGN_TOKENS.status.semantics.needs_action.label, 'Needs action');
  assert.equal(DESIGN_TOKENS.status.semantics.pending.label, 'Pending');
});
