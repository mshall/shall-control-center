#!/usr/bin/env node
// Change-aware CI classification. Conservative: any non-documentation path
// (source, tests, help content, scripts, workflows, manifests, data) runs the
// full test job. Only plain Markdown documentation outside docs/help/ may skip
// the heavy suite; secret scanning always runs in its own job.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DOC_PATHS = [
  /^README\.md$/,
  /^LICENSE(?:\.md)?$/,
  /^NOTICE(?:\.md)?$/,
  /^CHANGELOG\.md$/,
  /^docs\/(?!help\/).+\.md$/,
];

export function isDocsOnlyPath(file) {
  return typeof file === 'string' && DOC_PATHS.some((re) => re.test(file));
}

export function classifyChangedPaths(paths, { forceFull = false, reason = '' } = {}) {
  const files = [...new Set((Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p.length > 0))];
  if (forceFull) {
    return { code: true, docs_only: false, changed_count: files.length, reason: reason || 'forced-full-run' };
  }
  if (files.length === 0) {
    // An empty diff is ambiguous (new branch, missing base, shallow clone).
    return { code: true, docs_only: false, changed_count: 0, reason: 'no-change-list-fail-safe' };
  }
  const docsOnly = files.every(isDocsOnlyPath);
  return {
    code: !docsOnly,
    docs_only: docsOnly,
    changed_count: files.length,
    reason: docsOnly ? 'docs-only-markdown' : 'runtime-or-governance-relevant-change',
  };
}

function gitPaths(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    .split('\n').map((line) => line.trim()).filter(Boolean);
}

export function changedPathsFromEnv(env = process.env) {
  const event = env.EVENT_NAME || '';
  const forceFull = /^(1|true)$/i.test(env.FORCE_FULL || '');
  if (forceFull) return { paths: [], forceFull: true, reason: 'manual-full' };
  if (event === 'pull_request') {
    const base = env.BASE_SHA || '';
    const head = env.HEAD_SHA || 'HEAD';
    if (!base) return { paths: [], forceFull: true, reason: 'missing-pr-base' };
    return { paths: gitPaths(['diff', '--name-only', `${base}...${head}`]), forceFull: false };
  }
  if (event === 'push') {
    const before = env.BEFORE_SHA || '';
    const head = env.HEAD_SHA || 'HEAD';
    if (!before || /^0+$/.test(before)) return { paths: [], forceFull: true, reason: 'new-branch-or-missing-before' };
    return { paths: gitPaths(['diff', '--name-only', `${before}...${head}`]), forceFull: false };
  }
  return { paths: [], forceFull: true, reason: 'non-pr-or-push-full' };
}

function writeOutput(key, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const diff = changedPathsFromEnv(process.env);
    const result = classifyChangedPaths(diff.paths, { forceFull: diff.forceFull, reason: diff.reason });
    for (const [key, value] of Object.entries(result)) writeOutput(key, value);
    console.log(JSON.stringify(result));
  } catch (error) {
    // Fail safe: run tests when classification cannot be proven.
    const result = { code: true, docs_only: false, changed_count: 0, reason: `classification-error:${error.code || error.name || 'error'}` };
    for (const [key, value] of Object.entries(result)) writeOutput(key, value);
    console.log(JSON.stringify(result));
  }
}
