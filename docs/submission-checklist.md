# Submission and demo

## Submitted demo

[Watch the 2:40 demo](https://youtu.be/4pSOkOskzHQ). The recorded recovery run is [run_665ecf39eb53](https://cuewright-six.vercel.app/evidence/run_665ecf39eb53).

## Extended four-minute walkthrough

Use the deployed build and real Aevum test transactions. Keep the completed evidence run open in another tab if testnet services are unavailable. Clearly say when showing an archived run.

| Time | Show | Explain |
|---|---|---|
| 0:00–0:25 | Demo page | “An agent buys subtitles within a signed budget, replaces stalled workers, and pays only for accepted work.” The target user captions recurring podcasts, lectures or support recordings. |
| 0:25–0:55 | Wallet approval or the labelled custodial demo | Show the cap, maximum per section, allowed workers and expiration. Demo funds are test tokens; the demo wallet is held by the server. |
| 0:55–2:15 | Live recovery timeline | Show a worker being paid, the deliberately interrupted attempt expiring unpaid, and the replacement worker taking over. Explain that interruption is controlled, while transcription and payments are real. |
| 2:15–2:55 | Completed run, subtitle download and proof panel | Open the replacement payment in the explorer. Show funded = paid + refunded, then download the subtitle file. |
| 2:55–3:25 | Owner controls on a separate open wallet-owned job | Demonstrate revoke or cancel, await confirmation, and open the transaction. Cancellation refunds only the unspent budget. |
| 3:25–4:00 | Architecture and quality results | Explain the verifier is a separate Whisper model operated by Cuewright, not an external auditor. Small changes in meaning can pass; choose owner review for consequential work. State the proposed fee and the need to validate production costs and customer demand. |

For smart-account evidence, run `make aa-session SITE=<site>` with the documented test-only keystore configuration. Show the refused out-of-scope action, bounded funding, and refusal after revocation. Do not expose keys, keystore passwords or environment files in the recording.

## Release checks

- Run `pnpm -r run typecheck`, `make test` with a scratch `TEST_DATABASE_URL`, and `pnpm --filter @cuewright/web build`.
- Start the production web build and run `make e2e-errors SITE=http://localhost:3105 CHROME=<chrome executable>`. Browser API responses in this suite are simulated failures, not proof of live payments.
- Deploy the code and migration `0004_service_heartbeats.sql` together. Core startup runs database migrations before starting services.
- Configure `SITE_PROXY_SECRET` identically on the website and API, then rebuild the website. It is a server-only secret. Check rate limits through the deployed website and direct API separately.
- Confirm `/v1/demo/status` reports healthy workers, verifier, orchestrator, gas, pool, daily allowance and capacity.
- Complete a fresh live recovery run and run `make judge-verify RUN_ID=<fresh run> CUEWRIGHT_URL=<site>`.
- Attach the public repository URL and the actual recorded video URL to the submission. Check access in a signed-out browser. Confirm verified contract links and the deployment commit agree with the submitted build.

## Evidence still requiring people

Customer demand and third-party worker participation are not established by code or simulated tests. Ask a podcast or lecture producer to caption their own recording, observe where they need help, and request permission to quote their feedback. Record actual completion time, corrections needed and willingness to pay. Report unsuccessful trials too. Do not present the illustrative economics in the README as revenue or validated pricing.
