# Operations Center crosswalk — additive linkage note to the canonical Capability Gap Register (2026-12-26)

> **Status:** ADDITIVE NOTE · **Tree:** `tree-5b69afa374319480` · **Author:** `w875-ops-center-crosswalk` · **As of:** 2026-12-26 (Asia/Dubai)
> **Crosswalk:** [OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.md](OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.md) · [.json](OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json)
> **Canonical register (authority for state codes):** [CAPABILITY_GAP_REGISTER_2026-12-25.md](CAPABILITY_GAP_REGISTER_2026-12-25.md) · [.json](CAPABILITY_GAP_REGISTER_2026-12-25.json)

This note records that the Operations Center Wave 0 crosswalk **references** the canonical Phase Zero Capability Gap Register (`CAPABILITY_GAP_REGISTER_2026-12-25`, revision 1, 34 capabilities, ids 5–38) and is **not** a competing register.

## What this crosswalk adds

- A separate additive artifact family: `OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.{md,json}` with 40 Operations Center capabilities (`OC-01`..`OC-40`), each mapped to one or more canonical capability ids where applicable.
- Layers beyond a single state code: classification (7-value enum), four maturity booleans (pure module / runtime-wired / installed / operational), priority, proposed Ops wave 0–6, dependencies, responsible worker, acceptance criteria, security boundary and telemetry/freshness.
- Fresh evidence at source snapshot `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29` (lead worktree `local-first/2026-12-24-steer`, read-only) and live read-only Dev app state observed 2026-12-26 ~12:00–12:05 UTC.

## What this crosswalk does NOT change

- **No canonical capability state, priority, wave, complexity, count or weighted indicator is edited or promoted by w875.** The canonical files are intentionally untouched; canonical revision remains 1.
- Canonical ids covered by at least one OC row: 26 of 34. Canonical ids outside this Operations Center scope: 6, 15, 16, 17, 19, 22, 29, 36. They remain canonical-only.
- No product code, pins or R01 edits. No canonical state promotion is implied by an OC classification or "operational" flag: that flag means a live path returned real state at observation, not that a workload is qualified.

## Canonical → OC mapping (summary)

- Covered canonical ids: 5, 7, 8, 9, 10, 11, 12, 13, 14, 18, 20, 21, 23, 24, 25, 26, 27, 28, 30, 31, 32, 33, 34, 35, 37, 38.
- Exact per-id OC rows are in the crosswalk JSON `canonicalRegisterLinkage.canonicalToOc`.
- The canonical state codes remain those of revision 1 (state audit at `c6b88732`, published 2026-12-25). Some crosswalk notes record newer evidence at `8e0ebf6f` (e.g. G1 coordinator dormant seam, G3 capture installed bytes, W874 heartbeat recovery); these are crosswalk evidence notes and do **not** rewrite canonical states.

## Update protocol for this additive family

1. Future Operations Center evidence updates must edit the crosswalk JSON and Markdown together and append to this change-log note.
2. Any canonical capability state promotion still requires the canonical register's own protocol (new evidence at named SHA, revision bump + changelog in the canonical JSON/MD); that is a separate decision by the canonical owner, not by this note.
3. Reference the source snapshot and as-of time; never carry a prior state forward without re-observation.
4. Do not add the legacy brand word to these files. No secrets, no raw credentials, no personal or external protected-business data.

## Change-log

- 2026-12-26 · rev 1 · base `70d31fb43d8909693f831cd2e58f088146cbe538` · source snapshot `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29` — Initial Operations Center Wave 0 capability crosswalk (40 OC capabilities), additive linkage note to canonical `CAPABILITY_GAP_REGISTER_2026-12-25`; canonical states unchanged.
