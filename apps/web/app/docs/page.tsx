import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "API · Cuewright" };

const blocks: { id: string; title: string; body: string; code: string }[] = [
  {
    id: "wallet",
    title: "Set up a wallet",
    body: "Any EIP-1193 browser wallet (MetaMask, Rabby). The job page adds Aevum Testnet for you when you connect; these are the values if you add it by hand. You need a little tQDAY for gas and enough tUSD8 for the budget you set (a sample job uses under 0.1). Both are test tokens with no value; Cuewright does not hand them out, so use the testnet's own channels.",
    code: `Network name   Aevum Testnet
Chain ID       44005
RPC URL        https://rpc-test.qday.info
Currency       tQDAY
Explorer       https://explorer-test.qday.info
tUSD8 token    0x456569838f1d43009A91ebA4263147Afd7233483  (6 decimals)`,
  },
  {
    id: "network",
    title: "Read the network",
    body: "Public, no key. Chain, token, contract addresses (settlement, provider registry, the self-deployed ERC-8004 registries) and the self-hosted x402 facilitator.",
    code: `curl -s $CUEWRIGHT/v1/network
curl -s $CUEWRIGHT/v1/providers        # price, model, ERC-8004 id and on-chain reputation per worker`,
  },
  {
    id: "evidence",
    title: "Read a finished run",
    body: "Every published run carries its snapshot and the on-chain events behind it. Subtitle files are public for licensed samples only.",
    code: `curl -s $CUEWRIGHT/v1/evidence/latest   # the id of the newest finished run
curl -s $CUEWRIGHT/v1/evidence/<runId>
curl -s $CUEWRIGHT/v1/evidence/<runId>/files/srt`,
  },
  {
    id: "agents",
    title: "Give an agent a key",
    body: "Create a key on /app/keys. jobs:read observes jobs, receipts and caption files; jobs:draft imports a sample and drafts a job. No scope can sign, fund, move tokens or raise a cap. Keys expire within 30 days and revoke instantly. Every write takes an Idempotency-Key; a retry with the same key and body returns the first response.",
    code: `curl -s -X POST $CUEWRIGHT/v1/samples/librispeech-1272-128104/import \\
  -H "authorization: Bearer $CUEWRIGHT_KEY"                       # → { mediaId }
curl -s -X POST $CUEWRIGHT/v1/jobs \\
  -H "authorization: Bearer $CUEWRIGHT_KEY" \\
  -H "idempotency-key: $(openssl rand -hex 16)" \\
  -H "content-type: application/json" \\
  -d '{"mediaId":"<mediaId>","capAtomic":"120000","providerIds":["<providerId>"]}'
# → { jobId, chainJobId, estimateAtomic, segments, approveUrl }   the owner opens approveUrl to sign`,
  },
  {
    id: "fund",
    title: "Fund it",
    body: "Two ways, both by the owner. From a wallet: sign the job mandate and a tUSD8 ReceiveWithAuthorization (EIP-712); the relayer submits one transaction and pays gas. From a ScopedAccount (ERC-4337 v0.7): draft with ownerAccount, let a session key send one UserOp that approves the cap to JobSettlement and calls fundWithAllowance, then report the transaction; the server only trusts chain state.",
    code: `POST /v1/jobs/<id>/funding-intent      → { mandate, tokenAuthorization, display }
POST /v1/jobs/<id>/fund                 ← { ownerSignature, tokenSignature }

POST /v1/jobs                           ← { ..., "ownerAccount": "0x<ScopedAccount>" }
POST /v1/jobs/<id>/confirm-funding      ← { "txHash": "0x<handleOps tx>" }`,
  },
  {
    id: "follow",
    title: "Follow it",
    body: "Poll the job or read its server-sent events. Amounts are strings of atomic units: 1 tUSD8 = 1000000. The owner can revoke the agent or cancel and refund from the job page at any time, with their own transaction.",
    code: `GET /v1/jobs/<id>
GET /v1/jobs/<id>/stream
GET /v1/jobs/<id>/receipts
GET /v1/jobs/<id>/artifacts/srt/download`,
  },
  {
    id: "x402",
    title: "Buy a caption preview over x402",
    body: "No account needed. Cuewright transcribes up to 15 seconds before asking a price, then answers 402 with an x402 v2 PAYMENT-REQUIRED (scheme exact, tUSD8, eip155:44005). Send PAYMENT-SIGNATURE (an EIP-3009 TransferWithAuthorization) and it settles through Cuewright's self-hosted x402 facilitator. Repeating the same PAYMENT-SIGNATURE returns the same preview and never charges twice; it can't pay for a different order. Try it in the browser on /preview.",
    code: `curl -s -X POST $CUEWRIGHT/v1/preview/orders -H "content-type: application/json" \\
  -d '{"sampleId":"librispeech-1272-128104","startMs":0,"durationMs":15000}'
curl -si $CUEWRIGHT/v1/preview/orders/<orderId>/resource          # 402 + PAYMENT-REQUIRED
curl -s  $CUEWRIGHT/v1/preview/orders/<orderId>/resource -H "payment-signature: <base64 PaymentPayload>"
curl -s  $CUEWRIGHT/v1/x402/facilitator/supported                  # /verify and /settle take x402 v2 bodies`,
  },
  {
    id: "sdk",
    title: "SDK",
    body: "@cuewright/sdk (packages/sdk) wraps these calls with retries on 429/503 and pays x402 within a policy you set: allowed networks, assets and a per-request ceiling.",
    code: `import { CuewrightClient } from "@cuewright/sdk";
const cw = new CuewrightClient({ baseUrl: process.env.CUEWRIGHT!, apiKey: process.env.CUEWRIGHT_KEY });
const { mediaId } = await cw.importSample("librispeech-1272-128104");
const draft = await cw.draftJob({ mediaId, capAtomic: "120000", providerIds: (await cw.providers()).map((p) => p.id) });
console.log("ask the owner to approve:", draft.approveUrl);
const order = await cw.createPreviewOrder({ sampleId: "librispeech-1272-128104" });
const paid = await cw.buyPreview(order.id, testWallet);       // one tUSD8 authorization, at most 0.05 by default`,
  },
  {
    id: "mcp",
    title: "MCP server",
    body: "apps/mcp is a stdio MCP server built on the SDK. Tools: network, providers, samples, evidence, list/get jobs, events, receipts, draft_job, preview_quote, and buy_preview when you give it a test wallet and a budget. It holds no owner key, so it can't fund jobs.",
    code: `{
  "mcpServers": {
    "cuewright": {
      "command": "npx", "args": ["tsx", "<repo>/apps/mcp/src/main.ts"],
      "env": { "CUEWRIGHT_URL": "$CUEWRIGHT", "CUEWRIGHT_API_KEY": "cw_..." }
    }
  }
}`,
  },
];

