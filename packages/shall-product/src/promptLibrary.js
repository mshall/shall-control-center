/**
 * V7.1 P1-02 / V7-A2-08 / V7-A2-09 — pure deterministic Prompt Library core.
 *
 * Reusable prompt templates, render-with-variables (literal text only — never
 * executes the prompt or any generated text), immutable prompt versions with a
 * content hash and parent lineage, edit / diff / branch / fork / restore-as-new,
 * autosaved draft snapshots that survive a restart, and a scoped universal
 * prompt search (English + Arabic normalization, typo tolerance) that filters
 * by the caller-supplied authorized workspace ids before any scoring happens.
 *
 * Hard boundaries enforced by this module:
 *   - No wall clock, timers, randomness, filesystem, network, process env,
 *     database or UI access. `createPromptLibrary` requires an injected clock
 *     (`options.now` or `options.clock`); the only import is `node:crypto` for
 *     SHA-256 content hashes.
 *   - Rendering is a single literal substitution pass. Values containing
 *     `{{other}}` are NOT re-expanded, and nothing is passed to an interpreter,
 *     model, shell, `eval` or tool. The render DTO carries `preview: true` and
 *     `executed: false`.
 *   - Versions are deeply frozen and content-addressed. Editing, branching,
 *     restoring and forking append a NEW version; no older version is rewritten.
 *   - The source clock is called once per mutating operation (and snapshot).
 *   - Template content that looks like a credential is rejected defensively.
 *     The detector is a heuristic, not a vault: never put real secrets in a
 *     prompt template.
 *   - `search` requires `authorizedWorkspaceIds` and applies that filter before
 *     scoring, counting, limiting or facet computation. Built-in templates are
 *     shared read-only resources; owner workspaces that are not authorized are
 *     never scanned and can never appear in results, totals or facets.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P1-02
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md V7-A2-08 / V7-A2-09
 *   docs/implementation/workstreams/v10-p102-prompt-library.md
 *
 * Import:
 *   import { createPromptLibrary } from '@shall/shall-product/src/promptLibrary.js';
 */

import { createHash } from 'node:crypto';

export const PROMPT_LIBRARY_SCHEMA = 'shall.promptLibrary.v1';
export const PROMPT_LIBRARY_VERSION = 1;
export const PROMPT_TEMPLATE_SCHEMA = 'shall.promptLibrary.template.v1';
export const PROMPT_VERSION_SCHEMA = 'shall.promptLibrary.version.v1';
export const PROMPT_DRAFT_SCHEMA = 'shall.promptLibrary.draft.v1';
export const PROMPT_RENDER_SCHEMA = 'shall.promptLibrary.render.v1';
export const PROMPT_DIFF_SCHEMA = 'shall.promptLibrary.diff.v1';
export const PROMPT_SEARCH_SCHEMA = 'shall.promptLibrary.search.v1';
export const PROMPT_TREE_SCHEMA = 'shall.promptLibrary.tree.v1';
export const PROMPT_SNAPSHOT_SCHEMA = 'shall.promptLibrary.snapshot.v1';

/** Reserved workspace for the read-only built-in templates. */
export const BUILTIN_WORKSPACE_ID = 'builtin';
/** Fixed timestamp so built-in content and ids are independent of the caller clock. */
export const BUILTIN_PROMPT_CREATED_AT = '2026-01-01T00:00:00.000Z';

export const PROMPT_VERSION_ORIGINS = Object.freeze(['create', 'edit', 'branch', 'restore', 'fork']);
export const PROMPT_CONTENT_FIELDS = Object.freeze([
  'title',
  'body',
  'variables',
  'category',
  'tags',
  'aliases',
]);

export const PROMPT_LIBRARY_LIMITS = Object.freeze({
  maxTitleChars: 160,
  maxBodyChars: 12000,
  maxVariables: 24,
  maxVariableNameChars: 48,
  maxVariableLabelChars: 80,
  maxVariableDescriptionChars: 240,
  maxVariableValueChars: 4000,
  maxCategoryChars: 40,
  maxTags: 12,
  maxTagChars: 32,
  maxAliases: 12,
  maxAliasChars: 120,
  maxMessageChars: 240,
  maxActorChars: 80,
  maxWorkspaceIdChars: 80,
  maxTemplateIdChars: 80,
  maxDraftIdChars: 80,
  maxQueryChars: 300,
  maxSearchLimit: 50,
  defaultSearchLimit: 20,
  maxPreviewChars: 240,
});

export const PROMPT_CATEGORIES = Object.freeze([
  'general',
  'writing',
  'engineering',
  'planning',
  'research',
  'communication',
  'translation',
]);

/**
 * Search field weights. Field order is irrelevant for scoring, but is fixed for
 * deterministic reason reporting: title > aliases > tags > body.
 */
export const PROMPT_SEARCH_FIELD_WEIGHTS = Object.freeze({
  title: 5,
  aliases: 3.5,
  tags: 3,
  body: 1,
});

export const PROMPT_SEARCH_TYPO_TOLERANCE = Object.freeze({
  /** max Damerau-Levenshtein distance by the longer token length */
  minLengthForTypo: 4,
  lengthForTwoEdits: 8,
});

export class PromptLibraryError extends Error {
  constructor(code, message, details = {}) {
    super(message ?? code);
    this.name = 'PromptLibraryError';
    this.code = code;
    this.details = details;
  }
}

/* ------------------------------------------------------------------------- */
/* Small utilities                                                           */
/* ------------------------------------------------------------------------- */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(code, message, details = {}) {
  throw new PromptLibraryError(code, message, details);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) out[key] = clonePlain(value[key]);
    return out;
  }
  return value;
}

function sortedObject(value) {
  if (Array.isArray(value)) return value.map(sortedObject);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortedObject(value[key]);
    return out;
  }
  return value;
}

const canonicalJson = (value) => JSON.stringify(sortedObject(value));
const shortHash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 16);
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

const trimCollapse = (value) => value.replace(/\s+/g, ' ').trim();
const charLength = (value) => [...value].length;

const PLACEHOLDER_SOURCE = '\\{\\{\\s*([\\p{L}_][\\p{L}\\p{N}_]*)\\s*\\}\\}';
const placeholderRe = () => new RegExp(PLACEHOLDER_SOURCE, 'gu');
const VARIABLE_NAME_RE = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const CATEGORY_RE = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;
const TEMPLATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]*$/;
const WORKSPACE_OR_USER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]*$/;

/** Set of placeholder names used in `title` and `body` (declared order respected later). */
export function extractPromptVariables(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const seen = new Set();
  const ordered = [];
  for (const match of text.matchAll(placeholderRe())) {
    if (!seen.has(match[1])) {
      seen.add(match[1]);
      ordered.push(match[1]);
    }
  }
  return ordered;
}

/* ------------------------------------------------------------------------- */
/* Defensive credential heuristic (no secret is ever echoed in an error)     */
/* ------------------------------------------------------------------------- */

const SECRET_SIGNATURES = Object.freeze([
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['openai_key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['github_token', /\bgh[pousr]_[A-Za-z0-9]{20,}\b/],
  ['aws_access_key', /\bAKIA[0-9A-Z]{16}\b/],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{30,}\b/],
  ['slack_token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
]);

/** Return the kinds (not the value) of credential-looking text found in a string. */
export function detectPotentialSecrets(value) {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value);
  const kinds = [];
  for (const [kind, pattern] of SECRET_SIGNATURES) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) kinds.push(kind);
  }
  return kinds;
}

/* ------------------------------------------------------------------------- */
/* Content normalization / validation                                        */
/* ------------------------------------------------------------------------- */

function normalizeId(value, field, { max = PROMPT_LIBRARY_LIMITS.maxTemplateIdChars, builtinAllowed = false } = {}) {
  if (typeof value !== 'string' || value.length === 0) {
    fail(`invalid_${field}`, `${field} must be a non-empty string`, { field });
  }
  if (value.length > max) fail(`invalid_${field}`, `${field} exceeds ${max} characters`, { field });
  if (field === 'workspaceId' || field === 'ownerId') {
    if (!builtinAllowed && value === BUILTIN_WORKSPACE_ID) {
      fail('workspace_reserved', `${BUILTIN_WORKSPACE_ID} is reserved for built-in templates`, { field });
    }
    if (!WORKSPACE_OR_USER_ID_RE.test(value)) fail(`invalid_${field}`, `${field} contains unsupported characters`, { field });
    return value;
  }
  if (!TEMPLATE_ID_RE.test(value)) fail(`invalid_${field}`, `${field} contains unsupported characters`, { field });
  return value;
}

function normalizeTitle(value) {
  if (typeof value !== 'string') fail('invalid_title', 'title must be a string', { field: 'title' });
  const title = trimCollapse(value);
  if (!title) fail('invalid_title', 'title must not be blank', { field: 'title' });
  if (charLength(title) > PROMPT_LIBRARY_LIMITS.maxTitleChars) {
    fail('invalid_title', `title exceeds ${PROMPT_LIBRARY_LIMITS.maxTitleChars} characters`, { field: 'title' });
  }
  const stripped = title.replace(placeholderRe(), '');
  if (stripped.includes('{{') || stripped.includes('}}')) {
    fail('malformed_placeholder', 'title contains malformed {{variable}} syntax', { field: 'title' });
  }
  return title;
}

function normalizeBody(value) {
  if (typeof value !== 'string') fail('invalid_body', 'body must be a string', { field: 'body' });
  if (value.includes('\u0000')) fail('invalid_body', 'body must not contain NUL', { field: 'body' });
  const body = value.replace(/\r\n?/g, '\n').trim();
  if (!body) fail('invalid_body', 'body must not be blank', { field: 'body' });
  if (charLength(body) > PROMPT_LIBRARY_LIMITS.maxBodyChars) {
    fail('invalid_body', `body exceeds ${PROMPT_LIBRARY_LIMITS.maxBodyChars} characters`, { field: 'body' });
  }
  const stripped = body.replace(placeholderRe(), '');
  if (stripped.includes('{{') || stripped.includes('}}')) {
    fail('malformed_placeholder', 'body contains malformed {{variable}} syntax', { field: 'body' });
  }
  return body;
}

function normalizeOptionalValue(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    if (charLength(value) > PROMPT_LIBRARY_LIMITS.maxVariableValueChars) {
      fail('invalid_variables', `${field} exceeds ${PROMPT_LIBRARY_LIMITS.maxVariableValueChars} characters`, {
        field: 'variables',
      });
    }
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  fail('invalid_variables', `${field} must be a string, number, boolean or null`, { field: 'variables' });
}

