#!/usr/bin/env node
// Dependency-free, redacted privacy/release-readiness scanner.
//
// The scanner is intentionally read-only and never prints matched text, line
// contents, commit messages, author emails, or raw credential/path values.
// Findings are reported as rule ids, categories, counts, sanitized paths and
// commit SHAs so the output can be shared with reviewers without spreading the
// very data the audit is meant to contain.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

const SELF = 'scripts/privacy-scan.mjs';
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const EXIT_CLEAN = 0;
const EXIT_FINDINGS = 1;
const EXIT_ERROR = 2;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic', '.avif', '.ico']);
const BINARY_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  '.pdf', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar',
  '.sqlite', '.sqlite3', '.db', '.db-wal', '.db-shm', '.sqlite-wal', '.sqlite-shm',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.wasm',
  '.mp3', '.wav', '.ogg', '.mp4', '.mov', '.avi', '.mkv',
  '.class', '.jar', '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.a',
  '.dmg', '.iso', '.icns',
]);

// These are the exact synthetic fixture strings already allowlisted by
// scripts/secret-scan.mjs. They are never real credentials. Only these exact
// spans are blanked before pattern matching so a real value on the same line
// is still reported.
const SYNTHETIC_FIXTURE_RE = /AKIA1234567890ABCDEF|AKIAIOSFODNN7EXAMPLE|test-only-token|ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx|-----BEGIN OPENSSH PRIVATE KEY-----\\nabc/;
const SYNTHETIC_FIXTURE_GLOBAL_RE = new RegExp(SYNTHETIC_FIXTURE_RE.source, 'g');

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countRegex(text, regex) {
  const rx = regex.global ? regex : new RegExp(regex.source, `${regex.flags}g`);
  rx.lastIndex = 0;
  let count = 0;
  let match;
  while ((match = rx.exec(text)) !== null) {
    count++;
    if (match[0].length === 0) rx.lastIndex++;
  }
  rx.lastIndex = 0;
  return count;
}

const IPV4_CANDIDATE_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

function isPrivateIpv4(value) {
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT / Tailscale range
  return false;
}

function countPrivateIpv4(text) {
  let count = 0;
  for (const match of text.matchAll(IPV4_CANDIDATE_RE)) {
    if (isPrivateIpv4(match[0])) count++;
  }
  return count;
}

function redactPrivateIpv4(text) {
  return text.replace(IPV4_CANDIDATE_RE, (match) => (isPrivateIpv4(match) ? '[redacted:private-network-ip]' : match));
}

