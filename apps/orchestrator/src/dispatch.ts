import { encodeFunctionData, getAddress, keccak256, toHex, type Hex } from "viem";
import {
  jobSettlementAbi,
  LayeredMerkleTree,
  providerLeafHash,
  segmentLeafHash,
  type ProviderLeaf,
  type SegmentLeaf,
} from "@cuewright/aevum";
import { planRecovery, priceFor, selectWithRetry, type ProviderCandidate } from "@cuewright/agent";
import { formatTusd8 } from "@cuewright/shared";
import { emit, rangeOf, requeue, type Orch } from "./ctx.ts";
import { followOwnerActions } from "./owner.ts";

interface JobRow {
  id: string;
  status: string;
  chain_job_id: string;
  language: string;
  provider_ids: string[];
  provider_leaves: { providerId: string; leaf: Record<string, string> }[];
  manifest_root: string;
  provider_root: string;
  policy_hash: string;
  max_segment_atomic: string;
  max_attempts: number;
  assignment_ttl_sec: number;
  deadline_at: Date;
  session_expiry_at: Date;
  stall_scenario: { providerSlug?: string; afterPaid?: number; preferProviderSlug?: string } | null;
}

interface SegRow {
  id: string;
  idx: number;
  state: string;
  segment_id: string;
  core_start_sample: bigint;
  core_end_sample: bigint;
  audio_commitment: string;
  max_atomic: string;
  duration_ms: number;
}

const IN_FLIGHT = ["CHAIN_PENDING", "ACTIVE", "CLAIMED", "DELIVERED", "RELEASE_PENDING"];
/** Assignment states whose on-chain reservation may still be live and must be expired before replacement. */
const HOLDS_RESERVATION = ["ACTIVE", "CLAIMED", "DELIVERED", "REJECTED"];

export const leafFromJson = (l: Record<string, string>): ProviderLeaf => ({
  providerOwner: getAddress(l.providerOwner!),
  payout: getAddress(l.payout!),
  quoteSigner: getAddress(l.quoteSigner!),
  resultSigner: getAddress(l.resultSigner!),
  termsHash: l.termsHash as Hex,
  identityRef: l.identityRef as Hex,
});

const segLeaf = (s: SegRow): SegmentLeaf => ({
  index: s.idx,
  segmentId: s.segment_id as Hex,
  startSample: BigInt(s.core_start_sample),
  endSample: BigInt(s.core_end_sample),
  commitment: s.audio_commitment as Hex,
  maxAmount: BigInt(s.max_atomic),
});

export const modelDigest = (modelId: string, revision: string): Hex => keccak256(toHex(`${modelId}@${revision}`));

async function chainJob(o: Orch, cj: string) {
  return (await o.chain.readContract({ address: o.settlement, abi: jobSettlementAbi, functionName: "getJob", args: [cj as Hex] })) as {
    funded: bigint;
    paid: bigint;
    reserved: bigint;
    refunded: bigint;
    state: number;
    epoch: bigint;
    settledCount: number;
    segmentCount: number;
  };
}

async function chainSegment(o: Orch, cj: string, idx: number) {
  return (await o.chain.readContract({ address: o.settlement, abi: jobSettlementAbi, functionName: "getSegment", args: [cj as Hex, idx] })) as {
    nonce: bigint;
    attempts: number;
    assignmentDeadline: bigint;
    state: number;
  };
}

/** One scheduling pass over every open job. Deterministic: same inputs, same decisions. */
export async function tick(o: Orch): Promise<void> {
  const jobs = await o.sql<JobRow[]>`select * from jobs where status in ('ACTIVE', 'REVIEW_REQUIRED', 'PAUSED')`;
  for (const job of jobs) {
    try {
      if (await followOwnerActions(o, job)) continue;
      await abandonUnsentAssignments(o, job.id);
      await recover(o, job);
      await expireQuotes(o, job);
      if (job.status !== "PAUSED") await dispatch(o, job);
      await maybeComplete(o, job);
    } catch (e) {
      o.log("tick error", { jobId: job.id, err: e instanceof Error ? e.message : String(e) });
    }
  }
}

