# V7.1 Delivery Review — Final Acceptance Register (CP-344)

**Status:** active delivery-review acceptance register · **no release GO** · 0 real qualification days · optional flags default OFF.
**Task:** CI follow-through + SW-633 PWR-HELP-V145 + CP-344 · **Task tree:** `tree-5b69afa374319480` · **Branch:** `lead/round130-cp344` · **Main wave base:** `4fddf9a2` (PR #6 CI merge `462b253c`; PWR Help v1.4.5 merge `4fddf9a2`) · **As of:** 2026-12-23 (Asia/Dubai).

This register records acceptance state after the GitHub Actions remediation (PR #6) and the PWR Help v1.4.5 content slice. It supersedes the CP-343 register in git history. It is acceptance input, **not** a readiness claim and **not** independent validation.

> **Read this first — test volume is not readiness.** The last full macOS suite remains **CP-339 at `6e40b048`** (4873 tests · 4795 pass · 1 fail · 77 skipped); the macOS Keychain stop still prevents an unfiltered full run. Linux GitHub Actions is green on PR run `51382678786` and main run `51385852041`: **5363 tests · 5211 pass · 0 fail · 0 cancelled · 152 skipped** (opt-in live/macOS-only host-probe skips). The R01 evidence was refreshed at `c050e5ee` (1912 files / 62,584,554 B / `sha256:fa30e7a5…`) and is stale after Help v1.4.5 + CP-344 docs; an evidence-only refresh follows this docs commit. None of the gates below is qualified by test volume or by this register.

## 1. Acceptance gates at CP-344

| # | Gate | Actual state | Independent evidence / gap | Verdict |
|---|---|---|---|---|
| A1 | **R02 / restore security** | Genuine synthetic account ledger passes with 0 blockers; restore hardened 19 tables / 12 durable-job collections / outbox / controls; owner-only route + Settings UI wired; legacy/account-free archive blocked exactly 2 `account_manifest_missing`. Limits remain: unkeyed SHA-256 seals (W581-F2), column-name-only credential scan (W581-F3), other metadata rows copied (W581-F4). | w581 6 tests / 95 matrix PASS; w598 10/10 incl. 4 Chromium; w613 8/8 incl. 4 Chromium; no independent acceptance of R02/C4. | **MODEL PASS — NOT R02/C4 QUALIFIED / NOT ACCEPTED** |
| A2 | **R05 strict faultLab** | Evidence-level PASS: 9/9 scenarios, 31/31 criteria, 31/31 negative controls detected, 0 blockers; watchdog/Steer wiring independent PASS; w627 pins app.js `bcfa2169…` with historical w417/w436 reports still failing/byte-unchanged. | w573 independent 9/9; w572 14/14; w590 4 HTTP + 1 Chromium; no independent post-fix audit of w608; **faultLab remains pure/unwired**; no live fault/qualification run. | **EVIDENCE-LEVEL PASS — NOT QUALIFIED** |
| A3 | **SW-357-F2 qualification cores** | **PARTIAL — 2 of 5 pure cores wired**: w564 `evidenceGate` (via lifecycleEvidenceAdapter) + w625 `ownerReadinessReport` from verified persisted v7.1 state (always NO-GO today because required owner inputs are not persisted). | w564 tests + w625 13 wiring / 75 related; **no independent post-fix audit**; verificationDossier, permissionRehearsal, faultLab remain unwired; no real qualification receipts. | **PARTIAL** |
| A4 | **Help H01/H07/H08** | Source **v1.4.5** (605,764 B / raw `d5ea50aa…` / semantic `2565a683…`); counts unchanged: 30 articles / 18 critical / 160+160 sections / 60 examples / 101 interactive entries / 72 errorCodes / 20 flags / 262 queries. PWR article + contextual answers now say the owner-only read-only GET route and My Devices panel are wired (server-injected facts, on-open + explicit Refresh GET only, all-untested default, no polling/probes/actions/real device). 101 embedded pure entries; 39 PWR ids (36 hooked, 3 unmapped). `v3-client` 33,225 lines / 2,828,948 B / `aa84a921…`; app.js unchanged `bcfa2169…`. | w633 targeted 238 tests (233 pass / 0 fail / 5 opt-in skips); H08 static pins still **1,039 controls / 997 hooked / 42 missing / 95.96% RED / 164 ? triggers**; **reviewed:false, 18 critical pending, 0/18 independent, no post-v1.4.5 re-audit or human acceptance**. | **RED / NOT REVIEWED — no Help GO** |
| A5 | **PWR — Device Power & Recovery** | Read-only wired w620: owner-only GET `/api/v1/v7/power-recovery/readiness` + My Devices panel; independent w629 PASS with one Low W629-O1 fixed w630; absent default all untested; `actionsAvailable:false`, `probesPerformed:false`; no POST/action/probe/scheduler/persistence. Intel x86_64 present but **untested**; thresholds/transfer/account-isolation unmapped. | w629 14 audit tests; w633 content-only wording correction, no new hardware/action evidence; no real hardware/power/relay/network evidence. | **READ-ONLY / SYNTHETIC ONLY — NOT QUALIFIED** |
| A6 | **W378-G1/G2/G4 + production signing** | PARTIAL: installed/tested/test-receipt/signing facts absent; CLI/direct parity tested but no production trusted key, codesign/notarization/Authenticode, cert chain/revocation/TSA; beta modelled/observed but no producer/beta artifact; route stays Unknown, never Verified. | w571 8/8; no production keys/artifacts. | **PARTIAL — BLOCKED on owner signing/producer decisions** |
| A7 | **CI / delivery capacity control** | PR #6 merged `462b253c`; actual PR run `51382678786` success (test 7m38s) and main run `51385852041` success (single `ci` run, test 8m04s; 5363 tests 5211 pass 0 fail 152 skip). Change-aware classifier, hard timeouts, 900s test wall budget, caches, Node 24 pin, per-ref safe concurrency, non-cancelling release workflow, hourly allowlisted stale-run audit, Dependabot npm/actions groups. | Before stress window: 22 runs for 11 pushes, 13 active ci/security runs, older failing run 55 test failures. After: one CI run per ref; no duplicate security workflow on push/PR. Four Dependabot-triggered PR runs were cancelled after merge to release shared capacity; no active Shall ci/security at closure. | **DELIVERED / VERIFIED in GitHub Actions** — not a product release gate closure |

## 2. Ledger and validation

- **Ledger (w632, snapshot source `580ab2c7`): 70 rows — 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN** (High 23/2/0, Medium 41/2/0, legacy Low 2/0/0). No row added/removed/flipped by CI or Help v1.4.5.
- Remaining PARTIAL: High `W378-G1`, `W378-G2`; Medium `W378-G4`, `SW-357-F2`.
- Ledger consistency **7/7**; independent ledger validation **10/10**; merged Help/ledger/CI targeted **62 tests — 61 pass / 0 fail / 1 opt-in skip**; w633 bundle **238 — 233 pass / 0 fail / 5 skip**; CI governance **7/7**.
- Secret scan: zero findings in actual CI `secret-scan` jobs; no Keychain/SecureStore/credentials test; no full macOS `npm test`.

## 3. Test/evidence boundary and R01

| Item | Fact |
|---|---|
| Last full macOS suite | CP-339 at `6e40b048` — 4873 tests · 4795 pass · 1 fail · 77 skipped · 0 cancelled; only failure expected stale R01; predates w560–w633 |
| Keychain stop | Unfiltered full run remains stopped after a real macOS Keychain prompt; only targeted keychain-free checks since |
| Linux GitHub Actions | PR run `51382678786` success; main run `51385852041` success — 5363 tests / 5211 pass / 0 fail / 0 cancelled / 152 skipped; final CP-344/Help tree run is the closing gate |
| R01 | Refreshed at `c050e5ee` on PR #6 tree — 1912 files / 62,584,554 B / `sha256:fa30e7a5…`; digest valid; gate valid:false / blocked / releaseReady:false; 5 errors / 3 pending / 0 info; 6 block codes; all six flags false. Stale after Help v1.4.5 + CP-344 docs; final evidence-only refresh follows this docs commit and must be reported separately |
| Ledger snapshot vs later merges | Ledger snapshot source `580ab2c7` (w632); later merges are CI governance/Linux ports + Help v1.4.5 content/pins; no ledger row change |

**Do not claim:** “full macOS suite green”, “Help reviewed”, “R02/C4 qualified”, “R05 qualified”, “PWR has real actions/probes/Intel evidence”, “SW-357-F2 closed”, “production signing complete”, or “GO”. Linux CI green is not product qualification.

## 4. Honest gaps — what is not delivered

- **Help remains RED** — 18 critical unreviewed, 0/18 independent, reviewed:false; H08 42 missing hooks, 95.96% RED, 164 triggers; no post-v1.4.5 independent re-audit/human acceptance. Content wording is now honest about read-only wiring; that is not review approval.
- **R02/C4 not accepted/qualified** — limits W581-F2/F3/F4, legacy blocked exactly 2; no independent acceptance.
- **SW-357-F2 PARTIAL** — 2 of 5 pure cores wired; three remain unwired; no independent post-fix audit.
- **PWR read-only + synthetic only** — no real device/battery/relay/network/Intel execution or qualification day; thresholds/transfer/account-isolation have no rendered control.
- **R05 evidence-level only** — faultLab pure/unwired; no live qualification.
- **No production signing/keys/producer/beta artifact** — W378-G1/G2/G4 PARTIAL; no signed installed candidate.
- **0 real qualification days; no release GO.** Open observation debt remains: W553-O1, W544-F1, W581-F2/F3/F4, W594-F1 Info, W554-F1/F2, SW-566-F2/F3, G-W561-3, W613/W615/W572/W607 post-fix audit gaps as recorded in CP-343 history.
- Repository is **public** on GitHub; hosting setting only, not release status.

## 5. Arabic milestone summary

| المجال | الحالة عند CP-344 |
|---|---|
| CI / GitHub Actions | **مُسلَّم ومُتحقق فعليًا**: PR #6 مدمج عند `462b253c`؛ PR run `51382678786` وmain run `51385852041` أخضران؛ 5363 اختبارًا، 5211 نجح، 0 فشل، 152 تخطيًا |
| PWR Help | **v1.4.5 محتوى مصحّح** ليعكس المسار واللوحة للقراءة فقط؛ 605,764 B / `d5ea50aa…`؛ **لكن Help ما زال RED** (`reviewed:false`، 18 critical، 0/18 independent، H08 42 missing) |
| PWR / الجهاز | **قراءة فقط + اصطناعي**؛ لا إجراءات/فحوص/عتاد حقيقي؛ Intel x86_64 **untested** |
| R02/C4 · R05 · SW-357-F2 | R02/C4 **غير مؤهل**؛ R05 **evidence-level فقط**؛ SW-357-F2 **PARTIAL 2/5** |
| R01 | مُحدَّث سابقًا عند `c050e5ee` (1912 ملفًا / 62,584,554 B / `fa30e7a5…`)، وسيُحدَّث بعد commit الوثائق؛ البوابة **blocked / releaseReady:false** |
| الحكم | **0 يوم تأهيل حقيقي؛ لا GO.** |

**One-line state:** CI remediation is merged and verified in actual GitHub Actions; PWR Help v1.4.5 now accurately describes the read-only wired route/panel while Help stays RED/unreviewed; ledger remains 70 rows 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN; R02/C4, R05 qualification, production signing, PWR hardware evidence, real qualification days and final R01 refresh remain open — **no release GO**.
