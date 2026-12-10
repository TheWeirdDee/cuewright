import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getAddress, parseEventLogs, type Hex } from "viem";
import { ENTRYPOINT_V07, jobSettlementAbi, scopedAccountAbi } from "@cuewright/aevum";
import { csvRow } from "@cuewright/captions";
import { AppError, formatTusd8, parseAtomic, uuid } from "@cuewright/shared";
import type { Ctx } from "../context.ts";
import { requireDrafter, requireUser, requireWorkspace } from "../auth.ts";
import { deleteMediaRecords } from "@cuewright/db";
import { createJob, deserializeMandate, fundingIntent, refreshMandate, verifyFundingSignatures } from "../jobs.ts";
import { jobSnapshot, receiptsFor } from "../snapshot.ts";
import { withIdempotency } from "../idempotency.ts";

export interface SampleInfo {
  id: string;
  title: string;
  fileName: string;
  durationMs: number;
  sha256: string;
  license: string;
  attribution: string;
  sourceUrl: string;
  language: string;
  referenceText: string;
}

export async function loadSamples(ctx: Ctx): Promise<SampleInfo[]> {
  const index = JSON.parse(await readFile(join(ctx.cfg.SAMPLES_DIR, "index.json"), "utf8")) as { samples: string[] };
  return Promise.all(index.samples.map(async (id) => JSON.parse(await readFile(join(ctx.cfg.SAMPLES_DIR, `${id}.json`), "utf8")) as SampleInfo));
}

/** Copy a consented, pre-segmented sample into a tenant's private storage. Real media, real manifest. */
export async function importSample(ctx: Ctx, workspaceId: string, userId: string, sampleId: string): Promise<string> {
  const sample = (await loadSamples(ctx)).find((s) => s.id === sampleId);
  if (!sample) throw new AppError("NOT_FOUND", "That sample doesn't exist.");
  const prepared = join(ctx.cfg.SAMPLES_DIR, "prepared", sample.id);
  const manifest = JSON.parse(await readFile(join(prepared, "manifest.json"), "utf8")) as { segments: { clip_file: string }[]; durationMs: number };
  const mediaId = uuid();
  const dir = ctx.storage.path(`media/${mediaId}`);
  await mkdir(dir, { recursive: true });
  for (const f of ["manifest.json", "waveform.json", "normalized.wav", ...manifest.segments.map((s) => s.clip_file)]) {
    await copyFile(join(prepared, f), join(dir, f));
  }
  await copyFile(join(ctx.cfg.SAMPLES_DIR, sample.fileName), join(dir, "original"));
  await ctx.sql`insert into media (id, workspace_id, owner_user_id, file_name, object_key, sha256, size_bytes, mime, codec, duration_ms, sample_rate,
      audio_track, waveform_key, source_id, source_url, source_license, source_attribution, rights_ack_at, status, retention_at)
    values (${mediaId}, ${workspaceId}, ${userId}, ${sample.fileName}, ${`media/${mediaId}/original`}, ${sample.sha256},
      ${await ctx.storage.size(`media/${mediaId}/original`)}, 'audio/wav', 'pcm_s16le', ${manifest.durationMs}, 16000, 0,
      ${`media/${mediaId}/waveform.json`}, ${sample.id}, ${sample.sourceUrl}, ${sample.license}, ${sample.attribution}, now(), 'READY',
      now() + interval '7 days')`;
  return mediaId;
}

const createJobBody = z
  .object({
    mediaId: z.string().uuid(),
    language: z.string().regex(/^[a-z]{2}$/).default("en"),
    profile: z.enum(["standard", "reviewed"]).default("standard"),
    capAtomic: z.string().regex(/^\d+$/),
    providerIds: z.array(z.string().uuid()).min(1).max(8),
    deadlineMinutes: z.number().int().min(10).max(24 * 60).default(60),
    /** Fund from a ScopedAccount the signed-in wallet owns (ERC-4337). The account becomes the job owner on chain. */
    ownerAccount: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  })
  .strict();

/** Per-workspace ceilings, so one account can't fill the volume or the media queue. */
const MAX_VERIFYING = 2;
const MAX_STORED_BYTES = 2 * 1024 ** 3;

const fundBody = z
  .object({
    ownerSignature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
    tokenSignature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  })
  .strict();

/** The account must be a ScopedAccount bound to this deployment's JobSettlement and owned by the signed-in wallet. */
async function checkOwnedAccount(ctx: Ctx, account: string, wallet: string): Promise<string> {
  const read = (functionName: "owner" | "settlement" | "entryPoint") =>
    ctx.chain.readContract({ address: getAddress(account), abi: scopedAccountAbi, functionName }).then((v) => getAddress(v as string)).catch(() => null);
  const [owner, settlement, entryPoint] = await Promise.all([read("owner"), read("settlement"), read("entryPoint")]);
  if (!owner || owner !== getAddress(wallet)) throw new AppError("FORBIDDEN", "That smart account isn't owned by your wallet.");
  if (settlement !== getAddress(ctx.cfg.SETTLEMENT_ADDRESS) || entryPoint !== ENTRYPOINT_V07) throw new AppError("VALIDATION_FAILED", "That smart account isn't bound to Cuewright's settlement contract.");
  return getAddress(account);
}