async function dispatch(o: Orch, job: JobRow) {
  const nowSec = Math.floor(Date.now() / 1000);
  const sessionEnd = Math.floor(job.session_expiry_at.getTime() / 1000);
  if (nowSec >= sessionEnd - 10) return;
  const segs = await o.sql<SegRow[]>`
    select s.* from segments s where s.job_id = ${job.id} and s.state in ('UNASSIGNED', 'RETRY_WAIT')
      and not exists (select 1 from assignments a where a.segment_id = s.id and a.state = any(${IN_FLIGHT}))
      and not exists (select 1 from quote_requests q where q.segment_id = s.id and (q.state = 'OPEN'
        or (q.state = 'SIGNED' and not exists (select 1 from assignments a2 where a2.quote_request_id = q.id))))
    order by s.idx`;
  if (!segs.length) return;

  const cjob = await chainJob(o, job.chain_job_id);
  if (cjob.state !== 1) return; // only Open jobs take new assignments
  let free = cjob.funded - cjob.paid - cjob.refunded - cjob.reserved;
  // Quotes signed but not yet assigned will reserve budget too.
  const [pending] = await o.sql<{ total: string | null }[]>`
    select sum(amount_atomic)::text as total from quote_requests q where q.job_id = ${job.id} and q.state in ('OPEN', 'SIGNED')
      and not exists (select 1 from assignments a where a.quote_request_id = q.id)`;
  free -= BigInt(pending?.total ?? 0);

  const provs = await o.sql<
    { id: string; slug: string; display_name: string; active: boolean; paused: boolean; last_heartbeat_at: Date | null; capacity: number; languages: string[]; price_atomic_per_min: string; min_atomic: string; model_id: string; model_revision: string; load: number; completed: number; attempted: number }[]
  >`select p.*, (select count(*)::int from assignments a join jobs j on j.id = a.job_id and j.status in ('ACTIVE', 'REVIEW_REQUIRED', 'PAUSED')
            where a.provider_id = p.id and a.state = any(${IN_FLIGHT}))
        + (select count(*)::int from quote_requests q join jobs j on j.id = q.job_id and j.status in ('ACTIVE', 'REVIEW_REQUIRED', 'PAUSED')
            where q.provider_id = p.id and q.state in ('OPEN', 'SIGNED')
            and not exists (select 1 from assignments a2 where a2.quote_request_id = q.id)) as load,
      (select count(*)::int from assignments a where a.provider_id = p.id and a.state = 'ACCEPTED') as completed,
      (select count(*)::int from assignments a where a.provider_id = p.id and a.state in ('ACCEPTED', 'EXPIRED', 'REJECTED', 'RELEASED')) as attempted
    from providers p where p.id = any(${job.provider_ids})`;
  const leafOf = new Map(job.provider_leaves.map((x) => [x.providerId, x.leaf]));

  for (const seg of segs) {
    const failed = await o.sql<{ provider_id: string }[]>`
      select provider_id from assignments where segment_id = ${seg.id} and state in ('EXPIRED', 'REJECTED', 'RELEASED', 'FAILED') order by attempt_nonce desc`;
    const failedIds = [...new Set(failed.map((f) => f.provider_id))];
    // Aevum refused this worker's assignment a moment ago: give it a minute before asking again.
    const coolingOff = new Set(
      (await o.sql<{ provider_id: string }[]>`select provider_id from quote_requests where segment_id = ${seg.id} and state = 'DECLINED' and created_at > now() - interval '60 seconds'`).map((r) => r.provider_id),
    );
    const candidates: ProviderCandidate[] = provs.filter((p) => !coolingOff.has(p.id)).map((p) => ({
      id: p.id,
      slug: p.slug,
      displayName: p.display_name,
      active: p.active,
      paused: p.paused,
      lastHeartbeatAt: p.last_heartbeat_at,
      load: p.load,
      capacity: p.capacity,
      languages: p.languages,
      priceAtomicPerMin: BigInt(p.price_atomic_per_min),
      minAtomic: BigInt(p.min_atomic),
      completed: p.completed,
      attempted: p.attempted,
    }));
    const decision = selectWithRetry(
      candidates,
      { index: seg.idx, durationMs: seg.duration_ms, maxAtomic: BigInt(seg.max_atomic), failedProviderIds: failedIds },
      { freeAtomic: free, maxSegmentAtomic: BigInt(job.max_segment_atomic), language: job.language, allowedProviderIds: job.provider_ids, now: new Date() },
      failedIds[0],
    );
    let chosen = decision.chosen;
    // Demo recovery scenario: a segment's first attempt goes to the designated demo provider whenever that provider
    // is itself eligible, so its controlled interruption is observable. Replacements follow the normal policy.
    const prefer = job.stall_scenario?.preferProviderSlug;
    const preferred = prefer && failedIds.length === 0 ? candidates.find((c) => c.slug === prefer) : undefined;
    if (preferred && chosen && !decision.rejected.some((r) => r.id === preferred.id)) {
      chosen = { id: preferred.id, priceAtomic: priceFor(preferred, seg.duration_ms).toString() };
    }
    await o.sql`insert into decisions (job_id, segment_idx, action, reason_code, observed, chosen_provider_id, rejected, budget_delta_atomic)
      values (${job.id}, ${seg.idx}, ${chosen ? "ASSIGN" : "WAIT_NO_PROVIDER"}, ${chosen ? decision.reasonCode : "NO_ELIGIBLE_PROVIDER"},
        ${o.sql.json({ freeAtomic: free.toString(), failedProviderIds: failedIds } as never)}, ${chosen?.id ?? null}, ${o.sql.json(decision.rejected as never)},
        ${chosen?.priceAtomic ?? "0"})`;
    if (!chosen) {
      const last = await o.sql`select 1 from job_events where job_id = ${job.id} and segment_idx = ${seg.idx} and type = 'segment.waiting' and created_at > now() - interval '2 minutes'`;
      if (!last.length) await emit(o, job.id, "segment.waiting", `Waiting for an eligible provider to accept ${rangeOf(seg)}.`, { segmentIdx: seg.idx, data: { rejected: decision.rejected } });
      continue;
    }
    const amount = BigInt(chosen.priceAtomic);
    if (amount > free) continue;
    const prov = provs.find((p) => p.id === chosen!.id)!;
    const leaf = leafFromJson(leafOf.get(prov.id)!);
    const onChain = await chainSegment(o, job.chain_job_id, seg.idx);
    if (onChain.state !== 0) continue; // still Reserved or already Settled on chain
    if (onChain.attempts >= job.max_attempts) {
      await o.sql`update segments set state = 'UNRESOLVED', updated_at = now() where id = ${seg.id}`;
      await emit(o, job.id, "segment.unresolved", `${rangeOf(seg)} used all ${job.max_attempts} attempts without an accepted result. Accepted sections are kept. You can cancel the job to get the unused budget back now, or it returns at the deadline.`, { segmentIdx: seg.idx });
      continue;
    }
    const nonce = onChain.nonce + 1n;
    const now = Math.floor(Date.now() / 1000);
    const deadline = Math.min(now + o.cfg.ASSIGN_MARGIN_SEC + job.assignment_ttl_sec, sessionEnd - 1);
    const message = {
      jobId: job.chain_job_id,
      segmentIndex: String(seg.idx),
      segmentId: seg.segment_id,
      attemptNonce: nonce.toString(),
      providerOwner: leaf.providerOwner,
      payout: leaf.payout,
      resultSigner: leaf.resultSigner,
      amount: amount.toString(),
      modelDigest: modelDigest(prov.model_id, prov.model_revision),
      termsHash: leaf.termsHash,
      assignmentDeadline: String(deadline),
      quoteExpiry: String(now + o.cfg.QUOTE_TTL_SEC),
    };
    const ins = await o.sql`insert into quote_requests (job_id, segment_id, provider_id, attempt_nonce, amount_atomic, assignment_deadline, quote_expiry, typed_message)
      values (${job.id}, ${seg.id}, ${prov.id}, ${nonce.toString()}, ${amount.toString()}, ${deadline}, ${now + o.cfg.QUOTE_TTL_SEC}, ${o.sql.json(message)})
      on conflict (segment_id, attempt_nonce, provider_id) do update set
        -- A fresh id: the provider's signature is handed to the orchestrator through an outbox item keyed by quote id,
        -- and the earlier quote's item is already done. Nothing references the old id (checked below).
        id = gen_random_uuid(),
        amount_atomic = excluded.amount_atomic, assignment_deadline = excluded.assignment_deadline, quote_expiry = excluded.quote_expiry,
        typed_message = excluded.typed_message, state = 'OPEN', signature = null, quote_digest = null, signed_at = null, created_at = now()
      -- The chain never saw this attempt (its earlier quote expired or its assignment was abandoned), so the same nonce is asked again.
      where quote_requests.state in ('EXPIRED', 'DECLINED')
        and not exists (select 1 from assignments a where a.quote_request_id = quote_requests.id)
      returning id`;
    if (!ins.length) continue;
    free -= amount;
    prov.load += 1; // this pass's own assignments count toward capacity
    await o.sql`update segments set state = 'ASSIGN_PENDING', updated_at = now() where id = ${seg.id}`;
  }
}