function normalizeVariableDefinition(item) {
  let raw;
  if (typeof item === 'string') raw = { name: item };
  else if (isPlainObject(item)) raw = item;
  else fail('invalid_variables', 'each variable must be a name string or a definition object', { field: 'variables' });

  const name = raw.name;
  if (typeof name !== 'string' || !VARIABLE_NAME_RE.test(name) || charLength(name) > PROMPT_LIBRARY_LIMITS.maxVariableNameChars) {
    fail('invalid_variables', `invalid variable name: ${String(name)}`, { field: 'variables' });
  }
  let label = raw.label === undefined || raw.label === null ? name : raw.label;
  if (typeof label !== 'string') {
    fail('invalid_variables', `label for ${name} must be a string`, { field: 'variables', variable: name });
  }
  if (!label.trim()) label = name;
  label = trimCollapse(label);
  if (charLength(label) > PROMPT_LIBRARY_LIMITS.maxVariableLabelChars) {
    fail('invalid_variables', `label for ${name} exceeds ${PROMPT_LIBRARY_LIMITS.maxVariableLabelChars} characters`, {
      field: 'variables',
      variable: name,
    });
  }
  const required = raw.required === undefined ? true : raw.required;
  if (typeof required !== 'boolean') {
    fail('invalid_variables', `required for ${name} must be a boolean`, { field: 'variables', variable: name });
  }
  let description = raw.description === undefined || raw.description === null ? '' : raw.description;
  if (typeof description !== 'string') {
    fail('invalid_variables', `description for ${name} must be a string`, { field: 'variables', variable: name });
  }
  description = description.trim();
  if (charLength(description) > PROMPT_LIBRARY_LIMITS.maxVariableDescriptionChars) {
    fail('invalid_variables', `description for ${name} is too long`, { field: 'variables', variable: name });
  }
  const defaultValue = normalizeOptionalValue(raw.defaultValue, `defaultValue for ${name}`);
  const example = normalizeOptionalValue(raw.example, `example for ${name}`);

  return { name, label, required, description, defaultValue, example };
}

function normalizeVariableList(raw) {
  if (!Array.isArray(raw)) {
    fail('invalid_variables', 'variables must be an array of names or definition objects', { field: 'variables' });
  }
  if (raw.length > PROMPT_LIBRARY_LIMITS.maxVariables) {
    fail('invalid_variables', `variables exceed ${PROMPT_LIBRARY_LIMITS.maxVariables} entries`, { field: 'variables' });
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const def = normalizeVariableDefinition(item);
    if (seen.has(def.name)) {
      fail('invalid_variables', `duplicate variable: ${def.name}`, { field: 'variables', variable: def.name });
    }
    seen.add(def.name);
    out.push(def);
  }
  return out;
}

function normalizeStringList(value, { field, maxItems, maxChars, lowercase = false }) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(`invalid_${field}`, `${field} must be an array of strings`, { field });
  if (value.length > maxItems) fail(`invalid_${field}`, `${field} exceeds ${maxItems} entries`, { field });
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string') fail(`invalid_${field}`, `${field} entries must be strings`, { field });
    let item = trimCollapse(raw);
    if (lowercase) item = item.toLowerCase();
    if (!item) fail(`invalid_${field}`, `${field} entries must not be blank`, { field });
    if (charLength(item) > maxChars) fail(`invalid_${field}`, `${field} entry exceeds ${maxChars} characters`, { field });
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function normalizeCategory(value) {
  if (value === undefined || value === null) return 'general';
  if (typeof value !== 'string') fail('invalid_category', 'category must be a string', { field: 'category' });
  const category = value.trim().toLowerCase();
  if (!category) return 'general';
  if (charLength(category) > PROMPT_LIBRARY_LIMITS.maxCategoryChars || !CATEGORY_RE.test(category)) {
    fail('invalid_category', `invalid category: ${value}`, { field: 'category' });
  }
  return category;
}

/**
 * Validate and normalize a template content payload (title, body, variables,
 * category, tags, aliases). Throws PromptLibraryError on invalid content.
 */
export function normalizePromptTemplateContent(input) {
  if (!isPlainObject(input)) fail('invalid_template', 'template content must be an object');

  const title = normalizeTitle(input.title);
  const body = normalizeBody(input.body);

  let variables;
  if (input.variables === undefined || input.variables === null) {
    variables = normalizeVariableList(extractPromptVariables(`${title}\n${body}`));
  } else {
    variables = normalizeVariableList(input.variables);
  }

  const declared = new Set(variables.map((variable) => variable.name));
  const placeholders = new Set(extractPromptVariables(`${title}\n${body}`));
  for (const name of placeholders) {
    if (!declared.has(name)) {
      fail('undeclared_variable', `placeholder {{${name}}} is used but not declared`, {
        field: 'variables',
        variable: name,
      });
    }
  }

  const category = normalizeCategory(input.category);
  const tags = normalizeStringList(input.tags, {
    field: 'tags',
    maxItems: PROMPT_LIBRARY_LIMITS.maxTags,
    maxChars: PROMPT_LIBRARY_LIMITS.maxTagChars,
    lowercase: true,
  });
  const aliases = normalizeStringList(input.aliases, {
    field: 'aliases',
    maxItems: PROMPT_LIBRARY_LIMITS.maxAliases,
    maxChars: PROMPT_LIBRARY_LIMITS.maxAliasChars,
  });

  const scanned = [
    title,
    body,
    ...variables.flatMap((variable) => [variable.label, variable.description, variable.defaultValue, variable.example]),
    ...tags,
    ...aliases,
  ]
    .filter((part) => typeof part === 'string' && part.length > 0)
    .join('\n');
  const secrets = detectPotentialSecrets(scanned);
  if (secrets.length > 0) {
    fail('potential_secret', `template content looks like it contains a credential (${secrets.join(', ')})`, {
      field: 'content',
      kinds: secrets,
    });
  }

  return deepFreeze({ title, body, variables, category, tags, aliases });
}

/** Non-throwing validation helper: `{ ok, errors, value }` (value is null when invalid). */
export function validatePromptTemplateContent(input) {
  try {
    const value = normalizePromptTemplateContent(input);
    return deepFreeze({ ok: true, errors: [], value });
  } catch (error) {
    if (!(error instanceof PromptLibraryError)) throw error;
    return deepFreeze({
      ok: false,
      errors: [
        {
          code: error.code,
          field: isPlainObject(error.details) && typeof error.details.field === 'string' ? error.details.field : null,
          message: error.message,
        },
      ],
      value: null,
    });
  }
}

/* ------------------------------------------------------------------------- */
/* Preview and rendering (literal single pass; nothing is executed)          */
/* ------------------------------------------------------------------------- */

function contentFromRecord(record) {
  return {
    title: record.title,
    body: record.body,
    variables: record.variables,
    category: record.category,
    tags: record.tags,
    aliases: record.aliases,
  };
}

function previewFromNormalized(content) {
  const values = new Map();
  for (const variable of content.variables) {
    const fallback = variable.example !== null ? variable.example : variable.defaultValue;
    if (fallback !== null) values.set(variable.name, fallback);
  }
  let text = content.body.replace(placeholderRe(), (match, name) => (values.has(name) ? values.get(name) : match));
  text = text.replace(/\s+/g, ' ').trim();
  if (charLength(text) > PROMPT_LIBRARY_LIMITS.maxPreviewChars) {
    text = `${text.slice(0, PROMPT_LIBRARY_LIMITS.maxPreviewChars - 1).trimEnd()}…`;
  }
  return text;
}

/** Build the bounded plain-text preview for normalized template content. */
export function buildPromptPreview(input) {
  const content = normalizePromptTemplateContent(input);
  return previewFromNormalized(content);
}

function isTemplateLike(record) {
  return isPlainObject(record) && isPlainObject(record.currentVersion) && typeof record.currentVersion.body === 'string';
}

function renderContentOf(input) {
  if (isTemplateLike(input)) return input.currentVersion;
  return input;
}

/**
 * Render a template (content object, version object or template view) with the
 * caller's values. Substitution is a single literal pass over `title` and
 * `body` — the result is plain text and is NEVER executed.
 *
 * Missing required variables return `{ ok: false, text: null }` with structured
 * errors. With `{ strict: true }` the same condition throws PromptLibraryError
 * with code `render_failed`. Unknown value keys are reported but ignored.
 */
export function renderPromptTemplate(input, values = {}, options = {}) {
  if (!isPlainObject(options)) fail('invalid_options', 'render options must be an object');
  const strict = options.strict === true;
  const source = renderContentOf(input);
  const content = normalizePromptTemplateContent(source);

  const rawValues = values === undefined || values === null ? {} : values;
  if (!isPlainObject(rawValues)) fail('invalid_values', 'render values must be a plain object');

  const declared = content.variables;
  const declaredNames = new Set(declared.map((variable) => variable.name));
  const placeholders = new Set(extractPromptVariables(`${content.title}\n${content.body}`));
  const usedVariables = declared.filter((variable) => placeholders.has(variable.name)).map((variable) => variable.name);
  const unusedVariables = declared.filter((variable) => !placeholders.has(variable.name)).map((variable) => variable.name);
  const unknownVariables = Object.keys(rawValues)
    .filter((key) => !declaredNames.has(key))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const errors = [];
  const resolved = new Map();
  for (const variable of declared) {
    const present = Object.prototype.hasOwnProperty.call(rawValues, variable.name);
    let value = present ? rawValues[variable.name] : undefined;
    if ((value === undefined || value === null) && variable.defaultValue !== null) value = variable.defaultValue;
    if (value === undefined || value === null) {
      if (variable.required) {
        errors.push({
          code: 'missing_variable',
          variable: variable.name,
          message: `missing required variable: ${variable.name}`,
        });
      }
      resolved.set(variable.name, '');
      continue;
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      errors.push({
        code: 'invalid_variable_value',
        variable: variable.name,
        message: `variable ${variable.name} must be a string, number or boolean`,
      });
      continue;
    }
    const text = String(value);
    if (charLength(text) > PROMPT_LIBRARY_LIMITS.maxVariableValueChars) {
      errors.push({
        code: 'variable_value_too_long',
        variable: variable.name,
        message: `variable ${variable.name} exceeds ${PROMPT_LIBRARY_LIMITS.maxVariableValueChars} characters`,
      });
      continue;
    }
    if (variable.required && text.trim() === '') {
      errors.push({
        code: 'missing_variable',
        variable: variable.name,
        message: `required variable is empty: ${variable.name}`,
      });
      resolved.set(variable.name, '');
      continue;
    }
    resolved.set(variable.name, text);
  }

  if (errors.length > 0) {
    const missingVariables = errors.filter((error) => error.code === 'missing_variable').map((error) => error.variable);
    if (strict) {
      throw new PromptLibraryError('render_failed', 'template cannot be rendered with the supplied values', {
        errors,
        missingVariables,
      });
    }
    return deepFreeze({
      schema: PROMPT_RENDER_SCHEMA,
      ok: false,
      title: null,
      text: null,
      variables: {
        used: usedVariables,
        missing: missingVariables,
        unused: unusedVariables,
        unknown: unknownVariables,
      },
      errors,
      preview: true,
      executed: false,
    });
  }

  const expand = (text) =>
    text.replace(placeholderRe(), (match, name) => (resolved.has(name) ? resolved.get(name) : match));

  return deepFreeze({
    schema: PROMPT_RENDER_SCHEMA,
    ok: true,
    title: expand(content.title),
    text: expand(content.body),
    variables: {
      used: usedVariables,
      missing: [],
      unused: unusedVariables,
      unknown: unknownVariables,
    },
    errors: [],
    preview: true,
    executed: false,
  });
}

/** Composer preview helper: always non-strict rendering, same single literal pass. */
export function previewPromptTemplate(input, values = {}, options = {}) {
  if (!isPlainObject(options)) fail('invalid_options', 'preview options must be an object');
  return renderPromptTemplate(input, values, { ...options, strict: false });
}

/* ------------------------------------------------------------------------- */
/* Content hashes                                                            */
/* ------------------------------------------------------------------------- */

