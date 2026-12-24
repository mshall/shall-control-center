# Clean disposable Linux container for the L4 local pipeline plan.
# Pinned to the same Node major used by .github/workflows/ci.yml (24).
FROM node:24-bookworm
ENV CI=1
WORKDIR /work
COPY . .
RUN npm ci --ignore-scripts --no-audit --no-fund \
 && node node_modules/playwright-core/cli.js install --with-deps chromium
