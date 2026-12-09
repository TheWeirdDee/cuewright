import type { FastifyInstance } from "fastify";
import { getAddress, keccak256, toHex, type Address } from "viem";
import {
  IDENTITY_REGISTRY_ADDRESS,
  IDENTITY_REGISTRY_REF,
  REPUTATION_REGISTRY_ADDRESS,
  explorerAddress,
  explorerTx,
  identityRegistryAbi,
  reputationRegistryAbi,
} from "@cuewright/aevum";
import { AppError, canonicalJson } from "@cuewright/shared";
import { workerOutcome } from "@cuewright/db";
import type { Ctx } from "../context.ts";

/** Tags Cuewright's agent writes to the reputation registry (see orchestrator/src/reputation.ts). */
export const FEEDBACK_TAG1 = "subtitle-segments";
export const FEEDBACK_TAG2 = "accepted-percent";

export interface OnChainIdentity {
  agentId: string;
  registry: string;
  owner: Address;
  agentWallet: Address;
  tokenURI: string;
  reputation: { count: number; averageAcceptedPercent: number | null; client: Address };
  urls: { registry: string; tx: string | null };
}

const cache = new Map<string, { at: number; value: OnChainIdentity | null }>();

/** Reads an ERC-8004 identity and the feedback Cuewright's agent has given it, straight from Aevum. */
export async function readIdentity(ctx: Ctx, agentId: bigint, tx: string | null): Promise<OnChainIdentity | null> {
  const key = agentId.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  let value: OnChainIdentity | null = null;
  try {
    const client = getAddress(ctx.cfg.AGENT_ADDRESS);
    const [owner, agentWallet, tokenURI, summary] = await Promise.all([
      ctx.chain.readContract({ address: IDENTITY_REGISTRY_ADDRESS, abi: identityRegistryAbi, functionName: "ownerOf", args: [agentId] }),
      ctx.chain.readContract({ address: IDENTITY_REGISTRY_ADDRESS, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [agentId] }),
      ctx.chain.readContract({ address: IDENTITY_REGISTRY_ADDRESS, abi: identityRegistryAbi, functionName: "tokenURI", args: [agentId] }),
      ctx.chain
        .readContract({ address: REPUTATION_REGISTRY_ADDRESS, abi: reputationRegistryAbi, functionName: "getSummary", args: [agentId, [client], FEEDBACK_TAG1, FEEDBACK_TAG2] })
        .catch(() => [0n, 0n, 0] as const),
    ]);
    const [count, sum, decimals] = summary as readonly [bigint, bigint, number];
    value = {
      agentId: key,
      registry: IDENTITY_REGISTRY_REF,
      owner: getAddress(owner as Address),
      agentWallet: getAddress(agentWallet as Address),
      tokenURI: tokenURI as string,
      reputation: { count: Number(count), averageAcceptedPercent: count > 0n ? Number(sum) / 10 ** Number(decimals) : null, client },
      urls: { registry: explorerAddress(IDENTITY_REGISTRY_ADDRESS, ctx.cfg.AEVUM_EXPLORER_URL), tx: tx ? explorerTx(tx, ctx.cfg.AEVUM_EXPLORER_URL) : null },
    };
  } catch {
    value = null;
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * ERC-8004 registration files (the documents each identity's tokenURI points to) and the outcome records
 * Cuewright's agent cites as feedbackURI. Everything is generated from live records; nothing is static.
 */
export function registerIdentityRoutes(app: FastifyInstance, ctx: Ctx) {
  const site = () => ctx.cfg.APP_URL.replace(/\/$/, "");

  app.get("/v1/identity/providers/:slug/registration.json", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const [p] = await ctx.sql<Record<string, string>[]>`
      select slug, display_name, operator_note, payout_wallet, owner_wallet, price_atomic_per_min, min_atomic, languages, model_id, model_revision, identity_id::text
      from providers where slug = ${slug} and identity_id is not null`;
    if (!p) throw new AppError("NOT_FOUND", "No registered identity for that worker.");
    reply.header("cache-control", "public, max-age=60");
    return {
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: p.display_name,
      description: `${p.display_name} transcribes short audio segments for Cuewright and is paid per accepted segment in tUSD8 on Aevum Testnet. ${p.operator_note} Model: ${p.model_id}@${p.model_revision}. Price: ${p.price_atomic_per_min} atomic tUSD8 per minute, minimum ${p.min_atomic}.`,
      image: `${site()}/icon.svg`,
      services: [
        { name: "web", endpoint: `${site()}/providers` },
        { name: "cuewright-provider-api", endpoint: `${site()}/v1/provider`, version: "1" },
      ],
      x402Support: false,
      active: true,
      registrations: [{ agentId: Number(p.identity_id), agentRegistry: IDENTITY_REGISTRY_REF }],
      supportedTrust: ["reputation"],
      cuewright: {
        payoutWallet: getAddress(p.payout_wallet!),
        providerRegistry: ctx.cfg.PROVIDER_REGISTRY_ADDRESS ? getAddress(ctx.cfg.PROVIDER_REGISTRY_ADDRESS) : null,
        note: "Payouts are bound in Cuewright's ProviderRegistry, not by this identity.",
      },
    };
  });

  app.get("/v1/identity/agent/registration.json", async (_req, reply) => {
    reply.header("cache-control", "public, max-age=60");
    return {
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: "Cuewright procurement agent",
      description:
        "Buys subtitles for its owners one segment at a time. It takes signed quotes from registered workers, assigns each segment on Aevum Testnet within the owner's signed mandate (spending cap, per-segment maximum, approved workers, expiry), pays only for results the designated verifier accepts, reassigns stalled segments without paying twice, and records each worker's outcome in the ERC-8004 reputation registry.",
      image: `${site()}/icon.svg`,
      services: [
        { name: "web", endpoint: site() },
        { name: "cuewright-api", endpoint: `${site()}/v1`, version: "1" },
        { name: "MCP", endpoint: "stdio: pnpm --filter @cuewright/mcp start", version: "2025-06-18" },
      ],
      x402Support: true,
      active: true,
      registrations: ctx.cfg.CUEWRIGHT_AGENT_ERC8004_ID !== undefined ? [{ agentId: ctx.cfg.CUEWRIGHT_AGENT_ERC8004_ID, agentRegistry: IDENTITY_REGISTRY_REF }] : [],
      supportedTrust: ["reputation"],
      cuewright: { agentWallet: getAddress(ctx.cfg.AGENT_ADDRESS), settlement: getAddress(ctx.cfg.SETTLEMENT_ADDRESS) },
    };
  });

  /** feedbackURI target: the per-worker outcome of one job, as recorded on chain. Its keccak256 is the feedbackHash. */
  app.get("/v1/identity/feedback/:chainJobId/:slug", async (req, reply) => {
    const { chainJobId, slug } = req.params as { chainJobId: string; slug: string };
    const doc = await workerOutcome(ctx.sql, chainJobId, slug);
    if (!doc) throw new AppError("NOT_FOUND", "No feedback recorded for that job and worker.");
    reply.header("cache-control", "public, max-age=300").header("x-content-keccak256", keccak256(toHex(canonicalJson(doc))));
    return doc;
  });
}
