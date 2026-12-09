# Cuewright. Run `make help` for targets.
FORGE ?= forge
PYTHON ?= python
TSX := pnpm --filter @cuewright/scripts exec tsx

.PHONY: help doctor install test test-contracts test-node typecheck judge-verify web

help:
	@echo "make doctor                    check toolchain and Aevum Testnet endpoints"
	@echo "make install                   install Node and Python dependencies"
	@echo "make test                      contract and Node tests"
	@echo "make typecheck                 type-check every package"
	@echo "make judge-verify RUN_ID=...   re-check a published run from chain data (needs CUEWRIGHT_URL)"
	@echo "make judge-verify JOB_ID=0x... chain-only check (needs SETTLEMENT_ADDRESS and FROM_BLOCK)"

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

web:
	pnpm --filter @cuewright/web dev
