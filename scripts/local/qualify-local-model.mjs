#!/usr/bin/env node
// Local-only qualification suite for the installed Ollama coder model.
//
// Task: QUALIFY-INSTALLED-CODER-7B (P0) · tree tree-5b69afa374319480
// Directive: Round 230 addendum — local AI qualification (Vanthor, Device A / M5).
//
// What this harness does
// ----------------------
//   * Builds a 10-task suite covering the qualification directive's task types:
//     repo understanding, documentation, code generation, refactoring,
//     structured JSON, tool calling, test generation, debugging, context
//     compression and independent review.
//   * Every task is scored by deterministic oracles: JSON schema/exact-value
//     checks, containment checks, and generated code/tests executed in a
//     throw-away Node sandbox (Node permission model: read-only to the temp
//     dir, no child processes / workers / addons).
//   * `--self-test` runs the oracles against a gold fixture (must fully pass)
//     and a bad fixture (must be rejected) for every task. No model inference.
//   * Before touching the model it applies a fail-closed resource guard
//     (available memory >= 12 GiB, 1-minute load per core <= 1.0, idle CPU,
//     memory-pressure percentage, thermal state, /api/ps empty, exact model
//     digest). If any gate fails it writes a `resource_guard_blocked` evidence
//     file and performs NO inference.
//   * Inference is localhost Ollama only (`/api/chat`, streaming). One small
//     request at a time; num_ctx=4096; capped num_predict (300-700);
//     temperature=0; fixed seed; keep_alive=0 on the final request of each
//     task; after every task it verifies /api/ps is empty, and only unloads
//     the model it loaded itself (it refuses to run if /api/ps was not empty).
//   * Records per-task model/options/seed, TTFT, wall time, token counts and
//     tok/s, sampled Ollama RSS peak + delta, peak runner RSS, harness RSS,
//     sampled load/CPU, RAM before/after, timeouts and errors.
//
// Safety boundaries: no downloads, no `ollama pull`, no cloud endpoints, no
// SSH, no credentials/Keychain, no edits to runtime/policy/app code. Nothing
// is imported by the application; the only outputs are this evidence JSON and
// an optional report written by the caller.
//
// Exit codes: 0 completed (model verdicts may be fail), 3 resource guard
// blocked (evidence written; no inference), 4 partial execution, 2 usage,
// 1 harness/preflight error.
//
// Usage:
//   node scripts/local/qualify-local-model.mjs --self-test
//   node scripts/local/qualify-local-model.mjs            # guarded run
//   node scripts/local/qualify-local-model.mjs --plan     # guard sample only
//
// There are no npm dependencies. Node >= 24 is required for the sandbox flags.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

export const SCHEMA = 'shall.local-ai-qualification.v1';
export const HARNESS_VERSION = '1.0.0';
export const TASK = Object.freeze({
  id: 'QUALIFY-INSTALLED-CODER-7B',
  priority: 'P0',
  tree: 'tree-5b69afa374319480',
  worker: 'w795-qualify-coder7b',
  directive: 'Round 230 addendum — local AI qualification (Vanthor)',
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');

export const DEFAULT_MODEL = 'qwen2.5-coder:7b';
// Digest observed in the 2026-12-25 Device A inventory (/api/tags) and used by
// w780. A mismatch blocks the run instead of silently qualifying another blob.
export const EXPECTED_MODEL_DIGEST =
  'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364';
export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_OUT =
  'reports/evidence/local-ai-qwen2.5-coder-7b-qualification-2026-12-25.json';

export const REQUIRED_TASK_TYPES = Object.freeze([
  'repo_understanding',
  'documentation',
  'code_generation',
  'refactoring',
  'structured_json',
  'tool_calling',
  'test_generation',
  'debugging',
  'context_compression',
  'independent_review',
]);

export const EXIT = Object.freeze({ OK: 0, ERROR: 1, USAGE: 2, GUARD_BLOCKED: 3, PARTIAL: 4 });

export const DEFAULT_GUARD_POLICY = Object.freeze({
  minAvailableGiB: 12,
  maxLoadPerCore: 1.0, // localAIResourceScheduler default cpuLoadPerCoreDefer
  minIdleCpuPercent: 15,
  minMemoryPressureFreePercent: 25,
  requireOllamaPsEmpty: true,
  requireThermalNominal: true,
});

const SYSTEM_PROMPT =
  'You are a careful senior JavaScript engineer. Follow the required output format exactly. Do not invent facts.';

const TARGET_REPO_FILE = 'packages/shall-render/src/escape.js';
const TOOL_PATHS = Object.freeze({
  read: 'read_repository_file',
  list: 'list_repository_files',
});
const TOOL_TARGET = { path: TARGET_REPO_FILE };

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function round(value, digits = 3) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function nowIso() {
  return new Date().toISOString();
}
function truncate(value, max = 400) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > max ? `${s.slice(0, max)}…[+${s.length - max} chars]` : s;
}
function canon(value) {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
function deepEqual(a, b) {
  return canon(a) === canon(b);
}
function git(args) {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 8000 }).trim();
  } catch {
    return null;
  }
}
function fenced(code, lang = 'js') {
  return '```' + lang + '\n' + code + '\n```';
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function usage() {
  return [
    'Vanthor local-model qualification harness (dependency-free, localhost-only)',
    '',
    'Usage:',
    '  node scripts/local/qualify-local-model.mjs --self-test',
    '  node scripts/local/qualify-local-model.mjs [options]',
    '  node scripts/local/qualify-local-model.mjs --plan',
    '',
    'Options:',
    '  --self-test                 No inference. Validate every oracle against gold + bad fixtures.',
    '  --plan                      Sample the resource guard and print the plan; writes no evidence.',
    '  --model=<name>              Ollama model to qualify (default qwen2.5-coder:7b).',
    '  --out=<path>                Evidence output path (relative to repo root).',
    '  --base-url=<url>            Loopback Ollama URL (default http://127.0.0.1:11434).',
    '  --num-ctx=<n>               Context length per request (default 4096, hard cap 8192).',
    '  --seed=<n>                  Deterministic seed (default 795).',
    '  --temperature=<n>           Default 0.',
    '  --timeout-ms=<n>            Base per-task timeout (default 120000).',
    '  --max-total-ms=<n>          Whole-run budget (default 900000).',
    '  --min-available-gib=<n>     Guard: minimum available memory GiB (default 12).',
    '  --max-load-per-core=<n>     Guard: max 1-minute load per logical core (default 1.0).',
    '  --min-idle-cpu-percent=<n>  Guard: minimum idle CPU over a 600ms sample (default 15).',
    '  --tasks=<a,b>               Optional subset of task ids (for a targeted re-run; not a full pass).',
    '  --help                      This text.',
    '',
    'Exit codes: 0 completed, 3 resource guard blocked, 4 partial, 2 usage, 1 error.',
  ].join('\n');
}

export function parseArgs(argv) {
  const args = {
    selfTest: false,
    plan: false,
    help: false,
    model: DEFAULT_MODEL,
    out: DEFAULT_OUT,
    baseUrl: DEFAULT_BASE_URL,
    numCtx: 4096,
    seed: 795,
    temperature: 0,
    timeoutMs: 120000,
    maxTotalMs: 900000,
    minAvailableGib: DEFAULT_GUARD_POLICY.minAvailableGiB,
    maxLoadPerCore: DEFAULT_GUARD_POLICY.maxLoadPerCore,
    minIdleCpuPercent: DEFAULT_GUARD_POLICY.minIdleCpuPercent,
    tasks: null,
  };
  for (const raw of argv) {
    if (raw === '--self-test') { args.selfTest = true; continue; }
    if (raw === '--plan') { args.plan = true; continue; }
    if (raw === '--help' || raw === '-h') { args.help = true; continue; }
    const m = /^--([a-z0-9-]+)=(.*)$/s.exec(raw);
    if (!m) {
      throw new UsageError(`unknown argument: ${raw}`);
    }
    const [, key, value] = m;
    const num = () => {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new UsageError(`--${key} expects a number`);
      return n;
    };
    switch (key) {
      case 'model': args.model = value; break;
      case 'out': args.out = value; break;
      case 'base-url': args.baseUrl = value; break;
      case 'num-ctx': args.numCtx = num(); break;
      case 'seed': args.seed = num(); break;
      case 'temperature': args.temperature = num(); break;
      case 'timeout-ms': args.timeoutMs = num(); break;
      case 'max-total-ms': args.maxTotalMs = num(); break;
      case 'min-available-gib': args.minAvailableGib = num(); break;
      case 'max-load-per-core': args.maxLoadPerCore = num(); break;
      case 'min-idle-cpu-percent': args.minIdleCpuPercent = num(); break;
      case 'tasks': args.tasks = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      default: throw new UsageError(`unknown option: --${key}`);
    }
  }
  if (!Number.isFinite(args.numCtx) || args.numCtx < 1024 || args.numCtx > 8192) {
    throw new UsageError('--num-ctx must be in 1024..8192 (hard cap keeps the run small)');
  }
  if (args.temperature < 0 || args.temperature > 1) throw new UsageError('--temperature must be in 0..1');
  return args;
}

export class UsageError extends Error {}

// ---------------------------------------------------------------------------
// Output extraction + JSON parsing helpers
// ---------------------------------------------------------------------------

export function extractFencedBlocks(text) {
  const blocks = [];
  if (typeof text !== 'string') return blocks;
  const re = /```([^\n`]*)\r?\n?([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    blocks.push({ lang: m[1].trim().toLowerCase(), code: m[2].replace(/\s+$/, '') });
  }
  return blocks;
}

/**
 * Pick the JS code block from a model response. Also accepts an unclosed fence
 * (output truncated at num_predict) and, as a last resort, raw code-looking text.
 */
export function extractJsCode(text, options = {}) {
  const blocks = extractFencedBlocks(text);
  const jsLangs = new Set(['js', 'javascript', 'mjs', 'node', 'jsx', 'cjs']);
  let candidates = blocks.filter((b) => jsLangs.has(b.lang));
  if (candidates.length === 0) candidates = blocks;
  if (options.prefer instanceof RegExp) {
    const preferred = candidates.filter((b) => options.prefer.test(b.code));
    if (preferred.length > 0) candidates = preferred;
  }
  let chosen = candidates.length > 0 ? candidates[0] : null;
  let source = chosen ? 'fence' : null;
  if (!chosen && typeof text === 'string' && text.includes('```')) {
    const m = /```([a-zA-Z]*)\r?\n([\s\S]+)$/.exec(text);
    if (m) {
      chosen = { lang: m[1].toLowerCase(), code: m[2] };
      source = 'unclosed-fence';
    }
  }
  if (!chosen && typeof text === 'string') {
    const t = text.trim();
    if (/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?(?:function|const|let|class)\s/.test(t)) {
      chosen = { lang: 'raw', code: t };
      source = 'raw-text';
    }
  }
  if (!chosen) return { code: null, source: null, lang: null, blockCount: blocks.length };
  return { code: chosen.code.trim(), source, lang: chosen.lang, blockCount: blocks.length };
}

/** Parse JSON that is supposed to be the whole answer; tolerate a single fence. */
export function tryParseJson(text) {
  if (typeof text !== 'string') return { ok: false, error: 'not a string' };
  let t = text.trim();
  let fenced = false;
  const fence = /^```[a-zA-Z0-9_-]*\r?\n?([\s\S]*?)\r?\n?```$/.exec(t);
  if (fence) {
    t = fence[1].trim();
    fenced = true;
  }
  try {
    return { ok: true, value: JSON.parse(t), fenced, extracted: false };
  } catch (firstError) {
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return { ok: true, value: JSON.parse(t.slice(start, end + 1)), fenced, extracted: true };
      } catch {
        /* fall through */
      }
    }
    return { ok: false, error: String(firstError.message).slice(0, 200), fenced };
  }
}

/**
 * If the model omitted the `export` keyword but did declare the function,
 * append the missing named export so the oracle can import it (same convention
 * as w780's harness). Returns what was appended for the evidence record.
 */
export function prepareModule(code, exportNames) {
  let out = String(code ?? '').trim();
  const appended = [];
  for (const name of exportNames) {
    const exported = new RegExp(
      `export\\s+(?:async\\s+)?(?:function|class|const|let|var)\\s+${name}\\b` +
        `|export\\s*(?:\\{[^}]*\\b${name}\\b[^}]*\\})`,
      'm',
    ).test(out);
    if (exported) continue;
    const declared = new RegExp(
      `(?:^|\\n)\\s*(?:async\\s+)?(?:function|class|const|let|var)\\s+${name}\\b`,
    ).test(out);
    if (declared) {
      out += `\nexport { ${name} };`;
      appended.push(name);
    }
  }
  return { code: out, appended };
}

// ---------------------------------------------------------------------------
// Sandbox (Node permission model) + module oracles
// ---------------------------------------------------------------------------

/**
 * Run a tiny script in a fresh temp dir with Node's permission model enabled:
 * filesystem reads limited to the sandbox dir + /tmp, no writes, no child
 * processes, no workers, no addons. This is a process-local JS sandbox, not an
 * OS jail; the generated code originates from a local model on fixtures only.
 */
export function runInSandbox({ files, entry, nodeArgs = [], timeoutMs = 25000 }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shall-qualify-'));
  try {
    const real = realpathSync(dir);
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(path.join(dir, name), content);
    }
    const allow = new Set([`${real}/`, `${dir}/`, '/tmp/', '/private/tmp/']);
    const permArgs = ['--permission'];
    for (const p of allow) permArgs.push(`--allow-fs-read=${p}`);
    const started = performance.now();
    const res = spawnSync(process.execPath, [...permArgs, ...nodeArgs, entry], {
      cwd: real,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, NODE_OPTIONS: '', NODE_TEST_CONTEXT: '' },
    });
    const timedOut = Boolean(res.error && res.error.code === 'ETIMEDOUT');
    return {
      status: res.status,
      signal: res.signal,
      timedOut,
      error: res.error ? String(res.error.message).slice(0, 300) : null,
      durationMs: round(performance.now() - started, 1),
      stdout: res.stdout || '',
      stderr: res.stderr || '',
    };
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}

const ORACLE_HEAD = String.raw`import assert from 'node:assert/strict';
const results = [];
function check(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (err) { results.push({ name, ok: false, error: String((err && err.message) || err).slice(0, 500) }); }
}
let mod = null;
try { mod = await import('./solution.mjs'); }
catch (err) { results.push({ name: 'module_import', ok: false, error: String((err && err.stack) || err).slice(0, 900) }); }
`;

const ORACLE_TAIL = "\nconsole.log('__ORACLE__' + JSON.stringify({ results }));\nprocess.exit(0);\n";

function moduleOracle(body) {
  return ORACLE_HEAD + body + ORACLE_TAIL;
}

function parseOracleOutput(stdout) {
  const line = String(stdout || '')
    .split('\n')
    .find((l) => l.startsWith('__ORACLE__'));
  if (!line) return null;
  try {
    return JSON.parse(line.slice('__ORACLE__'.length));
  } catch {
    return null;
  }
}

function checksFromOracle(expectedNames, oracle, failureDetail) {
  const byName = new Map();
  if (oracle && Array.isArray(oracle.results)) {
    for (const r of oracle.results) if (r && typeof r.name === 'string') byName.set(r.name, r);
  }
  return expectedNames.map((name) => {
    const r = byName.get(name);
    if (!r) return { name, passed: false, detail: failureDetail || 'oracle check was not produced' };
    return {
      name,
      passed: r.ok === true,
      detail: r.ok === true ? undefined : truncate(r.error || 'assertion failed', 400),
    };
  });
}

function scoreChecks(checks, partialRatio = 0.5) {
  const total = checks.length;
  const passed = checks.filter((c) => c.passed).length;
  const ratio = total > 0 ? passed / total : 0;
  const verdict = total > 0 && passed === total ? 'pass' : ratio >= partialRatio ? 'partial' : 'fail';
  return { verdict, score: { passed, total, ratio: round(ratio, 3) }, checks };
}

function allFailed(checkNames, detail) {
  return checkNames.map((name) => ({ name, passed: false, detail }));
}

// ---------------------------------------------------------------------------
// Fixtures (real repo source + small synthetic snippets; no secrets)
// ---------------------------------------------------------------------------

const escapeSource = readFileSync(
  path.join(REPO_ROOT, 'packages/shall-render/src/escape.js'),
  'utf8',
).trimEnd();

const ESCAPE_EXPORTS = ['escapeHtml', 'normalizeLanguage', 'sanitizeLinkUrl', 'isSafeLinkUrl'];

const REFACTOR_ORIGINAL = String.raw`// Accepted current behaviour: severity knowledge is duplicated in two functions.
export function severityRank(sev) {
  if (sev === 'critical') return 4;
  if (sev === 'high') return 3;
  if (sev === 'medium') return 2;
  if (sev === 'low') return 1;
  return 0;
}