const BASE_CONTENT_RULES = [
  {
    id: 'home-path',
    category: 'personal-path',
    regex: /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[A-Za-z0-9._-]+/g,
    description: 'Absolute user home-directory path (macOS, Linux or Windows layout).',
  },
  {
    id: 'private-key',
    category: 'credential',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
    description: 'PEM private-key header.',
  },
  {
    id: 'aws-access-key',
    category: 'credential',
    regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    description: 'AWS access-key-id shape.',
  },
  {
    id: 'github-token',
    category: 'credential',
    regex: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/g,
    description: 'GitHub token shape.',
  },
  {
    id: 'slack-token',
    category: 'credential',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
    description: 'Slack token shape.',
  },
  {
    id: 'google-api-key',
    category: 'credential',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    description: 'Google API key shape.',
  },
  {
    id: 'openai-style-key',
    category: 'credential',
    regex: /\bsk-[A-Za-z0-9_-]{32,}\b/g,
    description: 'OpenAI-style secret key shape.',
  },
  {
    id: 'bearer-token',
    category: 'credential',
    regex: /Authorization\s*[:=]\s*['"]Bearer\s+[A-Za-z0-9._-]{24,}/gi,
    description: 'Literal Authorization bearer credential.',
  },
  {
    id: 'npm-token',
    category: 'credential',
    regex: /\bnpm_[A-Za-z0-9]{36}\b/g,
    description: 'npm access-token shape.',
  },
  {
    id: 'email-address',
    category: 'personal-identity',
    regex: /[\p{L}0-9._%+-]+@[\p{L}][\p{L}0-9.-]*\.[\p{L}]{2,}/gu,
    description: 'Email address in file content.',
  },
  {
    id: 'aws-arn',
    category: 'cloud-identifier',
    regex: /\barn:(?:aws|aws-cn|aws-us-gov):[A-Za-z0-9-]+:[A-Za-z0-9-]*:\d{12}:[^\s"'<>]+/g,
    description: 'AWS ARN containing an account id.',
  },
  {
    id: 'cloud-account-id',
    category: 'cloud-identifier',
    regex: /\b(?:account(?:[ _-]?(?:id|number|no))?|acct|aws[_-]?account(?:[_-]?id)?)\b\s*[:=]?\s*["'`]?(\d{12})\b/gi,
    description: '12-digit cloud account id adjacent to an account label.',
  },
  {
    id: 'azure-subscription-id',
    category: 'cloud-identifier',
    regex: /\b(?:subscription|tenant|client)[ _-]?id\b\s*[:=]?\s*["']?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    description: 'Subscription/tenant-style UUID adjacent to a cloud identity label.',
  },
  {
    id: 'private-network-ip',
    category: 'network-identifier',
    counter: countPrivateIpv4,
    description: 'RFC1918 or carrier-grade-NAT/Tailscale IPv4 address.',
  },
  {
    id: 'proprietary-marker',
    category: 'private-reference',
    regex: /\b(?:confidential|proprietary|internal use only|do not distribute|do not publish|not for distribution|trade secret|all rights reserved)\b/gi,
    description: 'Proprietary/confidential content marker.',
  },
];

const PATH_RULES = [
  {
    id: 'env-file',
    category: 'sensitive-artifact-path',
    description: 'Tracked or non-ignored .env/.envrc path (templates excluded).',
    test: (path) => {
      const base = path.split('/').pop();
      if (!base) return false;
      if (!(base === '.env' || base === '.envrc' || base.startsWith('.env.'))) return false;
      return !/\.(?:example|sample|template)$/i.test(base);
    },
  },
  {
    id: 'runtime-db',
    category: 'sensitive-artifact-path',
    description: 'Runtime database, SQLite or database WAL/shm/journal path.',
    test: (path) => /\.(?:db|sqlite|sqlite3|realm)(?:-(?:wal|shm|journal))?$/i.test(path) || /\.(?:db|sqlite|sqlite3)-(?:wal|shm|journal)$/i.test(path),
  },
  {
    id: 'backup-file',
    category: 'sensitive-artifact-path',
    description: 'Backup directory or backup/dump extension path.',
    test: (path) => /(?:^|\/)(?:backups?|backup)(?:\/|$)/i.test(path) || /\.(?:bak|backup|dump|old)$/i.test(path),
  },
  {
    id: 'log-file',
    category: 'sensitive-artifact-path',
    description: 'Log directory or .log path.',
    test: (path) => /(?:^|\/)(?:logs?)(?:\/|$)/i.test(path) || /\.log(?:\.[0-9]+)?$/i.test(path),
  },
  {
    id: 'secret-file',
    category: 'credential',
    description: 'Private-key / credential file extension or conventional secret filename.',
    test: (path) => /\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(path)
      || /(?:^|\/)(?:id_rsa|id_ed25519|credentials(?:\.json)?|secrets?\.(?:json|ya?ml))$/i.test(path),
  },
  {
    id: 'screenshot-review',
    category: 'manual-review',
    description: 'Image path flagged for manual review; binaries are never opened or OCRed.',
    test: (path) => IMAGE_EXTENSIONS.has(extname(path).toLowerCase()),
  },
];

const METADATA_RULES = [
  {
    id: 'commit-author-email',
    category: 'personal-identity',
    description: 'Author or committer email present in commit metadata (not printed).',
  },
];

const ALL_RULES = [
  ...BASE_CONTENT_RULES.map(({ id, category, description }) => ({ id, category, description })),
  {
    id: 'private-project-token',
    category: 'private-reference',
    description: 'Configured private project or personal-namespace token (values withheld).',
  },
  ...PATH_RULES.map(({ id, category, description }) => ({ id, category, description })),
  ...METADATA_RULES,
];
const KNOWN_RULE_IDS = new Set(ALL_RULES.map((rule) => rule.id));

function usage() {
  const rules = ALL_RULES.map((rule) => `${rule.id} (${rule.category})`).join(', ');
  return [
    'Privacy scan (dependency-free, redacted)',
    '',
    'Usage:',
    '  node scripts/privacy-scan.mjs [options]',
    '',
    'Options:',
    '  --json                  Emit a machine-readable JSON summary (default: Markdown)',
    '  --history[=N|all]       Also scan commit diffs, messages and metadata.',
    '                          Bare --history scans the last 50 commits reachable from HEAD;',
    '                          --history=all scans every commit reachable from HEAD.',
    '  --all-history           Alias for --history=all',
    '  --report-only           Exit 0 after a successful scan even when findings exist',
    '  --allow RULE:GLOB       Suppress fixture findings for a rule/path glob (repeatable).',
    '                          Intended only for explicit synthetic test fixtures.',
    '  --private-token TOKEN   Also match a known private project token (repeatable).',
    '                          The token value is never printed.',
    '  --max-samples N         Max sample paths per rule and scope in output (default 20)',
    '  --no-gh                 Skip the optional read-only GitHub metadata lookup',
    '  -h, --help              Show this help',
    '',
    'Environment:',
    '  PRIVACY_SCAN_PRIVATE_TOKENS  Comma/newline-separated private tokens (kept out of argv)',
    '',
    'Exit codes: 0 clean (or --report-only), 1 findings, 2 usage/runtime error.',
    '',
    'Rules:',
    `  ${rules}`,
    '',
    'Notes:',
    '  - Output contains only rule ids, categories, counts, sanitized paths and commit SHAs.',
    '  - Matched values, line contents, commit messages and author emails are never printed.',
    '  - Binary files are skipped by extension without opening them; image paths are listed',
    '    for manual review because screenshots can reveal absolute paths or private data.',
    '  - History scans added lines in commit diffs and changed file paths, commit messages,',
    '    and author/committer emails. Removed historical values are still found.',
    '  - The built-in allowlist covers only exact synthetic values already allowlisted by',
    '    scripts/secret-scan.mjs. --allow is for explicit synthetic fixtures only.',
    '',
  ].join('\n');
}

class UsageError extends Error {}

function valueAfter(argv, index, option) {
  if (index + 1 >= argv.length) throw new UsageError(`${option} requires a value`);
  return argv[index + 1];
}

function parseCount(value, option) {
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new UsageError(`${option} must be a positive integer or "all"`);
  return Number(value);
}

function parseArgs(argv) {
  const opts = {
    json: false,
    reportOnly: false,
    history: null,
    allowSpecs: [],
    privateTokens: [],
    maxSamples: 20,
    useGh: true,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--report-only') {
      opts.reportOnly = true;
    } else if (arg === '--no-gh') {
      opts.useGh = false;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--all-history') {
      opts.history = { mode: 'all', limit: null };
    } else if (arg === '--history' || arg.startsWith('--history=')) {
      let value = null;
      if (arg.startsWith('--history=')) {
        value = arg.slice('--history='.length);
      } else if (i + 1 < argv.length && (/^(?:\d+|all)$/i.test(argv[i + 1]))) {
        value = argv[++i];
      }
      if (value === null) {
        opts.history = { mode: 'recent', limit: 50 };
      } else if (/^all$/i.test(value)) {
        opts.history = { mode: 'all', limit: null };
      } else {
        opts.history = { mode: 'recent', limit: parseCount(value, '--history') };
      }
    } else if (arg === '--allow' || arg.startsWith('--allow=')) {
      const spec = arg.startsWith('--allow=') ? arg.slice('--allow='.length) : valueAfter(argv, i++, '--allow');
      const colon = spec.indexOf(':');
      if (colon <= 0 || colon === spec.length - 1) throw new UsageError('--allow expects RULE:GLOB');
      opts.allowSpecs.push({ rule: spec.slice(0, colon), pattern: spec.slice(colon + 1).replaceAll('\\', '/') });
    } else if (arg === '--private-token' || arg.startsWith('--private-token=')) {
      const token = arg.startsWith('--private-token=') ? arg.slice('--private-token='.length) : valueAfter(argv, i++, '--private-token');
      if (!token.trim()) throw new UsageError('--private-token requires a non-empty value');
      opts.privateTokens.push(token.trim());
    } else if (arg === '--max-samples' || arg.startsWith('--max-samples=')) {
      const value = arg.startsWith('--max-samples=') ? arg.slice('--max-samples='.length) : valueAfter(argv, i++, '--max-samples');
      opts.maxSamples = parseCount(value, '--max-samples');
      if (opts.maxSamples > 10000) throw new UsageError('--max-samples is capped at 10000');
    } else {
      throw new UsageError('unknown option (use --help)');
    }
  }

  for (const raw of (process.env.PRIVACY_SCAN_PRIVATE_TOKENS ?? '').split(/[,\n]/)) {
    const token = raw.trim();
    if (token) opts.privateTokens.push(token);
  }
  opts.privateTokens = [...new Set(opts.privateTokens)];

  for (const allow of opts.allowSpecs) {
    if (!KNOWN_RULE_IDS.has(allow.rule)) throw new UsageError('--allow references an unknown rule');
  }
  return opts;
}

function globToRegExp(glob) {
  let source = '^';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') i++;
        source += '(?:.*/)?';
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`${source}$`);
}

function git(root, args, options = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
}

function buildPrivateTokenRegex(tokens) {
  if (tokens.length === 0) return null;
  const alternatives = [...tokens].sort((left, right) => right.length - left.length).map(escapeRegExp);
  return new RegExp(`(?<![A-Za-z0-9])(?:${alternatives.join('|')})(?![A-Za-z0-9])`, 'gi');
}

function buildContentRules(tokens) {
  const privateTokenRegex = buildPrivateTokenRegex(tokens);
  const rules = [...BASE_CONTENT_RULES];
  if (privateTokenRegex) {
    rules.push({
      id: 'private-project-token',
      category: 'private-reference',
      regex: privateTokenRegex,
      description: 'Configured private project or personal-namespace token (values withheld).',
    });
  }
  return rules;
}

function makeRedactor(contentRules) {
  const regexRules = contentRules.filter((rule) => rule.regex);
  return (text) => {
    let clean = String(text);
    for (const rule of regexRules) {
      const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
      clean = clean.replace(new RegExp(rule.regex.source, flags), `[redacted:${rule.id}]`);
    }
    return redactPrivateIpv4(clean);
  };
}

function sanitizeRemoteUrl(raw, redact) {
  const value = raw.trim();
  let host = '';
  let path = '';
  let credentialsStripped = false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      host = url.host;
      path = url.pathname.replace(/^\/+/, '');
      credentialsStripped = Boolean(url.username || url.password);
    } catch {
      return '(unparseable remote URL)';
    }
  } else if (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/') || value.startsWith('./') || value.startsWith('../')) {
    return '(local remote path redacted)';
  } else {
    const match = value.match(/^(?:[^@\s/]+@)?([^:/\s]+):(.+)$/);
    if (!match) return '(local remote path redacted)';
    host = match[1];
    path = match[2].replace(/^\/+/, '');
    credentialsStripped = Boolean(value.includes('@'));
  }
  const sanitized = `${host}/${path}`.replace(/\/+$/, '');
  return `${redact(sanitized)}${credentialsStripped ? ' (userinfo omitted)' : ''}`;
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function collectFacts(root, opts, contentRules) {
  const redact = makeRedactor(contentRules);
  let branch = null;
  try {
    branch = git(root, ['branch', '--show-current']).trim() || null;
  } catch {
    branch = null;
  }
  let head = null;
  let commitCount = 0;
  try {
    head = git(root, ['rev-parse', 'HEAD']).trim();
    commitCount = Number(git(root, ['rev-list', '--count', 'HEAD']).trim());
  } catch {
    head = null;
  }
  let tagCount = 0;
  try {
    tagCount = git(root, ['tag', '--list']).split('\n').filter(Boolean).length;
  } catch {
    tagCount = 0;
  }

  const remotes = [];
  try {
    const names = git(root, ['remote']).split('\n').map((name) => name.trim()).filter(Boolean);
    for (const name of names) {
      let url = '';
      try {
        url = git(root, ['remote', 'get-url', name]).trim();
      } catch {
        url = '';
      }
      remotes.push({ name, url: url ? sanitizeRemoteUrl(url, redact) : '(unreadable remote URL)' });
    }
  } catch {
    // No remotes is a normal state.
  }

  let github = { available: false, reason: 'disabled by --no-gh' };
  if (opts.useGh && remotes.some((remote) => /github\.com/i.test(remote.url))) {
    try {
      const output = execFileSync(
        'gh',
        ['repo', 'view', '--json', 'visibility,isPrivate,isArchived,defaultBranchRef,viewerPermission'],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 10000,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
        },
      );
      const data = JSON.parse(output);
      github = {
        available: true,
        visibility: data.visibility ?? null,
        isPrivate: data.isPrivate ?? null,
        isArchived: data.isArchived ?? null,
        defaultBranch: data.defaultBranchRef?.name ?? null,
        viewerPermission: data.viewerPermission ?? null,
      };
    } catch (error) {
      github = {
        available: false,
        reason: error && error.code === 'ENOENT' ? 'gh not installed' : 'read-only gh query failed',
      };
    }
  } else if (opts.useGh && remotes.length > 0) {
    github = { available: false, reason: 'no GitHub remote' };
  } else if (opts.useGh) {
    github = { available: false, reason: 'no remotes' };
  }

  let defaultBranch = null;
  let defaultBranchSource = null;
  if (github.available && github.defaultBranch) {
    defaultBranch = github.defaultBranch;
    defaultBranchSource = 'gh';
  } else {
    try {
      const ref = git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).trim();
      defaultBranch = ref.replace(/^origin\//, '') || null;
      defaultBranchSource = defaultBranch ? 'origin/HEAD' : null;
    } catch {
      defaultBranch = null;
      defaultBranchSource = null;
    }
  }

  const packageJson = readJsonFile(join(root, 'package.json'));
  const license = {
    packageJson: packageJson && typeof packageJson.license === 'string' ? packageJson.license : null,
    packageJsonPresent: Boolean(packageJson),
    filePresent: existsSync(join(root, 'LICENSE')) || existsSync(join(root, 'LICENSE.md')),
  };

  return {
    git: {
      branch: branch ? redact(branch) : null,
      head,
      commitCount,
      tagCount,
      defaultBranch: defaultBranch ? redact(defaultBranch) : null,
      defaultBranchSource,
      remotes,
      github,
    },
    license,
  };
}

