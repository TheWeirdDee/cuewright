// Re-check a Cuewright run from Aevum chain data. No key, no database, no trust in Cuewright's numbers.
//
//   make judge-verify RUN_ID=<runId>          resolve the run's on-chain job id from the public evidence page,
//                                              then verify everything on-chain and compare with what the page claims
//   make judge-verify JOB_ID=0x<bytes32>       chain only: needs SETTLEMENT_ADDRESS and FROM_BLOCK (or a deployment manifest)
//
// Env (all optional): CUEWRIGHT_URL, AEVUM_RPC_URL, SETTLEMENT_ADDRESS, FROM_BLOCK, TO_BLOCK, DEPLOYMENT_FILE
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, erc20Abi, getAddress, http, parseEventLogs, type Address, type Hex, type Log } from "viem";
import { AEVUM_CHAIN_ID, AEVUM_RPC_URL, MAX_LOG_RANGE, TUSD8_ADDRESS, explorerTx, jobSettlementAbi } from "@cuewright/aevum";
import { formatTusd8 } from "@cuewright/shared/money";

// Empty values count as unset (make exports unset variables as empty strings).
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== "")) as NodeJS.ProcessEnv;
const API = (env.CUEWRIGHT_URL ?? "").replace(/\/$/, "");
const rpcUrl = env.AEVUM_RPC_URL ?? AEVUM_RPC_URL;
const chain = createPublicClient({ transport: http(rpcUrl, { retryCount: 4, retryDelay: 500 }) });

let failures = 0;
const ok = (msg: string) => console.log(`  ✓ ${msg}`);
const bad = (msg: string) => {
  failures++;
  console.log(`  ✗ ${msg}`);
};
const check = (cond: boolean, msg: string, why = "") => (cond ? ok(msg) : bad(why ? `${msg} (${why})` : msg));
const t = (a: bigint) => formatTusd8(a);
class Stop extends Error {}
const die = (msg: string): never => {
  throw new Stop(msg);
};

interface Claimed {
  accounting: { funded: string; paid: string; reserved: string; refunded: string; fundingTx: string | null; closeTx: string | null } | null;
  receipts: { event: string; segmentIndex: number | null; nonce: string | null; amountAtomic: string | null; txHash: string }[];
  settlement: string;
  chainJobId: string;
}

function manifest(): { settlement?: string; deployBlock?: number | string } | null {
  const f = env.DEPLOYMENT_FILE ?? resolve(import.meta.dirname, "../contracts/deployments/aevum-testnet.json");
  if (!existsSync(f)) return null;
  const m = JSON.parse(readFileSync(f, "utf8")) as { contracts?: { JobSettlement?: { address: string; block?: number } } };
  return { settlement: m.contracts?.JobSettlement?.address, deployBlock: m.contracts?.JobSettlement?.block };
}

