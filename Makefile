# Vanthor — operational commands (spec §161)
SHELL := /bin/bash

.PHONY: doctor setup dev start stop restart status logs test test-cezar lint build cockpit \
        inference-start inference-stop inference-status models-register \
        device-install device-enroll device-status device-diagnostics \
        remote-check remote-private aws-cost-check aws-plan aws-deploy aws-suspend \
        benchmark models-discover backup restore recovery-check \
        context-export context-import context-rebuild context-validate

doctor: ## Environment diagnostics (read-only)
	node scripts/shall.mjs doctor

setup: ## Install dependencies (user-space)
	@echo "setup: installing workspace + vendored Cezar dependencies"
	npm install --no-audit --no-fund
	cd vendor/cezar && npm install --no-audit --no-fund

dev: ## Run the local runtime in the foreground (Ctrl-C to stop)
	npm run start -w @shall/local-runtime

start: ## Start the runtime detached using the safe PID/port-verified operations CLI
	node scripts/shall.mjs start

cockpit: ## Start the Cezar engineering cockpit (http://localhost:5467/p/cezar/)
	cd vendor/cezar && CEZ_API_PORT=5467 npm run dev

stop: ## Stop only the runtime started through the operations CLI (never unrelated processes)
	node scripts/shall.mjs stop

restart: ## Restart the managed runtime using the operations CLI
	node scripts/shall.mjs restart

status: ## Managed runtime status with PID/health verification
	node scripts/shall.mjs status

logs: ## Show recent runtime logs (best-effort secret redaction)
	node scripts/shall.mjs logs

test: ## Automated tests (all workspaces)
	node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js

test-cezar: ## Bounded upstream Cezar unit suite
	cd vendor/cezar && npm run test:unit

lint: ## Lint
	cd vendor/cezar && npm run typecheck

build: ## Production build
	cd vendor/cezar && npm run build

# --- Local inference (Phase 7) ---
# These Ollama paths keep the stable app-support location used by existing installs.
OLLAMA := $(HOME)/Library/Application Support/shall-control-center/tools/ollama/ollama
OLLAMA_HOME_DIR ?= $(HOME)/Library/Application Support/shall-control-center/tools/ollama-home
OLLAMA_MODELS_DIR ?= $(HOME)/.ollama/models
OLLAMA_ENV := OLLAMA_HOME="$(OLLAMA_HOME_DIR)" OLLAMA_MODELS="$(OLLAMA_MODELS_DIR)" OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NO_CLOUD=1

inference-start: ## Start Ollama (localhost only, spec §51)
	@$(OLLAMA_ENV) nohup "$(OLLAMA)" serve >/tmp/ollama-serve.log 2>&1 & sleep 2; curl -s http://127.0.0.1:11434/api/version

inference-stop: ## Stop Ollama
	@pkill -f "tools/ollama/ollama serve" && echo "ollama stopped" || echo "ollama not running"

inference-status: ## Ollama status + installed models
	@curl -s http://127.0.0.1:11434/api/version || echo "not running"; $(OLLAMA_ENV) "$(OLLAMA)" list 2>/dev/null || true

models-register: ## Register installed local models into the canonical catalog
	node scripts/register-models.mjs

# --- Stubs: implemented in later phases; fail loudly until then (spec §161) ---
device-install device-enroll device-status device-diagnostics: ## Phase 5 (agent core in packages/shall-device; installers pending)
	@echo "ERROR: Device Agent commands land in Phase 5 (see docs/implementation/IMPLEMENTATION_BACKLOG.md)"; exit 1

remote-check: ## Verify relay binds privately and enforces device auth
	@node -e "import('@shall/shall-remote').then(({assertPrivateBind})=>{assertPrivateBind(process.env.SHALL_BIND ?? '127.0.0.1');console.log('bind policy OK for', process.env.SHALL_BIND ?? '127.0.0.1')})"

remote-private: ## Print tailnet status (requires Tailscale installed)
	@command -v tailscale >/dev/null && tailscale status || echo "Tailscale not installed — see docs/guides/PRIVATE_REMOTE_ACCESS.md" 

aws-cost-check aws-plan aws-deploy aws-suspend: ## Phase 17 (gated by $0 policy + authorization)
	@echo "ERROR: AWS relay lands in Phase 17 and requires free-tier eligibility assessment + explicit authorization"; exit 1

benchmark models-discover: ## Phases 13–14
	@echo "ERROR: model discovery/benchmarking lands in Phases 13–14"; exit 1

backup: ## Encrypted backup (needs SHALL_BACKUP_PASSPHRASE)
	node scripts/backup.mjs

restore recovery-check: ## Restore newest backup into scratch dir and verify
	node scripts/recovery-check.mjs

context-export context-import context-rebuild context-validate: ## Phase 9
	@echo "ERROR: context tooling lands in Phase 9"; exit 1