/**
 * `contentHash` = SHA-256 over canonical JSON of the content surfaces only
 * (title, body, variables, category, tags, aliases). Metadata such as
 * `createdAt`, `parentVersionId`, `message` and the derived preview are
 * deliberately outside the hash. Arrays keep their normalized order.
 */
export function computePromptContentHash(content) {
  if (!isPlainObject(content)) fail('invalid_content', 'content must be an object');
  const canonical = {
    title: content.title,
    body: content.body,
    variables: content.variables,
    category: content.category,
    tags: content.tags,
    aliases: content.aliases,
  };
  return sha256Hex(canonicalJson(canonical));
}

/** Verify a version's `contentHash` against its content fields. */
export function verifyPromptVersionContentHash(version) {
  if (!isPlainObject(version) || typeof version.contentHash !== 'string') return false;
  try {
    return computePromptContentHash(contentFromRecord(version)) === version.contentHash;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* Deterministic version diff                                                */
/* ------------------------------------------------------------------------- */

function diffLines(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ op: 'equal', text: a[i], fromLine: i + 1, toLine: j + 1 });
      i += 1;
      j += 1;
      unchanged += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ op: 'delete', text: a[i], fromLine: i + 1, toLine: null });
      i += 1;
      removed += 1;
    } else {
      ops.push({ op: 'insert', text: b[j], fromLine: null, toLine: j + 1 });
      j += 1;
      added += 1;
    }
  }
  while (i < n) {
    ops.push({ op: 'delete', text: a[i], fromLine: i + 1, toLine: null });
    i += 1;
    removed += 1;
  }
  while (j < m) {
    ops.push({ op: 'insert', text: b[j], fromLine: null, toLine: j + 1 });
    j += 1;
    added += 1;
  }
  return { ops, stats: { added, removed, unchanged } };
}

function diffStringArrays(before, after) {
  const from = Array.isArray(before) ? before : [];
  const to = Array.isArray(after) ? after : [];
  const fromSet = new Set(from);
  const toSet = new Set(to);
  return {
    changed: canonicalJson(from) !== canonicalJson(to),
    added: to.filter((item) => !fromSet.has(item)),
    removed: from.filter((item) => !toSet.has(item)),
    before: [...from],
    after: [...to],
  };
}

