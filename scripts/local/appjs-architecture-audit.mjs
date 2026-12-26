#!/usr/bin/env node
// APPJS-ARCHITECTURE-AUDIT P0 (w792) — generated evidence, read-only on runtime code.
//
// Dependency-free Node script that measures the baseline shape of
// apps/local-runtime/src/app.js and its local dependency / change-frequency
// context at HEAD. It never edits app.js, never calls the network and never
// prints credential values. It writes ONE new evidence JSON file:
//   reports/evidence/appjs-architecture-audit-2026-12-25.json
//
// Reproduce (from the repo root):
//   node scripts/local/appjs-architecture-audit.mjs
//
// The JS scanner below is deliberately small and local: it is a lexical
// tokenizer for the JS subset in this repo (strings, template literals with
// nested ${}, comments, regex literals, brackets). It is NOT a parser and does
// not claim semantic completeness; every count is derived from the token
// depth model and documented in the report.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA = 'shall.appjs-architecture-audit.v1';
const TASK = 'APPJS-ARCHITECTURE-AUDIT P0';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_REL = 'apps/local-runtime/src/app.js';
const OUTPUT_REL = 'reports/evidence/appjs-architecture-audit-2026-12-25.json';
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head']);
const POLICY_TOKENS = [
  'authGateDeny', 'authzRequire', 'authIsInstanceOwner', 'v7PolActor', 'v7PolDenyOwner',
  'v7SinkGate', 'v7BoundaryFacadeOn', 'v7Policy', 'v7Boundary',
];

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function writeJson(rel, value) {
  const abs = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(value, null, 2)}\n`);
}
function pct(part, whole) {
  return whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10;
}
function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  } catch (error) {
    if (allowFail) return null;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Lexical tokenizer (offset, line, curly/paren/bracket depth per token)
// ---------------------------------------------------------------------------
const ID_START = /[A-Za-z_$]/;
const ID_PART = /[A-Za-z0-9_$]/;
const REGEX_PREV = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '^', '~', '<', '>']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'new', 'throw', 'else', 'do', 'yield', 'await']);

export function makeLineIndex(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i += 1) if (src[i] === '\n') starts.push(i + 1);
  return {
    starts,
    lineOf(offset) {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
      }
      return lo + 1;
    },
  };
}

export function tokenize(src) {
  const tokens = [];
  let i = 0;
  let bd = 0;
  let pd = 0;
  let brd = 0;
  let prev = null;
  const contexts = [{ kind: 'code', isTemplateExpr: false, baseBd: 0 }];
  const cur = () => contexts[contexts.length - 1];
  const emit = (type, value, start, end, extra = {}) => {
    const t = { type, value, start, end, bd, pd, brd, ...extra };
    tokens.push(t);
    prev = t;
    return t;
  };
  while (i < src.length) {
    const ctx = cur();
    if (ctx.kind === 'template') {
      let j = i;
      let text = '';
      while (j < src.length) {
        if (src[j] === '\\') { text += src[j + 1] ?? ''; j += 2; continue; }
        if (src[j] === '`') break;
        if (src[j] === '$' && src[j + 1] === '{') break;
        text += src[j];
        j += 1;
      }
      ctx.text += text;
      if (j < src.length && src[j] === '$') {
        ctx.hasExpr = true;
        i = j + 2;
        contexts.push({ kind: 'code', isTemplateExpr: true, baseBd: bd });
        continue;
      }
      if (j < src.length && src[j] === '`') {
        emit('template', ctx.text, ctx.start, j + 1, { hasExpr: ctx.hasExpr === true });
        i = j + 1;
        contexts.pop();
        continue;
      }
      emit('templateText', ctx.text, i, j);
      i = j;
      contexts.pop();
      continue;
    }
    const ch = src[i];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') { i += 1; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      let val = '';
      while (j < src.length) {
        if (src[j] === '\\') { val += src[j + 1] ?? ''; j += 2; continue; }
        if (src[j] === q) break;
        val += src[j];
        j += 1;
      }
      emit('string', val, i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '`') {
      emit('punct', '`', i, i + 1);
      contexts.push({ kind: 'template', start: i + 1, text: '', hasExpr: false });
      i += 1;
      continue;
    }
    if (ch === '/') {
      const canRegex = !prev
        || (prev.type === 'punct' && REGEX_PREV.has(prev.value))
        || (prev.type === 'identifier' && REGEX_KEYWORDS.has(prev.value));
      if (canRegex) {
        let j = i + 1;
        let inClass = false;
        while (j < src.length) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '\n') break;
          if (inClass) { if (src[j] === ']') inClass = false; } else if (src[j] === '[') inClass = true; else if (src[j] === '/') break;
          j += 1;
        }
        if (src[j] === '/') {
          j += 1;
          while (/[a-z]/i.test(src[j] ?? '')) j += 1;
          emit('regex', src.slice(i, j), i, j);
          i = j;
          continue;
        }
      }
      emit('punct', '/', i, i + 1);
      i += 1;
      continue;
    }
    if (ID_START.test(ch) || ch.charCodeAt(0) > 127) {
      let j = i + 1;
      while (j < src.length && (ID_PART.test(src[j]) || src.charCodeAt(j) > 127)) j += 1;
      emit('identifier', src.slice(i, j), i, j);
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[0-9a-fA-FxXoObBn_.eE]/.test(src[j])) j += 1;
      emit('number', src.slice(i, j), i, j);
      i = j;
      continue;
    }
    if (ch === '{') { emit('punct', '{', i, i + 1); bd += 1; i += 1; continue; }
    if (ch === '}') {
      if (ctx.isTemplateExpr && bd === ctx.baseBd) { i += 1; contexts.pop(); continue; }
      bd -= 1;
      emit('punct', '}', i, i + 1);
      i += 1;
      continue;
    }
    if (ch === '(') { emit('punct', '(', i, i + 1); pd += 1; i += 1; continue; }
    if (ch === ')') { pd -= 1; emit('punct', ')', i, i + 1); i += 1; continue; }
    if (ch === '[') { emit('punct', '[', i, i + 1); brd += 1; i += 1; continue; }
    if (ch === ']') { brd -= 1; emit('punct', ']', i, i + 1); i += 1; continue; }
    if (ch === ';') { emit('punct', ';', i, i + 1); i += 1; continue; }
    if (ch === '>' && src[i + 1] === '=') { emit('punct', '=>', i, i + 2); i += 2; continue; }
    emit('punct', ch, i, i + 1);
    i += 1;
  }
  return { tokens, finalDepth: { bd, pd, brd } };
}

function buildPairs(tokens, open, close) {
  const pair = new Map();
  const stack = [];
  for (const t of tokens) {
    if (t.type === 'punct' && t.value === open) stack.push(t.start);
    else if (t.type === 'punct' && t.value === close) {
      const o = stack.pop();
      if (o !== undefined) { pair.set(o, t.end); pair.set(t.start, o); }
    }
  }
  return { pair, unmatched: stack.length };
}

// ---------------------------------------------------------------------------
// Declarations, imports, exports, route registrations
// ---------------------------------------------------------------------------
function collectDeclarations({ src, tokens, lineOf, bracePair, level, rangeStart, rangeEnd }) {
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.start < rangeStart || t.start >= rangeEnd) continue;
    if (t.type !== 'identifier' || !['function', 'class', 'const', 'let', 'var'].includes(t.value)) continue;
    if (t.bd !== level || t.pd !== 0 || t.brd !== 0) continue;
    if (t.value === 'function' || t.value === 'class') {
      // Declaration only: allow optional `export`/`async` before the keyword,
      // then require a statement boundary (or the start of a body).
      let k = i - 1;
      if (tokens[k] && tokens[k].type === 'identifier' && tokens[k].value === 'async') k -= 1;
      if (tokens[k] && tokens[k].type === 'identifier' && tokens[k].value === 'export') k -= 1;
      const p = tokens[k];
      if (p && !(p.type === 'punct' && (p.value === ';' || p.value === '}' || p.value === '{'))) continue;
    }
    const nt = tokens[i + 1];
    let name = null;
    let destructured = false;
    if (nt && nt.type === 'identifier') name = nt.value;
    else if (['const', 'let', 'var'].includes(t.value) && nt && (nt.value === '{' || nt.value === '[')) {
      name = nt.value === '{' ? '{destructured}' : '[destructured]';
      destructured = true;
    } else continue;
    let endOff = -1;
    if (t.value === 'function' || t.value === 'class') {
      for (let j = i + 2; j < tokens.length; j += 1) {
        const q = tokens[j];
        if (q.start >= rangeEnd) break;
        if (q.type === 'punct' && q.value === '{' && q.bd === level && q.pd === 0 && q.brd === 0) {
          endOff = bracePair.get(q.start) ?? -1;
          break;
        }
        if (q.type === 'punct' && q.value === ';' && q.bd === level && q.pd === 0) break;
      }
    } else {
      for (let j = i + 1; j < tokens.length; j += 1) {
        const q = tokens[j];
        if (q.start >= rangeEnd) break;
        if (q.bd < level) break;
        if (q.type === 'punct' && q.value === ';' && q.bd === level && q.pd === 0 && q.brd === 0) { endOff = q.end; break; }
      }
    }
    if (endOff < 0) continue; // unnamed/unterminated declarations are reported via parseFailures
    const startLine = lineOf(t.start);
    const endLine = lineOf(Math.max(t.start, endOff - 1));
    out.push({
      kind: t.value, name, destructured,
      startLine, endLine, lines: endLine - startLine + 1,
      bytes: endOff - t.start, start: t.start, end: endOff,
    });
  }
  return out;
}

