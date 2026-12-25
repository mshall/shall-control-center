# Device B Connectivity Incident & P0 Device Connectivity/Lifecycle Capability — 2026-12-25

**Task:** DEVICE-CONNECTIVITY-INCIDENT · tree `tree-5b69afa374319480` · founder follow-up to **UNIFIED DISTRIBUTED INTELLIGENCE**
**Worktree:** `.worktrees/worker-783-device-connectivity` · branch `swarm/p0-device-connectivity-lifecycle` · parent HEAD `b800ec80eea22e75787d773997adb7e9e7099a75`
**Labels:** **VERIFIED_TEST** for the pure module and live read-only probe; **OBSERVED** for the log evidence; root cause **HIGH CONFIDENCE** for Wi-Fi link-layer fault, **UNKNOWN** exact trigger.
**Scope:** local-only repo; no push/PR/merge/fetch/gh, no Kiorly, no purchases/credentials/Keychain, no remote configuration/service writes. All Device B access was read-only SSH via existing alias `vanthor-intel-worker`.

**Machine evidence**
- [`reports/evidence/device-b-connectivity-monitor-2026-12-25.json`](../../reports/evidence/device-b-connectivity-monitor-2026-12-25.json) — durable monitor journal (3 probes, transitions, checkpoint, lifecycle facts, live classification).
- [`reports/evidence/device-b-connectivity-incident-2026-12-25.json`](../../reports/evidence/device-b-connectivity-incident-2026-12-25.json) — incident evidence with bounded log excerpts, structured root-cause assessment and `classifyLifecycleEvidence()` output.

---

## Headline

**Root cause:** Device B's **Wi-Fi link layer failed**, not sleep, reboot, auth or host-key. Kernel `NET_MANAGER` logs show **27 `DRIVER_RESET` transitions** between **22:09:35.933 and 22:12:12.444 GST**, with the last `LINK_DOWN` at **22:14:01.678** and IPv4 restored at **22:14:08.047**. The first reset is a watchdog reset: `Reseting DPS state... in resetStuckDataPathCheck` → `linkSuppressCommand ... due to <watchDog>` → `NET_MANAGER_EVENT_DRIVER_RESET` → `DEAUTH` → `LINK_DOWN`.

**Not system sleep:** pmset log (retention 21:15:58–22:18:53 GST) contains **no Sleep/Wake entries**; AC is 100%, AC `sleep=0`, lid open, boot time Nov 30 continuous, no reboot. Display sleep did happen 22:09:18–22:10:07 (~49 s) but link faults continued after the display came back on.

**Recovery verified now:** 3 bounded read-only probes at **18:31:12Z / 18:31:20Z / 18:31:28Z** (22:31 GST), all `rc=0`, identity `Mohameds-MBP` / `x86_64` / `MacBookPro16,1`, state **unverified → degraded → online → online**. Strict host-key checking (`StrictHostKeyChecking=yes`, `UpdateHostKeys=no`) passed. Lifecycle inventory collected immediately afterwards.

**Built:** pure deterministic `deviceConnectivity.js` (contract, states, backoff, identity, parsers, state machine, lifecycle classifier, idempotent journal/checkpoint/resume) + bounded read-only CLI `device-connectivity-monitor.mjs` + 27 focused tests.

---

## 1. Incident timeline (Device B local time = GST, UTC+04:00)

