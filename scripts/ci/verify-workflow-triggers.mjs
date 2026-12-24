#!/usr/bin/env node
// Offline, read-only workflow-trigger validator for LOCAL-FIRST-WORKFLOWS.
//
// This script is pure local: it reads workflow YAML as text from
// .github/workflows/ and never touches the network, GitHub API/CLI, git
// remotes, credentials, runners or the host system configuration.
//
// Dormant local-first contract (owner steer 2026-12-24):
//   - every workflow under .github/workflows is manual workflow_dispatch only;
//   - no push, pull_request, pull_request_target, schedule, repository_dispatch,
//     release, workflow_run, create, issues, workflow_call or other event key;
//   - no cron line anywhere in YAML content;
//   - no job-level reusable-workflow caller (local or external);
//   - release.yml has no tag/publish command or publishing action and keeps the
//     explicit frozen-release approval inputs and fail-closed guard.
//
// Comments and run-script text are not trigger declarations: the parser only
// reads the top-level `on:` mapping/sequence (or its inline value). Cron and
// release command checks ignore YAML comments and non-script block scalars.
//
// Usage:
//   node scripts/ci/verify-workflow-triggers.mjs [--root <dir>] [--json]
//
// Exit codes: 0 = contract holds, 1 = violation(s), 2 = bad CLI usage.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_WORKFLOWS = ['ci.yml', 'ci-hygiene.yml', 'security.yml', 'release.yml'];
export const DORMANT_EVENT = 'workflow_dispatch';
export const FROZEN_RELEASE_APPROVAL = 'APPROVED-FROZEN-RELEASE-QUALIFICATION';

// Names called out by the steer. Any trigger key other than workflow_dispatch
// is rejected, so the validator also catches spellings not listed here.
export const FORBIDDEN_TRIGGERS = [
  'push',
  'pull_request',
  'pull_request_target',
  'schedule',
  'repository_dispatch',
  'release',
  'workflow_run',
  'create',
  'issues',
  'workflow_call',
];

// Tag/publish commands in release.yml are forbidden in local-first dormant
// mode. Patterns are command-oriented so prose and comments do not match.
const RELEASE_TAG_OR_PUBLISH_PATTERNS = [
  { label: 'git tag', re: /\bgit\s+tag\b/ },
  { label: 'git push --tags', re: /\bgit\s+push\b[^\n]*(?:--tags\b|--follow-tags\b|--tag\b)/ },
  { label: 'package publish', re: /\b(?:npm|pnpm|yarn|bun)\s+publish\b/ },
  { label: 'gh release create', re: /\bgh\s+release\s+create\b/ },
  { label: 'container push', re: /\b(?:docker|podman)\s+push\b/ },
  { label: 'twine upload', re: /\btwine\s+upload\b/ },
  { label: 'cargo publish', re: /\bcargo\s+publish\b/ },
  { label: 'gem push', re: /\bgem\s+push\b/ },
  {
    label: 'release action',
    re: /\b(?:softprops\/action-gh-release|ncipollo\/release-action|goreleaser\/goreleaser-action|JS-DevTools\/npm-publish|actions\/create-release|actions\/upload-release-asset)\b/,
  },
];

