# VANTHOR-MIGRATION-E2E — real legacy-profile → `migrate-data` → canonical runtime boot

**Status:** BUILT + VERIFIED_TEST (local-only; not pushed, not merged) · **Branch:** `swarm/vanthor-migration-e2e` · **Worktree:** `.worktrees/worker-722-migration-e2e` · **Base:** `5b545ebabad9eec435e2e1a1004b5deba920b3dd` (`origin/main`) · **Date:** 2026-12-25

**Scope files (all new):**
- `apps/local-runtime/test/vanthor-migration-e2e.test.js` — real-runtime/CLI synthetic E2E test (2 tests)
- `docs/implementation/workstreams/vanthor-migration-e2e.md` — this document
- `reports/evidence/vanthor-migration-e2e/vanthor-migration-e2e.json` — optional non-secret evidence from a passing run

**Boundaries held:** local-only; no push/PR/merge/fetch/gh; no Kiorly; zero spend; no credentials/Keychain/OAuth/live data/production/network/deploy; no bundle IDs; no default data-dir change; no pins/R01/ledger; no full L4. Every run uses throwaway temp roots only (unique `mkdtempSync` dirs; dynamic loopback `--port 0`; temp `HOME`). No product source was changed.

## Outcome

The new test drives the **actual** legacy data-migration path end to end, without app-level mocks and without touching real user data:

1. `vanthor start --port 0 --json` in a temp `HOME` boots the real local-runtime server (`apps/local-runtime/src/server.js`). With no data-dir override, the CLI resolves the platform-default legacy profile (`<temp-home>/.../shall-control-center/{data,run,logs}` on macOS) and the runtime creates/migrates its real SQLite store at `.../shall-control-center/data/shall-control-center.db`.
2. Through the running runtime's real HTTP API it creates a synthetic memory record (`POST /api/v1/memory`) and a synthetic backlog (`POST /api/v1/backlogs`), then reads them back. It adds a non-secret `brand.json` setting and a nested attachment file. `vanthor stop --json` stops the runtime cleanly and SQLite checkpoints the WAL.
3. `vanthor migrate-data --plan --json --source <legacy-data> --target <new>` is strictly read-only: a full snapshot of the temp root (type, mode, size, sha256, mtime) is identical before/after, the target does not exist, and no lock/journal/staging is created.
4. `vanthor migrate-data --apply --yes --json --source <legacy-data> --target <new>` reports `status:"migrated"`, `verified:true`, `phase:"complete"` and a complete journal. The legacy source snapshot is **byte/mode/mtime identical** after apply; the target contains exactly the manifest entries (2 dirs, 4 files in the recorded run) with matching mode/size/sha256, including the real SQLite DB, `brand.json` and the attachment. The source's clean stop left no `-wal`/`-shm`; neither is copied.
5. A second identical `--apply --yes` is the idempotent `already-migrated` no-op: `applied:false`, `verified:true`, `counts.copied:0`, `verifiedExisting:<files>`; source and target snapshots are unchanged.
6. `vanthor start --port 0 --json` with canonical **`VANTHOR_DATA_DIR=<target>`** serves a real loopback runtime from the migrated target. `/api/v1/health` reports `app:"Vanthor"`, `status:"ok"` and `dataProfile.dataDir === <target>`; `/api/v1/readiness` is ready; `/api/v1/memory` returns the synthetic memory (same id/title/content, `approved`, `pinned`); `/api/v1/backlogs` returns the synthetic backlog (same id/name/description); `/api/v1/brand` returns the migrated `tagline` (`VANTHOR-E2E synthetic tagline`) and `defaultTheme:"dark"` with `appName:"Vanthor"`. The run/pid/log paths also resolve under the target (`<target>/run/local-runtime.json`, `<target>/logs/local-runtime.log`).
7. After that clean stop, no `-wal`/`-shm` remain; a **copy** of the DB (so verification cannot mutate the target) passes `PRAGMA integrity_check` (`ok`), `PRAGMA foreign_key_check` (0 violations), still reports `journal_mode=wal`, carries all schema migrations and still contains the synthetic rows.
8. The legacy fallback env **`SHALL_DATA_DIR=<target>`** (without `VANTHOR_DATA_DIR`) boots the same migrated target again: health `app:"Vanthor"`, same data dir, same synthetic memory + backlog through the runtime API.
9. Defaults are untouched: the platform-default **canonical** data dir under the temp HOME (`.../vanthor/data`) never exists, and the whole temp HOME snapshot taken after the legacy profile was built is unchanged after plan/apply/rerun/target boot/fallback boot.
10. Synthetic secret env markers (`SHALL_API_TOKEN`, `SHALL_GOOGLE_CLIENT_SECRET`, `SHALL_BACKUP_PASSPHRASE`, a custom sentinel — all the same fixture-only string) are given only to the `migrate-data` child. They never appear in plan/apply/rerun stdout, stderr, journal or JSON.

