import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  DesignStudioService, DESIGN_CSS_FORMAT, DESIGN_TOKEN_DIFF_FORMAT, exportCssTokens, diffTokenSnapshots,
  DESIGN_CONTRAST_FORMAT, DESIGN_CONTRAST_THEMES, WCAG_CONTRAST_THRESHOLDS,
  parseCssColor, relativeLuminance, contrastRatio, evaluateContrast, analyzeTokenContrast,
} from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Design project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}

test('design studio tracks tokens, components, annotations and explicit review checks', () => {
  const svc = new DesignStudioService(setup());
  const s = svc.createSystem({ projectId: 'p1', name: 'Shall Warm Neutral', description: 'Synthetic design system', direction: 'Calm warm neutral UI with accessible contrast' });
  assert.equal(s.status, 'draft'); assert.equal(s.review.readyForReview, false);
  assert.equal(s.review.checks.find((c) => c.id === 'tokens_present').status, 'warning');
  assert.throws(() => svc.createSystem({ projectId: 'p1', name: 'Shall Warm Neutral' }), /name already exists/);
  assert.throws(() => svc.addToken(s.id, { tokenType: 'made_up', name: 'x', value: '1' }), /invalid token type/);
  assert.throws(() => svc.addToken(s.id, { tokenType: 'color', name: 'empty' }), /value, lightValue or darkValue/);
  svc.addToken(s.id, { tokenType: 'color', name: 'brand.primary', lightValue: '#123456', description: 'Brand color' });
  let current = svc.addToken(s.id, { tokenType: 'color', name: 'brand.primary', lightValue: '#123456', darkValue: '#abcdef' });
  assert.equal(current.tokens.filter((t) => t.name === 'brand.primary').length, 1);
  assert.equal(current.review.checks.find((c) => c.id === 'color_light_dark').status, 'ok');
  current = svc.addToken(s.id, { tokenType: 'spacing', name: 'space.4', value: '16px' });
  current = svc.addComponent(s.id, { name: 'Button', purpose: 'Primary action', status: 'planned' });
  assert.equal(current.review.checks.find((c) => c.id === 'component_accessibility').status, 'warning');
  const component = current.components[0];
  current = svc.updateComponent(component.id, { status: 'implemented', accessibilityNotes: 'Focus ring, 44px target', rtlNotes: 'Mirrors action order' });
  assert.equal(current.components[0].status, 'implemented');
  assert.throws(() => svc.addComponent(s.id, { name: 'Button' }), /component name already exists/);
  current = svc.addAnnotation(s.id, { pageUrl: 'http://127.0.0.1/synthetic', componentName: 'Button', selector: '.btn', viewport: '390x844', theme: 'light', language: 'en', comment: 'Increase spacing and align numeric values', evidence: 'Synthetic screenshot reference' });
  assert.equal(current.annotations.length, 1); assert.equal(current.annotations[0].status, 'open');
  assert.equal(current.review.checks.find((c) => c.id === 'annotation_followups').status, 'info');
  assert.equal(current.review.readyForReview, false);
  current = svc.updateAnnotation(current.annotations[0].id, { status: 'resolved' });
  assert.equal(current.review.readyForReview, true);
  assert.match(current.review.policy, /no arbitrary design score/);
  const approved = svc.approveSystem(s.id); assert.equal(approved.status, 'approved');
  const exported = svc.exportTokens(s.id);
  assert.equal(exported.format, 'shall-design-tokens-v1'); assert.equal(exported.tokens.length, 2); assert.match(exported.policy, /no licensed assets/);
  assert.equal(svc.listSystems({ projectId: 'p2' }).length, 0);
  assert.throws(() => svc.addAnnotation(s.id, { theme: 'made_up', comment: 'x' }), /invalid annotation theme/);
  assert.throws(() => svc.updateAnnotation('missing', { status: 'resolved' }), /annotation not found/);
});

