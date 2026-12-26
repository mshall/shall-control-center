# HELP-REVIEW-STORE-PROMOTION — copy packaged Help review evidence into the repo review store

> **Status:** FIXTURE_TESTED · **Task:** `HELP-REVIEW-STORE-PROMOTION` P0 (tree `tree-5b69afa374319480`; D-02 Help human review remains **0/18**) · **Branch:** `swarm/help-review-store-promotion` · **Base/HEAD:** `70d9f5915d8833230736845c516f2c4a5ade18ea`
> **Worktree:** `.worktrees/worker-854-help-review-promote` · **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Scope:** local-only. No push/PR/fetch/gh; no Kiorly; zero spend/credentials/external network; no full L4; no pins/R01 edits. New files only: `scripts/help-review-promote.mjs`, `apps/local-runtime/test/help-review-promote.test.js`, this doc. No `app.js`, `helpReviewApi.js`, `v3-client.js`, `storageAdmission`, Help source or real review-store edits.

## 1. Problem

w852 (and its API/UI predecessors w838/w841) made packaged Help review decisions writable in a
**per-user** store, but those decisions stay there:

- Dev: `~/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json`
- Stable: `~/Library/Application Support/shall-control-center/data/help-review/help-review-state.v1.json`
- Repo CLI / gate read: `docs/help/review/help-review-state.v1.json`

The only previously documented path was "copy that file over the repo store" as a manual change. That
offers no source-digest validation, no dry run, no protection for existing target evidence, no atomic
write and no backup. This task adds a small, separate promotion CLI that does exactly one thing: copy
**already-recorded human review evidence** from one per-user store into the repo review store, safely.

It is deliberately separate from `scripts/help-review.mjs` and has no flags to record, edit or invent a
decision/comment/attestation. It never edits `docs/help/shall-help.v1.json` and cannot make the Help gate
green.

## 2. What landed

| File | What it is |
|---|---|
| `scripts/help-review-promote.mjs` | New Node ESM CLI (no new deps) + exported pure helpers `validateReviewStore`, `summarizeEvidence`, `analyzeEvidence`, `planPromotion`, `buildMergedStore`, `canonical`, `main`. |
| `apps/local-runtime/test/help-review-promote.test.js` | 14 temp-dir tests (synthetic fixtures only) covering dry-run/write/merge/replace/refusals/validation/backup/atomicity/immutability. |
| `docs/implementation/workstreams/help-review-store-promotion.md` | This workstream record (usage, policy, validation, evidence, limits). |

No existing source/test/doc file was modified. `docs/help/shall-help.v1.json`,
`docs/help/review/help-review-state.v1.json` and `docs/help/review/help-review-prep.v1.json` are
byte-identical before/after the tests (hashes in §6).

## 3. Usage

