#!/usr/bin/env node
// STORAGE-PRESSURE-MANAGEMENT P0 — local, policy-driven storage manager CLI.
//
// Read-only by default. `--plan` turns a measured inventory JSON (see
// reports/evidence/storage-inventory-2026-12-25.json) into pressure, quota,
// reservation and action guidance without deleting anything.
//
// The ONLY destructive path is:
//   --apply --yes --approval-token <token printed by --plan>
// and it can only run `git worktree remove <path>` (no --force, no branch
// deletion, no prune) for candidates that were clean + merged + inactive in
// the plan AND that pass a fresh live re-validation (git registry, branch/head,
// merge-base ancestor, full status, operation markers, age, process scan).
// Cache / model / log / download actions are owner-review-only and are never
// executed by this CLI.
//
// No network, no credentials, no Keychain, no spend. Device policies are
// independent; nothing here assumes a remote device expands local storage.
//
// Usage:
//   node scripts/local/vanthor-storage-manager.mjs --inventory <file> [--plan] [options]
//   node scripts/local/vanthor-storage-manager.mjs --inventory <file> --apply --yes --approval-token <hex> [options]
//
// Options:
//   --plan                      build + print the dry-run plan (default)
//   --apply                     execute auto-eligible actions; requires --yes and a token
//   --yes                       explicit owner approval for --apply
//   --approval-token <hex>      plan.approval.token from the exact plan being approved
//   --inventory <file>          inventory/evidence JSON (required)
//   --policy <file>             policy JSON (default: scripts/local/vanthor-storage-policy.json)
//   --device <id>               device id from the policy (default: policy.defaultDevice)
//   --repo <dir>                repository root for live worktree re-validation (default: this repo)
//   --main-ref <ref>            local merge-proof ref (default: origin/main; never fetched)
//   --active-hours <n>          recent-activity window in hours (default: 24)
//   --protect <name|path>       extra path/name to exclude (repeatable)
//   --archive-dir <dir>         write a recovery record before an approved removal
//   --json                      print the JSON plan / apply result
//   --out <file>                write the JSON plan / apply result to <file>
//   -h, --help                  this help
//
// Exit codes: 0 ok, 2 usage/guard refusal, 1 runtime failure, 3 partial apply
// (some actions skipped/failed; inspect the JSON).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  expandPolicyPaths,
  normalizePolicy,
  buildPlan,
  summarizePlanText,
  scanWorktreeProcessReferences,
  applyPlan,
} from '../../packages/shall-product/src/storageBudget.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const DEFAULT_POLICY = path.join(HERE, 'vanthor-storage-policy.json');

export function usage() {
  return `Vanthor central storage manager — STORAGE-PRESSURE-MANAGEMENT P0 (dry-run by default)

Usage:
  node scripts/local/vanthor-storage-manager.mjs --inventory <file> [--plan] [options]
  node scripts/local/vanthor-storage-manager.mjs --inventory <file> --apply --yes --approval-token <hex> [options]

Options:
  --plan                    build + print the dry-run plan (default)
  --apply                   execute auto-eligible actions; requires --yes and a token
  --yes                     explicit owner approval for --apply
  --approval-token <hex>    plan.approval.token from the exact plan being approved
  --inventory <file>        measured inventory/evidence JSON (required)
  --policy <file>           policy JSON (default: scripts/local/vanthor-storage-policy.json)
  --device <id>             device id from the policy (default: policy.defaultDevice)
  --repo <dir>              repository root for live re-validation (default: this repo)
  --main-ref <ref>          local merge-proof ref (default: origin/main; never fetched)
  --active-hours <n>        recent-activity window in hours (default: 24)
  --protect <name|path>     extra path or worktree name to exclude (repeatable)
  --archive-dir <dir>       write a recovery record before an approved removal
  --json                    print JSON instead of the human summary
  --out <file>              write the JSON result to <file>
  -h, --help                this help

Safety contract:
  * default mode is a read-only --plan; it never deletes, moves or prunes;
  * --apply without --yes is refused, and --apply without the exact plan token is refused;
  * only worktree-cleanup actions with execution=auto-eligible can be applied;
  * every candidate is re-validated live (registered worktree, branch+head, ancestor of
    main, clean status incl. untracked+ignored, no operation marker/lock, older than
    --active-hours, process scan available and no reference) right before removal;
  * the only mutation is non-forced \`git worktree remove <path>\`; branch refs are kept;
  * Kiorly, user temp, unknown paths, dirty/untracked/ignored worktrees, unpushed commits,
    unmerged branches, locked/busy/current workers and main/lead checkouts are never eligible;
  * cache/model/log/download "actions" are owner-review-only guidance; this CLI does not
    delete them, and it never runs docker, rm -rf, git prune or a network command.

Exit codes: 0 ok, 2 usage/guard refusal, 1 runtime failure, 3 partial apply.
`;
}

class UsageError extends Error {}