/** Provider signed a quote: prove the segment and provider against the owner's roots and reserve on chain. */
export async function assignFromQuote(o: Orch, quoteRequestId: string) {
  const [q] = await o.sql<{ id: string; job_id: string; segment_id: string; provider_id: string; attempt_nonce: bigint; amount_atomic: string; assignment_deadline: bigint; quote_expiry: bigint; typed_message: Record<string, string>; signature: string; quote_digest: string; state: string }[]>`
    select * from quote_requests where id = ${quoteRequestId}`;
  if (!q || q.state !== "SIGNED") return;
  const [job] = await o.sql<JobRow[]>`select * from jobs where id = ${q.job_id}`;
  if (!job || !["ACTIVE", "REVIEW_REQUIRED"].includes(job.status)) return;
  const segs = await o.sql<SegRow[]>`select * from segments where job_id = ${job.id} order by idx`;
  const seg = segs.find((s) => s.id === q.segment_id)!;
  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec >= Number(q.quote_expiry) - 3) {
    await abandonUnsentAssignments(o, job.id, 0);
    await o.sql`update quote_requests set state = 'EXPIRED' where id = ${q.id}`;
    await o.sql`update segments set state = 'RETRY_WAIT', updated_at = now() where id = ${seg.id} and state = 'ASSIGN_PENDING'`;
    return;
  }

  const manifest = new LayeredMerkleTree(segs.map((s) => segmentLeafHash(segLeaf(s), job.policy_hash as Hex)));
  if (manifest.root.toLowerCase() !== job.manifest_root.toLowerCase()) throw new Error(`manifest root mismatch for job ${job.id}`);
  const leaves = job.provider_leaves.map((x) => leafFromJson(x.leaf));
  const providerTree = new LayeredMerkleTree(leaves.map((l) => providerLeafHash(l)));
  if (providerTree.root.toLowerCase() !== job.provider_root.toLowerCase()) throw new Error(`provider root mismatch for job ${job.id}`);
  const pIndex = job.provider_leaves.findIndex((x) => x.providerId === q.provider_id);
  const leaf = leaves[pIndex]!;
  const m = q.typed_message;
  const quote = {
    jobId: m.jobId as Hex,
    segmentIndex: Number(m.segmentIndex),
    segmentId: m.segmentId as Hex,
    attemptNonce: BigInt(m.attemptNonce!),
    providerOwner: getAddress(m.providerOwner!),
    payout: getAddress(m.payout!),
    resultSigner: getAddress(m.resultSigner!),
    amount: BigInt(m.amount!),
    modelDigest: m.modelDigest as Hex,
    termsHash: m.termsHash as Hex,
    assignmentDeadline: BigInt(m.assignmentDeadline!),
    quoteExpiry: BigInt(m.quoteExpiry!),
  };
  const data = encodeFunctionData({
    abi: jobSettlementAbi,
    functionName: "assign",
    args: [job.chain_job_id as Hex, segLeaf(seg), manifest.proof(seg.idx), leaf, providerTree.proof(pIndex), quote, q.signature as Hex],
  });
  await o.sql`insert into assignments (job_id, segment_id, attempt_nonce, provider_id, quote_request_id, quote_digest, amount_atomic, payout_wallet_snapshot,
      result_signer_snapshot, chain_deadline, state)
    values (${job.id}, ${seg.id}, ${q.attempt_nonce.toString()}, ${q.provider_id}, ${q.id}, ${q.quote_digest}, ${q.amount_atomic}, ${leaf.payout.toLowerCase()},
      ${leaf.resultSigner.toLowerCase()}, ${q.assignment_deadline.toString()}, 'CHAIN_PENDING')
    on conflict (segment_id, attempt_nonce) do nothing`;
  const intent = await o.agent.submit({ semanticKey: `assign:${job.chain_job_id}:${seg.idx}:${q.attempt_nonce}`, kind: "assign", jobId: job.id, to: o.settlement, data });
  return intent;
}