Run from the repo root. `--from` is **required** and has no default (the tool never guesses which
user's Dev or Stable store to read). `--to` defaults to `docs/help/review/help-review-state.v1.json`.
**Dry-run is the default.**

```bash
DEV="$HOME/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json"
STABLE="$HOME/Library/Application Support/shall-control-center/data/help-review/help-review-state.v1.json"

# 1) Dry run (default when --confirm is absent) — prints counts, plan, changes, conflicts, backup preview.
node scripts/help-review-promote.mjs --from "$DEV"

# 2) Write after reading the dry-run report.
node scripts/help-review-promote.mjs --from "$DEV" --confirm

# Stable packaged app store (same repo target):
node scripts/help-review-promote.mjs --from "$STABLE"
node scripts/help-review-promote.mjs --from "$STABLE" --confirm

# Only if the dry run refuses because the target already has evidence the source does not preserve.
# Prints a warning, creates a timestamped 0600 backup beside the target, then replaces the target
# with the source store bytes.
node scripts/help-review-promote.mjs --from "$DEV" --replace --confirm
```

Other flags: `--to <path>` (alternative existing target store; tests use temp copies), `--dry-run`
(explicit preview; cannot be combined with `--confirm`), `--help`.

| Exit | Meaning |
|---:|---|
| `0` | dry run / written / no-op. |
| `2` | usage error, or guard refusal (target evidence not preserved without `--replace`; `--from` resolves to `--to`; missing `--from`; unknown flag; `--dry-run --confirm`). Nothing written. |
| `1` | data/IO error: unreadable/missing store, invalid JSON, unsupported schema/version, unknown field, invalid shape/evidence, Help source digest/path mismatch, concurrent change before write, backup/write/verify failure. Nothing is left half-written. |

A dry run whose plan would be refused (target evidence not preserved) also exits 2; the refusal report is still printed.

Successful write output ends with a line stating that promotion only copies already-recorded human
review evidence and does not mark the source reviewed, set `verifiedAt`/`verifiedBaseline`, or make
the coverage gate green.

## 4. Validation (both stores, against the CURRENT read-only Help source)

Both `--from` and `--to` are read, parsed and validated before any write. The Help source is loaded
with the existing `loadHelpSource()` from `docs/help/shall-help.v1.json` (fixed; there is no
`--source` override).

- **Exact v1 shape only**: `schema === 'shall.help.review-state.v1'`, `version === 1`, exact required
  top-level keys only (`schema, version, createdAt, updatedAt, helpSource, policy, reviewerOrder,
  articles, events, counters`). Unknown top-level or nested fields are refused, so a future schema
  bump or unexpected per-user metadata cannot be silently flattened into v1. Missing/malformed is a
  data error (exit 1).
- **Help source binding**: `helpSource.path` must resolve to the current `docs/help/shall-help.v1.json`
  (the canonical relative string or a path that realpaths to the same file), and
  `helpSource.sha256`, `helpSource.semanticHash`, `schema`, `version`, `articleCount`,
  `criticalCount` must equal the values computed now from the current Help source.
- **Articles**: the store's article set must equal the current 30 Help articles. Each entry's
  `criticalSafety` and `articleDigestAtInit` must match the current article.
- **Evidence shape**:
  - decision: `decision ∈ {approve, reject, request-changes}`, `reviewer` is a named-human string
    (2–120 chars, no control characters, placeholder names like `AI`/`bot`/`test` refused, mirroring
    `scripts/help-review.mjs`), `humanAttestation === true` (boolean), ISO `decidedAt`, 64-hex
    `articleDigest`; optional `note` (≤4000) / `sourceVersion`; exact fields only.
  - comments: `c<positive integer>` ids unique across the store, named reviewer, ISO `at`, non-empty
    ≤4000-char text, 64-hex `articleDigest`.
  - events: only `decision_recorded` / `comment_added`; unique positive `seq`; matching fields;
    `comment_added.commentId` must be a comment id.
  - counters: `nextEventSeq` > largest event seq, `nextCommentId` > largest comment number.
  - **event-log consistency**: every current decision must equal the latest `decision_recorded` event
    for its article (decision, reviewer, humanAttestation, at, articleDigest); every comment must have
    a matching `comment_added` event and every `comment_added` event must reference an existing comment.
  - reviewerOrder: array of unique current article ids.
- **Staleness / mismatch**: a store whose `helpSource` digests do not equal the CURRENT source is
  refused (exit 1). A store still bound to an older source snapshot must be regenerated/reviewed
  against the current source; the tool never relaxes this.

## 5. Merge policy (safe + explainable)

Evidence means: non-null per-article decisions, comments, and the append-only event log. Equivalence:
- decisions: deep canonical equality of the whole decision object;
- comments/events: canonical membership (same article+comment id, same event seq and fields).

So the same article/reviewer/time/decision word with a **different note or digest** is not "equal".
A comment id or event seq present on both sides with different content is a conflict. Conflicts are
printed (article id, target vs source decision/reviewer/time; comment id; event seq) and are refused
unless `--replace` is explicit.

| Target state | Source relative to target | Plan | Write? | Backup? |
|---|---|---|---|---|
| no decisions/comments/events (pending template) | source has evidence | **copy** — write the source store bytes verbatim (byte-equivalent content: events, counters, `updatedAt`, reviewer order preserved) | only with `--confirm` | none |
| has evidence | every target decision/comment/event is preserved equivalently in source, plus new source items | **superset-merge** — source evidence is the result, so no duplicate events/comments; target `reviewerOrder` is kept (when non-empty); output is pretty JSON | only with `--confirm` | none |
| has evidence | evidence equal both ways | **no-op** — nothing written | never | none |
| has evidence | target has any decision/comment/event not preserved in source (target-only or conflicting) | **REFUSED** exit 2 `TARGET_EVIDENCE_REQUIRES_REPLACE`; report shows counts, conflicts, target-only evidence; suggests `--replace` | never | none |
| any evidence | `--replace` (unless evidence is equal → no-op) | **replace** — source bytes overwrite target; warning printed | only with `--confirm` | **yes**: `<target>.bak-<UTC stamp>` mode `0600`, prior target bytes, explicit path printed |
| no evidence, both sides | — | no-op | never | none |

`--replace` is the only way to drop target-only evidence, and it is always explicit + backed up. The
tool does **not** attempt to renumber/combine two divergent stores (no invented sequence/comment ids,
no silent last-writer-wins). If Dev and Stable both hold different real decisions, first promote the
one whose store contains the other side, or reconcile manually; `--replace` keeps the replaced store
only in the backup.

### Write safety

1. Resolve both paths with `realpathSync`, reject directories, and reject `--from`/`--to` resolving
   to the same file (same path, symlink or hard link; inode check) → exit 2 `FROM_EQUALS_TO`.
2. Validate both snapshots against the current source, then plan.
3. On `--confirm`, re-read `--from` and `--to`; if either changed since validation → exit 1, nothing
   written (rerun the dry run). `--from` is only ever opened read-only.
4. If replacing: create the backup with `open(..., 'wx', 0o600)`, write, `fchmod 0600`, fsync, close,
   then re-read the backup and verify it equals the prior target bytes. Any failure → exit 1, target
   untouched. If a name already exists, a numeric suffix is used; backups are never overwritten.
5. Write the target via a same-directory hidden temp file (exclusive), `fchmod` to the **existing
   target mode** (`stat.mode & 0o777`), fsync, rename; directory fsync is best effort. On any error
   the temp file is removed and the target is not partially updated.
6. Reload the target and verify both bytes and canonical JSON equal the intended store; then report
   whether `--from` changed after the read (it never causes a write; concurrent app writes only add a
   warning line). Help source and source store are never written by this tool.

Dry-run never creates the previewed backup, temp files or directories. The preview path uses the same
timestamp pattern (`<target>.bak-YYYYMMDDTHHMMSSmmmZ`, suffix `-N` on collision) and says it was not
created.

## 6. Tests / evidence

```bash
node --test --test-reporter=spec apps/local-runtime/test/help-review-promote.test.js
# tests 14 · pass 14 · fail 0

node --test --test-reporter=spec \
  apps/local-runtime/test/help-review-prep-cli.test.js \
  apps/local-runtime/test/help-review-api.test.js \
  apps/local-runtime/test/w852-help-review-packaged-store.test.js \
  apps/local-runtime/test/w841-help-review-ui.test.js
# tests 56 · pass 56 · fail 0 (help-review CLI 12, API 9, w852 packaged store 7, w841 UI 28)
```

The new tests use only temp directories with synthetic reviewers (`Synthetic Reviewer`, `Target
Human`, `Source Human`) and synthetic notes. They cover:

- default dry-run prints counts/changes and writes nothing; explicit `--dry-run`; missing `--confirm`
  never writes; `--confirm` first-promotion copies source bytes verbatim, preserves target mode,
  leaves `--from` untouched, leaves no temp/backup files.
- usage: missing `--from`, unknown option (including the deliberately unsupported `--reviewer-note`),
  positional arg, `--dry-run --confirm`, flag with a value, `--help`; all exit 2 except help (0).
- `--from == --to` for same path, symlink and hard link → exit 2, untouched.
- invalid JSON (source/target), unknown future schema `...v2`, unknown top-level / nested fields →
  exit 1.
- Help source sha256 / semanticHash / path / counts / version mismatch in source and stale target →
  exit 1.
- malformed evidence: attestation false, placeholder reviewer, invalid decision, bad digest, empty
  comment, missing decision event, tampered decision reviewer, counter too small, duplicate seq,
  missing article, wrong criticalSafety → exit 1 and target untouched.
- target conflicting decision (same article/reviewer/time/decision word, different note) → exit 2,
  counts + conflicts + target-only evidence printed, nothing written; target-only comment also refused.
- `--replace` dry run previews a backup without creating it; `--confirm` creates a 0600 backup
  adjacent containing the exact prior target bytes (path/size/sha printed), writes the source bytes,
  preserves the target mode, emits the warning; re-run is a no-op (no extra backup); source unchanged.
- lossless superset merge: only new source evidence added, target `reviewerOrder` kept, source
  events/comments/decisions included exactly once (no duplicate events), updatedAt/counters preserved,
  no backup; source unchanged.
- already-equal evidence → no-op for dry run and confirm, target byte-identical.
- target-only evidence refused without `--replace`; missing source/target → exit 1, missing target not
  created implicitly.
- default `--to` resolves to the repo review store and only a dry-run against it is exercised.
- final test: the real Help source, review store and prep file are byte-identical (real store still 0
  events, all decisions null, source `reviewed:false`, critical `verifiedAt`/`verifiedBaseline` null);
  no backup/temp appeared beside the real store.

Other checks:

- `node --check scripts/help-review-promote.mjs` and the test file → OK.
- Real hashes (unchanged): Help source `0258c2a9…` (624,421 B); review store `ce055f51…` (7,728 B);
  review prep `0efab6de…`.
- `node scripts/secret-scan.mjs`, `git diff --check` → see commit/handoff for results.
- Node's `node_modules` in this worktree was cloned from a same-lockfile sibling worktree only to run
  the existing API/packaged-store tests. `package-lock.json` is unchanged; no dependency was added,
  no lockfile edited and no network was used.

## 7. Limits / caveats (read before running it on real evidence)

- **Promotion only copies review evidence.** It never sets `reviewed:true`, `verifiedAt`,
  `verifiedBaseline`, benchmark review or anything the coverage gate reads. `helpGate.ready` stays
  `false`; `node scripts/check-help-coverage.mjs` stays red until the independent-review fields are
  updated in `docs/help/shall-help.v1.json` by the proper human process. The actual review/gate status
  is still determined by those Help source fields and the help CLI, not by this promotion.
- **D-02 is still 0/18.** No real human decision was recorded by this task; every fixture is a temp
  file with synthetic names. The checked-in store remains pending (0 events).
- **Not a multi-store merger.** Dev and Stable are separate data stores; the tool promotes one chosen
  source at a time. Conflicting/divergent evidence is refused (exit 2) unless `--replace --confirm`
  (backup first) is explicit. It cannot combine two divergent decision histories.
- **`--replace` can lose live target evidence** (kept only in the adjacent backup). The backup contains
  reviewer names/notes — mode 0600, do not commit it; inspect and keep/remove it per local policy.
- **Source must already match the current Help source.** After a Help source edit, old stores are
  refused (digest mismatch). Regenerate/review against the current source; decisions on older article
  content remain `stale` in the ordinary progress view.
- **Concurrent app writes**: both snapshots are re-read immediately before writing; if either changed,
  the run aborts (exit 1). If the packaged app writes after our write, that is a separate later event
  (reported as a warning); the per-user store is never written by this tool.
- No network, credentials, child process, environment-provided source override or reviewer/attestation
  field exists in this tool. `--from`/`--to` are explicit local file paths only.
- No push, PR, fetch, gh, Kiorly, full L4, pin or R01 edits were performed. No deploy was performed.