function diffVariables(before, after) {
  const fromList = Array.isArray(before) ? before : [];
  const toList = Array.isArray(after) ? after : [];
  const beforeByName = new Map(fromList.map((variable) => [variable.name, variable]));
  const afterByName = new Map(toList.map((variable) => [variable.name, variable]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const def of toList) {
    if (!beforeByName.has(def.name)) added.push(def);
    else if (canonicalJson(beforeByName.get(def.name)) !== canonicalJson(def)) {
      changed.push({ name: def.name, from: beforeByName.get(def.name), to: def });
    }
  }
  for (const def of fromList) {
    if (!afterByName.has(def.name)) removed.push(def);
  }
  return {
    changed: added.length > 0 || removed.length > 0 || changed.length > 0,
    added,
    removed,
    changedDefinitions: changed,
    before: [...fromList],
    after: [...toList],
  };
}

function versionIdentity(version) {
  return {
    versionId: typeof version.versionId === 'string' ? version.versionId : null,
    templateId: typeof version.templateId === 'string' ? version.templateId : null,
    versionNumber: Number.isInteger(version.versionNumber) ? version.versionNumber : null,
    contentHash: typeof version.contentHash === 'string'
      ? version.contentHash
      : computePromptContentHash(contentFromRecord(version)),
    createdAt: typeof version.createdAt === 'string' ? version.createdAt : null,
  };
}

/**
 * Compare two prompt versions. Body differences are reported as a deterministic
 * LCS line diff (delete wins ties) plus field-level changes for title, category,
 * variables, tags and aliases. Pure, data-in/data-out.
 */
export function diffPromptVersions(fromVersion, toVersion) {
  if (!isPlainObject(fromVersion) || !isPlainObject(toVersion)) {
    fail('invalid_version', 'diffPromptVersions requires two version-like objects');
  }
  const fromTitle = typeof fromVersion.title === 'string' ? fromVersion.title : '';
  const toTitle = typeof toVersion.title === 'string' ? toVersion.title : '';
  const fromBody = typeof fromVersion.body === 'string' ? fromVersion.body : '';
  const toBody = typeof toVersion.body === 'string' ? toVersion.body : '';
  const fromCategory = typeof fromVersion.category === 'string' ? fromVersion.category : '';
  const toCategory = typeof toVersion.category === 'string' ? toVersion.category : '';

  const bodyDiff = diffLines(fromBody, toBody);
  const tagsDiff = diffStringArrays(fromVersion.tags, toVersion.tags);
  const aliasesDiff = diffStringArrays(fromVersion.aliases, toVersion.aliases);
  const variablesDiff = diffVariables(fromVersion.variables, toVersion.variables);

  const fields = {
    title: { changed: fromTitle !== toTitle, from: fromTitle, to: toTitle },
    body: {
      changed: fromBody !== toBody,
      ...bodyDiff,
    },
    variables: variablesDiff,
    category: { changed: fromCategory !== toCategory, from: fromCategory, to: toCategory },
    tags: tagsDiff,
    aliases: aliasesDiff,
  };
  const changedFields = PROMPT_CONTENT_FIELDS.filter((field) => fields[field].changed);
  const identical = changedFields.length === 0;
  const summary = identical
    ? 'No content changes.'
    : `${changedFields.join(', ')} changed; +${bodyDiff.stats.added} / -${bodyDiff.stats.removed} body lines.`;

  return deepFreeze({
    schema: PROMPT_DIFF_SCHEMA,
    from: versionIdentity(fromVersion),
    to: versionIdentity(toVersion),
    identical,
    changedFields,
    fields,
    stats: {
      changedFields: changedFields.length,
      addedLines: bodyDiff.stats.added,
      removedLines: bodyDiff.stats.removed,
      unchangedLines: bodyDiff.stats.unchanged,
    },
    summary,
  });
}

/* ------------------------------------------------------------------------- */
/* Search normalization and matching                                         */
/* ------------------------------------------------------------------------- */

const ARABIC_MARKS = /[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g;

/**
 * Normalize English + Arabic text for matching only (never for display):
 *  - Unicode NFKD, remove combining marks (including Arabic tashkeel/tatweel)
 *  - unify alef variants (أ إ آ ٱ → ا), alef maqsura/farsi ya → ي, ta marbuta → ه,
 *    hamza carriers (ؤ → و, ئ → ي), farsi keheh → ك
 *  - Arabic-Indic / Persian digits → ASCII; lowercase; unify curly quotes;
 *    collapse whitespace
 */
export function normalizePromptSearchText(value) {
  let text = typeof value === 'string' ? value : value == null ? '' : String(value);
  if (!text) return '';
  text = text.normalize('NFKD');
  text = text.replace(ARABIC_MARKS, '');
  text = text.replace(/[\u0622\u0623\u0625\u0671\u0672\u0673]/g, '\u0627');
  text = text.replace(/\u0649/g, '\u064A').replace(/\u06CC/g, '\u064A').replace(/\u06A9/g, '\u0643');
  text = text.replace(/\u0629/g, '\u0647');
  text = text.replace(/\u0624/g, '\u0648').replace(/\u0626/g, '\u064A');
  text = text.replace(/\p{M}/gu, '');
  text = text.toLowerCase();
  text = text.replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
  text = text.replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0));
  text = text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
  text = text.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

/** Normalized word tokens (`[\p{L}\p{N}]+`). */
export function tokenizePromptSearchText(value) {
  const normalized = normalizePromptSearchText(value);
  if (!normalized) return [];
  return normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function maxTypoDistance(length) {
  if (length >= PROMPT_SEARCH_TYPO_TOLERANCE.lengthForTwoEdits) return 2;
  if (length >= PROMPT_SEARCH_TYPO_TOLERANCE.minLengthForTypo) return 1;
  return 0;
}

/** Optimal string alignment / Damerau-Levenshtein distance with an early exit. */
function damerauLevenshtein(a, b, maxDistance = Infinity) {
  const left = [...a];
  const right = [...b];
  const n = left.length;
  const m = right.length;
  if (Math.abs(n - m) > maxDistance) return maxDistance + 1;
  if (n === 0) return m;
  if (m === 0) return n;
  let prevPrev = new Array(m + 1).fill(0);
  let prev = new Array(m + 1).fill(0);
  let current = new Array(m + 1).fill(0);
  for (let j = 0; j <= m; j += 1) prev[j] = j;
  for (let i = 1; i <= n; i += 1) {
    current = new Array(m + 1).fill(0);
    current[0] = i;
    let rowMin = current[0];
    for (let j = 1; j <= m; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, current[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        value = Math.min(value, prevPrev[j - 2] + 1);
      }
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    prevPrev = prev;
    prev = current;
  }
  return prev[m];
}

function searchTokenForms(token) {
  const forms = [token];
  if (/^[\u0600-\u06FF]/.test(token) && token.length > 4) {
    if (token.startsWith('\u0627\u0644')) forms.push(token.slice(2)); // ال
    else if (token.startsWith('\u0648')) forms.push(token.slice(1)); // و
  }
  return forms;
}

function matchSearchToken(queryToken, docToken) {
  const queryForms = searchTokenForms(queryToken);
  const docForms = searchTokenForms(docToken);
  for (const queryForm of queryForms) {
    for (const docForm of docForms) {
      if (queryForm === docForm) return { kind: 'exact', distance: 0 };
    }
  }
  if (queryToken.length >= 3) {
    for (const queryForm of queryForms) {
      for (const docForm of docForms) {
        if (queryForm.length >= 3 && docForm.length >= 3 && (docForm.startsWith(queryForm) || queryForm.startsWith(docForm))) {
          return { kind: 'prefix', distance: 0 };
        }
      }
    }
  }
  const tolerance = maxTypoDistance(Math.max(queryToken.length, docToken.length));
  if (tolerance > 0) {
    let best = null;
    for (const queryForm of queryForms) {
      for (const docForm of docForms) {
        if (Math.abs(queryForm.length - docForm.length) > tolerance) continue;
        const distance = damerauLevenshtein(queryForm, docForm, tolerance);
        if (distance > 0 && distance <= tolerance && (best === null || distance < best.distance)) {
          best = { kind: 'typo', distance };
        }
      }
    }
    if (best !== null) return best;
  }
  return null;
}

const MATCH_FACTOR = Object.freeze({ exact: 1, prefix: 0.7, typo: 0.55 });
const MATCH_PRIORITY = Object.freeze({ exact: 3, prefix: 2, typo: 1 });

function normalizeFilterList(value, field) {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) {
      fail('invalid_options', `${field} filter must be a string or an array of strings`, { field });
    }
    out.push(trimCollapse(item).toLowerCase());
  }
  return [...new Set(out)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function isBuiltinEntry(entry) {
  return entry.builtin === true || entry.workspaceId === BUILTIN_WORKSPACE_ID;
}

function buildFacets(entries) {
  const categories = new Map();
  const tags = new Map();
  for (const entry of entries) {
    if (typeof entry.category === 'string' && entry.category) {
      categories.set(entry.category, (categories.get(entry.category) ?? 0) + 1);
    }
    if (Array.isArray(entry.tags)) {
      for (const tag of new Set(entry.tags)) {
        if (typeof tag === 'string' && tag) tags.set(tag, (tags.get(tag) ?? 0) + 1);
      }
    }
  }
  const toRows = (map) =>
    [...map.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return { categories: toRows(categories), tags: toRows(tags) };
}

/**
 * Pure scoped universal prompt search over hydrated entries.
 *
 * Entry shape (the library builds these from each template's current version):
 *   { templateId, versionId, workspaceId, builtin, title, body, category,
 *     tags, aliases, preview, variables, createdAt, updatedAt }
 *
 * `options.authorizedWorkspaceIds` is REQUIRED. Only owner templates from those
 * workspaces (plus shared built-ins unless `includeBuiltin:false`) enter the
 * visible set. Scoring, totals, facets and limits are computed on that set.
 */
export function searchPromptIndex(entries, query, options = {}) {
  if (!Array.isArray(entries)) fail('invalid_options', 'search entries must be an array');
  if (!isPlainObject(options)) fail('invalid_options', 'search options must be an object');
  if (!Array.isArray(options.authorizedWorkspaceIds)) {
    fail('authorization_scope_required', 'search requires options.authorizedWorkspaceIds (array of workspace ids)');
  }
  const authorized = new Set();
  for (const workspaceId of options.authorizedWorkspaceIds) {
    if (typeof workspaceId !== 'string' || !workspaceId) {
      fail('invalid_options', 'authorizedWorkspaceIds must contain non-empty strings');
    }
    authorized.add(workspaceId);
  }
  const includeBuiltin = options.includeBuiltin !== false;
  const workspaceIdFilter = options.workspaceId === undefined || options.workspaceId === null
    ? null
    : (typeof options.workspaceId === 'string' && options.workspaceId ? options.workspaceId : null);
  if (options.workspaceId !== undefined && options.workspaceId !== null && workspaceIdFilter === null) {
    fail('invalid_options', 'workspaceId filter must be a non-empty string');
  }

  const rawQuery = typeof query === 'string' ? query : query == null ? '' : String(query);
  const queryText = [...rawQuery].slice(0, PROMPT_LIBRARY_LIMITS.maxQueryChars).join('');
  const normalizedQuery = normalizePromptSearchText(queryText);
  const tokens = tokenizePromptSearchText(queryText);

  const categoryFilter = normalizeFilterList(options.category, 'category');
  const tagFilter = normalizeFilterList(options.tags, 'tags');
  const limitRaw = Number(options.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1
    ? Math.min(PROMPT_LIBRARY_LIMITS.maxSearchLimit, Math.trunc(limitRaw))
    : PROMPT_LIBRARY_LIMITS.defaultSearchLimit;

  const scope = {
    authorizedWorkspaceIds: [...authorized].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    workspaceId: workspaceIdFilter,
    includeBuiltin,
    denied: false,
  };
  const filters = { category: categoryFilter, tags: tagFilter, limit };
  const empty = (reason, facets = { categories: [], tags: [] }) =>
    deepFreeze({
      schema: PROMPT_SEARCH_SCHEMA,
      query: queryText,
      normalizedQuery,
      tokens,
      scope,
      filters,
      total: 0,
      limit,
      results: [],
      facets,
      reason,
    });

  if (workspaceIdFilter !== null && workspaceIdFilter !== BUILTIN_WORKSPACE_ID && !authorized.has(workspaceIdFilter)) {
    scope.denied = true;
    return empty('workspace_not_authorized');
  }

  const visible = entries.filter((entry) => {
    if (!isPlainObject(entry) || typeof entry.templateId !== 'string' || typeof entry.workspaceId !== 'string') {
      fail('invalid_options', 'each search entry must have string templateId and workspaceId');
    }
    if (isBuiltinEntry(entry)) return includeBuiltin;
    if (!authorized.has(entry.workspaceId)) return false;
    if (workspaceIdFilter !== null && entry.workspaceId !== workspaceIdFilter) return false;
    return true;
  });

  const facets = buildFacets(visible);
  if (tokens.length === 0) return empty('empty_query', facets);

  const filtered = visible.filter((entry) => {
    if (categoryFilter.length > 0 && !categoryFilter.includes(String(entry.category).toLowerCase())) return false;
    if (tagFilter.length > 0) {
      const tags = Array.isArray(entry.tags) ? entry.tags.map((tag) => String(tag).toLowerCase()) : [];
      for (const tag of tagFilter) if (!tags.includes(tag)) return false;
    }
    return true;
  });

  const queryPhrase = tokens.join(' ');
  const matched = [];
  for (const entry of filtered) {
    const fieldTexts = {
      title: normalizePromptSearchText(typeof entry.title === 'string' ? entry.title : ''),
      aliases: normalizePromptSearchText(Array.isArray(entry.aliases) ? entry.aliases.join(' \n ') : ''),
      tags: normalizePromptSearchText(Array.isArray(entry.tags) ? entry.tags.join(' \n ') : ''),
      body: normalizePromptSearchText(typeof entry.body === 'string' ? entry.body : ''),
    };
    const fieldTokens = {
      title: tokenizePromptSearchText(fieldTexts.title),
      aliases: tokenizePromptSearchText(fieldTexts.aliases),
      tags: tokenizePromptSearchText(fieldTexts.tags),
      body: tokenizePromptSearchText(fieldTexts.body),
    };

    let score = 0;
    const matchedFields = new Set();
    const matchedTokens = [];
    let allTokensMatched = true;

    for (const token of tokens) {
      let tokenMatched = false;
      let bestForToken = null;
      for (const field of ['title', 'aliases', 'tags', 'body']) {
        let bestMatch = null;
        for (const docToken of fieldTokens[field]) {
          const candidate = matchSearchToken(token, docToken);
          if (candidate === null) continue;
          if (
            bestMatch === null ||
            MATCH_PRIORITY[candidate.kind] > MATCH_PRIORITY[bestMatch.kind] ||
            (MATCH_PRIORITY[candidate.kind] === MATCH_PRIORITY[bestMatch.kind] && candidate.distance < bestMatch.distance)
          ) {
            bestMatch = candidate;
          }
        }
        if (bestMatch === null) continue;
        tokenMatched = true;
        matchedFields.add(field);
        const weight = PROMPT_SEARCH_FIELD_WEIGHTS[field];
        const factor = bestMatch.kind === 'typo'
          ? Math.max(0.3, MATCH_FACTOR.typo - 0.15 * (bestMatch.distance - 1))
          : MATCH_FACTOR[bestMatch.kind];
        score += weight * factor;
        const contribution = weight * factor;
        if (bestForToken === null || contribution > bestForToken.contribution) {
          bestForToken = {
            token,
            field,
            kind: bestMatch.kind,
            distance: bestMatch.distance,
            contribution,
          };
        }
      }
      if (!tokenMatched) {
        allTokensMatched = false;
        break;
      }
      matchedTokens.push({ token, field: bestForToken.field, kind: bestForToken.kind, distance: bestForToken.distance });
    }
    if (!allTokensMatched) continue;

    if (fieldTexts.title.includes(queryPhrase)) score += 6;
    if (fieldTexts.aliases.includes(queryPhrase)) score += 3;
    if (fieldTexts.tags.includes(queryPhrase)) score += 2;
    if (fieldTexts.body.includes(queryPhrase)) score += 1;
    if (fieldTexts.title === queryPhrase) score += 4;

    matched.push({
      entry,
      score: Math.round(score * 1000) / 1000,
      matchedFields: ['title', 'aliases', 'tags', 'body'].filter((field) => matchedFields.has(field)),
      matchedTokens,
    });
  }

  matched.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aUpdated = typeof a.entry.updatedAt === 'string' ? a.entry.updatedAt : '';
    const bUpdated = typeof b.entry.updatedAt === 'string' ? b.entry.updatedAt : '';
    if (aUpdated !== bUpdated) return aUpdated < bUpdated ? 1 : -1;
    if (a.entry.templateId !== b.entry.templateId) return a.entry.templateId < b.entry.templateId ? -1 : 1;
    return String(a.entry.versionId).localeCompare(String(b.entry.versionId));
  });

  const results = matched.slice(0, limit).map((row, index) => {
    const entry = row.entry;
    return {
      rank: index + 1,
      templateId: entry.templateId,
      versionId: typeof entry.versionId === 'string' ? entry.versionId : null,
      workspaceId: entry.workspaceId,
      builtin: isBuiltinEntry(entry),
      title: typeof entry.title === 'string' ? entry.title : '',
      category: typeof entry.category === 'string' ? entry.category : '',
      tags: Array.isArray(entry.tags) ? [...entry.tags] : [],
      aliases: Array.isArray(entry.aliases) ? [...entry.aliases] : [],
      preview: typeof entry.preview === 'string' ? entry.preview : '',
      score: row.score,
      matchedFields: row.matchedFields,
      matchedTokens: row.matchedTokens,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
    };
  });

  return deepFreeze({
    schema: PROMPT_SEARCH_SCHEMA,
    query: queryText,
    normalizedQuery,
    tokens,
    scope,
    filters,
    total: matched.length,
    limit,
    results,
    facets,
    reason: null,
  });
}

/* ------------------------------------------------------------------------- */
/* Built-in templates (synthetic content only, read-only)                    */
/* ------------------------------------------------------------------------- */

export const BUILTIN_PROMPT_TEMPLATES = deepFreeze([
  {
    templateId: 'builtin.summarize',
    title: 'Summarize a document',
    body: [
      'Summarize {{source}} for {{audience}}.',
      '',
      'Keep the summary within {{length}}.',
      '',
      'Return:',
      '1. Three main points.',
      '2. Decisions or open questions.',
      '3. One recommended next step.',
    ].join('\n'),
    variables: [
      {
        name: 'source',
        label: 'Source',
        required: true,
        description: 'Paste the text (or describe the document) to summarize.',
        example: 'a synthetic project status note',
      },
      {
        name: 'audience',
        label: 'Audience',
        required: true,
        description: 'Who reads the summary?',
        example: 'the project owner',
      },
      {
        name: 'length',
        label: 'Length',
        required: false,
        defaultValue: 'five bullet points',
        description: 'Optional length limit.',
        example: 'five bullet points',
      },
    ],
    category: 'writing',
    tags: ['summary', 'reading', 'writing'],
    aliases: ['summarize text', 'summarise', 'تلخيص النص', 'ملخص'],
  },
  {
    templateId: 'builtin.code-review',
    title: 'Review a code change',
    body: [
      'Review this {{language}} change as a careful reviewer.',
      '',
      'Context: {{diff}}',
      '',
      'Report findings in this order:',
      '1. Correctness bugs and edge cases.',
      '2. Security or privacy risks.',
      '3. Missing tests.',
      '4. Smallest useful improvements.',
      '',
      'Do not invent facts. If context is missing, ask for it.',
    ].join('\n'),
    variables: [
      {
        name: 'language',
        label: 'Language',
        required: true,
        description: 'Programming language of the change.',
        example: 'TypeScript',
      },
      {
        name: 'diff',
        label: 'Change',
        required: true,
        description: 'Paste the diff or describe the change.',
        example: 'a synthetic two-line diff',
      },
    ],
    category: 'engineering',
    tags: ['code-review', 'review', 'quality'],
    aliases: ['code review', 'review code', 'review changes', 'مراجعة الكود'],
  },
  {
    templateId: 'builtin.plan-outline',
    title: 'Draft a plan',
    body: [
      'Draft a short plan for {{goal}}.',
      '',
      'Constraints: {{constraints}}',
      'Horizon: {{horizon}}',
      '',
      'Return: the goal, three milestones with checks, risks, and the first action.',
    ].join('\n'),
    variables: [
      {
        name: 'goal',
        label: 'Goal',
        required: true,
        description: 'What should the plan achieve?',
        example: 'organising a synthetic community event',
      },
      {
        name: 'constraints',
        label: 'Constraints',
        required: true,
        defaultValue: 'none stated',
        description: 'Limits the plan must respect.',
        example: 'none stated',
      },
      {
        name: 'horizon',
        label: 'Horizon',
        required: true,
        defaultValue: 'two weeks',
        description: 'Time available for the plan.',
        example: 'two weeks',
      },
    ],
    category: 'planning',
    tags: ['plan', 'outline', 'planning'],
    aliases: ['plan outline', 'draft plan', 'خطة', 'تخطيط'],
  },
  {
    templateId: 'builtin.ar-email-draft',
    title: 'صياغة رسالة إلى جهة',
    body: [
      'اكتب رسالة قصيرة ومهذبة باللغة {{language}} إلى {{recipient}}.',
      '',
      'الهدف: {{purpose}}',
      '',
      'اجعل الرسالة واضحة، واذكر طلباً واحداً، واختم بخطوة تالية.',
    ].join('\n'),
    variables: [
      {
        name: 'language',
        label: 'اللغة',
        required: true,
        defaultValue: 'العربية',
        description: 'لغة الرسالة.',
        example: 'العربية',
      },
      {
        name: 'recipient',
        label: 'المستلم',
        required: true,
        description: 'من الذي ستصل إليه الرسالة؟',
        example: 'فريق المشروع',
      },
      {
        name: 'purpose',
        label: 'الهدف',
        required: true,
        description: 'ما الطلب أو الرسالة الأساسية؟',
        example: 'طلب موعد للمراجعة',
      },
    ],
    category: 'communication',
    tags: ['email', 'صياغة', 'كتابة'],
    aliases: ['email draft', 'draft an email', 'إيميل', 'رسالة'],
  },
].map((definition) => ({
  ...definition,
  workspaceId: BUILTIN_WORKSPACE_ID,
  ownerId: 'builtin',
  builtin: true,
  createdAt: BUILTIN_PROMPT_CREATED_AT,
})));

/* ------------------------------------------------------------------------- */
/* The in-memory deterministic library                                       */
/* ------------------------------------------------------------------------- */

function normalizeNow(value) {
  let date;
  if (value instanceof Date) date = value;
  else if (typeof value === 'number' && Number.isFinite(value)) date = new Date(value);
  else if (typeof value === 'string' && value.trim()) date = new Date(value);
  else fail('invalid_clock', 'clock must return a Date, a finite epoch millisecond number or an ISO timestamp string');
  if (Number.isNaN(date.getTime())) fail('invalid_clock', 'clock returned an invalid timestamp');
  return date.toISOString();
}

function resolveClock(options) {
  if (options.clock !== undefined) {
    if (typeof options.clock !== 'function') fail('invalid_clock', 'options.clock must be a function');
    const clock = options.clock;
    return () => {
      let value;
      try {
        value = clock();
      } catch (error) {
        throw new PromptLibraryError('invalid_clock', 'options.clock threw while reading the time', {
          cause: error instanceof Error ? error.message : String(error),
        });
      }
      return normalizeNow(value);
    };
  }
  if (options.now !== undefined) {
    const fixed = normalizeNow(options.now);
    return () => fixed;
  }
  fail('missing_clock', 'createPromptLibrary requires an injected clock: options.clock() or options.now');
}

function actorOrDefault(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string' || !value.trim()) fail('invalid_options', 'actor id must be a non-empty string');
  const actor = value.trim();
  if (charLength(actor) > PROMPT_LIBRARY_LIMITS.maxActorChars) fail('invalid_options', 'actor id is too long');
  return actor;
}

function messageOf(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') fail('invalid_options', 'message must be a string');
  if (charLength(value) > PROMPT_LIBRARY_LIMITS.maxMessageChars) fail('invalid_options', 'message is too long');
  return value;
}

function authorizedListOption(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !id)) {
    fail('invalid_options', 'authorizedWorkspaceIds must be an array of non-empty strings');
  }
  return value;
}

function metaOf(meta) {
  if (meta === undefined || meta === null) return { by: undefined, message: '' };
  if (!isPlainObject(meta)) fail('invalid_options', 'meta must be an object');
  return { by: meta.by, message: messageOf(meta.message) };
}

function assertContentPatch(patch, extraKeys = []) {
  if (!isPlainObject(patch)) fail('invalid_patch', 'patch must be an object');
  const allowed = new Set([...PROMPT_CONTENT_FIELDS, ...extraKeys]);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) fail('invalid_patch', `unsupported template field in patch: ${key}`, { field: key });
  }
  return patch;
}