const BLOCK_SCALAR_START = /^(?:-\s+)?(?:[^:#]+:\s*)?[|>](?:[+-]?\d+|\d+[+-]?|[+-])?\s*$/;

/** Remove a YAML comment from one physical line, respecting quoted scalars. */
export function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") {
        if (line[i + 1] === "'") i += 1;
        else quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/**
 * Line-scan a workflow while marking block-scalar content. A block scalar's
 * body is never parsed as YAML structure (so a script that prints "push:" or
 * "cron:" is not mistaken for a trigger), but script content is still
 * available for the release tag/publish command check.
 */
export function scanWorkflowLines(text) {
  const physical = String(text ?? '').split(/\r?\n/);
  const scanned = [];
  let block = null;

  for (let i = 0; i < physical.length; i += 1) {
    const raw = physical[i];
    const trimmed = raw.trim();
    const indent = raw.length - raw.trimStart().length;

    if (block) {
      if (trimmed === '' || indent > block.indent) {
        scanned.push({
          lineNo: i + 1,
          raw,
          indent,
          content: raw,
          inBlockScalar: true,
          blockOwner: block.owner,
          blockScript: block.script,
        });
        continue;
      }
      block = null;
    }

    const content = stripYamlComment(raw);
    const clean = content.trim();
    scanned.push({
      lineNo: i + 1,
      raw,
      indent,
      content,
      inBlockScalar: false,
      blockOwner: null,
      blockScript: false,
    });

    if (clean && BLOCK_SCALAR_START.test(clean)) {
      const owner = /^(?:-\s+)?([A-Za-z0-9_-]+)\s*:/.exec(clean)?.[1] ?? '';
      block = { indent, owner, script: /^(?:run|script|bash|shell)$/i.test(owner) };
    }
  }
  return scanned;
}

function unquote(value) {
  const t = String(value).trim();
  if (t.length >= 2 && ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"')))) {
    return t.slice(1, -1);
  }
  return t;
}

function splitTopLevel(value) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') depth += 1;
    if (ch === '}' || ch === ']' || ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current);
  return parts;
}

function topLevelColon(value) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '{' || ch === '[' || ch === '(') depth += 1;
    else if (ch === '}' || ch === ']' || ch === ')') depth -= 1;
    else if (ch === ':' && depth === 0) return i;
  }
  return -1;
}

function keysFromInline(value) {
  const v = value.trim();
  if (!v) return [];
  if (v.startsWith('[') && v.endsWith(']')) {
    return splitTopLevel(v.slice(1, -1)).map(unquote).filter(Boolean);
  }
  if (v.startsWith('{') && v.endsWith('}')) {
    return splitTopLevel(v.slice(1, -1))
      .map((item) => {
        const colon = topLevelColon(item);
        return unquote(colon >= 0 ? item.slice(0, colon) : item);
      })
      .filter(Boolean);
  }
  return [unquote(v)];
}

/**
 * Return the trigger keys declared by the workflow's top-level `on:` key.
 * Handles mapping form (including quoted keys and nested input config),
 * sequence form, and inline scalar/list/map forms. Only real YAML structure is
 * inspected: comments and block-scalar bodies are ignored.
 */
export function extractWorkflowTriggers(text) {
  const lines = scanWorkflowLines(text);
  let onIndex = -1;
  let inline = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.inBlockScalar || line.indent !== 0) continue;
    const match = /^(?:"on"|'on'|on)\s*:(.*)$/.exec(line.content.trim());
    if (match) {
      onIndex = i;
      inline = match[1].trim();
      break;
    }
  }

  if (onIndex === -1) return { declared: false, triggers: [], inline: false };
  if (inline && !inline.startsWith('#')) {
    return { declared: true, triggers: keysFromInline(inline), inline: true };
  }

  const block = [];
  for (let i = onIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.inBlockScalar) continue;
    if (line.content.trim() === '') continue;
    if (line.indent === 0) break;
    block.push(line);
  }
  if (block.length === 0) return { declared: true, triggers: [], inline: false };

  const childIndent = Math.min(...block.map((line) => line.indent));
  const triggers = [];
  for (const line of block) {
    if (line.indent !== childIndent) continue;
    const trimmed = line.content.trim();
    if (/^-(?:\s|$)/.test(trimmed)) {
      const item = trimmed.slice(1).trim();
      triggers.push(unquote(item.split(':')[0]));
    } else {
      const colon = topLevelColon(trimmed);
      if (colon > 0) triggers.push(unquote(trimmed.slice(0, colon)));
    }
  }
  return { declared: true, triggers: triggers.filter(Boolean), inline: false };
}

/** Job-level `uses:` entries are reusable-workflow callers (not step actions). */
export function findReusableWorkflowCallers(lines = []) {
  const callers = [];
  let inJobs = false;
  for (const line of lines) {
    if (line.inBlockScalar) continue;
    const trimmed = line.content.trim();
    if (line.indent === 0) {
      if (trimmed === '') continue; // blank lines and stripped comments never end jobs:
      inJobs = /^jobs\s*:\s*$/.test(trimmed);
      continue;
    }
    if (!inJobs) continue;
    if (/^uses\s*:/.test(trimmed)) {
      const value = trimmed.replace(/^uses\s*:\s*/, '').trim();
      // Step-level action pins use a list dash (`- uses: ...`) and are allowed.
      if (value.includes('/') && /\.ya?ml(?:@|$)/.test(value)) {
        callers.push({ lineNo: line.lineNo, value });
      }
    }
  }
  return callers;
}

