import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getAddress, verifyTypedData, type Hex } from "viem";
import { appDomain, cuewrightTypes } from "@cuewright/aevum";
import { AppError, formatTimeRange } from "@cuewright/shared";
import type { Ctx } from "../context.ts";
import { requireService } from "../auth.ts";

const decisionBody = z
  .object({
    decision: z.enum(["ACCEPT", "REVIEW", "REJECT"]),
    reason: z.string().max(300),
    metrics: z.record(z.string(), z.union([z.number(), z.string(), z.null()])),
    structuralErrors: z.array(z.string().max(200)).max(20),
    acceptance: z
      .object({ message: z.record(z.string(), z.union([z.string(), z.number()])), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) })
      .strict()
      .optional(),
  })
  .strict();

/** The verifier is a separate service with its own key, chosen by the buyer through the mandate. */
export function registerVerifierRoutes(app: FastifyInstance, ctx: Ctx) {
  app.post("/v1/verifier/claim", async (req, reply) => {
    requireService(req, "verifier");
    await ctx.sql`insert into service_heartbeats (name) values ('verifier') on conflict (name) do update set seen_at = now()
      where service_heartbeats.seen_at < now() - interval '5 seconds'`;
    const task = await ctx.sql.begin(async (tx) => {
      const [r] = await tx<{ id: string; review_approved: boolean }[]>`
        select r.id, exists(select 1 from reviews v where v.result_id = r.id and v.decision = 'APPROVE') as review_approved
        from results r join assignments a on a.id = r.assignment_id join jobs j on j.id = a.job_id
        where j.status in ('ACTIVE', 'REVIEW_REQUIRED', 'PAUSED') and a.state = 'DELIVERED'
          and (r.state = 'RECEIVED'
            -- Claimed by a verifier that stopped before deciding (a restart, a lost response): hand it out again.
            or (r.state = 'VALIDATING' and not exists(select 1 from validation_runs x where x.result_id = r.id and x.started_at > now() - interval '30 seconds'))
            or (r.state = 'REVIEW' and exists(select 1 from reviews v where v.result_id = r.id and v.decision = 'APPROVE')
               and not exists(select 1 from acceptances c where c.result_id = r.id)))
          and a.chain_deadline > extract(epoch from now()) + 3
        order by r.received_at for update of r skip locked limit 1`;
      if (!r) return null;
      await tx`update results set state = 'VALIDATING' where id = ${r.id}`;
      const [run] = await tx<{ id: string }[]>`insert into validation_runs (result_id, policy_version, validator_id) values (${r.id}, (select j.policy_json->>'version' from results x join assignments a on a.id = x.assignment_id join jobs j on j.id = a.job_id where x.id = ${r.id}), 'verifier') returning id`;
      return { resultId: r.id, runId: run!.id, reviewApproved: r.review_approved };
    });
    if (!task) {
      reply.code(204);
      return;
    }
    const [d] = await ctx.sql<Record<string, string | number | bigint>[]>`
      select r.object_key, r.result_commitment, r.result_sha256, r.result_salt, a.attempt_nonce, a.quote_digest, a.amount_atomic, a.payout_wallet_snapshot, a.chain_deadline,
        j.chain_job_id, j.policy_hash, j.policy_json, j.language, j.quality_profile, s.idx, s.segment_id, s.clip_key, s.clip_sha256,
        s.context_start_sample, s.context_end_sample
      from results r join assignments a on a.id = r.assignment_id join jobs j on j.id = a.job_id join segments s on s.id = a.segment_id
      where r.id = ${task.resultId}`;
    return {
      data: {
        ...task,
        chainId: ctx.cfg.AEVUM_CHAIN_ID,
        settlement: getAddress(ctx.cfg.SETTLEMENT_ADDRESS),
        domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, getAddress(ctx.cfg.SETTLEMENT_ADDRESS)),
        profile: d!.quality_profile,
        policy: d!.policy_json,
        language: d!.language,
        clip: ctx.storage.sign(String(d!.clip_key), `verifier:${task.resultId}`),
        clipSha256: d!.clip_sha256,
        result: ctx.storage.sign(String(d!.object_key), `verifier:${task.resultId}`),
        expected: {
          jobId: d!.chain_job_id,
          segmentIndex: Number(d!.idx),
          segmentId: d!.segment_id,
          attemptNonce: String(d!.attempt_nonce),
          quoteDigest: d!.quote_digest,
          resultCommitment: d!.result_commitment,
          resultSha256: d!.result_sha256,
          resultSalt: d!.result_salt,
          policyHash: d!.policy_hash,
          amount: String(d!.amount_atomic),
          payout: getAddress(String(d!.payout_wallet_snapshot)),
          chainDeadline: Number(d!.chain_deadline),
        },
      },
    };
  });

  app.post("/v1/verifier/results/:id/decision", async (req) => {
    requireService(req, "verifier");
    const id = (req.params as { id: string }).id;
    const body = decisionBody.parse(req.body);
    const [d] = await ctx.sql<{ assignment_id: string; job_id: string; idx: number; attempt_nonce: bigint; state: string; profile: string; reviewed: boolean; a_state: string; job_status: string; core_start_sample: bigint; core_end_sample: bigint }[]>`
      select a.id as assignment_id, a.job_id, s.idx, a.attempt_nonce, r.state, a.state as a_state, j.status as job_status, j.quality_profile as profile, s.core_start_sample, s.core_end_sample,
        exists(select 1 from reviews v where v.result_id = r.id and v.decision = 'APPROVE') as reviewed
      from results r join assignments a on a.id = r.assignment_id join segments s on s.id = a.segment_id join jobs j on j.id = a.job_id where r.id = ${id}`;
    if (!d || d.state !== "VALIDATING" || d.a_state !== "DELIVERED" || ["COMPLETE", "EXPIRED", "CANCELLED"].includes(d.job_status)) throw new AppError("STATE_CONFLICT", "This result is not being validated.");
    // Reviewed profile: the verifier may only sign after a human approved the original delivered result.
    const decision = body.decision === "ACCEPT" && d.profile === "reviewed" && !d.reviewed ? "REVIEW" : body.decision;
    const range = formatTimeRange(Number(d.core_start_sample) / 16, Number(d.core_end_sample) / 16);
    let acceptanceDigest: Hex | null = null;
    if (decision === "ACCEPT") {
      if (!body.acceptance) throw new AppError("VALIDATION_FAILED", "An acceptance signature is required to accept.");
      const m = body.acceptance.message;
      const message = {
        jobId: m.jobId as Hex,
        segmentIndex: Number(m.segmentIndex),
        segmentId: m.segmentId as Hex,
        attemptNonce: BigInt(m.attemptNonce!),
        quoteDigest: m.quoteDigest as Hex,
        resultCommitment: m.resultCommitment as Hex,
        policyHash: m.policyHash as Hex,
        amount: BigInt(m.amount!),
        payout: getAddress(String(m.payout)),
        sessionEpoch: BigInt(m.sessionEpoch!),
        validUntil: BigInt(m.validUntil!),
      };
      const ok = await verifyTypedData({
        address: getAddress(ctx.cfg.VERIFIER_ADDRESS),
        domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, getAddress(ctx.cfg.SETTLEMENT_ADDRESS)),
        types: { Acceptance: cuewrightTypes.Acceptance },
        primaryType: "Acceptance",
        message,
        signature: body.acceptance.signature as Hex,
      });
      if (!ok) throw new AppError("VALIDATION_FAILED", "Acceptance is not signed by the designated verifier.");
      const { hashTypedData } = await import("viem");
      acceptanceDigest = hashTypedData({
        domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, getAddress(ctx.cfg.SETTLEMENT_ADDRESS)),
        types: { Acceptance: cuewrightTypes.Acceptance },
        primaryType: "Acceptance",
        message,
      });
    }
    await ctx.sql.begin(async (tx) => {
      await tx`update validation_runs set structural_errors = ${tx.json(body.structuralErrors)}, metrics = ${tx.json(body.metrics)}, decision = ${decision},
          reason = ${body.reason}, verifier_wallet = ${ctx.cfg.VERIFIER_ADDRESS.toLowerCase()}, ended_at = now()
        where result_id = ${id} and ended_at is null`;
      const resultState = decision === "ACCEPT" ? "ACCEPTED" : decision === "REVIEW" ? "REVIEW" : "REJECTED";
      const won = await tx`update results set state = ${resultState} where id = ${id} and state = 'VALIDATING' returning id`;
      if (!won.length) throw new AppError("STATE_CONFLICT", "This result was already decided.");
      const segState = decision === "ACCEPT" ? "ACCEPTANCE_READY" : decision === "REVIEW" ? "REVIEW_REQUIRED" : "REJECTED";
      await tx`update segments set state = ${segState}, updated_at = now() where job_id = ${d.job_id} and idx = ${d.idx}`;
      if (decision === "ACCEPT") {
        await tx`insert into acceptances (result_id, typed_message, digest, signature, verifier_wallet)
          values (${id}, ${tx.json(body.acceptance!.message)}, ${acceptanceDigest!.toLowerCase()}, ${body.acceptance!.signature}, ${ctx.cfg.VERIFIER_ADDRESS.toLowerCase()})`;
        await tx`insert into outbox (kind, semantic_key, payload) values ('segment.settle', ${`settle:${id}`}, ${tx.json({ resultId: id })})`;
        await tx`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message, data)
          values (${d.job_id}, 'segment.accepted', ${d.idx}, ${d.attempt_nonce.toString()}, 'verifier',
            ${"Segment accepted for payment. Waiting for Aevum confirmation."}, ${tx.json({ metrics: body.metrics, reason: body.reason })})`;
      } else if (decision === "REVIEW") {
        await tx`update jobs set status = 'REVIEW_REQUIRED' where id = ${d.job_id} and status = 'ACTIVE'`;
        await tx`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message, data)
          values (${d.job_id}, 'segment.review_required', ${d.idx}, ${d.attempt_nonce.toString()}, 'verifier',
            ${`Check ${range}. ${body.reason}`}, ${tx.json({ metrics: body.metrics })})`;
      } else {
        await tx`update assignments set state = 'REJECTED', failure_code = 'VERIFIER_REJECTED' where id = ${d.assignment_id}`;
        await tx`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message, data)
          values (${d.job_id}, 'segment.rejected', ${d.idx}, ${d.attempt_nonce.toString()}, 'verifier',
            ${`This delivery was not accepted: ${body.reason}. No payment was issued for this assignment.`}, ${tx.json({ metrics: body.metrics })})`;
      }
    });
    return { data: { decision } };
  });
}
