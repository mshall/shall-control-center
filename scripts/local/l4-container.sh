#!/usr/bin/env bash
# Runs INSIDE the disposable Linux container built from scripts/local/l4.Dockerfile.
# Never invoke this on a workstation: it runs the full regression suite.
set -euo pipefail

cd "$(dirname "$0")/../.."

echo "[l4] user=$(id -un) uid=$(id -u) node $(node --version) HOME=${HOME:-} workdir=$PWD; concurrency=${L4_TEST_CONCURRENCY:-2} timeout=${L4_TEST_TIMEOUT_MS:-120000} budget=${CI_TEST_BUDGET_SECONDS:-900}"

if [ "$(id -u)" -eq 0 ]; then
  echo "[l4] refusing to run as root: chmod 000 unreadable-file parity requires the non-root node user (set by the Dockerfile USER node)" >&2
  exit 2
fi

node -e 'const major = Number(process.versions.node.split(".")[0]); if (major !== 24) { console.error("L4 requires Node 24, got " + process.version); process.exit(1); }'

# Mirror the CI Chromium detection: prefer a system Chromium when present,
# otherwise fall back to the Playwright-managed browser cache. The image sets
# HOME=/home/node and PLAYWRIGHT_BROWSERS_PATH=/home/node/.cache/ms-playwright
# (non-root), so this must never fall back to root's cache dir.
CHROME_CACHE="${PLAYWRIGHT_BROWSERS_PATH:-${HOME:-/nonexistent}/.cache/ms-playwright}"
CHROME=""
for candidate in /usr/bin/google-chrome /usr/bin/google-chrome-stable /usr/bin/chromium /usr/bin/chromium-browser; do
  if [ -x "$candidate" ]; then CHROME="$candidate"; break; fi
done
if [ -z "$CHROME" ]; then
  CHROME="$(find "$CHROME_CACHE" -maxdepth 5 -type f -name chrome -perm -u+x 2>/dev/null | head -n 1 || true)"
fi
if [ -n "$CHROME" ]; then
  export SHALL_CHROME_PATH="$CHROME"
  export CHROME_PATH="$CHROME"
  echo "[l4] chromium: $CHROME"
fi

node scripts/secret-scan.mjs

CONCURRENCY="${L4_TEST_CONCURRENCY:-2}"
case "$CONCURRENCY" in
  1|2|3|4) ;;
  *) echo "[l4] L4_TEST_CONCURRENCY must be 1..4" >&2; exit 2 ;;
esac

# Local L4 wall budget: the pipeline passes CI_TEST_BUDGET_SECONDS via `-e`;
# a direct container run without it keeps the 900s default. Keep the same
# 60..7200 boundary as `pipeline.mjs --budget-seconds` so a typo cannot
# silently fall back to some other budget.
BUDGET_SECONDS="${CI_TEST_BUDGET_SECONDS:-900}"
case "$BUDGET_SECONDS" in
  ''|*[!0-9]*) echo "[l4] CI_TEST_BUDGET_SECONDS must be an integer between 60 and 7200" >&2; exit 2 ;;
esac
BUDGET_SECONDS="$((10#$BUDGET_SECONDS))"
if [ "$BUDGET_SECONDS" -lt 60 ] || [ "$BUDGET_SECONDS" -gt 7200 ]; then
  echo "[l4] CI_TEST_BUDGET_SECONDS must be an integer between 60 and 7200" >&2
  exit 2
fi

CI_TEST_BUDGET_SECONDS="$BUDGET_SECONDS" \
  node scripts/ci/run-budgeted-tests.mjs -- \
  node --test --test-concurrency="$CONCURRENCY" --test-timeout="${L4_TEST_TIMEOUT_MS:-120000}" \
  apps/local-runtime/test/*.test.js packages/*/test/*.test.js

# Packaging smoke for the same source archive the release workflow publishes.
L4_ARCHIVE="$(mktemp "${TMPDIR:-/tmp}/shall-l4-source-XXXXXX.tar.gz")"
L4_UNPACK="$(mktemp -d "${TMPDIR:-/tmp}/shall-l4-unpack-XXXXXX")"
trap 'rm -f "$L4_ARCHIVE"; rm -rf "$L4_UNPACK"' EXIT
git archive --format=tar.gz --prefix=shall-control-center/ -o "$L4_ARCHIVE" HEAD
tar -xzf "$L4_ARCHIVE" -C "$L4_UNPACK"
test -f "$L4_UNPACK/shall-control-center/package.json"
test -f "$L4_UNPACK/shall-control-center/scripts/shall.mjs"
( cd "$L4_UNPACK/shall-control-center" && node scripts/shall.mjs --version )

echo "[l4] full regression, secret scan and packaging smoke passed"
