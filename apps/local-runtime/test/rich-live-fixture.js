// V7-A1-06 (SW-586) — disposable, synthetic rich-response fixture.
//
// No owner data, no credentials, no third-party fetch. Every string here is
// deterministic and invented for the live rich-rendering verification. The
// fixture is seeded through the real HTTP API into an in-memory (or temp-file)
// SQLite runtime; the real v3 client then fetches it through the real routes.

export const RICH_FIXTURE = Object.freeze({
  projectName: 'SW-586 Synthetic Rich Fixture',
  workspaceName: 'SW-586 Synthetic Workspace',
  conversationTitle: 'Rich responses — synthetic readout',
  messages: Object.freeze([
    Object.freeze({
      id: 'rich_fx_en_main',
      title: 'EN release readout',
      prompt: 'Show the synthetic release readout with a list, tables, bidi and code.',
      output: [
        '## Release readout — rich responses on by default',
        '',
        'Every model response now renders through the **shared rich renderer**: streaming snapshots, resumed sessions, historical conversations and the 360 px phone layout. Copy and export keep the *original Markdown* byte for byte.',
        '',
        '### What shipped',
        '',
        '- Render: one deterministic parser and renderer for every provider.',
        '- Preserve: **Table / Original** toggle remembers your choice on this device.',
        '- Verify: desktop, phone, light, dark, Arabic and 200% zoom.',
        '- Stream: partial fences are safe and unchanged polls never rebuild the transcript.',
        '',
        '### Checks',
        '',
        '| Check | Result | Score |',
        '| --- | --- | ---: |',
        '| Desktop layout | No clipping, 0 px page overflow | 100 |',
        '| Arabic and English bidi | Exact strings preserved | 98.5 |',
        '| Long table scroll | Sticky header, wrapped cells | 99.25 |',
        '',
        '### Compact steps',
        '',
        '1. Parse the response once.',
        '2. Derive rows and columns only from the source.',
        '3. Keep the reader’s scroll position while streaming.',
        '',
        '### Comparison',
        '',
        '- **Local lane**',
        '  - Cost: $0',
        '  - Latency: 120 ms',
        '  - Notes: No network call',
        '- **Cloud lane**',
        '  - Cost: $12.50',
        '  - Latency: 2 s',
        '- **Hybrid lane**',
        '  - Cost: $4',
        '  - Latency: 480 ms',
        '  - Notes: Cache hit',
        '',
        '### Sign-off checklist',
        '',
        '- [x] Desktop light and dark',
        '- [x] Phone 390 px',
        '- [ ] Screen-reader pass',
        '',
        '### Key labels (flat)',
        '',
        '- Latency: 120 ms',
        '- Reliability: 99.9%',
        '- Region: Dubai',
        '- Owner: release-captain@example.invalid',
        '',
        '### Mixed direction',
        '',
        'تم دمج PR #128 في release/v2.4 — نجح 47/50 اختبارًا (94%)، والمتبقي ٣.',
        '',
        'DeepSeek خلّص الخطوة ٢ من ٥ في src/app.ts، والتكلفة USD 12.50.',
        '',
        'Reviewed 2026-12-24 at 18:00 GST: src/app.ts is 47/50 ready (94%).',
        '',
        '> [!WARNING]',
        '> Treat every rendered response as untrusted content: raw HTML stays escaped and links stay on the http/https/mailto allow-list.',
        '',
        '```js',
        "const { html } = renderRichResponse(markdown, { blockIdPrefix: 'msg-release-readout' });",
        "document.querySelector('.rich-response').innerHTML = html;",
        '```',
        '',
        ':::details[Open the verification ledger]',
        'The ledger is a native `<details>` element. Raw HTML in Markdown is still escaped text.',
        ':::',
        '',
        '#### Long table (12 rows)',
        '',
        '| Step | Output | Notes |',
        '| --- | --- | --- |',
        '| 01 | Parser | Headings, lists, tables, code, callouts |',
        '| 02 | Derive | Lists become accessible tables without inventing columns |',
        '| 03 | Bidi | First-strong direction per block, `<bdi>` isolation |',
        '| 04 | Preferences | Table / Original is remembered in localStorage |',
        '| 05 | CSS | Logical properties only; no physical left/right |',
        '| 06 | Phone | Rows stack into labelled cards at 680 px |',
        '| 07 | Streaming | Partial chunks replace the previous snapshot |',
        '| 08 | Copy | TSV table copy excludes button chrome |',
        '| 09 | Export | Original Markdown stays byte-exact |',
        '| 10 | Theme | Light, dark, midnight and high contrast |',
        '| 11 | Focus | Toggle, copy and expand remain keyboard reachable |',
        '| 12 | Safety | No approval or submit control is emitted |',
        '',
      ].join('\n'),
    }),
    Object.freeze({
      id: 'rich_fx_ar_main',
      title: 'AR تشغيل تجريبي',
      prompt: 'اعرض الملخص التجريبي بالعربية مع جدول وقائمة ومثال كود.',
      output: [
        '## ملخص التشغيل — العربية أولًا',
        '',
        'تم دمج PR #128 في release/v2.4 — نجح 47/50 اختبارًا (94%)، والمتبقي ٣.',
        '',
        'راجع 2026-12-24 المسار src/app.ts: النسبة 47/50 (94%)، والتكلفة $12.50.',
        '',
        '- الخطوة الأولى: التوجيه حسب لغة النص.',
        '- الخطوة الثانية: عزل الأسماء والروابط مثل أحمد وليلى داخل النص.',
        '- الخطوة الثالثة: الحفاظ على النص الأصلي حرفيًا عند النسخ.',
        '',
        '| الفحص | النتيجة | الدرجة |',
        '| --- | --- | ---: |',
        '| الاتجاه | النص العربي يبدأ من اليمين | 100 |',
        '| الكود | `npm run test` يبقى من اليسار إلى اليمين | 99.5 |',
        '| الجوال | لا قصّ ولا تمرير أفقي للصفحة | 98 |',
        '',
        '> [!NOTE]',
        '> لا يوجد استدعاء نموذج إضافي لهذه المعالجة.',
        '',
      ].join('\n'),
    }),
  ]),
});

