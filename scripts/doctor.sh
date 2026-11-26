#!/usr/bin/env bash
# Shall Control Center — reusable environment diagnostics (spec §12, §161 `make doctor`)
# Read-only. Prints PASS/WARN/FAIL per check. Exit code 0 unless a hard requirement fails.
set -u
PASS=0; WARN=0; FAIL=0
ok()   { printf "PASS  %-28s %s\n" "$1" "$2"; PASS=$((PASS+1)); }
warn() { printf "WARN  %-28s %s\n" "$1" "$2"; WARN=$((WARN+1)); }
bad()  { printf "FAIL  %-28s %s\n" "$1" "$2"; FAIL=$((FAIL+1)); }

check() { # name command min-note
  if command -v "$2" >/dev/null 2>&1; then ok "$1" "$("$2" --version 2>&1 | head -1)"; else bad "$1" "not found — $3"; fi
}
check_opt() { if command -v "$2" >/dev/null 2>&1; then ok "$1" "$("$2" --version 2>&1 | head -1)"; else warn "$1" "not found — $3"; fi; }

echo "== Shall Control Center doctor =="
echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)  arch: $(uname -m)  macOS: $(sw_vers -productVersion 2>/dev/null)"

check     git        git        "required"
check     node       node       "required (>=20)"
check     npm        npm        "required"
check     docker     docker     "required for containerized workflows"
check_opt gh         gh         "needed for GitHub automation; SSH fallback available"
check_opt ollama     ollama     "Phase 7 local inference"
check_opt opencode   opencode   "Phase 7 local coding agent"
check_opt claude     claude     "Phase 8 provider"
check_opt codex      codex      "Phase 8 provider"
check_opt cursor-agent cursor-agent "Phase 8 provider"
check_opt kimi       kimi       "Phase 8 provider"
check_opt aws        aws        "Phase 17 AWS relay"
check_opt terraform  terraform  "Phase 17 IaC"

# GitHub SSH auth
if ssh -T git@github.com -o BatchMode=yes -o ConnectTimeout=8 2>&1 | grep -q "successfully authenticated"; then
  ok "github-ssh" "authenticated"
else
  warn "github-ssh" "not authenticated"
fi

# Memory / disk
MEM_BYTES=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
ok "memory" "$((MEM_BYTES/1024/1024/1024)) GiB unified"
AVAIL=$(df -g / | awk 'NR==2{print $4}')
if [ "${AVAIL:-0}" -ge 50 ]; then ok "disk" "${AVAIL} GiB available"; else warn "disk" "only ${AVAIL} GiB available"; fi

echo "== summary: $PASS pass, $WARN warn, $FAIL fail =="
[ "$FAIL" -eq 0 ]