/**
 * An assignment row is written just before its transaction is queued. If the process stopped in between, the row
 * sits in CHAIN_PENDING with no transaction, holding the worker's capacity and the segment forever. Aevum never saw
 * it, so it is removed and the segment goes back to waiting; the same attempt number is asked again.
 */
export async function abandonUnsentAssignments(o: Orch, jobId: string, minAgeSec = 90) {
  const gone = await o.sql<{ id: string; segment_id: string; idx: number; attempt_nonce: bigint; core_start_sample: bigint; core_end_sample: bigint }[]>`
    delete from assignments a using jobs j, segments s
    where a.job_id = ${jobId} and j.id = a.job_id and s.id = a.segment_id and a.state = 'CHAIN_PENDING'
      and a.created_at < now() - make_interval(secs => ${minAgeSec})
      and not exists (select 1 from tx_intents t where t.semantic_key = 'assign:' || j.chain_job_id || ':' || s.idx || ':' || a.attempt_nonce)
    returning a.id, a.segment_id, s.idx, a.attempt_nonce, s.core_start_sample, s.core_end_sample`;
  for (const g of gone) {
    await o.sql`update quote_requests set state = 'EXPIRED' where segment_id = ${g.segment_id} and attempt_nonce = ${g.attempt_nonce.toString()} and state = 'SIGNED'`;
    await o.sql`update segments set state = 'RETRY_WAIT', updated_at = now() where id = ${g.segment_id} and state in ('ASSIGN_PENDING', 'RETRY_WAIT', 'PENDING')`;
    await emit(o, jobId, "assignment.abandoned", `The assignment for ${rangeOf(g)} never reached Aevum because the service restarted. Nothing was reserved or paid; asking again.`, {
      segmentIdx: g.idx,
      nonce: g.attempt_nonce,
    });
  }
  return gone.length;
}

