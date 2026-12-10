#!/usr/bin/env -S npx tsx
/**
 * Cuewright MCP server (stdio).
 *
 * Env:
 *   CUEWRIGHT_URL        base URL, default https://cuewright-six.vercel.app
 *   CUEWRIGHT_API_KEY    optional agent key (cw_...) from /app/keys; jobs:read for job tools, jobs:draft to draft
 *   CUEWRIGHT_PREVIEW_PAYER_KEYSTORE + CUEWRIGHT_PREVIEW_PAYER_PASSWORD_FILE, or CUEWRIGHT_PREVIEW_PAYER_PRIVATE_KEY
 *                        optional test wallet for the x402 paid preview tool; omit and the tool isn't offered
 *   CUEWRIGHT_PREVIEW_BUDGET_ATOMIC  total tUSD8 (atomic, 6 decimals) this server may spend on previews per process, default 50000
 *
 * What the tools can't do, by construction: fund or approve a job, sign a mandate, raise a cap, choose a payment
 * recipient, or move tokens anywhere except an x402 preview payment within the budget above. Drafting returns an
 * approveUrl the owner opens to review and sign with their own wallet.
 */
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { privateKeyToAccount } from "viem/accounts";
import type { LocalAccount } from "viem";
import { AEVUM_TESTNET, CuewrightClient, CuewrightError, TUSD8 } from "@cuewright/sdk";

const baseUrl = process.env.CUEWRIGHT_URL ?? "https://cuewright-six.vercel.app";
const client = new CuewrightClient({ baseUrl, apiKey: process.env.CUEWRIGHT_API_KEY });
let previewBudget = BigInt(process.env.CUEWRIGHT_PREVIEW_BUDGET_ATOMIC ?? "50000");

async function previewPayer(): Promise<LocalAccount | null> {
  const raw = process.env.CUEWRIGHT_PREVIEW_PAYER_PRIVATE_KEY;
  if (raw) return privateKeyToAccount((raw.startsWith("0x") ? raw : `0x${raw}`) as `0x${string}`);
  const ks = process.env.CUEWRIGHT_PREVIEW_PAYER_KEYSTORE;
  const pw = process.env.CUEWRIGHT_PREVIEW_PAYER_PASSWORD_FILE;
  if (!ks || !pw) return null;
  const { decryptKeystore } = await import("@cuewright/settlement/keys");
  return privateKeyToAccount(decryptKeystore(readFileSync(ks, "utf8"), readFileSync(pw, "utf8").trim()));
}

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });
async function run(fn: () => Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (e) {
    const msg = e instanceof CuewrightError ? `${e.code} (${e.status}): ${e.message}${e.retryable ? " [retryable]" : ""}` : (e as Error).message;
    return { content: [{ type: "text" as const, text: msg }], isError: true };
  }
}

const server = new McpServer({ name: "cuewright", version: "0.1.0" });
const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

server.registerTool("cuewright_network", { description: "Chain, contract addresses and deployment of this Cuewright instance (Aevum Testnet).", annotations: readOnly }, () => run(() => client.network()));
server.registerTool("cuewright_providers", { description: "Registered transcription workers: price per minute, model, ERC-8004 identity and on-chain reputation, accepted/expired counts.", annotations: readOnly }, () => run(() => client.providers()));
server.registerTool("cuewright_samples", { description: "Licensed sample recordings that can be captioned or previewed.", annotations: readOnly }, () => run(() => client.samples()));
server.registerTool("cuewright_latest_evidence", { description: "The latest public evidence run: every segment, attempt, payment and its Aevum transaction.", annotations: readOnly }, () => run(async () => {
  const latest = (await client.latestEvidence()) as { runId: string };
  return client.evidence(latest.runId);
}));
server.registerTool("cuewright_evidence", { description: "One public evidence run by id.", inputSchema: { runId: z.string().min(1) }, annotations: readOnly }, ({ runId }) => run(() => client.evidence(runId)));

