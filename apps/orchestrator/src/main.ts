import { createPublicClient, getAddress, http, type PublicClient } from "viem";
import { aevumChain, jobSettlementAbi } from "@cuewright/aevum";
import { connect, migrate } from "@cuewright/db";
import { ChainWriter, hasRoleKey, loadRoleAccount } from "@cuewright/settlement";
import { loadConfig } from "./config.ts";
import type { Orch } from "./ctx.ts";
import { tick } from "./dispatch.ts";
import { applyEffect } from "./effects.ts";
import { sweepDemoSessions } from "./funding.ts";
import { drainOutbox } from "./outbox.ts";
import { sweepRetention } from "./retention.ts";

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

/** Work started by the loops and not finished yet; shutdown waits for it so a restart doesn't cut a step in half. */
const inFlight = new Set<Promise<unknown>>();

/** Run a loop body on a fixed cadence without overlap; errors are logged, never fatal. */
function every(ms: number, name: string, o: Orch, fn: () => Promise<unknown>) {
  let running = false;
  const t = setInterval(async () => {
    if (running || stopping) return;
    running = true;
    const run = (async () => {
      try {
        await fn();
      } catch (e) {
        o.log(`${name} failed`, { err: e instanceof Error ? e.message : String(e) });
      }
    })();
    inFlight.add(run);
    await run;
    inFlight.delete(run);
    running = false;
  }, ms);
  return t;
}

let stopping = false;

async function main() {
  const o = buildOrch();
  await migrate(o.sql, (m) => o.log(m));
  o.log("started", { relayer: o.relayer.address, agent: o.agent.address, pool: o.pool?.address ?? null, settlement: o.settlement });
  // One orchestrator runs per deployment (README, Known constraints), so any outbox lock still held belongs to a
  // process that is gone. Release it so interrupted work (a payment, an assignment) resumes now instead of after
  // the lock times out, which can be longer than an assignment window.
  const released = await o.sql`update outbox set locked_until = null where done_at is null and locked_until > now() returning id`;
  if (released.length) o.log("released outbox locks from the previous process", { count: released.length });
  const onFinal = (row: Parameters<typeof applyEffect>[1], receipt: Parameters<typeof applyEffect>[2]) => applyEffect(o, row, receipt);
  const timers = [
    every(500, "outbox", o, () => drainOutbox(o)),
    every(1000, "media", o, () => drainOutbox(o, 1, "media")),
    every(60_000, "demo sweep", o, () => sweepDemoSessions(o)),
    every(10 * 60_000, "retention", o, () => sweepRetention(o)),
    every(o.cfg.TICK_MS, "tick", o, async () => {
      await tick(o);
      await o.sql`insert into service_heartbeats (name) values ('orchestrator') on conflict (name) do update set seen_at = now()`;
    }),
    every(o.cfg.RECONCILE_MS, "reconcile", o, async () => {
      await o.agent.reconcile(onFinal);
      await o.relayer.reconcile(onFinal);
    }),
  ];
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    timers.forEach(clearInterval);
    // Let the current step finish (at most 20 s) so a restart doesn't stop between two writes.
    await Promise.race([Promise.allSettled([...inFlight]), new Promise((r) => setTimeout(r, 20_000))]);
    o.log("stopped", { unfinished: inFlight.size });
    await o.sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const isMain = process.argv[1]?.replace(/\\/g, "/").endsWith("orchestrator/src/main.ts");
if (isMain) await main();
