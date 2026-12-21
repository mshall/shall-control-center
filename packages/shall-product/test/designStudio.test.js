import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { DesignStudioService, DESIGN_CSS_FORMAT, DESIGN_TOKEN_DIFF_FORMAT, exportCssTokens, diffTokenSnapshots } from '../src/index.js';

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
