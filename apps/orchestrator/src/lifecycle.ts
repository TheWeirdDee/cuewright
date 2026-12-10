import type { Hex } from "viem";
import { jobSettlementAbi } from "@cuewright/aevum";
import { formatTusd8 } from "@cuewright/shared";
import { assemble } from "./artifacts.ts";
import { emit, enqueue, type Orch } from "./ctx.ts";

export type Outcome = "COMPLETE" | "EXPIRED" | "CANCELLED";

/** JobSettlement.CloseReason → the app's terminal status. */
export const OUTCOME_BY_REASON: Record<string, Outcome> = { "0": "COMPLETE", "1": "CANCELLED", "2": "EXPIRED" };

const CLOSE_REASON: Record<Outcome, string> = { COMPLETE: "completed", EXPIRED: "deadline", CANCELLED: "cancelled" };
const TERMINAL = ["COMPLETE", "EXPIRED", "CANCELLED"];
/** Assignment states that hold a worker's capacity; none of them can be paid once the job is closed. */
const LIVE_ASSIGNMENT = ["PROPOSED", "CHAIN_PENDING", "ACTIVE", "CLAIMED", "DELIVERED", "RELEASE_PENDING"];

/**
 * Bring a job that is closed on Aevum to its final state, whoever closed it (our relayer, the owner's cancel, or anyone
 * calling the permissionless expiry). Idempotent: only the first caller finalises; later calls return false.
 * Order matters: subtitles are assembled and leftover work released before the status flips, and worker feedback is
 * queued last, so the outcome document it commits to never changes afterwards.
 */
export async function finalizeJob(o: Orch, jobId: string, outcome: Outcome, closeTx: string | null): Promise<boolean> {
  const [job] = await o.sql<{ id: string; chain_job_id: string; status: string; demo_session_id: string | null }[]>`
    select id, chain_job_id, status, demo_session_id from jobs where id = ${jobId}`;
  if (!job || TERMINAL.includes(job.status)) return false;
  const cj = (await o.chain.readContract({ address: o.settlement, abi: jobSettlementAbi, functionName: "getJob", args: [job.chain_job_id as Hex] })) as {
    paid: bigint; refunded: bigint; settledCount: number; segmentCount: number; state: number;
  };
  if (cj.state !== 3) return false; // not closed on chain (yet): nothing to finalise

  let artifacts: { cues: number; problems: number } | null = null;
  try {
    artifacts = await assemble(o, job.id, outcome !== "COMPLETE");
  } catch (e) {
    // Subtitles can be rebuilt later; a missing file must never keep the job open.
    o.log("assemble failed while closing", { jobId, err: e instanceof Error ? e.message : String(e) });
  }

  const upd = await o.sql`update jobs set status = ${outcome}, close_reason = ${CLOSE_REASON[outcome]}, version = version + 1
    where id = ${job.id} and status not in ('COMPLETE', 'EXPIRED', 'CANCELLED') returning id`;
  if (!upd.length) return false;

  // Release everything still holding a worker or a budget estimate. The chain already made it unpayable.
  await o.sql`update assignments set state = 'EXPIRED', failure_code = coalesce(failure_code, 'JOB_CLOSED'), updated_at = now()
    where job_id = ${job.id} and state = any(${LIVE_ASSIGNMENT})`;
  await o.sql`update quote_requests q set state = 'EXPIRED' where q.job_id = ${job.id} and q.state in ('OPEN', 'SIGNED')
    and not exists (select 1 from assignments a where a.quote_request_id = q.id)`;

  const paid = formatTusd8(cj.paid);
  const back = formatTusd8(cj.refunded);
  const missing = cj.segmentCount - cj.settledCount;
  const data = { paidAtomic: cj.paid.toString(), refundAtomic: cj.refunded.toString() };
  if (artifacts && outcome === "COMPLETE") await emit(o, job.id, "artifacts.ready", `Subtitles assembled: ${artifacts.cues} cues.`, { data: artifacts });
  if (outcome === "COMPLETE") {
    await emit(o, job.id, "job.completed", `Your subtitles are ready. ${paid} paid, ${back} returned.`, { txHash: closeTx, actor: "relayer", data });
  } else if (outcome === "EXPIRED") {
    await emit(o, job.id, "job.expired", `This job is incomplete. ${missing} ${missing === 1 ? "section is" : "sections are"} unresolved. ${paid} paid, ${back} returned.`, { txHash: closeTx, actor: "relayer", data });
  } else {
    await emit(o, job.id, "job.cancelled", `You cancelled this job on Aevum. ${paid} stays paid for accepted sections; ${back} was returned to you.`, { txHash: closeTx, actor: "owner", data });
  }
  if (outcome !== "CANCELLED") {
    await o.sql`update evidence_runs set finished_at = coalesce(finished_at, now()), published = true,
        totals = ${o.sql.json({ paidAtomic: cj.paid.toString(), refundAtomic: cj.refunded.toString(), settled: cj.settledCount, segments: cj.segmentCount, closeTx } as never)}
      where job_id = ${job.id}`;
  }
  if (job.demo_session_id) await enqueue(o, "demo.return", `demo.return:${job.demo_session_id}`, { demoSessionId: job.demo_session_id }, 5);
  await enqueue(o, "job.feedback", `job.feedback:${job.id}`, { jobId: job.id }, 2);
  return true;
}