| Local (GST) | UTC | Evidence (read-only) | Reading |
|---|---|---|---|
| ~22:03 | ~18:03 | Lead: initial SSH succeeded | baseline contact |
| 22:09:18 | 18:09:18 | `pmset -g log`: `Notification Display is turned off` | display sleep begins |
| 22:09:32 | 18:09:32 | `IODisplayWrangler` released | display sleep only |
| 22:09:35.086 | 18:09:35.086 | kernel `corecapture`: `reset@6966: portStatus = fPCIEPort->enable(true)` | first Wi-Fi reset |
| 22:09:35.207 | 18:09:35.207 | kernel: `reset@7059: detach/attach PCIe` | Wi-Fi PCIe reset |
| 22:09:35.932 | 18:09:35.932 | kernel: `Reseting DPS state... in resetStuckDataPathCheck` | stuck data-path watchdog |
| 22:09:35.933 | 18:09:35.933 | kernel: `linkSuppressCommand ... due to <watchDog> ... isDisconnectInVoluntary<1>`; `NET_MANAGER_STATE_LINK_UP` ← `NET_MANAGER_EVENT_DRIVER_RESET` → `DEAUTH` → `LINK_DOWN` | link drops |
| 22:09:35.933–22:12:12.444 | 18:09:35.933–18:12:12.444 | **27 `DRIVER_RESET` transitions**; **140 `NET_MANAGER` transitions** in 22:03–22:16 (LINK_DOWN 60, DEAUTH 29, WAITING_FOR_IP 19, WAITING_FOR_CONNECT_COMPLETE 17, LINK_UP 15) | repeated flapping/re-association |
| 22:10:07 | 18:10:07 | `pmset -g log`: `Notification Display is turned on`; `IODisplayWrangler` acquired | display back on; faults continue |
| 22:13:28 | 18:13:28 | sharingd `Handoff` assertion released | unrelated assertion cleanup |
| 22:14:01.459–.678 | 18:14:01.459–.678 | `LINK_UP` ← `LEAVE_NETWORK`; **last `LINK_DOWN` 22:14:01.678**; LINK_UP 22:14:01.678 | final link transition |
| 22:14:06 | 18:14:06 | `MaintenanceWake` created/released (also 22:15:06, 22:16:06) | maintenance wake, no Sleep/Wake state |
| 22:14:08.047 | 18:14:08.047 | `WAITING_FOR_IP` ← `NET_MANAGER_EVENT_IPV4_STATUS`; no further transitions through 22:16:00 | IPv4 back; device reachable |
| ~22:14 | ~18:14 | Lead: SSH alive again | recovery observed |
| 22:31:11–22:31:29 | 18:31:11–18:31:29 | **this worker's monitor**: 3 probes rc=0 in 438/347/366 ms; state online | current online verified |

- **Boot/uptime:** `kern.boottime` = `{ sec = 1795992350 }` → **2026-11-29T22:45:50.077Z** (Nov 30 02:45:50 GST); `uptime` at 22:18 = **25 days, 19:33**. No reboot in the window. The legacy `last reboot|shutdown` wtmp records (Oct 18 / Oct 29) are older/incomplete and are not treated as authoritative.
- **Power at 22:18:** AC power, battery 100% charged, AC `sleep=0`, `displaysleep=10`, `womp=1`, `tcpkeepalive=1`, `powernap=0`, `disksleep=0`; battery `sleep=1`, `displaysleep=60`; lid `AppleClamshellState=No` (open).
- **Recurrence:** the retained logs show **99 `DRIVER_RESET` transitions from 21:15:59**: clusters **21:15:59–21:22 (68)**, **21:41 (4)**, **22:09:35.933–22:12:12.444 (27)**. Log retention starts at 21:15:58, so earlier history is unavailable. This predates the incident and is not a one-off.
- **airportd:** only 10 lines in 22:03–22:16 (entitlement, AWDL ioctl, CoreData, LaunchServices noise); no deauth/link-down line there. The link-layer evidence is the kernel `NET_MANAGER` FSM.
- **Log coverage caveat:** `pmset -g log` only retained 21:15:58–22:18:53; `log show` was queried only for 22:03–22:16. Absence of Sleep/Wake entries is bounded to that covered span.

Sources for these statements are the `incidentLogEvidence` block of the incident JSON; no raw logs are stored.

---

## 2. Root-cause assessment

**Conclusion (high confidence):** a Device B **Wi-Fi link-layer fault** caused the observed ping loss / SSH timeouts and recovered without a reboot. The driver watchdog reset the data path repeatedly; the link deauthenticated/re-associated until IPv4 returned at 22:14:08.