function extractImports(tokens, lineOf) {
  const records = [];
  const dynamicImports = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'identifier' || t.value !== 'import') continue;
    const prev = tokens[i - 1];
    if (prev && prev.type === 'punct' && prev.value === '.') continue;
    const next = tokens[i + 1];
    if (!next) continue;
    if (next.type === 'punct' && next.value === '(') {
      dynamicImports.push({ line: lineOf(t.start), source: tokens[i + 2]?.type === 'string' ? tokens[i + 2].value : null });
      continue;
    }
    // `import.meta` is not a declaration: static imports live only at module top level.
    if (!(t.bd === 0 && t.pd === 0 && t.brd === 0)) continue;
    if (next.type === 'string') {
      records.push({ line: lineOf(t.start), endLine: lineOf(next.end - 1), source: next.value, sideEffect: true, bindings: [] });
      i += 1;
      continue;
    }
    const bindings = [];
    let source = null;
    let inBraces = false;
    let j = i + 1;
    for (; j < tokens.length; j += 1) {
      const q = tokens[j];
      if (q.type === 'string') { source = q.value; break; }
      if (q.type === 'punct' && q.value === ';') break;
      if (q.type === 'punct' && q.value === '{') { inBraces = true; continue; }
      if (q.type === 'punct' && q.value === '}') { inBraces = false; continue; }
      if (q.type === 'punct' && q.value === '*') {
        if (tokens[j + 1]?.value === 'as' && tokens[j + 2]?.type === 'identifier') { bindings.push(tokens[j + 2].value); j += 2; }
        continue;
      }
      if (q.type === 'identifier') {
        if (q.value === 'from' || q.value === 'as' || q.value === 'type') continue;
        if (tokens[j - 1] && tokens[j - 1].value === 'as') continue;
        if (inBraces) {
          if (tokens[j + 1]?.value === 'as') {
            const alias = tokens[j + 2];
            if (alias && alias.type === 'identifier') bindings.push(alias.value);
            j += 2;
            continue;
          }
          bindings.push(q.value);
        } else {
          bindings.push(q.value); // default import binding (before the first comma)
        }
      }
    }
    records.push({ line: lineOf(t.start), endLine: lineOf(tokens[j]?.end - 1 ?? t.end - 1), source, sideEffect: false, bindings });
    i = Math.max(i, Math.min(j - 1, tokens.length - 1));
  }
  return { records, dynamicImports };
}

function extractExports(tokens, lineOf) {
  const names = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'identifier' || t.value !== 'export' || t.bd !== 0 || t.pd !== 0 || t.brd !== 0) continue;
    let j = i + 1;
    const next = tokens[j];
    if (!next) continue;
    if (next.type === 'identifier' && next.value === 'default') { names.push({ name: 'default', line: lineOf(t.start) }); continue; }
    if (next.type === 'identifier' && (next.value === 'const' || next.value === 'let' || next.value === 'var' || next.value === 'class')) {
      const n = tokens[j + 1];
      if (n && n.type === 'identifier') names.push({ name: n.value, line: lineOf(t.start) });
      continue;
    }
    if (next.type === 'identifier' && next.value === 'async') j += 1;
    if (tokens[j]?.type === 'identifier' && tokens[j].value === 'function') {
      const n = tokens[j + 1];
      if (n && n.type === 'identifier') names.push({ name: n.value, line: lineOf(t.start) });
      continue;
    }
    if (next.type === 'punct' && next.value === '{') {
      for (let k = j + 1; k < tokens.length; k += 1) {
        const q = tokens[k];
        if (q.type === 'punct' && q.value === '}') break;
        if (q.type === 'identifier' && q.value !== 'as' && tokens[k - 1]?.value !== 'as') names.push({ name: q.value, line: lineOf(q.start) });
      }
    }
  }
  return names;
}

export function domainOfRoute(routePath) {
  if (routePath === '/') return 'ui:root';
  if (routePath === '/classic') return 'ui:classic';
  if (routePath.startsWith('/v3')) return 'ui:v3';
  if (!routePath.startsWith('/api/')) {
    const seg = routePath.split('/').filter(Boolean)[0] ?? 'ui';
    return `ui:${seg}`;
  }
  const parts = routePath.split('/').filter(Boolean);
  // ['api', 'v1', ...]
  const vIdx = parts.findIndex((p) => /^v\d+$/.test(p));
  const rest = vIdx >= 0 ? parts.slice(vIdx + 1) : parts.slice(1);
  if (rest[0] === 'v7') return `v7/${rest[1] ?? 'root'}`;
  return rest[0] ?? 'api:root';
}

function collectRouteCalls({ src, tokens, lineOf, parenPair }) {
  const routes = [];
  const dynamicRoutes = [];
  const middlewares = [];
  const pair = parenPair;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'identifier' || t.value !== 'app') continue;
    if (tokens[i + 1]?.type !== 'punct' || tokens[i + 1].value !== '.') continue;
    const m = tokens[i + 2];
    if (!m || m.type !== 'identifier') continue;
    if (!ROUTE_METHODS.has(m.value) && m.value !== 'use') continue;
    const open = tokens[i + 3];
    if (!open || open.type !== 'punct' || open.value !== '(') continue;
    const end = pair.get(open.start);
    if (!end) continue;
    if (m.value === 'use') {
      const arg = tokens[i + 4];
      middlewares.push({ path: arg && (arg.type === 'string' || arg.type === 'template') ? arg.value : null, line: lineOf(t.start), endLine: lineOf(end - 1) });
      continue;
    }
    const arg = tokens[i + 4];
    let routePath = null;
    let pathKind = 'nonliteral';
    if (arg && arg.type === 'string') { routePath = arg.value; pathKind = 'string'; }
    else if (arg && arg.type === 'punct' && arg.value === '`') {
      let tpl = null;
      for (let k = i + 5; k < tokens.length && tokens[k].start < end; k += 1) {
        if (tokens[k].type === 'template') { tpl = tokens[k]; break; }
      }
      if (tpl) { routePath = src.slice(arg.start + 1, tpl.end - 1); pathKind = tpl.hasExpr ? 'templateExpression' : 'template'; }
    }
    const record = {
      method: m.value,
      path: routePath,
      pathKind,
      line: lineOf(t.start),
      endLine: lineOf(end - 1),
      start: t.start,
      end,
    };
    record.lines = record.endLine - record.line + 1;
    if (routePath === null) dynamicRoutes.push({ method: m.value, line: record.line, endLine: record.endLine, pathKind });
    else routes.push(record);
  }
  return { routes, dynamicRoutes, middlewares };
}

