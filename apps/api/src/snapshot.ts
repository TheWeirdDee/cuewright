import { getAddress } from "viem";
import { explorerTx } from "@cuewright/aevum";
import type { Ctx } from "./context.ts";

/** Everything the job screen needs, derived from the DB projection and canonical chain events. */
export async function jobSnapshot(ctx: Ctx, jobId: string) {
  const [job] = await ctx.sql<Record<string, unknown>[]>`
    select j.*, m.duration_ms as media_duration_ms, m.source_id, m.source_attribution, m.source_license, m.source_url, m.retention_at, m.status as media_status
    from jobs j join media m on m.id = j.media_id where j.id = ${jobId}`;
  if (!job) return null;
  const segments = await ctx.sql<Record<string, unknown>[]>`
    select idx, core_start_sample, core_end_sample, duration_ms, state, active_nonce, segment_id, max_atomic from segments where job_id = ${jobId} order by idx`;
  const assignments = await ctx.sql<Record<string, unknown>[]>`
    select a.id, s.idx, a.attempt_nonce, a.state, a.amount_atomic, a.chain_deadline, a.payout_wallet_snapshot, a.last_heartbeat_at, a.failure_code,
      a.created_at, p.slug as provider_slug, p.display_name as provider_name, p.owner_wallet as provider_wallet,
      (select tx_hash from tx_intents t where t.semantic_key = 'assign:' || j.chain_job_id || ':' || s.idx || ':' || a.attempt_nonce) as assign_tx,
      (select tx_hash from tx_intents t where t.semantic_key = 'settle:' || j.chain_job_id || ':' || s.idx || ':' || a.attempt_nonce) as settle_tx
    from assignments a join segments s on s.id = a.segment_id join providers p on p.id = a.provider_id join jobs j on j.id = a.job_id
    where a.job_id = ${jobId} order by s.idx, a.attempt_nonce`;
  const chainJob = await ctx.sql<Record<string, unknown>[]>`select * from chain_jobs where chain_job_id = ${job.chain_job_id as string}`;
  const receipts = await receiptsFor(ctx, jobId);
  const artifacts = await ctx.sql<Record<string, unknown>[]>`select id, type, version, origin, sha256, created_at from artifacts where job_id = ${jobId} order by type, version`;
  const late = await ctx.sql<Record<string, unknown>[]>`
    select l.attempt_nonce, l.reason, l.chain_check, l.received_at, s.idx, p.display_name as provider_name
    from late_results l join assignments a on a.id = l.assignment_id join segments s on s.id = a.segment_id join providers p on p.id = a.provider_id
    where a.job_id = ${jobId} order by l.received_at`;
  const cj = chainJob[0];
  const approved = await ctx.sql<{ name: string; slug: string }[]>`
    select display_name as name, slug from providers where id = any(${job.provider_ids as string[]}::uuid[]) order by display_name`;
  return {
    id: job.id,
    title: job.title,
    status: job.status,
    language: job.language,
    profile: job.quality_profile,
    chainJobId: job.chain_job_id,
    settlement: getAddress(job.settlement_address as string),
    owner: getAddress(job.owner_wallet as string),
    agent: getAddress(job.agent_wallet as string),
    verifier: getAddress(job.verifier_wallet as string),
    accountMode: job.account_mode,
    fundingMode: job.funding_mode,
    capAtomic: job.cap_atomic,
    maxSegmentAtomic: job.max_segment_atomic,
    maxAttempts: job.max_attempts,
    sessionExpiryAt: job.session_expiry_at,
    pauseReason: job.pause_reason ?? null,
    approvedProviders: approved,
    assignmentTtlSec: job.assignment_ttl_sec,
    deadlineAt: job.deadline_at,
    mediaId: job.media_id,
    mediaDurationMs: job.media_duration_ms,
    source: job.source_id
      ? { id: job.source_id, attribution: job.source_attribution, license: job.source_license, url: job.source_url }
      : null,
    /** When the recording and its transcripts are deleted automatically; null once deleted, or for the public demo sample. */
    retentionAt: job.demo_session_id || job.media_status === "DELETED" ? null : job.retention_at,
    isDemo: Boolean(job.demo_session_id),
    stallScenario: job.stall_scenario ?? null,
    accounting: cj
      ? { funded: cj.funded, paid: cj.paid, reserved: cj.reserved, refunded: cj.refunded, state: cj.state, epoch: String(cj.epoch), fundingTx: cj.funding_tx, closeTx: cj.close_tx }
      : null,
    segments: segments.map((s) => ({
      index: s.idx,
      startMs: Math.round(Number(s.core_start_sample) / 16),
      endMs: Math.round(Number(s.core_end_sample) / 16),
      durationMs: s.duration_ms,
      state: s.state,
      activeNonce: String(s.active_nonce),
      maxAtomic: s.max_atomic,
    })),
    attempts: assignments.map((a) => ({
      id: a.id,
      segmentIndex: a.idx,
      nonce: String(a.attempt_nonce),
      state: a.state,
      amountAtomic: a.amount_atomic,
      chainDeadline: Number(a.chain_deadline),
      provider: { slug: a.provider_slug, name: a.provider_name, wallet: getAddress(a.provider_wallet as string) },
      payout: getAddress(a.payout_wallet_snapshot as string),
      lastHeartbeatAt: a.last_heartbeat_at,
      failureCode: a.failure_code,
      assignTx: a.assign_tx,
      settleTx: a.settle_tx,
      createdAt: a.created_at,
    })),
    lateResults: late.map((l) => ({ segmentIndex: l.idx, nonce: String(l.attempt_nonce), provider: l.provider_name, reason: l.reason, chainCheck: l.chain_check, at: l.received_at })),
    receipts,
    artifacts,
  };
}

/** Receipts from canonical chain events only (never from optimistic state). */
export async function receiptsFor(ctx: Ctx, jobId: string) {
  const [job] = await ctx.sql<{ chain_job_id: string }[]>`select chain_job_id from jobs where id = ${jobId}`;
  if (!job) return [];
  const rows = await ctx.sql<{ event_name: string; args: Record<string, string>; tx_hash: string; block_number: bigint; observed_at: Date }[]>`
    select event_name, args, tx_hash, block_number, observed_at from chain_events
    where canonical and args->>'jobId' = ${job.chain_job_id} and event_name in ('JobFunded', 'SegmentSettled', 'Refunded', 'AssignmentReleased', 'SegmentAssigned', 'JobClosed', 'AgentRevoked')
    order by block_number, id`;
  const providers = await ctx.sql<{ payout_wallet: string; display_name: string }[]>`select payout_wallet, display_name from providers`;
  const nameOf = new Map(providers.map((p) => [p.payout_wallet, p.display_name]));
  return rows.map((r) => ({
    event: r.event_name,
    segmentIndex: r.args.index !== undefined ? Number(r.args.index) : null,
    nonce: r.args.nonce ?? null,
    amountAtomic: r.args.amount ?? r.args.cap ?? null,
    to: r.args.payout ? getAddress(r.args.payout) : r.args.owner ? getAddress(r.args.owner) : null,
    provider: r.args.payout ? nameOf.get(r.args.payout.toLowerCase()) ?? null : null,
    reason: r.args.reason ?? null,
    txHash: r.tx_hash,
    explorerUrl: explorerTx(r.tx_hash, ctx.cfg.AEVUM_EXPLORER_URL),
    block: r.block_number.toString(),
    at: r.observed_at,
  }));
}