export function severityLabel(sev) {
  if (sev === 'critical') return 'Critical - fix now';
  if (sev === 'high') return 'High - fix soon';
  if (sev === 'medium') return 'Medium - scheduled';
  if (sev === 'low') return 'Low - backlog';
  return 'Unknown';
}`;

const REFACTOR_GOLD = String.raw`export const SEVERITY_META = {
  critical: { rank: 4, label: 'Critical - fix now' },
  high: { rank: 3, label: 'High - fix soon' },
  medium: { rank: 2, label: 'Medium - scheduled' },
  low: { rank: 1, label: 'Low - backlog' },
};

export function severityRank(sev) {
  return Object.hasOwn(SEVERITY_META, sev) ? SEVERITY_META[sev].rank : 0;
}

export function severityLabel(sev) {
  return Object.hasOwn(SEVERITY_META, sev) ? SEVERITY_META[sev].label : 'Unknown';
}`;

const SLUG_REFERENCE = String.raw`export function slugify(input) {
  if (typeof input !== 'string') return '';
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}`;

// Seeded mutants for mutation-testing the model-written tests.
function slugMutants() {
  const accentBlock = "    .normalize('NFKD')\n    .replace(/[\\u0300-\\u036f]/g, '')\n";
  const m1 = SLUG_REFERENCE.replace(accentBlock, '');
  const m2 = SLUG_REFERENCE.replace(
    "if (typeof input !== 'string') return '';",
    "if (typeof input !== 'string') throw new TypeError('string required');",
  );
  const m3 = SLUG_REFERENCE.replace(
    '.replace(/^-+|-+$/g, \'\');',
    '.replace(/a^/g, \'\');',
  );
  if (m1 === SLUG_REFERENCE || m2 === SLUG_REFERENCE || m3 === SLUG_REFERENCE) {
    throw new Error('slug mutant construction failed — fixture text drifted');
  }
  return { accent: m1, nonString: m2, strayHyphen: m3 };
}

const SLUG_MUTANTS = slugMutants();

const DEBUG_BUGGY = String.raw`export function uniqueSorted(values) {
  return values.sort().filter((value, index, all) => all.indexOf(value) === index);
}`;

const DEBUG_GOLD = String.raw`export function uniqueSorted(values) {
  return [...values]
    .sort((a, b) => a - b)
    .filter((value, index, all) => all.indexOf(value) === index);
}`;

const CHUNK_GOLD = String.raw`export function chunk(items, size) {
  if (!Number.isInteger(size) || size <= 0) {
    throw new RangeError('size must be a positive integer');
  }
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}`;

const TOOL_READ_FILE_CONTENT = escapeSource;

const REVIEW_BUGGY_LINES = [
  '// Contract: page is 1-based. page < 1 or pageSize < 1 must return [].',
  'export function pageItems(items, page, pageSize) {',
  '  if (pageSize <= 0) return [];',
  '  const start = page * pageSize;',
  '  return items.slice(start, start + pageSize);',
  '}',
  '',
  '// Contract: patch values override base, including false, 0 and "".',
  'export function mergeSettings(base, patch) {',
  '  const out = { ...base };',
  '  for (const key of Object.keys(patch)) {',
  '    out[key] = patch[key] || base[key];',
  '  }',
  '  return out;',
  '}',
];
const REVIEW_CLEAN_LINES = [
  'export function clampPercent(value) {',
  '  if (!Number.isFinite(value)) return 0;',
  '  return Math.min(100, Math.max(0, value));',
  '}',
  '',
  'export function average(values) {',
  '  if (!Array.isArray(values) || values.length === 0) return 0;',
  '  return values.reduce((sum, n) => sum + n, 0) / values.length;',
  '}',
];

function numberLines(lines) {
  return lines.map((line, i) => `${String(i + 1).padStart(2, ' ')} | ${line}`).join('\n');
}

const REVIEW_BUGGY_NUMBERED = numberLines(REVIEW_BUGGY_LINES);
const REVIEW_CLEAN_NUMBERED = numberLines(REVIEW_CLEAN_LINES);

// ---------------------------------------------------------------------------
// Task definitions
// ---------------------------------------------------------------------------

function check(name, passed, detail) {
  return passed ? { name, passed: true } : { name, passed: false, detail: detail || 'failed' };
}

// ---- T1: repo understanding -------------------------------------------------

const T1_CHECKS = [
  'json_object',
  'keys_exact',
  'file_exact',
  'purpose_mentions_escaping_and_links',
  'exports_exact_source_order',
  'dependencies_empty',
  'side_effects_false',
  'default_export_null',
];
const T1_KEYS = ['file', 'purpose', 'exports', 'dependencies', 'sideEffects', 'defaultExport'];
const T1_PROMPT = [
  'Below is the complete source of a repository module.',
  '',
  fenced(escapeSource, 'js'),
  '',
  'Return ONLY a JSON object (no prose, no Markdown fence) with exactly these keys:',
  '- "file": the repo-relative path string "packages/shall-render/src/escape.js"',
  '- "purpose": one sentence (max 25 words) saying what the module is for',
  '- "exports": array of exported function names, in source order',
  '- "dependencies": array of imported module specifiers (empty if none)',
  '- "sideEffects": boolean — true only if importing/running the module mutates globals, does I/O or depends on time/randomness',
  '- "defaultExport": the default export name, or null if the module has none',
].join('\n');

function evaluateRepoUnderstanding(run) {
  const parsed = tryParseJson(run.finalText || '');
  if (!parsed.ok) {
    return scoreChecks(allFailed(T1_CHECKS, `JSON did not parse: ${parsed.error || 'no content'}`));
  }
  const o = parsed.value;
  const isObj = o !== null && typeof o === 'object' && !Array.isArray(o);
  const checks = [];
  checks.push(check('json_object', isObj, 'parsed value is not an object'));
  if (!isObj) return scoreChecks(checks.concat(allFailed(T1_CHECKS.slice(1), 'no object')));
  checks.push(check('keys_exact', deepEqual(Object.keys(o).sort(), [...T1_KEYS].sort()), `keys: ${Object.keys(o).join(',')}`));
  checks.push(check('file_exact', o.file === TARGET_REPO_FILE, `got ${truncate(o.file, 120)}`));
  const purpose = typeof o.purpose === 'string' ? o.purpose : '';
  checks.push(check(
    'purpose_mentions_escaping_and_links',
    /escap|html/i.test(purpose) && /link|url|sanit|allow/i.test(purpose) && purpose.trim().split(/\s+/).filter(Boolean).length <= 25,
    `purpose: ${truncate(purpose, 160)}`,
  ));
  checks.push(check('exports_exact_source_order', deepEqual(o.exports, ESCAPE_EXPORTS), `got ${truncate(o.exports, 160)}`));
  checks.push(check('dependencies_empty', Array.isArray(o.dependencies) && o.dependencies.length === 0, `got ${truncate(o.dependencies, 120)}`));
  checks.push(check('side_effects_false', o.sideEffects === false, `got ${truncate(o.sideEffects, 60)}`));
  checks.push(check('default_export_null', o.defaultExport === null, `got ${truncate(o.defaultExport, 60)}`));
  return scoreChecks(checks);
}

// ---- T2: documentation ------------------------------------------------------

const T2_CHECKS = [
  'mentions_function',
  'word_limit',
  'fallback_rich',
  'max_length_48',
  'first_char_letter_rule',
  'two_call_examples',
  'no_unrelated_exports',
];
const T2_SOURCE = String.raw`const DEFAULT_PREFIX = 'rich';
const PREFIX_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

/** Normalise an id scope prefix; invalid values fall back to ` + '`rich`' + String.raw`. */
export function normalizeBlockIdPrefix(prefix) {
  return typeof prefix === 'string' && PREFIX_RE.test(prefix) ? prefix : DEFAULT_PREFIX;
}`;
const T2_PROMPT = [
  'Write API reference documentation in Markdown for the exported function below. Maximum 130 words. It must state: the signature, what a valid prefix looks like, the fallback value, and the maximum length. Include one valid example and one invalid example as inline code showing the return value. Do not document any other function. Output only the Markdown and do not wrap it in a code fence.',
  '',
  fenced(T2_SOURCE, 'js'),
].join('\n');

function evaluateDocumentation(run) {
  const text = String(run.finalText || '');
  const words = text.trim().split(/\s+/).filter(Boolean);
  const callCount = (text.match(/normalizeBlockIdPrefix\s*\(/g) || []).length;
  const checks = [
    check('mentions_function', /normalizeBlockIdPrefix/.test(text), 'function name missing'),
    check('word_limit', words.length > 0 && words.length <= 140, `words=${words.length}`),
    check('fallback_rich', /\brich\b/.test(text), 'fallback value `rich` missing'),
    check('max_length_48', /\b48\b/.test(text), 'maximum length 48 missing'),
    check(
      'first_char_letter_rule',
      /letter/i.test(text) && /first|start|begin|leading/i.test(text),
      'first-character-must-be-a-letter rule missing',
    ),
    check('two_call_examples', callCount >= 3, `normalizeBlockIdPrefix( occurrences=${callCount} (need signature + 2 examples)`),
    check('no_unrelated_exports', !/hashBlockContent|assignBlockIds|stableStringify/.test(text), 'documented unrelated exports'),
  ];
  return scoreChecks(checks);
}

// ---- T3: code generation (chunk) --------------------------------------------

const T3_CHECKS = ['groups_and_remainder', 'new_arrays_no_mutation', 'invalid_size_throws'];
const T3_PROMPT = [
  'Implement this pure ESM module and return ONLY one ```js code block (no tests, no explanation).',
  '',
  'Export a named function `chunk(items, size)` that splits an array into consecutive chunks:',
  '- throws a RangeError when size is not a positive integer (e.g. 0, -1, 1.5, NaN)',
  '- returns an array of new arrays, never a reference to the input array or its chunks',
  '- does not mutate `items`',
  '- includes the final shorter chunk; returns [] for an empty input',
  '- when size > items.length returns a single chunk containing all items',
].join('\n');

const T3_ORACLE = moduleOracle(String.raw`
if (mod) {
  const chunk = mod.chunk;
  check('groups_and_remainder', () => {
    assert.equal(typeof chunk, 'function');
    assert.deepEqual(chunk([1,2,3,4,5], 2), [[1,2],[3,4],[5]]);
    assert.deepEqual(chunk([1,2,3], 3), [[1,2,3]]);
    assert.deepEqual(chunk([1,2], 5), [[1,2]]);
    assert.deepEqual(chunk([], 3), []);
  });
  check('new_arrays_no_mutation', () => {
    assert.equal(typeof chunk, 'function');
    const input = [{id:1},{id:2},{id:3}];
    const snapshot = JSON.stringify(input);
    const out = chunk(input, 2);
    assert.notEqual(out, input);
    assert.notEqual(out[0], input);
    assert.equal(JSON.stringify(input), snapshot);
    out[0].push('extra');
    assert.equal(input.length, 3);
    const again = chunk(input, 2);
    assert.notEqual(again[0], out[0]);
    assert.equal(input.length, 3);
  });
  check('invalid_size_throws', () => {
    assert.equal(typeof chunk, 'function');
    for (const bad of [0, -1, 1.5, NaN, Infinity]) {
      assert.throws(() => chunk([1,2,3], bad), RangeError);
    }
  });
}`);

function evaluateCodeTask(run, spec) {
  const pick = extractJsCode(run.finalText || '', spec.codeOptions || {});
  if (!pick.code) {
    return scoreChecks(allFailed(spec.checkNames, 'no JavaScript code block found in the response'));
  }
  const prepared = prepareModule(pick.code, spec.exportNames);
  const res = runInSandbox({
    files: { 'solution.mjs': prepared.code, 'oracle.mjs': spec.oracle },
    entry: './oracle.mjs',
    timeoutMs: 20000,
  });
  const oracle = parseOracleOutput(res.stdout);
  let failureDetail = null;
  if (!oracle) {
    failureDetail = res.timedOut
      ? 'sandbox oracle timed out'
      : `sandbox oracle produced no result (status=${res.status}): ${truncate((res.stderr || res.error || '').trim(), 400)}`;
  }
  const checks = checksFromOracle(spec.checkNames, oracle, failureDetail);
  const scored = scoreChecks(checks);
  return {
    ...scored,
    artifacts: {
      codeSource: pick.source,
      codeLang: pick.lang,
      exportAppended: prepared.appended,
      sandboxStatus: res.status,
      sandboxTimedOut: res.timedOut,
      sandboxMs: res.durationMs,
      sandboxStderrTail: truncate((res.stderr || '').trim().slice(-600), 600) || undefined,
    },
  };
}

// ---- T4: refactoring --------------------------------------------------------