server.registerTool("cuewright_list_jobs", { description: "Jobs in the agent key's workspace (needs jobs:read).", inputSchema: { status: z.string().optional(), limit: z.number().int().min(1).max(100).optional() }, annotations: readOnly }, (a) => run(() => client.listJobs(a)));
server.registerTool("cuewright_get_job", { description: "A job's status, segments, spend against its cap and the authority the owner signed (needs jobs:read).", inputSchema: { jobId: z.string().uuid() }, annotations: readOnly }, ({ jobId }) => run(() => client.getJob(jobId)));
server.registerTool("cuewright_job_events", { description: "A job's event log with transaction hashes (needs jobs:read).", inputSchema: { jobId: z.string().uuid() }, annotations: readOnly }, ({ jobId }) => run(() => client.jobEvents(jobId)));
server.registerTool("cuewright_receipts", { description: "Per-segment payment receipts for a job, each tied to an Aevum transaction (needs jobs:read).", inputSchema: { jobId: z.string().uuid() }, annotations: readOnly }, ({ jobId }) => run(() => client.receipts(jobId)));

server.registerTool(
  "cuewright_draft_job",
  {
    description:
      "Draft a caption job for a licensed sample (needs jobs:draft). Moves no money: returns approveUrl, which the workspace owner opens to review the cap and approved workers and sign with their own wallet. Tell the owner to open it.",
    inputSchema: {
      sampleId: z.string().min(1),
      capTusd8: z.string().regex(/^\d+(\.\d{1,6})?$/).describe("Spending cap in tUSD8, e.g. \"0.12\""),
      providerSlugs: z.array(z.string()).min(1).max(8).optional().describe("Workers to approve; default all active"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  ({ sampleId, capTusd8, providerSlugs }) =>
    run(async () => {
      const providers = (await client.providers()).filter((p) => p.active && !p.paused && (!providerSlugs || providerSlugs.includes(p.slug)));
      if (!providers.length) throw new Error("No matching active workers.");
      const [whole, frac = ""] = capTusd8.split(".");
      const capAtomic = (BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0"))).toString();
      const { mediaId } = await client.importSample(sampleId);
      const draft = await client.draftJob({ mediaId, capAtomic, providerIds: providers.map((p) => p.id) });
      return { ...draft, approvedWorkers: providers.map((p) => p.slug), note: "Not funded. The owner must open approveUrl and sign." };
    }),
);

server.registerTool(
  "cuewright_preview_quote",
  {
    description: "Prepare a paid caption preview (at most 15 s) of a sample and return its x402 terms (price, recipient, network, asset). Pays nothing.",
    inputSchema: { sampleId: z.string().min(1), startMs: z.number().int().min(0).default(0), durationMs: z.number().int().min(1000).max(15000).default(15000) },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  (a) => run(() => client.createPreviewOrder(a)),
);

const payer = await previewPayer();
if (payer) {
  server.registerTool(
    "cuewright_buy_preview",
    {
      description: `Pay for a prepared preview over x402 (exact, tUSD8 on Aevum Testnet) from this server's test wallet ${payer.address} and return the captions. Refuses anything but tUSD8 on eip155:44005 and stops at the remaining budget. Repeating for a paid order returns the same preview without paying again.`,
      inputSchema: { orderId: z.string().uuid() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ orderId }) =>
      run(async () => {
        const order = await client.previewOrder(orderId);
        if (order.state === "PAID" && paidHeaders.has(orderId)) {
          const again = await client.retrievePaidPreview(orderId, paidHeaders.get(orderId)!);
          return { ...again.body.data, charged: false };
        }
        const price = BigInt(order.price.atomic);
        if (price > previewBudget) throw new Error(`Price ${order.price.display} exceeds the remaining preview budget (${previewBudget} atomic).`);
        const res = await client.buyPreview(orderId, payer, { networks: [AEVUM_TESTNET], assets: [TUSD8], maxAmountAtomic: previewBudget });
        if (res.status !== 200) return { status: res.status, body: res.body, settlement: res.settlement };
        if (res.paymentHeader) paidHeaders.set(orderId, res.paymentHeader);
        if (res.settlement?.success) previewBudget -= price;
        return { ...res.body.data, settlement: res.settlement, remainingBudgetAtomic: previewBudget.toString() };
      }),
  );
}
const paidHeaders = new Map<string, string>();

await server.connect(new StdioServerTransport());
console.error(`cuewright-mcp connected to ${baseUrl}${process.env.CUEWRIGHT_API_KEY ? " with an agent key" : ""}${payer ? `; preview payer ${payer.address}` : ""}`);
