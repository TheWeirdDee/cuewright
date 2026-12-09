import { encodeFunctionData, getAddress, type Hex } from "viem";
import { jobSettlementAbi } from "@cuewright/aevum";
import type { IntentRow } from "@cuewright/settlement";
import { emit, rangeOf, type Orch } from "./ctx.ts";

/** Submit one atomic settle: provider result + designated verifier acceptance → contract pays the provider. */
export async function settleResult(o: Orch, resultId: string): Promise<IntentRow | null> {
  const [r] = await o.sql<{
    result_id: string; assignment_id: string; job_id: string; chain_job_id: string; idx: number; segment_id: string; attempt_nonce: bigint; quote_digest: string;
    result_commitment: string; result_signature: string; result_valid_until: bigint; chain_deadline: bigint; acceptance_id: string; typed_message: Record<string, string>;
    acceptance_signature: string; acceptance_status: string; job_status: string; core_start_sample: bigint; core_end_sample: bigint;
  }[]>`
    select r.id as result_id, a.id as assignment_id, a.job_id, j.chain_job_id, s.idx, s.segment_id, a.attempt_nonce, a.quote_digest, r.result_commitment,
      r.signature as result_signature, r.result_valid_until, a.chain_deadline, c.id as acceptance_id, c.typed_message, c.signature as acceptance_signature,
      c.status as acceptance_status, j.status as job_status, s.core_start_sample, s.core_end_sample
    from results r join assignments a on a.id = r.assignment_id join jobs j on j.id = a.job_id join segments s on s.id = a.segment_id
      join acceptances c on c.result_id = r.id
    where r.id = ${resultId}`;
  // SUBMITTED means a previous run marked it and may have stopped before queuing the transaction (a restart).
  // Queuing is idempotent per attempt (semantic key), so resuming here never pays twice.
  if (!r || !["SIGNED", "SUBMITTED"].includes(r.acceptance_status)) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const m = r.typed_message;
  if (nowSec >= Number(r.chain_deadline) - 2 || nowSec >= Number(m.validUntil) - 2 || nowSec >= Number(r.result_valid_until) - 2) {
    // Too late to settle this attempt: it will expire on chain and be reassigned. Nothing is paid for it.
    await o.sql`update acceptances set status = 'VOID' where id = ${r.acceptance_id}`;
    await o.sql`update assignments set state = 'REJECTED', failure_code = 'ACCEPTED_TOO_LATE', updated_at = now() where id = ${r.assignment_id}`;
    await o.sql`update segments set state = 'REJECTED', updated_at = now() where job_id = ${r.job_id} and idx = ${r.idx}`;
    await emit(o, r.job_id, "segment.settle_missed", `The check for ${rangeOf(r)} finished after the assignment window closed. No payment was made for that attempt; the segment will be reassigned.`, { segmentIdx: r.idx, nonce: r.attempt_nonce });
    return null;
  }
  const result = {
    jobId: r.chain_job_id as Hex,
    segmentIndex: r.idx,
    segmentId: r.segment_id as Hex,
    attemptNonce: r.attempt_nonce,
    quoteDigest: r.quote_digest as Hex,
    resultCommitment: r.result_commitment as Hex,
    resultValidUntil: BigInt(r.result_valid_until),
  };
  const acceptance = {
    jobId: m.jobId as Hex,
    segmentIndex: Number(m.segmentIndex),
    segmentId: m.segmentId as Hex,
    attemptNonce: BigInt(m.attemptNonce!),
    quoteDigest: m.quoteDigest as Hex,
    resultCommitment: m.resultCommitment as Hex,
    policyHash: m.policyHash as Hex,
    amount: BigInt(m.amount!),
    payout: getAddress(m.payout!),
    sessionEpoch: BigInt(m.sessionEpoch!),
    validUntil: BigInt(m.validUntil!),
  };
  const data = encodeFunctionData({
    abi: jobSettlementAbi,
    functionName: "settle",
    args: [r.chain_job_id as Hex, r.idx, result, r.result_signature as Hex, acceptance, r.acceptance_signature as Hex],
  });
  await o.sql`update acceptances set status = 'SUBMITTED' where id = ${r.acceptance_id}`;
  await o.sql`update segments set state = 'SETTLEMENT_PENDING', updated_at = now() where job_id = ${r.job_id} and idx = ${r.idx}`;
  return o.agent.submit({ semanticKey: `settle:${r.chain_job_id}:${r.idx}:${r.attempt_nonce}`, kind: "settle", jobId: r.job_id, to: o.settlement, data });
}

