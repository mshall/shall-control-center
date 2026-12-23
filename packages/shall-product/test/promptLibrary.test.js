import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PROMPT_LIBRARY_SCHEMA,
  PROMPT_LIBRARY_VERSION,
  PROMPT_TEMPLATE_SCHEMA,
  PROMPT_VERSION_SCHEMA,
  PROMPT_DRAFT_SCHEMA,
  PROMPT_RENDER_SCHEMA,
  PROMPT_DIFF_SCHEMA,
  PROMPT_SEARCH_SCHEMA,
  PROMPT_TREE_SCHEMA,
  PROMPT_SNAPSHOT_SCHEMA,
  BUILTIN_WORKSPACE_ID,
  BUILTIN_PROMPT_CREATED_AT,
  BUILTIN_PROMPT_TEMPLATES,
  PROMPT_LIBRARY_LIMITS,
  PROMPT_SEARCH_FIELD_WEIGHTS,
  PROMPT_CATEGORIES,
  PromptLibraryError,
  extractPromptVariables,
  detectPotentialSecrets,
  normalizePromptTemplateContent,
  validatePromptTemplateContent,
  buildPromptPreview,
  renderPromptTemplate,
  previewPromptTemplate,
  computePromptContentHash,
  verifyPromptVersionContentHash,
  diffPromptVersions,
  normalizePromptSearchText,
  tokenizePromptSearchText,
  searchPromptIndex,
  createPromptLibrary,
  restorePromptLibrary,
} from '../src/promptLibrary.js';

const NOW = '2026-12-23T00:00:00.000Z';
const OWNER = Object.freeze({ workspaceId: 'ws-a', ownerId: 'owner-1' });

function steppingClock(start = '2026-12-23T00:00:00.000Z', stepMs = 1000) {
  let current = Date.parse(start);
  let calls = 0;
  const clock = () => {
    calls += 1;
    const iso = new Date(current).toISOString();
    current += stepMs;
    return iso;
  };
  clock.calls = () => calls;
  return clock;
}

function baseContent(overrides = {}) {
  return {
    title: 'Summarize {{topic}}',
    body: 'Explain {{topic}} for {{audience}}.',
    variables: [
      { name: 'topic', label: 'Topic', example: 'prompt templates' },
      { name: 'audience', defaultValue: 'the reviewer' },
    ],
    category: 'writing',
    tags: ['summary'],
    aliases: ['recap'],
    ...overrides,
  };
}

function assertCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PromptLibraryError, `expected PromptLibraryError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.name, 'PromptLibraryError');
    assert.equal(error.code, code);
    return true;
  });
}

/* ------------------------------------------------------------------------- */
/* Built-ins                                                                 */
/* ------------------------------------------------------------------------- */

test('built-in templates are deterministic, read-only and shared from every authorized scope', () => {
  const lib = createPromptLibrary({ now: NOW });
  const all = lib.listTemplates();
  const builtins = all.filter((template) => template.builtin);
  assert.equal(builtins.length, BUILTIN_PROMPT_TEMPLATES.length);
  assert.ok(builtins.length >= 4);
  assert.deepEqual(
    builtins.map((template) => template.templateId).sort(),
    ['builtin.ar-email-draft', 'builtin.code-review', 'builtin.plan-outline', 'builtin.summarize'],
  );
  for (const builtin of builtins) {
    assert.equal(builtin.workspaceId, BUILTIN_WORKSPACE_ID);
    assert.equal(builtin.ownerId, 'builtin');
    assert.equal(builtin.currentVersion.versionNumber, 1);
    assert.equal(builtin.createdAt, BUILTIN_PROMPT_CREATED_AT);
    assert.ok(Object.isFrozen(builtin));
    assert.ok(Object.isFrozen(builtin.currentVersion.variables[0]));
  }
  assert.ok(Object.isFrozen(BUILTIN_PROMPT_TEMPLATES));
  assert.ok(Object.isFrozen(BUILTIN_PROMPT_TEMPLATES[0].variables[0]));

  // Two fresh libraries with the same inputs are byte-for-byte deterministic.
  const twin = createPromptLibrary({ now: NOW });
  assert.deepEqual(twin.snapshot(), lib.snapshot());
  assert.deepEqual(twin.listTemplates(), lib.listTemplates());

  // Built-ins are read-only through every mutating entry point.
  const summarize = lib.getTemplate('builtin.summarize');
  const summarizeVersionId = summarize.currentVersion.versionId;
  assertCode(() => lib.editTemplate('builtin.summarize', { title: 'Changed' }), 'builtin_read_only');
  assertCode(() => lib.branchVersion('builtin.summarize', summarizeVersionId, {}), 'builtin_read_only');
  assertCode(() => lib.restoreVersion('builtin.summarize', summarizeVersionId), 'builtin_read_only');

  // Built-ins are visible from any authorized workspace scope.
  const found = lib.search('summarize a document', { authorizedWorkspaceIds: ['ws-a'] });
  assert.equal(found.results[0].templateId, 'builtin.summarize');
  assert.equal(found.results[0].builtin, true);
  assert.equal(found.results[0].workspaceId, BUILTIN_WORKSPACE_ID);

  // `includeBuiltin:false` — and a built-in-free library — remove them.
  assert.equal(lib.listTemplates({ includeBuiltin: false }).some((t) => t.builtin), false);
  assert.equal(lib.search('summarize', { authorizedWorkspaceIds: ['ws-a'], includeBuiltin: false }).total, 0);
  assert.equal(createPromptLibrary({ now: NOW, builtins: false }).listTemplates().length, 0);

  // Forking a built-in requires an owner workspace and preserves its lineage.
  assertCode(
    () => lib.forkTemplate('builtin.summarize', summarizeVersionId, {}, { by: 'owner-1' }),
    'workspace_required',
  );
  const fork = lib.forkTemplate(
    'builtin.summarize',
    summarizeVersionId,
    { templateId: 'tpl-forked-summary', workspaceId: 'ws-a', ownerId: 'owner-1', title: 'Summarize {{source}} locally' },
    { by: 'owner-1', message: 'Fork the built-in for my workspace.' },
  );
  assert.equal(fork.templateId, 'tpl-forked-summary');
  assert.equal(fork.builtin, false);
  assert.equal(fork.workspaceId, 'ws-a');
  assert.equal(fork.ownerId, 'owner-1');
  assert.deepEqual(fork.forkedFrom, { templateId: 'builtin.summarize', versionId: summarizeVersionId });
  assert.equal(fork.currentVersion.versionNumber, 1);
  assert.equal(fork.currentVersion.origin, 'fork');
  assert.equal(fork.currentVersion.parentVersionId, summarizeVersionId);
  assert.equal(fork.currentVersion.title, 'Summarize {{source}} locally');
  assert.deepEqual(
    lib.lineage(fork.currentVersion.versionId).map((entry) => entry.templateId),
    ['builtin.summarize', 'tpl-forked-summary'],
  );
  // The source built-in was not changed by the fork.
  assert.equal(lib.getTemplate('builtin.summarize').currentVersion.title, summarize.currentVersion.title);
});

/* ------------------------------------------------------------------------- */
/* Creation / validation / preview                                           */
/* ------------------------------------------------------------------------- */

test('template creation normalizes title/body/variables/category/tags/aliases and builds a bounded preview', () => {
  const input = {
    templateId: 'tpl-normalize',
    ...OWNER,
    title: '  Review   {{language}}  ',
    body: 'Please review {{code}} in {{language}}.\n\nKeep it short.  ',
    variables: [
      'language',
      {
        name: 'code',
        label: 'Code to review',
        required: true,
        description: '  The proposed change.  ',
        example: 'const total = items.length;',
      },
    ],
    category: '  Engineering  ',
    tags: ['Quality', 'quality', ' code-review '],
    aliases: ['review code', 'Review Code', 'مراجعة'],
  };
  const before = JSON.stringify(input);
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  const template = lib.createTemplate(input);

  assert.equal(JSON.stringify(input), before, 'input must not be mutated');
  assert.equal(template.schema, PROMPT_TEMPLATE_SCHEMA);
  assert.equal(template.templateId, 'tpl-normalize');
  assert.equal(template.workspaceId, 'ws-a');
  assert.equal(template.ownerId, 'owner-1');
  assert.equal(template.builtin, false);
  assert.equal(template.versionCount, 1);
  assert.equal(template.createdAt, NOW);
  assert.equal(template.updatedAt, NOW);
  assert.equal(template.forkedFrom, null);
  assert.equal(template.currentVersion.schema, PROMPT_VERSION_SCHEMA);
  assert.equal(template.currentVersion.origin, 'create');
  assert.equal(template.currentVersion.parentVersionId, null);
  assert.equal(template.currentVersion.versionNumber, 1);
  assert.equal(template.currentVersion.createdAt, NOW);
  assert.equal(template.currentVersion.createdBy, 'owner-1');

  const version = template.currentVersion;
  assert.equal(version.title, 'Review {{language}}');
  assert.equal(version.body, 'Please review {{code}} in {{language}}.\n\nKeep it short.');
  assert.equal(version.category, 'engineering');
  assert.deepEqual(version.tags, ['code-review', 'quality']);
  assert.deepEqual(version.aliases, ['review code', 'مراجعة']);
  assert.equal(version.variables.length, 2);
  assert.deepEqual(
    version.variables.map((variable) => variable.name),
    ['language', 'code'],
  );
  // A bare string variable becomes a fully-shaped required definition.
  assert.deepEqual(version.variables[0], {
    name: 'language',
    label: 'language',
    required: true,
    description: '',
    defaultValue: null,
    example: null,
  });
  assert.equal(version.variables[1].label, 'Code to review');
  assert.equal(version.variables[1].description, 'The proposed change.');
  assert.equal(version.variables[1].required, true);
  assert.equal(version.variables[1].example, 'const total = items.length;');

  // Preview uses example/default values and leaves unknown placeholders literal.
  assert.equal(
    version.preview,
    'Please review const total = items.length; in {{language}}. Keep it short.',
  );
  assert.ok(version.preview.length <= PROMPT_LIBRARY_LIMITS.maxPreviewChars);
  assert.equal(version.preview.includes('{{code}}'), false);
  assert.equal(version.preview.includes('\n'), false);

  // Preview is bounded with an ellipsis.
  const long = buildPromptPreview({
    title: 'Long preview',
    body: 'word '.repeat(200),
    variables: [],
    category: 'general',
    tags: [],
    aliases: [],
  });
  assert.equal(long.length, PROMPT_LIBRARY_LIMITS.maxPreviewChars);
  assert.equal(long.endsWith('…'), true);

  // Everything handed to a caller is deeply frozen.
  assert.ok(Object.isFrozen(template));
  assert.ok(Object.isFrozen(template.currentVersion));
  assert.ok(Object.isFrozen(template.currentVersion.variables[0]));
  assert.ok(Object.isFrozen(template.currentVersion.tags));
  assert.throws(() => {
    template.currentVersion.title = 'mutated';
  }, TypeError);

  // Variables omitted entirely are derived from title+body placeholders, in order.
  const derived = lib.createTemplate({
    templateId: 'tpl-derived',
    ...OWNER,
    title: '{{step}} plan',
    body: 'For {{goal}} at {{time}}.',
    variables: undefined,
    category: 'planning',
    tags: [],
    aliases: [],
  });
  assert.deepEqual(
    derived.currentVersion.variables.map((variable) => variable.name),
    ['step', 'goal', 'time'],
  );
  assert.ok(derived.currentVersion.variables.every((variable) => variable.required === true));
  assert.deepEqual(extractPromptVariables('{{a}} {{b}} {{a}} {{c}}'), ['a', 'b', 'c']);
  assert.deepEqual(extractPromptVariables(42), []);
});

test('validation rejects malformed content with structured PromptLibraryError codes', () => {
  const valid = { title: 'Hello {{name}}', body: 'Hi {{name}}', variables: ['name'] };
  const ok = validatePromptTemplateContent(valid);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.title, 'Hello {{name}}');
  assert.ok(Object.isFrozen(ok));

  const invalid = (input, code) => {
    const result = validatePromptTemplateContent(input);
    assert.equal(result.ok, false, `expected validation failure for ${code}`);
    assert.equal(result.errors[0].code, code);
    assert.equal(result.value, null);
    return result;
  };
  invalid({ title: '   ', body: 'hi' }, 'invalid_title');
  invalid({ title: 'x', body: '   ' }, 'invalid_body');
  invalid({ title: 'x', body: 'Hi {{missing}}', variables: [] }, 'undeclared_variable');
  invalid({ title: 'x', body: 'Hi {{bad name}}' }, 'malformed_placeholder');
  invalid({ title: 'Title {{bad name}}', body: 'hi' }, 'malformed_placeholder');
  invalid({ title: 'x', body: 'Hi {{a}}', variables: ['a', 'a'] }, 'invalid_variables');
  invalid({ title: 'x', body: 'Hi {{a}}', variables: [{ name: 'a', required: 'yes' }] }, 'invalid_variables');
  invalid({ title: 'x', body: 'Hi {{a}}', variables: [{ name: 'a', label: 42 }] }, 'invalid_variables');
  invalid({ title: 'x', body: 'hi', category: 'not valid!' }, 'invalid_category');
  invalid({ title: 'x', body: 'hi', tags: [42] }, 'invalid_tags');
  invalid({ title: 'x', body: 'hi', aliases: ['a'.repeat(121)] }, 'invalid_aliases');
  invalid({ title: 'x'.repeat(161), body: 'hi' }, 'invalid_title');

  assert.equal(validatePromptTemplateContent(null).ok, false);

  const lib = createPromptLibrary({ now: NOW, builtins: false });
  assertCode(() => lib.createTemplate({ ...OWNER, title: ' ', body: 'hi' }), 'invalid_title');
  assertCode(() => lib.createTemplate({ ...OWNER, title: 'x', body: 'Hi {{missing}}', variables: [] }), 'undeclared_variable');
  assertCode(() => lib.createTemplate({ ...OWNER, title: 'x', body: 'Hi {{a}}', variables: ['a', 'a'] }), 'invalid_variables');
  assertCode(() => lib.createTemplate({ ...OWNER, title: 'x', body: 'hi', tags: 'not-an-array' }), 'invalid_tags');
  assert.equal(lib.listTemplates().length, 0, 'failed creation must not leave a template behind');
});

test('secret-like template content is rejected defensively without echoing the credential', () => {
  const credentialLike = ['sk', '-', 'A'.repeat(24)].join('');
  assert.deepEqual(detectPotentialSecrets(`wrapped ${credentialLike} value`), ['openai_key']);
  assert.deepEqual(detectPotentialSecrets('ordinary prompt text'), []);
  assert.deepEqual(detectPotentialSecrets(null), []);

  const validation = validatePromptTemplateContent({
    title: 'Use a credential',
    body: `The key is ${credentialLike}`,
  });
  assert.equal(validation.ok, false);
  assert.equal(validation.errors[0].code, 'potential_secret');
  assert.equal(JSON.stringify(validation).includes(credentialLike), false);
  assert.equal(JSON.stringify(validation).includes('openai_key'), true);

  const lib = createPromptLibrary({ now: NOW, builtins: false });
  let thrown = null;
  try {
    lib.createTemplate({ ...OWNER, title: 'Use a credential', body: `The key is ${credentialLike}` });
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof PromptLibraryError);
  assert.equal(thrown.code, 'potential_secret');
  assert.equal(thrown.message.includes(credentialLike), false);
  assert.deepEqual(thrown.details.kinds, ['openai_key']);
  assert.equal(lib.listTemplates().length, 0);
});

/* ------------------------------------------------------------------------- */
/* Rendering                                                                 */
/* ------------------------------------------------------------------------- */

test('render substitutes title and body literally once, applies defaults, reports unknowns and never executes', () => {
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  const template = lib.createTemplate({
    templateId: 'tpl-render',
    ...OWNER,
    title: 'Draft {{kind}}',
    body: 'Hello {{name}},\nUse {{snippet}} then {{optional}}.',
    variables: [
      { name: 'kind', label: 'Kind' },
      { name: 'name', label: 'Name' },
      { name: 'snippet', label: 'Snippet' },
      { name: 'optional', label: 'Optional', required: false, defaultValue: 'nothing else' },
    ],
    category: 'writing',
    tags: ['render'],
    aliases: ['literal render'],
  });

  const snippet = 'A $& B {{name}} C `${process.exit(1)}` ${1 + 1}';
  const values = { kind: 'note', name: 'Avery', snippet, extra: 'ignored' };
  const valuesBefore = JSON.stringify(values);
  const result = renderPromptTemplate(template, values);

  assert.equal(result.schema, PROMPT_RENDER_SCHEMA);
  assert.equal(result.ok, true);
  assert.equal(result.preview, true);
  assert.equal(result.executed, false);
  assert.equal(result.title, 'Draft note');
  assert.equal(result.text, `Hello Avery,\nUse ${snippet} then nothing else.`);
  // The rendered value is inserted verbatim: `$&`, {{placeholders}}, backticks
  // and expression-looking text are NOT interpreted or re-expanded.
  assert.ok(result.text.includes('A $& B {{name}} C'));
  assert.ok(result.text.includes('${1 + 1}'));
  assert.equal(result.text.match(/Avery/g).length, 1);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.variables.used, ['kind', 'name', 'snippet', 'optional']);
  assert.deepEqual(result.variables.missing, []);
  assert.deepEqual(result.variables.unused, []);
  assert.deepEqual(result.variables.unknown, ['extra']);
  assert.equal(JSON.stringify(values), valuesBefore, 'render must not mutate values');
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.variables));

  // Template view, version object and raw content object are all accepted.
  assert.equal(renderPromptTemplate(template.currentVersion, values).text, result.text);
  assert.equal(renderPromptTemplate({ ...baseContent(), variables: ['topic', 'audience'] }, { topic: 'T', audience: 'A' }).ok, true);

  // A value that is an object is rejected without calling its methods.
  let executed = false;
  const hostile = {
    toString() {
      executed = true;
      throw new Error('must not run');
    },
  };
  const bad = renderPromptTemplate(template, { kind: 'note', name: hostile, snippet: 'safe' });
  assert.equal(bad.ok, false);
  assert.equal(bad.text, null);
  assert.equal(executed, false);
  assert.ok(bad.errors.some((error) => error.code === 'invalid_variable_value' && error.variable === 'name'));

  // Optional values may be explicitly empty; required ones may not.
  const optionalEmpty = renderPromptTemplate(template, { kind: 'note', name: 'A', snippet: 's', optional: '' });
  assert.equal(optionalEmpty.ok, true);
  assert.equal(optionalEmpty.text, 'Hello A,\nUse s then .');
  const requiredEmpty = renderPromptTemplate(template, { kind: ' ', name: 'A', snippet: 's' });
  assert.equal(requiredEmpty.ok, false);
  assert.deepEqual(requiredEmpty.variables.missing, ['kind']);
  assert.equal(requiredEmpty.text, null);

  const tooLong = renderPromptTemplate(template, {
    kind: 'note',
    name: 'A',
    snippet: 's',
    optional: 'x'.repeat(PROMPT_LIBRARY_LIMITS.maxVariableValueChars + 1),
  });
  assert.equal(tooLong.ok, false);
  assert.ok(tooLong.errors.some((error) => error.code === 'variable_value_too_long'));
});

test('render reports missing required variables honestly and strict mode throws render_failed', () => {
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  const template = lib.createTemplate({
    templateId: 'tpl-missing',
    ...OWNER,
    ...baseContent(),
  });
  const missing = renderPromptTemplate(template, {});
  assert.equal(missing.ok, false);
  assert.equal(missing.title, null);
  assert.equal(missing.text, null);
  assert.equal(missing.preview, true);
  assert.equal(missing.executed, false);
  assert.deepEqual(missing.variables.missing, ['topic', 'audience'].filter((name) => name === 'topic'));
  assert.ok(missing.variables.used.includes('topic'));
  assert.ok(missing.variables.used.includes('audience'));
  assert.ok(missing.errors.every((error) => error.code === 'missing_variable'));
  assert.ok(missing.errors.some((error) => error.variable === 'topic'));
  // The default fills `audience`, so it is not missing.
  assert.equal(missing.variables.missing.includes('audience'), false);

  assertCode(() => renderPromptTemplate(template, {}, { strict: true }), 'render_failed');
  try {
    renderPromptTemplate(template, {}, { strict: true });
  } catch (error) {
    assert.equal(error.code, 'render_failed');
    assert.ok(Array.isArray(error.details.errors));
    assert.ok(error.details.missingVariables.includes('topic'));
  }

  // Preview helper is always non-strict: it returns an honest ok:false result.
  const preview = previewPromptTemplate(template, {});
  assert.equal(preview.ok, false);
  assert.equal(preview.text, null);

  // Render options that are not an object fail closed.
  assertCode(() => renderPromptTemplate(template, {}, 'strict'), 'invalid_options');

  // A partial render never invents missing content.
  const partial = renderPromptTemplate(template, { topic: 'alpha' });
  assert.equal(partial.ok, true);
  assert.equal(partial.text, 'Explain alpha for the reviewer.');
});

/* ------------------------------------------------------------------------- */
/* Immutable versions and diff                                               */
/* ------------------------------------------------------------------------- */

test('versions are immutable content-addressed records created from the injected clock', () => {
  const clock = steppingClock('2026-12-23T01:00:00.000Z', 60000);
  const lib = createPromptLibrary({ clock, builtins: false });
  const createdCalls = clock.calls();
  const created = lib.createTemplate({ templateId: 'tpl-versions', ...OWNER, ...baseContent() });
  assert.equal(clock.calls(), createdCalls + 1, 'createTemplate must read the injected clock exactly once');
  const v1 = created.currentVersion;
  assert.equal(v1.versionNumber, 1);
  assert.equal(v1.parentVersionId, null);
  assert.equal(v1.origin, 'create');
  assert.equal(v1.createdAt, '2026-12-23T01:00:00.000Z');
  assert.equal(created.createdAt, v1.createdAt);
  assert.match(v1.contentHash, /^[0-9a-f]{64}$/);
  assert.equal(v1.contentHash, computePromptContentHash(v1));
  assert.equal(verifyPromptVersionContentHash(v1), true);

  const editedCalls = clock.calls();
  const edited = lib.editTemplate(
    'tpl-versions',
    { body: 'Explain {{topic}} for {{audience}} with concrete examples.' },
    { by: 'owner-2', message: 'Add examples.' },
  );
  assert.equal(clock.calls(), editedCalls + 1, 'editTemplate must read the injected clock exactly once');
  const v2 = edited.currentVersion;
  assert.equal(v2.versionNumber, 2);
  assert.equal(v2.parentVersionId, v1.versionId);
  assert.equal(v2.origin, 'edit');
  assert.equal(v2.createdAt, '2026-12-23T01:01:00.000Z');
  assert.equal(v2.createdBy, 'owner-2');
  assert.equal(v2.message, 'Add examples.');
  assert.notEqual(v2.versionId, v1.versionId);
  assert.notEqual(v2.contentHash, v1.contentHash);
  assert.equal(edited.currentVersionId, v2.versionId);
  assert.equal(edited.versionCount, 2);
  assert.equal(edited.updatedAt, v2.createdAt);
  assert.equal(edited.updatedBy, 'owner-2');

  // Version 1 is unchanged and frozen; history is append-only.
  const history = lib.history('tpl-versions');
  assert.equal(history.length, 2);
  assert.equal(history[0].versionId, v1.versionId);
  assert.equal(history[0].body, 'Explain {{topic}} for {{audience}}.');
  assert.equal(history[0].contentHash, v1.contentHash);
  assert.equal(verifyPromptVersionContentHash(history[0]), true);
  assert.ok(Object.isFrozen(history));
  assert.ok(Object.isFrozen(history[0]));
  assert.ok(Object.isFrozen(history[0].variables));
  assert.equal(lib.getVersion(v1.versionId).body, 'Explain {{topic}} for {{audience}}.');

  // Changing a copy invalidates its content hash: content address is verifiable.
  const tampered = JSON.parse(JSON.stringify(v1));
  tampered.body += ' extra';
  assert.equal(verifyPromptVersionContentHash(tampered), false);
  assert.equal(diffPromptVersions(v1, v1).identical, true);

  // A second identical run with the same injected clock derives identical ids.
  const twinClock = steppingClock('2026-12-23T01:00:00.000Z', 60000);
  const twin = createPromptLibrary({ clock: twinClock, builtins: false });
  const twinCreated = twin.createTemplate({ templateId: 'tpl-versions', ...OWNER, ...baseContent() });
  twin.editTemplate('tpl-versions', { body: 'Explain {{topic}} for {{audience}} with concrete examples.' }, { by: 'owner-2', message: 'Add examples.' });
  assert.equal(twinCreated.currentVersion.versionId, v1.versionId);
  assert.deepEqual(twin.snapshot(), lib.snapshot());

  // An unknown patch field fails closed; missing ids fail closed.
  assertCode(() => lib.editTemplate('tpl-versions', { nonsense: true }), 'invalid_patch');
  assertCode(() => lib.editTemplate('missing-template', {}), 'template_not_found');
  assertCode(() => lib.compareVersions('missing-version', v1.versionId), 'version_not_found');
});

test('diff reports field changes and a deterministic body line diff', () => {
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  const created = lib.createTemplate({
    templateId: 'tpl-diff',
    ...OWNER,
    title: 'Plan {{x}}',
    body: 'Line one\nLine two\nLine three',
    variables: [{ name: 'x', example: 'A' }],
    category: 'planning',
    tags: ['a', 'b'],
    aliases: ['old alias'],
  });
  const v1 = created.currentVersion;
  const edited = lib.editTemplate(
    'tpl-diff',
    {
      title: 'Plan {{x}} v2',
      body: 'Line one\nLine TWO\nLine three\nLine four',
      variables: [{ name: 'x', example: 'A' }, { name: 'y', label: 'Why', required: false }],
      category: 'writing',
      tags: ['b', 'c'],
      aliases: ['old alias', 'new alias'],
    },
    { by: 'owner-1', message: 'Rewrite.' },
  );
  const v2 = edited.currentVersion;

  const diff = lib.compareVersions(v1.versionId, v2.versionId);
  assert.equal(diff.schema, PROMPT_DIFF_SCHEMA);
  assert.equal(diff.identical, false);
  assert.deepEqual(diff.changedFields, ['title', 'body', 'variables', 'category', 'tags', 'aliases']);
  assert.deepEqual(diff.from, {
    versionId: v1.versionId,
    templateId: 'tpl-diff',
    versionNumber: 1,
    contentHash: v1.contentHash,
    createdAt: v1.createdAt,
  });
  assert.equal(diff.to.versionId, v2.versionId);

  assert.equal(diff.fields.title.changed, true);
  assert.equal(diff.fields.title.from, 'Plan {{x}}');
  assert.equal(diff.fields.title.to, 'Plan {{x}} v2');
  assert.equal(diff.fields.category.changed, true);

  const ops = diff.fields.body.ops;
  assert.equal(diff.fields.body.changed, true);
  assert.ok(ops.some((op) => op.op === 'delete' && op.text === 'Line two' && op.fromLine === 2));
  assert.ok(ops.some((op) => op.op === 'insert' && op.text === 'Line TWO' && op.toLine === 2));
  assert.ok(ops.some((op) => op.op === 'insert' && op.text === 'Line four' && op.toLine === 4));
  assert.ok(ops.some((op) => op.op === 'equal' && op.text === 'Line one' && op.fromLine === 1 && op.toLine === 1));
  assert.equal(diff.fields.body.stats.added, 2);
  assert.equal(diff.fields.body.stats.removed, 1);
  assert.equal(diff.stats.addedLines, 2);
  assert.equal(diff.stats.removedLines, 1);
  assert.equal(diff.stats.changedFields, 6);

  assert.equal(diff.fields.variables.changed, true);
  assert.deepEqual(diff.fields.variables.added.map((definition) => definition.name), ['y']);
  assert.deepEqual(diff.fields.variables.removed, []);
  assert.deepEqual(diff.fields.variables.changedDefinitions, []);
  assert.deepEqual(diff.fields.tags.added, ['c']);
  assert.deepEqual(diff.fields.tags.removed, ['a']);
  assert.deepEqual(diff.fields.aliases.added, ['new alias']);
  assert.deepEqual(diff.fields.aliases.removed, []);

  assert.match(diff.summary, /title, body, variables, category, tags, aliases changed/);
  assert.ok(Object.isFrozen(diff));
  assert.ok(Object.isFrozen(diff.fields.body.ops[0]));

  const same = lib.compareVersions(v1.versionId, v1.versionId);
  assert.equal(same.identical, true);
  assert.deepEqual(same.changedFields, []);
  assert.deepEqual(same.stats, { changedFields: 0, addedLines: 0, removedLines: 0, unchangedLines: 3 });
  assert.equal(same.summary, 'No content changes.');
  assert.ok(same.fields.body.ops.every((op) => op.op === 'equal'));

  // Body-only edit reports only the body.
  const bodyOnly = lib.editTemplate('tpl-diff', { body: 'Line one\nLine TWO\nLine three\nLine four\nLine five' });
  const bodyDiff = lib.compareVersions(v2.versionId, bodyOnly.currentVersion.versionId);
  assert.deepEqual(bodyDiff.changedFields, ['body']);
  assert.equal(bodyDiff.fields.body.stats.added, 1);
  assert.equal(bodyDiff.stats.changedFields, 1);

  // The pure diff helper also accepts content-only version-like objects.
  const contentDiff = diffPromptVersions(
    { title: 'A', body: 'x', variables: [], category: 'general', tags: [], aliases: [] },
    { title: 'B', body: 'x', variables: [], category: 'general', tags: [], aliases: [] },
  );
  assert.deepEqual(contentDiff.changedFields, ['title']);
  assert.equal(contentDiff.from.versionId, null);

  assertCode(() => diffPromptVersions(null, v1), 'invalid_version');
  assertCode(() => lib.compareVersions(v1.versionId, 'nope'), 'version_not_found');
});

/* ------------------------------------------------------------------------- */
/* Restore, branch, fork                                                     */
/* ------------------------------------------------------------------------- */

test('restore older version appends a new revision; no existing version is rewritten', () => {
  const clock = steppingClock();
  const lib = createPromptLibrary({ clock, builtins: false });
  let view = lib.createTemplate({ templateId: 'tpl-restore', ...OWNER, ...baseContent() });
  const v1 = view.currentVersion;
  view = lib.editTemplate('tpl-restore', { body: 'Second body for {{topic}} and {{audience}}.' }, { message: 'second' });
  const v2 = view.currentVersion;
  view = lib.editTemplate('tpl-restore', { title: 'Third title {{topic}}', body: 'Third body for {{topic}}.' }, { message: 'third' });
  const v3 = view.currentVersion;
  const before = lib.history('tpl-restore').map((version) => JSON.stringify(version));

  const restoredView = lib.restoreVersion('tpl-restore', v1.versionId, {
    by: 'owner-1',
    message: 'Roll back to the original wording.',
  });
  const v4 = restoredView.currentVersion;
  assert.equal(v4.versionNumber, 4);
  assert.equal(v4.origin, 'restore');
  assert.equal(v4.parentVersionId, v3.versionId);
  assert.equal(v4.restoredFromVersionId, v1.versionId);
  assert.equal(v4.contentHash, v1.contentHash);
  assert.equal(v4.title, v1.title);
  assert.equal(v4.body, v1.body);
  assert.deepEqual(v4.variables, v1.variables);
  assert.equal(v4.createdBy, 'owner-1');
  assert.equal(v4.message, 'Roll back to the original wording.');
  assert.equal(restoredView.currentVersionId, v4.versionId);
  assert.equal(restoredView.versionCount, 4);

  const history = lib.history('tpl-restore');
  assert.deepEqual(history.map((version) => version.versionId), [v1.versionId, v2.versionId, v3.versionId, v4.versionId]);
  assert.deepEqual(history.slice(0, 3).map((version) => JSON.stringify(version)), before);
  assert.notEqual(v4.versionId, v1.versionId, 'restore must create a new version id');
  assert.equal(lib.getVersion(v1.versionId).contentHash, v1.contentHash);
  assert.equal(verifyPromptVersionContentHash(v4), true);

  const tree = lib.versionTree('tpl-restore');
  assert.equal(tree.schema, PROMPT_TREE_SCHEMA);
  assert.equal(tree.currentVersionId, v4.versionId);
  assert.deepEqual(tree.edges.map((edge) => edge.kind), ['edit', 'edit', 'restore']);
  assert.equal(tree.nodes.find((node) => node.versionId === v4.versionId).isLeaf, true);
  assert.equal(tree.nodes.find((node) => node.versionId === v4.versionId).isCurrent, true);
  assert.deepEqual(tree.leafVersionIds, [v4.versionId]);
  assert.equal(tree.rootVersionIds.length, 1);
  assert.equal(tree.rootVersionIds[0], v1.versionId);

  // Restoring a built-in is refused the same way as editing it.
  const withBuiltins = createPromptLibrary({ now: NOW });
  const builtin = withBuiltins.getTemplate('builtin.summarize');
  assertCode(
    () => withBuiltins.restoreVersion('builtin.summarize', builtin.currentVersion.versionId),
    'builtin_read_only',
  );
  assertCode(() => lib.restoreVersion('tpl-restore', 'missing-version'), 'version_not_found');
});

test('branching from an older version preserves parent lineage; forks create new templates with lineage', () => {
  const clock = steppingClock();
  const lib = createPromptLibrary({ clock, builtins: false });
  let view = lib.createTemplate({ templateId: 'tpl-branch', ...OWNER, ...baseContent() });
  const v1 = view.currentVersion;
  view = lib.editTemplate('tpl-branch', { title: 'Mainline {{topic}}' }, { message: 'mainline' });
  const v2 = view.currentVersion;
  const branched = lib.branchVersion(
    'tpl-branch',
    v1.versionId,
    { title: 'Branch {{topic}}', body: 'Branch says {{topic}} for {{audience}}.' },
    { by: 'owner-1', message: 'branch from v1' },
  );
  const v3 = branched.currentVersion;

  assert.equal(v3.versionNumber, 3);
  assert.equal(v3.origin, 'branch');
  assert.equal(v3.parentVersionId, v1.versionId);
  assert.equal(branched.currentVersionId, v3.versionId);
  assert.equal(branched.versionCount, 3);
  assert.deepEqual(lib.history('tpl-branch').map((version) => version.versionId), [v1.versionId, v2.versionId, v3.versionId]);
  // The earlier branch (v2) is still present and untouched.
  assert.equal(lib.getVersion(v2.versionId).title, 'Mainline {{topic}}');
  assert.deepEqual(
    lib.lineage(v3.versionId).map((entry) => entry.versionId),
    [v1.versionId, v3.versionId],
  );
  const tree = lib.versionTree('tpl-branch');
  assert.deepEqual(tree.rootVersionIds, [v1.versionId]);
  assert.deepEqual([...tree.leafVersionIds].sort(), [v2.versionId, v3.versionId].sort());
  assert.deepEqual(tree.edges.map((edge) => edge.kind).sort(), ['branch', 'edit']);
  assert.equal(tree.nodes.find((node) => node.versionId === v2.versionId).isCurrent, false);
  assert.equal(tree.nodes.find((node) => node.versionId === v3.versionId).isCurrent, true);

  // Branching from a version of a different template is rejected.
  const other = lib.createTemplate({ templateId: 'tpl-other', ...OWNER, ...baseContent() });
  assertCode(() => lib.branchVersion('tpl-branch', other.currentVersionId, {}), 'version_template_mismatch');

  // Fork = new owner template whose version 1 keeps a cross-template parent.
  const forked = lib.forkTemplate(
    'tpl-branch',
    v2.versionId,
    { templateId: 'tpl-fork', workspaceId: 'ws-b', ownerId: 'owner-2', title: 'Forked {{topic}}' },
    { by: 'owner-2', message: 'fork from v2' },
  );
  const forkVersion = forked.currentVersion;
  assert.equal(forked.templateId, 'tpl-fork');
  assert.equal(forked.builtin, false);
  assert.equal(forked.workspaceId, 'ws-b');
  assert.equal(forked.ownerId, 'owner-2');
  assert.deepEqual(forked.forkedFrom, { templateId: 'tpl-branch', versionId: v2.versionId });
  assert.equal(forkVersion.versionNumber, 1);
  assert.equal(forkVersion.origin, 'fork');
  assert.equal(forkVersion.parentVersionId, v2.versionId);
  assert.deepEqual(forkVersion.forkedFrom, forked.forkedFrom);
  assert.equal(forkVersion.title, 'Forked {{topic}}');
  assert.equal(forkVersion.body, v2.body);
  assert.deepEqual(
    lib.lineage(forkVersion.versionId).map((entry) => entry.versionId),
    [v1.versionId, v2.versionId, forkVersion.versionId],
  );
  const forkTree = lib.versionTree('tpl-fork');
  assert.deepEqual(forkTree.rootVersionIds, [forkVersion.versionId]);
  assert.equal(forkTree.nodes[0].externalParentVersionId, v2.versionId);
  assert.equal(forkTree.nodes[0].isLeaf, true);
  assert.equal(forkTree.edges.length, 0);

  // Same-id fork, cross-template source versions and unknown ids fail closed.
  assertCode(
    () => lib.forkTemplate('tpl-branch', v1.versionId, { templateId: 'tpl-fork', workspaceId: 'ws-b', ownerId: 'owner-2' }),
    'duplicate_template_id',
  );
  assertCode(() => lib.forkTemplate('tpl-fork', v2.versionId, { workspaceId: 'ws-b', ownerId: 'owner-2' }), 'version_template_mismatch');
  assertCode(() => lib.lineage('missing-version'), 'version_not_found');
  assertCode(() => lib.versionTree('missing-template'), 'template_not_found');
});

/* ------------------------------------------------------------------------- */
/* Search                                                                    */
/* ------------------------------------------------------------------------- */

test('search covers English title, body, tags and aliases with reasons and deterministic order', () => {
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  lib.createTemplate({
    templateId: 'tpl-alpha',
    ...OWNER,
    title: 'Quarterly roadmap summary',
    body: 'Write a concise recap for reviewers.',
    variables: [],
    category: 'writing',
    tags: ['summary', 'planning'],
    aliases: ['executive digest'],
  });
  lib.createTemplate({
    templateId: 'tpl-beta',
    ...OWNER,
    title: 'Release checklist',
    body: 'Verify the summarized changes before tagging.',
    variables: [],
    category: 'engineering',
    tags: ['release', 'triage'],
    aliases: ['ship list'],
  });
  lib.createTemplate({
    templateId: 'tpl-gamma',
    ...OWNER,
    title: 'Team update',
    body: 'Post the status note.',
    variables: [],
    category: 'communication',
    tags: ['digest'],
    aliases: ['quarterly digest'],
  });

  const scope = { authorizedWorkspaceIds: ['ws-a'] };
  const title = lib.search('quarterly roadmap', scope);
  assert.equal(title.schema, PROMPT_SEARCH_SCHEMA);
  assert.equal(title.total, 1);
  assert.equal(title.results[0].templateId, 'tpl-alpha');
  assert.equal(title.results[0].rank, 1);
  assert.ok(title.results[0].matchedFields.includes('title'));
  assert.deepEqual(title.results[0].matchedTokens, [
    { token: 'quarterly', field: 'title', kind: 'exact', distance: 0 },
    { token: 'roadmap', field: 'title', kind: 'exact', distance: 0 },
  ]);
  assert.deepEqual(title.scope, {
    authorizedWorkspaceIds: ['ws-a'],
    workspaceId: null,
    includeBuiltin: true,
    denied: false,
  });
  assert.deepEqual(title.filters, { category: [], tags: [], limit: 20 });
  assert.equal(title.reason, null);

  const byAlias = lib.search('executive', scope);
  assert.equal(byAlias.total, 1);
  assert.equal(byAlias.results[0].templateId, 'tpl-alpha');
  assert.deepEqual(byAlias.results[0].matchedFields, ['aliases']);

  const byBody = lib.search('tagging', scope);
  assert.equal(byBody.total, 1);
  assert.equal(byBody.results[0].templateId, 'tpl-beta');
  assert.deepEqual(byBody.results[0].matchedFields, ['body']);
  assert.equal(byBody.results[0].matchedTokens[0].kind, 'exact');

  const byTag = lib.search('triage', scope);
  assert.equal(byTag.total, 1);
  assert.equal(byTag.results[0].templateId, 'tpl-beta');
  assert.deepEqual(byTag.results[0].matchedFields, ['tags']);

  const aliasPhrase = lib.search('ship list', scope);
  assert.equal(aliasPhrase.total, 1);
  assert.equal(aliasPhrase.results[0].templateId, 'tpl-beta');
  assert.deepEqual(aliasPhrase.results[0].matchedFields, ['aliases']);

  // Deterministic order and scoring: identical calls are deep-equal.
  assert.deepEqual(lib.search('quarterly roadmap', scope), title);
  assert.ok(title.results.every((result) => result.score > 0));

  // Category and tag filters narrow the matched set; total reflects all matches.
  const engineering = lib.search('the', { ...scope, category: 'ENGINEERING' });
  assert.equal(engineering.total, 1);
  assert.equal(engineering.results[0].templateId, 'tpl-beta');
  assert.deepEqual(engineering.filters.category, ['engineering']);

  const tagFiltered = lib.search('quarterly', { ...scope, tags: ['summary', 'planning'] });
  assert.equal(tagFiltered.total, 1);
  assert.equal(tagFiltered.results[0].templateId, 'tpl-alpha');

  const limited = lib.search('the', { ...scope, limit: 1 });
  assert.equal(limited.limit, 1);
  assert.equal(limited.results.length, 1);
  assert.ok(limited.total >= 2, 'total counts all in-scope matches before the limit');

  const overLimit = lib.search('the', { ...scope, limit: 999 });
  assert.equal(overLimit.limit, PROMPT_LIBRARY_LIMITS.maxSearchLimit);

  // Empty or whitespace-only query returns nothing and identifies the reason.
  const blank = lib.search('   ', scope);
  assert.equal(blank.total, 0);
  assert.deepEqual(blank.results, []);
  assert.equal(blank.reason, 'empty_query');
  assert.deepEqual(blank.tokens, []);
  assert.deepEqual(blank.facets.categories.map((row) => row.value), ['communication', 'engineering', 'writing']);

  // Results never expose the full body, only the bounded preview.
  assert.equal('body' in title.results[0], false);
  assert.ok(Object.isFrozen(title));
  assert.ok(Object.isFrozen(title.results[0]));
  assert.ok(Object.isFrozen(title.facets.tags[0]));

  // A library with built-ins includes them in an authorized scope.
  const withBuiltins = createPromptLibrary({ now: NOW });
  const builtinMatches = withBuiltins.search('summarize', scope);
  assert.ok(builtinMatches.results.some((result) => result.templateId === 'builtin.summarize'));
  assert.equal(withBuiltins.search('summarize', { ...scope, includeBuiltin: false }).total, 0);
});

test('search normalizes Arabic diacritics, alef forms, ta marbuta and light prefixes', () => {
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  lib.createTemplate({
    templateId: 'tpl-ar',
    ...OWNER,
    title: 'مراجعة الكود',
    body: 'راجع التغييرات واذكر المخاطر.',
    variables: [],
    category: 'engineering',
    tags: ['مراجعة'],
    aliases: ['تدقيق الكود'],
  });
  lib.createTemplate({
    templateId: 'tpl-ar-plan',
    ...OWNER,
    title: 'خطة إطلاق المنتج',
    body: 'اكتب خطوات الإطلاق.',
    variables: [],
    category: 'planning',
    tags: ['تخطيط'],
    aliases: ['خطة العمل'],
  });
  const scope = { authorizedWorkspaceIds: ['ws-a'] };

  assert.equal(normalizePromptSearchText('أَحْمَد'), normalizePromptSearchText('احمد'));
  assert.equal(normalizePromptSearchText('إطلاق'), 'اطلاق');
  assert.equal(normalizePromptSearchText('مُرَاجَعَةُ'), 'مراجعه');
  assert.deepEqual(tokenizePromptSearchText('مراجعة، الكود'), ['مراجعه', 'الكود']);
  assert.deepEqual(tokenizePromptSearchText('  '), []);

  // Diacritics + ta marbuta: query "مُرَاجَعَةُ الكود" → "مراجعه الكود".
  const vocalized = lib.search('مُرَاجَعَةُ الكود', scope);
  assert.equal(vocalized.total, 1);
  assert.equal(vocalized.results[0].templateId, 'tpl-ar');
  assert.equal(vocalized.normalizedQuery, 'مراجعه الكود');
  assert.ok(vocalized.results[0].matchedFields.includes('title'));
  assert.ok(vocalized.results[0].matchedTokens.every((match) => match.kind === 'exact'));
  assert.ok(vocalized.results[0].matchedTokens.every((match) => match.field === 'title'));

  // Alef hamza below + shadda normalize to plain alef / no mark.
  const hamza = lib.search('خطّة اطلاق المنتج', scope);
  assert.equal(hamza.total, 1);
  assert.equal(hamza.results[0].templateId, 'tpl-ar-plan');
  assert.equal(hamza.normalizedQuery, 'خطه اطلاق المنتج');

  // Alias-only Arabic query.
  const alias = lib.search('تدقيق الكود', scope);
  assert.equal(alias.total, 1);
  assert.equal(alias.results[0].templateId, 'tpl-ar');
  assert.ok(alias.results[0].matchedFields.includes('aliases'));

  // Arabic typo: missing alef (مرجعه vs مراجعه) is one edit and still matches.
  const typo = lib.search('مرجعه الكود', scope);
  assert.equal(typo.total, 1);
  assert.equal(typo.results[0].templateId, 'tpl-ar');
  assert.equal(typo.results[0].matchedTokens[0].kind, 'typo');
  assert.equal(typo.results[0].matchedTokens[0].distance, 1);

  // Definite article: query without "ال" still reaches the token that has it.
  const bare = lib.search('كود', scope);
  assert.equal(bare.total, 1);
  assert.equal(bare.results[0].templateId, 'tpl-ar');
  assert.ok(bare.results[0].matchedTokens[0].kind === 'exact' || bare.results[0].matchedTokens[0].kind === 'prefix');

  const none = lib.search('كلمات غير موجودة هنا', scope);
  assert.equal(none.total, 0);
});

test('search tolerates bounded English typos and transpositions but rejects distant gibberish', () => {
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  lib.createTemplate({
    templateId: 'tpl-summary',
    ...OWNER,
    title: 'Summarize a project report',
    body: 'Produce a short recap.',
    variables: [],
    category: 'writing',
    tags: ['summary'],
    aliases: [],
  });
  lib.createTemplate({
    templateId: 'tpl-review',
    ...OWNER,
    title: 'Review a deployment checklist',
    body: 'Check every step.',
    variables: [],
    category: 'engineering',
    tags: ['review'],
    aliases: [],
  });
  const scope = { authorizedWorkspaceIds: ['ws-a'] };

  const droppedLetter = lib.search('summrise', scope);
  assert.equal(droppedLetter.total, 1);
  assert.equal(droppedLetter.results[0].templateId, 'tpl-summary');
  assert.equal(droppedLetter.results[0].matchedTokens[0].kind, 'typo');
  assert.ok(droppedLetter.results[0].matchedTokens[0].distance <= 2);

  const transposition = lib.search('reveiw', scope);
  assert.equal(transposition.total, 1);
  assert.equal(transposition.results[0].templateId, 'tpl-review');
  assert.equal(transposition.results[0].matchedTokens[0].kind, 'typo');
  assert.equal(transposition.results[0].matchedTokens[0].distance, 1);

  const checklistTypo = lib.search('checklst', scope);
  assert.equal(checklistTypo.total, 1);
  assert.equal(checklistTypo.results[0].templateId, 'tpl-review');

  const prefix = lib.search('deploym', scope);
  assert.equal(prefix.total, 1);
  assert.equal(prefix.results[0].templateId, 'tpl-review');
  assert.equal(prefix.results[0].matchedTokens[0].kind, 'prefix');

  const exact = lib.search('summarize', scope);
  assert.equal(exact.total, 1);
  assert.equal(exact.results[0].matchedTokens[0].kind, 'exact');

  // Short query tokens only match exactly; distant gibberish matches nothing.
  assert.equal(lib.search('zzzzzzzzzz', scope).total, 0);
  assert.equal(lib.search('qq', scope).total, 0);
});

test('search authorizes by workspace before scoring, totals, facets, list and lookup', () => {
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  lib.createTemplate({
    templateId: 'tpl-open-a',
    workspaceId: 'ws-a',
    ownerId: 'owner-a',
    title: 'Alpha launch note',
    body: 'Check the authorized checklist.',
    variables: [],
    category: 'writing',
    tags: ['public-tag'],
    aliases: ['shared alias'],
  });
  lib.createTemplate({
    templateId: 'tpl-secret-b',
    workspaceId: 'ws-b',
    ownerId: 'owner-b',
    title: 'Unicorn zephyr secret',
    body: 'Confidential body phrase for unicorn.',
    variables: [],
    category: 'secretcat',
    tags: ['secret-tag'],
    aliases: ['hidden alias', 'zephyr unicorn'],
  });

  const allowed = lib.search('unicorn', { authorizedWorkspaceIds: ['ws-a'] });
  assert.equal(allowed.total, 0);
  assert.deepEqual(allowed.results, []);
  assert.equal(allowed.scope.denied, false);
  assert.deepEqual(allowed.facets.categories.map((row) => row.value), ['writing']);
  assert.deepEqual(allowed.facets.tags.map((row) => row.value), ['public-tag']);
  assert.equal(JSON.stringify(allowed).includes('Unicorn'), false);
  assert.equal(JSON.stringify(allowed).includes('Confidential'), false);

  // Facets on an empty query are still derived from the authorized scope only.
  const blank = lib.search('', { authorizedWorkspaceIds: ['ws-a'] });
  assert.equal(blank.reason, 'empty_query');
  assert.equal(blank.facets.categories.some((row) => row.value === 'secretcat'), false);
  assert.equal(blank.facets.tags.some((row) => row.value === 'secret-tag'), false);

  // Asking for an unauthorized workspace filter is denied with no content.
  const denied = lib.search('unicorn', { authorizedWorkspaceIds: ['ws-a'], workspaceId: 'ws-b' });
  assert.equal(denied.scope.denied, true);
  assert.equal(denied.reason, 'workspace_not_authorized');
  assert.equal(denied.total, 0);
  assert.deepEqual(denied.results, []);
  assert.deepEqual(denied.facets, { categories: [], tags: [] });
  assert.equal(JSON.stringify(denied).includes('Unicorn'), false);

  // Authorizing ws-b finds it; authorization is symmetric and explicit.
  const allowedB = lib.search('unicorn', { authorizedWorkspaceIds: ['ws-b'] });
  assert.equal(allowedB.total, 1);
  assert.equal(allowedB.results[0].templateId, 'tpl-secret-b');
  assert.equal(allowedB.results[0].workspaceId, 'ws-b');

  // Authorization scope is mandatory and must be an array.
  assertCode(() => lib.search('unicorn'), 'authorization_scope_required');
  assertCode(() => lib.search('unicorn', { authorizedWorkspaceIds: 'ws-a' }), 'authorization_scope_required');
  assertCode(() => lib.search('unicorn', { authorizedWorkspaceIds: [42] }), 'invalid_options');

  // Lists and direct lookups honor the same authorized workspace set.
  assert.deepEqual(lib.listTemplates({ authorizedWorkspaceIds: ['ws-a'] }).map((t) => t.templateId), ['tpl-open-a']);
  assert.equal(lib.getTemplate('tpl-secret-b', { authorizedWorkspaceIds: ['ws-a'] }), null);
  const secretView = lib.getTemplate('tpl-secret-b');
  assert.equal(lib.getVersion(secretView.currentVersionId, { authorizedWorkspaceIds: ['ws-a'] }), null);
  assert.equal(lib.getVersion(secretView.currentVersionId).versionId, secretView.currentVersionId);
  assert.equal(lib.getTemplate('tpl-open-a', { authorizedWorkspaceIds: ['ws-a'] }).templateId, 'tpl-open-a');
});

test('pure search helper enforces scope and does not mutate entries', () => {
  const entries = [
    {
      templateId: 'a',
      versionId: 'va',
      workspaceId: 'ws-a',
      builtin: false,
      title: 'Zephyr notes',
      body: '',
      category: 'writing',
      tags: [],
      aliases: [],
      preview: '',
      updatedAt: NOW,
    },
    {
      templateId: 'b',
      versionId: 'vb',
      workspaceId: 'ws-b',
      builtin: false,
      title: 'Zephyr secret',
      body: '',
      category: 'writing',
      tags: ['hidden'],
      aliases: [],
      preview: '',
      updatedAt: NOW,
    },
    {
      templateId: 'builtin.x',
      versionId: 'vx',
      workspaceId: BUILTIN_WORKSPACE_ID,
      builtin: true,
      title: 'Zephyr builtin',
      body: '',
      category: 'general',
      tags: [],
      aliases: [],
      preview: '',
      updatedAt: NOW,
    },
  ];
  const before = JSON.stringify(entries);
  const result = searchPromptIndex(entries, 'zephyr', { authorizedWorkspaceIds: ['ws-a'] });
  assert.equal(result.total, 2);
  assert.deepEqual(result.results.map((row) => row.templateId), ['a', 'builtin.x']);
  assert.equal(result.facets.tags.some((row) => row.value === 'hidden'), false);
  assert.equal(JSON.stringify(entries), before);

  const noBuiltin = searchPromptIndex(entries, 'zephyr', {
    authorizedWorkspaceIds: ['ws-a'],
    includeBuiltin: false,
  });
  assert.equal(noBuiltin.total, 1);
  assert.equal(noBuiltin.results[0].templateId, 'a');

  const builtinOnly = searchPromptIndex(entries, 'zephyr', {
    authorizedWorkspaceIds: [],
    workspaceId: BUILTIN_WORKSPACE_ID,
  });
  assert.equal(builtinOnly.total, 1);
  assert.equal(builtinOnly.results[0].templateId, 'builtin.x');

  const denied = searchPromptIndex(entries, 'zephyr', { authorizedWorkspaceIds: [], workspaceId: 'ws-b' });
  assert.equal(denied.scope.denied, true);
  assert.equal(denied.total, 0);

  assertCode(() => searchPromptIndex(entries, 'zephyr', {}), 'authorization_scope_required');
  assertCode(() => searchPromptIndex('not-an-array', 'zephyr', { authorizedWorkspaceIds: [] }), 'invalid_options');
});

/* ------------------------------------------------------------------------- */
/* Drafts                                                                    */
/* ------------------------------------------------------------------------- */

test('draft autosave snapshots increment revisions and survive a JSON snapshot restart', () => {
  const clock = steppingClock('2026-12-23T02:00:00.000Z', 1000);
  const lib = createPromptLibrary({ clock, builtins: false });
  const template = lib.createTemplate({ templateId: 'tpl-draft', ...OWNER, ...baseContent() });

  const d1 = lib.autosaveDraft({
    templateId: 'tpl-draft',
    workspaceId: 'ws-a',
    ownerId: 'owner-1',
    title: 'Draft title',
    body: 'First line',
    tags: ['Writing'],
  });
  assert.equal(d1.schema, PROMPT_DRAFT_SCHEMA);
  assert.equal(d1.revision, 1);
  assert.equal(d1.createdAt, d1.savedAt);
  assert.equal(d1.baseVersionId, template.currentVersionId);
  assert.equal(d1.templateId, 'tpl-draft');
  assert.equal(d1.workspaceId, 'ws-a');
  assert.equal(d1.ownerId, 'owner-1');
  assert.equal(d1.title, 'Draft title');
  assert.deepEqual(d1.tags, ['writing']);
  assert.match(d1.draftId, /^pd_[0-9a-f]{16}$/);
  assert.match(d1.contentHash, /^[0-9a-f]{64}$/);
  assert.equal(d1.contentHash, computePromptContentHash(d1));
  assert.ok(Object.isFrozen(d1));

  const d2 = lib.autosaveDraft({
    templateId: 'tpl-draft',
    workspaceId: 'ws-a',
    ownerId: 'owner-1',
    body: 'First line\nSecond line',
    cursor: { field: 'body', offset: 10 },
  });
  assert.equal(d2.draftId, d1.draftId, 'autosave updates the same draft for this owner/template');
  assert.equal(d2.revision, 2);
  assert.equal(d2.createdAt, d1.createdAt);
  assert.notEqual(d2.savedAt, d1.savedAt);
  assert.equal(d2.title, d1.title, 'omitted draft fields keep the previous snapshot value');
  assert.equal(d2.body, 'First line\nSecond line');
  assert.deepEqual(d2.cursor, { field: 'body', offset: 10 });
  assert.notEqual(d2.contentHash, d1.contentHash);
  assert.equal(d1.body, 'First line', 'the earlier snapshot is unchanged');
  assert.deepEqual(lib.listDrafts().map((draft) => draft.draftId), [d1.draftId]);

  // Snapshot → JSON → restore: drafts, versions and content hashes all persist.
  const snapshot = lib.snapshot();
  assert.equal(snapshot.schema, PROMPT_SNAPSHOT_SCHEMA);
  assert.equal(snapshot.version, PROMPT_LIBRARY_VERSION);
  assert.ok(Object.isFrozen(snapshot));
  assert.ok(Object.isFrozen(snapshot.drafts[0]));
  assert.equal(JSON.parse(JSON.stringify(snapshot)).drafts[0].body, 'First line\nSecond line');
  const restarted = restorePromptLibrary(JSON.parse(JSON.stringify(snapshot)), { clock });

  assert.deepEqual(restarted.getDraft(d1.draftId), d2);
  assert.deepEqual(restarted.listDrafts(), [d2]);
  assert.deepEqual(restarted.listTemplates().map((t) => t.templateId), ['tpl-draft']);
  assert.equal(restarted.history('tpl-draft').length, 1);
  assert.equal(restarted.history('tpl-draft')[0].contentHash, template.currentVersion.contentHash);
  assert.deepEqual(restarted.verifyIntegrity(), { ok: true, errors: [] });

  // Draft reads respect the authorized workspace scope.
  assert.deepEqual(restarted.listDrafts({ authorizedWorkspaceIds: ['ws-a'], ownerId: 'owner-1' }), [d2]);
  assert.deepEqual(restarted.listDrafts({ authorizedWorkspaceIds: ['ws-b'] }), []);
  assert.equal(restarted.getDraft(d1.draftId, { authorizedWorkspaceIds: ['ws-b'] }), null);

  // After restart the same draft continues with revision 3 and merged content.
  const d3 = restarted.autosaveDraft({
    templateId: 'tpl-draft',
    workspaceId: 'ws-a',
    ownerId: 'owner-1',
    title: 'Changed title',
  });
  assert.equal(d3.draftId, d1.draftId);
  assert.equal(d3.revision, 3);
  assert.equal(d3.createdAt, d1.createdAt);
  assert.equal(d3.title, 'Changed title');
  assert.equal(d3.body, d2.body);
  assert.notEqual(d3.contentHash, d2.contentHash);

  // Autosave works for an incomplete new-template draft (blank fields allowed).
  const blank = restarted.autosaveDraft({ workspaceId: 'ws-a', ownerId: 'owner-1', title: '', body: '' });
  assert.equal(blank.templateId, null);
  assert.equal(blank.baseVersionId, null);
  assert.equal(blank.revision, 1);
  assert.equal(blank.title, '');
  assert.equal(blank.body, '');

  // A draft cannot be silently moved to another workspace or template.
  assertCode(
    () => restarted.autosaveDraft({ workspaceId: 'ws-b', ownerId: 'owner-1', templateId: 'tpl-draft', body: 'x' }),
    'workspace_mismatch',
  );
  assertCode(
    () => restarted.autosaveDraft({ draftId: d1.draftId, workspaceId: 'ws-a', ownerId: 'owner-2', templateId: 'tpl-draft', body: 'x' }),
    'draft_owner_mismatch',
  );
  assertCode(
    () => restarted.autosaveDraft({ draftId: d1.draftId, workspaceId: 'ws-a', ownerId: 'owner-1', templateId: null, body: 'x' }),
    'draft_template_mismatch',
  );

  // Discard is scoped and idempotent.
  assert.equal(restarted.discardDraft(d1.draftId, { authorizedWorkspaceIds: ['ws-b'] }), false);
  assert.equal(restarted.discardDraft(d1.draftId), true);
  assert.equal(restarted.getDraft(d1.draftId), null);
  assert.equal(restarted.discardDraft(d1.draftId), false);
});

/* ------------------------------------------------------------------------- */
/* Snapshot integrity, clock and purity                                      */
/* ------------------------------------------------------------------------- */

test('snapshot restore verifies content hashes and rejects tampered or malformed snapshots', () => {
  const clock = steppingClock();
  const lib = createPromptLibrary({ clock, builtins: false });
  lib.createTemplate({ templateId: 'tpl-snap', ...OWNER, ...baseContent() });
  lib.editTemplate('tpl-snap', { body: 'Changed {{topic}} for {{audience}}.' });
  lib.autosaveDraft({ templateId: 'tpl-snap', workspaceId: 'ws-a', ownerId: 'owner-1', title: 'wip', body: 'wip' });

  const good = JSON.parse(JSON.stringify(lib.snapshot()));
  const restored = restorePromptLibrary(good, { clock: steppingClock('2026-12-24T00:00:00.000Z') });
  assert.deepEqual(restored.snapshot().versions, good.versions);
  assert.deepEqual(restored.snapshot().templates, good.templates);
  assert.deepEqual(restored.snapshot().drafts, good.drafts);
  assert.equal(restored.history('tpl-snap').length, 2);
  assert.equal(restored.listTemplates().some((template) => template.builtin), false);
  assert.deepEqual(restored.verifyIntegrity(), { ok: true, errors: [] });

  const tamperedVersion = JSON.parse(JSON.stringify(good));
  tamperedVersion.versions[0].body += ' tampered';
  assertCode(() => createPromptLibrary({ now: NOW, snapshot: tamperedVersion }), 'snapshot_hash_mismatch');

  const tamperedPreview = JSON.parse(JSON.stringify(good));
  tamperedPreview.versions[0].preview = 'fake preview';
  assertCode(() => createPromptLibrary({ now: NOW, snapshot: tamperedPreview }), 'snapshot_hash_mismatch');

  const tamperedDraft = JSON.parse(JSON.stringify(good));
  tamperedDraft.drafts[0].body += ' tampered';
  assertCode(() => createPromptLibrary({ now: NOW, snapshot: tamperedDraft }), 'snapshot_hash_mismatch');

  const badSchema = JSON.parse(JSON.stringify(good));
  badSchema.schema = 'not-the-schema';
  assertCode(() => createPromptLibrary({ now: NOW, snapshot: badSchema }), 'invalid_snapshot');

  const missingVersion = JSON.parse(JSON.stringify(good));
  missingVersion.versions.splice(0, 1);
  assertCode(() => createPromptLibrary({ now: NOW, snapshot: missingVersion }), 'invalid_snapshot');

  const badCount = JSON.parse(JSON.stringify(good));
  badCount.templates[0].versionCount = 99;
  assertCode(() => createPromptLibrary({ now: NOW, snapshot: badCount }), 'invalid_snapshot');

  assertCode(() => restorePromptLibrary(null, { now: NOW }), 'invalid_snapshot');
});

test('clock is mandatory and invalid inputs fail closed with structured error codes', () => {
  assertCode(() => createPromptLibrary(), 'missing_clock');
  assertCode(() => createPromptLibrary({ now: 'not-a-date' }), 'invalid_clock');
  assertCode(() => createPromptLibrary({ now: {}, clock: 'nope' }), 'invalid_clock');

  const throwingClock = createPromptLibrary({ clock: () => { throw new Error('no time'); } });
  assertCode(() => throwingClock.createTemplate({ ...OWNER, ...baseContent() }), 'invalid_clock');
  const badReturnClock = createPromptLibrary({ clock: () => 'tomorrow' });
  assertCode(() => badReturnClock.createTemplate({ ...OWNER, ...baseContent() }), 'invalid_clock');

  const lib = createPromptLibrary({ now: NOW });
  assertCode(() => lib.createTemplate({ ...OWNER, workspaceId: BUILTIN_WORKSPACE_ID, ...baseContent() }), 'workspace_reserved');
  assertCode(() => lib.createTemplate({ ...OWNER, templateId: 'builtin.summarize', ...baseContent() }), 'duplicate_template_id');
  assertCode(() => lib.createTemplate({ ownerId: 'owner-1', ...baseContent() }), 'invalid_workspaceId');
  assertCode(() => lib.createTemplate({ workspaceId: 'ws-a', ...baseContent() }), 'invalid_ownerId');
  assertCode(() => lib.createTemplate({ ...OWNER, ...baseContent(), category: 'bad category' }), 'invalid_category');

  const made = lib.createTemplate({ templateId: 'tpl-error', ...OWNER, ...baseContent() });
  assertCode(() => lib.editTemplate('missing-template', {}), 'template_not_found');
  assertCode(() => lib.editTemplate('tpl-error', { rogue: true }), 'invalid_patch');
  assertCode(() => lib.editTemplate('tpl-error', {}, 'not-an-object'), 'invalid_options');
  assertCode(() => lib.forkTemplate('tpl-error', made.currentVersionId, { workspaceId: 'ws-b', ownerId: 'owner-2', templateId: 'tpl-error' }), 'duplicate_template_id');
  assertCode(() => lib.forkTemplate('tpl-error', 'missing-version', { workspaceId: 'ws-b', ownerId: 'owner-2' }), 'version_not_found');
  assertCode(() => lib.autosaveDraft({ workspaceId: 'ws-a' }), 'invalid_ownerId');
  assertCode(() => lib.autosaveDraft({ workspaceId: 'ws-a', ownerId: 'owner-1', templateId: 'no-such-template', body: 'x' }), 'template_not_found');

  // Read helpers return null for unknown ids instead of throwing.
  assert.equal(lib.getTemplate('missing-template'), null);
  assert.equal(lib.getVersion('missing-version'), null);
  assert.equal(lib.getDraft('missing-draft'), null);
});

test('the module is pure: no ambient clock, filesystem, network, randomness, timers or process access', () => {
  const sourcePath = fileURLToPath(new URL('../src/promptLibrary.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/Date\.now/.test(source), false);
  assert.equal(/new Date\(\s*\)/.test(source), false);
  assert.equal(/Math\.random/.test(source), false);
  assert.equal(/randomUUID/.test(source), false);
  assert.equal(/node:(fs|net|http|https|dgram|tls|child_process)/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/require\s*\(/.test(source), false);
  assert.equal(/setTimeout|setInterval/.test(source), false);
  assert.equal(/\bprocess\./.test(source), false);
  assert.equal(/\beval\s*\(|new Function/.test(source), false);
  assert.equal(/node:crypto/.test(source), true);
  const importLines = source.split('\n').filter((line) => line.startsWith('import '));
  assert.deepEqual(importLines, ["import { createHash } from 'node:crypto';"]);

  // Exact same call sequence + injected clock → identical snapshot/ids/results.
  function build() {
    const clock = steppingClock();
    const lib = createPromptLibrary({ clock, builtins: false });
    const first = lib.createTemplate({ templateId: 'tpl-a', ...OWNER, ...baseContent() });
    lib.createTemplate({
      templateId: 'tpl-b',
      ...OWNER,
      title: 'Second template',
      body: 'Second body.',
      variables: [],
      category: 'general',
      tags: [],
      aliases: [],
    });
    lib.editTemplate('tpl-a', { body: 'Changed {{topic}} for {{audience}}.' });
    lib.branchVersion('tpl-a', first.currentVersion.versionId, { title: 'Branched {{topic}}' });
    lib.autosaveDraft({ templateId: 'tpl-a', workspaceId: 'ws-a', ownerId: 'owner-1', title: 'wip', body: 'wip' });
    return { snapshot: lib.snapshot(), search: lib.search('tpl', { authorizedWorkspaceIds: ['ws-a'] }) };
  }
  const runOne = build();
  const runTwo = build();
  assert.deepEqual(runOne.snapshot, runTwo.snapshot);
  assert.deepEqual(runOne.search, runTwo.search);
  assert.equal(runOne.snapshot.capturedAt, runTwo.snapshot.capturedAt);

  // Inputs are never mutated by create/render/diff.
  const input = { templateId: 'tpl-input', ...OWNER, ...baseContent() };
  const inputBefore = JSON.stringify(input);
  const lib = createPromptLibrary({ now: NOW, builtins: false });
  const view = lib.createTemplate(input);
  assert.equal(JSON.stringify(input), inputBefore);
  const values = { topic: 'alpha', audience: 'beta' };
  const valuesBefore = JSON.stringify(values);
  renderPromptTemplate(view, values);
  assert.equal(JSON.stringify(values), valuesBefore);
  diffPromptVersions(view.currentVersion, view.currentVersion);
  assert.equal(JSON.stringify(input), inputBefore);

  // A few exported constants are documented/stable shapes.
  assert.equal(PROMPT_LIBRARY_SCHEMA, 'shall.promptLibrary.v1');
  assert.equal(PROMPT_LIBRARY_VERSION, 1);
  assert.deepEqual(Object.keys(PROMPT_SEARCH_FIELD_WEIGHTS), ['title', 'aliases', 'tags', 'body']);
  assert.ok(PROMPT_CATEGORIES.includes('general'));
  assert.equal(PROMPT_LIBRARY_LIMITS.defaultSearchLimit, 20);
  assert.equal(typeof normalizePromptTemplateContent, 'function');
  assert.ok(BUILTIN_PROMPT_CREATED_AT.endsWith('Z'));
});
