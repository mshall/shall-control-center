#!/usr/bin/env node
// Safe git worktree lifecycle CLI — a thin wrapper around
// packages/shall-execute/src/worktrees.js.
//
//   node scripts/worktree.mjs create --repository <id> --branch <name> [--agent <id>]
//        [--base <ref>] [--worktree-root <dir> | --path <abs>] [--source-root <dir>]
//   node scripts/worktree.mjs list [--repository <id>] [--state active|released|abandoned]
//   node scripts/worktree.mjs get <worktreeId>
//   node scripts/worktree.mjs release <worktreeId> [--force] [--delete-branch]
//
// Global options: --db <path> | --data-dir <dir> (defaults to the canonical app
// data directory). This tool never migrates the database and never runs git
// through a shell.

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openStore } from '@shall/shall-store';
import {
  createIsolatedWorktree, releaseWorktree, listWorktrees, getWorktree, WorktreeError,
} from '../packages/shall-execute/src/worktrees.js';
import { resolveDataDir } from '../apps/local-runtime/src/brand.js';

const USAGE = `Usage:
  node scripts/worktree.mjs create --repository <id> --branch <name> [--agent <id>] [--base <ref>]
                                   [--worktree-root <dir>] [--path <abs>] [--source-root <dir>]
  node scripts/worktree.mjs list [--repository <id>] [--state active|released|abandoned]
  node scripts/worktree.mjs get <worktreeId>
  node scripts/worktree.mjs release <worktreeId> [--force] [--delete-branch]
Global options: --db <path> | --data-dir <dir>`;

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exitCode = code;
}

function parse(argv) {
  const options = {};
  const flags = new Set();
  const positional = [];
  const valueOptions = new Set([
    'db', 'data-dir', 'repository', 'branch', 'agent', 'base', 'worktree-root', 'path', 'source-root', 'state', 'timeout-ms',
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { flags.add('help'); continue; }
    if (arg === '--force' || arg === '--delete-branch') { flags.add(arg.slice(2)); continue; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (!valueOptions.has(key)) throw new WorktreeError('cli/unknown-option', `unknown option --${key}`);
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined) throw new WorktreeError('cli/missing-value', `missing value for --${key}`);
      options[key] = value;
      continue;
    }
    positional.push(arg);
  }
  return { options, flags, positional };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) { fail(USAGE, 2); return; }
  let parsed;
  try {
    parsed = parse(argv);
  } catch (error) {
    fail(error.message, 2);
    return;
  }
  const { options, flags, positional } = parsed;
  const command = positional[0];
  if (flags.has('help') || command === 'help') { process.stdout.write(`${USAGE}\n`); return; }

  const dbPath = options.db
    ? resolve(options.db)
    : join(resolve(options['data-dir'] ?? resolveDataDir()), 'shall-control-center.db');
  if (!existsSync(dbPath)) {
    fail(`database not found: ${dbPath} (set --db or --data-dir, or run the app/migrations first)`);
    return;
  }

  const db = openStore(dbPath);
  try {
    const hasTable = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'worktrees'").get();
    if (!hasTable) {
      fail(`database has no worktrees table (run migrations first): ${dbPath}`);
      return;
    }

    if (command === 'list') {
      const rows = listWorktrees(db, options.repository ?? undefined, { state: options.state ?? undefined });
      process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
      return;
    }
    if (command === 'get') {
      const id = positional[1];
      if (!id) { fail(USAGE, 2); return; }
      const row = getWorktree(db, id);
      if (!row) { fail(`worktree not found: ${id}`); return; }
      process.stdout.write(`${JSON.stringify(row, null, 2)}\n`);
      return;
    }
    if (command === 'create') {
      if (!options.repository || !options.branch) { fail(USAGE, 2); return; }
      const row = await createIsolatedWorktree(db, {
        repositoryId: options.repository,
        branch: options.branch,
        agentId: options.agent ?? null,
        baseRef: options.base ?? 'HEAD',
        path: options.path ?? null,
        worktreeRoot: options['worktree-root'] ?? null,
        sourceRoot: options['source-root'],
        timeoutMs: options['timeout-ms'] !== undefined ? Number(options['timeout-ms']) : undefined,
      });
      process.stdout.write(`${JSON.stringify(row, null, 2)}\n`);
      return;
    }
    if (command === 'release') {
      const id = positional[1];
      if (!id) { fail(USAGE, 2); return; }
      const row = await releaseWorktree(db, id, {
        force: flags.has('force'),
        deleteBranch: flags.has('delete-branch'),
        timeoutMs: options['timeout-ms'] !== undefined ? Number(options['timeout-ms']) : undefined,
      });
      process.stdout.write(`${JSON.stringify(row, null, 2)}\n`);
      return;
    }
    fail(`unknown command: ${command}\n${USAGE}`, 2);
  } catch (error) {
    if (error instanceof WorktreeError) {
      process.stderr.write(`${error.code}: ${error.message}\n`);
      if (error.details !== undefined) process.stderr.write(`${JSON.stringify(error.details)}\n`);
    } else {
      process.stderr.write(`${error?.stack ?? error}\n`);
    }
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

await main();
