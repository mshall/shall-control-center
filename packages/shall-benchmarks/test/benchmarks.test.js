import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openStore, migrate } from '@shall/shall-store';
import { NODEJS_FIXTURES, extractCode, runCheck, runFixture, runSuite, recordSuiteResult } from '../src/index.js';

test('fixtures are Node.js-first per spec §70', () => {
  assert.ok(NODEJS_FIXTURES.length >= 3);
  for (const f of NODEJS_FIXTURES) {
    assert.match(f.techCategory, /^nodejs_/);
    assert.ok(f.prompt.includes('Node.js'));
    assert.ok(f.checks.length >= 2);
    assert.ok(f.timeoutMs > 0);
  }
});

test('extractCode handles fenced blocks, bare code, and non-code', () => {
  assert.equal(extractCode('Here:\n```js\nconst a = 1;\n```'), 'const a = 1;');
  assert.equal(extractCode('module.exports = 1;'), 'module.exports = 1;');
  assert.equal(extractCode('I cannot do that.'), null);
});

test('runCheck executes code in a real Node process', async () => {
  const pass = await runCheck({ code: 'module.exports = 42;', entry: 'index.js', timeoutMs: 5000,
    check: { id: 'c1', run: `if (require('./index.js') === 42) process.exit(0); process.exit(1);` } });
  assert.equal(pass.pass, true);
  const fail = await runCheck({ code: 'syntax error !!!', entry: 'index.js', timeoutMs: 5000,
    check: { id: 'c2', run: `require('./index.js');` } });
  assert.equal(fail.pass, false);
});

test('runFixture scores a correct model answer end-to-end', async () => {
  const correctCode = `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/sum') {
        const a = Number(u.searchParams.get('a')), b = Number(u.searchParams.get('b'));
        if (Number.isNaN(a) || Number.isNaN(b)) { res.writeHead(400, {'content-type':'application/json'}); return res.end('{"error":"invalid"}'); }
        res.writeHead(200, {'content-type':'application/json'}); return res.end(JSON.stringify({sum: a+b}));
      }
      res.writeHead(404); res.end();
    });
    module.exports = server;
    if (require.main === module) server.listen(0);
  `;
  const stubClient = { generate: async () => ({ response: '```js\n' + correctCode + '\n```', eval_count: 100, eval_duration: 2e9, prompt_eval_count: 50 }) };
  const r = await runFixture({ fixture: NODEJS_FIXTURES[0], model: 'stub', client: stubClient });
  assert.equal(r.score, 100);
  assert.equal(r.checks.every((c) => c.pass), true);
  assert.equal(r.perf.tokensPerSecond, 50);
  assert.equal(r.failure, null);
});