function mergedContent(base, patch) {
  const out = {};
  for (const field of PROMPT_CONTENT_FIELDS) out[field] = base[field];
  for (const field of PROMPT_CONTENT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) out[field] = patch[field];
  }
  return out;
}

function validateTemplateId(value) {
  if (typeof value !== 'string' || !value || value.length > PROMPT_LIBRARY_LIMITS.maxTemplateIdChars || !TEMPLATE_ID_RE.test(value)) {
    fail('invalid_templateId', 'templateId must be a short identifier using letters, digits, . _ : @ -', { field: 'templateId' });
  }
  return value;
}

function validateDraftId(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > PROMPT_LIBRARY_LIMITS.maxDraftIdChars ||
    !TEMPLATE_ID_RE.test(value)
  ) {
    fail('invalid_draftId', 'draftId must be a short identifier using letters, digits, . _ : @ -', { field: 'draftId' });
  }
  return value;
}

/**
 * Create a deterministic, purely in-memory Prompt Library.
 *
 * @param {object} options
 * @param {() => (string|number|Date)} [options.clock] injected clock function
 * @param {string|number|Date} [options.now] fixed clock value (alternative to clock)
 * @param {object} [options.snapshot] snapshot produced by `snapshot()` to restore
 * @param {boolean} [options.builtins=true] seed the read-only built-in templates
 *        (ignored when `snapshot` is supplied — the snapshot is authoritative)
 */
export function createPromptLibrary(options = {}) {
  if (!isPlainObject(options)) fail('invalid_options', 'createPromptLibrary options must be an object');
  const clock = resolveClock(options);
  const library = new PromptLibrary(clock);
  if (options.snapshot !== undefined) {
    library._loadSnapshot(options.snapshot);
  } else if (options.builtins !== false) {
    library._seedBuiltins();
  }
  return library;
}

/** Restore a library from a JSON-round-tripped snapshot. */
export function restorePromptLibrary(snapshot, options = {}) {
  if (!isPlainObject(options)) fail('invalid_options', 'restorePromptLibrary options must be an object');
  return createPromptLibrary({ ...options, snapshot });
}

class PromptLibrary {
  constructor(clock) {
    this._clock = clock;
    this._templates = new Map();
    this._versions = new Map();
    this._drafts = new Map();
  }

  _now() {
    return this._clock();
  }

  /* ----------------------------- lookup helpers -------------------------- */

  _requireTemplate(templateId) {
    if (typeof templateId !== 'string' || !templateId) fail('template_not_found', 'template not found');
    const template = this._templates.get(templateId);
    if (!template) fail('template_not_found', `template not found: ${templateId}`);
    return template;
  }

  _requireVersion(versionId) {
    if (typeof versionId !== 'string' || !versionId) fail('version_not_found', 'version not found');
    const version = this._versions.get(versionId);
    if (!version) fail('version_not_found', `version not found: ${versionId}`);
    return version;
  }

  _templateView(template) {
    const currentVersion = this._versions.get(template.currentVersionId);
    if (!currentVersion) fail('invalid_state', `template ${template.templateId} has no current version`);
    return deepFreeze({ ...template, currentVersion });
  }

  _authorized(template, authorizedWorkspaceIds) {
    if (!Array.isArray(authorizedWorkspaceIds)) return true;
    if (template.builtin) return true;
    return authorizedWorkspaceIds.includes(template.workspaceId);
  }

  _generateTemplateId(seed) {
    let attempt = 1;
    let id = `pt_${shortHash(`${seed}\0${attempt}`)}`;
    while (this._templates.has(id)) {
      attempt += 1;
      id = `pt_${shortHash(`${seed}\0${attempt}`)}`;
    }
    return id;
  }

  _nextVersionNumber(templateId) {
    let max = 0;
    for (const version of this._versions.values()) {
      if (version.templateId === templateId && version.versionNumber > max) max = version.versionNumber;
    }
    return max + 1;
  }

  _uniqueVersionId(base) {
    let id = base;
    let attempt = 2;
    while (this._versions.has(id)) {
      id = `${base}-${attempt}`;
      attempt += 1;
    }
    return id;
  }

  _buildVersion({
    templateId,
    workspaceId,
    versionNumber,
    parentVersionId,
    origin,
    content,
    createdAt,
    createdBy,
    message,
    restoredFromVersionId = null,
    forkedFrom = null,
  }) {
    const contentHash = computePromptContentHash(content);
    const baseId = `pv_${shortHash(`${templateId}\0${versionNumber}\0${contentHash}\0${createdAt}`)}`;
    const versionId = this._uniqueVersionId(baseId);
    const version = deepFreeze({
      schema: PROMPT_VERSION_SCHEMA,
      versionId,
      templateId,
      workspaceId,
      versionNumber,
      parentVersionId: parentVersionId ?? null,
      origin,
      contentHash,
      title: content.title,
      body: content.body,
      variables: content.variables,
      category: content.category,
      tags: content.tags,
      aliases: content.aliases,
      preview: previewFromNormalized(content),
      createdAt,
      createdBy,
      message: message ?? '',
      restoredFromVersionId,
      forkedFrom,
    });
    this._versions.set(versionId, version);
    return version;
  }

  _commitHead(template, version, now, updatedBy) {
    const updated = deepFreeze({
      ...template,
      currentVersionId: version.versionId,
      versionCount: template.versionCount + 1,
      updatedAt: now,
      updatedBy,
    });
    this._templates.set(template.templateId, updated);
    return updated;
  }

  /* ------------------------------ built-ins ------------------------------ */

  _seedBuiltins() {
    for (const definition of BUILTIN_PROMPT_TEMPLATES) {
      const content = normalizePromptTemplateContent(definition);
      const version = this._buildVersion({
        templateId: definition.templateId,
        workspaceId: BUILTIN_WORKSPACE_ID,
        versionNumber: 1,
        parentVersionId: null,
        origin: 'create',
        content,
        createdAt: BUILTIN_PROMPT_CREATED_AT,
        createdBy: 'builtin',
        message: 'Built-in template.',
      });
      const template = deepFreeze({
        schema: PROMPT_TEMPLATE_SCHEMA,
        templateId: definition.templateId,
        workspaceId: BUILTIN_WORKSPACE_ID,
        ownerId: 'builtin',
        builtin: true,
        currentVersionId: version.versionId,
        versionCount: 1,
        createdAt: BUILTIN_PROMPT_CREATED_AT,
        updatedAt: BUILTIN_PROMPT_CREATED_AT,
        createdBy: 'builtin',
        updatedBy: 'builtin',
        forkedFrom: null,
      });
      this._templates.set(template.templateId, template);
    }
  }