function validateReleaseWorkflow(lines, add) {
  for (const line of lines) {
    let text;
    if (line.inBlockScalar) {
      if (!line.blockScript) continue; // prose/other block scalars are never commands
      text = stripYamlComment(line.raw);
      if (text.trim() === '') continue;
    } else {
      text = line.content;
      if (text.trim() === '') continue;
    }
    for (const pattern of RELEASE_TAG_OR_PUBLISH_PATTERNS) {
      if (pattern.re.test(text)) {
        add(
          'release-tag-or-publish',
          `release.yml contains a forbidden tag/publish command (${pattern.label})`,
          line.lineNo,
        );
      }
    }
  }

  const yamlOnly = lines
    .filter((line) => !line.inBlockScalar)
    .map((line) => line.content)
    .join('\n');
  const yamlLines = yamlOnly.split('\n');

  if (!/^\s+approval\s*:/m.test(yamlOnly)) {
    add('release-approval-guard', 'release.yml must declare a workflow_dispatch input named approval');
  }
  if (!/^\s+approved_sha\s*:/m.test(yamlOnly)) {
    add('release-approval-guard', 'release.yml must declare a workflow_dispatch input named approved_sha');
  }
  const exactApprovalIf = new RegExp(
    `^\\s*if:\\s*\\$\\{\\{\\s*inputs\\.approval\\s*==\\s*'${FROZEN_RELEASE_APPROVAL}'\\s*\\}\\}\\s*$`,
  );
  const hasExactTokenIf = yamlLines.some((line) => exactApprovalIf.test(line));
  if (!hasExactTokenIf) {
    add(
      'release-approval-guard',
      `release.yml must gate the verify job with an if: comparing inputs.approval to the exact token ${FROZEN_RELEASE_APPROVAL}`,
    );
  }
  const scriptText = lines
    .filter((line) => line.inBlockScalar && line.blockScript)
    .map((line) => line.raw)
    .join('\n');
  if (!scriptText.includes('RELEASE_APPROVAL') || !/exit\s+1\b/.test(scriptText)) {
    add(
      'release-approval-guard',
      'release.yml must keep a fail-closed guard step that checks RELEASE_APPROVAL and exits non-zero',
    );
  }
  if (!scriptText.includes('APPROVED_SHA') || !scriptText.includes('GITHUB_SHA')) {
    add(
      'release-approval-guard',
      'release.yml must keep a guard step that compares approved_sha with GITHUB_SHA',
    );
  }
}

/** Validate one workflow file's text against the local-first dormant contract. */
export function validateWorkflowText(fileName, text) {
  const lines = scanWorkflowLines(text);
  const violations = [];
  const add = (code, message, line) => {
    violations.push({ code, file: fileName, message, ...(line ? { line } : {}) });
  };

  const triggerInfo = extractWorkflowTriggers(text);
  const triggers = triggerInfo.triggers;

  if (!triggerInfo.declared) {
    add('missing-on', 'workflow has no top-level on: block');
  } else {
    for (const trigger of triggers) {
      if (trigger !== DORMANT_EVENT) {
        add(
          'forbidden-trigger',
          `trigger "${trigger}" is not allowed in local-first dormant mode; only ${DORMANT_EVENT} is permitted`,
        );
      }
    }
    if (!triggers.includes(DORMANT_EVENT)) {
      add('missing-manual-trigger', `workflow must declare the manual ${DORMANT_EVENT} trigger`);
    }
    if (triggers.length !== new Set(triggers).size) {
      add('duplicate-trigger', 'workflow declares a duplicate trigger key');
    }
  }

  // Cron keys anywhere in YAML structure are scheduled triggers; comments and
  // block-scalar script bodies are not YAML structure.
  for (const line of lines) {
    if (line.inBlockScalar) continue;
    if (/^\s*(?:-\s*)?cron\s*:/.test(line.content)) {
      add('cron-line', 'cron line found; scheduled triggers are not allowed', line.lineNo);
    }
  }

  for (const caller of findReusableWorkflowCallers(lines)) {
    add(
      'reusable-workflow-caller',
      `job-level reusable-workflow caller is not allowed: ${caller.value}`,
      caller.lineNo,
    );
  }

  if (fileName === 'release.yml') validateReleaseWorkflow(lines, add);

  return {
    file: fileName,
    triggers,
    manualOnly: triggerInfo.declared && triggers.length === 1 && triggers[0] === DORMANT_EVENT,
    violations,
    ok: violations.length === 0,
  };
}

