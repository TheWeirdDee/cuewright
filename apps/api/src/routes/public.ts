import type { FastifyInstance } from "fastify";
import { getAddress } from "viem";
import { IDENTITY_REGISTRY_ADDRESS, REPUTATION_REGISTRY_ADDRESS, explorerAddress, explorerTx } from "@cuewright/aevum";
import { AppError } from "@cuewright/shared";
import type { Ctx } from "../context.ts";
import { jobSnapshot } from "../snapshot.ts";
import { readIdentity } from "./identity.ts";

const CONTENT_TYPES: Record<string, string> = {
  wav: "audio/wav",
  json: "application/json",
  srt: "application/x-subrip; charset=utf-8",
  vtt: "text/vtt; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

export function registerPublicRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/v1/health", async () => {
    const started = Date.now();
    const db = await ctx.sql`select 1 as ok`.then(() => true, () => false);
    const block = await ctx.chain.getBlockNumber().then((b) => b, () => null);
    const [cp] = await ctx.sql<{ block_number: bigint }[]>`select block_number from checkpoints where name = 'indexer'`.catch(() => []);
    const lag = block !== null && cp ? Number(block - cp.block_number) : null;
    return {
      data: {
        status: db && block !== null ? "ok" : "degraded",
        database: db,
        chain: { chainId: ctx.cfg.AEVUM_CHAIN_ID, head: block?.toString() ?? null, indexedTo: cp?.block_number.toString() ?? null, lagBlocks: lag },
        deployment: { commit: ctx.cfg.DEPLOY_COMMIT, settlement: getAddress(ctx.cfg.SETTLEMENT_ADDRESS), registry: getAddress(ctx.cfg.PROVIDER_REGISTRY_ADDRESS) },
        ms: Date.now() - started,
      },
    };
  });

  app.get("/v1/network", async () => ({
    data: {
      chainId: ctx.cfg.AEVUM_CHAIN_ID,
      rpcUrl: ctx.cfg.AEVUM_RPC_URL,
      explorerUrl: ctx.cfg.AEVUM_EXPLORER_URL,
      token: { address: getAddress(ctx.cfg.TUSD8_ADDRESS), symbol: "tUSD8", decimals: 6 },
      contracts: {
        jobSettlement: { address: getAddress(ctx.cfg.SETTLEMENT_ADDRESS), explorerUrl: explorerAddress(ctx.cfg.SETTLEMENT_ADDRESS, ctx.cfg.AEVUM_EXPLORER_URL) },
        providerRegistry: { address: getAddress(ctx.cfg.PROVIDER_REGISTRY_ADDRESS), explorerUrl: explorerAddress(ctx.cfg.PROVIDER_REGISTRY_ADDRESS, ctx.cfg.AEVUM_EXPLORER_URL) },
        erc8004IdentityRegistry: { address: getAddress(IDENTITY_REGISTRY_ADDRESS), explorerUrl: explorerAddress(IDENTITY_REGISTRY_ADDRESS, ctx.cfg.AEVUM_EXPLORER_URL), kind: "self-deployed ERC-8004 reference registry" },
        erc8004ReputationRegistry: { address: getAddress(REPUTATION_REGISTRY_ADDRESS), explorerUrl: explorerAddress(REPUTATION_REGISTRY_ADDRESS, ctx.cfg.AEVUM_EXPLORER_URL), kind: "self-deployed ERC-8004 reference registry" },
      },
      x402: ctx.cfg.X402_ENABLED ? { kind: "self-hosted x402 facilitator", url: `${ctx.cfg.APP_URL.replace(/\/$/, "")}/v1/x402/facilitator`, network: `eip155:${ctx.cfg.AEVUM_CHAIN_ID}`, scheme: "exact" } : null,
      agent: getAddress(ctx.cfg.AGENT_ADDRESS),
      verifier: getAddress(ctx.cfg.VERIFIER_ADDRESS),
      deployBlock: ctx.cfg.DEPLOY_BLOCK.toString(),
      deployCommit: ctx.cfg.DEPLOY_COMMIT,
    },
  }));

  app.get("/v1/providers", async () => {
    const rows = await ctx.sql`select p.id, p.slug, p.display_name, p.operator_note, p.payout_wallet, p.price_atomic_per_min, p.min_atomic, p.languages,
        p.model_id, p.model_revision, p.capacity, p.registry_tx, p.identity_status, p.identity_id::text, p.identity_registry, p.identity_tx, p.active, p.paused, p.last_heartbeat_at,
        (select count(*)::int from assignments a where a.provider_id = p.id and a.state = 'ACCEPTED') as accepted,
        (select count(*)::int from assignments a where a.provider_id = p.id and a.state = 'EXPIRED') as expired,
        (select count(*)::int from assignments a where a.provider_id = p.id and a.state = 'REJECTED') as rejected
      from providers p where p.active order by p.slug`;
    const identities = await Promise.all(rows.map((r) => (r.identity_id !== null ? readIdentity(ctx, BigInt(r.identity_id), r.identity_tx) : null)));
    return {
      data: rows.map((r, i) => {
        const identity = identities[i] ?? null;
        return {
          ...r,
          payout_wallet: getAddress(r.payout_wallet),
          registryTxUrl: r.registry_tx ? explorerTx(r.registry_tx, ctx.cfg.AEVUM_EXPLORER_URL) : null,
          online: r.last_heartbeat_at ? Date.now() - new Date(r.last_heartbeat_at).getTime() < 30_000 : false,
          // ERC-8004 identity read live from Aevum; payoutMatches compares it with the ProviderRegistry payout binding.
          identity: identity ? { ...identity, payoutMatches: identity.agentWallet.toLowerCase() === String(r.payout_wallet).toLowerCase() } : null,
        };
      }),
    };
  });

  // Evidence: only runs the operator published. Every value here is read from records of a real run.
  app.get("/v1/evidence", async () => {
    const rows = await ctx.sql`select public_id, scenario, deployment_commit, source_id, started_at, finished_at, stall_at, replacement_paid_at, hero_tx, totals, hardware, model
      from evidence_runs where published order by started_at desc limit 20`;
    return { data: rows.map((r) => ({ ...r, heroTxUrl: r.hero_tx ? explorerTx(r.hero_tx, ctx.cfg.AEVUM_EXPLORER_URL) : null })) };
  });

  app.get("/v1/evidence/latest", async () => {
    const [r] = await ctx.sql<{ public_id: string; job_id: string }[]>`select e.public_id, e.job_id from evidence_runs e join jobs j on j.id = e.job_id
      where e.published and e.finished_at is not null and j.status = 'COMPLETE' order by e.finished_at desc limit 1`;
    // "Latest finished run" means one that delivered its subtitles; incomplete runs stay listed on /v1/evidence.
    if (!r) throw new AppError("NOT_FOUND", "No completed run has been published yet.");
    return { data: { runId: r.public_id } };
  });

  app.get("/v1/evidence/:runId", async (req) => {
    const [r] = await ctx.sql<Record<string, unknown>[]>`select * from evidence_runs where public_id = ${(req.params as { runId: string }).runId} and published`;
    if (!r) throw new AppError("NOT_FOUND", "That run doesn't exist.");
    const snapshot = await jobSnapshot(ctx, String(r.job_id));
    if (!snapshot) throw new AppError("NOT_FOUND", "That run doesn't exist.");
    const { job_id: _omit, id: _id, ...pub } = r;
    const events = await ctx.sql`select seq, type, segment_idx, attempt_nonce, actor, message, tx_hash, created_at from job_events
      where job_id = ${String(r.job_id)} order by seq`;
    // The snapshot carries no workspace, user or object-storage identifiers; artifacts are listed by digest only.
    return { data: { run: pub, job: snapshot, events } };
  });

  app.get("/v1/evidence/:runId/waveform", async (req) => {
    const [m] = await ctx.sql<{ waveform_key: string | null }[]>`
      select m.waveform_key from evidence_runs e join jobs j on j.id = e.job_id join media m on m.id = j.media_id
      where e.public_id = ${(req.params as { runId: string }).runId} and e.published and m.source_id is not null`;
    if (!m?.waveform_key) throw new AppError("NOT_FOUND", "No waveform for this run.");
    return { data: JSON.parse((await ctx.storage.get(m.waveform_key)).toString("utf8")) };
  });

  // Subtitles of a published run (demo runs use sourced, openly licensed recordings only).
  app.get("/v1/evidence/:runId/files/:type", async (req, reply) => {
    const { runId, type } = req.params as { runId: string; type: string };
    const t = type.toUpperCase();
    if (!["SRT", "VTT", "TXT"].includes(t)) throw new AppError("NOT_FOUND", "File not found.");
    const [a] = await ctx.sql<{ object_key: string; sha256: string }[]>`
      select a.object_key, a.sha256 from evidence_runs e join jobs j on j.id = e.job_id join media m on m.id = j.media_id join artifacts a on a.job_id = j.id
      where e.public_id = ${runId} and e.published and m.source_id is not null and a.type = ${t} and a.origin = 'original' order by a.version desc limit 1`;
    if (!a) throw new AppError("NOT_FOUND", "File not found.");
    const name = a.object_key.split("/").pop()!;
    reply.header("content-type", CONTENT_TYPES[t.toLowerCase()]!).header("x-content-sha256", a.sha256).header("cache-control", "public, max-age=300");
    if ((req.query as { download?: string }).download) reply.header("content-disposition", `attachment; filename="${name}"`);
    return reply.send(ctx.storage.stream(a.object_key));
  });

  // Signed, short-lived object URLs. The signature binds key, scope and expiry.
  app.get("/v1/files/*", async (req, reply) => {
    const key = (req.params as { "*": string })["*"];
    const q = req.query as { exp?: string; scope?: string; sig?: string };
    if (!q.exp || !q.scope || !q.sig || !/^[0-9a-f]{64}$/.test(q.sig)) throw new AppError("FORBIDDEN", "This link is invalid.");
    let ok = false;
    try {
      ok = ctx.storage.verify(key, q.scope, Number(q.exp), q.sig);
    } catch {
      ok = false;
    }
    if (!ok) throw new AppError("FORBIDDEN", "This link has expired or is invalid.");
    if (!(await ctx.storage.exists(key))) throw new AppError("NOT_FOUND", "File not found.");
    const ext = key.split(".").pop() ?? "";
    reply.header("content-type", CONTENT_TYPES[ext] ?? "application/octet-stream");
    reply.header("cache-control", "private, no-store");
    reply.header("x-content-type-options", "nosniff");
    if (["srt", "vtt", "txt", "csv"].includes(ext)) reply.header("content-disposition", `attachment; filename="${key.split("/").pop()}"`);
    return reply.send(ctx.storage.stream(key));
  });
}