| Hypothesis | Verdict | Evidence |
|---|---|---|
| system sleep | **not supported** | no Sleep/Wake section lines in pmset log covering the window; AC 100%, AC sleep=0, lid open; boot/uptime continuous |
| reboot | **not supported** | `kern.boottime` Nov 30 predates window; no boot time inside window |
| auth / host-key | not the cause of the outage | recovery SSH passed strict host-key + identity; outage included ICMP loss. Classification hypothesis "undetermined" only because no auth probe was recorded |
| display sleep only | observed, not causal | display off 22:09:18 → on 22:10:07; link faults 22:09:35–22:14:01 continued after display returned |
| network path transient (Wi-Fi link) | **supported — primary** | 27 DRIVER_RESET + 140 link transitions; first reset watchdog `resetStuckDataPathCheck`; last LINK_DOWN 22:14:01.678, IPv4 22:14:08.047 |

`classifyLifecycleEvidence()` returned **`network_path_transient`, confidence `high`**, reasons:
`link_layer_fault_events_in_window`, `probe_success_recorded`, `no_sleep_events_in_covered_window`, `ac_sleep_disabled`, `ac_connected`, `lid_open`, `boot_predates_window`, `identity_match`, `display_sleep_observed_but_not_system_sleep`, `wifi_power_state`.
It explicitly records non-claims: exact trigger not established; router/AP state not proven.

**Unknowns / limits**
- Why the Wi-Fi data path stuck and fired the watchdog (driver/firmware defect, AP/radio behavior, interference, AWDL/P2P activity, etc.). No crash/panic evidence was gathered.
- No router/AP logs, no packet capture.
- History before 21:15:58 GST is unavailable; whether the earlier reset clusters caused externally visible outages is unknown.
- Live verification is 3 probes over ~17 s, not a long-term reliability measurement.
- Read-only only: no remote config/service changes, no wake loops, no key creation.

**Power-settings drift observation (for reconciliation, not attributed):** Lead's ~22:14 facts recorded AC `tcpkeepalive=0`, `powernap=1`; our snapshot at 22:18/22:26 and the monitor lifecycle at 18:31Z show AC `tcpkeepalive=1`, `powernap=0`, `disksleep=0`, and `sleep 0` prevented by assertions incl. `caffeinate`. `pmset` process invocations appear in the log from 22:14 onward. **w783 made no remote writes**; this is likely concurrent provisioning by another worker and is recorded for reconciliation with w779.

**Tool PATH reconciliation (Lead finding, carried into this record):** inventory through non-interactive `bash -s` with `PATH=/usr/bin:/bin:/usr/sbin:/sbin` falsely missed Node/npm/docker. The login-shell `PATH` includes `/usr/local/bin`, where the existing universal `/usr/local/bin/node` v24.15.0 (x64+arm64), npm 11.12.1 and Docker CLI 29.4.1 live. The connectivity monitor avoids the trap entirely: every remote macOS command uses an absolute path and tool availability is never inferred from a PATH-limited shell. No toolchain was installed/recreated by w783; the duplicate `~/vanthor/toolchains/node-v24.15.0-darwin-x64` noted by the Lead is owned by w779 reconciliation.

---

## 3. Live recovery verification (18:31Z, 22:31 GST)

```
node scripts/local/device-connectivity-monitor.mjs probe \
  --alias vanthor-intel-worker \
  --journal reports/evidence/device-b-connectivity-monitor-2026-12-25.json \
  --expected-hostname Mohameds-MBP --expected-arch x86_64 --expected-model MacBookPro16,1 \
  --incident-id DEVICE-CONNECTIVITY-B-2026-12-25 \
  --window-start 2026-12-25T18:03:00Z --window-end 2026-12-25T18:15:00Z \
  --probes 3 --interval-ms 8000 --timeout-ms 12000 --connect-timeout-sec 6
```

| seq | at (UTC) | rc | errorClass | durationMs | attempt | identityMatch | state |
|---|---|---|---|---|---|---|---|
| 1 | 18:31:12.105Z | 0 | ok | 438 | 1 | true | unverified → degraded (recovery pending) |
| 2 | 18:31:20.455Z | 0 | ok | 347 | 1 | true | degraded → online (hysteresis confirmed) |
| 3 | 18:31:28.823Z | 0 | ok | 366 | 1 | true | online → online |