  /* ------------------------------ templates ------------------------------ */

  /**
   * Create an owner template with an immutable version 1.
   * `input`: { workspaceId, ownerId, title, body, variables?, category?, tags?,
   *            aliases?, templateId?, createdBy?, message? }
   */
  createTemplate(input) {
    if (!isPlainObject(input)) fail('invalid_template', 'template input must be an object');
    const workspaceId = normalizeId(input.workspaceId, 'workspaceId', {
      max: PROMPT_LIBRARY_LIMITS.maxWorkspaceIdChars,
    });
    const ownerId = normalizeId(input.ownerId, 'ownerId', {
      max: PROMPT_LIBRARY_LIMITS.maxWorkspaceIdChars,
    });
    const content = normalizePromptTemplateContent(input);
    const now = this._now();
    const createdBy = input.createdBy === undefined ? ownerId : actorOrDefault(input.createdBy, ownerId);
    const message = messageOf(input.message);

    let templateId;
    if (input.templateId !== undefined) {
      templateId = validateTemplateId(input.templateId);
      if (this._templates.has(templateId)) {
        fail('duplicate_template_id', `template id already exists: ${templateId}`);
      }
    } else {
      templateId = this._generateTemplateId(`${workspaceId}\0${ownerId}\0${now}\0${content.title}`);
    }

    const version = this._buildVersion({
      templateId,
      workspaceId,
      versionNumber: 1,
      parentVersionId: null,
      origin: 'create',
      content,
      createdAt: now,
      createdBy,
      message,
    });
    const template = deepFreeze({
      schema: PROMPT_TEMPLATE_SCHEMA,
      templateId,
      workspaceId,
      ownerId,
      builtin: false,
      currentVersionId: version.versionId,
      versionCount: 1,
      createdAt: now,
      updatedAt: now,
      createdBy,
      updatedBy: createdBy,
      forkedFrom: null,
    });
    this._templates.set(templateId, template);
    return this._templateView(template);
  }

  /**
   * Edit the current head: appends an immutable new version whose
   * parentVersionId is the previous head. Older versions are never modified.
   */
  editTemplate(templateId, patch = {}, meta = {}) {
    const template = this._requireTemplate(templateId);
    if (template.builtin) fail('builtin_read_only', 'built-in templates are read-only; fork the template to edit it');
    assertContentPatch(patch);
    const m = metaOf(meta);
    const head = this._requireVersion(template.currentVersionId);
    const content = normalizePromptTemplateContent(mergedContent(head, patch));
    const now = this._now();
    const createdBy = actorOrDefault(m.by, template.ownerId);
    const version = this._buildVersion({
      templateId,
      workspaceId: template.workspaceId,
      versionNumber: this._nextVersionNumber(templateId),
      parentVersionId: head.versionId,
      origin: 'edit',
      content,
      createdAt: now,
      createdBy,
      message: m.message,
    });
    const updated = this._commitHead(template, version, now, createdBy);
    return this._templateView(updated);
  }

  /**
   * Branch from any existing version (not necessarily the current head) inside
   * the same template. The new version records the source as its parent and
   * becomes the current head; the old branch stays in history.
   */
  branchVersion(templateId, fromVersionId, patch = {}, meta = {}) {
    const template = this._requireTemplate(templateId);
    if (template.builtin) fail('builtin_read_only', 'built-in templates are read-only; fork the template to edit it');
    assertContentPatch(patch);
    const m = metaOf(meta);
    const from = this._requireVersion(fromVersionId);
    if (from.templateId !== templateId) {
      fail('version_template_mismatch', 'source version does not belong to this template');
    }
    const content = normalizePromptTemplateContent(mergedContent(from, patch));
    const now = this._now();
    const createdBy = actorOrDefault(m.by, template.ownerId);
    const version = this._buildVersion({
      templateId,
      workspaceId: template.workspaceId,
      versionNumber: this._nextVersionNumber(templateId),
      parentVersionId: from.versionId,
      origin: 'branch',
      content,
      createdAt: now,
      createdBy,
      message: m.message,
    });
    const updated = this._commitHead(template, version, now, createdBy);
    return this._templateView(updated);
  }

  /**
   * Fork a template (owner or built-in) into a NEW template whose version 1
   * keeps a parentVersionId pointing at the source version. Lineage is
   * cross-template and preserved by `lineage()`.
   */
  forkTemplate(templateId, fromVersionId, overrides = {}, meta = {}) {
    const sourceTemplate = this._requireTemplate(templateId);
    const source = this._requireVersion(fromVersionId);
    if (source.templateId !== sourceTemplate.templateId) {
      fail('version_template_mismatch', 'source version does not belong to this template');
    }
    if (!isPlainObject(overrides)) fail('invalid_patch', 'fork overrides must be an object');
    assertContentPatch(overrides, ['templateId', 'workspaceId', 'ownerId']);
    const m = metaOf(meta);
    const now = this._now();

    const workspaceId = overrides.workspaceId !== undefined
      ? normalizeId(overrides.workspaceId, 'workspaceId', { max: PROMPT_LIBRARY_LIMITS.maxWorkspaceIdChars })
      : (sourceTemplate.builtin ? undefined : sourceTemplate.workspaceId);
    if (!workspaceId) {
      fail('workspace_required', 'forking a built-in template requires an owner workspaceId in overrides');
    }
    const ownerId = overrides.ownerId !== undefined
      ? normalizeId(overrides.ownerId, 'ownerId', { max: PROMPT_LIBRARY_LIMITS.maxWorkspaceIdChars })
      : (sourceTemplate.builtin ? undefined : sourceTemplate.ownerId);
    const resolvedOwner = ownerId ?? actorOrDefault(m.by, undefined);
    if (!resolvedOwner) {
      fail('owner_required', 'forking a built-in template requires an ownerId in overrides or meta.by');
    }
    const content = normalizePromptTemplateContent(mergedContent(source, overrides));

    let newTemplateId;
    if (overrides.templateId !== undefined) {
      newTemplateId = validateTemplateId(overrides.templateId);
      if (this._templates.has(newTemplateId)) {
        fail('duplicate_template_id', `template id already exists: ${newTemplateId}`);
      }
    } else {
      newTemplateId = this._generateTemplateId(
        `${sourceTemplate.templateId}\0${source.versionId}\0${workspaceId}\0${resolvedOwner}\0${now}\0${content.title}`,
      );
    }
    const createdBy = actorOrDefault(m.by, resolvedOwner);
    const forkedFrom = deepFreeze({ templateId: sourceTemplate.templateId, versionId: source.versionId });
    const version = this._buildVersion({
      templateId: newTemplateId,
      workspaceId,
      versionNumber: 1,
      parentVersionId: source.versionId,
      origin: 'fork',
      content,
      createdAt: now,
      createdBy,
      message: m.message,
      forkedFrom,
    });
    const template = deepFreeze({
      schema: PROMPT_TEMPLATE_SCHEMA,
      templateId: newTemplateId,
      workspaceId,
      ownerId: resolvedOwner,
      builtin: false,
      currentVersionId: version.versionId,
      versionCount: 1,
      createdAt: now,
      updatedAt: now,
      createdBy,
      updatedBy: createdBy,
      forkedFrom,
    });
    this._templates.set(newTemplateId, template);
    return this._templateView(template);
  }

  /**
   * Restore an older version's content as a NEW version. The current head
   * becomes its parent and `restoredFromVersionId` records what was restored.
   * Existing versions are never rewritten or deleted.
   */
  restoreVersion(templateId, versionId, meta = {}) {
    const template = this._requireTemplate(templateId);
    if (template.builtin) fail('builtin_read_only', 'built-in templates are read-only; fork the template to edit it');
    const m = metaOf(meta);
    const target = this._requireVersion(versionId);
    if (target.templateId !== templateId) {
      fail('version_template_mismatch', 'restored version does not belong to this template');
    }
    const head = this._requireVersion(template.currentVersionId);
    const content = deepFreeze(contentFromRecord(target));
    const now = this._now();
    const createdBy = actorOrDefault(m.by, template.ownerId);
    const version = this._buildVersion({
      templateId,
      workspaceId: template.workspaceId,
      versionNumber: this._nextVersionNumber(templateId),
      parentVersionId: head.versionId,
      origin: 'restore',
      content,
      createdAt: now,
      createdBy,
      message: m.message || `Restore version ${target.versionNumber}`,
      restoredFromVersionId: target.versionId,
    });
    const updated = this._commitHead(template, version, now, createdBy);
    return this._templateView(updated);
  }

  /* ------------------------------- reads --------------------------------- */

  getTemplate(templateId, options = {}) {
    if (!isPlainObject(options)) fail('invalid_options', 'getTemplate options must be an object');
    authorizedListOption(options.authorizedWorkspaceIds);
    const template = this._templates.get(templateId);
    if (!template) return null;
    if (options.authorizedWorkspaceIds !== undefined && !this._authorized(template, options.authorizedWorkspaceIds)) {
      return null;
    }
    return this._templateView(template);
  }

  getVersion(versionId, options = {}) {
    if (!isPlainObject(options)) fail('invalid_options', 'getVersion options must be an object');
    authorizedListOption(options.authorizedWorkspaceIds);
    const version = this._versions.get(versionId);
    if (!version) return null;
    if (options.authorizedWorkspaceIds !== undefined) {
      const template = this._templates.get(version.templateId);
      if (!template || !this._authorized(template, options.authorizedWorkspaceIds)) return null;
    }
    return version;
  }

  history(templateId) {
    const template = this._requireTemplate(templateId);
    const versions = [...this._versions.values()]
      .filter((version) => version.templateId === template.templateId)
      .sort((a, b) => a.versionNumber - b.versionNumber);
    return deepFreeze(versions);
  }

  /** Root → leaf chain of version references following parentVersionId. */
  lineage(versionId) {
    const chain = [];
    const seen = new Set();
    let current = this._requireVersion(versionId);
    while (current) {
      if (seen.has(current.versionId)) fail('lineage_cycle', 'version lineage contains a cycle');
      seen.add(current.versionId);
      chain.push({
        versionId: current.versionId,
        templateId: current.templateId,
        versionNumber: current.versionNumber,
        parentVersionId: current.parentVersionId,
        origin: current.origin,
        contentHash: current.contentHash,
        createdAt: current.createdAt,
      });
      if (!current.parentVersionId) break;
      const parent = this._versions.get(current.parentVersionId);
      if (!parent) fail('lineage_broken', `lineage parent is missing: ${current.parentVersionId}`);
      current = parent;
    }
    chain.reverse();
    return deepFreeze(chain);
  }

