import { formatTusd8 } from "@cuewright/shared";
import { assemble } from "./artifacts.ts";
import { emit, type Orch } from "./ctx.ts";
import { recordWorkerFeedback } from "./reputation.ts";

const CANCELLED = "1"; // JobSettlement.CloseReason.Cancelled

/**
 * Follow actions the owner takes directly on Aevum. The contract already enforces them: after `revoke` the
 * agent can no longer assign or settle, and `cancel` closes the job and refunds the owner. This only brings
 * the app in line with the chain (read from the indexer's projection) so nothing keeps retrying.
 * Returns true when the job is finished and needs no further scheduling.
 */
export async function followOwnerActions(o: Orch, job: { id: string; chain_job_id: string; status: string }): Promise<boolean> {
  const [cj] = await o.sql<{ state: string; paid: string; refunded: string; close_tx: string | null; close_reason: string | null }[]>`
    select state, paid::text, refunded::text, close_tx, close_reason from chain_jobs where chain_job_id = ${job.chain_job_id}`;
  if (!cj) return false;

  if (cj.state === "CLOSED" && cj.close_reason === CANCELLED) {
    const upd = await o.sql`update jobs set status = 'CANCELLED', close_reason = 'cancelled', version = version + 1
      where id = ${job.id} and status not in ('COMPLETE', 'EXPIRED', 'CANCELLED') returning id`;
    if (upd.length) {
      await o.sql`update assignments set state = 'EXPIRED', updated_at = now() where job_id = ${job.id} and state in ('ASSIGNED', 'CLAIMED', 'DELIVERED')`;
      await assemble(o, job.id, true);
      await emit(o, job.id, "job.cancelled", `You cancelled this job on Aevum. ${formatTusd8(BigInt(cj.paid))} stays paid for accepted segments; ${formatTusd8(BigInt(cj.refunded))} was returned to you.`, {
        txHash: cj.close_tx,
        actor: "owner",
        data: { paidAtomic: cj.paid, refundAtomic: cj.refunded },
      });
      await recordWorkerFeedback(o, job.id, o.cfg.APP_URL).catch((e) => o.log("feedback not recorded", { jobId: job.id, err: e instanceof Error ? e.message : String(e) }));
    }
    return true;
  }

  if (cj.state === "REVOKED" && job.status !== "PAUSED") {
    const upd = await o.sql`update jobs set status = 'PAUSED', pause_reason = 'agent_revoked', version = version + 1
      where id = ${job.id} and status in ('ACTIVE', 'REVIEW_REQUIRED') returning id`;
    if (upd.length) {
      const [ev] = await o.sql<{ tx_hash: string }[]>`select tx_hash from chain_events where canonical and event_name = 'AgentRevoked' and args->>'jobId' = ${job.chain_job_id} limit 1`;
      await emit(o, job.id, "agent.revoked", "You revoked Cuewright's agent on Aevum. It can no longer assign or pay for work on this job. Cancel the job to get the unused budget back now, or it returns automatically at the deadline.", {
        txHash: ev?.tx_hash ?? null,
        actor: "owner",
      });
    }
  }
  return false;
}
