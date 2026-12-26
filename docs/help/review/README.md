# Help critical-article human review kit (D-02 review prep)

Status: **human review pending** — `reviewed:false`, all 18 `criticalSafety` articles keep
`verifiedAt:null` and `verifiedBaseline:null`. This folder is the review-prep workflow only;
it is **not** an independent-review approval and does not turn the Help coverage gate green.

| File | What it is |
|---|---|
| `help-review-state.v1.json` | Persisted human review store (decisions + comments + event log). Seeded pending for all 30 articles; 18 are critical. |
| `help-review-prep.v1.json` | Automated technical/editorial pre-review notes per critical article: checked claims, evidence refs, changes, remaining human-only checks, reviewer order. Not approval. |
| `../../../scripts/help-review.mjs` | The local CLI that reads/writes the store and exports progress. |
| `../../../apps/local-runtime/test/help-review-prep-cli.test.js` | Tests for the guards, store transitions and staleness. |
| `../../../reports/help-review-prep-2026-12-25.md` | Human-readable review-prep report (18 article ids/titles, changes, evidence, human-only checks, reviewer order). |

The Help source stays at `docs/help/shall-help.v1.json`; the store is a separate file and the CLI
never writes the source, `verifiedAt`, `verifiedBaseline` or `reviewed`.

## Who may record a decision

Only a **named human reviewer** may record a decision. A decision requires **both**:

```bash
--reviewer "<human name>"   # explicit, non-placeholder name
--human-attestation         # explicit flag only a human passes
```

- Missing `--reviewer` → `REVIEWER_REQUIRED` (exit 2, nothing written).
- Missing `--human-attestation` → `HUMAN_ATTESTATION_REQUIRED` (exit 2, nothing written).
- Placeholder names such as `AI`, `bot`, `system`, `automated`, `claude` → `REVIEWER_NOT_HUMAN`.

Automation, agents and scripts must **not** pass `--human-attestation`. The flag is a process
control, not authentication: the CLI cannot prove a human typed it. Whoever runs the command is
attesting that the named human actually read and decided the article.

Comments need `--reviewer` but do not require the human flag; comments never change status.

## Reviewer workflow (18 critical articles, in suggested order)

```bash
# 1. See the queue (suggested order, status counts, next article)
node scripts/help-review.mjs queue
node scripts/help-review.mjs queue --all          # include the 12 non-critical articles

# 2. Read one article fully: EN + AR, your state, and the automated prep notes
node scripts/help-review.mjs show emergency-stop
node scripts/help-review.mjs show emergency-stop --locale ar
node scripts/help-review.mjs show emergency-stop --json

# 3. Leave a comment (optional; no status change)
node scripts/help-review.mjs comment queue-actions --reviewer "Your Name" \
  --text "Live Undo refused as expected; Arabic wording reviewed."

# 4. Record a human decision (choose approve, reject or request-changes)
node scripts/help-review.mjs decide queue-actions --decision approve \
  --reviewer "Your Name" --human-attestation --note "Reviewed EN+AR against source"

# 5. Export progress
node scripts/help-review.mjs progress                       # Markdown
node scripts/help-review.mjs progress --json                # JSON to stdout
node scripts/help-review.mjs export --out reports/help-human-review-progress.json
node scripts/help-review.mjs export --format md --out reports/help-human-review-progress.md
```

Useful global options: `--store <path>`, `--source <path>`, `--prep <path>`, `--at <ISO time>`
for deterministic timestamps, and `--json` where shown. `init` (already run for the checked-in
store) creates a fresh store; it refuses to overwrite without `--force`. Run from the repo root.

## Status and staleness rules

| Status | Meaning |
|---|---|
| `pending` | No decision recorded yet. |
| `approved` | A named human recorded `approve` with `--human-attestation`, on this exact article content. |
| `rejected` | A named human recorded `reject`. |
| `changes_requested` | A named human recorded `request-changes`. |
| `stale` | A decision exists but the article digest changed (source edit); it no longer counts as approved. Decide again on the new content. |

Every decision stores the SHA-256 digest of the whole article object (`articleDigest`). Any
edit to that article — text, headings, anchors, examples — makes the old decision stale in
`progress`. Comments keep their original digest for context. Re-run `show <id>` after a source
change and record a fresh decision.

`progress` always reports `helpGate.ready:false` and `helpGate.sourceReviewed` from the source.
Recording decisions here cannot make `node scripts/check-help-coverage.mjs` green: that also
needs the approved independent review to update the source fields (`reviewed`, `verifiedAt`,
`verifiedBaseline`, benchmark review) in its own controlled change.

## In-app review and packaged apps (w838 / w841 / w852)

The owner-only Help review screen (Settings → Help review, w841) talks to the owner-only
`/api/v1/v7/help/review` routes (w838). It uses the same store schema and the same named-human
attestation guard as the CLI; it never edits `docs/help/shall-help.v1.json` and never makes the
gate green. The form only appears when the API reports `store.writable:true`.

Store selection (resolved once at app creation; no HTTP request can choose a path):

1. **Explicit override wins** — `createApp({ helpReviewStorePath })` or `SHALL_HELP_REVIEW_STORE`.
   A missing/invalid/unwritable explicit store fails closed with 503; it never falls back.
2. **Source checkout** (development, tests, CLI default) — `docs/help/review/help-review-state.v1.json`,
   the same file the CLI reads and writes.
3. **Packaged macOS app** — the per-user runtime data dir, never the signed `.app` bundle:
   - Stable: `~/Library/Application Support/shall-control-center/data/help-review/help-review-state.v1.json`
   - Development: `~/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json`

   Only the real bundle layout (`<App>.app/Contents/Resources/runtime` with the packager's
   `package-info.json` beside it) selects this mode. The bundle carries the initial pending
   template at `Contents/Resources/runtime/docs/help/review/help-review-state.v1.json`; on first
   use the app copies it byte-for-byte into the per-user data dir (validated schema + matching
   `helpSource` sha256/semanticHash; 0 decisions, 18 critical pending), then reads/writes that
   per-user file. Updates and restarts keep the per-user store. A missing, invalid, unreadable or
   mismatched template fails closed with 503 `help-review/storage-unavailable` and seeds nothing.

The API adds `store.mode` (`repository` | `configured` | `packaged-user-data`) and, for the
packaged store, a `store.note`. **Packaged decisions are real review evidence, but they stay in
the per-user store.** They are not copied into the repository `docs/help/review` store, the CLI
progress export, or the coverage gate. To put a packaged decision into the repo record, copy that
per-user `help-review-state.v1.json` over the repo store (or inspect it with
`node scripts/help-review.mjs progress --store "<per-user path>"`); do it as a reviewed manual
change. The gate still needs the independent-review source fields and remains red.

## What is not done here

- No source field was set: `reviewed:false`, `reviewedBy`/`reviewedAt` absent, every critical
  `verifiedAt:null`/`verifiedBaseline:null`, `reviewQueue.reviewed:false`, benchmark unreviewed.
- **D-02 human review is still 0/18**: the checked-in store has 0 events, all 18 critical
  articles pending. No real human decision was recorded by these code/test/docs changes.
- Packaged decisions do not propagate to the repo store or gate automatically (see above).
- No push, no network, no credentials, no deploy.

See `reports/help-review-prep-2026-12-25.md` for the per-article technical evidence and the
remaining human-only checks.
