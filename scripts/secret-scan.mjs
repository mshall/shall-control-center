#!/usr/bin/env node
// Dependency-free tracked-tree secret scan for CI. It complements (not
// replaces) GitHub secret scanning and gitleaks/trufflehog history scans.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';

const binaryExt = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.sqlite', '.db', '.woff', '.woff2', '.ttf', '.wasm']);
const rules = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['openai-style-key', /\bsk-[A-Za-z0-9_-]{32,}\b/],
  ['bearer-token', /Authorization\s*[:=]\s*['"]Bearer\s+[A-Za-z0-9._-]{24,}/i],
];
// Only exact synthetic fixtures used by tests are allowlisted. Never add real
// credentials here; rotate and remove them from history instead.
const synthetic = /AKIA1234567890ABCDEF|AKIAIOSFODNN7EXAMPLE|test-only-token|ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx|-----BEGIN OPENSSH PRIVATE KEY-----\\nabc/;
const self = 'scripts/secret-scan.mjs';

const files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean))];
const findings = [];
let scanned = 0;
for (const file of files) {
  if (file === self || binaryExt.has(extname(file).toLowerCase())) continue;
  let stat;
  try { stat = statSync(file); } catch { continue; }
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
  let buf;
  try { buf = readFileSync(file); } catch { continue; }
  if (buf.includes(0)) continue;
  scanned++;
  const lines = buf.toString('utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (synthetic.test(line)) continue;
    for (const [rule, re] of rules) if (re.test(line)) findings.push({ file, line: i + 1, rule });
  }
}
if (findings.length) {
  for (const f of findings) console.error(`${f.file}:${f.line}: possible ${f.rule}`);
  console.error(`secret scan failed: ${findings.length} finding(s) across ${scanned} tracked text files`);
  process.exit(1);
}
console.log(`secret scan passed: ${scanned} tracked text files, 0 findings (current tree only)`);