function isWorkflowFile(name) {
  return /\.ya?ml$/i.test(name);
}

function defaultRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/**
 * Read and validate every workflow under <root>/.github/workflows locally.
 * Returns a JSON-serialisable report including the event matrix.
 */
export function verifyWorkflows(root = defaultRoot()) {
  const workflowsDir = path.join(root, '.github', 'workflows');
  const violations = [];
  let files = [];
  try {
    if (existsSync(workflowsDir) && statSync(workflowsDir).isDirectory()) {
      files = readdirSync(workflowsDir).filter(isWorkflowFile).sort();
    }
  } catch (error) {
    violations.push({
      code: 'workflows-unreadable',
      file: '.github/workflows',
      message: `cannot read workflows directory: ${error.code || error.name || 'error'}`,
    });
  }

  for (const required of REQUIRED_WORKFLOWS) {
    if (!files.includes(required)) {
      violations.push({
        code: 'missing-workflow',
        file: required,
        message: `required workflow .github/workflows/${required} is missing`,
      });
    }
  }

  const workflows = [];
  for (const file of files) {
    let text = '';
    try {
      text = readFileSync(path.join(workflowsDir, file), 'utf8');
    } catch (error) {
      violations.push({
        code: 'workflow-unreadable',
        file,
        message: `cannot read workflow: ${error.code || error.name || 'error'}`,
      });
      continue;
    }
    const result = validateWorkflowText(file, text);
    workflows.push(result);
    violations.push(...result.violations);
  }

  const matrix = Object.fromEntries(workflows.map((result) => [result.file, result.triggers]));

  return {
    ok: violations.length === 0,
    mode: 'local-first-dormant',
    expectedEvent: DORMANT_EVENT,
    root,
    requiredWorkflows: REQUIRED_WORKFLOWS,
    workflows: workflows.map((result) => ({
      file: result.file,
      triggers: result.triggers,
      manualOnly: result.manualOnly,
      ok: result.ok,
    })),
    matrix,
    violations,
  };
}

function parseCli(argv) {
  const args = { root: null, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--root') {
      i += 1;
      if (i >= argv.length || argv[i].startsWith('--')) throw new Error('--root requires a directory');
      args.root = argv[i];
    } else if (arg.startsWith('--root=')) {
      args.root = arg.slice('--root='.length);
      if (!args.root) throw new Error('--root requires a directory');
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function printSummary(result) {
  const out = [];
  out.push('LOCAL-FIRST dormant workflow trigger check (offline, read-only)');
  out.push(`root: ${result.root}`);
  out.push(`event matrix: ${JSON.stringify(result.matrix)}`);
  for (const workflow of result.workflows) {
    out.push(
      `  ${workflow.ok ? 'OK  ' : 'FAIL'} ${workflow.file} -> ${workflow.triggers.join(', ') || '(none)'}`,
    );
  }
  if (result.ok) {
    out.push(`PASS: ${result.workflows.length} workflow(s) are workflow_dispatch-only; 0 violations.`);
  } else {
    out.push(`FAIL: ${result.violations.length} violation(s).`);
    for (const violation of result.violations) {
      out.push(
        `  - [${violation.code}] ${violation.file}${violation.line ? `:${violation.line}` : ''} ${violation.message}`,
      );
    }
  }
  process.stdout.write(`${out.join('\n')}\n`);
}

function main(argv) {
  let args;
  try {
    args = parseCli(argv);
  } catch (error) {
    process.stderr.write(`verify-workflow-triggers: ${error.message}\n`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    process.stdout.write(
      'Usage: node scripts/ci/verify-workflow-triggers.mjs [--root <dir>] [--json]\n' +
        'Offline validation that workflows are workflow_dispatch-only in local-first dormant mode.\n',
    );
    return;
  }
  const root = args.root ? path.resolve(args.root) : defaultRoot();
  const result = verifyWorkflows(root);
  if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else printSummary(result);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
