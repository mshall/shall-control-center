# Clean disposable Linux container for the L4 local pipeline plan.
# Pinned to the same Node major used by .github/workflows/ci.yml (24).
# GitHub-hosted runner parity: tests run as the unprivileged "node" user
# (uid 1000) with HOME=/home/node, not as root, from /shall-control-center.
FROM node:24-bookworm
ENV CI=1
ENV HOME=/home/node
ENV PLAYWRIGHT_BROWSERS_PATH=/home/node/.cache/ms-playwright
WORKDIR /shall-control-center
COPY --chown=node:node . .
# Build-time setup runs as root only for apt/npm/browser installation. lsof is
# required by the runtime-diagnostics port-ownership check; without it the
# port observation is "unobserved"/Untested in this image. After setup, the
# checkout and Playwright cache are owned by node and the tests run as node.
RUN apt-get update \
 && apt-get install -y --no-install-recommends lsof \
 && rm -rf /var/lib/apt/lists/* \
 && npm ci --ignore-scripts --no-audit --no-fund \
 && mkdir -p "$PLAYWRIGHT_BROWSERS_PATH" \
 && node node_modules/playwright-core/cli.js install --with-deps chromium \
 && chown -R node:node /shall-control-center /home/node/.cache
USER node
