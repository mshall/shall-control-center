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
        // Bind the checker's own listener to 127.0.0.1 explicitly. On macOS a
        // wildcard (::) listen(0) can be handed a port already held by a local
        // 127.0.0.1 listener (e.g. a desktop app's automation server), and the
        // subsequent fetch would then reach that foreign service instead.
        run: `
          const srv = require('./index.js');
          const server = srv.listen ? srv : (srv.server ?? srv);
          server.listen(0, '127.0.0.1', async () => {
            const port = server.address().port;
            try {
              const r = await fetch('http://127.0.0.1:' + port + '/sum?a=7&b=5');
              const j = await r.json();
              process.exit(j.sum === 12 ? 0 : 1);
            } catch (e) { console.error(e); process.exit(1); }
          });`,
      },
      {
        id: 'validation_400',
        description: 'invalid params → HTTP 400',
        run: `
          const srv = require('./index.js');
          const server = srv.listen ? srv : (srv.server ?? srv);
          server.listen(0, '127.0.0.1', async () => {
            const port = server.address().port;
            try {
              const r = await fetch('http://127.0.0.1:' + port + '/sum?a=x&b=5');
              process.exit(r.status === 400 ? 0 : 1);
            } catch (e) { console.error(e); process.exit(1); }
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

// ---------------------------------------------------------------------------
// Python fixtures (spec §71 "Python" category) — stdlib-only so checks run
// with the system python3, no dependency installs, $0 spend preserved.
// ---------------------------------------------------------------------------

export const PYTHON_FIXTURES = [
  {
    name: 'python-http-server',
    version: '1.0.0',
    techCategory: 'python_http_server',
    runtime: 'python',
    timeoutMs: 15_000,
    prompt: [
      'Write a complete, runnable Python 3 module (standard library only, no third-party packages) that:',
      '1. Defines `create_server()` which returns a configured `http.server.HTTPServer` bound to port 0.',
      '2. The server handles GET /add?a=<n>&b=<n> returning JSON {"sum": a+b} with content-type application/json.',
      '3. Returns HTTP 400 with JSON {"error":"invalid"} when a or b is not a number.',
      '4. Imports the module must NOT start serving; serving starts only under `if __name__ == "__main__":`.',
      'Output ONLY the Python code in a single code block.',
    ].join('\n'),
    entry: 'solution.py',
    checks: [
      {
        id: 'module_imports',
        description: 'module imports without side effects',
        run: `import importlib.util as u
s = u.spec_from_file_location('solution', 'solution.py'); m = u.module_from_spec(s); s.loader.exec_module(m)
assert callable(m.create_server)`,
      },
      {
        id: 'add_endpoint',
        description: 'GET /add returns correct JSON sum',
        run: `import importlib.util as u, threading, json, urllib.request
s = u.spec_from_file_location('solution', 'solution.py'); m = u.module_from_spec(s); s.loader.exec_module(m)
srv = m.create_server(); threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]
with urllib.request.urlopen(f'http://127.0.0.1:{port}/add?a=7&b=5') as r:
    assert json.loads(r.read())['sum'] == 12
srv.shutdown()`,
      },
      {
        id: 'validation_400',
        description: 'invalid params → HTTP 400',
        run: `import importlib.util as u, threading, urllib.request, urllib.error
s = u.spec_from_file_location('solution', 'solution.py'); m = u.module_from_spec(s); s.loader.exec_module(m)
srv = m.create_server(); threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]
try:
    urllib.request.urlopen(f'http://127.0.0.1:{port}/add?a=x&b=5')
    raise SystemExit(1)
except urllib.error.HTTPError as e:
    assert e.code == 400, e.code
srv.shutdown()`,
      },
    ],
  },
  {
    name: 'python-asyncio',
    version: '1.0.0',
    techCategory: 'python_asyncio',
    runtime: 'python',
    timeoutMs: 15_000,
    prompt: [
      'Write a complete, runnable Python 3 module (standard library only) that exports an async function `square_all(items)`.',
      '`square_all(items)` takes a list of ints and returns their squares, computing each square inside an `async def` helper',
      'and combining them with `asyncio.gather` so they run concurrently. Order must be preserved.',
      'Output ONLY the Python code in a single code block.',
    ].join('\n'),
    entry: 'solution.py',
    checks: [
      {
        id: 'squares_correct',
        description: 'square_all returns squares in order',
        run: `import importlib.util as u, asyncio
