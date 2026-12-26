# W889 — evidence: persisted trusted local-AI qualification evidence + observation pipeline (G2)

> **Tree:** `tree-5b69afa374319480` · **Worker:** `w889-g2-quality-evidence` · **Branch:** `swarm/g2-quality-evidence-pipeline`
> **Worktree:** `.worktrees/worker-889-g2-quality-evidence` · **Base HEAD verified:** `69e0c7fa427f26a31294ba7f4ae58cd2f6a43bfe`
> **As of:** 2026-12-26 18:26 GST (14:26 UTC) · Node v24.15.0 · darwin arm64
> **Status:** BUILT + FIXTURE_TESTED (temp data dirs/files + in-memory SQLite + in-process Ollama-shaped fetch stub + synthetic trusted telemetry). **No live model call, no network, no Kiorly, no credentials, no spend.** No full L4. Pins/R01 not edited. Local commit only.
> **Workstream report:** [`docs/implementation/workstreams/w889-g2-quality-evidence.md`](../../../docs/implementation/workstreams/w889-g2-quality-evidence.md)

## Raw logs

| File | Run | Result |
|---|---|---|
| `raw/w889-g2-tests.txt` | `node --test apps/local-runtime/test/w889-g2-quality-evidence.test.js` | **10 tests, 10 pass, 0 fail, exit 0** |
| `raw/regression-w876-w887-w873-w872-w870-ledger.txt` | `node --test` W876 G1 app injection + W887 G1 schedule admission + W873 coordinator + W873 worker seam + W872 token capture + W870 qualification + W876 brand followups + pure W855 ledger test | **131 tests, 131 pass, 0 fail, exit 0** |
| `raw/cli-w870-dry-run.json` | `node scripts/local/build-local-ai-quality-evidence.mjs --input reports/evidence/local-model-qualification-r249/runs/gpt-oss-20b.json --now 1798298000000` | exit 0; `mode:'dry-run'`, `status:'insufficient_data'`, `qualifies:false`, `evidenceWritten:false`, `evidence:null`; class sample totals repo_summary 1, docs_prep 2, review_prep 1, structured_extraction 2, codegen 4, tool_driving 1 |
| `raw/cli-w870-dry-run.stderr` | same | empty (0 bytes) |
| `raw/secret-scan.txt` | `node scripts/secret-scan.mjs` (new files staged) | see file |
| `raw/diff-check.txt` | `git diff --cached --check` | see file |

## What the evidence shows (and does not)

- **Shown:** strict bounded observation ledger (0600 atomic writes, owner/symlink/confinement/size checks), evaluation only through the existing W855 ledger default policy, evidence built only when at least one exact model/task-class qualifies, canonical evidence loaded at real `createApp` init from `<dataDir>/local-ai/quality-evidence.v1.json`, governed local chat allowed with a trusted 16-sample synthetic fixture + trusted telemetry, one Ollama-shaped fetch, W872 usage row and completed lease; owner-only read-only `GET /api/v1/v7/local-ai/quality` with trust/model/digest-prefix/class/tier/observed count/pass-rate/age/reason projection; fail-closed absent/untrusted/symlink/oversize/wrong-mode/expired/tampered/ledger-mismatch cases with zero fetch and zero usage; CLI dry-run writes nothing; `--write` writes evidence only when qualified; w870 single-sample gpt-oss:20b raw run converts to 11 one-sample observations and stays `insufficient_data` with no evidence file.
- **Not shown / not claimed:** real repeated gpt-oss:20b qualification sampling (w890 scope), any production qualification evidence file, live Ollama model call, real Kiorly/CI telemetry, live installed-digest probing, hot reload/HTTP mutation, full L4, pin/R01 refresh.

## Commands

```bash
cd .worktrees/worker-889-g2-quality-evidence
node --test apps/local-runtime/test/w889-g2-quality-evidence.test.js
node --test apps/local-runtime/test/w876-g1-local-ai-app-injection.test.js \
  apps/local-runtime/test/w887-g1-schedule-admission.test.js \
  apps/local-runtime/test/w873-local-ai-runtime-admission.test.js \
  apps/local-runtime/test/w873-local-ai-admission-worker.test.js \
  apps/local-runtime/test/w870-local-model-qualification.test.js \
  apps/local-runtime/test/w872-local-token-cost-runtime.test.js \
  apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js \
  packages/shall-product/test/localModelQualityLedger.test.js
node scripts/local/build-local-ai-quality-evidence.mjs \
  --input reports/evidence/local-model-qualification-r249/runs/gpt-oss-20b.json --now 1798298000000
```