test('design studio CSS export emits deterministic light/dark custom properties', () => {
  const svc = new DesignStudioService(setup());
  const s = svc.createSystem({ projectId: 'p1', name: 'CSS Export System' });
  svc.addToken(s.id, { tokenType: 'color', name: 'brand.primary', lightValue: '#123456', darkValue: '#abcdef' });
  svc.addToken(s.id, { tokenType: 'color', name: 'surface.base', value: '#ffffff' });
  svc.addToken(s.id, { tokenType: 'typography', name: 'body', value: '"Inter", system-ui, sans-serif' });
  svc.addToken(s.id, { tokenType: 'spacing', name: 'space.4', value: '16px' });
  svc.addToken(s.id, { tokenType: 'radius', name: 'card', lightValue: '12px', darkValue: '8px' });
  svc.addToken(s.id, { tokenType: 'motion', name: 'fast', value: '150ms' });
  svc.addToken(s.id, { tokenType: 'shadow', name: 'sm', value: '0 1px 2px rgba(0, 0, 0, 0.2)' });

  const out = svc.exportCss(s.id);
  assert.equal(out.format, DESIGN_CSS_FORMAT);
  assert.equal(out.systemId, s.id); assert.equal(out.name, 'CSS Export System'); assert.equal(out.status, 'draft');
  assert.deepEqual(out.selectors, { light: ':root', dark: '[data-theme="dark"]' });
  assert.equal(out.blocks.light.selector, ':root'); assert.equal(out.blocks.dark.selector, '[data-theme="dark"]');
  const expected = [
    ':root {',
    '  --shall-color-brand-primary: #123456;',
    '  --shall-color-surface-base: #ffffff;',
    '  --shall-typography-body: "Inter", system-ui, sans-serif;',
    '  --shall-spacing-space-4: 16px;',
    '  --shall-radius-card: 12px;',
    '  --shall-motion-fast: 150ms;',
    '  --shall-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.2);',
    '}',
    '',
    '[data-theme="dark"] {',
    '  --shall-color-brand-primary: #abcdef;',
    '  --shall-radius-card: 8px;',
    '}',
    '',
  ].join('\n');
  assert.equal(out.css, expected);
  assert.equal(out.blocks.light.css, expected.slice(0, expected.indexOf('\n\n') + 1));
  assert.equal(out.blocks.dark.css, '[data-theme="dark"] {\n  --shall-color-brand-primary: #abcdef;\n  --shall-radius-card: 8px;\n}\n');
  assert.deepEqual(out.blocks.light.declarations.map((d) => d.name), [
    '--shall-color-brand-primary', '--shall-color-surface-base', '--shall-typography-body',
    '--shall-spacing-space-4', '--shall-radius-card', '--shall-motion-fast', '--shall-shadow-sm',
  ]);
  assert.deepEqual(out.blocks.dark.declarations.map((d) => d.name), ['--shall-color-brand-primary', '--shall-radius-card']);
  assert.equal(out.blocks.light.declarations[0].tokenId, out.blocks.dark.declarations[0].tokenId);
  assert.equal(out.blocks.light.declarations[0].tokenName, 'brand.primary');
  assert.equal(out.blocks.light.declarations[0].tokenType, 'color');
  // A generic value alone is a single :root declaration, not a dark override.
  assert.equal(out.blocks.dark.declarations.some((d) => d.name === '--shall-color-surface-base'), false);
  assert.deepEqual(out.counts, { tokens: 7, emitted: 7, skipped: 0, lightDeclarations: 7, darkDeclarations: 2, warnings: 0 });
  assert.deepEqual(out.skipped, []); assert.deepEqual(out.warnings, []);
  assert.match(out.policy, /Not a visual diff, screenshot comparison or source-code edit/);

  // Deterministic: repeated export and a different input order give identical CSS/blocks.
  assert.deepEqual(svc.exportCss(s.id), out);
  const exported = svc.exportTokens(s.id);
  assert.equal(exported.format, 'shall-design-tokens-v1'); assert.equal(exported.tokens.length, 7);
  const reversed = exportCssTokens([...exported.tokens].reverse());
  assert.equal(reversed.css, out.css);
  assert.deepEqual(reversed.blocks, out.blocks);
  assert.deepEqual(reversed.skipped, []);

  // Optional prefix changes only the custom-property namespace.
  const prefixed = svc.exportCss(s.id, { prefix: 'brand' });
  assert.match(prefixed.css, /--brand-color-brand-primary: #123456;/);
  assert.equal(prefixed.css.includes('--shall-'), false);
  assert.equal(svc.exportCss(s.id, { prefix: 'a1-b2' }).blocks.light.declarations[0].name.startsWith('--a1-b2-color-'), true);

  // Strict argument validation.
  assert.throws(() => svc.exportCss(s.id, { prefix: 'Bad Prefix' }), /prefix/);
  assert.throws(() => svc.exportCss(s.id, { prefix: '--x' }), /prefix/);
  assert.throws(() => svc.exportCss(s.id, { prefix: '' }), /prefix/);
  assert.throws(() => svc.exportCss(s.id, { prefix: 'a'.repeat(33) }), /prefix/);
  assert.throws(() => exportCssTokens('not-an-array'), /tokens must be an array/);
  assert.throws(() => exportCssTokens([{ tokenType: 'made_up', name: 'x', value: '1' }]), /invalid token type/);
  assert.throws(() => exportCssTokens([{ tokenType: 'color', name: 'x', value: 42 }]), /must be text/);
  assert.throws(() => svc.exportCss('ds_missing'), /design system not found/);
});

test('design studio CSS export skips unsafe names and unsupported values explicitly', () => {
  const svc = new DesignStudioService(setup());
  const s = svc.createSystem({ projectId: 'p1', name: 'Unsafe CSS System' });
  const add = (token) => svc.addToken(s.id, token);
  add({ tokenType: 'color', name: 'brand.primary', lightValue: '#111111', darkValue: '#222222' });
  add({ tokenType: 'color', name: 'Brand.Primary', lightValue: '#333333', darkValue: '#444444' });
  add({ tokenType: 'color', name: 'evil; } body { color: red', lightValue: '#ff0000' });
  add({ tokenType: 'color', name: 'brand.bad', lightValue: 'url(https://evil.example/x)', darkValue: '#ffffff' });
  add({ tokenType: 'spacing', name: 'space.bad', value: '16px; background: url(evil)' });
  add({ tokenType: 'radius', name: 'weird', value: 'calc(1rem + 2px)' });
  add({ tokenType: 'motion', name: 'weird', value: 'ease-in-out' });
  add({ tokenType: 'shadow', name: 'bad', value: '0 0 2px red; } body { display: none' });
  add({ tokenType: 'typography', name: 'bad', value: 'Inter; color: red' });
  add({ tokenType: 'color', name: 'brand.weird', value: 'expression(alert(1))' });
  add({ tokenType: 'spacing', name: 'space.calc', value: 'calc(8px + 2px)' });
  add({ tokenType: 'color', name: 'brand.alias', value: 'var(--shall-color-brand-primary)' });
  add({ tokenType: 'color', name: 'only.light', lightValue: '#000000' });
  add({ tokenType: 'color', name: 'only.dark', darkValue: '#ffffff' });

  const out = svc.exportCss(s.id);
  // Only explicitly validated tokens reach the CSS text: no injection payloads.
  assert.equal(out.css, [
    ':root {',
    '  --shall-color-only-light: #000000;',
    '}',
    '',
    '[data-theme="dark"] {',
    '  --shall-color-brand-bad: #ffffff;',
    '  --shall-color-only-dark: #ffffff;',
    '}',
    '',
  ].join('\n'));
  for (const needle of ['url(', 'expression', 'background', 'display', 'var(', 'calc(', 'ease-in-out', 'body {', 'color: red', 'Brand.Primary']) {
    assert.equal(out.css.includes(needle), false, `CSS must not contain: ${needle}`);
  }
  assert.equal((out.css.match(/\{/g) || []).length, 2);
  assert.equal((out.css.match(/\}/g) || []).length, 2);

  const reasons = (name) => out.skipped.filter((entry) => entry.name === name).map((entry) => ({ theme: entry.theme, reason: entry.reason }));
  assert.deepEqual(reasons('Brand.Primary'), [{ theme: 'both', reason: 'css_name_collision' }]);
  assert.deepEqual(reasons('brand.primary'), [{ theme: 'both', reason: 'css_name_collision' }]);
  assert.equal(out.skipped.filter((entry) => entry.reason === 'css_name_collision').every((entry) => entry.cssName === '--shall-color-brand-primary'), true);
  assert.deepEqual(reasons('evil; } body { color: red'), [{ theme: 'both', reason: 'invalid_name' }]);
  assert.equal(out.skipped.find((entry) => entry.reason === 'invalid_name').cssName, null);
  assert.deepEqual(reasons('brand.bad'), [{ theme: 'light', reason: 'unsupported_value' }]);
  assert.deepEqual(reasons('space.bad'), [{ theme: 'light', reason: 'unsupported_value' }]);
  assert.deepEqual(reasons('weird'), [{ theme: 'light', reason: 'unsupported_value' }, { theme: 'light', reason: 'unsupported_value' }]);
  assert.deepEqual(reasons('bad'), [{ theme: 'light', reason: 'unsupported_value' }, { theme: 'light', reason: 'unsupported_value' }]);
  assert.deepEqual(reasons('brand.weird'), [{ theme: 'light', reason: 'unsupported_value' }]);
  assert.deepEqual(reasons('space.calc'), [{ theme: 'light', reason: 'unsupported_value' }]);
  assert.deepEqual(reasons('brand.alias'), [{ theme: 'light', reason: 'unsupported_value' }]);
  assert.deepEqual(reasons('only.dark'), [{ theme: 'light', reason: 'missing_value' }]);
  assert.deepEqual(reasons('only.light'), []);
  assert.equal(out.skipped.length, 13);
  assert.equal(new Set(out.skipped.map((entry) => entry.reason)).size, 4);
  assert.equal(out.skipped.every((entry) => typeof entry.detail === 'string' && entry.detail.length > 0), true);
  assert.equal(out.skipped.every((entry) => entry.tokenId && entry.tokenType && entry.name), true);
  assert.deepEqual(out.blocks.dark.declarations.map((d) => d.name), ['--shall-color-brand-bad', '--shall-color-only-dark']);
  assert.deepEqual(out.blocks.light.declarations.map((d) => d.name), ['--shall-color-only-light']);
  assert.deepEqual(out.counts, { tokens: 14, emitted: 3, skipped: 13, lightDeclarations: 1, darkDeclarations: 2, warnings: 1 });
  assert.equal(out.warnings.length, 1);
  assert.equal(out.warnings[0].name, 'only.light');
  assert.equal(out.warnings[0].reason, 'dark_value_missing');
  assert.equal(out.warnings[0].theme, 'dark');

  // Strict input validation for malformed token rows (not silently coerced).
  assert.throws(() => exportCssTokens([null]), /must be an object/);
  assert.throws(() => exportCssTokens([{ tokenType: 'color', name: '', value: '#fff' }]), /must have a name/);
  assert.throws(() => exportCssTokens([{ tokenType: 'color', name: 'x', lightValue: 7 }]), /must be text/);

  // A system with no exportable tokens yields empty CSS, never an empty/guessed block.
  const empty = svc.createSystem({ projectId: 'p1', name: 'Empty CSS System' });
  const emptyOut = svc.exportCss(empty.id);
  assert.equal(emptyOut.css, '');
  assert.equal(emptyOut.blocks.light.css, ''); assert.equal(emptyOut.blocks.dark.css, '');
  assert.deepEqual(emptyOut.blocks.light.declarations, []); assert.deepEqual(emptyOut.blocks.dark.declarations, []);
  assert.deepEqual(emptyOut.counts, { tokens: 0, emitted: 0, skipped: 0, lightDeclarations: 0, darkDeclarations: 0, warnings: 0 });
});

test('design studio CSS export resolves light/dark precedence and reports missing overrides', () => {
  const svc = new DesignStudioService(setup());
  const s = svc.createSystem({ projectId: 'p1', name: 'Precedence System' });
  svc.addToken(s.id, { tokenType: 'color', name: 'both', value: '#000000', lightValue: '#111111', darkValue: '#222222' });
  svc.addToken(s.id, { tokenType: 'color', name: 'light.over.value', value: '#aaaaaa', lightValue: '#bbbbbb' });
  svc.addToken(s.id, { tokenType: 'color', name: 'value.only', value: '#cccccc' });
  svc.addToken(s.id, { tokenType: 'color', name: 'light.only', lightValue: '#dddddd' });
  svc.addToken(s.id, { tokenType: 'color', name: 'dark.only', darkValue: '#eeeeee' });

  const out = svc.exportCss(s.id);
  assert.deepEqual(out.blocks.light.declarations.map((d) => [d.name, d.value]), [
    ['--shall-color-both', '#111111'],
    ['--shall-color-light-only', '#dddddd'],
    ['--shall-color-light-over-value', '#bbbbbb'],
    ['--shall-color-value-only', '#cccccc'],
  ]);
  assert.deepEqual(out.blocks.dark.declarations.map((d) => [d.name, d.value]), [
    ['--shall-color-both', '#222222'],
    ['--shall-color-dark-only', '#eeeeee'],
    ['--shall-color-light-over-value', '#aaaaaa'],
  ]);
  assert.deepEqual(out.skipped.map((entry) => ({ name: entry.name, theme: entry.theme, reason: entry.reason })), [
    { name: 'dark.only', theme: 'light', reason: 'missing_value' },
  ]);
  assert.deepEqual(out.warnings.map((entry) => ({ name: entry.name, theme: entry.theme, reason: entry.reason })), [
    { name: 'light.only', theme: 'dark', reason: 'dark_value_missing' },
  ]);
  assert.deepEqual(out.counts, { tokens: 5, emitted: 5, skipped: 1, lightDeclarations: 4, darkDeclarations: 3, warnings: 1 });
});

test('design studio token diff reports added, removed, changed and unchanged tokens without edits', () => {
  const svc = new DesignStudioService(setup());
  const before = svc.createSystem({ projectId: 'p1', name: 'Tokens v1' });
  const after = svc.createSystem({ projectId: 'p1', name: 'Tokens v2' });
  svc.addToken(before.id, { tokenType: 'color', name: 'brand.primary', lightValue: '#111111', darkValue: '#222222' });
  svc.addToken(before.id, { tokenType: 'spacing', name: 'space.4', value: '16px', description: 'before note' });
  svc.addToken(before.id, { tokenType: 'color', name: 'legacy.accent', value: '#ff0000' });
  svc.addToken(before.id, { tokenType: 'color', name: 'text.base', value: '#000000' });
  svc.addToken(before.id, { tokenType: 'typography', name: 'body', value: 'Inter' });
  svc.addToken(after.id, { tokenType: 'color', name: 'brand.primary', lightValue: '#111111', darkValue: '#333333' });
  svc.addToken(after.id, { tokenType: 'spacing', name: 'space.4', value: '16px', description: 'after note' });
  svc.addToken(after.id, { tokenType: 'color', name: 'surface.base', value: '#ffffff' });
  svc.addToken(after.id, { tokenType: 'color', name: 'text.base', value: '#101010' });
  svc.addToken(after.id, { tokenType: 'typography', name: 'body', value: 'Inter' });

  const beforeSnapshot = svc.getSystem(before.id).tokens;
  const afterSnapshot = svc.getSystem(after.id).tokens;
  const diff = svc.diffTokens(before.id, after.id);
  assert.equal(diff.format, DESIGN_TOKEN_DIFF_FORMAT);
  assert.equal(diff.before.systemId, before.id); assert.equal(diff.before.name, 'Tokens v1'); assert.equal(diff.before.status, 'draft');
  assert.equal(diff.before.tokenCount, 5); assert.equal(typeof diff.before.updatedAt, 'string');
  assert.equal(diff.after.systemId, after.id); assert.equal(diff.after.name, 'Tokens v2'); assert.equal(diff.after.status, 'draft');
  assert.equal(diff.after.tokenCount, 5); assert.equal(typeof diff.after.updatedAt, 'string');
  assert.deepEqual(diff.summary, { added: 1, removed: 1, changed: 2, unchanged: 2, totalBefore: 5, totalAfter: 5, hasChanges: true });
  assert.deepEqual(diff.added, [{ tokenType: 'color', name: 'surface.base', value: '#ffffff', lightValue: null, darkValue: null }]);
  assert.deepEqual(diff.removed, [{ tokenType: 'color', name: 'legacy.accent', value: '#ff0000', lightValue: null, darkValue: null }]);
  assert.deepEqual(diff.changed, [
    {
      tokenType: 'color', name: 'brand.primary', fields: ['darkValue'],
      before: { value: null, lightValue: '#111111', darkValue: '#222222' },
      after: { value: null, lightValue: '#111111', darkValue: '#333333' },
    },
    {
      tokenType: 'color', name: 'text.base', fields: ['value'],
      before: { value: '#000000', lightValue: null, darkValue: null },
      after: { value: '#101010', lightValue: null, darkValue: null },
    },
  ]);
  // Description-only edits are metadata: not counted as a token value change.
  assert.equal(diff.changed.some((change) => change.name === 'space.4'), false);
  assert.match(diff.policy, /No system is edited and no visual\/screenshot difference is implied/);

  // Same snapshot => explicit "no changes" summary.
  const noChanges = svc.diffTokens(after.id, after.id);
  assert.deepEqual(noChanges.summary, { added: 0, removed: 0, changed: 0, unchanged: 5, totalBefore: 5, totalAfter: 5, hasChanges: false });
  assert.deepEqual(noChanges.added, []); assert.deepEqual(noChanges.removed, []); assert.deepEqual(noChanges.changed, []);

  // The pure snapshot diff over existing exportTokens output matches the service diff.
  const pure = diffTokenSnapshots(svc.exportTokens(before.id).tokens, svc.exportTokens(after.id).tokens);
  assert.equal(pure.format, DESIGN_TOKEN_DIFF_FORMAT);
  assert.deepEqual(pure.summary, diff.summary);
  assert.deepEqual(pure.added, diff.added); assert.deepEqual(pure.removed, diff.removed); assert.deepEqual(pure.changed, diff.changed);
  assert.equal(diffTokenSnapshots(beforeSnapshot, beforeSnapshot).summary.hasChanges, false);

  // Diffing is read-only: neither system/token record was edited.
  assert.deepEqual(svc.getSystem(before.id).tokens, beforeSnapshot);
  assert.deepEqual(svc.getSystem(after.id).tokens, afterSnapshot);
  assert.equal(svc.getSystem(before.id).tokens.find((t) => t.name === 'brand.primary').darkValue, '#222222');
  assert.equal(svc.getSystem(after.id).tokens.find((t) => t.name === 'brand.primary').darkValue, '#333333');

  // Token identity is tokenType + name: moving a name across types is remove+add, not a change.
  const typeMove = diffTokenSnapshots([{ tokenType: 'color', name: 'accent', value: '#fff' }], [{ tokenType: 'spacing', name: 'accent', value: '8px' }]);
  assert.deepEqual(typeMove.summary, { added: 1, removed: 1, changed: 0, unchanged: 0, totalBefore: 1, totalAfter: 1, hasChanges: true });

  // Strict validation and deterministic ordering.
  assert.throws(() => svc.diffTokens('', after.id), /beforeSystemId is required/);
  assert.throws(() => svc.diffTokens(before.id, null), /afterSystemId is required/);
  assert.throws(() => svc.diffTokens('missing', after.id), /before design system not found/);
  assert.throws(() => svc.diffTokens(before.id, 'missing'), /after design system not found/);
  assert.throws(() => svc.diffTokens('x'.repeat(121), after.id), /at most 120/);
  assert.throws(() => diffTokenSnapshots('nope', []), /before tokens must be an array/);
  assert.throws(() => diffTokenSnapshots([], null), /after tokens must be an array/);
  assert.throws(() => diffTokenSnapshots([{ tokenType: 'color', name: 'x', value: '#fff' }, { tokenType: 'color', name: 'x', value: '#000' }], []), /duplicate token color:x/);
  assert.throws(() => diffTokenSnapshots([{ tokenType: 'made_up', name: 'x', value: '#fff' }], []), /invalid token type/);
  assert.throws(() => diffTokenSnapshots([{ tokenType: 'color', name: 'x', value: 42 }], []), /must be text/);

  const ordered = diffTokenSnapshots([], [
    { tokenType: 'other', name: 'z', value: '1' }, { tokenType: 'color', name: 'b', value: '#000' }, { tokenType: 'color', name: 'a', value: '#fff' },
  ]);
  assert.deepEqual(ordered.added.map((t) => `${t.tokenType}:${t.name}`), ['color:a', 'color:b', 'other:z']);
});

test('design studio parses safe CSS colors and computes WCAG contrast thresholds', () => {
  assert.deepEqual(parseCssColor('#000'), {
    ok: true, r: 0, g: 0, b: 0, a: 1, opaque: true, luminance: 0, hex: '#000000',
  });
  assert.deepEqual(parseCssColor('#fff'), {
    ok: true, r: 255, g: 255, b: 255, a: 1, opaque: true, luminance: 1, hex: '#ffffff',
  });
  assert.deepEqual(parseCssColor('white'), parseCssColor('#fff'));
  assert.deepEqual(parseCssColor('BLACK'), parseCssColor('#000'));

  // Hex forms: 3/4/6/8 digits, case-insensitive, short forms expanded.
  const short = parseCssColor('#abc');
  assert.deepEqual({ r: short.r, g: short.g, b: short.b, a: short.a, hex: short.hex }, { r: 170, g: 187, b: 204, a: 1, hex: '#aabbcc' });
  const alpha4 = parseCssColor('#abcd');
  assert.equal(alpha4.hex, '#aabbccdd'); assert.equal(alpha4.a, 0.8667); assert.equal(alpha4.opaque, false);
  const alpha8 = parseCssColor('#12345678');
  assert.equal(alpha8.hex, '#12345678'); assert.equal(alpha8.a, 0.4706); assert.equal(alpha8.opaque, false);
  assert.equal(parseCssColor('#AABBCC').hex, '#aabbcc');

  // rgb()/rgba(): comma and space syntax, numeric and percentage channels, optional alpha.
  const red = parseCssColor('rgb(255, 0, 0)');
  assert.deepEqual({ r: red.r, g: red.g, b: red.b, hex: red.hex, luminance: red.luminance }, { r: 255, g: 0, b: 0, hex: '#ff0000', luminance: 0.2126 });
  assert.equal(parseCssColor('rgb(100% 0% 0%)').hex, '#ff0000');
  assert.equal(parseCssColor('rgb(0 0 0)').hex, '#000000');
  assert.equal(parseCssColor('RGB(255,255,255)').hex, '#ffffff');
  assert.equal(parseCssColor('rgba(255, 255, 255, 1)').opaque, true);
  assert.equal(parseCssColor('rgb(0 0 0 / 100%)').opaque, true);
  const half = parseCssColor('rgba(0, 0, 0, 0.5)');
  assert.equal(half.a, 0.5); assert.equal(half.opaque, false); assert.equal(half.hex, '#00000080');
  const slash = parseCssColor('rgb(0 0 0 / 50%)');
  assert.equal(slash.a, 0.5); assert.equal(slash.hex, '#00000080');

  // hsl()/hsla(): degrees and other angle units, comma/space syntax, numeric or % s/l.
  assert.equal(parseCssColor('hsl(0, 0%, 0%)').hex, '#000000');
  assert.equal(parseCssColor('hsl(0 0% 100%)').hex, '#ffffff');
  const green = parseCssColor('hsl(120deg 100% 25%)');
  assert.deepEqual({ r: green.r, g: green.g, b: green.b, hex: green.hex, luminance: green.luminance }, { r: 0, g: 127.5, b: 0, hex: '#008000', luminance: 0.153082 });
  assert.deepEqual(parseCssColor('hsl(120, 100%, 25%)'), green);
  assert.equal(parseCssColor('hsl(120 100 25)').hex, '#008000');
  assert.equal(parseCssColor('hsl(0.5turn 100% 50%)').hex, '#00ffff');
  assert.equal(parseCssColor('hsl(200grad 100% 50%)').hex, '#00ffff');
  assert.equal(parseCssColor('hsla(120, 100%, 25%, 0.5)').a, 0.5);
  assert.equal(parseCssColor('hsl(-120deg 100% 50%)').hex, '#0000ff');

  // CSS named colors + transparent; case-insensitive.
  assert.equal(parseCssColor('rebeccapurple').hex, '#663399');
  assert.deepEqual(parseCssColor('RebeccaPurple'), parseCssColor('rebeccapurple'));
  assert.equal(parseCssColor('red').hex, '#ff0000');
  assert.equal(parseCssColor('grey').hex, parseCssColor('gray').hex);
  assert.equal(parseCssColor('lime').hex, '#00ff00');
  assert.equal(parseCssColor('green').hex, '#008000');
  const transparent = parseCssColor('transparent');
  assert.equal(transparent.ok, true); assert.equal(transparent.a, 0); assert.equal(transparent.opaque, false); assert.equal(transparent.hex, '#00000000');

  // Anything outside the safe grammar is reported, never guessed or coerced.
  assert.deepEqual(parseCssColor(''), { ok: false, reason: 'empty', detail: 'color value is empty' });
  assert.equal(parseCssColor('   ').reason, 'empty');
  assert.equal(parseCssColor(42).reason, 'not_text');
  assert.equal(parseCssColor('x'.repeat(501)).reason, 'too_long');
  assert.equal(parseCssColor(`#${'f'.repeat(500)}`).reason, 'too_long');
  for (const bad of ['#12', '#12345', '#1234567', '#gggggg', '#123456789']) {
    assert.equal(parseCssColor(bad).reason, 'unsupported_syntax', bad);
  }
  assert.equal(parseCssColor('notacolor').reason, 'unknown_color');
  assert.equal(parseCssColor('currentcolor').reason, 'dynamic_color');
  assert.equal(parseCssColor('buttonface').reason, 'dynamic_color');
  assert.equal(parseCssColor('canvastext').reason, 'dynamic_color');
  for (const bad of ['url(https://evil.example/x)', 'var(--brand)', 'expression(alert(1))', 'color-mix(in srgb, red, blue)', 'lab(50% 40 59.5)', 'red; } body { color: red', 'rgb(1, 2)', 'rgb(1 2 3 4)', 'rgb(1, 2, 3 / 50%)', 'hsl(120% 100% 50%)', 'rgb(10deg 20 30)']) {
    assert.equal(parseCssColor(bad).reason, 'unsupported_syntax', bad);
  }
  for (const bad of ['rgb(300, 0, 0)', 'rgb(-1 0 0)', 'rgb(0 0 0 / 2)', 'rgb(0 0 0 / 101%)', 'hsl(120 101% 50%)', 'hsl(120 -5% 50%)', 'rgba(0, 0, 0, -0.1)']) {
    assert.equal(parseCssColor(bad).reason, 'out_of_range', bad);
  }

  // Relative luminance + raw contrast ratio.
  assert.equal(relativeLuminance('#000000'), 0);
  assert.equal(relativeLuminance('white'), 1);
  assert.equal(relativeLuminance('#777777'), 0.184475);
  assert.equal(relativeLuminance(parseCssColor('#777777')), 0.184475);
  assert.throws(() => relativeLuminance('notacolor'), /invalid color/);
  assert.throws(() => relativeLuminance(null), /must be a CSS color string/);
  assert.equal(contrastRatio('#000', '#fff'), 21);
  assert.equal(contrastRatio('black', 'white'), 21);
  assert.equal(contrastRatio('rgb(0 0 0)', 'hsl(0 0% 100%)'), 21);
  assert.equal(contrastRatio('#fff', '#fff'), 1);
  assert.ok(Math.abs(contrastRatio('#777777', '#ffffff') - 4.478089) < 1e-5);
  assert.equal(contrastRatio('#fff', '#000'), contrastRatio('#000', '#fff'));
  assert.throws(() => contrastRatio('transparent', '#fff'), /opaque/);
  assert.throws(() => contrastRatio('#000', 'rgba(255, 255, 255, 0.5)'), /opaque/);
  assert.throws(() => contrastRatio('notacolor', '#fff'), /invalid foreground/);
  assert.throws(() => contrastRatio('#fff', 'notacolor'), /invalid background/);

  // Fixed WCAG thresholds (AA/AAA normal + large text, AA non-text) are exported frozen.
  assert.deepEqual(WCAG_CONTRAST_THRESHOLDS, { normalText: { aa: 4.5, aaa: 7 }, largeText: { aa: 3, aaa: 4.5 }, nonText: { aa: 3 } });
  assert.equal(Object.isFrozen(WCAG_CONTRAST_THRESHOLDS), true);
  assert.equal(Object.isFrozen(WCAG_CONTRAST_THRESHOLDS.normalText), true);
  assert.deepEqual(DESIGN_CONTRAST_THEMES, ['light', 'dark']);
  assert.equal(Object.isFrozen(DESIGN_CONTRAST_THEMES), true);

  // Threshold boundaries: #777 on white is 4.478 (fails AA normal text), #767676 is 4.542 (passes AA).
  assert.deepEqual(evaluateContrast('#000', '#fff'), {
    ratio: 21,
    conformance: { normalText: { aa: true, aaa: true }, largeText: { aa: true, aaa: true }, nonText: { aa: true } },
    luminance: { foreground: 0, background: 1 },
    foreground: '#000000', background: '#ffffff',
  });
  assert.deepEqual(evaluateContrast('rgb(255 255 255)', 'hsl(0 0% 0%)'), evaluateContrast('#fff', '#000'));
  const nearMiss = evaluateContrast('#777777', '#ffffff');
  assert.equal(nearMiss.ratio, 4.47);
  assert.deepEqual(nearMiss.conformance, { normalText: { aa: false, aaa: false }, largeText: { aa: true, aaa: false }, nonText: { aa: true } });
  assert.deepEqual(nearMiss.luminance, { foreground: 0.184475, background: 1 });
  const justPass = evaluateContrast('#767676', '#ffffff');
  assert.equal(justPass.ratio, 4.54);
  assert.deepEqual(justPass.conformance, { normalText: { aa: true, aaa: false }, largeText: { aa: true, aaa: true }, nonText: { aa: true } });
  const aaa = evaluateContrast('#595959', '#ffffff');
  assert.equal(aaa.ratio, 7);
  assert.deepEqual(aaa.conformance.normalText, { aa: true, aaa: true });
  const largeOnly = evaluateContrast('#949494', '#ffffff');
  assert.equal(largeOnly.ratio, 3.03);
  assert.deepEqual(largeOnly.conformance, { normalText: { aa: false, aaa: false }, largeText: { aa: true, aaa: false }, nonText: { aa: true } });
  const redOnWhite = evaluateContrast('#ff0000', '#ffffff');
  assert.equal(redOnWhite.ratio, 3.99);
  assert.equal(redOnWhite.conformance.normalText.aa, false);
  assert.equal(redOnWhite.conformance.largeText.aa, true);
  assert.equal(redOnWhite.conformance.largeText.aaa, false);
  assert.equal(evaluateContrast('#0000ff', '#ffffff').ratio, 8.59);
  assert.deepEqual(evaluateContrast('#fff', '#fff').conformance, { normalText: { aa: false, aaa: false }, largeText: { aa: false, aaa: false }, nonText: { aa: false } });
  assert.deepEqual(evaluateContrast('#111111', '#f5f5f5').conformance, evaluateContrast('#f5f5f5', '#111111').conformance);
  assert.equal(evaluateContrast('#111111', '#f5f5f5').ratio, 17.32);
  assert.throws(() => evaluateContrast('transparent', '#fff'), /opaque/);
  assert.throws(() => evaluateContrast('#000', '#fff0'), /opaque/);
  assert.throws(() => evaluateContrast('nope', '#fff'), /invalid foreground/);
});

test('design studio contrast analysis evaluates suggested light/dark pairs deterministically over recorded tokens', () => {
  const svc = new DesignStudioService(setup());
  const s = svc.createSystem({ projectId: 'p1', name: 'Contrast System' });
  svc.addToken(s.id, { tokenType: 'color', name: 'text.primary', lightValue: '#111111', darkValue: '#f5f5f5' });
  svc.addToken(s.id, { tokenType: 'color', name: 'text.muted', lightValue: '#767676', darkValue: '#a3a3a3' });
  svc.addToken(s.id, { tokenType: 'color', name: 'surface.base', lightValue: '#ffffff', darkValue: '#121212' });
  svc.addToken(s.id, { tokenType: 'color', name: 'surface.card', lightValue: '#f5f5f5', darkValue: '#1e1e1e' });
  svc.addToken(s.id, { tokenType: 'color', name: 'brand.primary', lightValue: 'rgb(0, 85, 170)', darkValue: 'hsl(210 100% 33%)' });
  svc.addToken(s.id, { tokenType: 'color', name: 'on.brand.primary', lightValue: '#ffffff', darkValue: '#000000' });
  svc.addToken(s.id, { tokenType: 'spacing', name: 'space.4', value: '16px' });

  const before = svc.getSystem(s.id);
  const out = svc.analyzeContrast(s.id);
  assert.equal(out.format, DESIGN_CONTRAST_FORMAT);
  assert.equal(out.systemId, s.id); assert.equal(out.name, 'Contrast System'); assert.equal(out.status, 'draft');
  assert.deepEqual(out.themes, ['light', 'dark']);
  assert.deepEqual(out.thresholds, WCAG_CONTRAST_THRESHOLDS);
  assert.match(out.standard, /WCAG/);
  assert.match(out.policy, /not verified UI usage/);
  assert.match(out.policy, /No DOM, computed style, screenshot, rendered pixel/);
  assert.match(out.policy, /not a full WCAG or accessibility audit/);

  // Suggested pairs: text/ink foreground keywords x bg/surface keywords, plus on<token> pairs.
  assert.equal(out.summary.colorTokens, 6);
  assert.equal(out.summary.pairs, 5);
  assert.equal(out.summary.evaluations, 10);
  assert.equal(out.summary.evaluated, 10);
  assert.equal(out.summary.skipped, 0);
  assert.equal(out.summary.missing, 0);
  assert.deepEqual(out.summary, {
    colorTokens: 6, pairs: 5, evaluations: 10, evaluated: 10, skipped: 0, missing: 0,
    pass: { normalTextAA: 8, normalTextAAA: 6, largeTextAA: 9, largeTextAAA: 8, nonTextAA: 9 },
    byTheme: {
      light: { evaluations: 5, evaluated: 5, skipped: 0, pass: { normalTextAA: 4, normalTextAAA: 3, largeTextAA: 5, largeTextAAA: 4, nonTextAA: 5 } },
      dark: { evaluations: 5, evaluated: 5, skipped: 0, pass: { normalTextAA: 4, normalTextAAA: 3, largeTextAA: 4, largeTextAAA: 4, nonTextAA: 4 } },
    },
  });
  assert.deepEqual(out.results.map((r) => [r.foreground, r.background, r.theme, r.ratio]), [
    ['on.brand.primary', 'brand.primary', 'light', 7.29],
    ['on.brand.primary', 'brand.primary', 'dark', 2.84],
    ['text.muted', 'surface.base', 'light', 4.54],
    ['text.muted', 'surface.base', 'dark', 7.42],
    ['text.muted', 'surface.card', 'light', 4.16],
    ['text.muted', 'surface.card', 'dark', 6.6],
    ['text.primary', 'surface.base', 'light', 18.88],
    ['text.primary', 'surface.base', 'dark', 17.18],
    ['text.primary', 'surface.card', 'light', 17.32],
    ['text.primary', 'surface.card', 'dark', 15.29],
  ]);
  assert.deepEqual(out.results[0], {
    foreground: 'on.brand.primary', background: 'brand.primary', theme: 'light', source: 'suggested', rule: 'on-token',
    status: 'evaluated',
    foregroundValue: '#ffffff', backgroundValue: 'rgb(0, 85, 170)',
    foregroundColor: '#ffffff', backgroundColor: '#0055aa',
    resolvedFrom: { foreground: 'lightValue', background: 'lightValue' },
    ratio: 7.29,
    conformance: { normalText: { aa: true, aaa: true }, largeText: { aa: true, aaa: true }, nonText: { aa: true } },
    reason: null, detail: null, parseReason: null, issues: [],
  });
  const darkOnBrand = out.results[1];
  assert.equal(darkOnBrand.status, 'evaluated');
  assert.equal(darkOnBrand.ratio, 2.84);
  assert.equal(darkOnBrand.backgroundColor, '#0054a8');
  assert.equal(darkOnBrand.backgroundValue, 'hsl(210 100% 33%)');
  assert.deepEqual(darkOnBrand.resolvedFrom, { foreground: 'darkValue', background: 'darkValue' });
  assert.deepEqual(darkOnBrand.conformance, { normalText: { aa: false, aaa: false }, largeText: { aa: false, aaa: false }, nonText: { aa: false } });
  assert.deepEqual(darkOnBrand.issues, []);

  // Threshold-sensitive rows: 4.54 passes AA, 4.16 fails AA normal text but passes AA large text.
  const mutedBase = out.results[2];
  assert.equal(mutedBase.rule, 'name-keyword'); assert.equal(mutedBase.source, 'suggested');
  assert.deepEqual(mutedBase.conformance, { normalText: { aa: true, aaa: false }, largeText: { aa: true, aaa: true }, nonText: { aa: true } });
  const mutedCard = out.results[4];
  assert.deepEqual(mutedCard.conformance, { normalText: { aa: false, aaa: false }, largeText: { aa: true, aaa: false }, nonText: { aa: true } });
  assert.deepEqual(out.results[7].resolvedFrom, { foreground: 'darkValue', background: 'darkValue' });

  // Computed token preview metadata: normalized 8-bit colors + luminance per theme, both from recorded formats.
  assert.equal(out.colors.length, 12);
  assert.equal(out.colors.every((c) => c.tokenType === 'color' && c.status === 'ok' && c.opaque === true && c.reason === null && c.detail === null), true);
  assert.deepEqual(out.colors.find((c) => c.name === 'brand.primary' && c.theme === 'light'), {
    tokenType: 'color', name: 'brand.primary', theme: 'light', value: 'rgb(0, 85, 170)', status: 'ok',
    color: '#0055aa', alpha: 1, luminance: 0.093993, opaque: true, reason: null, detail: null, resolvedFrom: 'lightValue',
  });
  assert.deepEqual(out.colors.find((c) => c.name === 'brand.primary' && c.theme === 'dark'), {
    tokenType: 'color', name: 'brand.primary', theme: 'dark', value: 'hsl(210 100% 33%)', status: 'ok',
    color: '#0054a8', alpha: 1, luminance: 0.092023, opaque: true, reason: null, detail: null, resolvedFrom: 'darkValue',
  });
  assert.equal(out.colors.some((c) => c.name === 'space.4'), false);
  assert.deepEqual(out.missing, []);

  // Deterministic + pure: same rows in reverse order give identical output, and nothing was mutated.
  const tokens = svc.getSystem(s.id).tokens;
  const pure = analyzeTokenContrast(tokens);
  assert.deepEqual(pure.results, out.results);
  assert.deepEqual(pure.summary, out.summary);
  assert.deepEqual(pure.colors, out.colors);
  assert.deepEqual(pure.missing, out.missing);
  assert.deepEqual(analyzeTokenContrast([...tokens].reverse()), pure);
  assert.equal(JSON.stringify(analyzeTokenContrast(tokens)), JSON.stringify(pure));

  // Read-only: analysis does not edit the system, tokens, checks, or existing CSS export.
  assert.deepEqual(svc.getSystem(s.id), before);
  const css = svc.exportCss(s.id);
  assert.equal(css.blocks.light.declarations.length, 7);
  assert.equal(css.blocks.dark.declarations.length, 6);
  assert.equal(css.counts.tokens, 7);

  // Explicit pairs replace suggestions; themes are canonicalized and deduplicated.
  const explicit = svc.analyzeContrast(s.id, { pairs: [{ foreground: 'text.primary', background: 'surface.base' }] });
  assert.equal(explicit.summary.pairs, 1); assert.equal(explicit.summary.evaluations, 2);
  assert.deepEqual(explicit.results.map((r) => [r.theme, r.source, r.rule, r.ratio]), [
    ['light', 'explicit', null, 18.88], ['dark', 'explicit', null, 17.18],
  ]);
  const darkOnly = svc.analyzeContrast(s.id, { pairs: [{ foreground: 'text.primary', background: 'surface.base' }], themes: ['dark'] });
  assert.deepEqual(darkOnly.themes, ['dark']);
  assert.equal(darkOnly.results.length, 1);
  assert.deepEqual(darkOnly.summary.byTheme, { dark: { evaluations: 1, evaluated: 1, skipped: 0, pass: { normalTextAA: 1, normalTextAAA: 1, largeTextAA: 1, largeTextAAA: 1, nonTextAA: 1 } } });
  const reversedThemes = svc.analyzeContrast(s.id, { pairs: [{ foreground: 'text.primary', background: 'surface.base' }], themes: ['dark', 'light', 'dark'] });
  assert.deepEqual(reversedThemes.themes, ['light', 'dark']);
  assert.deepEqual(reversedThemes.results.map((r) => r.theme), ['light', 'dark']);
  const noPairs = svc.analyzeContrast(s.id, { pairs: [] });
  assert.equal(noPairs.results.length, 0); assert.equal(noPairs.summary.pairs, 0); assert.equal(noPairs.colors.length, 12);
  const deduped = svc.analyzeContrast(s.id, { pairs: [{ foreground: 'text.primary', background: 'surface.base' }, { foreground: ' text.primary ', background: 'surface.base' }] });
  assert.equal(deduped.summary.pairs, 1);
  assert.throws(() => svc.analyzeContrast('ds_missing'), /design system not found/);
});

test('design studio contrast analysis reports missing, unsupported, translucent and unknown values without guessing', () => {
  const tokens = [
    { tokenType: 'color', name: 'text.lightOnly', lightValue: '#000000' },
    { tokenType: 'color', name: 'text.darkOnly', darkValue: '#ffffff' },
    { tokenType: 'color', name: 'surface.lightOnly', lightValue: '#ffffff' },
    { tokenType: 'color', name: 'surface.darkOnly', darkValue: '#000000' },
    { tokenType: 'color', name: 'surface.plain', value: '#ffffff' },
    { tokenType: 'color', name: 'text.bad', value: 'url(https://evil.example/x)' },
    { tokenType: 'color', name: 'text.dynamic', value: 'currentcolor' },
    { tokenType: 'color', name: 'text.alpha', value: 'rgba(0, 0, 0, 0.5)' },
    { tokenType: 'color', name: 'text.unknown', value: 'notacolor' },
    { tokenType: 'spacing', name: 'space.4', value: '16px' },
  ];
  const pairs = [
    { foreground: 'text.lightOnly', background: 'surface.darkOnly' },
    { foreground: 'text.darkOnly', background: 'surface.lightOnly' },
    { foreground: 'text.bad', background: 'surface.plain' },
    { foreground: 'text.dynamic', background: 'surface.plain' },
    { foreground: 'text.alpha', background: 'surface.plain' },
    { foreground: 'space.4', background: 'surface.plain' },
    { foreground: 'ghost.token', background: 'surface.plain' },
    { foreground: 'text.bad', background: 'ghost.token' },
  ];
  const inputSnapshot = JSON.stringify(tokens);
  const out = analyzeTokenContrast(tokens, { pairs });
  assert.equal(JSON.stringify(tokens), inputSnapshot);
  assert.equal(out.format, DESIGN_CONTRAST_FORMAT);
  assert.deepEqual(out.themes, ['light', 'dark']);

  // 8 pairs x 2 themes. Only the two dark-inheritance pairs evaluate; the rest are explicitly skipped.
  assert.deepEqual(out.summary, {
    colorTokens: 9, pairs: 8, evaluations: 16, evaluated: 2, skipped: 14, missing: 4,
    pass: { normalTextAA: 0, normalTextAAA: 0, largeTextAA: 0, largeTextAAA: 0, nonTextAA: 0 },
    byTheme: {
      light: { evaluations: 8, evaluated: 0, skipped: 8, pass: { normalTextAA: 0, normalTextAAA: 0, largeTextAA: 0, largeTextAAA: 0, nonTextAA: 0 } },
      dark: { evaluations: 8, evaluated: 2, skipped: 6, pass: { normalTextAA: 0, normalTextAAA: 0, largeTextAA: 0, largeTextAAA: 0, nonTextAA: 0 } },
    },
  });
  // Results keep the canonical order: explicit pairs sorted by foreground, background; light then dark.
  assert.deepEqual(out.results.map((r) => [r.foreground, r.background, r.theme, r.status, r.reason]), [
    ['ghost.token', 'surface.plain', 'light', 'skipped', 'token_not_found'],
    ['ghost.token', 'surface.plain', 'dark', 'skipped', 'token_not_found'],
    ['space.4', 'surface.plain', 'light', 'skipped', 'not_color_token'],
    ['space.4', 'surface.plain', 'dark', 'skipped', 'not_color_token'],
    ['text.alpha', 'surface.plain', 'light', 'skipped', 'non_opaque'],
    ['text.alpha', 'surface.plain', 'dark', 'skipped', 'non_opaque'],
    ['text.bad', 'ghost.token', 'light', 'skipped', 'unsupported_color'],
    ['text.bad', 'ghost.token', 'dark', 'skipped', 'unsupported_color'],
    ['text.bad', 'surface.plain', 'light', 'skipped', 'unsupported_color'],
    ['text.bad', 'surface.plain', 'dark', 'skipped', 'unsupported_color'],
    ['text.darkOnly', 'surface.lightOnly', 'light', 'skipped', 'missing_value'],
    ['text.darkOnly', 'surface.lightOnly', 'dark', 'evaluated', null],
    ['text.dynamic', 'surface.plain', 'light', 'skipped', 'unsupported_color'],
    ['text.dynamic', 'surface.plain', 'dark', 'skipped', 'unsupported_color'],
    ['text.lightOnly', 'surface.darkOnly', 'light', 'skipped', 'missing_value'],
    ['text.lightOnly', 'surface.darkOnly', 'dark', 'evaluated', null],
  ]);
  const row = (foreground, background, theme) => out.results.find((r) => r.foreground === foreground && r.background === background && r.theme === theme);

  // Light-only foreground: dark theme inherits the light :root declaration, and the gap is flagged.
  const inheritedRow = row('text.lightOnly', 'surface.darkOnly', 'dark');
  assert.equal(inheritedRow.status, 'evaluated'); assert.equal(inheritedRow.ratio, 1); assert.equal(inheritedRow.source, 'explicit');
  assert.deepEqual(inheritedRow.resolvedFrom, { foreground: 'inherit', background: 'darkValue' });
  assert.equal(inheritedRow.foregroundValue, '#000000'); assert.equal(inheritedRow.backgroundColor, '#000000');
  assert.deepEqual(inheritedRow.conformance, { normalText: { aa: false, aaa: false }, largeText: { aa: false, aaa: false }, nonText: { aa: false } });
  assert.deepEqual(inheritedRow.issues, []);
  const inheritedLightRow = row('text.lightOnly', 'surface.darkOnly', 'light');
  assert.equal(inheritedLightRow.status, 'skipped'); assert.equal(inheritedLightRow.reason, 'missing_value');
  assert.equal(inheritedLightRow.detail, 'background token "surface.darkOnly" has no recorded color value for the light theme');
  assert.equal(inheritedLightRow.backgroundColor, null);
  assert.deepEqual(inheritedLightRow.issues.map((i) => i.side), ['background']);
  assert.deepEqual(inheritedLightRow.resolvedFrom, { foreground: 'lightValue', background: null });

  // Dark-only foreground: missing in light, resolves from darkValue in dark.
  const darkOnlyLight = row('text.darkOnly', 'surface.lightOnly', 'light');
  assert.equal(darkOnlyLight.reason, 'missing_value');
  assert.equal(darkOnlyLight.detail, 'foreground token "text.darkOnly" has no recorded color value for the light theme');
  assert.deepEqual(darkOnlyLight.issues.map((i) => i.side), ['foreground']);
  const darkOnlyDark = row('text.darkOnly', 'surface.lightOnly', 'dark');
  assert.equal(darkOnlyDark.status, 'evaluated'); assert.equal(darkOnlyDark.ratio, 1);
  assert.deepEqual(darkOnlyDark.resolvedFrom, { foreground: 'darkValue', background: 'inherit' });
  assert.equal(darkOnlyDark.backgroundColor, '#ffffff');

  // Unsupported values: parser reason is preserved on the row and in the token inventory.
  const badRow = row('text.bad', 'surface.plain', 'light');
  assert.equal(badRow.status, 'skipped'); assert.equal(badRow.reason, 'unsupported_color'); assert.equal(badRow.parseReason, 'unsupported_syntax');
  assert.match(badRow.detail, /foreground token "text.bad" value is not a supported contrast color/);
  assert.equal(badRow.foregroundColor, null); assert.equal(badRow.backgroundColor, '#ffffff');
  assert.equal(badRow.foregroundValue, 'url(https://evil.example/x)');
  assert.equal(badRow.ratio, null); assert.equal(badRow.conformance, null);
  const dynamicRow = row('text.dynamic', 'surface.plain', 'light');
  assert.equal(dynamicRow.reason, 'unsupported_color'); assert.equal(dynamicRow.parseReason, 'dynamic_color');
  assert.match(dynamicRow.detail, /currentcolor/);
  // Both sides can fail in one row: issues lists foreground then background.
  const doubleBad = row('text.bad', 'ghost.token', 'light');
  assert.equal(doubleBad.reason, 'unsupported_color');
  assert.deepEqual(doubleBad.issues.map((i) => [i.side, i.reason]), [['foreground', 'unsupported_color'], ['background', 'token_not_found']]);
  assert.match(doubleBad.issues[1].detail, /no recorded color token named "ghost.token"/);

  // Non-opaque: parsed preview color is kept but no ratio is claimed (no background compositing).
  const alphaRow = row('text.alpha', 'surface.plain', 'light');
  assert.equal(alphaRow.reason, 'non_opaque'); assert.equal(alphaRow.ratio, null);
  assert.equal(alphaRow.foregroundColor, '#00000080'); assert.equal(alphaRow.foregroundValue, 'rgba(0, 0, 0, 0.5)');
  assert.match(alphaRow.detail, /alpha 0\.5/);
  // Non-color and unknown tokens.
  const spacingRow = row('space.4', 'surface.plain', 'light');
  assert.equal(spacingRow.reason, 'not_color_token');
  assert.equal(spacingRow.detail, 'foreground token "space.4" is recorded as spacing, not color');
  assert.equal(row('ghost.token', 'surface.plain', 'light').reason, 'token_not_found');

  // Token-level missing / unsupported inventory (one row per color token per requested theme).
  assert.equal(out.colors.length, 18);
  assert.equal(out.colors.filter((c) => c.status === 'ok').length, 10);
  assert.equal(out.colors.filter((c) => c.status === 'missing').length, 2);
  assert.equal(out.colors.filter((c) => c.status === 'unsupported').length, 6);
  assert.deepEqual(out.missing, [
    { tokenType: 'color', name: 'surface.darkOnly', theme: 'light', reason: 'missing_value', detail: 'no lightValue or value recorded for the light theme' },
    { tokenType: 'color', name: 'surface.lightOnly', theme: 'dark', reason: 'dark_value_missing', detail: 'no darkValue or value recorded; the dark theme inherits the light :root declaration' },
    { tokenType: 'color', name: 'text.darkOnly', theme: 'light', reason: 'missing_value', detail: 'no lightValue or value recorded for the light theme' },
    { tokenType: 'color', name: 'text.lightOnly', theme: 'dark', reason: 'dark_value_missing', detail: 'no darkValue or value recorded; the dark theme inherits the light :root declaration' },
  ]);
  assert.deepEqual(out.colors.filter((c) => c.name === 'text.darkOnly'), [
    { tokenType: 'color', name: 'text.darkOnly', theme: 'light', value: null, status: 'missing', color: null, alpha: null, luminance: null, opaque: null, reason: 'missing_value', detail: 'no lightValue or value recorded for the light theme', resolvedFrom: null },
    { tokenType: 'color', name: 'text.darkOnly', theme: 'dark', value: '#ffffff', status: 'ok', color: '#ffffff', alpha: 1, luminance: 1, opaque: true, reason: null, detail: null, resolvedFrom: 'darkValue' },
  ]);
  assert.deepEqual(out.colors.filter((c) => c.name === 'text.lightOnly'), [
    { tokenType: 'color', name: 'text.lightOnly', theme: 'light', value: '#000000', status: 'ok', color: '#000000', alpha: 1, luminance: 0, opaque: true, reason: null, detail: null, resolvedFrom: 'lightValue' },
    { tokenType: 'color', name: 'text.lightOnly', theme: 'dark', value: '#000000', status: 'ok', color: '#000000', alpha: 1, luminance: 0, opaque: true, reason: null, detail: null, resolvedFrom: 'inherit' },
  ]);
  const alphaColor = out.colors.find((c) => c.name === 'text.alpha' && c.theme === 'light');
  assert.equal(alphaColor.status, 'ok'); assert.equal(alphaColor.opaque, false); assert.equal(alphaColor.alpha, 0.5); assert.equal(alphaColor.color, '#00000080');
  const badColor = out.colors.find((c) => c.name === 'text.bad' && c.theme === 'light');
  assert.equal(badColor.status, 'unsupported'); assert.equal(badColor.reason, 'unsupported_syntax'); assert.equal(badColor.color, null);
  assert.equal(out.colors.find((c) => c.name === 'text.dynamic' && c.theme === 'light').reason, 'dynamic_color');
  assert.equal(out.colors.find((c) => c.name === 'text.unknown' && c.theme === 'light').reason, 'unknown_color');
  // Generic `value` resolves for both themes; no dark_value_missing warning is raised for it.
  assert.deepEqual(out.colors.filter((c) => c.name === 'surface.plain').map((c) => [c.theme, c.status, c.resolvedFrom, c.color]), [
    ['light', 'ok', 'value', '#ffffff'], ['dark', 'ok', 'value', '#ffffff'],
  ]);
  assert.equal(out.missing.some((entry) => entry.name === 'surface.plain'), false);

  // Empty input is an explicit empty report, not an error or a guessed pass.
  const empty = analyzeTokenContrast([]);
  assert.equal(empty.format, DESIGN_CONTRAST_FORMAT);
  assert.deepEqual(empty.results, []); assert.deepEqual(empty.colors, []); assert.deepEqual(empty.missing, []);
  assert.deepEqual(empty.summary, {
    colorTokens: 0, pairs: 0, evaluations: 0, evaluated: 0, skipped: 0, missing: 0,
    pass: { normalTextAA: 0, normalTextAAA: 0, largeTextAA: 0, largeTextAAA: 0, nonTextAA: 0 },
    byTheme: {
      light: { evaluations: 0, evaluated: 0, skipped: 0, pass: { normalTextAA: 0, normalTextAAA: 0, largeTextAA: 0, largeTextAAA: 0, nonTextAA: 0 } },
      dark: { evaluations: 0, evaluated: 0, skipped: 0, pass: { normalTextAA: 0, normalTextAAA: 0, largeTextAA: 0, largeTextAAA: 0, nonTextAA: 0 } },
    },
  });
  assert.deepEqual(empty.themes, ['light', 'dark']);

  // Strict validation of inputs/options: malformed rows throw, they are not coerced.
  assert.throws(() => analyzeTokenContrast('nope'), /tokens must be an array/);
  assert.throws(() => analyzeTokenContrast([null]), /recorded token at index 0 must be an object/);
  assert.throws(() => analyzeTokenContrast([{ tokenType: 'color', name: '', value: '#fff' }]), /must have a name/);
  assert.throws(() => analyzeTokenContrast([{ tokenType: 'made_up', name: 'x', value: '#fff' }]), /invalid token type/);
  assert.throws(() => analyzeTokenContrast([{ tokenType: 'color', name: 'x', value: 42 }]), /must be text/);
  assert.throws(() => analyzeTokenContrast([{ tokenType: 'color', name: 'x', value: '#000' }, { tokenType: 'color', name: 'x', value: '#fff' }]), /duplicate token color:x/);
  assert.throws(() => analyzeTokenContrast([], null), /options must be an object/);
  assert.throws(() => analyzeTokenContrast([], { themes: [] }), /non-empty array/);
  assert.throws(() => analyzeTokenContrast([], { themes: 'light' }), /non-empty array/);
  assert.throws(() => analyzeTokenContrast([], { themes: ['midnight'] }), /invalid contrast theme "midnight"/);
  assert.throws(() => analyzeTokenContrast([], { pairs: 'nope' }), /pairs must be an array/);
  assert.throws(() => analyzeTokenContrast([], { pairs: [null] }), /pair at index 0 must be an object/);
  assert.throws(() => analyzeTokenContrast([], { pairs: [{ foreground: 'a' }] }), /pair at index 0 background must be a non-empty token name/);
  assert.throws(() => analyzeTokenContrast([], { pairs: [{ foreground: '', background: 'b' }] }), /pair at index 0 foreground must be a non-empty token name/);
  assert.throws(() => analyzeTokenContrast([], { pairs: [{ foreground: 'x'.repeat(121), background: 'b' }] }), /at most 120 characters/);
});

test('design studio contrast pair suggestions are name heuristics only and explicit pairs win', () => {
  const tokens = [
    { tokenType: 'color', name: 'text.body', value: '#111111' },
    { tokenType: 'color', name: 'ink.default', value: '#222222' },
    { tokenType: 'color', name: 'bg.page', value: '#ffffff' },
    { tokenType: 'color', name: 'surface.card', value: '#fafafa' },
    { tokenType: 'color', name: 'primary', value: '#0055aa' },
    { tokenType: 'color', name: 'onPrimary', value: '#ffffff' },
    { tokenType: 'color', name: 'on.primary', value: '#000000' },
    { tokenType: 'color', name: 'on-ghost', value: '#ffffff' },
    { tokenType: 'color', name: 'accent', value: '#123456' },
    { tokenType: 'color', name: 'Accent', value: '#654321' },
    { tokenType: 'color', name: 'on.accent', value: '#ffffff' },
    { tokenType: 'color', name: 'text-surface', value: '#000000' },
    { tokenType: 'spacing', name: 'text.space', value: '16px' },
  ];
  const out = analyzeTokenContrast(tokens);
  const pairKeys = [...new Set(out.results.map((r) => `${r.foreground}\u0000${r.background}\u0000${r.rule}`))];
  assert.deepEqual(pairKeys, [
    'ink.default\u0000bg.page\u0000name-keyword',
    'ink.default\u0000surface.card\u0000name-keyword',
    'on.primary\u0000primary\u0000on-token',
    'onPrimary\u0000primary\u0000on-token',
    'text.body\u0000bg.page\u0000name-keyword',
    'text.body\u0000surface.card\u0000name-keyword',
  ]);
  assert.equal(out.summary.pairs, 6); assert.equal(out.results.length, 12);
  assert.equal(out.results.every((r) => r.source === 'suggested' && r.status === 'evaluated'), true);
  // Both-role names (text-surface), unmatched on-* targets, ambiguous `on` slugs (accent/Accent), and non-color tokens are not guessed.
  assert.equal(out.results.some((r) => r.foreground === 'text-surface' || r.background === 'text-surface'), false);
  assert.equal(out.results.some((r) => r.foreground === 'on-ghost' || r.foreground === 'on.accent' || r.foreground === 'onPrimary' && r.background !== 'primary' || r.foreground === 'on.primary' && r.background !== 'primary'), false);
  assert.equal(out.results.some((r) => r.foreground === 'text.space' || r.background === 'text.space'), false);
  assert.equal(out.colors.some((c) => c.name === 'text.space'), false);
  // Every evaluated row of the same pair has the same rule, and themes alternate light -> dark.
  assert.deepEqual(out.results.slice(0, 4).map((r) => [r.foreground, r.background, r.theme]), [
    ['ink.default', 'bg.page', 'light'], ['ink.default', 'bg.page', 'dark'],
    ['ink.default', 'surface.card', 'light'], ['ink.default', 'surface.card', 'dark'],
  ]);
  // Input order does not matter for suggestions either.
  assert.deepEqual(analyzeTokenContrast([...tokens].reverse()), out);
  // Changing a value only (same names) keeps the suggested pairs identical.
  const recolored = tokens.map((t) => (t.tokenType === 'color' ? { ...t, value: t.value === '#ffffff' ? '#000000' : '#ffffff' } : t));
  assert.deepEqual([...new Set(analyzeTokenContrast(recolored).results.map((r) => `${r.foreground}\u0000${r.background}`))],
    [...new Set(out.results.map((r) => `${r.foreground}\u0000${r.background}`))]);

  // Explicit pairs replace the heuristic; themes restricts the report to the requested set.
  const explicit = analyzeTokenContrast(tokens, { pairs: [{ foreground: 'text.body', background: 'bg.page' }] });
  assert.equal(explicit.summary.pairs, 1); assert.equal(explicit.results.length, 2);
  assert.deepEqual(explicit.results.map((r) => [r.theme, r.source, r.rule, r.ratio]), [['light', 'explicit', null, 18.88], ['dark', 'explicit', null, 18.88]]);
  const lightOnly = analyzeTokenContrast(tokens, { themes: ['light'] });
  assert.deepEqual(lightOnly.themes, ['light']);
  assert.equal(lightOnly.results.length, 6);
  assert.deepEqual(Object.keys(lightOnly.summary.byTheme), ['light']);
  assert.equal(lightOnly.results.every((r) => r.theme === 'light'), true);
  // No color tokens: no pairs, no color metadata, still a well-formed report.
  const noColors = analyzeTokenContrast([{ tokenType: 'spacing', name: 'text.space', value: '16px' }]);
  assert.equal(noColors.summary.pairs, 0); assert.equal(noColors.results.length, 0); assert.deepEqual(noColors.colors, []);
});
