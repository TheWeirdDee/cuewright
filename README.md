# Cuewright

**Pay-per-segment subtitles, bought by an agent inside limits the owner signs, settled on QDay Aevum Testnet.**

An owner signs one mandate: a spending cap, a most-per-segment price, the workers the agent may hire, how many attempts a segment gets, and when the authority ends. Cuewright's agent splits the recording into segments, buys each segment from a registered worker at a signed quote, and pays only for results that a second speech model, run by Cuewright as an agreement check, accepts. If a worker stalls, the agent reassigns the segment and the stalled worker is never paid for it. Whatever isn't spent comes back to the owner when the job closes. Every payment, refund and reassignment is an Aevum transaction anyone can check.

- Live site: **https://cuewright-six.vercel.app** (Aevum Testnet, test tUSD8 only, no real funds)
- Demo video: [Watch the 2:40 walkthrough on YouTube](https://youtu.be/4pSOkOskzHQ)
- Try it without a wallet: [/demo](https://cuewright-six.vercel.app/demo) runs a real job from a labelled, server-held test wallet
- Check a run's payments yourself: `make judge-verify RUN_ID=run_ea9d006d6402 CUEWRIGHT_URL=https://cuewright-six.vercel.app`

| | |
|---|---|
| What's real | Real speech recognition (faster-whisper, pinned revisions) by two independently keyed workers; real tUSD8 transfers on Aevum; a separate verifier model operated by Cuewright that re-transcribes each section with a different model; contracts verified on Blockscout. |
| What's self-hosted | QDay publishes no bundler, paymaster, x402 facilitator or ERC-8004 registry for Aevum. Cuewright runs a **self-hosted ERC-4337** bundler key against the canonical v0.7 EntryPoint, a **self-hosted x402 facilitator**, and a **self-deployed ERC-8004 reference registry**. They are labelled that way everywhere. |
| What's not here | Mainnet, real money, fiat, a platform fee. |

### Check it in five minutes

1. **See a finished job.** Open run [`run_3e2311d2a422`](https://cuewright-six.vercel.app/evidence/run_3e2311d2a422). It is a live recovery run started from the browser on 9 Dec 2026. It finished 5/5 sections in 2 min 57 s after one worker was paused on purpose and replaced.
2. **Get the subtitles.** Download its [SRT](https://cuewright-six.vercel.app/v1/evidence/run_3e2311d2a422/files/srt?download=1), which has 20 time-coded cues.
3. **Check the payment that matters.** The [replacement payment](https://explorer-test.qday.info/tx/0xfca9472992e31f696afe99efc253babdc2a8ff74018ab21ebda7fb57e5a405ae) went to the worker who took over. The paused worker's attempt expired and was never paid.
4. **Recompute the money from the chain alone.** Run this from a clone after `pnpm install`; no wallet or key is needed. It rebuilds funded = paid + refunded from Aevum logs: `make judge-verify RUN_ID=run_3e2311d2a422 CUEWRIGHT_URL=https://cuewright-six.vercel.app`.
5. **Read the denominator.** [Evidence](https://cuewright-six.vercel.app/evidence) lists every published run, including the ones that didn't finish, with how long each took.

### What is deployed

| Part | Where | Version |
|---|---|---|
| Web app | Vercel, `cuewright-six.vercel.app` | Built from `main` at each deploy |
| API, agent (orchestrator), indexer, verifier | Railway service `core` | The commit is reported by [`/v1/network`](https://cuewright-six.vercel.app/v1/network) as `deployCommit` and stamped on every evidence run |
| Workers A and B | Railway services `worker-a`, `worker-b`; separate keys and payout wallets | `Systran/faster-whisper-base@ebe41f70`, CPU, 2 threads |
| Contracts | Aevum Testnet (chain 44005), verified on Blockscout | Addresses and deploy blocks in [Deployed on Aevum Testnet](#deployed-on-aevum-testnet) |

Archived runs keep the commit they ran on, so an older run can name an older commit than `main`.

### Where to look for each judging criterion

Recording order and deployment checks: [Submission and demo](docs/submission-checklist.md).

| Criterion | Start here |
|---|---|
| UX and presentation | [/demo](https://cuewright-six.vercel.app/demo) needs no wallet and checks its own readiness; every page works at phone width; errors say what happened and what to do next (`make e2e-errors` breaks the site on purpose and checks, on phone and desktop) |
| Reliable demo, verifiable on chain | [Check it in five minutes](#check-it-in-five-minutes); `make judge-verify` rebuilds any run from Aevum logs |
| Documentation | This file, [/docs](https://cuewright-six.vercel.app/docs), [Configuration](#configuration), [Known constraints](#known-constraints) |
| Innovation and agentic mechanics | `make aa-session SITE=…` shows an agent key granted, spending within its limit, refused outside it, and revoked ([recorded run](#evidence)); [How it works](#how-it-works), [Agentic payment primitives](#agentic-payment-primitives): an agent that hires, checks, pays and replaces workers inside a signed mandate |
| Technical quality | [Architecture](#architecture), `contracts/test`, `make test`, the restart drills in [Evidence](#evidence) |
| Utility and monetization | [Business model and roadmap](#business-model-and-roadmap) |
| Safety, trust and control | [Safety model](#safety-model), [Who can stop what](#who-can-stop-what) |

---

## Contents

1. [How it works](#how-it-works)
2. [Architecture](#architecture)
3. [Deployed on Aevum Testnet](#deployed-on-aevum-testnet)
4. [Agentic payment primitives](#agentic-payment-primitives)
5. [Safety model](#safety-model)
6. [Reproduce it](#reproduce-it)
7. [API, SDK and MCP](#api-sdk-and-mcp)
8. [Configuration](#configuration)
9. [Evidence](#evidence)
10. [Known constraints](#known-constraints)
11. [Business model and roadmap](#business-model-and-roadmap)
12. [Repository map](#repository-map)

---

## How it works

```mermaid
sequenceDiagram
    autonumber
    actor Owner
    participant Web as Web app
    participant API as API + orchestrator (agent)
    participant JS as JobSettlement (Aevum)
    participant W as Workers A / B
    participant V as Verifier

    Owner->>Web: Upload or pick a recording, set a budget
    Web->>API: Draft job (segments, quotes, Merkle roots)
    API-->>Owner: EIP-712 JobMandate + tUSD8 ReceiveWithAuthorization
    Owner->>API: Two signatures (no gas)
    API->>JS: fundWithAuthorization (relayer pays gas)
    JS-->>JS: cap escrowed, job Open
    loop each segment
        API->>W: Quote request
        W-->>API: Signed quote (price, model, deadline)
        API->>JS: assign(segment, worker, price) as agent
        W->>API: Signed result (transcript + hashes)
        V->>V: Re-transcribe with a second model, compare
        V->>JS: Signed acceptance
        API->>JS: settle: pay the worker's registered payout wallet
    end
    Note over API,JS: Stalled worker? The assignment expires on chain,<br/>the segment is reassigned, the stalled worker is never paid.
    API->>JS: close: refund everything unspent to the owner
    API->>API: ERC-8004 feedback per worker (accepted %)
```

What the owner can do at any moment, from the job page, with their own transaction: **revoke the agent** (JobSettlement stops accepting its assignments; the job pauses) or **cancel and refund** (open assignments are released and every unspent unit returns).

---

## Architecture

```mermaid
flowchart LR
    subgraph Browser
      Web["Next.js web app<br/>apps/web"]
      Wallet["Wallet (EIP-6963)<br/>MetaMask etc."]
    end
    subgraph Agents
      SDK["@cuewright/sdk<br/>packages/sdk"]
      MCP["MCP server<br/>apps/mcp"]
    end
    subgraph Core["Core service (Railway)"]
      API["API (Fastify)<br/>apps/api"]
      ORCH["Orchestrator: agent + relayer<br/>apps/orchestrator"]
      IDX["Indexer<br/>apps/indexer"]
      VER["Verifier (faster-whisper tiny)<br/>workers/verifier.py"]
      FAC["Self-hosted x402 facilitator<br/>apps/api/src/x402"]
      DB[("Postgres")]
    end
    subgraph Workers["Workers (Railway, separate keys)"]
      WA["Worker A (faster-whisper base)"]
      WB["Worker B (faster-whisper base)"]
    end
    subgraph Aevum["Aevum Testnet (44005)"]
      JS["JobSettlement"]
      PR["ProviderRegistry"]
      T["tUSD8 (EIP-3009/2612)"]
      EP["EntryPoint v0.7"]
      SA["ScopedAccount + factory"]
      ID["ERC-8004 Identity / Reputation"]
    end
    Bundler["Self-hosted bundler key<br/>scripts/aa"]

    Web -- "/v1 (same origin)" --> API
    Wallet -- "EIP-712 signatures, owner txs" --> Web
    SDK --> API
    MCP --> SDK
    API --> DB
    ORCH --> DB
    IDX --> DB
    ORCH -- "assign, settle, close, feedback" --> JS
    ORCH --> ID
    IDX -- "logs" --> JS
    WA & WB -- "quotes, results (signed)" --> API
    VER -- "acceptances (signed)" --> API
    FAC -- "transferWithAuthorization" --> T
    JS --> T
    JS -. "payout wallets" .-> PR
    Bundler -- "handleOps" --> EP --> SA --> JS
```

**Roles are separate keys**, each in its own encrypted keystore locally and its own secret on the host: deployer, relayer (pays gas for funding), agent (assigns and settles, can never withdraw), verifier (signs acceptances), two worker owners and two worker signers, the demo pool, the x402 facilitator, the preview provider, the bundler, and a test buyer. No key appears in the repo, logs or browser payloads.

**Settlement rules live in the contract, not the server.** `JobSettlement` checks the owner's EIP-712 mandate (or ERC-1271 for smart accounts), the worker's signed quote against the provider Merkle root, the per-segment maximum, the attempt limit, the assignment deadline, the verifier's acceptance signature, and that payouts go only to the wallet bound in `ProviderRegistry`. The invariant `funded = paid + refunded + reserved` is fuzzed in `contracts/test/JobSettlement.invariant.t.sol`.

**Async confirmations and retries.** Every chain write is a durable intent with a semantic key (`fund:<job>`, `assign:<job>:<seg>:<nonce>`, `feedback:<job>:<worker>`…), submitted once, confirmed at depth 2, retried with the same nonce on timeout, and reconciled from chain state after a restart. A node timeout is never mistaken for the contract refusing a call, a refused call can be tried again without losing the audit record of the first, and the off-chain effect of each outcome is applied at least once and safely repeatable. Decoding uploads runs in its own queue, so a long file never delays a payment. The indexer projects job state from contract reads, never from optimistic server state. API writes take an `Idempotency-Key`.

---

## Deployed on Aevum Testnet

Chain 44005 · RPC `https://rpc-test.qday.info` · Explorer `https://explorer-test.qday.info` · Source of truth: [`contracts/deployments/aevum-testnet.json`](contracts/deployments/aevum-testnet.json)

| Contract | Address | Notes |
|---|---|---|
| tUSD8 (official test token) | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) | 6 decimals; EIP-3009 and EIP-2612. Not ours. |
| JobSettlement | [`0x89B73619781bcf965C932fee7EFd8454aF271bB7`](https://explorer-test.qday.info/address/0x89B73619781bcf965C932fee7EFd8454aF271bB7) | Escrow, assignments, settlement, revoke, cancel. Verified. |
| ProviderRegistry | [`0x91B2bC113fdCED6B0DCC91a3734D1302d1Eb3714`](https://explorer-test.qday.info/address/0x91B2bC113fdCED6B0DCC91a3734D1302d1Eb3714) | Worker payout and result-signer bindings. Verified. |
| EntryPoint v0.7 | [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://explorer-test.qday.info/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) | Canonical address, already on Aevum. Not ours. |
| ScopedAccountFactory | [`0x82B44d83AF98EfD14aC02D224cd06A6CFFED7110`](https://explorer-test.qday.info/address/0x82B44d83AF98EfD14aC02D224cd06A6CFFED7110) | Self-hosted ERC-4337: deploys ScopedAccounts bound to tUSD8 and JobSettlement. Verified. |
| ERC-8004 IdentityRegistry | [`0xD0Ec886B9C1B55577f9306647110C3b2fc371192`](https://explorer-test.qday.info/address/0xD0Ec886B9C1B55577f9306647110C3b2fc371192) | Self-deployed ERC-8004 reference registry (UUPS proxy, upstream `b9e466c`). Verified. |
| ERC-8004 ReputationRegistry | [`0x2d039ce8f0c528118876780423Bb56FA43101c47`](https://explorer-test.qday.info/address/0x2d039ce8f0c528118876780423Bb56FA43101c47) | Self-deployed ERC-8004 reference registry. Verified. |

| Role | Address |
|---|---|
| Agent | `0x521A9dd57CEb9f2591cd593b8CC0A59a75d2EDC3` (ERC-8004 agent #2) |
| Verifier | `0x4eBD1409FFcf029dF8dbc8b30C7B475AF14996Ad` |
| Relayer | `0xe07315530B921796F368842DFA6d207E6D2b4cCD` |
| Worker A payout | `0xf91Ecf56687a1Ae5C258D01dC4205653C36FAe0C` (ERC-8004 agent #0) |
| Worker B payout | `0x21e69eeEc46E4F3ae181311d573c5F535C06A293` (ERC-8004 agent #1) |
| x402 facilitator | `0x4A673F4083457A418D28dC1ef6Fc0dE4A80d5c9C` |
| Preview provider (x402 payTo) | `0x40276a8b82B4d1eD305e3cFF6044F85d8a650a97` |
| Bundler | `0xcC3e2ffbC834A8322EBad6Aa1Cc1bC0393a8aa12` |
| Demo pool | `0xB191e4b4645754E7B5eeD41aF5f876F2E8b30095` |

---

## Agentic payment primitives

| Primitive | How Cuewright uses it | Where |
|---|---|---|
| **Signed spending mandate** | One EIP-712 `JobMandate` fixes owner, agent, verifier, cap, most-per-segment, attempts, approved-worker Merkle root, job deadline and authority expiry. The agent key can only act inside it; the contract enforces every field. | `contracts/src/JobSettlement.sol`, `packages/aevum/src/typedData.ts` |
| **Pay per accepted unit** | Escrow is drawn one segment at a time, only against a verifier acceptance; a stalled assignment expires on chain and the segment is reassigned without paying twice. | `JobSettlement.assign/settle/expireAssignment`, `apps/orchestrator/src/dispatch.ts` |
| **Gasless funding** | The owner signs a tUSD8 `ReceiveWithAuthorization` whose payee is the contract, so only JobSettlement can consume it; Cuewright's relayer pays gas. | `fundWithAuthorization`, `apps/orchestrator/src/funding.ts` |
| **Smart account + scoped session key (ERC-4337 v0.7)** | `ScopedAccount`: the owner grants a session key that may only approve tUSD8 to JobSettlement within a lifetime limit and call `fundWithAllowance`/`revoke`/`cancel`, until it expires; anything else fails validation (`AA23`). The session key cannot sign ERC-1271 messages, so it cannot authorise token transfers off chain; only the owner can. Its gas comes only from the account's EntryPoint deposit, and changing the owner revokes every key. One owner transaction revokes it. Gas is prepaid by Cuewright's bundler into the EntryPoint deposit. | `contracts/src/account/`, `scripts/aa/session-job.ts` |
| **x402 paid API** | A caption preview sold over x402 v2 (`exact`, tUSD8, `eip155:44005`). The preview is computed before the price is asked; the first valid payment is bound to the order, retries return the same result without a second charge, and a lost settlement is found again on chain: the order counts as paid only if the authorization was spent *and* the exact price reached the payee in that transaction. | `apps/api/src/routes/preview.ts`, `apps/api/src/x402/facilitator.ts` |
| **Agent identity and reputation (ERC-8004)** | Both workers and the agent hold ERC-8004 identities with registration files served by the API. After every job the agent writes one feedback entry per worker: accepted share of segments, pointing at a public outcome document whose keccak256 is committed on chain. | `contracts/src/vendor/erc8004/`, `apps/orchestrator/src/reputation.ts`, `apps/api/src/routes/identity.ts` |
| **Least-privilege agent keys** | Owners hand agents API keys scoped to `jobs:read` or `jobs:draft`. A drafting agent gets back an `approveUrl`; it can never fund. | `apps/api/src/routes/keys.ts`, `/app/keys` |

---

## Safety model

| Control | Enforced by |
|---|---|
| Spending cap, per-segment maximum, attempt limit, approved workers | The signed mandate, checked by JobSettlement on every assignment |
| Authority expiry | `sessionExpiry` in the mandate (contract); session-key `validUntil` (EntryPoint, via validationData); agent-key `expires_at` (API) |
| Instant revocation | Owner calls `JobSettlement.revoke` (agent can't assign again; job pauses) or `cancel` (refund now); `ScopedAccount.revokeSession`; `DELETE /v1/api-keys/:id` |
| Approvals | Funding needs the owner's own signatures; agents and MCP tools can only draft. Workers are paid only on a verifier signature; the owner can reject a segment in review. |
| Payout integrity | Payouts go to the wallet bound in ProviderRegistry by the worker's owner key, never to an address the server chooses |
| No double payment | One live assignment per segment on chain; expiry and reassignment are contract transitions; x402 payloads are unique per order |
| Privacy | Uploaded media stays in private storage behind short-lived signed URLs; only licensed samples are published; logs redact credentials, cookies and signatures. Recordings, transcripts and subtitle files are deleted automatically 7 days after upload (shown on the job page; a job still running keeps them until it closes; the public demo sample and evidence runs are kept). The owner can delete them sooner: `DELETE /v1/jobs/:id/data` (a closed or unfunded job) or `DELETE /v1/media/:id` (an unused upload). Links already handed out stop working. Rejected uploads are removed at once |
| Signed acceptance rules | The thresholds the verifier applies are in the policy document whose hash the owner signs. The verifier recomputes that hash and refuses to sign if it differs |
| Abuse limits | Uploads are rate limited and capped per workspace (2 being checked at once, 2 GB stored); demo visitors can't upload; demo wallets that expire unused return their tokens to the pool |
| Audit trail | Every event is in `job_events` with its transaction hash; `make judge-verify` rebuilds the accounting from chain logs alone |
| Key isolation | One key per role, encrypted V3 keystores locally, platform secrets when hosted; the agent key can't withdraw |

### Who can stop what

Five different "off switches" exist, and they stop different things.

| Action | Who can do it | Where it is enforced | What stops | What keeps going |
|---|---|---|---|---|
| **Pause the job** (job page, or `POST /v1/jobs/:id/pause`) | The job's owner, signed in; free | Cuewright's server | New assignments, until resumed | Work already assigned may finish and be paid; the deadline still applies |
| **Cancel the job** (`JobSettlement.cancel`) | The job's owner, from their own wallet | On chain | All further assignments and payments; the unspent budget is refunded in the same transaction | Sections already paid stay paid |
| **Revoke the agent** (`JobSettlement.revoke`) | The job's owner | On chain | The agent can't assign or pay on this job again; the job pauses | Funds stay locked until the owner cancels or the job expires, then they're refunded |
| **Revoke a session key** (`ScopedAccount.revokeSession`) | The smart account's owner | On chain (EntryPoint validation) | That key can't fund new jobs from the account (`AA24`) | Jobs it already funded keep running under their own mandates |
| **Revoke an API key** (`DELETE /v1/api-keys/:id`) | A workspace member, signed in | Cuewright's API | That key can't read or draft jobs | Nothing on chain changes; an API key could never fund or pay anyway |

The demo wallet is server-held and labelled as such on every screen; demo jobs are capped (`DEMO_MAX_CAP_ATOMIC`) and limited per day (`DEMO_DAILY_LIMIT`).

---

## Reproduce it

### Against the live site (no setup beyond Node)

```bash
git clone https://github.com/TheWeirdDee/cuewright && cd cuewright
pnpm install --frozen-lockfile
make doctor                                                    # toolchain + Aevum endpoints, read-only
make judge-verify RUN_ID=run_ea9d006d6402 CUEWRIGHT_URL=https://cuewright-six.vercel.app
```

`judge-verify` asks the site only for the run's on-chain job id, then recomputes every payment, refund and the balance equation from Aevum logs, and flags anything on the evidence page the chain doesn't support. To skip the site entirely: `make judge-verify JOB_ID=0x… SETTLEMENT_ADDRESS=0x89B7…1bB7 FROM_BLOCK=5270714`.

### In a browser

1. Get test tQDAY and tUSD8 from the QDay faucet for your wallet, and add Aevum Testnet (chain 44005, RPC `https://rpc-test.qday.info`). The site offers to add it for you.
2. Open the site, **Start a job**, pick the licensed sample or upload a short recording, set a budget, and approve: two signatures, no gas.
3. Watch segments get quoted, assigned, verified and paid, each with an explorer link. Try **Revoke agent** or **Cancel and refund** on a running job.
4. Open **/preview** to buy a 15-second caption preview over x402 with one signature.
5. Open **/app/keys** to create an agent key, then point the MCP server at it.

### Scripted flows against a live deployment (need test keys)

Each script uses its own role keystore (`<ROLE>_KEYSTORE` + `KEYSTORE_PASSWORD_FILE`, or `<ROLE>_PRIVATE_KEY`) and spends test tokens only.

| Command | What it proves |
|---|---|
| `make e2e-wallet SITE=…` | A real browser (Chrome via puppeteer) with an injected EIP-6963 wallet: SIWE sign-in, EIP-712 mandate, EIP-3009 funding, job to COMPLETE. `OWNER_ACTIONS=1` revokes the agent mid-job, then cancels and checks the refund. `REVIEW=1` picks "I approve each section", rejects one section in the page, checks that a repeated or reversed decision is refused, approves the rest and the replacement, then checks one payment per section and downloads the SRT. |
| `make e2e-agent-key SITE=…` | The owner creates a scoped agent key; the agent reads jobs and drafts one (gets `approveUrl`, nothing funded); funding and key minting are refused; after revocation the key is refused on its next request. |
| `make x402-preview SITE=…` | Real HTTP 402 → sign → settle → retrieve; wrong recipient refused; same payment repeated returns the same preview with no second charge; payment can't be reused on another order. |
| `make aa-session SITE=…` | Creates a ScopedAccount, grants a session key, drafts a job owned by the account, refuses an out-of-scope UserOp, funds the job with one session UserOp through the EntryPoint, runs it, revokes the key and shows the same key refused. |
| `make mcp-smoke SITE=… [CUEWRIGHT_API_KEY=…] [BUY=1]` | Drives the MCP server as an MCP client over stdio and prints each tool's output; `BUY=1` buys a preview through the tools twice and pays once. |
| `make test` | 68 Foundry tests (including a fuzzed balance invariant and 18 ScopedAccount tests), the Node suites and the Python worker suites. Set `TEST_DATABASE_URL` to a scratch Postgres to include the database-backed tests (transaction retries, job lifecycle, cross-customer access, funding retries, x402 recovery, retention); without it they are skipped. CI runs everything, plus the production web build. |

### Run the whole stack locally

Prerequisites: Node ≥ 22.12 with pnpm 11, Python 3.11+ (faster-whisper), Postgres 16, Foundry 1.x.

```bash
make install
python scripts/keys/generate.py                # fresh role keystores outside the repo (prints addresses only)
# fund deployer, relayer, agent, verifier, worker signers with tQDAY; the demo pool and your wallet with tUSD8
cd contracts && forge script script/Deploy.s.sol --rpc-url $AEVUM_RPC_URL --keystore <deployer.json> --password-file <file> --broadcast --legacy && cd ..
cp .env.example <private path>/cuewright.env   # fill in addresses from contracts/deployments, secrets, keystore paths
pnpm --filter @cuewright/scripts exec tsx db/migrate.ts
pnpm --filter @cuewright/scripts exec tsx ops/prepare-samples.ts
pnpm --filter @cuewright/scripts exec tsx ops/providers.ts           # register both workers on chain and in the DB
pnpm --filter @cuewright/scripts exec tsx ops/erc8004-register.ts    # optional: ERC-8004 identities
# then start: apps/api, apps/orchestrator, apps/indexer (node --import tsx src/main.ts),
# workers (python -m cuewright_workers.provider / .verifier), and the web app (make web)
```

The hosted build runs the same processes from [`deploy/Dockerfile`](deploy/Dockerfile) and [`deploy/start.sh`](deploy/start.sh): one `core` service (API, orchestrator, indexer, verifier, facilitator) and one service per worker, each with its own keys.

---

## API, SDK and MCP

Full reference with copyable commands: [/docs](https://cuewright-six.vercel.app/docs). A few calls:

```bash
CW=https://cuewright-six.vercel.app
curl -s $CW/v1/network                                   # chain, token, contracts, facilitator
curl -s $CW/v1/providers                                 # workers, prices, ERC-8004 ids, on-chain reputation
curl -s $CW/v1/evidence/latest                           # id of the newest finished run: { "runId": "run_…" }
curl -s $CW/v1/evidence/<runId>                          # that whole run with its transactions
curl -s $CW/v1/identity/agent/registration.json          # ERC-8004 registration file

# agent key with jobs:draft (create it on /app/keys)
curl -s -X POST $CW/v1/samples/librispeech-1272-128104/import -H "authorization: Bearer $KEY"
curl -s -X POST $CW/v1/jobs -H "authorization: Bearer $KEY" -H "idempotency-key: $(openssl rand -hex 16)" \
  -H "content-type: application/json" -d '{"mediaId":"…","capAtomic":"120000","providerIds":["…"]}'
# → { "jobId": "…", "approveUrl": "https://…/app/jobs/…/approve", … }  nothing is funded until the owner signs

# x402
curl -s -X POST $CW/v1/preview/orders -H "content-type: application/json" -d '{"sampleId":"librispeech-1272-128104"}'
curl -si $CW/v1/preview/orders/<id>/resource             # 402, PAYMENT-REQUIRED: base64 x402 v2 terms
```

Errors are `{ "error": { "code", "message", "retryable" } }` with stable codes (`BUDGET_EXCEEDED`, `QUOTE_EXPIRED`, `STATE_CONFLICT`, `RATE_LIMITED`…) and an `x-request-id` header; 429 and 503 carry `Retry-After`.

**SDK** ([`packages/sdk`](packages/sdk)): `CuewrightClient` with retries on 429/503, `draftJob`, `waitForJob`, `receipts`, and `buyPreview`, which pays an x402 challenge only if it matches a policy you pass (networks, assets, per-request ceiling).

**MCP** ([`apps/mcp`](apps/mcp)): stdio server with tools `cuewright_network`, `cuewright_providers`, `cuewright_samples`, `cuewright_latest_evidence`, `cuewright_evidence`, `cuewright_list_jobs`, `cuewright_get_job`, `cuewright_job_events`, `cuewright_receipts`, `cuewright_draft_job`, `cuewright_preview_quote`, and `cuewright_buy_preview` (only when given a test wallet; spends at most `CUEWRIGHT_PREVIEW_BUDGET_ATOMIC` per process). It holds no owner key.

```json
{ "mcpServers": { "cuewright": { "command": "npx", "args": ["tsx", "<repo>/apps/mcp/src/main.ts"],
  "env": { "CUEWRIGHT_URL": "https://cuewright-six.vercel.app", "CUEWRIGHT_API_KEY": "cw_…" } } } }
```

---

## Configuration

Every service validates its environment at start and refuses to run on a missing or inconsistent value; chain id and token are pinned to Aevum Testnet and tUSD8. Template: [`.env.example`](.env.example). Secrets are never committed.

**Shared**

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `STORAGE_DIR` | yes | Private object storage root (uploads, segments, artifacts) |
| `AEVUM_RPC_URL` / `AEVUM_CHAIN_ID` / `AEVUM_EXPLORER_URL` | defaults | Aevum Testnet only (44005) |
| `SETTLEMENT_ADDRESS`, `PROVIDER_REGISTRY_ADDRESS`, `DEPLOY_BLOCK`, `DEPLOY_COMMIT` | yes | From `contracts/deployments/aevum-testnet.json` |
| `CONFIRMATION_DEPTH` | default 2 | Blocks before a write counts as final |
| `ENCRYPTION_KEY` | yes | 64 hex chars; encrypts stored provider secrets |

**API** (`apps/api/src/config.ts`)

| Variable | Required | Meaning |
|---|---|---|
| `APP_URL`, `ALLOWED_ORIGINS` | yes | Public site origin (SIWE domain, CORS, resource URLs) |
| `SESSION_SECRET`, `API_KEY_PEPPER` | yes | ≥32 random bytes each; API keys are stored as HMACs |
| `AGENT_ADDRESS`, `VERIFIER_ADDRESS`, `RELAYER_ADDRESS`, `DEMO_POOL_ADDRESS` | yes / optional | Public role addresses |
| `SAMPLES_DIR`, `MAX_UPLOAD_BYTES` | yes / default 500 MB | Licensed samples; upload limit |
| `DEMO_ENABLED`, `DEMO_MAX_CAP_ATOMIC`, `DEMO_DAILY_LIMIT`, `DEMO_MAX_CONCURRENT`, `DEMO_SESSION_TTL_SEC`, `DEMO_ASSIGNMENT_TTL_SEC` | defaults | Demo wallet limits |
| `CUEWRIGHT_AGENT_ERC8004_ID` | optional | The agent's ERC-8004 id, for its registration file |
| `X402_ENABLED`, `PREVIEW_PROVIDER_ADDRESS`, `PREVIEW_PRICE_ATOMIC`, `PREVIEW_DAILY_LIMIT` | optional | Paid preview: on/off, payTo, price (default 0.01 tUSD8), daily ceiling |
| `X402_FACILITATOR_PRIVATE_KEY` | secret | Facilitator role key; it pays settlement gas. Unset → no facilitator routes |
| `X402_FACILITATOR_URL` | optional | Use another x402 v2 facilitator instead of the built-in one |
| `TRUST_PROXY` | default `true` when hosted | Which proxies may set the client address used for rate limits: `true`, `false` or a hop count. Set the hop count if the API is reachable without going through your proxy, because `true` believes any `X-Forwarded-For` |
| `SITE_PROXY_SECRET` | optional | Random hex, 32+ characters, the same on the web host. Lets the API trust the visitor address the site passes on, and nothing else |
| `PYTHON_BIN`, `WORKERS_DIR` | defaults | For the preview transcriber |

**Orchestrator** (`apps/orchestrator/src/config.ts`): `RELAYER_PRIVATE_KEY`, `AGENT_PRIVATE_KEY`, `DEMO_POOL_PRIVATE_KEY` (secrets, or `<ROLE>_KEYSTORE` + `KEYSTORE_PASSWORD_FILE` locally), `QUOTE_TTL_SEC` (60), `ASSIGN_MARGIN_SEC` (25), `TICK_MS`, `RECONCILE_MS`, `APP_URL` (for ERC-8004 feedback URIs).

**Workers** (`workers/`): `CUEWRIGHT_API_URL`, `PROVIDER_API_KEY`, `PROVIDER_ROLE` + `<ROLE>_PRIVATE_KEY`, `PRICE_ATOMIC_PER_MIN`, `MIN_ATOMIC`, `ASR_MODEL` (base), `ASR_THREADS`. Verifier: `VERIFIER_API_KEY`, `VERIFIER_PRIVATE_KEY`, `VERIFIER_MODEL` (tiny). Its accept and reject thresholds are not settings: they come from the policy the buyer signed.

**Web**: `API_ORIGIN` (where `/v1` is proxied), `SITE_PROXY_SECRET` (optional, same as the API), `NEXT_PUBLIC_AEVUM_RPC_URL`, `NEXT_PUBLIC_EXPLORER_URL`.

**Scripts**: `SITE`, `<ROLE>_KEYSTORE`, `KEYSTORE_PASSWORD_FILE`, `BUDGET`, `HEADFUL`, `OWNER_ACTIONS`, `SALT`, `CUEWRIGHT_API_KEY`, `BUY`.

---

## Evidence

All on Aevum Testnet, all reproducible with the scripts above. Published runs, including the ones that went wrong, are on [/evidence](https://cuewright-six.vercel.app/evidence).

**Transcription accuracy:** on LibriSpeech, with one utterance from each of 73 speakers, the workers' model scores **4.7% WER on test-clean** and **10.2% on test-other**; method, provenance and every utterance are in [docs/quality](docs/quality/README.md). An outside audit measured 12.7% on one complete job's SRT. That figure includes the cue splitting at section boundaries and was scored without spelling out "Mr.".

**Reliability so far:** 5 of 7 published recovery runs (9–10 Dec 2026) finished every segment. The two that didn't (both early on 9 Dec, on a Windows PC) expired with 0/5 and 4/5 paid, and their unspent budget was refunded. Finished runs took 2 min 47 s, 2 min 57 s, 3 min 31 s, 4 min 46 s and 13 min 11 s from start to last payment. The spread comes mostly from how long the hosted CPU workers take and from the assignment's expiry window after a stall. Stalled workers were paid nothing in every run.

**Every funded job on the hosted service (9 Dec 2026):** 19 in total. 14 finished every section. 2 were cancelled by their owner, and their finished sections stayed paid. 3 expired: the two early recovery runs above, and one reviewed job that waited for an approval the page couldn't yet give (the approve buttons came in `1a049c5`). Every expired or cancelled job refunded its unspent budget on chain. Five more jobs were quoted but never funded. This count comes from the service's database and is not published per job.

| What | Result | Transactions |
|---|---|---|
| Hosted recovery run `run_ea9d006d6402` | 5/5 segments, worker A stalled on segment 2 and was replaced; 0.074529 tUSD8 paid, 0.075471 refunded; `judge-verify` passes | [replacement paid](https://explorer-test.qday.info/tx/0xf0c954765bddb8cb41b9537552af54cf43a7b20b24a569e0859b1bb62e8732ea) · [close](https://explorer-test.qday.info/tx/0x405f51ec9a9e04ab8575bd97696a0168dd673a49d113c50c909066dfdc13e01b) |
| Browser wallet E2E with owner actions | Funded, 2 segments paid, agent revoked on chain, job paused, then cancelled; 0.087380 tUSD8 refunded | [funding](https://explorer-test.qday.info/tx/0x1030e96e1b020be2cdab64572083cc672a24a6cdfdac7ce73c9eeff7b3a88602) · [close](https://explorer-test.qday.info/tx/0xc3ce8022b559dd2c2d635cca63741300a824a39babe054ff6f9470e23cb6ec94) |
| Reviewed job, owner rejects and approves (`make e2e-wallet REVIEW=1`) | Job `bfc8b93b`, deployed commit `29694f5`. The owner rejected section 1 in the job page; repeating the rejection returned the recorded decision, and approving the rejected version was refused (409). Sections 2–5 were approved and paid. The rejected attempt (Worker A) expired unpaid, and the replacement (Worker B) was approved and paid once. Every section settled exactly once; 0.071344 tUSD8 paid, 0.078656 refunded; SRT downloaded with 20 cues. Took 12 min, mostly the rejected attempt's 10-minute expiry | [funding](https://explorer-test.qday.info/tx/0x8274417674c51506c763c165ecaa54b738c68feff001c70030fb45f4a5b3154b) · [replacement paid](https://explorer-test.qday.info/tx/0x79c3d2199e3b3aa59cb21f402c8c112b0817898a080e4abfd6e8daaf21b22f4f) · [close](https://explorer-test.qday.info/tx/0x1ae9d890e654760d4d638aa1a314c52887f8c36162ed3e10380fcdd374bfd5f9) |
| Deleting a recording (`make e2e-wallet UPLOAD=<file> DELETE_CHECK=1`) | Job `21b3108e`: a disposable 51 s upload, transcribed and paid (0.042225 tUSD8; 0.077775 refunded). Before deletion, the signed link to the recording, signed links to SRT/VTT/TXT/JSON, both downloads and the waveform all returned 200. After **Delete recording and subtitles** on the job page, every one returned 404. The subtitle text was gone, the record showed DELETED with the file name replaced, all 9 on-chain receipts were still listed, and a second delete was a no-op | [funding](https://explorer-test.qday.info/tx/0xd09d5afe16dcdbed19cf8e64588193722a2f8e6d82bfb4c67b1a3cdaf601fe7a) · [close](https://explorer-test.qday.info/tx/0xf6335edb66bf2643db12e51aa736998bc3aeb08da493506450d33b4861228ab2) |
| Restarting the service during a funded job (`railway restart` on the hosted core: API, agent, indexer, verifier) | Earlier drills found four recovery bugs, fixed in `ceb2ccc` and `931fb1b`: a settle left in SUBMITTED was not retried; an assignment saved without its chain write was left stuck; a re-asked quote reused an id already taken; signed quotes never expired. After the fixes: **job `9324d663`**: core restarted with Worker A's section in flight (the API returned 502 while it came back). That attempt expired unpaid, Worker B was paid for it, and the job finished with no help; 0.074529 paid, 0.045471 refunded. **Job `56b401f5`**: core restarted during the final payments. The old process settled the last section while draining, and the new process closed the job 8 s after starting; 0.046048 paid, 0.013952 refunded. `judge-verify` passes on both. A third drill restarted both workers as soon as a section was claimed (job `0c59ec7d`), but the hosted CPU worker finished the 15 s section in 3.4 s and the restart took effect about 15 s later, so it did not land mid-section. A worker that stops mid-section is covered by the stalled-worker runs above: its attempt expires unpaid and another worker is paid | [funding](https://explorer-test.qday.info/tx/0x6d5129275ce92e15efd90df38592a1d5c8915346883c68433da066c86625ebfd) · [close](https://explorer-test.qday.info/tx/0x70343ec52d47806a1c68bb6eb49549002f86f4d3e5e8495615d6b56c2a6bbde1) · [funding](https://explorer-test.qday.info/tx/0xb7695abcb6dc6d59803163cedb15015dd114d20291c68d6d45f8f6068a5984ab) · [close](https://explorer-test.qday.info/tx/0x4a7e26ff21fc28738bb24d9460aa49e48be06a9f8f2467effa83caee965fe4c0) |
| x402 preview purchase | 402 → paid 0.01 tUSD8 → preview; wrong recipient refused; replay free; reuse on another order refused | [settlement](https://explorer-test.qday.info/tx/0xf0fca964271b263ab433806b22155574cd7c129b289aa154515ef3ad90d6b8bc) |
| x402 through the MCP server | `cuewright_buy_preview` paid once; second call returned the same preview without paying | [settlement](https://explorer-test.qday.info/tx/0x13b11350fb31222e25f91fadc426b2ac11098300c41562e6fa9d24d7e566df53) |
| Smart account session key, current factory (`0x82B4…7110`) | Job `c13df941` on the hosted service at `fc7648d`, account `0x93be…d601`: out-of-scope UserOp refused (`AA23`); one session UserOp funded the job; 5/5 sections, 0.066668 paid, 0.053332 refunded to the account; after revocation the same key was refused (`AA24`) | [account](https://explorer-test.qday.info/tx/0x1c40c9e9a1dec6945ee429e181598f1329be56c821b85bbdd3f62c94c9b0b715) · [grant](https://explorer-test.qday.info/tx/0xc6d411e8963fbc4514a9a1c0845bd4054f42722eeff375e1a8ddef3288f119a0) · [handleOps](https://explorer-test.qday.info/tx/0x514c631985f9e04b5a07dde9769892d0b1bbdd87aeae3080d285ce4ae0e8e7e8) · [revoke](https://explorer-test.qday.info/tx/0xd23c8dc8bb7631d706d27ab0803bdb0d52f1f93d9041fb5c452133a7bc231044) |
| Smart account session key (first factory, retired) | Out-of-scope UserOp refused (`AA23`); one session UserOp funded a job through EntryPoint v0.7; job ran 5/5, 0.068148 paid, 0.051852 refunded to the account; after revocation the same key was refused (`AA24`) | [account](https://explorer-test.qday.info/tx/0x3bda036726e43163ab26f717a245e3f8ccd0357a4874dcb48fbb660b9981d9ae) · [grant](https://explorer-test.qday.info/tx/0x6fd69879b3c6c1fff9bfd079109f99ef31054a3967c0b74e372d0c54f62e5bc6) · [handleOps](https://explorer-test.qday.info/tx/0x781510e78f9b02c3a919acd4943c4e7ae6196fd0f258e3b3c696294be857e94b) · [close](https://explorer-test.qday.info/tx/0xa842e479231a46d278ab13be655b58d43633b972a1c73f4b73f678da49e51e22) · [revoke](https://explorer-test.qday.info/tx/0x5bf460f363e2db63a9b461eb60e7abe314350aa0254c98a5641ea00056296b89) |
| ERC-8004 | Workers registered as agents #0 and #1, the agent as #2; feedback written after each closed job | [agent #0](https://explorer-test.qday.info/tx/0x4974e061c0d8dfb9f00d465cc24339eff2a6202581b664102ab97f75c4422c32) |

---

## Known constraints

- **Testnet only.** Aevum Testnet and test tUSD8. Prices are test amounts set by the two workers Cuewright operates; there are no third-party workers yet.
- **Self-hosted infrastructure.** QDay has published no bundler, paymaster, x402 facilitator or ERC-8004 registry for Aevum, so Cuewright runs its own (labelled as such). The bundler is a key that submits `handleOps` after a local simulation, not a public ERC-7769 RPC; there's no paymaster, so gas comes from the account's EntryPoint deposit.
- **Self-deployed registries are upgradeable by our deployer key.** Nothing in payment trusts them: payouts are bound in ProviderRegistry, which has no admin.
- **x402 `exact` with EIP-3009 doesn't bind a payment to a URL.** The server binds the first valid payload to one order durably and refuses it anywhere else. The facilitator only settles to allowlisted recipients, so it can't be used as a free gas relay.
- **Smart accounts from the first factory (`0x2C81…9D68`) are not safe to use.** In those accounts a leaked session key could sign token transfers, spend the native balance on gas, and keep working after an owner change. The current factory (`0x82B4…7110`) fixes all three. Existing accounts can't be upgraded: move any funds out and create a new one. Regular-wallet jobs were never affected.
- **ScopedAccount is minimal and unaudited.** One owner, session keys scoped to two contracts and five selectors, no upgradeability, no social recovery. Session spending is counted at validation, so a UserOp that validates but then reverts still uses limit (it fails safe).
- **Verification is an agreement check.** A second, smaller model transcribes each segment and the two are compared. In [our test](docs/quality/README.md#how-the-verifier-decides) it refused all empty, unrelated and padded transcripts and let only 3 of 73 with 30% wrong words through, but it accepted 60 of 73 with one "not" slipped in. Use "I approve each section" when the wording matters.
- **Verification is a separate model, not a separate party.** The verifier is a separate verifier model operated by Cuewright with its own key. It is not an outside auditor.
- **Open requirements for smart accounts.** A paymaster owned by the account holder (today gas comes from the account's EntryPoint deposit) and a pinned public bundler (today Cuewright's self-hosted bundler key submits `handleOps`). Smart-account funding is a developer integration (`make aa-session`, `ownerAccount` in `POST /v1/jobs`); the browser flow funds from a regular wallet.
- **Rate limits need a shared secret to see visitors behind the site.** With `SITE_PROXY_SECRET` set on both the API and the web host, the API counts each visitor separately and ignores forged addresses. Without it, the API falls back to `TRUST_PROXY`.
- **Single-instance core.** Rate limits and the facilitator's nonce queue live in one process.
- **No WebSocket on Aevum's public RPC**, so the indexer polls.

---

## Business model and roadmap

**Who it's for.** Teams that caption a steady flow of recordings (podcasts, lectures, support calls) and want to route work to many independent transcription workers without trusting any one of them with a budget. Workers are anyone with a CPU or GPU and a model; they're paid per accepted segment with no invoicing.

**How it would make money, after the testnet.** A small orchestration fee on accepted work only, shown in the mandate before the owner signs (today it's zero; there's no fee switch in the contract). Paid previews over x402 are a separate, per-call product. Distribution: the SDK and MCP server put Cuewright inside agents and media tools; worker onboarding is one registration transaction.

**What 100 hours of audio a month could look like (an estimate, not a result).** Uses today's test price of 0.045 per audio minute as if it were dollars, and assumes a 10% fee, one-minute sections and $0.05 per CPU-hour.

| | Per month | Basis |
|---|---:|---|
| Customer pays | $270 | 6,000 minutes at the test price |
| Workers receive | $243 | 90%; transcribing takes them about 43 hours on 2 CPUs (measured 2.3× real time), roughly $4 |
| Cuewright's fee | $27 | Assumed 10% |
| Verifier compute | −$4 | At most the same again as the workers |
| Left for network fees | **$23** | Each section costs about 440,000 gas (measured), so gas must stay under about $0.009 per million |

Network fees decide whether this works. Today's sections are about 16 seconds, which costs about four times as much gas per minute, so longer sections or batched payments come before any mainnet launch. No customers have been interviewed yet.

**Toward mainnet**

1. External audit of JobSettlement, ProviderRegistry and ScopedAccount; formal checks on the balance invariant.
2. A production stablecoin with EIP-3009, and QDay's own bundler, paymaster and x402 facilitator if and when they're published (the facilitator is already swappable with `X402_FACILITATOR_URL`).
3. Open worker onboarding with stake, and ERC-8004 reputation feeding worker selection, with feedback from more than one client.
4. A paymaster so smart-account owners never hold gas; passkey owners for ScopedAccount.
5. Human review marketplace for the segments automatic verification can't settle.
6. Data handling for real customer media: configurable retention, regional storage, processing agreements.

---

## Repository map

```
apps/api            Fastify API: auth (SIWE), jobs, uploads, agent keys, x402 preview + facilitator, ERC-8004 files
apps/orchestrator   The agent: quotes, assignments, recovery, settlement, owner actions, reputation feedback; relayer
apps/indexer        Chain log indexer and job projection
apps/web            Next.js app: jobs, approve, job view, demo, evidence, preview, providers, keys, docs
apps/mcp            MCP stdio server
packages/aevum      Chain config, ABIs, EIP-712 types, Merkle trees
packages/sdk        Typed API client and x402 payer
packages/db         Migrations and queries
packages/settlement Role keys and transaction intents
contracts           JobSettlement, ProviderRegistry, ScopedAccount (+ factory), vendored ERC-8004; Foundry tests
workers             Python: media segmentation, provider worker, verifier, preview transcriber
scripts             judge-verify, doctor, E2E, x402, ERC-4337 and MCP drivers, ops tools
deploy              Container image and start script for the hosted backend
```

License: MIT ([LICENSE](LICENSE)); third-party notices in [NOTICE](NOTICE). Demo audio: LibriSpeech (CC BY 4.0).