export function parseArgs(argv) {
  const o = {
    mode: 'plan',
    inventory: null,
    policy: DEFAULT_POLICY,
    device: null,
    repo: REPO,
    mainRef: 'origin/main',
    activeHours: 24,
    protect: [],
    archiveDir: null,
    json: false,
    out: null,
    apply: false,
    yes: false,
    approvalToken: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${a} requires a value`);
      return argv[++i];
    };
    if (a === '--plan') o.mode = 'plan';
    else if (a === '--apply') { o.apply = true; o.mode = 'apply'; }
    else if (a === '--yes') o.yes = true;
    else if (a === '--approval-token') o.approvalToken = val();
    else if (a === '--inventory') o.inventory = val();
    else if (a === '--policy') o.policy = val();
    else if (a === '--device') o.device = val();
    else if (a === '--repo') o.repo = val();
    else if (a === '--main-ref') o.mainRef = val();
    else if (a === '--active-hours') {
      const n = Number(val());
      if (!Number.isFinite(n) || n <= 0) throw new UsageError('--active-hours must be a positive number');
      o.activeHours = n;
    } else if (a === '--protect') o.protect.push(val());
    else if (a === '--archive-dir') o.archiveDir = val();
    else if (a === '--json') o.json = true;
    else if (a === '--out') o.out = val();
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new UsageError(`unknown argument ${a}`);
  }
  if (o.help) return o;
  if (!o.inventory) throw new UsageError('--inventory <file> is required');
  if (o.apply && !o.yes) throw new UsageError('--apply requires --yes (explicit owner approval)');
  if (o.yes && !o.apply) throw new UsageError('--yes is only valid with --apply');
  if (o.approvalToken && !o.apply) throw new UsageError('--approval-token is only valid with --apply');
  return o;
}

function readJson(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new UsageError(`${label} file cannot be read: ${path.basename(file)} (${e.code || e.message})`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(`${label} file is not valid JSON: ${e.message}`);
  }
}

function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`usage error: ${e.message}\n\n${usage()}`);
      return 2;
    }
    throw e;
  }
  if (o.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  try {
    const rawPolicy = readJson(o.policy, 'policy');
    const policy = normalizePolicy(expandPolicyPaths(rawPolicy, { home: os.homedir(), tmpdir: os.tmpdir() }));
    const inventory = readJson(o.inventory, 'inventory');
    const now = Date.now();
    const plan = buildPlan({
      inventory,
      policy,
      deviceId: o.device || undefined,
      now,
      repoRoot: path.resolve(o.repo),
      protectedPaths: o.protect,
    });

    if (!o.apply) {
      const text = o.json ? JSON.stringify(plan, null, 2) : summarizePlanText(plan);
      process.stdout.write(`${text}\n`);
      if (o.out) fs.writeFileSync(o.out, JSON.stringify(plan, null, 2) + '\n');
      return 0;
    }

    if (typeof o.approvalToken !== 'string' || o.approvalToken !== plan.approval.token) {
      throw new UsageError('approval token does not match this plan; re-run --plan and approve the fresh token');
    }
    if (plan.actions.filter((a) => a.execution === 'auto-eligible').length === 0) {
      process.stdout.write('No auto-eligible actions in this plan. Nothing to apply.\n');
      if (o.out) fs.writeFileSync(o.out, JSON.stringify({ schema: 'shall.storageApply.v1', applied: 0, removed: [], dryRun: false, note: 'no auto-eligible actions' }, null, 2) + '\n');
      return 0;
    }
    const worktreesDir = path.join(path.resolve(o.repo), '.worktrees');
    const names = plan.actions
      .filter((a) => a.execution === 'auto-eligible' && a.kind === 'worktree-cleanup')
      .map((a) => path.basename(a.target));
    const processScan = scanWorktreeProcessReferences({ worktreesDir, names });
    const result = applyPlan({
      plan,
      approvalToken: o.approvalToken,
      apply: true,
      yes: o.yes,
      repo: path.resolve(o.repo),
      now,
      activeHours: o.activeHours,
      mainRef: o.mainRef,
      protectedPaths: o.protect,
      archiveDir: o.archiveDir,
      processScan,
    });
    if (o.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else {
      process.stdout.write(`APPLY ${result.removed.length} removed · ${result.skipped.length} skipped · ${result.failed.length} failed · ${result.notExecuted.length} never-automatic\n`);
      for (const r of result.removed) process.stdout.write(`  removed ${r.target} (branch kept: ${r.branch})\n`);
      for (const s of result.skipped) process.stdout.write(`  skipped ${s.target}: ${s.failures.join(', ')}\n`);
      for (const f of result.failed) process.stdout.write(`  failed ${f.target}: ${f.error}\n`);
      process.stdout.write('No branch was deleted. No force or prune was used.\n');
    }
    if (o.out) fs.writeFileSync(o.out, JSON.stringify(result, null, 2) + '\n');
    return result.skipped.length || result.failed.length ? 3 : 0;
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`usage error: ${e.message}\n`);
      return 2;
    }
    process.stderr.write(`storage manager error: ${e && e.message ? e.message : String(e)}\n`);
    return 1;
  }
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  Promise.resolve()
    .then(() => main(process.argv.slice(2)))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      process.stderr.write(`${err && err.stack ? err.stack : String(err)}\n`);
      process.exitCode = 1;
    });
}
