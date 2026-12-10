import { encodeFunctionData, type Hex, type TransactionReceipt } from "viem";
import { jobSettlementAbi } from "@cuewright/aevum";
import type { IntentRow } from "@cuewright/settlement";
import { formatTusd8 } from "@cuewright/shared";
import { assemble } from "./artifacts.ts";
import { emit, Later, rangeOf, type Orch } from "./ctx.ts";
import { paidMessage } from "./dispatch.ts";
import { fundedMessage, onFundFailed } from "./funding.ts";
import { finalizeJob, OUTCOME_BY_REASON } from "./lifecycle.ts";

interface SegCtx {
  job_id: string;
  idx: number;
  core_start_sample: bigint;
  core_end_sample: bigint;
  assignment_id: string;
  amount_atomic: string;
  provider_name: string;
  provider_id: string;
  demo_session_id: string | null;
}

async function segCtx(o: Orch, cj: string, idx: number, nonce: string): Promise<SegCtx | undefined> {
  const [r] = await o.sql<SegCtx[]>`
    select j.id as job_id, s.idx, s.core_start_sample, s.core_end_sample, a.id as assignment_id, a.amount_atomic, p.display_name as provider_name,
      p.id as provider_id, j.demo_session_id
    from jobs j join segments s on s.job_id = j.id join assignments a on a.segment_id = s.id and a.attempt_nonce = ${nonce}
      join providers p on p.id = a.provider_id
    where j.chain_job_id = ${cj} and s.idx = ${idx}`;
  return r;
}

/**
 * Apply the off-chain consequences of a final transaction outcome. Called once per intent when it is confirmed at the
 * configured depth or reverts (and for preflight reverts, directly after submit). Every branch is idempotent.
 */
