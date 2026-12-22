# Shall Control Center — V7.0 Owner Handover / تسليم المالك
## Arabic executive summary + English technical evidence index (E4)

**As of:** 2026-12-22 (Asia/Dubai) · **Branch:** `swarm/v7-register-handover` · **HEAD / integration tip:** `4ed7b055ccd9f36152901810ff8ebf324365548f` (`4ed7b05`) · **Original baseline:** `cc1fc6214b05cf52642c8e990c3cd1c75ff2eed9` (`cc1fc62`) · **Worktree:** `.worktrees/worker-239-v7-register`.

**Scope:** docs only (w239) — this new file plus refreshed `V7_REQUIREMENTS_REGISTER.md` and `V7_BASELINE_AND_PROGRESS_MATRIX.md`. No code, test, migration, evidence file, old register or `CURRENT_CHECKPOINT.md` change. This pass did **not** re-run tests; it reads recorded evidence at `4ed7b05` and states its limits.

**Key figures:** 75 commits since baseline · 67 migrations · recorded default suite **2376 tests / 2336 pass / 0 fail / 40 skipped** · **qualification 0 days** · **live plugins 5/40** · 37 V7 screenshots · 0 recordings · 8 V7 opt-in gates passed standalone (no combined sweep at tip).

> ## الحكم: **مرشّح مع قيود (Candidate with limitations)** — ليس «جاهزًا» (Ready) ولا اكتمالًا لـ V7.0.
> **Verdict: Candidate with limitations — NOT Ready for V7.0.** Substantial V6.6/V7 code, APIs and several Settings UIs are merged, and E2 is 10/10 at recorded evidence levels, but qualification is 0 real days, live plugins are 5/40, there is no V7 packaged/signed build, and routing, Night Shift and mobile transport have no end-to-end dispatch. Safety gates are not averaged away.

---

## 1. الملخص التنفيذي — العربية (Arabic executive summary)

**الأساس والحصيلة.** بدأ العمل من خط الأساس `cc1fc62` (سجلّ من 225 متطلبًا). وعلى الرأس `4ed7b05` (22 ديسمبر 2026) صار السجلّ: **22 Live verified · 5 Implemented simulated · 154 Partial · 6 Pending · 2 Blocked · 36 Configuration required** (السجلّ الكامل في `V7_REQUIREMENTS_REGISTER.md`). منذ الأساس اندمجت **75 Commitًا** و**67 Migration** (آخرها `0067_v66_schedules.sql`). مجموع الاختبارات المسجّل على `4ed7b05`: **2376 اختبارًا / 2336 ناجحًا / 0 فاشل / 40 متخطّى** — قيم مسجّلة من CP-302 وREADME، لم تُعَد في مراجعة التوثيق هذه.

**ما سُلّم (English feature names).**
- **Settings UX & Models** (كانا قبل الأساس: sidebar/search/plugins/themes · Models auto-detect + curated marketplace بمحاكاة simulation)، **white icon**، **multi-window restore** (ساكن/static فقط)، **Windows portable target** (ساكن/static فقط، بلا تشغيل Windows).
- **B1 Schedules**: migration 0067 + 10 APIs + **Settings → Schedules UI** + **opt-in schedule executor** (`SHALL_SCHEDULE_EXECUTOR=1`, افتراضيًا OFF).
- **B2 Provider routing APIs** (inventory/policy/decide/handoff؛ بلا UI — w238 قيد العمل) و**B3 Auto Team APIs** (templates/plans/ownership/handoff/review؛ بلا UI).
- **B4 Run watchdog** + wire + **opt-in admission block** + Settings Controls view (استشاري؛ لا kill/reassign).
- **C1**: **Budget ledger** + **opt-in enforcement** (`SHALL_V7_BUDGET_ENFORCEMENT=1`)، **authenticated approvals + Mission approval inbox UI**، **Night Shift** controller + owner routes + **Settings V7 Mission UI** (بلا dispatch/executor).
- **C2 Hardware Intelligence** + **opt-in hardware cap** (`SHALL_V7_HARDWARE_ENFORCEMENT=1`) + Settings Controls UI. **C3 Context Manager** APIs + **Settings → V7 Data & Memory UI**. **C4 encrypted backup + staged/selective restore** APIs + same UI (بلا scheduling/keychain).
- **D1 Mission Control / morning report** owner APIs + **Settings V7 Mission Control UI**. **D3 remote-control** core + **22 owner runtime routes** + **Settings → Remote Control UI** — لكن **بلا mobile transport أو relay أو WebSocket/SSE أو push أو PWA أو QR renderer أو phone UI**.
- **E2 ten-prompt exercise**: **10/10** موزونة ومُوثّقة عند مستوى الدليل المسجّل لكل صف. الصفوف **1,2,4,6,7,8** runtime-wired؛ الصفوف **3,5,9,10** بمستوى fixture / pure-module فقط؛ **E2-11**: أربعة من خمسة سيناريوهات أعطال runtime e2e (إعادة اتصال الهاتف pure-module فقط). يوجد **تأكيد فاشل متعمّد مُسجَّل**. هذا ليس إثباتًا لصلاحية إنتاجية.
- **E3**: stress تشغيلي 1,000 queued / 10,000 history / 4 workspaces، ثم **إعادة تشغيل بعد الإصلاحات**: 841 رسالة عبر offset+cursor، SQLITE_FULL → 507 بلا orphan، `watchdog.runs` مسقوفة عند 204 (200 غير نشطة + 4 نشطة) بثبات 0 B، ومؤقّت stop متبقٍّ 0. أُصلح سبب flake في benchmark (alias منفذ macOS) بـ `127.0.0.1` صريح: 800 تشغيل محمّل بلا فشل، والمجموعة الكاملة مرّت مرّتين.

