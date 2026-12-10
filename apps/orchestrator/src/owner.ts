import { emit, type Orch } from "./ctx.ts";
import { finalizeJob, OUTCOME_BY_REASON } from "./lifecycle.ts";

/**
 * Follow what happens to a job directly on Aevum. The contract already enforces it: after `revoke` the agent can no
 * longer assign or settle, and once the job is closed (the owner's cancel, anyone's expiry after the deadline, or our
 * own close) nothing more can be paid. This only brings the app in line with the chain, read from the indexer's
 * projection, so nothing keeps retrying. Returns true when the job needs no further scheduling.
 */
export async function followOwnerActions(o: Orch, job: { id: string; chain_job_id: string; status: string }): Promise<boolean> {
  const [cj] = await o.sql<{ state: string; close_tx: string | null; close_reason: string | null }[]>`
    select state, close_tx, close_reason from chain_jobs where chain_job_id = ${job.chain_job_id}`;
  if (!cj) return false;

  if (cj.state === "CLOSED") {
    const outcome = OUTCOME_BY_REASON[cj.close_reason ?? ""] ?? "EXPIRED";
    if (outcome === "COMPLETE") {
      // Closed as complete: wait until every payment's effect is recorded here, so the subtitles include every section.
      const [c] = await o.sql<{ open: number }[]>`select count(*)::int as open from segments where job_id = ${job.id} and state <> 'SETTLED'`;
      if (c && c.open > 0) return false;
    }
    await finalizeJob(o, job.id, outcome, cj.close_tx);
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