test('node REST checks bind 127.0.0.1 so an ephemeral port cannot alias a foreign listener', async () => {
  const listening = NODEJS_FIXTURES[0].checks.filter((c) => /\.listen\(/.test(c.run));
  assert.ok(listening.length >= 2);
  for (const c of listening) {
    assert.match(c.run, /server\.listen\(0, '127\.0\.0\.1',/, `${c.id} must bind loopback explicitly`);
  }

  // Deterministic reproduction of the collision observed under parallel load:
  // a local 127.0.0.1 service already owns a port that a wildcard (::)
  // listen(0) can be handed on macOS. IPv4 loopback traffic then goes to the
  // foreign listener, not to the benchmark checker's server.
  const foreign = createServer((req, res) => { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('Not authorized'); });
  await new Promise((resolve, reject) => { foreign.once('error', reject); foreign.listen(0, '127.0.0.1', resolve); });
  const port = foreign.address().port;
  try {
    const wildcard = createServer((req, res) => { res.writeHead(400); res.end(); });
    try {
      const aliased = await new Promise((resolve, reject) => {
        wildcard.once('error', (err) => (err.code === 'EADDRINUSE' ? resolve(false) : reject(err)));
        wildcard.listen(port, () => resolve(true));
      });
      if (aliased) {
        // macOS permits the duplicate wildcard bind; the 127.0.0.1 fetch is
        // routed to the pre-existing IPv4 loopback listener.
        const res = await fetch(`http://127.0.0.1:${port}/sum?a=x&b=5`);
        assert.equal(res.status, 403);
        assert.equal(await res.text(), 'Not authorized');
      }
    } finally {
      if (wildcard.listening) await new Promise((resolve) => wildcard.close(resolve));
    }

    // Explicit loopback binding refuses the already-owned port, which is why
    // the fixtures' `listen(0, '127.0.0.1')` cannot be handed this collision.
    const refused = await new Promise((resolve, reject) => {
      const s = createServer();
      s.once('error', (err) => (err.code === 'EADDRINUSE' ? resolve(true) : reject(err)));
      s.listen(port, '127.0.0.1', () => s.close(() => resolve(false)));
    });
    assert.equal(refused, true, 'a 127.0.0.1 bind of a foreign-owned port must be refused');
  } finally {
    foreign.closeAllConnections?.();
    await new Promise((resolve) => foreign.close(resolve));
  }
});

test('runFixture scores zero when no code is extractable', async () => {
  const stubClient = { generate: async () => ({ response: 'Sorry, I refuse.' }) };
  const r = await runFixture({ fixture: NODEJS_FIXTURES[0], model: 'stub', client: stubClient });
  assert.equal(r.score, 0);
  assert.match(r.failure, /no extractable code/);
});

test('suite results persist as verified evidence in the canonical store', async () => {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m1','ollama','stub:1b','benchmarking')").run();
  const stubClient = { generate: async () => ({ response: 'I do not know.' }) };
  const suite = await runSuite({ fixtures: NODEJS_FIXTURES.slice(0, 2), model: 'stub:1b', client: stubClient });
  assert.equal(suite.total, 0);
  const { recorded } = recordSuiteResult(db, { suite, modelId: 'm1' });
  assert.equal(recorded, 2);
  const runs = db.prepare('SELECT * FROM benchmark_runs WHERE model_id=?').all('m1');
  assert.equal(runs.length, 2);
  assert.equal(runs[0].status, 'completed');
  const defs = db.prepare('SELECT * FROM benchmark_definitions').all();
  assert.equal(defs.length, 2);
  // idempotent definitions on re-record
  const again = await runSuite({ fixtures: NODEJS_FIXTURES.slice(0, 1), model: 'stub:1b', client: stubClient });
  recordSuiteResult(db, { suite: again, modelId: 'm1' });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM benchmark_definitions').get().c, 2);
});

// --- §71 Python fixtures + catalog -----------------------------------------
import { PYTHON_FIXTURES, BENCHMARK_CATALOG } from '../src/index.js';

test('python fixtures follow the executable-check contract (§71)', () => {
  assert.ok(PYTHON_FIXTURES.length >= 3);
  for (const f of PYTHON_FIXTURES) {
    assert.match(f.techCategory, /^python_/);
    assert.equal(f.runtime, 'python');
    assert.ok(f.prompt.includes('Python'));
    assert.ok(f.checks.length >= 2);
  }
});

test('catalog covers §71 categories with honest toolchain status', () => {
  const runtimes = BENCHMARK_CATALOG.map((c) => c.runtime);
  for (const rt of ['node', 'python', 'java', 'go', 'dotnet']) assert.ok(runtimes.includes(rt), rt);
  for (const c of BENCHMARK_CATALOG) {
    assert.ok(['runnable', 'toolchain_missing', 'toolchain_unusable'].includes(c.status));
    assert.ok(c.evidence.length > 10);
  }
});

test('extractCode handles python fences and bare python', () => {
  assert.equal(extractCode('```python\nx = 1\n```', 'python'), 'x = 1;'.replace(';', ''));
  assert.equal(extractCode('def f():\n    return 1', 'python'), 'def f():\n    return 1');
  assert.equal(extractCode('no code here', 'python'), null);
});

test('runCheck executes python checks in a real python3 process', async () => {
  const pass = await runCheck({ code: 'VALUE = 42', entry: 'solution.py', timeoutMs: 5000, runtime: 'python',
    check: { id: 'p1', run: `import importlib.util as u\ns=u.spec_from_file_location('solution','solution.py'); m=u.module_from_spec(s); s.loader.exec_module(m)\nassert m.VALUE == 42` } });
  assert.equal(pass.pass, true, pass.error);
  const fail = await runCheck({ code: 'def broken(:', entry: 'solution.py', timeoutMs: 5000, runtime: 'python',
    check: { id: 'p2', run: `import importlib.util as u\ns=u.spec_from_file_location('solution','solution.py'); m=u.module_from_spec(s); s.loader.exec_module(m)` } });
  assert.equal(fail.pass, false);
});

test('runFixture scores a correct python answer end-to-end', async () => {
  const correct = `
import asyncio

async def _sq(x):
    return x * x

async def square_all(items):
    return list(await asyncio.gather(*(_sq(i) for i in items)))
`;
  const stub = { generate: async () => ({ response: '```python\n' + correct + '\n```', eval_count: 10, eval_duration: 1e9 }) };
  const fx = PYTHON_FIXTURES.find((f) => f.name === 'python-asyncio');
  const r = await runFixture({ fixture: fx, model: 'stub', client: stub });
  assert.equal(r.score, 100, JSON.stringify(r.checks));
});
