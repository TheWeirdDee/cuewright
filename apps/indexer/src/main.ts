import { createPublicClient, getAddress, http, type PublicClient } from "viem";
import { z } from "zod";
import { AEVUM_CHAIN_ID, AEVUM_RPC_URL, aevumChain } from "@cuewright/aevum";
import { connect, migrate } from "@cuewright/db";
import { runIndexer } from "./indexer.ts";

const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    AEVUM_RPC_URL: z.string().url().default(AEVUM_RPC_URL),
    AEVUM_CHAIN_ID: z.coerce.number().int().refine((v) => v === AEVUM_CHAIN_ID, "Aevum Testnet only (44005)").default(AEVUM_CHAIN_ID),
    SETTLEMENT_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    DEPLOY_BLOCK: z.coerce.bigint(),
    INDEXER_POLL_MS: z.coerce.number().int().min(500).default(3000),
  })
  .parse(process.env);

const sql = connect(env.DATABASE_URL, { app: "cuewright-indexer", max: 3 });
await migrate(sql, () => undefined);
const chain = createPublicClient({ chain: aevumChain(env.AEVUM_RPC_URL), transport: http(env.AEVUM_RPC_URL, { timeout: 20_000, retryCount: 2 }) }) as PublicClient;
const log = (msg: string, data?: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), svc: "indexer", msg, ...data }));
log("started", { settlement: env.SETTLEMENT_ADDRESS, deployBlock: env.DEPLOY_BLOCK.toString() });
await runIndexer({ sql, chain, chainId: env.AEVUM_CHAIN_ID, settlement: getAddress(env.SETTLEMENT_ADDRESS), deployBlock: env.DEPLOY_BLOCK, log }, env.INDEXER_POLL_MS);