function createStats() {
  const stats = new Map();
  for (const rule of ALL_RULES) {
    stats.set(rule.id, {
      tree: { matches: 0, files: new Map() },
      history: { matches: 0, files: new Map(), commits: new Set() },
    });
  }
  return stats;
}

function finalizeReport({ stats, contentRules, opts, facts, scanErrors, treeCounters, historyInfo, suppressed, privateTokenCount }) {
  const redact = makeRedactor(contentRules);
  const safePath = (path) => redact(path);

  const rulesOut = [];
  const byRuleTree = {};
  const byRuleHistory = {};
  const byCategoryTree = {};
  const byCategoryHistory = {};
  let treeTotal = 0;
  let historyTotal = 0;
  let treeRules = 0;
  let historyRules = 0;
  const treePaths = new Set();
  const historyPaths = new Set();
  const historyCommits = new Set();

  const samplesFor = (fileMap) => [...fileMap.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, opts.maxSamples)
    .map(([path, matches]) => ({ path: safePath(path), matches }));

  for (const rule of ALL_RULES) {
    const entry = stats.get(rule.id);
    const hasTree = entry.tree.matches > 0;
    const hasHistory = entry.history.matches > 0;
    if (!hasTree && !hasHistory) continue;
    if (hasTree) {
      treeRules++;
      treeTotal += entry.tree.matches;
      byRuleTree[rule.id] = entry.tree.matches;
      byCategoryTree[rule.category] = (byCategoryTree[rule.category] ?? 0) + entry.tree.matches;
      for (const path of entry.tree.files.keys()) treePaths.add(path);
    }
    if (hasHistory) {
      historyRules++;
      historyTotal += entry.history.matches;
      byRuleHistory[rule.id] = entry.history.matches;
      byCategoryHistory[rule.category] = (byCategoryHistory[rule.category] ?? 0) + entry.history.matches;
      for (const path of entry.history.files.keys()) historyPaths.add(path);
      for (const commit of entry.history.commits) historyCommits.add(commit);
    }
    const output = { id: rule.id, category: rule.category };
    if (hasTree) {
      output.tree = {
        matches: entry.tree.matches,
        files: entry.tree.files.size,
        samples: samplesFor(entry.tree.files),
      };
    }
    if (hasHistory) {
      output.history = {
        matches: entry.history.matches,
        paths: entry.history.files.size,
        commits: entry.history.commits.size,
        samples: samplesFor(entry.history.files),
        sampleCommits: [...entry.history.commits].slice(0, 5),
      };
    }
    rulesOut.push(output);
  }

  const treeSummary = {
    filesListed: treeCounters.filesListed,
    filesScanned: treeCounters.filesScanned,
    binarySkipped: treeCounters.binarySkipped,
    largeSkipped: treeCounters.largeSkipped,
    symlinkSkipped: treeCounters.symlinkSkipped,
    nonRegularSkipped: treeCounters.nonRegularSkipped,
    missingSkipped: treeCounters.missingSkipped,
    selfSkipped: treeCounters.selfSkipped,
    allowlistedMatches: suppressed.tree,
    findings: treeTotal,
    filesWithFindings: treePaths.size,
    rulesTriggered: treeRules,
    byCategory: byCategoryTree,
    byRule: byRuleTree,
  };
  const historySummary = historyInfo.enabled
    ? {
      enabled: true,
      mode: historyInfo.mode,
      limit: historyInfo.limit,
      commitsScanned: historyInfo.commitsScanned,
      allowlistedMatches: suppressed.history,
      findings: historyTotal,
      pathsWithFindings: historyPaths.size,
      commitsWithFindings: historyCommits.size,
      rulesTriggered: historyRules,
      byCategory: byCategoryHistory,
      byRule: byRuleHistory,
    }
    : {
      enabled: false,
      commitsScanned: 0,
      allowlistedMatches: 0,
      findings: 0,
      pathsWithFindings: 0,
      commitsWithFindings: 0,
      rulesTriggered: 0,
      byCategory: {},
      byRule: {},
    };

  const blockers = [];
  if (facts.git.github.available && facts.git.github.isPrivate === true) {
    blockers.push({
      id: 'repository-private',
      detail: 'Read-only GitHub metadata reports PRIVATE visibility; making the repository public requires an explicit owner decision. This scan makes no remote changes.',
    });
  }
  if (facts.license.packageJson && /^UNLICENSED$/i.test(facts.license.packageJson)) {
    blockers.push({
      id: 'license-unlicensed',
      detail: 'package.json declares license UNLICENSED; the LICENSE file grants no public distribution rights. An owner license decision and compatibility/attribution review are required.',
    });
  } else if (facts.license.packageJsonPresent && !facts.license.packageJson) {
    blockers.push({
      id: 'license-unclear',
      detail: 'package.json has no declared license; public-distribution terms must be established before release.',
    });
  }
  if (treeTotal > 0) {
    blockers.push({
      id: 'tree-findings',
      detail: `Current tree has ${treeTotal} finding(s) across ${treeRules} rule(s); resolve or explicitly accept them before public release.`,
    });
  }
  if (historyInfo.enabled && historyTotal > 0) {
    blockers.push({
      id: 'history-findings',
      detail: `Git history has ${historyTotal} finding(s) across ${historyRules} rule(s) in ${historyCommits.size} commit(s); public release requires history sanitation or explicit owner acceptance.`,
    });
  }
  const screenshotMatches = stats.get('screenshot-review')?.tree.matches ?? 0;
  if (screenshotMatches > 0) {
    blockers.push({
      id: 'screenshot-manual-review',
      detail: `${screenshotMatches} image path(s) were flagged for manual review. Binaries were not opened, so screenshots may still reveal absolute paths or private content.`,
    });
  }

  const report = {
    schemaVersion: 1,
    tool: 'privacy-scan',
    redacted: true,
    ok: treeTotal === 0 && historyTotal === 0 && scanErrors.length === 0,
    scope: {
      tree: true,
      history: historyInfo.enabled
        ? { enabled: true, mode: historyInfo.mode, limit: historyInfo.limit, revision: 'HEAD', commitsScanned: historyInfo.commitsScanned }
        : { enabled: false },
    },
    git: facts.git,
    license: facts.license,
    configuration: {
      maxTextBytes: MAX_TEXT_BYTES,
      maxSamples: opts.maxSamples,
      reportOnly: opts.reportOnly,
      privateProjectTokens: privateTokenCount,
      privateProjectRuleEnabled: privateTokenCount > 0,
      allowEntries: opts.allowSpecs.length,
    },
    summary: {
      totalFindings: treeTotal + historyTotal,
      tree: treeSummary,
      history: historySummary,
    },
    rules: rulesOut,
    blockers,
    errors: scanErrors.map((error) => ({ ...error, path: error.path ? safePath(error.path) : undefined })),
  };
  return report;
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# Privacy scan summary', '');
  lines.push('> Redacted output: matched values, line contents, commit messages and author emails are never printed.', '');
  lines.push('## Scope and facts', '');
  const history = report.scope.history;
  lines.push(`- Current tree: tracked + non-ignored untracked files (${report.summary.tree.filesScanned} text files scanned; ${report.summary.tree.binarySkipped} binary skipped without opening).`);
  if (history.enabled) {
    lines.push(`- History: ${history.mode === 'all' ? 'all commits reachable from HEAD' : `last ${history.limit} commits reachable from HEAD`} (${history.commitsScanned} commit(s) scanned; added diff lines, changed paths, commit messages and author/committer emails only).`);
  } else {
    lines.push('- History: not scanned (use `--history` for recent commits or `--history=all` for every commit reachable from HEAD).');
  }
  const git = report.git;
  lines.push(`- HEAD: ${git.head ?? 'unavailable'} on branch ${git.branch ?? '(detached)'}; ${git.commitCount} commit(s) on HEAD; ${git.tagCount} tag(s).`);
  lines.push(`- Default branch: ${git.defaultBranch ?? 'unavailable'}${git.defaultBranchSource ? ` (source: ${git.defaultBranchSource})` : ''}.`);
  lines.push(`- Remotes: ${git.remotes.length ? git.remotes.map((remote) => `${remote.name} → ${remote.url}`).join('; ') : 'none'}.`);
  if (git.github.available) {
    lines.push(`- GitHub (read-only gh): visibility ${git.github.visibility ?? 'unknown'}; private=${String(git.github.isPrivate)}; archived=${String(git.github.isArchived)}; default branch ${git.github.defaultBranch ?? 'unknown'}.`);
  } else {
    lines.push(`- GitHub visibility: unavailable (${git.github.reason}). This does not block the local scan; it only leaves remote visibility unverified.`);
  }
  lines.push(`- License: package.json=${report.license.packageJson ?? 'none'}; LICENSE file present=${String(report.license.filePresent)}.`);
  lines.push(`- Private-project token rule: ${report.configuration.privateProjectTokens} configured token(s) (values withheld). Allowlist entries: ${report.configuration.allowEntries}.`, '');

  lines.push('## Findings', '');
  if (report.rules.length === 0) {
    lines.push('No findings in the scanned scope.', '');
  } else {
    lines.push(`**${report.summary.totalFindings} finding(s)** — current tree: ${report.summary.tree.findings}; history: ${report.summary.history.findings}.`, '');
    lines.push('| Rule | Category | Tree matches (files) | History matches (paths / commits) | Sample paths (safe display) |');
    lines.push('| --- | --- | ---: | ---: | --- |');
    for (const rule of report.rules) {
      const tree = rule.tree ? `${rule.tree.matches} (${rule.tree.files})` : '0 (0)';
      const hist = rule.history ? `${rule.history.matches} (${rule.history.paths} / ${rule.history.commits})` : '0 (0 / 0)';
      const samples = [];
      if (rule.tree) for (const sample of rule.tree.samples) samples.push(`tree: \`${String(sample.path).replaceAll('`', "'")}\``);
      if (rule.history) for (const sample of rule.history.samples) samples.push(`history: \`${String(sample.path).replaceAll('`', "'")}\``);
      lines.push(`| \`${rule.id}\` | ${rule.category} | ${tree} | ${hist} | ${samples.join('<br>') || '—'} |`);
    }
    lines.push('');
  }

  lines.push('## Public-visibility blockers', '');
  if (report.blockers.length === 0) {
    lines.push('No blockers were detected in the scanned scope. An owner approval/license decision can still be required.', '');
  } else {
    for (const blocker of report.blockers) lines.push(`- **${blocker.id}** — ${blocker.detail}`);
    lines.push('');
  }
  lines.push('## Caveats', '');
  lines.push('- This scan is a detection aid, not legal advice or a complete secret-leak proof. Pattern rules can miss custom formats; manual review remains required.');
  lines.push('- Binary files are skipped by extension and never opened or OCRed. Image paths are flagged for review because screenshots can expose absolute paths or private data.');
  lines.push('- Text files larger than 2 MiB are skipped; check the counts above and review large files separately.');
  if (report.configuration.allowEntries > 0) {
    lines.push('- An explicit fixture allowlist was supplied (`--allow`). Suppressed counts are shown above; never allow real findings in a production scan.');
  }
  if (report.errors.length > 0) {
    lines.push(`- ${report.errors.length} scan error(s) occurred; results are incomplete (exit ${EXIT_ERROR}).`);
  }
  lines.push('');
  lines.push(`Exit policy: ${report.configuration.reportOnly ? 'report-only' : report.ok ? 'clean' : 'findings'}; ok=${String(report.ok)}.`);
  lines.push('');
  return lines.join('\n');
}

function scanText(scope, pathLabel, text, commit, ctx) {
  if (!text || pathLabel === SELF) return;
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    // The existing CI scanner defines the synthetic fixture allowlist itself.
    // Skip only that definition line; the rest of the file is still scanned.
    if (pathLabel === 'scripts/secret-scan.mjs' && /^\s*const synthetic\s*=\s*\//.test(line)) continue;
    const cleaned = line.replace(SYNTHETIC_FIXTURE_GLOBAL_RE, (match) => ' '.repeat(match.length));
    for (const rule of ctx.contentRules) {
      const matches = rule.counter ? rule.counter(cleaned) : countRegex(cleaned, rule.regex);
      if (matches) recordFinding(scope, rule.id, pathLabel, matches, commit, ctx);
    }
  }
}

function isAllowed(ctx, ruleId, pathLabel) {
  return ctx.allowEntries.some((entry) => entry.rule === ruleId && entry.regex.test(pathLabel));
}

function recordFinding(scope, ruleId, pathLabel, count, commit, ctx) {
  if (!count) return;
  if (isAllowed(ctx, ruleId, pathLabel)) {
    ctx.suppressed[scope] += count;
    return;
  }
  const entry = ctx.stats.get(ruleId);
  if (!entry) throw new Error(`unknown internal rule: ${ruleId}`);
  const target = entry[scope];
  target.matches += count;
  target.files.set(pathLabel, (target.files.get(pathLabel) ?? 0) + count);
  if (scope === 'history' && commit) {
    target.commits.add(commit);
    ctx.historyCommits.add(commit);
  }
}

function applyPathRules(scope, pathLabel, commit, ctx) {
  for (const rule of ctx.pathRules) {
    if (!rule.test(pathLabel)) continue;
    recordFinding(scope, rule.id, pathLabel, 1, commit, ctx);
  }
}

function scanTree(root, ctx) {
  const listing = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const files = [...new Set(listing.split('\0').filter(Boolean))];
  ctx.treeCounters.filesListed = files.length;
  const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;

  for (const file of files) {
    applyPathRules('tree', file, null, ctx);
    if (file === SELF) {
      ctx.treeCounters.selfSkipped++;
      continue;
    }
    const absolute = resolve(root, file);
    if (absolute !== root && !absolute.startsWith(rootWithSep)) {
      ctx.scanErrors.push({ stage: 'path-outside-root', path: file });
      continue;
    }
    let stat;
    try {
      stat = lstatSync(absolute);
    } catch (error) {
      if (error && error.code === 'ENOENT') ctx.treeCounters.missingSkipped++;
      else ctx.scanErrors.push({ stage: 'stat', path: file });
      continue;
    }
    if (stat.isSymbolicLink()) {
      ctx.treeCounters.symlinkSkipped++;
      continue;
    }
    if (!stat.isFile()) {
      ctx.treeCounters.nonRegularSkipped++;
      continue;
    }
    const extension = extname(file).toLowerCase();
    if (BINARY_EXTENSIONS.has(extension)) {
      ctx.treeCounters.binarySkipped++;
      continue;
    }
    if (stat.size > MAX_TEXT_BYTES) {
      ctx.treeCounters.largeSkipped++;
      continue;
    }
    let buffer;
    try {
      buffer = readFileSync(absolute);
    } catch {
      ctx.scanErrors.push({ stage: 'read', path: file });
      continue;
    }
    if (buffer.includes(0)) {
      ctx.treeCounters.binarySkipped++;
      continue;
    }
    ctx.treeCounters.filesScanned++;
    scanText('tree', file, buffer.toString('utf8'), null, ctx);
  }
}

function unquoteGitPath(value) {
  let output = '';
  for (let i = 1; i < value.length - 1; i++) {
    const char = value[i];
    if (char !== '\\') {
      output += char;
      continue;
    }
    const next = value[++i];
    const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', a: '\x07', '\\': '\\', '"': '"' };
    if (next in simple) {
      output += simple[next];
    } else if (/[0-7]/.test(next)) {
      let octal = next;
      for (let k = 0; k < 2 && /[0-7]/.test(value[i + 1] ?? ''); k++) octal += value[++i];
      output += String.fromCharCode(parseInt(octal, 8));
    } else {
      output += next;
    }
  }
  return output;
}

function parseDiffPath(value) {
  let candidate = value.trimEnd();
  if (candidate.startsWith('"')) candidate = unquoteGitPath(candidate);
  else candidate = candidate.split('\t')[0];
  if (candidate.startsWith('b/') || candidate.startsWith('a/')) candidate = candidate.slice(2);
  return candidate;
}

function parseDiffGitHeaderPath(line) {
  const rest = line.slice('diff --git '.length);
  if (rest.startsWith('"')) {
    let end = 1;
    while (end < rest.length) {
      if (rest[end] === '\\') {
        end += 2;
        continue;
      }
      if (rest[end] === '"') break;
      end++;
    }
    const first = unquoteGitPath(rest.slice(0, end + 1));
    let second = rest.slice(end + 1).trimStart();
    if (second.startsWith('"')) second = unquoteGitPath(second);
    else second = second.split('\t')[0];
    if (second.startsWith('b/') || second.startsWith('a/')) second = second.slice(2);
    if (second) return second;
    return first.startsWith('a/') || first.startsWith('b/') ? first.slice(2) : first;
  }
  // With --no-renames a normal header has the symmetric form
  // "a/<path> b/<path>", even when <path> contains spaces.
  if (rest.startsWith('a/') && rest.length >= 5 && (rest.length - 5) % 2 === 0) {
    const pathLength = (rest.length - 5) / 2;
    const candidate = rest.slice(2, 2 + pathLength);
    if (rest === `a/${candidate} b/${candidate}`) return candidate;
  }
  const separator = rest.lastIndexOf(' b/');
  if (separator >= 0) return rest.slice(separator + 3);
  return rest.startsWith('a/') || rest.startsWith('b/') ? rest.slice(2) : rest;
}

function scanHistory(root, ctx, history) {
  ctx.historyInfo.enabled = true;
  ctx.historyInfo.mode = history.mode;
  ctx.historyInfo.limit = history.limit;
  // One `git log -p` invocation is both faster and gentler than spawning
  // two git processes per commit. Commit records are delimited with control
  // bytes that cannot occur in normal text; NUL separates the metadata
  // fields because commit messages cannot contain NUL.
  const logArgs = [
    'log', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames',
    '--unified=0', '--diff-merges=first-parent', '--root', '-p',
    '--format=%x1e%H%x00%ae%x00%ce%x00%B%x1f',
  ];
  if (history.mode === 'recent') logArgs.push('-n', String(history.limit));
  logArgs.push('HEAD');
  let output;
  try {
    output = git(root, logArgs, { maxBuffer: 512 * 1024 * 1024 });
  } catch {
    ctx.scanErrors.push({ stage: 'history-log' });
    return;
  }

  const records = output.split('\x1e').slice(1);
  for (const record of records) {
    const headerEnd = record.indexOf('\x1f');
    if (headerEnd < 0) {
      ctx.scanErrors.push({ stage: 'history-parse' });
      continue;
    }
    const fields = record.slice(0, headerEnd).split('\0');
    const sha = (fields[0] ?? '').replace(/^\n+/, '').trim();
    if (fields.length < 4 || !/^[0-9a-f]{7,64}$/i.test(sha)) {
      ctx.scanErrors.push({ stage: 'history-parse' });
      continue;
    }
    ctx.historyInfo.commitsScanned++;
    const authorEmail = fields[1].trim();
    const committerEmail = fields[2].trim();
    const message = fields.slice(3).join('\0');
    const patch = record.slice(headerEnd + 1);

    scanText('history', '[commit-message]', message, sha, ctx);
    if (authorEmail) recordFinding('history', 'commit-author-email', '[commit-metadata]', 1, sha, ctx);
    if (committerEmail && committerEmail !== authorEmail) {
      recordFinding('history', 'commit-author-email', '[commit-metadata]', 1, sha, ctx);
    }

    let currentPath = null;
    let inHunk = false;
    for (const line of patch.split('\n')) {
      if (line.startsWith('diff --git ')) {
        const changedPath = parseDiffGitHeaderPath(line);
        if (changedPath) applyPathRules('history', changedPath, sha, ctx);
        currentPath = null;
        inHunk = false;
        continue;
      }
      if (!inHunk && line.startsWith('+++ ')) {
        const header = line.slice(4);
        currentPath = header === '/dev/null' ? null : parseDiffPath(header);
        continue;
      }
      if (line.startsWith('@@')) {
        inHunk = true;
        continue;
      }
      if (!inHunk || !line.startsWith('+')) continue;
      const added = line.slice(1);
      if (!added) continue;
      scanText('history', currentPath ?? '[unknown-file]', added, sha, ctx);
    }
  }
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`privacy-scan: ${error.message}. Run with --help for usage.\n`);
      return EXIT_ERROR;
    }
    throw error;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return EXIT_CLEAN;
  }

  let root;
  try {
    root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  } catch {
    process.stderr.write('privacy-scan: not a git repository (or git is unavailable)\n');
    return EXIT_ERROR;
  }

  const contentRules = buildContentRules(opts.privateTokens);
  const allowEntries = opts.allowSpecs.map((entry) => ({ ...entry, regex: globToRegExp(entry.pattern) }));
  const ctx = {
    contentRules,
    pathRules: PATH_RULES,
    allowEntries,
    stats: createStats(),
    suppressed: { tree: 0, history: 0 },
    treeCounters: {
      filesListed: 0,
      filesScanned: 0,
      binarySkipped: 0,
      largeSkipped: 0,
      symlinkSkipped: 0,
      nonRegularSkipped: 0,
      missingSkipped: 0,
      selfSkipped: 0,
    },
    historyInfo: { enabled: false, mode: null, limit: null, commitsScanned: 0 },
    historyCommits: new Set(),
    scanErrors: [],
  };

  scanTree(root, ctx);
  if (opts.history) scanHistory(root, ctx, opts.history);

  const facts = collectFacts(root, opts, contentRules);
  const report = finalizeReport({
    stats: ctx.stats,
    contentRules,
    opts,
    facts,
    scanErrors: ctx.scanErrors,
    treeCounters: ctx.treeCounters,
    historyInfo: ctx.historyInfo,
    suppressed: ctx.suppressed,
    privateTokenCount: opts.privateTokens.length,
  });

  process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderMarkdown(report));
  if (report.errors.length > 0) return EXIT_ERROR;
  if (report.summary.totalFindings > 0 && !opts.reportOnly) return EXIT_FINDINGS;
  return EXIT_CLEAN;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  const code = error && typeof error.code === 'string' ? ` (${error.code})` : '';
  process.stderr.write(`privacy-scan: failed to complete${code}\n`);
  process.exitCode = EXIT_ERROR;
}