- **Exit code 0**, final state **online**, 3/3 successes, 0 retries/timeouts, identity matches 3/3, journal checkpoint `seq=3`, `nextSeq=4`.
- `resolveTarget`: alias `vanthor-intel-worker` → **192.168.1.196:22**; lifecycle hostname `Mohameds-MBP`, LocalHostName `Mohameds-MacBook-Pro`, macOS 26.5.2 (25F84), MacBookPro16,1, x86_64.
- Lifecycle collect at 18:31:29Z: AC 100% charged, AC sleep=0 / displaysleep=10, battery sleep=1 / displaysleep=60, lid open, Wi-Fi power on, Wi-Fi IP 192.168.1.196, status active, boot 2026-11-29T22:45:50.077Z, uptime consistent.
- mDNS via `dscacheutil` returned no IP at 18:31Z (`mdns.resolved=false`); Lead's outage-window observation reported mDNS resolving 192.168.1.196. mDNS is supporting evidence only and is never used for identity.
- Lifecycle-only classification is `unknown` (no incident logs were supplied to the live run). The incident classification in the incident JSON adds the kernel/pmset evidence.

---

## 4. What was added

### 4.1 Pure module — `packages/shall-product/src/deviceConnectivity.js`

Zero imports, no I/O, no timers, no randomness, no clock reads; all clock/RNG/facts are injected.

- **Explicit states** `online | degraded | offline | unverified`, with hysteresis: two consecutive healthy identity-validated successes before `online`; online → `degraded` after one network failure → `offline` at 3; `degraded` on slow success or recovery-pending. `unverified` is the honest initial/auth/identity/host-key state.
- **Failure classes** `ok, timeout, network_unreachable, connection_refused, dns_failure, auth_failed, host_key_mismatch, host_key_unknown, identity_mismatch, identity_unverified, unexpected_output, remote_command_failed, unknown`, each with family/retryable/failClosed. Host-key mismatch **and** unknown host key fail closed, are non-retryable and halt probing; `StrictHostKeyChecking=yes` is enforced in the CLI. Structured `timedOut`/`errorCode` win over text.
- **Bounded exponential backoff** `computeBackoffDelay(attempt, policy, random)` with injectable RNG, jitter clamp, hard cap; state machine cooldown, `maxAttemptsPerCycle`, `cycleCooldownMs` circuit-open, `maxCycles`, `maxProbes`, `maxElapsedMs` stop. `planNextProbe()` never returns a zero-delay probe inside a cooldown.
- **Identity validation** `evaluateIdentity(registered, observed)` compares hostname + architecture + optional model identifier; IP is never identity (`ipUsedAsIdentity:false`); a replacement host at the same IP fails (`identity_mismatch` → `unverified`, halted).
- **Read-only macOS parsers** `parseInventory`, `inventorySection`, `parseBoottime`, `parsePmsetCustom`, `parsePmsetBattery`, `parseClamshellState`, `parseWifiPower`, `parseWifiStatus`, `parseUptime`, `normalizeInventory` (privacy-reviewed: raw command output/paths dropped).
- **Lifecycle classifier** `classifyLifecycleEvidence({facts, registered, window, probes, logs})` returns `classification` (`system_sleep_evidence | display_sleep_only | network_path_transient | auth_or_hostkey | unknown`), confidence, reasons, hypotheses, unknowns, claims and explicit non-claims. `system_sleep_evidence` only when a Sleep event exists inside the window; identity mismatch returns `unknown` with no claims.
- **Durable journal** `createJournal`, `appendProbeRecord` (idempotent by `probeId`; conflicting reuse throws; contiguous `seq`; secret-shaped fields rejected and diagnostics sanitized), `checkpointJournal`, `resumeJournal` (fails closed on schema/version/seq/checkpoint/state mismatch), `summarizeJournal`. Each record carries `at`, target alias, resolved IP, target/remote hostname & arch, `rc`, `errorClass`, `timedOut`, `durationMs`, `attempt`, `retryAttempt`, `identityMatch`, `stateBefore`, `stateAfter`, `reason`, sanitized `diagnostic`.

