# Cuewright. Run `make help` for targets.
FORGE ?= forge
PYTHON ?= python
TSX := pnpm --filter @cuewright/scripts exec tsx

# Pass settings on the make command line (make judge-verify RUN_ID=... CUEWRIGHT_URL=...); some Windows
# builds of make do not forward the calling shell's environment, so these are exported explicitly.
export SHOTS ONLY RUN_ID JOB_ID CUEWRIGHT_URL CUEWRIGHT_API_KEY BUY SAMPLE TEST_BUYER_KEYSTORE BUNDLER_KEYSTORE KEYSTORE_PASSWORD_FILE SALT SITE CHROME BUDGET HEADFUL OWNER_ACTIONS REVIEW FAIL_SHOT UPLOAD DELETE_CHECK DELETE_ONLY AEVUM_RPC_URL SETTLEMENT_ADDRESS TEST_DATABASE_URL FROM_BLOCK TO_BLOCK DEPLOYMENT_FILE PYTHON_BIN FORGE

.PHONY: help doctor install test test-contracts test-node test-workers typecheck judge-verify e2e-wallet e2e-agent-key e2e-errors x402-preview aa-session mcp mcp-smoke web

help:
	@echo "make doctor                    check toolchain and Aevum Testnet endpoints"
	@echo "make install                   install Node and Python dependencies"
	@echo "make test                      contract, Node and Python tests (set TEST_DATABASE_URL for the database tests)"
	@echo "make typecheck                 type-check every package"
	@echo "make judge-verify RUN_ID=... CUEWRIGHT_URL=<site>   re-check a published run from chain data"
	@echo "make judge-verify JOB_ID=0x... SETTLEMENT_ADDRESS=0x... FROM_BLOCK=n   chain-only check"
	@echo "make e2e-wallet SITE=<site>    buy subtitles through the browser with an injected EIP-6963 wallet (test-buyer key)"
	@echo "make e2e-agent-key SITE=<site> agent key lifecycle: create, read, draft, refused to fund, revoke"
	@echo "make e2e-errors SITE=<site>    break requests on purpose and check every screen explains it"
	@echo "make x402-preview SITE=<site>  buy a caption preview over x402 and check replay and misuse"
	@echo "make aa-session SITE=<site>    smart account + session key funds and runs a job, then is revoked"
	@echo "make mcp-smoke SITE=<site>     drive the MCP server as an MCP client"

doctor:
	@$(TSX) doctor.ts

install:
	pnpm install --frozen-lockfile
	$(PYTHON) -m pip install -r workers/requirements-dev.txt

test: test-contracts test-node test-workers

test-contracts:
	cd contracts && $(FORGE) test

# Database-backed tests run when TEST_DATABASE_URL is set (a Postgres the tests may write to); otherwise they are skipped.
test-node:
	pnpm -r run test

test-workers:
	cd workers && $(PYTHON) -m pytest -q tests

typecheck:
	pnpm -r run typecheck

judge-verify:
	@$(TSX) judge-verify.ts

e2e-wallet:
	@$(TSX) e2e/wallet-flow.ts

e2e-agent-key:
	@$(TSX) e2e/agent-key.ts

e2e-errors:
	@$(TSX) e2e/error-states.ts

x402-preview:
	@$(TSX) x402/preview-buy.ts

aa-session:
	@$(TSX) aa/session-job.ts

mcp:
	@cd apps/mcp && npx tsx src/main.ts

mcp-smoke:
	@$(TSX) mcp/smoke.ts

web:
	pnpm --filter @cuewright/web dev
