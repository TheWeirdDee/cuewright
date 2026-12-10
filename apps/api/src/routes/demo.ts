import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { erc20Abi } from "@cuewright/aevum";
import { withAdvisoryLock } from "@cuewright/db";
import { AppError, formatTusd8, randomBytes32 } from "@cuewright/shared";
import { callerAddress } from "../client-ip.ts";
import type { Ctx } from "../context.ts";
import { createSession, requireUser } from "../auth.ts";
import { decrypt, encrypt, hmacHex } from "../crypto.ts";
import { createJob, deserializeMandate, fundingIntent } from "../jobs.ts";
import { importSample, loadSamples, queueFunding } from "./buyer.ts";

/**
 * The judge path. A demo session gets its own custodial test wallet, funded from the demo pool with a real
 * tUSD8 transferWithAuthorization. Runs are real jobs against the deployed contracts and real workers.
 */
export function registerDemoRoutes(app: FastifyInstance, ctx: Ctx) {
  const guard = () => {
    if (!ctx.cfg.DEMO_ENABLED) throw new AppError("FORBIDDEN", "The live demo is turned off on this deployment.");
  };

  app.post("/v1/demo/sessions", { config: { rateLimit: "demo" } }, async (req, reply) => {
    guard();
    const fingerprint = hmacHex(ctx.cfg.SESSION_SECRET, `${callerAddress(req)}\n${req.headers["user-agent"] ?? ""}`);
    // A visitor who already has a live demo session carries on with it: retrying never uses up another test wallet.
    if (req.principal?.kind === "user" && req.principal.userId) {
      const [own] = await ctx.sql<{ id: string; wallet_address: string; status: string; cap_atomic: string }[]>`
        select id, wallet_address, status, cap_atomic from demo_sessions where user_id = ${req.principal.userId} and expires_at > now()
          and status in ('CREATED', 'FUNDING', 'READY', 'RUNNING') order by created_at desc limit 1`;
      const [s] = own ? await ctx.sql<{ csrf_token: string }[]>`select csrf_token from sessions where id = ${req.principal.sessionId!}` : [];
      if (own && s) return { data: { sessionId: own.id, wallet: getAddress(own.wallet_address), status: own.status, capAtomic: own.cap_atomic, csrf: s.csrf_token, resumed: true } };
    }

    const pk = generatePrivateKey();
    const wallet = privateKeyToAccount(pk).address.toLowerCase();
    const session = await withAdvisoryLock(ctx.sql, "demo.capacity", async (tx) => {
    // Counted and reserved under one lock, so requests arriving together can't slip past the limits.
    const { active } = (await tx<{ active: number }[]>`
      select count(*)::int as active from demo_sessions where status in ('CREATED', 'FUNDING', 'READY', 'RUNNING') and expires_at > now()`)[0]!;
    if (active >= ctx.cfg.DEMO_MAX_CONCURRENT) {
      throw new AppError("RATE_LIMITED", "Live demo capacity is in use. Open the latest finished run instead, or try again in a few minutes.");
    }
    const { today } = (await tx<{ today: number }[]>`
      select count(*)::int as today from demo_sessions where created_at > now() - interval '24 hours'`)[0]!;
    if (today >= ctx.cfg.DEMO_DAILY_LIMIT) {
      throw new AppError("RATE_LIMITED", "Today's live demo runs are used up. Open the latest finished run instead, or try again tomorrow.");
    }
    const { mine } = (await tx<{ mine: number }[]>`
      select count(*)::int as mine from demo_sessions where client_fingerprint = ${fingerprint} and created_at > now() - interval '1 hour'`)[0]!;
    if (mine >= 3) throw new AppError("RATE_LIMITED", "You've started several demo runs recently. Open the latest finished run instead.");

    const [user] = await tx<{ id: string }[]>`insert into users (wallet_address, chain_id, kind) values (${wallet}, ${ctx.cfg.AEVUM_CHAIN_ID}, 'demo') returning id`;
    const [ws] = await tx<{ id: string }[]>`insert into workspaces (name) values ('Demo workspace') returning id`;
    await tx`insert into memberships (workspace_id, user_id, role) values (${ws!.id}, ${user!.id}, 'OWNER')`;
    const [row] = await tx<{ id: string }[]>`
      insert into demo_sessions (user_id, workspace_id, wallet_address, wallet_key_enc, cap_atomic, client_fingerprint, status, expires_at)
      values (${user!.id}, ${ws!.id}, ${wallet}, ${encrypt(ctx.cfg.ENCRYPTION_KEY, pk)}, ${ctx.cfg.DEMO_MAX_CAP_ATOMIC.toString()}, ${fingerprint},
        'FUNDING', now() + make_interval(secs => ${ctx.cfg.DEMO_SESSION_TTL_SEC}))
      returning id`;
    await tx`insert into outbox (kind, semantic_key, payload) values ('demo.fund', ${`demo.fund:${row!.id}`}, ${tx.json({ demoSessionId: row!.id })})`;
      return { id: row!.id, userId: user!.id };
    });
    const { csrf } = await createSession(ctx, reply, session.userId);
    reply.code(201);
    return { data: { sessionId: session.id, wallet: getAddress(wallet), status: "FUNDING", capAtomic: ctx.cfg.DEMO_MAX_CAP_ATOMIC.toString(), csrf } };
  });

  /** Live readiness of everything a demo run needs, read from the chain and the database, never assumed. */
  app.get("/v1/demo/status", async () => {
    const { active, funding, today } = (await ctx.sql<{ active: number; funding: number; today: number }[]>`
      select count(*) filter (where status in ('CREATED', 'FUNDING', 'READY', 'RUNNING') and expires_at > now())::int as active,
        count(*) filter (where status in ('CREATED', 'FUNDING') and expires_at > now())::int as funding,
        count(*) filter (where created_at > now() - interval '24 hours')::int as today from demo_sessions`)[0]!;
    const services = new Map((await ctx.sql<{ name: string; seen_at: Date }[]>`select name, seen_at from service_heartbeats`).map((s) => [s.name, s.seen_at]));
    // Generous: the verifier is quiet while it transcribes, and one pass of the agent can wait on a slow node.
    const alive = (name: string) => Date.now() - (services.get(name)?.getTime() ?? 0) < 90_000;
    const workers = await ctx.sql<{ slug: string; display_name: string; last_heartbeat_at: Date | null; paused: boolean }[]>`
      select slug, display_name, last_heartbeat_at, paused from providers where slug in ('cuewright-a', 'cuewright-b') and active order by slug`;
    const [cp] = await ctx.sql<{ block_number: bigint; updated_at: Date }[]>`select block_number, updated_at from checkpoints where name = 'indexer'`;
    const pool = ctx.cfg.DEMO_POOL_ADDRESS ? getAddress(ctx.cfg.DEMO_POOL_ADDRESS) : null;
    const relayer = ctx.cfg.RELAYER_ADDRESS ? getAddress(ctx.cfg.RELAYER_ADDRESS) : null;
    // Independent RPC reads share one wait, rather than five consecutive timeout windows.
    const [head, poolBalance, agentGas, relayerGas] = await Promise.all([
      ctx.chain.getBlockNumber().catch(() => null),
      pool ? ctx.chain.readContract({ address: getAddress(ctx.cfg.TUSD8_ADDRESS), abi: erc20Abi, functionName: "balanceOf", args: [pool] }).catch(() => null) as Promise<bigint | null> : Promise.resolve(null),
      ctx.chain.getBalance({ address: getAddress(ctx.cfg.AGENT_ADDRESS) }).catch(() => null),
      relayer ? ctx.chain.getBalance({ address: relayer }).catch(() => null) : Promise.resolve(null),
    ]);
    const fresh = (d: Date | null) => !!d && Date.now() - new Date(d).getTime() < 30_000;
    const checks = {
      pool: { ok: poolBalance !== null && poolBalance >= ctx.cfg.DEMO_MAX_CAP_ATOMIC * BigInt(funding + 1), balanceAtomic: poolBalance?.toString() ?? null },
      relayer: { ok: relayerGas !== null && relayerGas > 10n ** 15n, gasWei: relayerGas?.toString() ?? null },
      agent: { ok: agentGas !== null && agentGas > 10n ** 14n && alive("orchestrator"), gasWei: agentGas?.toString() ?? null },
      verifier: { ok: alive("verifier") },
      daily: { ok: today < ctx.cfg.DEMO_DAILY_LIMIT, used: today, max: ctx.cfg.DEMO_DAILY_LIMIT },
      workers: workers.map((w) => ({ slug: w.slug, name: w.display_name, ok: fresh(w.last_heartbeat_at) && !w.paused, lastHeartbeatAt: w.last_heartbeat_at })),
      indexer: { ok: !!cp && head !== null && head - cp.block_number < 30n, lagBlocks: cp && head !== null ? Number(head - cp.block_number) : null },
      capacity: { ok: active < ctx.cfg.DEMO_MAX_CONCURRENT, active, max: ctx.cfg.DEMO_MAX_CONCURRENT },
    };
    const offline = checks.workers.filter((w) => !w.ok).map((w) => w.name);
    // The first thing that stands in the way, in words for a visitor.
    const reason = !ctx.cfg.DEMO_ENABLED ? "The live demo is turned off on this site."
      : head === null ? "We can't reach Aevum Testnet right now. This usually clears up in a minute."
      : !checks.daily.ok ? `All ${checks.daily.max} demo runs for today are used. More open up over the next 24 hours.`
      : !checks.capacity.ok ? `All ${checks.capacity.max} demo slots are in use. One usually frees up within a few minutes.`
      : !checks.pool.ok ? "The demo wallet is out of test tokens."
      : !checks.relayer.ok || agentGas === null || agentGas <= 10n ** 14n ? "The demo is out of testnet gas."
      : workers.length < 2 || offline.length ? `${offline.length ? offline.join(" and ") : "A worker"} ${offline.length > 1 ? "are" : "is"} offline. Workers usually come back within a minute.`
      : !checks.agent.ok || !checks.verifier.ok ? "Part of the service is restarting. This usually takes about a minute."
      : !checks.indexer.ok ? "We're catching up with Aevum Testnet. This usually takes about a minute."
      : null;
    const ready = reason === null;
    return { data: { ready, reason, enabled: ctx.cfg.DEMO_ENABLED, assignmentTtlSec: ctx.cfg.DEMO_ASSIGNMENT_TTL_SEC, capAtomic: ctx.cfg.DEMO_MAX_CAP_ATOMIC.toString(), checks } };
  });

  app.get("/v1/demo/session", async (req) => {
    const u = requireUser(req);
    const s = await demoSessionFor(ctx, u.userId);
    const [job] = await ctx.sql<{ id: string }[]>`select id from jobs where demo_session_id = ${s.id} order by created_at desc limit 1`;
    return {
      data: {
        sessionId: s.id,
        wallet: getAddress(s.wallet_address),
        status: s.status,
        capAtomic: s.cap_atomic,
        cap: formatTusd8(s.cap_atomic),
        fundingTx: s.funding_tx,
        returnTx: s.return_tx,
        expiresAt: s.expires_at,
        jobId: job?.id ?? null,
      },
    };
  });

  app.post("/v1/demo/run", async (req, reply) => {
    guard();
    const u = requireUser(req);
    const body = z.object({ scenario: z.enum(["recovery", "normal"]).default("recovery") }).strict().parse(req.body ?? {});
    const s = await demoSessionFor(ctx, u.userId);
    if (s.status !== "READY") throw new AppError("STATE_CONFLICT", s.status === "FUNDING" ? "The demo wallet is still being funded." : "This demo session can't start another run.");
    const samples = await loadSamples(ctx);
    if (!samples[0]) throw new AppError("NOT_FOUND", "No demo recording is installed on this deployment.");
    const providers = await ctx.sql<{ id: string; slug: string; display_name: string }[]>`
      select id, slug, display_name from providers where active and not paused and slug in ('cuewright-a', 'cuewright-b') order by slug`;
    if (providers.length < 2) throw new AppError("NO_PROVIDER", "Both demo providers must be online for a recovery run.");

    // One run per session: whoever moves it out of READY owns the run, so a double click can't start two.
    const won = await ctx.sql`update demo_sessions set status = 'RUNNING' where id = ${s.id} and status = 'READY' and expires_at > now() returning id`;
    if (!won.length) throw new AppError("STATE_CONFLICT", "This demo session expired or is already starting a run. Start a new one if it doesn't appear.");
    try {
      const mediaId = await importSample(ctx, s.workspace_id, u.userId, samples[0].id);
      const plan = await createJob(ctx, {
        workspaceId: s.workspace_id,
        userId: u.userId,
        mediaId,
        ownerWallet: s.wallet_address,
        language: "en",
        profile: "standard",
        capAtomic: BigInt(s.cap_atomic),
        providerIds: providers.map((p) => p.id),
        assignmentTtlSec: ctx.cfg.DEMO_ASSIGNMENT_TTL_SEC,
        deadlineMinutes: 30,
        demoSessionId: s.id,
      });
      // Recovery scenario: after Worker A has been paid for one segment, it is told to stop answering on the next segment
      // it starts (a controlled interruption of our own worker). Everything after that is the normal recovery path.
      if (body.scenario === "recovery") {
        await ctx.sql`update jobs set stall_scenario = ${ctx.sql.json({ providerSlug: "cuewright-a", afterPaid: 1, preferProviderSlug: "cuewright-a" })} where id = ${plan.id}`;
      }
      const [job] = await ctx.sql<{ mandate_json: Record<string, unknown>; title: string }[]>`select mandate_json, title from jobs where id = ${plan.id}`;
      const mandate = deserializeMandate(job!.mandate_json);
      const intent = fundingIntent(ctx, mandate, { fileName: job!.title, providers: providers.map((p) => p.display_name), segments: plan.segments });
      const account = privateKeyToAccount(decrypt(ctx.cfg.ENCRYPTION_KEY, s.wallet_key_enc) as Hex);
      const ownerSignature = await account.signTypedData({ ...intent.mandate, message: mandate });
      const tokenSignature = await account.signTypedData({
        ...intent.tokenAuthorization,
        message: { from: mandate.owner, to: getAddress(ctx.cfg.SETTLEMENT_ADDRESS), value: mandate.cap, validAfter: 0n, validBefore: mandate.mandateExpiry, nonce: mandate.fundingNonce },
      });
      await queueFunding(ctx, plan.id, ownerSignature, tokenSignature);
      const [host] = await ctx.sql<{ hardware: string; model_digest: string }[]>`
        select hardware, model_digest from provider_instances where provider_id = ${providers[0]!.id} order by last_seen_at desc limit 1`;
      await ctx.sql`insert into evidence_runs (public_id, job_id, scenario, deployment_commit, source_id, started_at, hardware, model)
        values (${`run_${randomBytes32().slice(2, 14)}`}, ${plan.id}, ${body.scenario}, ${ctx.cfg.DEPLOY_COMMIT}, ${samples[0].id}, now(),
          ${host?.hardware ?? "unknown"}, ${host?.model_digest ?? "unknown"})`;
      reply.code(201);
      return { data: { jobId: plan.id, scenario: body.scenario } };
    } catch (e) {
      // Nothing was sent for funding: let the visitor try again with the same wallet.
      await ctx.sql`update demo_sessions set status = 'READY' where id = ${s.id} and status = 'RUNNING'
        and not exists (select 1 from jobs j where j.demo_session_id = ${s.id} and j.status <> 'QUOTED')`;
      throw e;
    }
  });

  /** "Stall a demo worker": stops our own provider-A worker on its current claimed segment. Never touches third-party providers. */
  app.post("/v1/demo/jobs/:id/interrupt", async (req) => {
    guard();
    const u = requireUser(req);
    const s = await demoSessionFor(ctx, u.userId);
    const jobId = (req.params as { id: string }).id;
    const { segmentIndex } = z.object({ segmentIndex: z.number().int().min(0).optional() }).strict().parse(req.body ?? {});
    const rows = await ctx.sql<{ id: string; idx: number; attempt_nonce: bigint }[]>`
      update assignments a set failure_code = 'DEMO_STALL_REQUESTED', updated_at = now()
      from jobs j, segments s, providers p
      where a.job_id = j.id and s.id = a.segment_id and p.id = a.provider_id and j.id = ${jobId} and j.demo_session_id = ${s.id}
        and p.slug in ('cuewright-a', 'cuewright-b') and a.state in ('ACTIVE', 'CLAIMED') and a.failure_code is null
        and a.id = (select a2.id from assignments a2 join segments s2 on s2.id = a2.segment_id
                    where a2.job_id = j.id and a2.state in ('ACTIVE', 'CLAIMED') and a2.failure_code is null
                      ${segmentIndex !== undefined ? ctx.sql`and s2.idx = ${segmentIndex}` : ctx.sql``}
                    order by a2.created_at limit 1)
      returning a.id, s.idx, a.attempt_nonce`;
    const hit = rows[0];
    if (!hit) throw new AppError("STATE_CONFLICT", "No demo worker is holding a segment right now.");
    await ctx.sql`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message)
      values (${jobId}, 'demo.interrupt', ${hit.idx}, ${hit.attempt_nonce.toString()}, 'demo',
        'Controlled interruption: a demo worker was stopped. Its assignment will expire on Aevum and the segment will be reassigned.')`;
    await ctx.sql`update evidence_runs set stall_at = coalesce(stall_at, now()) where job_id = ${jobId}`;
    return { data: { assignmentId: hit.id, segmentIndex: hit.idx } };
  });
}

async function demoSessionFor(ctx: Ctx, userId: string) {
  const [s] = await ctx.sql<{ id: string; workspace_id: string; wallet_address: string; wallet_key_enc: string; cap_atomic: string; status: string; funding_tx: string | null; return_tx: string | null; expires_at: Date }[]>`
    select id, workspace_id, wallet_address, wallet_key_enc, cap_atomic, status, funding_tx, return_tx, expires_at from demo_sessions where user_id = ${userId}
    order by created_at desc limit 1`;
  if (!s) throw new AppError("NOT_FOUND", "Start a demo session first.");
  return s;
}
