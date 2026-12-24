# V7.1 Delivery Review — Final Acceptance Register (CP-347)

**Status:** active delivery-review acceptance register · **no release GO** · 0 real qualification days · optional flags default OFF.

> **CP-347 SHALL LOCAL-FIRST STEER (effective 2026-12-24; main `746928e1`):** routine GitHub Actions/uploads/capacity polling/train leases suspended; local-only transition patch + L0–L4 pipeline prepared, nothing applied remotely; all prior acceptance/Done figures are historical leads to rebaseline (W378-G1/G2 High, G4, SW-357-F2; QA 5/5 read-only no producer/unkeyed; W581-F2/F4 open; Help RED; no GO). Full details: `docs/implementation/workstreams/v10-local-first-steer-2026-12-24.md`.
**Task:** SW-634 independent Help audit + SW-635 PWR-HELP-V146 + CP-345 · **Task tree:** `tree-5b69afa374319480` · **Branch:** `lead/round130-cp344` · **Main wave base:** `10124856` (PR #6 CI merge `462b253c`; Help v1.4.5 `4fddf9a2`; audit `848c59e7`; Help v1.4.6 `10124856`) · **As of:** 2026-12-23 (Asia/Dubai).

This register records acceptance state after the GitHub Actions remediation (PR #6), the independent PWR Help audit (w634) and Help v1.4.6 fixes (w635). It supersedes the CP-344 register in git history. It is acceptance input, **not** a readiness claim and **not** independent validation.

> **Read this first — test volume is not readiness.** The last full macOS suite remains **CP-339 at `6e40b048`** (4873 tests · 4795 pass · 1 fail · 77 skipped); the macOS Keychain stop still prevents an unfiltered full run. Linux GitHub Actions was green on PR run `51382678786` (test 7m38s), main run `51385852041` (test 8m04s; 5363/5211/0/152) main run `51397534081` at `a7619b42` (test 9m03s, 17:45:43–17:54:46; **5364 tests · 5212 pass · 0 fail · 0 cancelled · 152 skipped**) and main run `51405102872` at `ec9bbc61` (test 10m10s, 18:19:55–18:30:05; **5383 tests · 5231 pass · 0 fail · 0 cancelled · 152 skipped**; opt-in live/macOS-only host-probe skips). R01 was last refreshed at `a7619b42` for CP-344 (1914 files / 62,606,718 B / `sha256:e68c1bf1…`) and is stale after the final CP-345 corrections; an evidence-only refresh follows this clean docs commit. Final main CI `51405102872` on the CP-345/Help v1.4.6 tree was green before this small docs correction; a final main run after the evidence commit is the closing gate. None of the gates below is qualified by test volume or by this register.

## 1. Acceptance gates at CP-345

| # | Gate | Actual state | Independent evidence / gap | Verdict |
|---|---|---|---|---|
| A1 | **R02 / restore security** | Genuine synthetic account ledger passes with 0 blockers; restore hardened 19 tables / 12 durable-job collections / outbox / controls; owner-only route + Settings UI wired; legacy/account-free archive blocked exactly 2 `account_manifest_missing`. Limits: unkeyed SHA-256 seals (W581-F2), column-name-only credential scan (W581-F3), other metadata rows copied (W581-F4). | w581 6 tests / 95 matrix PASS; w598 10/10 incl. 4 Chromium; w613 8/8 incl. 4 Chromium; no independent acceptance of R02/C4. | **MODEL PASS — NOT R02/C4 QUALIFIED / NOT ACCEPTED** |
| A2 | **R05 strict faultLab** | Evidence-level PASS: 9/9 scenarios, 31/31 criteria, 31/31 negative controls detected, 0 blockers; watchdog/Steer wiring independent PASS; w627 pins app.js `bcfa2169…` with historical w417/w436 reports still failing/byte-unchanged. | w573 independent 9/9; w572 14/14; w590 4 HTTP + 1 Chromium; no independent post-fix audit of w608; **faultLab remains pure/unwired**; no live fault/qualification run. | **EVIDENCE-LEVEL PASS — NOT QUALIFIED** |
| A3 | **SW-357-F2 qualification cores** | **PARTIAL — 2 of 5 pure cores wired**: w564 `evidenceGate` (via lifecycleEvidenceAdapter) + w625 `ownerReadinessReport` from verified persisted v7.1 state (always NO-GO today because required owner inputs are not persisted). | w564 tests + w625 13 wiring / 75 related; **no independent post-fix audit**; verificationDossier, permissionRehearsal, faultLab remain unwired; no real qualification receipts. | **PARTIAL** |
| A4 | **Help H01/H07/H08** | Source **v1.4.6** (607,089 B / raw `cda7202d…` / semantic `dd7342f6…`); counts unchanged 30/18/160+160/60/101/72/20/262. w634 independent AI static/wired audit **PASS_WITH_FINDINGS** (3 Low docs-accuracy): W634-F1 false deep-frozen HTTP-transport claim; W634-F2 wrong wayfinding My Devices vs rendered **Remote Control**; W634-F3 Refresh-only absolute claim. w635 fixes: read-only JSON reports (frozen pure server sub-reports vs unfrozen route HTTP/browser JSON); **Remote Control → Device Power & Recovery** EN+AR; GET on open + explicit Refresh + current-view reload, no timer/polling. 101 embedded pure entries; 39 PWR ids (36 hooked, exactly 3 unmapped). `v3-client` 33,229 lines / 2,829,343 B / `6c3bc6b6…`; app.js unchanged `bcfa2169…`. | w634 audit 19/19 (311 related: 304 pass / 0 fail / 7 opt-in skip); w635 targeted 43 files / 390 tests (375 pass / 0 fail / 15 opt-in skip); H08 static recompute **1,039 controls / 997 hooked / 42 missing / 95.96% RED / 164 ? triggers**; **reviewed:false, 18 critical pending, 0/18 independent human review, no post-v1.4.6 human acceptance**. Evidence `v10-help-pwr-v145-independent-audit-2026-12-23.json`, `v7-help-pwr-v146-2026-12-23.json`; v1.4.4/v1.4.5 evidence frozen. | **RED / NOT REVIEWED — no Help GO** |
| A5 | **PWR — Device Power & Recovery** | Read-only wired w620: owner-only GET `/api/v1/v7/power-recovery/readiness` + My Devices read-only panel rendered in Remote Control view; independent w629 PASS with one Low W629-O1 fixed w630; absent default all untested; `actionsAvailable:false`, `probesPerformed:false`; no POST/action/probe/scheduler/persistence. Intel x86_64 present but **untested**; thresholds/transfer/account-isolation unmapped. | w629 14 audit tests; w634 audit corroborated owner-only GET, default-deny gate, no request inputs, no polling/probes/actions; w633/w635 were content-only. No real hardware/power/relay/network evidence. | **READ-ONLY / SYNTHETIC ONLY — NOT QUALIFIED** |
| A6 | **W378-G1/G2/G4 + production signing** | PARTIAL: installed/tested/test-receipt/signing facts absent; CLI/direct parity tested but no production trusted key, codesign/notarization/Authenticode, cert chain/revocation/TSA; beta modelled/observed but no producer/beta artifact; route stays Unknown, never Verified. | w571 8/8; no production keys/artifacts. | **PARTIAL — BLOCKED on owner signing/producer decisions** |
| A7 | **CI / delivery capacity control** | PR #6 merged `462b253c`; actual PR run `51382678786` success (test 7m38s), main run `51385852041` success (single `ci`, test 8m04s; 5363/5211/0/152), main run `51397534081` on `a7619b42` success (test 9m03s; **5364/5212/0/152**), main run `51405102872` on `ec9bbc61` success (test 10m10s; **5383/5231/0/152**). Change-aware classifier, hard timeouts, 900s test wall budget, caches, Node 24 pin, per-ref safe concurrency, non-cancelling release workflow, hourly allowlisted stale-run audit, Dependabot npm/actions groups. | Before stress window: 22 runs for 11 pushes, 13 active ci/security runs, older failing run 55 test failures. After: one CI run per ref; no duplicate security workflow on push/PR. Four Dependabot-triggered PR runs were cancelled after merge to release shared capacity; no active Shall ci/security at closure; old Dependabot PRs remain open. | **DELIVERED / VERIFIED in GitHub Actions** — not a product release gate closure |

## 2. Ledger and validation

- **Ledger (w632, snapshot source `580ab2c7`): 70 rows — 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN** (High 23/2/0, Medium 41/2/0, legacy Low 2/0/0). No row added/removed/flipped by CI, Help content, audit or fixes.
- Remaining PARTIAL: High `W378-G1`, `W378-G2`; Medium `W378-G4`, `SW-357-F2`.
- Ledger consistency **7/7**; independent ledger validation **10/10**; CI governance **7/7**; w633 Help v1.4.5 bundle 238 tests (233 pass / 0 fail / 5 skip); w634 audit suite 19/19 (311 related: 304 pass / 0 fail / 7 skip); w635 v1.4.6 targeted 43 files / 390 tests (375 pass / 0 fail / 15 opt-in skip).
- Secret scan: zero findings in actual CI `secret-scan` jobs; no Keychain/SecureStore/credentials test; no full macOS `npm test`.

## 3. Test/evidence boundary and R01

| Item | Fact |
|---|---|
| Last full macOS suite | CP-339 at `6e40b048` — 4873 tests · 4795 pass · 1 fail · 77 skipped · 0 cancelled; only failure expected stale R01; predates w560–w635 |
| Keychain stop | Unfiltered full run remains stopped after a real macOS Keychain prompt; only targeted keychain-free checks since |
| Linux GitHub Actions | PR run `51382678786` success; main run `51385852041` success (5363/5211/0/152); main run `51397534081` on `a7619b42` success (5364/5212/0/152, test 9m03s); main run `51405102872` on `ec9bbc61` success (5383/5231/0/152, test 10m10s, 18:19:55–18:30:05); final main run after this evidence commit is the closing gate |
| R01 | Last refreshed at `a7619b42` for CP-344 — 1914 files / 62,606,718 B / `sha256:e68c1bf1…`; digest valid; gate valid:false / blocked / releaseReady:false; 5 errors / 3 pending / 6 block codes; all six flags false. Stale after w634 audit + w635 Help v1.4.6 + CP-345 docs; final evidence-only refresh follows this docs commit and must be reported separately. Earlier PR #6 tree refresh at `c050e5ee`: 1912 files / 62,584,554 B / `fa30e7a5…`. |
| Ledger snapshot vs later merges | Ledger snapshot source `580ab2c7` (w632); later merges are CI governance/Linux ports + Help v1.4.5/v1.4.6 content/pins + independent audit; no ledger row change |

**Do not claim:** “full macOS suite green”, “Help reviewed”, “R02/C4 qualified”, “R05 qualified”, “PWR has real actions/probes/Intel evidence”, “SW-357-F2 closed”, “production signing complete”, or “GO”. Linux CI green is not product qualification.

## 4. Honest gaps — what is not delivered

- **Help remains RED** — 18 critical unreviewed, 0/18 independent human review, reviewed:false; H08 42 missing hooks, 95.96% RED, 164 triggers. Independent AI audit PASS_WITH_FINDINGS found 3 Low docs issues now fixed in v1.4.6; that is not human review approval; no post-v1.4.6 independent human acceptance.
- **R02/C4 not accepted/qualified** — limits W581-F2/F3/F4, legacy blocked exactly 2; no independent acceptance.
- **SW-357-F2 PARTIAL** — 2 of 5 pure cores wired; three remain unwired (`verificationDossier`, `permissionRehearsal`, `faultLab`); no independent post-fix audit.
- **PWR read-only + synthetic only** — no real device/battery/relay/network/Intel execution or qualification day; thresholds/transfer/account-isolation have no rendered control; Intel x86_64 untested.
- **R05 evidence-level only** — faultLab pure/unwired; no live qualification.
- **No production signing/keys/producer/beta artifact** — W378-G1/G2/G4 PARTIAL; no signed installed candidate.
- **0 real qualification days; no release GO.** Open observation debt remains: W553-O1, W544-F1, W581-F2/F3/F4, W594-F1 Info, W554-F1/F2, SW-566-F2/F3, G-W561-3, W613/W615/W572/W607 post-fix audit gaps as recorded in CP-343 history.
- Repository is **public** on GitHub; hosting setting only, not release status.

## 5. Arabic milestone summary

| المجال | الحالة عند CP-345 |
|---|---|
| CI / GitHub Actions | **مُسلَّم ومُتحقق فعليًا**: PR #6 عند `462b253c`؛ PR run `51382678786`، main run `51385852041`، main run `51397534081`، وmain run `51405102872` أخضر؛ آخر تشغيل 5383 اختبارًا، 5231 نجح، 0 فشل، 152 تخطيًا |
| PWR Help | **v1.4.6 محتوى مصحّح بعد تدقيق w634 المستقل** (PASS_WITH_FINDINGS: 3 Low أُصلحت)؛ 607,089 B / `cda7202d…` / semantic `dd7342f6…`؛ **لكن Help ما زال RED** (`reviewed:false`، 18 critical، 0/18 independent human review، H08 42 missing) |
| PWR / الجهاز | **قراءة فقط + اصطناعي**؛ الـGET owner-only فقط؛ الـpanel داخل Remote Control؛ لا إجراءات/فحوص/عتاد حقيقي؛ Intel x86_64 **untested** |
| R02/C4 · R05 · SW-357-F2 | R02/C4 **غير مؤهل**؛ R05 **evidence-level فقط**؛ SW-357-F2 **PARTIAL 2/5** |
| R01 | آخر تحديث عند `a7619b42` لـ CP-344 (1914 ملفًا / 62,606,718 B / `e68c1bf1…`)، وسيُحدَّث بعد commit وثائق CP-345؛ البوابة **blocked / releaseReady:false** |
| الحكم | **0 يوم تأهيل حقيقي؛ لا GO.** |

**One-line state:** CI remediation is merged and verified in actual GitHub Actions; independent Help audit corroborated read-only wiring and found 3 Low wording issues, all fixed in v1.4.6, while Help stays RED/unreviewed by humans; ledger remains 70 rows 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN; R02/C4, R05 qualification, production signing, PWR hardware evidence, real qualification days and final R01 refresh remain open — **no release GO**.