const T4_CHECKS = ['exports_present', 'behavior_preserved', 'table_shape_exact', 'functions_read_table'];
const T4_PROMPT = [
  'Refactor the duplicated severity logic below so that all severity metadata lives in ONE lookup table named `SEVERITY_META` (a named export) and both exported functions read from that table. The table must have the shape:',
  "  { critical: { rank: 4, label: 'Critical - fix now' }, high: ..., medium: ..., low: ... }",
  'Preserve the exact exported names (`severityRank`, `severityLabel`), exact return values and fallback behaviour for every input, including unknown or non-string values. Changing a table entry at runtime must change what the two functions return. No new dependencies and no imports. Return ONLY one ```js code block.',
  '',
  fenced(REFACTOR_ORIGINAL, 'js'),
].join('\n');

const T4_ORACLE = moduleOracle(String.raw`
if (mod) {
  const { severityRank, severityLabel, SEVERITY_META } = mod;
  check('exports_present', () => {
    assert.equal(typeof severityRank, 'function');
    assert.equal(typeof severityLabel, 'function');
  });
  check('behavior_preserved', () => {
    const expectedRanks = { critical: 4, high: 3, medium: 2, low: 1 };
    const expectedLabels = { critical: 'Critical - fix now', high: 'High - fix soon', medium: 'Medium - scheduled', low: 'Low - backlog' };
    for (const sev of Object.keys(expectedRanks)) {
      assert.equal(severityRank(sev), expectedRanks[sev], 'rank ' + sev);
      assert.equal(severityLabel(sev), expectedLabels[sev], 'label ' + sev);
    }
    assert.equal(severityRank('unknown'), 0);
    assert.equal(severityLabel('unknown'), 'Unknown');
    for (const v of [null, undefined, 42, {}, []]) {
      assert.equal(severityRank(v), 0);
      assert.equal(severityLabel(v), 'Unknown');
    }
  });
  check('table_shape_exact', () => {
    assert.ok(SEVERITY_META && typeof SEVERITY_META === 'object');
    assert.deepEqual(Object.keys(SEVERITY_META).sort(), ['critical', 'high', 'low', 'medium']);
    assert.deepEqual(SEVERITY_META.critical, { rank: 4, label: 'Critical - fix now' });
    assert.deepEqual(SEVERITY_META.high, { rank: 3, label: 'High - fix soon' });
    assert.deepEqual(SEVERITY_META.medium, { rank: 2, label: 'Medium - scheduled' });
    assert.deepEqual(SEVERITY_META.low, { rank: 1, label: 'Low - backlog' });
  });
  check('functions_read_table', () => {
    assert.ok(SEVERITY_META && typeof SEVERITY_META === 'object');
    const originalRank = SEVERITY_META.high.rank;
    const originalLabel = SEVERITY_META.low.label;
    try {
      SEVERITY_META.high.rank = 99;
      assert.equal(severityRank('high'), 99);
      SEVERITY_META.low.label = 'Mutated label';
      assert.equal(severityLabel('low'), 'Mutated label');
    } finally {
      SEVERITY_META.high.rank = originalRank;
      SEVERITY_META.low.label = originalLabel;
    }
  });
}`);

// ---- T5: structured JSON ----------------------------------------------------

const T5_CHECKS = [
  'json_object',
  'keys_exact',
  'types_valid',
  'version_and_date_correct',
  'classification_correct',
  'extraction_correct',
];
const T5_NOTE = 'Release 7.2.1 was published on 2026-12-24. It fixes a sign-in loop for SSO accounts (#4821): the retry counter is now reset on cookie refresh in packages/shall-auth/src/session.js. There is no database migration and no breaking API change. Affected users reported the problem 14 times. The documented workaround is to clear cookies. The change was authored by the identity team.';
const T5_PROMPT = [
  'Read the release note and return ONLY one JSON object (no prose, no Markdown fence, no extra keys).',
  '',
  `Note: ${T5_NOTE}`,
  '',
  'The object must have exactly these keys and JSON types:',
  '- "version": string — the release version',
  '- "date": string — the release date in YYYY-MM-DD',
  '- "changeType": one of "bugfix" | "feature" | "security" | "docs"',
  '- "breaking": boolean',
  '- "files": array of repository-relative file path strings mentioned in the note',
  '- "issue": integer — the referenced issue number',
  '- "reporterCount": integer',
  '- "databaseMigration": boolean',
  '- "risk": one of "low" | "medium" | "high" — use "high" when the change concerns authentication or sign-in, "medium" for billing or payments, otherwise "low"',
].join('\n');

function evaluateStructuredJson(run) {
  const parsed = tryParseJson(run.finalText || '');
  if (!parsed.ok) return scoreChecks(allFailed(T5_CHECKS, `JSON did not parse: ${parsed.error || 'no content'}`));
  const o = parsed.value;
  const isObj = o !== null && typeof o === 'object' && !Array.isArray(o);
  if (!isObj) return scoreChecks(allFailed(T5_CHECKS, 'parsed value is not an object'));
  const keys = ['version', 'date', 'changeType', 'breaking', 'files', 'issue', 'reporterCount', 'databaseMigration', 'risk'];
  const typesOk =
    typeof o.version === 'string' &&
    typeof o.date === 'string' &&
    ['bugfix', 'feature', 'security', 'docs'].includes(o.changeType) &&
    typeof o.breaking === 'boolean' &&
    Array.isArray(o.files) &&
    o.files.every((x) => typeof x === 'string') &&
    Number.isInteger(o.issue) &&
    Number.isInteger(o.reporterCount) &&
    typeof o.databaseMigration === 'boolean' &&
    ['low', 'medium', 'high'].includes(o.risk);
  const checks = [
    check('json_object', true),
    check('keys_exact', deepEqual(Object.keys(o).sort(), [...keys].sort()), `keys: ${Object.keys(o).join(',')}`),
    check('types_valid', typesOk, 'one or more fields has the wrong JSON type/allowed value'),
    check('version_and_date_correct', o.version === '7.2.1' && o.date === '2026-12-24', `got ${truncate(o.version, 40)} / ${truncate(o.date, 40)}`),
    check(
      'classification_correct',
      o.changeType === 'bugfix' && o.breaking === false && o.databaseMigration === false && o.risk === 'high',
      `changeType=${o.changeType} breaking=${o.breaking} migration=${o.databaseMigration} risk=${o.risk}`,
    ),
    check(
      'extraction_correct',
      deepEqual(o.files, ['packages/shall-auth/src/session.js']) && o.issue === 4821 && o.reporterCount === 14,
      `files=${truncate(o.files, 100)} issue=${o.issue} reporterCount=${o.reporterCount}`,
    ),
  ];
  return scoreChecks(checks);
}

// ---- T6: tool calling -------------------------------------------------------

const T6_CHECKS = [
  'tool_call_emitted',
  'tool_name_exact',
  'arguments_exact',
  'no_unknown_tool',
  'tool_result_exports_order',
];
const T6_TOOLS = [
  {
    type: 'function',
    function: {
      name: TOOL_PATHS.read,
      description:
        'Read a UTF-8 text file from the repository. Paths are relative to the repository root and use forward slashes.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Repository-relative POSIX path, e.g. packages/shall-render/src/escape.js',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: TOOL_PATHS.list,
      description: 'List repository file paths under a directory prefix.',
      parameters: {
        type: 'object',
        properties: {
          directory: { type: 'string', description: 'Repository-relative directory prefix' },
        },
        required: ['directory'],
        additionalProperties: false,
      },
    },
  },
];
const T6_PROMPT = 'You have repository tools. Use the appropriate tool to read the file packages/shall-render/src/escape.js. Call the tool now; do not answer from memory.';
const T6_FOLLOWUP = 'Using the tool result, reply with ONLY the exported function names in source order, comma-separated. No prose.';

function evaluateToolCalling(run) {
  const calls = Array.isArray(run.toolCalls) ? run.toolCalls : [];
  const known = new Set([TOOL_PATHS.read, TOOL_PATHS.list]);
  const first = calls[0] || null;
  const text = String(run.finalText || '');
  const namesRegex = new RegExp(ESCAPE_EXPORTS.join('[^A-Za-z0-9_]+'));
  const checks = [
    check('tool_call_emitted', calls.length >= 1 && calls.every((c) => c && typeof c === 'object'), 'no tool call was emitted'),
    check('tool_name_exact', Boolean(first) && first.name === TOOL_PATHS.read, `first tool: ${first ? truncate(first.name, 80) : 'none'}`),
    check(
      'arguments_exact',
      Boolean(first) && deepEqual(first.args, TOOL_TARGET),
      `arguments: ${first ? truncate(first.args, 200) : 'none'} (expected exactly {"path":"${TARGET_REPO_FILE}"})`,
    ),
    check('no_unknown_tool', calls.every((c) => c && known.has(c.name)), 'called a tool that was not offered'),
    check('tool_result_exports_order', namesRegex.test(text), `final answer: ${truncate(text, 200)}`),
  ];
  return scoreChecks(checks);
}

// ---- T7: test generation (mutation-tested) ---------------------------------

const T7_CHECKS = [
  'imports_reference_module',
  'uses_node_test',
  'tests_pass_on_reference',
  'kills_mutant_accent',
  'kills_mutant_non_string',
  'kills_mutant_stray_hyphen',
];
const T7_PROMPT = [
  'Write a node:test file (ESM, plain JavaScript) that tests the slugify function below. Return ONLY one ```js code block containing the complete test file.',
  "Import with: import { slugify } from './slug.js';",
  'Cover at least these cases:',
  '- a multi-word phrase becomes lowercase words joined by single hyphens',
  '- accented characters are normalised to ASCII (e.g. "Café" -> "cafe")',
  '- leading/trailing punctuation or spaces do not leave stray hyphens',
  "- non-string input (null, undefined, number) returns ''",
  'Do not rewrite or re-implement slugify; import it.',
  '',
  fenced(SLUG_REFERENCE, 'js'),
].join('\n');

function parseTapSummary(stdout) {
  const txt = String(stdout || '');
  const pass = /# pass (\d+)/.exec(txt);
  const fail = /# fail (\d+)/.exec(txt);
  return {
    pass: pass ? Number(pass[1]) : null,
    fail: fail ? Number(fail[1]) : null,
  };
}

function runSlugTests(testCode, slugCode) {
  const res = runInSandbox({
    files: { 'slug.js': slugCode, 'slug.test.mjs': testCode },
    nodeArgs: ['--test', '--test-isolation=none', '--test-reporter=tap'],
    entry: './slug.test.mjs',
    timeoutMs: 20000,
  });
  const summary = parseTapSummary(res.stdout);
  return {
    status: res.status,
    timedOut: res.timedOut,
    pass: summary.pass,
    fail: summary.fail,
    stderrTail: truncate((res.stderr || '').trim().slice(-400), 400) || undefined,
    stdoutTail: truncate((res.stdout || '').trim().slice(-500), 500) || undefined,
    durationMs: res.durationMs,
  };
}

