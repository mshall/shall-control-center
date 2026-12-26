import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const root = process.argv[2];
const files = [
  'packages/shall-product/src/localModelTaskRouter.js',
  'packages/shall-product/test/localModelTaskRouter.test.js',
];
const srcPath = files[0];
const source = readFileSync(`${root}/${srcPath}`, 'utf8');
let commit = null;
try {
  commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  commit = null;
}

const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
const patternChecks = {
  ambientClock: [/Date\.now/, /new\s+Date\b/, /performance\.now/],
  randomness: [/Math\.random/],
  timers: [/setTimeout/, /setInterval/, /setImmediate/, /queueMicrotask/],
  filesystem: [/from\s+'node:fs'/, /\breadFileSync\b/, /\bwriteFileSync\b/, /\bappendFileSync\b/],
  network: [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /from\s+'node:(?:net|http|https|dns)'/],
  processApi: [/\bprocess\./, /child_process/, /\bexecFileSync\b/, /\bspawnSync\b/, /\brequire\s*\(/],
};
const forbiddenHits = {};
for (const [name, patterns] of Object.entries(patternChecks)) {
  const hits = [];
  for (const pattern of patterns) {
    const count = (source.match(new RegExp(pattern.source, 'g')) ?? []).length;
    if (count > 0) hits.push({ pattern: pattern.source, count });
  }
  if (hits.length > 0) forbiddenHits[name] = hits;
}
const hasImport = /^import\s/m.test(source);
const json = {
  schema: 'w866.device-b-local-model-task-router.purity-static.v1',
  generatedAt: new Date().toISOString(),
  commit,
  files: files.map((file) => {
    const text = readFileSync(`${root}/${file}`, 'utf8');
    return {
      file,
      bytes: Buffer.byteLength(text),
      lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0),
      sha256: createHash('sha256').update(text).digest('hex'),
    };
  }),
  sourceImports: imports,
  forbiddenHits,
  checks: {
    importsOnlyPureSiblings: hasImport
      && imports.length > 0
      && imports.every((value) => value === './localModelConcurrencyPolicy.js' || value === './localModelQualityLedger.js'),
    noAmbientClock: !(forbiddenHits.ambientClock),
    noRandomness: !(forbiddenHits.randomness),
    noTimers: !(forbiddenHits.timers),
    noFilesystem: !(forbiddenHits.filesystem),
    noNetwork: !(forbiddenHits.network),
    noProcessApi: !(forbiddenHits.processApi),
    declaredAdvisoryOnly: /advisoryOnly:\s*true/.test(source),
    declaredSideEffectsFalse: /sideEffects:\s*false/.test(source),
    declaredPerformsModelCallsFalse: /performsModelCalls:\s*false/.test(source),
    declaredSpawnsWorkersFalse: /spawnsWorkers:\s*false/.test(source),
  },
};
process.stdout.write(`${JSON.stringify(json, null, 2)}\n`);