// Small deterministic chunk list used to prove partial Markdown is rendered
// safely (an unclosed fence is valid, streaming-safe content).
export const RICH_STREAM_FIXTURE = Object.freeze({
  id: 'rich_fx_stream',
  title: 'Streaming snapshot',
  prompt: 'Stream a synthetic markdown response one chunk at a time.',
  chunks: Object.freeze([
    '## Streaming snapshot\n\nFirst chunk still arriving…',
    '## Streaming snapshot\n\nFirst chunk still arriving…\n\n```js\nconst value = 1;',
    '## Streaming snapshot\n\nFirst chunk still arriving…\n\n```js\nconst value = 1;\nconsole.log(value);\n```\n\n- Partial fence closed safely.\n- No duplicated rows.',
  ]),
});

export async function seedRichFixture({ app, db, bootstrap, messages = RICH_FIXTURE.messages, now = () => new Date().toISOString() }) {
  if (!app || typeof app.request !== 'function') throw new TypeError('seedRichFixture requires the Hono app');
  if (!db) throw new TypeError('seedRichFixture requires the runtime db');
  if (!bootstrap) throw new TypeError('seedRichFixture requires runtime.bootstrap');

  const call = async (method, path, body) => {
    const res = await app.request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed = null; try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };

  const workspace = await call('POST', '/api/v1/workspaces', { name: RICH_FIXTURE.workspaceName });
  const workspaceId = workspace.status < 400 && workspace.body?.workspace?.id ? workspace.body.workspace.id : bootstrap.workspaceId;

  const projectRes = await call('POST', '/api/v1/projects', { name: RICH_FIXTURE.projectName, workspaceId });
  if (projectRes.status >= 400) throw new Error(`fixture project failed: ${projectRes.status} ${JSON.stringify(projectRes.body)}`);
  const projectId = projectRes.body.project.id;

  const convRes = await call('POST', '/api/v1/conversations', { projectId, title: RICH_FIXTURE.conversationTitle });
  if (convRes.status >= 400) throw new Error(`fixture conversation failed: ${convRes.status} ${JSON.stringify(convRes.body)}`);
  const conversationId = convRes.body.id;

  const seeded = [];
  for (const message of messages) {
    const created = await call('POST', '/api/v1/prompts', {
      projectId, conversationId, promptText: message.prompt, title: message.title,
      mode: 'execute', priority: 'medium', queueOnly: true,
    });
    if (created.status >= 400) throw new Error(`fixture prompt failed: ${created.status} ${JSON.stringify(created.body)}`);
    const id = created.body.id;
    const stamp = now();
    db.prepare(`UPDATE prompt_runs SET status='completed', output_text=?, model=?, provider=?, completed_at=? WHERE id=? AND project_id=?`)
      .run(message.output, 'synthetic-local-fixture', 'synthetic-fixture', stamp, id, projectId);
    seeded.push({ id, title: message.title, output: message.output });
  }

  return { workspaceId, projectId, conversationId, seeded };
}

export async function addStreamingPrompt({ app, db, bootstrap, projectId, conversationId, fixture = RICH_STREAM_FIXTURE }) {
  const res = await app.request('http://localhost/api/v1/prompts', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId, conversationId, promptText: fixture.prompt, title: fixture.title, mode: 'execute', priority: 'medium' }),
  });
  const text = await res.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (res.status >= 400) throw new Error(`streaming prompt failed: ${res.status} ${JSON.stringify(body)}`);
  const id = body.id;
  db.prepare(`UPDATE prompt_runs SET status='running', output_text=?, started_at=? WHERE id=? AND project_id=?`)
    .run(fixture.chunks[0], new Date().toISOString(), id, projectId);
  return { id, conversationId, projectId, fixture };
}