**القيود وأفعال المالك (لا ادّعاء Ready).**
- **بيانات اعتماد Google الحقيقية والمورّدين غير متاحة**: الإضافات الحيّة **5/40** فقط (Docker, Git, Playwright, SQLite, Ollama — محليّة على هذا الجهاز)؛ 35 تحتاج تهيئة. لم يُجرَّب أي OAuth حقيقي؛ كل المصادقة عبر loopback IdP.
- **CUA / native macOS غير مُتحقَّق**: لا Dock click حيّ، لا Screen Recording/VoiceOver. لا **Developer ID/notarisation** ولا **signed updater**؛ لا يوجد **V7 DMG**: آخر تطبيق مثبَّت مسجّل `96bf234` (قبل عمل V7) وآخر DMG `v64-final-dmg15` من `405121d`.
- **Windows runtime** غير مُتحقَّق (ZIPs/launchers ساكنة فقط). **الهاتف الفعلي و off-LAN** غير مُتحقَّقين (D3-01 Blocked؛ لا يوجد transport).
- **14-day qualification = 0 يومًا** (Pending)؛ الإجهاد المُسرَّع لا يُحسب بديلًا.
- **AutoTeam/routing UI (w238)** قيد العمل؛ **أهداف الأداء (w237)** معلّقة. **لا end-to-end dispatch** للتوجيه أو Night Shift أو mobile transport. الحماية (budget/hardware/watchdog) وschedule executor **مُعطّلة افتراضيًا** وتحتاج قرار المالك.
- **لا جدولة backup مشفّر ولا keychain/key rotation ولا restore لقاعدة البيانات الحيّة**؛ النسخ الاحتياطي المشفّر يعمل عند الطلب فقط.
- القياسات المتاحة قياسات in-process محدودة (20 عيّنة/نقطة، جولة واحدة) — **ليست** أهداف «≤200ms p95 / ≤5s / ≤1s» ولا مقارنة A/B مضبوطة. **لا يوجد تسجيل تفاعلي** في `reports/` (لقطات فقط).

**الخطوة الآتية الآمنة.** اقرأ هذا الملف والسجلّ والمصفوفة؛ ابدأ من قسم Rollback و«أفعال المالك» أدناه. لا تعلن Ready ولا تشغّل أعلام الحماية أو الـexecutor قبل قرار المالك، ولا تشغّل real Google/vendor/phone/Windows/updater بلا إذن.

---

## 2. English technical evidence index

### 2.1 Baseline vs delivered (`cc1fc62` → `4ed7b05`, 75 commits)

