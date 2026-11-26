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
	@echo "setup: Phase 1 — installing vendored workspace dependencies"
	cd vendor/cezar && npm install --no-audit --no-fund

dev: ## Start local application (http://localhost:3000)
	@echo "dev: Phase 4 vertical slice — starting Cezar server + web"
	cd vendor/cezar && npm run dev

start: dev

stop: ## Stop local services
	@pkill -f "cezar" 2>/dev/null && echo "stopped" || echo "nothing running"

status: ## Service status
	@pgrep -fl "cezar|vite" || echo "not running"

test: ## Automated tests
	cd vendor/cezar && npm test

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
