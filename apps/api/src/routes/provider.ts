import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getAddress, verifyTypedData, type Hex } from "viem";
import { appDomain, cuewrightTypes, jobSettlementAbi, resultCommitment, explorerTx } from "@cuewright/aevum";
import { csvRow } from "@cuewright/captions";
import { AppError, formatTimeRange, formatTusd8, sha256Hex } from "@cuewright/shared";
import type { Ctx } from "../context.ts";
import { requireProvider, requireUser } from "../auth.ts";

const LEASE_SEC = 20;

const resultBody = z
  .object({
    leaseId: z.string().uuid(),
    attemptNonce: z.string().regex(/^\d+$/),
    resultBase64: z.string().max(7_000_000),
    resultSha256: z.string().regex(/^0x[0-9a-f]{64}$/),
    resultSalt: z.string().regex(/^0x[0-9a-f]{64}$/),
    resultCommitment: z.string().regex(/^0x[0-9a-f]{64}$/),
    resultValidUntil: z.string().regex(/^\d+$/),
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  })
  .strict();

interface AssignmentCtx {
  id: string;
  job_id: string;
  provider_id: string;
  state: string;
  attempt_nonce: bigint;
  lease_id: string | null;
  chain_deadline: bigint;
  quote_digest: string;
  result_signer_snapshot: string;
  chain_job_id: string;
  idx: number;
  segment_id: string;
  active_nonce: bigint;
  core_start_sample: bigint;
  core_end_sample: bigint;
  context_start_sample: bigint;
  context_end_sample: bigint;
  clip_sha256: string;
  provider_name: string;
}

/** Rejected by the buyer or the verifier, still reserved on Aevum for a while, and not handed back yet. */
const releasableIf = (ctx: Ctx) => ctx.sql`a.state = 'REJECTED' and a.failure_code in ('OWNER_REJECTED', 'VERIFIER_REJECTED')
  and a.chain_deadline > extract(epoch from now()) + 20 and j.status in ('ACTIVE', 'REVIEW_REQUIRED', 'PAUSED')
  and not exists (select 1 from outbox x where x.semantic_key = 'release:' || a.id::text)`;

