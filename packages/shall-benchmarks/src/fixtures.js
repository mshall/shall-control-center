// shall-benchmarks — executable benchmark fixtures, Node.js first (spec §70).
// A fixture is a real coding task with executable checks: the model's answer is
// extracted, written to a temp directory and actually run by Node.js. No
// self-assessed scores — a check either passes in a real process or it fails
// (§163: evidence before completion; §62: this produces 'verified' evidence).

export const NODEJS_FIXTURES = [
  {
    name: 'node-rest-api',
    version: '1.0.1',
    techCategory: 'nodejs_rest_api',
    timeoutMs: 15_000,
    prompt: [
      'Write a complete, runnable Node.js script (CommonJS, no external dependencies) that:',
      '1. Creates an HTTP server on port 0 using the built-in node:http module.',
      '2. Handles GET /sum?a=<n>&b=<n> returning JSON {"sum": a+b}.',
      '3. Returns HTTP 400 with JSON {"error":"invalid"} when a or b is not a number.',
      '4. Exports the server via module.exports and starts listening only when run directly (require.main === module).',
      'Output ONLY the JavaScript code in a single code block.',
    ].join('\n'),
    entry: 'index.js',
    checks: [
      {
        id: 'module_loads',
        description: 'module loads without side effects',
        run: `const srv = require('./index.js'); if (typeof srv !== 'object' || srv === null) process.exit(1);`,
      },
      {
        id: 'sum_endpoint',
        description: 'GET /sum returns correct JSON sum',
        run: `
          const srv = require('./index.js');
          const server = srv.listen ? srv : (srv.server ?? srv);
          server.listen(0, async () => {
            const port = server.address().port;
            try {
              const r = await fetch('http://127.0.0.1:' + port + '/sum?a=7&b=5');
              const j = await r.json();
              process.exit(j.sum === 12 ? 0 : 1);
            } catch { process.exit(1); }
          });`,
      },
      {
        id: 'validation_400',
        description: 'invalid params → HTTP 400',
        run: `
          const srv = require('./index.js');
          const server = srv.listen ? srv : (srv.server ?? srv);
          server.listen(0, async () => {
            const port = server.address().port;
            try {
              const r = await fetch('http://127.0.0.1:' + port + '/sum?a=x&b=5');
              process.exit(r.status === 400 ? 0 : 1);
            } catch { process.exit(1); }
          });`,
      },
    ],
  },
  {
    name: 'node-async-streams',
    version: '1.0.1',
    techCategory: 'nodejs_streams_async',
    timeoutMs: 15_000,
    prompt: [
      'Write a complete, runnable Node.js script (CommonJS, no external dependencies) that exports an async function `pipeline(lines)` exactly like this: `module.exports = { pipeline };`.',
      '`pipeline(lines)` takes an array of strings, uses node:stream Transform streams (no arrays push through manually — real streams) to:',
      '1. filter out empty lines, 2. trim each line, 3. uppercase each line, 4. join results with "\\n" and return the string.',
      'Output ONLY the JavaScript code in a single code block.',
    ].join('\n'),
    entry: 'index.js',
    checks: [
      {
        id: 'pipeline_result',
        description: 'pipeline transforms input correctly',
        run: `
          const { pipeline } = require('./index.js');
          pipeline([' a ', '', 'b', '  ', ' c ']).then((out) => {
            process.exit(out === 'A\\nB\\nC' ? 0 : 1);
          }).catch(() => process.exit(1));`,
      },
      {
        id: 'uses_streams',
        description: 'implementation uses node:stream',
        run: `
          const src = require('node:fs').readFileSync('./index.js', 'utf8');
          process.exit(/require\\(['"]node:stream['"]\\)|from ['"]node:stream['"]/.test(src) ? 0 : 1);`,
      },
    ],
  },
  {
    name: 'node-worker-threads',
    version: '1.0.1',
    techCategory: 'nodejs_worker_threads',
    timeoutMs: 15_000,
    prompt: [
      'Write a complete, runnable Node.js script (CommonJS, no external dependencies) that exports an async function `sumPrimes(limit)` exactly like this: `module.exports = { sumPrimes };`.',
      '`sumPrimes(limit)` computes the sum of all primes <= limit using a node:worker_threads Worker (inline via eval:true) so the main thread is never blocked.',
      'Output ONLY the JavaScript code in a single code block.',
    ].join('\n'),
    entry: 'index.js',
    checks: [
      {
        id: 'sum_primes_correct',
        description: 'sumPrimes(100) === 1060',
        run: `
          const { sumPrimes } = require('./index.js');
          sumPrimes(100).then((n) => process.exit(n === 1060 ? 0 : 1)).catch(() => process.exit(1));`,
      },
      {
        id: 'uses_worker_threads',
        description: 'implementation uses node:worker_threads',
        run: `
          const src = require('node:fs').readFileSync('./index.js', 'utf8');
          process.exit(/worker_threads/.test(src) ? 0 : 1);`,
      },
    ],
  },
];

/** Extract the first fenced code block (or raw JS-looking text) from a model response. */
export function extractCode(response) {
  if (!response) return null;
  const fence = response.match(/```(?:javascript|js|node)?\s*\n([\s\S]*?)```/);
  if (fence) return fence[1].trim();
  if (/require\(|module\.exports|import /.test(response)) return response.trim();
  return null;
}
