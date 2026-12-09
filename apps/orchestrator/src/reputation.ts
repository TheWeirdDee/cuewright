import { encodeFunctionData, keccak256, toHex } from "viem";
import { REPUTATION_REGISTRY_ADDRESS, reputationRegistryAbi } from "@cuewright/aevum";
import { canonicalJson } from "@cuewright/shared";
import { workerOutcome } from "@cuewright/db";
import type { Orch } from "./ctx.ts";

export const FEEDBACK_TAG1 = "subtitle-segments";
export const FEEDBACK_TAG2 = "accepted-percent";

/**
 * After a job closes, Cuewright's agent records each worker's outcome in the ERC-8004 reputation registry:
 * value = percent of that worker's attempts on the job that were accepted (0-100), feedbackURI = the public
 * outcome record, feedbackHash = keccak256 of that record's canonical JSON. One feedback per worker per job,
 * keyed so a retry never writes twice. Workers without a registered identity are skipped.
 */
export async function recordWorkerFeedback(o: Orch, jobId: string, publicUrl: string | undefined) {
  if (!publicUrl) return;
  const [job] = await o.sql<{ chain_job_id: string; status: string }[]>`select chain_job_id, status from jobs where id = ${jobId}`;
  if (!job || !["COMPLETE", "EXPIRED", "CANCELLED"].includes(job.status)) return;
  const workers = await o.sql<{ slug: string; identity_id: string; attempts: number; accepted: number; paid: string }[]>`
    select p.slug, p.identity_id::text, count(*)::int as attempts, count(*) filter (where a.state = 'ACCEPTED')::int as accepted,
      coalesce(sum(a.amount_atomic) filter (where a.state = 'ACCEPTED'), 0)::text as paid
    from assignments a join providers p on p.id = a.provider_id
    where a.job_id = ${jobId} and p.identity_id is not null and a.state in ('ACCEPTED', 'EXPIRED', 'REJECTED', 'RELEASED')
    group by p.slug, p.identity_id`;
  for (const w of workers) {
    const doc = await workerOutcome(o.sql, job.chain_job_id, w.slug);
    if (!doc) continue;
    const uri = `${publicUrl.replace(/\/$/, "")}/v1/identity/feedback/${job.chain_job_id}/${w.slug}`;
    const data = encodeFunctionData({
      abi: reputationRegistryAbi,
      functionName: "giveFeedback",
      args: [BigInt(w.identity_id), BigInt(doc.acceptedPercent), 0, FEEDBACK_TAG1, FEEDBACK_TAG2, "", uri, keccak256(toHex(canonicalJson(doc)))],
    });
    await o.agent.submit({ semanticKey: `feedback:${job.chain_job_id}:${w.slug}`, kind: "feedback", jobId, to: REPUTATION_REGISTRY_ADDRESS, data });
  }
}