s = u.spec_from_file_location('solution', 'solution.py'); m = u.module_from_spec(s); s.loader.exec_module(m)
assert asyncio.run(m.square_all([1, 2, 3, 4])) == [1, 4, 9, 16]`,
      },
      {
        id: 'uses_asyncio_gather',
        description: 'implementation uses asyncio.gather',
        run: `src = open('solution.py').read()
assert 'asyncio' in src and 'gather' in src`,
      },
    ],
  },
  {
    name: 'python-sqlite',
    version: '1.0.0',
    techCategory: 'python_sqlite',
    runtime: 'python',
    timeoutMs: 15_000,
    prompt: [
      'Write a complete, runnable Python 3 module (standard library only) using `sqlite3` that exports:',
      '1. `init(db_path)` — creates a `users` table (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE).',
      '2. `add_user(db_path, name)` — inserts a user using a PARAMETERIZED query (never string formatting of values).',
      '3. `list_users(db_path)` — returns all names sorted alphabetically as a list of strings.',
      'Output ONLY the Python code in a single code block.',
    ].join('\n'),
    entry: 'solution.py',
    checks: [
      {
        id: 'crud_works',
        description: 'init/add/list round-trip works',
        run: `import importlib.util as u, tempfile, os
s = u.spec_from_file_location('solution', 'solution.py'); m = u.module_from_spec(s); s.loader.exec_module(m)
p = os.path.join(tempfile.mkdtemp(), 't.db')
m.init(p); m.add_user(p, 'zoe'); m.add_user(p, 'amy')
assert m.list_users(p) == ['amy', 'zoe']`,
      },
      {
        id: 'parameterized',
        description: 'insert is parameterized (no f-string/% formatting of values)',
        run: `import re
src = open('solution.py').read()
assert re.search(r'execute\\([^)]*\\?', src) or re.search(r'execute\\([^)]*:', src), 'no parameter placeholder found'
assert not re.search(r"execute\\(\\s*f['\"]", src), 'f-string in execute'`,
      },
    ],
  },
];

export const GO_FIXTURES = [
  {
    name: 'go-http-server',
    version: '1.0.0',
    techCategory: 'go_http_services',
    runtime: 'go',
    timeoutMs: 60_000,
    prompt: [
      'Write a complete Go source file (package main, standard library only, NO external modules) that:',
      '1. Exports a function `SumHandler(w http.ResponseWriter, r *http.Request)` (import "net/http").',
      '2. It reads query params a and b as integers and writes JSON {"sum": a+b} with content-type application/json.',
      '3. When a or b is missing or not an integer it responds with HTTP 400 and JSON {"error":"invalid"}.',
      '4. The file must NOT declare `func main()` — a test harness provides it.',
      'Output ONLY the Go code in a single code block.',
    ].join('\n'),
    entry: 'solution.go',
    checks: [
      {
        id: 'compiles',
        description: 'package compiles and handler exists',
        run: `package main

func main() { var _ = SumHandler }
`,
      },
      {
        id: 'sum_correct',
        description: 'GET ?a=7&b=5 returns {"sum":12}',
        run: `package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
)

func main() {
	srv := httptest.NewServer(http.HandlerFunc(SumHandler))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "?a=7&b=5")
	if err != nil { os.Exit(1) }
	defer resp.Body.Close()
	var body map[string]int
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil { os.Exit(1) }
	if body["sum"] != 12 { os.Exit(1) }
}
`,
      },
      {
        id: 'validation_400',
        description: 'invalid param → HTTP 400',
        run: `package main

import (
	"net/http"
	"net/http/httptest"
	"os"
)

