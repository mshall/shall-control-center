# CP-342 — Round-128 wave snapshot (SW-619 / P0-12)

> **Status:** docs-only checkpoint snapshot · **no release GO** · 0 real qualification days · optional flags default OFF · no tests run, no Keychain access (secret scan only).
> **Task:** SW-619 / P0-12 / CP-342 · **Branch:** `swarm/v7-cp342-final` · **Base / merged main:** `2229dd41` (`2229dd414400c38492b6d0a0ca263866a5dcc413`) · **Ledger snapshot source:** `6292561c` (w618, ledger follow-up 11).
> **Timeline:** tree `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai).
> **Supersedes:** CP-2026-12-23-341 at `115717d2` (`3aa3f402` ledger snapshot).
> **Inputs read:** `CURRENT_CHECKPOINT.md` CP-341, `HIGH_FINDINGS_REMEDIATION_LEDGER.md` + follow-up 11 record, `DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` CP-341, git history of `2229dd41`, the w604–w618 handoffs/tests and ledger evidence.

## 1. Wave merged through `2229dd41` (w604–w618)

| Area | Fix → merge | Evidence (targeted, keychain-free) | Limits |
|---|---|---|---|
| R02 terminal-account honesty + Arabic/RTL | w604 `46664c53` → `fa85734e` | Revoked fully terminal (all capabilities false; honest `accountTerminal`/`lifecycleState` 403 + `/auth/status`; localized signed-out terminal landing; no dead Delete; direct delete from non-terminal retained); Arabic/RTL account-security + Steer; 35+4 Chromium. | Fix-commit tests only at this step. |
| R02 independent terminal-account + RTL validation | w613 `aefbd764` → `43174f96` | Independent **8/8** (4 real HTTP/temp-SQLite + 4 headless Chromium); pre-fix `f7863895` fails 7/8; new Low W613-F1/F2/F3. | Findings fixed next; no independent acceptance of R02/C4. |
| R02 Low fixes + live Help embeds/hooks | w614 `7c34e210` → `6b9ae133` | Terminal `/api/v1/auth/me` cookie keeps cookie + returns `accountTerminal`/`lifecycleState`; terminal landing settle; Arabic terminal Help label; terminal heading focus + `role=alert` live region; 4 tests; 261 help tests 248 pass / 0 fail / 13 skip; 17 account-security hook specs / 11 triggers. | **No separate independent post-fix audit of w614.** |
| Help v1.4.3 | w611 `fd3fcd37` → `65012952` (+ w614 live sync) | Source **544,947 B / `aab487ec…`**, semantic `5c014b49…`; **29 articles / 18 critical / 150+150 sections / 58 examples / 62 interactive entries / 72 errorCodes**; w611 fixes the 7 w607 independent-audit findings (1 High / 4 Medium / 2 Low): rich live wording, `steer/*` codes, remote pairing limits, isolated restore, EN+AR account-security article + 7 helpIds. | **Help RED**: `reviewed:false`, 18 critical / 0 independent, benchmark 262 unreviewed; **no independent post-v1.4.3 re-audit or human acceptance**. H08 995/957/38 96.18% RED / 128 triggers / 324 specs / 140 helpIds. |
| Workspace-tree pointer DnD + Arabic/RTL | w610 `9b402ba0` → `3d6c355d` | Pointer DnD (projects/repos/folders/chats), hover-expand preview, logical indicators, optimistic move + exact 409 rollback/focus/live region, cross-scope impact keep, pin reorder/unpin, Arabic/RTL 1440+390; 9 tests + 9 screenshots; no server route/model change. | w610 limits: touch drag, smart-view drag, multi-select/bulk move, server-side pin order, stationary auto-scroll, real screen-reader/axe out of scope. |
| Workspace-tree DnD independent validation | w615 `298e592a` → `ea4ea684` | Independent PASS with **W615-F1 Medium** ordering tie-break, **W615-F2 Medium** repo reparent ownership split, **W615-F3 Low** stale-menu focus; 7 keychain-free tests + live Chromium. | Findings fixed next. |
| Workspace-tree DnD findings fixed | w616 `96cd5932` → `0c113267` | Single comparator position→label→key; repo only under canonical project (409 `workspace-tree/repo-project-mismatch`); menu DOM dropped before dialog; 3 tests + **w615 live 7/7**; 58 tree tests 50 pass / 0 fail / 8 opt-in skip. | **No separate independent post-fix audit** (w615 live re-run is not a separate audit). |
| Watchdog W572-O1/O2 Low | w608 `78bc9fd6` → `67c77d9c` | Abandon fenced by `expectedAttempt` + `expectedWorkerId`; durable Goal-gate `dispatch_blocked` with idempotent receipt; 4 tests (40/40 targeted; 81 tests 80 pass / 1 skip). | Fix-commit tests only; **no separate independent post-fix audit**. |
| Power Recovery pure synthetic model | w606 `d5fcf16d` → `612a83fe` | `packages/shall-product/src/powerRecovery.js` 2,018 lines + **37 tests** — PWR-01/03/05/06/09: injected-fact readiness, honest states/WoL truth, capability gates/step-up/drain/replay, thresholds/watchdog/transfer/relay/matrix. Intel x86_64 secondary candidate needs its own build/evidence. | **NOT wired** (no route/UI/runtime/scheduler); synthetic only; **no real actions**; Intel x86_64 separate/untested; PWR-10 help absent; **not a matrix row**. |
| Current-validation pins | w617 `08d74713` → `6292561c` | 48 fingerprints (15 changed / 33 unchanged); **195 tests — 194 pass / 1 opt-in skip**; `app.js` **16,284 lines / 1,003,465 B / `4aa56885…`**; `v3-client.js` **33,562 lines / 2,755,499 B / `42308fa9…`**. | No fact, mapping, count, plan/report digest or R05 verdict changed. |
| Ledger follow-up 11 | w618 `449fb82f` → `2229dd41` | Ledger snapshot to `6292561c`; **70 rows 66/4/0 unchanged**; Help v1.4.3/H08 pins; closures W598/W613/W572/W573/W607/W615; PWR not wired; 7 + 10 tests. | Docs/evidence/tests only; no product source edit. |

## 2. Ledger at `6292561c` (w618, unchanged matrix)

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | Total |
|---|---:|---:|---:|---:|
| High | 23 | 2 | 0 | 25 |
| Medium | 41 | 2 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 2 |
| **Total** | **66** | **4** | **0** | **70** |

**No matrix flip, no row added/removed** vs the `3aa3f402` follow-up 10 snapshot. Still PARTIAL: **W378-G1**, **W378-G2** (High); **W378-G4**, **SW-357-F2** (Medium). No High/Medium row is OPEN. Closed since CP-341: W598-F1 Medium + W598-F2 Low (w604, independent w613 8/8), W613-F1/F2/F3 Low (w614), W572-O1/O2 Low (w608), W615-F1/F2 Medium + W615-F3 Low (w616; w615 live 7/7). PWR is not a matrix row.

## 3. Gates retained

- **R02/C4 — genuine model pass 0 blockers, NOT qualified.** Migration 0069 genuine account-security ledger; restore hardened **19 tables / 12 durable-job collections / outbox follow-up / blocking controls** (w574 + w582); owner-only restore readiness→preview→explicit-apply + Settings UI w575, owner account API/UI w585/w592; independent **w581 6 tests / 95 matrix PASS**, **w598 10/10 incl. 4 Chromium PASS**, **w613 8/8 incl. 4 Chromium**; legacy/account-free archive **blocked exactly 2 `account_manifest_missing`**. Limits: W581-F2 unkeyed SHA-256 seals, W581-F3 column-name-only credential scan, W581-F4 other metadata rows copied; **no independent acceptance**.
- **R05 strict faultLab — PASS evidence-level only, NOT qualified.** w570 9/9 · 31/31 criteria · 31/31 negative controls · 0 blockers; independent w573 9 tests PASS; historical w417/w436 reports byte-unchanged and still fail; `faultLab` pure/unwired; no live qualification; w617 pins current (195 tests 194 pass / 1 opt-in skip).
- **Help — RED.** `reviewed:false`, 18 critical / 0 independent, benchmark unreviewed; v1.4.3 numbers above; w607 findings fixed w611 + w614; no independent post-v1.4.3 re-audit or human acceptance.
- **W378-G2 PARTIAL** — no production key/codesign/notarization/Authenticode/cert chain/TSA. **W378-G4 PARTIAL** — no producer, unsigned, no beta artifact. **W378-G1 PARTIAL.** **W378-G3 FIXED_VERIFIED.** **SW-357-F2 PARTIAL** — only `evidenceGate` wired; verificationDossier, ownerReadinessReport, permissionRehearsal, faultLab unwired.
- **PWR pure model only** — w606, 37 tests, PWR-01/03/05/06/09; not wired, no real actions, Intel x86_64 separate/untested.
- **0 real qualification days**; all window completions fixture arithmetic; optional flags default OFF; **no GO**.

## 4. Test and evidence boundary

- Last full integrated suite: **CP-339 at `6e40b048`** — 26 workspace blocks: **4873 tests · 4795 pass · 1 fail · 77 skipped · 0 cancelled**; only failure was the expected stale R01 manifest. **No full suite since**, explicit **Keychain stop**; only targeted keychain-free tests.
- This wave's targeted checks (keychain-free): w613 8/8; w614 4 tests + 261 help tests 248 pass / 0 fail / 13 skip; w615 7 keychain-free + live 7/7 after w616; w616 3 tests + 58 tree tests 50 pass / 0 fail / 8 opt-in skip; w608 4 tests + 81 tests 80 pass / 1 skip; w606 37; w617 195 tests 194 pass / 1 opt-in skip + 48 fingerprints; w618 7+10. No Keychain/SecureStore/credentials test was run.
- **R01 real-source manifest:** last refreshed at **`f7863895`** on the CP-341 tree `658f9ad2` — **1,861 files / 60,666,917 B / sha256 `8f43258d…` / 6/6**; gate **valid:false / blocked / releaseReady:false / 8 blocks**, all six effective flags false. Predates w604–w617 and is **stale again — lead refresh pending after CP-342**; no refresh claimed here.
- Ledger snapshot `6292561c` (w618) includes the w617 pin batch; `2229dd41` adds only w618's ledger docs/evidence/tests (no product source), and this checkpoint adds docs only.
- **This lane:** docs only — `git diff --check` + `node scripts/secret-scan.mjs`; no tests, no Keychain access.

## 5. Docs changed with this checkpoint

| File | Change |
|---|---|
| `docs/implementation/CURRENT_CHECKPOINT.md` | Prepended **CP-2026-12-23-342**; historical CP entries untouched. |
| `README.md` | Status/current checkpoint, ledger, Help v1.4.3, wave outcomes, R01 state; current checkpoint link → CP-342; register link + this snapshot link. |
| `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` | Rewritten as **CP-342** register: gates at `2229dd41`, wave outcomes w604–w618, remaining priorities/owners, test boundary, honest gaps and updated **Arabic milestone table**. |
| `docs/implementation/workstreams/v7-cp342-round128.md` | This round-128 wave snapshot (new). |

## 6. Verification (this worktree)

```bash
node scripts/secret-scan.mjs   # passed — 2252 tracked text files, 0 findings (current tree only)
git diff --check               # clean, exit 0
```

No tests, no Keychain/SecureStore/credential access, no merge/rebase/push performed by this lane.

## 7. Limits — do not imply

- Not a full-suite green claim; **no full suite after CP-339**; R01 stale again (pending lead refresh).
- Not R02/C4 accepted/qualified; not R05 qualified; Help not reviewed; update signing not complete; SW-357-F2 not closed; **PWR not wired/qualified**.
- No production release GO.
