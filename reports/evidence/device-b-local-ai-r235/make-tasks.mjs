#!/usr/bin/env node
// make-tasks.mjs — builds tasks.json for the Device B local-model concurrency experiment.
//
// Task: DEVICE-B-LOCAL-AI-CONCURRENCY · tree tree-5b69afa374319480 · worker w818
//
// Reads three real repository files from this worktree and embeds them verbatim
// into prompts (no secrets; source files only). Each task carries a deterministic
// oracle that local-model-workers.mjs grades in-process.
//
// Usage: node make-tasks.mjs            (writes ./tasks.json next to this file)

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const OUT = path.join(HERE, 'tasks.json');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

const HEAD = git(['rev-parse', 'HEAD']);
const COMMIT_ISO = git(['log', '-1', '--format=%cI']);

function fileMeta(rel) {
  const bytes = readFileSync(path.join(ROOT, rel));
  const content = bytes.toString('utf8');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const lines = content.split('\n');
  const loc = lines.length - (lines[lines.length - 1] === '' ? 1 : 0);
  return { rel, content, sha256, bytes: bytes.length, loc };
}

const escapeFile = fileMeta('packages/shall-render/src/escape.js');
const pkgFile = fileMeta('packages/shall-render/package.json');
const backupFile = fileMeta('scripts/backup.mjs');

const tasks = [];

// ---------------------------------------------------------------------------
// T1 — repo summary JSON of a real small module (deterministic facts).
// ---------------------------------------------------------------------------
tasks.push({
  id: 'T1_repo_summary_json',
  title: 'Repository summary JSON — packages/shall-render/src/escape.js',
  kind: 'repo_summary_json',
  sources: [{ path: escapeFile.rel, sha256: escapeFile.sha256, bytes: escapeFile.bytes, loc: escapeFile.loc }],
  maxTokens: 220,
  prompt: [
    'You are a repository analyst. Read this real repository file, then return a JSON summary.',
    '',
    '<file path="packages/shall-render/src/escape.js">',
    escapeFile.content,
    '</file>',
    '',
    'Return ONLY one JSON object (no markdown fences, no prose) with exactly these keys:',
    '{',
    '  "path": "<the file path>",',
    '  "language": "javascript",',
    '  "loc": <integer: number of lines in the file, the same as wc -l>,',
    '  "exports": ["<exported function name>", ...],',
    '  "purpose": "<one sentence, at most 35 words, saying what the module does>"',
    '}',
    '',
    'Rules: "exports" lists only exported function names, in source order. Do not add other keys.',
  ].join('\n'),
  oracle: {
    kind: 'summary_json',
    requiredKeys: ['path', 'language', 'loc', 'exports', 'purpose'],
    expected: {
      path: 'packages/shall-render/src/escape.js',
      language: 'javascript',
      loc: escapeFile.loc,
      exports: ['escapeHtml', 'normalizeLanguage', 'sanitizeLinkUrl', 'isSafeLinkUrl'],
    },
    // purpose must be a sentence of 5-45 words mentioning escaping + HTML.
    purposePatterns: ['escap', 'html'],
  },
});

// ---------------------------------------------------------------------------
// T2 — structured extraction from a real package manifest.
// ---------------------------------------------------------------------------
tasks.push({
  id: 'T2_structured_extraction_pkg',
  title: 'Structured extraction — packages/shall-render/package.json',
  kind: 'structured_extraction',
  sources: [{ path: pkgFile.rel, sha256: pkgFile.sha256, bytes: pkgFile.bytes, loc: pkgFile.loc }],
  maxTokens: 200,
  prompt: [
    'Read this real package manifest and extract its facts.',
    '',
    '<file path="packages/shall-render/package.json">',
    pkgFile.content,
    '</file>',
    '',
    'Return ONLY one JSON object (no markdown fences, no prose) with exactly these keys:',
    '{',
    '  "name": "<package name>",',
    '  "version": "<version>",',
    '  "type": "<module type>",',
    '  "main": "<main entry>",',
    '  "test_script": "<the value of scripts.test>",',
    '  "engines_node": "<the value of engines.node>",',
    '  "export_keys": ["<each key of the exports object, in file order>"]',
    '}',
  ].join('\n'),
  oracle: {
    kind: 'structured_extraction',
    requiredKeys: ['name', 'version', 'type', 'main', 'test_script', 'engines_node', 'export_keys'],
    expected: {
      name: '@shall/shall-render',
      version: '0.1.0',
      type: 'module',
      main: 'src/index.js',
      test_script: 'node --test test/*.test.js',
      engines_node: '>=22.5',
      export_keys: ['.', './rich.css'],
    },
  },
});