func main() {
	srv := httptest.NewServer(http.HandlerFunc(SumHandler))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "?a=x&b=5")
	if err != nil { os.Exit(1) }
	defer resp.Body.Close()
	if resp.StatusCode != 400 { os.Exit(1) }
}
`,
      },
    ],
  },
  {
    name: 'go-concurrency',
    version: '1.0.0',
    techCategory: 'go_concurrency',
    runtime: 'go',
    timeoutMs: 60_000,
    prompt: [
      'Write a complete Go source file (package main, standard library only) that:',
      '1. Exports `SquareAll(items []int) []int` returning the squares of the input in the SAME order.',
      '2. Each square must be computed in its own goroutine, coordinated with sync.WaitGroup (and/or channels).',
      '3. The file must NOT declare `func main()` — a test harness provides it.',
      'Output ONLY the Go code in a single code block.',
    ].join('\n'),
    entry: 'solution.go',
    checks: [
      {
        id: 'squares_correct',
        description: 'SquareAll returns squares in order',
        run: `package main

import "os"

func main() {
	got := SquareAll([]int{1, 2, 3, 4})
	want := []int{1, 4, 9, 16}
	if len(got) != len(want) { os.Exit(1) }
	for i := range want { if got[i] != want[i] { os.Exit(1) } }
}
`,
      },
      {
        id: 'uses_goroutines',
        description: 'implementation uses goroutines',
        run: `package main

import (
	"os"
	"strings"
)

func main() {
	src, err := os.ReadFile("solution.go")
	if err != nil { os.Exit(1) }
	if !strings.Contains(string(src), "go func") && !strings.Contains(string(src), "go sq") && !strings.Contains(string(src), "go square") {
		os.Exit(1)
	}
}
`,
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// §71 extensible catalog registry. Every category from the spec is listed
// with its local toolchain status — a category is only 'runnable' when its
// toolchain was verified on this machine (evidence before completion, §163).
// ---------------------------------------------------------------------------

export const BENCHMARK_CATALOG = [
  { runtime: 'node', techCategories: NODEJS_FIXTURES.map((f) => f.techCategory), status: 'runnable', evidence: 'node ' + process.version + ' executes checks in real child processes' },
  { runtime: 'python', techCategories: PYTHON_FIXTURES.map((f) => f.techCategory), status: 'runnable', evidence: 'python3 (3.12.16 managed / 3.9.6 system) executes checks in real child processes' },
  { runtime: 'go', techCategories: GO_FIXTURES.map((f) => f.techCategory), status: 'runnable', evidence: 'go1.27.4 darwin/arm64 user-space toolchain (installed 2026-11-27, offline module cache) executes checks in real child processes' },
  { runtime: 'java', techCategories: ['java', 'spring_boot', 'spring_security', 'hibernate', 'jpa', 'maven', 'gradle', 'junit', 'mockito', 'concurrency', 'jvm_performance'], status: 'toolchain_unusable', evidence: '/usr/bin/java present but JDK is x86_64 on arm64 host — "Bad CPU type in executable" (verified 2026-11-26); install arm64 JDK to enable' },
  { runtime: 'dotnet', techCategories: ['dotnet', 'aspnet', 'csharp', 'entity_framework'], status: 'toolchain_missing', evidence: 'dotnet not installed — install user-space .NET SDK to enable' },
];

/**
 * Remove a `func main()` from a Go solution (brace-balanced). Benchmark
 * harnesses provide their own main; models habitually append an example one
 * even when told not to — dropping it measures the requested work, not the
 * model's reading comprehension.
 */
export function stripGoMain(code) {
  const start = code.search(/func\s+main\s*\(\s*\)\s*\{/);
  if (start === -1) return code;
  let depth = 0;
  let i = code.indexOf('{', start);
  for (; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return (code.slice(0, start) + code.slice(i)).trim();
}

/** Extract the first fenced code block (or raw code-looking text) from a model response. */
export function extractCode(response, lang = 'node') {
  if (!response) return null;
  const fence = response.match(/```(?:javascript|js|node|python|py|go|golang)?\s*\n([\s\S]*?)```/);
  if (fence) return fence[1].trim();
  if (lang === 'go') {
    if (/^\s*package main/m.test(response)) {
      // Strip stray fence markers if the model wrapped raw code anyway.
      return response.replace(/```(?:go|golang)?/g, '').trim();
    }
    return null;
  }
  if (lang === 'python') {
    if (/^\s*(import |from |def |class )/m.test(response)) return response.trim();
    return null;
  }
  if (/require\(|module\.exports|import /.test(response)) return response.trim();
  return null;
}