export async function applyEffect(o: Orch, row: IntentRow, receipt: TransactionReceipt | null): Promise<void> {
  const parts = row.semantic_key.split(":");
  const kind = parts[0]!;
  const ok = row.status === "CONFIRMED";
  const tx = receipt?.transactionHash ?? row.tx_hash ?? null;

  switch (kind) {
    case "fund": {
      const [job] = await o.sql<{ id: string; cap_atomic: string; status: string }[]>`select id, cap_atomic, status from jobs where chain_job_id = ${parts[1]!}`;
      if (!job) return;
      if (ok) {
        const upd = await o.sql`update jobs set status = 'ACTIVE', version = version + 1 where id = ${job.id} and status = 'FUNDING_PENDING' returning id`;
        if (upd.length) await emit(o, job.id, "job.funded", fundedMessage(BigInt(job.cap_atomic)), { txHash: tx, actor: "relayer" });
      } else {
        await onFundFailed(o, job.id, parts[1]!, row.revert_reason);
      }
      return;
    }
    case "assign": {
      const [cj, idx, nonce] = [parts[1]!, Number(parts[2]), parts[3]!];
      const c = await segCtx(o, cj, idx, nonce);
      if (!c) return;
      if (ok) {
        const upd = await o.sql`update assignments set state = 'ACTIVE', updated_at = now() where id = ${c.assignment_id} and state = 'CHAIN_PENDING' returning id`;
        await o.sql`update segments set state = 'ASSIGNED', active_nonce = ${nonce}, updated_at = now() where job_id = ${c.job_id} and idx = ${idx} and state in ('ASSIGN_PENDING', 'RETRY_WAIT', 'UNASSIGNED')`;
        if (upd.length) {
          const prior = await o.sql<{ name: string }[]>`
            select p.display_name as name from assignments a join providers p on p.id = a.provider_id join segments s on s.id = a.segment_id
            where s.job_id = ${c.job_id} and s.idx = ${idx} and a.attempt_nonce < ${nonce} and a.state in ('EXPIRED', 'REJECTED', 'RELEASED') order by a.attempt_nonce desc limit 1`;
          const msg = prior[0]
            ? `${c.provider_name} took over ${rangeOf(c)}. Finished segments stay paid.`
            : `${c.provider_name} accepted ${rangeOf(c)} for up to ${formatTusd8(c.amount_atomic)}.`;
          await emit(o, c.job_id, prior[0] ? "assignment.replaced" : "assignment.assigned", msg, { segmentIdx: idx, nonce, txHash: tx, data: { amountAtomic: c.amount_atomic } });
        }
      } else {
        // Aevum never reserved this attempt, so it leaves no trace but the audit row: the assignment is removed, this
        // worker's quote is set aside for a minute, and the same attempt number is asked again.
        const [a] = await o.sql<{ quote_request_id: string }[]>`
          delete from assignments where id = ${c.assignment_id} and state = 'CHAIN_PENDING' returning quote_request_id`;
        if (a) await o.sql`update quote_requests set state = 'DECLINED', created_at = now() where id = ${a.quote_request_id}`;
        await o.sql`update segments set state = 'RETRY_WAIT', updated_at = now() where job_id = ${c.job_id} and idx = ${idx} and state = 'ASSIGN_PENDING'`;
        await o.agent.archiveReverted(row.semantic_key);
        if (a && (await jobOpen(o, c.job_id))) {
          await emit(o, c.job_id, "assignment.refused", `Aevum refused the assignment of ${rangeOf(c)} to ${c.provider_name} (${row.revert_reason ?? "reverted"}). Nothing was reserved or paid; asking again.`, { segmentIdx: idx, nonce });
        }
        o.log("assign reverted", { key: row.semantic_key, reason: row.revert_reason });
      }
      return;
    }
    case "settle": {
      const [cj, idx, nonce] = [parts[1]!, Number(parts[2]), parts[3]!];
      const c = await segCtx(o, cj, idx, nonce);
      if (!c) return;
      if (ok) {
        const upd = await o.sql`update assignments set state = 'ACCEPTED', updated_at = now() where id = ${c.assignment_id} and state <> 'ACCEPTED' returning id`;
        await o.sql`update segments set state = 'SETTLED', updated_at = now() where job_id = ${c.job_id} and idx = ${idx}`;
        await o.sql`update acceptances set status = 'SETTLED' where result_id = (select id from results where assignment_id = ${c.assignment_id})`;
        if (upd.length) {
          await emit(o, c.job_id, "segment.settled", paidMessage(BigInt(c.amount_atomic), c.provider_name, rangeOf(c)), {
            segmentIdx: idx,
            nonce,
            txHash: tx,
            data: { amountAtomic: c.amount_atomic, providerId: c.provider_id },
          });
          // Evidence: the first payment to a replacement after an expired attempt is the run's hero transaction.
          const replaced = await o.sql`select 1 from assignments a join segments s on s.id = a.segment_id
            where s.job_id = ${c.job_id} and s.idx = ${idx} and a.attempt_nonce < ${nonce} and a.state = 'EXPIRED'`;
          if (replaced.length) await o.sql`update evidence_runs set replacement_paid_at = coalesce(replacement_paid_at, now()), hero_tx = coalesce(hero_tx, ${tx}) where job_id = ${c.job_id}`;
        }
      } else {
        await o.sql`update acceptances set status = 'VOID' where result_id = (select id from results where assignment_id = ${c.assignment_id})`;
        await o.sql`update assignments set state = 'REJECTED', failure_code = ${`SETTLE_REVERTED:${row.revert_reason ?? ""}`.slice(0, 120)}, updated_at = now() where id = ${c.assignment_id}`;
        await o.sql`update segments set state = 'REJECTED', updated_at = now() where job_id = ${c.job_id} and idx = ${idx} and state <> 'SETTLED'`;
        if (await jobOpen(o, c.job_id)) await emit(o, c.job_id, "segment.settle_failed", `Payment for ${rangeOf(c)} didn't go through (${row.revert_reason ?? "reverted"}). Nothing was paid; the segment will be reassigned.`, { segmentIdx: idx, nonce, txHash: tx });
      }
      return;
    }
    case "expire": {
      const [cj, idx, nonce] = [parts[1]!, Number(parts[2]), parts[3]!];
      const c = await segCtx(o, cj, idx, nonce);
      if (!c || !ok) return;
      const upd = await o.sql`update assignments set state = 'EXPIRED', updated_at = now() where id = ${c.assignment_id} and state <> 'EXPIRED' returning id`;
      await o.sql`update segments set state = 'RETRY_WAIT', updated_at = now() where job_id = ${c.job_id} and idx = ${idx} and state not in ('SETTLED', 'UNRESOLVED')`;
      if (upd.length) {
        await emit(o, c.job_id, "assignment.expired", `${c.provider_name} did not finish ${rangeOf(c)}. The assignment expired on Aevum and its reserved budget is free again.`, {
          segmentIdx: idx,
          nonce,
          txHash: tx,
        });
      }
      return;
    }
    case "release": {
      const [cj, idx, nonce] = [parts[1]!, Number(parts[2]), parts[3]!];
      const c = await segCtx(o, cj, idx, nonce);
      if (!c) return;
      if (!ok) {
        // Aevum refused the hand-back (too late, or already expired): wait for the deadline like any other rejected attempt.
        await o.sql`update assignments set state = 'REJECTED', failure_code = 'RELEASE_REVERTED', updated_at = now() where id = ${c.assignment_id} and state = 'RELEASE_PENDING'`;
        return;
      }
      const upd = await o.sql`update assignments set state = 'RELEASED', updated_at = now() where id = ${c.assignment_id} and state <> 'RELEASED' returning id`;
      await o.sql`update segments set state = 'RETRY_WAIT', updated_at = now() where job_id = ${c.job_id} and idx = ${idx} and state <> 'SETTLED'`;
      if (upd.length) await emit(o, c.job_id, "assignment.released", `${c.provider_name} handed back ${rangeOf(c)}. Nothing was paid for it.`, { segmentIdx: idx, nonce, txHash: tx });
      return;
    }
    case "close":
    case "expirejob": {
      const [job] = await o.sql<{ id: string }[]>`select id from jobs where chain_job_id = ${parts[1]!}`;
      if (!job) return;
      if (ok) await finalizeJob(o, job.id, kind === "close" ? "COMPLETE" : "EXPIRED", tx);
      else await o.relayer.archiveReverted(row.semantic_key); // the outbox item retries it, or finds the job closed
      return;
    }
    case "demo.fund": {
      const sessionId = parts[1]!;
      if (ok) await o.sql`update demo_sessions set status = 'READY', funding_tx = ${tx} where id = ${sessionId} and status = 'FUNDING'`;
      else await o.sql`update demo_sessions set status = 'FAILED' where id = ${sessionId}`;
      return;
    }
    case "demo.return": {
      if (ok) await o.sql`update demo_sessions set status = 'CLOSED', return_tx = ${tx} where id = ${parts[1]!}`;
      else await o.relayer.archiveReverted(row.semantic_key); // the demo sweep tries again
      return;
    }
  }
}