export function registerProviderRoutes(app: FastifyInstance, ctx: Ctx) {
  const settlement = () => getAddress(ctx.cfg.SETTLEMENT_ADDRESS);

  app.get("/v1/provider/quote-requests", async (req) => {
    const p = requireProvider(req, "provider:quote");
    const rows = await ctx.sql`select q.id, q.typed_message, q.quote_expiry, s.duration_ms, j.language
      from quote_requests q join segments s on s.id = q.segment_id join jobs j on j.id = q.job_id
      where q.provider_id = ${p.providerId} and q.state = 'OPEN' and q.quote_expiry > extract(epoch from now()) and j.status in ('ACTIVE', 'REVIEW_REQUIRED')
      order by q.created_at limit 20`;
    return {
      data: rows.map((r) => ({
        id: r.id,
        domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, settlement()),
        primaryType: "ProviderQuote",
        message: r.typed_message,
        segmentDurationMs: r.duration_ms,
        language: r.language,
      })),
    };
  });

  app.post("/v1/provider/quote-requests/:id/quote", async (req) => {
    const p = requireProvider(req, "provider:quote");
    const { signature } = z.object({ signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) }).strict().parse(req.body);
    const [q] = await ctx.sql<{ id: string; typed_message: Record<string, string>; quote_signer: string; state: string }[]>`
      select q.id, q.typed_message, p.quote_signer, q.state from quote_requests q join providers p on p.id = q.provider_id
      where q.id = ${(req.params as { id: string }).id} and q.provider_id = ${p.providerId}`;
    if (!q) throw new AppError("NOT_FOUND", "Quote request not found.");
    if (q.state !== "OPEN") throw new AppError("STATE_CONFLICT", "This quote request is no longer open.");
    const message = quoteMessage(q.typed_message);
    const ok = await verifyTypedData({
      address: getAddress(q.quote_signer),
      domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, settlement()),
      types: { ProviderQuote: cuewrightTypes.ProviderQuote },
      primaryType: "ProviderQuote",
      message,
      signature: signature as Hex,
    });
    if (!ok) throw new AppError("VALIDATION_FAILED", "The quote signature does not match the registered quote signer.");
    const digest = (await ctx.chain.readContract({ address: settlement(), abi: jobSettlementAbi, functionName: "quoteDigest", args: [message] })) as Hex;
    const took = await ctx.sql`update quote_requests set state = 'SIGNED', signature = ${signature}, quote_digest = ${digest.toLowerCase()}, signed_at = now()
      where id = ${q.id} and state = 'OPEN' returning id`;
    if (!took.length) throw new AppError("STATE_CONFLICT", "This quote request is no longer open.");
    await ctx.sql`insert into outbox (kind, semantic_key, payload) values ('quote.signed', ${`quote.signed:${q.id}`}, ${ctx.sql.json({ quoteRequestId: q.id })})
      on conflict (semantic_key) do nothing`;
    return { data: { quoteDigest: digest } };
  });

  app.post("/v1/provider/workers/:workerId/heartbeat", async (req) => {
    const p = requireProvider(req, "provider:work");
    const workerId = (req.params as { workerId: string }).workerId.slice(0, 64);
    const body = z
      .object({ modelDigest: z.string().max(200), hardware: z.string().max(200), softwareVersion: z.string().max(60), capacity: z.number().int().min(1).max(16) })
      .strict()
      .parse(req.body);
    const [inst] = await ctx.sql<{ id: string; stall_requested_at: Date | null }[]>`
      insert into provider_instances (provider_id, worker_id, model_digest, hardware, software_version, capacity, status, last_seen_at)
      values (${p.providerId}, ${workerId}, ${body.modelDigest}, ${body.hardware}, ${body.softwareVersion}, ${body.capacity}, 'online', now())
      on conflict (provider_id, worker_id) do update set model_digest = excluded.model_digest, hardware = excluded.hardware,
        software_version = excluded.software_version, capacity = excluded.capacity, status = 'online', last_seen_at = now()
      returning id, stall_requested_at`;
    await ctx.sql`update providers set last_heartbeat_at = now() where id = ${p.providerId}`;
    // A controlled interruption, requested only through the demo route for our own workers.
    const stall = await ctx.sql<{ assignment_id: string }[]>`
      select a.id as assignment_id from assignments a
      where a.worker_instance_id = ${inst!.id} and a.state = 'CLAIMED' and a.failure_code = 'DEMO_STALL_REQUESTED' limit 1`;
    // Rejected attempts Aevum still holds budget for. The worker signs each one back so the section moves on now instead
    // of at the deadline. Only a refused result qualifies, so an attempt that could still be paid is never listed.
    const releasable = await ctx.sql<{ id: string; chain_job_id: string; idx: number; attempt_nonce: bigint; quote_digest: string; chain_deadline: bigint }[]>`
      select a.id, j.chain_job_id, s.idx, a.attempt_nonce, a.quote_digest, a.chain_deadline
      from assignments a join jobs j on j.id = a.job_id join segments s on s.id = a.segment_id
      where a.provider_id = ${p.providerId} and ${releasableIf(ctx)} limit 5`;
    return {
      data: {
        workerInstanceId: inst!.id,
        interrupt: stall[0] ? { assignmentId: stall[0].assignment_id } : null,
        releasable: releasable.map((r) => ({
          assignmentId: r.id,
          chainId: ctx.cfg.AEVUM_CHAIN_ID,
          settlement: settlement(),
          message: { jobId: r.chain_job_id, segmentIndex: r.idx, attemptNonce: r.attempt_nonce.toString(), quoteDigest: r.quote_digest, validUntil: r.chain_deadline.toString() },
        })),
      },
    };
  });

  app.post("/v1/provider/workers/:workerId/claim", async (req, reply) => {
    const p = requireProvider(req, "provider:work");
    const workerId = (req.params as { workerId: string }).workerId.slice(0, 64);
    const claimed = await ctx.sql.begin(async (tx) => {
      const [inst] = await tx<{ id: string; capacity: number }[]>`select id, capacity from provider_instances where provider_id = ${p.providerId} and worker_id = ${workerId}`;
      if (!inst) throw new AppError("STATE_CONFLICT", "Send a heartbeat before claiming work.");
      const [prov] = await tx<{ paused: boolean }[]>`select paused from providers where id = ${p.providerId}`;
      if (prov?.paused) return null;
      const { n } = (await tx<{ n: number }[]>`select count(*)::int as n from assignments where worker_instance_id = ${inst.id} and state = 'CLAIMED' and chain_deadline > extract(epoch from now())`)[0]!;
      if (n >= inst.capacity) return null;
      const [a] = await tx<{ id: string }[]>`
        select a.id from assignments a join jobs j on j.id = a.job_id
        where a.provider_id = ${p.providerId} and a.state = 'ACTIVE' and a.chain_deadline > extract(epoch from now()) + 5
          and (j.status in ('ACTIVE', 'REVIEW_REQUIRED') or (j.status = 'PAUSED' and coalesce(j.pause_reason, '') <> 'agent_revoked'))
        order by a.created_at for update of a skip locked limit 1`;
      if (!a) return null;
      const [row] = await tx<{ id: string; lease_id: string }[]>`
        update assignments set state = 'CLAIMED', worker_instance_id = ${inst.id}, lease_id = gen_random_uuid(),
          lease_until = least(now() + make_interval(secs => ${LEASE_SEC}), to_timestamp(chain_deadline)), last_heartbeat_at = now(), updated_at = now()
        where id = ${a.id} returning id, lease_id`;
      // Arm the controlled demo drill before returning work. A fast model can
      // finish between orchestrator polls, so triggering only after CLAIMED races it.
      await tx`select j.id from jobs j join assignments a on a.job_id = j.id
        where a.id = ${row!.id} and j.demo_session_id is not null and j.stall_scenario is not null for update of j`;
      const stopped = await tx`update assignments a set failure_code = 'DEMO_STALL_REQUESTED', updated_at = now()
        from jobs j, providers p
        where a.id = ${row!.id} and j.id = a.job_id and p.id = a.provider_id
          and j.demo_session_id is not null and p.slug in ('cuewright-a', 'cuewright-b')
          and j.stall_scenario->>'providerSlug' = p.slug and a.attempt_nonce = 1
          and not exists (select 1 from assignments x where x.job_id = j.id and x.failure_code = 'DEMO_STALL_REQUESTED')
          and (select count(*) from assignments x where x.job_id = j.id and x.provider_id = a.provider_id and x.state = 'ACCEPTED')
            >= coalesce((j.stall_scenario->>'afterPaid')::int, 1)
        returning a.id`;
      return { ...row!, interrupt: stopped.length > 0 };
    });
    if (!claimed) {
      reply.code(204);
      return;
    }
    const a = await assignmentCtx(ctx, claimed.id);
    await ctx.sql`update segments set state = 'PROCESSING', updated_at = now() where job_id = ${a.job_id} and idx = ${a.idx} and state in ('ASSIGNED', 'PROCESSING')`;
    const range = formatTimeRange(Number(a.core_start_sample) / 16, Number(a.core_end_sample) / 16);
    await ctx.sql`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message)
      values (${a.job_id}, 'assignment.claimed', ${a.idx}, ${a.attempt_nonce.toString()}, ${"provider:" + p.providerId}, ${`${a.provider_name} is transcribing ${range}.`})`;
    if (claimed.interrupt) await ctx.sql`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message)
      values (${a.job_id}, 'demo.interrupt', ${a.idx}, ${a.attempt_nonce.toString()}, 'demo',
        'Controlled interruption: our demo worker was told to stop answering. Its assignment will expire on Aevum and the section will be reassigned.')`;
    const [job] = await ctx.sql<{ language: string }[]>`select language from jobs where id = ${a.job_id}`;
    return {
      data: {
        assignmentId: a.id,
        leaseId: claimed.lease_id,
        interrupt: claimed.interrupt,
        chainId: ctx.cfg.AEVUM_CHAIN_ID,
        settlement: settlement(),
        jobId: a.chain_job_id,
        segmentIndex: a.idx,
        segmentId: a.segment_id,
        attemptNonce: a.attempt_nonce.toString(),
        quoteDigest: a.quote_digest,
        chainDeadline: Number(a.chain_deadline),
        clipSha256: a.clip_sha256,
        clipStartMs: Math.round(Number(a.context_start_sample) / 16),
        language: job!.language,
        clip: ctx.storage.sign(await clipKey(ctx, a.id), `assignment:${a.id}`),
      },
    };
  });

  app.post("/v1/provider/assignments/:id/heartbeat", async (req, reply) => {
    const p = requireProvider(req, "provider:work");
    const { leaseId } = z.object({ leaseId: z.string().uuid() }).strict().parse(req.body);
    const rows = await ctx.sql`update assignments set lease_until = least(now() + make_interval(secs => ${LEASE_SEC}), to_timestamp(chain_deadline)),
        last_heartbeat_at = now(), updated_at = now()
      where id = ${(req.params as { id: string }).id} and provider_id = ${p.providerId} and lease_id = ${leaseId} and state = 'CLAIMED'
        and chain_deadline > extract(epoch from now()) and failure_code is distinct from 'DEMO_STALL_REQUESTED'
      returning id`;
    if (!rows.length) throw new AppError("STALE_ASSIGNMENT", "This assignment is no longer active.");
    reply.code(204);
  });

  app.post("/v1/provider/assignments/:id/result", { bodyLimit: 8_000_000 }, async (req) => {
    const p = requireProvider(req, "provider:work");
    const body = resultBody.parse(req.body);
    const a = await assignmentCtx(ctx, (req.params as { id: string }).id);
    if (!a || a.provider_id !== p.providerId) throw new AppError("NOT_FOUND", "Assignment not found.");
    const nonce = BigInt(body.attemptNonce);
    const nowSec = Math.floor(Date.now() / 1000);

    // Fence: only the active attempt, before its chain deadline, holding the current lease, may deliver.
    const stale = nonce !== a.attempt_nonce || a.active_nonce !== nonce || nowSec >= Number(a.chain_deadline) || a.state !== "CLAIMED" || a.lease_id !== body.leaseId;
    if (stale) {
      const onChain = (await ctx.chain.readContract({ address: settlement(), abi: jobSettlementAbi, functionName: "getSegment", args: [a.chain_job_id as Hex, a.idx] })) as { nonce: bigint; state: number };
      const chainCheck = `On-chain attempt for segment ${a.idx} is ${onChain.nonce} (state ${["Unassigned", "Reserved", "Settled"][onChain.state]}); attempt ${nonce} can no longer settle.`;
      await ctx.sql`insert into late_results (assignment_id, attempt_nonce, reason, chain_check) values (${a.id}, ${nonce.toString()}, 'STALE_ASSIGNMENT', ${chainCheck})`;
      await ctx.sql`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message, data)
        values (${a.job_id}, 'result.late_refused', ${a.idx}, ${nonce.toString()}, ${"provider:" + p.providerId},
          ${`A late result from ${a.provider_name} was refused. Nothing was paid for it.`}, ${ctx.sql.json({ chainCheck, chainNonce: onChain.nonce.toString() })})`;
      throw new AppError("STALE_ASSIGNMENT", "This assignment is no longer active.", { expectedNonce: onChain.nonce.toString() });
    }

    const bytes = Buffer.from(body.resultBase64, "base64");
    if (`0x${sha256Hex(bytes)}` !== body.resultSha256) throw new AppError("VALIDATION_FAILED", "Result bytes do not match their digest.");
    const commitment = resultCommitment(body.resultSalt as Hex, body.resultSha256 as Hex, a.chain_job_id as Hex, a.idx, nonce);
    if (commitment !== body.resultCommitment) throw new AppError("VALIDATION_FAILED", "Result commitment does not match.");
    const validUntil = BigInt(body.resultValidUntil);
    const message = {
      jobId: a.chain_job_id as Hex,
      segmentIndex: a.idx,
      segmentId: a.segment_id as Hex,
      attemptNonce: nonce,
      quoteDigest: a.quote_digest as Hex,
      resultCommitment: commitment,
      resultValidUntil: validUntil,
    };
    const sigOk = await verifyTypedData({
      address: getAddress(a.result_signer_snapshot),
      domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, settlement()),
      types: { ProviderResult: cuewrightTypes.ProviderResult },
      primaryType: "ProviderResult",
      message,
      signature: body.signature as Hex,
    });
    if (!sigOk) throw new AppError("VALIDATION_FAILED", "The result signature does not match the assignment's result signer.");

    const parsed = structural(bytes, a);
    // Named by its content, so two deliveries racing for one attempt can never overwrite each other's file.
    const objectKey = `results/${a.id}/${body.resultSha256.slice(2)}.json`;
    const delivered = ctx.sql.begin(async (tx) => {
      // Whoever moves the attempt out of CLAIMED delivers; everyone else gets a conflict.
      const won = await tx`update assignments set state = ${parsed.errors.length ? "REJECTED" : "DELIVERED"}, failure_code = ${parsed.errors.length ? "STRUCTURAL" : null}, updated_at = now()
        where id = ${a.id} and state = 'CLAIMED' and lease_id = ${body.leaseId} and chain_deadline > extract(epoch from now()) returning id`;
      if (!won.length) throw new AppError("STATE_CONFLICT", "A result was already delivered for this attempt.");
      // Only the winning delivery publishes a file. A storage failure rolls back
      // the claim, leaving the worker free to retry the same signed result.
      await ctx.storage.putOnce(objectKey, bytes);
      const [r] = await tx<{ id: string }[]>`insert into results (assignment_id, result_sha256, result_salt, result_commitment, signature, result_valid_until,
          object_key, model_id, model_revision, language, worker_timings, state)
        values (${a.id}, ${body.resultSha256}, ${body.resultSalt}, ${commitment}, ${body.signature}, ${validUntil.toString()}, ${objectKey},
          ${parsed.modelId}, ${parsed.modelRevision}, ${parsed.language}, ${tx.json(parsed.timings)}, ${parsed.errors.length ? "REJECTED" : "RECEIVED"})
        on conflict (assignment_id) do nothing returning id`;
      if (!r) throw new AppError("STATE_CONFLICT", "A result was already delivered for this attempt.");
      await tx`update segments set state = ${parsed.errors.length ? "REJECTED" : "VALIDATING"}, updated_at = now() where job_id = ${a.job_id} and idx = ${a.idx}`;
      if (parsed.errors.length) {
        await tx`insert into validation_runs (result_id, policy_version, validator_id, structural_errors, decision, reason, ended_at)
          values (${r.id}, (select policy_json->>'version' from jobs where id = ${a.job_id}), 'api-structural', ${tx.json(parsed.errors)}, 'REJECT', 'Structural check failed', now())`;
        await tx`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message, data)
          values (${a.job_id}, 'result.rejected', ${a.idx}, ${nonce.toString()}, 'api', ${`This delivery was not accepted: ${parsed.errors[0]}. No payment was issued for this assignment.`}, ${tx.json({ errors: parsed.errors })})`;
      } else {
        const range = formatTimeRange(Number(a.core_start_sample) / 16, Number(a.core_end_sample) / 16);
        await tx`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message, data)
          values (${a.job_id}, 'result.delivered', ${a.idx}, ${nonce.toString()}, ${"provider:" + p.providerId},
            ${`Checking cue timing, coverage and speech output for ${range}.`}, ${tx.json({ inferenceMs: parsed.timings.inferenceMs })})`;
      }
    });
    // Do not unlink on a failed transaction: another delivery can still be committing
    // the same content. Recording retention removes the assignment's whole directory.
    await delivered;
    return { data: { accepted: parsed.errors.length === 0, errors: parsed.errors } };
  });

  app.post("/v1/provider/assignments/:id/release", async (req) => {
    const p = requireProvider(req, "provider:work");
    const body = z.object({ signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/), validUntil: z.string().regex(/^\d+$/) }).strict().parse(req.body);
    const a = await assignmentCtx(ctx, (req.params as { id: string }).id);
    if (!a || a.provider_id !== p.providerId) throw new AppError("NOT_FOUND", "Assignment not found.");
    const message = { jobId: a.chain_job_id as Hex, segmentIndex: a.idx, attemptNonce: a.attempt_nonce, quoteDigest: a.quote_digest as Hex, validUntil: BigInt(body.validUntil) };
    const ok = await verifyTypedData({
      address: getAddress(a.result_signer_snapshot),
      domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, settlement()),
      types: { Release: cuewrightTypes.Release },
      primaryType: "Release",
      message,
      signature: body.signature as Hex,
    });
    if (!ok) throw new AppError("VALIDATION_FAILED", "Invalid release signature.");
    await ctx.sql.begin(async (tx) => {
      // Never an attempt whose result was delivered and may still be paid.
      const won = await tx`update assignments a set state = 'RELEASE_PENDING', updated_at = now() from jobs j
        where a.id = ${a.id} and j.id = a.job_id and (a.state in ('ACTIVE', 'CLAIMED') or (${releasableIf(ctx)})) returning a.id`;
      if (!won.length) throw new AppError("STATE_CONFLICT", "This assignment can't be handed back now.");
      await tx`insert into outbox (kind, semantic_key, payload) values ('assignment.release', ${`release:${a.id}`}, ${tx.json({ assignmentId: a.id, signature: body.signature, validUntil: body.validUntil })})
        on conflict (semantic_key) do nothing`;
    });
    return { data: { status: "RELEASE_PENDING" } };
  });

  // ---- Provider owner console (wallet session of the provider owner) ----
  async function myProvider(req: Parameters<typeof requireUser>[0]) {
    const u = requireUser(req);
    const [prov] = await ctx.sql`select * from providers where owner_wallet = ${u.wallet!}`;
    if (!prov) throw new AppError("NOT_FOUND", "This wallet has no provider registration.");
    return prov;
  }

  app.get("/v1/provider/me", async (req) => {
    const prov = await myProvider(req);
    const instances = await ctx.sql`select worker_id, model_digest, hardware, software_version, capacity, status, last_seen_at from provider_instances where provider_id = ${prov.id}`;
    return { data: { ...prov, instances } };
  });

  app.patch("/v1/provider/me", async (req) => {
    const prov = await myProvider(req);
    const body = z.object({ paused: z.boolean() }).strict().parse(req.body);
    await ctx.sql`update providers set paused = ${body.paused}, updated_at = now(), version = version + 1 where id = ${prov.id}`;
    return { data: { paused: body.paused } };
  });

  app.get("/v1/provider/assignments", async (req) => {
    const prov = await myProvider(req);
    const rows = await ctx.sql`select a.id, a.state, a.attempt_nonce, a.amount_atomic, a.chain_deadline, a.created_at, s.idx, s.duration_ms, j.title, j.id as job_id
      from assignments a join segments s on s.id = a.segment_id join jobs j on j.id = a.job_id where a.provider_id = ${prov.id} order by a.created_at desc limit 100`;
    return { data: rows };
  });

  app.get("/v1/provider/earnings", async (req, reply) => {
    const prov = await myProvider(req);
    const rows = await ctx.sql<{ tx_hash: string; block_number: bigint; args: { jobId: string; index: string; nonce: string; amount: string }; observed_at: Date }[]>`
      select tx_hash, block_number, args, observed_at from chain_events where canonical and event_name = 'SegmentSettled' and args->>'payout' = ${prov.payout_wallet}
      order by block_number desc`;
    const items = rows.map((r) => ({ jobId: r.args.jobId, segmentIndex: Number(r.args.index), nonce: r.args.nonce, amountAtomic: r.args.amount, txHash: r.tx_hash, explorerUrl: explorerTx(r.tx_hash, ctx.cfg.AEVUM_EXPLORER_URL), block: r.block_number.toString(), at: r.observed_at }));
    const total = items.reduce((s, i) => s + BigInt(i.amountAtomic), 0n);
    if ((req.query as { format?: string }).format === "csv") {
      reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="cuewright-earnings.csv"`);
      return [csvRow(["chain_job_id", "segment", "attempt", "amount_atomic", "amount_tusd8", "tx_hash", "block"]), ...items.map((i) => csvRow([i.jobId, i.segmentIndex, i.nonce, i.amountAtomic, formatTusd8(i.amountAtomic, { unit: false }), i.txHash, i.block]))].join("\n") + "\n";
    }
    return { data: { payout: getAddress(prov.payout_wallet), totalAtomic: total.toString(), items } };
  });
}

export async function assignmentCtx(ctx: Ctx, id: string): Promise<AssignmentCtx> {
  const [a] = await ctx.sql<AssignmentCtx[]>`
    select a.id, a.job_id, a.provider_id, a.state, a.attempt_nonce, a.lease_id, a.chain_deadline, a.quote_digest, a.result_signer_snapshot,
      j.chain_job_id, s.idx, s.segment_id, s.active_nonce, s.core_start_sample, s.core_end_sample, s.context_start_sample, s.context_end_sample, s.clip_sha256,
      p.display_name as provider_name
    from assignments a join jobs j on j.id = a.job_id join segments s on s.id = a.segment_id join providers p on p.id = a.provider_id where a.id = ${id}`;
  if (!a) throw new AppError("NOT_FOUND", "Assignment not found.");
  return a;
}

async function clipKey(ctx: Ctx, assignmentId: string): Promise<string> {
  const [r] = await ctx.sql<{ clip_key: string }[]>`select s.clip_key from assignments a join segments s on s.id = a.segment_id where a.id = ${assignmentId}`;
  return r!.clip_key;
}

export const quoteMessage = (m: Record<string, string>) => ({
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
});

/** Hard structural rules (PRD §10.4). Text is data: nothing in it is ever executed or treated as authority. */
export function structural(bytes: Buffer, a: AssignmentCtx) {
  const errors: string[] = [];
  let r: Record<string, unknown> = {};
  try {
    r = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
  } catch {
    return { errors: ["result is not valid JSON"], modelId: "unknown", modelRevision: "unknown", language: "und", timings: { inferenceMs: 0 } };
  }
  const clipMs = Math.round(Number(a.context_end_sample - a.context_start_sample) / 16);
  if (r.schemaVersion !== 1) errors.push("unsupported schema version");
  if (r.jobId !== a.chain_job_id || Number(r.segmentIndex) !== a.idx || r.segmentId !== a.segment_id || String(r.attemptNonce) !== a.attempt_nonce.toString()) {
    errors.push("result is bound to a different job, segment or attempt");
  }
  if (r.clipSha256 !== a.clip_sha256) errors.push("result was produced for different audio");
  const words = Array.isArray(r.words) ? (r.words as { startMs: unknown; endMs: unknown; text: unknown; confidence?: unknown }[]) : null;
  if (!words) errors.push("words missing");
  let prevStart = -1;
  for (const w of words ?? []) {
    const s = Number(w.startMs);
    const e = Number(w.endMs);
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || e > clipMs + 50) {
      errors.push("word timestamps outside the clip");
      break;
    }
    if (s < prevStart) {
      errors.push("words out of order");
      break;
    }
    prevStart = s;
    if (typeof w.text !== "string" || w.text.length > 200 || /[\u0000-\u0009\u000b-\u001f]/.test(w.text)) {
      errors.push("word text is malformed");
      break;
    }
    if (w.confidence !== undefined && !(typeof w.confidence === "number" && w.confidence >= 0 && w.confidence <= 1)) {
      errors.push("confidence must be within [0, 1]");
      break;
    }
  }
  const model = (r.model ?? {}) as { id?: string; revision?: string };
  const timings = (r.workerTimings ?? {}) as { inferenceMs?: number };
  return {
    errors,
    modelId: String(model.id ?? "unknown").slice(0, 100),
    modelRevision: String(model.revision ?? "unknown").slice(0, 100),
    language: String(r.language ?? "und").slice(0, 8),
    timings: { inferenceMs: Number(timings.inferenceMs ?? 0) },
  };
}