### 4.2 Bounded read-only CLI — `scripts/local/device-connectivity-monitor.mjs`

`probe` (default), `show --journal`, `classify --input`. It uses the existing SSH config alias, `BatchMode=yes`, `ConnectTimeout`, `StrictHostKeyChecking=yes`, `UpdateHostKeys=no`, no forwarding (`ClearAllForwardings=yes`, `ForwardAgent=no`, `ForwardX11=no`), no ControlMaster, no password prompts; hard `spawnSync` per-probe timeout. Only fixed read-only inventory commands run remotely (absolute paths). Journal written atomically after every probe; `--resume` continues from checkpoint and refuses alias/identity mismatch; a journal file is never overwritten without `--resume`. Exit codes 0 online / 1 not online / 2 usage / 3 fail-closed.

Also includes durable lifecycle collection after an online verdict (hostname/local hostname/arch/model/OS/build/boottime/uptime/pmset AC+Battery/battery source+lid/Wi-Fi power+IP+status/legacy last records). No SSID, usernames, key paths or raw logs are stored.

### 4.3 Tests — `packages/shall-product/test/deviceConnectivity.test.js`

`node --test packages/shall-product/test/deviceConnectivity.test.js` → **27 tests, 27 pass, 0 fail.**

Covers: policy validation and fail-closed host-key policy; timeout vs network vs DNS vs auth vs host-key-mismatch vs unknown-host-key classification; diagnostic secret redaction; deterministic bounded backoff jitter/caps; identity match/mismatch + IP-is-not-identity; inventory/parser fixtures from the real Device B output; state hysteresis, offline threshold, slow-degrade, fail-closed auth/host-key/identity/parse, duplicate probe no-op; backoff/circuit/cycle/probe/elapsed caps; deterministic clock/RNG replay; lifecycle classification for network path, system sleep, auth, display-only, unknown, identity mismatch and partial log coverage; journal idempotence/conflict/sequence, checkpoint + JSON round-trip resume continuity, tamper fail-closed, redaction/rejection of secret fields, summary counts.

---

## 5. Permanent preventive recommendations

1. **Out-of-band management path** for Device B: USB-C/Thunderbolt Ethernet with DHCP reservation, so recovery/ops do not depend on its Wi-Fi link.
2. **Scheduled bounded monitor** (small probe budget, strict host-key, fail-closed) with an alert after the offline threshold; **no wake loops**.
3. **On recurrence capture driver evidence promptly**: unified-log predicate for `resetStuckDataPathCheck` / `NET_MANAGER_EVENT_DRIVER_RESET` and link state; unified/pmset log retention here was only ~1 hour.
4. **Escalate recurring Wi-Fi watchdog resets** as an OS/hardware issue: test another AP/channel, inspect radio/interference/AWDL, check macOS/firmware updates; do not claim a fix before verification.
5. **Do not apply the wrong remediation**: display sleep/system sleep is not the cause; `womp=1` WoL cannot help while the device is awake with a driver reset.
6. **Preserve strict host-key checking** (`known_hosts` entry for 192.168.1.196/alias); never auto-accept a new key or recreate keys.
7. **Device discovery:** use a login shell or absolute tool paths (`/usr/local/bin`); reconcile the duplicate `~/vanthor` toolchain with w779.
8. Keep the journal evidence for the next incident and compare retry/backoff timings from this module against observed outage duration.

---

## 6. Reproduce

```bash
node --test packages/shall-product/test/deviceConnectivity.test.js
node scripts/local/device-connectivity-monitor.mjs show --journal reports/evidence/device-b-connectivity-monitor-2026-12-25.json
# classify an existing incident input (optional)
node scripts/local/device-connectivity-monitor.mjs classify --input <input.json>
npm run secret-scan
git diff --check HEAD~1
```

All new files: module, test, monitor script, incident report (this file), monitor journal JSON, incident evidence JSON. No existing app code, pins, R01 or shared files were modified.