  /** Deterministic version graph for one template (same-template edges only). */
  versionTree(templateId) {
    const template = this._requireTemplate(templateId);
    const versions = this.history(templateId);
    const ids = new Set(versions.map((version) => version.versionId));
    const children = new Map();
    const edges = [];
    for (const version of versions) {
      if (version.parentVersionId && ids.has(version.parentVersionId)) {
        if (!children.has(version.parentVersionId)) children.set(version.parentVersionId, []);
        children.get(version.parentVersionId).push(version.versionId);
        edges.push({ fromVersionId: version.parentVersionId, toVersionId: version.versionId, kind: version.origin });
      }
    }
    const nodes = versions.map((version) => ({
      versionId: version.versionId,
      versionNumber: version.versionNumber,
      parentVersionId: version.parentVersionId,
      externalParentVersionId:
        version.parentVersionId && !ids.has(version.parentVersionId) ? version.parentVersionId : null,
      origin: version.origin,
      contentHash: version.contentHash,
      title: version.title,
      createdAt: version.createdAt,
      isCurrent: version.versionId === template.currentVersionId,
      isLeaf: !(children.get(version.versionId)?.length),
      childVersionIds: [...(children.get(version.versionId) ?? [])].sort(),
    }));
    return deepFreeze({
      schema: PROMPT_TREE_SCHEMA,
      templateId,
      currentVersionId: template.currentVersionId,
      rootVersionIds: versions.filter((version) => !version.parentVersionId || !ids.has(version.parentVersionId)).map((v) => v.versionId),
      leafVersionIds: nodes.filter((node) => node.isLeaf).map((node) => node.versionId),
      nodes,
      edges,
    });
  }