export function routeHasNamedReference(rawSpan) {
  const hits = {};
  for (const name of POLICY_TOKENS) {
    const n = rawSpan.split(name).length - 1;
    if (n > 0) hits[name] = n;
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Static import graph: apps/local-runtime/src + packages/*/src (local files only)
// ---------------------------------------------------------------------------
function listJsFiles(absDir, filter = () => true) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name)) {
        const rel = path.relative(ROOT, abs).split(path.sep).join('/');
        if (filter(rel)) out.push(rel);
      }
    }
  };
  walk(absDir);
  return out.sort();
}

function safeReal(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

function tryResolveFile(baseAbs, knownFiles) {
  const candidates = [baseAbs, `${baseAbs}.js`, `${baseAbs}.mjs`, path.join(baseAbs, 'index.js'), path.join(baseAbs, 'index.mjs')];
  for (const c of candidates) {
    let st;
    try { st = fs.statSync(c); } catch { continue; }
    if (st.isFile()) {
      const rel = path.relative(ROOT, safeReal(c)).split(path.sep).join('/');
      if (knownFiles.has(rel)) return { status: 'internal', rel };
      return { status: 'repoExternal', rel };
    }
  }
  return null;
}

function buildPackageMap() {
  const byName = new Map();
  const dirs = fs.readdirSync(path.join(ROOT, 'packages'), { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const d of dirs) {
    const dirAbs = path.join(ROOT, 'packages', d.name);
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(path.join(dirAbs, 'package.json'), 'utf8')); } catch { continue; }
    if (!pkg.name) continue;
    byName.set(pkg.name, { name: pkg.name, dirAbs, dirRel: `packages/${d.name}`, exports: pkg.exports, main: pkg.main, module: pkg.module });
  }
  const runtimePkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/local-runtime/package.json'), 'utf8'));
  if (runtimePkg.name) byName.set(runtimePkg.name, { name: runtimePkg.name, dirAbs: path.join(ROOT, 'apps/local-runtime'), dirRel: 'apps/local-runtime', exports: runtimePkg.exports, main: runtimePkg.main, module: runtimePkg.module });
  return byName;
}

function pickExportTarget(target) {
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) { for (const t of target) { const p = pickExportTarget(t); if (p) return p; } return null; }
  if (target && typeof target === 'object') {
    for (const k of ['import', 'node', 'default']) if (k in target) { const p = pickExportTarget(target[k]); if (p) return p; }
    // conditions object with no recognized condition: try first string leaf
    for (const v of Object.values(target)) { const p = pickExportTarget(v); if (p) return p; }
  }
  return null;
}

function resolveSpecifier(spec, fromRel, pkgByName, knownFiles) {
  if (spec.startsWith('node:')) return { status: 'nodeBuiltin' };
  if (spec.startsWith('.') || spec.startsWith('/')) {
    const abs = spec.startsWith('/') ? spec : path.resolve(path.dirname(path.join(ROOT, fromRel)), spec);
    const r = tryResolveFile(abs, knownFiles);
    if (r) return r;
    return { status: 'unresolved', spec };
  }
  // longest package-name prefix (handles scoped subpaths)
  let pkg = null;
  for (const name of [...pkgByName.keys()].sort((a, b) => b.length - a.length)) {
    if (spec === name || spec.startsWith(`${name}/`)) { pkg = pkgByName.get(name); break; }
  }
  if (!pkg) return { status: 'externalPackage', spec };
  const rest = spec === pkg.name ? '' : spec.slice(pkg.name.length + 1);
  const key = rest ? `./${rest}` : '.';
  let target = null;
  if (pkg.exports !== undefined && pkg.exports !== null) {
    if (typeof pkg.exports === 'string') target = rest ? null : pkg.exports;
    else if (typeof pkg.exports === 'object' && !Array.isArray(pkg.exports)) {
      const keys = Object.keys(pkg.exports);
      const hasSubpaths = keys.some((k) => k.startsWith('.'));
      if (hasSubpaths) {
        let node = pkg.exports[key];
        if (node === undefined) {
          // simple wildcard export support
          for (const k of keys) {
            if (k.includes('*')) {
              const [pre, post] = k.split('*');
              if (key.startsWith(pre) && key.endsWith(post)) { node = pkg.exports[k]; break; }
            }
          }
        }
        target = pickExportTarget(node);
      } else target = rest ? null : pickExportTarget(pkg.exports);
    }
  }
  if (target) {
    const r = tryResolveFile(path.resolve(pkg.dirAbs, target.replace(/^\.\//, '')), knownFiles);
    if (r) return r;
  }
  const fallbacks = [];
  if (rest) fallbacks.push(path.join(pkg.dirAbs, rest), path.join(pkg.dirAbs, 'src', rest), path.join(pkg.dirAbs, rest, 'index.js'));
  else { if (pkg.main) fallbacks.push(path.join(pkg.dirAbs, pkg.main)); if (pkg.module) fallbacks.push(path.join(pkg.dirAbs, pkg.module)); fallbacks.push(path.join(pkg.dirAbs, 'src/index.js')); }
  for (const f of fallbacks) { const r = tryResolveFile(f, knownFiles); if (r) return r; }
  return { status: 'unresolved', spec };
}

function extractReexportSpecifiers(tokens) {
  const specs = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'identifier' || t.value !== 'export' || t.bd !== 0) continue;
    const n = tokens[i + 1];
    if (!n || !(n.value === '{' || n.value === '*')) continue;
    for (let j = i + 2; j < tokens.length && j < i + 2000; j += 1) {
      const q = tokens[j];
      if (q.type === 'string') { specs.push(q.value); break; }
      if (q.type === 'punct' && q.value === ';') break;
    }
  }
  return specs;
}

function stronglyConnected(nodes, adj) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const comps = [];
  let counter = 0;
  function visit(v) {
    index.set(v, counter); low.set(v, counter); counter += 1;
    stack.push(v); onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const comp = [];
      for (;;) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      comps.push(comp);
    }
  }
  for (const n of nodes) if (!index.has(n)) visit(n);
  return comps;
}

function packageKeyOf(rel) {
  if (rel.startsWith('apps/local-runtime/src/')) return 'local-runtime';
  const m = rel.match(/^packages\/([^/]+)\//);
  return m ? `pkg:${m[1]}` : 'other';
}

export function buildImportGraph() {
  const runtimeFiles = listJsFiles(path.join(ROOT, 'apps/local-runtime/src'));
  const packageFiles = listJsFiles(path.join(ROOT, 'packages'), (rel) => /^packages\/[^/]+\/src\//.test(rel));
  const files = [...new Set([...runtimeFiles, ...packageFiles])].sort();
  const knownFiles = new Set(files);
  const pkgByName = buildPackageMap();
  const adj = new Map(files.map((f) => [f, new Set()]));
  const edgeKinds = new Map();
  const unresolved = [];
  const external = new Map();
  const dynamicImports = [];
  let importStatements = 0;
  let importBindings = 0;
  let selfEdges = 0;

  for (const rel of files) {
    const src = read(rel);
    const { tokens } = tokenize(src);
    const { records, dynamicImports: dyn } = extractImports(tokens, makeLineIndex(src).lineOf);
    importStatements += records.length;
    importBindings += records.reduce((a, r) => a + r.bindings.length, 0);
    for (const d of dyn) dynamicImports.push({ from: rel, ...d });
    const specs = [...records.map((r) => r.source).filter(Boolean), ...extractReexportSpecifiers(tokens)];
    for (const spec of specs) {
      const res = resolveSpecifier(spec, rel, pkgByName, knownFiles);
      if (res.status === 'internal') {
        if (res.rel === rel) selfEdges += 1; else adj.get(rel).add(res.rel);
        edgeKinds.set('internal', (edgeKinds.get('internal') ?? 0) + 1);
      } else if (res.status === 'nodeBuiltin') edgeKinds.set('nodeBuiltin', (edgeKinds.get('nodeBuiltin') ?? 0) + 1);
      else if (res.status === 'repoExternal') edgeKinds.set('repoExternal', (edgeKinds.get('repoExternal') ?? 0) + 1);
      else if (res.status === 'externalPackage') edgeKinds.set('externalPackage', (edgeKinds.get('externalPackage') ?? 0) + 1);
      else { edgeKinds.set('unresolved', (edgeKinds.get('unresolved') ?? 0) + 1); unresolved.push({ from: rel, spec }); }
    }
  }
  const nodes = [...files];
  const adjList = new Map(nodes.map((n) => [n, [...adj.get(n)]]));
  const comps = stronglyConnected(nodes, adjList);
  const cycles = [];
  for (const comp of comps) {
    if (comp.length > 1) cycles.push({ size: comp.length, members: comp.sort() });
    else { const n = comp[0]; if (adjList.get(n)?.includes(n)) cycles.push({ size: 1, members: [n] }); }
  }
  const appRel = SOURCE_REL;
  const appOut = adjList.get(appRel) ?? [];
  const inDegree = new Map();
  for (const [n, outs] of adjList) for (const o of outs) inDegree.set(o, (inDegree.get(o) ?? 0) + 1);
  const reverse = new Map(nodes.map((n) => [n, []]));
  for (const [n, outs] of adjList) for (const o of outs) reverse.get(o).push(n);
  const reachable = (start, graph) => {
    const seen = new Set(); const stack = [...(graph.get(start) ?? [])];
    while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); for (const y of graph.get(x) ?? []) if (!seen.has(y)) stack.push(y); }
    return seen;
  };
  const reachFromApp = reachable(appRel, adjList);
  const reachToApp = reachable(appRel, reverse);

  // Package-level edges aggregated from module edges.
  const pkgAdj = new Map();
  for (const n of nodes) {
    const a = packageKeyOf(n);
    if (!pkgAdj.has(a)) pkgAdj.set(a, new Set());
    for (const o of adjList.get(n) ?? []) { const b = packageKeyOf(o); if (b !== a) pkgAdj.get(a).add(b); }
  }
  const pkgNodes = [...pkgAdj.keys()];
  const pkgComps = stronglyConnected(pkgNodes, pkgAdj);
  const pkgCycles = pkgComps.filter((c) => c.length > 1 || (c.length === 1 && pkgAdj.get(c[0])?.has(c[0]))).map((c) => c.sort());
  const pkgEdges = [];
  for (const [a, set] of pkgAdj) for (const b of set) if (a !== b) pkgEdges.push(`${a} -> ${b}`);

  const appOutByKind = {};
  for (const o of appOut) { const k = o.startsWith('packages/') ? 'packages/*/src' : (o.startsWith('apps/local-runtime/src/') ? 'apps/local-runtime/src' : 'other'); appOutByKind[k] = (appOutByKind[k] ?? 0) + 1; }

  return {
    scope: 'apps/local-runtime/src/**/*.(js|mjs) + packages/*/src/**/*.(js|mjs); static import/re-export specifiers; Node builtins and external npm packages are leaves',
    nodes: nodes.length,
    runtimeNodes: runtimeFiles.length,
    packageNodes: packageFiles.length,
    internalEdges: [...adj.values()].reduce((a, s) => a + s.size, 0),
    internalSelfEdges: selfEdges,
    staticResolutionOutcomes: Object.fromEntries([...edgeKinds.entries()].sort()),
    importStatementsParsed: importStatements,
    importBindingsParsed: importBindings,
    dynamicImportCalls: dynamicImports.length,
    unresolvedCount: unresolved.length,
    unresolvedSample: unresolved.slice(0, 20),
    cycleCount: cycles.length,
    cycles: cycles.sort((a, b) => b.size - a.size).slice(0, 20),
    packageLevelEdges: pkgEdges.sort(),
    packageLevelCycleCount: pkgCycles.length,
    packageLevelCycles: pkgCycles,
    app: {
      path: appRel,
      outDegreeInternal: appOut.length,
      outByKind: appOutByKind,
      inDegreeInternal: inDegree.get(appRel) ?? 0,
      importedBy: reverse.get(appRel).sort(),
      reachableFromApp: reachFromApp.size,
      canReachApp: reachToApp.size,
      importersOfAppTransitively: [...reachToApp].sort(),
    },
    topInDegree: [...inDegree.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([rel, n]) => ({ path: rel, inDegree: n })),
    runtimeSubgraph: (() => {
      const sub = nodes.filter((n) => n.startsWith('apps/local-runtime/src/'));
      const subSet = new Set(sub);
      const subAdj = new Map(sub.map((n) => [n, (adjList.get(n) ?? []).filter((x) => subSet.has(x))]));
      const subComps = stronglyConnected(sub, subAdj);
      return { nodes: sub.length, edges: [...subAdj.values()].reduce((a, s) => a + s.length, 0), cycles: subComps.filter((c) => c.length > 1).length };
    })(),
  };
}

// ---------------------------------------------------------------------------
// Git change-frequency / contention evidence (local git only, no network)
// ---------------------------------------------------------------------------
function analyzeGit() {
  const headSha = git(['rev-parse', 'HEAD']).trim();
  const branch = git(['branch', '--show-current']).trim();
  const headInfo = git(['show', '-s', '--format=%cI%x1f%aI%x1f%an%x1f%s', 'HEAD']).trim().split('\x1f');
  const committedAt = headInfo[0];
  const authoredAt = headInfo[1];
  const anchorMs = Date.parse(committedAt);
  const untilIso = new Date(anchorMs).toISOString();
  const parseLog = (text) => text.trim() ? text.trim().split('\n').map((l) => l.split('\x1f')) : [];
  const windowFor = (days) => {
    const sinceIso = new Date(anchorMs - days * 86400000).toISOString();
    const logRows = parseLog(git(['log', `--since=${sinceIso}`, `--until=${untilIso}`, '--format=%H%x1f%cI%x1f%aN%x1f%s', '--', SOURCE_REL]));
    const merges = parseLog(git(['log', '--merges', `--since=${sinceIso}`, `--until=${untilIso}`, '--format=%H%x1f%cI%x1f%aN%x1f%s', '--', SOURCE_REL]));
    const repoCommits = Number(git(['rev-list', '--count', `--since=${sinceIso}`, `--until=${untilIso}`, 'HEAD']).trim());
    const authors = new Map();
    const perDay = new Map();
    for (const [sha, cIso, author, subject] of logRows) {
      if (!authors.has(author)) authors.set(author, { author, commits: 0, addedLines: 0, deletedLines: 0 });
      authors.get(author).commits += 1;
      const day = cIso.slice(0, 10);
      if (!perDay.has(day)) perDay.set(day, new Set());
      perDay.get(day).add(sha);
    }
    const numstat = git(['log', `--since=${sinceIso}`, `--until=${untilIso}`, '--numstat', '--format=@%aN', '--', SOURCE_REL]);
    let cur = null; let added = 0; let deleted = 0; let filesWithStats = 0; let addedByAuthor = 0; let deletedByAuthor = 0;
    for (const line of numstat.split('\n')) {
      if (line.startsWith('@')) { cur = authors.get(line.slice(1)) ?? null; continue; }
      const m = line.match(/^(\d+)\t(\d+)\t/);
      if (!m) continue;
      added += Number(m[1]); deleted += Number(m[2]); filesWithStats += 1;
      if (cur) { cur.addedLines += Number(m[1]); cur.deletedLines += Number(m[2]); addedByAuthor += Number(m[1]); deletedByAuthor += Number(m[2]); }
    }
    const authorRows = [...authors.values()].sort((a, b) => b.commits - a.commits || b.addedLines - a.addedLines || a.author.localeCompare(b.author));
    const top = authorRows[0] ?? null;
    const dayRows = [...perDay.entries()].map(([date, set]) => ({ date, commits: set.size })).sort((a, b) => b.commits - a.commits || a.date.localeCompare(b.date));
    return {
      days,
      since: sinceIso,
      until: untilIso,
      appCommits: logRows.length,
      repoCommits,
      appCommitSharePct: pct(logRows.length, repoCommits),
      mergeCommits: merges.length,
      nonMergeCommits: logRows.length - merges.length,
      numstatCommits: filesWithStats,
      addedLines: added,
      deletedLines: deleted,
      netLines: added - deleted,
      authors: authorRows,
      distinctAuthors: authorRows.length,
      topAuthor: top ? top.author : null,
      topAuthorCommits: top ? top.commits : 0,
      topAuthorSharePct: pct(top ? top.commits : 0, logRows.length),
      activeDays: dayRows.length,
      peakDay: dayRows[0] ?? null,
      daysWithCommits: dayRows.sort((a, b) => a.date.localeCompare(b.date)),
    };
  };
  const windows = {};
  for (const days of [7, 14, 30, 90]) windows[`days${days}`] = windowFor(days);

  const allDates = git(['log', '--format=%cI', '--', SOURCE_REL]).trim().split('\n').filter(Boolean);
  const allTime = {
    appCommits: Number(git(['rev-list', '--count', 'HEAD', '--', SOURCE_REL]).trim()),
    appMerges: Number(git(['rev-list', '--count', '--merges', 'HEAD', '--', SOURCE_REL]).trim()),
    appNonMerges: null,
    appCommitsFirstParent: Number(git(['rev-list', '--count', '--first-parent', 'HEAD', '--', SOURCE_REL]).trim()),
    firstCommitDate: allDates[allDates.length - 1] ?? null,
    lastCommitDate: allDates[0] ?? null,
  };
  allTime.appNonMerges = allTime.appCommits - allTime.appMerges;

  const mergeRows = parseLog(git(['log', '--merges', '--format=%H%x1f%cI%x1f%s', '--', SOURCE_REL]));
  const merges = mergeRows.map(([sha, date, subject]) => {
    const remerge = git(['show', '--remerge-diff', '--format=', sha, '--', SOURCE_REL]);
    const conflictMarkerLines = remerge.split('\n').filter((l) => /^(<{7}|={7}|>{7})/.test(l)).length;
    return { sha, date, subject, remergeDiffBytes: Buffer.byteLength(remerge), conflictMarkerLines };
  });
  const conflictMentionRows = parseLog(git(['log', '-i', '--grep=conflict', '--format=%H%x1f%s', '--', SOURCE_REL]));
  const conflictEvidence = {
    definition: 'merge conflicts involving app.js are probed with git show --remerge-diff on every merge commit in the app.js ancestry; conflict markers indicate a textual conflict resolution. A merge commit whose result differs from both parents is NOT counted as conflict by itself.',
    mergeCommitsTouchingApp: merges.length,
    merges: merges.map((m) => ({ sha: m.sha, date: m.date, subject: m.subject.slice(0, 120), remergeDiffBytes: m.remergeDiffBytes, conflictMarkerLines: m.conflictMarkerLines })),
    mergesWithConflictMarkers: merges.filter((m) => m.conflictMarkerLines > 0).length,
    mergeCommitsWithNonemptyRemergeDiff: merges.filter((m) => m.remergeDiffBytes > 0).length,
    commitMessagesMentioningConflict: conflictMentionRows.length,
    conflictMessageSubjects: conflictMentionRows.slice(0, 10).map((r) => r[1]),
    note: 'No textual merge-conflict evidence for app.js exists in the local ancestry. This does not measure conflicts that were resolved and squashed before reaching local history, nor GitHub-side conflicts.',
  };

  // Co-change context: files changed in the same commits as app.js in the 30d window.
  // The log is not path-filtered (path filters also filter the name list); blocks
  // whose name list contains app.js are aggregated for the other paths.
  const coChangeRaw = git(['log', `--since=${windows.days30.since}`, `--until=${windows.days30.until}`, '--name-only', '--format=@@%H']);
  const co = new Map();
  let coCommits = 0;
  for (const block of coChangeRaw.split('@@').filter(Boolean)) {
    const lines = block.split('\n').filter(Boolean);
    if (lines.length < 3) continue;
    const files = lines.slice(1);
    if (!files.includes(SOURCE_REL)) continue;
    coCommits += 1;
    for (const f of new Set(files)) if (f !== SOURCE_REL) co.set(f, (co.get(f) ?? 0) + 1);
  }
  const topCoChanged = [...co.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15).map(([file, commits]) => ({ file, commits }));
  const coChange = { commitsWithNameList: coCommits, top: topCoChanged };

  // Point-in-time concurrency evidence (local refs only; no other worktree files read).
  let worktreesAtHead = [];
  let worktreeCount = null;
  try {
    const wt = git(['worktree', 'list', '--porcelain']).split('\n\n').map((b) => Object.fromEntries(b.split('\n').filter(Boolean).map((l) => { const i = l.indexOf(' '); return i < 0 ? [l, true] : [l.slice(0, i), l.slice(i + 1)]; })));
    worktreeCount = wt.length;
    worktreesAtHead = wt.filter((e) => e.HEAD === headSha).map((e) => ({ branch: (e.branch ?? '(detached)').replace(/^refs\/heads\//, '') }));
  } catch { /* git unavailable: leave null */ }
  let branchesAtHead = [];
  try { branchesAtHead = git(['for-each-ref', '--points-at=HEAD', '--format=%(refname:short)', 'refs/heads']).trim().split('\n').filter(Boolean); } catch { /* optional */ }
  const concurrency = {
    observedAt: new Date().toISOString(),
    worktreeCount,
    worktreesAtHeadCount: worktreesAtHead.length,
    worktreesAtHead,
    branchesAtHead,
    note: 'Snapshot from git worktree list / for-each-ref at audit time. It shows how many local checkouts/branches point at this exact HEAD; it does not inspect or attribute other workers\' file scopes.',
  };

  return { anchor: { headSha, branch, committedAt, authoredAt, subject: headInfo[3] }, windows, allTime, conflictEvidence, coChange, concurrency };
}

// ---------------------------------------------------------------------------
// app.js structure / policy / lifecycle analysis
// ---------------------------------------------------------------------------
function countIdentifier(tokens, name) {
  let n = 0;
  for (const t of tokens) if (t.type === 'identifier' && t.value === name) n += 1;
  return n;
}
function occurrenceCount(text, needle) {
  return text.split(needle).length - 1;
}

export function analyzeApp() {
  const src = read(SOURCE_REL);
  const bytes = Buffer.byteLength(src);
  const lineCount = src.split('\n').length - (src.endsWith('\n') ? 1 : 0);
  const { lineOf } = makeLineIndex(src);
  const { tokens, finalDepth } = tokenize(src);
  if (finalDepth.bd !== 0 || finalDepth.pd !== 0 || finalDepth.brd !== 0) {
    throw new Error(`tokenizer ended unbalanced: ${JSON.stringify(finalDepth)}`);
  }
  const { pair: bracePair, unmatched: unmatchedBraces } = buildPairs(tokens, '{', '}');
  const { pair: parenPair, unmatched: unmatchedParens } = buildPairs(tokens, '(', ')');
  const { pair: bracketPair, unmatched: unmatchedBrackets } = buildPairs(tokens, '[', ']');
  if (unmatchedBraces || unmatchedParens || unmatchedBrackets) throw new Error('unmatched brackets in app.js tokenizer');

  const topDecls = collectDeclarations({ src, tokens, lineOf, bracePair, level: 0, rangeStart: 0, rangeEnd: src.length });
  const exportRecords = extractExports(tokens, lineOf);
  const exportNames = exportRecords.map((e) => e.name);
  const topNames = topDecls.map((d) => d.name);
  const missing = [];
  if (!topNames.includes('createApp')) missing.push('createApp');
  if (missing.length) throw new Error(`missing top-level declaration: ${missing.join(', ')}`);

  const createAppDecl = topDecls.find((d) => d.name === 'createApp');
  const startIdx = tokens.findIndex((t) => t.start === createAppDecl.start);
  let bodyOpen = null;
  for (let k = startIdx; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type === 'punct' && t.value === '{' && t.bd === 0 && t.pd === 0 && t.brd === 0) { bodyOpen = t; break; }
  }
  if (!bodyOpen) throw new Error('createApp body open not found');
  const bodyEnd = bracePair.get(bodyOpen.start);
  if (bodyEnd !== createAppDecl.end) throw new Error('createApp body end mismatch');
  const bodyCloseStart = bodyEnd - 1;
  const bodyStartLine = lineOf(bodyOpen.start);
  const appDecls = collectDeclarations({ src, tokens, lineOf, bracePair, level: 1, rangeStart: bodyOpen.start, rangeEnd: bodyCloseStart });

  // Destructured createApp options: properties at depth 1 of the signature object.
  let optOpen = null;
  for (let k = startIdx; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type === 'punct' && t.value === '(') {
      let p = k + 1;
      while (p < tokens.length && tokens[p].type === 'punct' && tokens[p].value === ' ') p += 1;
      if (tokens[p]?.type === 'punct' && tokens[p].value === '{') { optOpen = tokens[p]; break; }
      break;
    }
  }
  if (!optOpen) throw new Error('createApp options object not found');
  const optClose = bracePair.get(optOpen.start);
  const optionNames = [];
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.start <= optOpen.start || t.start >= optClose) continue;
    if (t.type !== 'identifier' || t.bd !== 1 || t.pd !== 1 || t.brd !== 0) continue;
    const p = tokens[k - 1];
    // A property name starts after `{` or `,` at the same destructuring level;
    // identifiers inside default-value expressions (e.g. `= null,`) do not.
    if (!(p && p.type === 'punct' && (p.value === ',' || p.value === '{'))) continue;
    const n = tokens[k + 1];
    if (n && n.type === 'punct' && (n.value === ',' || n.value === '=')) optionNames.push(t.value);
  }

  // Return contract: the last return at createApp top level is `return { ...keys }`.
  let returnIdx = -1;
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type === 'identifier' && t.value === 'return' && t.bd === 1 && t.pd === 0 && t.brd === 0 && t.start > bodyOpen.start && t.start < bodyCloseStart) returnIdx = k;
  }
  if (returnIdx < 0) throw new Error('createApp final return not found');
  const returnKeys = [];
  for (let k = returnIdx + 1; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.start >= bodyCloseStart) break;
    if (t.type === 'identifier' && t.bd === 2 && t.pd === 0 && t.brd === 0) {
      const n = tokens[k + 1];
      if (n && n.type === 'punct' && (n.value === ',' || n.value === '}')) returnKeys.push(t.value);
    }
  }
  const returnLine = lineOf(tokens[returnIdx].start);

  // Imports + source classification.
  const { records: importRecords, dynamicImports } = extractImports(tokens, lineOf);
  const appDirRel = 'apps/local-runtime/src';
  const classifySource = (spec) => {
    if (spec.startsWith('node:')) return 'nodeBuiltin';
    if (spec.startsWith('.')) {
      const rel = path.posix.normalize(path.posix.join(appDirRel, spec));
      if (rel.startsWith('packages/')) return 'packageSource';
      if (rel.startsWith('apps/local-runtime/src/')) return 'runtimeLocal';
      return 'repoOther';
    }
    if (spec.startsWith('@shall/')) return 'shallPackage';
    return 'externalPackage';
  };
  const sources = [...new Set(importRecords.map((r) => r.source).filter(Boolean))].sort();
  const sourcesByCategory = {};
  for (const spec of sources) {
    const cat = classifySource(spec);
    (sourcesByCategory[cat] ??= []).push(spec);
  }
  const importBindings = importRecords.reduce((a, r) => a + r.bindings.length, 0);
  const importSpan = {
    firstLine: Math.min(...importRecords.map((r) => r.line)),
    lastLine: Math.max(...importRecords.map((r) => r.endLine)),
  };

  // Route calls.
  const { routes: rawRoutes, dynamicRoutes, middlewares } = collectRouteCalls({ src, tokens, lineOf, parenPair });
  const routes = rawRoutes.map((r) => {
    const span = src.slice(r.start, r.end);
    return { ...r, domain: domainOfRoute(r.path), policyMentions: routeHasNamedReference(span) };
  }).sort((a, b) => a.line - b.line || a.method.localeCompare(b.method));
  const byMethod = {};
  const domainMap = new Map();
  const surface = { v7: 0, otherApi: 0, nonApi: 0 };
  for (const r of routes) {
    byMethod[r.method] = (byMethod[r.method] ?? 0) + 1;
    if (r.path.startsWith('/api/v1/v7/')) surface.v7 += 1;
    else if (r.path.startsWith('/api/')) surface.otherApi += 1;
    else surface.nonApi += 1;
    let d = domainMap.get(r.domain);
    if (!d) { d = { name: r.domain, total: 0, methods: {}, firstLine: r.line, lastLine: r.endLine, covered: new Set() }; domainMap.set(r.domain, d); }
    d.total += 1;
    d.methods[r.method] = (d.methods[r.method] ?? 0) + 1;
    d.firstLine = Math.min(d.firstLine, r.line);
    d.lastLine = Math.max(d.lastLine, r.endLine);
    for (let l = r.line; l <= r.endLine; l += 1) d.covered.add(l);
  }
  const domainRows = [...domainMap.values()].map((d) => ({
    name: d.name, total: d.total, methods: Object.fromEntries(Object.entries(d.methods).sort()),
    firstLine: d.firstLine, lastLine: d.lastLine, coveredLines: d.covered.size,
  })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const routeKeySet = new Set(routes.map((r) => `${r.method} ${r.path}`));
  const routeCoveredLines = new Set();
  for (const r of routes) for (let l = r.line; l <= r.endLine; l += 1) routeCoveredLines.add(l);
  const routeLengthBuckets = { '1': 0, '2-5': 0, '6-20': 0, '21-50': 0, '51-100': 0, '>100': 0 };
  for (const r of routes) {
    const n = r.lines;
    if (n === 1) routeLengthBuckets['1'] += 1;
    else if (n <= 5) routeLengthBuckets['2-5'] += 1;
    else if (n <= 20) routeLengthBuckets['6-20'] += 1;
    else if (n <= 50) routeLengthBuckets['21-50'] += 1;
    else if (n <= 100) routeLengthBuckets['51-100'] += 1;
    else routeLengthBuckets['>100'] += 1;
  }
  const longestRoutes = [...routes].sort((a, b) => b.lines - a.lines).slice(0, 15).map((r) => ({ method: r.method, path: r.path, line: r.line, endLine: r.endLine, lines: r.lines }));
  const routeSpansWith = Object.fromEntries(POLICY_TOKENS.map((name) => [name, routes.filter((r) => r.policyMentions[name]).length]));
  const routesWithAnyPolicyMention = routes.filter((r) => Object.keys(r.policyMentions).length > 0).length;
  const routeTableDigest = sha256([...routeKeySet].sort().join('\n'));
  const routeTableOrderDigest = sha256(rawRoutes.map((r) => `${r.method} ${r.path}`).join('\n'));
  const registrarCalls = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'identifier' || !t.value.startsWith('register')) continue;
    const n = tokens[i + 1];
    if (!n || n.type !== 'punct' || n.value !== '(') continue;
    const a = tokens[i + 2];
    if (a && a.type === 'identifier' && a.value === 'app') registrarCalls.push({ name: t.value, line: lineOf(t.start) });
  }

  // Key anchors.
  const firstRouteLine = routes.length ? routes[0].line : null;
  const lastRouteEndLine = routes.length ? Math.max(...routes.map((r) => r.endLine)) : null;
  const firstMiddlewareLine = middlewares.length ? Math.min(...middlewares.map((m) => m.line)) : null;
  const findFirstIdentifierAfter = (name, startOffset) => {
    const t = tokens.find((x) => x.type === 'identifier' && x.value === name && x.start >= startOffset);
    return t ? lineOf(t.start) : null;
  };
  const findExact = (needle) => { const at = src.indexOf(needle, bodyOpen.end); return at < 0 ? null : lineOf(at); };
  const authGateDecl = appDecls.find((d) => d.name === 'authGateAuthorizeRequest');
  const anchors = [
    { id: 'module_imports', line: importSpan.firstLine, endLine: importSpan.lastLine },
    { id: 'createApp_declared', line: createAppDecl.startLine, endLine: createAppDecl.startLine },
    { id: 'createApp_body_open', line: bodyStartLine, endLine: bodyStartLine },
    { id: 'store_opened', line: findExact('const db = openStore(databasePath);'), endLine: findExact('const db = openStore(databasePath);') },
    { id: 'migrate_called', line: findExact('  migrate(db);'), endLine: findExact('  migrate(db);') },
    { id: 'hono_created', line: findExact('const app = new Hono();'), endLine: findExact('const app = new Hono();') },
    { id: 'authGate_defined', line: authGateDecl?.startLine ?? null, endLine: authGateDecl?.endLine ?? null },
    { id: 'first_app_use', line: firstMiddlewareLine, endLine: firstMiddlewareLine },
    { id: 'first_direct_route', line: firstRouteLine, endLine: firstRouteLine },
    { id: 'last_direct_route_end', line: lastRouteEndLine, endLine: lastRouteEndLine },
    { id: 'autoStartScheduler_guard', line: findExact('if (autoStartScheduler) {'), endLine: findExact('if (autoStartScheduler) {') },
    { id: 'scheduler_start', line: findExact('scheduler.start();'), endLine: findExact('scheduler.start();') },
    { id: 'release_route_registered', line: findExact('registerReleaseRoute(app,'), endLine: findExact('registerReleaseRoute(app,') },
    { id: 'final_return', line: returnLine, endLine: returnLine },
    { id: 'createApp_end', line: createAppDecl.endLine, endLine: createAppDecl.endLine },
  ].filter((a) => a.line !== null);

  const phases = [];
  const pushPhase = (id, from, to, basis) => { if (from !== null && to !== null && to >= from) phases.push({ id, fromLine: from, toLine: to, lines: to - from + 1, sharePct: pct(to - from + 1, lineCount), basis }); };
  pushPhase('module_imports', 1, importSpan.lastLine, 'static import block (136 import statements)');
  pushPhase('module_constants_and_helpers', importSpan.lastLine + 1, createAppDecl.startLine - 1, 'top-level constants and helper functions outside createApp');
  pushPhase('createApp_signature', createAppDecl.startLine, bodyStartLine - 1, 'destructured options signature');
  pushPhase('createApp_pre_route_wiring', bodyStartLine, firstRouteLine - 1, 'option/authority capture, DB + service construction, authz helpers + gate, host fence, registrars');
  pushPhase('createApp_route_block', firstRouteLine, lastRouteEndLine, 'direct app.METHOD registrations and interleaved handler closures/helpers');
  pushPhase('createApp_startup_and_return', lastRouteEndLine + 1, createAppDecl.endLine, 'asset route loops, SW route, scheduler/watchdog timers, release route, return contract');

  // Cross-domain shared identifiers: outer (createApp/import/option) names that
  // appear inside route spans of more than one domain. Approximation: tokens only,
  // local shadowing inside a handler is not subtracted here.
  const outerNames = new Set([
    ...topDecls.map((d) => d.name), ...appDecls.map((d) => d.name), ...optionNames,
    ...importRecords.flatMap((r) => r.bindings),
  ]);
  const domainCover = new Map();
  for (const r of routes) for (let l = r.line; l <= r.endLine; l += 1) {
    if (!domainCover.has(l)) domainCover.set(l, new Set());
    domainCover.get(l).add(r.domain);
  }
  const sharedMap = new Map();
  for (const t of tokens) {
    if (t.type !== 'identifier' || !outerNames.has(t.value)) continue;
    const ds = domainCover.get(lineOf(t.start));
    if (!ds) continue;
    if (!sharedMap.has(t.value)) sharedMap.set(t.value, new Set());
    for (const d of ds) sharedMap.get(t.value).add(d);
  }
  const crossDomainSharedIdentifiers = [...sharedMap.entries()].filter(([, set]) => set.size > 1)
    .map(([name, set]) => ({ name, domains: set.size }))
    .sort((a, b) => b.domains - a.domains || a.name.localeCompare(b.name))
    .slice(0, 25);

  // Policy gate internals.
  const gateRaw = authGateDecl ? src.slice(authGateDecl.start, authGateDecl.end) : '';
  const gatePathLiterals = [...new Set(gateRaw.match(/['"](\/api\/[^'"]+)['"]/g) ?? [])].map((s) => s.slice(1, -1));
  const gatePathPrefixes = new Set(gatePathLiterals.map((p) => p.split('/').slice(0, 4).join('/')));
  const tokenCounts = new Map();
  for (const t of tokens) if (t.type === 'identifier') tokenCounts.set(t.value, (tokenCounts.get(t.value) ?? 0) + 1);
  const policyTokens = Object.fromEntries(POLICY_TOKENS.map((name) => [name, {
    fileIdentifiers: tokenCounts.get(name) ?? 0,
    insideGate: gateRaw ? occurrenceCount(gateRaw, name) : 0,
    routeSpans: routeSpansWith[name] ?? 0,
  }]));
  const policySpread = {
    gate: authGateDecl ? {
      name: 'authGateAuthorizeRequest', startLine: authGateDecl.startLine, endLine: authGateDecl.endLine, lines: authGateDecl.lines,
      shareOfCreateAppPct: pct(authGateDecl.lines, createAppDecl.lines),
      authzRequire: occurrenceCount(gateRaw, 'authzRequire'),
      authGateDeny: occurrenceCount(gateRaw, 'authGateDeny'),
      authIsInstanceOwner: occurrenceCount(gateRaw, 'authIsInstanceOwner'),
      pathEqualsChecks: occurrenceCount(gateRaw, 'path ==='),
      pathStartsWithChecks: occurrenceCount(gateRaw, 'path.startsWith'),
      distinctApiPathLiterals: gatePathLiterals.length,
      distinctApiPathPrefixes: gatePathPrefixes.size,
      returnNull: occurrenceCount(gateRaw, 'return null'),
    } : null,
    policyTokens,
    routesWithAnyInlinePolicyMention: routesWithAnyPolicyMention,
    routesWithoutAnyInlinePolicyMention: routes.length - routesWithAnyPolicyMention,
    note: 'routeSpans counts routes whose registration call text mentions the identifier anywhere in the handler span. This is a lexical spread indicator, not proof that a gate runs or that the gate is bypassed.',
  };

  // Shared mutable closure state.
  const letDecls = appDecls.filter((d) => d.kind === 'let').map((d) => ({ name: d.name, line: d.startLine, identifiersInFile: tokenCounts.get(d.name) ?? 0 }));
  const serviceCtorMatches = [...src.matchAll(/\bnew\s+([A-Z][A-Za-z0-9_]*Service)\s*\(/g)].map((m) => m[1]);
  const factoryMatches = [...src.matchAll(/\b(createV7[A-Za-z0-9_]*)\s*\(/g)].map((m) => m[1]);
  const serviceWiring = {
    newServiceCtorCalls: serviceCtorMatches.length,
    newServiceCtorDistinct: new Set(serviceCtorMatches).size,
    v7FactoryCallSites: factoryMatches.length,
    v7FactoryDistinct: new Set(factoryMatches).size,
    createAppDirectDeclarations: appDecls.length,
    dbPrepareSites: occurrenceCount(src, 'db.prepare('),
    dbExecSites: occurrenceCount(src, 'db.exec('),
  };

  // Timers / startup.
  const setIntervalLines = tokens.filter((t) => t.type === 'identifier' && t.value === 'setInterval').map((t) => lineOf(t.start));
  const setTimeoutLines = tokens.filter((t) => t.type === 'identifier' && t.value === 'setTimeout').map((t) => lineOf(t.start));
  const dotStartLines = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type === 'identifier' && tokens[i].value === 'start' && tokens[i - 1]?.value === '.' && tokens[i + 1]?.value === '(') dotStartLines.push(lineOf(tokens[i].start));
  }
  const timers = {
    setIntervalLines, setTimeoutCount: setTimeoutLines.length, setTimeoutLines,
    dotStartLines,
    schedulerGuardLine: findExact('if (autoStartScheduler) {'),
    schedulerStartLine: findExact('scheduler.start();'),
    scheduleTickTimerLine: findExact('scheduleTickTimer = setInterval(runScheduleTick'),
    watchdogTimerLine: findExact('v7WatchdogTimer = setInterval(runV7WatchdogTick'),
    modelReleaseStartLine: findExact('if (modelRelease) modelRelease.start();'),
    unrefSites: occurrenceCount(src, '.unref?.()'),
  };

  const importBlock = {
    statements: importRecords.length,
    bindings: importBindings,
    distinctSources: sources.length,
    sideEffectImports: importRecords.filter((r) => r.sideEffect).length,
    categoryCounts: Object.fromEntries(Object.entries(sourcesByCategory).map(([k, v]) => [k, v.length])),
    sourcesByCategory,
    importSpan,
    dynamicImportCalls: dynamicImports.length,
    dynamicImportSites: dynamicImports,
    parseFailures: importRecords.filter((r) => !r.source).length,
  };

  const topUnion = new Set();
  for (const d of topDecls) for (let l = d.startLine; l <= d.endLine; l += 1) topUnion.add(l);
  const createAppUnion = new Set();
  for (const d of appDecls) for (let l = d.startLine; l <= d.endLine; l += 1) createAppUnion.add(l);

  return {
    src, bytes, lineCount, tokensCount: tokens.length, lineOf, topDecls, appDecls, exportRecords,
    structure: {
      bytes,
      lines: lineCount,
      finalTokenDepth: finalDepth,
      module: {
        imports: importBlock,
        exports: { count: exportRecords.length, names: exportRecords.map((e) => ({ name: e.name, line: e.line })) },
        topLevel: {
          count: topDecls.length,
          byKind: topDecls.reduce((a, d) => { a[d.kind] = (a[d.kind] ?? 0) + 1; return a; }, {}),
          lineCoverage: topUnion.size,
          declarations: topDecls.map((d) => ({ kind: d.kind, name: d.name, startLine: d.startLine, endLine: d.endLine, lines: d.lines })),
        },
      },
      createApp: {
        startLine: createAppDecl.startLine,
        bodyStartLine,
        endLine: createAppDecl.endLine,
        lines: createAppDecl.lines,
        bytes: createAppDecl.bytes,
        lineSharePct: pct(createAppDecl.lines, lineCount),
        byteSharePct: pct(createAppDecl.bytes, bytes),
        optionCount: optionNames.length,
        optionNames,
        returnKeyCount: returnKeys.length,
        returnKeys,
        directDeclarationCount: appDecls.length,
        directDeclarationByKind: appDecls.reduce((a, d) => { a[d.kind] = (a[d.kind] ?? 0) + 1; return a; }, {}),
        destructuredDeclarations: appDecls.filter((d) => d.destructured).length,
        directDeclarationCoveredLines: createAppUnion.size,
        preFirstRouteDeclarations: appDecls.filter((d) => d.startLine < firstRouteLine).length,
        postFirstRouteDeclarations: appDecls.filter((d) => d.startLine >= firstRouteLine).length,
        largestBlocks: [...appDecls].sort((a, b) => b.lines - a.lines).slice(0, 25).map((d) => ({ kind: d.kind, name: d.name, startLine: d.startLine, endLine: d.endLine, lines: d.lines })),
        functionDeclarations: appDecls.filter((d) => d.kind === 'function').map((d) => ({ name: d.name, line: d.startLine, lines: d.lines })),
      },
      phases,
      anchors,
      routes: {
        directStaticPathRegistrations: routes.length,
        byMethod,
        constantStringPaths: routes.filter((r) => r.pathKind === 'string' || r.pathKind === 'template').length,
        interpolatedTemplatePaths: routes.filter((r) => r.pathKind === 'templateExpression').length,
        variablePathRegistrations: dynamicRoutes.length,
        dynamicRoutes,
        middlewares,
        distinctMethodPathPairs: routeKeySet.size,
        duplicateMethodPaths: routes.length - routeKeySet.size,
        distinctDomains: domainRows.length,
        surface,
        domainRows,
        topDomains: domainRows.slice(0, 25),
        registrarCallSites: registrarCalls.length,
        registrarCalls,
        coveredLines: routeCoveredLines.size,
        coveredSharePct: pct(routeCoveredLines.size, lineCount),
        routeLengthBuckets,
        longestRoutes,
        policyRouteMentions: routeSpansWith,
        routesWithAnyPolicyMention,
        routesWithoutAnyPolicyMention: routes.length - routesWithAnyPolicyMention,
        routeTableDigest,
        routeTableOrderDigest,
        crossDomainSharedIdentifiers,
        routes: routes.map((r) => ({ method: r.method, path: r.path, pathKind: r.pathKind, line: r.line, endLine: r.endLine, domain: r.domain })),
      },
      policySpread,
      sharedState: { letCount: letDecls.length, lets: letDecls },
      serviceWiring,
      timers,
    },
  };
}

