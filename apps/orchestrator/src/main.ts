import { createPublicClient, getAddress, http, type PublicClient } from "viem";
import { aevumChain, jobSettlementAbi } from "@cuewright/aevum";
import { connect, migrate } from "@cuewright/db";
import { ChainWriter, hasRoleKey, loadRoleAccount } from "@cuewright/settlement";
import { loadConfig } from "./config.ts";
import type { Orch } from "./ctx.ts";
import { tick } from "./dispatch.ts";
import { applyEffect } from "./effects.ts";
import { drainOutbox } from "./outbox.ts";

export function buildOrch(env: NodeJS.ProcessEnv = process.env): Orch {
  const cfg = loadConfig(env);
  const sql = connect(cfg.DATABASE_URL, { app: "cuewright-orchestrator", max: 6 });
  const chain = createPublicClient({ chain: aevumChain(cfg.AEVUM_RPC_URL), transport: http(cfg.AEVUM_RPC_URL, { timeout: 20_000, retryCount: 2 }) }) as PublicClient;
  const opts = { confirmations: cfg.CONFIRMATION_DEPTH, errorAbi: jobSettlementAbi };
  const relayer = new ChainWriter(sql, chain, loadRoleAccount("relayer", env), cfg.AEVUM_CHAIN_ID, opts);
  const agent = new ChainWriter(sql, chain, loadRoleAccount("agent", env), cfg.AEVUM_CHAIN_ID, opts);
  const pool = cfg.DEMO_ENABLED && hasRoleKey("demo-pool", env) ? loadRoleAccount("demo-pool", env) : null;
  const log = (msg: string, data?: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), svc: "orchestrator", msg, ...data }));
  return { cfg, sql, chain, relayer, agent, pool, settlement: getAddress(cfg.SETTLEMENT_ADDRESS), log };
}

/** Run a loop body on a fixed cadence without overlap; errors are logged, never fatal. */
function every(ms: number, name: string, o: Orch, fn: () => Promise<unknown>) {
  let running = false;
  const t = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } catch (e) {
      o.log(`${name} failed`, { err: e instanceof Error ? e.message : String(e) });
    } finally {
      running = false;
    }
  }, ms);
  return t;
}

async function main() {
  const o = buildOrch();
  await migrate(o.sql, (m) => o.log(m));
  o.log("started", { relayer: o.relayer.address, agent: o.agent.address, pool: o.pool?.address ?? null, settlement: o.settlement });
  const onFinal = (row: Parameters<typeof applyEffect>[1], receipt: Parameters<typeof applyEffect>[2]) => applyEffect(o, row, receipt);
  const timers = [
    every(500, "outbox", o, () => drainOutbox(o)),
    every(o.cfg.TICK_MS, "tick", o, () => tick(o)),
    every(o.cfg.RECONCILE_MS, "reconcile", o, async () => {
      await o.agent.reconcile(onFinal);
      await o.relayer.reconcile(onFinal);
    }),
  ];
  const stop = async () => {
    timers.forEach(clearInterval);
    await o.sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const isMain = process.argv[1]?.replace(/\\/g, "/").endsWith("orchestrator/src/main.ts");
if (isMain) await main();
