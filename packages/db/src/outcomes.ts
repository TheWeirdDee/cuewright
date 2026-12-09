import type { Sql } from "./index.ts";

/**
 * One worker's outcome on one closed job, as Cuewright's agent cites it in ERC-8004 feedback. The API serves
 * this document at the feedbackURI and the orchestrator commits keccak256(canonicalJson(doc)) as feedbackHash,
 * so both must build it from this single function.
 */
export async function workerOutcome(sql: Sql, chainJobId: string, slug: string) {
  const rows = await sql<{ idx: number; attempt_nonce: string; state: string; amount_atomic: string; settle_tx: string | null; status: string; close_tx: string | null }[]>`
    select s.idx, a.attempt_nonce::text, a.state, a.amount_atomic::text,
      (select tx_hash from tx_intents t where t.semantic_key = 'settle:' || j.chain_job_id || ':' || s.idx || ':' || a.attempt_nonce and t.status = 'CONFIRMED') as settle_tx,
      j.status, (select close_tx from chain_jobs c where c.chain_job_id = j.chain_job_id) as close_tx
    from assignments a join segments s on s.id = a.segment_id join providers p on p.id = a.provider_id join jobs j on j.id = a.job_id
    where j.chain_job_id = ${chainJobId} and p.slug = ${slug} order by s.idx, a.attempt_nonce`;
  if (!rows.length || !["COMPLETE", "EXPIRED", "CANCELLED"].includes(rows[0]!.status)) return null;
  const accepted = rows.filter((r) => r.state === "ACCEPTED");
  return {
    chainJobId,
    worker: slug,
    jobStatus: rows[0]!.status,
    closeTx: rows[0]!.close_tx,
    attempts: rows.length,
    accepted: accepted.length,
    expired: rows.filter((r) => r.state === "EXPIRED").length,
    acceptedPercent: Math.round((accepted.length / rows.length) * 100),
    paidAtomic: accepted.reduce((s, r) => s + BigInt(r.amount_atomic), 0n).toString(),
    segments: rows.map((r) => ({ index: r.idx, attempt: Number(r.attempt_nonce), outcome: r.state.toLowerCase(), settleTx: r.settle_tx })),
  };
}
