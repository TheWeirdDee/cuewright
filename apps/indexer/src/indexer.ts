import { decodeEventLog, getAddress, type Address, type Hex, type Log, type PublicClient } from "viem";
import { jobSettlementAbi, MAX_LOG_RANGE } from "@cuewright/aevum";
import type { Sql } from "@cuewright/db";

const CHECKPOINT = "indexer";
const JOB_STATES = ["NONE", "OPEN", "REVOKED", "CLOSED"] as const;
/** Blocks re-verified on every pass to detect reorganisations. */
const REORG_WINDOW = 12n;

export interface IndexerOpts {
  sql: Sql;
  chain: PublicClient;
  chainId: number;
  settlement: Address;
  deployBlock: bigint;
  log: (msg: string, data?: Record<string, unknown>) => void;
}

const plain = (v: unknown): unknown => {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) return v.toLowerCase();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
};

/** One pass: check recent blocks are still canonical, then index forward by at most MAX_LOG_RANGE blocks. */
export async function indexOnce(o: IndexerOpts): Promise<{ from: bigint; to: bigint; events: number } | null> {
  const head = await o.chain.getBlockNumber();
  const [cp] = await o.sql<{ block_number: bigint; block_hash: string }[]>`select block_number, block_hash from checkpoints where name = ${CHECKPOINT}`;
  let next = cp ? cp.block_number + 1n : o.deployBlock;

  if (cp) {
    const block = await o.chain.getBlock({ blockNumber: cp.block_number }).catch(() => null);
    if (block && block.hash !== cp.block_hash) {
      // Reorg: drop observations in the window and re-index it.
      const rewindTo = cp.block_number > REORG_WINDOW ? cp.block_number - REORG_WINDOW : o.deployBlock;
      await o.sql`update chain_events set canonical = false where chain_id = ${o.chainId} and block_number >= ${rewindTo.toString()} and canonical`;
      const rb = await o.chain.getBlock({ blockNumber: rewindTo - 1n });
      await o.sql`update checkpoints set block_number = ${(rewindTo - 1n).toString()}, block_hash = ${rb.hash!}, updated_at = now() where name = ${CHECKPOINT}`;
      o.log("reorg detected; rewound", { from: cp.block_number.toString(), to: rewindTo.toString() });
      return null;
    }
  }
  if (next > head) return null;
  const to = next + MAX_LOG_RANGE - 1n < head ? next + MAX_LOG_RANGE - 1n : head;
  const logs = await o.chain.getLogs({ address: o.settlement, fromBlock: next, toBlock: to });
  const touched = new Set<string>();
  for (const l of logs as Log[]) {
    let decoded: { eventName: string; args: unknown };
    try {
      decoded = decodeEventLog({ abi: jobSettlementAbi, data: l.data, topics: l.topics }) as { eventName: string; args: unknown };
    } catch {
      continue;
    }
    const args = plain(decoded.args) as Record<string, unknown>;
    await o.sql`insert into chain_events (chain_id, contract, block_number, block_hash, tx_hash, log_index, event_name, args)
      values (${o.chainId}, ${o.settlement.toLowerCase()}, ${l.blockNumber!.toString()}, ${l.blockHash!}, ${l.transactionHash!}, ${l.logIndex!},
        ${decoded.eventName}, ${o.sql.json(args as never)})
      on conflict (chain_id, tx_hash, log_index, block_hash) do update set canonical = true`;
    if (typeof args.jobId === "string") touched.add(args.jobId);
  }
  for (const jobId of touched) await refreshJob(o, jobId as Hex, to);
  const toBlock = await o.chain.getBlock({ blockNumber: to });
  await o.sql`insert into checkpoints (name, block_number, block_hash) values (${CHECKPOINT}, ${to.toString()}, ${toBlock.hash!})
    on conflict (name) do update set block_number = excluded.block_number, block_hash = excluded.block_hash, updated_at = now()`;
  return { from: next, to, events: logs.length };
}

/** chain_jobs is a projection of contract reads, never of optimistic state. */
async function refreshJob(o: IndexerOpts, jobId: Hex, block: bigint) {
  const j = (await o.chain.readContract({ address: o.settlement, abi: jobSettlementAbi, functionName: "getJob", args: [jobId] })) as {
    owner: Address; funded: bigint; paid: bigint; reserved: bigint; refunded: bigint; epoch: bigint; state: number;
  };
  const [fund] = await o.sql<{ tx_hash: string }[]>`select tx_hash from chain_events where canonical and event_name = 'JobFunded' and args->>'jobId' = ${jobId} limit 1`;
  const [close] = await o.sql<{ tx_hash: string; args: { reason: string } }[]>`select tx_hash, args from chain_events where canonical and event_name = 'JobClosed' and args->>'jobId' = ${jobId} limit 1`;
  await o.sql`insert into chain_jobs (chain_job_id, owner, funded, paid, reserved, refunded, state, epoch, funding_tx, close_tx, close_reason, updated_block)
    values (${jobId}, ${getAddress(j.owner).toLowerCase()}, ${j.funded.toString()}, ${j.paid.toString()}, ${j.reserved.toString()}, ${j.refunded.toString()},
      ${JOB_STATES[j.state] ?? String(j.state)}, ${j.epoch.toString()}, ${fund?.tx_hash ?? null}, ${close?.tx_hash ?? null}, ${close ? String(close.args.reason) : null}, ${block.toString()})
    on conflict (chain_job_id) do update set funded = excluded.funded, paid = excluded.paid, reserved = excluded.reserved, refunded = excluded.refunded,
      state = excluded.state, epoch = excluded.epoch, funding_tx = coalesce(excluded.funding_tx, chain_jobs.funding_tx),
      close_tx = coalesce(excluded.close_tx, chain_jobs.close_tx), close_reason = coalesce(excluded.close_reason, chain_jobs.close_reason),
      updated_block = excluded.updated_block`;
}

/** Index continuously: fast while catching up, then poll at the given interval. */
export async function runIndexer(o: IndexerOpts, pollMs = 3000): Promise<never> {
  for (;;) {
    try {
      const r = await indexOnce(o);
      if (r && r.to - r.from >= MAX_LOG_RANGE - 1n) continue;
    } catch (e) {
      o.log("index pass failed", { err: e instanceof Error ? e.message : String(e) });
    }
    await new Promise((res) => setTimeout(res, pollMs));
  }
}
