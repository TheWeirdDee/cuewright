/**
 * Agent keys: workspace API keys an owner hands to an agent, SDK or MCP client.
 * Scopes are deliberately narrow. jobs:read observes jobs, receipts and artifacts; jobs:draft imports samples and
 * drafts jobs. No scope can fund, sign, move tokens, raise a cap or approve a quality exception: funding always needs
 * the owner's own wallet on the approve page. Keys expire (at most 30 days) and revoke instantly.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "@cuewright/shared";
import type { Ctx } from "../context.ts";
import { issueApiKey, requireUser } from "../auth.ts";

const AGENT_SCOPES = ["jobs:read", "jobs:draft"] as const;

const createBody = z.object({
  name: z.string().trim().min(1).max(60),
  scopes: z.array(z.enum(AGENT_SCOPES)).min(1).max(2),
  expiresInDays: z.number().int().min(1).max(30).default(7),
}).strict();

export function registerKeyRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/v1/api-keys", async (req) => {
    const p = requireUser(req);
    const rows = await ctx.sql<{ id: string; name: string; prefix: string; scopes: string[]; expires_at: Date | null; last_used_at: Date | null; revoked_at: Date | null; created_at: Date }[]>`
      select id, name, prefix, scopes, expires_at, last_used_at, revoked_at, created_at
      from api_keys where workspace_id = ${p.workspaceId} order by created_at desc limit 50`;
    return {
      data: rows.map((r) => ({
        id: r.id, name: r.name, prefix: r.prefix, scopes: r.scopes, expiresAt: r.expires_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at, createdAt: r.created_at,
        active: !r.revoked_at && (!r.expires_at || r.expires_at > new Date()),
      })),
    };
  });

  app.post("/v1/api-keys", async (req, reply) => {
    const p = requireUser(req);
    if (p.isDemo) throw new AppError("FORBIDDEN", "Demo sessions can't create agent keys. Connect your own wallet.");
    const body = createBody.parse(req.body);
    const [{ n } = { n: 0 }] = await ctx.sql<{ n: number }[]>`
      select count(*)::int as n from api_keys where workspace_id = ${p.workspaceId} and revoked_at is null and (expires_at is null or expires_at > now())`;
    if (n >= 10) throw new AppError("VALIDATION_FAILED", "A workspace can hold 10 active agent keys. Revoke one first.");
    const key = await issueApiKey(ctx, { workspaceId: p.workspaceId }, body.name, [...new Set(body.scopes)]);
    const [row] = await ctx.sql<{ expires_at: Date }[]>`
      update api_keys set expires_at = now() + make_interval(days => ${body.expiresInDays}) where id = ${key.id} returning expires_at`;
    reply.code(201);
    // The token is shown once; only its HMAC is stored.
    return { data: { id: key.id, token: key.token, prefix: key.prefix, scopes: body.scopes, expiresAt: row?.expires_at } };
  });

  app.delete("/v1/api-keys/:id", async (req) => {
    const p = requireUser(req);
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("NOT_FOUND", "No such key.");
    const [row] = await ctx.sql<{ id: string }[]>`
      update api_keys set revoked_at = coalesce(revoked_at, now()) where id = ${id} and workspace_id = ${p.workspaceId} returning id`;
    if (!row) throw new AppError("NOT_FOUND", "No such key.");
    return { data: { id, revoked: true } };
  });
}