/** Recovery: detect silent workers, never start a competing attempt before chain expiry, then expire on chain. */
async function recover(o: Orch, job: JobRow) {
  const rows = await o.sql<{ id: string; state: string; attempt_nonce: bigint; chain_deadline: bigint; lease_until: Date | null; last_heartbeat_at: Date | null; failure_code: string | null; idx: number; core_start_sample: bigint; core_end_sample: bigint; provider_name: string; provider_slug: string; attempts: number }[]>`
    select a.id, a.state, a.attempt_nonce, a.chain_deadline, a.lease_until, a.last_heartbeat_at, a.failure_code, s.idx, s.core_start_sample, s.core_end_sample,
      p.display_name as provider_name, p.slug as provider_slug, (select count(*)::int from assignments x where x.segment_id = a.segment_id) as attempts
    from assignments a join segments s on s.id = a.segment_id join providers p on p.id = a.provider_id
    where a.job_id = ${job.id} and a.state = any(${HOLDS_RESERVATION})`;
  const nowSec = Math.floor(Date.now() / 1000);
  for (const a of rows) {
    const sc = job.stall_scenario;
    if (sc && a.state === "CLAIMED" && !a.failure_code && a.attempts === 1 && sc.providerSlug === a.provider_slug && (await stallDue(o, job.id, a.provider_slug, sc.afterPaid ?? 1))) {
      // Controlled interruption of our own demo worker: its next heartbeat tells it to stop. Nothing else changes.
      await o.sql`update assignments set failure_code = 'DEMO_STALL_REQUESTED', updated_at = now() where id = ${a.id} and failure_code is null`;
      await emit(o, job.id, "demo.interrupt", `Controlled interruption: our demo worker was told to stop answering on ${rangeOf(a)}. Its assignment will expire on Aevum and the segment will be reassigned.`, {
        segmentIdx: a.idx,
        nonce: a.attempt_nonce,
        actor: "demo",
      });
      continue;
    }
    const leaseLost = a.state === "CLAIMED" && (!a.lease_until || a.lease_until.getTime() < Date.now());
    const plan = planRecovery({
      heartbeatAgeMs: a.last_heartbeat_at ? Date.now() - a.last_heartbeat_at.getTime() : null,
      leaseLost,
      chainDeadlineSec: Number(a.chain_deadline),
      nowSec,
      attemptsUsed: a.attempts,
      maxAttempts: job.max_attempts,
    });
    const range = rangeOf(a);
    if (a.state === "CLAIMED" && plan.action === "WAIT_EXPIRY") {
      const seen = await o.sql`select 1 from job_events where job_id = ${job.id} and type = 'assignment.stalled' and segment_idx = ${a.idx} and attempt_nonce = ${a.attempt_nonce.toString()}`;
      if (!seen.length) {
        await emit(o, job.id, "assignment.stalled", `${a.provider_name} stopped answering on ${range}. Waiting for the assignment to expire.`, {
          segmentIdx: a.idx,
          nonce: a.attempt_nonce,
          data: { reasonCode: plan.reasonCode, chainDeadline: Number(a.chain_deadline) },
        });
        await o.sql`update evidence_runs set stall_at = coalesce(stall_at, now()) where job_id = ${job.id}`;
      }
      continue;
    }
    if (plan.action !== "EXPIRE_ON_CHAIN" && plan.action !== "NEEDS_ATTENTION") continue;
    // Settlement for this attempt in flight? Never expire underneath it.
    const [cj] = await o.sql<{ chain_job_id: string }[]>`select chain_job_id from jobs where id = ${job.id}`;
    const settle = await o.agent.get(`settle:${cj!.chain_job_id}:${a.idx}:${a.attempt_nonce}`);
    if (settle && ["SIGNED", "BROADCAST", "UNKNOWN", "INCLUDED"].includes(settle.status)) continue;
    if (nowSec < Number(a.chain_deadline) + 3) continue; // let the chain clock pass the deadline
    const key = `expire:${job.chain_job_id}:${a.idx}:${a.attempt_nonce}`;
    let intent = await o.relayer.get(key);
    if (intent?.status === "REVERTED") {
      const onChain = await chainSegment(o, job.chain_job_id, a.idx);
      if (onChain.state !== 1 || onChain.nonce !== a.attempt_nonce) {
        await reconcileSegment(o, job, a.idx, a.id, intent.revert_reason);
        continue;
      }
      // Still reserved on Aevum, so the expiry simply came too early or hit a hiccup: set it aside and try again.
      if (!(await o.relayer.archiveReverted(key, 20))) continue;
      intent = undefined;
    }
    if (!intent) {
      const data = encodeFunctionData({ abi: jobSettlementAbi, functionName: "expireAssignment", args: [job.chain_job_id as Hex, a.idx] });
      intent = await o.relayer.submit({ semanticKey: key, kind: "expire", jobId: job.id, to: o.settlement, data });
      if (intent.status === "REVERTED") await reconcileSegment(o, job, a.idx, a.id, intent.revert_reason);
    }
  }
}