| Capability (English feature name) | Baseline `cc1fc62` | Delivered at `4ed7b05` | Requirement IDs | Key commits (feat / merge) | Evidence |
|---|---|---|---|---|---|
| Settings UX, Models marketplace | w202/w205 live/simulated | unchanged code; later V7 Settings cards added separately | `V7-X-01…X-04` | pre-baseline `baf1d6a`/`12c4c9b` | `workstreams/v65-settings-ux.md`, `v65-models-marketplace.md` |
| White icon, native multi-window, Windows portable | w203/w201/w204 | unchanged; multi-window/Windows still static only | `V7-X-05…X-07` | pre-baseline | `v64-icon-white.md`, `v64-multiwindow2.md`, `v64-windows.md` |
| Schedules B1 | not built | migration 0067, `schedules.js`, 10 APIs, Settings Schedules UI, opt-in executor (16 tests) | `B1-05` | `826be6a`/`5fb4123`; `873d289`/`c3d2353`; `5b22715`/`503d394` | `v66-schedules.md`, `v7-schedules-ui.md`, `v7-schedule-executor.md` |
| Provider routing B2 | router heuristics only | `providerRouting.js` (25), persisted owner APIs 53 routing+team routes, strict/failure/cooldown/caps/handoff; no UI, no dispatch | `B2-01…B2-04` | `ea0b8b1`/`fbf1976`; `28de832`/`27aeda4` | `v66-provider-routing.md`, `v7-routing-team-wiring.md` |
| Auto Team B3 | absent | templates, plan graph, assignment, ownership tokens, handoff, review; APIs only; no dispatch | `B3-01…B3-04` | `3ede8f8`/`1e134aa`; `28de832`/`27aeda4` | `v66-auto-team.md`, `v7-routing-team-wiring.md` |
| Run watchdog B4 | absent | `runWatchdog.js` (17), runtime progress/heartbeat wiring, bounded runs, opt-in admission block + ack, Settings view; advisory only | `B4-06` | `56bd049`/`4e47830`; `f376129`/`c2f8e3d`; `606514c`/`87e80e5`; `a30a4f8`/`95034c2` | `v66-watchdog.md`, `v7-runtime-wiring.md`, `v7-runtime-enforcement.md` |
| Budget C1 | accounting only | `budgetLedger.js` (22), runtime ledger APIs, UI, opt-in reserve/reconcile gate before dispatch | `C1-01`, `C1-02` | `b3cce76`/`df4913b`; `f376129`/`c2f8e3d`; `606514c`/`87e80e5`; `33561a9`/`ba37304` | `v7-budget-ledger.md`, `v7-runtime-wiring.md`, `v7-runtime-enforcement.md` |
| Approvals C1 | service/inbox basic | step/criterion bound to current goal revision + criterion hash + digest + expiry; approve-once/reject/request_changes; context; Mission inbox UI | `C1-03` | `f11386f`/`5a36ecb` | `v7-approvals.md`, `v7-approvals-ui-live-e2e.json` |
| Night Shift C1 | label only | pure controller (24), durable owner routes `v7.nightshift.state.v1`, Settings Mission UI preview/start/tick/stop/decide; **no executor** | `C1-04` | `815af69`/`889e355`; `2e6ea87`/`fff845e`; `fa61259`/`5be0c45` | `v7-nightshift.md`, `v7-orchestration-wiring.md`, `v7-mission-ui.md` |
| Hardware C2 | resource profiles | `hardwareIntelligence.js` (40), evaluator/API, opt-in concurrency cap, Settings Controls UI | `C2-01`, `C2-02` | `78b9486`/`5294ba6`; `606514c`/`87e80e5`; `33561a9`/`ba37304` | `v7-hardware-intelligence.md`, `v7-runtime-enforcement.md` |
| Context Manager C3 | memory bits only | `contextManager.js` (24), owner `/api/v1/v7/context` APIs, Settings V7 Data & Memory UI | `C3-01…C3-04` | `0941274`/`d676f74`; `6312f40`/`9c89966`; `c300eb1`/`38af3f2` | `v7-context-manager.md`, `v7-context-backup-wiring.md`, `v7-context-backup-ui.md` |
| Encrypted backup C4 | existing basic backup | `encryptedBackup.js` (24), APIs, staged selective restore, retention, epoch gates, Settings UI; **no scheduling/keychain/live-DB restore** | `C4-02…C4-04` | `4cb5a8c`/`db66b40`; `6312f40`/`9c89966`; `c300eb1`/`38af3f2` | `v7-encrypted-backup.md`, `v7-context-backup-wiring.md` |
| Mission Control / morning report D1 | absent | `missionControl.js` (26), owner `/api/v1/v7/mission-control` + `/morning-report`, Settings V7 Mission UI, approvals decoration | `D1-01`, `D1-02`, `D1-04` | `c45d6c6`/`f3e68ee`; `2e6ea87`/`fff845e`; `fa61259`/`5be0c45`; `f11386f`/`5a36ecb` | `v7-mission-control.md`, `v7-orchestration-wiring.md`, `v7-mission-ui.md` |
| Remote control D3 | relay pairing bits | `remoteControl.js` (26), `v7RemoteRuntime.js` 22 owner routes, journal replay, strong-confirm, travel readiness, Settings Remote Control UI; **no transport/phone UI** | `D3-02…D3-05` | `c880ff6`/`0981490`; `fd23bbc`/`d21ff69`; `7576a56`/`2e6b43d` | `v7-mobile-replay.md`, `v7-remote-wiring.md`, `v7-remote-ui.md` |
| E2 exercise | not run | 10/10 verified at recorded evidence levels; runtime-wired 1,2,4,6,7,8; fixture/pure 3,5,9,10; deliberate failing assertion | `E2-00…E2-12` | `567aebd`/`3ed057f`; `f9f7dfa`/`e1b7adc` | `v7-overnight-exercise-2026-12-22.json`, `v7-overnight-exercise.md`, `v7-e2-local-summary.md` |
| E3 stress + fixes | not run | 1,000 queued / 10,000 history / 4 workspaces; 4 findings fixed and rerun; benchmark root cause fixed | `E3-01`, `E3-03`, `E3-05` (+`E3-02` partial) | `2be7529`/`2da2926`; `a30a4f8`/`95034c2`; `138d6ed`/`ba30dde`; `b68acec`/`6eb4011` | `v7-stress-rerun-2026-12-22.json`, `v7-e3-fixes.md`, `v7-benchmark-flake.md` |
| Required handover E4 | V6 report only | this bilingual candidate handover + register refresh + matrix refresh; verdict Candidate with limitations | `E4-01…E4-04` | docs `4ed7b05` + w239 | this file, `V7_REQUIREMENTS_REGISTER.md`, `V7_BASELINE_AND_PROGRESS_MATRIX.md` |