/** Owner review outcome. Approve → the verifier may now sign for the original delivered result. Reject → reassign after expiry. */
export async function applyReview(o: Orch, resultId: string, decision: "APPROVE" | "REJECT") {
  const [r] = await o.sql<{ assignment_id: string; job_id: string; idx: number; core_start_sample: bigint; core_end_sample: bigint }[]>`
    select a.id as assignment_id, a.job_id, s.idx, s.core_start_sample, s.core_end_sample
    from results r join assignments a on a.id = r.assignment_id join segments s on s.id = a.segment_id where r.id = ${resultId}`;
  if (!r) return;
  if (decision === "APPROVE") {
    await o.sql`update segments set state = 'VALIDATING', updated_at = now() where job_id = ${r.job_id} and idx = ${r.idx} and state = 'REVIEW_REQUIRED'`;
    await emit(o, r.job_id, "review.approved", `You approved ${rangeOf(r)}. Sending it for payment.`, { segmentIdx: r.idx, actor: "owner" });
  } else {
    // Only the reviewed version is rejected; if it already moved on (expired, replaced), nothing else changes.
    const done = await o.sql`update results set state = 'REJECTED' where id = ${resultId} and state = 'REVIEW' returning id`;
    if (!done.length) return;
    await o.sql`update assignments set state = 'REJECTED', failure_code = 'OWNER_REJECTED', updated_at = now()
      where id = ${r.assignment_id} and state in ('ACTIVE', 'CLAIMED', 'DELIVERED')`;
    await o.sql`update segments set state = 'REJECTED', updated_at = now() where job_id = ${r.job_id} and idx = ${r.idx} and state = 'REVIEW_REQUIRED'`;
    await emit(o, r.job_id, "review.rejected", `${rangeOf(r)} will go to another provider once the current assignment expires. Nothing was paid for the rejected version.`, { segmentIdx: r.idx, actor: "owner" });
  }
  const open = await o.sql`select 1 from segments where job_id = ${r.job_id} and state = 'REVIEW_REQUIRED'`;
  if (!open.length) await o.sql`update jobs set status = 'ACTIVE' where id = ${r.job_id} and status = 'REVIEW_REQUIRED'`;
}

/** Relay a provider-signed release: frees the reservation now instead of waiting for expiry. Nothing is paid. */
export async function relayRelease(o: Orch, p: { assignmentId: string; signature: Hex; validUntil: string }): Promise<IntentRow | null> {
  const [a] = await o.sql<{ id: string; job_id: string; chain_job_id: string; idx: number; attempt_nonce: bigint; quote_digest: string; state: string }[]>`
    select a.id, a.job_id, j.chain_job_id, s.idx, a.attempt_nonce, a.quote_digest, a.state
    from assignments a join jobs j on j.id = a.job_id join segments s on s.id = a.segment_id where a.id = ${p.assignmentId}`;
  if (!a || a.state !== "RELEASE_PENDING") return null;
  const release = { jobId: a.chain_job_id as Hex, segmentIndex: a.idx, attemptNonce: a.attempt_nonce, quoteDigest: a.quote_digest as Hex, validUntil: BigInt(p.validUntil) };
  const data = encodeFunctionData({ abi: jobSettlementAbi, functionName: "release", args: [a.chain_job_id as Hex, a.idx, release, p.signature] });
  const intent = await o.relayer.submit({ semanticKey: `release:${a.chain_job_id}:${a.idx}:${a.attempt_nonce}`, kind: "release", jobId: a.job_id, to: o.settlement, data });
  if (intent.status === "REVERTED") {
    // Release no longer applicable (already expired or settled): fall back to normal recovery.
    await o.sql`update assignments set state = 'REJECTED', failure_code = 'RELEASE_REVERTED', updated_at = now() where id = ${a.id} and state = 'RELEASE_PENDING'`;
  }
  return intent;
}