const jobOpen = async (o: Orch, jobId: string) =>
  (await o.sql`select 1 from jobs where id = ${jobId} and status not in ('COMPLETE', 'EXPIRED', 'CANCELLED')`).length > 0;

const chainState = async (o: Orch, chainJobId: string) =>
  ((await o.chain.readContract({ address: o.settlement, abi: jobSettlementAbi, functionName: "getJob", args: [chainJobId as Hex] })) as { state: number }).state;

/**
 * A close or expiry that didn't go through. If the job is closed on chain anyway (someone else closed it, or our own
 * transaction landed), finish it from chain state; otherwise set the failed attempt aside and try again shortly.
 */
async function retryClose(o: Orch, job: { id: string; chain_job_id: string }, key: string, outcome: "COMPLETE" | "EXPIRED", reason: string | null): Promise<never> {
  if ((await chainState(o, job.chain_job_id)) === 3) {
    const [cj] = await o.sql<{ close_tx: string | null; close_reason: string | null }[]>`select close_tx, close_reason from chain_jobs where chain_job_id = ${job.chain_job_id}`;
    await finalizeJob(o, job.id, (cj?.close_reason && OUTCOME_BY_REASON[cj.close_reason]) || outcome, cj?.close_tx ?? null);
    throw new Later(1, "closed on chain");
  }
  await o.relayer.archiveReverted(key);
  o.log("close did not go through; retrying", { jobId: job.id, key, reason });
  throw new Later(20, `close reverted: ${reason ?? "unknown"}`);
}

/** All segments settled: assemble subtitles, then close on chain (refunds the unused budget to the owner in the same transaction). */
export async function completeJob(o: Orch, jobId: string) {
  const [job] = await o.sql<{ id: string; chain_job_id: string; status: string }[]>`select id, chain_job_id, status from jobs where id = ${jobId}`;
  if (!job || !["ACTIVE", "REVIEW_REQUIRED", "PAUSED"].includes(job.status)) return;
  const artifacts = await assemble(o, job.id, false);
  if (artifacts) await emit(o, job.id, "artifacts.ready", `Subtitles assembled: ${artifacts.cues} cues.`, { data: artifacts });
  const key = `close:${job.chain_job_id}`;
  const data = encodeFunctionData({ abi: jobSettlementAbi, functionName: "closeCompleted", args: [job.chain_job_id as Hex] });
  const intent = await o.relayer.submit({ semanticKey: key, kind: "close", jobId: job.id, to: o.settlement, data });
  if (intent.status === "REVERTED") await retryClose(o, job, key, "COMPLETE", intent.revert_reason);
}

/** Job deadline passed: anyone may close it; the owner gets every unpaid unit back. Keep partial output. */
export async function expireJob(o: Orch, jobId: string) {
  const [job] = await o.sql<{ id: string; chain_job_id: string; status: string }[]>`select id, chain_job_id, status from jobs where id = ${jobId}`;
  if (!job || ["COMPLETE", "EXPIRED", "CANCELLED"].includes(job.status)) return;
  const key = `expirejob:${job.chain_job_id}`;
  const data = encodeFunctionData({ abi: jobSettlementAbi, functionName: "expireJob", args: [job.chain_job_id as Hex] });
  const intent = await o.relayer.submit({ semanticKey: key, kind: "expirejob", jobId: job.id, to: o.settlement, data });
  if (intent.status === "REVERTED") await retryClose(o, job, key, "EXPIRED", intent.revert_reason);
}
