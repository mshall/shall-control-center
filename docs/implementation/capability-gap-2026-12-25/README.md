# Capability gap audits — index (2026-12-25)

Phase Zero evidence base for capabilities **5–38** (34 capabilities), audited 2026-12-25 at HEAD `c6b88732` in five cluster worktrees; aggregated and indexed by `worker-774-cap-register` at HEAD `f35ef036`.

**Authoritative aggregate:** [CAPABILITY_GAP_REGISTER_2026-12-25.md](../CAPABILITY_GAP_REGISTER_2026-12-25.md) · [CAPABILITY_GAP_REGISTER_2026-12-25.json](../CAPABILITY_GAP_REGISTER_2026-12-25.json)

> Read the register first, this index second, then the cluster audit for the record you are acting on. Where an audit and the register disagree on a verbatim value, the audit is the evidence. Where audits disagree with each other, the conflict is recorded in the register's `auditQualityNotes`.

## Cluster files

| Cluster | Scope | Capability ids | Markdown | JSON |
|---|---|---|---|---:|
| **A** — Orchestration & autonomy | execution planner, shared memory, supervisor, independent quality gate, checkpoint/recovery, self-improvement | 5, 6, 8, 11, 24, 27 | [A-orchestration.md](A-orchestration.md) | [A-orchestration.json](A-orchestration.json) |
| **B** — Governance foundations | policy engine, sandbox/isolation, data integrity, observability, security & privacy, reliability, performance | 7, 12, 31, 32, 33, 34, 35 | [B-governance-foundations.md](B-governance-foundations.md) | [B-governance-foundations.json](B-governance-foundations.json) |
| **C** — Compute, Git & platform | distributed compute, Git orchestration, model router, AI cost, self-hosted runtime, deployment, local CI | 9, 10, 13, 14, 23, 25, 38 | [C-compute-git-platform.md](C-compute-git-platform.md) | [C-compute-git-platform.json](C-compute-git-platform.json) |
| **D** — Experience & brand | Mission Control, unified UX, Game Studio, brand/design system, Help | 26, 28, 29, 36, 37 | [D-experience-brand.md](D-experience-brand.md) | [D-experience-brand.json](D-experience-brand.json) |
| **E** — Ecosystem | research, visual computer control, workflow studio, events, knowledge graph, agent factory, connectors, marketplace, enterprise | 15, 16, 17, 18, 19, 20, 21, 22, 30 | [E-ecosystem.md](E-ecosystem.md) | [E-ecosystem.json](E-ecosystem.json) |

Scope check: 6 + 7 + 7 + 5 + 9 = **34**; ids 5–38 each appear exactly once.

## Evidence basis per cluster (do not flatten these into one number)

| Cluster | What the auditor measured at `c6b88732` | Label |
|---|---|---|
| A | targeted `node:test` runs (runtime groups via temporary `/tmp` resolver shim; worktree had no `node_modules`); not full L4 | MEASURED |
| B | 347 tests / 347 pass / 0 fail / 31 files, 17,224.5 ms; fresh in-memory sqlite (70 migration files → 176 tables); no HTTP/browser | MEASURED |
| C | **no tests executed** — test() declarations counted statically only; no coverage percentage | STATIC |
| D | 692 tests / 667 pass / 7 fail / 18 skip across 88 files; two fresh temp-runtime Chromium lanes (Mission Control, Approvals); gates: brand guard exit 1, Help gate exit 1 | MEASURED + GATES |
| E | focused `node:test` suites (11 measurement batches; e.g. 104 graph, 129 schedule, 116 connector with 1 Keychain skip); no persistent live runtime | MEASURED |

No audit ran full L4 at its HEAD. Last recorded green L4 is `6287effa` (6184 tests / 6014 pass / 0 fail / 170 skip / 707,677 ms), 20 commits before the audit snapshot. Counts are node:test TAP totals, not coverage. Installed-app evidence is older than the audit snapshot; earlier-commit evidence is labelled with the SHA in the audit and register.

## Caveats carried into the register

- **Audit E summary self-conflict (AQ-01).** `summary.capabilityCount=8` and `summary.stateCounts={4:6,8:1,9:1}` disagree with the 9 entries in `capabilities[]` (states 4×7, 8×1, 9×1). The register uses the capability entries → 34 total, state 4 = 24. Ignore the E summary counts.
- **Cap 18 priority conflict (AQ-02).** E `topGaps` writes P1 for Capability 18 while its capability entry says P0. The register preserves P0 and flags the conflict.
- **Cluster C is static only (AQ-03).** A declaration count is not a pass count.
- **No CODEOWNERS at HEAD.** `ownerArea` is an audit-suggested area, never a named accountable DRI; E areas are explicitly proposed.
- **No milestone existed for A or D.** The register says so rather than inventing one; the verbatim wave proposal stays authoritative and a 0–5 ordinal is only an aggregator convenience.

## Post-audit HEAD delta (`c6b88732` → `f35ef036`)

The audits' state codes are snapshots at `c6b88732`. Between audit and register HEAD there were 16 commits / 31 modified files / 10 added files (the audits themselves):

- 27 test files were pin-refreshed; `apps/local-runtime/src/v3-client.js` is `7e6430b4…` / 2,973,482 B / 35,363 lines and the six formerly failing test files now assert that value. **Not re-run by the register** — the 7 stale-pin failures are likely resolved but unverified.
- `scripts/branding/allowlist.json` gained BG-476..478, covering the three files / 19 unallowed findings Audit D recorded.
- **The legacy-brand guard still exits 1 at `f35ef036`**: 36 unallowed findings in 7 files, all in this folder's own new audit docs (B/C/D/E `.md`/`.json`, retired repository-name text). The register adds zero findings. Closing this is the first P0 quick win.
- **The Help coverage gate still exits 1 at `f35ef036`**: 0/18 critical independent reviews, structural blockers 0 — matches Audit D.
- No state was promoted by the register.

See the register section **Post-audit HEAD delta** for exact numbers and commands.

## Update rules

1. These five audits are read-only evidence snapshots. Do not edit them in place.
2. New evidence goes in a **new dated folder** (`capability-gap-YYYY-MM-DD/`) with its own index; then update **both** register files (`.md` + `.json`) in the same commit and bump `revision` + `changelog`.
3. A state code changes only with new evidence at a named SHA recorded in the record rationale; no state changes by narrative or by unverified commits.
4. Validators that must pass before committing a register update: counts=34, ids unique 5..38, state/priority/name equal source audit, state×priority matrix, weighted indicator recompute, MD/JSON row consistency, legacy-brand phrase scan (0), `node scripts/secret-scan.mjs`, `git diff --check`.