async function main() {
  const runId = env.RUN_ID?.trim();
  let jobId = env.JOB_ID?.trim() as Hex | undefined;
  let settlement = env.SETTLEMENT_ADDRESS as Address | undefined;
  let claimed: Claimed | null = null;

  if (!runId && !jobId) die("Give RUN_ID=<runId> or JOB_ID=0x<bytes32>.");
  if (runId) {
    if (!API) die("RUN_ID needs CUEWRIGHT_URL (the site address) to look up the run's on-chain job id.");
    const res = await fetch(`${API}/v1/evidence/${encodeURIComponent(runId)}`);
    if (!res.ok) die(`Run ${runId} not found at ${API} (HTTP ${res.status}).`);
    const body = (await res.json()) as { data: { job: Claimed } };
    claimed = body.data.job;
    jobId = claimed.chainJobId as Hex;
    settlement ??= claimed.settlement as Address;
  }
  if (!jobId || !/^0x[0-9a-fA-F]{64}$/.test(jobId)) die("JOB_ID must be a 0x-prefixed bytes32.");
  const m = manifest();
  settlement ??= m?.settlement as Address | undefined;
  if (!settlement) die("Set SETTLEMENT_ADDRESS, or add contracts/deployments/aevum-testnet.json.");
  settlement = getAddress(settlement!);

  console.log(`Cuewright run check`);
  console.log(`  rpc         ${rpcUrl}`);
  console.log(`  settlement  ${settlement}`);
  console.log(`  job         ${jobId}`);
  if (runId) console.log(`  run         ${runId} (claims from ${API}; every number below is recomputed from chain)`);
  console.log("");

  // 1. Chain and contract.
  console.log("Chain");
  const chainId = await chain.getChainId();
  check(chainId === AEVUM_CHAIN_ID, `chain id ${chainId}`, `expected ${AEVUM_CHAIN_ID}`);
  const code = await chain.getCode({ address: settlement });
  check(!!code && code !== "0x", "settlement contract has code");
  if (m?.settlement) check(getAddress(m.settlement) === settlement, "matches the committed deployment manifest");
  const token = (await chain.readContract({ address: settlement, abi: jobSettlementAbi, functionName: "token" }).catch(() => null)) as Address | null;
  check(!!token && getAddress(token) === TUSD8_ADDRESS, `settles in tUSD8 ${TUSD8_ADDRESS}`);

  // 2. Block range: from the funding transaction (or FROM_BLOCK) to the close (or head).
  const head = await chain.getBlockNumber();
  let from = env.FROM_BLOCK ? BigInt(env.FROM_BLOCK) : m?.deployBlock !== undefined ? BigInt(m.deployBlock) : null;
  let to = env.TO_BLOCK ? BigInt(env.TO_BLOCK) : head;
  if (claimed?.accounting?.fundingTx) {
    const r = await chain.getTransactionReceipt({ hash: claimed.accounting.fundingTx as Hex });
    from = r.blockNumber;
  }
  if (claimed?.accounting?.closeTx && !env.TO_BLOCK) {
    const r = await chain.getTransactionReceipt({ hash: claimed.accounting.closeTx as Hex });
    to = r.blockNumber;
  }
  if (from === null) die("Set FROM_BLOCK (the block where the job was funded, or the contract's deploy block).");

  const logs: Log[] = [];
  const ranges: [bigint, bigint][] = [];
  for (let b = from!; b <= to; b += MAX_LOG_RANGE) ranges.push([b, b + MAX_LOG_RANGE - 1n < to ? b + MAX_LOG_RANGE - 1n : to]);
  for (let i = 0; i < ranges.length; i += 6) {
    const batch = await Promise.all(
      ranges.slice(i, i + 6).map(([a, z]) => chain.getLogs({ address: settlement, fromBlock: a, toBlock: z }) as Promise<Log[]>),
    );
    // Every JobSettlement event indexes jobId first.
    for (const l of batch) logs.push(...l.filter((x) => x.topics[1]?.toLowerCase() === jobId!.toLowerCase()));
  }
  const events = parseEventLogs({ abi: jobSettlementAbi, logs }).sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex! - b.logIndex! : a.blockNumber! < b.blockNumber! ? -1 : 1,
  );
  type Ev = (typeof events)[number];
  const of = <N extends Ev["eventName"]>(n: N) => events.filter((e): e is Extract<Ev, { eventName: N }> => e.eventName === n);
  console.log(`  ${events.length} events for this job in blocks ${from}–${to}`);
  console.log("");

  // 3. Money: the contract's books against the events, and against the token transfers that actually moved.
  console.log("Money");
  const acct = (await chain.readContract({ address: settlement, abi: jobSettlementAbi, functionName: "getAccounting", args: [jobId!] })) as readonly bigint[];
  const [funded, paid, reserved, refunded, free] = acct as [bigint, bigint, bigint, bigint, bigint];
  const job = (await chain.readContract({ address: settlement, abi: jobSettlementAbi, functionName: "getJob", args: [jobId!] })) as {
    owner: Address;
    state: number;
    segmentCount: number;
    settledCount: number;
  };
  const fundedEv = of("JobFunded");
  check(fundedEv.length === 1, "funded exactly once", `${fundedEv.length} JobFunded events`);
  const sumFunded = fundedEv.reduce((s, e) => s + e.args.cap, 0n) + of("JobAmended").reduce((s, e) => s + e.args.additional, 0n);
  check(sumFunded === funded, `funded ${t(funded)} = JobFunded + JobAmended`, `events say ${t(sumFunded)}`);
  const settled = of("SegmentSettled");
  const sumPaid = settled.reduce((s, e) => s + e.args.amount, 0n);
  check(sumPaid === paid, `paid ${t(paid)} = sum of ${settled.length} SegmentSettled`, `events say ${t(sumPaid)}`);
  const sumRefunded = of("Refunded").reduce((s, e) => s + e.args.amount, 0n);
  check(sumRefunded === refunded, `refunded ${t(refunded)} = sum of Refunded`, `events say ${t(sumRefunded)}`);
  check(funded === paid + refunded + reserved + free, `funded = paid + refunded + reserved + free  (${t(funded)} = ${t(paid)} + ${t(refunded)} + ${t(reserved)} + ${t(free)})`);
  const closed = of("JobClosed");
  if (closed.length) {
    check(reserved === 0n && free === 0n, "closed with nothing left in escrow");
    check(closed[0]!.args.paid === paid && closed[0]!.args.refund === refunded, "JobClosed totals match the books");
  }

  // Every payment and refund must be a real tUSD8 transfer out of the escrow in the same transaction.
  const receipts = new Map<Hex, Awaited<ReturnType<typeof chain.getTransactionReceipt>>>();
  const receipt = async (h: Hex) => {
    if (!receipts.has(h)) receipts.set(h, await chain.getTransactionReceipt({ hash: h }));
    return receipts.get(h)!;
  };
  const moved = async (h: Hex, toAddr: Address, amount: bigint) => {
    const r = await receipt(h);
    return parseEventLogs({ abi: erc20Abi, logs: r.logs, eventName: "Transfer" }).some(
      (x) => getAddress(x.address) === TUSD8_ADDRESS && getAddress(x.args.from) === settlement && getAddress(x.args.to) === getAddress(toAddr) && x.args.value === amount,
    );
  };
  let transfersOk = true;
  for (const s of settled) if (!(await moved(s.transactionHash, s.args.payout, s.args.amount))) transfersOk = false;
  for (const r of of("Refunded")) if (!(await moved(r.transactionHash, r.args.owner, r.args.amount))) transfersOk = false;
  check(transfersOk, "each payment and refund is a tUSD8 transfer out of escrow in the same transaction");
  if (fundedEv[0]) {
    const r = await receipt(fundedEv[0].transactionHash);
    const into = parseEventLogs({ abi: erc20Abi, logs: r.logs, eventName: "Transfer" }).some(
      (x) => getAddress(x.address) === TUSD8_ADDRESS && getAddress(x.args.to) === settlement && x.args.value === fundedEv[0]!.args.cap && getAddress(x.args.from) === getAddress(job.owner),
    );
    check(into, "funding moved the cap from the owner's wallet into escrow");
  }
  console.log("");

  // 4. Segments: one payment per segment, each matching the assignment it settles.
  console.log("Segments");
  const assigned = of("SegmentAssigned");
  const key = (i: number, n: bigint) => `${i}:${n}`;
  const byAttempt = new Map(assigned.map((a) => [key(a.args.index, a.args.nonce), a]));
  const paidIdx = new Map<number, number>();
  let matchOk = true;
  for (const s of settled) {
    paidIdx.set(s.args.index, (paidIdx.get(s.args.index) ?? 0) + 1);
    const a = byAttempt.get(key(s.args.index, s.args.nonce));
    if (!a || getAddress(a.args.payout) !== getAddress(s.args.payout) || a.args.amount !== s.args.amount || a.args.quoteDigest !== s.args.quoteDigest) matchOk = false;
  }
  check([...paidIdx.values()].every((n) => n === 1), `no segment paid twice (${paidIdx.size} of ${job.segmentCount} segments paid)`);
  check(matchOk, "each payment matches its assignment's payout, amount and signed quote");
  check(job.settledCount === settled.length, `contract counts ${job.settledCount} settled segments`);
  console.log("");

  // 5. Recovery: an expired attempt is never paid; the replacement is.
  const expired = of("AssignmentReleased").filter((e) => e.args.reason === 1);
  if (expired.length) {
    console.log("Recovery");
    for (const e of expired) {
      const stale = settled.find((s) => s.args.index === e.args.index && s.args.nonce === e.args.nonce);
      check(!stale, `segment ${e.args.index} attempt ${e.args.nonce} expired and was never paid`);
      const orig = byAttempt.get(key(e.args.index, e.args.nonce));
      const repl = settled.find((s) => s.args.index === e.args.index && s.args.nonce > e.args.nonce);
      if (repl) {
        check(e.blockNumber! <= repl.blockNumber!, `replacement attempt ${repl.args.nonce} paid ${t(repl.args.amount)} to ${repl.args.payout}`);
        if (orig && getAddress(orig.args.payout) !== getAddress(repl.args.payout)) ok(`paid a different provider than the one that stalled (${orig.args.payout})`);
        console.log(`    ${explorerTx(repl.transactionHash)}`);
      }
    }
    console.log("");
  }

  // 6. What the evidence page claims.
  if (claimed?.accounting) {
    console.log("Evidence page");
    const c = claimed.accounting;
    check(BigInt(c.funded) === funded && BigInt(c.paid) === paid && BigInt(c.refunded) === refunded && BigInt(c.reserved) === reserved, "totals on the page match the chain");
    const onChain = new Set(events.map((e) => e.transactionHash.toLowerCase()));
    const listed = claimed.receipts.filter((r) => r.event !== "Transfer");
    check(listed.every((r) => onChain.has(r.txHash.toLowerCase())), `every receipt on the page (${listed.length}) is an on-chain event for this job`);
    console.log("");
  }

  console.log(failures === 0 ? "All checks passed." : `${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 2;
});