// ---------------------------------------------------------------------------
// T3 — documentation / review prep over a real script.
// ---------------------------------------------------------------------------
tasks.push({
  id: 'T3_review_prep_backup_script',
  title: 'Documentation / review prep — scripts/backup.mjs',
  kind: 'review_prep',
  sources: [{ path: backupFile.rel, sha256: backupFile.sha256, bytes: backupFile.bytes, loc: backupFile.loc }],
  maxTokens: 300,
  prompt: [
    'You are preparing a short review brief for a code reviewer. Read this real repository script.',
    '',
    '<file path="scripts/backup.mjs">',
    backupFile.content,
    '</file>',
    '',
    'Return ONLY one JSON object (no markdown fences, no prose) with exactly these keys:',
    '{',
    '  "summary": "<one sentence, at most 35 words, saying what the script does>",',
    '  "env_vars": ["<environment variable names the script reads, in source order>"],',
    '  "imports": ["<module specifiers the script imports, in source order>"],',
    '  "missing_passphrase_exit_code": <number: the exit code used when the passphrase is missing>,',
    '  "review_risks": ["<one or two short risk notes for a reviewer>"]',
    '}',
  ].join('\n'),
  oracle: {
    kind: 'review_prep',
    requiredKeys: ['summary', 'env_vars', 'imports', 'missing_passphrase_exit_code', 'review_risks'],
    expected: {
      env_vars: ['SHALL_BACKUP_PASSPHRASE', 'SHALL_BACKUP_DIR'],
      imports: ['@shall/shall-backup', 'node:path', 'node:url'],
      missing_passphrase_exit_code: 2,
    },
    summaryPatterns: ['backup', 'passphrase|encrypt|secret'],
    riskPattern: 'passphrase|secret|password|environment|env var|\\benv\\b',
  },
});

// ---------------------------------------------------------------------------
// T4 — code generation from a spec derived from the repo's escape.js + tests.
// (No source code is given to the model: spec only, deterministic execute oracle.)
// ---------------------------------------------------------------------------
const encode = (v) => (typeof v === 'string' ? v : { literal: v });
tasks.push({
  id: 'T4_codegen_normalize_language',
  title: 'Code generation — normalizeLanguage(value) from spec',
  kind: 'codegen',
  sources: [
    { path: 'packages/shall-render/src/escape.js', sha256: escapeFile.sha256, bytes: escapeFile.bytes, note: 'spec derived from this function' },
    { path: 'packages/shall-render/test/security.test.js', sha256: fileMeta('packages/shall-render/test/security.test.js').sha256, note: 'golden cases for the spec' },
  ],
  maxTokens: 260,
  prompt: [
    'Write a JavaScript helper for a Markdown renderer security layer.',
    '',
    'Specification for normalizeLanguage(value):',
    '- If value is not a string, return \'\'.',
    '- Otherwise trim it and convert it to lower case.',
    '- Keep the trimmed lower-case result only when it matches this rule: the first character must be a lower-case ASCII letter (a-z) or digit (0-9), and zero to 31 more characters may follow, each from a-z, 0-9, underscore (_), plus (+), hash (#), dot (.) or hyphen (-). Total length is 1 to 32.',
    '- In every other case return \'\'.',
    '',
    'Return ONLY one fenced JavaScript code block containing an exported function declaration named normalizeLanguage. No prose, no tests.',
    '',
    '```js',
    'export function normalizeLanguage(value) { ... }',
    '```',
  ].join('\n'),
  oracle: {
    kind: 'codegen_normalize_language',
    tests: [
      { label: 'trim_and_lower', input: '  JavaScript ', expected: 'javascript' },
      { label: 'c_plus_plus', input: 'c++', expected: 'c++' },
      { label: 'reject_markup', input: 'js"><img src=x>', expected: '' },
      { label: 'non_string_number', input: 42, expected: '' },
      { label: 'non_string_null', input: null, expected: '' },
      { label: 'max_len_32', input: 'a'.repeat(32), expected: 'a'.repeat(32) },
      { label: 'too_long_33', input: 'a'.repeat(33), expected: '' },
      { label: 'allowed_charset', input: ' py-thon_3.1+2#x ', expected: 'py-thon_3.1+2#x' },
      { label: 'leading_punctuation', input: '...', expected: '' },
      { label: 'upper_only', input: 'JS', expected: 'js' },
      { label: 'empty', input: '', expected: '' },
      { label: 'spaces_only', input: '   ', expected: '' },
      { label: 'inner_space', input: 'java script', expected: '' },
    ],
  },
});

const doc = {
  schema: 'shall.device-b-local-ai-concurrency.tasks.v1',
  task: 'DEVICE-B-LOCAL-AI-CONCURRENCY',
  tree: 'tree-5b69afa374319480',
  worker: 'w818-device-b-local-ai',
  commit: HEAD,
  commitDate: COMMIT_ISO,
  generatedAt: new Date().toISOString(),
  note: 'Prompts embed real repository files from this commit verbatim; no secrets. Deterministic oracles are graded by local-model-workers.mjs. T4 is a spec-only codegen task.',
  tasks,
};

writeFileSync(OUT, JSON.stringify(doc, null, 2));
console.log(`wrote ${OUT} (${tasks.length} tasks, commit ${HEAD})`);
for (const t of tasks) console.log(` - ${t.id}  prompt_chars=${t.prompt.length}  maxTokens=${t.maxTokens}`);