/** The scenario interrupts once per job, after the provider has been paid the given number of times. */
async function stallDue(o: Orch, jobId: string, slug: string, afterPaid: number): Promise<boolean> {
  const [r] = await o.sql<{ paid: number; done: boolean }[]>`
    select (select count(*)::int from assignments a join providers p on p.id = a.provider_id where a.job_id = ${jobId} and p.slug = ${slug} and a.state = 'ACCEPTED') as paid,
      exists(select 1 from assignments a where a.job_id = ${jobId} and a.failure_code = 'DEMO_STALL_REQUESTED') as done`;
  return !!r && !r.done && r.paid >= afterPaid;
}

/** A reverted expiry means chain state differs from ours: adopt the chain's view. */
async function reconcileSegment(o: Orch, job: JobRow, idx: number, assignmentId: string, reason: string | null) {
  const s = await chainSegment(o, job.chain_job_id, idx);
  const [a] = await o.sql<{ attempt_nonce: bigint }[]>`select attempt_nonce from assignments where id = ${assignmentId}`;
  if (!a) return;
  if (s.state === 0 || s.nonce !== a.attempt_nonce) {
    await o.sql`update assignments set state = 'EXPIRED', failure_code = coalesce(failure_code, ${reason ?? "CHAIN_RECONCILED"}), updated_at = now() where id = ${assignmentId}`;
    await o.sql`update segments set state = 'RETRY_WAIT', updated_at = now() where job_id = ${job.id} and idx = ${idx} and state <> 'SETTLED'`;
  }
  o.log("expiry reverted; reconciled from chain", { jobId: job.id, idx, reason, chainState: s.state });
}