### 2.2 Requirement register at a glance (225 rows, `V7_REQUIREMENTS_REGISTER.md`)

`22 Live verified | 5 Implemented simulated | 154 Partial | 6 Pending | 2 Blocked | 36 Configuration required` (baseline: 13 / 1 / 142 / 31 / 2 / 36).

- **Implemented simulated:** Settings Models, provider routing strict/failure/handoff, Auto Team handoff, Auto Team review, budget reservation/enforcement.
- **E2 statuses:** Live verified 00,01,02,04,06,07,08,12; Partial 03,05,09,10,11. **10/10 verified weight at recorded evidence levels** is the exercise result, not a claim all rows are runtime e2e: only 1,2,4,6,7,8 are runtime-wired.
- **Pending (6):** `A2-08` Prompt Library/branching, `A2-09` Universal Search, `B4-03` integration queue, `E1-04` packaged candidate, `E3-04` 14-day qualification (0 days), `AP5-06` related-product follow-ons.
- **Blocked (2):** `OP-02` public-visibility authority, `D3-01` physical phone/away network. **Configuration required (36):** 35 plugin rows + `AP6-15`.
- **Honest limits kept:** real Google/vendor creds, CUA native, signed updater, Windows runtime, physical mobile/off-LAN, 0 qualification days, AutoTeam/routing UI w238 in progress, performance targets w237 pending, no end-to-end dispatch for routing/Night Shift/mobile transport, no encrypted backup scheduling/keychain.
- **Live plugins 5/40:** Docker (#12), Git (#36), Playwright (#37), SQLite (#38), Ollama (#40) — machine-local; 35 Configuration required; icons 40/40 bundled.

### 2.3 Tests and environment (recorded at `4ed7b05`, not re-run in this docs-only pass)

```bash
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
# 2376 tests · 2336 pass · 0 fail · 40 skipped   (README line 16; CP-302)
```

- **Environment:** Node v24.15.0 · macOS arm64 · Apple M5 Pro, 18 logical CPUs, 64 GiB RAM (w235 evidence). Temp SQLite through all 67 migrations; loopback test IdP for auth; most tests in-process `app.request`; V7 UI gates headless Chromium 1440×900 + 390×844 emulation; E2 row 4 only used real local `qwen2.5:0.5b` (Ollama, loopback).
- **Skips (40):** 38 single-var opt-in gates + uninitialised `vendor/cezar` + optional Playwright probe. **39 unique `process.env… === '1'` names = 38 gate vars + 1 keep flag**; **8 new V7 gates** (approvals UI, context/backup UI, controls UI, mission UI, overnight E2, remote UI, schedules UI, stress E2).
- **Last combined opt-in sweep:** r93 at `3e6e867` — 27 gates + optional probe = 28/28 runs, 65/65 tests, 174 screenshots — predates w201–w236. **No all-gates sweep at `4ed7b05`.**
- **Test files added in V7 (pass counts):** `v66-schedules.test.js` 12; `v7-runtime-wiring.test.js` 8; `v7-runtime-enforcement.test.js` 10; `v7-controls-ui.test.js` 7 + live 1; `v7-context-backup-wiring.test.js` 6; `v7-context-backup-ui.test.js` 9 + live 1; `v7-orchestration-wiring.test.js` 4; `v7-mission-ui.test.js` 7 + live 1; `v7-e3-fixes.test.js` 4; `v7-approvals.test.js` 2 + `v7-approvals-ui.test.js` 2 + live 1; `v7-schedules-ui.test.js` 7 + live 1; `v7-remote-wiring.test.js` 8; `v7-remote-ui.test.js` 6 + live 1; `v7-schedule-executor.test.js` 16; `v7-stress-exercise.test.js` opt-in 1; `v7-overnight-exercise.test.js` opt-in 1; `v7-routing-team-wiring.test.js` 5; pure module tests: `runWatchdog` 17, `autoTeam` 19, `budgetLedger` 22, `encryptedBackup` 24, `providerRouting` 25, `hardwareIntelligence` 40, `contextManager` 24, `nightShift` 24, `missionControl` 26, `remoteControl` 26; benchmark regression in `packages/shall-benchmarks/test/benchmarks.test.js`.
- **Full-suite trail:** w235 rerun `2383/2343/40`; w236 twice `2371/2331/40`; w234 routing wiring local-runtime `1188/1150/38`; final recorded `4ed7b05` `2376/2336/40`.

### 2.4 Evidence index — existing paths only (sanitized, no secrets)

- **Machine-readable evidence:** `reports/evidence/v7-overnight-exercise-2026-12-22.json`; `reports/evidence/v7-stress-exercise-2026-12-22.json`; `reports/evidence/v7-stress-rerun-2026-12-22.json`; `reports/evidence/v7-controls-ui-live-e2e.json`; `reports/evidence/v7-context-backup-ui-live-e2e.json`; `reports/evidence/v7-mission-ui-live-e2e.json`; `reports/evidence/v7-approvals-ui-live-e2e.json`; `reports/evidence/v7-schedules-ui-live-e2e.json`; `reports/evidence/v7-remote-ui-live-e2e.json`; `reports/evidence/v65-optin-r93-2026-12-22.json`; `reports/evidence/v64-final-dmg15-2026-12-22.json`.
- **Sanitized screenshots (37 `reports/screenshots/v7-*.png`):**
  - Controls (4): `v7-controls-ui-desktop.png`, `v7-controls-ui-desktop-hardware.png`, `v7-controls-ui-desktop-watchdog.png`, `v7-controls-ui-mobile.png`.
  - Data & Memory (7): `v7-context-backup-ui-desktop-backups.png`, `v7-context-backup-ui-desktop-context-query.png`, `v7-context-backup-ui-desktop-context.png`, `v7-context-backup-ui-desktop-live-commit.png`, `v7-context-backup-ui-desktop-retention.png`, `v7-context-backup-ui-mobile-entries.png`, `v7-context-backup-ui-mobile.png`.
  - Mission Control (7): `v7-mission-ui-desktop.png`, `v7-mission-ui-desktop-filtered.png`, `v7-mission-ui-desktop-night-preview.png`, `v7-mission-ui-desktop-night-started.png`, `v7-mission-ui-desktop-night-stopped.png`, `v7-mission-ui-mobile.png`, `v7-mission-ui-mobile-night.png`.
  - Approvals (4): `v7-approvals-ui-live-before.png`, `v7-approvals-ui-live-after-approve.png`, `v7-approvals-ui-live-after-request-changes.png`, `v7-approvals-ui-live-mobile.png`.
  - Schedules (6): `v7-schedules-ui-desktop.png`, `v7-schedules-ui-desktop-preview.png`, `v7-schedules-ui-desktop-history.png`, `v7-schedules-ui-desktop-seed-history.png`, `v7-schedules-ui-mobile.png`, `v7-schedules-ui-mobile-form.png`.
  - Remote Control (9): `v7-remote-ui-desktop.png`, `v7-remote-ui-desktop-challenge.png`, `v7-remote-ui-desktop-claim-detail.png`, `v7-remote-ui-desktop-devices-revoked.png`, `v7-remote-ui-desktop-commands.png`, `v7-remote-ui-desktop-audit.png`, `v7-remote-ui-desktop-travel.png`, `v7-remote-ui-mobile.png`, `v7-remote-ui-mobile-form.png`.
- **Workstream handoffs:** all `docs/implementation/workstreams/v66-*.md` and `v7-*.md` (listed in `V7_BASELINE_AND_PROGRESS_MATRIX.md` §8). `CURRENT_CHECKPOINT.md` CP-292…CP-302 is the chronological record.
- **Recording:** **none exists** — `reports/` contains 0 `.webm`/`.mp4`/`.mov` recordings (481 screenshots total). Do not claim a recording.

### 2.5 Measured performance — only what exists (no target claimed)

**Source:** w235 rerun, `reports/evidence/v7-stress-rerun-2026-12-22.json`; Apple M5 Pro 18 logical CPUs, 64 GiB, Node v24.15.0, macOS arm64. In-process `app.request` (no network/browser/UI/paint), one warm app, 20 recorded samples per endpoint after 3 warm-ups, sequential, nearest-rank p95. **Single run, not a controlled A/B; pre-fix (w225) vs post-fix values are mixed and must not be read as improvement/regression.** Targets warm ≤200 ms p95, cold composer ≤5 s p95, stop barrier ≤1 s are **not measured** (`E3-02` Partial; w237 pending).

| Endpoint (`/api/v1`) | p50 ms before → after | p95 ms before → after |
|---|---:|---:|
| `prompts?projectId=hot&limit=200` | 22.182 → 21.268 | 33.870 → 34.846 |
| `prompts?projectId=hot&limit=500&order=desc&offset=0` | 30.496 → 27.855 | 37.152 → 34.664 |
| `prompts?projectId=hot&limit=500&order=desc&offset=3000` | 16.451 → 15.349 | 22.964 → 19.839 |
| `prompts?projectId=hot&limit=500&order=desc&offset=4000` | 8.424 → 12.630 | 12.694 → 17.272 |
| `conversations?projectId=hot` | 0.282 → 0.307 | 0.331 → 0.463 |
| `conversations/:hot/messages?projectId=hot&limit=500` | 7.210 → 8.837 | 11.609 → 11.909 |
| `prompts/:hotEventPrompt/events?projectId=hot` (500 events) | 0.601 → 0.600 | 0.706 → 0.698 |
| `prompts/:newestQueued?projectId=hot` | 0.258 → 0.248 | 0.327 → 0.262 |
| `prompts?projectId=other&limit=200` | 9.378 → 9.134 | 11.515 → 13.587 |
| `goals/:goalId/history` | 0.087 → 0.080 | 0.105 → 0.102 |

Other observations (same source): scheduler 122 claims / 119 completed / 3 requeued; max in-flight 3, max per project 1; 10 regular claims × 12 projects (min=max=10); regular queue latency p50 3,397 ms / p95 3,451 ms / max 3,493 ms; in-process `scheduler.stop()` 5.21 ms (not a host stop-barrier target); peak RSS 485.2 MiB after stop, final idle 422.7 MiB, heapUsed 37.9 MiB after forced GC, active resources returned to boot baseline (2 `PipeWrap`); forced-GC heap vs pre-fix +4.7 MiB / RSS +15.6 MiB — single-run, includes 320 extra retained observations, no leak proof. Reliability measurement: benchmark flake pre-fix 2–3 failures / 160 loaded runs → post-fix **800 loaded runs 0 failures**, benchmark file 10× 12/12, full parallel suite twice green.

### 2.6 Known limitations (explicit)

- **Real Google OAuth** never exercised (`SHALL_GOOGLE_*` unset); auth/share/switch evidence is loopback IdP only. **35 configuration-required plugins** (33 SaaS + Kubernetes + Blender) have no live call; **5/40 live** machine-local only.
- **Native macOS**: CUA unavailable/approval timed out (CP-288); no pinned Dock click, VoiceOver, Screen Recording or Login Items proof; multi-window/restore and white-icon visual confirmation static/automated only. **Developer ID/hardened runtime/notarisation and shipped signed updater absent.**
- **Packaging**: no V7 rebuild/DMG at tip; installed apps last recorded `96bf234` and DMG `v64-final-dmg15` at `405121d` (ad-hoc) predate V7. **Windows portable target static only.**
- **Mobile**: no mobile transport/relay/WebSocket/SSE/push/PWA/QR renderer/phone UI; `D3-01` Blocked; no off-LAN/Tailscale/WireGuard proof; mobile reconnect is a pure-module fixture.
- **Qualification**: **14-day real-use qualification = 0 days** (Pending); E2/E3 are synthetic accelerated exercises. **No interaction recording.**
- **No end-to-end dispatch** for provider routing, Night Shift or mobile commands. Approvals never execute; Night Shift tick only materialises expiry/skips; watchdog is advisory (no kill/reassign); ownership tokens are cooperative/advisory. Budget/hardware/watchdog admission and schedule executor are **default OFF**; no metered provider pricing/billing receipts; no cross-process lock.
- **Context/backup**: no embeddings/semantic search, pattern redaction only; no scheduled/background encrypted backups, no keychain/key rotation/escrow, no off-device copy/storage health, no live SQLite DB backup/restore, restored runtime collections empty/not reconciled, security epochs owner-POST only.
- **UI**: owner-only V7 cards; no polling/live updates for Mission/Data; deep links displayed not navigable; headless Chromium only, seeded synthetic data; a11y (VoiceOver/high zoom/real screen reader) and full Arabic localisation remain partial.
- **Open work**: routing/AutoTeam Settings UI (w238) in progress; performance targets (w237) pending; E3-04 0 days, E1-04 packaged candidate Pending; all-gates sweep not run at tip.

### 2.7 Rollback procedure

1. **Docs only (this pass):** revert the w239 docs commit (restores baseline register/matrix; deletes this handover). No product state touched.
2. **Source fallback:** known-good original baseline `cc1fc62`; current integration tip `4ed7b05`; work in isolated worktrees/branches (`swarm/…`), never force-push. To try code rollback without touching owner data, create a worktree at `cc1fc62`, `npm ci`, run default suite, never reuse owner runtime DB blindly.
3. **Database/state:** migration `0067_v66_schedules.sql` is additive; **no down migration is claimed**. Before any real upgrade take the existing encrypted backup (`scripts/verify-backup-roundtrip.mjs` pattern; `docs/guides/BACKUP_AND_RECOVERY.md`); to roll back data, restore that pre-upgrade backup and verify integrity. Do not drop schedule tables by hand. V7 persisted JSON lives in `workforce_settings` (`v7.runtime.state.v1`, `v7.context.state.v1`, `v7.backup.state.v1`, `v7.nightshift.state.v1`, `v7.remoteControl.state.v1`, routing/team state) — additive rows; rotating them back requires a backup, not deletion.
4. **App fallback:** reinstall last committed DMG **v64-final-dmg15** (`405121d`, ad-hoc) or the last recorded installed app (`96bf234`); no signed updater/automatic rollback exists. Owner must verify Gatekeeper/keychain expectations (ad-hoc).
5. **Feature flags (LIFO):** all default OFF — keep `SHALL_SCHEDULE_EXECUTOR` unset, `SHALL_V7_HARDWARE_ENFORCEMENT`, `SHALL_V7_BUDGET_ENFORCEMENT`, `SHALL_V7_WATCHDOG_ADMISSION_BLOCK` unset; clearing them restores legacy behavior without data migration.
6. **Verify after rollback:** `curl` health on 3995/3996 only if runtime is yours; run `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` in a clean worktree; compare `CURRENT_CHECKPOINT.md`; do not stop the owner's running runtime without coordination.

### 2.8 Next safe action per blocker / owner action

| Blocker | Owner | Next safe action |
|---|---|---|
| Real Google OAuth, redirect/account | Owner + Lead | Create/authorise Google Cloud OAuth client for installed app locally (`SHALL_GOOGLE_*`, never in chat/docs/repo), real test account; then signed-out → sign-in → Account/Settings → switch → lock/re-auth → migration on a rebuilt app. |
| 35 config-required plugins / 5-of-40 live | Owner + Lead | Provide scoped read-only/test-tenant access per provider via its own UI after terms review; set Kubernetes context; install Blender; Lead re-probes each row and records account/scopes/action/result. |
| CUA / Dock / Screen Recording / Notifications / Login Items | Owner | Unlock desktop, approve Computer Use for installed apps/Dock, grant permissions; real pinned Dock click + Cmd+Q/Cmd+W/window-cycle/VoiceOver pass on rebuilt app. |
| Developer ID / notarisation / rebuild / signed updater | Owner + Lead | Supply Apple Developer signing authority; rebuild V7 candidate at frozen tip; sign/harden/notarise; install+smoke; record Gatekeeper. |
| Windows runtime | Owner | Provide Windows 10/11 x64 host/VM; run `v64-windows.md` §5 on rebuilt ZIPs (unzip+hash, launch, health, single-instance, stop/restart/data, channels, SmartScreen). |
| Physical phone / off-LAN zero-cost path | Owner + Lead | Provide iPhone/Android + separate off-LAN network; approve zero-cost Tailscale/WireGuard-style path after terms review; pair, revoke while connected, reconnect/replay, emergency stop from phone. **No transport exists yet — do not promise it.** |
| 14-day real-use qualification (0 days) | Owner + Lead | Do not start until a stable frozen candidate exists; decide start date; keep daily log (build ID, workload, incidents, recovery, cost, defects) Pending until 14 real days complete. |
| Paid capacity / billing / automation / engine / monetisation / publication policy | Owner | Confirm zero-additional-paid-spend default, ceilings/currency/authorisation; whether Night Shift/Auto Team/schedule executor may run (which flags to enable); engine scope/licences; monetisation; public visibility/licence (release audit NO-GO — keep private). |
| Real owner-data migration / backup-restore drill | Owner + Lead | Approve quiet window + backup location; take fresh encrypted backup, verify integrity, preview association/writes (`/migration` dry-run), test restore before linking real data; no live-DB restore exists yet. |
| Manual a11y / localisation / owner-guide review | Owner + Lead | Review Arabic body copy, VoiceOver, 200% zoom, mixed RTL code/URL; sign off WCAG 2.2 AA manual checks; review Arabic+English guide below. |
| w237 performance targets, w238 routing/AutoTeam UI, scope freeze, candidate | Lead + Owner | Land w237/w238; freeze scope; rebuild at tip; all-38-gate sweep + clean install/upgrade + release matrix; only then final verdict. |

---

## 3. دليل المالك (Arabic owner guide)

> الحالة الفعلية: مرشّح على مستوى المصدر عند `4ed7b05`. التطبيق المثبَّت مسجّل عند `96bf234` ولا يحتوي عمل V7؛ أعد البناء من `4ed7b05` قبل تجربة الميزات الجديدة. لا توجد نسخة V7 موقّعة وموثّقة بعد.

1. **أول تشغيل (First launch).** شغّل تطبيق Stable/Dev المثبَّت (منافذ 3995/3996) أو أعد بناءه من `4ed7b05`. لا تحتاج Terminal للتشغيل المثبَّت. تحقّق من صحة الـhealth، ثم افتح Settings. إن تعذّر التشغيل فالمرجع: آخر DMG موثّق `v64-final-dmg15` (ad-hoc).
2. **إعداد الحساب (Account setup).** Settings → Account & Login. تسجيل Google الحقيقي غير مُتحقَّق بعد؛ ما جُرَّب هو loopback IdP للاختبار فقط. لا تضع أسرارًا أو client secrets في المحادثة أو الملفات. بعد توفير Owner لـ Google OAuth محليًا: سجّل الدخول، جرّب تبديل الحساب والقفل وإعادة المصادقة.
3. **العمل اليومي (Daily work).** Chat/Code/Game Studio؛ أنشئ محادثة/مشروعًا، اكتب في composer، أضف طلبات إلى قائمة الانتظار (Edit/Delete/Send now)، اربط Goal واطلب proof. في Settings ستجد V7 Controls (ميزانية/عتاد/watchdog)، V7 Data & Memory (Context Manager + النسخ الاحتياطي)، V7 Mission Control، Schedules، Remote Control. هذه البطاقات owner-only.
4. **إنشاء الفريق (Team creation).** اليوم عبر API المالك `/api/v1/v7/team/*`: إعداد قالب مساحة (manual/automatic) → إنشاء خطة بمهام وتبعيات → تعديل/تعيين → validate → activate → schedule → ownership/handoff/review. الواجهة (w238) قيد العمل؛ الخطة/التعيين سجلات تخطيط فقط ولا تُنفَّذ ولا تستهلك.
5. **إقران الهاتف (Mobile pairing).** Settings → Remote Control: أنشئ تحدي إقران (رمز قصير/QR نصّي يظهر مرة واحدة) ثم claim/confirm عبر جلسة المالك. **لا يوجد حاليًا نقل شبكي للهاتف** (لا relay/WebSocket/SSE/PWA/push/QR renderer)، فلا يمكن لهاتف حقيقي استخدام المسار بعد؛ لا تدّعِ إقرانًا ناجحًا. لا يوجد off-LAN مُتحقَّق.
6. **Night Shift.** Settings → V7 Mission Control: أدخل المشاريع/الأدوات/النافذة الزمنية/السقف/الإعادة/التوازي/قواعد التوقف → Preview (يعرض digest) → فعّل مربع الإقلاع الصريح ثم Start. approve/request/tick/stop/resume/reconcile متاحة بحدود. **لا يوجد dispatch/executor**: tick يبلور الانتهاء/التخطي فقط، وأنت من يستدعي tick. لا تُشغّل عملًا ليليًا حقيقيًا قبل قرار المالك.
7. **الإيقاف الطارئ (Emergency stop).** أدوات الإيقاف الحالية (task/project/workspace/owner) في الواجهة و`/api/v1/emergency/*`. أمر `emergency_stop` في Remote Control مُوصَّل بخدمة الطوارئ الحقيقية (تُحفظ أولًا ثم تُرسل الإشارات؛ التنفيذ يُؤكَّد بإيصال host). لا يُنفَّذ عبر هاتف حقيقي لغياب النقل. الإيقاف لا يعكس الآثار المكتملة؛ الاستئناف يحتاج إعادة تفويض صريحة.
8. **الاستعادة (Recovery).** Settings → V7 Data & Memory: أنشئ نسخة مشفَّرة (عبارة المرور لا تُحفظ)، تحقّق منها، اعرض preview، ثم stage/commit إلى مجلد استعادة أو live بتأكيدات. لا توجد نسخ مجدولة/تلقائية ولا Keychain/key rotation ولا استعادة لقاعدة البيانات الحيّة؛ احتفظ بنسخة قبل أي Migration. للإرجاع: راجع Rollback §2.7؛ Migration 0067 إضافية بلا Down Migration.

---

## 4. English owner guide

> Current state: source-level candidate at `4ed7b05`. The last recorded installed app (`96bf234`) predates V7; rebuild from `4ed7b05` before trying the new features. No signed/notarised V7 build exists yet.

1. **First launch.** Launch the installed Stable/Dev app (ports 3995/3996) or rebuild from `4ed7b05`; no Terminal is needed for the installed app. Check health, open Settings. Fallback: last committed DMG `v64-final-dmg15` (`405121d`, ad-hoc).
2. **Account setup.** Settings → Account & Login. Real Google is not verified yet; only loopback IdP test auth has run. Never put secrets in chat/files. After the owner supplies Google OAuth locally: sign in, test switch, lock and re-auth.
3. **Daily work.** Chat/Code/Game Studio; create a conversation/project, write in the composer, queue prompts (Edit/Delete/Send now), attach a Goal and ask for proof. Settings has V7 Controls (budget/hardware/watchdog), V7 Data & Memory (Context Manager + backups), V7 Mission Control, Schedules and Remote Control; these cards are owner-only.
4. **Team creation.** Today via the owner API `/api/v1/v7/team/*`: workspace template (manual/automatic) → plan with tasks/dependencies → edit/assign → validate → activate → schedule → ownership/handoff/review. The UI (w238) is in progress. Plans/assignments are planning records only — they do not execute or spend.
5. **Mobile pairing.** Settings → Remote Control: create a pairing challenge (short code / copyable QR payload shown once), then claim/confirm via the owner-session bridge. **There is no mobile network transport yet** (no relay/WebSocket/SSE/PWA/push/QR renderer), so a real phone cannot use this path; do not claim successful pairing. Off-LAN is unverified.
6. **Night Shift.** Settings → V7 Mission Control: projects/tools/time window/max spend/retries/parallelism/stop rules → Preview (shows digest) → tick the explicit-start checkbox → Start. approve/request changes/tick/stop/resume/reconcile are available with limits. **No dispatch/executor exists**: tick materialises expiry/skips only and you must call tick. Do not run real overnight work before the owner policy decision.
7. **Emergency stop.** Existing task/project/workspace/owner stop controls and `/api/v1/emergency/*`. The Remote Control `emergency_stop` command maps to the real EmergencyControlService (stop flag persisted before signals; executed only with a host receipt). It cannot run from a real phone (no transport). Stop does not reverse completed effects; resume needs explicit reauthorisation.
8. **Recovery.** Settings → V7 Data & Memory: create an encrypted backup (passphrase never stored), verify, preview, then stage/commit to restore-dir or live with confirmations. There are no scheduled/automatic backups, no Keychain/key rotation and no live DB restore; keep a backup before any migration. For rollback see §2.7; migration 0067 is additive with no down migration.

---

## 5. One-line close

**Candidate with limitations — not Ready.** Next safe action: land w237/w238 on a frozen tip, rebuild/sign a candidate, run the all-38-gate sweep + packaged qualification, then start the 14-day log (currently 0 days); in parallel the owner works the credential, native, signing, Windows, phone and policy actions above.