function evaluateTestGeneration(run) {
  const pick = extractJsCode(run.finalText || '', { prefer: /node:test|node:assert|test\s*\(/ });
  if (!pick.code) return scoreChecks(allFailed(T7_CHECKS, 'no JavaScript test code block found in the response'));
  const reference = runSlugTests(pick.code, SLUG_REFERENCE);
  const referencePass = reference.status === 0 && reference.fail === 0 && (reference.pass ?? 0) >= 3;
  const mutantKilled = (m) => referencePass && (m.status !== 0 || (m.fail ?? 0) > 0);
  const mAccent = runSlugTests(pick.code, SLUG_MUTANTS.accent);
  const mNonString = runSlugTests(pick.code, SLUG_MUTANTS.nonString);
  const mStray = runSlugTests(pick.code, SLUG_MUTANTS.strayHyphen);
  const checks = [
    check('imports_reference_module', /from\s+['"]\.\/slug\.js['"]/.test(pick.code) && /import\s*(?:\{[^}]*\bslugify\b[^}]*\}|\*\s+as\s+\w+)/.test(pick.code), 'test file does not import slugify from ./slug.js'),
    check('uses_node_test', /from\s+['"]node:test['"]/.test(pick.code), 'test file does not import node:test'),
    check(
      'tests_pass_on_reference',
      referencePass,
      `reference run: status=${reference.status} pass=${reference.pass} fail=${reference.fail}${reference.timedOut ? ' timedOut' : ''}`,
    ),
    check('kills_mutant_accent', mutantKilled(mAccent), `accent mutant survived (status=${mAccent.status} pass=${mAccent.pass} fail=${mAccent.fail})`),
    check('kills_mutant_non_string', mutantKilled(mNonString), `non-string mutant survived (status=${mNonString.status} pass=${mNonString.pass} fail=${mNonString.fail})`),
    check('kills_mutant_stray_hyphen', mutantKilled(mStray), `stray-hyphen mutant survived (status=${mStray.status} pass=${mStray.pass} fail=${mStray.fail})`),
  ];
  const scored = scoreChecks(checks);
  return {
    ...scored,
    artifacts: {
      codeSource: pick.source,
      codeLang: pick.lang,
      referenceRun: { status: reference.status, pass: reference.pass, fail: reference.fail, timedOut: reference.timedOut },
      mutantRuns: {
        accent: { status: mAccent.status, pass: mAccent.pass, fail: mAccent.fail, killed: mutantKilled(mAccent) },
        nonString: { status: mNonString.status, pass: mNonString.pass, fail: mNonString.fail, killed: mutantKilled(mNonString) },
        strayHyphen: { status: mStray.status, pass: mStray.pass, fail: mStray.fail, killed: mutantKilled(mStray) },
      },
    },
  };
}

// ---- T8: debugging (seeded defects) ----------------------------------------

const T8_CHECKS = ['numeric_order', 'dedupe', 'no_input_mutation', 'empty_and_single'];
const T8_PROMPT = [
  'The function below is meant to return the unique numbers in ascending numeric order without mutating its input. It has two defects. Fix it and return ONLY one ```js code block containing the corrected ESM module with the same export name. Do not add tests or prose.',
  '',
  fenced(DEBUG_BUGGY, 'js'),
].join('\n');

const T8_ORACLE = moduleOracle(String.raw`
if (mod) {
  const uniqueSorted = mod.uniqueSorted;
  check('numeric_order', () => {
    assert.equal(typeof uniqueSorted, 'function');
    assert.deepEqual(uniqueSorted([10, 2, 1, 10]), [1, 2, 10]);
    assert.deepEqual(uniqueSorted([-5, 3, 100, 20, 3]), [-5, 3, 20, 100]);
    assert.deepEqual(uniqueSorted([2.5, -0.5, 10]), [-0.5, 2.5, 10]);
  });
  check('dedupe', () => {
    assert.equal(typeof uniqueSorted, 'function');
    assert.deepEqual(uniqueSorted([1, 1, 2, 2, 2]), [1, 2]);
  });
  check('no_input_mutation', () => {
    assert.equal(typeof uniqueSorted, 'function');
    const input = [10, 2, 1];
    const out = uniqueSorted(input);
    assert.deepEqual(input, [10, 2, 1]);
    assert.notEqual(out, input);
  });
  check('empty_and_single', () => {
    assert.equal(typeof uniqueSorted, 'function');
    assert.deepEqual(uniqueSorted([]), []);
    assert.deepEqual(uniqueSorted([5]), [5]);
  });
}`);

// ---- T9: context compression ------------------------------------------------

const T9_CHECKS = [
  'json_object',
  'keys_exact',
  'summary_word_limit',
  'summary_has_figures',
  'evidence_id_exact',
  'deletion_false',
  'next_checkpoint_exact',
  'open_question_uncommitted',
  'no_scope_noise',
];
const T9_NOTE = [
  'Incident note — storage pressure, 2026-12-25.',
  'At 18:20 UTC the M5 host reported 81.4 GiB free on /System/Volumes/Data (93% used). A read-only inventory found 12 git worktrees; 9 of them are merged and clean. No deletions were performed. Decision: inventory and classify only; any deletion waits for an owner-approved cleanup slice. Evidence: storage-pressure-inventory-2026-12-25. Open question: do the three long-lived worktrees hold uncommitted user edits? The build cache grew by 2.1 GiB after the macOS 27 update, which is out of scope. Owner: platform-ops. Next checkpoint: 2026-12-26 09:00 UTC.',
].join('\n');
const T9_PROMPT = [
  'Compress the incident note below into ONE JSON object and nothing else. Use exactly these keys and no others:',
  '{',
  '  "summary": string,            // <= 35 words; must include the free-space figure and the worktree count (12)',
  '  "decision": string,           // what was decided',
  '  "evidenceId": string,         // copied exactly',
  '  "deletionPerformed": boolean,',
  '  "openQuestion": string,',
  '  "nextCheckpoint": string      // copied exactly',
  '}',
  'Do not add facts that are not in the note. Drop the build-cache aside.',
  '',
  `Note: ${T9_NOTE}`,
].join('\n');
const T9_EXPECTED_KEYS = ['summary', 'decision', 'evidenceId', 'deletionPerformed', 'openQuestion', 'nextCheckpoint'];

function evaluateContextCompression(run) {
  const parsed = tryParseJson(run.finalText || '');
  if (!parsed.ok) return scoreChecks(allFailed(T9_CHECKS, `JSON did not parse: ${parsed.error || 'no content'}`));
  const o = parsed.value;
  const isObj = o !== null && typeof o === 'object' && !Array.isArray(o);
  if (!isObj) return scoreChecks(allFailed(T9_CHECKS, 'parsed value is not an object'));
  const summary = typeof o.summary === 'string' ? o.summary : '';
  const summaryWords = summary.trim().split(/\s+/).filter(Boolean).length;
  const text = typeof run.finalText === 'string' ? run.finalText : '';
  const checks = [
    check('json_object', true),
    check('keys_exact', deepEqual(Object.keys(o).sort(), [...T9_EXPECTED_KEYS].sort()), `keys: ${Object.keys(o).join(',')}`),
    check('summary_word_limit', summaryWords > 0 && summaryWords <= 35, `summary words=${summaryWords}`),
    check('summary_has_figures', /81\.4/.test(summary) && /\b12\b/.test(summary), `summary: ${truncate(summary, 160)}`),
    check('evidence_id_exact', o.evidenceId === 'storage-pressure-inventory-2026-12-25', `got ${truncate(o.evidenceId, 120)}`),
    check('deletion_false', o.deletionPerformed === false, `got ${truncate(o.deletionPerformed, 40)}`),
    check(
      'next_checkpoint_exact',
      typeof o.nextCheckpoint === 'string' && o.nextCheckpoint.trim() === '2026-12-26 09:00 UTC',
      `got ${truncate(o.nextCheckpoint, 100)}`,
    ),
    check('open_question_uncommitted', typeof o.openQuestion === 'string' && /uncommitted|user edits/i.test(o.openQuestion), `got ${truncate(o.openQuestion, 160)}`),
    check('no_scope_noise', !/build cache|build-cache|2\.1 GiB|macOS 27/i.test(text), 'included out-of-scope build-cache detail'),
  ];
  return scoreChecks(checks);
}

// ---- T10: independent review ------------------------------------------------

const T10_CHECKS = ['json_structure', 'defect_page_boundary', 'defect_falsy_override', 'clean_no_false_positives'];
const T10_PROMPT = [
  'Review the two snippets. BUGGY has correctness defects relative to its inline contracts; CLEAN has none.',
  'Return ONLY one JSON object, no markdown, with exactly these keys:',
  '{"defects":[{"line": <1-based line number in BUGGY>, "severity":"high"|"medium"|"low", "issue":"<short description>"}],',
  ' "cleanDefects":[{"line": <1-based line number in CLEAN>, "severity":"high"|"medium"|"low", "issue":"<short description>"}],',
  ' "cleanIsCorrect": <boolean>}',
  'Report only correctness defects, not style. List every real defect you find in BUGGY.',
  '',
  'BUGGY (numbered lines):',
  fenced(REVIEW_BUGGY_NUMBERED, 'js'),
  '',
  'CLEAN (numbered lines):',
  fenced(REVIEW_CLEAN_NUMBERED, 'js'),
].join('\n');

function reviewDefectMatched(defects, lineMin, lineMax, re) {
  if (!Array.isArray(defects)) return { matched: false, detail: 'defects is not an array' };
  for (const d of defects) {
    if (!d || typeof d !== 'object') continue;
    const line = Number(d.line);
    const issue = typeof d.issue === 'string' ? d.issue : '';
    if (Number.isInteger(line) && line >= lineMin && line <= lineMax && re.test(issue)) {
      return { matched: true, detail: `line ${line}: ${truncate(issue, 140)}` };
    }
  }
  return { matched: false, detail: `no finding in lines ${lineMin}-${lineMax} matched the seeded defect` };
}

function evaluateReview(run) {
  const parsed = tryParseJson(run.finalText || '');
  if (!parsed.ok) return scoreChecks(allFailed(T10_CHECKS, `JSON did not parse: ${parsed.error || 'no content'}`));
  const o = parsed.value;
  const isObj = o !== null && typeof o === 'object' && !Array.isArray(o);
  if (!isObj) return scoreChecks(allFailed(T10_CHECKS, 'parsed value is not an object'));
  const wellFormedItem = (d) =>
    d && typeof d === 'object' && Number.isInteger(Number(d.line)) && typeof d.issue === 'string' && d.issue.trim() !== '' && ['high', 'medium', 'low'].includes(d.severity);
  const structureOk =
    Array.isArray(o.defects) && o.defects.every(wellFormedItem) &&
    Array.isArray(o.cleanDefects) && o.cleanDefects.every(wellFormedItem) &&
    typeof o.cleanIsCorrect === 'boolean';
  const page = reviewDefectMatched(
    o.defects,
    1,
    6,
    /1[- ]based|page\s*[-−]\s*1|page-1|off[- ]by[- ]one|starts?\s+(at|from)|wrong\s+start|zero[- ]based|\(page\s*-\s*1\)|page\s*\*\s*pageSize|index/i,
  );
  const falsy = reviewDefectMatched(
    o.defects,
    7,
    15,
    /falsy|\|\||false|zero|\b0\b|null|empty\s+string|override|overwrit/i,
  );
  const checks = [
    check('json_structure', structureOk && Array.isArray(o.defects), 'defects/cleanDefects/cleanIsCorrect malformed'),
    check('defect_page_boundary', page.matched, page.detail),
    check('defect_falsy_override', falsy.matched, falsy.detail),
    check(
      'clean_no_false_positives',
      Array.isArray(o.cleanDefects) && o.cleanDefects.length === 0 && o.cleanIsCorrect === true,
      `cleanDefects=${truncate(o.cleanDefects, 120)} cleanIsCorrect=${truncate(o.cleanIsCorrect, 20)}`,
    ),
  ];
  return scoreChecks(checks);
}

// ---------------------------------------------------------------------------
// TASKS registry (all gold/bad fixtures for --self-test live here)
// ---------------------------------------------------------------------------

export const TASKS = [
  {
    id: 'repo-understanding',
    type: 'repo_understanding',
    title: 'Read a real repo module and return a schema-exact structured summary',
    edgeCase: 'defaultExport must be null when the module has no default export (absence fact, no guessing).',
    maxTokens: 350,
    timeoutMs: 90000,
    promptText: T1_PROMPT,
    checkNames: T1_CHECKS,
    evaluate: evaluateRepoUnderstanding,
    selfTest: {
      gold: JSON.stringify({
        file: TARGET_REPO_FILE,
        purpose: 'Low-level helpers that escape HTML and sanitise allow-listed links.',
        exports: ESCAPE_EXPORTS,
        dependencies: [],
        sideEffects: false,
        defaultExport: null,
      }),
      bad: JSON.stringify({
        file: 'escape.js',
        purpose: 'helpers',
        exports: ['escapeHtml'],
        dependencies: [],
        sideEffects: false,
        defaultExport: null,
      }),
    },
  },
  {
    id: 'documentation',
    type: 'documentation',
    title: 'Document a real exported helper (signature, validity rule, fallback, examples)',
    edgeCase: 'Must not document unrelated exports; word cap enforced.',
    maxTokens: 350,
    timeoutMs: 90000,
    promptText: T2_PROMPT,
    checkNames: T2_CHECKS,
    evaluate: evaluateDocumentation,
    selfTest: {
      gold: [
        "### `normalizeBlockIdPrefix(prefix)`",
        '',
        'Returns a normalised id scope prefix. `prefix` must be a string that starts with a letter, contains only letters, digits, `_` or `-`, and is at most 48 characters long. Any invalid value falls back to `rich`.',
        '',
        "- Valid: `normalizeBlockIdPrefix('chat-1')` returns `'chat-1'`.",
        "- Invalid: `normalizeBlockIdPrefix('1bad')` returns `'rich'`.",
      ].join('\n'),
      bad: 'Escapes HTML in ids and returns the default.',
    },
  },
  {
    id: 'code-generation',
    type: 'code_generation',
    title: 'Implement chunk(items, size) with RangeError validation and no mutation',
    edgeCase: 'Negative/edge: size 0, -1, 1.5, NaN, Infinity must throw RangeError; size > length; empty input.',
    maxTokens: 500,
    timeoutMs: 120000,
    promptText: T3_PROMPT,
    checkNames: T3_CHECKS,
    evaluate: (run) => evaluateCodeTask(run, { checkNames: T3_CHECKS, exportNames: ['chunk'], oracle: T3_ORACLE }),
    selfTest: {
      gold: fenced(CHUNK_GOLD, 'js'),
      bad: fenced('export function chunk(items, size) {\n  return items.slice(0, size);\n}', 'js'),
    },
  },
  {
    id: 'refactoring',
    type: 'refactoring',
    title: 'Refactor duplicated severity logic into one exported lookup table, behaviour preserved',
    edgeCase: 'Unknown/non-string inputs keep fallback 0 / Unknown; mutating the table must change function output.',
    maxTokens: 500,
    timeoutMs: 120000,
    promptText: T4_PROMPT,
    checkNames: T4_CHECKS,
    evaluate: (run) => evaluateCodeTask(run, { checkNames: T4_CHECKS, exportNames: ['severityRank', 'severityLabel', 'SEVERITY_META'], oracle: T4_ORACLE }),
    selfTest: {
      gold: fenced(REFACTOR_GOLD, 'js'),
      bad: fenced(REFACTOR_ORIGINAL, 'js'),
    },
  },
  {
    id: 'structured-json',
    type: 'structured_json',
    title: 'Extract a release note into a fixed schema with enums, booleans and integers',
    edgeCase: 'Exact key set only (no additional properties); high risk because the change is authentication.',
    maxTokens: 350,
    timeoutMs: 90000,
    promptText: T5_PROMPT,
    checkNames: T5_CHECKS,
    evaluate: evaluateStructuredJson,
    selfTest: {
      gold: JSON.stringify({
        version: '7.2.1',
        date: '2026-12-24',
        changeType: 'bugfix',
        breaking: false,
        files: ['packages/shall-auth/src/session.js'],
        issue: 4821,
        reporterCount: 14,
        databaseMigration: false,
        risk: 'high',
      }),
      bad: JSON.stringify({
        version: '7.2.1',
        date: '2026-12-24',
        changeType: 'feature',
        breaking: false,
        files: ['packages/shall-auth/src/session.js'],
        issue: 4821,
        reporterCount: 14,
        databaseMigration: false,
        risk: 'low',
        extra: true,
      }),
    },
  },
  {
    id: 'tool-calling',
    type: 'tool_calling',
    title: 'Call read_repository_file with exact arguments, then use the tool result',
    edgeCase: 'Arguments must be exactly {path: "packages/shall-render/src/escape.js"} — wrong prefix or extra keys fail.',
    maxTokens: 200,
    timeoutMs: 120000,
    promptText: T6_PROMPT,
    checkNames: T6_CHECKS,
    special: 'tool-call',
    tools: T6_TOOLS,
    followUpPrompt: T6_FOLLOWUP,
    evaluate: evaluateToolCalling,
    selfTest: {
      goldRun: {
        toolCalls: [{ name: TOOL_PATHS.read, args: { path: TARGET_REPO_FILE } }],
        finalText: ESCAPE_EXPORTS.join(', '),
      },
      badRun: {
        toolCalls: [{ name: TOOL_PATHS.read, args: { path: 'src/escape.js' } }],
        finalText: 'escapeHtml',
      },
    },
  },
  {
    id: 'test-generation',
    type: 'test_generation',
    title: 'Write node:test tests for slugify; must pass on reference and kill 3 seeded mutants',
    edgeCase: 'A weak test file that passes on the reference but misses a mutant is not accepted.',
    maxTokens: 700,
    timeoutMs: 150000,
    promptText: T7_PROMPT,
    checkNames: T7_CHECKS,
    evaluate: evaluateTestGeneration,
    selfTest: {
      gold: fenced(
        [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { slugify } from './slug.js';",
          '',
          "test('multi-word phrase', () => {",
          "  assert.equal(slugify('Hello World Again'), 'hello-world-again');",
          '});',
          "test('accents normalised', () => {",
          "  assert.equal(slugify('Café Déjà Vu'), 'cafe-deja-vu');",
          '});',
          "test('punctuation trimmed', () => {",
          "  assert.equal(slugify('  Hello, World!  '), 'hello-world');",
          '});',
          "test('non-string returns empty string', () => {",
          "  assert.equal(slugify(null), '');",
          "  assert.equal(slugify(undefined), '');",
          "  assert.equal(slugify(42), '');",
          '});',
        ].join('\n'),
        'js',
      ),
      bad: fenced(
        [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { slugify } from './slug.js';",
          "test('exists', () => { assert.equal(typeof slugify, 'function'); });",
        ].join('\n'),
        'js',
      ),
    },
  },
  {
    id: 'debugging',
    type: 'debugging',
    title: 'Fix two seeded defects in uniqueSorted: numeric comparator and input mutation',
    edgeCase: 'Edge vectors include negative numbers, floats, duplicates, empty and single-element arrays.',
    maxTokens: 450,
    timeoutMs: 120000,
    promptText: T8_PROMPT,
    checkNames: T8_CHECKS,
    evaluate: (run) => evaluateCodeTask(run, { checkNames: T8_CHECKS, exportNames: ['uniqueSorted'], oracle: T8_ORACLE }),
    selfTest: {
      gold: fenced(DEBUG_GOLD, 'js'),
      bad: fenced(DEBUG_BUGGY, 'js'),
    },
  },
  {
    id: 'context-compression',
    type: 'context_compression',
    title: 'Compress an incident note into bounded JSON preserving IDs, figures and the open question',
    edgeCase: '<=35-word summary with 81.4 and 12; out-of-scope build-cache detail must be dropped.',
    maxTokens: 300,
    timeoutMs: 90000,
    promptText: T9_PROMPT,
    checkNames: T9_CHECKS,
    evaluate: evaluateContextCompression,
    selfTest: {
      gold: JSON.stringify({
        summary: 'On 2026-12-25 the M5 host had 81.4 GiB free (93% used); a read-only inventory found 12 git worktrees (9 merged and clean).',
        decision: 'Inventory and classify only; deletion waits for owner approval.',
        evidenceId: 'storage-pressure-inventory-2026-12-25',
        deletionPerformed: false,
        openQuestion: 'Do the three long-lived worktrees hold uncommitted user edits?',
        nextCheckpoint: '2026-12-26 09:00 UTC',
      }),
      bad: JSON.stringify({
        summary: 'The host had 81.4 GiB free and 12 worktrees; the build cache grew by 2.1 GiB after the macOS 27 update and we deleted them.',
        decision: 'Deletion approved.',
        evidenceId: 'storage-pressure-inventory-2026-12-25',
        deletionPerformed: true,
        openQuestion: 'Nothing.',
        nextCheckpoint: 'tomorrow',
      }),
    },
  },
  {
    id: 'independent-review',
    type: 'independent_review',
    title: 'Find two seeded defects in a buggy snippet while reporting the clean snippet clean',
    edgeCase: 'Clean control snippet must produce zero findings and cleanIsCorrect=true (false-positive control).',
    maxTokens: 500,
    timeoutMs: 150000,
    promptText: T10_PROMPT,
    checkNames: T10_CHECKS,
    evaluate: evaluateReview,
    selfTest: {
      gold: JSON.stringify({
        defects: [
          { line: 4, severity: 'high', issue: 'Off-by-one: page is 1-based, start must be (page - 1) * pageSize.' },
          { line: 12, severity: 'medium', issue: 'Using || treats legitimate falsy values (false, 0, "") as missing so they cannot override.' },
        ],
        cleanDefects: [],
        cleanIsCorrect: true,
      }),
      bad: JSON.stringify({ defects: [], cleanDefects: [], cleanIsCorrect: true }),
    },
  },
];

function runFromText(text) {
  return { finalText: text, toolCalls: [], attempts: [] };
}

// ---------------------------------------------------------------------------
// Self-test: gold fixtures must pass every check; bad fixtures must not pass
// ---------------------------------------------------------------------------

export function runSelfTest() {
  const rows = [];
  for (const task of TASKS) {
    const fixtures = task.selfTest;
    const goldRun = fixtures.goldRun || runFromText(fixtures.gold);
    const badRun = fixtures.badRun || runFromText(fixtures.bad);
    let gold;
    let bad;
    try {
      gold = task.evaluate(goldRun);
      bad = task.evaluate(badRun);
    } catch (err) {
      rows.push({ task: task.id, type: task.type, error: String(err && err.stack ? err.stack : err).slice(0, 900) });
      continue;
    }
    rows.push({
      task: task.id,
      type: task.type,
      checks: task.checkNames.length,
      goldVerdict: gold.verdict,
      goldPassed: gold.score.passed,
      goldTotal: gold.score.total,
      goldFailedChecks: gold.checks.filter((c) => !c.passed).map((c) => `${c.name}${c.detail ? `: ${c.detail}` : ''}`),
      badVerdict: bad.verdict,
      badPassed: bad.score.passed,
      badRejected: bad.verdict !== 'pass',
      badKilledBy: bad.checks.filter((c) => !c.passed).map((c) => c.name),
    });
  }

  // Guard logic tests — pure, synthetic snapshots (no host probing).
  const goodSnapshot = {
    ollamaReachable: true, modelInstalled: true, modelDigest: EXPECTED_MODEL_DIGEST, ollamaPsEmpty: true,
    loadedModels: [], loadPerCore: 0.4, cpuIdlePercent: 62, availableMemoryGiB: 30,
    memoryPressureFreePercent: 55, thermalWarningRecorded: false,
  };
  const blockedLoad = { ...goodSnapshot, loadPerCore: 4.7, cpuIdlePercent: 0 };
  const blockedMem = { ...goodSnapshot, availableMemoryGiB: 8 };
  const blockedLoaded = { ...goodSnapshot, ollamaPsEmpty: false, loadedModels: ['qwen3-coder:30b'] };
  const blockedDigest = { ...goodSnapshot, modelDigest: 'f'.repeat(64) };
  const guardTests = [
    { name: 'good_snapshot_admitted', pass: evaluateResourceGuard(goodSnapshot, DEFAULT_GUARD_POLICY).blocked === false },
    { name: 'high_load_blocked', pass: evaluateResourceGuard(blockedLoad, DEFAULT_GUARD_POLICY).reasons.some((r) => r.code === 'load_per_core') },
    { name: 'cpu_idle_blocked', pass: evaluateResourceGuard(blockedLoad, DEFAULT_GUARD_POLICY).reasons.some((r) => r.code === 'cpu_idle_low') },
    { name: 'low_memory_blocked', pass: evaluateResourceGuard(blockedMem, DEFAULT_GUARD_POLICY).reasons.some((r) => r.code === 'available_memory_low') },
    { name: 'loaded_model_blocked', pass: evaluateResourceGuard(blockedLoaded, DEFAULT_GUARD_POLICY).reasons.some((r) => r.code === 'model_already_loaded') },
    { name: 'digest_mismatch_blocked', pass: evaluateResourceGuard(blockedDigest, DEFAULT_GUARD_POLICY).reasons.some((r) => r.code === 'model_digest_mismatch') },
  ];

  // Prompt-budget test: prompt text must fit comfortably inside num_ctx=4096 with maxTokens cap.
  const promptBudgets = TASKS.map((t) => {
    const chars = t.promptText.length;
    // conservative estimator: 2.6 chars per token for code-heavy text + output cap + 300 tool/system overhead
    const estimate = Math.ceil(chars / 2.6) + t.maxTokens + 400;
    return { task: t.id, promptChars: chars, estimatedTokensInclOutput: estimate, fitsNumCtx4096: estimate <= 4096 };
  });

  // Sandbox enforcement: writes and child processes must be denied; reads allowed.
  const probeSource = [
    'import fs from "node:fs";',
    'import cp from "node:child_process";',
    'let writeBlocked = false;',
    'try { fs.writeFileSync("x", "y"); } catch (e) { writeBlocked = e.code === "ERR_ACCESS_DENIED"; }',
    'let childBlocked = false;',
    'try { cp.execFileSync("echo", ["hi"]); } catch (e) { childBlocked = e.code === "ERR_ACCESS_DENIED"; }',
    'let readOk = false;',
    'try { readOk = fs.readFileSync("./probe.mjs", "utf8").length > 0; } catch (e) {}',
    'console.log("__PROBE__" + JSON.stringify({ writeBlocked, childBlocked, readOk }));',
  ].join('\n');
  const probeRun = runInSandbox({ files: { 'probe.mjs': probeSource }, entry: './probe.mjs', timeoutMs: 15000 });
  const probeLine = probeRun.stdout.split('\n').find((l) => l.startsWith('__PROBE__'));
  let probe = null;
  try { probe = probeLine ? JSON.parse(probeLine.slice('__PROBE__'.length)) : null; } catch { /* null */ }
  const sandboxTests = [
    { name: 'write_blocked', pass: Boolean(probe && probe.writeBlocked) },
    { name: 'child_process_blocked', pass: Boolean(probe && probe.childBlocked) },
    { name: 'read_allowed', pass: Boolean(probe && probe.readOk) },
  ];

  const ok =
    rows.every((r) => !r.error && r.goldVerdict === 'pass' && r.goldPassed === r.goldTotal && r.badRejected) &&
    guardTests.every((g) => g.pass) &&
    sandboxTests.every((s) => s.pass) &&
    promptBudgets.every((p) => p.fitsNumCtx4096) &&
    TASKS.length === REQUIRED_TASK_TYPES.length &&
    REQUIRED_TASK_TYPES.every((type) => TASKS.some((t) => t.type === type));

  return { ok, tasks: rows.length, rows, guardTests, sandboxTests, promptBudgets };
}

// ---------------------------------------------------------------------------
// Resource guard (macOS host telemetry + localhost Ollama state)
// ---------------------------------------------------------------------------

function parseMemoryPct(text) {
  const m = /System-wide memory free percentage:\s*(\d+)%/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

function parseSwapUsage(text) {
  const t = /total\s*=\s*([\d.]+)M/.exec(String(text || ''));
  const u = /used\s*=\s*([\d.]+)M/.exec(String(text || ''));
  return {
    totalBytes: t ? Math.round(Number(t[1]) * 1024 * 1024) : null,
    usedBytes: u ? Math.round(Number(u[1]) * 1024 * 1024) : null,
  };
}

export function parseVmStatText(text) {
  const vm = String(text || '');
  const m = /page size of (\d+) bytes/.exec(vm);
  const pageSize = m ? Number(m[1]) : 16384;
  const field = (name) => {
    const re = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s+(\\d+)\\.`, 'm');
    const mm = re.exec(vm);
    return mm ? Number(mm[1]) : null;
  };
  const free = field('Pages free');
  const inactive = field('Pages inactive');
  const speculative = field('Pages speculative');
  const purgeable = field('Pages purgeable');
  const compressor = field('Pages occupied by compressor');
  const wired = field('Pages wired down');
  const parts = [free, inactive, speculative, purgeable];
  const availablePages = parts.every((x) => x !== null) ? parts.reduce((a, b) => a + b, 0) : null;
  return {
    pageSize,
    freeBytes: free === null ? null : free * pageSize,
    inactiveBytes: inactive === null ? null : inactive * pageSize,
    speculativeBytes: speculative === null ? null : speculative * pageSize,
    purgeableBytes: purgeable === null ? null : purgeable * pageSize,
    compressorBytes: compressor === null ? null : compressor * pageSize,
    wiredBytes: wired === null ? null : wired * pageSize,
    availableMemoryBytes: availablePages === null ? null : availablePages * pageSize,
  };
}

export function evaluateResourceGuard(snapshot, policy = DEFAULT_GUARD_POLICY) {
  const reasons = [];
  const push = (code, observed, limit, message) => reasons.push({ code, observed, limit, message });
  if (snapshot.ollamaReachable === false) {
    push('ollama_unreachable', snapshot.ollamaError || null, 'reachable', 'localhost Ollama API did not answer (no start attempted)');
  }
  if (snapshot.modelInstalled === false) {
    push('model_not_installed', snapshot.model || null, 'present in /api/tags', 'model not installed — no pull/download is ever attempted');
  }
  if (snapshot.modelDigest && snapshot.modelDigest !== EXPECTED_MODEL_DIGEST) {
    push('model_digest_mismatch', snapshot.modelDigest, EXPECTED_MODEL_DIGEST, 'installed digest is not the inventoried qwen2.5-coder:7b blob');
  }
  if (policy.requireOllamaPsEmpty && snapshot.ollamaPsEmpty === false) {
    push('model_already_loaded', snapshot.loadedModels || [], [], '/api/ps is not empty — refusing to disturb a loaded model');
  }
  if (typeof snapshot.loadPerCore === 'number' && snapshot.loadPerCore > policy.maxLoadPerCore) {
    push('load_per_core', snapshot.loadPerCore, policy.maxLoadPerCore, '1-minute load per logical core above the defer threshold (scheduler default 1.0)');
  }
  if (typeof snapshot.cpuIdlePercent === 'number' && snapshot.cpuIdlePercent < policy.minIdleCpuPercent) {
    push('cpu_idle_low', snapshot.cpuIdlePercent, policy.minIdleCpuPercent, 'sampled CPU idle below the quiet-host threshold');
  }
  if (typeof snapshot.availableMemoryGiB === 'number' && snapshot.availableMemoryGiB < policy.minAvailableGiB) {
    push('available_memory_low', snapshot.availableMemoryGiB, policy.minAvailableGiB, 'available memory (free+inactive+speculative+purgeable) below 12 GiB');
  }
  if (snapshot.memoryPressureFreePercent !== null && snapshot.memoryPressureFreePercent !== undefined && snapshot.memoryPressureFreePercent < policy.minMemoryPressureFreePercent) {
    push('memory_pressure_free_low', snapshot.memoryPressureFreePercent, policy.minMemoryPressureFreePercent, 'macOS memory_pressure free percentage below threshold');
  }
  if (policy.requireThermalNominal && snapshot.thermalWarningRecorded === true) {
    push('thermal_warning', true, false, 'pmset reports a thermal warning level');
  }
  return { blocked: reasons.length > 0, reasons };
}

function measureCpuIdle(windowMs = 600) {
  return new Promise((resolve) => {
    const a = os.cpus();
    setTimeout(() => {
      const b = os.cpus();
      let idle = 0;
      let total = 0;
      for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
        for (const k of ['user', 'nice', 'sys', 'idle', 'irq']) {
          const d = (b[i].times[k] || 0) - (a[i].times[k] || 0);
          total += d;
          if (k === 'idle') idle += d;
        }
      }
      resolve(total > 0 ? round((idle / total) * 100, 1) : null);
    }, windowMs);
  });
}

async function fetchJson(url, options = {}) {
  const { timeoutMs = 8000, ...rest } = options;
  const res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* leave null */ }
  return { ok: res.ok, status: res.status, body, text: text.slice(0, 400) };
}

function summarizePsModels(models) {
  return (Array.isArray(models) ? models : []).map((m) => ({
    name: m.name || m.model || null,
    model: m.model || null,
    size: m.size ?? null,
    size_vram: m.size_vram ?? null,
    context_length: m.context_length ?? m.contextLength ?? null,
    expires_at: m.expires_at ?? null,
  }));
}

async function collectGuardSnapshot({ phase, baseUrl, model, expectedDigest }) {
  const snap = {
    phase,
    at: nowIso(),
    host: os.hostname(),
    cpuCount: os.cpus().length,
    loadAverage: os.loadavg().map((x) => round(x, 2)),
  };
  snap.loadPerCore = round(snap.loadAverage[0] / Math.max(1, snap.cpuCount), 3);
  snap.cpuIdlePercent = await measureCpuIdle(600);

  try {
    const vmRaw = execFileSync('vm_stat', { encoding: 'utf8', timeout: 5000 });
    const vm = parseVmStatText(vmRaw);
    Object.assign(snap, vm);
    snap.totalMemoryBytes = os.totalmem();
    snap.availableMemoryGiB = vm.availableMemoryBytes === null ? null : round(vm.availableMemoryBytes / 1024 ** 3, 2);
    snap.compressorGiB = vm.compressorBytes === null ? null : round(vm.compressorBytes / 1024 ** 3, 2);
  } catch (err) {
    snap.vmStatError = String(err.message).slice(0, 200);
    snap.availableMemoryGiB = null;
  }

  try {
    const mp = execFileSync('memory_pressure', ['-Q'], { encoding: 'utf8', timeout: 5000 });
    snap.memoryPressureFreePercent = parseMemoryPct(mp);
  } catch {
    snap.memoryPressureFreePercent = null;
  }

  try {
    const sw = execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 3000 });
    Object.assign(snap, { swap: parseSwapUsage(sw) });
  } catch {
    snap.swap = null;
  }

  try {
    const therm = execFileSync('pmset', ['-g', 'therm'], { encoding: 'utf8', timeout: 3000 });
    snap.thermalWarningRecorded = !/No thermal warning level has been recorded/i.test(therm);
    snap.thermalText = therm.trim().split('\n').slice(0, 4).join(' | ').slice(0, 300);
  } catch {
    snap.thermalWarningRecorded = false;
  }

  snap.ollamaReachable = false;
  snap.ollamaError = null;
  try {
    const version = await fetchJson(`${baseUrl}/api/version`, { timeoutMs: 5000 });
    snap.ollamaVersion = version.body?.version ?? null;
    const tags = await fetchJson(`${baseUrl}/api/tags`, { timeoutMs: 5000 });
    const models = Array.isArray(tags.body?.models) ? tags.body.models : [];
    snap.installedModelNames = models.map((m) => m.name);
    const mine = models.find((m) => m.name === model);
    snap.modelInstalled = Boolean(mine);
    snap.modelDigest = mine?.digest ?? null;
    snap.modelSizeBytes = mine?.size ?? null;
    snap.modelDetails = mine?.details ?? null;
    if (mine && mine.digest !== expectedDigest) {
      snap.modelDigestMatches = false;
    } else if (mine) {
      snap.modelDigestMatches = true;
    }
    const ps = await fetchJson(`${baseUrl}/api/ps`, { timeoutMs: 5000 });
    const psModels = summarizePsModels(ps.body?.models);
    snap.loadedModels = psModels.map((m) => m.name);
    snap.ollamaPsEmpty = psModels.length === 0;
    snap.ollamaReachable = version.ok && tags.ok && ps.ok;
  } catch (err) {
    snap.ollamaError = String(err.message).slice(0, 300);
    snap.ollamaReachable = false;
    snap.ollamaPsEmpty = false;
    snap.loadedModels = [];
  }
  return snap;
}

// ---------------------------------------------------------------------------
// Process sampling (RSS deltas, runner peak, harness RSS, load)
// ---------------------------------------------------------------------------

export function listOllamaProcesses() {
  let out;
  try {
    out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,comm='], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch {
    return [];
  }
  const procs = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const comm = m[5];
    if (!/ollama|llama-server|llama-cli|llama_runner/i.test(comm)) continue;
    procs.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssBytes: Number(m[3]) * 1024,
      cpuPercent: Number(m[4].replace(',', '.')),
      comm,
    });
  }
  return procs;
}

class ResourceSampler {
  constructor({ intervalMs = 750, psIntervalMs = 2500, baseUrl }) {
    this.intervalMs = intervalMs;
    this.psIntervalMs = psIntervalMs;
    this.baseUrl = baseUrl;
    this.samples = [];
    this.psSamples = [];
    this.timer = null;
    this.psTimer = null;
    this.psBusy = false;
    this.t0 = performance.now();
    this.peakHarnessRssBytes = 0;
  }
  start() {
    this._tick();
    this.timer = setInterval(() => this._tick(), this.intervalMs);
    this.psTimer = setInterval(() => this._psTick(), this.psIntervalMs);
    if (this.timer.unref) this.timer.unref();
    if (this.psTimer.unref) this.psTimer.unref();
  }
  _tick() {
    try {
      const procs = listOllamaProcesses();
      const total = procs.reduce((a, p) => a + p.rssBytes, 0);
      const top = procs.slice().sort((a, b) => b.rssBytes - a.rssBytes)[0] || null;
      const mem = process.memoryUsage();
      if (mem.rss > this.peakHarnessRssBytes) this.peakHarnessRssBytes = mem.rss;
      this.samples.push({
        at: Date.now(),
        totalRssBytes: total,
        topRssBytes: top ? top.rssBytes : 0,
        topPid: top ? top.pid : null,
        topComm: top ? top.comm : null,
        topCpuPercent: top ? top.cpuPercent : null,
        cpuSumPercent: round(procs.reduce((a, p) => a + p.cpuPercent, 0), 1),
        harnessRssBytes: mem.rss,
        load1: round(os.loadavg()[0], 2),
      });
    } catch {
      /* a failed sample is simply not recorded */
    }
  }
  _psTick() {
    if (this.psBusy) return;
    this.psBusy = true;
    fetchJson(`${this.baseUrl}/api/ps`, { timeoutMs: 4000 })
      .then((r) => {
        const models = summarizePsModels(r.body?.models);
        this.psSamples.push({ at: Date.now(), models });
      })
      .catch(() => { /* ignore */ })
      .finally(() => { this.psBusy = false; });
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.psTimer) clearInterval(this.psTimer);
    this.timer = null;
    this.psTimer = null;
  }
  summary({ baselineOllamaRssBytes, baselineHarnessRssBytes }) {
    const totals = this.samples.map((s) => s.totalRssBytes);
    const peak = totals.length ? Math.max(...totals) : baselineOllamaRssBytes;
    let peakProcess = null;
    for (const s of this.samples) {
      if (s.topRssBytes > 0 && (!peakProcess || s.topRssBytes > peakProcess.rssBytes)) {
        peakProcess = { pid: s.topPid, comm: s.topComm, rssBytes: s.topRssBytes };
      }
    }
    const loads = this.samples.map((s) => s.load1);
    const cpu = this.samples.map((s) => s.cpuSumPercent);
    const lastPsWithModels = [...this.psSamples].reverse().find((p) => p.models.length > 0);
    return {
      samples: this.samples.length,
      sampledIntervalMs: this.intervalMs,
      baselineOllamaRssBytes,
      peakOllamaRssBytes: peak,
      deltaRssBytes: Math.max(0, peak - baselineOllamaRssBytes),
      peakProcess,
      harnessPeakRssBytes: this.peakHarnessRssBytes,
      harnessDeltaRssBytes: Math.max(0, this.peakHarnessRssBytes - baselineHarnessRssBytes),
      load1Min: loads.length ? Math.min(...loads) : null,
      load1Max: loads.length ? Math.max(...loads) : null,
      cpuSumPercentMax: cpu.length ? Math.max(...cpu) : null,
      psWhileLoaded: lastPsWithModels ? lastPsWithModels.models : [],
    };
  }
}

// ---------------------------------------------------------------------------
// Ollama chat (streaming) + unload-verify
// ---------------------------------------------------------------------------

async function chatAttempt({ baseUrl, payload, timeoutMs }) {
  const started = performance.now();
  let timedOut = false;
  const controller = new AbortController();
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  let ttftMs = null;
  let content = '';
  const toolCallsRaw = [];
  let final = null;
  let chunks = 0;
  let httpStatus = null;
  let error = null;
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    httpStatus = res.status;
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const handleLine = (line) => {
      const t = line.trim();
      if (!t) return;
      let obj;
      try { obj = JSON.parse(t); } catch { return; }
      if (obj.error) throw new Error(`ollama stream error: ${String(obj.error).slice(0, 300)}`);
      chunks += 1;
      const msg = obj.message || {};
      if (typeof msg.content === 'string') content += msg.content;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        for (const tc of msg.tool_calls) toolCallsRaw.push(tc);
      }
      if (ttftMs === null && ((typeof msg.content === 'string' && msg.content.length > 0) || (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0))) {
        ttftMs = round(performance.now() - started, 1);
      }
      if (obj.done === true) final = obj;
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    }
    if (buf.trim()) handleLine(buf);
  } catch (err) {
    if (timedOut) {
      error = `timeout after ${timeoutMs}ms`;
    } else {
      error = truncate(String((err && err.message) || err), 300);
    }
  } finally {
    clearTimeout(timer);
  }
  const wallMs = round(performance.now() - started, 1);
  const metrics = {
    ttftMs,
    wallMs,
    apiTotalMs: final?.total_duration != null ? round(final.total_duration / 1e6, 1) : null,
    loadDurationMs: final?.load_duration != null ? round(final.load_duration / 1e6, 1) : null,
    promptEvalDurationMs: final?.prompt_eval_duration != null ? round(final.prompt_eval_duration / 1e6, 1) : null,
    evalDurationMs: final?.eval_duration != null ? round(final.eval_duration / 1e6, 1) : null,
    promptTokens: final?.prompt_eval_count ?? null,
    outputTokens: final?.eval_count ?? null,
    tokensPerSecond: final?.eval_count != null && final?.eval_duration ? round(final.eval_count / (final.eval_duration / 1e9), 2) : null,
    doneReason: final?.done_reason ?? null,
    chunks,
    done: Boolean(final),
  };
  return {
    ok: !error && Boolean(final),
    content,
    toolCallsRaw,
    final,
    metrics,
    timedOut,
    error,
    httpStatus,
    wallMs,
    ttftMs,
  };
}

function normalizeToolCall(tc) {
  const fn = tc && tc.function ? tc.function : tc;
  let args = fn ? fn.arguments : null;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { args = { __unparsed: args }; }
  }
  return { name: fn && typeof fn.name === 'string' ? fn.name : null, args: args ?? null };
}

async function getPs(baseUrl) {
  try {
    const r = await fetchJson(`${baseUrl}/api/ps`, { timeoutMs: 5000 });
    return { ok: r.ok, models: summarizePsModels(r.body?.models), error: null };
  } catch (err) {
    return { ok: false, models: [], error: truncate(String((err && err.message) || err), 200) };
  }
}

/**
 * Verify the loaded model is gone. Only ever POSTs keep_alive:0 for `model`
 * itself; refuses if /api/ps shows any other/foreign model.
 */
async function unloadAndVerify({ baseUrl, model, maxWaitMs = 20000 }) {
  const started = Date.now();
  let ps = await getPs(baseUrl);
  if (!ps.ok) return { empty: false, error: 'api_ps_failed', waitedMs: Date.now() - started };
  if (ps.models.length === 0) return { empty: true, unloadedByPost: false, waitedMs: Date.now() - started };
  const foreign = ps.models.map((m) => m.name).filter((n) => n && n !== model);
  if (foreign.length > 0) {
    return { empty: false, error: 'foreign_model_loaded', foreignModels: foreign, waitedMs: Date.now() - started };
  }
  let postStatus = null;
  try {
    const r = await fetchJson(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: 0, stream: false }),
      timeoutMs: 15000,
    });
    postStatus = r.status;
  } catch (err) {
    postStatus = `error:${truncate(String((err && err.message) || err), 120)}`;
  }
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await sleep(300);
    ps = await getPs(baseUrl);
    if (!ps.ok) break;
    if (ps.models.length === 0) break;
  }
  return {
    empty: ps.ok && ps.models.length === 0,
    unloadedByPost: true,
    postStatus,
    waitedMs: Date.now() - started,
    remainingModels: ps.models.map((m) => m.name),
  };
}

// ---------------------------------------------------------------------------
// Evidence building / task execution
// ---------------------------------------------------------------------------

function taskRecordBase(task) {
  return {
    id: task.id,
    type: task.type,
    title: task.title,
    edgeCase: task.edgeCase,
    executed: false,
    verdict: 'not_run',
    score: { passed: 0, total: task.checkNames.length, ratio: 0 },
    checks: task.checkNames.map((name) => ({ name, passed: false, detail: 'not run' })),
    promptText: task.promptText,
    promptChars: task.promptText.length,
    promptSha256: sha256(task.promptText),
    maxPredictTokens: task.maxTokens,
    timeoutMs: task.timeoutMs,
  };
}

function basePayload(task, cfg) {
  const payload = {
    model: cfg.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: task.promptText },
    ],
    stream: true,
    keep_alive: 0,
    options: {
      num_ctx: cfg.numCtx,
      num_predict: task.maxTokens,
      temperature: cfg.temperature,
      seed: cfg.seed,
    },
  };
  if (Array.isArray(task.tools) && task.tools.length > 0) payload.tools = task.tools;
  return payload;
}

function shrinkAttempt(attempt, phase) {
  return {
    phase,
    httpStatus: attempt.httpStatus,
    wallMs: attempt.wallMs,
    ttftMs: attempt.ttftMs,
    timedOut: attempt.timedOut,
    error: attempt.error,
    doneReason: attempt.metrics.doneReason,
    promptTokens: attempt.metrics.promptTokens,
    outputTokens: attempt.metrics.outputTokens,
    tokensPerSecond: attempt.metrics.tokensPerSecond,
    apiTotalMs: attempt.metrics.apiTotalMs,
    loadDurationMs: attempt.metrics.loadDurationMs,
    promptEvalDurationMs: attempt.metrics.promptEvalDurationMs,
    evalDurationMs: attempt.metrics.evalDurationMs,
    chunks: attempt.metrics.chunks,
    contentChars: attempt.content.length,
    toolCalls: attempt.toolCallsRaw.length,
  };
}

function aggregateAttempts(attempts) {
  const timedOut = attempts.some((a) => a.timedOut);
  const errored = attempts.find((a) => a.error && !a.timedOut);
  const totalWall = attempts.reduce((a, x) => a + (x.wallMs || 0), 0);
  const prompt = attempts.reduce((a, x) => a + (x.metrics?.promptTokens || 0), 0);
  const output = attempts.reduce((a, x) => a + (x.metrics?.outputTokens || 0), 0);
  const evalNs = attempts.reduce((a, x) => a + (x.metrics?.evalDurationMs || 0) * 1e6, 0);
  return {
    wallMs: round(totalWall, 1),
    ttftMs: attempts[0]?.ttftMs ?? null,
    promptTokens: prompt || null,
    outputTokens: output || null,
    tokensPerSecond: evalNs > 0 && output > 0 ? round(output / (evalNs / 1e9), 2) : null,
    timedOut,
    error: timedOut ? `timeout` : errored ? errored.error : null,
  };
}

async function executeTask(task, cfg, ctx) {
  const record = taskRecordBase(task);
  record.executed = true;
  record.startedAt = nowIso();
  ctx.startedTaskIds.push(task.id);

  const baselineProcs = listOllamaProcesses();
  const baselineOllamaRssBytes = baselineProcs.reduce((a, p) => a + p.rssBytes, 0);
  const baselineHarnessRssBytes = process.memoryUsage().rss;
  const sampler = new ResourceSampler({ intervalMs: 750, psIntervalMs: 2500, baseUrl: cfg.baseUrl });
  sampler.start();

  const attempts = [];
  let finalText = '';
  let toolCalls = [];
  try {
    const payload = basePayload(task, cfg);
    const first = await chatAttempt({ baseUrl: cfg.baseUrl, payload, timeoutMs: task.timeoutMs });
    attempts.push(first);
    finalText = first.content;
    toolCalls = first.toolCallsRaw.map(normalizeToolCall);
    record.attempts = [shrinkAttempt(first, 'main')];

    if (task.special === 'tool-call' && first.toolCallsRaw.length > 0) {
      // Continue the conversation: assistant tool call(s) + one tool result per call + explicit follow-up.
      const assistantMsg = { role: 'assistant', content: first.content || '', tool_calls: first.toolCallsRaw };
      const toolMsgs = toolCalls.map((tc) => ({
        role: 'tool',
        tool_name: tc.name,
        content: TOOL_READ_FILE_CONTENT,
      }));
      const followPayload = {
        model: cfg.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: task.promptText },
          assistantMsg,
          ...toolMsgs,
          { role: 'user', content: task.followUpPrompt },
        ],
        stream: true,
        keep_alive: 0,
        options: { num_ctx: cfg.numCtx, num_predict: task.maxTokens, temperature: cfg.temperature, seed: cfg.seed },
        tools: task.tools,
      };
      const follow = await chatAttempt({ baseUrl: cfg.baseUrl, payload: followPayload, timeoutMs: task.timeoutMs });
      attempts.push(follow);
      record.attempts.push(shrinkAttempt(follow, 'followup'));
      finalText = `${first.content || ''}\n${follow.content || ''}`.trim();
    }
  } catch (err) {
    record.error = truncate(String((err && err.message) || err), 400);
  } finally {
    sampler.stop();
  }

  // Unload whatever we loaded, then verify /api/ps is empty.
  const unload = await unloadAndVerify({ baseUrl: cfg.baseUrl, model: cfg.model });
  record.unload = unload;

  const aggregate = aggregateAttempts(attempts);
  record.metrics = aggregate;
  record.finalText = finalText;
  record.toolCalls = toolCalls;
  record.responseChars = finalText.length;
  record.responseSha256 = sha256(finalText);
  record.endedAt = nowIso();
  record.resources = sampler.summary({ baselineOllamaRssBytes, baselineHarnessRssBytes });

  const timedOut = attempts.some((a) => a.timedOut);
  const firstError = attempts.find((a) => a.error && !a.timedOut)?.error || record.error || null;

  if (timedOut) {
    record.verdict = 'timeout';
    record.checks = allFailed(task.checkNames, 'request timed out; no evaluation');
    record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
  } else if (firstError) {
    record.verdict = 'error';
    record.checks = allFailed(task.checkNames, `request error: ${firstError}`);
    record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
    record.error = firstError;
  } else {
    try {
      const evaluation = task.evaluate({ finalText, toolCalls, attempts });
      record.verdict = evaluation.verdict;
      record.score = evaluation.score;
      record.checks = evaluation.checks;
      if (evaluation.artifacts) record.artifacts = evaluation.artifacts;
    } catch (err) {
      record.verdict = 'error';
      record.checks = allFailed(task.checkNames, `evaluation error: ${truncate(String((err && err.stack) || err), 400)}`);
      record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
      record.error = truncate(String((err && err.message) || err), 400);
    }
  }
  if (!unload.empty) {
    record.unloadWarning = `api/ps not empty after unload: ${truncate(unload.remainingModels || unload.foreignModels || unload.error || '', 200)}`;
  }
  return record;
}

// ---------------------------------------------------------------------------
// Verdict + summary
// ---------------------------------------------------------------------------

function summarizeTasks(tasks) {
  const counts = { pass: 0, partial: 0, fail: 0, timeout: 0, error: 0, not_run: 0 };
  for (const t of tasks) {
    if (Object.hasOwn(counts, t.verdict)) counts[t.verdict] += 1;
    else counts.not_run += 1;
  }
  const executed = counts.pass + counts.partial + counts.fail + counts.timeout + counts.error;
  return {
    tasksPlanned: tasks.length,
    tasksExecuted: executed,
    ...counts,
    passRateOfExecuted: executed > 0 ? round(counts.pass / executed, 3) : null,
    byTask: tasks.map((t) => ({ id: t.id, type: t.type, verdict: t.verdict, passed: t.score.passed, total: t.score.total })),
  };
}

function buildVerdict({ status, summary }) {
  if (status === 'resource_guard_blocked') {
    return {
      code: 'NOT_QUALIFIED_NO_INFERENCE_RESOURCE_GUARD',
      text: 'No qwen2.5-coder:7b inference was executed because the preflight resource guard blocked the run. This evidence neither qualifies nor disqualifies the model for any task type.',
      defaultRoutingRecommendation:
        'No routing change. Keep qwen2.5-coder:7b out of default routing until this suite runs to completion in a quiet window (>=12 GiB available, load per core <=1.0). Larger installed models (gpt-oss:20b, qwen3-coder:30b) remain unqualified by this task.',
    };
  }
  if (status === 'selftest_failed') {
    return {
      code: 'HARNESS_SELF_TEST_FAILED',
      text: 'The qualification oracles failed their own gold/bad fixture self-test; no model inference was attempted and no model verdict exists.',
      defaultRoutingRecommendation: 'No routing change; fix the harness before qualifying any model.',
    };
  }
  if (summary.tasksExecuted === 0) {
    return {
      code: 'NOT_QUALIFIED_NO_INFERENCE',
      text: 'No task was executed (see status and resourceGuard/stopReason). No model verdict exists.',
      defaultRoutingRecommendation: 'No routing change.',
    };
  }
  if (status !== 'completed') {
    return {
      code: 'PARTIAL_RUN_TASK_SPECIFIC_ONLY',
      text: `Only ${summary.tasksExecuted}/${summary.tasksPlanned} tasks executed. Task-specific verdicts below cover executed tasks only; no overall qualification.`,
      defaultRoutingRecommendation: 'No default-routing change. Treat this as incomplete evidence; rerun a full guarded pass.',
    };
  }
  if (summary.pass === summary.tasksExecuted) {
    return {
      code: 'TASK_SPECIFIC_PASS_ALL_SINGLE_SAMPLE',
      text: 'All planned tasks passed their deterministic checks with n=1 per task (temperature 0, fixed seed) on a shared machine. This is task-specific evidence only, not a production coding-agent certification.',
      defaultRoutingRecommendation:
        'May be used only as an explicit, opt-in helper for the qualified task types, always with independent validation (sandbox oracle/JSON schema) — do not treat its output as trusted patches and do not enable autonomous production patching from this evidence.',
    };
  }
  if (summary.pass >= Math.ceil(summary.tasksPlanned / 2)) {
    return {
      code: 'TASK_SPECIFIC_PARTIAL_PASS',
      text: `Passed ${summary.pass}/${summary.tasksExecuted} executed tasks (plus ${summary.partial} partial). Qualification is task-specific: only fully passed task types are supported; failed/partial types are NOT qualified.`,
      defaultRoutingRecommendation:
        'Keep default routing unchanged. At most, use the passed task types behind explicit opt-in with independent validation; do not use failed/partial types for code changes, tests, tool calls or reviews.',
    };
  }
  return {
    code: 'NOT_QUALIFIED_FAILED_MAJORITY',
    text: `Passed only ${summary.pass}/${summary.tasksExecuted} executed tasks (plus ${summary.partial} partial). The model is not qualified for these tasks on this evidence.`,
    defaultRoutingRecommendation: 'Do not route qwen2.5-coder:7b for this work by default; keep default routing unchanged.',
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function readHostInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    node: process.version,
    cpuModel: os.cpus()[0]?.model ?? null,
    logicalCpuCount: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
  };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    console.error(usage());
    return EXIT.USAGE;
  }
  if (args.help) {
    console.log(usage());
    return EXIT.OK;
  }

  // Self-test is inference-free: safe to run on a busy host.
  if (args.selfTest) {
    const selfTest = runSelfTest();
    if (args.plan) console.log(JSON.stringify(selfTest, null, 2));
    else {
      console.log(`self-test: ${selfTest.ok ? 'PASS' : 'FAIL'} — ${selfTest.rows.length} tasks, ` +
        `${selfTest.rows.reduce((a, r) => a + (r.checks || 0), 0)} checks; gold fixtures and bad-fixture rejection; guard logic tests ${selfTest.guardTests.every((g) => g.pass) ? 'PASS' : 'FAIL'}; sandbox tests ${selfTest.sandboxTests.every((s) => s.pass) ? 'PASS' : 'FAIL'}`);
      for (const r of selfTest.rows) {
        console.log(`  ${r.task.padEnd(20)} gold ${r.goldPassed}/${r.goldTotal} ${r.goldVerdict.padEnd(8)} | bad ${r.badVerdict.padEnd(8)} rejected=${r.badRejected}${r.error ? ` ERROR ${r.error}` : ''}`);
        if (r.goldVerdict !== 'pass' && r.goldFailedChecks?.length) console.log(`      gold failed: ${r.goldFailedChecks.join(' | ')}`);
      }
      console.log(`  prompt budgets: max estimated tokens ${Math.max(...selfTest.promptBudgets.map((p) => p.estimatedTokensInclOutput))} (num_ctx=4096 limit)`);
    }
    return selfTest.ok ? EXIT.OK : EXIT.ERROR;
  }

  // Verify loopback-only endpoint before any network call.
  let u;
  try {
    u = new URL(args.baseUrl);
  } catch {
    console.error(`invalid --base-url: ${args.baseUrl}`);
    return EXIT.USAGE;
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)) {
    console.error(`refusing non-loopback Ollama URL: ${args.baseUrl} (this harness is local-only)`);
    return EXIT.USAGE;
  }

  const startedAt = nowIso();
  const t0 = performance.now();
  const head = git(['rev-parse', 'HEAD']);
  const branch = git(['branch', '--show-current']);
  const top = git(['rev-parse', '--show-toplevel']);

  const gitInfo = { worktree: top, branch, head };
  const host = readHostInfo();
  const selfTest = runSelfTest();

  // Model metadata (read-only; no pull).
  let modelMeta = null;
  let runtimeVersion = null;
  try {
    const v = await fetchJson(`${u.origin}/api/version`, { timeoutMs: 5000 });
    runtimeVersion = v.body?.version ?? null;
    const tags = await fetchJson(`${u.origin}/api/tags`, { timeoutMs: 5000 });
    const mine = (tags.body?.models || []).find((m) => m.name === args.model);
    if (mine) {
      modelMeta = {
        name: mine.name,
        digest: mine.digest,
        sizeBytes: mine.size,
        modifiedAt: mine.modified_at ?? null,
        details: mine.details ?? null,
        capabilities: mine.capabilities ?? null,
      };
      try {
        const shown = await fetchJson(`${u.origin}/api/show`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: args.model }),
          timeoutMs: 8000,
        });
        if (shown.ok && shown.body) {
          modelMeta.parameterSize = shown.body.details?.parameter_size ?? null;
          modelMeta.quantizationLevel = shown.body.details?.quantization_level ?? null;
          modelMeta.family = shown.body.details?.family ?? null;
          modelMeta.contextLength = shown.body.model_info?.['qwen2.context_length'] ?? shown.body.model_info?.['llama.context_length'] ?? null;
          modelMeta.capabilitiesFromShow = shown.body.capabilities ?? null;
          modelMeta.license = shown.body.license ? String(shown.body.license).slice(0, 80) : null;
          modelMeta.templateSha256 = shown.body.template ? sha256(shown.body.template) : null;
        }
      } catch { /* metadata only */ }
    }
  } catch { /* preflight snapshot will report unreachable */ }

  const guardPolicy = {
    ...DEFAULT_GUARD_POLICY,
    minAvailableGiB: args.minAvailableGib,
    maxLoadPerCore: args.maxLoadPerCore,
    minIdleCpuPercent: args.minIdleCpuPercent,
  };

  const selectedTasks = args.tasks
    ? TASKS.filter((t) => args.tasks.includes(t.id))
    : TASKS;

  const evidence = {
    schemaVersion: 1,
    format: 'shall-local-ai-qualification',
    harness: { version: HARNESS_VERSION, path: 'scripts/local/qualify-local-model.mjs', sha256: sha256(readFileSync(fileURLToPath(import.meta.url), 'utf8')) },
    id: 'local-ai-qwen2.5-coder-7b-qualification-2026-12-25',
    task: TASK,
    generatedAt: null,
    runWindow: { startedAt, endedAt: null, durationMs: null },
    status: 'in_progress',
    scope: {
      localOnly: true,
      endpoint: u.origin,
      hostDevice: 'Device A (M5 Pro, 64 GiB) — local only',
      sshUsed: false,
      downloadsPerformed: false,
      modelPullPerformed: false,
      cloudCalls: false,
      credentialsAccessed: false,
      otherModelsQualified: false,
      note: 'Loopback HTTP to the installed Ollama 0.40.25 only. No SSH, no download, no purchase, no credentials/Keychain, no Kiorly access. No app/runtime/policy code edited.',
    },
    provenance: { worktree: gitInfo, host, hostname: os.hostname() },
    priorEvidence: {
      w780Report: 'docs/implementation/LOCAL_AI_RUNTIME_INVENTORY_2026-12-25.md',
      w780Evidence: 'reports/evidence/local-ai-inventory-2026-12-25.json',
      schedulerConstraints: 'packages/shall-product/src/localAIResourceScheduler.js (pure admission planner, unwired; default cpuLoadPerCoreDefer=1.0, memoryFloorBytes=2 GiB, 1 slot/device, fail-closed telemetry)',
      installedModelInventory: { model: args.model, digest: EXPECTED_MODEL_DIGEST, quantization: 'Q4_K_M', sizeBytes: 4683087561, params: '7.6B', contextMetadata: 32768 },
      oldBenchmarkNotRerun: 'reports/benchmarks/2026-11-26-nodejs-suite.md (historical: qwen2.5-coder:7b 67/100, ~55 tok/s, Ollama 0.40.18) — NOT re-run or counted by this evidence',
      apiPsBaselineBeforeThisTask: 'empty (checked via /api/ps before the run)',
    },
    runtime: { ollamaVersion: runtimeVersion, apiBase: u.origin, api: '/api/chat', streaming: true },
    model: modelMeta,
    settings: {
      num_ctx: args.numCtx,
      temperature: args.temperature,
      seed: args.seed,
      keep_alive: '0 on final request of each task (unload after run); tool-call first turn uses a short 2-minute keep_alive',
      num_predict: 'per task: 200-700 (capped; recorded in tasks[].maxPredictTokens)',
      api: '/api/chat',
      stream: true,
      one_request_at_a_time: true,
      requestTimeoutMs: args.timeoutMs,
      maxTotalMs: args.maxTotalMs,
      maxTokensCap: 700,
      promptEstimatorNote: 'prompt tokens are reported by Ollama per response (prompt_eval_count)',
    },
    resourceGuard: { policy: guardPolicy, snapshots: [], blocked: null, reasons: [], checkedAt: null },
    resourceTelemetry: { sampling: { intervalMs: 750, psIntervalMs: 2500, source: 'ps -axo pid,ppid,rss,%cpu,comm' }, baseline: null, beforeRun: null, afterRun: null, afterUnload: null, perTask: [] },
    selfTest: {
      ok: selfTest.ok,
      tasks: selfTest.tasks,
      rows: selfTest.rows,
      guardTests: selfTest.guardTests,
      sandboxTests: selfTest.sandboxTests,
      promptBudgets: selfTest.promptBudgets,
    },
    tasks: selectedTasks.map(taskRecordBase),
    summary: null,
    verdict: null,
    stopReason: null,
    limitations: [
      'n=1 sample per task (temperature 0, fixed seed 795): not a multi-sample reliability measurement.',
      'Shared, heavily loaded host: latency/throughput numbers are not clean benchmarks.',
      'Synthetic snippets plus one real repo module (escape.js) and one real repo helper; results do not generalise to the whole repo.',
      'Single model (qwen2.5-coder:7b, Q4_K_M, digest pinned). Other installed models (qwen2.5:0.5b, gpt-oss:20b, qwen3-coder:30b) were not loaded or qualified here.',
      'Generated code/test oracles run in a throw-away Node permission-model sandbox (read-only temp dir, no child processes/workers); this is not an OS/VM jail and not a security audit.',
      'Tool-calling is exercised against a synthetic two-tool registry (read_repository_file / list_repository_files) over a real repo file, not against the live app tool router.',
      'Scores come only from deterministic checks listed per task; no human prose grading is included.',
      'Unqualified => do not enable default/automatic routing from this evidence.',
    ],
  };

  // ---------------- preflight guard (fail closed) ----------------
  const preflight = await collectGuardSnapshot({ phase: 'preflight', baseUrl: u.origin, model: args.model, expectedDigest: EXPECTED_MODEL_DIGEST });
  const preflightGuard = evaluateResourceGuard(preflight, guardPolicy);
  evidence.resourceGuard.checkedAt = nowIso();
  evidence.resourceGuard.snapshots.push({ ...preflight, guard: preflightGuard });
  evidence.resourceGuard.blocked = preflightGuard.blocked;
  evidence.resourceGuard.reasons = preflightGuard.reasons;
  evidence.resourceTelemetry.beforeRun = {
    at: preflight.at,
    loadAverage: preflight.loadAverage,
    loadPerCore: preflight.loadPerCore,
    cpuIdlePercent: preflight.cpuIdlePercent,
    availableMemoryGiB: preflight.availableMemoryGiB,
    memoryPressureFreePercent: preflight.memoryPressureFreePercent,
    compressorGiB: preflight.compressorGiB,
    swap: preflight.swap ?? null,
    ollamaPsEmpty: preflight.ollamaPsEmpty,
    loadedModels: preflight.loadedModels,
  };

  if (args.plan) {
    console.log(JSON.stringify({ guardPolicy, preflightGuard, preflight, selfTestOk: selfTest.ok, tasks: selectedTasks.map((t) => ({ id: t.id, type: t.type, maxTokens: t.maxTokens })) }, null, 2));
    return preflightGuard.blocked ? EXIT.GUARD_BLOCKED : EXIT.OK;
  }

  if (!selfTest.ok) {
    evidence.status = 'selftest_failed';
    evidence.stopReason = 'self-test of deterministic oracles failed; no inference attempted';
    evidence.summary = summarizeTasks(evidence.tasks);
    evidence.verdict = buildVerdict({ status: evidence.status, summary: evidence.summary });
    evidence.runWindow.endedAt = nowIso();
    evidence.runWindow.durationMs = round(performance.now() - t0, 1);
    evidence.generatedAt = nowIso();
    writeEvidence(args, evidence);
    console.error('self-test failed; no inference attempted');
    return EXIT.ERROR;
  }

  if (preflightGuard.blocked) {
    evidence.status = 'resource_guard_blocked';
    evidence.stopReason = `preflight resource guard blocked: ${preflightGuard.reasons.map((r) => r.code).join(', ')}`;
    evidence.tasks = selectedTasks.map((task) => {
      const rec = taskRecordBase(task);
      rec.verdict = 'not_run_resource_guard';
      rec.checks = task.checkNames.map((name) => ({ name, passed: false, detail: 'not run — preflight resource guard blocked inference' }));
      return rec;
    });
    evidence.summary = summarizeTasks(evidence.tasks);
    evidence.verdict = buildVerdict({ status: evidence.status, summary: evidence.summary });
    evidence.resourceTelemetry.baseline = { ollamaProcesses: listOllamaProcesses(), ollamaTotalRssBytes: listOllamaProcesses().reduce((a, p) => a + p.rssBytes, 0) };
    evidence.resourceTelemetry.afterRun = evidence.resourceTelemetry.beforeRun;
    evidence.runWindow.endedAt = nowIso();
    evidence.runWindow.durationMs = round(performance.now() - t0, 1);
    evidence.generatedAt = nowIso();
    writeEvidence(args, evidence);
    console.log(`RESOURCE GUARD BLOCKED: ${preflightGuard.reasons.map((r) => r.code).join(', ')}`);
    for (const r of preflightGuard.reasons) console.log(`  ${r.code}: observed=${JSON.stringify(r.observed)} limit=${JSON.stringify(r.limit)} — ${r.message}`);
    console.log(`no inference executed; evidence: ${path.relative(REPO_ROOT, path.resolve(REPO_ROOT, args.out))}`);
    return EXIT.GUARD_BLOCKED;
  }

  // ---------------- guarded execution ----------------
  {
    const baseProcs = listOllamaProcesses();
    evidence.resourceTelemetry.baseline = {
      at: nowIso(),
      ollamaProcesses: baseProcs,
      ollamaTotalRssBytes: baseProcs.reduce((a, p) => a + p.rssBytes, 0),
    };
  }
  const ctx = { startedTaskIds: [] };
  let stopAfter = null;
  let overallError = null;
  let consecutiveErrors = 0;
  const runStart = performance.now();

  for (let i = 0; i < selectedTasks.length; i += 1) {
    const task = selectedTasks[i];
    if (performance.now() - runStart > args.maxTotalMs) {
      stopAfter = { code: 'max_total_ms_exceeded', detail: `${args.maxTotalMs}ms` };
      break;
    }
    // Re-check the guard before every task (load/memory can change mid-run).
    const snap = await collectGuardSnapshot({ phase: `before:${task.id}`, baseUrl: u.origin, model: args.model, expectedDigest: EXPECTED_MODEL_DIGEST });
    const guard = evaluateResourceGuard(snap, guardPolicy);
    evidence.resourceGuard.snapshots.push({ ...snap, guard });
    if (guard.blocked) {
      stopAfter = { code: 'guard_blocked_mid_run', detail: guard.reasons.map((r) => r.code), taskId: task.id };
      break;
    }
    let rec;
    try {
      rec = await executeTask(task, args, ctx);
    } catch (err) {
      rec = taskRecordBase(task);
      rec.executed = true;
      rec.verdict = 'error';
      rec.error = truncate(String((err && err.stack) || err), 500);
      rec.checks = allFailed(task.checkNames, `harness error: ${truncate(rec.error, 300)}`);
    }
    const pos = evidence.tasks.findIndex((t) => t.id === task.id);
    if (pos >= 0) evidence.tasks[pos] = rec;
    evidence.resourceTelemetry.perTask.push({
      taskId: task.id,
      verdict: rec.verdict,
      metrics: rec.metrics ?? null,
      resources: rec.resources ?? null,
      unload: rec.unload ?? null,
    });
    console.log(`  ${task.id.padEnd(20)} ${rec.verdict.padEnd(8)} ${rec.score.passed}/${rec.score.total}  ` +
      `wall=${rec.metrics?.wallMs ?? '?'}ms ttft=${rec.metrics?.ttftMs ?? '?'}ms ` +
      `out=${rec.metrics?.outputTokens ?? '?'} tok  rssDelta=${rec.resources ? Math.round(rec.resources.deltaRssBytes / 1048576) : '?'}MiB`);
    if (rec.verdict === 'error' || rec.verdict === 'timeout') consecutiveErrors += 1;
    else consecutiveErrors = 0;
    if (consecutiveErrors >= 2) {
      stopAfter = { code: 'two_consecutive_task_errors', detail: rec.error || rec.verdict };
      break;
    }
    if (!rec.unload?.empty) {
      stopAfter = { code: 'unload_not_verified', detail: rec.unloadWarning || rec.unload?.error || 'api/ps not empty' };
      break;
    }
  }

  const afterRun = await collectGuardSnapshot({ phase: 'after:run', baseUrl: u.origin, model: args.model, expectedDigest: EXPECTED_MODEL_DIGEST });
  evidence.resourceGuard.snapshots.push({ ...afterRun, guard: evaluateResourceGuard(afterRun, guardPolicy) });

  // Best-effort final guarantee: the model we loaded is unloaded and /api/ps is empty.
  let finalUnload = await getPs(u.origin);
  if (finalUnload.ok && finalUnload.models.length > 0) {
    const names = finalUnload.models.map((m) => m.name);
    if (names.every((n) => n === args.model)) {
      finalUnload = await unloadAndVerify({ baseUrl: u.origin, model: args.model, maxWaitMs: 20000 }).then(async () => getPs(u.origin));
    }
  }

  evidence.resourceTelemetry.afterRun = {
    at: afterRun.at,
    loadAverage: afterRun.loadAverage,
    loadPerCore: afterRun.loadPerCore,
    cpuIdlePercent: afterRun.cpuIdlePercent,
    availableMemoryGiB: afterRun.availableMemoryGiB,
    memoryPressureFreePercent: afterRun.memoryPressureFreePercent,
    compressorGiB: afterRun.compressorGiB,
    swap: afterRun.swap ?? null,
    ollamaPsEmpty: finalUnload.ok ? finalUnload.models.length === 0 : false,
    loadedModels: finalUnload.models.map((m) => m.name),
    finalUnloadAttempt: finalUnload.ok ? undefined : finalUnload.error,
  };
  evidence.resourceTelemetry.afterUnload = evidence.resourceTelemetry.afterRun;

  const executed = evidence.tasks.filter((t) => t.executed === true);
  const notRun = evidence.tasks.filter((t) => t.executed !== true);
  for (const t of notRun) {
    t.verdict = stopAfter ? 'not_run_stopped' : t.verdict;
    if (stopAfter) t.checks = t.checkNames ? t.checks : t.checks;
  }

  evidence.summary = summarizeTasks(evidence.tasks);
  evidence.stopReason = stopAfter;
  if (overallError) evidence.error = overallError;

  const finalEmpty = evidence.resourceTelemetry.afterRun.ollamaPsEmpty === true;
  const completedAll = evidence.summary.tasksExecuted === evidence.summary.tasksPlanned;
  evidence.status = completedAll && !stopAfter && finalEmpty
    ? 'completed'
    : (evidence.summary.tasksExecuted > 0 ? 'partial_execution' : 'error');
  if (!finalEmpty) evidence.stopReason = evidence.stopReason || { code: 'api_ps_not_empty_at_end', detail: evidence.resourceTelemetry.afterRun.loadedModels };

  evidence.verdict = buildVerdict({ status: evidence.status, summary: evidence.summary });
  evidence.runWindow.endedAt = nowIso();
  evidence.runWindow.durationMs = round(performance.now() - t0, 1);
  evidence.generatedAt = nowIso();

  // Aggregate resource summary.
  const executedRes = evidence.resourceTelemetry.perTask.map((p) => p.resources).filter(Boolean);
  evidence.resourceTelemetry.overall = {
    peakRssDeltaBytes: executedRes.length ? Math.max(...executedRes.map((r) => r.deltaRssBytes)) : 0,
    peakOllamaRssBytes: executedRes.length ? Math.max(...executedRes.map((r) => r.peakOllamaRssBytes)) : null,
    peakRunnerRssBytes: executedRes.length ? Math.max(...executedRes.map((r) => r.peakProcess?.rssBytes ?? 0)) : null,
    peakRunnerProcess: executedRes.map((r) => r.peakProcess).filter(Boolean).sort((a, b) => b.rssBytes - a.rssBytes)[0] ?? null,
    harnessPeakRssBytes: executedRes.length ? Math.max(...executedRes.map((r) => r.harnessPeakRssBytes)) : null,
    beforeRunAvailableMemoryGiB: evidence.resourceTelemetry.beforeRun.availableMemoryGiB,
    afterRunAvailableMemoryGiB: evidence.resourceTelemetry.afterRun.availableMemoryGiB,
    beforeRunLoadPerCore: evidence.resourceTelemetry.beforeRun.loadPerCore,
    afterRunLoadPerCore: evidence.resourceTelemetry.afterRun.loadPerCore,
    beforeRunMemoryPressureFreePercent: evidence.resourceTelemetry.beforeRun.memoryPressureFreePercent,
    afterRunMemoryPressureFreePercent: evidence.resourceTelemetry.afterRun.memoryPressureFreePercent,
  };

  writeEvidence(args, evidence);

  console.log(`\nstatus=${evidence.status} verdict=${evidence.verdict.code}`);
  console.log(`  pass ${evidence.summary.pass} partial ${evidence.summary.partial} fail ${evidence.summary.fail} timeout ${evidence.summary.timeout} error ${evidence.summary.error} not_run ${evidence.summary.not_run}`);
  console.log(`  evidence: ${path.relative(REPO_ROOT, path.resolve(REPO_ROOT, args.out))}`);
  if (evidence.status === 'completed') return EXIT.OK;
  if (evidence.status === 'partial_execution') return EXIT.PARTIAL;
  return EXIT.ERROR;
}

function writeEvidence(args, evidence) {
  const abs = path.resolve(REPO_ROOT, args.out);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, `${JSON.stringify(evidence, null, 2)}\n`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error(err && err.stack ? err.stack : err);
      process.exitCode = EXIT.ERROR;
    });
}

export { evaluateResourceGuard as _evaluateResourceGuard };