### Refusal coverage (second test)

- Foreign **non-empty target** + `--apply --yes`: exit `4`, `ok:false`, `status:"blocked"`, `code:"ERR_TARGET_NOT_EMPTY"`; source and foreign target snapshots unchanged; no helper work files/lock/journal/staging left.
- Equal `--source`/`--target`: exit `4`, `ERR_SOURCE_EQUALS_TARGET`, source untouched.
- Relative `--source`: exit `2` usage error (`reasonCode`-free JSON error), no target created.
- (POSIX only; skipped on win32) symlink entry → plan exit `4`, `ERR_SYMLINK_REFUSED`, target absent; backslash/traversal-shaped filename → plan exit `4`, `ERR_TRAVERSAL_REFUSED`, target absent.

No test mocks or replaces the runtime boot; the core test spawns the real CLI launcher, which spawns the real `server.js` child, and reads the real loopback HTTP endpoints named above.

## How to run

```bash
node --test apps/local-runtime/test/vanthor-migration-e2e.test.js
```

Optional non-secret evidence write (run from the repo root):

```bash
VANTHOR_MIGRATION_E2E_EVIDENCE=reports/evidence/vanthor-migration-e2e/vanthor-migration-e2e.json \
  node --test apps/local-runtime/test/vanthor-migration-e2e.test.js
```

The test skips gracefully only when Node cannot import `node:sqlite` (Node.js < 22.5, i.e. the runtime store cannot be opened); it does not mock in that case.

## Results (2026-12-25, Node v24.15.0, darwin)

- New file: **2/2 pass** on every one of **4 consecutive runs** (3 before a cleanup-only helper refactor + 1 after); total `duration_ms` 4628 / 4487 / 4078 / 4105 ms (≈4.1–4.6 s per run). No flakes; dynamic ports differ each run.
- Related existing tests run together with the new file: **57/57 pass** (`vanthor-migration-e2e`, `vanthor-data-cli`, `vanthor-data-compat`, `vanthor-runtime-identity`, `ops-cli`), 6084 ms.
- Evidence from the final-code run: `reports/evidence/vanthor-migration-e2e/vanthor-migration-e2e.json` (counts, planId, integrity booleans; no secrets, no file contents).
- `node scripts/secret-scan.mjs` → `secret scan passed: 2520 tracked text files, 0 findings (current tree only)` (run after staging the new files).
- `git diff --check` → clean.
- `node --check apps/local-runtime/test/vanthor-migration-e2e.test.js` → ok.
- Temp roots (`/tmp/vanthor-migration-e2e-*`) were removed by `t.after` after every run; no runtime child from the tests remained. Only the test's own verified PIDs are ever stopped/killed.

## Observations (no source change made)

- **`VANTHOR_DATA_DIR` is a CLI-level variable.** `vanthor start` resolves it and passes the resolved path to the server child as `SHALL_DATA_DIR` (the documented child-process contract in `docs/guides/OPERATIONS_CLI.md`). Booting through `vanthor start` with canonical `VANTHOR_DATA_DIR=<target>` works end to end (verified via pid/log paths, health `dataProfile.dataDir` and API content). A directly launched `server.js` still reads only `SHALL_DATA_DIR`; this is documented behaviour, not a defect.
- With an explicit data dir, the CLI places `run/` and `logs/` inside that data dir (`<target>/run`, `<target>/logs`); the migrated target therefore gains those runtime files on boot while the manifest entries remain verified (extra files are allowed by `verifyTreeManifest`). The legacy profile built through the temp-HOME default has the installed-style siblings (`shall-control-center/{data,run,logs}`) and its source `data/` is not modified by runtime boot at the target.
- A clean runtime stop leaves no `-wal`/`-shm`; the plan manifest therefore contains just the DB and the plain files/dirs added for the fixture. Popping the DB directly read-only would create `-shm` (and an empty `-wal`), so the test only opens a copy for `PRAGMA` checks.
- In the recorded evidence run the manifest was 2 directories / 4 files / 2,793,650 bytes (`excluded:0`, `blocked:0`), and the store reported `journal_mode=wal`, 70 applied migrations. Sizes/counts are observed from the temp fixture, not hard-coded product contracts (the test derives expected counts from the snapshot).
- No product defects were found by this workstream; no source or default-dir behaviour was changed.

## Not done

No full L4 pipeline; no real/default-home migration; no live data, credentials or network; no push/PR/merge; no changes to runtime/CLI source, defaults, bundle IDs, signing, pins, R01 or ledger files. The worktree had no `node_modules`; locked dependencies were installed with `npm ci --offline --ignore-scripts` (cache only, ignored by git; no lockfile change).