// ---------------------------------------------------------------------------
// Test-coupling scan (apps/local-runtime/test *.test.js)
// ---------------------------------------------------------------------------
function analyzeTests() {
  const dir = path.join(ROOT, 'apps/local-runtime/test');
  const names = fs.readdirSync(dir).filter((n) => n.endsWith('.test.js')).sort();
  let importsApp = 0;
  let referencesCreateApp = 0;
  let createAppCalls = 0;
  let directReadFileSyncAppJs = 0;
  let readFileSyncAppJsWithin120 = 0;
  let importsAndCreateApp = 0;
  let importsOnly = 0;
  let sourceReadOnly = 0;
  let untouched = 0;
  let totalLines = 0;
  for (const f of names) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    totalLines += s.split('\n').length;
    const imp = /from\s+['"][^'"]*\/src\/app\.js['"]/.test(s);
    const cref = /createApp\s*\(/.test(s);
    const calls = (s.match(/createApp\s*\(/g) ?? []).length;
    const directRead = /readFileSync\([^)]*app\.js/.test(s);
    const nearRead = /readFileSync\s*\([\s\S]{0,120}?app\.js/.test(s);
    if (imp) importsApp += 1;
    if (cref) { referencesCreateApp += 1; createAppCalls += calls; }
    if (directRead) directReadFileSyncAppJs += 1;
    if (nearRead) readFileSyncAppJsWithin120 += 1;
    if (imp && cref) importsAndCreateApp += 1;
    else if (imp) importsOnly += 1;
    if (nearRead && !imp && !cref) sourceReadOnly += 1;
    if (!imp && !cref && !nearRead) untouched += 1;
  }
  return {
    totalTestFiles: names.length,
    totalTestLines: totalLines,
    importAppJsFiles: importsApp,
    referenceCreateAppFiles: referencesCreateApp,
    createAppCallSites: createAppCalls,
    importAppJsAndCreateAppFiles: importsAndCreateApp,
    importAppJsOnlyFiles: importsOnly,
    directReadFileSyncAppJsFiles: directReadFileSyncAppJs,
    readFileSyncAppJsWithin120CharsFiles: readFileSyncAppJsWithin120,
    readAppSourceWithoutImportOrCreateAppFiles: sourceReadOnly,
    untouchedFiles: untouched,
    shareReferencingCreateAppPct: pct(referencesCreateApp, names.length),
    shareImportingAppJsPct: pct(importsApp, names.length),
    note: 'A file counts as source-text coupled when it contains readFileSync(...app.js...) directly (direct metric) or within 120 characters (broad metric). Tests run via node --test test/*.test.js (package.json); node --test isolates test files in separate child processes by default, so this measures assembly/source coupling, not a shared in-process singleton.',
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function buildFindings(ev) {
  const s = ev.structure;
  const w30 = ev.git.windows.days30;
  const routes = s.routes;
  return [
    `app.js is ${s.lines.toLocaleString('en-US')} lines / ${s.bytes.toLocaleString('en-US')} bytes at ${ev.anchor.headSha.slice(0, 8)}; createApp is ${s.createApp.lines.toLocaleString('en-US')} lines = ${s.createApp.lineSharePct}% of the file.`,
    `createApp declares ${s.createApp.optionCount} destructured options, returns ${s.createApp.returnKeyCount} keys, and contains ${s.createApp.directDeclarationCount} direct-scope declarations (${JSON.stringify(s.createApp.directDeclarationByKind)}) with ${s.sharedState.letCount} mutable let bindings.`,
    `app.js holds ${routes.directStaticPathRegistrations} direct static-path route registrations in ${routes.distinctDomains} domain namespaces (${JSON.stringify(routes.byMethod)}), plus ${routes.variablePathRegistrations} loop-variable asset routes and ${routes.registrarCallSites} registrar calls into other modules; direct route-registration spans cover ${routes.coveredLines.toLocaleString('en-US')} lines (${routes.coveredSharePct}% of the file).`,
    `Policy is layered and spread: authGateAuthorizeRequest is ${s.policySpread.gate?.lines} lines (${s.policySpread.gate?.shareOfCreateAppPct}% of createApp) with ${s.policySpread.gate?.authzRequire} authzRequire and ${s.policySpread.gate?.authGateDeny} authGateDeny references and ${s.policySpread.gate?.distinctApiPathLiterals} distinct API path literals; ${routes.routesWithAnyPolicyMention} route spans mention at least one of ${POLICY_TOKENS.length} policy helper identifiers.`,
    `Static import graph: ${ev.importGraph.nodes} nodes, ${ev.importGraph.internalEdges} internal edges, ${ev.importGraph.cycleCount} module cycle(s), ${ev.importGraph.packageLevelCycleCount} package-level cycle(s); app.js has out-degree ${ev.importGraph.app.outDegreeInternal} and is imported only by ${ev.importGraph.app.importedBy.join(', ') || '(none)'} in scope.`,
    `Churn: ${w30.appCommits} app.js commits in the 30-day window ending at HEAD (${w30.repoCommits} repo commits); ${w30.addedLines} added / ${w30.deletedLines} deleted lines, ${w30.distinctAuthors} author identities, top identity ${w30.topAuthor} = ${w30.topAuthorSharePct}% of commits; ${w30.activeDays} active days, peak ${w30.peakDay?.commits}/day on ${w30.peakDay?.date}.`,
    `Merge-conflict evidence: ${ev.git.conflictEvidence.mergeCommitsTouchingApp} merge commits touch app.js; ${ev.git.conflictEvidence.mergesWithConflictMarkers} have remerge-diff conflict markers. ${ev.git.conflictEvidence.note}`,
    `Tests: ${ev.tests.totalTestFiles} local-runtime *.test.js files; ${ev.tests.referenceCreateAppFiles} (${ev.tests.shareReferencingCreateAppPct}%) reference createApp (${ev.tests.createAppCallSites} call sites), ${ev.tests.importAppJsFiles} import app.js, ${ev.tests.directReadFileSyncAppJsFiles} read app.js through readFileSync.`,
    `Concurrency snapshot at HEAD: ${ev.git.concurrency.worktreesAtHeadCount} worktrees and ${ev.git.concurrency.branchesAtHead.length} local branch refs point at the same commit (${ev.git.concurrency.branchesAtHead.join(', ')}).`,
  ];
}

// ---------------------------------------------------------------------------
// Extraction-aware effective route contract (--expand-route-module)
// ---------------------------------------------------------------------------
//
// The default audit counts only app.js-local `app.<method>('literal')` calls.
// After a mechanical extraction those calls live in a registrar module and
// the local count drops by design. With --expand-route-module the module's
// routes are parsed and re-inserted at the registrar's app.js call line, so
// --compare can still enforce the original route set, method counts, domain
// totals and order-sensitive digest across app.js + the moved modules. The
// flag is repeatable: modules are merged in their app.js call-line order. A
// single flag keeps the original singular `extractedRouteExpansion` field;
// `extractedRouteExpansions` always lists every expanded module.
function loadRouteModuleExpansion(evidence, moduleRel) {
  const moduleAbs = path.isAbsolute(moduleRel) ? moduleRel : path.join(ROOT, moduleRel);
  const moduleSrc = fs.readFileSync(moduleAbs, 'utf8');
  const moduleLineOf = makeLineIndex(moduleSrc).lineOf;
  const { tokens: moduleTokens, finalDepth: moduleDepth } = tokenize(moduleSrc);
  if (moduleDepth.bd !== 0 || moduleDepth.pd !== 0 || moduleDepth.brd !== 0) {
    throw new Error(`tokenizer ended unbalanced for route module: ${moduleRel}`);
  }
  const { pair: moduleParenPair, unmatched: moduleParenUnmatched } = buildPairs(moduleTokens, '(', ')');
  if (moduleParenUnmatched) throw new Error(`unmatched parens in route module: ${moduleRel}`);
  const { routes: moduleRoutes } = collectRouteCalls({
    src: moduleSrc, tokens: moduleTokens, lineOf: moduleLineOf, parenPair: moduleParenPair,
  });
  if (moduleRoutes.length === 0) throw new Error(`no route registrations found in ${moduleRel}`);
  if (moduleRoutes.some((route) => route.path === null)) throw new Error(`non-literal route path in ${moduleRel}`);
  const registrarName = /export\s+function\s+(register\w+)\s*\(/.exec(moduleSrc)?.[1];
  if (!registrarName) throw new Error(`no exported register* function in ${moduleRel}`);
  const registrarCall = evidence.structure.routes.registrarCalls.find((call) => call.name === registrarName);
  if (!registrarCall) throw new Error(`${registrarName} is not called from app.js`);
  return { module: moduleRel, registrar: registrarName, registrarCall, moduleRoutes };
}

function expandRouteModulesContract(evidence, moduleRels) {
  const seenModules = new Set();
  for (const moduleRel of moduleRels) {
    if (seenModules.has(moduleRel)) throw new Error(`duplicate --expand-route-module argument: ${moduleRel}`);
    seenModules.add(moduleRel);
  }
  const expansions = moduleRels.map((moduleRel) => loadRouteModuleExpansion(evidence, moduleRel));
  // Re-insert each module's literal route calls before the first app.js route
  // whose line is greater than that registrar's call line. This matches the
  // original single-module insertion rule and keeps several extracted modules
  // in the same app.js call-line order without depending on flag order.
  const ordered = expansions
    .map((expansion) => ({ ...expansion }))
    .sort((a, b) => a.registrarCall.line - b.registrarCall.line);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i].registrarCall.line === ordered[i - 1].registrarCall.line) {
      throw new Error(`multiple expanded registrars share app.js call line ${ordered[i].registrarCall.line}; order is ambiguous`);
    }
  }
  const appSrc = read(SOURCE_REL);
  const appLineOf = makeLineIndex(appSrc).lineOf;
  const { tokens: appTokens } = tokenize(appSrc);
  const { pair: appParenPair, unmatched: appParenUnmatched } = buildPairs(appTokens, '(', ')');
  if (appParenUnmatched) throw new Error('unmatched parens in app.js tokenizer');
  const { routes: appRoutes } = collectRouteCalls({
    src: appSrc, tokens: appTokens, lineOf: appLineOf, parenPair: appParenPair,
  });

  const effective = [];
  let moduleIndex = 0;
  for (const route of appRoutes) {
    while (moduleIndex < ordered.length && ordered[moduleIndex].registrarCall.line < route.line) {
      effective.push(...ordered[moduleIndex].moduleRoutes);
      moduleIndex += 1;
    }
    effective.push(route);
  }
  while (moduleIndex < ordered.length) {
    effective.push(...ordered[moduleIndex].moduleRoutes);
    moduleIndex += 1;
  }

  const keys = effective.map((route) => `${route.method} ${route.path}`);
  const distinctKeys = new Set(keys);
  const byMethod = {};
  for (const route of effective) byMethod[route.method] = (byMethod[route.method] ?? 0) + 1;
  const domainTotals = new Map();
  for (const route of effective) {
    const domain = domainOfRoute(route.path);
    domainTotals.set(domain, (domainTotals.get(domain) ?? 0) + 1);
  }
  const routeDomains = [...domainTotals].map(([name, total]) => ({ name, total }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const previous = evidence.contractSnapshot;
  const details = expansions.map((expansion) => {
    const firstAfter = appRoutes.findIndex((route) => route.line > expansion.registrarCall.line);
    const insertAt = firstAfter < 0 ? appRoutes.length : firstAfter;
    return {
      option: '--expand-route-module',
      module: expansion.module,
      registrar: expansion.registrar,
      registrarCallLine: expansion.registrarCall.line,
      appDirectRouteCount: appRoutes.length,
      moduleRouteCount: expansion.moduleRoutes.length,
      effectiveRouteCount: effective.length,
      nextDirectRouteLine: appRoutes[insertAt]?.line ?? null,
      appDirectContract: {
        routeTableDigest: previous.routeTableDigest,
        routeTableOrderDigest: previous.routeTableOrderDigest,
        routeMethodPathCount: previous.routeMethodPathCount,
        routeByMethod: previous.routeByMethod,
        routeDomains: previous.routeDomains,
      },
    };
  });
  return {
    details,
    contract: {
      routeTableDigest: sha256([...distinctKeys].sort().join('\n')),
      routeTableOrderDigest: sha256(keys.join('\n')),
      routeMethodPathCount: distinctKeys.size,
      routeByMethod: byMethod,
      routeDomains,
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write('Usage: node scripts/local/appjs-architecture-audit.mjs [--out <json-path>] [--compare <baseline-evidence.json>] [--expand-route-module <module-path>]... (--expand-route-module is repeatable)\n');
    return;
  }
  let outRel = OUTPUT_REL;
  const outIdx = args.indexOf('--out');
  if (outIdx >= 0 && args[outIdx + 1]) outRel = args[outIdx + 1];
  const compareIdx = args.indexOf('--compare');
  const comparePath = compareIdx >= 0 ? args[compareIdx + 1] : null;
  if (compareIdx >= 0 && !comparePath) throw new Error('--compare requires a baseline evidence JSON path');
  const expandModules = [];
  for (let argIndex = 0; argIndex < args.length; argIndex += 1) {
    if (args[argIndex] !== '--expand-route-module') continue;
    const expandModule = args[argIndex + 1];
    if (!expandModule || expandModule.startsWith('--')) throw new Error('--expand-route-module requires a route-module path');
    expandModules.push(expandModule);
    argIndex += 1;
  }

  const gitInfo = analyzeGit();
  const app = analyzeApp();
  const importGraph = buildImportGraph();
  const tests = analyzeTests();
  const structure = app.structure;
  const src = app.src;
  const runtimePkg = JSON.parse(read('apps/local-runtime/package.json'));

  const evidence = {
    schema: SCHEMA,
    task: TASK,
    generatedAt: new Date().toISOString(),
    anchor: gitInfo.anchor,
    source: {
      path: SOURCE_REL,
      bytes: structure.bytes,
      lines: structure.lines,
      sha256: sha256(src),
      readOnly: true,
    },
    method: {
      script: 'scripts/local/appjs-architecture-audit.mjs',
      runtimeDependencies: 'none (Node.js built-ins only; local git subprocess only)',
      network: 'none',
      tokenizer: 'dependency-free lexical JS tokenizer with template-literal context stack; bracket-depth model; not a parser',
      timeWindowRule: 'each window ends at HEAD committer time (--until) and starts N*24h earlier (--since); committer dates from git log',
      churnRule: 'added/deleted lines come from git log --numstat; merge commits have no numstat and are counted separately, not in line churn',
      conflictRule: gitInfo.conflictEvidence.definition,
    },
    git: gitInfo,
    importGraph,
    tests,
    testRunner: { packageScript: runtimePkg.scripts?.test ?? null, note: 'node --test default: one child process per test file' },
    structure,
    contractSnapshot: {
      baselineHeadSha: gitInfo.anchor.headSha,
      appJsSha256: sha256(src),
      moduleExportNames: structure.module.exports.names.map((e) => e.name),
      createAppOptionCount: structure.createApp.optionCount,
      createAppOptionNames: structure.createApp.optionNames,
      createAppReturnKeyCount: structure.createApp.returnKeyCount,
      createAppReturnKeys: structure.createApp.returnKeys,
      routeTableDigest: structure.routes.routeTableDigest,
      routeTableOrderDigest: structure.routes.routeTableOrderDigest,
      routeMethodPathCount: structure.routes.distinctMethodPathPairs,
      routeByMethod: structure.routes.byMethod,
      routeDomains: structure.routes.domainRows.map((d) => ({ name: d.name, total: d.total })),
    },
  };
  // Optional extraction-aware contract: app.js local route counters fall when
  // routes move to a registrar module, so expand the called module's routes
  // back in at the registrar's app.js call line before comparing. Default
  // (no flag) output is unchanged: every number is app.js-local.
  if (expandModules.length > 0) {
    const expansion = expandRouteModulesContract(evidence, expandModules);
    evidence.contractSnapshot = { ...evidence.contractSnapshot, ...expansion.contract };
    evidence.extractedRouteExpansions = expansion.details;
    // Backward-compatible singular field for the original single-module usage.
    if (expansion.details.length === 1) evidence.extractedRouteExpansion = expansion.details[0];
  }
  evidence.findings = buildFindings(evidence);

  let contractCheck = null;
  if (comparePath) {
    const baselineAbs = path.isAbsolute(comparePath) ? comparePath : path.join(ROOT, comparePath);
    const baseline = JSON.parse(fs.readFileSync(baselineAbs, 'utf8'));
    const fields = ['moduleExportNames', 'createAppOptionCount', 'createAppOptionNames', 'createAppReturnKeyCount', 'createAppReturnKeys', 'routeTableDigest', 'routeTableOrderDigest', 'routeMethodPathCount', 'routeByMethod', 'routeDomains'];
    const mismatches = [];
    for (const field of fields) {
      const a = JSON.stringify(baseline.contractSnapshot?.[field]);
      const b = JSON.stringify(evidence.contractSnapshot?.[field]);
      if (a !== b) mismatches.push(field);
    }
    contractCheck = {
      baseline: comparePath,
      comparedFields: fields,
      passed: mismatches.length === 0,
      mismatches,
      note: 'Contract snapshot fields exclude appJsHash/head SHA so an extraction that only moves code may pass. routeTableOrderDigest also guards Hono registration order.',
    };
    evidence.contractCheck = contractCheck;
  }

  writeJson(outRel, evidence);

  const lines = [
    `APPJS-ARCHITECTURE-AUDIT @ ${gitInfo.anchor.headSha.slice(0, 8)} — wrote ${outRel}`,
    `app.js: ${structure.lines} lines / ${structure.bytes} bytes / sha256 ${sha256(src).slice(0, 16)}…`,
    `createApp: ${structure.createApp.lines} lines (${structure.createApp.lineSharePct}%), ${structure.createApp.optionCount} options, ${structure.createApp.directDeclarationCount} direct declarations, ${structure.createApp.returnKeyCount} return keys`,
    `routes: ${structure.routes.directStaticPathRegistrations} static-path + ${structure.routes.variablePathRegistrations} variable-path calls, ${structure.routes.distinctDomains} domains, ${structure.routes.registrarCallSites} registrar calls, coverage ${structure.routes.coveredLines} lines`,
    `imports: ${structure.module.imports.statements} statements / ${structure.module.imports.bindings} bindings / ${structure.module.imports.distinctSources} sources; graph nodes ${importGraph.nodes}, cycles ${importGraph.cycleCount}, package cycles ${importGraph.packageLevelCycleCount}`,
    `git30d: ${gitInfo.windows.days30.appCommits} commits by ${gitInfo.windows.days30.distinctAuthors} author identities (top ${gitInfo.windows.days30.topAuthorSharePct}%), +${gitInfo.windows.days30.addedLines}/-${gitInfo.windows.days30.deletedLines} lines; merge conflict markers ${gitInfo.conflictEvidence.mergesWithConflictMarkers}`,
    `tests: ${tests.totalTestFiles} files, ${tests.referenceCreateAppFiles} reference createApp, ${tests.importAppJsFiles} import app.js, ${tests.directReadFileSyncAppJsFiles} read app.js source`,
  ];
  if (contractCheck) lines.push(`contract check vs ${contractCheck.baseline}: ${contractCheck.passed ? 'PASS' : `FAIL (${contractCheck.mismatches.join(', ')})`}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  if (contractCheck && !contractCheck.passed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
