import { test } from 'node:test';
import assert from 'node:assert/strict';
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