export default function Docs() {
  return (
    <div className="mx-auto max-w-[880px] px-5 pt-16 pb-24 grid gap-10">
      <div>
        <h1 className="text-h1">API</h1>
        <p className="text-ink-2 mt-3">
          JSON over HTTPS. <span className="mono">$CUEWRIGHT</span> is this site&apos;s address; the API is served under <span className="mono">/v1</span>. Errors return{" "}
          <span className="mono">{"{ error: { code, message, retryable } }"}</span> with an <span className="mono">x-request-id</span> header.
        </p>
        <nav className="flex flex-wrap gap-x-4 gap-y-1 mt-4 text-small">
          {blocks.map((b) => <a key={b.id} className="link" href={`#${b.id}`}>{b.title}</a>)}
          <a className="link" href="#verify">Check a run yourself</a>
        </nav>
      </div>
      {blocks.map((b) => (
        <section key={b.id} id={b.id} className="grid gap-3 scroll-mt-24">
          <h2 className="text-h2">{b.title}</h2>
          <p className="text-small text-ink-2">{b.body}</p>
          <pre className="well mono p-4 overflow-x-auto">{b.code}</pre>
        </section>
      ))}
      <section id="verify" className="grid gap-3 scroll-mt-24">
        <h2 className="text-h2">Check a run yourself</h2>
        <p className="text-small text-ink-2">
          From a clone of the repository, with no key. It asks this site only for the run&apos;s on-chain job id, then recomputes every payment, refund and
          the balance equation <span className="mono">funded = paid + refunded + reserved</span> from Aevum, and flags anything on the evidence page the chain
          doesn&apos;t support. To skip the site entirely, pass <span className="mono">JOB_ID</span>, <span className="mono">SETTLEMENT_ADDRESS</span> and{" "}
          <span className="mono">FROM_BLOCK</span> instead.
        </p>
        <pre className="well mono p-4 overflow-x-auto">make judge-verify RUN_ID=&lt;runId&gt; CUEWRIGHT_URL=&lt;site address&gt;</pre>
      </section>
      <p className="text-small text-ink-2">
        Want to sell transcription? <Link className="link" href="/provider">Run a provider</Link>.
      </p>
    </div>
  );
}