async function expireQuotes(o: Orch, job: JobRow) {
  const rows = await o.sql<{ id: string; segment_id: string }[]>`
    update quote_requests q set state = 'EXPIRED'
    where q.job_id = ${job.id}
      and ((q.state = 'OPEN' and q.quote_expiry < extract(epoch from now()))
        -- Signed but never turned into an assignment (its hand-off was lost): Aevum would refuse it now anyway.
        or (q.state = 'SIGNED' and q.quote_expiry < extract(epoch from now()) - 30
            and not exists (select 1 from assignments a where a.quote_request_id = q.id)))
    returning id, segment_id`;
  for (const r of rows) {
    await o.sql`update segments set state = 'RETRY_WAIT', updated_at = now() where id = ${r.segment_id} and state = 'ASSIGN_PENDING'`;
  }
}

async function maybeComplete(o: Orch, job: JobRow) {
  const [c] = await o.sql<{ total: number; settled: number; unresolved: number }[]>`
    select count(*)::int as total, count(*) filter (where state = 'SETTLED')::int as settled, count(*) filter (where state = 'UNRESOLVED')::int as unresolved
    from segments where job_id = ${job.id}`;
  if (c && c.total > 0 && c.settled === c.total) await requeue(o, "job.complete", `job.complete:${job.id}`, { jobId: job.id });
  else if (Date.now() >= job.deadline_at.getTime() + 5_000) await requeue(o, "job.expire", `job.expire:${job.id}`, { jobId: job.id });
}

export const paidMessage = (amount: bigint, provider: string, range: string) => `${formatTusd8(amount)} paid to ${provider} for ${range}.`;
