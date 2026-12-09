# Cuewright. Run `make help` for targets.
FORGE ?= forge
PYTHON ?= python
TSX := pnpm --filter @cuewright/scripts exec tsx

# Pass settings on the make command line (make judge-verify RUN_ID=... CUEWRIGHT_URL=...); some Windows
# builds of make do not forward the calling shell's environment, so these are exported explicitly.
export RUN_ID JOB_ID CUEWRIGHT_URL CUEWRIGHT_API_KEY BUY SAMPLE TEST_BUYER_KEYSTORE BUNDLER_KEYSTORE KEYSTORE_PASSWORD_FILE SALT SITE CHROME BUDGET HEADFUL OWNER_ACTIONS AEVUM_RPC_URL SETTLEMENT_ADDRESS FROM_BLOCK TO_BLOCK DEPLOYMENT_FILE PYTHON_BIN FORGE

.PHONY: help doctor install test test-contracts test-node typecheck judge-verify e2e-wallet x402-preview aa-session mcp mcp-smoke web

help:
	@echo "make doctor                    check toolchain and Aevum Testnet endpoints"
	@echo "make install                   install Node and Python dependencies"
	@echo "make test                      contract and Node tests"
	@echo "make typecheck                 type-check every package"
	@echo "make judge-verify RUN_ID=... CUEWRIGHT_URL=<site>   re-check a published run from chain data"
	@echo "make judge-verify JOB_ID=0x... SETTLEMENT_ADDRESS=0x... FROM_BLOCK=n   chain-only check"
	@echo "make e2e-wallet SITE=<site>    buy subtitles through the browser with an injected EIP-6963 wallet (test-buyer key)"

doctor:
	@$(TSX) doctor.ts

install:
	pnpm install --frozen-lockfile
	$(PYTHON) -m pip install -r workers/requirements.txt

test: test-contracts test-node

test-contracts:
	cd contracts && $(FORGE) test

test-node:
	pnpm -r run test

typecheck:
	pnpm -r run typecheck

judge-verify:
	@$(TSX) judge-verify.ts

e2e-wallet:
	@$(TSX) e2e/wallet-flow.ts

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