export function registerBuyerRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/v1/samples", async () => ({
    data: (await loadSamples(ctx)).map(({ referenceText: _r, ...s }) => s),
  }));

  app.post("/v1/samples/:id/import", { config: { rateLimit: "upload" } }, async (req) => {
    const p = await requireDrafter(ctx, req);
    const mediaId = await importSample(ctx, p.workspaceId, p.userId, (req.params as { id: string }).id);
    return { data: { mediaId } };
  });

  // Direct private upload: raw body, size-capped while streaming, verified asynchronously by the media worker.
  app.post("/v1/uploads", { bodyLimit: ctx.cfg.MAX_UPLOAD_BYTES, config: { rateLimit: "upload" } }, async (req, reply) => {
    const p = requireUser(req);
    if (p.isDemo) throw new AppError("FORBIDDEN", "The demo uses a licensed sample. Connect a wallet to upload your own recording.");
    const [held] = await ctx.sql<{ verifying: number; bytes: string }[]>`
      select count(*) filter (where status = 'VERIFYING')::int as verifying, coalesce(sum(size_bytes) filter (where status in ('VERIFYING', 'READY')), 0)::text as bytes
      from media where workspace_id = ${p.workspaceId}`;
    if (held && held.verifying >= MAX_VERIFYING) throw new AppError("RATE_LIMITED", "Your earlier uploads are still being checked. Wait for them to finish, then try again.");
    const announced = Number(req.headers["content-length"] ?? 0) || 0;
    if (held && Number(held.bytes) + announced > MAX_STORED_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", "Your workspace is out of storage (2 GB). Delete a recording you no longer need, then try again.");
    const fileName = String(req.headers["x-file-name"] ?? "").slice(0, 200);
    if (!fileName || /[\\/]/.test(fileName)) throw new AppError("BAD_REQUEST", "A file name is required.");
    if (req.headers["x-rights-ack"] !== "true") throw new AppError("VALIDATION_FAILED", "Confirm you have permission to process this recording.");
    const body = req.body as Readable | undefined;
    if (!body || typeof (body as Readable).pipe !== "function") throw new AppError("UNSUPPORTED_MEDIA", "Send the file as raw bytes.");
    const mediaId = uuid();
    const hash = createHash("sha256");
    let size: number;
    try {
      size = await ctx.storage.putStream(`media/${mediaId}/original`, body, ctx.cfg.MAX_UPLOAD_BYTES, (c) => hash.update(c));
    } catch (e) {
      await ctx.storage.remove(`media/${mediaId}`);
      if (e instanceof Error && e.message === "PAYLOAD_TOO_LARGE") throw new AppError("PAYLOAD_TOO_LARGE", "This file is too large.");
      throw e;
    }
    if (size === 0) {
      await ctx.storage.remove(`media/${mediaId}`);
      throw new AppError("BAD_REQUEST", "The file is empty.");
    }
    const digest = hash.digest("hex");
    await ctx.sql.begin(async (tx) => {
      await tx`insert into media (id, workspace_id, owner_user_id, file_name, object_key, sha256, size_bytes, mime, rights_ack_at, status, retention_at)
        values (${mediaId}, ${p.workspaceId}, ${p.userId}, ${fileName}, ${`media/${mediaId}/original`}, ${digest}, ${size},
          ${String(req.headers["content-type"] ?? "application/octet-stream")}, now(), 'VERIFYING', now() + interval '7 days')`;
      await tx`insert into outbox (kind, semantic_key, payload) values ('media.process', ${`media.process:${mediaId}`}, ${tx.json({ mediaId })})`;
    });
    reply.code(202);
    return { data: { mediaId, status: "VERIFYING" } };
  });

  app.get("/v1/media/:id", async (req) => {
    const p = requireWorkspace(req, "jobs:read");
    const [m] = await ctx.sql`select id, file_name, status, reject_reason, duration_ms, size_bytes, source_id, source_attribution, source_license, retention_at, created_at
      from media where id = ${(req.params as { id: string }).id} and workspace_id = ${p.workspaceId}`;
    if (!m) throw new AppError("NOT_FOUND", "That recording doesn't exist.");
    let segments: unknown[] = [];
    if (m.status === "READY") {
      const manifest = JSON.parse((await ctx.storage.get(`media/${m.id}/manifest.json`)).toString()) as { segments: { index: number; core_start: number; core_end: number }[] };
      segments = manifest.segments.map((s) => ({ index: s.index, startMs: Math.round(s.core_start / 16), endMs: Math.round(s.core_end / 16) }));
    }
    return { data: { ...m, segments } };
  });

  app.get("/v1/media/:id/waveform", async (req) => {
    const p = requireWorkspace(req, "jobs:read");
    const [m] = await ctx.sql<{ id: string }[]>`select id from media where id = ${(req.params as { id: string }).id} and workspace_id = ${p.workspaceId} and status = 'READY'`;
    if (!m) throw new AppError("NOT_FOUND", "That recording doesn't exist.");
    return { data: JSON.parse((await ctx.storage.get(`media/${m.id}/waveform.json`)).toString()) };
  });

  app.get("/v1/media/:id/audio-url", async (req) => {
    const p = requireWorkspace(req, "jobs:read");
    const [m] = await ctx.sql<{ id: string }[]>`select id from media where id = ${(req.params as { id: string }).id} and workspace_id = ${p.workspaceId} and status = 'READY'`;
    if (!m) throw new AppError("NOT_FOUND", "That recording doesn't exist.");
    return { data: ctx.storage.sign(`media/${m.id}/normalized.wav`, `ws:${p.workspaceId}`, 900) };
  });

  app.post("/v1/jobs", async (req, reply) => {
    const p = await requireDrafter(ctx, req);
    return withIdempotency(ctx, req, reply, `user:${p.userId}`, async () => {
      const body = createJobBody.parse(req.body);
      const ownerWallet = body.ownerAccount ? await checkOwnedAccount(ctx, body.ownerAccount, p.wallet) : p.wallet;
      const res = await createJob(ctx, {
        workspaceId: p.workspaceId,
        userId: p.userId,
        mediaId: body.mediaId,
        ownerWallet,
        language: body.language,
        profile: body.profile,
        capAtomic: parseAtomic(body.capAtomic),
        providerIds: body.providerIds,
        // A reviewed job waits for the owner after each check, so its assignments stay open long enough to approve.
        assignmentTtlSec: body.profile === "reviewed" ? 600 : 120,
        deadlineMinutes: body.deadlineMinutes,
      });
      const approveUrl = `${ctx.cfg.APP_URL.replace(/\/$/, "")}/app/jobs/${res.id}/approve`;
      return { status: 201, body: { data: { jobId: res.id, chainJobId: res.chainJobId, estimateAtomic: res.estimateAtomic.toString(), segments: res.segments, approveUrl } } };
    });
  });

  app.get("/v1/jobs", async (req) => {
    const p = requireWorkspace(req, "jobs:read");
    const q = req.query as { status?: string; search?: string; cursor?: string; limit?: string };
    const limit = Math.min(Number(q.limit ?? 25) || 25, 100);
    const before = q.cursor ? new Date(Buffer.from(q.cursor, "base64url").toString()) : new Date("9999-01-01");
    const rows = await ctx.sql`select id, title, status, cap_atomic, created_at,
        (select paid from chain_jobs c where c.chain_job_id = j.chain_job_id) as paid_atomic,
        (select count(*) from segments s where s.job_id = j.id) as segments,
        (select count(*) from segments s where s.job_id = j.id and s.state = 'SETTLED') as settled
      from jobs j where workspace_id = ${p.workspaceId} and created_at < ${before}
        ${q.status ? ctx.sql`and status = ${q.status}` : ctx.sql``}
        ${q.search ? ctx.sql`and title ilike ${"%" + q.search.replace(/[%_]/g, "") + "%"}` : ctx.sql``}
      order by created_at desc limit ${limit + 1}`;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1] as { created_at: Date } | undefined;
    return { data: page, nextCursor: rows.length > limit && last ? Buffer.from(last.created_at.toISOString()).toString("base64url") : null };
  });

  async function ownedJob(req: Parameters<typeof requireWorkspace>[0], scope: "jobs:read" | "jobs:write") {
    const p = requireWorkspace(req, scope);
    const [job] = await ctx.sql<{ id: string; workspace_id: string; status: string; mandate_json: Record<string, unknown>; title: string; provider_ids: string[]; chain_job_id: string; demo_session_id: string | null }[]>`
      select id, workspace_id, status, mandate_json, title, provider_ids, chain_job_id, demo_session_id from jobs
      where id = ${(req.params as { id: string }).id} and workspace_id = ${p.workspaceId}`;
    if (!job) throw new AppError("NOT_FOUND", "That job doesn't exist.");
    return { p, job };
  }

  app.get("/v1/jobs/:id", async (req) => {
    const { job } = await ownedJob(req, "jobs:read");
    return { data: await jobSnapshot(ctx, job.id) };
  });

  app.get("/v1/jobs/:id/waveform", async (req) => {
    const { job } = await ownedJob(req, "jobs:read");
    const [m] = await ctx.sql<{ waveform_key: string | null }[]>`select m.waveform_key from jobs j join media m on m.id = j.media_id where j.id = ${job.id}`;
    if (!m?.waveform_key) throw new AppError("NOT_FOUND", "No waveform for this recording.");
    return { data: JSON.parse((await ctx.storage.get(m.waveform_key)).toString("utf8")) };
  });

  app.get("/v1/jobs/:id/events", async (req) => {
    const { job } = await ownedJob(req, "jobs:read");
    const after = Number((req.query as { after?: string }).after ?? 0) || 0;
    const rows = await ctx.sql`select seq, type, segment_idx, attempt_nonce, actor, message, data, tx_hash, created_at from job_events
      where job_id = ${job.id} and seq > ${after} order by seq limit 200`;
    return { data: rows };
  });

  // Server-sent events with resumable Last-Event-ID; clients may poll /events instead.
  app.get("/v1/jobs/:id/stream", async (req, reply) => {
    const { job } = await ownedJob(req, "jobs:read");
    let last = Number(req.headers["last-event-id"] ?? 0) || 0;
    reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    let open = true;
    req.raw.on("close", () => (open = false));
    while (open) {
      const rows = await ctx.sql<{ seq: bigint }[]>`select seq, type, segment_idx, attempt_nonce, message, data, tx_hash, created_at from job_events where job_id = ${job.id} and seq > ${last} order by seq limit 100`;
      for (const r of rows) {
        last = Number(r.seq);
        reply.raw.write(`id: ${last}\nevent: job\ndata: ${JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}\n\n`);
      }
      if (!rows.length) reply.raw.write(`: keepalive\n\n`);
      await new Promise((r) => setTimeout(r, 1500));
    }
    return reply;
  });

  app.post("/v1/jobs/:id/funding-intent", async (req) => {
    const { job } = await ownedJob(req, "jobs:read");
    let mandate = deserializeMandate(job.mandate_json);
    if (job.status === "QUOTED") mandate = await refreshMandate(ctx, job.id, mandate);
    const providers = await ctx.sql<{ display_name: string }[]>`select display_name from providers where id = any(${job.provider_ids}) order by slug`;
    const segs = await ctx.sql<{ n: number }[]>`select count(*)::int as n from segments where job_id = ${job.id}`;
    return { data: fundingIntent(ctx, mandate, { fileName: job.title, providers: providers.map((x) => x.display_name), segments: segs[0]!.n }) };
  });

  // A job funded on chain by someone other than the relayer (a smart account's UserOp, or the owner's own transaction).
  // Only chain state decides: the job must be open on JobSettlement for this mandate's owner, with the full cap escrowed.
  app.post("/v1/jobs/:id/confirm-funding", async (req) => {
    const { job } = await ownedJob(req, "jobs:read");
    const body = z.object({ txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict().parse(req.body);
    if (!["QUOTED", "FUNDING_PENDING"].includes(job.status)) return { data: { status: job.status } };
    const mandate = deserializeMandate(job.mandate_json);
    const receipt = await ctx.chain.getTransactionReceipt({ hash: body.txHash as Hex }).catch(() => null);
    if (!receipt || receipt.status !== "success") throw new AppError("STATE_CONFLICT", "That transaction hasn't succeeded on Aevum yet. Try again once it's confirmed.");
    const funded = parseEventLogs({ abi: jobSettlementAbi, logs: receipt.logs, eventName: "JobFunded" })
      .some((l) => getAddress(l.address) === getAddress(ctx.cfg.SETTLEMENT_ADDRESS) && (l.args as { jobId: string }).jobId.toLowerCase() === job.chain_job_id.toLowerCase());
    if (!funded) throw new AppError("VALIDATION_FAILED", "That transaction didn't fund this job.");
    const onchain = (await ctx.chain.readContract({ address: getAddress(ctx.cfg.SETTLEMENT_ADDRESS), abi: jobSettlementAbi, functionName: "getJob", args: [job.chain_job_id as Hex] })) as { owner: string; agent: string; verifier: string; manifestRoot: string; providerRoot: string; policyHash: string; funded: bigint; state: number };
    const sameTerms = (["owner", "agent", "verifier", "manifestRoot", "providerRoot", "policyHash"] as const)
      .every((k) => onchain[k].toLowerCase() === mandate[k].toLowerCase());
    if (onchain.state !== 1 || !sameTerms || onchain.funded !== BigInt(mandate.cap)) {
      throw new AppError("STATE_CONFLICT", "The job on chain doesn't match this mandate.");
    }
    const upd = await ctx.sql`update jobs set status = 'ACTIVE', version = version + 1 where id = ${job.id} and status in ('QUOTED', 'FUNDING_PENDING') returning id`;
    if (upd.length) {
      await ctx.sql`insert into job_events (job_id, type, actor, message, tx_hash) values (${job.id}, 'job.funded', 'owner',
        ${`Funded on Aevum from ${getAddress(mandate.owner)}. Workers are paid only for accepted segments.`}, ${body.txHash})`;
      await ctx.sql`insert into outbox (kind, semantic_key, payload) values ('job.tick', ${`job.tick:${job.id}:${Date.now()}`}, ${ctx.sql.json({ jobId: job.id })})`;
    }
    return { data: { status: "ACTIVE" } };
  });

  app.post("/v1/jobs/:id/fund", async (req, reply) => {
    const { p, job } = await ownedJob(req, "jobs:write");
    if (p.kind !== "user") throw new AppError("FORBIDDEN", "Only the owner's wallet session can fund a job.");
    return withIdempotency(ctx, req, reply, `user:${p.userId}`, async () => {
      const body = fundBody.parse(req.body);
      const mandate = deserializeMandate(job.mandate_json);
      if (mandate.owner.toLowerCase() !== p.wallet) throw new AppError("FORBIDDEN", "Only the job owner can fund it.");
      if (Number(mandate.mandateExpiry) <= Date.now() / 1000) throw new AppError("QUOTE_EXPIRED", "This approval expired before it was sent. Nothing was spent. Review the job again to get a fresh one.");
      if (!(await verifyFundingSignatures(ctx, mandate, body.ownerSignature as Hex, body.tokenSignature as Hex))) {
        throw new AppError("VALIDATION_FAILED", "Those signatures don't match this job. Nothing was spent.");
      }
      await queueFunding(ctx, job.id, body.ownerSignature as Hex, body.tokenSignature as Hex);
      return { status: 202, body: { data: { status: "FUNDING_PENDING" } } };
    });
  });

  app.post("/v1/jobs/:id/pause", async (req) => {
    const { job } = await ownedJob(req, "jobs:write");
    const upd = await ctx.sql`update jobs set status = 'PAUSED', pause_reason = 'owner', version = version + 1 where id = ${job.id} and status in ('FUNDED', 'ACTIVE', 'REVIEW_REQUIRED') returning id`;
    if (!upd.length) {
      if (job.status === "PAUSED") return { data: { status: "PAUSED" } };
      throw new AppError("STATE_CONFLICT", "Only a job that's running can be paused.");
    }
    await ctx.sql`insert into job_events (job_id, type, actor, message) values (${job.id}, 'job.paused', 'owner', 'New assignments are paused. Work already in progress may still finish.')`;
    return { data: { status: "PAUSED" } };
  });

  app.post("/v1/jobs/:id/resume", async (req) => {
    const { job } = await ownedJob(req, "jobs:write");
    // A section still waiting for the owner's decision keeps the job in review after it resumes.
    const upd = await ctx.sql<{ status: string }[]>`update jobs j set status = case when exists (select 1 from segments s where s.job_id = j.id and s.state = 'REVIEW_REQUIRED') then 'REVIEW_REQUIRED' else 'ACTIVE' end,
        pause_reason = null, version = version + 1
      where j.id = ${job.id} and j.status = 'PAUSED' and coalesce(j.pause_reason, '') <> 'agent_revoked' returning j.status`;
    if (!upd.length) {
      if (job.status === "ACTIVE" || job.status === "REVIEW_REQUIRED") return { data: { status: job.status } };
      throw new AppError("STATE_CONFLICT", job.status === "PAUSED" ? "You revoked the agent on Aevum, so this job can't resume. Cancel it to get the unused budget back." : "Only a paused job can be resumed.");
    }
    await ctx.sql`insert into job_events (job_id, type, actor, message) values (${job.id}, 'job.resumed', 'owner', 'The job is running again.')`;
    return { data: { status: upd[0]!.status } };
  });

  // Owner-only chain actions: return exact calldata for the owner's wallet. Demo jobs are signed by the
  // labelled server-held test wallet through the demo routes instead.
  app.post("/v1/jobs/:id/owner-action-intent", async (req) => {
    const { job } = await ownedJob(req, "jobs:write");
    const action = z.object({ action: z.enum(["cancel", "revoke"]) }).strict().parse(req.body).action;
    const { encodeFunctionData } = await import("viem");
    const { jobSettlementAbi } = await import("@cuewright/aevum");
    return {
      data: {
        to: getAddress(ctx.cfg.SETTLEMENT_ADDRESS),
        data: encodeFunctionData({ abi: jobSettlementAbi, functionName: action, args: [job.chain_job_id as Hex] }),
        chainId: ctx.cfg.AEVUM_CHAIN_ID,
        explanation:
          action === "cancel"
            ? "Cancel unfinished work and refund the unused budget to your wallet. Confirmed provider payments remain paid."
            : "Revoke the agent on Aevum. New delegated actions stop once confirmed. A transaction ordered before revocation may still complete.",
      },
    };
  });

  app.post("/v1/jobs/:id/owner-action", async (req) => {
    const { job } = await ownedJob(req, "jobs:write");
    const { txHash } = z.object({ txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict().parse(req.body);
    // Verify the submitted transaction really is the owner's call on this job before recording it.
    const tx = await ctx.chain.getTransaction({ hash: txHash as Hex }).catch(() => null);
    if (!tx || tx.to?.toLowerCase() !== ctx.cfg.SETTLEMENT_ADDRESS.toLowerCase() || !tx.input.toLowerCase().includes(job.chain_job_id.slice(2).toLowerCase())
      || tx.from.toLowerCase() !== deserializeMandate(job.mandate_json).owner.toLowerCase()) {
      throw new AppError("VALIDATION_FAILED", "That transaction is not an action on this job.");
    }
    const { toFunctionSelector } = await import("viem");
    const selector = tx.input.slice(0, 10).toLowerCase();
    const what =
      selector === toFunctionSelector("cancel(bytes32)") ? "You sent a cancel" : selector === toFunctionSelector("revoke(bytes32)") ? "You sent a revoke" : "You sent an action";
    const message = `${what} from your wallet. Waiting for Aevum to confirm it.`;
    await ctx.sql`insert into job_events (job_id, type, actor, message, tx_hash) values (${job.id}, 'owner.action', 'owner', ${message}, ${txHash})`;
    return { data: { txHash } };
  });

  // Results that passed the automatic checks and wait for the owner (reviewed jobs), with their captions, the
  // commitment the owner approves, and the on-chain deadline after which the assignment expires unpaid and the
  // section goes to another worker. Decisions from the last 15 minutes stay listed so the owner sees what followed.
  app.get("/v1/jobs/:id/reviews", async (req) => {
    const { p, job } = await ownedJob(req, "jobs:read");
    const [m] = await ctx.sql<{ media_id: string }[]>`select media_id from jobs where id = ${job.id}`;
    // The owner listens to the section they're deciding on: a short-lived link to their own recording.
    const audioUrl = m ? ctx.storage.sign(`media/${m.media_id}/normalized.wav`, `ws:${p.workspaceId}`, 900).url : null;
    const rows = await ctx.sql<{
      result_id: string; result_commitment: string; idx: number; core_start_sample: string; core_end_sample: string; object_key: string; result_sha256: string;
      provider: string; chain_deadline: string; amount_atomic: string; attempt_nonce: string; a_state: string; r_state: string; s_state: string;
      decision: "APPROVE" | "REJECT" | null; decided_at: Date | null;
    }[]>`
      select r.id as result_id, r.result_commitment, s.idx, s.core_start_sample, s.core_end_sample, r.object_key, r.result_sha256, p.display_name as provider,
        a.chain_deadline, a.amount_atomic, a.attempt_nonce, a.state as a_state, r.state as r_state, s.state as s_state, v.decision, v.created_at as decided_at
      from results r join assignments a on a.id = r.assignment_id join segments s on s.id = a.segment_id join providers p on p.id = a.provider_id
      left join reviews v on v.result_id = r.id
      where a.job_id = ${job.id}
        and ((v.id is null and r.state = 'REVIEW' and s.state = 'REVIEW_REQUIRED') or (v.id is not null and v.created_at > now() - interval '15 minutes'))
      order by s.idx, a.attempt_nonce`;
    const data = await Promise.all(rows.map(async (r) => {
      let cues: { startMs: number; endMs: number; text: string }[] | null = null;
      if (!r.decision) {
        try {
          const raw = await ctx.storage.get(r.object_key);
          // Never show the owner a text other than the one their approval will pay for.
          if (`0x${createHash("sha256").update(raw).digest("hex")}` !== r.result_sha256) throw new Error("result changed");
          cues = (JSON.parse(raw.toString("utf8")) as { cues?: { startMs: number; endMs: number; text: string }[] }).cues ?? [];
        } catch { /* text unavailable: the page disables approval and offers a retry */ }
      }
      const status = !r.decision
        ? Number(r.chain_deadline) <= Date.now() / 1000 ? "EXPIRED" : "PENDING"
        : r.decision === "REJECT" ? "REJECTED"
        : r.a_state === "ACCEPTED" ? "PAID"
        : ["EXPIRED", "REJECTED", "SUPERSEDED", "FAILED"].includes(r.a_state) ? "EXPIRED_UNPAID" : "APPROVED";
      return {
        resultId: r.result_id,
        commitment: r.result_commitment,
        segmentIndex: r.idx,
        attempt: Number(r.attempt_nonce),
        startMs: Math.round(Number(r.core_start_sample) / 16),
        endMs: Math.round(Number(r.core_end_sample) / 16),
        provider: r.provider,
        amountAtomic: String(r.amount_atomic),
        deadline: new Date(Number(r.chain_deadline) * 1000).toISOString(),
        status,
        decidedAt: r.decided_at,
        textAvailable: cues !== null,
        cues: cues ?? [],
        audioUrl,
      };
    }));
    return { data };
  });

  // The owner decides on one specific result: the one whose text they saw, identified by its id and commitment.
  // A replaced, expired or already-decided result is refused with a conflict, never redirected to a newer one.
  app.post("/v1/jobs/:id/segments/:idx/review", async (req) => {
    const { p, job } = await ownedJob(req, "jobs:write");
    const idx = Number((req.params as { idx: string }).idx);
    const body = z.object({
      resultId: z.string().uuid(),
      commitment: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
      decision: z.enum(["APPROVE", "REJECT"]),
      reason: z.string().max(500).optional(),
    }).strict().parse(req.body);
    return ctx.sql.begin(async (tx) => {
      const [r] = await tx<{ id: string; result_commitment: string; r_state: string; a_state: string; chain_deadline: string; s_idx: number; s_state: string; job_id: string }[]>`
        select r.id, r.result_commitment, r.state as r_state, a.state as a_state, a.chain_deadline, s.idx as s_idx, s.state as s_state, a.job_id
        from results r join assignments a on a.id = r.assignment_id join segments s on s.id = a.segment_id
        where r.id = ${body.resultId} for update of r`;
      if (!r || r.job_id !== job.id || r.s_idx !== idx) throw new AppError("NOT_FOUND", "This result isn't part of this section.");
      const [prior] = await tx<{ decision: string }[]>`select decision from reviews where result_id = ${r.id}`;
      if (prior) {
        // A retried request (lost response, double click) gets the decision already recorded.
        if (prior.decision === body.decision) return { data: { resultId: r.id, decision: prior.decision, recorded: false } };
        throw new AppError("STATE_CONFLICT", `You already ${prior.decision === "APPROVE" ? "approved" : "rejected"} this version.`);
      }
      if (r.result_commitment.toLowerCase() !== body.commitment.toLowerCase() || r.r_state !== "REVIEW" || r.s_state !== "REVIEW_REQUIRED"
        || ["EXPIRED", "REJECTED", "SUPERSEDED", "RELEASED", "FAILED", "ACCEPTED"].includes(r.a_state)) {
        throw new AppError("STATE_CONFLICT", "This version changed. Review the current transcript before approving.");
      }
      // Payment needs the verifier's signature and a confirmed transaction before the assignment expires.
      if (body.decision === "APPROVE" && Number(r.chain_deadline) <= Math.floor(Date.now() / 1000) + 15) {
        throw new AppError("STATE_CONFLICT", "This assignment is about to expire, so it can't be paid. The section will go to another worker.");
      }
      await tx`insert into reviews (result_id, reviewer_user_id, decision, reason, accepted_original_digest)
        values (${r.id}, ${p.userId!}, ${body.decision}, ${body.reason ?? null}, ${body.decision === "APPROVE" ? r.result_commitment : null})`;
      await tx`insert into outbox (kind, semantic_key, payload) values ('review.decided', ${`review:${r.id}`}, ${tx.json({ resultId: r.id, decision: body.decision })})`;
      return { data: { resultId: r.id, decision: body.decision, recorded: true } };
    });
  });

  // Delete the owner's recording and everything derived from it: the original, normalized audio, section clips,
  // waveform, every worker result, the subtitle files and any edits. Signed links already handed out stop working
  // because the objects are gone. On-chain receipts stay: they hold amounts, addresses and hashes, never audio or text.
  app.delete("/v1/jobs/:id/data", async (req) => {
    const { job } = await ownedJob(req, "jobs:write");
    if (job.demo_session_id) throw new AppError("FORBIDDEN", "Demo jobs use a public licensed sample and stay published as evidence.");
    const [m] = await ctx.sql<{ media_id: string }[]>`select media_id from jobs where id = ${job.id}`;
    if (!m) throw new AppError("NOT_FOUND", "That job doesn't exist.");
    return { data: await removeMedia(ctx, m.media_id) };
  });

  // Delete a recording directly, including one that was uploaded and never used for a job.
  app.delete("/v1/media/:id", async (req) => {
    const p = requireWorkspace(req, "jobs:write");
    const id = (req.params as { id: string }).id;
    const [m] = await ctx.sql<{ demo: boolean }[]>`
      select exists(select 1 from jobs j where j.media_id = m.id and j.demo_session_id is not null) as demo from media m where m.id = ${id} and m.workspace_id = ${p.workspaceId}`;
    if (!m) throw new AppError("NOT_FOUND", "That recording doesn't exist.");
    if (m.demo) throw new AppError("FORBIDDEN", "Demo jobs use a public licensed sample and stay published as evidence.");
    return { data: await removeMedia(ctx, id) };
  });

  app.get("/v1/jobs/:id/artifacts", async (req) => {
    const { p, job } = await ownedJob(req, "jobs:read");
    const rows = await ctx.sql<{ id: string; type: string; version: number; origin: string; sha256: string; object_key: string; created_at: Date }[]>`
      select id, type, version, origin, sha256, object_key, created_at from artifacts where job_id = ${job.id} order by type, version`;
    return {
      data: rows.map((a) => ({ ...a, object_key: undefined, download: ctx.storage.sign(a.object_key, `ws:${p.workspaceId}`) })),
    };
  });

  // Direct, owner-authorised download of the newest artifact of a type (browser buttons use this).
  app.get("/v1/jobs/:id/artifacts/:type/download", async (req, reply) => {
    const { job } = await ownedJob(req, "jobs:read");
    const type = (req.params as { type: string }).type.toUpperCase();
    const [a] = await ctx.sql<{ object_key: string; sha256: string }[]>`
      select object_key, sha256 from artifacts where job_id = ${job.id} and type = ${type} order by version desc limit 1`;
    if (!a) throw new AppError("NOT_FOUND", "Subtitles appear once segments are accepted.");
    const name = a.object_key.split("/").pop()!;
    const ext = name.split(".").pop()!;
    const types: Record<string, string> = { srt: "application/x-subrip; charset=utf-8", vtt: "text/vtt; charset=utf-8", txt: "text/plain; charset=utf-8", json: "application/json" };
    reply.header("content-type", types[ext] ?? "application/octet-stream").header("content-disposition", `attachment; filename="${name}"`).header("x-content-sha256", a.sha256).header("cache-control", "private, no-store");
    return reply.send(ctx.storage.stream(a.object_key));
  });

  app.get("/v1/jobs/:id/cues", async (req) => {
    const { job } = await ownedJob(req, "jobs:read");
    const [orig] = await ctx.sql<{ object_key: string; version: number }[]>`select object_key, version from artifacts where job_id = ${job.id} and type = 'JSON' and origin = 'original' order by version desc limit 1`;
    if (!orig) return { data: { original: null, revision: null } };
    const bundle = JSON.parse((await ctx.storage.get(orig.object_key)).toString()) as { cues: unknown[] };
    const [rev] = await ctx.sql`select id, number, base_version, cues, status, version, updated_at from revisions where job_id = ${job.id} order by number desc limit 1`;
    return { data: { original: { version: orig.version, cues: bundle.cues }, revision: rev ?? null } };
  });

  app.get("/v1/jobs/:id/receipts", async (req) => {
    const { job } = await ownedJob(req, "jobs:read");
    return { data: await receiptsFor(ctx, job.id) };
  });

  app.get("/v1/jobs/:id/receipts/export", async (req, reply) => {
    const { job } = await ownedJob(req, "jobs:read");
    const format = (req.query as { format?: string }).format === "json" ? "json" : "csv";
    const receipts = await receiptsFor(ctx, job.id);
    if (format === "json") {
      reply.header("content-disposition", `attachment; filename="cuewright-receipts-${job.id}.json"`);
      return { jobId: job.id, chainJobId: job.chain_job_id, chainId: ctx.cfg.AEVUM_CHAIN_ID, settlement: ctx.cfg.SETTLEMENT_ADDRESS, token: ctx.cfg.TUSD8_ADDRESS, receipts };
    }
    const lines = [
      csvRow(["job_id", "chain_job_id", "event", "segment", "attempt", "to", "provider", "amount_atomic", "amount_tusd8", "tx_hash", "block", "observed_at_utc"]),
      ...receipts.map((r) =>
        csvRow([job.id, job.chain_job_id, r.event, r.segmentIndex, r.nonce, r.to, r.provider, r.amountAtomic, r.amountAtomic ? formatTusd8(r.amountAtomic, { unit: false }) : "", r.txHash, r.block, new Date(r.at).toISOString()]),
      ),
    ];
    reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="cuewright-receipts-${job.id}.csv"`);
    return lines.join("\n") + "\n";
  });
}

export async function queueFunding(ctx: Ctx, jobId: string, ownerSignature: Hex, tokenSignature: Hex) {
  await ctx.sql.begin(async (tx) => {
    const updated = await tx`update jobs set status = 'FUNDING_PENDING', funding_mode = 'gasless', version = version + 1
      where id = ${jobId} and status in ('QUOTED', 'SIGNING') returning id`;
    if (!updated.length) throw new AppError("STATE_CONFLICT", "This job is already funded or funding.");
    await tx`insert into outbox (kind, semantic_key, payload) values ('job.fund', ${`job.fund:${jobId}`}, ${tx.json({ jobId, ownerSignature, tokenSignature })})
      on conflict (semantic_key) do update set payload = excluded.payload, due_at = now(), done_at = null, locked_until = null, attempts = 0, last_error = null`;
    await tx`insert into job_events (job_id, type, actor, message) values (${jobId}, 'job.funding', 'owner', 'Funding submitted. Cuewright''s relayer pays the gas.')`;
  });
}

/** Remove a recording and everything derived from it, in the database first (so nothing new is served) and then on disk. */
async function removeMedia(ctx: Ctx, mediaId: string) {
  const d = await deleteMediaRecords(ctx.sql, mediaId, "owner");
  if (d.status === "missing") throw new AppError("NOT_FOUND", "That recording doesn't exist.");
  if (d.status === "in_use") throw new AppError("STATE_CONFLICT", "This recording is still in use by a job that hasn't closed. Cancel it first, then delete.");
  for (const k of d.keys) await ctx.storage.remove(k);
  const left = (await Promise.all(d.keys.map((k) => ctx.storage.exists(k)))).filter(Boolean).length;
  if (left) throw new AppError("INTERNAL", "Some files could not be removed. Retry the deletion.");
  return { deleted: true, alreadyDeleted: d.status === "already_deleted", jobs: d.jobs, objectsRemoved: d.keys.length };
}
