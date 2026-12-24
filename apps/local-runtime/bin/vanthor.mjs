#!/usr/bin/env node
// Vanthor — canonical operations CLI entry point.
//
// The root package exposes this same file under two bin names:
//   vanthor              canonical command
//   shall-control-center deprecated compatibility alias
// The implementation (argument parsing, safety checks, exit codes) stays in
// scripts/shall.mjs and is reused through its exported runCli().
import { cliInvokedAs, legacyAliasNotice, machineId } from '../src/vanthorIdentity.js';
import { runCli } from '../../../scripts/shall.mjs';

const argv = process.argv.slice(2);
const invocation = cliInvokedAs(process.argv[1]);

// The legacy alias keeps full behaviour. Tell humans (on stderr only, and not
// for --json contracts) that the canonical command is `vanthor`.
if (invocation.legacy && !argv.includes('--json')) {
  process.stderr.write(`${legacyAliasNotice(invocation.name)}\n`);
}

try {
  process.exitCode = await runCli(argv);
} catch (error) {
  process.stderr.write(`${machineId}: ${error?.message ?? String(error)}\n`);
  process.exitCode = 1;
}
