import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError, canonicalJson, sha256Hex } from "@cuewright/shared";
import type { Ctx } from "./context.ts";

/**
 * Idempotency-Key handling: same actor + route + key + body replays the stored response; a different body
 * is a 409; a request still running is a 409 IDEMPOTENCY_IN_PROGRESS. Financial effects are additionally
 * unique by semantic key in the outbox and tx_intents, independent of this HTTP-level window.
 */
export async function withIdempotency(
  ctx: Ctx,
  req: FastifyRequest,
  reply: FastifyReply,
  actor: string,
  run: () => Promise<{ status: number; body: unknown }>,
) {
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) {
    throw new AppError("BAD_REQUEST", "An Idempotency-Key header (16–128 characters) is required.");
  }
  const route = req.routeOptions.url ?? req.url;
  const digest = sha256Hex(canonicalJson({ params: req.params ?? {}, body: req.body ?? null }));
  const inserted = await ctx.sql`
    insert into idempotency_keys (scope, actor, route, key, request_digest, status, expires_at)
    values ('http', ${actor}, ${route}, ${key}, ${digest}, 'IN_PROGRESS', now() + interval '24 hours')
    on conflict do nothing returning key`;
  if (!inserted.length) {
    const [row] = await ctx.sql<{ request_digest: string; status: string; response_status: number; response_body: unknown }[]>`
      select request_digest, status, response_status, response_body from idempotency_keys
      where scope = 'http' and actor = ${actor} and route = ${route} and key = ${key}`;
    if (!row || row.request_digest !== digest) throw new AppError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key was used with a different request.");
    if (row.status !== "DONE") throw new AppError("IDEMPOTENCY_IN_PROGRESS", "The original request is still running.");
    reply.code(row.response_status).header("idempotent-replay", "true");
    return row.response_body;
  }
  try {
    const out = await run();
    await ctx.sql`update idempotency_keys set status = 'DONE', response_status = ${out.status}, response_body = ${ctx.sql.json(out.body as never)}
      where scope = 'http' and actor = ${actor} and route = ${route} and key = ${key}`;
    reply.code(out.status);
    return out.body;
  } catch (e) {
    await ctx.sql`delete from idempotency_keys where scope = 'http' and actor = ${actor} and route = ${route} and key = ${key}`;
    throw e;
  }
}