  /**
   * List template views. With `authorizedWorkspaceIds` supplied, owner templates
   * outside that set are excluded (built-ins are shared and controlled by
   * `includeBuiltin`). Optional: workspaceId, ownerId, category, tag, includeBuiltin.
   */
  listTemplates(options = {}) {
    if (!isPlainObject(options)) fail('invalid_options', 'listTemplates options must be an object');
    const includeBuiltin = options.includeBuiltin !== false;
    let authorized;
    if (options.authorizedWorkspaceIds !== undefined) {
      authorizedListOption(options.authorizedWorkspaceIds);
      authorized = new Set(options.authorizedWorkspaceIds);
    }
    let workspaceId;
    if (options.workspaceId !== undefined && options.workspaceId !== null) {
      if (typeof options.workspaceId !== 'string' || !options.workspaceId) {
        fail('invalid_options', 'workspaceId filter must be a non-empty string');
      }
      workspaceId = options.workspaceId;
    }
    const category = typeof options.category === 'string' ? options.category.trim().toLowerCase() : null;
    const tag = typeof options.tag === 'string' ? options.tag.trim().toLowerCase() : null;

    const selected = [];
    for (const template of this._templates.values()) {
      if (template.builtin) {
        if (!includeBuiltin) continue;
      } else if (authorized && !authorized.has(template.workspaceId)) {
        continue;
      }
      if (workspaceId !== undefined && template.workspaceId !== workspaceId) {
        if (!(template.builtin && includeBuiltin)) continue;
      }
      if (options.ownerId !== undefined && template.ownerId !== options.ownerId) continue;
      const view = this._templateView(template);
      if (category && view.currentVersion.category !== category) continue;
      if (tag && !view.currentVersion.tags.includes(tag)) continue;
      selected.push(view);
    }
    selected.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.templateId < b.templateId ? -1 : a.templateId > b.templateId ? 1 : 0;
    });
    return deepFreeze(selected);
  }

  /**
   * Scoped universal prompt search over current template heads. Requires
   * `options.authorizedWorkspaceIds`; unauthorized owner content is excluded
   * before scoring and never appears in results, total or facets.
   */
  search(query, options = {}) {
    if (!isPlainObject(options)) fail('invalid_options', 'search options must be an object');
    const entries = [];
    for (const template of this._templates.values()) {
      const version = this._versions.get(template.currentVersionId);
      if (!version) continue;
      entries.push({
        templateId: template.templateId,
        versionId: version.versionId,
        workspaceId: template.workspaceId,
        ownerId: template.ownerId,
        builtin: template.builtin,
        title: version.title,
        body: version.body,
        category: version.category,
        tags: version.tags,
        aliases: version.aliases,
        preview: version.preview,
        variables: version.variables.map((variable) => variable.name),
        createdAt: version.createdAt,
        updatedAt: template.updatedAt,
      });
    }
    return searchPromptIndex(entries, query, options);
  }

  compareVersions(fromVersionId, toVersionId) {
    return diffPromptVersions(this._requireVersion(fromVersionId), this._requireVersion(toVersionId));
  }

  /* ------------------------------- drafts -------------------------------- */

  _defaultDraftId(workspaceId, ownerId, templateId) {
    return `pd_${shortHash(`${workspaceId}\0${ownerId}\0${templateId ?? 'new'}`)}`;
  }

  _normalizeDraftContent(input, existing) {
    const pick = (field, fallback) =>
      Object.prototype.hasOwnProperty.call(input, field) && input[field] !== undefined
        ? input[field]
        : existing
          ? existing[field]
          : fallback;

    let title = pick('title', '');
    if (typeof title !== 'string') fail('invalid_draft', 'draft title must be a string', { field: 'title' });
    title = trimCollapse(title);
    if (charLength(title) > PROMPT_LIBRARY_LIMITS.maxTitleChars) {
      fail('invalid_draft', `draft title exceeds ${PROMPT_LIBRARY_LIMITS.maxTitleChars} characters`, { field: 'title' });
    }

    let body = pick('body', '');
    if (typeof body !== 'string') fail('invalid_draft', 'draft body must be a string', { field: 'body' });
    body = body.replace(/\r\n?/g, '\n');
    if (body.includes('\u0000')) fail('invalid_draft', 'draft body must not contain NUL', { field: 'body' });
    if (charLength(body) > PROMPT_LIBRARY_LIMITS.maxBodyChars) {
      fail('invalid_draft', `draft body exceeds ${PROMPT_LIBRARY_LIMITS.maxBodyChars} characters`, { field: 'body' });
    }

    const rawVariables = pick('variables', []);
    if (!Array.isArray(rawVariables)) fail('invalid_draft', 'draft variables must be an array', { field: 'variables' });
    const seenVariables = new Set();
    const variables = [];
    for (const item of rawVariables) {
      const def = normalizeVariableDefinition(item);
      if (seenVariables.has(def.name)) fail('invalid_draft', `duplicate draft variable: ${def.name}`, { field: 'variables' });
      seenVariables.add(def.name);
      variables.push(def);
    }

    const rawCategory = pick('category', 'general');
    const category = normalizeCategory(rawCategory);

    const tags = normalizeStringList(pick('tags', []), {
      field: 'tags',
      maxItems: PROMPT_LIBRARY_LIMITS.maxTags,
      maxChars: PROMPT_LIBRARY_LIMITS.maxTagChars,
      lowercase: true,
    });
    const aliases = normalizeStringList(pick('aliases', []), {
      field: 'aliases',
      maxItems: PROMPT_LIBRARY_LIMITS.maxAliases,
      maxChars: PROMPT_LIBRARY_LIMITS.maxAliasChars,
    });

    return deepFreeze({ title, body, variables, category, tags, aliases });
  }

  _normalizeCursor(cursor) {
    if (cursor === undefined || cursor === null) return null;
    if (!isPlainObject(cursor)) fail('invalid_draft', 'draft cursor must be an object or null');
    const field = cursor.field === undefined ? null : cursor.field;
    if (field !== null && typeof field !== 'string') fail('invalid_draft', 'draft cursor.field must be a string or null');
    const offset = cursor.offset === undefined ? 0 : cursor.offset;
    if (!Number.isInteger(offset) || offset < 0) fail('invalid_draft', 'draft cursor.offset must be a non-negative integer');
    return deepFreeze({ field, offset });
  }

  /**
   * Autosave a draft snapshot. Incomplete content is allowed (blank title/body
   * are fine so typing is never lost). Calling again updates the same draft
   * (same draftId — derived from workspace/owner/templateId when omitted),
   * increments `revision`, refreshes `savedAt` and keeps `createdAt`.
   *
   * `input`: { draftId?, templateId?, workspaceId, ownerId, baseVersionId?,
   *            title?, body?, variables?, category?, tags?, aliases?,
   *            cursor?: { field|null, offset } }
   */
  autosaveDraft(input) {
    if (!isPlainObject(input)) fail('invalid_draft', 'draft input must be an object');
    const now = this._now();
    const workspaceId = normalizeId(input.workspaceId, 'workspaceId', {
      max: PROMPT_LIBRARY_LIMITS.maxWorkspaceIdChars,
    });
    const ownerId = normalizeId(input.ownerId, 'ownerId', {
      max: PROMPT_LIBRARY_LIMITS.maxWorkspaceIdChars,
    });
    if (input.templateId !== undefined && input.templateId !== null && typeof input.templateId !== 'string') {
      fail('invalid_draft', 'draft templateId must be a string or null', { field: 'templateId' });
    }

    let draftId;
    let existing = null;
    if (input.draftId !== undefined) {
      draftId = validateDraftId(input.draftId);
      existing = this._drafts.get(draftId) ?? null;
    } else {
      const templateIdForId = input.templateId !== undefined ? input.templateId : null;
      draftId = this._defaultDraftId(workspaceId, ownerId, templateIdForId);
      existing = this._drafts.get(draftId) ?? null;
    }

    if (existing) {
      if (existing.workspaceId !== workspaceId || existing.ownerId !== ownerId) {
        fail('draft_owner_mismatch', 'draft belongs to a different workspace or owner');
      }
      if (input.templateId !== undefined && (input.templateId ?? null) !== existing.templateId) {
        fail('draft_template_mismatch', 'draft templateId cannot be changed');
      }
    }

    const templateId = existing
      ? existing.templateId
      : input.templateId === undefined
        ? null
        : input.templateId;
    let template = null;
    if (templateId !== null) {
      template = this._templates.get(templateId) ?? null;
      if (!template) fail('template_not_found', `template not found: ${templateId}`);
      if (template.workspaceId !== workspaceId) {
        fail('workspace_mismatch', 'draft workspace does not match the template workspace');
      }
    }

    let baseVersionId;
    if (input.baseVersionId !== undefined && input.baseVersionId !== null) {
      if (typeof input.baseVersionId !== 'string') fail('invalid_draft', 'draft baseVersionId must be a string or null');
      if (!template) fail('invalid_draft', 'draft baseVersionId requires a templateId');
      const base = this._versions.get(input.baseVersionId);
      if (!base || base.templateId !== template.templateId) {
        fail('version_not_found', `base version not found for template: ${input.baseVersionId}`);
      }
      baseVersionId = base.versionId;
    } else if (existing) {
      baseVersionId = existing.baseVersionId;
    } else {
      baseVersionId = template ? template.currentVersionId : null;
    }

    const content = this._normalizeDraftContent(input, existing);
    const cursor = Object.prototype.hasOwnProperty.call(input, 'cursor')
      ? this._normalizeCursor(input.cursor)
      : (existing ? existing.cursor : null);
    const contentHash = computePromptContentHash(content);
    const draft = deepFreeze({
      schema: PROMPT_DRAFT_SCHEMA,
      draftId,
      templateId,
      workspaceId,
      ownerId,
      baseVersionId,
      title: content.title,
      body: content.body,
      variables: content.variables,
      category: content.category,
      tags: content.tags,
      aliases: content.aliases,
      contentHash,
      revision: existing ? existing.revision + 1 : 1,
      createdAt: existing ? existing.createdAt : now,
      savedAt: now,
      cursor,
    });
    this._drafts.set(draftId, draft);
    return draft;
  }

  getDraft(draftId, options = {}) {
    if (!isPlainObject(options)) fail('invalid_options', 'getDraft options must be an object');
    authorizedListOption(options.authorizedWorkspaceIds);
    const draft = this._drafts.get(draftId);
    if (!draft) return null;
    if (options.authorizedWorkspaceIds !== undefined && !options.authorizedWorkspaceIds.includes(draft.workspaceId)) {
      return null;
    }
    return draft;
  }

  /** List draft snapshots (most recently saved first, then draftId). */
  listDrafts(options = {}) {
    if (!isPlainObject(options)) fail('invalid_options', 'listDrafts options must be an object');
    let authorized;
    if (options.authorizedWorkspaceIds !== undefined) {
      authorizedListOption(options.authorizedWorkspaceIds);
      authorized = new Set(options.authorizedWorkspaceIds);
    }
    const drafts = [...this._drafts.values()].filter((draft) => {
      if (authorized && !authorized.has(draft.workspaceId)) return false;
      if (options.workspaceId !== undefined && draft.workspaceId !== options.workspaceId) return false;
      if (options.ownerId !== undefined && draft.ownerId !== options.ownerId) return false;
      if (options.templateId !== undefined && draft.templateId !== options.templateId) return false;
      return true;
    });
    drafts.sort((a, b) => {
      if (a.savedAt !== b.savedAt) return a.savedAt < b.savedAt ? 1 : -1;
      return a.draftId < b.draftId ? -1 : a.draftId > b.draftId ? 1 : 0;
    });
    return deepFreeze(drafts);
  }

  discardDraft(draftId, options = {}) {
    if (!isPlainObject(options)) fail('invalid_options', 'discardDraft options must be an object');
    authorizedListOption(options.authorizedWorkspaceIds);
    const draft = this._drafts.get(draftId);
    if (!draft) return false;
    if (options.authorizedWorkspaceIds !== undefined && !options.authorizedWorkspaceIds.includes(draft.workspaceId)) {
      return false;
    }
    this._drafts.delete(draftId);
    return true;
  }

  /* ------------------------------ snapshots ------------------------------ */

  /**
   * Serialize all templates, versions and drafts into one deeply frozen,
   * JSON-safe snapshot. `capturedAt` comes from the injected clock.
   */
  snapshot() {
    const capturedAt = this._now();
    const templates = [...this._templates.values()].sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.templateId < b.templateId ? -1 : a.templateId > b.templateId ? 1 : 0;
    });
    const versions = [...this._versions.values()].sort((a, b) => {
      if (a.templateId !== b.templateId) return a.templateId < b.templateId ? -1 : 1;
      return a.versionNumber - b.versionNumber;
    });
    const drafts = [...this._drafts.values()].sort((a, b) => (a.draftId < b.draftId ? -1 : a.draftId > b.draftId ? 1 : 0));
    return deepFreeze({
      schema: PROMPT_SNAPSHOT_SCHEMA,
      version: PROMPT_LIBRARY_VERSION,
      capturedAt,
      templates: templates.map(clonePlain),
      versions: versions.map(clonePlain),
      drafts: drafts.map(clonePlain),
    });
  }

  _loadSnapshot(snapshot) {
    if (!isPlainObject(snapshot) || snapshot.schema !== PROMPT_SNAPSHOT_SCHEMA || snapshot.version !== PROMPT_LIBRARY_VERSION) {
      fail('invalid_snapshot', 'snapshot must be a shall.promptLibrary.snapshot.v1 object');
    }
    if (!Array.isArray(snapshot.templates) || !Array.isArray(snapshot.versions) || !Array.isArray(snapshot.drafts)) {
      fail('invalid_snapshot', 'snapshot templates, versions and drafts must be arrays');
    }
    const templates = new Map();
    const versions = new Map();
    const drafts = new Map();

    for (const raw of snapshot.templates) {
      if (!isPlainObject(raw) || raw.schema !== PROMPT_TEMPLATE_SCHEMA || typeof raw.templateId !== 'string') {
        fail('invalid_snapshot', 'snapshot contains an invalid template record');
      }
      if (templates.has(raw.templateId)) fail('invalid_snapshot', `duplicate template in snapshot: ${raw.templateId}`);
      if (typeof raw.currentVersionId !== 'string' || typeof raw.workspaceId !== 'string' || typeof raw.ownerId !== 'string') {
        fail('invalid_snapshot', `incomplete template record: ${raw.templateId}`);
      }
      if (typeof raw.builtin !== 'boolean') fail('invalid_snapshot', `template builtin flag invalid: ${raw.templateId}`);
      templates.set(raw.templateId, deepFreeze(clonePlain(raw)));
    }

    for (const raw of snapshot.versions) {
      if (!isPlainObject(raw) || raw.schema !== PROMPT_VERSION_SCHEMA || typeof raw.versionId !== 'string') {
        fail('invalid_snapshot', 'snapshot contains an invalid version record');
      }
      if (versions.has(raw.versionId)) fail('invalid_snapshot', `duplicate version in snapshot: ${raw.versionId}`);
      if (!templates.has(raw.templateId)) fail('invalid_snapshot', `version references a missing template: ${raw.versionId}`);
      if (!PROMPT_VERSION_ORIGINS.includes(raw.origin)) fail('invalid_snapshot', `version origin invalid: ${raw.versionId}`);
      if (typeof raw.title !== 'string' || typeof raw.body !== 'string' ||
          !Array.isArray(raw.variables) || !Array.isArray(raw.tags) || !Array.isArray(raw.aliases) ||
          typeof raw.category !== 'string' || typeof raw.preview !== 'string') {
        fail('invalid_snapshot', `version content is incomplete: ${raw.versionId}`);
      }
      if (typeof raw.contentHash !== 'string' || typeof raw.createdAt !== 'string' || typeof raw.createdBy !== 'string' ||
          (raw.parentVersionId !== null && typeof raw.parentVersionId !== 'string')) {
        fail('invalid_snapshot', `version metadata is incomplete: ${raw.versionId}`);
      }
      const content = contentFromRecord(raw);
      let expectedHash;
      let expectedPreview;
      try {
        expectedHash = computePromptContentHash(content);
        expectedPreview = previewFromNormalized(content);
      } catch {
        fail('invalid_snapshot', `version content cannot be hashed: ${raw.versionId}`);
      }
      if (expectedHash !== raw.contentHash) {
        fail('snapshot_hash_mismatch', `version content hash does not match: ${raw.versionId}`);
      }
      if (expectedPreview !== raw.preview) {
        fail('snapshot_hash_mismatch', `version preview does not match its content: ${raw.versionId}`);
      }
      versions.set(raw.versionId, deepFreeze(clonePlain(raw)));
    }

    for (const template of templates.values()) {
      const current = versions.get(template.currentVersionId);
      if (!current || current.templateId !== template.templateId) {
        fail('invalid_snapshot', `template currentVersionId is invalid: ${template.templateId}`);
      }
      for (const version of versions.values()) {
        if (version.templateId === template.templateId && version.workspaceId !== template.workspaceId) {
          fail('invalid_snapshot', `version workspace does not match template: ${version.versionId}`);
        }
        if (version.parentVersionId && !versions.has(version.parentVersionId)) {
          fail('invalid_snapshot', `version parent is missing: ${version.versionId}`);
        }
        if (version.restoredFromVersionId && !versions.has(version.restoredFromVersionId)) {
          fail('invalid_snapshot', `restoredFromVersionId is missing: ${version.versionId}`);
        }
      }
      const own = [...versions.values()].filter((version) => version.templateId === template.templateId);
      if (own.length !== template.versionCount) {
        fail('invalid_snapshot', `versionCount does not match history: ${template.templateId}`);
      }
      const numbers = own.map((version) => version.versionNumber).sort((a, b) => a - b);
      for (let index = 0; index < numbers.length; index += 1) {
        if (numbers[index] !== index + 1) {
          fail('invalid_snapshot', `version numbers are not contiguous: ${template.templateId}`);
        }
      }
    }

    for (const raw of snapshot.drafts) {
      if (!isPlainObject(raw) || raw.schema !== PROMPT_DRAFT_SCHEMA || typeof raw.draftId !== 'string') {
        fail('invalid_snapshot', 'snapshot contains an invalid draft record');
      }
      if (drafts.has(raw.draftId)) fail('invalid_snapshot', `duplicate draft in snapshot: ${raw.draftId}`);
      if (typeof raw.workspaceId !== 'string' || typeof raw.ownerId !== 'string') {
        fail('invalid_snapshot', `draft owner is missing: ${raw.draftId}`);
      }
      if (typeof raw.title !== 'string' || typeof raw.body !== 'string' ||
          !Array.isArray(raw.variables) || typeof raw.category !== 'string' ||
          !Array.isArray(raw.tags) || !Array.isArray(raw.aliases) ||
          typeof raw.contentHash !== 'string' || !Number.isInteger(raw.revision) || raw.revision < 1 ||
          typeof raw.createdAt !== 'string' || typeof raw.savedAt !== 'string') {
        fail('invalid_snapshot', `draft content is incomplete: ${raw.draftId}`);
      }
      if (raw.templateId !== null && typeof raw.templateId !== 'string') {
        fail('invalid_snapshot', `draft templateId is invalid: ${raw.draftId}`);
      }
      if (raw.baseVersionId !== null && typeof raw.baseVersionId !== 'string') {
        fail('invalid_snapshot', `draft baseVersionId is invalid: ${raw.draftId}`);
      }
      const content = {
        title: raw.title,
        body: raw.body,
        variables: raw.variables,
        category: raw.category,
        tags: raw.tags,
        aliases: raw.aliases,
      };
      let expectedHash;
      try {
        expectedHash = computePromptContentHash(content);
      } catch {
        fail('invalid_snapshot', `draft content cannot be hashed: ${raw.draftId}`);
      }
      if (expectedHash !== raw.contentHash) {
        fail('snapshot_hash_mismatch', `draft content hash does not match: ${raw.draftId}`);
      }
      if (raw.templateId !== null && raw.templateId !== undefined && !templates.has(raw.templateId)) {
        fail('invalid_snapshot', `draft references a missing template: ${raw.draftId}`);
      }
      drafts.set(raw.draftId, deepFreeze(clonePlain(raw)));
    }

    this._templates = templates;
    this._versions = versions;
    this._drafts = drafts;
  }

  /** Re-verify in-memory hashes and structural references. */
  verifyIntegrity() {
    const errors = [];
    for (const version of this._versions.values()) {
      if (!verifyPromptVersionContentHash(version)) {
        errors.push({ code: 'content_hash_mismatch', versionId: version.versionId });
      }
      try {
        if (previewFromNormalized(contentFromRecord(version)) !== version.preview) {
          errors.push({ code: 'preview_mismatch', versionId: version.versionId });
        }
      } catch {
        errors.push({ code: 'preview_invalid', versionId: version.versionId });
      }
      if (version.parentVersionId && !this._versions.has(version.parentVersionId)) {
        errors.push({ code: 'missing_parent', versionId: version.versionId });
      }
    }
    for (const template of this._templates.values()) {
      const current = this._versions.get(template.currentVersionId);
      if (!current || current.templateId !== template.templateId) {
        errors.push({ code: 'invalid_current_version', templateId: template.templateId });
      }
    }
    for (const draft of this._drafts.values()) {
      try {
        if (computePromptContentHash(contentFromRecord(draft)) !== draft.contentHash) {
          errors.push({ code: 'draft_hash_mismatch', draftId: draft.draftId });
        }
      } catch {
        errors.push({ code: 'draft_hash_invalid', draftId: draft.draftId });
      }
    }
    return deepFreeze({ ok: errors.length === 0, errors });
  }
}
