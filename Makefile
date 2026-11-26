# Shall Control Center — operational commands (spec §161)
SHELL := /bin/bash

.PHONY: doctor setup dev start stop status test lint build \
        device-install device-enroll device-status device-diagnostics \
        remote-check remote-private aws-cost-check aws-plan aws-deploy aws-suspend \
        benchmark models-discover backup restore recovery-check \
        context-export context-import context-rebuild context-validate

doctor: ## Environment diagnostics (read-only)
	@bash scripts/doctor.sh

setup: ## Install dependencies (user-space)
	@echo "setup: installing workspace + vendored Cezar dependencies"
	npm install --no-audit --no-fund
	cd vendor/cezar && npm install --no-audit --no-fund

dev: ## Start Shall Control Center shell (http://localhost:3000)
	npm run start -w @shall/local-runtime

start: dev

cockpit: ## Start the Cezar engineering cockpit (http://localhost:4321/p/cezar/)
	cd vendor/cezar && npm run dev

stop: ## Stop local services
	@pkill -f "apps/local-runtime/src/server.js" 2>/dev/null && echo "shell stopped" || echo "shell not running"

status: ## Service status
	@pgrep -fl "local-runtime|dev.mjs" || echo "not running"

test: ## Automated tests (all workspaces)
	npm test --workspaces --if-present
	cd vendor/cezar && npm run test:unit

lint: ## Lint
	cd vendor/cezar && npm run typecheck

build: ## Production build
	cd vendor/cezar && npm run build

# --- Stubs: implemented in later phases; fail loudly until then (spec §161) ---
device-install device-enroll device-status device-diagnostics: ## Phase 5
	@echo "ERROR: Device Agent commands land in Phase 5 (see docs/implementation/IMPLEMENTATION_BACKLOG.md)"; exit 1

remote-check remote-private: ## Phase 16
	@echo "ERROR: private remote access lands in Phase 16"; exit 1

aws-cost-check aws-plan aws-deploy aws-suspend: ## Phase 17 (gated by $0 policy + authorization)
	@echo "ERROR: AWS relay lands in Phase 17 and requires free-tier eligibility assessment + explicit authorization"; exit 1

benchmark models-discover: ## Phases 13–14
	@echo "ERROR: model discovery/benchmarking lands in Phases 13–14"; exit 1

backup restore recovery-check: ## Phase 21
	@echo "ERROR: backup/recovery lands in Phase 21"; exit 1

context-export context-import context-rebuild context-validate: ## Phase 9
	@echo "ERROR: context tooling lands in Phase 9"; exit 1
